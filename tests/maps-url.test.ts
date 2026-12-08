import { describe, expect, it } from "vitest";
import { getStopMapsUrl } from "../src/shared/maps-url.js";
import { parseOperation } from "../src/shared/operations.js";

describe("getStopMapsUrl", () => {
  it("uses sourceUrl when present", () => {
    expect(
      getStopMapsUrl({
        name: "Main Place Mall",
        lat: 3.02632,
        lng: 101.5811466,
        sourceUrl: "https://maps.app.goo.gl/51cQwRK2iLuKLH4Z8",
      }),
    ).toBe("https://maps.app.goo.gl/51cQwRK2iLuKLH4Z8");
  });

  it("generates coordinate search URL for /dir/ or search-added stops", () => {
    expect(
      getStopMapsUrl({
        name: "MMU Cyberjaya",
        lat: 2.9277715,
        lng: 101.6419004,
      }),
    ).toBe("https://www.google.com/maps/search/?api=1&query=2.9277715,101.6419004");
  });

  it("falls back to name query when coordinates are null", () => {
    expect(getStopMapsUrl({ name: "KLCC Park", lat: null, lng: null })).toBe(
      "https://www.google.com/maps/search/?api=1&query=KLCC%20Park",
    );
  });

  it("rejects non-Google or javascript: sourceUrl in parseOperation", () => {
    const baseStop = {
      id: "s1",
      name: "Test",
      description: "",
      note: "",
      lat: 3.0,
      lng: 101.6,
      approximate: false,
    };
    expect(
      parseOperation({
        type: "addStop",
        stop: { ...baseStop, sourceUrl: "javascript:alert(1)" },
      }),
    ).toBeNull();
    expect(
      parseOperation({
        type: "addStop",
        stop: { ...baseStop, sourceUrl: "https://evil.com/phish" },
      }),
    ).toBeNull();
    expect(
      parseOperation({
        type: "addStop",
        stop: { ...baseStop, sourceUrl: "https://maps.app.goo.gl/51cQwRK2iLuKLH4Z8" },
      }),
    ).not.toBeNull();
  });
});
