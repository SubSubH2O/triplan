import { describe, expect, it } from "vitest";
import { createTripRecord, getHistoryRows, openDb } from "../src/server/db.js";
import { applyOperation } from "../src/server/operations.js";
import type { Stop } from "../src/shared/types.js";

function makeStop(id: string, name: string): Stop {
  return {
    id,
    name,
    description: "",
    note: "",
    lat: 3.0,
    lng: 101.6,
    approximate: false,
  };
}

describe("operation engine", () => {
  it("applies add, move, update, setNote, remove with sequential seq numbers", () => {
    const db = openDb(":memory:");
    createTripRecord(db, "t1");

    const r1 = applyOperation(db, "t1", { type: "addStop", stop: makeStop("s1", "A") });
    const r2 = applyOperation(db, "t1", { type: "addStop", stop: makeStop("s2", "B") });
    const r3 = applyOperation(db, "t1", { type: "addStop", stop: makeStop("s3", "C") });
    expect([r1.seq, r2.seq, r3.seq]).toEqual([1, 2, 3]);
    expect(r3.trip.stops.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);

    const r4 = applyOperation(db, "t1", { type: "moveStop", stopId: "s3", afterId: null });
    expect(r4.trip.stops.map((s) => s.id)).toEqual(["s3", "s1", "s2"]);

    const r5 = applyOperation(db, "t1", { type: "setNote", stopId: "s1", note: "Lunch" });
    expect(r5.trip.stops.find((s) => s.id === "s1")?.note).toBe("Lunch");

    const r6 = applyOperation(db, "t1", { type: "removeStop", stopId: "s1" });
    expect(r6.trip.stops.map((s) => s.id)).toEqual(["s3", "s2"]);
    db.close();
  });

  it("moves to end when afterId anchor is missing or deleted, and ignores edits on tombstones", () => {
    const db = openDb(":memory:");
    createTripRecord(db, "t1");
    applyOperation(db, "t1", { type: "addStop", stop: makeStop("s1", "A") });
    applyOperation(db, "t1", { type: "addStop", stop: makeStop("s2", "B") });
    applyOperation(db, "t1", { type: "addStop", stop: makeStop("s3", "C") });

    applyOperation(db, "t1", { type: "removeStop", stopId: "s2" });

    // Moving s1 after deleted s2 falls back to placing s1 at the end
    const moved = applyOperation(db, "t1", { type: "moveStop", stopId: "s1", afterId: "s2" });
    expect(moved.applied).toBe(true);
    expect(moved.trip.stops.map((s) => s.id)).toEqual(["s3", "s1"]);

    // Tombstone blocks re-adding or editing deleted s2
    const revive = applyOperation(db, "t1", { type: "addStop", stop: makeStop("s2", "B") });
    expect(revive.applied).toBe(false);
    const edit = applyOperation(db, "t1", { type: "setNote", stopId: "s2", note: "ghost" });
    expect(edit.applied).toBe(false);
    db.close();
  });

  it("supports undo and caps history at 50 entries", () => {
    const db = openDb(":memory:");
    createTripRecord(db, "t1");

    const r1 = applyOperation(db, "t1", { type: "addStop", stop: makeStop("s1", "A") });
    const r2 = applyOperation(db, "t1", { type: "removeStop", stopId: "s1" });
    expect(r2.trip.stops).toHaveLength(0);

    const undoneRemove = applyOperation(db, "t1", { type: "undo", targetSeq: r2.seq });
    expect(undoneRemove.applied).toBe(true);
    expect(undoneRemove.trip.stops.map((s) => s.id)).toEqual(["s1"]);

    const undoneAdd = applyOperation(db, "t1", { type: "undo", targetSeq: r1.seq });
    expect(undoneAdd.applied).toBe(true);
    expect(undoneAdd.trip.stops).toHaveLength(0);

    for (let i = 0; i < 60; i++) {
      applyOperation(db, "t1", { type: "addStop", stop: makeStop(`x-${i}`, `Stop ${i}`) });
    }
    expect(getHistoryRows(db, "t1")).toHaveLength(50);
    db.close();
  });

  it("supports adding days, moving stops between days, deleting a day, and undoing", () => {
    const db = openDb(":memory:");
    createTripRecord(db, "t1");

    applyOperation(db, "t1", { type: "addDay" });
    const d3 = applyOperation(db, "t1", { type: "addDay" });
    expect(d3.trip.dayCount).toBe(3);

    applyOperation(db, "t1", { type: "addStop", stop: { ...makeStop("s1", "A"), day: 1 } });
    applyOperation(db, "t1", { type: "addStop", stop: { ...makeStop("s2", "B"), day: 2 } });
    applyOperation(db, "t1", { type: "addStop", stop: { ...makeStop("s3", "C"), day: 3 } });

    const moved = applyOperation(db, "t1", { type: "updateStop", stopId: "s1", patch: { day: 2 } });
    expect(moved.trip.stops.find((s) => s.id === "s1")?.day).toBe(2);

    const del = applyOperation(db, "t1", { type: "deleteDay", day: 2 });
    expect(del.applied).toBe(true);
    expect(del.trip.dayCount).toBe(2);
    expect(del.trip.stops.map((s) => ({ id: s.id, day: s.day }))).toEqual([{ id: "s3", day: 2 }]);

    const undone = applyOperation(db, "t1", { type: "undo", targetSeq: del.seq });
    expect(undone.trip.dayCount).toBe(3);
    expect(undone.trip.stops.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
    db.close();
  });

  it("supports stop start time and per-day notes", () => {
    const db = openDb(":memory:");
    createTripRecord(db, "t1");
    applyOperation(db, "t1", { type: "addDay" });
    applyOperation(db, "t1", { type: "addStop", stop: { ...makeStop("s1", "A"), day: 1, time: "09:00" } });
    const updated = applyOperation(db, "t1", {
      type: "updateStop",
      stopId: "s1",
      patch: { time: "10:30" },
    });
    expect(updated.trip.stops[0]?.time).toBe("10:30");

    const dn1 = applyOperation(db, "t1", { type: "setDayNote", day: 2, note: "Hotel check-in 3pm" });
    expect(dn1.trip.dayNotes).toEqual({ 2: "Hotel check-in 3pm" });

    const undoneNote = applyOperation(db, "t1", { type: "undo", targetSeq: dn1.seq });
    expect(undoneNote.trip.dayNotes).toEqual({});

    applyOperation(db, "t1", { type: "setDayNote", day: 2, note: "Hotel check-in 3pm" });
    const del1 = applyOperation(db, "t1", { type: "deleteDay", day: 1 });
    expect(del1.trip.dayNotes).toEqual({ 1: "Hotel check-in 3pm" });
    db.close();
  });

  it("supports Ideas (day 0), trip title/startDate, and day subtitles", () => {
    const db = openDb(":memory:");
    createTripRecord(db, "t1");
    const meta = applyOperation(db, "t1", {
      type: "setTripMeta",
      title: "Tokyo Trip",
      startDate: "2026-12-20",
    });
    expect(meta.trip.title).toBe("Tokyo Trip");
    expect(meta.trip.startDate).toBe("2026-12-20");

    const idea = applyOperation(db, "t1", { type: "addStop", stop: { ...makeStop("s0", "Cafe"), day: 0 } });
    expect(idea.trip.stops[0]?.day).toBe(0);

    const wb = applyOperation(db, "t1", {
      type: "addStop",
      stop: {
        ...makeStop("wb1", "Japan Reel"),
        day: -1,
        lat: null,
        lng: null,
        linkUrl: "https://www.facebook.com/share/r/1DiS1zQoSY/",
        previewImage: "https://scontent.example.com/thumb.jpg",
      },
    });
    expect(wb.applied).toBe(true);
    expect(wb.trip.stops.find((s) => s.id === "wb1")?.day).toBe(-1);
    expect(wb.trip.stops.find((s) => s.id === "wb1")?.linkUrl).toBe("https://www.facebook.com/share/r/1DiS1zQoSY/");

    const dayTitle = applyOperation(db, "t1", { type: "setDayTitle", day: 1, title: "Shibuya" });
    expect(dayTitle.trip.dayTitles).toEqual({ 1: "Shibuya" });

    const undone = applyOperation(db, "t1", { type: "undo", targetSeq: dayTitle.seq });
    expect(undone.trip.dayTitles).toEqual({});

    // Regression: replaceTrip preserves stop.time and empty dayCount, and deleteDay undo restores dayNotes/dayTitles
    applyOperation(db, "t1", { type: "addDay" });
    applyOperation(db, "t1", { type: "setDayTitle", day: 1, title: "Day One" });
    applyOperation(db, "t1", { type: "setDayNote", day: 1, note: "Bring umbrella" });
    const timedStop = { ...makeStop("t1-s", "Breakfast"), day: 1, time: "08:30", tag: "food" };
    applyOperation(db, "t1", { type: "addStop", stop: timedStop });
    const toWb = applyOperation(db, "t1", { type: "updateStop", stopId: "t1-s", patch: { whiteboard: true } });
    expect(toWb.trip.stops.find((s) => s.id === "t1-s")?.whiteboard).toBe(true);
    const replaced = applyOperation(db, "t1", { type: "replaceTrip", stops: [timedStop] });
    expect(replaced.trip.stops[0]?.time).toBe("08:30");
    expect(replaced.trip.stops[0]?.tag).toBe("food");
    expect(replaced.trip.dayCount).toBe(2);

    const delDay1 = applyOperation(db, "t1", { type: "deleteDay", day: 1 });
    expect(delDay1.trip.dayNotes).toEqual({});
    expect(delDay1.trip.dayTitles).toEqual({});
    const undoDelDay1 = applyOperation(db, "t1", { type: "undo", targetSeq: delDay1.seq });
    expect(undoDelDay1.trip.dayNotes).toEqual({ 1: "Bring umbrella" });
    expect(undoDelDay1.trip.dayTitles).toEqual({ 1: "Day One" });

    // Atomic replaceTrip with metadata + dayTitles/dayNotes and 1-click undo
    const atomicReplace = applyOperation(db, "t1", {
      type: "replaceTrip",
      title: "Kyoto Merge",
      startDate: "2026-05-10",
      dayCount: 3,
      dayTitles: { 1: "Fushimi", 3: "Arashiyama" },
      dayNotes: { 1: "Start early" },
      stops: [{ ...makeStop("ky1", "Fushimi Inari"), day: 1 }],
    });
    expect(atomicReplace.trip.title).toBe("Kyoto Merge");
    expect(atomicReplace.trip.startDate).toBe("2026-05-10");
    expect(atomicReplace.trip.dayCount).toBe(3);
    expect(atomicReplace.trip.dayTitles).toEqual({ 1: "Fushimi", 3: "Arashiyama" });
    expect(atomicReplace.trip.dayNotes).toEqual({ 1: "Start early" });

    const undoAtomic = applyOperation(db, "t1", { type: "undo", targetSeq: atomicReplace.seq });
    expect(undoAtomic.trip.title).toBe("Tokyo Trip");
    expect(undoAtomic.trip.startDate).toBe("2026-12-20");
    expect(undoAtomic.trip.dayCount).toBe(2);
    expect(undoAtomic.trip.dayTitles).toEqual({ 1: "Day One" });
    expect(undoAtomic.trip.dayNotes).toEqual({ 1: "Bring umbrella" });

    // Backup flag persists independently of category tag and supports undo
    const addedBackup = applyOperation(db, "t1", {
      type: "addStop",
      stop: { ...makeStop("bk1", "Ramen Alt"), day: 1, tag: "food", backup: true },
    });
    expect(addedBackup.trip.stops.find((s) => s.id === "bk1")?.backup).toBe(true);
    expect(addedBackup.trip.stops.find((s) => s.id === "bk1")?.tag).toBe("food");

    const promoted = applyOperation(db, "t1", {
      type: "updateStop",
      stopId: "bk1",
      patch: { backup: false },
    });
    expect(promoted.trip.stops.find((s) => s.id === "bk1")?.backup).toBe(false);
    expect(promoted.trip.stops.find((s) => s.id === "bk1")?.tag).toBe("food");

    const undoPromote = applyOperation(db, "t1", { type: "undo", targetSeq: promoted.seq });
    expect(undoPromote.trip.stops.find((s) => s.id === "bk1")?.backup).toBe(true);
    db.close();
  });
});
