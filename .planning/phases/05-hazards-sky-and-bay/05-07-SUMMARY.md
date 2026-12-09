---
phase: 05-hazards-sky-and-bay
plan: 07
subsystem: sky
tags: [satellites, sgp4, celestrak, passes]
requires: [05-05]
provides: [satellites layer (live_only, on_demand), sky.visible_passes, health.satellites]
affects: [05-11, 05-12]
tech-stack:
  added: [sgp4==2.27, websockets==17.4 (explicit)]
key-files:
  created:
    - server/shinigami/sky.py
    - server/shinigami/providers/satellites.py
    - server/tests/test_sky_passes.py
    - server/tests/test_satellites.py
    - server/tests/fixtures/celestrak_gp.json
  modified:
    - pyproject.toml
    - uv.lock
    - server/shinigami/main.py
    - server/shinigami/api/health.py
    - server/tests/test_health.py
    - server/tests/test_profile_readonly.py
requirements-completed: [SKY-02]
completed: 2026-12-09
---

# Phase 5 Plan 07: Satellite passes Summary

Visible ISS, Tiangong and Hubble passes (10 deg up, observer sun <= -6 deg, satellite sunlit, peak >= 20/20/30) computed from persisted CelesTrak OMM elements with sgp4, off the request path, for live locations only.

## Commits
- 12d4ce6 chore: pin sgp4 2.27, websockets 17.4 explicit
- ea015a9 feat: pass maths + recorded fixture
- 9321293 feat: provider, registration, health

## PyPI check (before install)
`https://pypi.org/pypi/sgp4/2.27/json`: author Brandon Rhodes; `license_expression` MIT (the old `license` field and classifiers are empty, so MIT was confirmed via `license_expression` + `license_files: LICENSE`); `requires_dist` null; uploaded 2026-07-03. Matched the plan, so installed. websockets pinned at the lock's installed 17.4.

## Verification (exact)
- `uv lock --check`: exit 0 ("Resolved 43 packages")
- `uv run pytest server/tests/test_deploy_units.py -q`: 10 passed
- `uv run pytest server/tests/test_sky_passes.py`: 6 passed (48 h scan of all three: 2 visible passes at the CBD point; ISS 10-day scan finds >= 1; 10-day scan 0.08 s)
- `uv run pytest -q` (full): 493 passed, 1 skipped; `uv run ruff check server`: all checks passed
- grep acceptance checks (sgp4/websockets pins, `name = "sgp4"`, `live_only=True`, `SatellitesProvider()`, `to_thread`, no `visible_passes` in `query`, no skyfield/numpy): all as required

## Deviations
1. [Rule 3 - allowed edit] `server/tests/test_profile_readonly.py`: added `"satellites"` to the allowed on_demand request set in `test_cold_cell_pending_and_requests_fetch` (a live GPS profile now requests the satellites cell).
2. Observer sun elevation is computed from the module's own Meeus sun vector at every candidate step instead of astral on a coarse grid. Same result, less code, still inside the time budget (the el >= 10 check runs first). Sun vector is tested against equinox/solstice declination.
3. Fixture recording: one extra, unsaved GET of the ISS URL was made by mistake while probing connectivity (HTTP 200) before the recording script ran; the recording then did exactly one GET per object and all three returned 200. The fixture is real, not synthetic.
4. Pass end_ts is the last visible step plus one 30 s step; passes still open at the scan end are truncated there.

## Notes
- Pass observer point is the 0.1 deg cell centre (same privacy snap as other cells).
- Not verified: real-world pass accuracy against a reference (e.g. Heavens-Above); only self-consistency and non-vacuity are tested. Penumbra and polar motion ignored by design.
- Stubs: none. The client rows/pass sheet are 05-12.

## Self-Check: PASSED
Files and commits above exist; full suite green.
