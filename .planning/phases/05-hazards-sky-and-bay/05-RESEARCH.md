# Phase 5: Hazards, Sky and Bay - Research

**Researched:** 2026-12-09
**Domain:** public emergency feed parsing, ADS-B point queries, SGP4 pass prediction, AIS ingest, HUD banner
**Confidence:** MEDIUM-HIGH (feeds probed live; warning-level names and aisstream message shapes partly assumed)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions
- **D-01:** Show VicEmergency incidents and warnings (fires, floods, storms, other) **within about 20 km**, each with distance and compass direction. **Planned burns** show but are **never red**.
- **D-02:** The **red hazard banner** pre-empts everything when a **Watch and Act or Emergency Warning** covers David's location or is within about 10 km. **Advice** level stays a normal row. The banner is **dismissable**, but **comes back if the warning level rises**.
- **D-03:** Feed down or old: a **dim drawer row** (`Hazards feed · 12 min old` / `unavailable`) plus a **small corner note**. **Never "all clear"** and never an empty-means-safe state. Red only if the last known data had a nearby warning. No extra banner for a stale feed.
- **D-04:** Planes: aircraft **within about 15 km** as **small blue tags** (callsign + altitude); tap for type and route if known. **Capped** so they never crowd the map; **helicopters and low fliers first**. Planes are vehicles, not people: show callsign/registration/type only, no owner or passenger data.
- **D-05:** Satellites: **only passes visible to the eye** (dark sky, satellite sunlit, high enough), for the **ISS plus the few brightest** (e.g. Tiangong, Hubble). Countdown to the next pass with the direction to look.
- **D-06:** Ships need an **aisstream.io key, which David does not have yet**. Build ships against recorded/schema-derived fixtures now; the layer switches on when David adds `AISSTREAM_API_KEY` to `/etc/shinigami/.env` himself. The app runs with a "no key" state meanwhile. The key stays server-side only (aisstream forbids browser connections).
- **D-07:** **Saved places (not Home): hazards yes; planes, satellites and ships no** (those are "above me now", live location only). Home follows the existing rules (no location-revealing layers; cell-centre values only).
- **D-08:** Toggles: a **Hazards** family switch (red warnings and the banner still always show) and one new **"Sky & bay"** switch for planes, satellites and ships.
- Carried forward: names + countdowns, zero-padded countdowns, expiry pulse, stale dimming; blood red scarce (hazard warnings + banner only; planes/sats/ships blue); red items take strip slot 1, hazard banner above everything; phone never calls a third party; no upstream call in `/api/profile`; saved-place coordinates never reach the phone, non-exact providers get the cell centre; CSP `style-src 'self'`, no innerHTML, no CDN assets; `deploy/verify.sh` uses `gq`.

### Claude's Discretion
- Plane source (adsb.lol primary, OpenSky fallback), polling cadence and cache within rate limits; tag cap and ordering.
- Satellite element source (CelesTrak, at most every few hours) and pass library (needs David's approval if new package).
- Hazard distance/direction for saved places from cell centre; polygon "covers or within 10 km" test.
- Banner copy, dismiss storage, corner note wording.
- Ship display (tags vs rows) and "last seen" ageing.

### Deferred Ideas (OUT OF SCOPE)
- Push notifications for warnings; flight/ship history or trails; radio scanner / audio link-outs.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| HAZ-01 | Fires, floods, incidents near David with distance and direction | Feed shape (Q1), stdlib geometry, `hazards` layer |
| HAZ-02 | Nearby warning raises a pre-empting banner | Level mapping, banner component, dismissal rule |
| HAZ-03 | Feed down/empty says so with age, never "all clear" | Feed-state item + layer status semantics |
| SKY-01 | Planes overhead: callsign, altitude, type | adsb.lol shape, budget, demand-gated polling |
| SKY-02 | Countdowns to visible ISS/bright passes | CelesTrak + `sgp4` (approval) pass algorithm |
| SKY-03 | Ships in Port Phillip: name, type, last seen | aisstream mechanics, **but service shuts down 2026-12-31** |
</phase_requirements>

## Summary

Three findings change the plan and need David's attention before planning is locked:

1. **aisstream.io shuts down on 2026-12-31 (UTC)** - stated on its own homepage and documentation page, fetched today [VERIFIED: aisstream.io/documentation and aisstream.io homepage, 2026-12-09]. That is 22 days away, David has no key, and a key could never be live-tested. No free replacement with Australian live coverage was found (AMSA real-time is restricted; VesselFinder/MyShipTracking are paid) [CITED: amsa.gov.au spatial data pages, WebSearch]. SKY-03 as written (D-06) cannot be delivered as a working live feed. Recommendation: build SKY-03 as a source-agnostic AIS store + parser + tags + honest "no source" state, with the aisstream adapter as a thin, fixture-tested first source, and raise the descope/self-receiver (RTL-SDR + AIS-catcher, receive-only, in the later radio phase) decision with David. See Open Question 1.
2. **adsb.lol now enforces 500 requests per day** per client (response header `x-ratelimit-limit: 500, 500;w=86400`, observed live) [VERIFIED: live probe 2026-12-09]. CLAUDE.md ("no stated limit") is outdated. Planes must be demand-gated and budgeted; fallback `opendata.adsb.fi` (1 req/s, personal non-commercial, same readsb JSON) works keyless [VERIFIED: live probe + README]. `airplanes.live` now returns 403 "Missing or invalid API key" [VERIFIED: live probe].
3. **Accurate satellite passes need SGP4.** `sgp4` (MIT, no dependencies, ~220 KB wheel) is not in the venv and needs David's approval. A stdlib-only fallback exists (J2-secular Kepler propagator, ~40 lines) with tens of seconds of error after a day; see Q3. `websockets` 17.4 IS already in the venv (pulled by `uvicorn[standard]`), so SKY-03 needs no new package [VERIFIED: `.venv/Lib/site-packages/websockets-17.4.dist-info`, `uv.lock`].

The VicEmergency feed is reusable but should get its own **polled** `hazards` provider (60 s) rather than piggy-backing on `vic_conditions`' per-cell fetch: hazards need the full feature list, a point-dependent query, and honest feed age. One extra GET per minute to a feed already polled; share the parse helper, not the cache.

**Primary recommendation:** Add providers `hazards` (polled, point-dependent, non-exact), `planes` (polled but demand-gated, exact + live-only), `satellites` (on_demand per cell, live-only, needs `sgp4`), `ships` (long-lived AIS task, live-only, no-key/source-offline state); add a `live_only` flag to `ProviderMeta` and a `point_dependent` publish path; add a HazardBanner above the OFF-GRID banner.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Fetch/parse VicEmergency, adsb, CelesTrak, AIS | API / Backend | - | Phone never calls third parties (HUD-10); keys server-side |
| Distance, bearing, covers-or-within-10 km | API / Backend | - | Cell-centre gate for pins must be enforced server-side |
| Warning level -> severity (red) | API / Backend | Browser (banner picks highest) | Closed table server-side; client trusts enum only |
| Pass prediction | API / Backend | - | CPU; never in `/api/profile` request path |
| Dead-reckoned plane position | API / Backend (query) | Browser glide | Server extrapolates from `gs/track`; client glides between frames (reuse vehicle glide) |
| Banner, dismissal, rows, tags | Browser | - | HUD rendering; dismissal in IndexedDB |
| Feed-age semantics | API / Backend (status/as_of) | Browser (wording) | Layer `status` + `as_of` already in contract |

## Standard Stack

### Core (no new package except `sgp4`)
| Library | Version | Purpose | Why |
|---------|---------|---------|-----|
| httpx (installed 0.28.1) + `providers/net.get_json` | - | adsb.lol/adsb.fi/CelesTrak/VicEmergency GET with size cap | Existing shared capped fetch [VERIFIED: codebase] |
| websockets (installed 17.4 in venv) | 17.4 | aisstream client | Already a transitive dep of `uvicorn[standard]`; recommend adding to `pyproject.toml` dependencies explicitly so it is not accidentally dropped [VERIFIED: uv.lock] |
| astral (installed 3.2) | 3.2 | observer sun elevation (darkness test) | Already used by `sun.py` [VERIFIED: pyproject] |
| stdlib `math`, `bisect` | - | haversine (exists in `geo.py`), bearing, point-in-polygon, segment distance, solar vector | No shapely (project decision) |
| **sgp4** | 2.27 (2026-07-03) | SGP4 propagation from CelesTrak OMM JSON | NEEDS DAVID'S APPROVAL. No dependencies; MIT [CITED: pypi.org/project/sgp4]; wheels: `py3-none-any` 123 KB, manylinux x86_64 cp311-abi3 218 KB [VERIFIED: PyPI JSON]; `omm.initialize(Satrec(), record)` loads CelesTrak JSON directly [CITED: pypi.org/project/sgp4]. Positions of the pure-Python build agree with reference SGP4 to 0.1 mm; TLE-model error is 1-3 km/day [CITED: same page] |

Alternatives considered:
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| sgp4 | skyfield 1.55 | Pulls numpy + jplephem + certifi; far heavier; rejected |
| sgp4 | stdlib J2-secular propagator | No dependency, but ~10 s/orbit error if J2 mean-motion terms are skipped, ~km-level if implemented; custom orbital code = maintenance risk. Use only if David declines sgp4 |
| adsb.fi fallback | OpenSky anonymous | OpenSky returns index arrays, no type/category, credit-limited; recommend NOT building it (probe worked: `states/all` bbox returned 200) |

**Installation (after approval):**
```bash
uv add sgp4==2.27            # approval needed
uv add websockets            # already installed transitively; make explicit
```

## Package Legitimacy Audit

slopcheck was not installed and installs are forbidden this session, so all packages are marked per fallback rules.

| Package | Registry | Age | Source Repo | slopcheck | Disposition |
|---------|----------|-----|-------------|-----------|-------------|
| sgp4 2.27 | PyPI (exists, 2026-07-03 release; no deps) | many years (Brandon Rhodes, also author of skyfield) | github.com/brandon-rhodes/python-sgp4 [ASSUMED] | not run | `[ASSUMED]` - planner must gate behind `checkpoint:human-verify` / David's approval |
| websockets 17.4 | already in `uv.lock` | - | - | n/a | Approved (already installed) |

**Packages removed:** none. **Flagged suspicious:** none known; sgp4 unverified by slopcheck only.

## Architecture Patterns

### System Architecture Diagram

```
VicEmergency events-geojson.json --60s poll--> hazards.refresh --> store("hazards","global": compact features + last_ok_ts)
                                                     |                      |
                                          touch event (point_dependent)     v
phone (GPS/pin cell centre) --/api/profile or SSE--> hazards.query(lat,lon): filter <=20 km, level->severity,
                                                     distance+bearing, banner flag, feed-state item --> Layer
adsb.lol (fallback adsb.fi) <--demand-gated poll, cell-centre, 15 nm-- planes.refresh <-- planes.query marks "viewed"
        --> store("planes", cell) --> planes.query(exact point): dead-reckon, <=15 km, cap, sort --> Layer (live only)
CelesTrak CATNR 25544/48274/20580 --each >=6 h, persisted--> store elements
        --> satellites.fetch_cell(cell) in thread: SGP4 scan 48 h --> store("satellites", cell) --> query reads passes
aisstream WS (long-lived task, key optional) --> AisStore {mmsi: pos+static} --> ships.query(bbox/live point) --> Layer
Layers --> assemble/stream (live_only gate) --> web: HazardBanner (top) / strip+drawer rows / map tags (blue)
```

### Recommended structure
```
server/shinigami/geo.py                 # + bearing_deg(), compass8(), point_in_polygon(), dist_to_polygon_m()
server/shinigami/providers/hazards.py   # feed parse + provider
server/shinigami/providers/planes.py    # readsb parse + provider (+ budget counter)
server/shinigami/providers/satellites.py# elements fetch + pass computation + provider
server/shinigami/providers/ships.py     # AisStore, message parse, provider, ws task
server/tests/fixtures/{vic_hazards,adsb_point,celestrak_gp,aisstream_*}.json
web/src/hazards.ts (+ ui/hazard-banner.ts, styles/banner.css additions)
```

### Q1. VicEmergency feed shape [VERIFIED: live probe 2026-12-09, 24 features, 50 KB]
- `FeatureCollection`; top-level `properties.conditions` (already used by `vic_conditions`). Each feature has `properties.feedType` = `incident` | `warning`.
- **Incidents** (`feedType=incident`): geometry `Point [lon,lat]`, except BOM `Met` incidents (e.g. Gale Warning, `sourceOrg AU/BOM`) which are `GeometryCollection` of `Polygon`s. Fields: `id`, `category1` (`Fire`, `Rescue`, `Accident / Rescue`, `Planned Burn`, `Tree Down`, `Hazardous Material`, `Other`, `Met`), `category2` (`Bushfire`, `Road Accident`, `Gale Wind`...), `status` (`Under Control`, `Not Yet Under Control`, `Safe`, `Responding`, `On Scene`, `Patrolled`, `Warning`, `Request For Assistance`, ...), `location` (free text), `sourceTitle`, `created`, `updated`, `size`/`sizeFmt`, `resources`. Planned burns: `category1 == "Planned Burn"` (`sourceFeed deeca-burns`).
- **Warnings** (`feedType=warning`, `sourceFeed cop-cap`): geometry is a `GeometryCollection` of `Point`s and `Polygon`s (observed 2 Points + 2 Polygons). `category1` is the **warning level**: observed `Advice` and `Community Update`. `category2` is the hazard class (`Met` for flood, `Fire`). `action` observed `Stay Informed`. `text` begins with `<LEVEL> - <EVENT> - <action>` (e.g. `ADVICE - RIVERINE FLOOD - Stay Informed`). `cap` is a stringified dict with `event`, `severity`, `urgency`, `senderName` (contact email present: never copy `cap`, `text`, `webBody`, `incidentFeatures`).
- **No Watch and Act or Emergency Warning was active at probe time**, so those level strings are `[ASSUMED]` (`category1 == "Watch and Act"` / `"Emergency Warning"`, text prefix `WATCH AND ACT - ` / `EMERGENCY WARNING - `). Parse defensively: normalise `category1`, fall back to the `text` prefix, and log (class only) any unknown warning level as severity 1 so an unknown never silently becomes "nothing". Add fixtures for the two assumed levels built from the observed Advice shape; flag in the plan that David should replace them with a recorded real one when one appears.
- Do NOT use `data.emergency.vic.gov.au/Show?pageId=getIncidentJSON` (200, 9 KB, different `results[]` schema, incidents only) - one feed is enough [VERIFIED].
- Display strings: never render `location`/`sourceTitle` unsanitised; cap to 60 chars, strip control chars, send as plain text; client uses `textContent`. Name the row from a closed table (`Grass fire`, `Flood warning`, ...) from `category1/category2`, using feed text only as the place suffix.

**Compact stored record:** `{id, feed, c1, c2, lvl, status, loc, upd(ts), pt:[lon,lat]|null, rings:[[ [lon,lat]... ]]|null}`; round to 5 dp; for incident Points `rings=null`. Total payload is far below the existing 2 MB cap (`get_json(..., 2_000_000)`).

**Levels:** `lvl_rank`: Emergency Warning 3, Watch and Act 2, Advice 1, other 0. `severity`: rank>=2 -> 3 (red), Advice -> 1, others 0; **Planned Burn forced 0**; Fire incident with status `Not Yet Under Control` -> 1; BOM `Met` incident severity 0 (not a Watch/Emergency).

**Distance/direction/covers (stdlib, in `geo.py`):**
```python
def bearing_deg(lat1, lon1, lat2, lon2):  # initial bearing, 0=N
    p1, p2, dl = map(math.radians, (lat1, lat2, lon2 - lon1))
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360
COMPASS = ("N","NE","E","SE","S","SW","W","NW")
def compass8(b): return COMPASS[int((b + 22.5) // 45) % 8]
# polygon: project to local metres around the observer (x=dlon*cos(lat0)*111320, y=dlat*110574),
# even-odd point-in-ring (ring 0 outer, rest holes) -> dist 0; else min point-to-segment distance.
```
Feature distance = 0 if any polygon covers the point ("here"); else min(distance to polygon edges, distance to Points). Bearing to the nearest point found. Accurate to metres at <=100 km; cost O(vertices) per query, negligible. Cull by lat/lon bbox before the ring loop.
`covers or within 10 km` = distance <= 10_000 (covers gives 0).

**Pins:** `assemble_profile` already feeds non-exact providers the cell centre. A 0.1 degree cell centre is up to ~7 km from the pin, so "within 10 km" is approximate for pins: document it; no widening (discretion). Hazards at Home are computed from the cell centre like every non-exact layer.

### Provider and gate changes (integration points)
- **`hazards` provider:** `tier="polled"`, `interval_s=60`, `stale_after_s=300`, `exact_location_only=False`. Problem: the runtime publishes polled layers via `_publish_layer(p,"global",0,0)` which calls `query(0,0)` for non-exact providers - wrong for a point-dependent layer. Fix: add `ProviderMeta.point_dependent: bool = False`; in `Runtime._publish_layer` treat `exact_location_only or point_dependent` as "publish a `touch` event". In `api/stream.py` touch branch compute the query point with a shared helper so pins get the cell centre unless the provider is exact: add `query_point(p, pin, lat, lon)` to `assemble.py` and use it in both places. [VERIFIED: runtime.py lines 108-117, stream.py touch branch, assemble.py].
- **`live_only` flag:** add `ProviderMeta.live_only: bool = False` and extend `assemble.exact_allowed(provider, pin, exact_ok)` to `return False` when `provider.meta.live_only and pin` (this single helper already gates `/api/profile`, SSE hello and SSE touch). Needed because `exact_ok = camera_ok()` is true for public camera-enabled saved places, so `exact_location_only` alone would leak planes to those pins, violating D-07. Planes and ships: `exact_location_only=True, live_only=True`. Satellites: `live_only=True` (cell-centre is fine for an observer-direction estimate). For on_demand `satellites`, the `ctx.runtime.request_cell` call in `assemble_profile` happens after the gate `continue`, so pins never trigger it [VERIFIED: assemble.py].
- **Client backstop:** extend `stripExactLayers` in `web/src/app.ts` (`isExactLayer`) with `planes`, `satellites`, `ships` so a cached/regressed payload never renders for a pin.
- **`/api/health`:** add `hazards: {age_s, state}`, `planes: {source, budget_left}`, `satellites: {elements_age_s}`, `ships: {state: no_key|connecting|ok|source_offline, age_s}`. Never include keys (existing verify.sh `env_no_secrets` pattern: extend with `AISSTREAM_API_KEY`).

### Q2. Planes [VERIFIED: live probes 2026-12-09]
- `GET https://api.adsb.lol/v2/point/{lat}/{lon}/{radius_nm}` -> `{msg, now(ms), total, ac:[...]}`; max 250 nm. 34 aircraft within 40 nm of the CBD = 17 KB.
- Fields to whitelist: `hex`, `flight` (callsign, **space-padded: strip**; absent for ~3%), `r` (registration), `t` (ICAO type e.g. `B738`, `A139`), `category` (`A1`..`A7`; **`A7` = rotorcraft/helicopter**; may be absent), `alt_baro` (feet, or the string `"ground"`), `lat`, `lon`, `gs` (knots), `track`, `seen_pos` (s), `squawk`, `emergency` (`none` or a value). Everything else ignored. **Never read `ownOp`, `year`, `dbFlags`** - adsb.fi v3 returns `ownOp`/`year` (owner/operator), forbidden by D-04.
- Convert server-side: `alt_m = round(alt_ft * 0.3048, -2)` (display `3,200 m`); skip `"ground"` and aircraft with no `lat/lon`. `dst`/`dir` are relative to the query centre (cell centre): recompute distance/bearing from the true point.
- **Rate limit:** `x-ratelimit-limit: 500, 500;w=86400` (500/day), remaining decrements per call [VERIFIED]. Design: **demand-gated polling.** `planes.query()` (threadpool) records `(cell, now)` in a lock-guarded dict and nudges when no data exists; `refresh()` (poll interval 60 s) fetches only cells viewed in the last 120 s (max 2), otherwise returns without any network call. Keep a rolling 24 h counter; stop at 450 and switch to adsb.fi; on 429/5xx/timeout also fall to adsb.fi. At 60 s cadence one hour of use costs 60 calls, so ~8 h continuous viewing per day fits the budget.
- **Privacy:** upstream query uses the **cell centre** (`snap_cell`) with radius 15 km + 8 km slack = 13 nm -> use 15 nm. Raw GPS never leaves the server.
- Between polls, `query()` dead-reckons: advance `lat/lon` by `gs*1852*(age)` along `track` (small-step flat-earth, age = now - fetched_at + seen_pos, capped 120 s); client glides with the existing `GLIDE_MS` vehicle code. Drop items older than 120 s (fade 90 s) like vehicles.
- Cap/order: at most **8** tags (`MAX_PLANES`); order helicopters (`category=="A7"` or type starts with `H` and not an airliner - use category only), then lowest altitude, then nearest. Emergency squawks (`7500/7600/7700` or `emergency != none`): add `detail.emergency=true` for the card; stays blue (D-04 palette).
- Route: not in the point response; lookup endpoint unverified -> omit ("type and route if known" = type only). [ASSUMED that no route is available.]
- Fallback endpoint verified: `https://opendata.adsb.fi/api/v3/lat/{lat}/lon/{lon}/dist/{nm}` -> same `ac[]` shape, `now` in ms [VERIFIED]; 1 req/s, personal non-commercial, cite adsb.fi [CITED: github.com/adsbfi/opendata README]. Failed requests (400/401/403/404/429) can trigger IP restriction, so no retry loops; use the runtime backoff.
- Attribution: "Aircraft: adsb.lol (ODbL)" and "adsb.fi" when the fallback is active.

### Q3. Satellites
- **Elements:** CelesTrak `https://celestrak.org/NORAD/elements/gp.php?CATNR=<n>&FORMAT=json` for ISS 25544, CSS Tianhe 48274, Hubble ("HST") 20580 [VERIFIED live: all three return JSON; `stations` group = 18 objects, `visual` = 156 objects/65 KB]. CelesTrak only refreshes GP data every ~2 h; as of 2026-03-26 it enforces **one download per data update**, and a repeat returns HTTP 403; 301/403/404 count toward a 50-per-2 h limit before IP firewalling [CITED: celestrak.org/NORAD/documentation/gp-data-formats.php]. Therefore: fetch each element set at most every **6 h**, **persist elements and fetch time in the SQLite store** (a redeploy restart must not re-download), stop on any non-200 and wait 2 h+. 3 requests per 6 h.
- **Pass algorithm (needs `sgp4`):** `omm.initialize(sat, record)`; scan next 48 h at 30 s steps (5,760 steps x 3 sats; C build is ms, pure Python < 1 s, so run in `asyncio.to_thread` inside `fetch_cell`, never in `query`). For each step: `e, r, v = sat.sgp4(jd, fr)` (TEME km) -> observer ECEF via GMST rotation (ignore polar motion/nutation: sub-km) -> topocentric elevation/azimuth. A **visible pass** needs: elevation >= 10 deg at some span, observer sun elevation <= -6 deg (`astral.sun.elevation`), and satellite sunlit (cylindrical Earth-shadow test using a Meeus low-precision solar vector, ~12 lines, 0.01 deg). Keep the maximal contiguous interval satisfying all three; peak elevation >= 20 deg (ISS/CSS) or >= 30 deg (HST, fainter) to count. Row: `target_ts` = start of the visible interval, `detail {dir: compass8(az at start), max_el, end_ts, duration_s}`. Magnitude is not computed (cheap proxy: sunlit + elevation + the three-object whitelist = "bright"); accuracy: TLE error 1-3 km/day -> a few seconds of timing and ~0.2 deg of direction [CITED: sgp4 docs for 1-3 km/day], so the countdown is trustworthy to ~10 s within 2 days; refetch every 6 h keeps this tighter.
- **Layer shape:** on_demand per cell, `ttl_s=900`, `stale_after_s=None` (computed), kind `environment`, `computed=True`. Next 1-3 passes; one row per satellite (soonest). While a pass is in progress the item expires at `target_ts` and drops out of `selectVisible`; acceptable (pass row shows `now` for the final frame via `approx`-style text is optional).
- **Without sgp4 (David declines):** J2-secular Kepler propagation from the OMM mean elements (use `MEAN_MOTION` directly for the anomaly rate plus J2 nodal/apsidal/mean-anomaly rates). Error is O(km) with J2 terms and O(100 s/day) without; not recommended for SKY-02's "countdown" promise. Never use skyfield.

### Q4. Ships - aisstream.io mechanics (for the adapter) [VERIFIED: aisstream.io/documentation]
- `wss://stream.aisstream.io/v0/stream`; first message within **3 s**: `{"APIKey": "...", "BoundingBoxes": [[[lat1, lon1], [lat2, lon2]]], "FilterMessageTypes": ["PositionReport", "ShipStaticData", "StandardClassBPositionReport"]}`. Re-subscribing replaces the subscription (max 1/s/connection). Limits: 3 connections per account and per IP; 25 message types. Binary frames of UTF-8 JSON. From Sept 2026 uncompressed connections have per-user bandwidth limits: `websockets.connect(..., compression="deflate")` (default permessage-deflate) [CITED: aisstream.io homepage].
- Port Phillip bbox (approx, covers the bay and Williamstown to Geelong approach): `[[-38.45, 144.2], [-37.75, 145.2]]` [ASSUMED; tune to taste]. One box = one connection.
- Envelope: `{MessageType, MetaData{MMSI, ShipName, latitude/longitude, time_utc...}, Message{<MessageType>: {...}}}`. `PositionReport` fields: `UserID, Sog, Cog, TrueHeading, Latitude, Longitude, NavigationalStatus, Timestamp`. `ShipStaticData`: `Name, Type (int ship-type code), CallSign, ImoNumber, Dimension, Destination` [VERIFIED: model field lists in page JSON]. Whether MetaData keys are `latitude` or `Latitude` and the `time_utc` format are not documented -> parse case-insensitively and use **our own receive time** for "last seen" [ASSUMED for MetaData keys]. Ship `Type` mapping: 20-29 WIG, 30 fishing, 31-32 towing, 35 military, 36 sailing, 37 pleasure, 40-49 high-speed, 50 pilot, 51 SAR, 52 tug, 60-69 passenger, 70-79 cargo, 80-89 tanker, 90+ other [ASSUMED from ITU-R M.1371 knowledge]; closed table to words, unknown -> `vessel`.
- State: in-memory `AisStore {mmsi: {lat, lon, sog, cog, name?, type?, seen_ts}}` (RAM only; prune > 30 min; no persistence, no history per deferred list). ShipStaticData arrives ~every 6 min, so name/type can lag: show `Vessel <mmsi>`? NO - do not show the MMSI as a name; show the type word until a name arrives. Ships are vessels, not people; do not display MMSI beyond tag id.
- Task: one long-lived `asyncio` task started in `main.py` lifespan beside `runtime.start()` when the key is set; reconnect with exponential backoff + jitter (30 s -> 15 min cap), single-flight, cancelled in `Runtime.stop`-equivalent shutdown. Log only provider id + exception class (existing rule). Key: `settings.aisstream_api_key: SecretStr | None` with `AliasChoices("AISSTREAM_API_KEY", "SHINIGAMI_AISSTREAM_API_KEY")` exactly like `epa_api_key`; call `.get_secret_value()` only when building the subscription string; never in health, logs or exceptions (httpx logging is already muted; websockets logger set to WARNING and no URL contains the key).
- States for `ships` layer: `no_key` (layer `pending`, summary item `detail.state="no_key"` -> row "Ships · no AIS key"), `connecting`, `ok`, `source_offline` (no message for > 10 min or repeated connect failure), and after 2026-12-31 the upstream will fail -> `source_offline`. Items: one per vessel within the bbox, nearest 8 as blue tags: `QUEEN ... · cargo · 3 min ago`; `last seen` aged client-side.
- Pin/Home: live-only gate as above.

### Q5. Banner and ranked strip [VERIFIED: offgrid-banner.ts, banner.css, rank.ts, app.ts]
- `bannerSlot` already hosts the red 48 px `OffgridBanner` (`.banner-slot.has-banner`). Add `ui/hazard-banner.ts` that mounts into the **same slot, prepended before** the OFF-GRID element, using the same pattern (hidden by default, `role="alert"`, `aria-live="assertive"` for the first appearance). Both can be visible; hazard on top. Height auto (two lines: `EMERGENCY WARNING · Bushfire · 4.2 km NE` and `updated 3m ago`), a >= 44 px **Dismiss** button; colours `--c-red/--c-on-red`; reuse `.banner-slot` CSS file, no inline styles (CSP `style-src 'self'`); text via `textContent` only.
- Banner source: from the `hazards` layer, items with `detail.banner===true` (server marks: feedType warning, rank>=2, distance<=10 km or covers). Show the highest rank, nearest tie-break, `+N more` suffix.
- Dismissal: idb-keyval key `hazard-dismissed:v1` = `{[itemId]: rank}`; banner hidden iff `dismissed[id] >= current rank`; a level rise (Watch -> Emergency) or a new id re-shows; prune entries whose ids vanished from the layer. Pure function `pickBanner(layer, dismissed)` in `web/src/hazards.ts` with unit tests; IndexedDB failure -> in-memory only (same try/catch pattern as `toggles.ts`).
- Strip: hazard items with `severity 3` are already red -> `isRed()` puts them first (red sort by `targetMs ?? now`, then severity). The banner duplicates slot 1 intentionally; no rank.ts change except exempting hazards from the `if (item.geom) continue` skip in `selectVisible` (add `item.layer === "hazards"` exception) because hazard items carry a point `geom` for the map AND need a row. Advice/incident rows: info rows, kind tag `hazard · <category>`, count-text `6.2 km NE`, age tag via existing `ageTag`.
- Toggles: see Q8.

### Q6. HAZ-03 semantics (existing contract)
- `Layer.status`: `pending` (never fetched), `fresh`, `stale` (age > `stale_after_s`=300), `error` (parse/fetch failed AND no prior data). `as_of` = time of last **successful parse** (not last attempt). On failure `refresh()` raises (runtime backoff) and keeps the previous payload.
- Always emit one feed item `haz:feed`, `detail {feed:true, state, count_near, age_s}`:
  - `ok`: `Hazards feed · N within 20 km · 2m old` (N may be 0 - wording `none listed within 20 km`, **never** "all clear"/"safe").
  - `empty`: parsed OK but the **statewide** feature list is empty (implausible; 24 today) -> `Hazards feed · empty · check VicEmergency` flagged as suspect, dim.
  - `stale`: `Hazards feed · 12 min old`; red **only if** stored last data had a banner-level warning near the point (keep items; they keep severity 3 and the banner persists with age).
  - `unavailable` (`pending`/`error`, no data): `Hazards feed · unavailable`.
- Client: dim drawer row from that item (`infoOnly`), plus a corner note in `Readouts` (new `hazardsNote(profile, now)` pure function alongside `cameraCountText`, only rendered when state != ok or count 0... always visible small text "Hazards · 3m"), added in the right column. No extra banner for staleness.
- Distinguish "layer pending because the app just opened" from "down": pending -> `loading` wording, not unavailable.

### Q7. Places / Home
- Hazards: non-exact -> cell centre for every pin incl. Home (existing assemble rule); allowed for pins per D-07.
- planes/satellites/ships: `live_only` (new gate) so pins never get them; search locations (`src=search`) are live and **do** get them if inside coverage: planes (any cell; upstream query is per viewed cell, fine), ships `out_of_coverage` outside the Port Phillip bbox (LayerStatus already has it), satellites any cell.

### Q8. Toggles (D-08) [VERIFIED: toggles.ts]
- Existing family `sky` = "Sun times and UV" (sun, uv_now, uv_window). Do **not** reuse it. Add `hazards` and `skybay` to `Family`, `FAMILIES`, `DEFAULT_TOGGLES` and `FAMILY_OF_LAYER` (`hazards: "hazards"`, `planes/satellites/ships: "skybay"`), plus `layers-sheet.ts` labels (`Hazards`, `Sky & bay`). `rowVisible` already exempts red rows; `visibleChips` n/a. The banner is rendered outside the toggle filter. Stored key `toggles:v1` is forgiving (unknown ignored; missing -> default on), so no migration is needed.
- Hazard *non-red* rows and map tags hide when the family is off; red ones still show (existing `isRed` path). The map tags for hazards need the same "red always shows" exemption (`applyToggles` removes whole layers, so keep red hazard items visible by letting the hazards layer through `applyToggles` and filtering non-red items in the map/rows layer, or by special-casing `hazards` in `applyToggles` to keep severity-3 items).

### Anti-Patterns to Avoid
- Calling adsb/CelesTrak/VicEmergency from `query()` or `/api/profile` (PLAT-04).
- Sending raw GPS to adsb.lol (use cell centre).
- Reusing `exact_location_only` alone for D-07 (camera-enabled public places pass the gate).
- Treating empty/failed hazards as an empty list; always emit the feed item.
- Reading `ownOp`, `year`, `cap`, `text`, `webBody`, `incidentFeatures` into payloads.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| SGP4 | custom orbit propagator | `sgp4` (after approval) | TLE theory has many perturbation terms |
| Capped fetch | new streaming code | `providers/net.get_json/get_capped` | Existing size cap |
| WebSocket client | raw sockets | `websockets` (installed) | Framing, deflate, ping |
| Secrets | plain str keys | pydantic `SecretStr` | existing pattern |
| Persistence | new DB | `Store.put_layer/get_layer` | elements survive restarts |
| Sun elevation | new solar model for darkness | `astral.sun.elevation` | already installed (still need a small solar vector for the shadow test) |

## Common Pitfalls
1. **CelesTrak 403 after redeploys:** in-memory-only element cache re-downloads at every restart; persist in `Store` and skip when < 6 h old. Warning sign: 403 in logs.
2. **Burning the 500/day adsb.lol budget** with an always-on poll; demand-gate and count.
3. **Polled non-exact layer published at (0,0):** the runtime would broadcast a wrong-location hazards layer; use the `point_dependent` touch path.
4. **`alt_baro == "ground"` is a string**; `flight` is padded; `category` and `squawk` can be missing.
5. **Assumed warning level strings** (Watch and Act, Emergency Warning) are unverified; unknown levels must default to a visible (severity 1) row, not be dropped.
6. **Polygon geometry in `GeometryCollection`**, not `Polygon`; BOM Met incidents are huge polygons over sea; cull by bbox first; points inside a polygon return 0.
7. **Feed text injection:** `location`, titles are untrusted; closed tables for names, length cap, `textContent`.
8. **aisstream shutdown on 2026-12-31:** do not hard-code it as the only source; a dead upstream must show `source_offline`, never an empty "no ships".
9. **Empty-means-safe:** a point with no hazards must still show the feed row (HAZ-03).
10. **Expired items vanish in `selectVisible`** (target_ts <= now) - keep hazard items value-only (`target_ts=None`) so they never expire mid-view.
11. **Stale cached profile on the phone showing planes** after a move: client strips for pins; planes `stale_after_s=120` dims them.

## Code Examples

Provider meta sketch (matches existing `ProviderMeta`):
```python
class HazardsProvider(Provider):
    meta = ProviderMeta(id="hazards", tier="polled", ttl_s=60, stale_after_s=300,
                        attribution="Incidents and warnings: VicEmergency",
                        interval_s=60, point_dependent=True)   # new field

class PlanesProvider(Provider):
    meta = ProviderMeta(id="planes", tier="polled", ttl_s=60, stale_after_s=120,
                        attribution="Aircraft: adsb.lol (ODbL)", interval_s=60,
                        exact_location_only=True, live_only=True)  # live_only is new
```
Gate change (assemble.py), shared by profile + SSE:
```python
def exact_allowed(provider, pin, exact_ok):
    if provider.meta.live_only and pin:
        return False
    return not (provider.meta.exact_location_only and pin and not exact_ok)
```
aisstream subscription:
```python
async with websockets.connect("wss://stream.aisstream.io/v0/stream", max_size=2**20) as ws:
    await ws.send(json.dumps({"APIKey": key.get_secret_value(),
        "BoundingBoxes": [[[-38.45, 144.2], [-37.75, 145.2]]],
        "FilterMessageTypes": ["PositionReport", "StandardClassBPositionReport", "ShipStaticData"]}))
    async for raw in ws:   # bytes
        handle(json.loads(raw))
```

## State of the Art

| Old | Current | Impact |
|-----|---------|--------|
| adsb.lol "no limit" (CLAUDE.md) | 500 req/day header | demand-gated polling |
| airplanes.live open | needs API key (403) | do not use |
| CelesTrak group polling | one download per update, 403 on repeat | persisted 6 h fetch |
| aisstream free stream | shuts down 2026-12-31 | SKY-03 source risk |

## Runtime State Inventory
Not a rename/refactor phase. Omitted.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Warning levels named `Watch and Act` / `Emergency Warning` in `category1` (and text prefix) | Q1 | Banner never fires; mitigated by text/`action` fallback + fixtures; confirm against a live recording |
| A2 | sgp4 repo/legitimacy (slopcheck not run) | Stack | Supply-chain; David approval + verify |
| A3 | aisstream MetaData key casing and `time_utc` format | Q4 | Parser misses fields; parse case-insensitive, use own receive time |
| A4 | ITU ship-type code table | Q4 | Wrong type words; closed table, unknown -> "vessel" |
| A5 | Port Phillip bbox coordinates | Q4 | Missing ships at edges |
| A6 | adsb.lol has no route data in point query | Q2 | Missing "route if known" only |
| A7 | HST visible threshold (30 deg) and ISS (20 deg) are sensible | Q3 | Too few/many passes; tune |
| A8 | adsb.fi v3 `now` is ms and 1 req/s holds for v3 | Q2 | Fallback only |

## Open Questions (RESOLVED)

1. **SKY-03 / aisstream shutdown (needs David).** Service ends 2026-12-31; David has no key; no free AU live source found. Options: (a) build the vertical slice anyway (parser, store, tags, states, fixtures) and ship it showing `source offline`; (b) descope SKY-03 to "not available", record a follow-up for a self-hosted AIS receiver (RTL-SDR + AIS-catcher on Proxmox, receive-only, unencrypted VHF broadcast, fits the radio constraint) in the radio phase; (c) (a) now with the AisStore designed so an AIS-catcher JSON/UDP source plugs in later. Recommendation: (c), time-boxed to one plan, with SKY-03 marked partial in REQUIREMENTS until a live source exists.
   - RESOLVED: David chose 'build ready, mark partial': source-agnostic ship store + fixtures, 'feed offline' state, SKY-03 partial -> CONTEXT D-09.
2. **Approve `sgp4==2.27`?** (see Package Audit). Without it SKY-02 degrades to an approximate stdlib propagator.
   - RESOLVED: David approved sgp4 (2026-12-09) -> D-10.
3. **Live recording of a Watch and Act / Emergency Warning** is unavailable now; plan on synthetic fixtures and ask David to save one real sample when one appears.
   - RESOLVED: synthetic fixtures; unknown levels default to a visible non-red row; save a real sample when one appears -> D-11.
4. **Plane budget:** confirm 60 s while viewing / 450 per day cap and adsb.fi as automatic fallback (personal use, attribution).
   - RESOLVED: demand-gated 60 s while viewed, 450/day cap, adsb.fi automatic fallback -> D-12.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| websockets | ships | yes (venv) | 17.4 | - |
| astral | passes | yes | 3.2 | - |
| sgp4 | SKY-02 | **no** | - | stdlib propagator (not recommended) |
| numpy/skyfield | - | not in venv | - | not needed |
| adsb.lol / adsb.fi / CelesTrak / VicEmergency | feeds | yes (probed 200 today) | - | adsb.fi for planes |
| AISSTREAM_API_KEY | ships | no | - | `no_key` state (and service ends 12-31) |

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Framework | pytest + pytest-asyncio + respx (server); vitest + happy-dom (web) |
| Config | `pyproject.toml` `[tool.pytest.ini_options]`; web vitest config |
| Quick run | `uv run pytest server/tests/test_hazards.py -x` / `npm --prefix web run test -- hazards` |
| Full suite | `uv run pytest && uv run ruff check . && npm --prefix web test && npm --prefix web run build` |

### Phase Requirements -> Test Map
| Req | Behavior | Type | Command | Exists |
|-----|----------|------|---------|--------|
| HAZ-01 | parse feed, <=20 km filter, distance+bearing, planned burn severity 0, polygon covers/edge distance | unit | `pytest server/tests/test_hazards.py` | Wave 0 |
| HAZ-02 | banner pick: rank>=2 within 10 km/covers, dismissal + re-show on rise | vitest | `vitest hazards.test.ts` | Wave 0 |
| HAZ-03 | ok/empty/stale/unavailable states, never "all clear" string, stale keeps red only if prior banner | unit + vitest | `pytest -k hazards_feed` | Wave 0 |
| SKY-01 | readsb parse whitelist (no ownOp), ground filter, cap/order, budget switch to adsb.fi, live_only gate | unit | `pytest server/tests/test_planes.py` | Wave 0 |
| SKY-02 | pass calc against a recorded OMM + known pass; elements persisted, no refetch < 6 h; 403 stops | unit | `pytest server/tests/test_satellites.py` | Wave 0 |
| SKY-03 | message parse, store aging, no_key state, key never in health/logs | unit | `pytest server/tests/test_ships.py` | Wave 0 |
| D-07/D-08 | pins get no planes/sats/ships; toggles families, red exempt | unit/vitest | `pytest -k live_only`, `vitest toggles.test.ts` | Wave 0 |

### Sampling Rate
- Per task: the matching quick command; per wave: full suite; phase gate: full suite green + `deploy/verify.sh`.

### Wave 0 Gaps
- [ ] fixtures: `vic_hazards.json` (from the live shape, plus synthetic Watch and Act / Emergency Warning), `adsb_point.json`, `celestrak_iss.json`, `aisstream_position.json`, `aisstream_static.json`
- [ ] `server/tests/test_{hazards,planes,satellites,ships}.py`; web `hazards.test.ts`, banner tests
- [ ] `test_nologging.py` extension: no key/coordinates in logs; `test_profile_readonly.py` extension: no network in `query`
- [ ] verify.sh checks (using `gq`): layers `hazards` present in the CBD profile; health has `hazards` age (`fail` if no data > 300 s after start, like `grid_fresh`); planes layer present for a live point and **absent** for every saved place (`live_only`); `env_no_secrets` pattern extended with `AISSTREAM_API_KEY`; `ships` state is one of `no_key|connecting|ok|source_offline` (skip, not fail, for `no_key`)

## Security Domain

### Applicable ASVS Categories
| Category | Applies | Control |
|----------|---------|---------|
| V2/V3 Auth/Session | no | Tailscale-only |
| V4 Access Control | yes | `live_only`/exact gates server-side + client strip |
| V5 Input Validation | yes | whitelist fields, closed name tables, size caps via `get_capped`, numeric range checks on lat/lon/alt, `textContent` only |
| V6 Cryptography | no | TLS via httpx/websockets defaults; `SecretStr` for key |
| V8 Data Protection / privacy | yes | cell-centre upstream queries, no owner/passenger/crew fields, no coordinates in logs |

### Known Threat Patterns
| Pattern | STRIDE | Mitigation |
|---------|--------|------------|
| Feed text XSS | Tampering | closed tables, length cap, `textContent`, CSP |
| Oversized upstream body | DoS | `get_capped` (hazards 2 MB, adsb 1 MB, CelesTrak 200 KB); ws `max_size` |
| Key leak (AISSTREAM) | Info disclosure | `SecretStr`, never in health/logs/exception text, verify.sh pattern |
| Location leak to third party | Info disclosure | cell centre only, no pin queries (live_only) |
| Upstream ban from retry storms | DoS | runtime backoff, CelesTrak 403 stop, adsb budget counter |

## Sources

### Primary (HIGH)
- Live unauthenticated probes 2026-12-09 (generic UA): emergency.vic.gov.au events feed; api.adsb.lol (headers, fields); opendata.adsb.fi v2/v3; api.airplanes.live (403); opensky bbox; celestrak.org gp.php (stations, visual, CATNR); PyPI JSON for sgp4/skyfield.
- https://aisstream.io/documentation and https://aisstream.io (shutdown notice, subscription, limits, model fields)
- https://celestrak.org/NORAD/documentation/gp-data-formats.php (update cadence, 403 policy)
- https://pypi.org/project/sgp4/ (omm, license, accuracy)
- https://github.com/adsbfi/opendata (rate limit, terms)
- Codebase: runtime.py, assemble.py, api/stream.py, providers/{base,net,vic_conditions,transit}.py, web rank/toggles/chips/model/app/readouts/offgrid-banner.

### Secondary (MEDIUM)
- WebSearch: AMSA spatial data pages (no free real-time), VesselFinder/MyShipTracking paid.

### Tertiary (LOW)
- Level names Watch and Act / Emergency Warning (training knowledge, unobserved); ITU type table; bbox.

## Metadata
**Confidence:** feeds/limits HIGH (probed); pass method MEDIUM-HIGH; hazard levels and AIS message details MEDIUM-LOW (assumed); SKY-03 deliverability LOW.
**Research date:** 2026-12-09. **Valid until:** 7 days for adsb/aisstream status, 30 days for the rest.

## Project Constraints (from CLAUDE.md)
- Python/FastAPI single worker; stdlib sqlite store; haversine, no shapely/pyproj; own asyncio runtime (no APScheduler).
- No upstream calls in `/api/profile`; phone never calls third parties; receive-only/legal; privacy (nothing identifying people).
- CSP `style-src 'self'`, no innerHTML, no CDN assets; self-hosted fonts.
- Keys only in `/etc/shinigami/.env`; GSD workflow; `deploy/verify.sh` uses `gq`.
