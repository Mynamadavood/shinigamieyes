import json
from pathlib import Path

import httpx
import pytest
import respx
from conftest import FakeRuntime
from shinigami.assemble import assemble_profile
from shinigami.providers.base import ProviderContext
from shinigami.providers.planes import DAY_BUDGET, PlanesProvider, parse_aircraft
from shinigami.schema import ProfileLocation
from shinigami.store import Store

BODY = json.loads((Path(__file__).parent / "fixtures" / "adsb_point.json").read_text("utf-8"))
CBD = (-37.8136, 144.9631)
LOL = "https://api.adsb.lol/v2/point/-37.8/145.0/15"
FI = "https://opendata.adsb.fi/api/v3/lat/-37.8/lon/145.0/dist/15"
T0 = 1_800_000_000.0


def make(tmp_path, clock=None, runtime=None):
    clock = clock if clock is not None else [T0]
    ctx = ProviderContext(
        settings=None,
        clock=lambda: clock[0],
        store=Store(tmp_path / "p.db"),
        http=httpx.AsyncClient(),
        runtime=runtime,
    )
    return PlanesProvider(), ctx, clock


def by_hex(rows):
    return {r["hex"]: r for r in rows}


def test_parse_whitelist_and_sanitising():
    rows = by_hex(parse_aircraft(BODY))
    assert "7c1002" not in rows and "7c1003" not in rows  # ground, no position
    q = rows["7c6b2a"]
    assert q["callsign"] == "QFA401" and q["alt_m"] == 3200 and q["heli"] is False
    assert q["squawk"] is None and q["emergency"] is False
    assert rows["7c1001"]["heli"] is True
    e = rows["7c1004"]
    assert e["emergency"] is True and e["squawk"] == "7700"
    bad = rows["7c1006"]
    assert bad["callsign"] is None and bad["reg"] is None and bad["type"] == "DH8D"
    dumped = json.dumps(list(rows.values()))
    for word in ("ownOp", "year", "dbFlags", "TEST OWNER"):
        assert word not in dumped


async def test_no_view_no_calls(tmp_path):
    p, ctx, _ = make(tmp_path)
    with respx.mock(assert_all_called=False) as m:
        await p.refresh(ctx)
        assert await p.nudge_refresh(ctx) is False
        assert m.calls.call_count == 0


@respx.mock
async def test_fetches_cell_centre_only(tmp_path):
    p, ctx, _ = make(tmp_path)
    route = respx.get(LOL).respond(200, json=BODY)
    p.query(ctx, *CBD, T0)
    await p.refresh(ctx)
    assert route.call_count == 1
    assert str(route.calls[0].request.url) == LOL
    assert p.source == "adsb.lol" and p.budget_left(ctx) == DAY_BUDGET - 1


@respx.mock
async def test_budget_exhausted_uses_fi_and_old_stamps_ignored(tmp_path):
    p, ctx, _ = make(tmp_path)
    ctx.store.put_layer("planes", "budget", {"ts": [T0 - 100 - i for i in range(DAY_BUDGET)]}, T0)
    lol = respx.get(LOL).respond(200, json=BODY)
    fi = respx.get(FI).respond(200, json=BODY)
    p.query(ctx, *CBD, T0)
    await p.refresh(ctx)
    assert lol.call_count == 0 and fi.call_count == 1 and p.source == "adsb.fi"
    assert ctx.store.get_layer("planes", "-37.8,145.0")[0]["source"] == "adsb.fi"

    old = [T0 - 86_400 - i for i in range(DAY_BUDGET)]
    ctx.store.put_layer("planes", "budget", {"ts": old}, T0)
    assert PlanesProvider().budget_left(ctx) == DAY_BUDGET


@respx.mock
@pytest.mark.parametrize("fail", [httpx.Response(429), httpx.ConnectTimeout("t")])
async def test_lol_failure_falls_back_once(tmp_path, fail):
    p, ctx, _ = make(tmp_path)
    respx.get(LOL).mock(side_effect=[fail])
    fi = respx.get(FI).respond(200, json=BODY)
    p.query(ctx, *CBD, T0)
    await p.refresh(ctx)
    assert fi.call_count == 1 and p.source == "adsb.fi" and p.state == "ok"


@respx.mock
async def test_both_fail_raises_and_keeps_row(tmp_path):
    p, ctx, _ = make(tmp_path)
    respx.get(LOL).respond(200, json=BODY)
    p.query(ctx, *CBD, T0)
    await p.refresh(ctx)
    respx.get(LOL).respond(500)
    respx.get(FI).respond(503)
    with pytest.raises(RuntimeError):
        await p.refresh(ctx)
    assert ctx.store.get_layer("planes", "-37.8,145.0") is not None
    assert p.state == "ok"


@respx.mock
async def test_view_window_and_cell_cap(tmp_path):
    p, ctx, _ = make(tmp_path)
    route = respx.get(url__regex=r"https://api\.adsb\.lol/.*").respond(200, json=BODY)
    p.query(ctx, -37.8, 144.5, T0 - 130)  # too old
    p.query(ctx, -37.8, 144.6, T0 - 30)
    p.query(ctx, -37.8, 144.7, T0 - 20)
    p.query(ctx, -37.8, 144.8, T0 - 10)
    await p.refresh(ctx)
    urls = sorted(str(c.request.url) for c in route.calls)
    assert urls == [
        "https://api.adsb.lol/v2/point/-37.8/144.7/15",
        "https://api.adsb.lol/v2/point/-37.8/144.8/15",
    ]


@respx.mock
async def test_budget_survives_restart(tmp_path):
    p, ctx, _ = make(tmp_path)
    respx.get(LOL).respond(200, json=BODY)
    p.query(ctx, *CBD, T0)
    await p.refresh(ctx)
    assert PlanesProvider().budget_left(ctx) == DAY_BUDGET - 1


def test_query_pending_nudges(tmp_path):
    rt = FakeRuntime()
    p, ctx, _ = make(tmp_path, runtime=rt)
    lay = p.query(ctx, *CBD, T0)
    assert lay.status == "pending" and rt.nudges == ["planes"]
    assert [i.detail["state"] for i in lay.items] == ["loading"]


@respx.mock
async def test_query_items_order_and_summary(tmp_path):
    p, ctx, _ = make(tmp_path)
    respx.get(LOL).respond(200, json=BODY)
    p.query(ctx, *CBD, T0)
    await p.refresh(ctx)
    lay = p.query(ctx, *CBD, T0)
    assert lay.status == "fresh"
    planes, summary = lay.items[:-1], lay.items[-1]
    ids = [i.id for i in planes]
    assert ids[0] == "plane:7c1001"  # helicopter first, then lowest altitude
    alts = [i.detail["alt_m"] for i in planes[1:]]
    assert alts == sorted(alts)
    assert "plane:7c1005" not in ids and "plane:7c1008" not in ids  # far / too old
    assert summary.detail["state"] == "ok" and summary.detail["count"] == len(planes)
    assert summary.detail["source"] == "adsb.lol" and summary.detail["nearest_id"] in ids
    blob = lay.model_dump_json()
    for word in ("ownOp", "TEST OWNER", "dbFlags"):
        assert word not in blob
    emerg = next(i for i in planes if i.id == "plane:7c1004")
    assert emerg.detail["squawk"] == "7700" and "squawk" not in planes[1].detail
    lay2 = p.query(ctx, *CBD, T0 + 200)
    assert lay2.status == "stale"


@respx.mock
async def test_dead_reckoning(tmp_path):
    p, ctx, _ = make(tmp_path)
    ac = {
        "hex": "abcdef", "alt_baro": 5000, "gs": 300, "track": 90,
        "lat": -37.8136, "lon": 144.9631, "seen_pos": 5,
    }  # fmt: skip
    respx.get(LOL).respond(200, json={"now": 1, "ac": [ac]})
    p.query(ctx, *CBD, T0)
    await p.refresh(ctx)
    lay = p.query(ctx, *CBD, T0 + 25)  # 25 s since fetch + 5 s seen_pos = 30 s
    it = lay.items[0]
    assert 4400 < it.detail["dist_m"] < 4800 and it.detail["dir"] == "E"
    assert it.detail["pos_ts"] == T0 - 5 and it.detail["gs_kmh"] == 560
    assert it.geom["coordinates"][0] > 144.9631
    lay = p.query(ctx, *CBD, T0 + 116)  # 121 s total age
    assert len(lay.items) == 1 and lay.items[0].id == "sky:planes"


@respx.mock
async def test_unavailable_when_failed_without_row(tmp_path):
    p, ctx, _ = make(tmp_path)
    respx.get(LOL).respond(500)
    respx.get(FI).respond(500)
    p.query(ctx, *CBD, T0)
    with pytest.raises(RuntimeError):
        await p.refresh(ctx)
    lay = p.query(ctx, *CBD, T0)
    assert lay.status == "error" and lay.items[0].detail["state"] == "unavailable"


@respx.mock
async def test_pin_gets_no_planes_search_does(tmp_path):
    p, ctx, _ = make(tmp_path)
    rt = FakeRuntime()
    ctx.runtime = rt
    pin = assemble_profile(
        ctx, [p], ProfileLocation(source="pin", lat=CBD[0], lon=CBD[1]), *CBD, exact_ok=True
    )
    assert "planes" not in pin.layers
    s = assemble_profile(
        ctx, [p], ProfileLocation(source="search", lat=CBD[0], lon=CBD[1]), *CBD, exact_ok=True
    )
    assert "planes" in s.layers
