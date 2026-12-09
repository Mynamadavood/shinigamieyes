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
