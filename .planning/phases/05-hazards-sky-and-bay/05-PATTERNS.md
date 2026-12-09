# Phase 5: Hazards, Sky and Bay - Pattern Map

**Mapped:** 2026-12-09
**Files analyzed:** 24 (new + modified)
**Analogs found:** 23 / 24 (only the sgp4 pass maths has no in-repo analog)

All paths are relative to the repo root. Line numbers were read on 2026-12-09. No coordinates, keys or `.env`/`places.toml` content are quoted.

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match |
|---|---|---|---|---|
| `server/shinigami/providers/base.py` (add `live_only`, `point_dependent`) | config/contract | n/a | itself (`exact_location_only` field, lines 25-28) | exact |
| `server/shinigami/assemble.py` (`exact_allowed`, new `query_point`) | service | request-response | itself, lines 99-125 | exact |
| `server/shinigami/runtime.py` (`_publish_layer` touch for `point_dependent`) | service | event-driven | itself, lines 103-120 | exact |
| `server/shinigami/api/stream.py` (touch branch uses `query_point`) | route | streaming (SSE) | itself, lines 54-73 | exact |
| `server/shinigami/geo.py` (+ bearing, compass8, polygon helpers) | utility | transform | itself (`haversine_m`, `snap_cell`) | role-match |
| `server/shinigami/providers/hazards.py` | provider | polled + point-dependent | `providers/water.py` (polled, honest state) + `providers/vic_conditions.py` (same feed, parse + Item mk) | role-match |
| `server/shinigami/providers/planes.py` | provider | polled, demand-gated, exact | `providers/transit.py` `TransitVehiclesProvider` (lines 484-560) | role-match |
| `server/shinigami/providers/satellites.py` | provider | on_demand + persisted elements | `providers/vic_conditions.py` (`fetch_cell` + `store.put_layer`) | role-match |
| `server/shinigami/providers/ships.py` (AisStore, parse, ws task) | provider | streaming (long-lived task) + key-optional | `providers/grid.py` key-optional (`has_key`, lines 167-190) + `transit_vehicles` item output | partial |
| `server/shinigami/settings.py` (`aisstream_api_key`) | config | n/a | `epa_api_key` (lines 30-33) | exact |
| `server/shinigami/main.py` (register providers, ws task in lifespan) | config | n/a | itself, lines 64-126 | exact |
| `server/shinigami/api/health.py` (hazards/planes/satellites/ships blocks) | route | request-response | itself, lines 30-51 (`water`, `grid`) | exact |
| `server/tests/test_{hazards,planes,satellites,ships}.py` | test | n/a | `server/tests/test_env_water.py`, `test_env_vic_conditions.py` | exact |
| `server/tests/fixtures/{vic_hazards,adsb_point,celestrak_iss,aisstream_*}.json` | fixture | n/a | `fixtures/vicemergency_events.json`, `melbourne_water.json` | exact |
| `server/tests/test_profile_readonly.py` / `test_nologging.py` (extend) | test | n/a | themselves | exact |
| `deploy/verify.sh` (new checks) | config | n/a | itself, lines 181-196 (`env_no_secrets`, `grid_fresh`), 219-244 (pin leak loop) | exact |
| `web/src/toggles.ts` (+ `hazards`, `skybay`) | utility | transform | itself, lines 7-24 | exact |
| `web/src/ui/layers-sheet.ts` (labels) | component | request-response | itself, line 13 (`sky: ["Sky", "Sun times and UV"]`) | exact |
| `web/src/app.ts` (`isExactLayer`, banner mount, toggle exemption) | controller | event-driven | itself, lines 112-118, 180, 268-279 | exact |
| `web/src/hazards.ts` (+ `hazards.test.ts`) | utility | transform | `web/src/offgrid.ts`/`toggles.ts` (idb-keyval try/catch) + `chips.ts` pure fns | role-match |
| `web/src/ui/hazard-banner.ts` | component | event-driven | `web/src/ui/offgrid-banner.ts` (lines 1-201) | exact |
| `web/src/styles/banner.css` (additions) | config | n/a | itself (lines 1-21) | exact |
| `web/src/rank.ts` / `model.ts` (hazard rows keep geom) | utility | transform | `model.ts` line 139 (`if (item.geom) continue`), `rank.ts` `isRed` | exact |
| `web/src/map/tags.ts` (plane/ship tags, blue) | component | streaming (glide) | `map/tags.ts` vehicle path (lines 21-29, 99-103, 429-440, 543-610) | exact |
| `web/src/ui/readouts.ts` (`hazardsNote`) | component | request-response | `cameraCountText` + `updateCameras` (lines 19-31, 211-219) | exact |

---

## Pattern Assignments

### Contract and gate changes (base.py, assemble.py, runtime.py, stream.py)

**`providers/base.py` ProviderMeta** (lines 17-28) - add two bool fields beside `exact_location_only`:
```python
@dataclass(frozen=True)
class ProviderMeta:
    ...
    interval_s: int | None = None
    # True: computed from the exact point; never run for server-held place pins
    exact_location_only: bool = False
    backoff_cap_s: int | None = None
    # NEW: live_only: bool = False        (never for any pin, D-13)
    # NEW: point_dependent: bool = False  (polled, but query() needs each phone's point)
```

**`assemble.py` gate** (lines 99-101) - single helper already used by profile, SSE hello and SSE touch:
```python
def exact_allowed(provider: Provider, pin: bool, exact_ok: bool) -> bool:
    """Shared fail-closed gate: exact-location layers never reach a pin unless allowed."""
    return not (provider.meta.exact_location_only and pin and not exact_ok)
```
Add `if provider.meta.live_only and pin: return False` first. Pins and Home are both `source == "pin"`; search is `source == "search"` (live, allowed).

**`assemble.py` query point** (line 125) - extract this one-liner to `query_point(p, pin, lat, lon)` and reuse in `stream.py`:
```python
qlat, qlon = (lat, lon) if (not pin or p.meta.exact_location_only) else (cell.lat, cell.lon)
```
The touch branch in `stream.py` (line 61) currently calls `p.query(ctx, lat, lon, ...)` with raw lat/lon: for a `point_dependent` non-exact provider on a pin this would leak the pin point. It must use `query_point`.

**`runtime.py` `_publish_layer`** (lines 103-111) - change the condition:
```python
if provider.meta.exact_location_only:
    bus.publish({"type": "touch", "provider": provider.meta.id})
    return
```
to `exact_location_only or point_dependent`. Without this, `hazards` is broadcast as `query(0,0)` (see lines 112-120 and the (0,0) call at 171 and 241).

**`api/stream.py` touch branch** (lines 54-73) - drop the `not p.meta.exact_location_only` skip for `point_dependent` providers:
```python
if ev.get("type") == "touch":
    p = next((x for x in providers if x.meta.id == ev.get("provider")), None)
    if p is None or not p.meta.exact_location_only:   # -> also allow point_dependent
        continue
    if not exact_allowed(p, location.source == "pin", exact_ok):
        continue
    try:
        layer = p.query(ctx, lat, lon, ctx.clock())    # -> use query_point(...)
    except Exception as exc:  # noqa: BLE001 - never break the stream
        log.warning("touch failed provider=%s err=%s", p.meta.id, type(exc).__name__)
        layer = Layer(id=p.meta.id, status="error", rev=int(ctx.clock()), as_of=None,
                      attribution=p.meta.attribution, items=[])
    yield ServerSentEvent(event="layer", data=layer.model_dump_json())
    continue
```

---

### `server/shinigami/providers/hazards.py` (provider, polled + point-dependent)

**Analogs:** `providers/vic_conditions.py` (same feed URL, imports, parse style) and `providers/water.py` (polled refresh that stores a row and keeps a `state` for health).

**Imports and constants** (`vic_conditions.py` lines 7-24):
```python
import asyncio, logging, re
from shinigami.geo import Cell, snap_cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.providers.net import get_json
from shinigami.schema import Item, Layer

URL = "https://emergency.vic.gov.au/public/events-geojson.json"
MAX_BYTES = 2_000_000
log = logging.getLogger("shinigami.vic_conditions")
```

**Refresh: network only here, store global row** (`water.py` lines 60-82; `store.put_layer(provider, cell, payload, ts)`):
```python
async def refresh(self, ctx):
    ...
    data = await get_json(ctx.http, URL, BODY_CAP, timeout=15)   # raises on failure -> runtime backoff
    ...
    ctx.store.put_layer("water", "global", found or {"unavailable": True}, now)
    self.state = "ok" if found else "unavailable"
    self.last_ts = now        # health reads provider.last_ts
```
For hazards: store `("hazards", "global")` with the compact record list from RESEARCH Q1 and `last_ok_ts`. On failure raise and keep the previous row (HAZ-03: `as_of` = last successful parse).

**Defensive parse, only enumerated fields** (`vic_conditions.py` lines 75-101): iterate `feed.get("features") or []`, `ft.get("properties") or {}`, read only whitelisted keys (`id, feedType, category1, category2, status, location, updated`). Never copy `cap`, `text`, `webBody`, `incidentFeatures`. Unknown level -> severity 1 plus `log.info("hazards: unknown level")` (class-only log, pattern at `vic_conditions.py` line 180).

**Item construction** (`vic_conditions.py` lines 160-173, `mk` helper): `Item(id=..., layer="hazards", group=..., name=<closed-table name>, verb=..., target_ts=None, kind="environment", severity=..., detail={...}, geom=..., fetched_at=fetched_at, stale_after_s=STALE_AFTER_S)`. Keep `target_ts=None` so rows never expire mid-view (RESEARCH pitfall 10). Point geom pattern from `transit.py` line 92: `geom={"type": "Point", "coordinates": [lon, lat]}`.

**Layer status** (`vic_conditions.py` lines 235-241 and `water.py` lines 98-105):
```python
return Layer(id="hazards",
    status="stale" if now - fetched_at > STALE_AFTER_S else "fresh",
    rev=int(fetched_at), as_of=fetched_at, attribution=ATTRIBUTION, items=items)
```
Pending branch (no row yet): `Layer(id=..., status="pending", rev=int(now), as_of=None, attribution=..., items=[])` (`water.py` lines 111-118). Always append the `haz:feed` item (state ok/empty/stale/unavailable) even when no incidents are near (HAZ-03).

**Meta:**
```python
meta = ProviderMeta(id="hazards", tier="polled", ttl_s=60, stale_after_s=300,
                    attribution="Incidents and warnings: VicEmergency",
                    interval_s=60, point_dependent=True)
```
`query()` is sync, store reads + distance math only (base.py docstring lines 1-6).

**Health fields:** `self.state`, `self.last_ts` like `WaterProvider` (`water.py` lines 55-58) so `health.py` can report `{"age_s", "state"}`.

---

### `server/shinigami/providers/planes.py` (provider, polled demand-gated, exact + live-only)

**Analog:** `TransitVehiclesProvider` (`providers/transit.py` lines 484-560): polled, `exact_location_only=True`, cache-only `query`, `Item` with `kind="transit_vehicle"`, `geom` Point, `detail` dict.

**Meta shape** (`transit.py` lines 484-494):
```python
meta = ProviderMeta(id="transit_vehicles", tier="polled", ttl_s=30, stale_after_s=VEH_STALE_AFTER_S,
    attribution=ATTRIBUTION, interval_s=30, exact_location_only=True, backoff_cap_s=DEP_BACKOFF_CAP_S)
```
Planes: `id="planes", ttl_s=60, stale_after_s=120, interval_s=60, exact_location_only=True, live_only=True`.

**Layer helper and cache-only query** (`transit.py` lines 500-515): a private `_layer(now, status, as_of, items)` and early returns `self._layer(now, "pending", None, [])`. Use `kind="aircraft"` (already in `ItemKind`, `schema.py` line 10).

**Demand-gating:** no in-repo analog for the "viewed" dict. Use `Provider.nudge_refresh` return-False semantics (`base.py` lines 51-58): when nobody viewed in the last 120 s, `refresh()` returns without a network call and `nudge_refresh` returns `False` so the runtime does not treat a no-op as recovery. `query()` records `(cell, now)` under a `threading.Lock` (query runs in the threadpool) and calls `ctx.runtime.nudge("planes")` (`runtime.py` lines 198-206, thread-safe).

**Fetch:** `get_json(ctx.http, f".../point/{cell.lat}/{cell.lon}/15", 1_000_000, timeout=10)` using the cell centre from `snap_cell` (`geo.py` lines 24-28), never raw GPS. Fallback to adsb.fi on 429/5xx/timeout/budget; no retry loops (runtime backoff handles it).

**Whitelist parse:** copy only `hex, flight, r, t, category, alt_baro, lat, lon, gs, track, seen_pos, squawk, emergency` (never `ownOp`, `year`, `dbFlags`).

---

### `server/shinigami/providers/satellites.py` (provider, on_demand, persisted elements)

**Analog:** `vic_conditions.py` on_demand shape (lines 104-137, 139-152).

**fetch_cell writes the layer row** (`vic_conditions.py` lines 126-137):
```python
async def fetch_cell(self, ctx, cell):
    parsed = await self._shared(ctx)          # shared fetch behind an asyncio.Lock + ttl
    ...
    ctx.store.put_layer("vic_conditions", cell.id, payload, ctx.clock())
```
`_shared` (lines 117-124) is the pattern for the element fetch: `async with self._lock:` return cache if younger than TTL, else fetch. For satellites, the cache must be the **SQLite store** (`put_layer("satellites", "elements:25544", record, ts)`) so restarts never re-download (CelesTrak 403 on repeats, D-10); TTL 6 h; on any non-200 stop for 2 h+. Run the 48 h SGP4 scan inside `await asyncio.to_thread(...)`.

**Query with pending branch and computed items** (`vic_conditions.py` lines 139-152; `transit.py` line 95 `computed=True`). Meta: `tier="on_demand", ttl_s=900, stale_after_s=None, live_only=True`. The `request_cell` call in `assemble_profile` (lines 142-158) is after the gate `continue`, so pins never trigger it.

**Sun elevation (darkness test):** reuse astral as in `providers/sun.py` (not read here; planner should open it for the `astral` call convention).

---

### `server/shinigami/providers/ships.py` (provider, long-lived task, key-optional, source-agnostic)

**Analogs:** `providers/grid.py` (key optional: `__init__(self, oe_key: str | None = None)` line 178, `has_key` property line 189, `last_ts`, `mix_source` attributes lines 185-186 that health reads) and `transit_vehicles` for Item output.

**Key wiring in main.py** (lines 64-66):
```python
air = AirProvider(settings.epa_api_key.get_secret_value() if settings.epa_api_key else None)
oe_key = settings.openelectricity_api_key
grid = GridProvider(oe_key.get_secret_value() if oe_key else None)
```
Ships: construct `ShipsProvider()` with a source-agnostic `AisStore`; start the aisstream ws task in `lifespan` only when `settings.aisstream_api_key` is set. Call `.get_secret_value()` only when building the subscription message.

**Lifecycle slot** (`main.py` lines 106-126): create the task next to `reload_task`, cancel and `await` with `contextlib.suppress(asyncio.CancelledError)` in the `finally` (copy the `reload_task` pattern, lines 114-121).

**States for the layer:** `no_key` / `connecting` / `ok` / `source_offline` exposed as `self.state` like `WaterProvider.state` (`water.py` line 57). Meta: `tier="computed"` (no polling; the ws task writes the in-memory `AisStore`), `exact_location_only=True, live_only=True`, `stale_after_s=120`. Items use `kind="vessel"` (already in `ItemKind`). `out_of_coverage` outside the bbox (already in `LayerStatus`, `schema.py` line 13).

**Backoff for the ws loop:** copy constants and jitter from `runtime.py` lines 16-18, 157-185 (`BACKOFF_BASE_S`, `BACKOFF_CAP_S`, `random.uniform(1 - JITTER, 1 + JITTER)`). Log provider id and exception class only (`runtime.py` line 177).

---

### `server/shinigami/settings.py` (config)

**Analog** (lines 30-40):
```python
epa_api_key: SecretStr | None = Field(
    None, validation_alias=AliasChoices("EPA_API_KEY", "SHINIGAMI_EPA_API_KEY")
)
```
Add `aisstream_api_key` identically with `AISSTREAM_API_KEY` / `SHINIGAMI_AISSTREAM_API_KEY`.

---

### `server/shinigami/api/health.py`

**Analog** (lines 30-35, 49-51):
```python
water = request.app.state.water
water_age = None if water.last_ts is None else max(0, int(now - water.last_ts))
...
"water": {"state": water.state, "age_s": water_age},
```
Register `app.state.hazards/planes/satellites/ships` in `main.py` (lines 132-138 pattern) and add blocks: `hazards: {age_s, state}`, `planes: {source, budget_left}`, `satellites: {elements_age_s}`, `ships: {state, age_s}`. Never include keys.

---

### `server/shinigami/geo.py` (utility)

**Analog:** same file. `haversine_m` (lines 9-14) uses `math.radians`; add `bearing_deg`, `compass8`, `point_in_ring`, `dist_to_polygon_m` as plain functions with the stdlib `math` import already present. Code is in RESEARCH Q1 (lines 147-156). Add small unit tests in a new `test_geo.py`.

---

### Server tests

**Analog:** `server/tests/test_env_water.py`.

**Fixtures/ctx pattern** (lines 1-24):
```python
FIX = json.loads((Path(__file__).parent / "fixtures" / "melbourne_water.json").read_text(encoding="utf-8"))
NOW = datetime(2026, 11, 30, 2, 0, tzinfo=UTC).timestamp()

def ctx_for(tmp_path):
    return ProviderContext(settings=None, clock=lambda: NOW,
                           store=Store(tmp_path / "w.db"), http=httpx.AsyncClient())
```
**respx refresh + query pattern** (lines 49-56): `@respx.mock`, `respx.get(URL).respond(200, json=FIX)`, `await p.refresh(ctx)`, `layer = p.query(ctx, 0, 0, NOW)`. Parametrized unknown-shape tests at lines 36-48.

**Existing live feed fixture:** `server/tests/fixtures/vicemergency_events.json` is the base for `vic_hazards.json` (add synthetic Watch and Act / Emergency Warning per D-11).

**Read-only/no-network and gate tests:** extend `test_profile_readonly.py` (its `_boom` socket stub, lines 8-10) for `query()` network-free; add a `live_only` test next to the existing exact/pin tests (`grep exact_allowed server/tests` found none, so tests for the gate are new; model them on `test_places.py`/`test_stream.py` fixtures).

---

### `deploy/verify.sh`

**Analog:** lines 181-196.
- `gq()` helper defined at line 13 (`grep "$@" >/dev/null`), use for every match (never `grep -q`).
- Secret pattern: line 185 `gq -iE 'EPA_API_KEY|OPENELECTRICITY_API_KEY|Bearer '` -> add `AISSTREAM_API_KEY`.
- Freshness: lines 193-196: `fail` if empty and uptime > 300 s, `skip` if just restarted, `fail` if age too old. Copy for `hazards_fresh` (threshold 300 s).
- Pin leak loop: lines 219-244 (`nocam_ids`, `cam_ids`, `gq -E 'cameras_|transit_|distance_m'`). Extend the pattern with `planes|satellites|ships` for every saved place body (all pins, including camera-enabled ones) and assert `"planes"` present for a live point.
- Ships: `skip` (not fail) when state is `no_key`.

---

### Web: `web/src/toggles.ts`

**Analog** (lines 7-24): extend `Family` union, `FAMILIES`, `DEFAULT_TOGGLES`, `FAMILY_OF_LAYER`:
```ts
export type Family = "cameras" | "transit" | "vehicles" | "radar" | "conditions" | "sky";
export const FAMILY_OF_LAYER: Record<string, Family> = {
  ...
  sun: "sky", uv_now: "sky", uv_window: "sky",
};
```
Add `"hazards" | "skybay"`; `hazards: "hazards"`, `planes/satellites/ships: "skybay"`. Do NOT reuse `sky`. `loadToggles` (lines 36-50) ignores unknown and defaults missing to on, so no migration. Red exemption lives in `rowVisible` (line 69: `isRed(row) || !isOff(...)`) and `visibleChips` (line 71); but `applyToggles` (lines 61-66) drops **whole layers**: special-case `hazards` there to keep severity-3 items (and the `haz:feed` item is non-red so it hides too, which is acceptable only if the corner note stays; planner decision).

**`ui/layers-sheet.ts`** line 13: add `hazards: ["Hazards", "Fires, floods and warnings"]`, `skybay: ["Sky & bay", "Planes, satellites and ships"]` in the same label table.

---

### Web: `web/src/app.ts` (backstop + banner mount)

**Backstop** (lines 112-118):
```ts
const isExactLayer = (id: string): boolean => id.startsWith("cameras_") || id.startsWith("transit_");
export function stripExactLayers(p: Profile): Profile { ... filter !isExactLayer ... }
```
Add `planes`, `satellites`, `ships` to `isExactLayer`. NOTE: `isExactLayer` is also used at lines 443 and 509 for camera-specific logic (`noCameraPlaces`, `camerasOff`): adding sky ids there changes those semantics. Planner should either split into `isPinStripped` (new) vs `isExactLayer`, or verify lines 380-509 still behave.

**Banner mount** (line 180): `const banner = new OffgridBanner(slots.bannerSlot, conn, wall);` -> mount `HazardBanner` into the same `slots.bannerSlot`, prepended before the OFF-GRID element, fed from the *unfiltered* profile (not `shown()`, which applies toggles at lines 268-279).

---

### `web/src/ui/hazard-banner.ts` (component)

**Analog:** `ui/offgrid-banner.ts`.

**Structure to copy** (lines 150-175): class with `root` div, `hidden = true`, `role`, `aria-live`, spans built with `document.createElement` + `textContent`, `slot.classList.add("has-banner")`, `slot.append(this.root)` (use `slot.prepend`). **No innerHTML** (CSP, CLAUDE.md).
```ts
this.root = document.createElement("div");
this.root.className = "offgrid-banner";
this.root.setAttribute("role", "status");
this.root.setAttribute("aria-live", "polite");
this.root.hidden = true;
```
Hazard banner: `role="alert"`, `aria-live="assertive"`, class `hazard-banner`, plus a >= 44 px Dismiss `<button type="button">`. Fade-out pattern (lines 188-201, `clearing` class + `FADE_MS` timeout). Per-tick refresh method (lines 177-182) for the "updated 3m ago" text; reuse `syncAgeText`-style formatting from lines 141-148.

**CSS:** copy `.offgrid-banner` block from `styles/banner.css` lines 1-21 (red `var(--c-red)` / `var(--c-on-red)`, `[hidden]{display:none}`, reduced-motion guard); height `auto` for two lines. No inline styles (CSP `style-src 'self'`).

**Dismissal store:** idb-keyval `hazard-dismissed:v1` with the try/catch-ignore pattern from `toggles.ts` lines 36-58 (`get`/`set` in try, fall back to in-memory). Pure `pickBanner(layer, dismissed)` in `web/src/hazards.ts`, tested like `toggles.test.ts`.

---

### Web: `rank.ts` / `model.ts` (hazard rows)

`model.ts` line 139: `if (item.geom) continue; // positioned items live on the map (D-14)` skips rows for geom items. Add `&& item.layer !== "hazards"` so hazard Points keep a row AND a map tag. Red ordering is already correct in `rankStrip` (`rank.ts` lines 99-111: `isRed` rows first via `row.item.severity === 3` at line 78). No rank.ts change required beyond tests.

---

### Web: `web/src/map/tags.ts` (plane/ship tags, blue)

**Analog:** the vehicle path in the same file.
- Constants (lines 21-29): `MAX_VEHICLES = 8`, `GLIDE_MS = 1000`, `JUMP_M = 500`, `FADE_AFTER_S = 120`, `REMOVE_AFTER_S = 180`.
- `TagIcon` union (lines 44-52) and `TagCand.prio` (line 62): add `plane`, `ship`, `hazard` icons; planes/ships share the vehicle budget logic (lines 99-103, 131) or get their own cap of 8 (`MAX_PLANES`).
- Vehicle filter/age-out (lines 429-440): `.filter((l) => l.item.layer === "transit_vehicles" && !this.tooOld(l.item, now))`; generalise to planes (drop after 120 s, fade 90 s).
- Glide (`syncVehicle` 568-577, `moveVehicle` 579-610): reuse for planes; ships glide too (slow) or just jump.
- Card content: `cardContent` per layer at lines 267-271 (`CAMERA_DESC`/`VEHICLE_DESC` selected by `item.layer`); add plane/hazard descriptors. Labels via `textContent`, blue palette not red (CONTEXT carried-forward).
- Hazard map tags: red only for severity 3, and they bypass the toggle (see toggles section).

---

### Web: `web/src/ui/readouts.ts` (`hazardsNote`)

**Analog** (lines 19-31 pure text fn; 211-219 DOM update with equality guards):
```ts
export function cameraCountText(profile: Profile | null): { num: string | null; rest: string } {
  const layer = profile?.layers["cameras_cctv"];
  const summary = layer?.items.find((i) => i.detail?.["summary"] === true);
  if (!layer || layer.status === "pending" || !summary) return { num: null, rest: "Cameras · not loaded yet" };
  ...
}
// update: if (this.camRest && this.camRest.textContent !== t.rest) this.camRest.textContent = t.rest;
```
Add `hazardsNote(profile, now)` pure fn reading the `haz:feed` item `detail.{state,age_s,count_near}`; wording never "all clear"/"safe"; pending says "loading", not "unavailable" (RESEARCH Q6). Test next to `readouts.test.ts`.

---

## Shared Patterns

### Cache-only `query`, network only in `refresh`/`fetch_cell`
**Source:** `providers/base.py` lines 1-6, 44-62. **Apply to:** all four new providers. Network calls go through `providers/net.py` `get_json`/`get_capped` (lines 73-87): `await get_json(ctx.http, URL, cap, timeout=..., **kw)`. Caps: hazards 2 MB, adsb 1 MB, CelesTrak 200 KB.

### Cell centre for anything leaving the server or going to non-exact layers
**Source:** `geo.py` `snap_cell` (lines 24-28); `assemble.py` line 125. **Apply to:** planes upstream query, `query_point` helper, hazards on pins.

### Log provider id + exception class only
**Source:** `runtime.py` lines 177, 251, 279; `assemble.py` lines 129-132. **Apply to:** all providers and the ships ws task. `httpx` logger is muted (`main.py` line 43); mute `websockets` the same way.

### Layer status semantics
**Source:** `vic_conditions.py` lines 142-150 (pending), 235-241 (fresh/stale); `water.py` lines 98-105. Error path in `assemble.py` lines 129-140 (status `error`, items `[]`).

### Secrets
**Source:** `settings.py` lines 24-40 (`SecretStr`, `AliasChoices`); `main.py` lines 61-66 (`.get_secret_value()` only at construction). `deploy/verify.sh` line 185 pattern check.

### Store persistence
**Source:** `store.py` `get_layer` / `put_layer` (lines 46, 66), `("provider", "global" | cell.id)` keys. Satellites elements and hazards payload use it.

### Untrusted feed text
No existing analog beyond "enumerated fields only" (`vic_conditions.py` module docstring lines 3-4). New: closed name tables, 60-char cap, strip control chars server-side; `textContent` client-side (as all of `offgrid-banner.ts`).

---

## No Analog Found

| File / Part | Role | Data Flow | Reason |
|---|---|---|---|
| SGP4 pass scan (inside `satellites.py`) | utility | transform | No orbital or topocentric maths in repo; use RESEARCH Q3 (sgp4 `omm.initialize`, Meeus solar vector, cylindrical shadow). |
| aisstream websocket client (inside `ships.py`) | provider | streaming | No websocket client exists; only the runtime backoff constants and `main.py` task lifecycle are reusable. Use RESEARCH Q4 snippet. |
| Demand-gated "viewed" tracker (planes) | provider | event-driven | No in-repo equivalent; build on `Runtime.nudge` + `nudge_refresh` returning `False`. |
| Rolling 24 h request counter (planes budget) | utility | batch | New; keep in-memory in the provider (`deque` of timestamps). |

## Planner traps found while mapping

1. `stream.py` touch branch (line 61) passes raw lat/lon, and its guard (line 56) skips non-exact providers: both must change together for `hazards` or pins leak/never update.
2. `app.ts` `isExactLayer` is shared with camera-off logic (lines 443, 509); do not simply append sky layer ids.
3. `applyToggles` removes whole layers; red-always-shows for hazards needs a special case there, not only in `rowVisible`.
4. `model.ts` line 139 hides geom items from the drawer; hazards need an exception.
5. `exact_ok` is true for camera-enabled public pins, so `exact_location_only` alone does not satisfy D-07; `live_only` is mandatory.

## Metadata

**Analog search scope:** `server/shinigami/**`, `server/tests/**`, `deploy/verify.sh`, `web/src/**`
**Files read:** about 20 (providers base/net/vic_conditions/water/transit(part)/grid(grep), runtime, assemble, stream, health, main, settings, geo, schema, toggles, rank, offgrid-banner, banner.css, tags.ts(part), readouts.ts(part), test_env_water)
**Pattern extraction date:** 2026-12-09
