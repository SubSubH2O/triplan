import type { Stop } from "./types.js";

/** Return the stop's original Google Maps URL if present, otherwise generate a Google Maps search URL. */
export function getStopMapsUrl(stop: Pick<Stop, "name" | "lat" | "lng" | "sourceUrl">): string {
  if (stop.sourceUrl) {
    return stop.sourceUrl;
  }
  if (stop.lat !== null && stop.lng !== null) {
    return `https://www.google.com/maps/search/?api=1&query=${stop.lat},${stop.lng}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(stop.name)}`;
}
