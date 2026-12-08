import { describe, expect, it } from "vitest";
import { getStopMapsUrl } from "../src/shared/maps-url.js";
import { parseOperation } from "../src/shared/operations.js";

describe("getStopMapsUrl", () => {
  it("uses sourceUrl when present", () => {
    expect(
      getStopMapsUrl({
        name: "Main Place Mall",
        description: "",
        lat: 3.02632,
        lng: 101.5811466,
        sourceUrl: "https://maps.app.goo.gl/51cQwRK2iLuKLH4Z8",
      }),
    ).toBe("https://maps.app.goo.gl/51cQwRK2iLuKLH4Z8");
  });

  it("builds ?cid= URL when placeId is present (/dir/ stops)", () => {
    expect(
      getStopMapsUrl({
        name: "MMU Cyberjaya",
        description: "",
        lat: 2.9277715,
        lng: 101.6419004,
        placeId: "0x31cdb6e4a9d3b7a1:0xd0f74e8ad10f1129",
      }),
    ).toBe("https://www.google.com/maps?cid=15057590237256421673");
  });

  it("uses full description when available for search-added stops without placeId", () => {
    expect(
      getStopMapsUrl({
        name: "KLCC Park",
        description: "KLCC Park, Kuala Lumpur City Centre, 50088 Kuala Lumpur",
        lat: 3.15,
        lng: 101.71,
      }),
    ).toBe(
      "https://www.google.com/maps/search/?api=1&query=KLCC%20Park%2C%20Kuala%20Lumpur%20City%20Centre%2C%2050088%20Kuala%20Lumpur",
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
