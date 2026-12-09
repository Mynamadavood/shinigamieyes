"""Satellites provider (05-07): persisted elements, block on failure, query without maths."""

import json
from pathlib import Path

import httpx
import respx
from conftest import FakeRuntime
from shinigami import sky
from shinigami.assemble import assemble_profile
from shinigami.geo import snap_cell
from shinigami.providers import satellites as sat_mod
from shinigami.providers.base import ProviderContext
from shinigami.providers.satellites import SATS, SatellitesProvider
from shinigami.schema import ProfileLocation
from shinigami.store import Store

RECORDS = {
    r["NORAD_CAT_ID"]: r
    for r in json.loads(
        (Path(__file__).parent / "fixtures" / "celestrak_gp.json").read_text(encoding="utf-8")
    )
}
LAT, LON = -37.8136, 144.9631
T0 = 1_796_800_000.0  # about the fixture epochs (2026-12-09)
H = 3600.0


def url(sat):
    return sat_mod.CELESTRAK.format(n=SATS[sat][0])


def mock_all():
    return [respx.get(url(s)).respond(200, json=[RECORDS[n]]) for s, (n, _) in SATS.items()]


def ctx_for(path, clock):
    return ProviderContext(
        settings=None, clock=lambda: clock[0], store=Store(path), http=httpx.AsyncClient()
    )


CELL = snap_cell(LAT, LON)


@respx.mock
async def test_fetch_once_per_6h_and_across_restart(tmp_path):
    routes = mock_all()
    clock = [T0]
    ctx = ctx_for(tmp_path / "s.db", clock)
    p = SatellitesProvider()
    await p.fetch_cell(ctx, CELL)
    assert [r.call_count for r in routes] == [1, 1, 1]
    clock[0] += 3 * H
    await p.fetch_cell(ctx, CELL)
    assert [r.call_count for r in routes] == [1, 1, 1]
    # restart: new provider and a new Store on the same file
    ctx2 = ctx_for(tmp_path / "s.db", clock)
    await SatellitesProvider().fetch_cell(ctx2, CELL)
    assert [r.call_count for r in routes] == [1, 1, 1]
    clock[0] += 4 * H  # now 7 h old
    await p.fetch_cell(ctx, CELL)
    assert [r.call_count for r in routes] == [2, 2, 2]


@respx.mock
async def test_403_stops_loop_blocks_2h_keeps_old_elements(tmp_path):
    routes = mock_all()
    clock = [T0]
    ctx = ctx_for(tmp_path / "s.db", clock)
    p = SatellitesProvider()
    await p.fetch_cell(ctx, CELL)
    clock[0] += 7 * H
    for r in routes:
        r.respond(403)
    await p.fetch_cell(ctx, CELL)
    assert [r.call_count for r in routes] == [2, 1, 1]  # stopped at the first
    assert p.health(ctx)["state"] == "blocked"
    clock[0] += 1 * H
    await p.fetch_cell(ctx, CELL)
    assert [r.call_count for r in routes] == [2, 1, 1]
    row = ctx.store.get_layer("satellites", CELL.id)
    assert row[0]["elements"] is True and set(row[0]["passes"]) == set(SATS)
    clock[0] += 1.5 * H  # block over
    await p.fetch_cell(ctx, CELL)
    assert routes[0].call_count == 3


@respx.mock
async def test_wrong_norad_id_is_rejected_and_blocks(tmp_path):
    respx.get(url("iss")).respond(200, json=[RECORDS[48274]])
    clock = [T0]
    ctx = ctx_for(tmp_path / "s.db", clock)
    p = SatellitesProvider()
    await p.fetch_cell(ctx, CELL)
    assert ctx.store.get_layer("satellites", "elements:iss") is None
    assert p.health(ctx)["state"] == "blocked"
    layer = p.query(ctx, LAT, LON, T0)
    assert layer.items[0].detail["state"] == "unavailable"


def test_query_states_and_items(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("query must not propagate")

    monkeypatch.setattr(sky, "visible_passes", boom)
    ctx = ctx_for(tmp_path / "s.db", [T0])
    p = SatellitesProvider()
    layer = p.query(ctx, LAT, LON, T0)
    assert layer.status == "pending" and layer.items[0].detail == {
        "info_only": True,
        "state": "loading",
    }
    ctx.store.put_layer(
        "satellites", CELL.id, {"passes": {s: [] for s in SATS}, "elements": True}, T0
    )
    assert p.query(ctx, LAT, LON, T0).items[0].detail["state"] == "none"

    def ps(start, mx=40):
        return {"start_ts": start, "end_ts": start + 300, "dir": "NW", "end_dir": "SE",
                "max_el": mx, "duration_s": 300}  # fmt: skip

    passes = {
        "iss": [ps(T0 + 100), ps(T0 + 9000), ps(T0 + 20000), ps(T0 + 30000)],
        "tiangong": [ps(T0 - 600), ps(T0 + 50)],  # first already ended
        "hubble": [],
    }
    ctx.store.put_layer("satellites", CELL.id, {"passes": passes, "elements": True}, T0)
    items = p.query(ctx, LAT, LON, T0).items
    assert [i.id for i in items] == ["sky:pass:tiangong", "sky:pass:iss"]
    iss = items[1]
    assert iss.target_ts == T0 + 100 and iss.detail["sat"] == "iss" and iss.name == "ISS visible"
    assert iss.group == "pass_iss" and iss.computed and iss.verb == "visible"
    assert len(iss.detail["passes"]) == 3 and iss.detail["max_el"] == 40
    # in progress keeps its start, then rolls to the next pass once ended
    mid = p.query(ctx, LAT, LON, T0 + 200).items
    assert next(i for i in mid if i.id == "sky:pass:iss").target_ts == T0 + 100
    after = p.query(ctx, LAT, LON, T0 + 500).items
    assert next(i for i in after if i.id == "sky:pass:iss").target_ts == T0 + 9000
    # no elements and nothing computed
    ctx.store.put_layer("satellites", CELL.id, {"passes": {}, "elements": False}, T0)
    assert p.query(ctx, LAT, LON, T0).items[0].detail["state"] == "unavailable"


@respx.mock
async def test_fetch_cell_computes_in_thread_from_stored_elements(tmp_path, monkeypatch):
    mock_all()
    calls = []

    def fake(omm, lat, lon, start, hours, peak_min):
        calls.append((omm["NORAD_CAT_ID"], peak_min))
        return []

    monkeypatch.setattr(sky, "visible_passes", fake)
    ctx = ctx_for(tmp_path / "s.db", [T0])
    await SatellitesProvider().fetch_cell(ctx, CELL)
    assert sorted(calls) == [(20580, 30), (25544, 20), (48274, 20)]


def test_pin_gets_no_layer_search_requests_cell(tmp_path):
    ctx = ctx_for(tmp_path / "s.db", [T0])
    rt = FakeRuntime()
    ctx.runtime = rt
    p = SatellitesProvider()
    pin = assemble_profile(
        ctx, [p], ProfileLocation(source="pin", lat=LAT, lon=LON), LAT, LON, exact_ok=True
    )
    assert "satellites" not in pin.layers and rt.requests == []
    found = assemble_profile(ctx, [p], ProfileLocation(source="search", lat=LAT, lon=LON), LAT, LON)
    assert "satellites" in found.layers and rt.requests == [("satellites", CELL)]
