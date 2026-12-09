"""Health check and SSE probe (proves SSE is not buffered by the proxy)."""

import asyncio
import time

from fastapi import APIRouter, Query, Request
from sse_starlette.sse import EventSourceResponse

PROBE_INTERVAL_S = 1.0

router = APIRouter()


@router.get("/api/health")
async def health(request: Request) -> dict:
    settings = request.app.state.settings
    now = time.time()
    # Review WR-S8: camera store status (loaded, count, dataset age). Never coordinates.
    cams = request.app.state.cameras
    age_days = None
    if cams.loaded and cams.built_at is not None:
        age_days = max(0, int((now - cams.built_at) // 86400))
    air = request.app.state.air
    transit = request.app.state.transit
    tstore = transit.store
    t_age = None
    if tstore.loaded and tstore.built_at is not None:
        t_age = max(0, int((now - tstore.built_at) // 86400))
    live_age = None if transit.last_live_ts is None else max(0, int(now - transit.last_live_ts))
    grid = request.app.state.grid
    grid_age = None if grid.last_ts is None else max(0, int(now - grid.last_ts))
    radar = request.app.state.radar
    radar_age = None if radar.last_ts is None else max(0, int(now - radar.last_ts))
    water = request.app.state.water
    water_age = None if water.last_ts is None else max(0, int(now - water.last_ts))
    hazards = request.app.state.hazards
    planes = request.app.state.planes
    ships = request.app.state.ships
    ships_ts = ships.store.newest_ts
    ships_age = None if ships_ts is None else max(0, int(now - ships_ts))
    haz_age = None if hazards.last_ts is None else max(0, int(now - hazards.last_ts))
    return {
        "status": "ok",
        "version": settings.version,
        "server_time": now,
        "uptime_s": max(0, int(now - request.app.state.started_at)),
        "tiles": request.app.state.tiles.status,
        "cameras": {"loaded": cams.loaded, "count": cams.count, "age_days": age_days},
        "transit": {
            "stops": {"loaded": tstore.loaded, "count": tstore.count, "age_days": t_age},
            "ptv": transit.ptv_state,
            "live_age_s": live_age,
        },
        "air": {"source": air.source_name, "epa": air.epa_state},
        "grid": {"age_s": grid_age, "mix_source": grid.mix_source, "oe_key": grid.has_key},
        "radar": {"age_s": radar_age},
        "water": {"state": water.state, "age_s": water_age},
        "hazards": {"state": hazards.state, "age_s": haz_age},
        "planes": {
            "state": planes.state,
            "source": planes.source,
            "budget_left": planes.budget_left(request.app.state.ctx),
        },
        "satellites": request.app.state.satellites.health(request.app.state.ctx),
        "ships": {"state": ships.state, "age_s": ships_age},
    }


@router.get("/api/_sse_probe")
async def sse_probe(n: int = Query(30, ge=1, le=60)) -> EventSourceResponse:
    async def gen():
        for i in range(1, n + 1):
            yield {"event": "tick", "data": str(i)}
            if i < n:
                await asyncio.sleep(PROBE_INTERVAL_S)

    return EventSourceResponse(
        gen(), headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
    )
