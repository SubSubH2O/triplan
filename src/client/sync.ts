import type { Operation, Trip } from "../shared/types.js";

export interface HistoryEntry {
  seq: number;
  op: Operation;
  createdAt: number;
}

export interface SyncHandlers {
  onState: (trip: Trip, history: HistoryEntry[], connId: string) => void;
  onRemoteOp: (trip: Trip, history: HistoryEntry[], op: Operation, by: string, isSelf: boolean) => void;
  onPresence: (count: number) => void;
  onStatus: (text: string, isError?: boolean) => void;
}

export interface SyncClient {
  sendOp(op: Operation): boolean;
  close(): void;
}

export function connectTripSync(tripId: string, handlers: SyncHandlers): SyncClient {
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let lastSeq = 0;
  let myConnId = "";
  let retryMs = 500;
  let pingTimer: number | null = null;
  let reconnectTimer: number | null = null;

  function connect() {
    if (closedByUser) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws?trip=${encodeURIComponent(tripId)}`);

    ws.addEventListener("open", () => {
      retryMs = 500;
      handlers.onStatus("Connected");
      pingTimer = window.setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25_000);
    });

    ws.addEventListener("message", (ev) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.type === "state") {
        const trip = msg.trip as Trip;
        const history = (msg.history as HistoryEntry[]) ?? [];
        myConnId = String(msg.connId ?? "");
        lastSeq = trip.seq;
        handlers.onState(trip, history, myConnId);
        return;
      }

      if (msg.type === "op") {
        const seq = Number(msg.seq);
        if (seq !== lastSeq + 1) {
          ws?.send(JSON.stringify({ type: "resync" }));
          return;
        }
        lastSeq = seq;
        const trip = msg.trip as Trip;
        const history = (msg.history as HistoryEntry[]) ?? [];
        const op = msg.op as Operation;
        const by = String(msg.by ?? "");
        handlers.onRemoteOp(trip, history, op, by, by === myConnId);
        return;
      }

      if (msg.type === "presence") {
        handlers.onPresence(Number(msg.count ?? 1));
        return;
      }

      if (msg.type === "rejected" || msg.type === "error") {
        handlers.onStatus(String(msg.reason ?? msg.message ?? "Sync error"), true);
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resync" }));
        }
      }
    });

    ws.addEventListener("close", () => {
      if (pingTimer !== null) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (!closedByUser) {
        handlers.onStatus("Reconnecting...", false);
        reconnectTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, 5000);
      }
    });
  }

  connect();

  return {
    sendOp(op: Operation): boolean {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "op", op }));
        return true;
      }
      handlers.onStatus("Not connected yet; please try again", true);
      return false;
    },
    close() {
      closedByUser = true;
      if (pingTimer !== null) clearInterval(pingTimer);
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      ws?.close();
    },
  };
}
