import { describe, expect, it } from "vitest";
import { openDb } from "../src/server/db.js";
import { createApp } from "../src/server/app.js";
import { createRateLimiter } from "../src/server/limits.js";

describe("HTTP API", () => {
  it("sets Referrer-Policy: no-referrer and CSP headers", async () => {
    const db = openDb(":memory:");
    const app = createApp({ db });
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(res.headers.get("Content-Security-Policy")).toContain("https://tile.openstreetmap.org");
    db.close();
  });

  it("creates, loads, updates, and deletes a trip", async () => {
    const db = openDb(":memory:");
    const app = createApp({ db });

    const createRes = await app.request("/api/trips", { method: "POST" });
    expect(createRes.status).toBe(201);
    const { id } = (await createRes.json()) as { id: string };
    expect(id.length).toBeGreaterThanOrEqual(20);

    const opRes = await app.request(`/api/trips/${id}/ops`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "addStop",
        stop: {
          id: "s1",
          name: "Main Place Mall",
          description: "",
          note: "",
          lat: 3.02632,
          lng: 101.5811466,
          approximate: false,
        },
      }),
    });
    expect(opRes.status).toBe(200);

    const getRes = await app.request(`/api/trips/${id}`);
    expect(getRes.status).toBe(200);
    const data = (await getRes.json()) as { trip: { stops: { name: string }[] }; history: unknown[] };
    expect(data.trip.stops[0]?.name).toBe("Main Place Mall");
    expect(data.history).toHaveLength(1);

    const delRes = await app.request(`/api/trips/${id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    const afterDel = await app.request(`/api/trips/${id}`);
    expect(afterDel.status).toBe(404);
    db.close();
  });

  it("resolves and parses pasted mobile share text", async () => {
    const db = openDb(":memory:");
    const app = createApp({
      db,
      resolveUrl: async () =>
        "https://www.google.com/maps/place/Main+Place+Mall/@3.0152888,101.5934697,13.34z/data=!3m1!5s0x1:0x2!4m6!3m5!1s0x31cdb32fdd85d731:0x8d716a8b3eb18476!8m2!3d3.02632!4d101.5811466!16s%2Fg%2F11b6bpx463",
    });

    const res = await app.request("/api/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Main Place Mall\nhttps://maps.app.goo.gl/51cQwRK2iLuKLH4Z8" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { kind: string; stops: { name: string; lat: number; lng: number }[] };
    expect(body.kind).toBe("place");
    expect(body.stops[0]?.lat).toBe(3.02632);
    db.close();
  });

  it("enforces trip creation rate limit", async () => {
    const db = openDb(":memory:");
    const app = createApp({
      db,
      createLimiter: createRateLimiter({ windowMs: 60_000, max: 1 }),
    });

    expect((await app.request("/api/trips", { method: "POST" })).status).toBe(201);
    expect((await app.request("/api/trips", { method: "POST" })).status).toBe(429);
    db.close();
  });
});
