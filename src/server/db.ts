import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export const MAX_STOPS_PER_TRIP = 200;
export const MAX_HISTORY_PER_TRIP = 50;
export const MAX_TRIP_BYTES = 1_000_000;

export interface StopRow {
  trip_id: string;
  id: string;
  position: number;
  name: string;
  description: string;
  note: string;
  lat: number | null;
  lng: number | null;
  approximate: number;
  place_id: string | null;
  source_url: string | null;
  link_url: string | null;
  preview_image: string | null;
  day: number;
  time: string;
  tag: string;
  backup: number | null;
  whiteboard: number | null;
  deleted: number;
}

export interface TripRow {
  id: string;
  seq: number;
  title: string;
  start_date: string;
  day_count: number;
  created_at: number;
  updated_at: number;
}

export interface HistoryRow {
  trip_id: string;
  seq: number;
  op_json: string;
  inverse_json: string;
  created_at: number;
}

/** Open and initialize the SQLite database in WAL mode. */
export function openDb(dbPath: string): Database.Database {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS trips (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL DEFAULT '',
      day_count INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stops (
      trip_id TEXT NOT NULL,
      id TEXT NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      note TEXT NOT NULL,
      lat REAL,
      lng REAL,
      approximate INTEGER NOT NULL,
      place_id TEXT,
      source_url TEXT,
      link_url TEXT,
      preview_image TEXT,
      day INTEGER NOT NULL DEFAULT 1,
      time TEXT NOT NULL DEFAULT '',
      tag TEXT NOT NULL DEFAULT '',
      backup INTEGER,
      whiteboard INTEGER,
      deleted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (trip_id, id),
      FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS day_notes (
      trip_id TEXT NOT NULL,
      day INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (trip_id, day),
      FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_stops_trip_active
      ON stops (trip_id, deleted, position);

    CREATE TABLE IF NOT EXISTS history (
      trip_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      op_json TEXT NOT NULL,
      inverse_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (trip_id, seq),
      FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
    );
  `);

  const tripCols = db.prepare("PRAGMA table_info(trips)").all() as { name: string }[];
  if (!tripCols.some((c) => c.name === "day_count")) {
    db.exec("ALTER TABLE trips ADD COLUMN day_count INTEGER NOT NULL DEFAULT 1");
  }
  if (!tripCols.some((c) => c.name === "title")) {
    db.exec("ALTER TABLE trips ADD COLUMN title TEXT NOT NULL DEFAULT ''");
  }
  if (!tripCols.some((c) => c.name === "start_date")) {
    db.exec("ALTER TABLE trips ADD COLUMN start_date TEXT NOT NULL DEFAULT ''");
  }

  const dayNoteCols = db.prepare("PRAGMA table_info(day_notes)").all() as { name: string }[];
  if (!dayNoteCols.some((c) => c.name === "title")) {
    db.exec("ALTER TABLE day_notes ADD COLUMN title TEXT NOT NULL DEFAULT ''");
  }

  const cols = db.prepare("PRAGMA table_info(stops)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "source_url")) {
    db.exec("ALTER TABLE stops ADD COLUMN source_url TEXT");
  }
  if (!cols.some((c) => c.name === "day")) {
    db.exec("ALTER TABLE stops ADD COLUMN day INTEGER NOT NULL DEFAULT 1");
  }
  if (!cols.some((c) => c.name === "time")) {
    db.exec("ALTER TABLE stops ADD COLUMN time TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.some((c) => c.name === "preview_image")) {
    db.exec("ALTER TABLE stops ADD COLUMN preview_image TEXT");
  }
  if (!cols.some((c) => c.name === "link_url")) {
    db.exec("ALTER TABLE stops ADD COLUMN link_url TEXT");
  }
  if (!cols.some((c) => c.name === "tag")) {
    db.exec("ALTER TABLE stops ADD COLUMN tag TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.some((c) => c.name === "backup")) {
    db.exec("ALTER TABLE stops ADD COLUMN backup INTEGER");
  }
  if (!cols.some((c) => c.name === "whiteboard")) {
    db.exec("ALTER TABLE stops ADD COLUMN whiteboard INTEGER");
  }

  return db;
}

export function createTripRecord(db: Database.Database, id: string, maxTrips = 50_000): TripRow {
  const count = (db.prepare("SELECT COUNT(*) AS cnt FROM trips").get() as { cnt: number }).cnt;
  if (count >= maxTrips) {
    throw new Error("Global trip storage limit reached");
  }
  const now = Date.now();
  db.prepare(
    "INSERT INTO trips (id, seq, title, start_date, day_count, created_at, updated_at) VALUES (?, 0, '', '', 1, ?, ?)",
  ).run(id, now, now);
  return { id, seq: 0, title: "", start_date: "", day_count: 1, created_at: now, updated_at: now };
}

export function deleteTripRecord(db: Database.Database, id: string): boolean {
  const info = db.prepare("DELETE FROM trips WHERE id = ?").run(id);
  return info.changes > 0;
}

export function getTripRecord(db: Database.Database, id: string): TripRow | null {
  const row = db
    .prepare("SELECT id, seq, title, start_date, day_count, created_at, updated_at FROM trips WHERE id = ?")
    .get(id) as TripRow | undefined;
  return row ?? null;
}

export function getActiveStopRows(db: Database.Database, tripId: string): StopRow[] {
  return db
    .prepare(
      `SELECT trip_id, id, position, name, description, note, lat, lng, approximate, place_id, source_url, link_url, preview_image, day, time, tag, backup, whiteboard, deleted
       FROM stops WHERE trip_id = ? AND deleted = 0 ORDER BY position ASC`,
    )
    .all(tripId) as StopRow[];
}

export function getStopRow(db: Database.Database, tripId: string, stopId: string): StopRow | null {
  const row = db
    .prepare(
      `SELECT trip_id, id, position, name, description, note, lat, lng, approximate, place_id, source_url, link_url, preview_image, day, time, tag, backup, whiteboard, deleted
       FROM stops WHERE trip_id = ? AND id = ?`,
    )
    .get(tripId, stopId) as StopRow | undefined;
  return row ?? null;
}

export function getDayNotes(db: Database.Database, tripId: string): Record<number, string> {
  const rows = db
    .prepare("SELECT day, note FROM day_notes WHERE trip_id = ? AND note != ''")
    .all(tripId) as { day: number; note: string }[];
  const out: Record<number, string> = {};
  for (const r of rows) {
    out[r.day] = r.note;
  }
  return out;
}

export function getDayTitles(db: Database.Database, tripId: string): Record<number, string> {
  const rows = db
    .prepare("SELECT day, title FROM day_notes WHERE trip_id = ? AND title != ''")
    .all(tripId) as { day: number; title: string }[];
  const out: Record<number, string> = {};
  for (const r of rows) {
    out[r.day] = r.title;
  }
  return out;
}

export function getHistoryRows(db: Database.Database, tripId: string): HistoryRow[] {
  return db
    .prepare(
      "SELECT trip_id, seq, op_json, inverse_json, created_at FROM history WHERE trip_id = ? ORDER BY seq DESC LIMIT ?",
    )
    .all(tripId, MAX_HISTORY_PER_TRIP) as HistoryRow[];
}
