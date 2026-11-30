---
phase: 04-environment-grid-water-and-ranking
plan: 03
subsystem: server/providers
tags: [fire-danger, thunderstorm-asthma, uv, ENV-05, ENV-06, HUD-07]
requires: [04-01]
provides: [vic_conditions layer (vic:fire, vic:asthma, vic:asthma_warning), uv_now severity and detail.band]
affects: [04-04, 04-05, 04-07]
key-files:
  created:
    - server/shinigami/providers/vic_conditions.py
    - server/tests/test_env_vic_conditions.py
    - server/tests/fixtures/vicemergency_events.json
  modified:
    - server/shinigami/providers/arpansa.py
    - server/tests/test_arpansa.py
    - server/shinigami/main.py
    - server/tests/test_profile_readonly.py
metrics:
  tasks: 2
  completed: 2026-12-01
---

# Phase 4 Plan 03: VicEmergency conditions and UV severity Summary

On-demand `vic_conditions` layer: today's fire danger and thunderstorm asthma for the cell's district from the public VicEmergency feed, with closed band dicts. `uv_now` now carries severity and `detail.band`.

## Commits
- aee5f4a feat(04-03): VicEmergency fire danger and thunderstorm asthma provider
- 8b630c7 feat(04-03): UV severity from band; register VicConditionsProvider

## Behaviour
- Today = the forecasts entry whose [date, date+24h) contains now. Fire: HIGH 1, EXTREME/CATASTROPHIC 3, rest 0, NO FORECAST -> NO RATING; unknown value gives no item and a fresh layer (class-only log). Asthma: Severe 3, Moderate 0, Minor no item; any feature matching /asthma/i adds `vic:asthma_warning` (severity 3, no feed text).
- Shared 60 s parse cache with an asyncio.Lock on the provider instance (one GET per minute), 2 MB cap, 10 s timeout. Payload holds district name and bands only: no cell id, coordinates or feature text.
- Outside Victoria's bbox: no district, so no fire/asthma items (the statewide asthma warning, if any, still shows, since it is not location-specific).
- UV: Low/Moderate 0, High/Very high 1, Extreme 3; display text unchanged.

## Deviations
**[Rule 1 - Bug] server/tests/test_profile_readonly.py** (not in files_modified): the cold-cell test only allowed `uv_window`/`weather` fetch requests; registering vic_conditions adds a request, so I added it to the allowed set and asserted it is requested. Commit 8b630c7.

The "no items outside Victoria" test removes the asthma-warning feature from its body, since the warning is deliberately global.

## Verification (exact)
- `uv run pytest server/tests/test_env_vic_conditions.py -q`: 17 passed.
- `uv run ruff check server`: All checks passed.
- Full `uv run pytest -q` (final run): 340 passed, 1 skipped. An earlier run had one failure, the readonly test fixed above.
- Greps: `shortcut: nearest-centroid` present; `exact_location_only` absent; `webBody` absent; `sourceTitle` appears only in the match-key tuple; `severity=0` absent from arpansa.py; `VicConditionsProvider()` in main.py.

## Known Stubs
None. District centroids are approximate (marked shortcut).

## Self-Check: PASSED
