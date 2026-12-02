---
phase: 04-environment-grid-water-and-ranking
plan: 15
subsystem: ops
tags: [verify, deploy, privacy, tests]
requires: [04-01, 04-03, 04-06, 04-08, 04-10, 04-12]
provides: [verify.sh env checks, deploy-unit and privacy regression tests]
affects: [deploy/verify.sh, .env.example]
key-files:
  modified:
    - deploy/verify.sh
    - .env.example
    - server/tests/test_deploy_units.py
    - server/tests/test_nologging.py
    - server/tests/test_profile_readonly.py
requirements-completed: [ENV-01, ENV-02, ENV-03, ENV-05, ENV-06, CTX-04, CTX-05]
completed: 2026-12-02
---

# Phase 4 Plan 15: verify.sh env checks and privacy tests Summary

verify.sh now judges every Phase 4 layer, the radar route and key hygiene using the `gq` helper only, backed by deploy-unit and no-leak/no-upstream tests.

## Tasks

1. verify.sh checks (commit d9dac7d): env_layers, radar_image, radar_route_404, env_no_third_party, env_no_secrets, grid_fresh (<= 900 s), water_state (ok / unavailable skip / error fail), air_source (model|epa). Shared block, so both local and remote modes. `.env.example` has commented `# EPA_API_KEY=` and `# OPENELECTRICITY_API_KEY=` only.
2. Tests (commit d4b122e): `test_verify_never_uses_grep_q`, `test_verify_has_env_checks`, verify.sh added to `test_deploy_scripts_parse`; `test_env_providers_never_log_or_leak` (all providers, respx catch-all, fake EPA/OE keys, coords and cell id absent from logs, keys absent from logs/health/profile); `test_env_layers_present_and_no_upstream_in_profile` (respx route never hit during /api/profile, all six layers present).

## Verification

- `bash -n deploy/verify.sh`: OK. No CR bytes in verify.sh or .env.example. `grep -nF '| grep -q' deploy/verify.sh`: no output. Check-name count: 19. Commented key entries only (no `^EPA_API_KEY=` lines).
- sed extractions sanity-checked against sample bodies (grid age, water state, air source, radar path).
- `uv run pytest -q`: 409 passed, 1 skipped. `uv run ruff check server`: all checks passed.
- NOT verified: verify.sh was not run against a live server or the CT (no deploy/SSH allowed); the new checks are syntax-checked and sed-tested only.

## Deviations

- Rule 3: ruff S110 on the broad try/except in the new nologging test; added `# noqa: S110`.
- Pre-existing `EPA_KEY` / `OPENELECTRICITY_KEY` placeholder lines in .env.example left untouched (the plan asks only for the new `*_API_KEY` entries); they are now redundant and could be removed later.
- No edits needed to existing assertions in test_profile_readonly.py/test_stream.py; only additions.

## Self-Check: PASSED
