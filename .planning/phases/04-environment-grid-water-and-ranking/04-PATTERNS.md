# Phase 4: Environment, Grid/Water and Ranking - Pattern Map

**Mapped:** 2026-11-20
**Files analyzed:** 28 (new or modified)
**Analogs found:** 26 / 28 (no analog: radar PNG proxy-with-frame-cache, nemweb zip parser)

All paths relative to repo root. Line numbers refer to the files as read on 2026-11-20.

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match |
|---|---|---|---|---|
| `server/shinigami/providers/weather.py` | provider (on_demand) | request-response, per-cell | `providers/uv_window.py` | exact |
| `server/shinigami/providers/air.py` | provider (on_demand) + source seam | request-response, per-cell | `providers/uv_window.py` (+ `transit/service.py` no_key seam) | exact |
| `server/shinigami/providers/vic_conditions.py` | provider (on_demand) | request-response, per-cell, shared 60 s parse cache | `providers/uv_window.py` | role-match |
| `server/shinigami/providers/radar.py` | provider (polled) | file-I/O, batch poll | `providers/arpansa.py` | role-match |
| `server/shinigami/providers/grid.py` | provider (polled) + source seam | batch, zip/CSV parse | `providers/arpansa.py` | role-match |
| `server/shinigami/providers/water.py` | provider (polled, daily) | batch, fail-soft | `providers/arpansa.py` | role-match |
| `server/shinigami/api/radar.py` | route | file-I/O (bytes out) | `api/tiles.py` | role-match |
| `server/shinigami/providers/arpansa.py` (modify) | provider | polled | itself (set severity from `band`) | exact |
| `server/shinigami/main.py` (modify) | config/wiring | - | itself (provider list, router include) | exact |
| `server/shinigami/settings.py` (modify) | config | - | `ptv_key` field | exact |
| `server/shinigami/api/health.py` (modify) | route | request-response | itself | exact |
| `deploy/verify.sh` (modify) | deploy check | request-response | transit block lines 129-157 | exact |
| `server/tests/test_weather.py`, `test_air.py`, `test_vic_conditions.py`, `test_grid.py`, `test_radar.py`, `test_water.py` | test | - | `tests/test_arpansa.py`, `tests/test_uv_window.py` | exact |
| `server/tests/fixtures/*` (recorded or schema-derived) | fixture | - | `tests/fixtures/uvvalues.xml`, `open_meteo_uv.json` | exact |
| `web/src/rank.ts` (+ test) | model (pure) | transform | `web/src/model.ts` (`selectVisible`, `departureRows` sort) | role-match |
| `web/src/model.ts` (modify) | model | transform | itself (`kindTag`, `selectVisible`) | exact |
| `web/src/chips.ts` (+ test) | model (pure) | transform | `ui/disruption-sheet.ts` `disruptionRows` / `disruptionReadout` | role-match |
| `web/src/toggles.ts` (+ test) | store + pure filter | CRUD (idb) | `web/src/store.ts` + `app.ts` `stripExactLayers` | role-match |
| `web/src/ui/chips-row.ts` | component | event-driven (tap) | `ui/readouts.ts` (disruption button) | role-match |
| `web/src/ui/layers-sheet.ts` | component (bottom sheet) | event-driven | `ui/location-sheet.ts`, `ui/disruption-sheet.ts` | exact |
| `web/src/ui/conditions-sheet.ts` | component (bottom sheet) | request-response (render-only) | `ui/disruption-sheet.ts` | exact |
| `web/src/ui/readouts.ts` (modify `cornerRows`) | component | transform | itself | exact |
| `web/src/ui/next-list.ts` (modify: `~` prefix, env row labels) | component | transform | itself | exact |
| `web/src/ui/shell.ts` (modify: chip slot, layers button slot) | component | - | itself | exact |
| `web/src/app.ts` (modify: toggles, rank, 5-min refetch) | controller | event-driven | itself | exact |
| `web/src/map/map.ts` (+ new `map/radar.ts`) radar image source | map layer | streaming/refresh | `map/map.ts` existing layer add/update | role-match (not read) |
| `web/src/types.ts` (modify if `family`/band typing added) | types | - | itself | exact |
| `deploy/UAT-DEVICE.md` (modify: radar CSP check) | doc | - | itself | exact |
| `web/src/styles/*.css` (chip row, switch) | style | - | `styles/location.css`, `hud.css` | role-match |

## Pattern Assignments

### Server on_demand providers: `weather.py`, `air.py`, `vic_conditions.py`

**Analog:** `server/shinigami/providers/uv_window.py` (149 lines). Copy structure wholesale: `ProviderMeta` tier `on_demand`, `fetch_cell` does the only network call, stores raw arrays; `query` is sync, derives items relative to `now`.

**Imports + constants** (lines 7-26):
```python
import httpx
from shinigami.geo import Cell, snap_cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.schema import Item, Layer

URL = "https://api.open-meteo.com/v1/forecast"
TTL_S = 10800
ATTRIBUTION = "Weather data by Open-Meteo.com (CC BY 4.0)"
```

**Meta** (lines 57-64): `tier="on_demand", ttl_s=..., stale_after_s=..., attribution=ATTRIBUTION`. Do NOT set `exact_location_only` (that flag blocks pins entirely; see `base.py` line 26 and `assemble.py` line 14). Per RESEARCH: weather ttl 600, vic_conditions ttl 600 / stale 1800, air ttl 3600.

**fetch_cell core + fail handling** (lines 66-98): send only `cell.lat, cell.lon`; `timeout=10`; catch `(httpx.HTTPError, KeyError, ValueError, TypeError)`; on first failure with no stored row, write a fallback payload (UV writes an estimate) then `raise` so the runtime sees the failure. For weather/air there is no estimate: just `raise` and leave the layer pending/stale.
```python
params = {"latitude": cell.lat, "longitude": cell.lon, "hourly": "...",
          "timezone": "UTC", "timeformat": "unixtime"}
try:
    r = await ctx.http.get(URL, params=params, timeout=10)
    r.raise_for_status()
    ...
except (httpx.HTTPError, KeyError, ValueError, TypeError):
    ...
    raise
ctx.store.put_layer("uv_window", cell.id, {...payload...}, ctx.clock())
```

**query pattern** (lines 100-149): `snap_cell(lat, lon)` -> `ctx.store.get_layer(id, cell.id)` -> `None` returns `Layer(status="pending", rev=int(now), as_of=None, items=[])`; otherwise compute `stale = age > TTL`, build `Item(...)` with `kind="environment"`, `group=<layer id>`, `detail={...}`, `fetched_at`, `stale_after_s`; return `Layer(status="stale" if stale else "fresh", rev=int(fetched_at), as_of=fetched_at, ...)`. Item ids are stable per `(layer:verb:date)`; for rain use `weather:rain_start` / `weather:rain_end` so the client `best` map dedupes by `layer|group`.

**Phase 4 deltas to apply on top of the analog:**
- Rain run: use the RESEARCH "Rain run" snippet inside `query` (relative to `now`, emit nothing when dry for 3 h, `detail.approx=True` so client adds `~`).
- Item.severity: 0 normal, 1 above-normal blue, 3 red; add `detail.band` (closed server-side enum string) and `detail.display` (see arpansa below for the `display` convention).
- Never echo Open-Meteo response lat/lon (grid snap, Pitfall 10); `vic_conditions` payload must not hold cell id/coords (district name only).
- `vic_conditions`: shared module-level 60 s parsed-feed cache across cells; resolve district via nearest-centroid in `fetch_cell`; keep `# shortcut: nearest-centroid, replace with real district polygons if David travels outside Melbourne`.
- `air.py`: `AirSource` Protocol with `OpenMeteoAirSource` now, `EpaAirSource` selected only when `settings.epa_api_key` set (see Settings below); mark fixture `# fixture is a guess; replace with a recorded response when the key arrives`; `detail.source = "model"`.

---

### Server polled providers: `radar.py`, `grid.py`, `water.py`

**Analog:** `server/shinigami/providers/arpansa.py` (94 lines). Polled global feed: `refresh()` is the only network call and writes `put_layer(id, "global", payload, ts)`; `query()` ignores lat/lon.

**Meta** (lines 41-49):
```python
meta = ProviderMeta(
    id="uv_now", tier="polled", ttl_s=300, stale_after_s=STALE_AFTER_S,
    attribution="UV data courtesy of ARPANSA", interval_s=300,
)
```
Add `backoff_cap_s=...` for flaky upstreams (`base.py` line 28). Intervals per RESEARCH: radar 300, grid 120 (listing is 125 KB, Pitfall 8), water 21600.

**refresh** (lines 51-57):
```python
async def refresh(self, ctx: ProviderContext) -> None:
    r = await ctx.http.get(URL, timeout=10)
    r.raise_for_status()
    idx, utc_ts, _ = parse_arpansa(r.content)
    ctx.store.put_layer("uv_now", "global", {...}, utc_ts)
```
Errors propagate (no swallow): `tests/test_arpansa.py` lines 90-101 assert the previous reading survives a failed refresh. Keep that contract.

**Pure parser separated from I/O** (lines 14-26): `parse_arpansa(content: bytes) -> tuple` is pure and unit-tested against a fixture. Do the same: `parse_dispatchis(zbytes)` (use the header-driven RESEARCH snippet, NEM_TZ fixed UTC+10), `parse_loop_page(html)` for radar frame names, `parse_water(json)` tolerant of unknown shape.

**Single global item + stale** (lines 59-94): `row is None` -> pending Layer; else `stale = now - ts > STALE_AFTER_S`. For grid rows set `detail.info_only=True`, severity 0, `target_ts=SETTLEMENTDATE` only on `grid:price`; value-only rows `grid:mix`, `grid:solar` use `detail.display` and `target_ts=None` like `uv_now` (line 82: `detail={"display": f"{idx:g} · {band(idx)}", ...}`).

**Key-optional seam:** `transit/service.py` line 24 `self.ptv_state: str = "idle" if self._creds else "no_key"`, surfaced in the item via `detail={"summary": True, "ptv": self.service.ptv_state}` (`providers/transit.py` line 128) and in `/api/health`. Copy this shape for `GridSource` (OE key) and `AirSource` (EPA key): a state string `no_key|idle|ok|error`, never the key.

**Radar specifics (no direct analog):** radar item has no `geom` so the drawer ignores it (`selectVisible` skips `item.geom` rows only; the radar item must also be excluded from drawer rows: give it `detail.overlay=True` and filter it out in `selectVisible`). Keep latest 2 frames as bytes in a module/object attribute, not the store payload; store `{frame_ts, bounds}` in `put_layer`.

---

### `server/shinigami/api/radar.py` (route, file-I/O)

**Analog:** `server/shinigami/api/tiles.py` (45 lines). Same shape: `APIRouter`, constant cache-header strings, `request.app.state.<store>`, 404/503 handling, `Response(content=..., media_type=..., headers={"Cache-Control": IMMUTABLE})`.

**Pattern** (lines 3-38):
```python
router = APIRouter()
IMMUTABLE = "public, max-age=31536000, immutable"
UNAVAILABLE = "no-store"

@router.get("/tiles/{z}/{x}/{y}.mvt")
def tile(request: Request, z: int = Path(ge=0, le=15), ...) -> Response:
    # No logging here: tile coordinates reveal location.
    store = request.app.state.tiles
    ...
    return Response(content=data, media_type="application/x-protobuf",
                    headers={"Content-Encoding": "gzip", "Cache-Control": IMMUTABLE})
```
Use `media_type="image/png"`, route `/api/radar/{frame_ts}.png` with `frame_ts: str = Path(pattern=r"^\d{12}$")`, unknown ts -> `HTTPException(404)`. Set `Cache-Control: public, max-age=86400, immutable` explicitly: `main.py` lines 128-130 only adds `no-store` for `/api/` when no Cache-Control is present. Register with `app.include_router(radar.router)` next to `tiles.router` (main.py line 143) and add `radar` to the import on line 13.

---

### `server/shinigami/main.py`, `settings.py`, `api/health.py` (wiring)

**main.py:** append providers to the list at lines 57-67 (new providers take no constructor args unless sharing a service); `CSP` (lines 38-42) already allows same-origin `img-src 'self' data:`; do not add `blob:` (verify.sh asserts that).

**settings.py** (lines 23-29), copy for `EPA_API_KEY` and `OPENELECTRICITY_API_KEY`, optional `SecretStr`, un-prefixed alias, read only from `/etc/shinigami/.env`:
```python
ptv_key: SecretStr | None = Field(
    None, validation_alias=AliasChoices("PTV_KEY", "SHINIGAMI_PTV_KEY")
)
```

**health.py** (lines 29-40): extend the returned dict with a status per new layer (loaded/age/state only; never keys, never coordinates), e.g. `"grid": {"age_s": ..., "oe": "no_key|ok|error"}`, `"radar": {"age_s": ...}`, `"water": {"state": ...}`.

---

### `deploy/verify.sh` (modify)

**Analog:** transit block, lines 129-157. Use the `gq` helper (line 13: `gq() { grep "$@" >/dev/null; }`) and never `| grep -q`. Pattern:
```bash
tptv="$(printf '%s' "$hbody" | sed -n 's/.*"ptv" *: *"\([a-z_]*\)".*/\1/p' | head -n1)"
case "$tptv" in
  no_key) skip transit_ptv "PTV key not set" ;;
  ok|idle) pass transit_ptv ;;
  error) fail transit_ptv "PTV state error" ;;
  *) fail transit_ptv "health has no ptv state" ;;
esac
if printf '%s\n%s' "$hbody" "$tbody" | gq -iE 'signature=|devid|timetableapi'; then fail ...
```
Add per-layer checks (`weather`, `air`, `vic_conditions`, `radar`, `grid`, `water` present in `/api/profile`; radar PNG route returns `image/png` with `immutable`; no key-material pattern for `EPA`/`OPENELECTRICITY` in health/profile). Use the same fixed CBD test point already in the block; do not print bodies.

---

### Server tests + fixtures

**Analog:** `server/tests/test_arpansa.py`. Reuse verbatim:
```python
def ctx_for(tmp_path, now):
    return ProviderContext(settings=None, clock=lambda: now,
                           store=Store(tmp_path / "a.db"), http=httpx.AsyncClient())

@respx.mock
async def test_refresh_and_query(tmp_path):
    respx.get(URL).respond(200, content=make_xml())
    ctx = ctx_for(tmp_path, SYN_TS + 60)
    p = ArpansaUvProvider(); await p.refresh(ctx)
    layer = p.query(ctx, -37.8, 144.9, SYN_TS + 60)
```
Also copy: pending test (`test_pending`), stale-at-`stale_after_s+1` assertion (line 72), failure-keeps-previous-reading test (lines 90-101). For on_demand, mirror `tests/test_uv_window.py` (fixture `fixtures/open_meteo_uv.json`). Frozen-clock test at an AEDT instant for the NEM UTC+10 pitfall (Pitfall 1). Fixtures live in `server/tests/fixtures/`; recorded (Open-Meteo, VicEmergency conditions subset, DispatchIS zip, radar loop page, tiny PNG) or schema-derived for EPA/Melbourne Water, clearly marked as guesses. Do not commit real coordinates in fixtures beyond the snapped test points already used.

---

### `web/src/model.ts` (modify) and `web/src/rank.ts` (new)

**Analog:** `web/src/model.ts` itself. Extension points:

**RowVM** (lines 5-29): add optional `family?`, `sev?: 0|1|3`, `infoOnly?`, `actionMs?` (RESEARCH Q8).

**kindTag** (lines 39-42): add `weather`, `rain`, `air`, `fire`, `asthma`, `grid`, `water` entries:
```ts
function kindTag(layer: string): string {
  if (layer === "uv_now" || layer === "uv_window") return "uv";
  return layer;
}
```

**selectVisible urgency (Pitfall 2)** (lines 62-85): `urgent` is set for any timed row under 15 min and `soonestUrgent`/`isFirst` pick the first such row; skip `item.detail?.info_only === true` rows in both `urgent` (line 77) and the `rows.find` calls (lines 82, 84), plus a unit test. Also skip `detail.overlay === true` (radar) in the loop at lines 50-53, where summary rows are already skipped:
```ts
if (item.detail && item.detail.summary === true) continue;
```

**Transit helpers to reuse in rank.ts:** `RowVM.transit`, `leaveNowRed` (line 189), `warn` (0|1|3, line 27), `leaveIn` computed in `departureRows` (lines 164-165). `rank.ts` is a pure `rankStrip(rows, nowMs, toggles): RowVM[]` called between `selectVisible` and `list.update`; follow `departureRows`' comparator style (lines 193-195):
```ts
const rank = (a: Cand, b: Cand): number =>
  Number(a.vm.missed) - Number(b.vm.missed) || (a.vm.targetMs as number) - (b.vm.targetMs as number);
```
Tiers per D-10..D-12 (red slot 1; transit cap 2 via `STRIP_SLOTS = 4` and overflow list; stable tie-break by `id`). Single-red rule: line 87 already clears `redCountdown` when `leaveNowRed`; extend so only the first red row keeps red styling (D-24).

Test pattern: colocated `*.test.ts` vitest (see `model` tests; follow `web/src/format.test.ts` style).

---

### `web/src/ui/readouts.ts` (modify `cornerRows`)

**Analog:** itself, lines 9-14. Add `info_only` exclusion next to the existing transit exclusion (Pitfall 3):
```ts
export function cornerRows(rows: RowVM[]): RowVM[] {
  rows = rows.filter((r) => r.transit !== true); // transit rows never take a corner
  const timed = rows.filter((r) => r.targetMs !== null).sort(...);
```
Add `&& r.item.detail?.info_only !== true`. Rain rows may take a corner. Note `readouts.update(rows, profile, now)` receives unranked rows (app.ts line 279).

---

### `web/src/toggles.ts` (new) + app.ts integration

**Persistence analog:** `web/src/store.ts` (idb-keyval, swallow errors):
```ts
import { get, set } from "idb-keyval";
const SYNC_KEY = "sync:last";
export async function saveLastSync(ms: number): Promise<void> {
  try { await set(SYNC_KEY, ms); } catch { /* ignore */ }
}
export async function loadLastSync(): Promise<number | null> {
  try { return ((await get(SYNC_KEY)) as number | undefined) ?? null; } catch { return null; }
}
```
Use key `toggles:v1`; missing or unknown keys = on.

**Filter analog:** `app.ts` `stripExactLayers` (lines 100-107), same layer-filter shape:
```ts
const isExactLayer = (id: string): boolean => id.startsWith("cameras_") || id.startsWith("transit_");
export function stripExactLayers(p: Profile): Profile {
  const layers: Record<string, Layer> = {};
  for (const [id, l] of Object.entries(p.layers)) if (!isExactLayer(id)) layers[id] = l;
  return { ...p, layers };
}
```
`applyToggles(p, on)` copies this with `FAMILY_OF_LAYER` (cameras, transit, vehicles, radar, conditions, sky per RESEARCH Q9; D-21).

**Boot load, stay under 1 s** (app.ts lines 290-294): add `loadToggles()` to the existing `Promise.all` inside `withTimeout(..., IDB_TIMEOUT_MS, [null, null, undefined, ...defaults])`; extend the fallback tuple.

**Order of operations (never weaken Home backstop):** the three `stripExactLayers` call sites are lines 301 (cached boot), 318 (places loaded), 365 (refetch), plus 396 (save). Keep `profile` held stripped-but-unfiltered; filter only at render time (Pitfall 9) in one helper used by `renderRows` (line 274-282) and `syncMap` (line 241 `mapHandle.setProfile(profile)`). SSE merge (line 419 `applyLayer`) must keep merging all layers; the `isExactLayer(...) && camerasOff` guard at line 418 stays as-is. Red rows bypass the row-level filter (D-16) and are decided in `rank`.

**5-minute refetch (Pitfall 4):** add one `setInterval` (visible tab only) next to the foregrounding handlers at lines 429-435 which already use `refetch()`:
```ts
const resume = () => { if (!document.hidden) void refetch(); };
document.addEventListener("visibilitychange", resume);
```

**Layers button wiring:** construct the sheet next to `disSheet` (line 145) and `sheet` (line 206); `onRowTap` routing (lines 149-159) is the pattern for chip row tap -> conditions sheet.

---

### `web/src/ui/layers-sheet.ts` and `conditions-sheet.ts` (bottom sheets)

**Analog:** `web/src/ui/location-sheet.ts` (structure) and `web/src/ui/disruption-sheet.ts` (read-only list + focus return + ticker). Copy:

**Skeleton** (location-sheet.ts lines 24-62; disruption-sheet.ts lines 107-148):
```ts
this.backdrop.className = "sheet-backdrop";
this.backdrop.hidden = true;
this.sheet.className = "sheet";
this.sheet.setAttribute("role", "dialog");
this.sheet.setAttribute("aria-modal", "true");
this.sheet.setAttribute("aria-label", "Disruptions on your routes");
this.title.className = "sheet-title";
this.title.tabIndex = -1;
...
this.closeBtn.type = "button";
this.closeBtn.className = "sheet-row dis-close";
this.backdrop.append(this.sheet);
host.append(this.backdrop);
this.backdrop.addEventListener("click", (e) => { if (e.target === this.backdrop) this.close(); });
this.backdrop.addEventListener("keydown", (e) => this.onKey(e));
```
Constructor takes `(host, { reducedMotion })`. Import `"../styles/location.css"` for `.sheet*` classes. Use `returnFocus` (location-sheet line 32) for focus restore. `textContent` only, never `innerHTML` (CSP, project rule). The switches are real `<button role="switch" aria-checked>`; use `sheet-row` class like `closeBtn`.

**Conditions list content:** closed band enum strings from `detail.band` (never upstream free text). Model it on `disruptionRows(layer, nowMillis)` (disruption-sheet.ts lines 65-94): a pure function returns row VMs sorted red-first, then rendered by the class; unit-test the pure function.

**Live updates:** `DisruptionSheet.update(layer)` follows new frames while open (app.ts line 281); do the same for the conditions sheet in `renderRows`. Close on location change as at app.ts line 198.

---

### `web/src/ui/chips-row.ts` and `chips.ts`

**Analog:** `readouts.ts` button readout (lines 138-173): build element once, `hidden` toggle, `classList.toggle("red", ...)`, aria-label only when changed:
```ts
root.type = "button"; root.className = "readout readout-disruptions"; root.hidden = true;
...
this.disRoot.hidden = !r.visible;
this.disRoot.classList.toggle("red", r.visible && r.red);
if (this.disRoot.getAttribute("aria-label") !== label) this.disRoot.setAttribute("aria-label", label);
```
Pure projection in `chips.ts` mirrors `disruptionReadout(profile)` (readouts.ts lines 31-47): takes the profile, returns `{visible, chips[]}`; chips = items from `air`, `vic_conditions`, `uv_now` with `severity >= 1` (D-06); red = `severity >= 3` (same test as `isRed` at disruption-sheet.ts line 39-41). Label from `detail.band`.

**Slot:** `shell.ts` lines 35-43; add `chipsSlot = el("div","chips-row")` appended after `titleBar` and before/after `bannerSlot` (UI-SPEC to resolve collision with Phase 5 banner), and a layers button into `controls` (line 45) away from recenter. Add the new slots to `ShellSlots` (lines 3-17) and the return (lines 61-64).

---

### `web/src/ui/next-list.ts` (modify)

**Analog:** itself. `NextList.update` already reorders DOM by array order and handles expiry (RESEARCH Pattern 3); only needed changes: render a `~` prefix when `row.item.detail?.approx === true` (no client code reads `approx` today) via `fmtCountdown` in `format.ts` (do not write a new formatter), and show the `display` for value-only env rows (`countdownText` already falls back to `display`, model.ts line 70). Red styling: keep driven by `redCountdown`/`leaveNowRed`; slot-1 only per D-24.

---

### Map radar overlay: `web/src/map/radar.ts` (new, plus hook in `map/map.ts`)

**Analog:** not read in detail; existing map layer add/update code in `web/src/map/map.ts` and `map/tags.ts`. Planner must read `map/map.ts` for how sources/layers are added after style load and how `setProfile(profile)` fans out. Use the RESEARCH "MapLibre radar" snippet: `type: "image"` source with `url: /api/radar/<ts>.png`, `coordinates` from one constant (`RADAR_BOUNDS`), layer paint `raster-opacity ~0.45`, `raster-fade-duration: 0`; refresh via `updateImage`; toggle via `setLayoutProperty(id, "visibility", ...)` keeping the source loaded. Wave 0 calibration task for corner constants (A1). Same-origin URL only, no `blob:`/`data:`.

---

## Shared Patterns

### Provider contract
**Source:** `server/shinigami/providers/base.py` lines 1-61
**Apply to:** all six new providers. `query()` is sync, store reads only, never network (PLAT-04). Network only in `refresh()` (polled) or `fetch_cell()` (on_demand). Tier decides who publishes: `runtime._publish_layer` (runtime.py lines 99-115) calls `provider.query(ctx, 0.0, 0.0)` for polled providers, so location-dependent layers MUST be `on_demand`.

### Fail-soft profile assembly
**Source:** `server/shinigami/assemble.py` lines 39-62
**Apply to:** all providers. A raising `query` becomes `Layer(status="error")`; on_demand `pending`/`stale` triggers `ctx.runtime.request_cell(...)` fire-and-forget. Pins receive the cell centre unless `exact_location_only` (line 38). Log provider id and exception class only, no coordinates.

### Item shape for environment rows
**Source:** `uv_window.py` lines 123-139, `arpansa.py` lines 73-85, `schema.py` lines 16-29
**Apply to:** weather, rain, air, fire, asthma, grid, water.
```python
Item(id="layer:...", layer="...", group="...", name="...", verb="...",
     target_ts=float(t) | None, kind="environment", severity=0|1|3,
     detail={"display": "...", "band": "...", "approx": True, "info_only": True},
     fetched_at=..., stale_after_s=...)
```
`severity` 0-3 only; `kind` must stay `"environment"` (no person-level kinds). `detail` keys the client reads: `display`, `approx`, `info_only`, `overlay`, `band`, `summary`.

### arpansa band to severity (modify)
**Source:** `arpansa.py` `band()` lines 29-38 and `query` line 81 (`severity=0`). Change to severity from band (High/Very high -> 1, Extreme -> 3) and add `detail.band`; update `tests/test_arpansa.py` line 70 area expectations.

### Upstream HTTP
**Source:** `main.py` lines 79-84 shared `httpx.AsyncClient` (UA `ShinigamiEyes/<v> (private)`, timeout 10, 10 connections) via `ctx.http`; `timeout=10` per call as in uv_window line 73. Cap response bodies for nemweb (>2 MB reject).

### Keys and secrets
**Source:** `settings.py` lines 23-29. `SecretStr | None` with `AliasChoices`; read only at wiring time like `main.py` lines 52-56 (`settings.ptv_key.get_secret_value() if settings.ptv_key else None`). Never read or print `.env`; never surface key text in health/profile (verify.sh transit_no_secrets pattern).

### Frontend: sheets, DOM, CSP
**Source:** `location-sheet.ts`, `disruption-sheet.ts`. `textContent` only, no `innerHTML`, no CDN, CSS in `web/src/styles/*.css` (`style-src 'self'`). Respect `reducedMotion` option. Focus return to the opener.

### Frontend: freshness and countdown
**Source:** `web/src/freshness.ts` (`isStale`, `ageTag`), `web/src/format.ts` (`fmtCountdown`), used in `model.ts` lines 63-77. Reuse; do not write new formatters.

### Home / saved-place backstop
**Source:** `app.ts` `stripExactLayers` (lines 100-107), `camerasOff` (lines 187-192). Toggles apply after it, only remove, and never add layers back.

## No Analog Found

| File | Role | Data Flow | Reason |
|---|---|---|---|
| nemweb zip/CSV parser (in `grid.py`) | parser | batch | No zip/CSV upstream parsing exists; use the RESEARCH header-driven snippet and keep it a pure function like `parse_arpansa` |
| radar frame cache + loop-page parse (in `radar.py`) | provider + bytes store | file-I/O | No binary asset is cached by any provider; closest is `api/tiles.py` for serving only. Store frames on the provider object (latest 2) and write only metadata via `put_layer` |
| Rank function with tiers/caps (`rank.ts`) | model | transform | No existing multi-tier ranking; closest idiom is `departureRows` comparator and `selectVisible` sort |

## Metadata

**Analog search scope:** `server/shinigami/{providers,api,transit}`, `server/tests`, `web/src`, `web/src/ui`, `deploy/verify.sh`
**Files read:** uv_window.py, arpansa.py, base.py, main.py, settings.py, tiles.py (api), schema.py, health.py, assemble.py (part), runtime.py (part), model.ts, app.ts, store.ts, shell.ts, readouts.ts, location-sheet.ts (part), disruption-sheet.ts (part), test_arpansa.py, verify.sh (part)
**Not read (planner should read before editing):** `web/src/map/map.ts`, `web/src/ui/next-list.ts` body, `web/src/ui/drawer.ts`, `server/tests/test_uv_window.py`, `web/src/styles/*.css`, RESEARCH.md lines 443-528 (validation architecture)
**Pattern extraction date:** 2026-11-20
