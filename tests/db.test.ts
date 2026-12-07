import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTripRecord, deleteTripRecord, getTripRecord, openDb } from "../src/server/db.js";
import { applyOperation, getTripState } from "../src/server/operations.js";

describe("sqlite store", () => {
  it("persists trips and stops across database reopen in WAL mode", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "triplan-db-"));
    const dbPath = path.join(dir, "triplan.db");

    const db1 = openDb(dbPath);
    expect(db1.pragma("journal_mode", { simple: true })).toBe("wal");
    createTripRecord(db1, "trip-1");
    applyOperation(db1, "trip-1", {
      type: "addStop",
      stop: {
        id: "s1",
        name: "AEON Mall",
        description: "Mall",
        note: "1pm",
        lat: 2.99525,
        lng: 101.6751274,
        approximate: false,
      },
    });
    db1.close();

    const db2 = openDb(dbPath);
    const state = getTripState(db2, "trip-1");
    expect(state?.stops).toHaveLength(1);
    expect(state?.stops[0]?.name).toBe("AEON Mall");

    expect(deleteTripRecord(db2, "trip-1")).toBe(true);
    expect(getTripRecord(db2, "trip-1")).toBeNull();
    db2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("enforces global maxTrips cap", () => {
    const db = openDb(":memory:");
    createTripRecord(db, "t1", 1);
    expect(() => createTripRecord(db, "t2", 1)).toThrow("Global trip storage limit reached");
    db.close();
  });
});
