"""Aircraft overhead from adsb.lol with an adsb.fi fallback (SKY-01, D-04, D-12).

Network only in refresh(), and only for cells a phone viewed in the last 120 s; the upstream sees
the 0.1 degree cell centre, never raw GPS. query() is store reads and maths. Only whitelisted
readsb fields are read; the owner, operator, year and dbFlags fields are never read.
"""

import logging
import math
import re
import threading
from collections import deque

from shinigami.geo import Cell, bearing_deg, compass8, haversine_m, snap_cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.providers.net import get_json
from shinigami.schema import Item, Layer

ADSB_LOL = "https://api.adsb.lol/v2/point/{lat}/{lon}/{nm}"
ADSB_FI = "https://opendata.adsb.fi/api/v3/lat/{lat}/lon/{lon}/dist/{nm}"
ATTRIBUTION = "Aircraft: adsb.lol (ODbL)"
RADIUS_NM = 15
SHOW_M = 15_000
BODY_CAP = 1_000_000
DAY_BUDGET = 450
DAY_S = 86_400
VIEW_WINDOW_S = 120
MAX_CELLS = 2
MAX_ITEMS = 20
MAX_AGE_S = 120
STALE_AFTER_S = 120

log = logging.getLogger("shinigami.planes")

_ID = re.compile(r"^[A-Z0-9-]{1,8}$")
_HEX = re.compile(r"^[0-9a-f]{6}$")
_SQUAWK = re.compile(r"^[0-7]{4}$")


def _txt(v) -> str | None:
    s = v.strip().upper() if isinstance(v, str) else ""
    return s if _ID.match(s) else None


def _num(v) -> float | None:
    return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def parse_aircraft(body) -> list[dict]:
    """Whitelisted fields only (ownOp, year and dbFlags are never read); bad entries dropped."""
    out = []
    for a in (body.get("ac") if isinstance(body, dict) else None) or []:
        if not isinstance(a, dict):
            continue
        hexid = a.get("hex").strip().lower() if isinstance(a.get("hex"), str) else ""
        lat, lon, alt = _num(a.get("lat")), _num(a.get("lon")), _num(a.get("alt_baro"))
        if not _HEX.match(hexid) or lat is None or lon is None or alt is None:
            continue  # no position, or "ground"
        if abs(lat) > 90 or abs(lon) > 180:
            continue
        sq = a.get("squawk") if isinstance(a.get("squawk"), str) else ""
        emerg = sq == "7700" or a.get("emergency") not in (None, "none")
        gs, track, seen = _num(a.get("gs")), _num(a.get("track")), _num(a.get("seen_pos"))
        out.append(
            {
                "hex": hexid,
                "callsign": _txt(a.get("flight")),
                "reg": _txt(a.get("r")),
                "type": _txt(a.get("t")),
                "heli": a.get("category") == "A7",
                "alt_m": round(alt * 0.3048 / 100) * 100,
                "lat": lat,
                "lon": lon,
                "gs": gs,
                "track": track,
                "seen_pos": max(0.0, seen if seen is not None else 0.0),
                "emergency": emerg,
                "squawk": sq if emerg and _SQUAWK.match(sq) else None,
            }
        )
    return out


class Budget:
    """Rolling 24 h count of adsb.lol calls, persisted so a restart does not reset it."""

    def __init__(self) -> None:
        self.ts: deque[float] = deque()
        self.loaded = False

    def _prune(self, now: float) -> None:
        while self.ts and now - self.ts[0] >= DAY_S:
            self.ts.popleft()

    def load(self, ctx: ProviderContext, now: float) -> None:
        if not self.loaded:
            self.loaded = True
            row = ctx.store.get_layer("planes", "budget")
            if row is not None:
                self.ts.extend(sorted(float(t) for t in row[0].get("ts", [])))
        self._prune(now)

    def left(self, ctx: ProviderContext, now: float) -> int:
        self.load(ctx, now)
        return DAY_BUDGET - len(self.ts)

    def spend(self, ctx: ProviderContext, now: float) -> None:
        self.ts.append(now)
        ctx.store.put_layer("planes", "budget", {"ts": list(self.ts)}, now)


def _dead_reckon(a: dict, age: float) -> tuple[float, float]:
    if not a["gs"] or a["track"] is None:
        return a["lat"], a["lon"]
    d = a["gs"] * 1852 / 3600 * age
    t = math.radians(a["track"])
    dlat = d * math.cos(t) / 111_320
    dlon = d * math.sin(t) / (111_320 * max(0.01, math.cos(math.radians(a["lat"]))))
    return a["lat"] + dlat, a["lon"] + dlon


class PlanesProvider(Provider):
    meta = ProviderMeta(
        id="planes",
        tier="polled",
        ttl_s=60,
        stale_after_s=STALE_AFTER_S,
        attribution=ATTRIBUTION,
        interval_s=60,
        exact_location_only=True,
        live_only=True,
    )

    def __init__(self) -> None:
        self.budget = Budget()
        self.state = "pending"  # ok | error | pending
        self.source: str | None = None
        self._views: dict[str, tuple[Cell, float]] = {}
        self._lock = threading.Lock()

    def budget_left(self, ctx: ProviderContext) -> int:
        return self.budget.left(ctx, ctx.clock())

    def _due(self, now: float) -> list[Cell]:
        with self._lock:
            self._views = {k: v for k, v in self._views.items() if now - v[1] <= VIEW_WINDOW_S}
            recent = sorted(self._views.values(), key=lambda v: -v[1])[:MAX_CELLS]
        return [c for c, _ in recent]

    async def _fetch(self, ctx: ProviderContext, tmpl: str, cell: Cell):
        url = tmpl.format(lat=cell.lat, lon=cell.lon, nm=RADIUS_NM)
        return await get_json(ctx.http, url, BODY_CAP, timeout=10)

    async def _poll(self, ctx: ProviderContext) -> bool:
        now = ctx.clock()
        cells = self._due(now)
        if not cells:
            return False
        failed = False
        for cell in cells:
            body, source = None, None
            if self.budget.left(ctx, now) > 0:
                self.budget.spend(ctx, now)
                try:
                    body, source = await self._fetch(ctx, ADSB_LOL, cell), "adsb.lol"
                except Exception as e:  # noqa: BLE001 - class only: URLs carry the cell centre
                    log.info("planes: adsb.lol failed (%s)", type(e).__name__)
            if body is None:
                try:
                    body, source = await self._fetch(ctx, ADSB_FI, cell), "adsb.fi"
                except Exception as e:  # noqa: BLE001
                    log.info("planes: adsb.fi failed (%s)", type(e).__name__)
                    failed = True
                    continue
            raw_now = body.get("now") if isinstance(body, dict) else None
            payload = {
                "ac": parse_aircraft(body),
                "now": raw_now / 1000 if isinstance(raw_now, int | float) else now,
                "source": source,
            }
            ctx.store.put_layer("planes", cell.id, payload, now)
            self.source = source
            self.state = "ok"
        if failed:
            if self.state != "ok":
                self.state = "error"
            raise RuntimeError("planes: all upstreams failed")
        return True

    async def refresh(self, ctx: ProviderContext) -> None:
        await self._poll(ctx)

    async def nudge_refresh(self, ctx: ProviderContext) -> bool:
        return await self._poll(ctx)

    def _layer(self, status, as_of, items, now) -> Layer:
        return Layer(
            id="planes",
            status=status,
            rev=int(as_of or now),
            as_of=as_of,
            attribution=ATTRIBUTION,
            items=items,
        )

    def _summary(self, state, count, source, nearest, as_of, now) -> Item:
        return Item(
            id="sky:planes",
            layer="planes",
            group="planes_summary",
            name="Aircraft overhead",
            verb="overhead",
            target_ts=None,
            kind="aircraft",
            severity=0,
            detail={
                "summary": True,
                "state": state,
                "count": count,
                "source": source,
                "nearest_id": nearest["id"] if nearest else None,
                "nearest_alt_m": nearest["alt_m"] if nearest else None,
            },
            fetched_at=as_of or now,
            stale_after_s=STALE_AFTER_S,
        )

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        cell = snap_cell(lat, lon)
        with self._lock:
            self._views[cell.id] = (cell, now)
        row = ctx.store.get_layer("planes", cell.id) if ctx.store else None
        if row is None:
            if ctx.runtime is not None:
                ctx.runtime.nudge("planes")
            err = self.state == "error"
            s = self._summary("unavailable" if err else "loading", None, None, None, None, now)
            return self._layer("error" if err else "pending", None, [s], now)
        p, fetched_at = row
        found = []
        for a in p.get("ac") or []:
            age = now - fetched_at + a["seen_pos"]
            if age > MAX_AGE_S:
                continue
            plat, plon = _dead_reckon(a, max(0.0, age))
            d = haversine_m(lat, lon, plat, plon)
            if d > SHOW_M:
                continue
            gs = a["gs"]
            found.append(
                {
                    "id": f"plane:{a['hex']}",
                    "a": a,
                    "alt_m": a["alt_m"],
                    "d": d,
                    "pos": (plat, plon),
                    "kmh": None if gs is None else round(gs * 1.852 / 10) * 10,
                    "pos_ts": fetched_at - a["seen_pos"],
                }
            )
        found.sort(key=lambda f: (not f["a"]["heli"], f["alt_m"], f["d"], f["id"]))
        items = []
        for f in found[:MAX_ITEMS]:
            a = f["a"]
            detail = {
                "callsign": a["callsign"],
                "reg": a["reg"],
                "type": a["type"],
                "heli": a["heli"],
                "alt_m": a["alt_m"],
                "gs_kmh": f["kmh"],
                "track": a["track"],
                "dist_m": int(f["d"]),
                "dir": compass8(bearing_deg(lat, lon, *f["pos"])),
                "pos_ts": f["pos_ts"],
                "emergency": a["emergency"],
            }
            if a["emergency"] and a["squawk"]:
                detail["squawk"] = a["squawk"]
            items.append(
                Item(
                    id=f["id"],
                    layer="planes",
                    group="plane",
                    name=a["callsign"] or a["reg"] or a["type"] or "Aircraft",
                    verb="overhead",
                    target_ts=None,
                    kind="aircraft",
                    severity=0,
                    detail=detail,
                    geom={"type": "Point", "coordinates": [f["pos"][1], f["pos"][0]]},
                    fetched_at=fetched_at,
                    stale_after_s=STALE_AFTER_S,
                )
            )
        nearest = min(found, key=lambda f: f["d"]) if found else None
        stale = now - fetched_at > STALE_AFTER_S
        items.append(self._summary("ok", len(found), p.get("source"), nearest, fetched_at, now))
        return self._layer("stale" if stale else "fresh", fetched_at, items, now)
