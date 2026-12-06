# Plan: Triplan v1

Implements [SPEC.md](SPEC.md). Order is by dependency. The riskiest part (Google link parsing) comes first.

## Components and dependencies
```
shared types  ->  parser  ->  resolver  ->  server API  ->  sync  ->  client UI  ->  export  ->  Docker + CI
                                  providers (geocoder, router) feed the client and server
```

## Phases
1. **Foundation:** repo, TypeScript, lint, Vitest, shared types.
2. **Parser:** `LinkParser` and pattern file, tested on real fixtures.
3. **Resolver:** short link resolver with SSRF protection.
4. **Server core:** Hono, SQLite schema, trip create and load, operations and history, limits.
5. **Providers:** Nominatim queue and cache, OSRM route, behind interfaces.
6. **Client:** map, stop list, paste flow, drag reorder, approximate pins.
7. **Sync:** WebSocket, sequence numbers, resync, presence, highlights.
8. **Export:** printable page, Markdown, split route links.
9. **Ship:** Dockerfile, compose, Caddy example, CI, weekly link check, README.

## Parallel vs sequential
- Sequential: 1, then 2, then 3, then 4.
- After 4, phases 5 and 6 can run in parallel.
- Phase 7 needs 4 and 6. Phase 8 needs 6. Phase 9 comes last.

## Risks and mitigations
| Risk | Mitigation |
|---|---|
| Google changes URL format | Patterns in one data file, fixtures, weekly check |
| Consent page blocks resolver in some regions | Clear error and manual search box. Test from the VPS region |
| Nominatim or OSRM limits or blocks | Queue, cache, User-Agent, configurable base URL, all-or-nothing route |
| SSRF through the resolver | Exact host allowlist, per-hop validation, IP pinning, size and time caps |
| Sync divergence | Server-ordered operations, sequence numbers, resync, tombstones |
| Abuse of anonymous editing | Size caps, rate limits, storage cap, history, delete button |

## Verification checkpoints
- After phase 2: all fixtures parse to expected coordinates.
- After phase 3: resolver security tests pass and the three short links resolve.
- After phase 4: operation tests pass, a trip survives a server restart.
- After phase 7: two browsers stay in sync.
- After phase 9: `docker compose up` works from a clean clone.
