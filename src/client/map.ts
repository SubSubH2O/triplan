import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Stop } from "../shared/types.js";
import { createMapsLinkElement } from "./maps-link-el.js";

export interface MapCallbacks {
  onSelectStop: (stopId: string) => void;
  onDragPin: (stopId: string, lat: number, lng: number) => void;
}

export interface TripMap {
  renderStops(stops: Stop[]): void;
  renderRoute(path: [number, number][]): void;
  focusStop(stopId: string): void;
  invalidateSize(): void;
  destroy(): void;
}

export function createTripMap(container: HTMLElement, callbacks: MapCallbacks): TripMap {
  const map = L.map(container).setView([3.0, 101.6], 11);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  const markers = new Map<string, L.Marker>();
  let routeLine: L.Polyline | null = null;
  let fittedOnce = false;
  let currentStops: { id: string; num: number; name: string; lat: number; lng: number; approximate: boolean }[] = [];

  const edgeLayer = document.createElement("div");
  edgeLayer.className = "map-edge-pins";
  (container.parentElement ?? container).appendChild(edgeLayer);

  function updateEdgePins() {
    edgeLayer.innerHTML = "";
    const size = map.getSize();
    if (size.x <= 40 || size.y <= 40) return;

    const pad = 22;
    const cx = size.x / 2;
    const cy = size.y / 2;
    const halfW = Math.max(1, cx - pad);
    const halfH = Math.max(1, cy - pad);

    for (const stop of currentStops) {
      const pt = map.latLngToContainerPoint([stop.lat, stop.lng]);
      if (pt.x >= 0 && pt.x <= size.x && pt.y >= 0 && pt.y <= size.y) continue;

      const dx = pt.x - cx;
      const dy = pt.y - cy;
      const scale = Math.max(Math.abs(dx) / halfW, Math.abs(dy) / halfH, 1);
      const ex = cx + dx / scale;
      const ey = cy + dy / scale;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = stop.approximate ? "edge-pin approximate" : "edge-pin";
      btn.textContent = String(stop.num);
      btn.title = `Off-screen: ${stop.num}. ${stop.name} (click to jump)`;
      btn.style.left = `${ex}px`;
      btn.style.top = `${ey}px`;
      btn.addEventListener("click", () => {
        map.panTo([stop.lat, stop.lng]);
        markers.get(stop.id)?.openPopup();
        callbacks.onSelectStop(stop.id);
      });
      edgeLayer.appendChild(btn);
    }
  }

  map.on("move zoom resize", updateEdgePins);

  return {
    renderStops(stops: Stop[]) {
      for (const marker of markers.values()) {
        marker.remove();
      }
      markers.clear();
      currentStops = [];

      const coords: [number, number][] = [];
      stops.forEach((stop, idx) => {
        if (stop.lat === null || stop.lng === null) return;
        currentStops.push({
          id: stop.id,
          num: idx + 1,
          name: stop.name,
          lat: stop.lat,
          lng: stop.lng,
          approximate: stop.approximate,
        });
        const pos: [number, number] = [stop.lat, stop.lng];
        coords.push(pos);

        const iconEl = document.createElement("div");
        iconEl.className = stop.approximate ? "pin-marker approximate" : "pin-marker";
        iconEl.textContent = String(idx + 1);

        const icon = L.divIcon({
          html: iconEl,
          className: "",
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        });

        const marker = L.marker(pos, { icon, draggable: true }).addTo(map);
        marker.bindTooltip(`${idx + 1}. ${stop.name}`, { direction: "top", offset: [0, -14] });

        const popupEl = document.createElement("div");
        popupEl.className = "pin-popup";
        const title = document.createElement("strong");
        title.textContent = `${idx + 1}. ${stop.name}`;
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
          note.textContent = `Note: ${stop.note.trim()}`;
          popupEl.appendChild(note);
        }
        if (stop.approximate) {
          const hint = document.createElement("div");
          hint.className = "pin-popup-approx";
          hint.textContent = "Approximate location — drag pin to adjust";
          popupEl.appendChild(hint);
        }
        popupEl.appendChild(createMapsLinkElement(stop, "Open in Google Maps"));
        marker.bindPopup(popupEl);

        marker.on("click", () => callbacks.onSelectStop(stop.id));
        marker.on("dragend", () => {
          const ll = marker.getLatLng();
          callbacks.onDragPin(stop.id, Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6)));
        });

        markers.set(stop.id, marker);
      });

      if (!fittedOnce && coords.length > 0) {
        fittedOnce = true;
        if (coords.length === 1 && coords[0]) {
          map.setView(coords[0], 14);
        } else {
          map.fitBounds(L.latLngBounds(coords), { padding: [36, 36] });
        }
      }
      updateEdgePins();
    },

    renderRoute(path: [number, number][]) {
      if (routeLine) {
        routeLine.remove();
        routeLine = null;
      }
      if (path.length >= 2) {
        routeLine = L.polyline(path, { color: "#E05A47", weight: 4.5, opacity: 0.9 }).addTo(map);
      }
    },

    focusStop(stopId: string) {
      const marker = markers.get(stopId);
      if (!marker) return;
      map.panTo(marker.getLatLng());
      marker.openPopup();
    },

    invalidateSize() {
      map.invalidateSize();
      updateEdgePins();
    },

    destroy() {
      edgeLayer.remove();
      map.remove();
    },
  };
}
