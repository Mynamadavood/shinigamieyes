import logging
from pathlib import Path


async def test_coordinates_not_logged(client, caplog):
    caplog.set_level(logging.DEBUG)
    r = await client.get("/api/profile", params={"lat": -37.81234, "lon": 144.96321})
    assert r.status_code == 200
    # the httpx test client logs its own request line; only app loggers matter
    for rec in caplog.records:
        if rec.name.startswith("httpx"):
            continue
        msg = rec.getMessage()
        assert "-37.81" not in msg
        assert "144.96" not in msg


def test_unit_disables_access_log():
    unit = Path(__file__).resolve().parents[2] / "deploy" / "shinigami.service"
    assert "--no-access-log" in unit.read_text()


async def test_fake_credentials_never_surface(settings, transit_store_file, caplog):
    from shinigami.api.profile import camera_ok, resolve_location
    from shinigami.api.stream import event_stream
    from test_profile_readonly import _transit_world

    caplog.set_level(logging.DEBUG)
    devid, key = "1000001", "00000000-0000-0000-0000-000000000000"
    app, client, _rt, pt = _transit_world(settings, transit_store_file, devid)
    bodies = [
        (await client.get("/api/health")).text,
        (await client.get("/api/profile", params={"lat": pt[0], "lon": pt[1]})).text,
        (await client.get("/api/profile", params={"place": "pub"})).text,
    ]

    class Req:
        pass

    req = Req()
    req.app = app
    location, la, lo = resolve_location(req, pt[0], pt[1], None)

    async def dc():
        return False

    gen = event_stream(
        app.state.ctx, app.state.providers, location, la, lo, dc, exact_ok=camera_ok(req, location)
    )
    bodies.append((await gen.__anext__()).data or "")
    for _ in range(len(app.state.providers)):
        bodies.append((await gen.__anext__()).data)
    await gen.aclose()
    blob = " ".join(bodies) + " ".join(r.getMessage() for r in caplog.records)
    assert devid not in blob
    assert key not in blob and "signature" not in blob.lower() and "timetableapi" not in blob


async def test_env_providers_never_log_or_leak(settings, caplog):
    import httpx
    import respx
    from pydantic import SecretStr
    from shinigami.geo import snap_cell
    from shinigami.main import create_app

    caplog.set_level(logging.DEBUG)
    epa, oe = "fake-epa-key-0001", "fake-oe-key-0002"
    s = settings.model_copy(
        update={"epa_api_key": SecretStr(epa), "openelectricity_api_key": SecretStr(oe)}
    )
    app = create_app(s, start_runtime=False)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")
    lat, lon = -37.81234, 144.96321
    cell = snap_cell(lat, lon)
    ctx = app.state.ctx
    with respx.mock(assert_all_called=False) as router:
        router.route().mock(return_value=httpx.Response(200, json={}))
        for p in app.state.providers:
            try:
                if p.meta.tier == "on_demand":
                    await p.fetch_cell(ctx, cell)
                elif p.meta.tier == "polled":
                    await p.refresh(ctx)
            except Exception:  # noqa: BLE001, S110  upstream failure shapes are not under test
                pass
    bodies = [
        (await client.get("/api/profile", params={"lat": lat, "lon": lon})).text,
        (await client.get("/api/health")).text,
    ]
    logs = " ".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    assert "-37.81" not in logs and "144.96" not in logs and cell.id not in logs
    blob = logs + " ".join(bodies)
    assert epa not in blob and oe not in blob


async def test_sky_bay_providers_never_log_coords_keys_or_urls(settings, caplog):
    import asyncio

    import httpx
    import respx
    from pydantic import SecretStr
    from shinigami.geo import snap_cell
    from shinigami.main import create_app
    from shinigami.providers import ships

    caplog.set_level(logging.DEBUG)
    key = "test-ais-key-not-real"
    s = settings.model_copy(update={"aisstream_api_key": SecretStr(key)})
    app = create_app(s, start_runtime=False)
    ctx = app.state.ctx
    cell = snap_cell(-37.81234, 144.96321)
    mine = [
        p for p in app.state.providers if p.meta.id in ("hazards", "planes", "satellites", "ships")
    ]
    assert len(mine) == 4
    for status in (500, 200):
        with respx.mock(assert_all_called=False) as router:
            router.route().mock(return_value=httpx.Response(status, json={}))
            for p in mine:
                try:
                    await (p.refresh(ctx) if p.meta.tier == "polled" else p.fetch_cell(ctx, cell))
                except Exception:  # noqa: BLE001, S110  failure shapes are not under test
                    pass
                p.query(ctx, cell.lat, cell.lon, ctx.clock())

    def boom(*a, **k):
        raise OSError(f"wss://stream.aisstream.io {key} -37.81234")

    async def no_sleep(_s):
        raise asyncio.CancelledError

    orig_connect, orig_sleep = ships.websockets.connect, ships._sleep
    ships.websockets.connect, ships._sleep = boom, no_sleep
    try:
        sp = next(p for p in mine if p.meta.id == "ships")
        try:
            await ships.run_aisstream(ships.AisStore(), SecretStr(key), sp)
        except asyncio.CancelledError:
            pass
    finally:
        ships.websockets.connect, ships._sleep = orig_connect, orig_sleep

    logs = " ".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    for bad in ("-37.8", "144.9", key, "aisstream.io", "adsb", "celestrak", "https://"):
        assert bad not in logs, bad
