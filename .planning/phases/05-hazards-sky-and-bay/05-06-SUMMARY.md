---
phase: 05-hazards-sky-and-bay
plan: 06
subsystem: web-map
tags: [hazards, maplibre, tags, label-budget, card]
requires: [05-04]
provides: [hazard map tags, warning polygons, hazardCardContent, PRIO constants, MapHandle.focusItem]
affects: [05-08 banner (focusItem), 05-10 planes and ships (PRIO.plane, PRIO.ship)]
key-files:
  created: [web/src/map/sky-card.ts, web/src/map/sky-card.test.ts]
  modified: [web/src/map/tags.ts, web/src/map/tags.test.ts, web/src/map/card.ts, web/src/map/card.test.ts, web/src/map/map.ts, web/src/map/map.test.ts, web/src/map/types.ts, web/public/icons.svg, web/src/styles/tags.css, web/src/styles/tokens.css, web/src/app.test.ts]
decisions:
  - "Hazard polygons use three layers: hazard-fill, hazard-line (severity 3, solid red) and hazard-line-info (severity 1, dashed blue), because line-dasharray is not data-driven"
  - "Tag distance for hazards is the server's detail.dist_m (nearest part of the area), not the tag point distance"
metrics:
  tasks: 3
  completed: 2026-12-09
---

# Phase 5 Plan 06: Hazard map marks Summary

Hazards now show on the 3D map as tags (class glyph, table name, red only at severity 3, dashed and dim for planned burns), warning polygons under the buildings, a hazard card with a user-tapped `Open VicEmergency` link, and a `focusItem(id)` entry point on the map handle.

## Commits

- cb73e9e Task 1: hazard card and card link support
- d3c226b Task 2: hazard tags, PRIO budget, sprites, CSS
- b6419c9 Task 3: polygons, focusItem, hazards-note avoid area

## What was built

- `sky-card.ts` `hazardCardContent(item, nowMs, approx)`: title from the level table (`PLANNED BURN` for planned, `INCIDENT` for no level, `WARNING` for unknown), rows Status, Action, Place, Updated only when known, link and `Source: VicEmergency` caveat. Never reads cap, text, webBody or sourceTitle. `loc` goes through textContent.
- `card.ts`: `CardContent` gains optional `link` (rendered as `a.card-link`, `_blank`, `noopener noreferrer`) and `cls` (extra root classes, e.g. `hazard red`).
- `tags.ts`: exported `PRIO` (stop 0, vehicle 1, plane 2, ship 3, hazard 4, camera 5); `TagCand.red`; `assignTags` takes stops, vehicles, up to 3 red hazards, up to 3 red cameras (all exempt from cap and overlap), then the rest under the zoom cap. Worst case 6+8+3+3 = 20 labelled, asserted by test. `HAZARD_DESC` (glyph by kind, `warn` fallback, aria `{name}, {distance} {direction}, {level or status}`, whole km for saved places). `pointOf` is exported and falls back to `detail.label_pt` for polygon-only hazards.
- `icons.svg`: `haz-fire`, `haz-flood`, `haz-storm`.
- `tags.css`: `.map-tag.hazard.red`, `.hazard.burn`, `.card.hazard(.red)`, `.card-link`. `tokens.css`: `--o-hazard-fill: 0.16`.
- `map.ts`: source `hazards` plus layers added (once, queued until the style is ready) before `buildings-3d`; `setData` on later profiles; `hazards` joined to TAG_LAYERS; `focusItem(id)` shares `goToItem` with `focusStop`; edge-pointer avoid list includes a visible `.hazards-note`.

## Deviations from Plan

**1. [Rule 3 - blocking] app.test.ts map mocks**: `MapHandle` gained `focusItem`, so four mock handles in `web/src/app.test.ts` failed `tsc --noEmit` (part of `npm run build`). Added `focusItem: vi.fn(() => false)` to each. Minimal edit, not in the plan's file list.

**2. Dashed outline as a separate layer**: the plan names `hazard-line` for both severities. `line-dasharray` cannot be data-driven, so severity 1 is drawn by an extra layer `hazard-line-info`; `hazard-line` is severity 3 only.

**3. Card CSS location**: card styles live in `tags.css` (already in the plan's list), so no extra stylesheet was touched.

## Known limits

- Layer order: radar is added lazily by `radar.ts` with `beforeId: "buildings-3d"`, hazard layers likewise. If hazards are created before the first radar frame, radar sits above the hazard areas rather than below. Cosmetic; radar.ts is outside this plan.
- Hazard toggle filtering (non-red hidden when Hazards is off) is not in this plan; the map renders whatever hazards items the profile holds.
- Visual look of the new sprites and tags was not checked on a device.

## Verification

- `npx vitest run src/map/sky-card.test.ts src/map/card.test.ts`: 2 files, 31 tests passed.
- `npx vitest run src/map/tags.test.ts`: 55 passed.
- `npx vitest run src/map/map.test.ts`: 58 passed.
- `npx tsc --noEmit`: clean.
- `npm --prefix web run build`: succeeded.
- Full `npx vitest run`: 45 files, 593 tests passed.
- Acceptance greps: `noopener noreferrer` in card.ts matches; no `innerHTML` or `setAttribute("style"` in sky-card.ts or card.ts; `export const PRIO` present; 3 `haz-` symbols; `--o-hazard-fill` in tokens.css; `focusItem` in types.ts and map.ts.

## Threat model

T-05-06-01 (loc via textContent, tested with markup), T-05-06-02 (one source, setData, rings only for severity >= 1 from the server), T-05-06-04 (MAX_FULL 20 asserted) mitigated. T-05-06-03 accepted: constant URL, user tap only.

## Self-Check: PASSED

Files created exist (sky-card.ts, sky-card.test.ts); commits cb73e9e, d3c226b, b6419c9 present.
