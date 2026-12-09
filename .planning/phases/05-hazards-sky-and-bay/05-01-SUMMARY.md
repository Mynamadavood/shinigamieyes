---
phase: 05-hazards-sky-and-bay
plan: 01
subsystem: provider-gates
tags: [privacy, sse, geo, live-only]
requires: []
provides:
  - ProviderMeta.live_only and ProviderMeta.point_dependent
  - assemble.query_point and live_only-aware exact_allowed
  - geo.bearing_deg, compass8, point_in_ring, dist_to_polygon_m
  - web stripLiveOnly / guard backstop
affects: [05-02, 05-03, 05-04]
key-files:
  created: [server/tests/test_live_only.py, server/tests/test_geo.py]
  modified:
    - server/shinigami/providers/base.py
    - server/shinigami/assemble.py
    - server/shinigami/runtime.py
    - server/shinigami/api/stream.py
    - server/shinigami/geo.py
    - web/src/app.ts
    - web/src/app.test.ts
decisions:
  - "live_only blocks pins before exact_ok is consulted, so camera-enabled places still get no planes/satellites/ships"
  - "SSE layer broadcasts are gated by provider id; unknown ids are forwarded as before"
metrics:
  tasks: 3
  completed: 2026-12-09
---

# Phase 5 Plan 1: Provider gates Summary

Server and phone both enforce that live-only layers (planes, satellites, ships) never reach a saved place or Home, and polled point-dependent providers are computed per subscriber instead of broadcast at (0, 0); stdlib bearing/compass/polygon helpers added to geo.py.

## Commits
- d241593 feat(05-01): live_only and point_dependent provider gates
- cafa640 feat(05-01): bearing, compass and polygon helpers in geo.py
- 4f7f924 feat(05-01): client backstop strips live-only layers for every saved place

## What changed
- `exact_allowed` returns False for `live_only` + pin; new `query_point` gives pins the cell centre unless the provider is exact. `assemble_profile`, SSE hello, touch and layer-broadcast branches all use them.
- `Runtime._publish_layer` publishes a touch for `exact_location_only or point_dependent`.
- stream.py touch branch accepts point-dependent providers and queries at `query_point`; the layer branch drops events from providers the subscriber is not allowed (trap 6).
- Web: `LIVE_ONLY_LAYERS`, `stripLiveOnly`, `isPinKey`, local `guard(p, key)` used at cached restore, loadPlaces re-check, refetch, scheduleSave, plus an onLayer early return. `isExactLayer` unchanged.
- loadPlaces re-check now runs `guard` unconditionally (previously only when camera-off); the "wasOff, now cameras enabled" refetch still fires.

## Deviations from Plan
None of substance. Note: the loadPlaces restructure above is the only shape change beyond a straight substitution.

## Verification (exact)
- `uv run pytest -q`: 445 passed, 1 skipped
- `uv run ruff check .`: All checks passed
- `npm --prefix web test -- --run`: 42 files, 549 tests passed (ECONNREFUSED :3000 noise harmless)
- `npm --prefix web run build`: succeeded (precache 35 entries)
- Task-level: test_live_only + test_stream + test_profile_readonly + test_runtime 52 passed; test_geo 12 passed; app.test.ts 49 passed

## Known Stubs
None.

## Self-Check: PASSED
