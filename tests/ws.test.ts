import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createTripRecord, openDb } from "../src/server/db.js";
import { attachWebSocket, isAllowedOrigin } from "../src/server/ws.js";

function createQueue(ws: WebSocket) {
  const buffered: Record<string, unknown>[] = [];
  const waiters: ((msg: Record<string, unknown>) => void)[] = [];

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter) {
      waiter(msg);
    } else {
      buffered.push(msg);
    }
  });

  return {
    next(): Promise<Record<string, unknown>> {
      const existing = buffered.shift();
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const onErr = () => reject(new Error("WebSocket error"));
        ws.addEventListener("error", onErr, { once: true });
        waiters.push((msg) => {
          ws.removeEventListener("error", onErr);
          resolve(msg);
        });
      });
    },
  };
}

describe("WebSocket sync", () => {
  it("validates origins", () => {
    expect(isAllowedOrigin("https://triplan.example.com", "triplan.example.com")).toBe(true);
    expect(isAllowedOrigin("https://evil.com", "triplan.example.com")).toBe(false);
    expect(isAllowedOrigin("http://localhost:5173", "localhost:3000")).toBe(true);
  });

  it("syncs operations and presence between two clients", async () => {
    const db = openDb(":memory:");
    createTripRecord(db, "trip-ws");
    const app = createApp({ db });
    const { injectWebSocket } = attachWebSocket(app, db);

    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    injectWebSocket(server);
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));

    const { port } = server.address() as AddressInfo;
    const url = `ws://127.0.0.1:${port}/ws?trip=trip-ws`;

    const c1 = new WebSocket(url);
    const q1 = createQueue(c1);
    const c1State = await q1.next();
    expect(c1State.type).toBe("state");
    const c1Presence = await q1.next();
    expect(c1Presence).toEqual({ type: "presence", count: 1 });

    const c2 = new WebSocket(url);
    const q2 = createQueue(c2);
    const c2State = await q2.next();
    expect(c2State.type).toBe("state");

    const p1 = await q1.next();
    const p2 = await q2.next();
    expect(p1).toEqual({ type: "presence", count: 2 });
    expect(p2).toEqual({ type: "presence", count: 2 });

    c1.send(
      JSON.stringify({
        type: "op",
        op: {
          type: "addStop",
          stop: {
            id: "s1",
            name: "MMU Cyberjaya",
            description: "",
            note: "",
            lat: 2.9277715,
            lng: 101.6419004,
            approximate: false,
          },
        },
      }),
    );

    const b1 = await q1.next();
    const b2 = await q2.next();
    expect(b1.type).toBe("op");
    expect(b1.seq).toBe(1);
    expect(b2.seq).toBe(1);
    expect(b1.by).toBe(c1State.connId);
    expect(b2.by).not.toBe(c2State.connId);

    c1.close();
    c2.close();
    server.close();
    db.close();
  });
});
