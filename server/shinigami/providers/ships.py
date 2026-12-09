"""Vessels in Port Phillip (SKY-03, partial by D-09).

The store and parser are source-agnostic: any receiver (aisstream.io today, a local RTL-SDR
AIS-catcher later) calls AisStore.update_position / update_static and the layer works unchanged.
aisstream.io announced its shutdown for 2026-12-31 and there is no key yet, so without a source the
layer says `no_key` instead of pretending the bay is empty. query() is store reads and maths only.
MMSI is hashed for ids; IMO, call sign, destination and crew are never read or sent.
"""

import asyncio
import hashlib
import json
import logging
import random
import re
import threading
import time

import websockets

from shinigami.geo import bearing_deg, compass8, haversine_m
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.schema import Item, Layer

# lat_min, lon_min, lat_max, lon_max
BAY_BBOX = (-38.45, 144.2, -37.75, 145.2)
SOURCE_NAME = "AIS via aisstream.io"
ATTRIBUTION = "Ships: " + SOURCE_NAME
AIS_URL = "wss://stream.aisstream.io/v0/stream"
MESSAGE_TYPES = ["PositionReport", "StandardClassBPositionReport", "ShipStaticData"]
MAX_ITEMS = 8
PRUNE_S = 1800
OFFLINE_S = 600
MAX_FAILS = 3
BACKOFF_BASE_S = 30
BACKOFF_CAP_S = 900
JITTER = 0.2
STALE_AFTER_S = 600

log = logging.getLogger("shinigami.ships")

_NAME_BAD = re.compile(r"[^A-Z0-9 .'-]")
_POS_TYPES = ("PositionReport", "StandardClassBPositionReport")


def clean_name(v) -> str | None:
    """Untrusted AIS name: whitelist characters, collapse spaces, cap at 20, empty -> None."""
    if not isinstance(v, str):
        return None
    s = " ".join(_NAME_BAD.sub("", v.upper()).split())[:20].strip()
    return s or None


def _num(v) -> float | None:
    return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def parse_ais(msg) -> dict | None:
    """One aisstream envelope -> {"kind": "position"|"static", ...}, or None if unusable."""
    if not isinstance(msg, dict):
        return None
    mtype, body = msg.get("MessageType"), msg.get("Message")
    inner = body.get(mtype) if isinstance(body, dict) and isinstance(mtype, str) else None
    if not isinstance(inner, dict):
        return None
    meta = msg.get("MetaData")
    meta = {str(k).lower(): v for k, v in meta.items()} if isinstance(meta, dict) else {}
    mmsi = meta.get("mmsi", inner.get("UserID"))
    if not isinstance(mmsi, int) or isinstance(mmsi, bool) or mmsi <= 0:
        return None
    if mtype == "ShipStaticData":
        t = inner.get("Type")
        ok = isinstance(t, int) and not isinstance(t, bool) and 0 <= t <= 99
        return {
            "kind": "static",
            "mmsi": mmsi,
            "name": clean_name(inner.get("Name")),
            "type_code": t if ok else None,
        }
    if mtype not in _POS_TYPES:
        return None
    lat = _num(inner.get("Latitude", meta.get("latitude")))
    lon = _num(inner.get("Longitude", meta.get("longitude")))
    if lat is None or lon is None or abs(lat) > 90 or abs(lon) > 180:
        return None
    sog, cog = _num(inner.get("Sog")), _num(inner.get("Cog"))
    return {
        "kind": "position",
        "mmsi": mmsi,
        "lat": lat,
        "lon": lon,
        "sog": sog if sog is not None and sog < 102.3 else None,  # 102.3 = not available
        "cog": round(cog) if cog is not None and 0 <= cog < 360 else None,
    }


class AisStore:
    """Latest vessel per MMSI; thread-safe. `ts` arguments are our own receive time."""

    def __init__(self) -> None:
        self._v: dict[int, dict] = {}
        self._lock = threading.Lock()
        self.newest_ts: float | None = None

    def _touch(self, ts: float) -> None:
        self.newest_ts = ts if self.newest_ts is None else max(self.newest_ts, ts)

    def update_position(self, mmsi, lat, lon, sog, cog, ts) -> None:
        with self._lock:
            v = self._v.setdefault(mmsi, {"name": None, "type_code": None, "static_ts": ts})
            v.update(lat=lat, lon=lon, sog=sog, cog=cog, seen_ts=ts)
            self._touch(ts)

    def update_static(self, mmsi, name, type_code, ts) -> None:
        with self._lock:
            v = self._v.setdefault(mmsi, {"static_ts": ts})
            v.update(name=name, type_code=type_code, static_ts=ts)
            v.setdefault("seen_ts", None)
            self._touch(ts)

    def prune(self, now: float) -> None:
        with self._lock:
            self._v = {
                m: v
                for m, v in self._v.items()
                if now - max(v["seen_ts"] or 0, v["static_ts"]) <= PRUNE_S
            }

    def snapshot(self, now: float | None = None) -> dict[int, dict]:
        """Vessels with a position, newer than the prune age when `now` is given."""
        with self._lock:
            return {
                m: dict(v)
                for m, v in self._v.items()
                if v.get("seen_ts") is not None and (now is None or now - v["seen_ts"] <= PRUNE_S)
            }


class ShipsProvider(Provider):
    meta = ProviderMeta(
        id="ships",
        tier="polled",
        ttl_s=30,
        stale_after_s=STALE_AFTER_S,
        attribution=ATTRIBUTION,
        interval_s=30,
        exact_location_only=True,
        live_only=True,
    )

    def __init__(self, store: AisStore, source_name: str = SOURCE_NAME, has_source=False) -> None:
        self.store = store
        self.source_name = source_name
        self.has_source = has_source
        self._connecting = False
        self._fails = 0
        self._since: float | None = None

    def note_connecting(self) -> None:
        self._connecting = True
        if self._since is None:
            self._since = time.time()

    def note_connect_failed(self) -> None:
        self._fails += 1

    def note_message(self) -> None:
        self._fails = 0
        self._connecting = False

    def state_at(self, now: float) -> str:
        if not self.has_source:
            return "no_key"
        if self._fails >= MAX_FAILS:
            return "source_offline"
        last = self.store.newest_ts if self.store.newest_ts is not None else self._since
        if last is not None and now - last > OFFLINE_S:
            return "source_offline"
        return "connecting" if self.store.newest_ts is None else "ok"

    @property
    def state(self) -> str:
        return self.state_at(time.time())

    async def refresh(self, ctx: ProviderContext) -> None:
        self.store.prune(ctx.clock())  # no network: the websocket task feeds the store

    def _summary(self, state, count, nearest, now) -> Item:
        return Item(
            id="bay:ships",
            layer="ships",
            group="ships_summary",
            name="Ships in the bay",
            verb="status",
            target_ts=None,
            kind="vessel",
            severity=0,
            detail={
                "summary": True,
                "state": state,
                "count": count,
                "source_name": self.source_name,
                "nearest_name": nearest["name"] if nearest else None,
                "nearest_type_code": nearest["type_code"] if nearest else None,
                "nearest_dist_m": int(nearest["d"]) if nearest else None,
            },
            fetched_at=self.store.newest_ts or now,
            stale_after_s=STALE_AFTER_S,
        )

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        attribution = "Ships: " + self.source_name
        la0, lo0, la1, lo1 = BAY_BBOX
        if not (la0 <= lat <= la1 and lo0 <= lon <= lo1):
            return Layer(
                id="ships",
                status="out_of_coverage",
                rev=int(now),
                as_of=None,
                attribution=attribution,
                items=[],
            )
        state = self.state_at(now)
        found = []
        if state == "ok":
            for mmsi, v in self.store.snapshot(now).items():
                d = haversine_m(lat, lon, v["lat"], v["lon"])
                vid = "ship:" + hashlib.sha1(str(mmsi).encode()).hexdigest()[:10]
                found.append({**v, "id": vid, "d": d})
            found.sort(key=lambda f: (f["d"], f["id"]))
        items = [
            Item(
                id=f["id"],
                layer="ships",
                group="ship",
                name=f["name"] or "vessel",
                verb="seen",
                target_ts=None,
                kind="vessel",
                severity=0,
                detail={
                    "name": f["name"],
                    "type_code": f["type_code"],
                    "sog_kn": f["sog"],
                    "cog": f["cog"],
                    "seen_ts": f["seen_ts"],
                    "dist_m": int(f["d"]),
                    "dir": compass8(bearing_deg(lat, lon, f["lat"], f["lon"])),
                },
                geom={"type": "Point", "coordinates": [f["lon"], f["lat"]]},
                fetched_at=f["seen_ts"],
                stale_after_s=STALE_AFTER_S,
            )
            for f in found[:MAX_ITEMS]
        ]
        items.append(self._summary(state, len(found), found[0] if found else None, now))
        as_of = self.store.newest_ts
        return Layer(
            id="ships",
            status="fresh" if state == "ok" else "pending",
            rev=int(as_of or now),
            as_of=as_of,
            attribution=attribution,
            items=items,
        )


async def _sleep(s: float) -> None:  # seam for tests
    await asyncio.sleep(s)


async def run_aisstream(store: AisStore, key, provider: ShipsProvider) -> None:
    """One websocket, reconnecting with backoff. Logs the exception class only (URL, key, frames
    never), because a failure message could echo the subscription."""
    backoff = BACKOFF_BASE_S
    while True:
        provider.note_connecting()
        try:
            async with websockets.connect(
                AIS_URL, max_size=2**20, open_timeout=10, compression="deflate"
            ) as ws:
                la0, lo0, la1, lo1 = BAY_BBOX
                await ws.send(
                    json.dumps(
                        {
                            "APIKey": key.get_secret_value(),
                            "BoundingBoxes": [[[la0, lo0], [la1, lo1]]],
                            "FilterMessageTypes": MESSAGE_TYPES,
                        }
                    )
                )
                async for raw in ws:
                    now = time.time()
                    try:
                        p = parse_ais(json.loads(raw))
                    except ValueError:  # bad JSON or bad UTF-8: drop the frame
                        continue
                    if p is not None:
                        if p["kind"] == "position":
                            store.update_position(
                                p["mmsi"], p["lat"], p["lon"], p["sog"], p["cog"], now
                            )
                        else:
                            store.update_static(p["mmsi"], p["name"], p["type_code"], now)
                    provider.note_message()
                    backoff = BACKOFF_BASE_S
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001 - class only
            log.warning("ships: %s", type(e).__name__)
            provider.note_connect_failed()
        await _sleep(backoff * random.uniform(1 - JITTER, 1 + JITTER))
        backoff = min(BACKOFF_CAP_S, backoff * 2)
