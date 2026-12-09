import json
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
import respx
from shinigami.geo import snap_cell
from shinigami.providers.base import ProviderContext
from shinigami.providers.vic_conditions import (
    URL,
    VicConditionsProvider,
    VicFeed,
    district_for,
    parse_conditions,
)
from shinigami.store import Store

FIX = json.loads(
    (Path(__file__).parent / "fixtures" / "vicemergency_events.json").read_text("utf-8")
)
MIDNIGHT = datetime(2026, 11, 19, 13, tzinfo=UTC).timestamp()  # Melbourne 20 Nov 00:00
T0 = MIDNIGHT + 3600
CBD = (-37.8136, 144.9631)
MALLEE = (-35.2, 142.5)


def ctx_for(tmp_path, clock):
    return ProviderContext(
        settings=None, clock=clock, store=Store(tmp_path / "v.db"), http=httpx.AsyncClient()
    )


def fixture(**edit):
    body = json.loads(json.dumps(FIX))
    for path, val in edit.items():
        cur = body["properties"]["conditions"]["forecasts"][0]
        key, dist = path.split("__")
        cur[key][dist.replace("_", " ")] = val
    return body


async def layer_for(tmp_path, body, point=CBD, now=T0):
    respx.get(URL).respond(200, json=body)
    ctx = ctx_for(tmp_path, lambda: now)
    p = VicConditionsProvider()
    await p.fetch_cell(ctx, snap_cell(*point))
    return p.query(ctx, *point, now)


def test_today_is_entry_containing_now():
    assert parse_conditions(FIX, T0)["day_end_ts"] == MIDNIGHT + 86400
    nxt = parse_conditions(FIX, MIDNIGHT + 86400 + 60)
    assert nxt["day_end_ts"] == MIDNIGHT + 2 * 86400
    assert nxt["districts"]["Central"]["today"]["asthma"] == "SEVERE"


@respx.mock
async def test_central_no_forecast_and_tomorrow_severe(tmp_path):
    layer = await layer_for(tmp_path, FIX)
    assert layer.status == "fresh"
    fire = layer.items[0]
    assert fire.id == "vic:fire" and fire.name == "Fire danger · Central"
    assert fire.severity == 0 and fire.detail["band"] == "NO RATING"
    assert fire.target_ts == MIDNIGHT + 86400 and fire.detail["tomorrow_band"] == "MODERATE"
    assert [i.id for i in layer.items] == [
        "vic:fire",
        "vic:asthma_warning",
    ]  # Minor: no asthma item


@respx.mock
@pytest.mark.parametrize(
    ("val", "band", "sev"),
    [("HIGH", "HIGH", 1), ("extreme", "EXTREME", 3), ("Catastrophic", "CATASTROPHIC", 3)],
)
async def test_fire_bands(tmp_path, val, band, sev):
    layer = await layer_for(tmp_path, fixture(fdr__Central=val))
    assert (layer.items[0].detail["band"], layer.items[0].severity) == (band, sev)


@respx.mock
async def test_fire_extreme_in_fixture_district(tmp_path):
    layer = await layer_for(tmp_path, FIX, MALLEE)
    assert layer.items[0].detail["band"] == "EXTREME" and layer.items[0].severity == 3


@respx.mock
async def test_unknown_fire_value_no_item_still_fresh(tmp_path):
    layer = await layer_for(tmp_path, fixture(fdr__Central="FOO"))
    assert layer.status == "fresh"
    assert "vic:fire" not in [i.id for i in layer.items]


@respx.mock
@pytest.mark.parametrize(("val", "sev"), [("Moderate", 0), ("Severe", 3)])
async def test_asthma_items(tmp_path, val, sev):
    layer = await layer_for(tmp_path, fixture(asthma__Central=val))
    a = next(i for i in layer.items if i.id == "vic:asthma")
    assert a.severity == sev and a.detail["band"] == val.upper()
    assert a.detail["tomorrow_band"] == "SEVERE" and a.name == "Thunderstorm asthma · Central"


@respx.mock
async def test_asthma_tomorrow_none_when_missing(tmp_path):
    body = fixture(asthma__Central="Severe")
    del body["properties"]["conditions"]["forecasts"][1]["asthma"]
    layer = await layer_for(tmp_path, body)
    assert next(i for i in layer.items if i.id == "vic:asthma").detail["tomorrow_band"] is None


@respx.mock
async def test_warning_item_and_no_feed_text(tmp_path):
    layer = await layer_for(tmp_path, FIX)
    w = next(i for i in layer.items if i.id == "vic:asthma_warning")
    assert w.severity == 3 and w.target_ts is None and w.name == "Thunderstorm asthma warning"
    assert w.detail == {"band": "WARNING", "warning": True, "display": "now"}
    blob = layer.model_dump_json()
    for leak in ("FIXTURE-", "webBody", "sourceTitle", snap_cell(*CBD).id, "-37.8"):
        assert leak not in blob
    body = json.loads(json.dumps(FIX))
    body["features"].pop()
    assert "vic:asthma_warning" not in [i.id for i in (await layer_for(tmp_path, body)).items]


def test_district_for():
    assert district_for(*CBD) == "Central"
    assert district_for(-36.7, 142.0) == "Wimmera"
    assert district_for(-33.0, 144.9) is None
    assert district_for(-37.8, 139.0) is None


@respx.mock
async def test_outside_victoria_fresh_empty(tmp_path):
    body = json.loads(json.dumps(FIX))
    body["features"].pop()  # a statewide asthma warning would still show
    respx.get(URL).respond(200, json=body)
    ctx = ctx_for(tmp_path, lambda: T0)
    p = VicConditionsProvider()
    await p.fetch_cell(ctx, snap_cell(-30.0, 144.9))
    layer = p.query(ctx, -30.0, 144.9, T0)
    assert layer.status == "fresh" and layer.items == []


@respx.mock
async def test_shared_cache_60s(tmp_path):
    route = respx.get(URL).respond(200, json=FIX)
    now = [T0]
    ctx = ctx_for(tmp_path, lambda: now[0])
    p = VicConditionsProvider()
    await p.fetch_cell(ctx, snap_cell(*CBD))
    now[0] += 30
    await p.fetch_cell(ctx, snap_cell(*MALLEE))
    assert route.call_count == 1
    now[0] += 31
    await p.fetch_cell(ctx, snap_cell(*CBD))
    assert route.call_count == 2


@respx.mock
async def test_two_providers_share_one_feed(tmp_path):
    route = respx.get(URL).respond(200, json=FIX)
    ctx = ctx_for(tmp_path, lambda: T0)
    feed = VicFeed()
    a, b = VicConditionsProvider(feed), VicConditionsProvider(feed)
    await a.fetch_cell(ctx, snap_cell(*CBD))
    await b.fetch_cell(ctx, snap_cell(*MALLEE))
    assert route.call_count == 1


@respx.mock
async def test_past_day_dropped_and_stale(tmp_path):
    layer = await layer_for(tmp_path, FIX)
    ctx = ctx_for(tmp_path, lambda: T0)
    p = VicConditionsProvider()
    await p.fetch_cell(ctx, snap_cell(*CBD))
    late = MIDNIGHT + 2 * 86400 + 1  # past both stored days
    out = p.query(ctx, *CBD, late)
    assert [i.id for i in out.items] == ["vic:asthma_warning"] and out.status == "stale"
    assert layer.status == "fresh"


@respx.mock
async def test_midnight_rolls_tomorrow_into_today(tmp_path):
    """Review WR-S6: right after midnight the rows must not vanish before a refetch."""
    ctx = ctx_for(tmp_path, lambda: T0)
    p = VicConditionsProvider()
    respx.get(URL).respond(200, json=FIX)
    await p.fetch_cell(ctx, snap_cell(*CBD))
    out = p.query(ctx, *CBD, MIDNIGHT + 86400 + 60)
    by = {i.id: i for i in out.items}
    assert by["vic:fire"].detail["band"] == "MODERATE"
    assert by["vic:fire"].target_ts == MIDNIGHT + 2 * 86400
    assert by["vic:fire"].detail["tomorrow_band"] is None
    assert by["vic:asthma"].detail["band"] == "SEVERE"


@respx.mock
async def test_failure_raises_and_keeps_row(tmp_path):
    respx.get(URL).respond(200, json=FIX)
    now = [T0]
    ctx = ctx_for(tmp_path, lambda: now[0])
    p = VicConditionsProvider()
    await p.fetch_cell(ctx, snap_cell(*CBD))
    respx.get(URL).respond(503)
    now[0] += 120
    with pytest.raises(httpx.HTTPStatusError):
        await p.fetch_cell(ctx, snap_cell(*CBD))
    assert p.query(ctx, *CBD, now[0]).items


@respx.mock
async def test_oversize_rejected(tmp_path):
    respx.get(URL).respond(200, content=b" " * 2_000_001)
    ctx = ctx_for(tmp_path, lambda: T0)
    with pytest.raises(ValueError):
        await VicConditionsProvider().fetch_cell(ctx, snap_cell(*CBD))
