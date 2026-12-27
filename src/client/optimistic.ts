import type { Operation, Stop, Trip } from "../shared/types.js";

function insertStopAt(stops: Stop[], stop: Stop, afterId: string | null | undefined): Stop[] {
  const filtered = stops.filter((s) => s.id !== stop.id);
  if (afterId === null) {
    return [stop, ...filtered];
  }
  if (afterId !== undefined) {
    const idx = filtered.findIndex((s) => s.id === afterId);
    if (idx !== -1) {
      return [...filtered.slice(0, idx + 1), stop, ...filtered.slice(idx + 1)];
    }
  }
  return [...filtered, stop];
}

function moveStopTo(stops: Stop[], stopId: string, afterId: string | null): Stop[] {
  if (afterId === stopId) return stops;
  const target = stops.find((s) => s.id === stopId);
  if (!target) return stops;
  return insertStopAt(stops, target, afterId);
}

/** Pure, immutable local application of a trip operation for instant optimistic UI updates. */
export function applyOpLocally(trip: Trip, op: Operation): Trip {
  const dayCount = Math.max(1, trip.dayCount ?? 1);

  switch (op.type) {
    case "addStop": {
      if (trip.stops.some((s) => s.id === op.stop.id)) return trip;
      const stopDay = op.stop.day ?? 1;
      const nextStops = insertStopAt(trip.stops, { ...op.stop, day: stopDay }, op.afterId);
      return {
        ...trip,
        dayCount: stopDay > dayCount ? stopDay : dayCount,
        stops: nextStops,
      };
    }

    case "moveStop": {
      return {
        ...trip,
        stops: moveStopTo(trip.stops, op.stopId, op.afterId),
      };
    }

    case "updateStop": {
      let nextDayCount = dayCount;
      let changed = false;
      const nextStops = trip.stops.map((stop) => {
        if (stop.id !== op.stopId) return stop;
        changed = true;
        const next: Stop = { ...stop };
        const p = op.patch;
        if (p.name !== undefined) next.name = p.name;
        if (p.description !== undefined) next.description = p.description;
        if (p.lat !== undefined) next.lat = p.lat;
        if (p.lng !== undefined) next.lng = p.lng;
        if (p.approximate !== undefined) next.approximate = p.approximate;
        if (p.sourceUrl !== undefined) {
          if (p.sourceUrl === "") delete next.sourceUrl;
          else next.sourceUrl = p.sourceUrl;
        }
        if (p.linkUrl !== undefined) {
          if (p.linkUrl === "") delete next.linkUrl;
          else next.linkUrl = p.linkUrl;
        }
        if (p.day !== undefined) {
          next.day = p.day;
          if (p.day > nextDayCount) nextDayCount = p.day;
        }
        if (p.time !== undefined) {
          if (p.time === "") delete next.time;
          else next.time = p.time;
        }
        if (p.tag !== undefined) {
          if (p.tag === "") delete next.tag;
          else next.tag = p.tag;
        }
        if (p.backup !== undefined) {
          next.backup = p.backup;
        }
        if (p.whiteboard !== undefined) {
          next.whiteboard = p.whiteboard;
        }
        return next;
      });
      if (!changed) return trip;
      return {
        ...trip,
        dayCount: nextDayCount,
        stops: nextStops,
      };
    }

    case "removeStop": {
      const nextStops = trip.stops.filter((s) => s.id !== op.stopId);
      if (nextStops.length === trip.stops.length) return trip;
      return { ...trip, stops: nextStops };
    }

    case "setNote": {
      let changed = false;
      const nextStops = trip.stops.map((s) => {
        if (s.id !== op.stopId) return s;
        changed = true;
        return { ...s, note: op.note };
      });
      if (!changed) return trip;
      return { ...trip, stops: nextStops };
    }

    case "setDayNote": {
      const nextNotes: Record<number, string> = {};
      for (const [k, v] of Object.entries(trip.dayNotes ?? {})) {
        const d = Number(k);
        if (d !== op.day) nextNotes[d] = v;
      }
      if (op.note !== "") nextNotes[op.day] = op.note;
      return { ...trip, dayNotes: nextNotes };
    }

    case "setDayTitle": {
      const nextTitles: Record<number, string> = {};
      for (const [k, v] of Object.entries(trip.dayTitles ?? {})) {
        const d = Number(k);
        if (d !== op.day) nextTitles[d] = v;
      }
      if (op.title !== "") nextTitles[op.day] = op.title;
      return { ...trip, dayTitles: nextTitles };
    }

    case "setTripMeta": {
      const next: Trip = { ...trip };
      if (op.title !== undefined) {
        if (op.title === "") delete next.title;
        else next.title = op.title;
      }
      if (op.startDate !== undefined) {
        if (op.startDate === "") delete next.startDate;
        else next.startDate = op.startDate;
      }
      return next;
    }

    case "addDay": {
      if (dayCount >= 365) return trip;
      return { ...trip, dayCount: dayCount + 1 };
    }

    case "deleteDay": {
      if (op.day < 1 || op.day > dayCount) return trip;
      const filteredStops = trip.stops.filter((s) => (s.day ?? 1) !== op.day);
      const nextStops =
        dayCount > 1
          ? filteredStops.map((s) => {
              const d = s.day ?? 1;
              return d > op.day ? { ...s, day: d - 1 } : s;
            })
          : filteredStops;

      const nextDayNotes: Record<number, string> = {};
      for (const [k, v] of Object.entries(trip.dayNotes ?? {})) {
        const d = Number(k);
        if (d === op.day) continue;
        nextDayNotes[dayCount > 1 && d > op.day ? d - 1 : d] = v;
      }

      const nextDayTitles: Record<number, string> = {};
      for (const [k, v] of Object.entries(trip.dayTitles ?? {})) {
        const d = Number(k);
        if (d === op.day) continue;
        nextDayTitles[dayCount > 1 && d > op.day ? d - 1 : d] = v;
      }

      return {
        ...trip,
        dayCount: dayCount > 1 ? dayCount - 1 : 1,
        dayNotes: nextDayNotes,
        dayTitles: nextDayTitles,
        stops: nextStops,
      };
    }

    case "replaceTrip": {
      const nextDayNotes = op.dayNotes ?? trip.dayNotes ?? {};
      const nextDayTitles = op.dayTitles ?? trip.dayTitles ?? {};
      const baseDayCount = op.dayCount ?? dayCount;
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
      const next: Trip = {
        ...trip,
        dayCount: maxDay,
        dayNotes: nextDayNotes,
        dayTitles: nextDayTitles,
        stops: op.stops.map((s) => ({ ...s, day: s.day ?? 1 })),
      };
      if (op.title !== undefined) {
        if (op.title === "") delete next.title;
        else next.title = op.title;
      }
      if (op.startDate !== undefined) {
        if (op.startDate === "") delete next.startDate;
        else next.startDate = op.startDate;
      }
      return next;
    }

    case "undo": {
      return trip;
    }
  }
}
