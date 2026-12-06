import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/links.json" with { type: "json" };
import { linkParser } from "../src/parser/parse.js";

describe("linkParser", () => {
  it.each(fixtures)("parses fixture: $name", ({ resolvedUrl, expected }) => {
    expect(linkParser.parse(resolvedUrl)).toEqual(expected);
  });

  it("returns null coordinates for place link without !3d!4d (ignores @ center)", () => {
    const url = "https://www.google.com/maps/place/Starbucks/@3.1,101.6,15z";
    expect(linkParser.parse(url)).toEqual({
      kind: "place",
      stops: [{ name: "Starbucks", lat: null, lng: null }],
    });
  });

  it("handles /dir/ link with missing waypoint coordinates", () => {
    const url =
      "https://www.google.com/maps/dir/Start+Place/Typed+Free+Text/@3.0,101.6,12z/data=!4m7!4m6!1m5!1m1!1s0x1:0x2!2m2!1d101.675!2d2.995!1m0!3e0";
    expect(linkParser.parse(url)).toEqual({
      kind: "dir",
      stops: [
        { name: "Start Place", lat: 2.995, lng: 101.675, placeId: "0x1:0x2" },
        { name: "Typed Free Text", lat: null, lng: null },
      ],
    });
  });

  it("handles ?q= coordinate and name fallbacks", () => {
    expect(linkParser.parse("https://maps.google.com/?q=3.02632,101.5811466")).toEqual({
      kind: "place",
      stops: [{ name: "3.02632, 101.5811466", lat: 3.02632, lng: 101.5811466 }],
    });
    expect(linkParser.parse("https://maps.google.com/?q=KLCC+Park")).toEqual({
      kind: "place",
      stops: [{ name: "KLCC Park", lat: null, lng: null }],
    });
  });

  it("throws on invalid or unsupported URLs", () => {
    expect(() => linkParser.parse("not a url")).toThrow();
    expect(() => linkParser.parse("https://example.com/foo")).toThrow();
  });
});
