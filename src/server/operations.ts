import type Database from "better-sqlite3";
import type { Operation, Stop, StopPatch, Trip } from "../shared/types.js";
import {
  getActiveStopRows,
  getDayNotes,
  getDayTitles,
  getStopRow,
  getTripRecord,
  MAX_HISTORY_PER_TRIP,
  MAX_STOPS_PER_TRIP,
  MAX_TRIP_BYTES,
  type StopRow,
} from "./db.js";

type InverseAction =
  | { type: "removeStop"; stopId: string }
  | { type: "restoreStop"; stopId: string; afterId: string | null }
  | { type: "moveStop"; stopId: string; afterId: string | null }
  | { type: "updateStop"; stopId: string; patch: StopPatch }
  | { type: "setNote"; stopId: string; note: string }
  | { type: "setDayNote"; day: number; note: string }
  | { type: "setDayTitle"; day: number; title: string }
  | { type: "setTripMeta"; title: string; startDate: string }
  | { type: "setDayCount"; dayCount: number }
  | {
      type: "replaceTrip";
      stops: Stop[];
      title?: string;
      startDate?: string;
      dayCount?: number;
      dayNotes?: Record<number, string>;
      dayTitles?: Record<number, string>;
    };

export interface ApplyResult {
  applied: boolean;
  seq: number;
  trip: Trip;
  op: Operation;
  reason?: string;
}

export class OpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpError";
  }
}

function rowToStop(row: StopRow): Stop {
  const stop: Stop = {
    id: row.id,
    name: row.name,
    description: row.description,
    note: row.note,
    lat: row.lat,
    lng: row.lng,
    approximate: row.approximate === 1,
    day: row.day ?? 1,
  };
  if (row.place_id !== null) {
    stop.placeId = row.place_id;
  }
  if (row.source_url !== null) {
    stop.sourceUrl = row.source_url;
  }
  if (row.link_url !== null) {
    stop.linkUrl = row.link_url;
  }
  if (row.preview_image !== null) {
    stop.previewImage = row.preview_image;
  }
  if (row.time) {
    stop.time = row.time;
  }
  if (row.tag) {
    stop.tag = row.tag;
  }
  if (row.backup !== null && row.backup !== undefined) {
    stop.backup = row.backup === 1;
  }
  if (row.whiteboard !== null && row.whiteboard !== undefined) {
    stop.whiteboard = row.whiteboard === 1;
  }
  return stop;
}

export function getTripState(db: Database.Database, tripId: string): Trip | null {
  const trip = getTripRecord(db, tripId);
  if (!trip) return null;
  const stops = getActiveStopRows(db, tripId).map(rowToStop);
  return {
    id: trip.id,
    seq: trip.seq,
    ...(trip.title ? { title: trip.title } : {}),
    ...(trip.start_date ? { startDate: trip.start_date } : {}),
    dayCount: trip.day_count ?? 1,
    dayNotes: getDayNotes(db, tripId),
    dayTitles: getDayTitles(db, tripId),
    stops,
  };
}

function reindexActiveStops(db: Database.Database, tripId: string, orderedIds: string[]): void {
  const stmt = db.prepare("UPDATE stops SET position = ? WHERE trip_id = ? AND id = ?");
  orderedIds.forEach((id, idx) => {
    stmt.run(idx, tripId, id);
  });
}

function insertStopAt(orderedIds: string[], stopId: string, afterId: string | null | undefined): string[] {
  const filtered = orderedIds.filter((id) => id !== stopId);
  if (afterId === null) {
    return [stopId, ...filtered];
  }
  if (afterId !== undefined) {
    const idx = filtered.indexOf(afterId);
    if (idx !== -1) {
      return [...filtered.slice(0, idx + 1), stopId, ...filtered.slice(idx + 1)];
    }
  }
  return [...filtered, stopId];
}

function previousNeighborId(orderedIds: string[], stopId: string): string | null {
  const idx = orderedIds.indexOf(stopId);
  if (idx <= 0) return null;
  return orderedIds[idx - 1] ?? null;
}

function enforceTripSizeCap(stops: Stop[]): void {
  const bytes = Buffer.byteLength(JSON.stringify(stops), "utf8");
  if (bytes > MAX_TRIP_BYTES) {
    throw new OpError("Trip exceeded 1 MB size limit");
  }
}

function recordHistory(
  db: Database.Database,
  tripId: string,
  seq: number,
  op: Operation,
  inverse: InverseAction,
): void {
  const now = Date.now();
  db.prepare(
    "INSERT INTO history (trip_id, seq, op_json, inverse_json, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(tripId, seq, JSON.stringify(op), JSON.stringify(inverse), now);

  db.prepare(
    `DELETE FROM history WHERE trip_id = ? AND seq NOT IN (
       SELECT seq FROM history WHERE trip_id = ? ORDER BY seq DESC LIMIT ?
     )`,
  ).run(tripId, tripId, MAX_HISTORY_PER_TRIP);
}

function applyInverse(db: Database.Database, tripId: string, inverse: InverseAction): void {
  const active = getActiveStopRows(db, tripId);
  const orderedIds = active.map((r) => r.id);

  switch (inverse.type) {
    case "removeStop": {
      db.prepare("UPDATE stops SET deleted = 1 WHERE trip_id = ? AND id = ?").run(tripId, inverse.stopId);
      break;
    }
    case "restoreStop": {
      const existing = getStopRow(db, tripId, inverse.stopId);
      if (!existing) throw new OpError("Cannot restore missing stop");
      if (active.length >= MAX_STOPS_PER_TRIP) throw new OpError("Max stops reached");
      db.prepare("UPDATE stops SET deleted = 0 WHERE trip_id = ? AND id = ?").run(tripId, inverse.stopId);
      reindexActiveStops(db, tripId, insertStopAt(orderedIds, inverse.stopId, inverse.afterId));
      break;
    }
    case "moveStop": {
      const target = getStopRow(db, tripId, inverse.stopId);
      if (!target || target.deleted === 1) throw new OpError("Stop no longer exists");
      reindexActiveStops(db, tripId, insertStopAt(orderedIds, inverse.stopId, inverse.afterId));
      break;
    }
    case "updateStop": {
      const target = getStopRow(db, tripId, inverse.stopId);
      if (!target || target.deleted === 1) throw new OpError("Stop no longer exists");
      db.prepare(
        `UPDATE stops SET
           name = COALESCE(?, name),
           description = COALESCE(?, description),
           lat = COALESCE(?, lat),
           lng = COALESCE(?, lng),
           approximate = COALESCE(?, approximate),
           source_url = CASE WHEN ? IS NOT NULL THEN NULLIF(?, '') ELSE source_url END,
           link_url = CASE WHEN ? IS NOT NULL THEN NULLIF(?, '') ELSE link_url END,
           day = COALESCE(?, day),
           time = COALESCE(?, time),
           tag = COALESCE(?, tag),
           backup = COALESCE(?, backup),
           whiteboard = COALESCE(?, whiteboard)
         WHERE trip_id = ? AND id = ?`,
      ).run(
        inverse.patch.name ?? null,
        inverse.patch.description ?? null,
        inverse.patch.lat ?? null,
        inverse.patch.lng ?? null,
        inverse.patch.approximate === undefined ? null : inverse.patch.approximate ? 1 : 0,
        inverse.patch.sourceUrl ?? null,
        inverse.patch.sourceUrl ?? null,
        inverse.patch.linkUrl ?? null,
        inverse.patch.linkUrl ?? null,
        inverse.patch.day ?? null,
        inverse.patch.time ?? null,
        inverse.patch.tag ?? null,
        inverse.patch.backup === undefined ? null : inverse.patch.backup ? 1 : 0,
        inverse.patch.whiteboard === undefined ? null : inverse.patch.whiteboard ? 1 : 0,
        tripId,
        inverse.stopId,
      );
      break;
    }
    case "setNote": {
      const target = getStopRow(db, tripId, inverse.stopId);
      if (!target || target.deleted === 1) throw new OpError("Stop no longer exists");
      db.prepare("UPDATE stops SET note = ? WHERE trip_id = ? AND id = ?").run(
        inverse.note,
        tripId,
        inverse.stopId,
      );
      break;
    }
    case "setDayNote": {
      db.prepare(
        `INSERT INTO day_notes (trip_id, day, note) VALUES (?, ?, ?)
         ON CONFLICT(trip_id, day) DO UPDATE SET note = excluded.note`,
      ).run(tripId, inverse.day, inverse.note);
      break;
    }
    case "setDayTitle": {
      db.prepare(
        `INSERT INTO day_notes (trip_id, day, title) VALUES (?, ?, ?)
         ON CONFLICT(trip_id, day) DO UPDATE SET title = excluded.title`,
      ).run(tripId, inverse.day, inverse.title);
      break;
    }
    case "setTripMeta": {
      db.prepare("UPDATE trips SET title = ?, start_date = ? WHERE id = ?").run(
        inverse.title,
        inverse.startDate,
        tripId,
      );
      break;
    }
    case "setDayCount": {
      db.prepare("UPDATE trips SET day_count = ? WHERE id = ?").run(inverse.dayCount, tripId);
      break;
    }
    case "replaceTrip": {
      db.prepare("UPDATE stops SET deleted = 1 WHERE trip_id = ?").run(tripId);
      if (inverse.title !== undefined) {
        db.prepare("UPDATE trips SET title = ? WHERE id = ?").run(inverse.title, tripId);
      }
      if (inverse.startDate !== undefined) {
        db.prepare("UPDATE trips SET start_date = ? WHERE id = ?").run(inverse.startDate, tripId);
      }
      if (inverse.dayCount !== undefined) {
        db.prepare("UPDATE trips SET day_count = ? WHERE id = ?").run(inverse.dayCount, tripId);
      }
      if (inverse.dayNotes !== undefined || inverse.dayTitles !== undefined) {
        db.prepare("DELETE FROM day_notes WHERE trip_id = ?").run(tripId);
        const days = new Set<number>([
          ...Object.keys(inverse.dayNotes ?? {}).map(Number),
          ...Object.keys(inverse.dayTitles ?? {}).map(Number),
        ]);
        const insNote = db.prepare("INSERT INTO day_notes (trip_id, day, note, title) VALUES (?, ?, ?, ?)");
        for (const d of days) {
          insNote.run(tripId, d, inverse.dayNotes?.[d] ?? "", inverse.dayTitles?.[d] ?? "");
        }
      }
      const upsert = db.prepare(
        `INSERT INTO stops (trip_id, id, position, name, description, note, lat, lng, approximate, place_id, source_url, link_url, preview_image, day, time, tag, backup, whiteboard, deleted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(trip_id, id) DO UPDATE SET
           position = excluded.position,
           name = excluded.name,
           description = excluded.description,
           note = excluded.note,
           lat = excluded.lat,
           lng = excluded.lng,
           approximate = excluded.approximate,
           place_id = excluded.place_id,
           source_url = excluded.source_url,
           link_url = excluded.link_url,
           preview_image = excluded.preview_image,
           day = excluded.day,
           time = excluded.time,
           tag = excluded.tag,
           backup = excluded.backup,
           whiteboard = excluded.whiteboard,
           deleted = 0`,
      );
      inverse.stops.forEach((s, idx) => {
        upsert.run(
          tripId,
          s.id,
          idx,
          s.name,
          s.description,
          s.note,
          s.lat,
          s.lng,
          s.approximate ? 1 : 0,
          s.placeId ?? null,
          s.sourceUrl ?? null,
          s.linkUrl ?? null,
          s.previewImage ?? null,
          s.day ?? 1,
          s.time ?? "",
          s.tag ?? "",
          s.backup === undefined ? null : s.backup ? 1 : 0,
          s.whiteboard === undefined ? null : s.whiteboard ? 1 : 0,
        );
      });
      break;
    }
  }
}

/** Atomically apply an operation to a trip in SQLite and return the updated state + sequence number. */
export function applyOperation(db: Database.Database, tripId: string, op: Operation): ApplyResult {
  const tx = db.transaction((): ApplyResult => {
    const trip = getTripRecord(db, tripId);
    if (!trip) throw new OpError("Trip not found");

    const activeRows = getActiveStopRows(db, tripId);
    const activeStops = activeRows.map(rowToStop);
    const orderedIds = activeRows.map((r) => r.id);

    if (op.type === "undo") {
      const hist = db
        .prepare("SELECT inverse_json FROM history WHERE trip_id = ? AND seq = ?")
        .get(tripId, op.targetSeq) as { inverse_json: string } | undefined;

      if (!hist) {
        return {
          applied: false,
          seq: trip.seq,
          trip: { id: trip.id, seq: trip.seq, stops: activeStops },
          op,
          reason: "History entry not found or expired",
        };
      }

      const inverse = JSON.parse(hist.inverse_json) as InverseAction;
      applyInverse(db, tripId, inverse);
      const nextSeq = trip.seq + 1;
      db.prepare("UPDATE trips SET seq = ?, updated_at = ? WHERE id = ?").run(nextSeq, Date.now(), tripId);
      const updatedTrip = getTripRecord(db, tripId);
      const nextStops = getActiveStopRows(db, tripId).map(rowToStop);
      enforceTripSizeCap(nextStops);

      return {
        applied: true,
        seq: nextSeq,
        trip: {
          id: trip.id,
          seq: nextSeq,
          ...(updatedTrip?.title ? { title: updatedTrip.title } : {}),
          ...(updatedTrip?.start_date ? { startDate: updatedTrip.start_date } : {}),
          dayCount: updatedTrip?.day_count ?? 1,
          dayNotes: getDayNotes(db, tripId),
          dayTitles: getDayTitles(db, tripId),
          stops: nextStops,
        },
        op,
      };
    }

    let inverse: InverseAction;

    switch (op.type) {
      case "addStop": {
        if (activeRows.length >= MAX_STOPS_PER_TRIP) {
          throw new OpError("Trip reached maximum stop limit");
        }
        const existing = getStopRow(db, tripId, op.stop.id);
        if (existing) {
          return {
            applied: false,
            seq: trip.seq,
            trip: { id: trip.id, seq: trip.seq, stops: activeStops },
            op,
            reason: existing.deleted === 1 ? "Stop was deleted" : "Stop already exists",
          };
        }

        const stopDay = op.stop.day ?? 1;
        if (stopDay > trip.day_count) {
          db.prepare("UPDATE trips SET day_count = ? WHERE id = ?").run(stopDay, tripId);
        }
        const nextOrder = insertStopAt(orderedIds, op.stop.id, op.afterId);
        db.prepare(
          `INSERT INTO stops (trip_id, id, position, name, description, note, lat, lng, approximate, place_id, source_url, link_url, preview_image, day, time, tag, backup, whiteboard, deleted)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        ).run(
          tripId,
          op.stop.id,
          nextOrder.indexOf(op.stop.id),
          op.stop.name,
          op.stop.description,
          op.stop.note,
          op.stop.lat,
          op.stop.lng,
          op.stop.approximate ? 1 : 0,
          op.stop.placeId ?? null,
          op.stop.sourceUrl ?? null,
          op.stop.linkUrl ?? null,
          op.stop.previewImage ?? null,
          stopDay,
          op.stop.time ?? "",
          op.stop.tag ?? "",
          op.stop.backup === undefined ? null : op.stop.backup ? 1 : 0,
          op.stop.whiteboard === undefined ? null : op.stop.whiteboard ? 1 : 0,
        );
        reindexActiveStops(db, tripId, nextOrder);
        inverse = { type: "removeStop", stopId: op.stop.id };
        break;
      }

      case "moveStop": {
        const target = getStopRow(db, tripId, op.stopId);
        if (!target || target.deleted === 1) {
          return {
            applied: false,
            seq: trip.seq,
            trip: { id: trip.id, seq: trip.seq, stops: activeStops },
            op,
            reason: "Stop was deleted or does not exist",
          };
        }
        const prevAfter = previousNeighborId(orderedIds, op.stopId);
        const nextOrder =
          op.afterId === op.stopId ? orderedIds : insertStopAt(orderedIds, op.stopId, op.afterId);
        reindexActiveStops(db, tripId, nextOrder);
        inverse = { type: "moveStop", stopId: op.stopId, afterId: prevAfter };
        break;
      }

      case "updateStop": {
        const target = getStopRow(db, tripId, op.stopId);
        if (!target || target.deleted === 1) {
          return {
            applied: false,
            seq: trip.seq,
            trip: { id: trip.id, seq: trip.seq, stops: activeStops },
            op,
            reason: "Stop was deleted or does not exist",
          };
        }
        const oldPatch: StopPatch = {};
        if (op.patch.name !== undefined) oldPatch.name = target.name;
        if (op.patch.description !== undefined) oldPatch.description = target.description;
        if (op.patch.lat !== undefined) oldPatch.lat = target.lat ?? 0;
        if (op.patch.lng !== undefined) oldPatch.lng = target.lng ?? 0;
        if (op.patch.approximate !== undefined) oldPatch.approximate = target.approximate === 1;
        if (op.patch.sourceUrl !== undefined) oldPatch.sourceUrl = target.source_url ?? "";
        if (op.patch.linkUrl !== undefined) oldPatch.linkUrl = target.link_url ?? "";
        if (op.patch.day !== undefined) {
          oldPatch.day = target.day ?? 1;
          if (op.patch.day > trip.day_count) {
            db.prepare("UPDATE trips SET day_count = ? WHERE id = ?").run(op.patch.day, tripId);
          }
        }
        if (op.patch.time !== undefined) oldPatch.time = target.time ?? "";
        if (op.patch.tag !== undefined) oldPatch.tag = target.tag ?? "";
        if (op.patch.backup !== undefined) oldPatch.backup = target.backup === 1;
        if (op.patch.whiteboard !== undefined) oldPatch.whiteboard = target.whiteboard === 1;

        db.prepare(
          `UPDATE stops SET
             name = COALESCE(?, name),
             description = COALESCE(?, description),
             lat = COALESCE(?, lat),
             lng = COALESCE(?, lng),
             approximate = COALESCE(?, approximate),
             source_url = CASE WHEN ? IS NOT NULL THEN NULLIF(?, '') ELSE source_url END,
             link_url = CASE WHEN ? IS NOT NULL THEN NULLIF(?, '') ELSE link_url END,
             day = COALESCE(?, day),
             time = COALESCE(?, time),
             tag = COALESCE(?, tag),
             backup = COALESCE(?, backup),
             whiteboard = COALESCE(?, whiteboard)
           WHERE trip_id = ? AND id = ?`,
        ).run(
          op.patch.name ?? null,
          op.patch.description ?? null,
          op.patch.lat ?? null,
          op.patch.lng ?? null,
          op.patch.approximate === undefined ? null : op.patch.approximate ? 1 : 0,
          op.patch.sourceUrl ?? null,
          op.patch.sourceUrl ?? null,
          op.patch.linkUrl ?? null,
          op.patch.linkUrl ?? null,
          op.patch.day ?? null,
          op.patch.time ?? null,
          op.patch.tag ?? null,
          op.patch.backup === undefined ? null : op.patch.backup ? 1 : 0,
          op.patch.whiteboard === undefined ? null : op.patch.whiteboard ? 1 : 0,
          tripId,
          op.stopId,
        );
        inverse = { type: "updateStop", stopId: op.stopId, patch: oldPatch };
        break;
      }

      case "removeStop": {
        const target = getStopRow(db, tripId, op.stopId);
        if (!target || target.deleted === 1) {
          return {
            applied: false,
            seq: trip.seq,
            trip: { id: trip.id, seq: trip.seq, stops: activeStops },
            op,
            reason: "Stop already deleted",
          };
        }
        const prevAfter = previousNeighborId(orderedIds, op.stopId);
        db.prepare("UPDATE stops SET deleted = 1 WHERE trip_id = ? AND id = ?").run(tripId, op.stopId);
        inverse = { type: "restoreStop", stopId: op.stopId, afterId: prevAfter };
        break;
      }

      case "setNote": {
        const target = getStopRow(db, tripId, op.stopId);
        if (!target || target.deleted === 1) {
          return {
            applied: false,
            seq: trip.seq,
            trip: { id: trip.id, seq: trip.seq, stops: activeStops },
            op,
            reason: "Stop was deleted or does not exist",
          };
        }
        db.prepare("UPDATE stops SET note = ? WHERE trip_id = ? AND id = ?").run(
          op.note,
          tripId,
          op.stopId,
        );
        inverse = { type: "setNote", stopId: op.stopId, note: target.note };
        break;
      }

      case "setDayNote": {
        const prevRow = db
          .prepare("SELECT note FROM day_notes WHERE trip_id = ? AND day = ?")
          .get(tripId, op.day) as { note: string } | undefined;
        db.prepare(
          `INSERT INTO day_notes (trip_id, day, note) VALUES (?, ?, ?)
           ON CONFLICT(trip_id, day) DO UPDATE SET note = excluded.note`,
        ).run(tripId, op.day, op.note);
        inverse = { type: "setDayNote", day: op.day, note: prevRow?.note ?? "" };
        break;
      }

      case "setDayTitle": {
        const prevRow = db
          .prepare("SELECT title FROM day_notes WHERE trip_id = ? AND day = ?")
          .get(tripId, op.day) as { title: string } | undefined;
        db.prepare(
          `INSERT INTO day_notes (trip_id, day, title) VALUES (?, ?, ?)
           ON CONFLICT(trip_id, day) DO UPDATE SET title = excluded.title`,
        ).run(tripId, op.day, op.title);
        inverse = { type: "setDayTitle", day: op.day, title: prevRow?.title ?? "" };
        break;
      }

      case "setTripMeta": {
        inverse = { type: "setTripMeta", title: trip.title ?? "", startDate: trip.start_date ?? "" };
        db.prepare("UPDATE trips SET title = COALESCE(?, title), start_date = COALESCE(?, start_date) WHERE id = ?").run(
          op.title ?? null,
          op.startDate ?? null,
          tripId,
        );
        break;
      }

      case "addDay": {
        if (trip.day_count >= 365) {
          return {
            applied: false,
            seq: trip.seq,
            trip: { id: trip.id, seq: trip.seq, dayCount: trip.day_count, stops: activeStops },
            op,
            reason: "Maximum day limit reached",
          };
        }
        const prevCount = trip.day_count ?? 1;
        db.prepare("UPDATE trips SET day_count = ? WHERE id = ?").run(prevCount + 1, tripId);
        inverse = { type: "setDayCount", dayCount: prevCount };
        break;
      }

      case "deleteDay": {
        const prevCount = trip.day_count ?? 1;
        if (op.day < 1 || op.day > prevCount) {
          return {
            applied: false,
            seq: trip.seq,
            trip: { id: trip.id, seq: trip.seq, dayCount: prevCount, stops: activeStops },
            op,
            reason: "Day does not exist",
          };
        }
        const prevDayNotes = getDayNotes(db, tripId);
        const prevDayTitles = getDayTitles(db, tripId);
        db.prepare("UPDATE stops SET deleted = 1 WHERE trip_id = ? AND day = ? AND deleted = 0").run(
          tripId,
          op.day,
        );
        db.prepare("DELETE FROM day_notes WHERE trip_id = ? AND day = ?").run(tripId, op.day);
        if (prevCount > 1) {
          db.prepare("UPDATE stops SET day = day - 1 WHERE trip_id = ? AND day > ? AND deleted = 0").run(
            tripId,
            op.day,
          );
          db.prepare("UPDATE day_notes SET day = day - 1 WHERE trip_id = ? AND day > ?").run(tripId, op.day);
          db.prepare("UPDATE trips SET day_count = ? WHERE id = ?").run(prevCount - 1, tripId);
        }
        inverse = {
          type: "replaceTrip",
          stops: activeStops,
          dayCount: prevCount,
          dayNotes: prevDayNotes,
          dayTitles: prevDayTitles,
        };
        break;
      }

      case "replaceTrip": {
        if (op.stops.length > MAX_STOPS_PER_TRIP) {
          throw new OpError("Trip reached maximum stop limit");
        }
        const prevCount = trip.day_count ?? 1;
        const prevDayNotes = getDayNotes(db, tripId);
        const prevDayTitles = getDayTitles(db, tripId);

        const nextDayNotes = op.dayNotes ?? prevDayNotes;
        const nextDayTitles = op.dayTitles ?? prevDayTitles;
        const baseDayCount = op.dayCount ?? prevCount;
        let maxDay = Math.max(1, baseDayCount);
        for (const s of op.stops) {
          maxDay = Math.max(maxDay, s.day ?? 1);
        }
        for (const k of Object.keys(nextDayNotes)) {
          maxDay = Math.max(maxDay, Number(k));
        }
        for (const k of Object.keys(nextDayTitles)) {
          maxDay = Math.max(maxDay, Number(k));
        }
        db.prepare("UPDATE trips SET day_count = ? WHERE id = ?").run(maxDay, tripId);
        if (op.title !== undefined) {
          db.prepare("UPDATE trips SET title = ? WHERE id = ?").run(op.title, tripId);
        }
        if (op.startDate !== undefined) {
          db.prepare("UPDATE trips SET start_date = ? WHERE id = ?").run(op.startDate, tripId);
        }
        if (op.dayNotes !== undefined || op.dayTitles !== undefined) {
          db.prepare("DELETE FROM day_notes WHERE trip_id = ?").run(tripId);
          const days = new Set<number>([
            ...Object.keys(nextDayNotes).map(Number),
            ...Object.keys(nextDayTitles).map(Number),
          ]);
          const insNote = db.prepare("INSERT INTO day_notes (trip_id, day, note, title) VALUES (?, ?, ?, ?)");
          for (const d of days) {
            const noteVal = nextDayNotes[d] ?? "";
            const titleVal = nextDayTitles[d] ?? "";
            if (noteVal || titleVal) {
              insNote.run(tripId, d, noteVal, titleVal);
            }
          }
        }
        db.prepare("UPDATE stops SET deleted = 1 WHERE trip_id = ?").run(tripId);
        const upsert = db.prepare(
          `INSERT INTO stops (trip_id, id, position, name, description, note, lat, lng, approximate, place_id, source_url, link_url, preview_image, day, time, tag, backup, whiteboard, deleted)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
           ON CONFLICT(trip_id, id) DO UPDATE SET
             position = excluded.position,
             name = excluded.name,
             description = excluded.description,
             note = excluded.note,
             lat = excluded.lat,
             lng = excluded.lng,
             approximate = excluded.approximate,
             place_id = excluded.place_id,
             source_url = excluded.source_url,
             link_url = excluded.link_url,
             preview_image = excluded.preview_image,
             day = excluded.day,
             time = excluded.time,
             tag = excluded.tag,
             backup = excluded.backup,
             whiteboard = excluded.whiteboard,
             deleted = 0`,
        );
        op.stops.forEach((s, idx) => {
          upsert.run(
            tripId,
            s.id,
            idx,
            s.name,
            s.description,
            s.note,
            s.lat,
            s.lng,
            s.approximate ? 1 : 0,
            s.placeId ?? null,
            s.sourceUrl ?? null,
            s.linkUrl ?? null,
            s.previewImage ?? null,
            s.day ?? 1,
            s.time ?? "",
            s.tag ?? "",
            s.backup === undefined ? null : s.backup ? 1 : 0,
            s.whiteboard === undefined ? null : s.whiteboard ? 1 : 0,
          );
        });
        inverse = {
          type: "replaceTrip",
          stops: activeStops,
          dayCount: prevCount,
          ...(op.title !== undefined ? { title: trip.title ?? "" } : {}),
          ...(op.startDate !== undefined ? { startDate: trip.start_date ?? "" } : {}),
          ...(op.dayNotes !== undefined ? { dayNotes: prevDayNotes } : {}),
          ...(op.dayTitles !== undefined ? { dayTitles: prevDayTitles } : {}),
        };
        break;
      }
    }

    const updatedTrip = getTripRecord(db, tripId);
    const nextStops = getActiveStopRows(db, tripId).map(rowToStop);
    enforceTripSizeCap(nextStops);

    const nextSeq = trip.seq + 1;
    db.prepare("UPDATE trips SET seq = ?, updated_at = ? WHERE id = ?").run(nextSeq, Date.now(), tripId);
    recordHistory(db, tripId, nextSeq, op, inverse);

    return {
      applied: true,
      seq: nextSeq,
      trip: {
        id: trip.id,
        seq: nextSeq,
        ...(updatedTrip?.title ? { title: updatedTrip.title } : {}),
        ...(updatedTrip?.start_date ? { startDate: updatedTrip.start_date } : {}),
        dayCount: updatedTrip?.day_count ?? 1,
        dayNotes: getDayNotes(db, tripId),
        dayTitles: getDayTitles(db, tripId),
        stops: nextStops,
      },
      op,
    };
  });

  return tx();
}
