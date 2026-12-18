import { nominatim } from "./nominatim.js";
import { osrm } from "./osrm.js";
import { photon } from "./photon.js";
import { createPhotoProvider, type PhotoProvider } from "./photos.js";
import type { Geocoder, Router } from "./types.js";

export interface ProvidersConfig {
  geocoder?: "nominatim";
  geocoderBaseUrl?: string;
  geocoderUserAgent: string;
  router?: "osrm";
  routerBaseUrl?: string;
}

export function createProviders(cfg: ProvidersConfig): {
  geocoder: Geocoder;
  router: Router;
  photos: PhotoProvider;
} {
  const nominatimGeo = nominatim({
    userAgent: cfg.geocoderUserAgent,
    ...(cfg.geocoderBaseUrl ? { baseUrl: cfg.geocoderBaseUrl } : {}),
  });
  const photonGeo = photon({ userAgent: cfg.geocoderUserAgent });

  const geocoder: Geocoder = {
    async search(query: string) {
      if (!cfg.geocoderBaseUrl) {
        try {
          const fast = await photonGeo.search(query);
          if (fast.length > 0) return fast;
        } catch {
          // Fall back to Nominatim if Photon is unavailable
        }
      }
      return nominatimGeo.search(query);
    },
  };

  const router = osrm({
    ...(cfg.routerBaseUrl ? { baseUrl: cfg.routerBaseUrl } : {}),
  });
  const photos = createPhotoProvider(cfg.geocoderUserAgent);
  return { geocoder, router, photos };
}

export type { Geocoder, GeoResult, RoutePoint, RouteResult, Router } from "./types.js";
export type { PhotoProvider, PlacePhoto } from "./photos.js";
export { ProviderError } from "./types.js";
