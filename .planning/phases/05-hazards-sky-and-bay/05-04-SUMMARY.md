---
phase: 05-hazards-sky-and-bay
plan: 04
subsystem: hazards-web-rows
tags: [hazards, drawer, strip, vicemergency]
requires: [05-02, 05-03]
provides:
  - web/src/hazards.ts closed tables, hazDistText, hazardRows, hazardsNote, VICEMERGENCY_URL
  - hazard rows in selectVisible, tail tier and hazard distance rules in rankStrip
  - HazardsNote element and VicEmergency credit
affects: [05-06, 05-08]
key-files:
  created:
    - web/src/hazards.ts
    - web/src/hazards.test.ts
    - web/src/ui/hazards-note.ts
    - web/src/ui/hazards-note.test.ts
  modified:
    - web/src/model.ts
    - web/src/model.test.ts
    - web/src/rank.ts
    - web/src/rank.test.ts
    - web/src/styles/map.css
    - web/src/app.ts
    - web/src/app.test.ts
decisions:
  - "Distance read from detail.dist_m; pins known from profile.location.source === 'pin' (server sets no approx flag)"
  - "Feed row is synthesised from layer.status when haz:feed is missing, so a hazards layer never renders empty"
metrics:
  tasks: 3
  completed: 2026-12-09
---

# Phase 5 Plan 4: Hazards on the phone Summary

Hazard rows (max 5, severity 3 then nearest) with distance/direction, level chips and status words, a red slot-1 row for Watch and Act / Emergency Warning, an always-present tail feed row, and a corner note for a late, down or empty feed, all from closed client tables that cannot claim safety.

## Commits
- 5e7771b feat(05-04): hazards tables, row builders and feed note text
- 317d8c9 feat(05-04): hazard rows in selectVisible and strip ranking
- f361781 feat(05-04): hazards corner note, VicEmergency credit and app wiring

## Deviations from Plan
- **[Rule 3 - ordering]** The `RowVM.tail` type line was meant for Task 1's model.ts change; the file was edited once for both tasks, so it is committed with Task 2 (317d8c9). hazards.ts at 5e7771b therefore does not typecheck on its own; HEAD does.
- **[Rule 3 - blocked test]** Extending the existing `body:has(...) .radar-stamp` rule to `:is(.radar-stamp, .hazards-note)` broke `map-css.test.ts` (regex on that exact rule, outside my files). I left that rule untouched and added a sibling rule with the same `:has(...)` list for `.hazards-note`.
- Hazard note CSS is in map.css as the plan says (UI-SPEC said hud.css).
- Hazards are always `selectVisible` rows even with the toggle off; `rowVisible` drops non-red ones, so the feed row is hidden with the switch off (note hidden too). The 05-08 banner exception is marked by a comment in app.ts.

## Verification (exact)
- `npx vitest run src/hazards.test.ts`: 9 passed
- `npx vitest run src/model.test.ts src/rank.test.ts src/hazards.test.ts`: 61 passed
- `npx vitest run src/ui/hazards-note.test.ts src/app.test.ts`: 53 passed
- Full `npx vitest run`: 44 files, 571 tests passed (after the map-css fix; one failure before it)
- `npm run build` succeeds; `npx tsc --noEmit` clean
- grep: no `all clear|no hazards|no warnings|nothing nearby` or `innerHTML` in hazards.ts; no `style=` in hazards-note.ts; `hazards-note` appears 4 times in map.css; `hazardRows(` in model.ts; `tail` in rank.ts; credit string in app.ts
- Not verified: rendering on a device; NextList styling of `band`/`.row.feed`/link rows for hazards (existing code, not exercised visually); no built-bundle phrase grep beyond the source test.

## Known Stubs
None.

## Self-Check: PASSED
