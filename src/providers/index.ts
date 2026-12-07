import { nominatim } from "./nominatim.js";
import { osrm } from "./osrm.js";
import type { Geocoder, Router } from "./types.js";

export interface ProvidersConfig {
  geocoder?: "nominatim";
  geocoderBaseUrl?: string;
  geocoderUserAgent: string;
  router?: "osrm";
  routerBaseUrl?: string;
}

export function createProviders(cfg: ProvidersConfig): { geocoder: Geocoder; router: Router } {
  const geocoder = nominatim({
    userAgent: cfg.geocoderUserAgent,
    ...(cfg.geocoderBaseUrl ? { baseUrl: cfg.geocoderBaseUrl } : {}),
  });
  const router = osrm({
    ...(cfg.routerBaseUrl ? { baseUrl: cfg.routerBaseUrl } : {}),
  });
  return { geocoder, router };
}

export type { Geocoder, GeoResult, RoutePoint, RouteResult, Router } from "./types.js";
export { ProviderError } from "./types.js";
