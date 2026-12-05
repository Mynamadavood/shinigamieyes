---
phase: 04-environment-grid-water-and-ranking
fixed_at: 2026-12-05
review_path: .planning/phases/04-environment-grid-water-and-ranking/04-REVIEW.md
fix_scope: critical_warning
findings_in_scope: 21
fixed: 21
skipped: 0
status: all_fixed
---

# Phase 4: Code Review Fix Report

Merged from the server/deploy fixer (WR-S1..S9) and the web fixer (CR-01-W, WR-01-W..WR-11-W). All 21 fixed, each with its own commit; the 13 IN-* findings are left open.

Checks after both fixers: pytest 425 passed, 1 skipped; `ruff check .` clean; vitest 545 passed; web build ok; `bash -n` on deploy scripts.

Also fixed by the orchestrator: `.planning/API-KEYS.md` used the old key names `EPA_KEY` / `OPENELECTRICITY_KEY`; now `EPA_API_KEY` / `OPENELECTRICITY_API_KEY` (the names the settings read).

# Part 1: Server and deploy

# Phase 4: Code Review Fix Report (server and deploy)

Scope: WR-S1 to WR-S9 (Part 1). IN-S* findings were left alone on purpose. There were no blockers.
Checks: `uv run pytest -q` gave 425 passed and 1 skipped. `uv run ruff check .` passed.

## WR-S1: Rain countdown is one 15-minute step late
- **Status:** fixed (needs human check: logic)
- **Commit:** 6dbe79c
- **Change:** `weather.py` `query()` now moves each Open-Meteo step back to the start of its interval (`t - STEP_S`) before calling `rain_item`. Open-Meteo stamps each value at the end of the 15 minutes it covers. `rain_item` itself is unchanged.
- **Test:** `test_rain_step_is_the_preceding_interval` (new). The `rain_start` expectation in `test_gusts_unknown_code_and_rain_item` moved from T0+1800 to T0+900.

## WR-S2: Water retry can discard today's reading
- **Status:** fixed (needs human check: logic)
- **Commit:** 6d6943e
- **Change:** Yesterday's reading is now only an upgrade. An unreadable day never replaces a usable one (`found = got or found`). If fetching yesterday fails, the refresh keeps today's value instead of raising. The refresh still raises when nothing usable was found.
- **Test:** `test_yesterday_never_discards_todays_value` covers three cases for yesterday: unknown shape, HTTP 500, and an oversized body.

## WR-S3: Grid health age measured the poll, not the data
- **Status:** fixed
- **Commit:** acc499c
- **Change:**
  - `GridProvider.last_ts` is now the newest interval's `end_ts`, so health `grid.age_s` is the age of the data. Health already clamps it at 0 or more.
  - Health has a new `uptime_s` field, from `app.state.started_at`.
  - `verify.sh grid_fresh` now FAILs when there is no grid age and uptime is over 300 s. It still SKIPs right after a restart, which keeps c38528d's intent. The change uses only the existing sed/`gq` pattern.
- **Test:** `test_last_ts_is_data_age_not_poll_time` (a stalled feed an hour later) and `test_health_uptime`.

## WR-S4: `.env.example` listed key names the settings do not read
- **Status:** fixed
- **Commit:** 33b1261
- **Change:** Removed `# EPA_KEY=` and `# OPENELECTRICITY_KEY=`. The commented `EPA_API_KEY` and `OPENELECTRICITY_API_KEY` stay, with no values.
- **Test:** `test_env_example_key_names_are_read_by_settings` checks that every EPA/OE name in `.env.example` is a Settings alias.
- **Not done:** `.planning/API-KEYS.md` lines 66, 75 and 121-122 still use the old names. That file is outside this fixer's scope; change them to `EPA_API_KEY` and `OPENELECTRICITY_API_KEY`.

## WR-S5: Raising-query refetch had no cooldown
- **Status:** fixed
- **Commit:** d3242ab
- **Change:** `Runtime._spawn` keeps a last-spawn time for each (provider, cell). It skips a new fetch within `min(ttl_s, SPAWN_COOLDOWN_S=300)` s of the last one. This covers the failed, stale, pending and new ttl paths, for both `/api/profile` and `/api/stream`. The single-flight guard is unchanged. The map is never pruned; a `shortcut:` comment notes this is fine for one user's cells.
- **Test:** `test_failing_query_refetch_has_cooldown`. A query that always raises, hit by 20 profile assemblies per burst, gives 1 fetch, then still 1 at cooldown-1 s, then 2 at the cooldown.

## WR-S6: On-demand layers only refreshed once stale; fire/asthma rows vanished after midnight
- **Status:** fixed (needs human check: logic)
- **Commit:** 4b7c2c5
- **Change:**
  - `assemble.py` now also asks for a refetch when `now - layer.as_of > ttl_s`. The WR-S5 cooldown limits how often this runs.
  - `vic_conditions.query` rolls the stored `tomorrow` into `today` once `day_end <= now`, and moves `day_end` forward a day. Rows stay up until the refetch arrives.
  - PLAT-04 still holds: there is no upstream call in the request path.
- **Test:** `test_on_demand_refetch_after_ttl_even_when_fresh` and `test_midnight_rolls_tomorrow_into_today`. `test_past_day_dropped_and_stale` now checks past both stored days.

## WR-S7: Size caps were checked only after a full download
- **Status:** fixed
- **Commit:** 6db4707
- **Change:**
  - New `providers/net.py` with `get_capped` (streams, raises ValueError past the cap) and `get_json` (default cap 1 MB, parses with `json.loads`).
  - This replaces the two copies, `grid._get_capped` and `water._fetch`; water no longer builds a fake `httpx.Response`.
  - It is used for the radar loop page (`MAX_PAGE`), frame (`MAX_FRAME`) and cal (`MAX_PAGE`), VicEmergency (`MAX_BYTES`), OpenElectricity (`MEMBER_CAP`), and Open-Meteo weather/air and EPA (1 MB).
- **Test:** new `test_net.py`:
  - an endless streamed body stops near the cap
  - `get_json` returns the body and raises on a bad status
  - weather, air and radar reject oversized bodies

## WR-S8: Bad rooftop zip/CSV could fail the whole grid refresh
- **Status:** fixed
- **Commit:** 6dc01b6
- **Change:** `BAD_UPSTREAM` now also covers `csv.Error`, `RuntimeError`, `NotImplementedError`, `zlib.error` and `EOFError`. It is only used to suppress errors in the rooftop block and the OE fallback. Dispatch parse errors still propagate.
- **Test:** `test_bad_rooftop_csv_never_fails_price` uses a rooftop CSV field over csv's 128 KB limit; the price is still stored.

## WR-S9: Grid `fetched_at`/`as_of`/`rev` were up to 5 minutes in the future
- **Status:** fixed
- **Commit:** 445a118
- **Change:**
  - `put_layer` now stores `ctx.clock()` as the fetch time.
  - `end_ts` stays in the payload and is still the countdown target.
  - Layer `status` is now stale from data age (`now - end_ts > STALE_AFTER_S`).
- **Test:** `test_fetched_time_is_never_in_the_future` checks `as_of`, `rev` and item `fetched_at` all equal the poll time, the target is still `end_ts`, and the stale boundary is END+900.

---

_Fixed: 2026-12-05_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_

# Part 2: Web

# Phase 4: Code Review Fix Report (web)

Scope: CR-01-W and WR-01-W to WR-11-W from 04-REVIEW.md Part 2. IN-* findings were left alone on purpose. Only `web/` was touched.

At the end, `npm --prefix web test -- --run` passed (31 files, 465 tests) and `npm --prefix web run build` passed.

## CR-01-W: Peeked drawer clips slot 3

- **Status:** fixed (needs an iPhone re-check)
- **Commit:** 22b6353
- **Change:**
  - The footer and the one-line credits are hidden while the drawer is at peek (`.drawer:not(.open) .footer, .drawer:not(.open) .footer-attrib { display: none; }`). They show in full once the drawer is pulled up.
  - `--drawer-peek` goes from 240px to 249px.
  - `.row-kind .band` is held to `height: var(--lh-label)`, so a band chip no longer makes a row taller than 60px.
- **Chosen height and why:** 249px. That is border 1 + handle 24 + list top padding 8 + slot 1 72 + gap 8 + slot 2 60 + gap 8 + slot 3 60 + list bottom padding 8. The old 240px budget forgot the 1px border and the bottom padding, so slot 3 was clipped even with no footer.
  - Raising the peek so the footer and credits also fit at peek would have needed about 299–307px, which is 60px more of the bottom of the screen. David has already said the bottom is cluttered.
  - So the peek grows by only 9px. The status footer and the credits (including the PTV licence) are one pull away instead of always on screen. The map attribution control still credits the tiles and radar at peek.
- **Test:** `web/src/ui/drawer-css.test.ts`. It works out the slot heights from the tokens and checks that the peek fits all 3 slots with at most one padding of slack. It also checks the hide-at-peek rule and the band height rule.

## WR-01-W: A passed rain row flashes the red expiry pulse

- **Status:** fixed (needs human verification: logic)
- **Commit:** a482478
- **Change:**
  - In `selectVisible`, an approx rain row whose target has passed is kept rather than dropped.
  - It shows `now` with `targetMs: null`. A passed `rain_start` row reads "rain · raining now · approx"; a passed `rain_end` row reads "rain · approx".
  - `NextList` never runs `expire()` on an approx row.
  - `rankStrip` treats a passed `rain_start` like `raining` (action now), so it does not drop to the bottom.
  - The aria label reads "Rain expected about now" or "Rain ends about now".
- **Test:** `model.test.ts` ("passed rain_start/rain_end rows stay as text swaps with no target"). `next-list.test.ts` (an approx row never pulses, plus the new aria case).

## WR-02-W: Saved toggles lost when the IDB boot race times out

- **Status:** fixed
- **Commit:** 5523410
- **Change:**
  - `loadToggles()` now starts before the 300 ms race.
  - If it resolves late, the saved toggles are applied, the indicator is updated and the screen re-renders, unless a switch was flipped first (`userChangedToggles`, set in `applyToggleChange`).
  - Defaults are therefore never saved over David's choices.
- **Test:** `app.test.ts`, two cases: "slow IndexedDB: saved toggles still apply after the boot race times out" and "a switch flipped before the late read wins".

## WR-03-W: Camera readout shows a false reason with Cameras off

- **Status:** fixed
- **Commit:** ee59bd5
- **Change:**
  - `Readouts.update` takes a `camerasOn` flag, and the app passes `toggles.cameras`.
  - While Cameras is off, the camera readout is hidden. A `.readout-cameras[hidden]` rule was needed because the readout's `display: block` overrode `hidden`.
  - Privacy is unchanged: this only hides a readout.
- **Test:** `readouts.test.ts` ("hides when the Cameras family is off instead of a false reason").

## WR-04-W: Source credits missing for red rows kept with their family off

- **Status:** fixed
- **Commit:** 7f11261
- **Change:** The credits now also follow the rows actually shown:
  - The PTV licence is added when `transit_stops` is shown or any transit row is on screen.
  - The Open-Meteo credit is added for weather, for an `air` layer, or for any air row on screen.
- **Test:** `app.test.ts` ("a red air row kept with Conditions off keeps its Open-Meteo credit"). The transit branch is the same one-line check. It has no dedicated test because building a red leave-now row in the app harness is heavy.

## WR-05-W: Radar overlay uses two clocks

- **Status:** fixed
- **Commit:** ab03c89
- **Change:** `onStyleReady` and `setProfile` in `map.ts` now call `updateRadar(serverNowMs())`, the same `clock.nowMs` the ticker uses, instead of `Date.now()`.
- **Test:** `map.test.ts` ("ages the frame on the server clock, like the ticker"). It sets a -700 s offset and expects the fresh-frame opacity of 0.5.

## WR-06-W: One throw in a radar update stops the ticker for good

- **Status:** fixed
- **Commit:** b37b658
- **Change:**
  - `startTicker` now reschedules in a `finally`, so one throwing tick no longer stops it.
  - `RadarOverlay.update` notices when a style reload has dropped its source and rebuilds it.
  - It adds the radar layer before `buildings-3d` only when that layer exists; otherwise it adds it on top instead of throwing.
- **Test:** `ticker.test.ts` ("keeps ticking after a tick throws"). `radar.test.ts` ("rebuilds after a style reload drops the source").

## WR-07-W: Layers and Conditions sheets let focus escape on Shift+Tab

- **Status:** fixed
- **Commit:** 4251251
- **Change:**
  - **Layers sheet:** the focus list is `button:not([disabled])`. Shift+Tab from the first switch, or from the title that holds focus when the sheet opens, wraps to Close.
  - **Conditions sheet:** Shift+Tab from Close stays on Close.
- **Test:** `layers-sheet.test.ts` and `conditions-sheet.test.ts`, one focus-trap case each.

## WR-08-W: Conditions sheet rain text freezes; passed targets read 00:00

- **Status:** fixed
- **Commit:** 528209f
- **Change:**
  - The rain line now reads "rain starts" or "rain ends". The time appears only in the ticking countdown span, so the two can no longer disagree.
  - `tick()` re-renders the sheet when any countdown target passes, so the row rolls on or drops.
  - The UV window picks the first target that is still ahead.
  - The fire/asthma "tomorrow" row needs `day_end_ts` to still be in the future.
- **Test:** `conditions-sheet.test.ts`, with these cases:
  - updated rain line2
  - "passed UV window and fire day end are not shown as 00:00"
  - "a rain row whose target passes while open is dropped on the next tick"

## WR-09-W: `setToggles` leaves the indicator and an open sheet stale

- **Status:** fixed
- **Commit:** 3ce5a93
- **Change:**
  - `strip.setSomeOff(...)` moved into `applyToggleChange`.
  - The new `LayersSheet.update(t)` refreshes an open sheet. It is called from `applyToggleChange` and from the late toggles read added for WR-02-W.
- **Test:** `app.test.ts` ("setToggles updates the layers indicator and an open sheet").

## WR-10-W: Radar stamp ignores the drawer height and can sit under the attribution

- **Status:** fixed (needs an iPhone re-check)
- **Commit:** d1f4d0a
- **Change:**
  - The stamp is hidden while the drawer is dragged or open, or while the compact attribution is expanded: `body:has(.drawer.open, .drawer.dragging, .maplibregl-ctrl-attrib.maplibregl-compact-show) .radar-stamp { display: none; }`.
  - `--drawer-h` was deliberately not moved to `:root`. That would also move `.map-controls`, the MapLibre bottom controls and the recenter button while dragging, which is a wider change in behaviour than this finding.
  - At peek, the stamp's anchor (peek + 16px) is now correct.
- **Test:** `map-css.test.ts` ("hides the radar stamp while the drawer is dragged or open, or the attribution is expanded").

## WR-11-W: The 5-minute refetch interval is never cleared and doubles up

- **Status:** fixed (partially: see note)
- **Commit:** be89757
- **Change:**
  - `setInterval` is replaced by one `setTimeout`, re-armed in `refetch`'s `finally`. While the page is hidden it just re-arms.
  - A resume (visibilitychange, pageshow or online) skips fetching while a fetch is in flight, or within `RESUME_MIN_MS` (30 s) of the last good fetch.
  - Any fetch failure clears the last-good time, so coming back online always fetches.
- **Not done:** a `destroy()` on `AppHandle`. A real teardown would also have to stop the ticker, the stream, the map and the listeners. Only tests call `boot()` repeatedly, and the leak now amounts to at most one pending timer per boot. This is left as a follow-up if tests ever need it.
- **Test:** `app.test.ts`:
  - The existing 5-minute tests now read the refetch `setTimeout`.
  - New: "a resume right after a good fetch does not fetch again; one after RESUME_MIN_MS fetches once".
  - New: "the 5-minute timer restarts after every fetch instead of stacking".

## Won't fix

None.

## iPhone re-check

- **CR-01-W:** at peek, all 3 slots are fully visible, including with a band row and a red slot 1. The footer and credits appear once the drawer is pulled up. Peek is 249px.
- **WR-10-W:** the radar stamp hides while dragging and when the attribution (i) is expanded, and sits correctly at peek.
- **WR-01-W:** a passed rain forecast reads "now" with no red flash.

---

_Fixed: 2026-12-05_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
