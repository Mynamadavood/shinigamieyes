"""FastAPI app factory: routers first, static files mounted last."""

import asyncio
import contextlib
import logging
import time
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles

from shinigami.api import geocode, health, places, profile, stream, suggest, tiles
from shinigami.api import radar as radar_api
from shinigami.cameras_store import CameraStore
from shinigami.places import load_places
from shinigami.providers.air import AirProvider
from shinigami.providers.arpansa import ArpansaUvProvider
from shinigami.providers.base import ProviderContext
from shinigami.providers.cameras import CctvCameraProvider, RoadCameraProvider
from shinigami.providers.grid import GridProvider
from shinigami.providers.hazards import HazardsProvider
from shinigami.providers.planes import PlanesProvider
from shinigami.providers.radar import RadarProvider
from shinigami.providers.satellites import SatellitesProvider
from shinigami.providers.ships import AisStore, ShipsProvider, run_aisstream
from shinigami.providers.sun import SunProvider
from shinigami.providers.transit import (
    TransitDeparturesProvider,
    TransitDisruptionsProvider,
    TransitStopsProvider,
    TransitVehiclesProvider,
)
from shinigami.providers.uv_window import UvWindowProvider
from shinigami.providers.vic_conditions import VicConditionsProvider, VicFeed
from shinigami.providers.water import WaterProvider
from shinigami.providers.weather import WeatherProvider
from shinigami.runtime import EventBus, Runtime
from shinigami.settings import Settings, get_settings
from shinigami.store import Store
from shinigami.tiles import TileStore
from shinigami.transit.service import TransitService
from shinigami.transit.store import TransitStore

log = logging.getLogger("shinigami")
# httpx logs full request URLs at INFO, which would leak geocode queries (privacy).
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("websockets").setLevel(logging.WARNING)

CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; "
    "base-uri 'none'; frame-ancestors 'none'"
)
NO_CACHE_PATHS = {"/", "/index.html", "/sw.js", "/manifest.webmanifest"}


def create_app(settings: Settings | None = None, start_runtime: bool = True) -> FastAPI:
    settings = settings or get_settings()
    cameras = CameraStore(settings.cameras_path)
    cameras.load()  # startup file read, never in the request path
    transit_store = TransitStore(settings.transit_stops_path)
    transit_store.load()  # startup file read, never in the request path
    transit = TransitService(
        transit_store,
        settings.ptv_devid.get_secret_value() if settings.ptv_devid else None,
        settings.ptv_key.get_secret_value() if settings.ptv_key else None,
    )
    air = AirProvider(settings.epa_api_key.get_secret_value() if settings.epa_api_key else None)
    oe_key = settings.openelectricity_api_key
    grid = GridProvider(oe_key.get_secret_value() if oe_key else None)
    radar = RadarProvider()
    vic_feed = VicFeed()  # one capped VicEmergency GET shared by conditions and hazards
    hazards = HazardsProvider(vic_feed)
    planes = PlanesProvider()
    satellites = SatellitesProvider()
    ais_store = AisStore()
    ships = ShipsProvider(ais_store, has_source=settings.aisstream_api_key is not None)
    water = WaterProvider()  # probe 04-12: usable; WaterProvider(enabled=False) is link-out only
    providers = [
        SunProvider(),
        ArpansaUvProvider(),
        UvWindowProvider(),
        WeatherProvider(),
        VicConditionsProvider(vic_feed),
        hazards,
        planes,
        satellites,
        ships,
        air,
        grid,
        radar,
        water,
        CctvCameraProvider(cameras),
        RoadCameraProvider(cameras),
        TransitStopsProvider(transit),
        TransitDeparturesProvider(transit),
        TransitDisruptionsProvider(transit),
        TransitVehiclesProvider(transit),
    ]

    async def _reload_stores() -> None:
        while True:
            await asyncio.sleep(300)
            await asyncio.to_thread(cameras.reload_if_changed)
            await asyncio.to_thread(transit_store.reload_if_changed)

    ctx = ProviderContext(
        settings=settings,
        clock=time.time,
        store=Store(settings.db_path),  # lazy: no file I/O until first use
        http=httpx.AsyncClient(
            headers={"User-Agent": f"ShinigamiEyes/{settings.version} (private)"},
            timeout=10,
            limits=httpx.Limits(max_connections=10),
        ),
        bus=EventBus(),
    )
    transit.attach_http(ctx.http)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        runtime = None
        if start_runtime:
            runtime = Runtime(ctx, providers)
            ctx.runtime = runtime
            app.state.runtime = runtime
            await runtime.start()
        reload_task = asyncio.create_task(_reload_stores()) if start_runtime else None
        ais_task = None
        if start_runtime and settings.aisstream_api_key is not None:
            ais_task = asyncio.create_task(
                run_aisstream(ais_store, settings.aisstream_api_key, ships)
            )
        try:
            yield
        finally:
            if ais_task is not None:
                ais_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await ais_task
            if reload_task is not None:
                reload_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await reload_task
            if runtime is not None:
                await runtime.stop()
                ctx.runtime = None
            await ctx.http.aclose()
            ctx.store.close()

    app = FastAPI(title="Shinigami Eyes", version=settings.version, lifespan=lifespan)
    app.state.settings = settings
    app.state.started_at = time.time()  # health uptime_s, for verify.sh grid_fresh
    app.state.ctx = ctx
    app.state.providers = providers
    app.state.cameras = cameras
    app.state.transit = transit
    app.state.air = air
    app.state.grid = grid
    app.state.radar = radar
    app.state.water = water
    app.state.hazards = hazards
    app.state.planes = planes
    app.state.satellites = satellites
    app.state.ships = ships
    app.state.tiles = TileStore(settings.tiles_path)
    app.state.places = {p.id: p for p in load_places(settings.places_path)}

    @app.middleware("http")
    async def headers_mw(request: Request, call_next):
        response = await call_next(request)
        h = response.headers
        h["Content-Security-Policy"] = CSP
        h["X-Content-Type-Options"] = "nosniff"
        h["Referrer-Policy"] = "no-referrer"
        h["Permissions-Policy"] = "geolocation=(self)"
        path = request.url.path
        if path.startswith("/api/"):
            if "cache-control" not in h:  # streams set their own no-cache
                h["Cache-Control"] = "no-store"
        elif path.startswith("/assets/"):
            h["Cache-Control"] = "public, max-age=31536000, immutable"
        elif path in NO_CACHE_PATHS:
            h["Cache-Control"] = "no-cache"
        return response

    app.include_router(geocode.router)
    app.include_router(health.router)
    app.include_router(places.router)
    app.include_router(profile.router)
    app.include_router(stream.router)
    app.include_router(suggest.router)
    app.include_router(tiles.router)
    app.include_router(radar_api.router)

    if settings.static_dir.is_dir():
        app.mount("/", StaticFiles(directory=settings.static_dir, html=True), name="static")
    else:
        log.warning("static dir %s missing; serving API only", settings.static_dir)
    return app


app = create_app()
