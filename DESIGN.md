# Design System — Triplan

**Direction:** Obsidian Monochrome Floating Sheets (Black & White + Luminous Rim Hover + 2-Sided Timeline)  
**Mode:** Operate (collaborative trip planning workspace)

## Palette

| Token | Value | Role |
|---|---|---|
| `--bg` | `#050507` | Deep obsidian canvas |
| `--surface` | `#0c0c0f` | Primary dark surface (floating sheets, popups, modals) |
| `--surface-elevated` | `#141419` | Timeline cards, inputs, secondary buttons |
| `--surface-subtle` | `#18181e` | Command pill, subtle containers |
| `--surface-hover` | `#202028` | Card hover surface |
| `--text` | `#fafafa` | Primary crisp white ink |
| `--muted` | `#a1a1aa` | Secondary copy, timestamps, labels (`>= 7:1` on `--surface`) |
| `--border` | `rgba(255, 255, 255, 0.13)` | Hairline borders |
| `--border-glow` | `rgba(255, 255, 255, 0.58)` | Luminous white/silver rim on hover & focus |
| `--accent` | `#ffffff` | Primary CTAs (`Share`, `Add`, `Save`), active pins, driving route |
| `--accent-ink` | `#050507` | Ink on inverted white buttons/pins (`>= 19:1` contrast) |
| `--danger` | `#f87171` | Destructive actions & error messages |

## Signature Moves

- **Pure B&W Luminous Rim Hover:** Inspired by high-contrast dark UI rim lighting stripped of color—hovering buttons, cards, or focusing the command pill illuminates a crisp white/silver border and soft outer glow (`--rim-glow`).
- **Full-Bleed Natural Color Map:** Standard OpenStreetMap tiles (zero API key, natural color) paired with dark obsidian zoom controls/popups and a crisp black driving route polyline with white casing.
- **Floating-Sheet Geometry (`> 900px`):** Translucent blurred obsidian itinerary sheet (`520px`) floating on the left, with the Google Maps–style detail sheet (`356px`) floating beside it when a stop is selected.
- **Minimalist Gapped 2-Sided Timeline (`Places` ← · → `Food & Dining`):** Delicate `1px` vertical line segments with clean breathing gaps above and below every `10px` dot (solid dot for Places, ringed dot for Food, illuminating bright white on hover/selection), with quiet stop numbers beside titles.
- **Mobile (`<= 900px`):** Collapses to a left-spine timeline inside a draggable/toggleable bottom sheet with a white inverted `Map` / `Itinerary` pill and full-screen detail sheet.
