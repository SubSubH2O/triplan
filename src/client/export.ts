import type { Stop } from "../shared/types.js";

const MAX_WAYPOINTS_PER_LINK = 9;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-!|>])/g, "\\$1");
}

function formatStopForMapsUrl(stop: Stop): string {
  if (stop.lat !== null && stop.lng !== null) {
    return `${stop.lat},${stop.lng}`;
  }
  return encodeURIComponent(stop.name);
}

/** Build Google Maps /dir/ URLs split into chunks of at most 9 waypoints with 1-stop overlap. */
export function buildGoogleMapsRouteLinks(stops: Stop[]): string[] {
  if (stops.length < 2) return [];
  const links: string[] = [];
  let start = 0;
  while (start < stops.length - 1) {
    const end = Math.min(start + MAX_WAYPOINTS_PER_LINK, stops.length);
    const slice = stops.slice(start, end);
    const segments = slice.map(formatStopForMapsUrl).join("/");
    links.push(`https://www.google.com/maps/dir/${segments}`);
    if (end === stops.length) break;
    start = end - 1;
  }
  return links;
}

/** Generate a safe Markdown trip summary with escaped user text and Google Maps links. */
export function buildMarkdownPlan(stops: Stop[]): string {
  const lines: string[] = ["# Triplan Itinerary", ""];
  stops.forEach((s, idx) => {
    lines.push(`## ${idx + 1}. ${escapeMarkdown(s.name)}`);
    if (s.description.trim()) {
      lines.push(escapeMarkdown(s.description.trim()));
    }
    if (s.note.trim()) {
      lines.push(`Note: ${escapeMarkdown(s.note.trim())}`);
    }
    if (s.lat !== null && s.lng !== null) {
      lines.push(`Coordinates: ${s.lat}, ${s.lng}${s.approximate ? " (approximate)" : ""}`);
    }
    lines.push("");
  });

  const routeLinks = buildGoogleMapsRouteLinks(stops);
  if (routeLinks.length > 0) {
    lines.push("## Google Maps Route", "");
    routeLinks.forEach((link, idx) => {
      const label = routeLinks.length === 1 ? "Open route in Google Maps" : `Open part ${idx + 1} in Google Maps`;
      lines.push(`- [${label}](${link})`);
    });
  }

  return lines.join("\n");
}

/** Generate an escaped standalone HTML document suitable for printing or saving as PDF. */
export function buildPrintableHtml(stops: Stop[]): string {
  const items = stops
    .map((s, idx) => {
      const desc = s.description.trim() ? `<p>${escapeHtml(s.description.trim())}</p>` : "";
      const note = s.note.trim() ? `<p><strong>Note:</strong> ${escapeHtml(s.note.trim())}</p>` : "";
      const coords =
        s.lat !== null && s.lng !== null
          ? `<p><small>${s.lat}, ${s.lng}${s.approximate ? " (approximate)" : ""}</small></p>`
          : "";
      return `<li><h2>${idx + 1}. ${escapeHtml(s.name)}</h2>${desc}${note}${coords}</li>`;
    })
    .join("");

  const routeLinks = buildGoogleMapsRouteLinks(stops)
    .map((link, idx, all) => {
      const label = all.length === 1 ? "Open full route in Google Maps" : `Open route part ${idx + 1}`;
      return `<li><a href="${escapeHtml(link)}">${escapeHtml(label)}</a></li>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Triplan Export</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 720px; margin: 32px auto; padding: 0 16px; color: #111; }
    ol { padding-left: 20px; }
    li { margin-bottom: 16px; }
    h2 { margin: 0 0 4px; font-size: 18px; }
    p { margin: 4px 0; white-space: pre-wrap; }
    @media print { a { color: #000; } }
  </style>
</head>
<body>
  <h1>Triplan Itinerary</h1>
  <ol>${items}</ol>
  ${routeLinks ? `<h2>Google Maps Links</h2><ul>${routeLinks}</ul>` : ""}
</body>
</html>`;
}
