# Triplan

Collaborative trip planner. Paste Google Maps links, see numbered pins and a driving route on a map, and share one link so anyone can edit live. No accounts, no Google Maps API key.

## Quickstart (Docker)

```bash
git clone https://github.com/your-org/triplan.git
cd triplan
docker compose up -d
```

Open `http://localhost:3000`. Trip data is persisted in the `triplan_data` Docker volume (`/data/triplan.db`).

For public HTTPS on a VPS, put Caddy in front using [Caddyfile.example](Caddyfile.example).

## Local Development

Two terminals:

```bash
npm install
npm run dev:server   # Terminal 1: Hono API + WebSocket on :3000
npm run dev:client   # Terminal 2: Vite on :5173 (proxies /api and /ws to :3000)
```

Verify everything:

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP and WebSocket port |
| `DB_PATH` | `./data/triplan.db` | SQLite file path |
| `NOMINATIM_USER_AGENT` | `Triplan/0.1 (self-hosted)` | Required identifying header for Nominatim (set your contact email) |
| `NOMINATIM_BASE_URL` | `https://nominatim.openstreetmap.org` | Geocoder endpoint behind the `Geocoder` facade |
| `OSRM_BASE_URL` | `https://router.project-osrm.org` | Driving router endpoint behind the `Router` facade |

## Architecture

- **Swappable facades:** `LinkParser` ([src/parser/url-patterns.ts](src/parser/url-patterns.ts)), `Geocoder` ([src/providers/nominatim.ts](src/providers/nominatim.ts)), and `Router` ([src/providers/osrm.ts](src/providers/osrm.ts)).
- **Live sync:** Single-process Hono + SQLite (WAL mode) with sequenced WebSocket operations, tombstones, and a 50-entry undo history.
- **Security:**
  - Short-link resolver enforces HTTPS, exact Google host allowlist, per-hop validation, DNS IP pinning, private IP blocking, and size/redirect/timeout caps.
  - `Referrer-Policy: no-referrer` prevents trip IDs from leaking to tile servers.
  - Strict CSP, escaped DOM/HTML/Markdown exports, and per-IP/per-connection rate limits.

## License

[MIT](LICENSE)
