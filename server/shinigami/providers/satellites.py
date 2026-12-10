"""Countdowns to the next visible ISS, Tiangong and Hubble passes (live locations only).

Network only in fetch_cell(): CelesTrak elements, at most one GET per satellite per 6 h,
persisted in the store so a restart never re-downloads, and any failure blocks for 2 h
(CelesTrak firewalls IPs that keep hitting 403/404). Pass maths runs in a worker thread in
fetch_cell; query() only reads the stored result.
"""

import asyncio
import logging

from shinigami import sky
from shinigami.geo import Cell, snap_cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.providers.net import get_json
from shinigami.schema import Item, Layer

ID = "satellites"
ATTRIBUTION = "Satellite elements: CelesTrak"
# sat -> (NORAD id, minimum peak elevation in degrees)
SATS = {"iss": (25544, 20), "tiangong": (48274, 20), "hubble": (20580, 30)}
NAMES = {"iss": "ISS", "tiangong": "Tiangong", "hubble": "Hubble"}
CELESTRAK = "https://celestrak.org/NORAD/elements/gp.php?CATNR={n}&FORMAT=json"
ELEMENTS_TTL_S = 21600
BLOCK_S = 7200
BODY_CAP = 200_000
HOURS = 240  # 10 days: the ISS can go a week or more without a visible pass
KEEP = 4  # passes stored per satellite; the item shows up to 3

log = logging.getLogger("shinigami.satellites")


class SatellitesProvider(Provider):
    meta = ProviderMeta(
        id=ID,
        tier="on_demand",
        ttl_s=900,
        stale_after_s=None,
        attribution=ATTRIBUTION,
        live_only=True,
    )

    def __init__(self) -> None:
        self._lock = asyncio.Lock()

    async def _ensure_elements(self, ctx: ProviderContext) -> None:
        async with self._lock:
            now = ctx.clock()
            block = ctx.store.get_layer(ID, "block")
            if block and block[0].get("until", 0) > now:
                return
            for sat, (norad, _) in SATS.items():
                row = ctx.store.get_layer(ID, f"elements:{sat}")
                if row and now - row[1] < ELEMENTS_TTL_S:
                    continue
                try:
                    data = await get_json(ctx.http, CELESTRAK.format(n=norad), BODY_CAP, timeout=15)
                    if (
                        not data
                        or not isinstance(data, list)
                        or data[0].get("NORAD_CAT_ID") != norad
                    ):
                        raise ValueError("unexpected elements body")
                except Exception as e:  # noqa: BLE001 - any failure blocks the host for 2 h
                    log.warning("satellites: elements fetch failed: %s", type(e).__name__)
                    ctx.store.put_layer(ID, "block", {"until": now + BLOCK_S}, now)
                    return
                ctx.store.put_layer(ID, f"elements:{sat}", {"omm": data[0]}, now)

    def _elements(self, ctx: ProviderContext) -> dict[str, dict]:
        out = {}
        for sat in SATS:
            row = ctx.store.get_layer(ID, f"elements:{sat}")
            if row:
                out[sat] = row[0]["omm"]
        return out

    async def fetch_cell(self, ctx: ProviderContext, cell: Cell) -> None:
        await self._ensure_elements(ctx)
        now = ctx.clock()
        omms = self._elements(ctx)

        def compute() -> dict:
            return {
                sat: sky.visible_passes(
                    omm, cell.lat, cell.lon, now, hours=HOURS, peak_min=SATS[sat][1]
                )[:KEEP]
                for sat, omm in omms.items()
            }

        passes = await asyncio.to_thread(compute)
        ctx.store.put_layer(ID, cell.id, {"passes": passes, "elements": bool(omms)}, now)

    def health(self, ctx: ProviderContext) -> dict:
        now = ctx.clock()
        ages = [now - r[1] for s in SATS if (r := ctx.store.get_layer(ID, f"elements:{s}"))]
        block = ctx.store.get_layer(ID, "block")
        blocked = bool(block and block[0].get("until", 0) > now)
        state = "blocked" if blocked else ("ok" if ages else "pending")
        return {"elements_age_s": int(max(ages)) if ages else None, "state": state}

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        row = ctx.store.get_layer(ID, snap_cell(lat, lon).id) if ctx.store else None

        def status_layer(state: str, layer_status: str, as_of: float | None) -> Layer:
            item = Item(
                id="sky:passes",
                layer=ID,
                group="passes_status",
                name="Satellite passes",
                verb="status",
                target_ts=None,
                kind="environment",
                detail={"info_only": True, "state": state},
                fetched_at=as_of or now,
                stale_after_s=None,
                computed=True,
            )
            return Layer(
                id=ID,
                status=layer_status,
                rev=int(as_of or now),
                as_of=as_of,
                attribution=ATTRIBUTION,
                items=[item],
            )

        if row is None:
            return status_layer("loading", "pending", None)
        payload, fetched_at = row
        items: list[Item] = []
        for sat, plist in payload["passes"].items():
            live = [p for p in plist if p["end_ts"] > now]
            if not live:
                continue
            p = live[0]
            items.append(
                Item(
                    id=f"sky:pass:{sat}",
                    layer=ID,
                    group=f"pass_{sat}",
                    name=f"{NAMES[sat]} visible",
                    verb="visible",
                    target_ts=p["start_ts"],
                    kind="environment",
                    detail={"sat": sat, **p, "passes": live[:3]},
                    fetched_at=fetched_at,
                    stale_after_s=None,
                    computed=True,
                )
            )
        if not items:
            return status_layer(
                "none" if payload["elements"] else "unavailable", "fresh", fetched_at
            )
        items.sort(key=lambda i: i.target_ts)
        return Layer(
            id=ID,
            status="fresh",
            rev=int(fetched_at),
            as_of=fetched_at,
            attribution=ATTRIBUTION,
            items=items,
        )
