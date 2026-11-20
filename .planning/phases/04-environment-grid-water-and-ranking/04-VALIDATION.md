---
phase: 4
slug: environment-grid-water-and-ranking
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-11-20
---

# Phase 4 — Validation Strategy

> Source: `04-RESEARCH.md` section "Validation Architecture".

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
| TBD | TBD | TBD | ENV-01 | — | Rain start/end rows, approx wording, dry day shows none | unit | `uv run pytest server/tests/test_env_weather.py -x`; `cd web && npx vitest run src/model.test.ts` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | ENV-02 | — | Radar frame discovery, cache, stale, same-origin route | unit | `uv run pytest server/tests/test_env_radar.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | ENV-03 | — | EPA bands, worst pollutant, severity, model label | unit | `uv run pytest server/tests/test_env_air.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | ENV-05/06 | — | Fire danger and asthma per district, Severe = red | unit | `uv run pytest server/tests/test_env_vic_conditions.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | CTX-04 | — | NEM UTC+10, price/demand, rooftop, OE mix, fallback, never red | unit | `uv run pytest server/tests/test_env_grid.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | CTX-05 | — | Tolerant parse, fail-soft row | unit | `uv run pytest server/tests/test_env_water.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | HUD-06 | — | Ranking tiers, transit cap 2, red slot 1, grid not urgent | unit | `cd web && npx vitest run src/rank.test.ts src/model.test.ts src/ui/readouts.test.ts` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | HUD-07 | — | Chips from severity, red only top bands, calm day no chips | unit | `cd web && npx vitest run src/chips.test.ts`; `uv run pytest server/tests/test_arpansa.py` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | HUD-08 | — | Toggles persist, apply after stripExactLayers, red exempt, Home never regains layers | unit | `cd web && npx vitest run src/toggles.test.ts src/app.test.ts` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | Privacy | — | No coordinates or cell ids in new items or logs | unit | `uv run pytest server/tests/test_nologging.py server/tests/test_profile_readonly.py` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | Deploy | — | Health and verify.sh checks (gq helper only) | unit | `bash deploy/verify.sh --local` | ❌ W0 / extend | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

## Wave 0 Requirements

- [ ] Recorded, sanitised fixtures: Open-Meteo forecast and air JSON, VicEmergency conditions (incl. synthetic EXTREME and Severe), nemweb DISPATCHIS and ROOFTOP CSV, OpenElectricity JSON, radar loop-page snippet and a tiny indexed PNG, Melbourne Water stand-in
- [ ] Test files named above; `web/src/rank.test.ts`, `chips.test.ts`, `toggles.test.ts`
- [ ] Radar bounds calibration task (IDR023 topography overlay)
- [ ] Melbourne Water API probe from the CT (D-23)

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Radar overlay lines up with the map | ENV-02 | Needs the real image on the phone | Compare radar coastline/range ring to the map at a few zooms |
| Chips, strip and toggles on the phone | HUD-06..08 | Real device, relaunch | Toggle families, force-quit, reopen; peeked drawer shows 3-4 ranked rows |

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 100s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
