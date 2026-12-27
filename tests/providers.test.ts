import { describe, expect, it } from "vitest";
import { nominatim } from "../src/providers/nominatim.js";
import { chunkStops, osrm } from "../src/providers/osrm.js";
import { photon } from "../src/providers/photon.js";
import { createPhotoProvider } from "../src/providers/photos.js";
import { ProviderError } from "../src/providers/types.js";

describe("nominatim", () => {
  it("sends User-Agent, caches results, and serializes requests", async () => {
    let calls = 0;
    let seenUa = "";
    const geocoder = nominatim({
      userAgent: "TriplanTest/1.0 (test@example.com)",
      minIntervalMs: 10,
      fetchFn: async (_url, init) => {
        calls++;
        seenUa = (init?.headers as Record<string, string>)["User-Agent"] ?? "";
        return new Response(JSON.stringify([{ display_name: "KLCC", lat: "3.15", lon: "101.71" }]), {
          status: 200,
        });
      },
    });

    const r1 = await geocoder.search("KLCC");
    const r2 = await geocoder.search("klcc");
    expect(r1).toEqual([{ name: "KLCC", lat: 3.15, lng: 101.71 }]);
    expect(r2).toEqual(r1);
    expect(calls).toBe(1);
    expect(seenUa).toBe("TriplanTest/1.0 (test@example.com)");
  });

  it("throws ProviderError on non-200 response", async () => {
    const geocoder = nominatim({
      userAgent: "TriplanTest/1.0",
      minIntervalMs: 0,
      fetchFn: async () => new Response("rate limited", { status: 429 }),
    });
    await expect(geocoder.search("test")).rejects.toThrow(ProviderError);
  });
});

describe("osrm", () => {
  it("chunks long routes with 1-point overlap and merges geometry", async () => {
    const pts = [
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
      { lat: 3, lng: 3 },
      { lat: 4, lng: 4 },
    ];
    expect(chunkStops(pts, 3)).toEqual([
      [pts[0], pts[1], pts[2]],
      [pts[2], pts[3]],
    ]);

    const router = osrm({
      maxWaypointsPerChunk: 3,
      fetchFn: async (url) => {
        const isFirst = String(url).includes("1,1;2,2;3,3");
        return new Response(
          JSON.stringify({
            code: "Ok",
            routes: [
              {
                distance: 1000,
                duration: 60,
                geometry: {
                  coordinates: isFirst
                    ? [
                        [1, 1],
                        [2, 2],
                        [3, 3],
                      ]
                    : [
                        [3, 3],
                        [4, 4],
                      ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    const route = await router.route(pts);
    expect(route).toEqual({
      path: [
        [1, 1],
        [2, 2],
        [3, 3],
        [4, 4],
      ],
      distanceMeters: 2000,
      durationSeconds: 120,
    });
  });

  it("fails all-or-nothing if any chunk errors", async () => {
    let call = 0;
    const router = osrm({
      maxWaypointsPerChunk: 2,
      fetchFn: async () => {
        call++;
        if (call === 2) return new Response("error", { status: 503 });
        return new Response(
          JSON.stringify({
            code: "Ok",
            routes: [{ distance: 100, duration: 10, geometry: { coordinates: [[1, 1], [2, 2]] } }],
          }),
          { status: 200 },
        );
      },
    });

    await expect(
      router.route([
        { lat: 1, lng: 1 },
        { lat: 2, lng: 2 },
        { lat: 3, lng: 3 },
      ]),
    ).rejects.toThrow(ProviderError);
  });

  it("parses Photon GeoJSON results", async () => {
    const geo = photon({
      userAgent: "TriplanTest/1.0",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [101.71, 3.15] },
                properties: { name: "KLCC", city: "Kuala Lumpur", country: "Malaysia" },
              },
            ],
          }),
          { status: 200 },
        ),
    });
    const res = await geo.search("klcc");
    expect(res).toEqual([{ name: "KLCC, Kuala Lumpur, Malaysia", lat: 3.15, lng: 101.71 }]);
  });

  it("fetches geo-verified Wikipedia thumbnails and rejects far-away matches", async () => {
    const photos = createPhotoProvider("TriplanTest/1.0", async (url) => {
      const u = String(url);
      if (u.includes("generator=search")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "1": {
                  title: "Yasaka Shrine",
                  coordinates: [{ lat: 35.0037, lon: 135.7785 }],
                  thumbnail: { source: "https://upload.wikimedia.org/yasaka.jpg" },
                },
                "2": {
                  title: "Yasaka Far Away",
                  coordinates: [{ lat: 35.68, lon: 139.76 }],
                  thumbnail: { source: "https://upload.wikimedia.org/wrong.jpg" },
                },
                "3": {
                  title: "Yasaka Map",
                  coordinates: [{ lat: 35.0038, lon: 135.7784 }],
                  thumbnail: { source: "https://upload.wikimedia.org/yasaka_map.png" },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ query: { pages: {} } }), { status: 200 });
    });

    const list = await photos.getPhotos("Yasaka Shrine, Kyoto", 35.0037, 135.7785);
    expect(list).toEqual([{ url: "https://upload.wikimedia.org/yasaka.jpg", caption: "Yasaka Shrine" }]);
  });

  it("falls back to geosearch only when title tokens match and skips unrelated nearby landmarks", async () => {
    const photos = createPhotoProvider("TriplanTest/1.0", async (url) => {
      const u = String(url);
      if (u.includes("generator=search")) {
        return new Response(JSON.stringify({ query: { pages: {} } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          query: {
            pages: {
              "10": {
                title: "Yasaka Shrine",
                thumbnail: { source: "https://upload.wikimedia.org/yasaka.jpg" },
              },
              "11": {
                title: "Gion Tsujiri",
                thumbnail: { source: "https://upload.wikimedia.org/tsujiri.jpg" },
              },
            },
          },
        }),
        { status: 200 },
      );
    });

    const matched = await photos.getPhotos("Gion Tsujiri Main Shop", 35.0037, 135.7751);
    expect(matched).toEqual([{ url: "https://upload.wikimedia.org/tsujiri.jpg", caption: "Gion Tsujiri" }]);

    const unmatched = await photos.getPhotos("Random Ramen Joint", 35.0037, 135.7785);
    expect(unmatched).toEqual([]);
  });

  it("requires title token overlap when coordinates are omitted", async () => {
    const photos = createPhotoProvider("TriplanTest/1.0", async () =>
      new Response(
        JSON.stringify({
          query: {
            pages: {
              "1": {
                title: "Petronas Towers",
                thumbnail: { source: "https://upload.wikimedia.org/a.jpg" },
              },
              "2": {
                title: "Unrelated Article",
                thumbnail: { source: "https://upload.wikimedia.org/b.jpg" },
              },
            },
          },
        }),
        { status: 200 },
      ),
    );
    const list = await photos.getPhotos("Petronas Towers, KL");
    expect(list).toEqual([{ url: "https://upload.wikimedia.org/a.jpg", caption: "Petronas Towers" }]);
  });
});
