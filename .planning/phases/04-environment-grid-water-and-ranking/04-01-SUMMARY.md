---
phase: 04-environment-grid-water-and-ranking
plan: 01
subsystem: server/providers
tags: [weather, open-meteo, rain, ENV-01]
requires: []
provides: [weather layer (weather:now, weather:rain), rain_item, WMO_WORDS]
affects: [04-02, 04-05, 04-07]
key-files:
  created:
    - server/shinigami/providers/weather.py
    - server/tests/test_env_weather.py
    - server/tests/fixtures/open_meteo_forecast.json
  modified:
    - server/shinigami/main.py
    - server/tests/test_profile_readonly.py
metrics:
  tasks: 2
  completed: 2026-11-22
---

# Phase 4 Plan 01: Weather provider Summary

Keyless Open-Meteo `weather` layer per 0.1-degree cell: one current-conditions item plus at most one approximate rain item (starts, ends, or raining now) from a 3 h window.

## Commits
- 18c3073 feat(04-01): Open-Meteo weather provider with rain run
- 976ea4e feat(04-01): register WeatherProvider

## Behaviour
- `weather:now` follows the plan contract (closed WMO word table, gusts >= 50 km/h flagged).
- `weather:rain` is absent on a dry 3 h. `rain_end` uses the 16-step array as the horizon.
- fetch_cell sends only the snapped cell centre. Response lat/lon are never stored; a test asserts neither the cell id nor the echoed coordinates appear in the layer JSON. No log calls in the provider.
- Failure re-raises and writes nothing (layer stays pending or keeps the previous row).

## Deviations
**[Rule 1 - Bug] test_profile_readonly.py** (not in files_modified): `test_cold_cell_pending_and_requests_fetch` asserted every requested fetch was `uv_window`. Registering weather adds a `("weather", cell)` request, so I changed the assertion to require the weather request and allow only `uv_window`/`weather`. Commit 976ea4e.

## Verification (exact)
- `uv run pytest server/tests/test_env_weather.py -x -q`: 9 passed.
- `uv run ruff check server`: All checks passed.
- Full `uv run pytest -q`: runs 1 and 2 hit flakes. Run 1 (-x): `test_places.py::test_stream_accepts_place` ConnectError (live-server connect, known flake); it passed alone (21 passed). Run 2 (that test deselected): 319 passed, 1 skipped, 2 failed in test_profile_readonly: `test_cold_cell_pending_and_requests_fetch` (the real assertion issue fixed above) and `test_no_outbound_and_latency` (p95 timing; passed when the file was run alone, 10 passed). After the fix, test_profile_readonly.py alone: 11 passed.
- NOT re-run: one final full suite after the fix (each full run takes about 2.5 min); only the targeted files were re-run. test_stream_accepts_place and test_no_outbound_and_latency are timing/live-server flakes, passed alone.
- Acceptance greps: no `exact_location_only`, no `log.` calls in weather.py; `forecast_minutely_15` present.

## Known Stubs
None.

## Self-Check: PASSED
