import type { Stop } from "./types.js";

/** Return the stop's Google Maps place URL (sourceUrl, exact placeId card, or name search). */
export function getStopMapsUrl(
  stop: Pick<Stop, "name" | "lat" | "lng" | "placeId" | "sourceUrl">,
): string {
  if (stop.sourceUrl) {
    return stop.sourceUrl;
  }
  if (stop.placeId && stop.lat !== null && stop.lng !== null) {
    return `https://www.google.com/maps/place/${encodeURIComponent(stop.name)}/@${stop.lat},${stop.lng},17z/data=!3m1!4b1!4m6!3m5!1s${stop.placeId}!8m2!3d${stop.lat}!4d${stop.lng}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(stop.name)}`;
}
