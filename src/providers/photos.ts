export interface PlacePhoto {
  url: string;
  caption?: string;
}

export interface PhotoProvider {
  getPhotos(name: string, lat?: number | null, lng?: number | null): Promise<PlacePhoto[]>;
}

interface WikiPage {
  title?: string;
  thumbnail?: { source?: string };
  coordinates?: { lat?: number; lon?: number }[];
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp)(\?|$)/i;
const BAD_IMAGE_RE = /(flag_of|locator|map_of|_map\.|coat_of_arms|emblem|logo|icon|symbol)/i;
const MAX_TEXT_SEARCH_DISTANCE_M = 1500;
const GEOSEARCH_RADIUS_M = 250;

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "main",
  "shop",
  "store",
  "cafe",
  "bar",
  "hotel",
  "park",
  "station",
  "market",
  "temple",
  "shrine",
  "street",
  "alley",
  "restaurant",
  "japan",
  "tokyo",
  "kyoto",
  "osaka",
]);

function shortPlaceName(name: string): string {
  const first = name.split(",")[0]?.trim() ?? name.trim();
  return first.slice(0, 120);
}

function haversineMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function meaningfulTokens(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok));
}

function hasTokenOverlap(a: string, b: string): boolean {
  const setA = new Set(meaningfulTokens(a));
  if (setA.size === 0) return false;
  return meaningfulTokens(b).some((tok) => setA.has(tok));
}

/** Free geo-verified place photo fetcher using Wikipedia (no API key). */
export function createPhotoProvider(userAgent: string, fetchFn: typeof fetch = fetch): PhotoProvider {
  const cache = new Map<string, PlacePhoto[]>();

  async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
    try {
      const res = await fetchFn(url, {
        headers: { "User-Agent": userAgent, Accept: "application/json" },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      return (await res.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  return {
    async getPhotos(name: string, lat?: number | null, lng?: number | null): Promise<PlacePhoto[]> {
      const shortName = shortPlaceName(name);
      if (!shortName) return [];
      const hasCoords =
        typeof lat === "number" &&
        typeof lng === "number" &&
        Number.isFinite(lat) &&
        Number.isFinite(lng);
      const cacheKey = `${shortName.toLowerCase()}|${hasCoords ? lat.toFixed(4) : ""}|${hasCoords ? lng.toFixed(4) : ""}`;
      const cached = cache.get(cacheKey);
      if (cached) return cached;

      const photos: PlacePhoto[] = [];
      const seen = new Set<string>();
      const pushPhoto = (url: string | undefined, caption?: string) => {
        if (!url || seen.has(url) || !IMAGE_EXT_RE.test(url) || BAD_IMAGE_RE.test(url)) return;
        seen.add(url);
        photos.push(caption ? { url, caption } : { url });
      };

      // 1. Wikipedia text search with geo-verification (within 1.5 km when coords are known)
      const wpUrl =
        `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search` +
        `&gsrsearch=${encodeURIComponent(shortName)}&gsrlimit=5` +
        `&prop=pageimages|coordinates&piprop=thumbnail&pithumbsize=400`;
      const wpData = await fetchJson(wpUrl);
      const wpPages = (wpData?.query as { pages?: Record<string, WikiPage> } | undefined)?.pages;
      if (wpPages) {
        for (const page of Object.values(wpPages)) {
          const title = page.title ?? "";
          if (hasCoords) {
            const coord = page.coordinates?.[0];
            if (typeof coord?.lat !== "number" || typeof coord.lon !== "number") continue;
            if (haversineMeters(lat, lng, coord.lat, coord.lon) > MAX_TEXT_SEARCH_DISTANCE_M) continue;
          } else if (!hasTokenOverlap(shortName, title)) {
            continue;
          }
          pushPhoto(page.thumbnail?.source, page.title);
          if (photos.length >= 3) break;
        }
      }

      // 2. Fallback: Wikipedia geosearch within 250 m, requiring title token overlap
      if (hasCoords && photos.length === 0) {
        const geoUrl =
          `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=geosearch` +
          `&ggscoord=${lat}|${lng}&ggsradius=${GEOSEARCH_RADIUS_M}&ggslimit=6` +
          `&prop=pageimages|coordinates&piprop=thumbnail&pithumbsize=400`;
        const geoData = await fetchJson(geoUrl);
        const geoPages = (geoData?.query as { pages?: Record<string, WikiPage> } | undefined)?.pages;
        if (geoPages) {
          for (const page of Object.values(geoPages)) {
            if (!hasTokenOverlap(shortName, page.title ?? "")) continue;
            pushPhoto(page.thumbnail?.source, page.title);
            if (photos.length >= 3) break;
          }
        }
      }

      if (cache.size >= 500) cache.clear();
      cache.set(cacheKey, photos);
      return photos;
    },
  };
}
