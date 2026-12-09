---
phase: 05-hazards-sky-and-bay
plan: 02
subsystem: hazards-server
tags: [vicemergency, hazards, health]
requires: [05-01]
provides:
  - VicFeed shared fetch (one capped GET per 60 s)
  - HazardsProvider, layer `hazards` (polled 60 s, point_dependent)
  - /api/health `hazards: {state, age_s}`
affects: [05-04, 05-06, 05-08]
key-files:
  created:
    - server/shinigami/providers/hazards.py
    - server/tests/test_hazards.py
    - server/tests/fixtures/vic_hazards.json
  modified:
    - server/shinigami/providers/vic_conditions.py
    - server/tests/test_env_vic_conditions.py
    - server/shinigami/main.py
    - server/shinigami/api/health.py
    - server/tests/test_health.py
decisions:
  - "Hazard distance field is detail.dist_m (never distance_m) so verify.sh place_no_cameras does not trip"
  - "Each polygon ring is treated as its own outer ring (holes ignored), marked as a shortcut in code"
  - "Generic kind rules match on category1 + category2 combined so 'Road Accident' in either field maps"
metrics:
  tasks: 2
  completed: 2026-12-09
---

# Phase 5 Plan 2: Hazards server Summary

VicEmergency incidents and warnings within 20 km become a `hazards` layer with distance, 8-point direction, severity, banner flag and an always-present honest `haz:feed` item, fed by one shared 60 s-capped feed fetch.

## Commits
- 71df775 feat(05-02): shared VicEmergency feed and hazards parser/provider
- 7a613f3 feat(05-02): register hazards provider and report it in /api/health

## What changed
- `VicFeed` (vic_conditions.py): lock + 60 s cache, `get_json` with 2 MB cap and 15 s timeout; a failed GET raises and leaves the cache. `VicConditionsProvider(feed=None)` parses once per fetched_at.
- `hazards.py`: closed KIND/NAMES/LEVELS/STATUS/ACTIONS tables, text-prefix level fallback, unknown level -> rank 1 with a class-only log line; `parse_hazards` stores only enumerated fields and a sanitised `loc`. `query()` is sync maths over the stored global row: bbox cull, polygon/point distance, nearest-vertex direction, banner (warning, rank >= 2, <= 10 km), severity 3 first then nearest, 30-item cap, `haz:feed` last.
- main.py: one `VicFeed` passed to both providers; `app.state.hazards`. health.py reports `hazards`.
- Fixture is synthetic for Watch and Act / Emergency Warning / unknown level (D-11), `_note` says so.

## Deviations from Plan
- Task 1 commit already contains the query/feed-state tests in test_hazards.py (the provider was written in one pass); Task 2 commit only adds registration, health and the health test.
- No edits to test_profile_readonly.py or test_stream.py were needed.

## Verification (exact)
- `uv run pytest server/tests/test_hazards.py server/tests/test_env_vic_conditions.py -q`: 37 passed
- `uv run pytest -q`: 465 passed, 1 skipped
- `uv run ruff check server`: All checks passed
- grep: `get_json` count in hazards.py is 0; no `cap/webBody/sourceTitle/incidentFeatures` keys; no `distance_m` in hazards.py; `HazardsProvider(vic_feed)` and `VicConditionsProvider(vic_feed)` present in main.py.
- Not verified: behaviour against the live feed (levels `Watch and Act` / `Emergency Warning` are assumed, A1).

## Known Stubs
None.

## Self-Check: PASSED
