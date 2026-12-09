---
phase: 5
slug: hazards-sky-and-bay
status: draft
nyquist_compliant: true
wave_0_complete: false
created: 2026-12-09
---

# Phase 5 — Validation Strategy

> Source: `05-RESEARCH.md` section "Validation Architecture".

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | pytest + respx (server); vitest (web) |
| **Config file** | `pyproject.toml`; `web/package.json` |
| **Quick run command** | the matching `uv run pytest server/tests/test_<area>.py -x` / `cd web && npx vitest run <files>` |
| **Full suite command** | `uv run pytest && uv run ruff check .` ; `cd web && npx vitest run && npm run build` |
| **Estimated runtime** | ~120 seconds |

## Sampling Rate

- **After every task commit:** the matching quick command
- **After every plan wave:** both full suites
- **Before `/gsd:verify-work`:** full suites and build green
- **Max feedback latency:** 120 seconds

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| 05-01-T1 | 05-01 | 1 | D-07/D-13 | T-05-01-01..04 | live_only gate on profile/hello/touch/layer; point_dependent touch at cell centre | unit | `uv run pytest server/tests/test_live_only.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-01-T2 | 05-01 | 1 | HAZ-01 | — | bearing, compass8, polygon covers/edge distance | unit | `uv run pytest server/tests/test_geo.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-01-T3 | 05-01 | 1 | D-07/D-13 | T-05-01-05 | client strips planes/satellites/ships for every pin key | unit | `cd web && npx vitest run src/app.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-02-T1 | 05-02 | 2 | HAZ-01 | T-05-02-01, -05 | shared VicFeed (one GET/60 s), closed-table parse, no feed text leak | unit | `uv run pytest server/tests/test_hazards.py server/tests/test_env_vic_conditions.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-02-T2 | 05-02 | 2 | HAZ-01/02/03 | T-05-02-03, -04 | 20 km filter, dir, severity, banner flag, feed states, never 'all clear', health | unit | `uv run pytest server/tests/test_hazards.py server/tests/test_health.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-03-T1 | 05-03 | 2 | D-08 | T-05-03-02 | hazards/skybay families, red hazards kept when off | unit | `cd web && npx vitest run src/toggles.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-03-T2 | 05-03 | 2 | D-08 | — | layers sheet rows and order | unit | `cd web && npx vitest run src/ui/layers-sheet.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-04-T1 | 05-04 | 3 | HAZ-01/03 | T-05-04-02 | row/feed/note text from closed tables, feed row synthesized from layer status when haz:feed missing, forbidden phrases absent | unit | `cd web && npx vitest run src/hazards.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-04-T2 | 05-04 | 3 | HAZ-01 | — | hazard rows in selectVisible; red slot 1; tail tier | unit | `cd web && npx vitest run src/model.test.ts src/rank.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-04-T3 | 05-04 | 3 | HAZ-03 | — | hazards note element, attribution | unit | `cd web && npx vitest run src/ui/hazards-note.test.ts src/app.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-05-T1 | 05-05 | 3 | SKY-01 | T-05-05-01..03 | whitelist (no ownOp/year), demand gate, cell-centre URL, 450/day budget, adsb.fi fallback | unit | `uv run pytest server/tests/test_planes.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-05-T2 | 05-05 | 3 | SKY-01 | T-05-05-04 | dead reckoning, cap/order, live_only via assemble, health | unit | `uv run pytest server/tests/test_planes.py server/tests/test_health.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-06-T1 | 05-06 | 4 | HAZ-01 | T-05-06-01 | hazard card, VicEmergency link, textContent | unit | `cd web && npx vitest run src/map/sky-card.test.ts src/map/card.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-06-T2 | 05-06 | 4 | HAZ-01 | T-05-06-04 | hazard tags, red guarantee, label budget <= 20 | unit | `cd web && npx vitest run src/map/tags.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-06-T3 | 05-06 | 4 | HAZ-01/02 | T-05-06-02 | warning polygons, focusItem, note avoid rect | unit | `cd web && npx vitest run src/map/map.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-07-T1 | 05-07 | 4 | SKY-02 | T-05-SC | sgp4 metadata check, pinned; websockets explicit; lock consistent | config | `uv lock --check && uv run pytest server/tests/test_deploy_units.py -q` | W0 in task (TDD) | ⬜ pending |
| 05-07-T2 | 05-07 | 4 | SKY-02 | — | topocentric, shadow, sun vector, visible-pass constraints, non-vacuous 10-day ISS pass | unit | `uv run pytest server/tests/test_sky_passes.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-07-T3 | 05-07 | 4 | SKY-02 | T-05-07-01..03 | elements persisted, no refetch < 6 h across restart, 403 block, query never propagates, live_only | unit | `uv run pytest server/tests/test_satellites.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-08-T1 | 05-08 | 5 | HAZ-02 | T-05-08-01, -02 | pickBanner, dismissal re-show on rise, idb fallback | unit | `cd web && npx vitest run src/hazards.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-08-T2 | 05-08 | 5 | HAZ-02 | T-05-08-04 | banner component above OFF-GRID, aria, no animation | unit | `cd web && npx vitest run src/ui/hazard-banner.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-08-T3 | 05-08 | 5 | HAZ-02 | T-05-08-03 | banner from unfiltered profile, taps focus map | unit | `cd web && npx vitest run src/app.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-09-T1 | 05-09 | 5 | SKY-03 | T-05-09-04, -05 | AIS parse/store ageing, no_key/offline states, no MMSI/IMO out, out_of_coverage | unit | `uv run pytest server/tests/test_ships.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-09-T2 | 05-09 | 5 | SKY-03 | T-05-09-01, -02 | SecretStr key never logged/in health, backoff, lifespan task only with key | unit | `uv run pytest server/tests/test_ships.py server/tests/test_health.py server/tests/test_deploy_units.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-10-T1 | 05-10 | 6 | SKY-01/03 | T-05-10-02 | plane/ship cards without owner or vessel ids | unit | `cd web && npx vitest run src/map/sky-card.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-10-T2 | 05-10 | 6 | SKY-01/03 | T-05-10-03, -04 | plane/ship tags, caps, glide, ageing, CSP-safe rotation | unit | `cd web && npx vitest run src/map/tags.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-10-T3 | 05-10 | 6 | SKY-01/03 | — | fitLayer | unit | `cd web && npx vitest run src/map/map.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-11-T1 | 05-11 | 6 | Deploy | T-05-11-01..03 | verify.sh hazards/sky/ships checks with gq; secrets and third-party patterns | unit | `bash -n deploy/verify.sh && uv run pytest server/tests/test_deploy_units.py -q` | W0 in task (TDD) | ⬜ pending |
| 05-11-T2 | 05-11 | 6 | D-07/D-13 | T-05-11-02 | no coords/keys in logs; profile no outbound; pins without sky layers | unit | `uv run pytest server/tests/test_nologging.py server/tests/test_profile_readonly.py -x` | W0 in task (TDD) | ⬜ pending |
| 05-12-T1 | 05-12 | 7 | SKY-01/02/03 | T-05-12-02 | pass/aircraft/ships rows, ranking, corner eligibility | unit | `cd web && npx vitest run src/sky.test.ts src/model.test.ts src/rank.test.ts src/ui/readouts.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-12-T2 | 05-12 | 7 | SKY-02 | — | VISIBLE PASSES sheet | unit | `cd web && npx vitest run src/ui/pass-sheet.test.ts` | W0 in task (TDD) | ⬜ pending |
| 05-12-T3 | 05-12 | 7 | SKY-01/02/03 | T-05-12-03 | row taps, attribution, nothing at saved places | unit | `cd web && npx vitest run && npm --prefix web run build` | W0 in task (TDD) | ⬜ pending |
| 05-13-T1 | 05-13 | 8 | all | T-05-13-01 | local gates + bundle phrase check before push | checkpoint | `uv run pytest -q && npm --prefix web test -- --run && npm --prefix web run build` | W0 in task (TDD) | ⬜ pending |
| 05-13-T2 | 05-13 | 8 | all | T-05-13-02 | live verify fail 0 | smoke | `bash deploy/verify.sh --remote https://shinigami.tail4c915f.ts.net` | W0 in task (TDD) | ⬜ pending |
| 05-13-T3 | 05-13 | 8 | all | T-05-13-03 | device UAT | manual | see Manual-Only Verifications | W0 in task (TDD) | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

## Wave 0 Requirements

- [ ] Fixtures (created inside their TDD tasks): `vic_hazards.json` (live shape + synthetic Watch and Act / Emergency Warning), `adsb_point.json`, `celestrak_gp.json` (05-07-T2), `aisstream_position.json`, `aisstream_static.json`
- [ ] `server/tests/test_{hazards,planes,satellites,ships}.py`; web `hazards.test.ts`, banner tests
- [ ] `test_nologging.py` and `test_profile_readonly.py` extensions
- [ ] verify.sh checks (gq only)

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Banner on a real warning | HAZ-02 | No live Watch and Act at build time | When one appears, confirm the banner and save a sample |
| Planes over the phone and a visible pass | SKY-01, SKY-02 | Real sky, real device | Compare a tag with a plane overhead; watch the next ISS pass at the countdown |

## Validation Sign-Off

- [x] All tasks have `<automated>` verify or Wave 0 dependencies
- [x] Sampling continuity: no 3 consecutive tasks without automated verify
- [x] Wave 0 covers all MISSING references (each TDD task writes its tests and fixtures first)
- [x] No watch-mode flags
- [x] Feedback latency < 120s
- [x] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
