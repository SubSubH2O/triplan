import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.js";
import { openDb } from "./db.js";
import { attachWebSocket } from "./ws.js";

const port = Number(process.env.PORT ?? 3000);
const dbPath = process.env.DB_PATH ?? "./data/triplan.db";
const clientDist = path.resolve(process.cwd(), "dist/client");

const db = openDb(dbPath);
const app = createApp({ db });
const { injectWebSocket } = attachWebSocket(app, db);

if (fs.existsSync(clientDist)) {
  app.use("/*", serveStatic({ root: "./dist/client" }));
  app.get("*", serveStatic({ path: "./dist/client/index.html" }));
}

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Triplan listening on http://localhost:${info.port}`);
});
injectWebSocket(server);
