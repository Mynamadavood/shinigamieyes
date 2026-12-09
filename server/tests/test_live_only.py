"""D-07 / D-13: live_only and point_dependent gates on every server path."""

import asyncio
import json
import time

import pytest
from conftest import FakeRuntime
from shinigami.api import stream as stream_mod
from shinigami.assemble import assemble_profile, exact_allowed, query_point
from shinigami.geo import snap_cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.runtime import EventBus, Runtime
from shinigami.schema import Layer, ProfileLocation

LAT, LON = -37.8136, 144.9631


def _layer(pid, now):
    return Layer(id=pid, status="fresh", rev=1, as_of=now, attribution="x", items=[])


class Spy(Provider):
    def __init__(self, pid, tier="polled", **flags):
        self.meta = ProviderMeta(
            id=pid, tier=tier, ttl_s=60, stale_after_s=None, attribution="x",
            interval_s=60 if tier == "polled" else None, **flags,
        )  # fmt: skip
        self.points: list[tuple[float, float]] = []

    def query(self, ctx, lat, lon, now):
        self.points.append((lat, lon))
        return _layer(self.meta.id, now)


def _ctx(runtime=None, bus=None):
    return ProviderContext(settings=None, clock=time.time, bus=bus, runtime=runtime)


def _loc(src):
    return ProfileLocation(source=src, lat=LAT, lon=LON)


@pytest.mark.parametrize("exact_ok", [True, False])
def test_exact_allowed_live_only(exact_ok):
    p = Spy("sat", live_only=True)
    assert exact_allowed(p, True, exact_ok) is False
    assert exact_allowed(p, False, exact_ok) is True
    plain = Spy("plain")
    assert exact_allowed(plain, True, exact_ok) is True
    ex = Spy("ex", exact_location_only=True)
    assert exact_allowed(ex, True, exact_ok) is exact_ok


def test_query_point():
    cell = snap_cell(LAT, LON)
    assert query_point(Spy("a"), False, LAT, LON) == (LAT, LON)
    assert query_point(Spy("e", exact_location_only=True), True, LAT, LON) == (LAT, LON)
    assert query_point(Spy("a"), True, LAT, LON) == (cell.lat, cell.lon)


def test_assemble_omits_live_only_for_pin_and_never_fetches():
    rt = FakeRuntime()
    ex = Spy("ex", exact_location_only=True, live_only=True)
    od = Spy("od", tier="on_demand", live_only=True)
    plain = Spy("plain")
    ctx = _ctx(runtime=rt)
    pin = assemble_profile(ctx, [ex, od, plain], _loc("pin"), LAT, LON, exact_ok=True)
    assert set(pin.layers) == {"plain"}
    assert rt.requests == [] and od.points == [] and ex.points == []
    search = assemble_profile(ctx, [ex, od, plain], _loc("search"), LAT, LON, exact_ok=True)
    assert set(search.layers) == {"ex", "od", "plain"}


def test_publish_point_dependent_is_a_touch_not_a_query():
    bus = EventBus()
    q = bus.subscribe()
    p = Spy("pd", point_dependent=True)
    Runtime(_ctx(bus=bus), [p])._publish_layer(p, "global", 0.0, 0.0)
    assert q.get_nowait() == {"type": "touch", "provider": "pd"}
    assert p.points == []


async def _frames(app, loc, providers, events, exact_ok=False):
    ctx = app.state.ctx

    async def dc():
        return False

    gen = stream_mod.event_stream(ctx, providers, loc, LAT, LON, dc, exact_ok=exact_ok)
    await gen.__anext__()  # hello
    n = sum(1 for p in providers if exact_allowed(p, loc.source == "pin", exact_ok))
    for _ in range(n):
        await gen.__anext__()
    for ev in events:
        ctx.bus.publish(ev)
    ctx.bus.publish(_broadcast("x", "sentinel", "global"))  # unknown provider: always forwarded
    out = []
    while True:
        out.append(json.loads((await asyncio.wait_for(gen.__anext__(), 3)).data)["id"])
        if out[-1] == "sentinel":
            break
    await gen.aclose()
    return out


def _broadcast(provider, layer_id, cell):
    layer = {
        "id": layer_id,
        "status": "fresh",
        "rev": 1,
        "as_of": 1.0,
        "attribution": "",
        "items": [],
    }
    return {"type": "layer", "provider": provider, "cell": cell, "layer": layer}


async def test_touch_point_dependent_gps_and_pin(app):
    cell = snap_cell(LAT, LON)
    touch = [{"type": "touch", "provider": "pd"}]
    gps = Spy("pd", point_dependent=True)
    assert await _frames(app, _loc("gps"), [gps], touch) == ["pd", "sentinel"]
    assert gps.points[-1] == (LAT, LON)
    pin = Spy("pd", point_dependent=True)
    out = await _frames(app, _loc("pin"), [pin], touch)
    assert out == ["pd", "sentinel"]
    assert pin.points[-1] == (cell.lat, cell.lon)


async def test_touch_live_only_sends_nothing_to_pin(app):
    p = Spy("pd", point_dependent=True, live_only=True)
    out = await _frames(app, _loc("pin"), [p], [{"type": "touch", "provider": "pd"}], exact_ok=True)
    assert out == ["sentinel"] and p.points == []


async def test_layer_broadcast_live_only_gate(app):
    cell = snap_cell(LAT, LON).id
    sat = Spy("sat", tier="on_demand", live_only=True)
    ev = [_broadcast("sat", "sat", cell)]
    assert await _frames(app, _loc("pin"), [sat], ev) == ["sentinel"]
    assert await _frames(app, _loc("gps"), [sat], ev) == ["sat", "sentinel"]
