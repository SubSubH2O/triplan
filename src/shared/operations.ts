import { STOP_TAGS, type Operation, type Stop, type StopPatch } from "./types.js";

const MAX_ID_LEN = 64;
const MAX_NAME_LEN = 300;
const MAX_DESC_LEN = 2000;
const MAX_NOTE_LEN = 10000;
const MAX_URL_LEN = 2048;
const MAX_REPLACE_STOPS = 200;

const ALLOWED_SOURCE_HOSTS = new Set([
  "maps.app.goo.gl",
  "goo.gl",
  "share.google",
  "www.google.com",
  "google.com",
  "maps.google.com",
]);

function isValidGoogleSourceUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL_LEN) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ALLOWED_SOURCE_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL_LEN) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LEN;
}

function isFiniteLat(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -90 && value <= 90;
}

function isFiniteLng(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -180 && value <= 180;
}

function isValidStopDay(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= -1 && value <= 365;
}

function isValidDay(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 365;
}

function isValidDate(value: unknown): value is string {
  return typeof value === "string" && (value === "" || /^\d{4}-\d{2}-\d{2}$/.test(value));
}

const ALLOWED_TAGS = new Set<string>(STOP_TAGS);

function isValidTag(value: unknown): value is string {
  return typeof value === "string" && (value === "" || ALLOWED_TAGS.has(value));
}

function isValidTime(value: unknown): value is string {
  return typeof value === "string" && value.length <= 20;
}

function parseStop(raw: unknown): Stop | null {
  if (!isRecord(raw)) return null;
  if (!isNonEmptyId(raw.id)) return null;
  if (typeof raw.name !== "string" || raw.name.length === 0 || raw.name.length > MAX_NAME_LEN) return null;
  if (typeof raw.description !== "string" || raw.description.length > MAX_DESC_LEN) return null;
  if (typeof raw.note !== "string" || raw.note.length > MAX_NOTE_LEN) return null;
  if (typeof raw.approximate !== "boolean") return null;

  const hasLat = raw.lat !== null;
  const hasLng = raw.lng !== null;
  if (hasLat !== hasLng) return null;
  if (hasLat && (!isFiniteLat(raw.lat) || !isFiniteLng(raw.lng))) return null;

  const stop: Stop = {
    id: raw.id,
    name: raw.name,
    description: raw.description,
    note: raw.note,
    lat: raw.lat as number | null,
    lng: raw.lng as number | null,
    approximate: raw.approximate,
  };

  if (raw.placeId !== undefined) {
    if (!isNonEmptyId(raw.placeId)) return null;
    stop.placeId = raw.placeId;
  }

  if (raw.sourceUrl !== undefined) {
    if (!isValidGoogleSourceUrl(raw.sourceUrl)) return null;
    stop.sourceUrl = raw.sourceUrl;
  }

  if (raw.linkUrl !== undefined) {
    if (!isValidHttpUrl(raw.linkUrl)) return null;
    stop.linkUrl = raw.linkUrl;
  }

  if (raw.previewImage !== undefined) {
    if (!isValidHttpUrl(raw.previewImage)) return null;
    stop.previewImage = raw.previewImage;
  }

  if (raw.day !== undefined) {
    if (!isValidStopDay(raw.day)) return null;
    stop.day = raw.day;
  }

  if (raw.time !== undefined) {
    if (!isValidTime(raw.time)) return null;
    stop.time = raw.time;
  }

  if (raw.tag !== undefined) {
    if (!isValidTag(raw.tag)) return null;
    if (raw.tag) stop.tag = raw.tag;
  }

  if (raw.backup !== undefined) {
    if (typeof raw.backup !== "boolean") return null;
    stop.backup = raw.backup;
  }

  if (raw.whiteboard !== undefined) {
    if (typeof raw.whiteboard !== "boolean") return null;
    stop.whiteboard = raw.whiteboard;
  }

  return stop;
}

function parseStopPatch(raw: unknown): StopPatch | null {
  if (!isRecord(raw)) return null;
  const patch: StopPatch = {};
  let keys = 0;

  if (raw.name !== undefined) {
    if (typeof raw.name !== "string" || raw.name.length === 0 || raw.name.length > MAX_NAME_LEN) return null;
    patch.name = raw.name;
    keys++;
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== "string" || raw.description.length > MAX_DESC_LEN) return null;
    patch.description = raw.description;
    keys++;
  }
  if (raw.lat !== undefined || raw.lng !== undefined) {
    if (!isFiniteLat(raw.lat) || !isFiniteLng(raw.lng)) return null;
    patch.lat = raw.lat;
    patch.lng = raw.lng;
    keys++;
  }
  if (raw.approximate !== undefined) {
    if (typeof raw.approximate !== "boolean") return null;
    patch.approximate = raw.approximate;
    keys++;
  }
  if (raw.sourceUrl !== undefined) {
    if (raw.sourceUrl !== "" && !isValidGoogleSourceUrl(raw.sourceUrl)) return null;
    patch.sourceUrl = raw.sourceUrl;
    keys++;
  }
  if (raw.linkUrl !== undefined) {
    if (raw.linkUrl !== "" && !isValidHttpUrl(raw.linkUrl)) return null;
    patch.linkUrl = raw.linkUrl;
    keys++;
  }
  if (raw.day !== undefined) {
    if (!isValidStopDay(raw.day)) return null;
    patch.day = raw.day;
    keys++;
  }
  if (raw.time !== undefined) {
    if (!isValidTime(raw.time)) return null;
    patch.time = raw.time;
    keys++;
  }
  if (raw.tag !== undefined) {
    if (!isValidTag(raw.tag)) return null;
    patch.tag = raw.tag;
    keys++;
  }
  if (raw.backup !== undefined) {
    if (typeof raw.backup !== "boolean") return null;
    patch.backup = raw.backup;
    keys++;
  }
  if (raw.whiteboard !== undefined) {
    if (typeof raw.whiteboard !== "boolean") return null;
    patch.whiteboard = raw.whiteboard;
    keys++;
  }

  return keys > 0 ? patch : null;
}

/** Validate and narrow an untrusted operation payload, returning null if malformed. */
export function parseOperation(raw: unknown): Operation | null {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;

  switch (raw.type) {
    case "addStop": {
      const stop = parseStop(raw.stop);
      if (!stop) return null;
      if (raw.afterId !== undefined && raw.afterId !== null && !isNonEmptyId(raw.afterId)) return null;
      return raw.afterId === undefined
        ? { type: "addStop", stop }
        : { type: "addStop", stop, afterId: raw.afterId };
    }
    case "moveStop": {
      if (!isNonEmptyId(raw.stopId)) return null;
      if (raw.afterId !== null && !isNonEmptyId(raw.afterId)) return null;
      return { type: "moveStop", stopId: raw.stopId, afterId: raw.afterId };
    }
    case "updateStop": {
      if (!isNonEmptyId(raw.stopId)) return null;
      const patch = parseStopPatch(raw.patch);
      if (!patch) return null;
      return { type: "updateStop", stopId: raw.stopId, patch };
    }
    case "removeStop": {
      if (!isNonEmptyId(raw.stopId)) return null;
      return { type: "removeStop", stopId: raw.stopId };
    }
    case "setNote": {
      if (!isNonEmptyId(raw.stopId)) return null;
      if (typeof raw.note !== "string" || raw.note.length > MAX_NOTE_LEN) return null;
      return { type: "setNote", stopId: raw.stopId, note: raw.note };
    }
    case "setDayNote": {
      if (!isValidDay(raw.day)) return null;
      if (typeof raw.note !== "string" || raw.note.length > MAX_NOTE_LEN) return null;
      return { type: "setDayNote", day: raw.day, note: raw.note };
    }
    case "setDayTitle": {
      if (!isValidDay(raw.day)) return null;
      if (typeof raw.title !== "string" || raw.title.length > MAX_NAME_LEN) return null;
      return { type: "setDayTitle", day: raw.day, title: raw.title };
    }
    case "setTripMeta": {
      const hasTitle = raw.title !== undefined;
      const hasStart = raw.startDate !== undefined;
      if (!hasTitle && !hasStart) return null;
      if (hasTitle && (typeof raw.title !== "string" || raw.title.length > MAX_NAME_LEN)) return null;
      if (hasStart && !isValidDate(raw.startDate)) return null;
      return {
        type: "setTripMeta",
        ...(hasTitle ? { title: raw.title as string } : {}),
        ...(hasStart ? { startDate: raw.startDate as string } : {}),
      };
    }
    case "addDay": {
      return { type: "addDay" };
    }
    case "deleteDay": {
      if (!isValidDay(raw.day)) return null;
      return { type: "deleteDay", day: raw.day };
    }
    case "replaceTrip": {
      if (!Array.isArray(raw.stops) || raw.stops.length > MAX_REPLACE_STOPS) return null;
      const stops: Stop[] = [];
      for (const item of raw.stops) {
        const parsed = parseStop(item);
        if (!parsed) return null;
        stops.push(parsed);
      }

      const op: Extract<Operation, { type: "replaceTrip" }> = { type: "replaceTrip", stops };

      if (raw.title !== undefined) {
        if (typeof raw.title !== "string" || raw.title.length > MAX_NAME_LEN) return null;
        op.title = raw.title;
      }
      if (raw.startDate !== undefined) {
        if (!isValidDate(raw.startDate)) return null;
        op.startDate = raw.startDate;
      }
      if (raw.dayCount !== undefined) {
        if (!isValidDay(raw.dayCount)) return null;
        op.dayCount = raw.dayCount;
      }
      if (raw.dayNotes !== undefined) {
        if (!isRecord(raw.dayNotes)) return null;
        const dayNotes: Record<number, string> = {};
        for (const [k, v] of Object.entries(raw.dayNotes)) {
          const d = Number(k);
          if (!isValidDay(d) || typeof v !== "string" || v.length > MAX_NOTE_LEN) return null;
          if (v !== "") dayNotes[d] = v;
        }
        op.dayNotes = dayNotes;
      }
      if (raw.dayTitles !== undefined) {
        if (!isRecord(raw.dayTitles)) return null;
        const dayTitles: Record<number, string> = {};
        for (const [k, v] of Object.entries(raw.dayTitles)) {
          const d = Number(k);
          if (!isValidDay(d) || typeof v !== "string" || v.length > MAX_NAME_LEN) return null;
          if (v !== "") dayTitles[d] = v;
        }
        op.dayTitles = dayTitles;
      }

      return op;
    }
    case "undo": {
      if (typeof raw.targetSeq !== "number" || !Number.isInteger(raw.targetSeq) || raw.targetSeq < 1) return null;
      return { type: "undo", targetSeq: raw.targetSeq };
    }
    default:
      return null;
  }
}
