import json
from pathlib import Path

from shinigami.providers import ships
from shinigami.providers.base import ProviderContext
from shinigami.providers.ships import AisStore, ShipsProvider, parse_ais

FIX = Path(__file__).parent / "fixtures"
NOW = 1_800_000_000.0
BAY = (-37.95, 144.85)  # inside BAY_BBOX
CTX = ProviderContext(settings=None, clock=lambda: NOW)


def _fx(name):
    return json.loads((FIX / name).read_text("utf-8"))


def test_parse_position_fixture():
    msgs = _fx("aisstream_position.json")
    p1, p2, p3, p4, p5 = (parse_ais(m) for m in msgs)
    assert p1 == {
        "kind": "position",
        "mmsi": 200000001,
        "lat": -38.0,
        "lon": 144.8,
        "sog": 12.4,
        "cog": 87,
    }
    assert p2["lat"] == -37.95 and p2["cog"] is None  # Latitude casing; cog 360 = n/a
    assert p3["sog"] is None  # 102.3 = n/a
    assert p4 is None  # lat 91 out of range
    assert p5 is None  # unknown MessageType


def test_metadata_casing_and_missing_mmsi():
    m = _fx("aisstream_position.json")[0]
    m["MetaData"] = {"mmsi": 5, "LATITUDE": -38.0}
    del m["Message"]["PositionReport"]["Latitude"]
    assert parse_ais(m)["lat"] == -38.0
    m["MetaData"] = {}
    del m["Message"]["PositionReport"]["UserID"]
    assert parse_ais(m) is None
    assert parse_ais("x") is None


def test_parse_static_and_names():
    s1, s2 = (parse_ais(m) for m in _fx("aisstream_static.json"))
    assert s1 == {"kind": "static", "mmsi": 200000001, "name": "SPIRIT OF TEST", "type_code": 60}
    assert s2["name"] is None and s2["type_code"] == 70
    assert ships.clean_name("A" * 30) == "A" * 20
    assert ships.clean_name("") is None and ships.clean_name(5) is None


def test_store_merge_prune_newest():
    st = AisStore()
    st.update_position(1, -38.0, 144.8, 5.0, 10, NOW)
    st.update_static(1, "ONE", 60, NOW + 1)
    snap = st.snapshot()
    assert snap[1]["name"] == "ONE" and snap[1]["lat"] == -38.0
    assert st.newest_ts == NOW + 1
    st.update_static(2, "NOPOS", 70, NOW)
    assert 2 not in st.snapshot()  # no position yet
    st.prune(NOW + 1900)
    assert st.snapshot() == {}


def test_no_source_is_no_key():
    p = ShipsProvider(AisStore())
    layer = p.query(CTX, *BAY, NOW)
    assert layer.status == "pending"
    assert layer.attribution == "Ships: AIS via aisstream.io"
    assert [i.group for i in layer.items] == ["ships_summary"]
    assert layer.items[0].detail["state"] == "no_key"


def _full(n=10):
    st = AisStore()
    for i in range(n):
        st.update_position(200000100 + i, -37.95 - i * 0.01, 144.85, 4.0, 90, NOW - 5)
        st.update_static(200000100 + i, f"BOAT {i}", 70, NOW - 5)
    p = ShipsProvider(st, has_source=True)
    p.note_message()
    return st, p


def test_nearest_eight_and_no_identifiers():
    _, p = _full()
    layer = p.query(CTX, *BAY, NOW)
    assert layer.status == "fresh"
    vessels = [i for i in layer.items if i.group == "ship"]
    assert len(vessels) == 8
    assert [i.detail["name"] for i in vessels][:2] == ["BOAT 0", "BOAT 1"]
    assert all(i.id.startswith("ship:") and len(i.id) == 15 for i in vessels)
    summ = layer.items[-1]
    assert summ.detail["state"] == "ok" and summ.detail["count"] == 10
    assert summ.detail["nearest_name"] == "BOAT 0"
    blob = json.dumps(layer.model_dump())
    for bad in ("2000001", "9999991", "TEST1", "NOWHERE", "ImoNumber", "CallSign", "Destination"):
        assert bad not in blob


def test_out_of_coverage():
    _, p = _full()
    layer = p.query(CTX, -37.8136, 144.9631 + 2.0, NOW)
    assert layer.status == "out_of_coverage" and layer.items == []


def test_offline_and_recovery():
    st, p = _full(1)
    assert p.state_at(NOW) == "ok"
    assert p.state_at(NOW + 700) == "source_offline"
    st.update_position(9, -38.0, 144.8, 1.0, 1, NOW + 700)
    assert p.state_at(NOW + 701) == "ok"
    for _ in range(3):
        p.note_connect_failed()
    assert p.state_at(NOW + 701) == "source_offline"
    p.note_message()
    assert p.state_at(NOW + 701) == "ok"
    layer = p.query(CTX, *BAY, NOW + 5000)
    assert layer.status == "pending" and [i.group for i in layer.items] == ["ships_summary"]


async def test_refresh_only_prunes():
    st, p = _full(1)
    await p.refresh(ProviderContext(settings=None, clock=lambda: NOW + 4000))
    assert st.snapshot() == {}


def test_meta():
    m = ShipsProvider(AisStore()).meta
    assert (m.id, m.tier, m.interval_s, m.ttl_s, m.stale_after_s) == (
        "ships",
        "polled",
        30,
        30,
        600,
    )
    assert m.exact_location_only and m.live_only


# ---- adapter, settings, health (task 2) ----
import asyncio
import logging

import httpx
import pytest
from pydantic import SecretStr
from shinigami.main import create_app

KEY = "test-ais-key-not-real"


class FakeWS:
    def __init__(self, frames):
        self.frames, self.sent = frames, []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def send(self, s):
        self.sent.append(s)

    def __aiter__(self):
        return self._gen()

    async def _gen(self):
        for f in self.frames:
            yield f
        await asyncio.Event().wait()  # stay connected until cancelled


async def test_run_aisstream_subscribes_and_feeds(monkeypatch):
    ws = FakeWS(
        [json.dumps(m).encode() for m in _fx("aisstream_position.json")[:1]]
        + [json.dumps(m) for m in _fx("aisstream_static.json")[:1]]
        + [b"\xff not json"]
    )
    monkeypatch.setattr(ships.websockets, "connect", lambda *a, **k: ws)
    st = AisStore()
    p = ShipsProvider(st, has_source=True)
    task = asyncio.create_task(ships.run_aisstream(st, SecretStr(KEY), p))
    for _ in range(50):
        await asyncio.sleep(0.01)
        if st.snapshot().get(200000001, {}).get("name"):
            break
    assert p.state == "ok"
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert len(ws.sent) == 1
    sub = json.loads(ws.sent[0])
    assert sub["APIKey"] == KEY
    assert sub["BoundingBoxes"] == [[[-38.45, 144.2], [-37.75, 145.2]]]
    assert sub["FilterMessageTypes"] == [
        "PositionReport",
        "StandardClassBPositionReport",
        "ShipStaticData",
    ]
    assert st.snapshot()[200000001]["name"] == "SPIRIT OF TEST"


async def test_run_aisstream_backoff_and_offline(monkeypatch, caplog):
    def boom(*a, **k):
        raise OSError(f"wss://stream.aisstream.io {KEY}")

    sleeps = []

    async def fake_sleep(s):
        sleeps.append(s)
        if len(sleeps) >= 8:
            raise asyncio.CancelledError

    monkeypatch.setattr(ships.websockets, "connect", boom)
    monkeypatch.setattr(ships, "_sleep", fake_sleep)
    st = AisStore()
    p = ShipsProvider(st, has_source=True)
    with caplog.at_level(logging.DEBUG), pytest.raises(asyncio.CancelledError):
        await ships.run_aisstream(st, SecretStr(KEY), p)
    base = [30, 60, 120, 240, 480, 900, 900, 900]
    assert all(b * 0.8 <= s <= b * 1.2 for b, s in zip(base, sleeps, strict=True))
    assert p.state == "source_offline"
    assert "ships: OSError" in caplog.text
    assert KEY not in caplog.text and "aisstream.io" not in caplog.text


def test_settings_alias_and_repr(settings, monkeypatch):
    monkeypatch.setenv("AISSTREAM_KEY", KEY)
    s = type(settings)(
        **{
            k: getattr(settings, k)
            for k in type(settings).model_fields
            if k.endswith(("_dir", "_path"))
        },
        ptv_devid=None,
        ptv_key=None,
    )
    assert s.aisstream_api_key.get_secret_value() == KEY
    assert KEY not in repr(s)


async def test_health_ships_no_key_and_keyed(settings, monkeypatch):
    app = create_app(settings, start_runtime=False)
    assert not hasattr(app.state, "ais_task")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        body = (await c.get("/api/health")).json()
    assert body["ships"] == {"state": "no_key", "age_s": None}

    monkeypatch.setenv("AISSTREAM_API_KEY", KEY)
    keyed = type(settings)(
        **{
            k: getattr(settings, k)
            for k in type(settings).model_fields
            if k.endswith(("_dir", "_path"))
        },
        ptv_devid=None,
        ptv_key=None,
    )
    app = create_app(keyed, start_runtime=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        r = await c.get("/api/health")
    assert r.json()["ships"]["state"] == "connecting"
    assert KEY not in r.text


def test_env_example_has_new_name():
    txt = (Path(__file__).parents[2] / ".env.example").read_text("utf-8")
    assert "# AISSTREAM_API_KEY=" in txt and "AISSTREAM_KEY=" not in txt
