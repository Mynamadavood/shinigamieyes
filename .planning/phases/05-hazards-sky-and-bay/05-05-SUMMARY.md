---
phase: 05-hazards-sky-and-bay
plan: 05
subsystem: planes-server
tags: [adsb, aircraft, budget, live-only, privacy]
requires: [05-01, 05-02]
provides:
  - PlanesProvider (layer `planes`, polled, exact, live_only) with parse_aircraft and Budget
  - /api/health planes block
affects: [05-10, 05-11, 05-12]
key-files:
  created:
    - server/shinigami/providers/planes.py
    - server/tests/test_planes.py
    - server/tests/fixtures/adsb_point.json
  modified:
    - server/tests/test_transit_profile.py
    - server/tests/test_transit_vehicles.py
    - server/shinigami/main.py
    - server/shinigami/api/health.py
    - server/tests/test_health.py
    - server/tests/test_profile_readonly.py
decisions:
  - "adsb.lol budget slot is spent before the call, so failed calls count (conservative against the 500/day cap)"
  - "adsb.fi licence: its README says personal, non-commercial use only and does not state ODbL; the phone attribution for adsb.fi should say 'Aircraft: adsb.fi' and 05-10 should decide whether to keep '(ODbL)'"
metrics:
  tasks: 2
  completed: 2026-12-09
---

# Phase 5 Plan 5: Planes (server) Summary

Aircraft within 15 km of a live location (GPS or search) are served as a `planes` layer from adsb.lol, polled only while a phone has viewed the 0.1 degree cell in the last 120 s (max 2 cells, cell centre only), with a persisted 450/24 h budget and one adsb.fi fallback call on 429, 5xx, timeout or oversize.

## Commits
- f5b0a24 feat(05-05): planes provider with adsb.lol budget and adsb.fi fallback (parser, budget, refresh, query, fixture, tests)
- c1ae516 feat(05-05): register planes provider and report it in /api/health

## What was built
- `parse_aircraft` reads whitelisted fields only; ground and position-less entries dropped; callsign/reg/type restricted to `[A-Z0-9-]{1,8}`; squawk kept only when emergency. ownOp, year and dbFlags are never read (a leak test with a fake owner name passes).
- `Budget` (deque pruned to 24 h) persisted via `store.put_layer("planes","budget")`, reloaded by a new instance.
- `query` records the viewed cell, nudges `planes` when no row exists, dead-reckons positions (age capped at 120 s, older dropped), filters to 15 km from the true point, orders helicopter, altitude, distance, id, max 20, plus the `sky:planes` summary item (loading / ok / unavailable).
- Health: `planes: {state, source, budget_left}`; no URL.

## Deviations from Plan
1. [Rule 3 - allowed edit] `server/tests/test_profile_readonly.py`: nudge expectation now `["planes", "transit_departures", "transit_disruptions"]` because the new provider nudges when it has no row.
2. [Rule 3 - blocking] `server/tests/test_transit_profile.py` and `server/tests/test_transit_vehicles.py`: stream-frame counters counted exact providers for pins with cameras enabled, but live_only providers send no frame to pins, so the tests hung/failed once `planes` was registered. Counters now skip `live_only` providers (committed with the SUMMARY).
3. Lint: two `# noqa: BLE001` on the deliberate fallback catches (matches existing code style).

## Verification (exact)
- `uv run pytest tests/test_planes.py`: 14 passed
- `uv run pytest tests/test_health.py tests/test_planes.py tests/test_profile_readonly.py tests/test_stream.py`: all passed after the readonly edit (13 in test_profile_readonly)
- `uv run ruff check .`: All checks passed; ruff format clean on my files
- Full `uv run pytest -q`: 480 passed, 1 skipped (after the two test-counter edits above)
- adsb.fi README checked (one GET, generic UA): says personal, non-commercial; no ODbL wording found.

## Known Stubs
None.

## Self-Check: PASSED
Files and commits f5b0a24, c1ae516 exist.
