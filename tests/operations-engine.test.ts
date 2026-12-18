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
});
