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

  it("builds exact place card URL when placeId and coordinates are present (/dir/ stops)", () => {
    expect(
      getStopMapsUrl({
        name: "MMU Cyberjaya",
        lat: 2.9277715,
        lng: 101.6419004,
        placeId: "0x31cdb6e4a9d3b7a1:0xd0f74e8ad10f1129",
      }),
    ).toBe(
      "https://www.google.com/maps/place/MMU%20Cyberjaya/@2.9277715,101.6419004,17z/data=!3m1!4b1!4m6!3m5!1s0x31cdb6e4a9d3b7a1:0xd0f74e8ad10f1129!8m2!3d2.9277715!4d101.6419004",
    );
  });

  it("searches by place name for search-added stops without placeId", () => {
    expect(getStopMapsUrl({ name: "KLCC Park", lat: 3.15, lng: 101.71 })).toBe(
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
