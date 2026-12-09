---
phase: 05-hazards-sky-and-bay
plan: 11
subsystem: deploy-verification
tags: [verify, privacy, tests]
requires: [05-02, 05-05, 05-07, 05-09]
provides: [verify.sh phase 5 checks, privacy tests for hazards/sky/bay]
key-files:
  modified:
    - deploy/verify.sh
    - server/tests/test_deploy_units.py
    - server/tests/test_nologging.py
    - server/tests/test_profile_readonly.py
metrics:
  tasks: 2
  completed: 2026-12-10
---

# Phase 5 Plan 11: Verification Summary

verify.sh now proves hazards, sky and bay on the live CT (all via `gq`), and server tests lock in the privacy rules for the new layers.

## What was done
- Task 1 (070abe4): added `hazards_layer`, `hazards_fresh` (FAIL missing after 300 s uptime, SKIP just restarted, FAIL over 600 s), `sky_layers`, `ships_state` (ok/connecting/source_offline PASS, no_key SKIP) and `place_no_sky` (every saved place, camera-enabled and not). Extended `env_no_secrets` with `AISSTREAM_API_KEY` and `env_no_third_party` with adsb.lol, adsb.fi, celestrak, aisstream. `ENV_CHECKS` extended; new `test_verify_phase5_patterns`.
- Task 2 (c3d7bb2): nologging test drives the four providers (respx 500 and 200) plus a failing aisstream connect with the fake key `test-ais-key-not-real`, asserting no coordinates, key, upstream host or URL in logs. Readonly tests: no outbound call with all providers and all four layers present; a camera-enabled pin and Home get `hazards` but no planes/satellites/ships; Home body has no `distance_m`.

## Verification (exact)
- `bash -n deploy/verify.sh`: OK. `| grep -q` count 0; CR count 0 in verify.sh and test_deploy_units.py.
- `uv run pytest server/tests/test_deploy_units.py -q`: 11 passed.
- `uv run pytest server/tests/test_nologging.py server/tests/test_profile_readonly.py -q`: 20 passed.
- `uv run pytest -q` (full): 512 passed, 1 skipped.
- `uv run ruff check server`: all checks passed.
- verify.sh was NOT run against the live CT (no SSH/deploy permitted); the new checks are unexercised on the real server.

## Deviations
None. The "camera-disabled place" case is covered by Home (the existing `_transit_world` fixture has only Home and a camera-enabled pin).

## Self-Check: PASSED
