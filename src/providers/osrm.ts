import { ProviderError, type RouteLeg, type RoutePoint, type RouteResult, type Router } from "./types.js";

export interface OsrmConfig {
  baseUrl?: string;
  maxWaypointsPerChunk?: number;
  fetchFn?: typeof fetch;
}

interface OsrmResponse {
  code?: string;
  message?: string;
  routes?: {
    distance: number;
    duration: number;
    legs?: { distance: number; duration: number }[];
    geometry?: {
      coordinates: [number, number][]; // [lng, lat]
    };
  }[];
}

/** Split stops into overlapping chunks so consecutive segments connect seamlessly. */
export function chunkStops(stops: RoutePoint[], maxPerChunk: number): RoutePoint[][] {
  if (stops.length <= maxPerChunk) return [stops];
  const chunks: RoutePoint[][] = [];
  let start = 0;
  while (start < stops.length - 1) {
    const end = Math.min(start + maxPerChunk, stops.length);
    chunks.push(stops.slice(start, end));
    if (end === stops.length) break;
    start = end - 1; // 1-point overlap
  }
  return chunks;
}

/** OSRM driving router behind the Router facade. All-or-nothing across chunks. */
export function osrm(cfg: OsrmConfig = {}): Router {
  const baseUrl = (cfg.baseUrl ?? "https://router.project-osrm.org").replace(/\/+$/, "");
  const maxPerChunk = Math.max(2, cfg.maxWaypointsPerChunk ?? 25);
  const fetchFn = cfg.fetchFn ?? fetch;

  return {
    async route(stops: RoutePoint[]): Promise<RouteResult> {
      if (stops.length < 2) {
        return { path: [], distanceMeters: 0, durationSeconds: 0 };
      }

      const chunks = chunkStops(stops, maxPerChunk);
      const fullPath: [number, number][] = [];
      let distanceMeters = 0;
      let durationSeconds = 0;
      const legs: RouteLeg[] = [];

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (!chunk || chunk.length < 2) continue;

        const coords = chunk.map((s) => `${s.lng},${s.lat}`).join(";");
        const url = `${baseUrl}/route/v1/driving/${coords}?overview=full&geometries=geojson`;

        let res: Response;
        try {
          res = await fetchFn(url);
        } catch (err) {
          throw new ProviderError(err instanceof Error ? err.message : "Router network error");
        }

        if (!res.ok) {
          throw new ProviderError(`Router returned ${res.status}`);
        }

        const data = (await res.json()) as OsrmResponse;
        const firstRoute = data.routes?.[0];
        if (data.code !== "Ok" || !firstRoute?.geometry?.coordinates) {
          throw new ProviderError(data.message ?? "Router could not find a driving route");
        }

        const latLngs: [number, number][] = firstRoute.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        if (i > 0 && latLngs.length > 0) {
          fullPath.push(...latLngs.slice(1));
        } else {
          fullPath.push(...latLngs);
        }
        distanceMeters += firstRoute.distance;
        durationSeconds += firstRoute.duration;
        for (const leg of firstRoute.legs ?? []) {
          legs.push({ distanceMeters: leg.distance, durationSeconds: leg.duration });
        }
      }

      return legs.length > 0
        ? { path: fullPath, distanceMeters, durationSeconds, legs }
        : { path: fullPath, distanceMeters, durationSeconds };
    },
  };
}
