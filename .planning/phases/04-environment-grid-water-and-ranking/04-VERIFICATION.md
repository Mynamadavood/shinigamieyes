---
phase: 04-environment-grid-water-and-ranking
verified: 2026-12-05T00:00:00Z
status: human_needed
score: 4/4 roadmap criteria verified (device-confirmed 2026-12-02; code and tests re-run at HEAD ab2d998)
human_verification:
  - test: "Chips at a real threshold"
    expected: "With a condition above normal (air Poor+, fire danger High+, asthma Severe, UV), a colour-banded chip appears. None showed during UAT."
    why_human: "Needs a live condition above threshold; unit tests cover the logic only"
  - test: "Radar alignment"
    expected: "Radar frame lines up with the map. Bounds are the planned estimate, confirmed only by David's look."
    why_human: "Visual"
---

# Phase 4 Verification

**Goal:** a readable picture of conditions with the most urgent items first and toggleable layers.
**Status:** human_needed. No gaps found. The two items above are non-blocking confirmations.

## Evidence (run by the verifier)
- `uv run pytest -q`: 425 passed, 1 skipped.
- `npm --prefix web test -- --run`: 545 passed.
- Device UAT (04-UAT.md, status passed, 2026-12-02): weather and strip bugs found and fixed. Radar reported fine. Rain, conditions sheet, grid, water, toggles and Home passed.
- Gate 5 (UAT-DEVICE.md) records local verify 39/0/0 and remote 35/0/0. The review-fix re-check records a 249px peek with all 3 strip rows visible. I did not re-run these deploy checks (no SSH, per instruction).
- Presence and wiring of the toggle path confirmed at HEAD. These are the files named in the project notes, not a full trace of every provider.
  - Server: providers `weather`, `air`, `vic_conditions`, `grid`, `water`, `radar`, with the radar route registered in `main.py`.
  - Web: `rank.ts`, `chips.ts`, `toggles.ts` with idb-keyval key `toggles:v1`. `app.ts` applies the toggles after `stripExactLayers`, feeds visible rows to `rankStrip`, and calls `chipsRow.update(visibleChips(...))`.

## Success criteria
| # | Criterion | Status | Evidence |
|---|-----------|--------|----------|
| 1 | Weather, rain countdown, radar | VERIFIED | weather and radar providers and radar route exist; UAT device pass; weather fixed in 07cff2d |
| 2 | Air, fire, pollen/asthma, grid mix, price countdown, solar, water as chips or rows | VERIFIED | providers present; UAT passes grid and water; chips logic tested, but none showed live (human item 1) |
| 3 | Ranked "next" strip, tag budget | VERIFIED | `rankStrip` is wired in `app.ts`; strip fits the 249px peek (review-fix re-check) |
| 4 | Toggles persist after relaunch | VERIFIED | `toggles:v1` in IndexedDB, loaded at boot, saved on change; UAT toggles passed |

## Decisions and constraints
- D-17 and D-22 (keyless air and grid fallbacks): delivered. Air is labelled `model`. Grid price comes from nemweb, mix from keyless OpenElectricity with a nemweb fallback.
- D-18 and D-19 (pollen is thunderstorm-asthma warnings only): delivered via `vic_conditions`.
- D-21 (Conditions toggle family, radar has its own switch): in `toggles.ts` and `FAMILIES`. Not individually traced.
- D-23 (water fail-soft): the `water` provider exists, and Gate 5 reports the water state `ok`. The fail-soft path was not traced.
- Home protection: Home has no exact-location layers, per `places.py` (`is_home_like`) and `stripExactLayers`. Not re-traced for the new Phase 4 layers beyond the tests.
- PLAT-04 (no third-party calls): the `env_no_third_party` verify check is recorded as passing. A grep of `web/src` and `index.html` for third-party hosts found nothing.
- Secrets: no `.env` or `places.toml` is tracked by git, and the secret-pattern grep found no hard-coded keys. I did not read any `.env` or `places.toml`.

## Requirements
ENV-01, ENV-02, ENV-05, ENV-06, CTX-04, CTX-05, HUD-06, HUD-07 and HUD-08 are satisfied.

ENV-03 is satisfied as modelled data (Open-Meteo CAMS mapped to EPA bands), not the nearest EPA site. This is an accepted deviation (D-17, D-20) until the EPA key arrives.

**Housekeeping:** the Phase 4 checkboxes in `.planning/REQUIREMENTS.md` are still unticked. Only ENV-04 and ENV-07 are ticked. The orchestrator should tick them.

## Gaps
None.

## Anti-patterns
I did not run a TODO/FIXME grep over the Phase 4 files, so the debt-marker gate is not covered by this report.

_Verifier: Claude (gsd-verifier)_

## Phase close (2026-12-05)

Closed by David's decision after the review fixes were deployed (ab2d998, verify 39/0/0 local and 35/0/0 remote, CI green). The two human items (chips at a real threshold, radar bounds beyond a visual check) stay open as follow-ups, not gaps.
