---
phase: 05-hazards-sky-and-bay
plan: 12
subsystem: web-sky-bay
tags: [passes, aircraft, ships, rows, pass-sheet, attribution]
requires: [05-07, 05-08, 05-10]
provides: [skyRows, passSheetRows, SAT_NAMES, PassSheet, RowVM.tap]
key-files:
  created:
    - web/src/sky.ts
    - web/src/sky.test.ts
    - web/src/ui/pass-sheet.ts
    - web/src/ui/pass-sheet.test.ts
  modified:
    - web/src/model.ts
    - web/src/rank.ts
    - web/src/rank.test.ts
    - web/src/ui/readouts.ts
    - web/src/ui/readouts.test.ts
    - web/src/ui/next-list.ts
    - web/src/styles/location.css
    - web/src/app.ts
    - web/src/app.test.ts
requirements-completed: [SKY-01, SKY-02, SKY-03]
completed: 2026-12-10
---

# Phase 5 Plan 12: Passes, aircraft and ships rows Summary

Pass countdown rows (ISS, Tiangong, Hubble), the VISIBLE PASSES sheet, and honest aircraft and ships summary rows with map framing and drawer credits.

## Commits
- 015ade4: sky.ts row builders, selectVisible, ranking, corner rules
- a775258: VISIBLE PASSES sheet and `.pass-row` CSS (also fixes a tsc error left in sky.test.ts by 015ade4)
- 80d7a26: row taps, sheet wiring, attribution

## Behaviour
- Pass row `ISS visible · look NW`, countdown to start, line 2 `sky · max 54° · 4 min long`; in progress `... visible now ...` counting to the end with `sky · passing · max N°`; rolls to the next pass in `detail.passes` after the end, drops when none remain. Unknown satellites skipped.
- Status row `Satellite passes` (tail 2) only when no pass row exists; pending layer reads `sky · loading`.
- Aircraft and ships rows per UI-SPEC tables; ships non-ok states are stated (`no AIS key`, `ship feed offline`, `connecting`) with tail 3; `out_of_coverage` gives no row. Item severity is forced to 0 on every sky and bay row.
- Ranking: passes within 30 min or in progress are action-soon (time to start, 0 while passing); later passes are timed info. Corner readouts: passes within 10 min or in progress only; planes and ships rows never.
- Taps: pass row opens the sheet; aircraft/ships rows (ok, n >= 1) collapse the drawer and call `fitLayer("planes" | "ships")`.
- Credits: `Aircraft: adsb.lol (ODbL)`, or `Aircraft: adsb.fi` (no ODbL) when the planes summary source is adsb.fi (handoff); `Satellite elements: CelesTrak` when a pass row shows; `Ships: <source_name>` when ship tags show. All follow `shown()` and rows, so Sky & bay off removes them, and a saved place strips the layers (05-01) so none appear.

## Deviations from Plan
- [Rule 3 - Blocking] `web/src/ui/next-list.ts` (not in files_modified): `rowTappable` gated taps to transit and hazard rows, so sky rows could never reach `onRowTap`. Added `RowVM.tap` (model.ts) and one line `if (vm.tap === true) return true`.
- `readouts.ts` `cornerRows` gained an optional `nowMs` argument (defaults to `Date.now()`), passed from `Readouts.update`.
- model.test.ts was not edited; the selectVisible integration (no duplicate pass rows, all three rows present) is covered in sky.test.ts.
- Commit 015ade4 contained a tsc error in sky.test.ts (a stray `r.severity` assertion); fixed in a775258 rather than rewriting history.
- The pass row's `dir_now` does not exist in the server contract; the in-progress name uses `dir`.

## Verification (exact)
- `npx vitest run src/sky.test.ts src/model.test.ts src/rank.test.ts src/ui/readouts.test.ts`: 93 passed
- `npx vitest run src/ui/pass-sheet.test.ts src/sky.test.ts`: 29 passed
- `npx vitest run src/app.test.ts`: 63 passed
- Full `npx vitest run`: 48 files, 669 tests passed (ECONNREFUSED :3000 noise is harmless)
- `npm run build` (in web): built, PWA precache 35 entries; `npx tsc --noEmit` clean
- Server: `uv run pytest -q` 512 passed, 1 skipped; `uv run ruff check server` all checks passed
- Greps: `skyRows(` in model.ts, `fitLayer(` and `Satellite elements: CelesTrak` in app.ts, `.pass-row` in location.css all match; no `innerHTML` or style attribute in pass-sheet.ts; no "no ships"/"all clear" in sky.ts.

## Not verified
- aria-labels for pass rows per UI-SPEC (`ISS visible in ..., look north-west, up to N degrees`) were not added; next-list's generic label is used.
- Visual check of the sheet and rows on a device; CSS only checked by build.

## Known Stubs
None.

## Self-Check: PASSED
