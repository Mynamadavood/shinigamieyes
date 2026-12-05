---
phase: 04-environment-grid-water-and-ranking
reviewed: 2026-12-05
depth: standard
diff_base: 5be82d9
files_reviewed: 71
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
  - web/public/icons.svg
  - web/src/app.test.ts
  - web/src/app.ts
  - web/src/chips.test.ts
  - web/src/chips.ts
  - web/src/format.test.ts
  - web/src/format.ts
  - web/src/map/map.test.ts
  - web/src/map/map.ts
  - web/src/map/radar.test.ts
  - web/src/map/radar.ts
  - web/src/model.test.ts
  - web/src/model.ts
  - web/src/rank.test.ts
  - web/src/rank.ts
  - web/src/styles/app.css
  - web/src/styles/hud.css
  - web/src/styles/location.css
  - web/src/styles/map.css
  - web/src/styles/tokens.css
  - web/src/toggles.test.ts
  - web/src/toggles.ts
  - web/src/ui/chips-row.ts
  - web/src/ui/conditions-sheet.test.ts
  - web/src/ui/conditions-sheet.ts
  - web/src/ui/layers-sheet.test.ts
  - web/src/ui/layers-sheet.ts
  - web/src/ui/location-strip.ts
  - web/src/ui/next-list.test.ts
  - web/src/ui/next-list.ts
  - web/src/ui/readouts.test.ts
  - web/src/ui/readouts.ts
  - web/src/ui/shell.test.ts
  - web/src/ui/shell.ts
findings:
  critical: 1
  warning: 20
  info: 13
  total: 34
status: issues_found
---

# Phase 4: Code Review Report

Merged from two parallel reviews: server and deploy (IDs `-S`: 0 critical / 9 warning / 7 info) and web (IDs `-W`: 1 critical / 11 warning / 6 info).

Both reviews confirm: no coordinates or cell ids leak, toggles never weaken `stripExactLayers`, no upstream call in `/api/profile`, keys are SecretStr, radar route is traversal-safe, CSP/XSS clean.

# Part 1: Server and deploy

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

# Part 2: Web

# Phase 4: Code Review Report (web)

**Reviewed:** 2026-12-05
**Depth:** standard
**Files Reviewed:** 34
**Status:** issues_found

## Narrative Findings (AI reviewer)

## Summary

**Privacy holds.** `applyToggles` only removes layers, and it runs on the held profile after `stripExactLayers`. Every path into `profile` goes through the camera-off gate first: the cached boot path, `refetch`, stream `onLayer`, the places-list re-check and `scheduleSave`. Toggles never touch what gets stored. `rowVisible` and `visibleChips` keep red items visible, and they can only see layers that survived stripping, so a Home or camera-off place never gets cameras or transit back. No finding in this area.

**CSP and XSS also hold.** No `innerHTML` and no inline `style` attributes were added; the only `style.setProperty` calls are in `drawer.ts`, which predates this phase. Upstream strings reach the page through `textContent` or `createTextNode`, and band, district, unit and site values pass through closed allow-lists. The Melbourne Water link is the hard-coded `WATER_URL` constant and opens only when tapped. The radar overlay only accepts URLs starting with `/api/radar/`.

**The main problem is layout.** The 240px peek budget leaves out the footer and the credits line, so slot 3 of the strip is clipped at peek (CR-01-W). The remaining issues are behaviour bugs:
- a rain row flashes the red expiry pulse
- saved toggles are lost when IndexedDB is slow at boot
- the camera readout shows misleading text when Cameras is off
- PTV attribution is missing when red transit rows still show
- the radar uses two different clocks
- two sheets let focus escape their focus trap

## Critical Issues

### CR-01-W: Peeked drawer cannot show the 3-slot strip; slot 3 (and part of slot 2) is clipped

**File:** `web/src/ui/shell.ts:58-61`, `web/src/styles/app.css:102-122`, `web/src/styles/tokens.css:57`
**Issue:** UI-SPEC sizes `--drawer-peek: 240px` as handle 24 + list padding 8 + slot1 72 + 8 + slot2 60 + 8 + slot3 60 = 240. But `.drawer-body` also holds `footer.footer` (`height: var(--lh-body)` = 24px, `flex: none`) and `p.footer-attrib` (18px line + 8px padding = 26px, `flex: none`, visible whenever any credit applies, e.g. weather or grid). `.next-list` is `flex: 1 1 auto; min-height: 0; overflow-y: hidden`, so it shrinks to 240 − 24 − 24 − 26 = 166px. That holds slot 1 (72) and 8 + 60 of slot 2; **slot 3 is fully hidden at peek.** D-09 ("the strip is the top 3 rows visible when peeked") is not met. The 6052609 fix shortened the credits to one line, but they still use space the budget never included. The same thing happens with a band chip in a row's kind line: `.band` is 24px tall inside an 18px line, which makes slots 2 and 3 taller than 60px.
**Fix:** Either move footer and attribution out of the peek area at peek (`.drawer:not(.open) .footer, .drawer:not(.open) .footer-attrib { display: none; }`, shown in full once opened), or raise `--drawer-peek` by the measured footer + credits height (about 50px). Also give `.row-kind .band` `height: var(--lh-label)` (or `line-height` 16px) so band rows keep the 60px row height. Check slot 3 is fully visible on the phone with weather + grid credits present.

## Warnings

### WR-01-W: Rain countdown row vanishes with the red expiry pulse when its forecast time passes

**File:** `web/src/model.ts:143-144`, `web/src/ui/next-list.ts:352-357`
**Issue:** A `weather:rain` item with `kind: rain_start` is not `info_only`. Once `target_ts` passes, `selectVisible` drops it (`expired && !info`), and `NextList.update` then runs `expire()` on it (red flash ×2, dim, collapse). The row stays gone until the next profile refresh (up to the 5-minute client refetch plus server poll latency) sends `rain_end` or `raining`. UI-SPEC line 224 says: "When the target passes, the row rolls to the next state ... by text swap with no expiry pulse". The result is a red flash for a forecast that is only approximate, which goes against "blood red is scarce".
**Fix:** In `selectVisible`, keep an expired `approx` rain row rather than dropping it. Show it as `raining now` (`countdownText` `--` or `now`, `targetMs: null`) until the next frame replaces it. In `NextList.update`, skip `expire()` for `vm.item.detail?.approx === true`, as is already done for `infoOnly`.

### WR-02-W: Saved toggles are discarded when the boot IDB race times out, then overwritten

**File:** `web/src/app.ts:347-353`
**Issue:** `loadToggles()` sits inside the shared 300 ms `withTimeout(Promise.all(...))`. If any of the four IndexedDB reads is slow (common on iOS after a cold start), every family falls back to `DEFAULT_TOGGLES`. The real `toggles:v1` value is never applied later in that session. If David then flips one switch, `saveToggles` writes defaults for the other five families over his saved choices. Families he had switched off come back on for good.
**Fix:** Start `loadToggles()` before the race. When it settles late, apply it unless the user has already changed a toggle:
```ts
const togglesP = loadToggles();
// after boot paint:
void togglesP.then((t) => { if (!userChangedToggles) { toggles = t; strip.setSomeOff(FAMILIES.some((f) => !t[f])); syncMap(); render(); } });
```
and set `userChangedToggles = true` in `applyToggleChange`.

### WR-03-W: Camera readout shows a false reason when the Cameras family is off

**File:** `web/src/app.ts:334`, `web/src/ui/readouts.ts:19-27`
**Issue:** `readouts.update(rows, shown(), now)` passes the toggle-filtered profile. With Cameras off, `cameras_cctv` is missing. At GPS the readout then says "Cameras · not loaded yet" forever; at a camera-enabled saved place it says "Cameras · not shown for saved places". Both are wrong, and the second one looks like the privacy gate fired.
**Fix:** Hide the camera readout when `toggles.cameras === false` (pass the toggles in, or check `familyOf`), or show "Cameras · hidden (layers)".

### WR-04-W: PTV licence credit disappears while red transit rows still show

**File:** `web/src/app.ts:313-323`
**Issue:** `attributionText` checks `shown()?.layers["transit_stops"]`. With Transit off, D-16 keeps red transit rows (LEAVE NOW, service stopped) in the strip, but the PTV licence line is gone, so PTV data appears without its required attribution. The same applies to air: a red air row shown with Conditions off gets no Open-Meteo/CAMS credit.
**Fix:** Work out credits from the rows actually shown: `if (rows.some((r) => r.transit) || L["transit_stops"]) parts.push(PTV_LICENCE)`. Do the same for weather and air via `rows.some((r) => r.item.layer === "air")`.

### WR-05-W: Radar overlay uses two different clocks

**File:** `web/src/map/map.ts:343, 425, 567`
**Issue:** `updateRadar(Date.now())` runs in `onStyleReady` and `setProfile`, while `startTicker(updateRadar)` passes the server-offset `nowMs()`. If the phone clock and server clock differ, `radarState` computes different ages from one call to the next. The stamp text, the opacity band (0.5/0.3 at 600 s) and stale hiding (1200 s) can then flip between ticks and profile frames.
**Fix:** Import `nowMs` from `../clock` and use it in both places: `updateRadar(nowMs())`.

### WR-06-W: One throw in the radar update stops the radar ticker for good

**File:** `web/src/map/radar.ts:79-104`, `web/src/ticker.ts:7-11`
**Issue:** `startTicker` calls `onTick` and then `schedule()`, with no try/finally. If `RadarOverlay.update` throws, the ticker stops for the rest of the page's life without any sign. Two ways it can throw:
- `addLayer(..., "buildings-3d")` when that layer is missing
- `getSource("radar")` returning undefined after a style reload, because `created` stays true, so `.updateImage` runs on undefined

After that, stale hiding and opacity bands never update.
**Fix:** In `startTicker`, wrap the callback: `try { onTick(nowMs()); } finally { schedule(); }`. In `RadarOverlay.update`, guard `const src = this.map.getSource("radar"); if (!src) { this.created = false; }` before using it.

### WR-07-W: Layers and Conditions sheets let focus escape on Shift+Tab

**File:** `web/src/ui/layers-sheet.ts:202-213`, `web/src/ui/conditions-sheet.ts:308-316`
**Issue:**
- **Layers sheet:** the selector `"button, [tabindex]"` picks up the title (`tabindex=-1`) as `first`. Shift+Tab from the first switch is therefore not trapped, and focus moves into the app behind the `aria-modal` dialog.
- **Conditions sheet:** Shift+Tab from Close is not handled, so it also leaves the dialog, because the title is not in the tab order.
**Fix:** Layers sheet: use `this.sheet.querySelectorAll('button:not([disabled])')` as the focus list. Conditions sheet: also handle `e.shiftKey && cur === this.closeBtn` → `preventDefault()` (Close is the only focusable element, so it keeps focus).

### WR-08-W: Conditions sheet rain text freezes while its countdown ticks; expired targets read 00:00

**File:** `web/src/ui/conditions-sheet.ts:84-88, 141-145, 117-123`
**Issue:**
- **Rain text:** `line2` ("rain in ~30 min") is built once in `render()`. Only the `.dis-countdown` span ticks, so after a few minutes the row shows two different times. The row is also not removed when its target passes while the sheet is open.
- **UV row:** it takes `uv_window.items.find(target_ts !== null)` without checking the target is still ahead, so an expired window shows `00:00`.
- **Fire/asthma tomorrow:** `day_end_ts` has the same problem as the UV row.
**Fix:** Drop the duplicate time from line2 (`rain starts` / `rain ends`) and leave the ticking span to show `~N min`. In `tick()`, re-render if any countdown target has passed. Choose `items.find((i) => i.target_ts !== null && i.target_ts * 1000 > now)`.

### WR-09-W: `AppHandle.setToggles` leaves the "some hidden" indicator and an open sheet stale

**File:** `web/src/app.ts:220, 225-228`
**Issue:** Only the sheet's `onChange` calls `strip.setSomeOff`. The public `setToggles` (the AppHandle API) goes straight to `applyToggleChange`, so the layers button's dot and aria-label ("Layers, some hidden", T-04-14-01) can show the wrong state. An open `LayersSheet` also keeps its own stale copy.
**Fix:** Move `strip.setSomeOff(FAMILIES.some((f) => !t[f]))` into `applyToggleChange`.

### WR-10-W: Radar stamp position ignores drawer height and can sit under the expanded map attribution

**File:** `web/src/styles/map.css:111-126`, `web/src/ui/drawer.ts:99`
**Issue:**
- **Wrong anchor:** `--drawer-h` is set on the `.drawer` element only. `.radar-stamp` sits inside `.map-controls`, which is not a descendant, so `var(--drawer-h, …)` always falls back to the peek value. While dragging (not `.open`), the stamp stays at the peek line and the rising drawer covers it or it floats above it.
- **Overlap:** the compact MapLibre attribution, now longer with the BOM radar credit, expands and wraps near the bottom edge at peek + 10px. That can cover the stamp's 16–40px band on a 390px-wide phone.
**Fix:** Set `--drawer-h` on `document.documentElement` (or on the shared `.app` root) so every fixed element can read it. Hide the stamp with `body:has(.drawer.open, .drawer.dragging)`. Either move the stamp above the attribution (`+ 40px`) or add `.maplibregl-ctrl-attrib.maplibregl-compact-show` to the stamp-avoid rule. Check on the phone with the attribution expanded.

### WR-11-W: The 5-minute refetch interval is never cleared and doubles up with resume fetches

**File:** `web/src/app.ts:489-498`
**Issue:** The `setInterval` handle is discarded. Each `boot()` (tests call it repeatedly) leaks an interval that keeps calling `refetch` on old closures. In production, foregrounding fires `visibilitychange` and `pageshow` together, and the interval can land on top of them, so the `inflight`/`queued` logic runs a second full fetch right after the first. The interval also does not restart after a refetch triggered by a resume, so fetches can land seconds apart.
**Fix:** Keep one timer. Reset it in `refetch`'s `finally` with `clearTimeout(t); t = setTimeout(tick, REFETCH_MS)`. Skip a resume refetch if the last success was under 30 s ago. Return a `destroy()` from `boot` (or expose it for tests) that clears the timer and listeners.

## Info

### IN-01-W: `isRed` does not exclude info-only rows

**File:** `web/src/rank.ts:6-8`
**Issue:** D-08 says grid and water are never red. This holds today only because the server sends `severity: 0`. A future grid price-spike severity would make the row red and put it in slot 1.
**Fix:** `if (row.infoOnly) return false;` at the top of `isRed`.

### IN-02-W: An asthma warning and a Severe forecast give two red drawer rows

**File:** `web/src/model.ts:145` (group key)
**Issue:** `chipsFor` merges them into one chip, but `selectVisible` keys rows by `layer|group` (`asthma` and `asthma_warning`), so the drawer shows the same hazard twice.
**Fix:** Hide `vic:asthma` when `vic:asthma_warning` is present.

### IN-03-W: The radar update writes to the DOM every second

**File:** `web/src/map/radar.ts:76-77`
**Issue:** `stampEl.textContent` and `hidden` are set on every tick even when nothing changed, and `stampRect()` forces layout from the pointer-avoid callback. This costs battery on iPhone.
**Fix:** Write only when the value changes, as the rest of the code does.

### IN-04-W: Accessibility details in the list

**File:** `web/src/ui/next-list.ts:55-59, 162`
**Issue:** The water link row is an `<a>` with no `role="listitem"` inside the `role="list"` host. Band rows read as "Fire danger · Central, EXTREME, 8h 12m" with no "ends in", and the label only refreshes once a minute, even when the band changes.
**Fix:** Wrap the link row in a list item. Say "ends in". Include band and severity in `labelKey`.

### IN-05-W: The `#radarcal` debug hook ships in production

**File:** `web/src/map/map.ts:334`
**Issue:** Opening the app with `#radarcal` in the URL swaps in a calibration overlay. The risk is low, but this is debug code in the production bundle.
**Fix:** Gate it on `import.meta.env.DEV`.

### IN-06-W: Water capacity is hard-coded

**File:** `web/src/model.ts:38`
**Issue:** `WATER_TOTAL_GL = "1,812"` will go stale silently if Melbourne Water's total capacity changes.
**Fix:** Have the server send the capacity in `detail`.

---

_Reviewed: 2026-12-05_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
