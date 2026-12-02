---
phase: 04-environment-grid-water-and-ranking
plan: 16
subsystem: deploy
requires: [04-15]
provides: [Phase 4 live on CT 110, Gate 5 GO]
key-files:
  created: [.planning/phases/04-environment-grid-water-and-ranking/04-UAT.md]
  modified: [deploy/UAT-DEVICE.md, server/shinigami/assemble.py, web/src/styles/app.css, deploy/verify.sh]
requirements-completed: [ENV-01, ENV-02, ENV-03, ENV-05, ENV-06, CTX-04, CTX-05, HUD-06, HUD-07, HUD-08]
completed: 2026-12-02
---

# Phase 4 Plan 16: Ship and device UAT Summary

Phase 4 is live on CT 110 (6052609) and David's device check is GO.

## What happened
- First push was rejected: GitHub had two cloud-session PRs (CI + notes + a Phase 4/5 split, and a smaller Phase 4), and the deploy had put that version live. David chose to merge and keep the local Phase 4 (merge b6918ee): kept the CI workflow and refreshed notes, dropped the pollen scraper, CFA RSS reader, radar link-out, GitHub's weather/chips/toggles code and the split.
- Deploy of b6918ee: local verify 39/0, remote 35/0, CI green.
- Device check found two bugs, both fixed and deployed the same day: weather stuck in error on old cached rows (07cff2d) and the credits paragraph crowding out the strip (6052609).
- verify.sh `grid_fresh` failed right after each restart (no grid age yet); now a SKIP (c38528d, not yet pushed).

## Not verified
- Radar bounds beyond David's visual "fine".
- Real EPA and OpenElectricity keyed sources (no keys yet).
