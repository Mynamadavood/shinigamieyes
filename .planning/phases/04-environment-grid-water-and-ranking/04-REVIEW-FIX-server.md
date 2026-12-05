---
phase: 04-environment-grid-water-and-ranking
part: server-and-deploy
fixed_at: 2026-12-05
review_path: .planning/phases/04-environment-grid-water-and-ranking/04-REVIEW.md
iteration: 1
fix_scope: critical_warning
findings_in_scope: 9
fixed: 9
skipped: 0
status: all_fixed
---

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
