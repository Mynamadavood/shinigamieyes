import json
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
import respx
from shinigami.providers.base import ProviderContext
from shinigami.providers.water import URL, WaterProvider, parse_water
from shinigami.store import Store

FIX = json.loads(
    (Path(__file__).parent / "fixtures" / "melbourne_water.json").read_text(encoding="utf-8")
)
NOW = datetime(2026, 11, 30, 2, 0, tzinfo=UTC).timestamp()  # 13:00 Melbourne


def ctx_for(tmp_path):
    return ProviderContext(
        settings=None, clock=lambda: NOW, store=Store(tmp_path / "w.db"), http=httpx.AsyncClient()
    )


def totals(**kw):
    return {"waterStorageLevels": {"waterStorageTotals": kw}}


def test_parse_fixture():
    assert parse_water(FIX) == {"percent": 78.4, "volume_gl": 1421}


def test_parse_percent_from_volume():
    assert parse_water(totals(currentCapacity=906.0, totalCapacity=1812.0))["percent"] == 50.0


@pytest.mark.parametrize(
    "obj",
    [
        None,
        {},
        [],
        totals(),
        totals(percentageFull="78"),
        totals(percentageFull=101),
        totals(percentageFull=-1),
        totals(percentageFull=True),
    ],
)
def test_parse_unknown_shape(obj):
    assert parse_water(obj) is None


@respx.mock
async def test_refresh_query_ok(tmp_path):
    route = respx.get(URL).respond(200, json=FIX)
    ctx = ctx_for(tmp_path)
    p = WaterProvider()
    await p.refresh(ctx)
    assert route.calls[0].request.url.params["searchDate"] == "2026-11-30"
    layer = p.query(ctx, 0, 0, NOW)
    it = layer.items[0]
    assert layer.status == "fresh" and it.id == "water:storage" and it.name == "Water storage"
    assert it.severity == 0 and it.detail == {
        "info_only": True,
        "percent": 78.4,
        "volume_gl": 1421,
        "display": "78.4%",
    }
    assert p.state == "ok" and p.last_ts == NOW


@respx.mock
async def test_retries_yesterday_when_today_missing(tmp_path):
    empty = {**FIX, "todaysDataAvailable": False, "waterStorageLevels": {}}
    route = respx.get(URL).mock(
        side_effect=lambda req: httpx.Response(
            200, json=FIX if req.url.params["searchDate"] == "2026-11-29" else empty
        )
    )
    ctx = ctx_for(tmp_path)
    p = WaterProvider()
    await p.refresh(ctx)
    assert route.call_count == 2
    assert p.query(ctx, 0, 0, NOW).items[0].detail["display"] == "78.4%"


@pytest.mark.parametrize(
    "yesterday",
    [
        httpx.Response(200, json={"nope": 1}),
        httpx.Response(500),
        httpx.Response(200, content=b"x" * 1_000_001),
    ],
)
@respx.mock
async def test_yesterday_never_discards_todays_value(tmp_path, yesterday):
    """Review WR-S2: today parses but is flagged not-yet-available; a bad yesterday keeps it."""
    today = {**FIX, "todaysDataAvailable": False}
    respx.get(URL).mock(
        side_effect=lambda req: (
            httpx.Response(200, json=today)
            if req.url.params["searchDate"] == "2026-11-30"
            else yesterday
        )
    )
    ctx = ctx_for(tmp_path)
    p = WaterProvider()
    await p.refresh(ctx)
    assert p.state == "ok"
    assert p.query(ctx, 0, 0, NOW).items[0].detail["display"] == "78.4%"


@respx.mock
async def test_unknown_shape_is_unavailable_row(tmp_path):
    respx.get(URL).respond(200, json={"nope": 1})
    ctx = ctx_for(tmp_path)
    p = WaterProvider()
    await p.refresh(ctx)
    layer = p.query(ctx, 0, 0, NOW)
    assert layer.status == "fresh" and p.state == "unavailable"
    assert layer.items[0].detail == {"info_only": True, "unavailable": True, "display": "--"}


@respx.mock
async def test_403_no_previous_row_still_unavailable(tmp_path):
    respx.get(URL).respond(403)
    ctx = ctx_for(tmp_path)
    p = WaterProvider()
    assert p.query(ctx, 0, 0, NOW).status == "pending"
    with pytest.raises(httpx.HTTPStatusError):
        await p.refresh(ctx)
    layer = p.query(ctx, 0, 0, NOW)
    assert p.state == "error" and layer.status == "fresh"
    assert layer.items[0].detail["unavailable"] is True


@respx.mock
async def test_403_keeps_previous_good_row(tmp_path):
    respx.get(URL).respond(200, json=FIX)
    ctx = ctx_for(tmp_path)
    p = WaterProvider()
    await p.refresh(ctx)
    respx.get(URL).respond(403)
    with pytest.raises(httpx.HTTPStatusError):
        await p.refresh(ctx)
    assert p.query(ctx, 0, 0, NOW).items[0].detail["display"] == "78.4%"


@respx.mock
async def test_body_too_big(tmp_path):
    respx.get(URL).respond(200, content=b"a" * 1_000_001)
    with pytest.raises(ValueError):
        await WaterProvider().refresh(ctx_for(tmp_path))


@respx.mock
async def test_disabled_makes_no_request(tmp_path):
    route = respx.get(URL).respond(200, json=FIX)
    ctx = ctx_for(tmp_path)
    p = WaterProvider(enabled=False)
    await p.refresh(ctx)
    assert route.call_count == 0 and p.state == "unavailable"
    assert p.query(ctx, 0, 0, NOW).items[0].detail["unavailable"] is True
