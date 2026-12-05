"""Review WR-S7: every provider fetch streams and stops at a byte cap."""

import httpx
import pytest
import respx
from shinigami.geo import snap_cell
from shinigami.providers import air, radar, weather
from shinigami.providers.base import ProviderContext
from shinigami.providers.net import JSON_CAP, get_capped, get_json
from shinigami.store import Store

URL = "https://example.test/x"


class Endless(httpx.AsyncByteStream):
    """A body that never ends; only a streaming cap stops it."""

    def __init__(self):
        self.sent = 0

    async def __aiter__(self):
        while True:
            self.sent += 65536
            yield b"a" * 65536


@respx.mock
async def test_cap_stops_reading_an_endless_body():
    body = Endless()
    respx.get(URL).mock(return_value=httpx.Response(200, stream=body))
    async with httpx.AsyncClient() as http:
        with pytest.raises(ValueError):
            await get_capped(http, URL, 100_000)
    assert body.sent < 300_000


@respx.mock
async def test_get_json_and_status():
    respx.get(URL).respond(200, json={"a": 1})
    async with httpx.AsyncClient() as http:
        assert await get_json(http, URL) == {"a": 1}
        respx.get(URL).respond(503)
        with pytest.raises(httpx.HTTPStatusError):
            await get_json(http, URL)


@respx.mock
async def test_providers_reject_oversize_bodies(tmp_path):
    big = b" " * (JSON_CAP + 1)
    respx.get(weather.URL).respond(200, content=big)
    respx.get(air.URL).respond(200, content=big)
    respx.get(radar.LOOP_URL).respond(200, content=b" " * (radar.MAX_PAGE + 1))
    ctx = ProviderContext(
        settings=None, clock=lambda: 0.0, store=Store(tmp_path / "n.db"), http=httpx.AsyncClient()
    )
    cell = snap_cell(-37.8136, 144.9631)
    with pytest.raises(ValueError):
        await weather.WeatherProvider().fetch_cell(ctx, cell)
    with pytest.raises(ValueError):
        await air.OpenMeteoAirSource().current(ctx.http, cell)
    with pytest.raises(ValueError):
        await radar.RadarProvider().refresh(ctx)
