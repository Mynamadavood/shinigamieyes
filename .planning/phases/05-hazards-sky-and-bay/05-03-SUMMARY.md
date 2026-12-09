---
phase: 05-hazards-sky-and-bay
plan: 03
subsystem: web
tags: [toggles, layers-sheet]
requires: [05-01]
provides: [hazards and skybay toggle families]
key-files:
  modified:
    - web/src/toggles.ts
    - web/src/toggles.test.ts
    - web/src/ui/layers-sheet.ts
    - web/src/ui/layers-sheet.test.ts
    - web/src/app.test.ts
requirements-completed: [HAZ-01, SKY-01, SKY-02, SKY-03]
---

# Phase 5 Plan 03: Hazards and Sky & bay toggles Summary

Two new persistent switches (Hazards first, Sky & bay last); switching Hazards off still keeps severity-3 items.

## Done
- `toggles.ts`: `hazards` and `skybay` families, layer map (hazards, planes, satellites, ships), defaults on; `applyToggles` keeps only severity-3 items of the hazards layer when off (layer dropped when none). `sky` mapping untouched; Phase 4 stored `toggles:v1` loads with both on, no migration.
- `layers-sheet.ts`: two COPY rows with the UI-SPEC text.
- Tests added for every behaviour bullet.

## Deviations
- [Rule 3] `web/src/app.test.ts` (outside files_modified): literal `Toggles` objects failed `tsc` (build), and one test asserted six switch rows and index 4 for Conditions. Added the two keys, expected 8 rows, Conditions index is now 5. Test-only.

## Verification
- `npx vitest run src/toggles.test.ts src/ui/layers-sheet.test.ts`: 18 passed.
- Full `npx vitest run`: 42 files, 554 tests passed (one earlier run failed on the app.test.ts row count before the fix above).
- `npm run build` (tsc + vite): succeeded.

## Commits
aa3750d (toggles + app.test.ts), dba6e11 (layers sheet)

## Self-Check: PASSED
