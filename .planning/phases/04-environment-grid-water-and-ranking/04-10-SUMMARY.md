---
phase: 04-environment-grid-water-and-ranking
plan: 10
subsystem: server
tags: [radar, bom, png, provider]
requires: [04-08]
provides:
  - "radar layer: one radar:frame item (overlay, url, frame_ts, bounds)"
  - "GET /api/radar/{yyyymmddHHMM|cal}.png same-origin"
  - "health.radar.age_s"
affects: [04-11, 04-15, 04-16]
key-files:
  created:
    - server/shinigami/providers/radar.py
    - server/shinigami/api/radar.py
    - server/tests/fixtures/bom_idr023_loop.html
  modified:
    - server/shinigami/main.py
    - server/shinigami/api/health.py
    - server/tests/test_env_radar.py
    - server/tests/test_health.py
decisions:
  - "Palette recolour keys on the original RGB (known BOM legend colours), with index groups 3-5/6-8/9-11/12+ only as fallback"
  - "cal image fetch throttled to once per 24 h including after failure"
metrics:
  completed: 2026-12-01
  tasks: 2
---

# Phase 04 Plan 10: Radar frames Summary

BOM IDR023 newest frame is polled every 5 min, recoloured to the blue/white HUD ramp with stdlib only, held (2 frames + `cal`) in memory and served same-origin with an immutable cache header; the `radar` layer carries url and bounds.

## Commits
- 5836474 Task 1: parse_loop_page, recolour_png, RadarProvider
- 3577b62 Task 2: route, main.py registration, health field, tests

## Real frame inspection (deviation from plan assumptions)
Probed the live newest IDR023 frame (scratch script, not committed):
- Frame is 512x512 but **bit depth 4** (not 8), colour type 3, 15 PLTE entries, tRNS of 1 byte (index 0 only), ~1.8 KB.
- Index 0 black (transparent), 1 c0c0c0 grey, 2 000000 black; indices 3+ in first-use order, NOT increasing intensity: f5f5ff, b4b4ff, 1414ff, 7878ff, ffc800, 006666, 009690, ff9600, c80000, 00d8c3, ffff00, ffffff.
- So the plan's pure index-group mapping would mis-rank real frames. Implemented: indices 0-2 always alpha 0; for others, known legend RGB maps to a tier (light f5f5ff/b4b4ff; moderate 7878ff/1414ff/00d8c3; heavy 009690/006666/ffff00; very heavy ffc800/ff9600/ff6400/ff0000/c80000/ffffff); unknown colours fall back to the plan's index groups (3-5 light, 6-8 moderate, 9-11 heavy, 12+ very heavy). Tier assignment per colour follows the BOM rain-rate legend from memory (ASSUMED, not verified against the legend page).
- IHDR and IDAT bytes are copied unchanged, so 4-bit depth is preserved.
- The topography URL `https://reg.bom.gov.au/products/radar_transparencies/IDR023.topography.png` is valid (200, PNG, 13 KB). A1 (bounds 128 km radius) remains ASSUMED and must be checked on the device with `/api/radar/cal.png`.

## Deviations
- [Rule 1] Index-group mapping replaced by RGB-keyed mapping with index fallback (see above).
- [Rule 3] `# noqa: BLE001` on the best-effort cal fetch except (ruff).
- main.py import written as a second `from shinigami.api import radar as radar_api` line (ruff isort).
- No edits were needed in test_profile_readonly.py or test_stream.py.

## Verification (exact)
- `uv run pytest server/tests/test_env_radar.py`: 7 passed after Task 1.
- `uv run pytest -q`: 386 passed, 1 skipped (full suite, run before the Task 2 commit, with other executors' files present).
- `uv run ruff check server`: All checks passed.
- Greps: `immutable` matches in api/radar.py; `log` in api/radar.py returns nothing; `RadarProvider()` in main.py and `"radar"` in health.py match; no PIL/Pillow/blob: in providers/radar.py.
- Not verified: live end-to-end poll through the runtime on the server; device alignment of the overlay (04-11).

## Known Stubs
None.

## Self-Check: PASSED
