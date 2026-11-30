---
phase: 04-environment-grid-water-and-ranking
plan: 06
subsystem: server/providers
tags: [air-quality, epa, open-meteo, health]
requires: [04-03]
provides: ["air layer (air:now, severity 0/1/3)", "epa_api_key setting", "health.air"]
affects: [04-04, 04-05, 04-07, 04-15]
tech-stack:
  added: []
  patterns: [source seam (model vs EPA), SecretStr unwrapped only at wiring]
key-files:
  created:
    - server/shinigami/providers/air.py
    - server/tests/test_env_air.py
    - server/tests/fixtures/open_meteo_air.json
    - server/tests/fixtures/epa_air_guess.json
  modified:
    - server/shinigami/settings.py
    - server/shinigami/main.py
    - server/shinigami/api/health.py
    - server/tests/test_health.py
    - server/tests/test_profile_readonly.py
decisions:
  - "EPA endpoint URL, X-API-Key header and response shape are guesses, marked in code; replace with a recorded response when the key arrives"
metrics:
  tasks: 2
  completed: 2026-12-01
---

# Phase 04 Plan 06: Air quality Summary

Keyless Open-Meteo CAMS air reading banded per EPA Victoria (worst of PM2.5, PM10, O3, NO2), with an EPA key seam that switches source from `EPA_API_KEY` alone.

## Commits
- 8718b18 Task 1: provider, bands, fixtures, tests
- 28f5886 Task 2: settings key, registration, health field

## Verification (exact)
- `uv run pytest server/tests/test_env_air.py -x -q`: 13 passed; ruff on the two files: clean.
- `uv run pytest -q` (full): 355 passed, 1 skipped; `uv run ruff check server`: All checks passed.
- Acceptance greps: "fixture is a guess" present; no `log.*key` lines in air.py; `EPA_API_KEY` inside AliasChoices; `AirProvider(` in main.py; `"air"` in health.py.

## Deviations from Plan
**[Rule 3 - Blocking]** Registering the provider made `server/tests/test_profile_readonly.py::test_cold_cell_pending_and_requests_fetch` fail (allowed provider-id tuple). Added `"air"` to the tuple (permitted minimal edit).

## Notes
- Interrupted by a network drop mid Task 2; resumed from git state with no work redone.
- EPA source untested against a real response (fixture is a guess). Nearest-site selection deferred (shortcut comment in code).
- Unverified: O3/NO2 ug-to-ppb factors are assumed (RESEARCH A4).
- `.env.example` untouched (04-15 owns it).

## Known Stubs
None.

## Self-Check: PASSED
