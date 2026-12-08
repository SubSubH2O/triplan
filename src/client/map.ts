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

  return {
    renderStops(stops: Stop[]) {
      for (const marker of markers.values()) {
        marker.remove();
      }
      markers.clear();

      const coords: [number, number][] = [];
      stops.forEach((stop, idx) => {
        if (stop.lat === null || stop.lng === null) return;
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
    },

    renderRoute(path: [number, number][]) {
      if (routeLine) {
        routeLine.remove();
        routeLine = null;
      }
      if (path.length >= 2) {
        routeLine = L.polyline(path, { color: "#2563eb", weight: 4, opacity: 0.85 }).addTo(map);
      }
    },

    focusStop(stopId: string) {
      const marker = markers.get(stopId);
      if (!marker) return;
      map.panTo(marker.getLatLng());
      marker.openPopup();
    },

    destroy() {
      map.remove();
    },
  };
}
