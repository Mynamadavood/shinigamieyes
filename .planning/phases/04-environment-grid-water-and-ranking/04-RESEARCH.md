# Phase 4: Environment, Grid/Water and Ranking - Research

**Researched:** 2026-11-20
**Domain:** Keyless environment feeds (Open-Meteo, BOM radar, VicEmergency conditions, AEMO nemweb / OpenElectricity, Melbourne Water) wired into the existing provider/SSE runtime; client-side ranking, chips and layer toggles in the vanilla-TS HUD.
**Confidence:** MEDIUM overall. Feed liveness and shapes for weather, air, fire/asthma, grid and radar are HIGH (probed today, unauthenticated, generic UA). Melbourne Water (CTX-05) and the EPA Victoria API shape are NOT verified. Radar georeferencing is ASSUMED and needs an on-device calibration step.

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Rain and weather (ENV-01, ENV-02)**
- **D-01:** Rain countdown uses the **Open-Meteo 15-minute forecast** (keyless). Wording is honest about precision: `rain in ~30 min`, `rain ends in ~45 min`. No radar nowcasting.
- **D-02:** Radar is a **map overlay of the latest BOM radar frame** (refreshed every 5-6 min), fetched by the server and drawn faintly on the map. **No animation loop.**
- **D-03:** Rain shows **only when it matters**: a rain countdown appears when rain is expected within the next 2-3 hours or it is raining now. Dry days show only current weather, no "no rain" line.
- **D-04:** Current weather is a **small readout**: temperature + condition + feels-like (e.g. `18° cloudy · feels 16°`). Wind appears only when strong. No full weather panel.

**Condition chips (HUD-07, ENV-03, ENV-05, ENV-06)**
- **D-05:** Chips sit in **one thin row under the title bar**, scrolling sideways if they overflow.
- **D-06:** **Only non-normal chips are shown.** A chip appears when its condition is above its normal band (e.g. air not good, fire danger High or worse, thunderstorm asthma warning, UV high). Calm days show no chips. Tapping the row opens the full list of all conditions with their current bands.
- **D-07:** **Red only for the top official bands:** air quality very poor or worse, fire danger Extreme or Catastrophic, a thunderstorm asthma warning, UV extreme. Every lower band is blue/white with its band label. Blood red stays scarce.
- **D-08:** **Grid and water are never chips and never red.** Grid mix, rooftop solar share and water storage are plain info rows in the drawer; the spot-price interval is a drawer row with a countdown to the next interval.

**The "next" strip (HUD-06)**
- **D-09:** The strip is the **top 3-4 rows of the existing drawer** (visible when the drawer is peeked). No new floating element; the rest of the drawer is the full list.
- **D-10:** Ranking is **"soonest that needs action"**: things David must act on soon win (leave-now service, rain starting, a red chip, UV protection ending). Pure info (golden hour, water storage, grid mix) only fills empty slots.
- **D-11:** **Transit takes at most 2 strip slots.** More transit rows stay further down the drawer.
- **D-12:** **Red items always go to slot 1** (leave now, extreme fire danger, thunderstorm asthma warning, stopped service on David's route). Phase 3's single-red-row rule (as built) still applies.

**Layer toggles (HUD-08)**
- **D-13:** Toggles are **per family**, about six switches: Cameras, Transit, Vehicles, Radar, Conditions (chips), Sky (sun/UV).
- **D-14:** Switches live in a **bottom sheet opened from a small layers button**, same style as the location sheet.
- **D-15:** Off means **hidden on the phone only**: removed from map, drawer and strip, but the server keeps fetching so turning it back on is instant. The choice is **saved on the phone and survives relaunch**.
- **D-16:** **Red always shows.** A red item still appears in the strip even when its family is switched off.

**Data sources and keys**
- **D-17:** David has **neither the EPA Victoria key nor the OpenElectricity key yet.** Build both against recorded or schema-derived fixtures with **keyless fallbacks live now**: Open-Meteo air quality for air, AEMO's public NEM summary (or OpenNEM web data) for grid price and mix. Design so the real EPA and OpenElectricity sources switch on when the keys arrive (same pattern as PTV-first, GTFS-R later). Keys go only in `/etc/shinigami/.env`, added by David himself.
- **D-18:** **Pollen = official thunderstorm asthma warnings only**, from the public VicEmergency feed. No daily pollen count, no scraping.

**Carried forward (still binding)**
- Everything shown has a name and a countdown; countdown format (zero-padded), expiry pulse and stale dimming as in Phase 1.
- Blood red is scarce; the world is desaturated blue and white.
- The phone never calls a third party; BOM, Open-Meteo, AEMO and VicEmergency calls go through the server (HUD-10). Radar images are served from David's server.
- No upstream call in the `/api/profile` request path; cached data on screen in under 1 s (PLAT-04). Global feeds (radar, grid, water, fire danger, VicEmergency) are polled on a schedule, not per request.
- Saved-place coordinates never reach the phone; non-exact providers get the snapped cell centre for pins. Home never gets location-revealing layers.
- CSP `style-src 'self'`, no innerHTML, no CDN assets.

### Claude's Discretion
- Exact band thresholds and labels per condition (follow the official EPA / CFA / ARPANSA bands).
- Which fire district applies for a location; wording of water storage and grid rows.
- Radar overlay opacity, colour treatment within the blue/white palette, and stale-frame handling.
- Ranking formula details within D-10..D-12, and tie-breaks.
- Layers button icon and placement (must not collide with recenter, readouts or edge pointers).
- Polling cadence and caching per source within the rate limits in CLAUDE.md.
- How weather and conditions behave for saved places (cell-centre values are acceptable; Home follows existing rules).

### Deferred Ideas (OUT OF SCOPE)
- Animated radar loop.
- Daily pollen count (Melbourne Pollen scraping or model estimates).
- Real EPA and OpenElectricity sources switch on when keys arrive (designed for in D-17).
- Voice memo capture (backlog, unrelated).
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| ENV-01 | Current weather and "rain in N min" / "rain ends in N min" | Open-Meteo `current` + `minutely_15` (interpolated from hourly in Australia); rain-run algorithm below |
| ENV-02 | Rain radar overlay on the map | BOM IDR023 PNG frames over HTTPS/FTP, server cache, same-origin route, MapLibre `image` source; bounds need calibration |
| ENV-03 | Current air quality (nearest EPA Victoria site) | Keyless: Open-Meteo air-quality (CAMS model, not a monitor) mapped to EPA Vic category breakpoints; EPA seam with fixtures only |
| ENV-05 | Today's fire danger rating for his district | VicEmergency `events-geojson.json` `properties.conditions.fdr` per district (live, today) |
| ENV-06 | Pollen / thunderstorm asthma risk | Same feed `conditions.asthma` per district (Minor/Moderate/Severe) plus `forecasts[]`; D-18 limits to warnings only |
| CTX-04 | Grid mix, spot price + next-interval countdown, rooftop solar share | nemweb DISPATCHIS (price/demand) + ROOFTOP_PV (official, keyless); OpenElectricity v4 for fuel mix (answers unauthenticated today); seam for key |
| CTX-05 | Melbourne Water storage | Source NOT verified: page is a JS widget calling `api.melbournewater.com.au/water-storage`; open datasets found are archival. Seam + fail-soft row; first task = probe from the CT |
| HUD-06 | "Next" strip of 3-4 most urgent items | New pure `rank` step in the web model; transit cap 2; red to slot 1 |
| HUD-07 | Colour-banded chips escalating on thresholds | Server sets `severity` + `detail.band`; client chip row built from items |
| HUD-08 | Layer toggles that persist | Family map, idb-keyval persistence, applied after `stripExactLayers`, red exempt |
</phase_requirements>

## Summary

Every keyless source the phase needs responds today except Melbourne Water. The most useful discovery is that the **VicEmergency `events-geojson.json` already carries `properties.conditions`: fire danger rating (`fdr`), total-fire-ban status (`tfb`), heat declaration and thunderstorm-asthma forecast (`asthma`) for each of the nine Victorian districts, today plus a 3-day forecast array.** That single 84 KB feed satisfies ENV-05 and ENV-06 and needs no scraping or new key. Weather, rain and air all come from Open-Meteo (keyless). The key caveat: Open-Meteo `minutely_15` is **interpolated from hourly data in Australia**, so "rain in ~N min" is hourly-grade; the `~` wording in D-01 is correct and must stay.

For the grid, `aemo.com.au/.../ELEC_NEM_SUMMARY` is now behind a Cloudflare challenge (403) and must not be used. The official keyless path is **nemweb** (`DispatchIS_Reports` for 5-minute RRP and demand, `ROOFTOP_PV/ACTUAL` for rooftop). A fuel-by-fuel mix is only available without a key from **OpenElectricity v4, which returned data to unauthenticated calls today** (contradicting the earlier CLAUDE.md probe). Treat that as a bonus that may be closed at any time; design the mix as best-effort behind a `GridSource` seam.

On the client, three existing behaviours will break the design if untouched: `selectVisible` marks the soonest <15 min row as red-countdown (a grid price countdown is always <5 min so would be permanently red, violating D-08), `cornerRows` gives corner readouts to the soonest timed rows (the grid row would squat there), and polled providers are published to the stream with `query(0, 0)` (so any location-dependent layer such as fire district must be `on_demand` per cell, not polled). These are called out in Pitfalls with the fix.

**Primary recommendation:** Add six providers (`weather`, `air`, `vic_conditions` on-demand per 0.1 degree cell; `radar`, `grid`, `water` polled global), keep thresholds and severity server-side (Item.severity 0/1/3 + `detail.band`), add one pure `rank.ts` + `chips` + `toggles` module on the client that runs after `stripExactLayers`, and make no new dependencies.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Upstream fetch (Open-Meteo, BOM, VicEmergency, AEMO, OE) | API / Backend | - | HUD-10: phone never calls a third party; only snapped cell centres go upstream |
| Band thresholds, severity, rain-run calc | API / Backend | - | One place for official bands; client trusts `severity` (testable in pytest) |
| Radar frame storage + serving | API / Backend | CDN/Static (HTTP cache headers) | Same-origin PNG; frame immutable per timestamp |
| Radar overlay drawing, opacity, toggle | Browser / Client | - | MapLibre `image` source + raster paint props |
| Ranking of strip, transit cap, red-to-slot-1 | Browser / Client | - | Depends on live clock, toggles and transit rows already built client-side |
| Chip row + conditions list | Browser / Client | API (severity/band) | Pure projection of items |
| Layer toggles + persistence | Browser / Client | - | D-15: hidden on phone only; server keeps fetching |
| Home fail-closed (`stripExactLayers`) | Browser / Client | API (`exact_location_only`) | Defence in depth; toggles must apply after it |

## Standard Stack

No new packages. Everything uses what the repo already has.

### Core
| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| httpx (existing `ctx.http`) | 0.28.x | All upstream GETs incl. BOM radar over HTTPS | Already shared client with UA `ShinigamiEyes/<v> (private)` |
| stdlib `zipfile`, `csv`, `io`, `re`, `struct`, `ftplib` | - | nemweb zips, radar frame listing, optional FTP fallback | No dependency; nemweb zips are ~20 KB |
| pydantic `Item/Layer` (existing) | 2.x | Layer contract | Frozen contract; `severity` 0-3, `detail` dict |
| idb-keyval (existing) | 6.3 | Persist toggles | Same storage as profile cache and saved location |
| maplibre-gl (existing) | 6.16.0 | `image` source + `raster` layer for radar | Native support; no plugin |
| respx / pytest, vitest (existing) | - | Tests with recorded fixtures | Existing Phase 3 pattern |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| nemweb for price | OpenElectricity v4 `/market` | OE lags 5-10 min behind dispatch and may require a key at any time; nemweb is official AEMO |
| HTTPS loop-page scrape for radar frame names | FTP `NLST` via stdlib `ftplib` | Both verified live. FTP is the "official" channel but sync (needs `asyncio.to_thread`); keep as fallback |
| Pillow to recolour radar | MapLibre `raster-saturation` / `raster-opacity` | No dependency; frames are palette PNGs, so a palette rewrite is also possible with `struct` if needed |

**Installation:** none. **New dependencies requiring David's approval:** none proposed.

## Package Legitimacy Audit

No external packages are recommended; slopcheck not needed. | Packages removed: none | Packages flagged [SUS]: none.

## Architecture Patterns

### System Architecture Diagram

```
Upstreams (server only)                       Server (single uvicorn worker)                      Phone
-----------------------                       -----------------------------                      -----
Open-Meteo forecast  --\                      on_demand (per 0.1 deg cell, ctx.http)
Open-Meteo air-quality --+--> fetch_cell --> Store.put_layer(weather|air|vic_conditions, cell.id)
VicEmergency geojson --/  (60 s parsed cache)           |  query(): bands, rain run, district  -> Item(severity, detail.band)
                                                         v
BOM radar (HTTPS loop page + PNG) --\         polled (global, runtime._poll_loop, bus "global")
nemweb DispatchIS + ROOFTOP_PV ------+--> refresh --> Store/in-memory bytes --> Layer(radar|grid|water)
OpenElectricity v4 (mix, optional key)-/                    |
Melbourne Water (unverified) --------/                      v
                                          /api/profile (read-only, no I/O) + /api/stream (SSE push)
                                          GET /api/radar/{frame_ts}.png  (same origin, immutable)
                                                            |
                                                            v
                      boot: cached profile -> stripExactLayers (Home) -> selectVisible -> rank (strip, transit cap 2, red slot 1)
                                                            |-> chips row (severity>=1)  |-> drawer rows  |-> map (radar image source, tags)
                                      toggles (idb) = row/layer filter applied AFTER stripExactLayers; red rows exempt
```

### Recommended Project Structure
```
server/shinigami/providers/
  weather.py        # on_demand: Open-Meteo current + minutely_15 -> weather item, rain start/end items
  air.py            # on_demand: Open-Meteo air-quality -> EPA-Vic band; AirSource seam (EPA later)
  vic_conditions.py # on_demand: fdr + asthma for the cell's district (parsed from events-geojson, 60 s shared cache)
  radar.py          # polled: frame discovery + PNG cache; item with bounds/url
  grid.py           # polled: GridSource seam (NemwebSource + OpenElectricity mix)
  water.py          # polled daily: WaterSource seam (unverified)
server/shinigami/api/radar.py   # GET /api/radar/{ts}.png
web/src/rank.ts, chips.ts, toggles.ts (+ tests)
web/src/ui/chips-row.ts, layers-sheet.ts, conditions-list (sheet)
```

### Pattern 1: on_demand provider per cell (copy `uv_window.py`)
`fetch_cell` does the network call with `cell.lat/cell.lon`, stores raw arrays; `query` derives items relative to `now` so countdowns stay correct between fetches. TTL status: `stale` after TTL so `assemble_profile` calls `request_cell` again. [VERIFIED: codebase `assemble.py`, `runtime.py`]

### Pattern 2: polled global provider (copy `arpansa.py`)
`refresh()` fetches, `put_layer(id, "global", payload, ts)`; `query()` ignores lat/lon. Interval via `ProviderMeta.interval_s`; `backoff_cap_s` for flaky upstreams. [VERIFIED: codebase]

### Pattern 3: client ranking as a pure post-step
`renderRows`: `selectVisible(profile)` -> `rank(rows, profile, now, toggles)` -> `list.update(ranked)`. `NextList.update` already reorders DOM by array order and handles expiry; no list change needed except the new row kinds' labels. [VERIFIED: next-list.ts]

### Anti-Patterns to Avoid
- **Location-dependent data in a polled provider.** `_publish_layer` calls `query(ctx, 0.0, 0.0)` for polled providers (runtime.py); the stream would broadcast the (0,0) answer to everyone. Use `on_demand` (cell-keyed) for fire district, weather, air.
- **Using the transit `exact_location_only` flag to mean "needs the location".** That flag also blocks pins (Home) entirely. Weather/air/conditions should show for pins at the cell centre, so leave it False.
- **Timed grid row in `selectVisible` without opting out of urgency.** See Pitfall 2.
- **Parsing upstream free text.** Use only enumerated fields (`fdr`, `asthma` values); never render `webBody` or `sourceTitle`.

## Source Findings (probed 2026-11-20, unauthenticated, generic UA)

### Q1 Open-Meteo weather, rain, air
- Forecast: `GET https://api.open-meteo.com/v1/forecast?latitude=&longitude=&current=temperature_2m,apparent_temperature,weather_code,precipitation,wind_speed_10m,wind_gusts_10m&minutely_15=precipitation&forecast_minutely_15=16&timezone=UTC&timeformat=unixtime&wind_speed_unit=kmh`. Worked (200). `current.interval` = 900 s; `minutely_15` returned 16 steps; `forecast_minutely_15` controls length (use 16 for 4 h or 12 for 3 h). Response headers `X-RateLimit-Limit: 600` per 60 s window. [VERIFIED: live probe]
- **`minutely_15` is real model data only in Central Europe and North America; elsewhere it is interpolated from hourly.** [CITED: open-meteo.com/en/docs "15-Minutely Parameter Definition"]. For Melbourne it is hourly-grade; precipitation is "preceding 15 min sum". Also available hourly: `precipitation_probability` (probe showed 87% next hour with 0.00 mm, so a dry mm array can coexist with high probability: do not claim certainty). 
- Open-Meteo snaps the request to its grid (asked -37.81,144.96, got -37.7856,144.9398): another reason to send only the cell centre.
- Air quality: `GET https://air-quality-api.open-meteo.com/v1/air-quality?latitude=&longitude=&current=pm2_5,pm10,ozone,nitrogen_dioxide,us_aqi,european_aqi,grass_pollen&timezone=UTC&timeformat=unixtime` worked. `interval` 3600 s. Values are CAMS **model** output (grid ~0.1-0.4 degree), not monitor readings; **`grass_pollen` is `null` for Melbourne** (Europe-only). Units: pm2_5/pm10/ozone/nitrogen_dioxide in ug/m3. [VERIFIED: live probe]
- Free tier is non-commercial; attribution string already in `uv_window.py`. [CITED: existing code]
- **EPA Victoria categories** (Good / Fair / Poor / Very Poor / Extremely Poor), hourly breakpoints: PM2.5 (ug/m3, 1-hr) <12.5 / 12.5-25 / 25-50 / 50-150 / >=150; PM10 <40 / 40-80 / 80-120 / 120-300 / >=300; ozone (ppb) <50 / 50-100 / 100-150 / 150-300 / >=300; NO2 (ppb) <40 / 40-80 / 80-120 / 120-240 / >=240. [CITED: epa.vic.gov.au/node/43301 via fetch; PM2.5 24-hr table not obtained]. Overall category = worst pollutant. Open-Meteo ozone/NO2 are ug/m3, so convert to ppb (O3 ug/m3 / 1.96, NO2 ug/m3 / 1.88 at 25 C) [ASSUMED conversion factors]. Use PM2.5 + PM10 + O3 + NO2 only (skip SO2/CO).
- Severity map recommendation: Good/Fair -> 0 (no chip; Fair still listed in the conditions sheet), Poor -> 1, Very Poor and Extremely Poor -> 3 (red per D-07). This is a Claude's-discretion choice; CONTEXT's "air not good" could also mean Fair (see Open Questions).
- Label the row honestly as modelled: `detail.source = "model"` until the EPA source is live; attribution "Air quality modelled by CAMS via Open-Meteo.com".

**Rain algorithm (server `query`, relative to `now`):** steps = (t, mm). Wet = mm >= 0.1 (a 15-min sum; hourly interpolation means a single wet hour appears as ~4 steps). If the step containing `now` is wet: item `rain_end` at the first dry step start after it (target_ts); if no dry step inside the horizon, display "raining" with no target. Else first wet step start within 3 h -> item `rain_start` (target_ts = that step start, never earlier than now). Emit nothing when dry for 3 h (D-03). Set `detail.approx = true`; the **client must render a `~` prefix** (no client code reads `approx` today; grep confirmed). Weather item is value-only: `display "18° cloudy · feels 16°"` from WMO `weather_code` table [CITED: open-meteo.com docs WMO codes]; include wind only if gusts >= ~40 km/h [ASSUMED threshold].

### Q2 BOM radar (ENV-02)
- Product: **IDR023 = Melbourne (Laverton) 128 km** [CITED: BOM product matrix via search result lists IDR021-IDR024 under 02 Melbourne (Laverton)]. A second radar IDR01x (Melbourne Broadmeadows) also exists in the FTP. Use IDR023. IDR021/022/024 are 512/256/64 km.
- Frames: PNG, **512 x 512, 8-bit palette, `tRNS` makes palette index 0 transparent**, about 12 KB, a new frame every 5 min, about 26 frames retained. File name `IDR023.T.<yyyymmddHHMM>.png`, **timestamp is UTC**. [VERIFIED: live probe]
- Access (both worked unauthenticated today): (a) HTTPS `https://reg.bom.gov.au/radar/IDR023.T.<ts>.png` (also `www.bom.gov.au/radar/...`), frame names discovered from `https://reg.bom.gov.au/products/IDR023.loop.shtml` (`theImageNames[n] = "/radar/IDR023.T....png"`); (b) anonymous FTP `ftp://ftp.bom.gov.au/anon/gen/radar/` listing + file. Recommendation: HTTPS+loop-page primary (httpx, respx-testable), FTP via stdlib `ftplib` in `asyncio.to_thread` as fallback. [VERIFIED: live]
- Background/overlay layers (not needed): `ftp://.../anon/gen/radar_transparencies/IDR023.{background,topography,range,...}.png`, 512x512, dated Jan 2025.
- **Georeference: NOT published in any file I found.** Radar site Melbourne is at approx 37.86 S, 144.76 E [CITED: BOM VIC radar info page via search snippet]. If 512 px = 256 km (500 m/px; 128 km radius) the half-extents are about 1.151 deg lat and 1.455 deg lon (lon scaled by cos 37.86 deg), giving corners approx W 143.30 / E 146.22 / S -39.01 / N -36.71. **The 500 m/px scale and exact centre are [ASSUMED].** MapLibre `image` source expects `coordinates` as [TL, TR, BR, BL] lon/lat and the true projection is azimuthal around the radar so a flat box is an approximation (error small near centre). **Wave 0 task:** overlay `IDR023.topography.png` (same grid, coastline) on the PMTiles map and nudge the four corners (put them in one constant) until Port Phillip Bay and Western Port align. I tried to confirm scale from `IDR023.range.png` but could not interpret it in the time available.
- Palette is rain-intensity colours (idx3 near-white blue `245,245,255`, `180,180,255`, `20,20,255`, teal, yellow, ...). Idx 1 grey `192,192,192` and idx 2 black exist; look at one real frame before choosing treatment. Colour treatment: MapLibre `raster-opacity` ~0.4-0.5, `raster-saturation` negative, `raster-hue-rotate` if needed; no server recolouring required. [ASSUMED paint-property behaviour; check 6.x docs/changelog before use]
- Cadence: poll every 5 min (`interval_s=300`, jitter already in runtime); only download when the newest name changes; keep latest 2 frames in memory (and optionally `var/radar/`). Stale if newest frame older than 20 min -> layer `stale`, overlay dims/hides.
- Terms: BOM copyright; attribution "Radar: (c) Commonwealth of Australia, Bureau of Meteorology". I could not fetch BOM's anonymous-FTP terms page (403), so redistribution terms are **unverified**; private single-user use is the stated scope. [UNVERIFIED]
- **Same-origin serving:** new route `GET /api/radar/{frame_ts}.png` returning the stored bytes with `Cache-Control: public, max-age=86400, immutable` set explicitly (the `/api/` middleware only adds `no-store` when no Cache-Control is present) and 404 for unknown ts. Radar layer item (no `geom`, so drawer ignores it): `detail = {overlay: true, url: "/api/radar/<ts>.png", frame_ts, bounds: [w,s,e,n]}`. Existing CSP `img-src 'self' data:` and `connect-src 'self'` allow same-origin; **there is no `blob:`** and `verify.sh` asserts that. MapLibre's image source path (fetch + ImageBitmap vs blob URL) under this CSP is not verified on iOS: add to the device checklist (`deploy/UAT-DEVICE.md`).
- The overlay is location-independent, so it is safe on Home.

### Q3 and Q4 Fire danger and thunderstorm asthma: one feed
- `GET https://emergency.vic.gov.au/public/events-geojson.json` (200, 84 KB). Top-level `properties` contains `conditions`, `notices`, `lastUpdated`, `featureCount`. `conditions` = `{fdr, tfb, heat, asthma, forecasts[]}`; each is `{<district>: <value>}` for the nine districts **Central, East Gippsland, Mallee, North Central, North East, Northern Country, South West, West and South Gippsland, Wimmera**; `forecasts[]` has 4 daily entries each with `date` (ISO UTC, e.g. `2026-11-19T13:00:00.000Z` = Melbourne midnight 20 Nov), `fdr`, `tfb`, `heat`, `asthma` (the last entry had no `asthma`). The top-level `fdr`/`asthma` equal today's entry. [VERIFIED: live probe]
- Values observed today: fdr `MODERATE`, `HIGH`, `NO FORECAST` (Central today = `NO FORECAST`, tomorrow `MODERATE`); tfb `NO - RESTRICTIONS MAY APPLY`; heat `Not Declared`; asthma `Minor`, `Moderate`, `Severe` (Central: today Moderate, 21 Nov **Severe**). Other fdr strings (Extreme, Catastrophic, TFB declared text) were **not observed**: match case-insensitively on `EXTREME`/`CATASTROPHIC` and treat anything unknown as no chip, logged by value-class only. [VERIFIED observed; others ASSUMED from AFDRS category names]
- Thunderstorm-asthma meaning: Victorian Dept of Health forecast is Low (green) / Moderate (orange) / High (red); "on a high risk day the department will issue up-to-date relevant advice and warnings" on VicEmergency; forecasts themselves are not formal warnings. Season 1 Oct - 31 Dec. [CITED: health.vic.gov.au epidemic-thunderstorm-asthma-risk-forecast]. The feed's `Minor/Moderate/Severe` -> Low/Moderate/High is **[ASSUMED]** (not stated by the feed).
- No feature in the 123-item snapshot is an asthma warning (categories were Flooding, Building Damage, Tree Down, Planned Burn, Fire, Met/Strong Wind, Met/Thunderstorm, Other), so **how an issued warning appears as an incident is unobserved**. Detection rule to implement: red when today's district `asthma` is `Severe`; additionally red if any feature has `/asthma/i` in `category1/category2/sourceTitle/name` (defensive; match only, never display the text). Moderate = no chip, listed in the conditions sheet. This treats a forecast "Severe" as the D-18 "warning"; **confirm with David** (Open Questions Q-A).
- Second feed `https://data.emergency.vic.gov.au/Show?pageId=getIncidentJSON` returns incidents with `fireDistrict` but no conditions; not needed. `.../public/warnings-geojson.json` is 404.
- **Point to district:** no polygon data obtained. Recommended v1: nearest of nine approximate district centroids (Voronoi), Central for the Melbourne metro box, district name shown in the row so a wrong guess is visible. Approximate centroids are [ASSUMED] (Mallee -35.2,142.5; Wimmera -36.7,142.0; South West -37.9,142.2; North Central -37.1,143.9; Northern Country -36.2,144.9; North East -36.6,146.8; East Gippsland -37.6,148.2; West and South Gippsland -38.3,146.2; Central -37.8,144.9). Mark with `# shortcut: nearest-centroid, replace with real district polygons if David travels outside Melbourne`. Resolve the district in `fetch_cell` from the cell centre and store it with the payload.
- Cadence: shared in-process parse cache of 60 s across cells (feed doc says poll <= 60 s); `vic_conditions` cell TTL 600 s, stale_after 1800 s. Store only the `conditions` object and the matched district values, not incidents (Phase 5 will own incidents).

### Q5 Grid (CTX-04)
- `https://www.aemo.com.au/aemo/apps/api/report/ELEC_NEM_SUMMARY` -> **403 Cloudflare "Just a moment..." challenge**; `visualisations.aemo.com.au/...` -> 500. Do not use, and do not try to defeat the challenge. [VERIFIED: live]
- **nemweb (official AEMO, keyless, 200):**
  - Price/demand: `https://nemweb.com.au/Reports/Current/DispatchIS_Reports/` directory listing (125 KB HTML) -> newest `PUBLIC_DISPATCHIS_<yyyymmddHHMM>_<seq>.zip` (~20 KB). Inside a CSV with `D,DISPATCH,PRICE` (col `RRP` $/MWh, `REGIONID=VIC1`, `SETTLEMENTDATE`) and `D,DISPATCH,REGIONSUM` (`TOTALDEMAND`, `NETINTERCHANGE`, `SS_WIND_CLEAREDMW`, `SS_SOLAR_CLEAREDMW`, `TOTALINTERMITTENTGENERATION`, `BDU_CLEAREDMW_GEN`). Today's sample VIC1: RRP 161.65, demand 5399.4, wind 354, solar 0. Filter `INTERVENTION=0`. [VERIFIED: live parse]
  - Rooftop: `.../ROOFTOP_PV/ACTUAL/PUBLIC_ROOFTOP_PV_ACTUAL_SATELLITE_<yyyymmddHHMMSS>_<seq>.zip` rows `D,ROOFTOP,ACTUAL,2,"<interval>",VIC1,<POWER MW>,...`, half-hourly (night = 0, so a non-zero sample was not observed today). [VERIFIED structure; daytime values unobserved]
  - `Dispatch_SCADA` gives per-DUID MW with no fuel type (needs the AEMO registration list): skip.
- **Timing pitfall:** `SETTLEMENTDATE` is **NEM time = fixed UTC+10 (AEST, no daylight saving)**; Melbourne is UTC+11 in summer. Convert with `timezone(timedelta(hours=10))`, never `Australia/Melbourne`. The DISPATCHIS file for interval ending 21:10 was already published with `LASTCHANGED 21:05:01`, i.e. **the price is known at the start of its 5-minute interval and valid until `SETTLEMENTDATE`**. So the countdown target = `SETTLEMENTDATE` epoch (always <= 5 min away); poll every ~60 s so a new interval is picked up within about a minute. [VERIFIED data; interpretation CITED from file timestamps]
- **Fuel mix:** OpenElectricity v4, **answered unauthenticated** today: `GET https://api.openelectricity.org.au/v4/data/network/NEM?metrics=power&interval=5m&network_region=VIC1&primary_grouping=network_region&secondary_grouping=fueltech[_group]&date_start=<NEM-local ISO>`; response `data[0].results[]` with `columns.fueltech` and `data` `[[iso, MW], ...]`. `fueltech` values seen: `coal_brown, gas_ocgt, gas_steam, hydro, solar_rooftop, solar_utility, wind, battery_charging, battery_discharging, battery`. `/v4/market/network/NEM?metrics=price` also worked. Data lagged ~9 min behind nemweb; `Cache-Control: max-age=60`. Contradicts the CLAUDE.md "Not authenticated" probe; the endpoint may be restricted at any time and its terms for keyless use are unverified. [VERIFIED live; ToS UNVERIFIED]
- **Design:** `GridSnapshot(interval_end_ts, price, demand_mw, mix: dict[str, float], rooftop_mw, source)`. `NemwebSource` always supplies price, demand, rooftop, wind, utility solar and battery. `OpenElectricitySource` supplies the full mix; send `Authorization: Bearer <key>` only if `OPENELECTRICITY_API_KEY` is set [ASSUMED header form; check OE docs at swap time]. Order: price from nemweb; mix from OE, fall back to the nemweb partial mix ("wind / solar / rooftop / battery"); mix row says "mix unavailable" if both fail but price/solar share rows remain. Key read via pydantic-settings alias like `ptv_key` (`SecretStr`, `/etc/shinigami/.env` only).
- **Rows (D-08, all severity 0, never red, never chips):**
  - `grid:price` name "Spot price VIC", `display "$162/MWh"`, `target_ts = SETTLEMENTDATE` (countdown to next interval), `detail.info_only = true`.
  - `grid:mix` value-only, `display "coal 65% · wind 6% · rooftop 0%"` (top 3 by MW).
  - `grid:solar` value-only, `display "solar 19% of demand"`. Definition: (rooftop MW + utility solar MW) / (demand + rooftop MW); state it in the row detail. [ASSUMED definition; discretion]
- ARPANSA-style staleness: `stale_after_s = 900`.

### Q6 Melbourne Water (CTX-05) - NOT RESOLVED
- `https://www.melbournewater.com.au/water-and-environment/water-management/water-storage-levels` (200) is server-rendered chrome plus a JS widget: `<div id="app-water-storage-mini" data-api-url="https://api.melbournewater.com.au/water-storage">`. The figures are **not in the HTML**, so there is nothing to scrape. Capacity note on page: 1,812 GL since July 2010. [VERIFIED: fetched page]
- `api.melbournewater.com.au/water-storage`: CLAUDE.md records a 403 to bare curl. I did **not** verify its response shape (my one attempt used browser-style headers and was refused by the tool permission layer; I did not retry). Treat the shape as unknown.
- Open datasets are archival: ArcGIS `MWC_Daily_StorageVolume_CompleteRecord/FeatureServer/0` (fields `recorddate, dam, volume_ML, volume_percentfull`) **ends 2020-02-28**; data.vic monthly storage workbook ends 2025-09. Useless for "current".
- **Recommendation:** build `WaterSource` with a parser tolerant of unknown shape, fixture derived from the field names above (`dam`, `volume_ML`, `volume_percentfull`) only as a stand-in, and a fail-soft drawer row `Water storage` showing `unavailable` (never an error, never red). **First task of the plan: probe `api.melbournewater.com.au/water-storage` from the CT with the project's honest UA** (David or an approved task) and then fix the fixture. If it 403s for non-browser clients the requirement is blocked; fall back to a deep link to the Melbourne Water page (CTX-05 asks to "see" levels; a link-out is the honest degraded form). Poll once every 6 h.

### Q7 EPA Victoria (seam only)
- Portal `https://portal.api.epa.vic.gov.au/` (200): products need sign-in; default limit 5 req/s; API reference at `/apis` (sign-in). Header name, base URL, endpoint paths, response fields all **unverified** and cannot be learned without an account. Dataset licence listed as CC BY 4.0 (data.gov.au says 3.0). [CITED: portal + data.vic.gov.au listing]
- Seam: `AirSource` protocol `async def current(cell) -> AirReading(pm25, pm10, o3_ppb, no2_ppb, category|None, site|None, as_of)`; `OpenMeteoAirSource` now; `EpaAirSource` selected only when `EPA_API_KEY` is set, written against a schema-derived fixture that is clearly marked `# fixture is a guess; replace with a recorded response when the key arrives`. When the key arrives, EPA's own category (if it exposes one) should win over the computed one. Nearest-site selection needs the site list from the real API: defer.

## Ranking, Chips, Toggles (web)

### Q8 Where ranking fits
- `selectVisible` (model.ts) returns `[...rows sorted by targetMs, ...transitRows]`; `renderRows` in app.ts feeds that to `NextList.update` and to `readouts.update` (`cornerRows`). Add `rank.ts`: `rankStrip(rows, nowMs): RowVM[]`, called between `selectVisible` and `list.update`; `readouts.update` keeps receiving the unranked rows but `cornerRows` must be changed (Pitfall 3).
- New `RowVM` fields (optional): `family`, `sev` (0|1|3 from `Item.severity`), `infoOnly`, `actionMs` (time until action needed).
- Tiers (D-10..D-12):
  1. **Red** = `leaveNowRed`, `warn === 3` departure, or env item `severity === 3`. Slot 1 = best red (soonest, then severity). Further reds follow directly in slots 2+ **without row-level red styling**: Phase 3 rule is one red-styled row; the chip row carries all red chips.
  2. **Action soon**: `actionMs` ascending, where `actionMs` = leave-in for catchable departures, `target - now` for `rain_start`, `uv_window until`, `severity===1` conditions (0 ms, so they sort ahead of timed info but behind reds), else `Infinity`.
  3. **Info**: golden hour, water, grid, weather readout, `uv_now`: only fill leftover slots, ordered by `targetMs` then id.
- Strip = first `STRIP_SLOTS = 4` of the ranked list **after** applying the transit cap: walk ranked rows, skip transit rows beyond 2 into an overflow list, append overflow after the strip in rank order. Stable tie-break by `id`. Single-red rule: after ranking, keep `redCountdown`/`leaveNowRed` styling on at most the first red row (existing code already clears `redCountdown` when `leaveNowRed`; extend to env red).
- Peek height: `--drawer-peek: 144px` (tokens.css). Whether 4 rows fit is a UI-SPEC measurement; if not, the strip is "what fits", with the first row guaranteed.
- `kindTag(layer)` in model.ts needs entries for `weather`, `rain`, `air`, `fire`, `asthma`, `grid`, `water`. Rows for conditions should show band label, e.g. name `Fire danger · Central`, display `HIGH`.

### Chips (D-05..D-07)
- Server owns thresholds and sets `Item.severity` (0 normal, 1 above-normal blue, 3 red; 2 reserved) and `detail.band` text. Client chip list = items from `air`, `vic_conditions`, `uv_now` with `severity >= 1` and not stale-expired; label `AIR poor`, `FIRE high`, `ASTHMA high`, `UV high`.
- Bands: UV (ARPANSA/WHO scale already in `arpansa.band`): Low <3, Moderate 3-5 (normal), High 6-7 -> 1, Very high 8-10 -> 1, Extreme >=11 -> 3. **Change needed in `arpansa.py`** (currently `severity=0`): set severity from band and add `detail.band`; check `test_arpansa.py` expectations. Fire: Moderate/No rating/No forecast -> 0, High -> 1, Extreme and Catastrophic -> 3. Asthma: Minor -> 0, Moderate -> 0 (listed only), Severe -> 3. Air as above.
- Tapping the row opens a "conditions" sheet listing all conditions with bands (reuse `disruption-sheet` pattern). The chip row is a new shell slot directly under `titleBar` (`shell.ts` currently appends titleBar, bannerSlot, locationSlot, readouts); UI-SPEC must check collision with Phase 5's banner slot.
- Chips use `textContent` only and band strings from a closed server-side enum.

### Q9 Layer toggles
- Families (one table `FAMILY_OF_LAYER`): **cameras** = `cameras_cctv, cameras_road`; **transit** = `transit_stops, transit_departures, transit_disruptions`; **vehicles** = `transit_vehicles`; **radar** = `radar` (map raster); **conditions** = `weather, air, vic_conditions, grid, water` + the chip row; **sky** = `sun, uv_now, uv_window`. D-13 names no home for weather/rain/grid/water; mapping them to Conditions is the minimal consistent reading (Open Questions Q-C).
- Persistence: idb-keyval key `toggles:v1` (same store as `profile:last`, saved location); load it inside the existing cached-first `Promise.all` with `withTimeout` so boot stays <1 s; default all on; unknown/missing keys = on. `localStorage` is used only for tile meta; do not introduce a second pattern.
- **Order of operations (never weaken the Home backstop):** server profile -> `stripExactLayers` (existing, WR-W5/W11 paths in app.ts at the three call sites) -> `applyToggles`. Toggles only ever remove; they never add layers. Red exemption works on the already-stripped profile, so a transit red can never reappear on a camera-off place or Home. Apply the strip first inside one helper so no call site can forget it.
- Implementation: layer-level filter for map and sheets (`applyToggles(profile, toggles)`; `map.setProfile` and `readouts` get the filtered profile, so tags, edge pointers and the disruption readout vanish) and a **row-level** filter for the drawer/strip (`rank` receives rows from the unfiltered stripped profile and drops rows whose `family` is off unless the row is red, D-16). Radar: `setLayoutProperty(layerId, "visibility", ...)`; keep the source loaded so re-enable is instant.
- Red when off: a red row appears in the strip only (not the map). The chip row hides when Conditions is off except red chips (D-16).
- Layers button + sheet: copy `LocationSheet` structure (backdrop, `role="dialog"`, `aria-modal`, return focus). Placement is UI-SPEC (avoid recenter, readouts, edge pointers). Switches are real `<button role="switch" aria-checked>` elements.

### Q10 Saved places and Home
- `assemble_profile` passes non-exact providers the snapped cell centre for pins, so weather/air/vic_conditions are cell-centre values; that matches the sun/uv_window precedent and reveals nothing beyond what sun times already imply. Radar/grid/water are location-independent. None of the new providers set `exact_location_only`, so they show on Home as cell-level data: **check with David that cell-centre weather on Home is acceptable** (CONTEXT says Home follows existing rules and "Home never gets location-revealing layers"; a 0.1 degree (~11 km) cell is the same precision as sun/UV today).
- `vic_conditions` payload and item must not include the cell id or coordinates; the district name is public.
- Logging: only provider id and exception class (existing rule). httpx request-URL logging already silenced.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| NEM time / CSV / zip parsing | Custom parser per quirk | `zipfile` + `csv` over `D,<table>,<subtype>` rows keyed by the preceding `I,` header | Header-driven parsing survives AEMO column additions (REGIONSUM gained columns over time) |
| Chunk/palette PNG recolour | A PNG codec | MapLibre `raster-*` paint props | Zero code |
| Countdown formatting | New formatter | `fmtCountdown` in format.ts | Carried-forward zero-padded format; add only a `~` prefix |
| Bottom sheet | New modal | `LocationSheet` / `disruption-sheet` pattern | Focus trap, backdrop, reduced motion already done |
| Staleness/expiry | New logic | `isStale`, `ageTag`, `NextList.expire` | Already tested |
| WMO weather text | Free-text from API | Closed table keyed by `weather_code` | Safe rendering, no upstream text |

## Common Pitfalls

### Pitfall 1: NEM time is UTC+10, not Melbourne time
**What goes wrong:** price countdown off by 1 h in summer. **Why:** `SETTLEMENTDATE` has no zone; AEMO uses AEST all year. **Avoid:** parse with a fixed `timezone(timedelta(hours=10))`. **Warning sign:** countdown of 59:xx or negative. Test with a frozen clock at an AEDT time.

### Pitfall 2: Grid price countdown becomes permanently red
**What goes wrong:** `selectVisible` flags the soonest row with `targetMs - now < 15 min` as `urgent` and `redCountdown`. The price interval is always <5 min, so it is always the red row, violating D-08 and Phase 3's single-red rule. **Avoid:** skip rows with `detail.info_only` (grid, water, golden-hour-like) when computing `soonestUrgent` and `isFirst`; add a unit test.

### Pitfall 3: Corner readouts squatted by the grid row (and rain)
`cornerRows` takes the 2 soonest timed non-transit rows. Exclude `info_only` rows; decide whether `rain` may take a corner (recommend yes, it is action-relevant).

### Pitfall 4: Polled providers publish `query(0,0)`
Location-dependent layers published by the polled path show the wrong answer to every subscriber. Use `on_demand`. For on_demand, `assemble_profile` only re-requests when the layer is `pending` or `stale`, and the client only re-fetches on resume/stream death: add **one 5-minute `setInterval` refetch (visible tab only) in app.ts** so rain countdowns do not freeze while the app stays open. TTLs: weather 600 s, vic_conditions 600 s, air 3600 s.

### Pitfall 5: Interpolated minutely_15 read as nowcast
Do not use sub-hour precision or "in 7 min". Round to nearest 5 min with `~`, never show certainty; consider `precipitation_probability` as an optional detail.

### Pitfall 6: Feed value drift
`fdr` is UPPER-CASE (`MODERATE`), `asthma` is Title-case (`Severe`), tfb/heat are phrases. Normalise with `.strip().upper()`; unknown value -> item omitted and layer still `fresh`. `NO FORECAST` for Central today is a real value: do not treat as an error. Today = the `forecasts[]` entry whose `[date, date+24h)` contains now (dates are Melbourne midnight in UTC), not a fixed index.

### Pitfall 7: CSP / blob on radar
Use only the same-origin URL; never `blob:` or `data:` generated images. Verify on iPhone that MapLibre image source loads under the current CSP.

### Pitfall 8: nemweb directory listing is 125 KB
Poll price at 60 s is ~180 KB/min only if the listing is refetched each time; use 120 s and keep the last filename (the seq number is unpredictable, so the listing is required). Cap with `backoff_cap_s`. Also keep the response read bounded (reject bodies >2 MB).

### Pitfall 9: Toggle off must not remove the server data or the SSE merge
Filter at render time only; `applyLayer` keeps merging all layers into the held profile.

### Pitfall 10: Open-Meteo grid snap
Request returns different lat/lon than sent; never echo the response coordinates into items.

## Code Examples

### nemweb parse (header-driven)
```python
# Source: probed nemweb PUBLIC_DISPATCHIS CSV, 2026-11-20
import csv, io, zipfile
from datetime import datetime, timedelta, timezone

NEM_TZ = timezone(timedelta(hours=10))  # AEST all year, never Melbourne local time

def parse_dispatchis(zbytes: bytes, region: str = "VIC1") -> dict:
    csv_text = zipfile.ZipFile(io.BytesIO(zbytes)).read(
        next(n for n in zipfile.ZipFile(io.BytesIO(zbytes)).namelist())
    ).decode()
    hdr: dict[str, list[str]] = {}
    out: dict = {}
    for r in csv.reader(io.StringIO(csv_text)):
        if r[:1] == ["I"]:
            hdr[r[2]] = r
        elif r[:1] == ["D"] and r[2] in ("PRICE", "REGIONSUM"):
            d = dict(zip(hdr[r[2]], r))
            if d["REGIONID"] == region and d["INTERVENTION"] == "0":
                out[r[2]] = d
    end = datetime.strptime(out["PRICE"]["SETTLEMENTDATE"], "%Y/%m/%d %H:%M:%S").replace(tzinfo=NEM_TZ)
    return {"end_ts": end.timestamp(), "rrp": float(out["PRICE"]["RRP"]),
            "demand_mw": float(out["REGIONSUM"]["TOTALDEMAND"])}
```

### Rain run
```python
# steps: [(epoch_start, mm)] 15-min; approx rain_start / rain_end relative to now
def rain_items(steps, now, horizon=3*3600, wet=0.1):
    cur = next((i for i, (t, _) in enumerate(steps) if t <= now < t + 900), None)
    if cur is not None and steps[cur][1] >= wet:
        j = cur
        while j < len(steps) and steps[j][1] >= wet:
            j += 1
        return ("rain_end", steps[j][0]) if j < len(steps) else ("raining", None)
    first = next((t for t, mm in steps if mm >= wet and now <= t <= now + horizon), None)
    return ("rain_start", max(first, now)) if first else None
```

### Toggles (applies after the Home strip)
```ts
// layers removed per family; red rows are handled by the row-level filter in rank()
export function applyToggles(p: Profile, on: Record<Family, boolean>): Profile {
  const layers: Record<string, Layer> = {};
  for (const [id, l] of Object.entries(p.layers)) if (on[familyOf(id)] !== false) layers[id] = l;
  return { ...p, layers };
}
// call site: const safe = applyToggles(camerasOff(key) ? stripExactLayers(p) : p, toggles);
```

### MapLibre radar (verify paint props against 6.x docs)
```ts
map.addSource("radar", { type: "image", url, coordinates: [[w, n], [e, n], [e, s], [w, s]] });
map.addLayer({ id: "radar", type: "raster", source: "radar",
  paint: { "raster-opacity": 0.45, "raster-saturation": -0.6, "raster-fade-duration": 0 } });
// refresh: (map.getSource("radar") as ImageSource).updateImage({ url, coordinates });
```

## State of the Art

| Old Approach | Current Approach | Impact |
|--------------|------------------|--------|
| `www.bom.gov.au/fwo/*.json` | 301 redirect; radar via `reg.bom.gov.au/radar` PNG | already in CLAUDE.md |
| AEMO `ELEC_NEM_SUMMARY` JSON | Cloudflare-challenged | use nemweb zips |
| OpenNEM `data.opennem.org.au` | 301 to OpenElectricity v4 | OE v4 `data/network` |
| Melbourne Water ArcGIS daily storage | stopped 2020-02 | widget API only |

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Radar scale 500 m/px, centre 37.86 S 144.76 E, flat-box corners | Q2 | Overlay misaligned; mitigated by Wave 0 calibration |
| A2 | Feed `Minor/Moderate/Severe` = Low/Moderate/High thunderstorm-asthma risk; Severe treated as D-18 "warning" | Q3/4 | False red chips or missed warnings; David must confirm |
| A3 | fdr strings `EXTREME`/`CATASTROPHIC` for top bands (only MODERATE/HIGH/NO FORECAST observed) | Q3/4 | Missing red fire chip |
| A4 | O3/NO2 ug/m3 to ppb factors 1.96 / 1.88 | Q1 | Slightly off bands for O3/NO2 only |
| A5 | Fire district via nearest-centroid with approximate centroids | Q3/4 | Wrong district outside Melbourne |
| A6 | `Authorization: Bearer` for OpenElectricity | Q5 | Key swap fails until header fixed |
| A7 | Solar share definition and wind-chip threshold 40 km/h | Q5/Q1 | Cosmetic |
| A8 | MapLibre 6.x raster paint props / image source behaviour under current CSP on iOS | Q2 | Radar fails on device; device test required |
| A9 | OE unauthenticated mix will remain available; keyless use is within its terms | Q5 | Mix row degrades to partial mix; ToS issue |
| A10 | BOM radar redistribution to a private single-user server is acceptable | Q2 | Terms issue; drop to link-out (ENV-02 allows) |

## Open Questions (RESOLVED)

1. **Q-A: Is a district asthma forecast of `Severe` a "warning" for the red chip (D-07/D-18)?** Known: Dept of Health issues warnings on high-risk days; feed value is a forecast. Recommendation: yes, red for today's `Severe`, Moderate not a chip. Tomorrow (21 Nov) Central is already `Severe`, so this will be visible immediately.
   - RESOLVED: yes, Severe = red (David, 2026-11-20) -> CONTEXT D-19.
2. **Q-B: Does "air not good" include Fair?** Recommendation: chips from Poor up; Fair only in the list (modelled PM2.5 12.5-25 is common).
   - RESOLVED: chips from Poor up, red from Very Poor (David) -> D-20.
3. **Q-C: Which toggle owns weather, rain, grid, water?** Recommendation: Conditions. Alternative: add a seventh "Weather" family; David's call.
   - RESOLVED: Conditions family owns weather, rain, grid, water (David) -> D-21.
4. **Q-D: Melbourne Water source.** Blocked until `api.melbournewater.com.au/water-storage` is probed from the CT; otherwise link-out.
   - RESOLVED: first task probes the API from the CT; fallback is a fail-soft row / link-out -> D-23.
5. **Q-E: Use OpenElectricity unauthenticated for fuel mix?** Works today, terms unverified; recommendation: use best-effort with nemweb partial-mix fallback, and flag to David.
   - RESOLVED: use OpenElectricity keyless with nemweb fallback; price always nemweb (David) -> D-22.
6. **Q-F: Cell-centre weather on Home acceptable?** Recommendation: yes (same precision as sun/UV).
   - RESOLVED: yes, cell-centre precision as sun/UV -> D-24.
7. **Q-G: Additional red rows (beyond slot 1) styling.** Recommendation: only slot 1 row-styled red; chip row shows all red chips.
   - RESOLVED: only slot 1 row styled red; chip row shows all red chips -> D-24.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Open-Meteo forecast/air-quality | ENV-01, ENV-03 | yes | live | UV code already has sun-elevation fallback; weather row shows `unavailable` |
| VicEmergency events-geojson | ENV-05, ENV-06 | yes | live, no SLA | rows hidden, layer `error` |
| BOM radar HTTPS / FTP | ENV-02 | yes | live | HTTPS <-> FTP; else overlay off |
| nemweb | CTX-04 | yes | live | OE price endpoint |
| OpenElectricity v4 (keyless) | CTX-04 mix | yes today | 4.5.20 | nemweb partial mix |
| Melbourne Water widget API | CTX-05 | unverified | - | link-out row |
| EPA Victoria API | ENV-03 swap | key needed | - | Open-Meteo air |
| AEMO `ELEC_NEM_SUMMARY` | - | no (Cloudflare 403) | - | nemweb |

**Missing with no fallback:** none blocking, but CTX-05 is unresolved.

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Framework | pytest (asyncio_mode=auto) + respx; vitest for web |
| Config file | `pyproject.toml` `[tool.pytest.ini_options]`, `web/package.json` |
| Quick run | `uv run pytest server/tests/test_env_*.py -x` ; `cd web && npx vitest run src/rank.test.ts src/toggles.test.ts src/chips.test.ts` |
| Full suite | `uv run pytest` ; `cd web && npx vitest run && npx tsc --noEmit` |

### Phase Requirements -> Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| ENV-01 | rain_start/rain_end items, "raining" no end, dry -> none, `approx`, AEDT clock | unit | `uv run pytest server/tests/test_env_weather.py -x` | Wave 0 |
| ENV-01 | `~` rendering on approx rows | unit | `npx vitest run src/model.test.ts` | extend |
| ENV-02 | frame discovery, newest frame, 2-frame cache, stale >20 min, route 200/404 + cache header, same-origin url | unit | `uv run pytest server/tests/test_env_radar.py -x` | Wave 0 |
| ENV-02 | corner constants calibrated on device | manual | `deploy/UAT-DEVICE.md` | extend |
| ENV-03 | EPA band edges (12.5/25/50/150 etc.), worst-pollutant, severity 0/1/3, source label "model" | unit | `uv run pytest server/tests/test_env_air.py -x` | Wave 0 |
| ENV-05/06 | conditions parse from recorded feed, today-entry selection by date, district resolution, unknown strings ignored, asthma Severe -> sev 3 | unit | `uv run pytest server/tests/test_env_vic_conditions.py -x` | Wave 0 |
| CTX-04 | NEM UTC+10 conversion, price/demand parse, ROOFTOP parse, OE mix parse, source fallback, severity always 0 | unit | `uv run pytest server/tests/test_env_grid.py -x` | Wave 0 |
| CTX-05 | tolerant parse, fail-soft `unavailable` row | unit | `uv run pytest server/tests/test_env_water.py -x` | Wave 0 |
| HUD-06 | tiers, transit cap 2, red slot 1, single red styling, grid not urgent, corner exclusion | unit | `npx vitest run src/rank.test.ts src/model.test.ts src/ui/readouts.test.ts` | Wave 0 |
| HUD-07 | chip set from severity, red only for sev 3, calm day -> no chips, UV band change | unit | `npx vitest run src/chips.test.ts`; `uv run pytest server/tests/test_arpansa.py` | Wave 0 / extend |
| HUD-08 | persist + reload, defaults on, after `stripExactLayers`, Home never regains transit/cameras with all toggles on, red exempt | unit | `npx vitest run src/toggles.test.ts src/app.test.ts` | Wave 0 / extend |
| Privacy | no lat/lon/cell id in new items or logs; pin gets cell centre | unit | `uv run pytest server/tests/test_nologging.py server/tests/test_profile_readonly.py` | extend |
| Deploy | health lists new layers' ages; verify.sh checks | smoke | `bash deploy/verify.sh --local` | extend |

`verify.sh` additions must use the `gq` helper (e.g. `printf '%s' "$body" | gq '"radar"'`), never `| grep -q` (SIGPIPE under pipefail). Suggested checks: `env_layers` (profile has `weather`, `air`, `vic_conditions`, `radar`, `grid`, `water`), `radar_image` (GET the item URL -> 200 `image/png`), `env_no_third_party` (profile/health bodies contain no `bom.gov.au`, `open-meteo`, `aemo` URLs), `radar_same_origin`.

### Sampling Rate
- **Per task commit:** the matching quick command above.
- **Per wave merge:** full pytest + vitest + `tsc --noEmit`.
- **Phase gate:** full suite green + device re-check (radar alignment, chips, toggles survive relaunch, peek strip shows 3-4 rows).

### Wave 0 Gaps
- [ ] `server/tests/fixtures/`: recorded samples (sanitised, no coordinates): Open-Meteo forecast + air JSON, VicEmergency `conditions` object (nine districts, 4 forecast days, include a synthetic EXTREME and Severe case), nemweb DISPATCHIS CSV + ROOFTOP csv (small zips built in the test), OE data JSON, radar loop-page snippet + a tiny valid indexed PNG, Melbourne Water stand-in.
- [ ] test files listed above; `web/src/{rank,chips,toggles}.test.ts`.
- [ ] Radar bounds calibration + `IDR023.topography.png` overlay check.
- [ ] Probe `api.melbournewater.com.au/water-storage` from the CT.

## Security Domain

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2/V3 Authentication/Session | no | Tailscale-only access (existing) |
| V4 Access Control | yes | Home/camera-off fail-closed (`exact_allowed`, `stripExactLayers`); toggles applied after it |
| V5 Input Validation | yes | Parse upstream into closed enums/numbers; unknown values dropped; bounded response sizes; render with `textContent` |
| V6 Cryptography / secrets | yes | Future `EPA_API_KEY`/`OPENELECTRICITY_API_KEY` as `SecretStr` from `/etc/shinigami/.env` only; never logged, never in profile/health |
| V12 Files/resources | yes | Radar route serves only bytes held in memory by exact frame ts; no path built from user input |

### Known Threat Patterns
| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Location leak to third party | Info disclosure | Only snapped cell centre upstream; no per-request upstream; httpx URL logging off |
| Hostile/garbled upstream text in UI | Tampering | Closed enums and WMO table; no `webBody`/`sourceTitle` rendering |
| Oversized/zip-bomb upstream body | DoS | Size cap before parsing; read only the one expected CSV member |
| Secret in health/profile | Info disclosure | Existing `transit_no_secrets` style check extended to new keys |
| Third-party image/CDN in CSP | Info disclosure | Radar via `/api/radar/...` same origin; CSP unchanged |

## Sources

### Primary (HIGH confidence, probed live 2026-11-20)
- `https://api.open-meteo.com/v1/forecast`, `https://air-quality-api.open-meteo.com/v1/air-quality` responses and rate-limit headers
- `https://emergency.vic.gov.au/public/events-geojson.json`, `https://data.emergency.vic.gov.au/Show?pageId=getIncidentJSON`
- `ftp://ftp.bom.gov.au/anon/gen/radar/` and `radar_transparencies/`, `https://reg.bom.gov.au/products/IDR023.loop.shtml`, `https://reg.bom.gov.au/radar/IDR023.T.*.png`
- `https://nemweb.com.au/Reports/Current/{DispatchIS_Reports,ROOFTOP_PV/ACTUAL,Operational_Demand/ACTUAL_HH,Dispatch_SCADA}/`
- `https://api.openelectricity.org.au/v4/{data,market}/network/NEM`
- Melbourne Water storage page HTML; ArcGIS `MWC_Daily_StorageVolume_CompleteRecord` (archival)
- Existing code: providers/base, arpansa, uv_window, runtime, assemble, stream, main, health; web model, next-list, readouts, shell, store, app

### Secondary (MEDIUM)
- [Open-Meteo docs](https://open-meteo.com/en/docs): minutely_15 interpolation note
- [EPA Victoria hourly breakpoints](https://www.epa.vic.gov.au/node/43301)
- [Vic Health thunderstorm asthma forecast](https://www.health.vic.gov.au/environmental-health/epidemic-thunderstorm-asthma-risk-forecast)
- [EPA developer portal](https://portal.api.epa.vic.gov.au/), [Environment Monitoring API dataset](https://discover.data.vic.gov.au/dataset/environment-monitoring-api)
- [BOM VIC radar info](https://www.bom.gov.au/australia/radar/info/vic_info.shtml) and BOM radar product matrix (via search)

### Tertiary (LOW / unverified)
- BOM anonymous-FTP terms page (403), AFDRS category strings beyond Moderate/High, OE keyless terms, EPA API shape, Melbourne Water API shape.

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH, nothing new added.
- Feed shapes (weather, air, conditions, nemweb, OE, radar): HIGH (probed).
- Radar georeference, EPA API, Melbourne Water, asthma-warning semantics: LOW-MEDIUM, flagged.
- Architecture/ranking/toggles: MEDIUM-HIGH (derived from reading the code; not yet implemented).
- Pitfalls: HIGH for 1-4, 6, 8 (observed in code/data); MEDIUM for 7 (device).

**Research date:** 2026-11-20
**Valid until:** 2026-11-27 for unofficial/keyless feeds (OE keyless access, VicEmergency feed shape); 30 days for the rest.
