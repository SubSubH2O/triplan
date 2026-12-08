import { getStopMapsUrl } from "../shared/maps-url.js";
import type { Stop } from "../shared/types.js";

/** Create a safe external-link anchor with an SVG icon pointing to Google Maps. */
export function createMapsLinkElement(stop: Stop, label?: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = getStopMapsUrl(stop);
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = "Open in Google Maps";
  a.setAttribute("aria-label", `Open ${stop.name} in Google Maps`);
  a.className = label ? "pin-popup-link" : "icon-link";

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const path1 = document.createElementNS(svgNS, "path");
  path1.setAttribute("d", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6");
  const poly = document.createElementNS(svgNS, "polyline");
  poly.setAttribute("points", "15 3 21 3 21 9");
  const line = document.createElementNS(svgNS, "line");
  line.setAttribute("x1", "10");
  line.setAttribute("y1", "14");
  line.setAttribute("x2", "21");
  line.setAttribute("y2", "3");
  svg.append(path1, poly, line);

  a.appendChild(svg);
  if (label) {
    a.appendChild(document.createTextNode(` ${label}`));
  }
  a.addEventListener("click", (e) => e.stopPropagation());
  return a;
}
