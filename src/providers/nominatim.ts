import { ProviderError, type GeoResult, type Geocoder } from "./types.js";

export interface NominatimConfig {
  baseUrl?: string;
  userAgent: string;
  minIntervalMs?: number;
  fetchFn?: typeof fetch;
}

interface NominatimItem {
  display_name?: string;
  lat?: string;
  lon?: string;
}

const MAX_CACHE_SIZE = 500;

/** Nominatim geocoder with 1 rps queue, in-memory cache, and identifying User-Agent. */
export function nominatim(cfg: NominatimConfig): Geocoder {
  const baseUrl = (cfg.baseUrl ?? "https://nominatim.openstreetmap.org").replace(/\/+$/, "");
  const minIntervalMs = cfg.minIntervalMs ?? 1000;
  const fetchFn = cfg.fetchFn ?? fetch;

  const cache = new Map<string, GeoResult[]>();
  let queue: Promise<void> = Promise.resolve();
  let lastRequestAt = 0;

  async function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const wait = lastRequestAt + minIntervalMs - Date.now();
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, wait));
      }
      lastRequestAt = Date.now();
      return fn();
    });
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  return {
    async search(query: string): Promise<GeoResult[]> {
      const key = query.trim().toLowerCase();
      if (!key) return [];

      const cached = cache.get(key);
      if (cached) return cached;

      return enqueue(async () => {
        const cachedInside = cache.get(key);
        if (cachedInside) return cachedInside;

        const url = `${baseUrl}/search?format=json&limit=5&accept-language=en&q=${encodeURIComponent(query.trim())}`;
        let res: Response;
        try {
          res = await fetchFn(url, {
            headers: {
              "User-Agent": cfg.userAgent,
              Accept: "application/json",
              "Accept-Language": "en",
            },
          });
        } catch (err) {
          throw new ProviderError(err instanceof Error ? err.message : "Geocoder network error");
        }

        if (!res.ok) {
          throw new ProviderError(`Geocoder returned ${res.status}`);
        }

        const data = (await res.json()) as NominatimItem[];
        const results: GeoResult[] = [];
        for (const item of data) {
          const lat = Number(item.lat);
          const lng = Number(item.lon);
          if (item.display_name && Number.isFinite(lat) && Number.isFinite(lng)) {
            results.push({ name: item.display_name, lat, lng });
          }
        }

        if (cache.size >= MAX_CACHE_SIZE) {
          cache.clear();
        }
        cache.set(key, results);
        return results;
      });
    },
  };
}
