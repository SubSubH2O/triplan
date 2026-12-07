# Tasks: Triplan v1

Rules: one task at a time, test first for logic, each task ends with its Verify step passing, commit after each task.

## Phase 1: Foundation
- [x] **T1: Scaffold repo**
  - Acceptance: TypeScript strict, Vitest, ESLint, `.gitignore`, scripts from SPEC Commands exist.
  - Verify: `npm run typecheck && npm test && npm run lint` pass on an empty test.
  - Files: `package.json`, `tsconfig.json`, `eslint.config.js`, `.gitignore`, `vitest.config.ts`
- [x] **T2: Shared types**
  - Acceptance: `Stop`, `Trip`, `Operation` types and a runtime schema for operations.
  - Verify: unit test accepts valid operations and rejects malformed ones.
  - Files: `src/shared/types.ts`, `src/shared/operations.ts`, `tests/operations.test.ts`

## Phase 2: Parser
- [x] **T3: Fixtures**
  - Acceptance: the four SPEC fixtures stored as resolved URL plus expected stops.
  - Verify: files load in a test.
  - Files: `tests/fixtures/links.json`
- [x] **T4: LinkParser for place URLs**
  - Acceptance: `!3d!4d` pin, not `@`. Names decoded. Fixtures 1 to 3 pass.
  - Verify: `npm test -- parser`
  - Files: `src/parser/url-patterns.ts`, `src/parser/parse.ts`, `tests/parser.test.ts`
- [x] **T5: LinkParser for `/dir/` URLs**
  - Acceptance: 4 stops in order with coordinates. Missing block gives a stop with no coordinates.
  - Verify: `npm test -- parser`
  - Files: same as T4
- [x] **T6: Extract URL from pasted text**
  - Acceptance: "Name\nhttps://maps.app.goo.gl/x" yields the URL.
  - Verify: unit test.
  - Files: `src/parser/extract-url.ts`, `tests/extract-url.test.ts`

## Phase 3: Resolver
- [x] **T7: Safe resolver**
  - Acceptance: HTTPS only, exact host allowlist, per-hop validation, private IP block, redirect, size and time caps, blocks `/url?q=`.
  - Verify: tests for each rejection, plus a manual run on the three short links.
  - Files: `src/server/resolver.ts`, `tests/resolver.test.ts`

## Phase 4: Server core
- [x] **T8: SQLite store**
  - Acceptance: trips, stops, history tables, WAL mode, `deleted` flag, size caps.
  - Verify: store tests, data survives reopening the database.
  - Files: `src/server/db.ts`, `tests/db.test.ts`
- [x] **T9: Operation engine**
  - Acceptance: add, move (missing anchor goes to end), update, remove (tombstone), replace, undo. Sequence numbers.
  - Verify: ordering and tombstone tests.
  - Files: `src/server/operations.ts`, `tests/operations-engine.test.ts`
- [x] **T10: HTTP API and limits**
  - Acceptance: create trip, load trip, delete trip, resolve endpoint, rate limits, security headers.
  - Verify: integration tests, headers include `Referrer-Policy: no-referrer` and CSP.
  - Files: `src/server/app.ts`, `src/server/limits.ts`, `tests/api.test.ts`

## Phase 5: Providers
- [ ] **T11: Geocoder and Router interfaces**
  - Acceptance: Nominatim (1 request per second queue, cache, User-Agent) and OSRM (overlapping chunks, all-or-nothing).
  - Verify: mocked-network tests.
  - Files: `src/providers/*.ts`, `tests/providers.test.ts`

## Phase 6: Client
- [ ] **T12: Map and stop list**
  - Acceptance: numbered pins, list, click to focus, responsive layout.
  - Verify: manual check at desktop and phone widths.
  - Files: `src/client/*`
- [ ] **T13: Paste flow**
  - Acceptance: paste adds stops, Replace or Append prompt, duplicate warning, approximate pin state.
  - Verify: manual run with all four fixtures.
  - Files: `src/client/paste.ts`, `src/client/prompts.ts`
- [ ] **T14: Drag reorder, edit, delete, history UI**
  - Acceptance: reorder redraws the route, fields editable, undo works.
  - Verify: manual check.
  - Files: `src/client/*`

## Phase 7: Sync
- [ ] **T15: WebSocket sync**
  - Acceptance: operations broadcast in order, resync on gap, Origin check, schema validation, connection limits.
  - Verify: test with two clients, then two browser tabs.
  - Files: `src/server/ws.ts`, `src/client/sync.ts`, `tests/ws.test.ts`
- [ ] **T16: Presence and highlights**
  - Acceptance: "N people here", own edits not highlighted.
  - Verify: two tabs.
  - Files: `src/server/ws.ts`, `src/client/*`

## Phase 8: Export
- [ ] **T17: Export plan**
  - Acceptance: print page, Markdown file, route links split at 9 waypoints, all text escaped.
  - Verify: export test with hostile names, manual print preview.
  - Files: `src/client/export.ts`, `tests/export.test.ts`

## Phase 9: Ship
- [ ] **T18: Docker and compose**
  - Acceptance: non-root, default data volume, one command starts it.
  - Verify: `docker compose up`, create a trip, restart, trip remains.
  - Files: `Dockerfile`, `docker-compose.yml`, `Caddyfile.example`
- [ ] **T19: CI and weekly link check**
  - Acceptance: lint, typecheck, test, build on push. Weekly job re-resolves fixtures, opens one issue.
  - Verify: workflow runs green.
  - Files: `.github/workflows/*`
- [ ] **T20: README and licence**
  - Acceptance: quickstart, config table (Geocoder, Router, contact email), screenshots, security notes.
  - Verify: a clean clone follows the README successfully.
  - Files: `README.md`, `LICENSE`
