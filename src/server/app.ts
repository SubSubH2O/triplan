import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { Hono } from "hono";
import {
  createProviders,
  type Geocoder,
  type PhotoProvider,
  ProviderError,
  type Router,
} from "../providers/index.js";
import { extractGoogleMapsUrl } from "../parser/extract-url.js";
import { linkParser } from "../parser/parse.js";
import { parseOperation } from "../shared/operations.js";
import { createTripRecord, deleteTripRecord, getHistoryRows } from "./db.js";
import { createRateLimiter, type RateLimiter } from "./limits.js";
import { applyOperation, getTripState, OpError } from "./operations.js";
import { fetchLinkPreview } from "./link-preview.js";
import { resolveMapsUrl, ResolverError } from "./resolver.js";

export interface AppConfig {
  db: Database.Database;
  resolveUrl?: (url: string) => Promise<string>;
  geocoder?: Geocoder;
  router?: Router;
  photos?: PhotoProvider;
  createLimiter?: RateLimiter;
  resolveLimiter?: RateLimiter;
  maxTrips?: number;
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "connect-src 'self' ws: wss: https://nominatim.openstreetmap.org https://router.project-osrm.org",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

function getClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return headers.get("x-real-ip") ?? "local";
}

export function createApp(cfg: AppConfig): Hono {
  const app = new Hono();
  const resolveUrl = cfg.resolveUrl ?? resolveMapsUrl;
  const defaults =
    cfg.geocoder && cfg.router && cfg.photos
      ? null
      : createProviders({
          geocoderUserAgent: process.env.NOMINATIM_USER_AGENT ?? "Triplan/0.1 (self-hosted)",
          ...(process.env.NOMINATIM_BASE_URL ? { geocoderBaseUrl: process.env.NOMINATIM_BASE_URL } : {}),
          ...(process.env.OSRM_BASE_URL ? { routerBaseUrl: process.env.OSRM_BASE_URL } : {}),
        });
  const geocoder = cfg.geocoder ?? (defaults ? defaults.geocoder : (() => { throw new Error("Missing geocoder"); })());
  const router = cfg.router ?? (defaults ? defaults.router : (() => { throw new Error("Missing router"); })());
  const photos = cfg.photos ?? (defaults ? defaults.photos : (() => { throw new Error("Missing photos"); })());
  const createLimiter = cfg.createLimiter ?? createRateLimiter({ windowMs: 60_000, max: 20 });
  const resolveLimiter = cfg.resolveLimiter ?? createRateLimiter({ windowMs: 60_000, max: 60 });

  app.use("*", async (c, next) => {
    await next();
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "SAMEORIGIN");
    c.header("Content-Security-Policy", CSP);
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.post("/api/trips", (c) => {
    const ip = getClientIp(c.req.raw.headers);
    if (!createLimiter.allow(ip)) {
      return c.json({ error: "Too many trips created, try again later" }, 429);
    }

    const id = crypto.randomBytes(16).toString("base64url");
    try {
      createTripRecord(cfg.db, id, cfg.maxTrips);
      return c.json({ id }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to create trip" }, 507);
    }
  });

  app.get("/api/trips/:id", (c) => {
    const id = c.req.param("id");
    const trip = getTripState(cfg.db, id);
    if (!trip) return c.json({ error: "Trip not found" }, 404);

    const history = getHistoryRows(cfg.db, id).map((h) => ({
      seq: h.seq,
      op: JSON.parse(h.op_json),
      createdAt: h.created_at,
    }));

    return c.json({ trip, history });
  });

  app.delete("/api/trips/:id", (c) => {
    const id = c.req.param("id");
    const deleted = deleteTripRecord(cfg.db, id);
    if (!deleted) return c.json({ error: "Trip not found" }, 404);
    return c.json({ deleted: true });
  });

  app.post("/api/trips/:id/ops", async (c) => {
    const id = c.req.param("id");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }

    const op = parseOperation(body);
    if (!op) return c.json({ error: "Malformed operation" }, 400);

    try {
      const result = applyOperation(cfg.db, id, op);
      return c.json(result);
    } catch (err) {
      if (err instanceof OpError) {
        const status = err.message === "Trip not found" ? 404 : 400;
        return c.json({ error: err.message }, status);
      }
      return c.json({ error: "Internal error" }, 500);
    }
  });

  app.post("/api/resolve", async (c) => {
    const ip = getClientIp(c.req.raw.headers);
    if (!resolveLimiter.allow(ip)) {
      return c.json({ error: "Too many link requests, try again later" }, 429);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }

    const text =
      typeof body === "object" && body !== null && "text" in body && typeof body.text === "string"
        ? body.text
        : "";
    const extracted = extractGoogleMapsUrl(text);
    if (!extracted) {
      return c.json({ error: "No URL found in input" }, 400);
    }

    try {
      const resolvedUrl = await resolveUrl(extracted);
      const parsed = linkParser.parse(resolvedUrl);
      return c.json({ url: resolvedUrl, ...parsed });
    } catch (err) {
      const msg = err instanceof ResolverError || err instanceof Error ? err.message : "Failed to resolve link";
      return c.json({ error: msg }, 400);
    }
  });

  app.get("/api/geocode", async (c) => {
    const q = c.req.query("q")?.trim() ?? "";
    if (!q || q.length > 300) {
      return c.json({ error: "Query must be 1 to 300 characters" }, 400);
    }
    try {
      const results = await geocoder.search(q);
      return c.json({ results });
    } catch (err) {
      const msg = err instanceof ProviderError ? err.message : "Geocoding failed";
      return c.json({ error: msg }, 502);
    }
  });

  app.get("/api/link-preview", async (c) => {
    const ip = getClientIp(c.req.raw.headers);
    if (!resolveLimiter.allow(ip)) {
      return c.json({ error: "Rate limit exceeded" }, 429);
    }
    const rawUrl = c.req.query("url")?.trim() ?? "";
    if (!rawUrl || rawUrl.length > 2048) {
      return c.json({ error: "Invalid URL" }, 400);
    }
    try {
      const preview = await fetchLinkPreview(rawUrl);
      return c.json(preview);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to fetch preview" }, 400);
    }
  });

  app.get("/api/photos", async (c) => {
    const name = c.req.query("name")?.trim() ?? "";
    if (!name || name.length > 300) {
      return c.json({ error: "Name must be 1 to 300 characters" }, 400);
    }
    const latRaw = c.req.query("lat");
    const lngRaw = c.req.query("lng");
    const lat = latRaw !== undefined && latRaw !== "" ? Number(latRaw) : null;
    const lng = lngRaw !== undefined && lngRaw !== "" ? Number(lngRaw) : null;
    const result = await photos.getPhotos(
      name,
      lat !== null && Number.isFinite(lat) ? lat : null,
      lng !== null && Number.isFinite(lng) ? lng : null,
    );
    return c.json({ photos: result });
  });

  app.post("/api/route", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }
    const rawStops =
      typeof body === "object" && body !== null && "stops" in body && Array.isArray(body.stops)
        ? body.stops
        : null;
    if (!rawStops || rawStops.length > 200) {
      return c.json({ error: "Invalid stops array" }, 400);
    }
    const points = rawStops.filter(
      (s): s is { lat: number; lng: number } =>
        typeof s === "object" &&
        s !== null &&
        typeof (s as { lat?: unknown }).lat === "number" &&
        typeof (s as { lng?: unknown }).lng === "number" &&
        Number.isFinite((s as { lat: number }).lat) &&
        Number.isFinite((s as { lng: number }).lng),
    );
    if (points.length !== rawStops.length) {
      return c.json({ error: "All stops must have valid coordinates" }, 400);
    }
    try {
      const route = await router.route(points);
      return c.json(route);
    } catch (err) {
      const msg = err instanceof ProviderError ? err.message : "Routing failed";
      return c.json({ error: msg }, 502);
    }
  });

  return app;
}
