# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Friends and small groups planning a trip together across desktop and mobile devices. They collect places from Google Maps links or place searches and need a shared, effortless day-by-day itinerary and map workflow without signing up for accounts.

## Product Purpose

Triplan turns pasted Google Maps links and place searches into a collaborative multi-day itinerary with numbered map pins, driving routes, stop notes, times, and place photos. Success means a group can open a single shared link, organize days and route order smoothly on desktop or mobile, and export or print the plan with zero friction.

## Positioning

Instant, zero-account, self-hosted collaborative trip planning powered by OpenStreetMap/Nominatim/OSRM—no Google Maps API key, no login walls, and live WebSocket sync behind one shareable URL.

## Operating Context

- Group planning sessions where one person creates `/t/:id` and shares the URL so anyone can edit live.
- Desktop split-pane planning (itinerary + interactive Leaflet map) and mobile on-the-go itinerary/map checking.
- Capturing places by pasting Google Maps URLs (including short links) or searching place names, then organizing across days, reordering via drag-and-drop, adding times/notes/day notes, and exporting to Markdown or printable HTML.

## Capabilities and Constraints

- **Core capabilities:** Create/share trip (`/t/:id`), paste Google Maps links (single or multi-URL) or search places, multi-day tabs (add/delete/rename days, day notes), drag-and-drop stop reordering, inline stop editing (name, time, coordinates, note, description), place photos, driving route calculation and leg durations/distances, live WebSocket sync with presence/connection state, 50-entry undo/history, Markdown & printable HTML export, delete trip.
- **Technical & security constraints:**
  - Self-hosted Hono + SQLite + Vite + TypeScript + Leaflet + SortableJS.
  - No accounts and no Google Maps API key.
  - Strict Content-Security-Policy (`default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://upload.wikimedia.org`, `connect-src 'self' ws: wss: https://nominatim.openstreetmap.org https://router.project-osrm.org`).
  - `Referrer-Policy: no-referrer` and escaped DOM/HTML/Markdown exports.
- **UI/UX constraint:** Remove unnecessary header/subheader chrome so the workspace leads directly without bloated banners.

## Brand Commitments

- Keep the **Triplan** product name.
- Preserve zero-account, one-link live sharing.
- Preserve all existing functional capabilities and self-hosted/CSP constraints.

## Evidence on Hand

- Incumbent client implementation in `src/client/` (`main.ts`, `styles.css`, `map.ts`, `export.ts`, `sync.ts`, `maps-link-el.ts`).
- Server API, WebSocket sync, and CSP in `src/server/`.
- Existing unit/integration tests in `tests/`.

## Product Principles

1. **Zero-friction collaboration:** One link opens a live, editable trip—no accounts, no onboarding walls.
2. **Itinerary and map as one workflow:** Selecting, reordering, or editing stops stays Effortlessly connected to pins and driving routes on both desktop and mobile.
3. **Workspace over chrome:** Eliminate unnecessary headers, subheaders, and decorative fluff; put the trip, stops, and map front and center.
4. **Fast capture, calm organization:** Pasting Google Maps links or searching places should feel immediate, with clear day structure and unobtrusive editing.
5. **Self-hosted resilience:** Respect strict CSP, no-referrer privacy, and open-data providers without external dependencies.
