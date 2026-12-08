import type { Stop } from "./types.js";

function extractCid(placeId: string | undefined): string | null {
  if (!placeId) return null;
  const parts = placeId.split(":");
  const hex = parts[1];
  if (!hex || !/^0x[0-9a-fA-F]+$/.test(hex)) return null;
  try {
    return BigInt(hex).toString(10);
  } catch {
    return null;
  }
}

/** Return the stop's Google Maps place URL (sourceUrl, ?cid= detail panel, or full-address search). */
export function getStopMapsUrl(
  stop: Pick<Stop, "name" | "description" | "lat" | "lng" | "placeId" | "sourceUrl">,
): string {
  if (stop.sourceUrl) {
    return stop.sourceUrl;
  }
  const cid = extractCid(stop.placeId);
  if (cid) {
    return `https://www.google.com/maps?cid=${cid}`;
  }
  const query = stop.description.trim() || stop.name;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}
