---
phase: 4
slug: environment-grid-water-and-ranking
status: planned
nyquist_compliant: true
wave_0_complete: false
created: 2026-11-20
---

# Phase 4 — Validation Strategy

> Source: `04-RESEARCH.md` section "Validation Architecture". Per-task map filled by the planner (16 plans, 8 waves). Each test file is created by the task that first needs it (TDD tasks write the failing test first), so no separate Wave 0 plan exists.

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | pytest + respx (server); vitest (web) |
| **Config file** | `pyproject.toml`; `web/package.json` |
| **Quick run command** | `uv run pytest server/tests/test_env_*.py -x` ; `cd web && npx vitest run <touched test files>` |
| **Full suite command** | `uv run pytest` ; `cd web && npx vitest run && npm run build` |
| **Estimated runtime** | ~100 seconds |

## Sampling Rate

- **After every task commit:** the matching quick command
- **After every plan wave:** both full suites
- **Before `/gsd:verify-work`:** full suites and build green
- **Max feedback latency:** 100 seconds

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| 04-01-T1 | 04-01 | 1 | ENV-01 | T-04-01-01/02/03 | Rain start/end/raining, dry = none, only cell centre upstream, no echo of coords | unit | `uv run pytest server/tests/test_env_weather.py -x -q` | created in task | ⬜ pending |
| 04-01-T2 | 04-01 | 1 | ENV-01 | T-04-01-04 | Provider registered, profile path still no upstream | unit | `uv run pytest -q` | ✅ | ⬜ pending |
| 04-02-T1 | 04-02 | 1 | ENV-01, CTX-04 | T-04-02-01 | `~` approx rows, info_only/approx never urgent-red, readout/overlay not rows | unit | `cd web && npx vitest run src/format.test.ts src/model.test.ts src/ui/next-list.test.ts` | extend | ⬜ pending |
| 04-02-T2 | 04-02 | 1 | ENV-01 | T-04-02-02 | Weather readout states; 5-min visible-only refetch | unit | `cd web && npx vitest run src/ui/readouts.test.ts src/app.test.ts && npm run build` | extend | ⬜ pending |
| 04-03-T1 | 04-03 | 2 | ENV-05, ENV-06 | T-04-03-01/02/03 | Today entry by date, closed bands, Severe = red, warning match without text, 60 s shared cache | unit | `uv run pytest server/tests/test_env_vic_conditions.py -x -q` | created in task | ⬜ pending |
| 04-03-T2 | 04-03 | 2 | HUD-07 | — | UV severity from band | unit | `uv run pytest -q` | extend | ⬜ pending |
| 04-04-T1 | 04-04 | 2 | HUD-07 | T-04-04-01/02 | Chips only sev >= 1, red only sev 3, calm day none, no grid/water chips | unit | `cd web && npx vitest run src/chips.test.ts` | created in task | ⬜ pending |
| 04-04-T2 | 04-04 | 2 | HUD-07 | T-04-04-03 | Chip row slot/order, red glyph, tap opens | unit | `cd web && npx vitest run src/ui/shell.test.ts src/chips.test.ts && npm run build` | extend | ⬜ pending |
| 04-07-T1 | 04-07 | 2 | HUD-06, CTX-04, CTX-05 | T-04-07-01/03 | Condition/grid/water row shaping, loading rows, single link constant | unit | `cd web && npx vitest run src/model.test.ts` | extend | ⬜ pending |
| 04-07-T2 | 04-07 | 2 | HUD-06 | T-04-07-02 | Tiers, transit cap 2, red slot 1, single red styling | unit | `cd web && npx vitest run src/rank.test.ts` | created in task | ⬜ pending |
| 04-07-T3 | 04-07 | 2 | HUD-06 | — | info_only and red condition rows excluded from corners; rain eligible | unit | `cd web && npx vitest run src/ui/readouts.test.ts && npm run build` | extend | ⬜ pending |
| 04-05-T1 | 04-05 | 3 | HUD-07, ENV-03/05/06 | T-04-05-01 | Conditions list rows from closed tables | unit | `cd web && npx vitest run src/ui/conditions-sheet.test.ts` | created in task | ⬜ pending |
| 04-05-T2 | 04-05 | 3 | HUD-07 | T-04-05-02 | Sheet DOM, pin area note without coordinates, wiring | unit | `cd web && npx vitest run src/ui/conditions-sheet.test.ts src/app.test.ts && npm run build` | extend | ⬜ pending |
| 04-06-T1 | 04-06 | 3 | ENV-03 | T-04-06-01/02/03/04 | EPA band edges, worst pollutant, model label, EPA seam, fake key never surfaces | unit | `uv run pytest server/tests/test_env_air.py -x -q` | created in task | ⬜ pending |
| 04-06-T2 | 04-06 | 3 | ENV-03 | T-04-06-01 | SecretStr alias, health air state without key | unit | `uv run pytest -q` | extend | ⬜ pending |
| 04-08-T1 | 04-08 | 4 | CTX-04 | T-04-08-01/02/05 | NEM UTC+10, header-driven parse, size caps, filename regex | unit | `uv run pytest server/tests/test_env_grid.py -x -q` | created in task | ⬜ pending |
| 04-08-T2 | 04-08 | 4 | CTX-04 | T-04-08-03 | OE fallback, never red, bearer only with key, health grid | unit | `uv run pytest -q` | extend | ⬜ pending |
| 04-09-T1 | 04-09 | 4 | HUD-06, CTX-05 | T-04-09-01/03 | Divider, slot-1 red-band, info rows, safe link row | unit | `cd web && npx vitest run src/ui/next-list.test.ts` | extend | ⬜ pending |
| 04-09-T2 | 04-09 | 4 | HUD-06 | T-04-09-02 | rankStrip wired, peek 240px, attributions | unit | `cd web && npx vitest run src/app.test.ts src/ui/next-list.test.ts && npm run build` | extend | ⬜ pending |
| 04-10-T1 | 04-10 | 5 | ENV-02 | T-04-10-02 | Loop-page parse, PLTE/tRNS rewrite with valid CRCs, never red | unit | `uv run pytest server/tests/test_env_radar.py -x -q` | created in task | ⬜ pending |
| 04-10-T2 | 04-10 | 5 | ENV-02 | T-04-10-01/03 | 2-frame cache, stale > 20 min, route 200/404, traversal blocked, immutable header, CSP unchanged | unit | `uv run pytest -q` | extend | ⬜ pending |
| 04-11-T1 | 04-11 | 5 | ENV-02 | T-04-11-01/02 | Same-origin url only, opacity bands, never removeSource | unit | `cd web && npx vitest run src/map/radar.test.ts` | created in task | ⬜ pending |
| 04-11-T2 | 04-11 | 5 | ENV-02, HUD-06 | T-04-11-03 | Map hook, #radarcal, stamp in avoid list, no new tags | unit | `cd web && npx vitest run src/map/radar.test.ts src/map/map.test.ts && npm run build` | extend | ⬜ pending |
| 04-13-T1 | 04-13 | 5 | HUD-08 | T-04-13-02/03 | Persist/defaults, filter-only, red exempt | unit | `cd web && npx vitest run src/toggles.test.ts` | created in task | ⬜ pending |
| 04-13-T2 | 04-13 | 5 | HUD-08 | T-04-13-01/04 | Applied after stripExactLayers; Home never regains layers; SSE keeps merging | unit | `cd web && npx vitest run src/app.test.ts src/toggles.test.ts && npm run build` | extend | ⬜ pending |
| 04-12-T1 | 04-12 | 6 | CTX-05 | T-04-12-01/02 | CT probe prints status/shape only (checkpoint) | lint + manual decision | `uv run ruff check scripts/probe_water.py` | created in task | ⬜ pending |
| 04-12-T2 | 04-12 | 6 | CTX-05 | T-04-12-03/04 | Tolerant parse, fail-soft row, never red | unit | `uv run pytest -q` | created in task | ⬜ pending |
| 04-14-T1 | 04-14 | 6 | HUD-08 | T-04-14-02 | Six switches, aria-checked, onChange | unit | `cd web && npx vitest run src/ui/layers-sheet.test.ts` | created in task | ⬜ pending |
| 04-14-T2 | 04-14 | 6 | HUD-08 | T-04-14-01/03 | Button, sprite, some-off indicator, wiring | unit | `cd web && npx vitest run && npm run build` | extend | ⬜ pending |
| 04-15-T1 | 04-15 | 7 | ENV-01..CTX-05 | T-04-15-01/02/03/04 | verify.sh env checks via gq only | static | `bash -n deploy/verify.sh` + CR and `| grep -q` scans | extend | ⬜ pending |
| 04-15-T2 | 04-15 | 7 | Privacy, Deploy | T-04-15-04/05 | No `| grep -q`; no coords/keys in logs; no upstream in profile path | unit | `uv run pytest server/tests/test_deploy_units.py server/tests/test_nologging.py server/tests/test_profile_readonly.py -x -q` | extend | ⬜ pending |
| 04-16-T1 | 04-16 | 8 | all | T-04-16-01 | Local gates green, explicit push | full suite | `uv run pytest -q && npm --prefix web test -- --run && npm --prefix web run build` | ✅ | ⬜ pending |
| 04-16-T2 | 04-16 | 8 | all | T-04-16-02/04 | Live verify fail 0 | smoke | `bash deploy/verify.sh --remote https://shinigami.tail4c915f.ts.net` | ✅ | ⬜ pending |
| 04-16-T3 | 04-16 | 8 | all | T-04-16-03 | Device UAT incl. radar calibration | manual | `deploy/UAT-DEVICE.md` Gate 5 | ✅ | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

## Wave 0 Requirements

Folded into the first TDD task of each slice (test written before code):

- [ ] Recorded, sanitised fixtures: Open-Meteo forecast (04-01) and air JSON (04-06), VicEmergency conditions incl. synthetic EXTREME and Severe (04-03), nemweb DISPATCHIS/ROOFTOP CSV + listing and OpenElectricity JSON (04-08), radar loop-page snippet and a synthesised indexed PNG (04-10), Melbourne Water fixture from the probe outline (04-12)
- [ ] Test files: `test_env_weather.py`, `test_env_vic_conditions.py`, `test_env_air.py`, `test_env_grid.py`, `test_env_radar.py`, `test_env_water.py`; `web/src/rank.test.ts`, `chips.test.ts`, `toggles.test.ts`, `ui/conditions-sheet.test.ts`, `ui/layers-sheet.test.ts`, `map/radar.test.ts`
- [ ] Radar bounds calibration: RADAR_BOUNDS constant (04-10) + `#radarcal` mode (04-11) + device check (04-16 T3)
- [ ] Melbourne Water API probe from the CT (04-12 T1, D-23)

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Radar overlay lines up with the map | ENV-02 | Needs the real image on the phone | 04-16 T3 step 6: open with `#radarcal`, compare coastline at zoom 8/10/12, report offset |
| Chips, strip and toggles on the phone | HUD-06..08 | Real device, relaunch | 04-16 T3 steps 2, 4, 7: peeked drawer shows 3 ranked rows; toggles survive force-quit |
| Melbourne Water source choice | CTX-05 | Undocumented API reachable only from the CT | 04-12 T1 probe + David's decision |

## Validation Sign-Off

- [x] All tasks have `<automated>` verify or Wave 0 dependencies
- [x] Sampling continuity: no 3 consecutive tasks without automated verify
- [x] Wave 0 covers all MISSING references
- [x] No watch-mode flags
- [x] Feedback latency < 100s
- [x] `nyquist_compliant: true` set in frontmatter

**Approval:** planned 2026-11-20
