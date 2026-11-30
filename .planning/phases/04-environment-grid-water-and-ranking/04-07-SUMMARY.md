---
phase: 04-environment-grid-water-and-ranking
plan: 07
subsystem: web
tags: [ranking, strip, grid, water, conditions, readouts]
requires: [04-02]
provides: [rankStrip, isRed, STRIP_SLOTS, WATER_URL, RowVM.sev/band/infoOnly/redBand/link]
affects: [04-09 (renders strip, calls rankStrip), 04-13]
key-files:
  created: [web/src/rank.ts, web/src/rank.test.ts]
  modified: [web/src/model.ts, web/src/model.test.ts, web/src/ui/readouts.ts, web/src/ui/readouts.test.ts]
decisions:
  - "Info rows (info_only) with a past target are kept and show `--` until a newer item in the same group replaces them (expired candidates lose to unexpired)."
  - "Condition layers (air, vic_conditions) never go through the generic urgent rule; their red comes from item severity only."
  - "Grid mix countdown and fuel words are built from the closed fuel table, not from detail.display; solar/water values use detail.display only if it matches a percent pattern, else `--`."
  - "Partial mix tag uses the 2nd-largest fuel: `grid · wind 6% · partial mix`."
metrics:
  tasks: 3
  completed: 2026-12-01
---

# Phase 4 Plan 07: Ranking and env row shaping Summary

Pure `rankStrip` (red, action-soon, info tiers, transit cap 2, red styling on slot 1 only), condition/grid/water row shaping in selectVisible, and corner readouts that skip info_only and severity-3 rows.

## Tasks

| Task | Commit | Result |
|------|--------|--------|
| 1 model shaping | a8e5f31 | sev<3 air/fire/asthma dropped; sev 3 band/tags; grid price/mix/solar and water rows; loading/unavailable placeholders; Melbourne Water URL constant |
| 2 rankStrip | see git log (`feat(04-07): rankStrip`) | rank.ts + 8 tests |
| 3 corner exclusions | see git log (`feat(04-07): corner readouts`) | filters + test |

## Deviations from Plan

None in scope. Notes for downstream plans:
- `next-list.ts` still expires any row whose `targetMs <= now`; held past-target info rows (grid price) would be pulsed/dropped there. 04-09 should skip expiry when `row.infoOnly`. Not changed here (file not in this plan).
- Placeholder water row on layer `error` with no items is the link-out row (spec says fail-soft).

## Verification (exact)

- `npx vitest run src/model.test.ts`: 39 passed.
- `npx vitest run src/rank.test.ts`: 8 passed.
- `npx vitest run src/ui/readouts.test.ts`: 13 passed.
- `npx vitest run` (all web): 476 passed.
- `npm run build` (web): passed. `npx tsc --noEmit`: no output (clean).
- `grep melbournewater.com.au web/src/model.ts`: 1 line; `STRIP_SLOTS = 3` and `info_only` greps match.

## Known Stubs

None.

## Self-Check: PASSED
