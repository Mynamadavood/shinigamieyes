---
phase: 05-hazards-sky-and-bay
plan: 08
subsystem: web-hazards
tags: [hazard-banner, dismissal, idb-keyval, a11y]
requires: [05-06]
provides: [HazardBanner, pickBanner, bannerView, hazard-dismissed:v1, tappable hazard rows]
affects: [05-11, 05-12]
tech-stack:
  added: []
key-files:
  created:
    - web/src/ui/hazard-banner.ts
    - web/src/ui/hazard-banner.test.ts
  modified:
    - web/src/hazards.ts
    - web/src/hazards.test.ts
    - web/src/styles/banner.css
    - web/src/styles/tokens.css
    - web/src/app.ts
    - web/src/app.test.ts
    - web/src/ui/next-list.ts
requirements-completed: [HAZ-02]
completed: 2026-12-10
---

# Phase 5 Plan 08: Hazard banner Summary

A red, non-animated banner for Watch and Act and Emergency Warnings covering David or within 10 km. It sits above OFF-GRID, reads the unfiltered profile so the Hazards switch never hides it, can be dismissed until the level rises, and a tap on it or a hazard row collapses the drawer and focuses the hazard on the map.

## Commits
- 31567df feat: pickBanner, bannerView and the dismissal store (hazards.ts)
- 5fa44cc feat: HazardBanner component, banner.css, `--banner-hazard-h`
- 1739e4a feat: app wiring, hazard row taps (app.ts, next-list.ts)

## Decisions
- Dismissal holds while `dismissed[id] >= rank`. A new warning that ranks below a dismissed one stays hidden too ("equal or higher" only breaks through). Dismissals are pruned against the hazards layer when it exists (never wiped by a missing layer) and saved on change.
- Dismissals load in the same 300 ms boot race as toggles, so a dismissed banner does not flash on a cached first paint. A slower read merges late (max rank per id, never lowering a dismissal made since).
- Announcement: a new or raised warning clears `aria-live` on `.hb-detail` and sets it to `off` after 1 s, so age ticks are not re-announced; role="alert" on the root announces the reveal.
- Spoken distance uses `spokenDistance` from camera-card; pins say "about N kilometres".

## Deviations from Plan
**1. [Rule 3 - Blocking] web/src/ui/next-list.ts edited (not in files_modified).** The plan requires a hazard row tap to focus the map, but NextList only forwarded taps for transit rows (`vm.transit && ...`) and only made those rows role=button. Added a small `rowTappable(vm)` used for both the tap gate and the role: transit rows as before, plus hazard rows that are not `none` and have no `link` (so the feed row stays a link and never focuses).

**2. [Rule 1 - Test fix] app.test.ts `banner()` helper.** It took `.banner-slot` firstElementChild, which is now the hazard banner; it now selects `.offgrid-banner`. No behaviour change to OFF-GRID tests.

## Verification
- `npx vitest run src/hazards.test.ts`: 15 passed.
- `npx vitest run src/ui/hazard-banner.test.ts`: 5 passed.
- `npx vitest run src/app.test.ts`: 57 passed (5 new banner tests).
- Full `npx vitest run`: 46 files, 609 tests passed. `npx tsc --noEmit`: clean. `npm run build`: succeeded.
- Acceptance greps: `hazard-dismissed:v1` in hazards.ts; `slot.prepend` in hazard-banner.ts; `--banner-hazard-h` in tokens.css and banner.css; no `innerHTML` or style attribute in hazard-banner.ts; `new HazardBanner(` (line 207) before `new OffgridBanner(` (215); `pickBanner(hz, ...)` where `hz` comes from `profile`, not `shown()`.

## Not verified
Real-device behaviour (VoiceOver announcement timing, visual layout at 64 px on iPhone, pressed states). The 1 s announce window is untested on hardware.

## Known Stubs
None.

## Self-Check: PASSED
