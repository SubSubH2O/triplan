export interface GeoResult {
  name: string;
  lat: number;
  lng: number;
}

export interface RoutePoint {
  lat: number;
  lng: number;
}

export interface RouteLeg {
  distanceMeters: number;
  durationSeconds: number;
}

export interface RouteResult {
  path: [number, number][]; // [lat, lng] pairs for Leaflet
  distanceMeters: number;
  durationSeconds: number;
  legs?: RouteLeg[];
}

export interface Geocoder {
  search(query: string): Promise<GeoResult[]>;
}

export interface Router {
  route(stops: RoutePoint[]): Promise<RouteResult>;
}

export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderError";
  }
}
