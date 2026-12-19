import { ProviderError, type GeoResult, type Geocoder } from "./types.js";

export interface PhotonConfig {
  baseUrl?: string;
  userAgent: string;
  fetchFn?: typeof fetch;
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    street?: string;
    housenumber?: string;
    city?: string;
    state?: string;
    country?: string;
  };
}

function formatPhotonName(p: NonNullable<PhotonFeature["properties"]>): string {
  const street = [p.housenumber, p.street].filter(Boolean).join(" ").trim();
  const parts = [p.name, street || undefined, p.city, p.state, p.country].filter(
    (v, i, arr): v is string => Boolean(v) && arr.indexOf(v) === i,
  );
  return parts.join(", ");
}

/** Fast, fuzzy OpenStreetMap-based Photon geocoder with in-memory cache. */
export function photon(cfg: PhotonConfig): Geocoder {
  const baseUrl = (cfg.baseUrl ?? "https://photon.komoot.io").replace(/\/+$/, "");
  const fetchFn = cfg.fetchFn ?? fetch;
  const cache = new Map<string, GeoResult[]>();

  return {
    async search(query: string): Promise<GeoResult[]> {
      const key = query.trim().toLowerCase();
      if (!key) return [];
      const cached = cache.get(key);
      if (cached) return cached;

      const url = `${baseUrl}/api/?q=${encodeURIComponent(query.trim())}&limit=5&lang=en`;
      let res: Response;
      try {
        res = await fetchFn(url, {
          headers: { "User-Agent": cfg.userAgent, Accept: "application/json" },
          signal: AbortSignal.timeout(4000),
        });
      } catch (err) {
        throw new ProviderError(err instanceof Error ? err.message : "Photon network error");
      }

      if (!res.ok) {
        throw new ProviderError(`Photon returned ${res.status}`);
      }

      const data = (await res.json()) as { features?: PhotonFeature[] };
      const results: GeoResult[] = [];
      for (const f of data.features ?? []) {
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const [lng, lat] = coords;
        const name = f.properties ? formatPhotonName(f.properties) : "";
        if (name && Number.isFinite(lat) && Number.isFinite(lng)) {
          results.push({ name, lat, lng });
        }
      }

      if (cache.size >= 500) cache.clear();
      cache.set(key, results);
      return results;
    },
  };
}
