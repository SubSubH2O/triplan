import crypto from "node:crypto";
import type Database from "better-sqlite3";
import type { Hono } from "hono";
import { createNodeWebSocket } from "@hono/node-ws";
import type { WSContext } from "hono/ws";
import { parseOperation } from "../shared/operations.js";
import { getHistoryRows } from "./db.js";
import { createRateLimiter } from "./limits.js";
import { applyOperation, getTripState, OpError } from "./operations.js";

const MAX_WS_MESSAGE_BYTES = 256 * 1024;
const MAX_CONNS_PER_TRIP = 50;

interface RoomClient {
  connId: string;
  ws: WSContext;
}

export function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true; // non-browser clients or same-origin curl/tests
  try {
    const o = new URL(origin);
    if (host && o.host === host) return true;
    if (o.hostname === "localhost" || o.hostname === "127.0.0.1") return true;
    return false;
  } catch {
    return false;
  }
}

function sendJson(ws: WSContext, payload: unknown): void {
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // ignore closed socket
  }
}

export function attachWebSocket(app: Hono, db: Database.Database) {
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  const rooms = new Map<string, Set<RoomClient>>();

  function broadcast(tripId: string, payload: unknown): void {
    const room = rooms.get(tripId);
    if (!room) return;
    const text = JSON.stringify(payload);
    for (const client of room) {
      try {
        client.ws.send(text);
      } catch {
        // ignore closed socket
      }
    }
  }

  function readHistory(tripId: string) {
    return getHistoryRows(db, tripId).map((h) => ({
      seq: h.seq,
      op: JSON.parse(h.op_json),
      createdAt: h.created_at,
    }));
  }

  app.get(
    "/ws",
    upgradeWebSocket((c) => {
      const origin = c.req.header("origin");
      const host = c.req.header("host");
      const tripId = c.req.query("trip") ?? "";
      const connId = crypto.randomUUID();
      const limiter = createRateLimiter({ windowMs: 10_000, max: 60 });
      let clientRef: RoomClient | null = null;

      return {
        onOpen(_evt, ws) {
          if (!isAllowedOrigin(origin, host)) {
            sendJson(ws, { type: "error", message: "Origin not allowed" });
            ws.close(1008, "Origin not allowed");
            return;
          }

          const trip = getTripState(db, tripId);
          if (!trip) {
            sendJson(ws, { type: "error", message: "Trip not found" });
            ws.close(1008, "Trip not found");
            return;
          }

          let room = rooms.get(tripId);
          if (!room) {
            room = new Set();
            rooms.set(tripId, room);
          }
          if (room.size >= MAX_CONNS_PER_TRIP) {
            sendJson(ws, { type: "error", message: "Too many connections on this trip" });
            ws.close(1013, "Try again later");
            return;
          }

          clientRef = { connId, ws };
          room.add(clientRef);

          sendJson(ws, {
            type: "state",
            trip,
            history: readHistory(tripId),
            connId,
          });
          broadcast(tripId, { type: "presence", count: room.size });
        },

        onMessage(evt, ws) {
          if (!clientRef) return;

          const raw = typeof evt.data === "string" ? evt.data : String(evt.data);
          if (Buffer.byteLength(raw, "utf8") > MAX_WS_MESSAGE_BYTES) {
            sendJson(ws, { type: "error", message: "Message too large" });
            ws.close(1009, "Message too large");
            return;
          }

          if (!limiter.allow(connId)) {
            sendJson(ws, { type: "error", message: "Rate limit exceeded" });
            return;
          }

          let msg: unknown;
          try {
            msg = JSON.parse(raw);
          } catch {
            sendJson(ws, { type: "error", message: "Invalid JSON" });
            return;
          }

          if (typeof msg !== "object" || msg === null || !("type" in msg)) {
            sendJson(ws, { type: "error", message: "Malformed message" });
            return;
          }

          const msgType = (msg as { type: unknown }).type;
          if (msgType === "ping") {
            sendJson(ws, { type: "pong" });
            return;
          }

          if (msgType === "resync") {
            const trip = getTripState(db, tripId);
            if (!trip) {
              sendJson(ws, { type: "error", message: "Trip not found" });
              return;
            }
            sendJson(ws, {
              type: "state",
              trip,
              history: readHistory(tripId),
              connId,
            });
            return;
          }

          if (msgType === "op" && "op" in msg) {
            const op = parseOperation((msg as { op: unknown }).op);
            if (!op) {
              sendJson(ws, { type: "error", message: "Malformed operation" });
              return;
            }
            try {
              const result = applyOperation(db, tripId, op);
              if (result.applied) {
                broadcast(tripId, {
                  type: "op",
                  seq: result.seq,
                  op: result.op,
                  trip: result.trip,
                  history: readHistory(tripId),
                  by: connId,
                });
              } else {
                sendJson(ws, {
                  type: "rejected",
                  reason: result.reason ?? "Operation not applied",
                  seq: result.seq,
                });
              }
            } catch (err) {
              sendJson(ws, {
                type: "error",
                message: err instanceof OpError ? err.message : "Operation failed",
              });
            }
          }
        },

        onClose() {
          if (!clientRef) return;
          const room = rooms.get(tripId);
          if (!room) return;
          room.delete(clientRef);
          if (room.size === 0) {
            rooms.delete(tripId);
          } else {
            broadcast(tripId, { type: "presence", count: room.size });
          }
        },
      };
    }),
  );

  return { injectWebSocket, rooms };
}
