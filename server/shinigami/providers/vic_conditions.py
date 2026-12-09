"""Fire danger and thunderstorm asthma per Victorian district, from the public VicEmergency feed.

Network only in fetch_cell(). Only enumerated feed fields are read; feature text is regex-matched
for the asthma warning and never stored, logged or shown.
"""

import asyncio
import logging
import re
from datetime import datetime

from shinigami.geo import Cell, snap_cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.providers.net import get_json
from shinigami.schema import Item, Layer

URL = "https://emergency.vic.gov.au/public/events-geojson.json"
ATTRIBUTION = "Fire danger and thunderstorm asthma: VicEmergency"
MAX_BYTES = 2_000_000
SHARED_TTL_S = 60
STALE_AFTER_S = 1800
DAY_S = 86400

log = logging.getLogger("shinigami.vic_conditions")

FIRE_BANDS = {
    "NO FORECAST": ("NO RATING", 0),
    "NO RATING": ("NO RATING", 0),
    "LOW-MODERATE": ("MODERATE", 0),
    "MODERATE": ("MODERATE", 0),
    "HIGH": ("HIGH", 1),
    "EXTREME": ("EXTREME", 3),
    "CATASTROPHIC": ("CATASTROPHIC", 3),
}
ASTHMA_BANDS = {"MINOR": ("MINOR", None), "MODERATE": ("MODERATE", 0), "SEVERE": ("SEVERE", 3)}

# Approximate centroids (lat, lon), 04-RESEARCH Q3/Q4.
CENTROIDS = {
    "Mallee": (-35.2, 142.5),
    "Wimmera": (-36.7, 142.0),
    "South West": (-37.9, 142.2),
    "North Central": (-37.1, 143.9),
    "Northern Country": (-36.2, 144.9),
    "North East": (-36.6, 146.8),
    "East Gippsland": (-37.6, 148.2),
    "West and South Gippsland": (-38.3, 146.2),
    "Central": (-37.8, 144.9),
}
ASTHMA_RE = re.compile("asthma", re.IGNORECASE)


def district_for(lat: float, lon: float) -> str | None:
    # shortcut: nearest-centroid, replace with real district polygons if David travels outside Melbourne
    if not (-39.2 <= lat <= -33.9 and 140.9 <= lon <= 150.0):
        return None
    if -38.5 <= lat <= -37.4 and 144.4 <= lon <= 145.6:
        return "Central"
    return min(CENTROIDS, key=lambda d: (lat - CENTROIDS[d][0]) ** 2 + (lon - CENTROIDS[d][1]) ** 2)


def _norm(v) -> str | None:
    return v.strip().upper() if isinstance(v, str) else None


def _day(entry: dict | None, district: str) -> dict | None:
    if entry is None:
        return None
    out = {}
    for key in ("fdr", "asthma"):
        m = entry.get(key)
        out[key] = _norm(m.get(district)) if isinstance(m, dict) else None
    return out


def parse_conditions(feed: dict, now: float) -> dict:
    """Reduce the feed to {day_end_ts, warning, districts: {name: {today, tomorrow}}}."""
    props = feed.get("properties") or {}
    forecasts = (props.get("conditions") or {}).get("forecasts") or []
    entries = []
    for f in forecasts:
        try:
            ts = datetime.fromisoformat(str(f["date"])).timestamp()
        except (KeyError, ValueError):
            continue
        entries.append((ts, f))
    entries.sort(key=lambda e: e[0])
    idx = next((i for i, (ts, _) in enumerate(entries) if ts <= now < ts + DAY_S), None)
    warning = any(
        isinstance(p.get(k), str) and ASTHMA_RE.search(p[k])
        for ft in feed.get("features") or []
        for p in [ft.get("properties") or {}]
        for k in ("category1", "category2", "sourceTitle", "name")
    )
    districts = {}
    day_end = None
    if idx is not None:
        day_end = entries[idx][0] + DAY_S
        nxt = entries[idx + 1][1] if idx + 1 < len(entries) else None
        for d in CENTROIDS:
            districts[d] = {"today": _day(entries[idx][1], d), "tomorrow": _day(nxt, d)}
    return {"day_end_ts": day_end, "warning": warning, "districts": districts}


class VicFeed:
    """One capped VicEmergency GET shared by every provider that reads the feed (<= 1 per 60 s)."""

    def __init__(self) -> None:
        self._cache: tuple[float, dict] | None = None
        self._lock = asyncio.Lock()

    async def get(self, ctx: ProviderContext) -> tuple[float, dict]:
        async with self._lock:
            now = ctx.clock()
            if self._cache and now - self._cache[0] < SHARED_TTL_S:
                return self._cache
            feed = await get_json(ctx.http, URL, MAX_BYTES, timeout=15)
            self._cache = (now, feed)
            return self._cache


class VicConditionsProvider(Provider):
    meta = ProviderMeta(
        id="vic_conditions",
        tier="on_demand",
        ttl_s=600,
        stale_after_s=STALE_AFTER_S,
        attribution=ATTRIBUTION,
    )

    def __init__(self, feed: "VicFeed | None" = None) -> None:
        self.feed = feed or VicFeed()
        self._parsed: tuple[float, dict] | None = None  # keyed by feed fetched_at

    async def _shared(self, ctx: ProviderContext) -> dict:
        fetched_at, raw = await self.feed.get(ctx)
        if self._parsed is None or self._parsed[0] != fetched_at:
            self._parsed = (fetched_at, parse_conditions(raw, fetched_at))
        return self._parsed[1]

    async def fetch_cell(self, ctx: ProviderContext, cell: Cell) -> None:
        parsed = await self._shared(ctx)
        district = district_for(cell.lat, cell.lon)
        d = parsed["districts"].get(district) if district else None
        payload = {
            "district": district if d else None,
            "today": d["today"] if d else None,
            "tomorrow": d["tomorrow"] if d else None,
            "day_end_ts": parsed["day_end_ts"],
            "warning": parsed["warning"],
        }
        ctx.store.put_layer("vic_conditions", cell.id, payload, ctx.clock())

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        cell = snap_cell(lat, lon)
        row = ctx.store.get_layer("vic_conditions", cell.id) if ctx.store else None
        if row is None:
            return Layer(
                id="vic_conditions",
                status="pending",
                rev=int(now),
                as_of=None,
                attribution=ATTRIBUTION,
                items=[],
            )
        p, fetched_at = row
        items: list[Item] = []
        day_end = p.get("day_end_ts")
        district = p.get("district")
        if day_end is not None and day_end <= now < day_end + DAY_S and p.get("tomorrow"):
            # review WR-S6: past midnight the stored "tomorrow" is today until a refetch lands
            p = {**p, "today": p["tomorrow"], "tomorrow": None}
            day_end += DAY_S

        def mk(iid, group, name, verb, target, sev, detail):
            return Item(
                id=iid,
                layer="vic_conditions",
                group=group,
                name=name,
                verb=verb,
                target_ts=target,
                kind="environment",
                severity=sev,
                detail=detail,
                fetched_at=fetched_at,
                stale_after_s=STALE_AFTER_S,
            )

        if day_end is not None and day_end > now and district and p.get("today"):
            tm = p.get("tomorrow") or {}
            raw_f = p["today"].get("fdr")
            fire = FIRE_BANDS.get(raw_f or "")
            if raw_f and fire is None:
                log.info("vic_conditions: unknown fdr value")
            if fire:
                tb = FIRE_BANDS.get(tm.get("fdr") or "")
                items.append(
                    mk(
                        "vic:fire",
                        "fire",
                        f"Fire danger · {district}",
                        "rating",
                        day_end,
                        fire[1],
                        {
                            "band": fire[0],
                            "district": district,
                            "tomorrow_band": tb[0] if tb else None,
                            "day_end_ts": day_end,
                            "display": fire[0],
                        },
                    )
                )
            raw_a = p["today"].get("asthma")
            ab = ASTHMA_BANDS.get(raw_a or "")
            if raw_a and ab is None:
                log.info("vic_conditions: unknown asthma value")
            if ab and ab[1] is not None:
                tb = ASTHMA_BANDS.get(tm.get("asthma") or "")
                items.append(
                    mk(
                        "vic:asthma",
                        "asthma",
                        f"Thunderstorm asthma · {district}",
                        "rating",
                        day_end,
                        ab[1],
                        {
                            "band": ab[0],
                            "district": district,
                            "tomorrow_band": tb[0] if tb else None,
                            "day_end_ts": day_end,
                            "display": ab[0],
                        },
                    )
                )
        if p.get("warning"):
            items.append(
                mk(
                    "vic:asthma_warning",
                    "asthma_warning",
                    "Thunderstorm asthma warning",
                    "now",
                    None,
                    3,
                    {"band": "WARNING", "warning": True, "display": "now"},
                )
            )
        return Layer(
            id="vic_conditions",
            status="stale" if now - fetched_at > STALE_AFTER_S else "fresh",
            rev=int(fetched_at),
            as_of=fetched_at,
            attribution=ATTRIBUTION,
            items=items,
        )
