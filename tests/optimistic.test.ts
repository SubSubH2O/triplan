import { describe, expect, it } from "vitest";
import { applyOpLocally } from "../src/client/optimistic.js";
import type { Stop, Trip } from "../src/shared/types.js";

function makeStop(id: string, overrides: Partial<Stop> = {}): Stop {
  return {
    id,
    name: `Stop ${id}`,
    description: "",
    note: "",
    lat: 3.1,
    lng: 101.6,
    approximate: false,
    day: 1,
    ...overrides,
  };
}

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    id: "trip-1",
    seq: 1,
    dayCount: 2,
    dayNotes: { 1: "Arrive early", 2: "Checkout at 11" },
    dayTitles: { 1: "Arrival", 2: "Old Town" },
    stops: [makeStop("a", { day: 1 }), makeStop("b", { day: 1 }), makeStop("c", { day: 2 })],
    ...overrides,
  };
}

describe("applyOpLocally", () => {
  it("adds a stop at end, front, or afterId without mutating input", () => {
    const trip = makeTrip();
    const addedEnd = applyOpLocally(trip, { type: "addStop", stop: makeStop("d", { day: 3 }) });
    expect(trip.stops).toHaveLength(3);
    expect(addedEnd.stops.map((s) => s.id)).toEqual(["a", "b", "c", "d"]);
    expect(addedEnd.dayCount).toBe(3);

    const addedFront = applyOpLocally(trip, {
      type: "addStop",
      stop: makeStop("x"),
      afterId: null,
    });
    expect(addedFront.stops.map((s) => s.id)).toEqual(["x", "a", "b", "c"]);

    const addedAfter = applyOpLocally(trip, {
      type: "addStop",
      stop: makeStop("m"),
      afterId: "a",
    });
    expect(addedAfter.stops.map((s) => s.id)).toEqual(["a", "m", "b", "c"]);

    // duplicate ID is a no-op
    expect(applyOpLocally(trip, { type: "addStop", stop: makeStop("a") })).toBe(trip);
  });

  it("moves stops correctly", () => {
    const trip = makeTrip();
    const movedToFront = applyOpLocally(trip, { type: "moveStop", stopId: "c", afterId: null });
    expect(movedToFront.stops.map((s) => s.id)).toEqual(["c", "a", "b"]);

    const movedAfterB = applyOpLocally(trip, { type: "moveStop", stopId: "a", afterId: "b" });
    expect(movedAfterB.stops.map((s) => s.id)).toEqual(["b", "a", "c"]);
  });

  it("updates stop fields and clears empty optional strings", () => {
    const trip = makeTrip({
      stops: [
        makeStop("a", {
          tag: "food",
          time: "12:30",
          sourceUrl: "https://maps.app.goo.gl/abc",
          linkUrl: "https://example.com",
        }),
      ],
    });
    const updated = applyOpLocally(trip, {
      type: "updateStop",
      stopId: "a",
      patch: { name: "Renamed", tag: "", time: "", sourceUrl: "", linkUrl: "", day: 4 },
    });
    const s = updated.stops[0];
    expect(s).toBeDefined();
    expect(s?.name).toBe("Renamed");
    expect(s?.tag).toBeUndefined();
    expect(s?.time).toBeUndefined();
    expect(s?.sourceUrl).toBeUndefined();
    expect(s?.linkUrl).toBeUndefined();
    expect(s?.day).toBe(4);
    expect(updated.dayCount).toBe(4);
  });

  it("removes stops and updates notes", () => {
    const trip = makeTrip();
    const removed = applyOpLocally(trip, { type: "removeStop", stopId: "b" });
    expect(removed.stops.map((s) => s.id)).toEqual(["a", "c"]);

    const noted = applyOpLocally(trip, { type: "setNote", stopId: "a", note: "Cash only" });
    expect(noted.stops[0]?.note).toBe("Cash only");
  });

  it("updates day notes, day titles, and trip metadata", () => {
    const trip = makeTrip();
    const withDayNote = applyOpLocally(trip, { type: "setDayNote", day: 1, note: "Pack umbrella" });
    expect(withDayNote.dayNotes?.[1]).toBe("Pack umbrella");

    const withDayTitle = applyOpLocally(withDayNote, { type: "setDayTitle", day: 2, title: "Food Walk" });
    expect(withDayTitle.dayTitles?.[2]).toBe("Food Walk");

    const withMeta = applyOpLocally(withDayTitle, {
      type: "setTripMeta",
      title: "Penang Weekend",
      startDate: "2026-05-01",
    });
    expect(withMeta.title).toBe("Penang Weekend");
    expect(withMeta.startDate).toBe("2026-05-01");

    const clearedMeta = applyOpLocally(withMeta, { type: "setTripMeta", title: "", startDate: "" });
    expect(clearedMeta.title).toBeUndefined();
    expect(clearedMeta.startDate).toBeUndefined();
  });

  it("adds and deletes days with reindexing", () => {
    const trip = makeTrip();
    const added = applyOpLocally(trip, { type: "addDay" });
    expect(added.dayCount).toBe(3);

    const deleted = applyOpLocally(trip, { type: "deleteDay", day: 1 });
    expect(deleted.dayCount).toBe(1);
    expect(deleted.stops.map((s) => `${s.id}:${s.day}`)).toEqual(["c:1"]);
    expect(deleted.dayNotes).toEqual({ 1: "Checkout at 11" });
    expect(deleted.dayTitles).toEqual({ 1: "Old Town" });
  });

  it("replaces trip stops, handles boundary cases, and keeps undo as a no-op", () => {
    const trip = makeTrip();
    const replaced = applyOpLocally(trip, {
      type: "replaceTrip",
      title: "Merged Trip",
      startDate: "2026-06-01",
      dayCount: 4,
      dayTitles: { 1: "First" },
      dayNotes: { 1: "Note" },
      stops: [makeStop("z", { day: 3 })],
    });
    expect(replaced.stops.map((s) => s.id)).toEqual(["z"]);
    expect(replaced.dayCount).toBe(4);
    expect(replaced.title).toBe("Merged Trip");
    expect(replaced.startDate).toBe("2026-06-01");
    expect(replaced.dayTitles).toEqual({ 1: "First" });
    expect(replaced.dayNotes).toEqual({ 1: "Note" });

    // deleteDay when dayCount === 1 keeps dayCount at 1 and clears day 1 stops
    const singleDay = makeTrip({ dayCount: 1, stops: [makeStop("a", { day: 1 })] });
    const clearedSingle = applyOpLocally(singleDay, { type: "deleteDay", day: 1 });
    expect(clearedSingle.dayCount).toBe(1);
    expect(clearedSingle.stops).toEqual([]);

    // deleteDay out-of-range is a no-op
    expect(applyOpLocally(singleDay, { type: "deleteDay", day: 5 })).toBe(singleDay);

    // addDay at 365 cap is a no-op
    const maxDays = makeTrip({ dayCount: 365 });
    expect(applyOpLocally(maxDays, { type: "addDay" })).toBe(maxDays);

    // moveStop onto itself is a no-op
    expect(applyOpLocally(trip, { type: "moveStop", stopId: "a", afterId: "a" }).stops.map((s) => s.id)).toEqual([
      "a",
      "b",
      "c",
    ]);

    // updateStop whiteboard & backup flags
    const wb = applyOpLocally(trip, { type: "updateStop", stopId: "a", patch: { whiteboard: true } });
    expect(wb.stops[0]?.whiteboard).toBe(true);

    const bk = applyOpLocally(trip, { type: "updateStop", stopId: "a", patch: { backup: true } });
    expect(bk.stops[0]?.backup).toBe(true);
    const promoted = applyOpLocally(bk, { type: "updateStop", stopId: "a", patch: { backup: false } });
    expect(promoted.stops[0]?.backup).toBe(false);

    // clearing dayNote/dayTitle removes empty keys (matching SQLite)
    const clearedNote = applyOpLocally(trip, { type: "setDayNote", day: 1, note: "" });
    expect(clearedNote.dayNotes?.[1]).toBeUndefined();

    expect(applyOpLocally(trip, { type: "undo", targetSeq: 1 })).toBe(trip);
  });
});
