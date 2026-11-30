---
phase: 04-environment-grid-water-and-ranking
plan: 05
subsystem: web/ui
tags: [conditions-sheet, HUD-07, ENV-01, ENV-03, ENV-05, ENV-06]
requires: [04-02, 04-04]
provides: [conditionRows, ConditionsSheet]
key-files:
  created: [web/src/ui/conditions-sheet.ts, web/src/ui/conditions-sheet.test.ts]
  modified: [web/src/styles/location.css, web/src/app.ts]
metrics:
  tasks: 2
  completed: 2026-12-01
---

# Phase 4 Plan 05: Conditions sheet Summary

CONDITIONS sheet (weather, rain, air, fire, thunderstorm asthma, UV with bands, red rows, midnight countdowns) opened from the chip row and the weather readout.

## Commits
- dcb2fa4 feat(04-05): conditionRows projection and ConditionsSheet
- 7e9a845 feat(04-05): conditions sheet styles and wiring from chips and weather readout

## Behaviour
- `conditionRows` is a pure projection with closed band, pollutant, unit and district tables; unknown values are dropped. Layers that are pending or errored show `loading` or `unavailable` rows (weather, air, fire, UV).
- Pin locations show only the area note; no coordinates are read.
- Sheet follows new profile objects while open (`update`), closes on location change, ticks countdowns (approx rows use `fmtApprox`; a passed approx target shows blank).
- app.ts: both `condSheet.open` call sites bound (chip row, weather readout).

## Deviations
- Rain row line 2 carries the approx time computed at projection (`rain in ~30 min`) and the right-hand countdown also ticks. A rain_start or rain_end whose target has passed is omitted.
- An asthma warning with no forecast item gets the name `Thunderstorm asthma` and line 2 `today`/`warning in force` (no district).
- Footer shows all five source lines whenever the sheet is open (the air line switches on source `epa`).
- Band/row CSS went in location.css as the plan says; `.dis-meta`, `.dis-countdown`, `.dis-foot`, `.dis-glyph` are reused from hud.css.

## Verification (exact)
- `npx vitest run src/ui/conditions-sheet.test.ts`: 11 passed (task 1); with DOM tests and app.test.ts: 47 passed.
- Full `npx vitest run`: 38 files, 491 tests passed (ECONNREFUSED :3000 noise only).
- `npm run build`: exit 0.
- `grep innerHTML` in conditions-sheet.ts: 0; `condSheet.open` in app.ts: 2 sites.
- Not verified: visual rendering on a device; real server air payload (04-06 shape taken from the plan contract).

## Known Stubs
None.

## Self-Check: PASSED
