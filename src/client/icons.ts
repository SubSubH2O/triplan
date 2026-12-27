const SVG_NS = "http://www.w3.org/2000/svg";

type IconName =
  | "grip"
  | "undo"
  | "share"
  | "export"
  | "map"
  | "list"
  | "trash"
  | "note"
  | "sort"
  | "chevronDown"
  | "pin"
  | "plus"
  | "close"
  | "arrowUp"
  | "arrowDown"
  | "route"
  | "search"
  | "calendar"
  | "check"
  | "externalLink"
  | "copy"
  | "transfer";

const ICON_PATHS: Record<IconName, string[]> = {
  grip: [
    "M9 5h.01",
    "M9 12h.01",
    "M9 19h.01",
    "M15 5h.01",
    "M15 12h.01",
    "M15 19h.01",
  ],
  undo: ["M3 7v6h6", "M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"],
  share: [
    "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
    "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  ],
  export: [
    "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
    "M7 10l5 5 5-5",
    "M12 15V3",
  ],
  map: [
    "M1 6v16l7-4 8 4 7-4V2l-7 4-8-4-7 4z",
    "M8 2v16",
    "M16 6v16",
  ],
  list: [
    "M8 6h13",
    "M8 12h13",
    "M8 18h13",
    "M3 6h.01",
    "M3 12h.01",
    "M3 18h.01",
  ],
  trash: [
    "M3 6h18",
    "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6",
    "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
  ],
  note: [
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
    "M14 2v6h6",
    "M16 13H8",
    "M16 17H8",
  ],
  sort: ["M3 6h18", "M7 12h10", "M11 18h2"],
  chevronDown: ["M6 9l6 6 6-6"],
  pin: [
    "M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z",
    "M12 10m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  ],
  plus: ["M12 5v14", "M5 12h14"],
  close: ["M18 6L6 18", "M6 6l12 12"],
  arrowUp: ["M12 19V5", "M5 12l7-7 7 7"],
  arrowDown: ["M12 5v14", "M19 12l-7 7-7-7"],
  route: [
    "M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    "M18 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    "M8 17h5a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h5",
  ],
  search: [
    "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
    "M21 21l-4.35-4.35",
  ],
  calendar: [
    "M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z",
    "M16 2v4",
    "M8 2v4",
    "M3 10h18",
  ],
  check: ["M20 6L9 17l-5-5"],
  externalLink: [
    "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
    "M15 3h6v6",
    "M10 14L21 3",
  ],
  copy: [
    "M9 9h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2z",
    "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
  ],
  transfer: [
    "M17 3l4 4-4 4",
    "M21 7H9",
    "M7 21l-4-4 4-4",
    "M3 17h12",
  ],
};

/** Create a crisp 1.75px-stroke inline SVG icon. */
export function createIcon(name: IconName, size = 15): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", name === "grip" ? "2.5" : "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");

  for (const d of ICON_PATHS[name]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}
