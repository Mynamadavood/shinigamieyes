---
phase: 04-environment-grid-water-and-ranking
plan: 13
subsystem: web
tags: [toggles, hud-08, home-backstop, red-exempt]
requires: [04-09]
provides: [per-family layer toggles (model, persistence, app wiring), AppHandle.setToggles for 04-14]
key-files:
  created: [web/src/toggles.ts, web/src/toggles.test.ts]
  modified: [web/src/app.ts, web/src/app.test.ts]
decisions:
  - "Toggles are filter-only and applied after stripExactLayers on a derived view (`shown()`); the held profile stays stripped but unfiltered, so SSE merges keep every layer."
  - "Attribution text reads the filtered view too, so a hidden grid shows no AEMO credit."
  - "The conditions sheet keeps the full held profile (plan)."
metrics:
  tasks: 2
  completed: 2026-12-01
---

# Phase 4 Plan 13: Layer toggles Summary

Six per-family switches (cameras, transit, vehicles, radar, conditions, sky) persisted in IndexedDB as `toggles:v1`, loaded in the existing cached-first boot timeout, applied at render time after the Home backstop, with red rows and red chips always visible.

## Tasks

| Task | Commit | Result |
|------|--------|--------|
| 1 toggle model | 4f98f79 | toggles.ts (Family, FAMILY_OF_LAYER, familyOf, DEFAULT_TOGGLES, load/save, applyToggles, rowVisible, visibleChips) + 8 tests |
| 2 app wiring | d7b2c20 | loadToggles in boot Promise.all (default fallback), `shown()` for map/readouts/attribution, rowVisible + visibleChips in renderRows, `setToggles` on the handle (saves, syncMap, render) + 4 tests |

## Deviations from Plan

- Helper named `shown()` not `view()` (syncMap already has a local `view`). `applyToggles(` appears once in app.ts.
- attributionText now uses `shown()` (small addition: otherwise a hidden grid still showed its credit).
- Tests: app.test.ts mocks `loadCachedProfile`/`loadLastSync` as never-resolving by default, which makes the whole boot Promise.all time out; the new tests resolve them explicitly and reset in afterEach.

## Verification

- `npx vitest run src/toggles.test.ts`: 8 passed.
- `npx vitest run` (whole web): 40 files, 517 tests passed.
- `npm run build`: exit 0.
- `git diff -U0 web/src/app.ts | grep "^-.*stripExactLayers"`: nothing. `grep -c "applyToggles(" web/src/app.ts`: 1. `toggles:v1` present in toggles.ts.

## Known Stubs

None. 04-14 adds the UI that calls `setToggles`.

## Self-Check: PASSED
