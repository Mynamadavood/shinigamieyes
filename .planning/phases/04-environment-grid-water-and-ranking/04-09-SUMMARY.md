---
phase: 04-environment-grid-water-and-ranking
plan: 09
subsystem: web
tags: [strip, next-list, attribution, ranking]
requires: [04-05, 04-07]
provides: [ranked strip rendering, info/link rows, source attributions, 240px peek]
key-files:
  modified: [web/src/ui/next-list.ts, web/src/ui/next-list.test.ts, web/src/styles/app.css, web/src/styles/tokens.css, web/src/app.ts, web/src/app.test.ts]
decisions:
  - "Info rows (infoOnly) are never expired/pulsed on removal and never get red-countdown; held past-target rows keep `--` from the model (04-07 handoff)."
  - "Link vs plain row swaps the node (a vs div); link href only from vm.link (client WATER_URL constant)."
  - "Attribution is one joined text built from layers present; water credit only when a water:storage row shows a percent."
metrics:
  tasks: 2
  completed: 2026-12-01
---

# Phase 4 Plan 09: Ranked strip rendering Summary

NextList renders the ranked strip (divider `everything else · n` after slot 3, red-band slot 1, band chips, info and link rows), app.ts feeds it `rankStrip(selectVisible(...))`, peek is 240px and the footer carries weather, grid, water and PTV credits.

## Tasks

| Task | Commit | Result |
|------|--------|--------|
| 1 strip rendering | 5ba0800 | divider, `.red-band`, `.band.s1/s3` chip with warn svg, `.info`, `a.row.info.link`; CSS in app.css |
| 2 peek, wiring, attributions | see git log (`feat(04-09): peek 240px`) | `--drawer-peek: 240px`, rankStrip in renderRows, joined attribution; also fixed a tsc typing error in next-list.ts |

## Deviations from Plan

None beyond the typing fix noted (root typed `HTMLElement` after the link/div union broke `keydown` typing).

## Verification (exact)

- `npx vitest run src/ui/next-list.test.ts`: 30 passed.
- `npx vitest run src/app.test.ts src/ui/next-list.test.ts`: 65 passed.
- `npx vitest run` (all web, before the typing fix): 38 files, 498 passed. After the fix only the two files above were re-run (65 passed).
- `npx tsc --noEmit`: clean after fix. `npm run build`: passed.
- grep: `strip-end` in next-list.ts and app.css; `rankStrip(` in app.ts; `--drawer-peek: 240px` in tokens.css; `innerHTML` in next-list.ts: 0.

## Notes / unverified

- Water attribution ("Water storage: Melbourne Water") has no dedicated test; the grid/weather/none cases do.
- Not checked on a device; the 240px peek and map padding (map.ts reads the token) are unviewed visually.

## Known Stubs

None.

## Self-Check: PASSED
