# Spec: Triplan

## Objective
Triplan is a collaborative trip planner website. Paste Google Maps links, get pins and a driving route on a map. Share one link and anyone can edit the trip live, with no accounts.

- **Users:** the author's family (non-technical) and developers who self-host it.
- **Success:** a family member opens a trip link on a phone, pastes a Google Maps link, sees a pin, reorders stops, and sees a friend's edit appear live.
- **Open source:** runnable by others with one Docker command.

## Assumptions (correct me)
1. Website only. No native app, no offline mode in v1.
2. No accounts and no device ID. The long random trip ID in the URL is the only key. Anyone with the link can view and edit.
3. Driving routes only. No transit or walking.
4. The author hosts a public instance on a VPS behind Caddy. Others self-host with Docker.
5. No Google Maps API and no API keys anywhere. Routes use OSRM, geocoding uses Nominatim, tiles use OpenStreetMap.
6. Single server process with SQLite (WAL mode). No horizontal scaling.

## Tech Stack
- Node.js (current LTS) and TypeScript, strict mode
- Server: Hono, `better-sqlite3`, WebSocket (`@hono/node-ws`)
- Client: Vite, TypeScript, Leaflet (no UI framework)
- Tests: Vitest
- Packaging: Docker, docker-compose, GitHub Actions

## Features (v1)
1. **Create trip:** home page creates a trip and redirects to `/t/<id>`. The page says "Save this link".
2. **Add stop by link:** paste a Google Maps link (text around the link is allowed).
   - Short links are resolved by the server.
   - Single-place link: append one stop.
   - Multi-stop `/dir/` link: ask "Replace current trip" or "Append".
   - Duplicate stop: warn "Already in your trip. Add anyway?"
3. **Stop fields:** name, description, note. Dates and times are free text in the note.
4. **Reorder:** drag a handle. Order is the route order.
5. **Map:** numbered pins and a driving route polyline. Click a stop to focus its pin and the reverse.
6. **Approximate pins:** when a link has no coordinates, geocode by name and mark the pin "Approximate location, please check". The user can drag it.
7. **Live sync:** WebSocket operations. A presence count ("N people here"). A stop edited by someone else is briefly highlighted.
8. **History:** undo and restore of the last ~50 changes, no names.
9. **Delete trip.**
10. **Export plan:** a printable page (save as PDF) and a Markdown file. Both include a Google Maps link for the whole route, split at 9 waypoints.
11. **Layout:** desktop list left, map right. Mobile small map on top, list below.

## Link parsing (verified against real links, 2026-12-07)
Short links `maps.app.goo.gl/<id>` return plain 302 redirects to long URLs.

| URL type | Pin coordinates | Order |
|---|---|---|
| `/maps/place/<name>/@lat,lng,z/data=...` | `!3d<LAT>!4d<LNG>` | one stop |
| `/maps/dir/<A>/<B>/.../@.../data=...` | per stop block `!1m5!1m1!1s<placeId>!2m2!1d<LNG>!2d<LAT>` | Nth path name matches Nth block |

- `@lat,lng` is the **map center, not the pin**. Never use it as a pin. Observed 1.9 km and 6 km off.
- Names in the path are URL-encoded (`%7C` is `|`, `%2F` is `/`) and use `+` for spaces.
- `!3e0` at the end of `/dir/` data is driving mode.
- Ignore `entry=`, `g_ep=`, `skid=`.
- Fallback order: pin coordinates, then Nominatim by name (marked approximate), then a clear error with a manual search box.
- Patterns live in one data file. The parsing function does not change when Google changes a format.

Fixtures (resolved 2026-12-07):
- `maps.app.goo.gl/54wcvADgidVW9ZhW8`: 8 Inch by Legend, Puchong. Pin 2.9794905, 101.6109883.
- `maps.app.goo.gl/3Xr368crsVrXV6E98`: AEON Mall Taman Equine. Pin 2.99525, 101.6751274. Center differs.
- `maps.app.goo.gl/51cQwRK2iLuKLH4Z8`: Main Place Mall. Pin 3.02632, 101.5811466. Center differs.
- `maps.app.goo.gl/Gb9KqdpuSY4L2Tgn8`: `/dir/` with 4 stops (AEON, Main Place Mall, MMU Cyberjaya 2.9277715, 101.6419004, SplashMania 2.8888213, 101.6164166).

## Swappable modules (facades)
- `LinkParser.parse(url) -> Stop[]`, driven by a pattern file.
- `Geocoder.search(query) -> { name, lat, lng }[]` (default: Nominatim).
- `Router.route(stops) -> { path, distance, duration }` (default: OSRM). Routes are all-or-nothing. Chunks overlap by one point.
- Provider and base URL are chosen in config.

## Sync model
- Client sends operations: `addStop`, `moveStop` (put X after Y), `updateStop`, `removeStop`, `setNote`, `replaceTrip`, `undo`.
- Every stop has a unique ID. The server applies operations in arrival order, assigns a sequence number, and broadcasts. Clients apply broadcasts in order and resync from the full state if they miss a number.
- `removeStop` sets a `deleted` flag. Later operations on that stop are ignored. This supports undo.
- `moveStop` with a missing anchor puts the stop at the end.
- Same-field concurrent edits: last write wins.
- A new client receives the full state first, then live operations.

## Security
- Resolver: HTTPS only, exact host allowlist (`maps.app.goo.gl`, `www.google.com`, `google.com`, `maps.google.com`, `goo.gl`). Re-validate every redirect hop. Pin the resolved IP and block private ranges. Block Google redirect endpoints such as `/url?q=`. Cap redirects, response size and time.
- Escape all untrusted text on screen and in exports. Leaflet popups use text nodes, never HTML. Send a CSP.
- `Referrer-Policy: no-referrer`, so the trip link does not leak to tile servers.
- WebSocket: check Origin, validate every message against a schema, cap message size and connections per IP and per trip.
- Limits: per-trip size cap (stops, note length, history), a global storage cap, trip-creation rate limit per IP.
- Nominatim and tile requests use a configurable User-Agent with a contact email. Geocoding is queued at 1 request per second and cached.
- Container runs as non-root. Secrets stay out of git. No API keys exist.

## Commands
```
Install:   npm install
Dev:       npm run dev:server   (terminal 1, API and WebSocket on :3000)
           npm run dev:client   (terminal 2, Vite on :5173, proxies /api and /ws to :3000)
Build:     npm run build
Start:     npm start            (one process serves the built client, API and WebSocket)
Test:      npm test
Lint:      npm run lint
Typecheck: npm run typecheck
Docker:    docker compose up
```

## Project Structure
```
src/server/        Hono app, WebSocket, SQLite, resolver, rate limits
src/client/        Vite app: map, stop list, sync client
src/shared/        Types and operation schemas used by both sides
src/parser/        LinkParser and url-patterns.ts (data only)
src/providers/     nominatim.ts, osrm.ts (one file per provider)
tests/             Unit and integration tests
tests/fixtures/    Real Google Maps URLs and expected stops
docs/              SPEC.md, PLAN.md, TASKS.md
```

## Code Style
```ts
// Providers implement a small interface and know nothing about the app.
export interface Geocoder {
  search(query: string): Promise<GeoResult[]>;
}

export const nominatim = (cfg: ProviderConfig): Geocoder => ({
  async search(query) {
    /* fetch, map to GeoResult, throw ProviderError on failure */
  },
});
```
- TypeScript strict, ES modules, no `any`.
- Small functions, early returns, no speculative abstractions.
- Names: `camelCase` values, `PascalCase` types, `kebab-case` files.

## Testing Strategy
- **Parser:** unit tests from the real fixtures above (the first test to write).
- **Resolver:** tests for blocked hosts, blocked private IPs, redirect caps, and unsafe redirect endpoints.
- **Sync:** server tests for operation ordering, tombstones, missing anchors, duplicate adds.
- **Providers:** mocked network, error handling and rate-limit queue.
- **E2E (later):** two browser tabs editing one trip.
- A weekly CI job resolves the fixtures and fails if parsing changes. It opens one issue, not one per run.

## Boundaries
- **Always:** write the test first for parser and sync logic, validate all input, escape all output, run `npm test` and `npm run lint` before each commit.
- **Ask first:** adding dependencies, schema changes, changing CI or the Docker image, changing the sync protocol.
- **Never:** commit secrets, add an API key requirement, follow a redirect without re-validating the host, render user text as HTML, remove a failing test without approval.

## Success Criteria
- All four fixtures parse to the exact coordinates listed above.
- Pasting each fixture in the UI adds the right pins and a route.
- A `/dir/` link shows the Replace or Append prompt.
- Two browsers on one trip see each other's add, move, edit and delete within 1 second.
- Resolver rejects `http://`, private IPs, and non-allowlisted hosts.
- `docker compose up` starts the app on one command and trips survive a container restart.
- `npm test`, `npm run lint` and `npm run typecheck` pass in CI.

## Out of Scope (v1)
Accounts, offline mode, PWA, route optimization, walking or transit modes, view-only links, real-time note merging.

## Open Questions
1. Per-trip limits: exact values for stops, note length and history size.
2. Global storage cap value for the public instance.
3. Untested: a `/dir/` link where a stop was typed as free text, links with more than 4 stops, and consent pages from other regions.
