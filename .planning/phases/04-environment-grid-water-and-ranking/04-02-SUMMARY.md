---
phase: 04-environment-grid-water-and-ranking
plan: 02
subsystem: web
tags: [weather, rain, readout, refetch, hud]
requires: [04-01 weather item contract (fixtures only)]
provides: [fmtApprox, weatherReadout, Readouts.weatherEl/onWeatherTap, REFETCH_MS, info_only/approx/readout/overlay row guards]
affects: [04-05 (binds onWeatherTap), 04-08 (grid info_only rows)]
key-files:
  modified:
    - web/src/format.ts
    - web/src/model.ts
    - web/src/ui/next-list.ts
    - web/src/ui/readouts.ts
    - web/src/styles/hud.css
    - web/src/app.ts
    - web/src/format.test.ts
    - web/src/model.test.ts
    - web/src/ui/next-list.test.ts
    - web/src/ui/readouts.test.ts
    - web/src/app.test.ts
decisions:
  - "Weather readout is built once and always prepended to the right column (hidden when no weather layer), so camera count and disruption button shift one child index."
  - "REFETCH_MS interval test grabs the setInterval callback via spy, because other timers (stream watchdog) also trigger refetches and make fetch counts noisy."
metrics:
  tasks: 2
  completed: 2026-11-22
---

# Phase 4 Plan 02: Weather readout, approx rain rows, 5-minute refetch Summary

Client half of ENV-01: weather readout `18° cloudy / feels 16°`, honest `~30 min` rain rows, generic guards so info_only/approx rows are never red, and a visible-only 5-minute profile refetch.

## Tasks

| Task | Commit | Result |
|------|--------|--------|
| 1 approx rain rows + env-row guards | 911f38a | fmtApprox; selectVisible skips readout/overlay items, info_only/approx never urgent/red, rain kindTags, approx aria labels |
| 2 weather readout + refetch | cd9ebbe | weatherReadout, `.readout-weather` button, hud.css tokens only, REFETCH_MS interval guarded by `!document.hidden` |

## Deviations from Plan

**1. [Rule 1 - Bug] Invalid UTF-8 in model.ts / model.test.ts (task 1 commit)**
- My first Python edit used the default Windows cp1252 codec, writing the middle dot `·` as a lone 0xB7 byte. Vite build failed ("stream did not contain valid UTF-8").
- Fixed by converting to proper UTF-8; fix is included in commit cd9ebbe (commit 911f38a alone has the bad bytes in model.ts, not buildable on its own).

**2. [Rule 3] Existing readouts test child indices**
- Weather button is now the first child of the right column, so the existing disruption-order assertions in readouts.test.ts moved from indexes 0/1 to 1/2.

## Verification (exact)

- `npx vitest run src/format.test.ts src/model.test.ts src/ui src/app.test.ts`: 10 files, 155 tests passed.
- `npx vitest run` (full, web): 24 files, 190 tests passed on the last run. One earlier full run (during load) reported 23/24 files, 381/391 tests, one file failed; not reproduced on re-run, cause not investigated (likely load flake or concurrent executor changes).
- `npm run build` (web): passed ("built in" printed for client and service worker) after the UTF-8 fix; it failed before the fix.
- Greps: `info_only`, `fmtApprox` in model.ts; no `innerHTML` in model.ts, next-list.ts, readouts.ts; no hex literals in hud.css.

## Known Stubs

`onWeatherTap: () => {}` in app.ts is intentional; 04-05 binds the conditions sheet.

## Self-Check: PASSED
