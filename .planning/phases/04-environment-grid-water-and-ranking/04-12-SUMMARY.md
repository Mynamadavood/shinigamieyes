---
phase: 04-environment-grid-water-and-ranking
plan: 12
subsystem: server
tags: [water, melbourne-water, provider, fail-soft]
requires: [04-10]
provides:
  - "water layer: one water:storage item (info_only, severity 0)"
  - "health.water.state ok|unavailable|error and age_s"
affects: [04-15]
key-files:
  created:
    - scripts/probe_water.py
    - server/shinigami/providers/water.py
    - server/tests/test_env_water.py
    - server/tests/fixtures/melbourne_water.json
  modified:
    - server/shinigami/main.py
    - server/shinigami/api/health.py
    - server/tests/test_health.py
decisions:
  - "Probe decision: usable (David). Real endpoint is <base>/levels/day?searchDate=YYYY-MM-DD, not the plan's bare /water-storage (404)"
  - "Request today (Australia/Melbourne); retry once with yesterday if todaysDataAvailable is false or totals missing"
metrics:
  completed: 2026-12-02
  tasks: 2
---

# Phase 04 Plan 12: Melbourne Water storage Summary

WaterProvider reads Melbourne Water's widget API (`/levels/day`) for storage percent and volume, polled every 6 h, info only and never red, with a fail-soft `unavailable` row for the phone's link-out.

## Task 1 result (checkpoint, run by orchestrator)

The plan's URL `https://api.melbournewater.com.au/water-storage` returns 404. The page widget's `data-api-url` is that base and it calls `<base>/levels/day?searchDate=YYYY-MM-DD`; without `searchDate` it returns 500. Probe from the CT with yesterday's date: `status=200 type=application/json bytes=4765`. Outline (keys and types only):

```
date: str
comparedToDate: str
waterStorageLevels: dict
  waterStorageTotals: dict
    percentageFull: num
    percentageCapacityChangeBetweenDates: num
    currentCapacity: num
    capacityChangeBetweenDates: num
    totalCapacity: num
  catchmentStorageLevels: dict
    catchments: list[10]
rainfallLevels / flowLevels / waterUseLevels: dict
todaysDate: bool
dateGreaterThanLatestDateInRepository: bool
todaysDataAvailable: bool
```

David chose `usable`. `scripts/probe_water.py` committed (763c106).

## Task 2

- `parse_water` reads `waterStorageLevels.waterStorageTotals`: `percentageFull` (else `currentCapacity/totalCapacity`), `currentCapacity` as volume. Wrong types, a bool, or percent outside 0..100 give None. Unit is ASSUMED to be GL (noted in a code comment; total expected near 1,812).
- Refresh: stream GET, 15 s timeout, 1 MB cap, generic UA from the shared client. On failure it sets state `error` and raises (the runtime backs off, any previous row is kept). Unknown shape stores `{unavailable: true}`, state `unavailable`.
- Query: usable gives `Water storage` / verb `storage` / display `78.4%`; unusable, or error with no previous row, gives the `unavailable` item (display `--`) with layer status `fresh`. Pending only before the first refresh.
- `WaterProvider(enabled=False)` is supported (no request, always unavailable) as the link-out seam; main.py uses the default (enabled).
- Fixture uses synthetic values only. Commit bb622c2.

## Deviations from Plan

**1. [Rule 3 - Blocking] Endpoint corrected.** URL is `.../water-storage/levels/day` with `searchDate`; the provider exports `URL` as that full endpoint. Also added the today-then-yesterday retry per David's decision.

No edits to test_profile_readonly.py or test_stream.py were needed.

## Verification

- `uv run pytest -q` (full): 404 passed, 1 skipped (116 s). Run before the commits; test_env_water.py and test_health.py re-run alone after: 30 passed.
- `uv run ruff check` on the six touched .py files: all checks passed (ran per-file, not over `server`, per the parallel rules). Ruff format applied to water.py, test_env_water.py and probe_water.py only.
- No CR bytes in probe_water.py or water.py; `grep -nE "severity=[123]" water.py` returns nothing.
- Not verified: a live call to the real API from the app (only the probe was run, by the orchestrator); the GL unit assumption; the 6 h runtime scheduling on the CT (not deployed).

## Known Stubs

None. The phone link-out row is the existing 04-07/04-09 client code, untouched.

## Self-Check: PASSED

Files exist; commits 763c106 and bb622c2 present.
