---
phase: 04-environment-grid-water-and-ranking
plan: 14
subsystem: web-ui
tags: [layers, toggles, sheet, hud-08]
requires: [04-11, 04-13]
provides: [LayersSheet, layers button, layers sprite]
affects: [web/src/app.ts, web/src/ui/location-strip.ts]
key-files:
  created: [web/src/ui/layers-sheet.ts, web/src/ui/layers-sheet.test.ts]
  modified: [web/src/ui/location-strip.ts, web/src/styles/location.css, web/src/styles/tokens.css, web/public/icons.svg, web/src/app.ts]
metrics:
  completed: 2026-12-02
---

# Phase 4 Plan 14: Layers button and sheet Summary

A 48x48 layers button left of PIN opens a LAYERS bottom sheet with six role="switch" rows that flip the 04-13 toggles immediately (persisted by 04-13's saveToggles), with a blue some-off indicator and "Layers, some hidden" label.

## Tasks
1. LayersSheet (tests first-class in layers-sheet.test.ts), switch/track/thumb CSS, `--switch-*` tokens. Commit 2f45511.
2. `LocationStrip` layers button (`layersButton`, `setSomeOff`, optional 3rd ctor arg `onLayers`), `layers` sprite symbol, `.layers-btn` CSS, app.ts wiring (onChange -> applyToggleChange + setSomeOff; setSomeOff after boot toggles load).

## Deviations from Plan
- Layers button CSS and the `.switch*` CSS both landed in the Task 1 commit (one location.css edit); the sprite, strip and app changes are in Task 2.
- Added a small LocationStrip layers-button test in layers-sheet.test.ts.
- `reducedMotion` is accepted by LayersSheet but unused in JS; sheet slide and thumb are handled by the `prefers-reduced-motion` CSS.
- icons.svg already precached (sw-routes not touched).

## Verification
- `npx vitest run` (full, before adding the strip test): 41 files, 523 tests passed (ECONNREFUSED :3000 noise only). One earlier worker-timeout under load, re-run passed.
- layers-sheet + location-sheet tests after the strip test: 2 files, 16 tests passed.
- `npm run build` (tsc --noEmit + vite build): passed, PWA precache 35 entries.
- Not verified: visual look on a real device; the full suite was not re-run after adding the final strip test.

## Self-Check: PASSED
