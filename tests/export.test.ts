import { describe, expect, it } from "vitest";
import { buildGoogleMapsRouteLinks, buildMarkdownPlan, buildPrintableHtml } from "../src/client/export.js";
import type { Stop } from "../src/shared/types.js";

function makeStops(count: number): Stop[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `s-${i}`,
    name: `Stop ${i + 1}`,
    description: "",
    note: "",
    lat: 3 + i * 0.01,
    lng: 101 + i * 0.01,
    approximate: false,
  }));
}

describe("export", () => {
  it("splits Google Maps route links at 9 waypoints with 1-stop overlap", () => {
    const links = buildGoogleMapsRouteLinks(makeStops(11));
    expect(links).toHaveLength(2);
    expect(links[0]).toContain("3,101");
    expect(links[0]).toContain("3.08,101.08");
    expect(links[1]).toContain("3.08,101.08");
    expect(links[1]).toContain("3.1,101.1");
  });

  it("escapes hostile HTML and Markdown in stop names and notes", () => {
    const hostile: Stop[] = [
      {
        id: "h1",
        name: `<script>alert(1)</script> [click](javascript:alert(1))`,
        description: `<img src=x onerror=alert(1)>`,
        note: `<b>bold</b>`,
        lat: 3.0,
        lng: 101.6,
        approximate: false,
      },
    ];

    const html = buildPrintableHtml(hostile);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    const md = buildMarkdownPlan(hostile);
    expect(md).toContain("\\[click\\]\\(javascript:alert\\(1\\)\\)");
  });
});
