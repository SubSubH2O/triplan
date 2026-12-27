export const CATEGORY_TAGS = ["food", "sight", "shop", "transit", "hotel"] as const;
export const STOP_TAGS = [...CATEGORY_TAGS, "backup"] as const;
export type CategoryTag = (typeof CATEGORY_TAGS)[number];
export type StopTag = (typeof STOP_TAGS)[number];

/** True when a stop is marked as a backup/candidate (supports legacy tag: "backup"). */
export function isBackupStop(stop: Pick<Stop, "backup" | "tag">): boolean {
  return Boolean(stop.backup) || stop.tag === "backup";
}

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
  linkUrl?: string;
  previewImage?: string;
  day?: number;
  time?: string;
  tag?: string;
  backup?: boolean;
  whiteboard?: boolean;
  deleted?: boolean;
}

export interface Trip {
  id: string;
  seq: number;
  title?: string;
  startDate?: string;
  dayCount?: number;
  dayNotes?: Record<number, string>;
  dayTitles?: Record<number, string>;
  stops: Stop[];
}

export interface StopPatch {
  name?: string;
  description?: string;
  lat?: number;
  lng?: number;
  approximate?: boolean;
  sourceUrl?: string;
  linkUrl?: string;
  day?: number;
  time?: string;
  tag?: string;
  backup?: boolean;
  whiteboard?: boolean;
}

export type Operation =
  | { type: "addStop"; stop: Stop; afterId?: string | null }
  | { type: "moveStop"; stopId: string; afterId: string | null }
  | { type: "updateStop"; stopId: string; patch: StopPatch }
  | { type: "removeStop"; stopId: string }
  | { type: "setNote"; stopId: string; note: string }
  | { type: "setDayNote"; day: number; note: string }
  | { type: "setDayTitle"; day: number; title: string }
  | { type: "setTripMeta"; title?: string; startDate?: string }
  | { type: "addDay" }
  | { type: "deleteDay"; day: number }
  | {
      type: "replaceTrip";
      stops: Stop[];
      title?: string;
      startDate?: string;
      dayCount?: number;
      dayNotes?: Record<number, string>;
      dayTitles?: Record<number, string>;
    }
  | { type: "undo"; targetSeq: number };
