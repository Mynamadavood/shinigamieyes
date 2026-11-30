import json
import logging
from pathlib import Path

import httpx
import pytest
import respx
from shinigami.geo import snap_cell
from shinigami.providers.air import EPA_URL, URL, AirProvider, epa_category
from shinigami.providers.base import ProviderContext
from shinigami.store import Store

FIX = Path(__file__).parent / "fixtures"
OM = json.loads((FIX / "open_meteo_air.json").read_text())
EPA = json.loads((FIX / "epa_air_guess.json").read_text())
LAT, LON = -37.8136, 144.9631
T0 = 1_795_000_000.0
KEY = "FAKE-EPA-KEY"


def ctx_for(tmp_path):
    return ProviderContext(
        settings=None, clock=lambda: T0, store=Store(tmp_path / "a.db"), http=httpx.AsyncClient()
    )


@pytest.mark.parametrize(
    ("args", "band"),
    [
        ((12.49, None, None, None), "GOOD"),
        ((12.5, None, None, None), "FAIR"),
        ((25, None, None, None), "POOR"),
        ((50, None, None, None), "VERY POOR"),
        ((150, None, None, None), "EXTREMELY POOR"),
        ((None, 80, None, None), "POOR"),
        ((None, None, 150, None), "VERY POOR"),
        ((None, None, None, 240), "EXTREMELY POOR"),
    ],
)
def test_epa_edges(args, band):
    assert epa_category(*args)[0] == band


def test_worst_wins_and_all_none():
    assert epa_category(14, None, 102, None) == ("POOR", "o3", 102, "ppb")
    assert epa_category(14, 20, 10, 10)[1] == "pm2_5"
    with pytest.raises(ValueError):
        epa_category(None, None, None, None)


@respx.mock
async def test_model_fetch_query_privacy(tmp_path):
    route = respx.get(URL).respond(200, json=OM)
    ctx, p, cell = ctx_for(tmp_path), AirProvider(), snap_cell(LAT, LON)
    assert p.query(ctx, LAT, LON, T0).status == "pending"
    await p.fetch_cell(ctx, cell)
    params = route.calls.last.request.url.params
    assert float(params["latitude"]) == cell.lat
    layer = p.query(ctx, LAT, LON, T0 + 60)
    it = layer.items[0]
    assert layer.status == "fresh" and it.id == "air:now" and it.severity == 0
    assert it.detail["source"] == "model" and it.detail["display"] == "PM2.5 14"
    blob = layer.model_dump_json()
    for leak in (cell.id, str(OM["latitude"]), str(OM["longitude"])):
        assert leak not in blob
    assert p.query(ctx, LAT, LON, T0 + 7201).status == "stale"
    assert (p.source_name, p.epa_state) == ("model", "no_key")


@respx.mock
async def test_all_null_raises(tmp_path):
    respx.get(URL).respond(200, json={"current": {"pm2_5": None, "ozone": None}})
    with pytest.raises(ValueError):
        await AirProvider().fetch_cell(ctx_for(tmp_path), snap_cell(LAT, LON))


@respx.mock
async def test_epa_source_and_key_hygiene(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    route = respx.get(EPA_URL).respond(200, json=EPA)
    ctx, p = ctx_for(tmp_path), AirProvider(KEY)
    assert (p.source_name, p.epa_state) == ("epa", "idle")
    await p.fetch_cell(ctx, snap_cell(LAT, LON))
    assert route.calls.last.request.headers["X-API-Key"] == KEY
    assert p.epa_state == "ok"
    layer = p.query(ctx, LAT, LON, T0)
    assert layer.items[0].detail["source"] == "epa" and layer.items[0].detail["band"] == "GOOD"
    assert KEY not in layer.model_dump_json() and KEY not in caplog.text


@respx.mock
async def test_epa_error_state(tmp_path):
    respx.get(EPA_URL).respond(500)
    p = AirProvider(KEY)
    with pytest.raises(httpx.HTTPError):
        await p.fetch_cell(ctx_for(tmp_path), snap_cell(LAT, LON))
    assert p.epa_state == "error"
