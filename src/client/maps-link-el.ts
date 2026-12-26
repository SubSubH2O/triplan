import { getStopMapsUrl } from "../shared/maps-url.js";
import type { Stop } from "../shared/types.js";
import { createIcon } from "./icons.js";

/** Create a safe external-link anchor with an SVG icon pointing to Google Maps. */
export function createMapsLinkElement(stop: Stop, label?: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = getStopMapsUrl(stop);
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = "Open in Google Maps";
  a.setAttribute("aria-label", `Open ${stop.name} in Google Maps`);
  a.className = label ? "pin-popup-link" : "detail-circle-btn";

  a.appendChild(createIcon("externalLink", 14));
  if (label) {
    a.appendChild(document.createTextNode(` ${label}`));
  }
  a.addEventListener("click", (e) => e.stopPropagation());
  return a;
}
