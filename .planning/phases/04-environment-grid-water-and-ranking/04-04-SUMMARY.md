---
phase: 04-environment-grid-water-and-ranking
plan: 04
subsystem: web-hud
tags: [chips, hud, conditions]
requires: [04-02]
provides: [chipsFor, chipRowLabel, ChipsRow, ShellSlots.chipSlot]
affects: [04-05, 04-13]
key-files:
  created: [web/src/chips.ts, web/src/chips.test.ts, web/src/ui/chips-row.ts]
  modified: [web/src/ui/shell.ts, web/src/ui/shell.test.ts, web/src/styles/hud.css, web/src/styles/tokens.css, web/src/app.ts]
requirements-completed: [HUD-07, ENV-03, ENV-05, ENV-06]
duration: 10min
completed: 2026-12-01
---

# Phase 4 Plan 04: Condition chip row Summary

Pure chip projection (closed band table, red = severity >= 3, stale-drop 2 h) plus a scrollable `chip-row` between banner and location strip, wired into renderRows.

## Deviations from Plan
None. `onTap` is a no-op until 04-05. Chip-row behaviour tests live in shell.test.ts.

## Verification
- `npx vitest run src/chips.test.ts` : 8 passed
- `npx vitest run src/ui/shell.test.ts src/chips.test.ts` : 11 passed
- `npm run build` : exit 0
- full `npx vitest run` : 36 files, 460 tests passed
- greps: no grid/water/weather literals in chips.ts; no innerHTML/inline style in chips-row.ts; `chipsFor(` present in app.ts

## Known Stubs
`onTap: () => {}` in app.ts (04-05 binds the conditions sheet).

## Self-Check: PASSED
