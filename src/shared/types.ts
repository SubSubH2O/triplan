export interface Stop {
  id: string;
  name: string;
  description: string;
  note: string;
  lat: number | null;
  lng: number | null;
  approximate: boolean;
  placeId?: string;
  sourceUrl?: string;
  day?: number;
  time?: string;
  deleted?: boolean;
}

export interface Trip {
  id: string;
  seq: number;
  dayCount?: number;
  dayNotes?: Record<number, string>;
  stops: Stop[];
}

export interface StopPatch {
  name?: string;
  description?: string;
  lat?: number;
  lng?: number;
  approximate?: boolean;
  day?: number;
  time?: string;
}

export type Operation =
  | { type: "addStop"; stop: Stop; afterId?: string | null }
  | { type: "moveStop"; stopId: string; afterId: string | null }
  | { type: "updateStop"; stopId: string; patch: StopPatch }
  | { type: "removeStop"; stopId: string }
  | { type: "setNote"; stopId: string; note: string }
  | { type: "setDayNote"; day: number; note: string }
  | { type: "addDay" }
  | { type: "deleteDay"; day: number }
  | { type: "replaceTrip"; stops: Stop[] }
  | { type: "undo"; targetSeq: number };
