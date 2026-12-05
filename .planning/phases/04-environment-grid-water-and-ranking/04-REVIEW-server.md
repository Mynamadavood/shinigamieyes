---
phase: 04-environment-grid-water-and-ranking
reviewed: 2026-12-05T00:00:00Z
depth: standard
scope: server + deploy (diff 5be82d9..HEAD)
files_reviewed: 37
files_reviewed_list:
  - .env.example
  - .github/workflows/ci.yml
  - deploy/verify.sh
  - scripts/probe_water.py
  - server/shinigami/api/health.py
  - server/shinigami/api/radar.py
  - server/shinigami/assemble.py
  - server/shinigami/main.py
  - server/shinigami/providers/air.py
  - server/shinigami/providers/arpansa.py
  - server/shinigami/providers/grid.py
  - server/shinigami/providers/radar.py
  - server/shinigami/providers/vic_conditions.py
  - server/shinigami/providers/water.py
  - server/shinigami/providers/weather.py
  - server/shinigami/settings.py
  - server/tests/fixtures/bom_idr023_loop.html
  - server/tests/fixtures/epa_air_guess.json
  - server/tests/fixtures/melbourne_water.json
  - server/tests/fixtures/nemweb_dispatchis.csv
  - server/tests/fixtures/nemweb_listing.html
  - server/tests/fixtures/nemweb_rooftop.csv
  - server/tests/fixtures/oe_power_vic.json
  - server/tests/fixtures/open_meteo_air.json
  - server/tests/fixtures/open_meteo_forecast.json
  - server/tests/fixtures/vicemergency_events.json
  - server/tests/test_arpansa.py
  - server/tests/test_deploy_units.py
  - server/tests/test_env_air.py
  - server/tests/test_env_grid.py
  - server/tests/test_env_radar.py
  - server/tests/test_env_vic_conditions.py
  - server/tests/test_env_water.py
  - server/tests/test_env_weather.py
  - server/tests/test_health.py
  - server/tests/test_nologging.py
  - server/tests/test_profile_readonly.py
findings:
  critical: 0
  warning: 9
  info: 7
  total: 16
status: issues_found
---

# Phase 4: Code Review Report (server and deploy)

**Reviewed:** 2026-12-05
**Depth:** standard
**Files Reviewed:** 37
**Status:** issues_found

## Summary

I reviewed the Phase 4 server and deploy changes in HEAD: the weather, air, VicEmergency conditions, grid, radar and water providers, the radar route, health, the `assemble.py` refetch change, settings, `verify.sh` and the tests.

**No blockers.** Privacy holds:
- Items, logs and health carry no coordinates or cell ids.
- Pins get cell-centre values, and the Home gate is unchanged.
- The radar route only does an exact in-memory key lookup on a regex-validated name, so no path is built from the request.
- Keys are `SecretStr` and only show in health as `oe_key: bool`.
- `/api/profile` makes no upstream calls (the test asserts this).
- Every upstream URL is a constant. The nemweb and BOM file names are regex-validated before they are joined to a URL.
- The shared httpx client does not follow redirects, so a 3xx response raises and the OE/EPA keys never leave their host.
- The nemweb zip parsing is bounded: 1 MB compressed, one CSV member, and the declared size is capped at 5 MB. Python's `ZipExtFile` cuts the output at the declared size.

The main problems are correctness ones:
- The rain countdown is one 15-minute step late.
- The water retry can throw away today's good value.
- The grid health age measures the last poll, not the age of the data.
- The key names in `.env.example` don't match the settings aliases.
- Some size caps are only checked after the whole body has downloaded.
- On-demand layers refresh only once they go stale, and the new `failed` refetch path has no cooldown.

## Narrative Findings (AI reviewer)

## Warnings

### WR-S1: Rain countdown is off by one 15-minute step

**File:** `server/shinigami/providers/weather.py:34-43`
**Issue:** Open-Meteo `minutely_15.precipitation` is the sum over the *preceding* 15 minutes (04-RESEARCH line 188 notes this). `rain_item` treats step `t` as covering `[t, t+15min)`. As a result:
- "Raining now" is judged on the next slot instead of the current one.
- `rain_start` and `rain_end` targets are 15 minutes late. Rain shown as starting at 10:15 actually falls during 10:00-10:15.
**Fix:** Shift the steps to their interval start before using them:
```python
steps = [(t - STEP_S, mm) for t, mm in steps]  # value at t covers (t-15min, t]
```
Do this in `query()` or at the top of `rain_item`, and update `test_env_weather.py` to match.

### WR-S2: Water retry can discard today's valid reading or fail the whole refresh

**File:** `server/shinigami/providers/water.py:76-86`
**Issue:** Two problems:
- Suppose today parses to a value but `todaysDataAvailable is False`. The loop moves on to yesterday and overwrites `found`. If yesterday parses to `None`, the good value from today is dropped and an `unavailable` row is stored.
- If the yesterday request raises (HTTP error or oversize), the whole refresh fails and `state="error"`, even though today's data was usable.
**Fix:** Keep the first usable value and only treat yesterday as an upgrade:
```python
best = None
for i, day in enumerate((today, today - timedelta(days=1))):
    try:
        data = await _fetch(ctx.http, day.isoformat())
    except (httpx.HTTPError, ValueError):
        if i == 0 or best is None: ...  # re-raise only when nothing usable
        break
    got = parse_water(data)
    best = got or best
    if got is not None and data.get("todaysDataAvailable") is not False:
        break
```

### WR-S3: Grid health `age_s` measures the last successful poll, not data age

**File:** `server/shinigami/providers/grid.py:194-195, 265`; `server/shinigami/api/health.py:30`; `deploy/verify.sh:189-192`
**Issue:**
- `refresh()` succeeds even when the newest DispatchIS file name has not changed (`zbytes is None`), and it then sets `last_ts = now`. If AEMO publishing stalls for hours, health keeps reporting a small `age_s` and `verify.sh grid_fresh` passes, while the layer itself goes `stale`.
- Radar does this correctly: its `last_ts` is the frame time.
- `grid_fresh` also SKIPs whenever `age_s` is null, so a grid that has never worked since a restart is never caught.
**Fix:** Report data age instead: `self.last_ts = d["end_ts"]`, or add a `data_age_s` from `end_ts`. Make `verify.sh` fail when `age_s` is null and the service has been up for more than about 5 minutes.

### WR-S4: `.env.example` lists key names the settings do not read

**File:** `.env.example:17-18, 21-23`; `server/shinigami/settings.py:30-40`
**Issue:**
- The old placeholders `# EPA_KEY=` and `# OPENELECTRICITY_KEY=` are still in the file, next to the new `EPA_API_KEY` and `OPENELECTRICITY_API_KEY`.
- The settings only accept `EPA_API_KEY`/`SHINIGAMI_EPA_API_KEY` and `OPENELECTRICITY_API_KEY`/`SHINIGAMI_OPENELECTRICITY_API_KEY`.
- If David fills in the first name he sees, the key is silently ignored: health keeps showing `no_key` and `oe_key: false` with no error.
**Fix:** Delete lines 17-18, or add the old names to the `AliasChoices` as well. Also update `.planning/API-KEYS.md` if it uses the old names.

### WR-S5: Raising-query refetch has no cooldown and can loop on rows that never become readable

**File:** `server/shinigami/assemble.py:39-66`; `server/shinigami/runtime.py:249-260`
**Issue:**
- `failed=True` now calls `request_cell` on every `/api/profile` and every `/api/stream` open.
- The only guard is single-flight while a fetch is running. There is no negative cache.
- If `query()` raises even on freshly written data, every request causes a successful upstream fetch and the row stays broken. Examples: a payload `KeyError`, a `SEVERITY[...]` miss, or `ZeroDivisionError` in grid's solar share.
- The same happens while the upstream is down (Open-Meteo, VicEmergency, or EPA once keyed with its 5 req/s limit).
- The existing `stale` path has the same gap, but the new branch makes it reachable by code bugs, not just by upstream outages.
**Fix:** Keep a per-`(provider_id, cell.id)` "last attempt" timestamp in `Runtime._spawn` and skip a new spawn within `min(meta.ttl_s, 300)` s of the last one. That one change covers both the failed and the stale paths.

### WR-S6: On-demand layers refresh only once stale, so `ttl_s` is ignored and fire/asthma items vanish after midnight

**File:** `server/shinigami/assemble.py:55-59`; `providers/weather.py:48`, `providers/air.py:267`, `providers/vic_conditions.py:237-243, 307`
**Issue:** `ttl_s` is only read by `runtime._poll_loop`, so on-demand providers refetch only after `stale_after_s`:
- weather: 30 min instead of 10
- air: 2 h instead of 1
- vic_conditions: 30 min instead of 10

Because of this, the layer is always shown `stale` before it gets refreshed. In vic_conditions, the stored `today` entry is fixed at fetch time and `query` drops items once `day_end <= now`. So for up to 30 minutes after Melbourne midnight, the fire-danger and asthma rows disappear while the layer still reports `fresh`. An issued asthma warning can also be up to 30 minutes late.
**Fix:** In `assemble`, also request a refetch when `layer.as_of` is older than `p.meta.ttl_s`, with the cooldown from WR-S5. In vic_conditions, mark the layer stale or request a refetch once `day_end <= now`. Alternatively, store every forecast entry and pick the current day in `query`.

### WR-S7: Size caps are checked only after the full body has downloaded

**File:** `providers/radar.py:459-470, 485-488`; `providers/vic_conditions.py:254-257`; `providers/grid.py:211-213`; `providers/weather.py:64`; `providers/air.py:228, 249`
**Issue:**
- Grid's `_get_capped` and water's `_fetch` stream the body and stop at the cap.
- Radar (loop page, frames, cal), VicEmergency, OpenElectricity, Open-Meteo and EPA use `http.get`. These read the whole body into memory first, and the cap is then a post-hoc check (or there is no cap at all).
- A misbehaving or hijacked upstream can make the process buffer an unbounded body. The 10 s timeout is per read, not total.
- There are two copies of the streaming helper (`grid._get_capped`, `water._fetch`).
**Fix:** Move `_get_capped` into one shared place, for example `providers/base.py` or a small `net.py`, and use it everywhere. Suggested caps: radar frame `MAX_FRAME`, loop page `MAX_PAGE`, VicEmergency `MAX_BYTES`, OE `MEMBER_CAP`, Open-Meteo/EPA about 1 MB. Use `json.loads(buf)` instead of building a fake `httpx.Response` (water.py:51).

### WR-S8: "Best-effort" rooftop failures can still fail the whole grid refresh

**File:** `server/shinigami/providers/grid.py:35, 233-239, 60-78`
**Issue:** `contextlib.suppress(*BAD_UPSTREAM)` does not cover several errors that `_rows` can raise on a bad rooftop zip:
- `csv.Error` (a field over the 128 KB limit)
- `RuntimeError` (encrypted member)
- `NotImplementedError` (unsupported compression)
- `zlib.error` and `EOFError`

Any of these aborts the price refresh, which is the part that matters most. The 15-minute throttle limits how often it happens, but it still breaks the "keep the last value" promise. `parse_dispatchis` has the same gap, but there the failure is legitimate.
**Fix:** Add `csv.Error, RuntimeError, NotImplementedError, zlib.error, EOFError` to `BAD_UPSTREAM`, or catch `Exception` in the rooftop block only and log the class name.

### WR-S9: Grid `fetched_at`/`as_of`/`rev` are set up to 5 minutes in the future

**File:** `server/shinigami/providers/grid.py:264, 280-345`
**Issue:**
- `put_layer(..., d["end_ts"])` stores SETTLEMENTDATE, the interval *end*, as the fetch time. Per RESEARCH line 225, that is up to 5 minutes ahead at publication.
- As a result, `as_of`, `rev` and each item's `fetched_at` are in the future. The phone's `age()` and `freshness.ts` compute negative ages ("updated in -3 min" or similar), and the stale threshold fires 5 minutes late.
- The countdown target (`target_ts=end_ts`) is correct. Only the freshness fields are wrong.
**Fix:** Store `ctx.clock()` as the fetched time and keep `end_ts` in the payload. If staleness should follow data age, compute status from `p["end_ts"]` (for example `now - p["end_ts"] > STALE_AFTER_S`).

## Info

### IN-S1: Edge cases in radar PNG parsing raise errors other than `ValueError`

**File:** `server/shinigami/providers/radar.py:416`
An `IHDR` chunk shorter than 10 bytes raises `struct.error` instead of `ValueError`. The runtime still catches it, but the parser's contract is inconsistent. Fix: check `if n < 13: raise ValueError`. Also, `_refresh_cal` uses `time.time()` instead of `ctx.clock()` (lines 481-483), unlike the rest of the provider, which makes it hard to test.

### IN-S2: `solar share` can divide by zero, and is understated before the first rooftop read

**File:** `server/shinigami/providers/grid.py:322-335`
- `demand + roof == 0` raises `ZeroDivisionError` and the layer shows `error`.
- While `rooftop_mw` is `None` (the first 15 minutes, or a failed rooftop fetch), the share leaves out rooftop and shows something like 5% at midday.

Fix: guard for a denominator of 0 or less, and omit the solar row (or mark it partial) when rooftop is unknown.

### IN-S3: OE fueltechs that are loads count as generation

**File:** `server/shinigami/providers/grid.py:49-57`
Only `battery_charging` is excluded. `pumps` (pumped-hydro load) and any `exports` fueltech would fall through to `"other"` and inflate the mix. Fix: add these to the excluded set when the real OE response is recorded.

### IN-S4: EPA path picks the first site and mixes category with the computed pollutant

**File:** `server/shinigami/providers/air.py:252-261, 286-287`
This is a known shortcut, but note:
- `sites[0]` ignores the cell.
- `rd.category` overrides the band while `worst`/`value` still come from the computed pollutant, so the display can say "PM2.5 8 · POOR".
- `round(value)` can show 12 while the band is FAIR at 12.5 (banker's rounding).

Fix when the key arrives: pick the nearest site, and derive band and value from the same source.

### IN-S5: Unused Open-Meteo parameters

**File:** `server/shinigami/providers/weather.py:55-56`
`current.precipitation` and `wind_speed_10m` are requested but never read. Drop them.

### IN-S6: Water `state` reads "ok" before any fetch, and the GL unit is only assumed

**File:** `server/shinigami/providers/water.py:38-39, 67`; `deploy/verify.sh:194-200`
- Right after a restart, health reports `state: ok` and `verify.sh water_state` PASSes before any data exists. Fix: start as `"pending"`.
- `volume_gl` assumes GL without checking. Fix: reject the reading when `totalCapacity` is not between about 1000 and 3000, so an ML payload doesn't show as 1,420,600 GL.

### IN-S7: Weak checks in the tests and verify.sh

**File:** `server/tests/test_nologging.py:76-80`; `deploy/verify.sh:184-186`
- `test_env_providers_never_log_or_leak` mocks every upstream with `{}`, so every provider fails early and the success and logging paths are never exercised for leaks.
- `env_no_secrets` greps for the env var *names* and `Bearer `, not for key values.

Fix: add per-provider fixture routes in the test. For verify.sh, the name grep is acceptable as a smoke test, but note what it does not cover.

---

_Reviewed: 2026-12-05_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
