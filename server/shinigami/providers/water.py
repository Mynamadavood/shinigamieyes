"""Melbourne Water storage (CTX-05). Network only in refresh(). Info only, never red (D-08).

Fail-soft (D-23): any unusable shape stores an `unavailable` row; the phone shows a link-out.
"""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx

from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.schema import Item, Layer

# The page widget's data-api-url is .../water-storage; it calls <base>/levels/day?searchDate=YYYY-MM-DD.
URL = "https://api.melbournewater.com.au/water-storage/levels/day"
TZ = ZoneInfo("Australia/Melbourne")
BODY_CAP = 1_000_000
STALE_AFTER_S = 172800


def _num(v) -> float | None:
    return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def parse_water(obj) -> dict | None:
    """Return {percent, volume_gl} or None for an unknown shape. Never raises."""
    # shortcut: shape from the 04-12 probe; re-probe if Melbourne Water changes the widget API
    try:
        t = obj["waterStorageLevels"]["waterStorageTotals"]
        cur, total = _num(t.get("currentCapacity")), _num(t.get("totalCapacity"))
        pct = _num(t.get("percentageFull"))
        if pct is None and cur is not None and total:
            pct = 100 * cur / total
    except (KeyError, TypeError, AttributeError):
        return None
    if pct is None or not 0 <= pct <= 100:
        return None
    # ASSUMED: capacities are in GL (total is expected near 1,812)
    vol = round(cur) if cur is not None and cur >= 0 else None
    return {"percent": round(pct, 1), "volume_gl": vol}


async def _fetch(http, day: str):
    async with http.stream("GET", URL, params={"searchDate": day}, timeout=15) as r:
        r.raise_for_status()
        buf = bytearray()
        async for chunk in r.aiter_bytes():
            buf += chunk
            if len(buf) > BODY_CAP:
                raise ValueError("upstream body too large")
    return httpx.Response(200, content=bytes(buf)).json()


class WaterProvider(Provider):
    meta = ProviderMeta(
        id="water",
        tier="polled",
        ttl_s=21600,
        stale_after_s=STALE_AFTER_S,
        attribution="Water storage: Melbourne Water",
        interval_s=21600,
        backoff_cap_s=21600,
    )

    def __init__(self, enabled: bool = True) -> None:
        self.enabled = enabled  # False: link-out only, refresh makes no request
        self.state = "ok" if enabled else "unavailable"
        self.last_ts: float | None = None

    async def refresh(self, ctx: ProviderContext) -> None:
        if not self.enabled:
            return
        now = ctx.clock()
        today = datetime.fromtimestamp(now, TZ).date()
        found = None
        for day in (today, today - timedelta(days=1)):
            try:
                data = await _fetch(ctx.http, day.isoformat())
            except (httpx.HTTPError, ValueError):
                if found is not None:
                    break  # review WR-S2: yesterday is only an upgrade; keep today's value
                self.state = "error"
                raise
            got = parse_water(data)
            found = got or found  # an unreadable day never discards a usable one
            if got is not None and data.get("todaysDataAvailable") is not False:
                break
        ctx.store.put_layer("water", "global", found or {"unavailable": True}, now)
        self.state = "ok" if found else "unavailable"
        self.last_ts = now

    def _layer(self, now: float, fetched: float, detail: dict) -> Layer:
        item = Item(
            id="water:storage",
            layer="water",
            group="water",
            name="Water storage",
            verb="storage",
            target_ts=None,
            kind="environment",
            severity=0,
            detail={"info_only": True, **detail},
            fetched_at=fetched,
            stale_after_s=STALE_AFTER_S,
        )
        return Layer(
            id="water",
            status="stale" if now - fetched > STALE_AFTER_S else "fresh",
            rev=int(fetched),
            as_of=fetched,
            attribution=self.meta.attribution,
            items=[item],
        )

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        row = ctx.store.get_layer("water", "global") if ctx.store else None
        if row is None:
            if self.state == "ok" and self.enabled:
                return Layer(
                    id="water",
                    status="pending",
                    rev=int(now),
                    as_of=None,
                    attribution=self.meta.attribution,
                    items=[],
                )
            return self._layer(now, now, {"unavailable": True, "display": "--"})
        p, fetched = row
        if p.get("unavailable"):
            return self._layer(now, float(fetched), {"unavailable": True, "display": "--"})
        pct = float(p["percent"])
        return self._layer(
            now,
            float(fetched),
            {"percent": pct, "volume_gl": p.get("volume_gl"), "display": f"{pct:.1f}%"},
        )
