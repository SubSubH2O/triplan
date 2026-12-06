import { describe, expect, it } from "vitest";
import { extractGoogleMapsUrl } from "../src/parser/extract-url.js";

describe("extractGoogleMapsUrl", () => {
  it("extracts URL from mobile share text", () => {
    const pasted = "Main Place Mall\nhttps://maps.app.goo.gl/51cQwRK2iLuKLH4Z8";
    expect(extractGoogleMapsUrl(pasted)).toBe("https://maps.app.goo.gl/51cQwRK2iLuKLH4Z8");
  });

  it("strips trailing punctuation", () => {
    expect(extractGoogleMapsUrl("Check (https://maps.app.goo.gl/abc123).")).toBe(
      "https://maps.app.goo.gl/abc123",
    );
  });

  it("returns null when no URL is present", () => {
    expect(extractGoogleMapsUrl("Just some text")).toBeNull();
  });
});
