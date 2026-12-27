import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { isBackupStop, type Stop } from "../shared/types.js";
import { createMapsLinkElement } from "./maps-link-el.js";

export interface MapCallbacks {
  onSelectStop: (stopId: string) => void;
  onHoverStop?: (stopId: string | null) => void;
  onMapClick?: () => void;
  onDragPin: (stopId: string, lat: number, lng: number) => void;
}

export interface TripMap {
  renderStops(stops: Stop[], opts?: { fit?: boolean; paddingLeftPx?: number }): void;
  renderRoute(path: [number, number][]): void;
  setActiveStop(stopId: string | null): void;
  setHoveredStop(stopId: string | null): void;
  focusStop(stopId: string, opts?: { offsetLeftPx?: number }): void;
  fitToStops(opts?: { paddingLeftPx?: number }): void;
  invalidateSize(): void;
  destroy(): void;
}

interface MarkerEntry {
  marker: L.Marker;
  signature: string;
}

function buildMarkerElement(
  num: number | null,
  stop: Stop,
  isActive: boolean,
  isHovered: boolean,
): HTMLDivElement {
  const el = document.createElement("div");
  const backup = isBackupStop(stop) || num === null;
  const classes = ["pin-marker"];
  if (stop.approximate) classes.push("approximate");
  if (backup) classes.push("backup");
  else if (stop.tag === "food") classes.push("food");
  if (isActive) classes.push("active");
  if (isHovered) classes.push("hovered");
  el.className = classes.join(" ");
  el.textContent = backup ? "•" : String(num);
  return el;
}

function buildTooltipElement(num: number | null, name: string, isBackup: boolean): HTMLSpanElement {
  const span = document.createElement("span");
  span.textContent = isBackup || num === null ? `${name} (Backup)` : `${num}. ${name}`;
  return span;
}

function buildPopupElement(num: number | null, stop: Stop): HTMLDivElement {
  const popupEl = document.createElement("div");
  popupEl.className = "pin-popup";
  const backup = isBackupStop(stop) || num === null;
  const title = document.createElement("strong");
  title.textContent = backup ? `${stop.name} (Backup)` : `${num}. ${stop.name}`;
  popupEl.appendChild(title);
  if (stop.description.trim()) {
    const desc = document.createElement("div");
    desc.className = "pin-popup-desc";
    desc.textContent = stop.description.trim();
    popupEl.appendChild(desc);
  }
  if (stop.note.trim()) {
    const note = document.createElement("div");
    note.className = "pin-popup-note";
    note.textContent = stop.note.trim();
    popupEl.appendChild(note);
  }
  if (stop.approximate) {
    const hint = document.createElement("div");
    hint.className = "pin-popup-approx";
    hint.textContent = "Approximate location — drag pin to adjust";
    popupEl.appendChild(hint);
  }
  popupEl.appendChild(createMapsLinkElement(stop, "Open in Google Maps"));
  return popupEl;
}

export function createTripMap(container: HTMLElement, callbacks: MapCallbacks): TripMap {
  const map = L.map(container, { zoomControl: false }).setView([3.139, 101.6869], 12);
  L.control.zoom({ position: "bottomright" }).addTo(map);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  const markers = new Map<string, MarkerEntry>();
  const edgePinPool = new Map<string, HTMLButtonElement>();
  let routeCasing: L.Polyline | null = null;
  let routeLine: L.Polyline | null = null;
  let fittedOnce = false;
  let lastPaddingLeftPx = 0;
  let activeStopId: string | null = null;
  let hoveredStopId: string | null = null;
  let edgeRafId: number | null = null;
  let currentStops: {
    id: string;
    num: number | null;
    name: string;
    lat: number;
    lng: number;
    approximate: boolean;
    backup: boolean;
    tag?: string;
  }[] = [];

  const edgeLayer = document.createElement("div");
  edgeLayer.className = "map-edge-pins";
  (container.parentElement ?? container).appendChild(edgeLayer);

  const prefersReducedMotion = () =>
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  function applyMarkerVisualState(stopId: string) {
    const entry = markers.get(stopId);
    if (!entry) return;
    const isActive = stopId === activeStopId;
    const isHovered = stopId === hoveredStopId;
    const isBackup = currentStops.find((s) => s.id === stopId)?.backup ?? false;
    entry.marker.setZIndexOffset(isActive ? 700 : isHovered ? 600 : isBackup ? 0 : 100);
    const el = entry.marker.getElement()?.querySelector(".pin-marker");
    if (el) {
      el.classList.toggle("active", isActive);
      el.classList.toggle("hovered", isHovered);
    }
  }

  function flushEdgePins() {
    edgeRafId = null;
    const size = map.getSize();
    if (size.x <= 40 || size.y <= 40) return;

    const pad = 24;
    const minVisibleX = Math.min(lastPaddingLeftPx, size.x - 120);
    const cx = (minVisibleX + size.x) / 2;
    const cy = size.y / 2;
    const halfW = Math.max(1, (size.x - minVisibleX) / 2 - pad);
    const halfH = Math.max(1, cy - pad);
    const seen = new Set<string>();

    for (const stop of currentStops) {
      const pt = map.latLngToContainerPoint([stop.lat, stop.lng]);
      if (pt.x >= minVisibleX && pt.x <= size.x && pt.y >= 0 && pt.y <= size.y) continue;

      seen.add(stop.id);
      const dx = pt.x - cx;
      const dy = pt.y - cy;
      const scale = Math.max(Math.abs(dx) / halfW, Math.abs(dy) / halfH, 1);
      const ex = Math.round(cx + dx / scale);
      const ey = Math.round(cy + dy / scale);

      let btn = edgePinPool.get(stop.id);
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.style.left = "0px";
        btn.style.top = "0px";
        const stopId = stop.id;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const target = currentStops.find((s) => s.id === stopId);
          if (target) {
            map.panTo([target.lat, target.lng], { animate: !prefersReducedMotion() });
            callbacks.onSelectStop(stopId);
          }
        });
        edgeLayer.appendChild(btn);
        edgePinPool.set(stop.id, btn);
      }

      const classes = ["edge-pin"];
      if (stop.approximate) classes.push("approximate");
      if (stop.backup) classes.push("backup");
      else if (stop.tag === "food") classes.push("food");
      btn.className = classes.join(" ");
      btn.textContent = stop.num === null ? "•" : String(stop.num);
      btn.title =
        stop.backup || stop.num === null
          ? `Off-screen backup: ${stop.name}`
          : `Off-screen: ${stop.num}. ${stop.name}`;
      btn.setAttribute(
        "aria-label",
        stop.backup || stop.num === null
          ? `Jump to backup stop: ${stop.name}`
          : `Jump to stop ${stop.num}: ${stop.name}`,
      );
      btn.style.transform = `translate3d(${ex}px, ${ey}px, 0) translate(-50%, -50%)`;
    }

    for (const [id, btn] of edgePinPool) {
      if (!seen.has(id)) {
        btn.remove();
        edgePinPool.delete(id);
      }
    }
  }

  function scheduleEdgePins() {
    if (edgeRafId !== null) return;
    edgeRafId = requestAnimationFrame(flushEdgePins);
  }

  function fitToCurrentStops(paddingLeftPx = lastPaddingLeftPx) {
    if (currentStops.length === 0) return;
    if (currentStops.length === 1 && currentStops[0]) {
      map.setView([currentStops[0].lat, currentStops[0].lng], 14, { animate: !prefersReducedMotion() });
      if (paddingLeftPx > 0) {
        map.panBy([-paddingLeftPx / 2, 0], { animate: false });
      }
      return;
    }
    const bounds = L.latLngBounds(currentStops.map((s) => [s.lat, s.lng] as [number, number]));
    map.fitBounds(bounds, {
      paddingTopLeft: [paddingLeftPx + 40, 48],
      paddingBottomRight: [48, 48],
      maxZoom: 15,
      animate: !prefersReducedMotion(),
    });
  }

  map.on("move zoom resize", scheduleEdgePins);
  map.on("click", () => callbacks.onMapClick?.());

  return {
    renderStops(stops: Stop[], opts?: { fit?: boolean; paddingLeftPx?: number }) {
      if (opts?.paddingLeftPx !== undefined) {
        lastPaddingLeftPx = opts.paddingLeftPx;
      }
      const nextIds = new Set<string>();
      currentStops = [];
      let num = 0;

      for (const stop of stops) {
        if (stop.lat === null || stop.lng === null) continue;
        const backup = isBackupStop(stop);
        const stopNum = backup ? null : ++num;
        nextIds.add(stop.id);
        currentStops.push({
          id: stop.id,
          num: stopNum,
          name: stop.name,
          lat: stop.lat,
          lng: stop.lng,
          approximate: stop.approximate,
          backup,
          ...(stop.tag ? { tag: stop.tag } : {}),
        });

        const signature = `${stopNum ?? "b"}|${backup ? 1 : 0}|${stop.lat}|${stop.lng}|${stop.name}|${stop.description}|${stop.note}|${stop.approximate}|${stop.tag ?? ""}|${stop.sourceUrl ?? ""}|${stop.linkUrl ?? ""}`;
        const existing = markers.get(stop.id);
        if (existing && existing.signature === signature) {
          applyMarkerVisualState(stop.id);
          continue;
        }

        const pos: [number, number] = [stop.lat, stop.lng];
        const isActive = stop.id === activeStopId;
        const isHovered = stop.id === hoveredStopId;
        const size = backup ? 24 : 28;
        const icon = L.divIcon({
          html: buildMarkerElement(stopNum, stop, isActive, isHovered),
          className: "",
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2],
        });

        if (existing) {
          existing.marker.setLatLng(pos);
          existing.marker.setIcon(icon);
          existing.marker.setTooltipContent(buildTooltipElement(stopNum, stop.name, backup));
          existing.marker.setPopupContent(buildPopupElement(stopNum, stop));
          existing.signature = signature;
          applyMarkerVisualState(stop.id);
        } else {
          const marker = L.marker(pos, {
            icon,
            draggable: true,
            zIndexOffset: isActive ? 700 : isHovered ? 600 : backup ? 0 : 100,
          }).addTo(map);
          marker.bindTooltip(buildTooltipElement(stopNum, stop.name, backup), {
            direction: "top",
            offset: [0, backup ? -12 : -14],
          });
          marker.bindPopup(buildPopupElement(stopNum, stop));

          const stopId = stop.id;
          marker.on("click", (e) => {
            L.DomEvent.stopPropagation(e);
            callbacks.onSelectStop(stopId);
          });
          marker.on("mouseover", () => callbacks.onHoverStop?.(stopId));
          marker.on("mouseout", () => callbacks.onHoverStop?.(null));
          marker.on("dragend", () => {
            const ll = marker.getLatLng();
            callbacks.onDragPin(stopId, Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6)));
          });

          markers.set(stop.id, { marker, signature });
        }
      }

      for (const [id, entry] of markers) {
        if (!nextIds.has(id)) {
          entry.marker.remove();
          markers.delete(id);
        }
      }

      if ((opts?.fit || !fittedOnce) && currentStops.length > 0) {
        fittedOnce = true;
        fitToCurrentStops();
      }
      scheduleEdgePins();
    },

    renderRoute(path: [number, number][]) {
      if (routeCasing) {
        routeCasing.remove();
        routeCasing = null;
      }
      if (routeLine) {
        routeLine.remove();
        routeLine = null;
      }
      if (path.length >= 2) {
        routeCasing = L.polyline(path, {
          color: "#ffffff",
          weight: 7.5,
          opacity: 0.92,
          lineCap: "round",
          lineJoin: "round",
          interactive: false,
        }).addTo(map);
        routeLine = L.polyline(path, {
          color: "#09090b",
          weight: 4,
          opacity: 0.9,
          lineCap: "round",
          lineJoin: "round",
          interactive: false,
        }).addTo(map);
      }
    },

    setActiveStop(stopId: string | null) {
      const prev = activeStopId;
      activeStopId = stopId;
      if (prev) applyMarkerVisualState(prev);
      if (stopId) applyMarkerVisualState(stopId);
    },

    setHoveredStop(stopId: string | null) {
      const prev = hoveredStopId;
      hoveredStopId = stopId;
      if (prev) {
        applyMarkerVisualState(prev);
        if (prev !== stopId) markers.get(prev)?.marker.closeTooltip();
      }
      if (stopId) {
        applyMarkerVisualState(stopId);
        markers.get(stopId)?.marker.openTooltip();
      }
    },

    focusStop(stopId: string, opts?: { offsetLeftPx?: number }) {
      const entry = markers.get(stopId);
      if (!entry) return;
      const ll = entry.marker.getLatLng();
      const offset = opts?.offsetLeftPx ?? 0;
      if (offset > 0) {
        const pt = map.latLngToContainerPoint(ll);
        const target = map.containerPointToLatLng([pt.x - offset / 2, pt.y]);
        map.panTo(target, { animate: !prefersReducedMotion() });
      } else {
        map.panTo(ll, { animate: !prefersReducedMotion() });
      }
    },

    fitToStops(opts?: { paddingLeftPx?: number }) {
      if (opts?.paddingLeftPx !== undefined) {
        lastPaddingLeftPx = opts.paddingLeftPx;
      }
      fitToCurrentStops(lastPaddingLeftPx);
    },

    invalidateSize() {
      map.invalidateSize();
      scheduleEdgePins();
    },

    destroy() {
      if (edgeRafId !== null) cancelAnimationFrame(edgeRafId);
      markers.clear();
      edgePinPool.clear();
      edgeLayer.remove();
      map.remove();
    },
  };
}
