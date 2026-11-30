---
phase: 04-environment-grid-water-and-ranking
plan: 11
subsystem: web-map
tags: [radar, maplibre, ENV-02, HUD-06]
requires: [04-09, 04-10 radar contract]
provides: [RadarOverlay, radarState, "#radarcal calibration mode"]
key-files:
  created: [web/src/map/radar.ts, web/src/map/radar.test.ts]
  modified: [web/src/map/map.ts, web/src/map/map.test.ts, web/src/styles/map.css, web/src/styles/tokens.css]
completed: 2026-12-01
---

# Phase 4 Plan 11: Radar overlay Summary

Same-origin BOM radar frame drawn under the 3D buildings, dimmed by age, hidden past 20 min, with a `Radar · 6m old` stamp and a `#radarcal` alignment mode.

## What was built
- `radar.ts`: pure `radarState` (only `/api/radar/` URLs, finite bounds, 0.5 / 0.3 / hidden bands, cal 0.8) and `RadarOverlay` (lazy source+layer before `buildings-3d`, `updateImage` only on a new url, paint only when the band changes, visibility toggle, never removes the source, textContent stamp, `stampRect()`).
- `map.ts`: overlay built after style ready, fed from `setProfile` and the existing 1 s `startTicker`; stamp rect joins the edge-pointer avoid list; `#radarcal` read once at createMap. No tags added.
- CSS: `.radar-stamp`, hidden via `body:has(.drawer.open)` when the drawer is above peek. Tokens `--o-radar`, `--o-radar-old`, `--c-radar-heavy`.

## Verification
- `npx vitest run src/map/radar.test.ts src/map/map.test.ts`: 58 passed.
- Full `npx vitest run`: 40 files, 520 tests passed. `npm run build`: succeeded (PWA precache 35 entries).
- grep for `removeSource|blob:|data:image` in radar.ts: no matches.

## Deviations
- None to the plan. Fake map in map.test.ts gained `setLayoutProperty`.
- Not covered by a test: the avoid-list wiring of `stampRect` in map.ts (only `stampRect()` null-when-hidden is tested). The `--o-radar*` tokens are defined but the opacity values are hard-coded in radar.ts (CSS tokens cannot feed MapLibre paint without reading them; kept simple).
- Radar bounds remain ASSUMED until 04-16 device check (`#radarcal`).

## Self-Check: PASSED
