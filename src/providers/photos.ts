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
  imageinfo?: { thumburl?: string; url?: string }[];
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp)(\?|$)/i;

function shortPlaceName(name: string): string {
  const first = name.split(",")[0]?.trim() ?? name.trim();
  return first.slice(0, 120);
}

/** Free place photo fetcher using Wikipedia + Wikimedia Commons (no API key). */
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
      const cacheKey = `${shortName.toLowerCase()}|${lat ?? ""}|${lng ?? ""}`;
      const cached = cache.get(cacheKey);
      if (cached) return cached;

      const photos: PlacePhoto[] = [];
      const seen = new Set<string>();
      const pushPhoto = (url: string | undefined, caption?: string) => {
        if (!url || seen.has(url) || !IMAGE_EXT_RE.test(url)) return;
        seen.add(url);
        photos.push(caption ? { url, caption } : { url });
      };

      // 1. Wikipedia search thumbnails for the place name
      const wpUrl =
        `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search` +
        `&gsrsearch=${encodeURIComponent(shortName)}&gsrlimit=3&prop=pageimages&piprop=thumbnail&pithumbsize=400`;
      const wpData = await fetchJson(wpUrl);
      const wpPages = (wpData?.query as { pages?: Record<string, WikiPage> } | undefined)?.pages;
      if (wpPages) {
        for (const page of Object.values(wpPages)) {
          pushPhoto(page.thumbnail?.source, page.title);
          if (photos.length >= 3) break;
        }
      }

      // 2. Wikimedia Commons image search to fill up to 3 photos
      if (photos.length < 3) {
        const cmUrl =
          `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search` +
          `&gsrnamespace=6&gsrsearch=${encodeURIComponent(shortName)}&gsrlimit=4&prop=imageinfo&iiprop=url&iiurlwidth=400`;
        const cmData = await fetchJson(cmUrl);
        const cmPages = (cmData?.query as { pages?: Record<string, WikiPage> } | undefined)?.pages;
        if (cmPages) {
          for (const page of Object.values(cmPages)) {
            const info = page.imageinfo?.[0];
            pushPhoto(info?.thumburl ?? info?.url, page.title?.replace(/^File:/, ""));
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
