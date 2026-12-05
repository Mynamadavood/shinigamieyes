import json
from pathlib import Path

import httpx
import pytest
import respx
from shinigami.geo import snap_cell
from shinigami.providers.base import ProviderContext
from shinigami.providers.weather import URL, WMO_WORDS, WeatherProvider, rain_item
from shinigami.store import Store

FIX = json.loads((Path(__file__).parent / "fixtures" / "open_meteo_forecast.json").read_text())
T0 = FIX["minutely_15"]["time"][0]  # 2026-11-20T03:00Z (14:00 AEDT)
LAT, LON = -37.8136, 144.9631


def ctx_for(tmp_path, now=T0):
    return ProviderContext(
        settings=None, clock=lambda: now, store=Store(tmp_path / "w.db"), http=httpx.AsyncClient()
    )


def steps(mm):
    return [(T0 + 900 * i, v) for i, v in enumerate(mm)]


def test_rain_end():
    assert rain_item(steps([1, 1] + [0] * 14), T0 + 60) == ("rain_end", T0 + 1800)


def test_raining_no_end():
    assert rain_item(steps([1] * 16), T0 + 60) == ("raining", None)


def test_rain_start_within_and_beyond_window():
    assert rain_item(steps([0, 0, 0.5] + [0] * 13), T0) == ("rain_start", T0 + 1800)
    assert rain_item(steps([0] * 13 + [0.5, 0, 0]), T0) is None  # 3 h 15 min ahead


def test_dry_none():
    assert rain_item(steps([0] * 16), T0) is None


@respx.mock
async def test_fetch_query_and_privacy(tmp_path):
    route = respx.get(URL).respond(200, json=FIX)
    ctx = ctx_for(tmp_path)
    p, cell = WeatherProvider(), snap_cell(LAT, LON)
    await p.fetch_cell(ctx, cell)
    params = route.calls.last.request.url.params
    assert float(params["latitude"]) == cell.lat and float(params["longitude"]) == cell.lon
    assert params["forecast_minutely_15"] == "16"
    layer = p.query(ctx, LAT, LON, T0 + 60)
    assert layer.status == "fresh"
    assert [i.id for i in layer.items] == ["weather:now"]  # dry: no rain item
    it = layer.items[0]
    assert it.detail["display"] == "18° cloudy · feels 16°" and it.detail["wind_strong"] is False
    blob = layer.model_dump_json()
    for leak in (cell.id, str(FIX["latitude"]), str(FIX["longitude"])):
        assert leak not in blob


@respx.mock
async def test_gusts_unknown_code_and_rain_item(tmp_path):
    body = json.loads(json.dumps(FIX))
    body["current"]["wind_gusts_10m"] = 52.0
    body["current"]["weather_code"] = 9999
    body["minutely_15"]["precipitation"][2] = 0.4
    respx.get(URL).respond(200, json=body)
    ctx = ctx_for(tmp_path)
    p = WeatherProvider()
    await p.fetch_cell(ctx, snap_cell(LAT, LON))
    now_it, rain = p.query(ctx, LAT, LON, T0 + 60).items
    assert now_it.detail["cond"] is None and now_it.detail["wind_strong"] is True
    assert now_it.detail["display"] == "18° · feels 16° · gusts 52 km/h"
    assert rain.id == "weather:rain" and rain.name == "Rain starts"
    # the value stamped T0+1800 is the sum over (T0+900, T0+1800], so rain starts at T0+900
    assert rain.target_ts == T0 + 900 and rain.detail == {"kind": "rain_start", "approx": True}


@respx.mock
async def test_rain_step_is_the_preceding_interval(tmp_path):
    """Review WR-S1: the value stamped T0+900 covers (T0, T0+900], so it is raining now."""
    body = json.loads(json.dumps(FIX))
    body["minutely_15"]["precipitation"][1] = 0.4
    respx.get(URL).respond(200, json=body)
    ctx = ctx_for(tmp_path)
    p = WeatherProvider()
    await p.fetch_cell(ctx, snap_cell(LAT, LON))
    rain = p.query(ctx, LAT, LON, T0 + 60).items[1]
    assert rain.name == "Rain ends" and rain.target_ts == T0 + 900


def test_wmo_table():
    assert WMO_WORDS[2] == "cloudy" and 9999 not in WMO_WORDS


def test_pending_and_stale(tmp_path):
    ctx = ctx_for(tmp_path)
    p = WeatherProvider()
    assert p.query(ctx, LAT, LON, T0).status == "pending"
    payload = {"temp_c": 18.2, "feels_c": 16.1, "code": 2, "gust_kmh": 22.0, "steps": []}
    ctx.store.put_layer("weather", snap_cell(LAT, LON).id, payload, T0)
    assert p.query(ctx, LAT, LON, T0 + 1800).status == "fresh"
    assert p.query(ctx, LAT, LON, T0 + 1801).status == "stale"


@respx.mock
async def test_failure_leaves_no_row(tmp_path):
    respx.get(URL).respond(500)
    ctx = ctx_for(tmp_path)
    with pytest.raises(httpx.HTTPStatusError):
        await WeatherProvider().fetch_cell(ctx, snap_cell(LAT, LON))
    assert WeatherProvider().query(ctx, LAT, LON, T0).status == "pending"
