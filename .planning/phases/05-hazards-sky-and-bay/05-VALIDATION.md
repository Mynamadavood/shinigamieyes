---
phase: 5
slug: hazards-sky-and-bay
status: draft
nyquist_compliant: false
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
| TBD | TBD | TBD | HAZ-01 | — | Feed parse, 20 km filter, distance/bearing, planned burns never red, polygon covers | unit | `uv run pytest server/tests/test_hazards.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | HAZ-02 | — | Banner pick (Watch and Act / Emergency within 10 km), dismiss + re-show on rise | unit | `cd web && npx vitest run src/hazards.test.ts` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | HAZ-03 | — | ok/empty/stale/unavailable feed states, never 'all clear' | unit | `uv run pytest server/tests/test_hazards.py -k feed` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | SKY-01 | — | adsb parse whitelist, ground filter, cap/order, budget and fallback, live_only gate | unit | `uv run pytest server/tests/test_planes.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | SKY-02 | — | Pass calc vs a recorded element set; elements persisted; no refetch < 6 h | unit | `uv run pytest server/tests/test_satellites.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | SKY-03 | — | Ship message parse, store ageing, no_key/offline states, key never logged | unit | `uv run pytest server/tests/test_ships.py -x` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | D-07/D-13 | — | Saved places get no planes/satellites/ships; Home rules | unit | `uv run pytest -k live_only` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | D-08 | — | hazards and skybay toggle families, red exempt | unit | `cd web && npx vitest run src/toggles.test.ts` | ❌ W0 / extend | ⬜ pending |
| TBD | TBD | TBD | Deploy | — | verify.sh hazards/planes/ships checks with gq; no secrets | unit | `bash deploy/verify.sh --local` | ❌ W0 / extend | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

## Wave 0 Requirements

- [ ] Fixtures: `vic_hazards.json` (live shape + synthetic Watch and Act / Emergency Warning), `adsb_point.json`, `celestrak_iss.json`, `aisstream_position.json`, `aisstream_static.json`
- [ ] `server/tests/test_{hazards,planes,satellites,ships}.py`; web `hazards.test.ts`, banner tests
- [ ] `test_nologging.py` and `test_profile_readonly.py` extensions
- [ ] verify.sh checks (gq only)

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Banner on a real warning | HAZ-02 | No live Watch and Act at build time | When one appears, confirm the banner and save a sample |
| Planes over the phone and a visible pass | SKY-01, SKY-02 | Real sky, real device | Compare a tag with a plane overhead; watch the next ISS pass at the countdown |

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 120s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
