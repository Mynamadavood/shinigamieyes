---
phase: 04-environment-grid-water-and-ranking
plan: 08
subsystem: server/providers
tags: [grid, aemo, nemweb, openelectricity]
requires: [04-06]
provides: ["grid layer: grid:price, grid:mix, grid:solar", "health.grid", "openelectricity_api_key setting"]
key-files:
  created:
    - server/shinigami/providers/grid.py
    - server/tests/test_env_grid.py
    - server/tests/fixtures/nemweb_dispatchis.csv
    - server/tests/fixtures/nemweb_rooftop.csv
    - server/tests/fixtures/nemweb_listing.html
    - server/tests/fixtures/oe_power_vic.json
  modified:
    - server/shinigami/settings.py
    - server/shinigami/main.py
    - server/shinigami/api/health.py
    - server/tests/test_health.py
requirements-completed: [CTX-04]
duration: ~20 min
completed: 2026-12-01
---

# Phase 4 Plan 08: Grid Summary

Victorian grid layer: AEMO nemweb spot price with a NEM-time (UTC+10) interval countdown, OpenElectricity keyless fuel mix with nemweb partial fallback, and a solar share, all severity 0 and info_only.

## Tasks
1. Parsers (header-driven DispatchIS/rooftop, newest_zip with strict name regex, OE mix) - 5b62bd9. The GridProvider class was written in the same file and landed in this commit too, so task 2's commit holds only wiring and provider tests.
2. Registration, settings key, health, provider tests - fa9406b.

## Verification
- `uv run pytest -q`: 373 passed, 1 skipped.
- `uv run ruff check server`: all checks passed.
- Acceptance greps: `timedelta(hours=10)`, `GridProvider(`, `"grid"` in health, `OPENELECTRICITY_API_KEY` in AliasChoices all match; no `Australia/Melbourne`, `ELEC_NEM_SUMMARY` or `severity=[123]` in grid.py.

## Decisions
- Bodies are streamed with a running size cap (listing 2 MB, zip 1 MB); OE body capped at 5 MB; CSV member checked at 5 MB before read.
- Rooftop is best-effort (15 min throttle, retry also throttled); OE failures (HTTP or parse) fall back to nemweb partial mix of wind, utility solar and rooftop. Battery is not in nemweb REGIONSUM, so it is absent from the partial mix.
- Layer `fetched` timestamp is the interval end per plan, so `as_of` can be up to 5 min in the future.

## Deviations
None beyond the single-file commit split noted above. No edits to test_profile_readonly.py or test_stream.py were needed.

## Unverified
No live nemweb or OpenElectricity calls (respx only); the OE bearer header form remains ASSUMED (A6). Fixtures use synthetic numbers.

## Self-Check: PASSED
