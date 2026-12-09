import json
import re
from pathlib import Path

import httpx
import pytest
import respx
from shinigami.providers.base import ProviderContext
from shinigami.providers.hazards import HazardsProvider, parse_hazards
from shinigami.providers.vic_conditions import URL, VicFeed
from shinigami.store import Store

FIX = json.loads((Path(__file__).parent / "fixtures" / "vic_hazards.json").read_text("utf-8"))
CBD = (-37.8136, 144.9631)
T0 = 1_800_000_000.0
FORBIDDEN = re.compile(
    r"all clear|safe|no hazards|no warnings|nothing nearby|distance_m", re.IGNORECASE
)


def ctx_for(tmp_path, clock):
    return ProviderContext(
        settings=None, clock=clock, store=Store(tmp_path / "h.db"), http=httpx.AsyncClient()
    )


def feed_with(**props):
    f = {"properties": {"feedType": "incident", **props}}
    f["geometry"] = {"type": "Point", "coordinates": [144.9, -37.8]}
    return {"features": [f]}


def one(**props):
    return parse_hazards(feed_with(**props))[0]


async def loaded(tmp_path, feed=FIX, now=T0):
    respx.get(URL).respond(200, json=feed)
    clock = [now]
    ctx = ctx_for(tmp_path, lambda: clock[0])
    p = HazardsProvider(VicFeed())
    await p.refresh(ctx)
    return p, ctx, clock


@respx.mock
async def test_shared_fetch_cache_and_503_keeps_feed(tmp_path):
    route = respx.get(URL).respond(200, json=FIX)
    clock = [T0]
    ctx = ctx_for(tmp_path, lambda: clock[0])
    feed = VicFeed()
    await feed.get(ctx)
    clock[0] += 30
    await feed.get(ctx)
    assert route.call_count == 1
    respx.get(URL).respond(503)
    clock[0] += 31
    with pytest.raises(httpx.HTTPStatusError):
        await feed.get(ctx)
    assert feed._cache[1] == FIX


@pytest.mark.parametrize(
    ("c1", "c2", "kind"),
    [
        ("Planned Burn", "", "planned_burn"),
        ("Fire", "Planned Burn", "planned_burn"),
        ("Fire", "Grass", "grass_fire"),
        ("Met", "Gale", "gale"),
        ("Tree Down", "Tree Down", "tree_down"),
        ("Road Accident", "", "road_crash"),
        ("Weird", "Thing", "incident"),
    ],
)
def test_kinds(c1, c2, kind):
    r = one(category1=c1, category2=c2)
    assert r["kind"] == kind and r["planned"] == (kind == "planned_burn")


def warn(**props):
    return one(feedType="warning", **props)


def test_levels_and_text_prefix(caplog):
    assert warn(category1="Watch and Act")["level"] == "watch_and_act"
    assert warn(category1="Watch and Act")["rank"] == 2
    assert warn(category1="Emergency Warning")["rank"] == 3
    assert warn(category1="Advice")["rank"] == 1
    assert warn(category1="Community Update")["rank"] == 0
    r = warn(category1="", text="WATCH AND ACT - Bushfire - Leave now")
    assert r["level"] == "watch_and_act"
    with caplog.at_level("INFO", logger="shinigami.hazards"):
        r = warn(category1="Mystery Level")
    assert (r["level"], r["rank"]) == ("unknown", 1)
    assert "hazards: unknown level" in caplog.text and "Mystery" not in caplog.text


def test_status_action_unknown_null():
    r = warn(category1="Advice", status="Not Yet Under Control", action="Stay Informed")
    assert (r["status"], r["action"]) == ("not_under_control", "stay_informed")
    assert one(status="Safe")["status"] == "resolved"
    r = warn(category1="Advice", status="???", action="Dance")
    assert (r["status"], r["action"]) == (None, None)


def test_loc_sanitised_and_no_leaks():
    assert one(location="a\x00b\n  c" + "x" * 100)["loc"].startswith("a b c")
    assert len(one(location="y" * 100)["loc"]) == 60
    dump = json.dumps(parse_hazards(FIX))
    for leak in ("FIXTURE-CAP-XML", "FIXTURE-WEB-BODY", "FIXTURE-SOURCE-TITLE", "example.invalid"):
        assert leak not in dump
    assert "WATCH AND ACT" not in dump


def test_geometry_kept_or_dropped():
    recs = {r["id"]: r for r in parse_hazards(FIX)}
    assert recs["W-WATCH-1"]["rings"] and not recs["W-WATCH-1"]["pts"]
    assert "I-NOGEO-1" not in recs and len(recs) == 8


@respx.mock
async def test_pending_before_refresh(tmp_path):
    p = HazardsProvider(VicFeed())
    layer = p.query(ctx_for(tmp_path, lambda: T0), *CBD, T0)
    assert layer.status == "pending"
    assert [(i.id, i.detail["state"]) for i in layer.items] == [("haz:feed", "loading")]


@respx.mock
async def test_nearby_order_banner_and_severity(tmp_path):
    p, ctx, _ = await loaded(tmp_path)
    layer = p.query(ctx, *CBD, T0)
    ids = [i.id for i in layer.items]
    assert ids[-1] == "haz:feed" and len(ids) == 7
    assert "haz:I-FAR-1" not in ids and "haz:I-GALE-1" not in ids
    by = {i.id: i for i in layer.items}
    assert by["haz:feed"].detail["state"] == "ok" and by["haz:feed"].detail["count_near"] == 6
    sevs = [i.severity for i in layer.items[:-1]]
    assert sevs[:2] == [3, 3]
    w = by["haz:W-WATCH-1"]
    d = w.detail
    assert (d["covers"], d["dist_m"], d["dir"], d["banner"], w.severity) == (True, 0, None, True, 3)
    e = by["haz:W-EMERG-1"]
    assert e.detail["banner"] and e.detail["dir"] == "NE" and 7000 < e.detail["dist_m"] < 9000
    adv = by["haz:W-ADV-1"]
    assert adv.severity == 1 and not adv.detail["banner"] and adv.detail["dir"] == "S"
    assert by["haz:I-BURN-1"].severity == 0 and by["haz:I-BURN-1"].detail["planned"]
    unk = by["haz:W-UNK-1"]
    assert unk.severity == 1 and unk.detail["level"] == "unknown"
    assert by["haz:I-GRASS-1"].severity == 1
    assert w.detail["rings"] and by["haz:I-BURN-1"].detail["rings"] is None
    assert w.geom["coordinates"] == w.detail["label_pt"]
    assert not FORBIDDEN.search(layer.model_dump_json())


@respx.mock
async def test_far_warning_has_no_banner(tmp_path):
    p, ctx, _ = await loaded(tmp_path)
    layer = p.query(ctx, -37.8136 - 0.115, 144.9631, T0)  # about 13 km further south
    e = next(i for i in layer.items if i.id == "haz:W-EMERG-1")
    assert e.severity == 3 and not e.detail["banner"]


@respx.mock
async def test_stale_keeps_severity_and_banner(tmp_path):
    p, ctx, _ = await loaded(tmp_path)
    layer = p.query(ctx, *CBD, T0 + 301)
    assert layer.status == "stale"
    by = {i.id: i for i in layer.items}
    assert by["haz:W-EMERG-1"].severity == 3 and by["haz:W-EMERG-1"].detail["banner"]
    assert by["haz:feed"].detail["state"] == "stale"
    assert not FORBIDDEN.search(layer.model_dump_json())


@respx.mock
async def test_failure_keeps_row_or_errors(tmp_path):
    p, ctx, clock = await loaded(tmp_path)
    respx.get(URL).respond(503)
    clock[0] += 61
    with pytest.raises(httpx.HTTPStatusError):
        await p.refresh(ctx)
    layer = p.query(ctx, *CBD, clock[0])
    assert layer.as_of == T0 and p.state == "ok" and len(layer.items) == 7
    fresh = HazardsProvider(VicFeed())
    ctx2 = ctx_for(tmp_path, lambda: T0)
    ctx2.store = Store(tmp_path / "other.db")
    with pytest.raises(httpx.HTTPStatusError):
        await fresh.refresh(ctx2)
    layer = fresh.query(ctx2, *CBD, T0)
    assert layer.status == "error" and layer.items[0].detail["state"] == "unavailable"
    assert not FORBIDDEN.search(layer.model_dump_json())


@respx.mock
async def test_empty_and_far_point(tmp_path):
    p, ctx, _ = await loaded(tmp_path, {"features": []})
    layer = p.query(ctx, *CBD, T0)
    assert layer.items[0].detail["state"] == "empty" and p.state == "empty"
    assert not FORBIDDEN.search(layer.model_dump_json())
    p, ctx, _ = await loaded(tmp_path, FIX)
    far = p.query(ctx, -33.0, 140.0, T0)
    assert [i.id for i in far.items] == ["haz:feed"]
    assert far.items[0].detail["state"] == "ok" and far.items[0].detail["count_near"] == 0
    assert not FORBIDDEN.search(far.model_dump_json())
