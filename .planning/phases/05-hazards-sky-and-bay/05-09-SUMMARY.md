---
phase: 05-hazards-sky-and-bay
plan: 09
subsystem: ships
tags: [ais, aisstream, websocket, fastapi]
requires: [05-07]
provides: ["ships layer (polled, live_only, exact_location_only)", "AisStore / parse_ais / ShipsProvider / run_aisstream / BAY_BBOX"]
affects: [05-10, 05-11, 05-12]
key-files:
  created:
    - server/shinigami/providers/ships.py
    - server/tests/test_ships.py
    - server/tests/fixtures/aisstream_position.json
    - server/tests/fixtures/aisstream_static.json
  modified:
    - server/shinigami/settings.py
    - server/shinigami/main.py
    - server/shinigami/api/health.py
    - server/tests/test_deploy_units.py
    - .env.example
    - .planning/API-KEYS.md
decisions:
  - "Source-agnostic AisStore; aisstream is one optional adapter (D-09)"
  - "Vessels are only listed when state is ok; otherwise just the summary item with the honest state"
metrics:
  completed: 2026-12-09
---

# Phase 5 Plan 09: Ships (server) Summary

Source-agnostic AIS store, parser and ships layer with honest `no_key` / `connecting` / `source_offline` states, plus an optional aisstream.io websocket task that runs only when a key is set (SKY-03 partial, D-09).

## Commits
- c19f632: store, parser, provider, fixtures, tests (the `run_aisstream` adapter code was already in this commit; its tests landed in the next)
- 7a216f9: adapter tests, settings, lifespan task, health, `.env.example`, API-KEYS.md

## Behaviour
- Layer `ships`: polled 30 s, `live_only`, `exact_location_only`; outside `BAY_BBOX` returns `out_of_coverage` with no items; inside, up to 8 nearest vessels (id `ship:<10 hex sha1(mmsi)>`) plus the `bay:ships` summary. Vessels appear only when state is `ok`.
- Parser: case-insensitive MetaData, AIS sentinels (sog 102.3, cog 360) become null, names whitelisted and cut to 20. IMO, call sign and destination are never read.
- Adapter: one subscription send, the only `get_secret_value()` call, class-only logs, backoff 30 s doubling to 900 s with 0.8-1.2 jitter, offline after 3 failures or 10 min silence. `websockets` logger muted.
- Settings: `AISSTREAM_API_KEY` (also `SHINIGAMI_AISSTREAM_API_KEY`, legacy `AISSTREAM_KEY`) as SecretStr. Health: `ships: {state, age_s}`.

## Deviations from Plan
None of substance. Test-only note: a positions without a static message get name `vessel` (the plan's fallback key). Position `ShipName` metadata is ignored; names come from ShipStaticData only.

## Verification
- `uv run pytest -q`: 508 passed, 1 skipped (full suite, run before the final commit).
- `uv run ruff check server`: All checks passed.
- Greps: `get_secret_value` once in ships.py; no `AISSTREAM_KEY=` in `.env.example`, `# AISSTREAM_API_KEY=` present; `run_aisstream(` in main.py inside the key-present condition.
- No real aisstream connection was made; tests use a fake `websockets.connect`.

## Known Stubs
None. Without a key the layer is deliberately `no_key`.

## Self-Check: PASSED
