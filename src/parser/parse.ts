import { QUERY_COORD_REGEX, URL_PATTERNS, type UrlPattern } from "./url-patterns.js";

export interface ParsedStop {
  name: string;
  lat: number | null;
  lng: number | null;
  placeId?: string;
}

export interface ParseResult {
  kind: "place" | "dir";
  stops: ParsedStop[];
}

export interface LinkParser {
  parse(url: string): ParseResult;
}

function decodeSegment(raw: string): string {
  const spaced = raw.replace(/\+/g, " ");
  try {
    return decodeURIComponent(spaced).trim();
  } catch {
    return spaced.trim();
  }
}

function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parsePlace(url: URL, pattern: UrlPattern): ParseResult | null {
  const pathMatch = url.pathname.match(pattern.pathRegex);
  if (!pathMatch || !pathMatch[1]) return null;

  const name = decodeSegment(pathMatch[1]);
  if (!name) return null;

  const full = url.pathname + url.search;
  const coordMatch = pattern.pinCoordRegex ? full.match(pattern.pinCoordRegex) : null;
  const lat = parseNumber(coordMatch?.[1]);
  const lng = parseNumber(coordMatch?.[2]);

  const placeIdMatch = pattern.placeIdRegex ? full.match(pattern.placeIdRegex) : null;
  const stop: ParsedStop = { name, lat, lng };
  if (placeIdMatch?.[1]) {
    stop.placeId = placeIdMatch[1];
  }

  return { kind: "place", stops: [stop] };
}

function parseDir(url: URL, pattern: UrlPattern): ParseResult | null {
  const pathMatch = url.pathname.match(pattern.pathRegex);
  if (!pathMatch || !pathMatch[1]) return null;

  const rawSegments = pathMatch[1].split("/").filter((s) => s.length > 0 && !s.startsWith("@") && !s.startsWith("data="));
  if (rawSegments.length === 0) return null;

  const full = url.pathname + url.search;
  const dataMatch = pattern.dirRouteDataRegex ? full.match(pattern.dirRouteDataRegex) : null;
  const blocks =
    dataMatch?.[1] && pattern.dirWaypointSplitRegex
      ? dataMatch[1].split(pattern.dirWaypointSplitRegex).filter((b) => b.startsWith("!1m"))
      : [];

  const stops: ParsedStop[] = rawSegments.map((seg, i) => {
    const name = decodeSegment(seg);
    const block = blocks[i] ?? "";
    const coordMatch = pattern.dirWaypointCoordRegex ? block.match(pattern.dirWaypointCoordRegex) : null;
    const lng = parseNumber(coordMatch?.[1]);
    const lat = parseNumber(coordMatch?.[2]);
    const placeIdMatch = pattern.placeIdRegex ? block.match(pattern.placeIdRegex) : null;

    const stop: ParsedStop = { name, lat, lng };
    if (placeIdMatch?.[1]) {
      stop.placeId = placeIdMatch[1];
    }
    return stop;
  });

  return { kind: "dir", stops };
}

function parseQueryFallback(url: URL): ParseResult | null {
  const q = url.searchParams.get("q") ?? url.searchParams.get("query");
  if (!q) return null;

  const trimmed = q.trim();
  if (!trimmed) return null;

  const coordMatch = trimmed.match(QUERY_COORD_REGEX);
  if (coordMatch) {
    const lat = parseNumber(coordMatch[1]);
    const lng = parseNumber(coordMatch[2]);
    if (lat !== null && lng !== null) {
      return { kind: "place", stops: [{ name: `${lat}, ${lng}`, lat, lng }] };
    }
  }

  return { kind: "place", stops: [{ name: trimmed, lat: null, lng: null }] };
}

/** Create a LinkParser facade backed by data-driven patterns. */
export function createLinkParser(patterns: UrlPattern[] = URL_PATTERNS): LinkParser {
  return {
    parse(rawUrl: string): ParseResult {
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        throw new Error("Invalid URL");
      }

      for (const pattern of patterns) {
        const result = pattern.kind === "place" ? parsePlace(url, pattern) : parseDir(url, pattern);
        if (result) return result;
      }

      const fallback = parseQueryFallback(url);
      if (fallback) return fallback;

      throw new Error("Unsupported Google Maps link format");
    },
  };
}

export const linkParser = createLinkParser();
