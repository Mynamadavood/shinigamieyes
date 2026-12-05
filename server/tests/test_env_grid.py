import io
import zipfile
from datetime import UTC, datetime
from pathlib import Path

import pytest
from shinigami.providers.grid import (
    newest_zip,
    parse_dispatchis,
    parse_oe_mix,
    parse_rooftop,
)

FIX = Path(__file__).parent / "fixtures"


def make_zip(text: str, name="X.CSV") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(name, text)
    return buf.getvalue()


DISPATCH = (FIX / "nemweb_dispatchis.csv").read_text(encoding="utf-8")


def test_parse_dispatchis():
    d = parse_dispatchis(make_zip(DISPATCH))
    assert d["end_ts"] == datetime(2026, 11, 20, 11, 10, tzinfo=UTC).timestamp()
    assert d["rrp"] == 161.65 and d["demand_mw"] == 5399.4
    assert d["wind_mw"] == 354 and d["utility_solar_mw"] == 0


def test_parse_dispatchis_extra_column_and_missing_price():
    extra = DISPATCH.replace("RRP,EEP", "NEWCOL,RRP,EEP")  # header shift without data shift
    with pytest.raises(ValueError):
        parse_dispatchis(make_zip(extra.replace("VIC1", "TAS1")))
    ok = DISPATCH.replace(",EXTRACOL", ",EXTRACOL,ANOTHER").replace(",x\n", ",x,y\n")
    assert parse_dispatchis(make_zip(ok))["rrp"] == 161.65


def test_zip_member_too_large():
    big = "C," + "a" * 5_100_000
    with pytest.raises(ValueError):
        parse_dispatchis(make_zip(big))


def test_newest_zip():
    html = (FIX / "nemweb_listing.html").read_text(encoding="utf-8")
    assert newest_zip(html, "PUBLIC_DISPATCHIS_") == "PUBLIC_DISPATCHIS_202611202110_0000000002.zip"
    assert newest_zip(html, "PUBLIC_NOPE_") is None


def test_parse_rooftop():
    z = make_zip((FIX / "nemweb_rooftop.csv").read_text(encoding="utf-8"))
    assert parse_rooftop(z) == 812.5


def test_parse_oe_mix():
    import json

    mix = parse_oe_mix(json.loads((FIX / "oe_power_vic.json").read_text(encoding="utf-8")))
    assert mix == {"coal": 3200.0, "gas": 150.0, "hydro": 300.0, "wind": 354.0}


# ---- provider ----
import json
import logging

import httpx
import respx
from shinigami.providers.base import ProviderContext
from shinigami.providers.grid import (
    DISPATCH_DIR,
    OE_URL,
    ROOFTOP_DIR,
    GridProvider,
    price_name,
)
from shinigami.store import Store

END = datetime(2026, 11, 20, 11, 10, tzinfo=UTC).timestamp()
NOW = END - 120
LISTING = (FIX / "nemweb_listing.html").read_text(encoding="utf-8")
DZ = "PUBLIC_DISPATCHIS_202611202110_0000000002.zip"
RZ = "PUBLIC_ROOFTOP_PV_ACTUAL_SATELLITE_20261120203000_0000000009.zip"
RLIST = f'<a href="{RZ}">{RZ}</a>'
OE_JSON = json.loads((FIX / "oe_power_vic.json").read_text(encoding="utf-8"))


def ctx_for(tmp_path, now=NOW):
    return ProviderContext(
        settings=None, clock=lambda: now, store=Store(tmp_path / "g.db"), http=httpx.AsyncClient()
    )


def mock_all(oe=None):
    respx.get(DISPATCH_DIR).respond(200, text=LISTING)
    dz = respx.get(DISPATCH_DIR + DZ).respond(200, content=make_zip(DISPATCH))
    respx.get(ROOFTOP_DIR).respond(200, text=RLIST)
    respx.get(ROOFTOP_DIR + RZ).respond(
        200, content=make_zip((FIX / "nemweb_rooftop.csv").read_text(encoding="utf-8"))
    )
    r = respx.get(OE_URL).respond(**(oe or {"status_code": 200, "json": OE_JSON}))
    return dz, r


@respx.mock
async def test_refresh_query_oe(tmp_path):
    mock_all()
    ctx = ctx_for(tmp_path)
    p = GridProvider()
    await p.refresh(ctx)
    layer = p.query(ctx, 0, 0, NOW)
    by = {i.id: i for i in layer.items}
    assert layer.status == "fresh" and "OpenElectricity" in layer.attribution
    assert by["grid:price"].name == "Spot price $162/MWh"
    assert by["grid:price"].target_ts == END and by["grid:price"].verb == "next price"
    assert (
        by["grid:mix"].detail["source"] == "oe" and by["grid:mix"].detail["display"] == "coal 80%"
    )
    assert by["grid:solar"].detail["display"] == "13%"  # 812.5 / (5399.4 + 812.5)
    assert all(i.severity == 0 and i.detail["info_only"] is True for i in layer.items)
    assert p.mix_source == "oe"


@respx.mock
async def test_unchanged_name_skips_zip(tmp_path):
    dz, _ = mock_all()
    ctx = ctx_for(tmp_path)
    p = GridProvider()
    await p.refresh(ctx)
    await p.refresh(ctx)
    assert dz.call_count == 1


@respx.mock
@pytest.mark.parametrize("status", [401, 500])
async def test_oe_failure_falls_back(tmp_path, status):
    mock_all({"status_code": status})
    ctx = ctx_for(tmp_path)
    p = GridProvider()
    await p.refresh(ctx)
    mix = {i.id: i for i in p.query(ctx, 0, 0, NOW).items}["grid:mix"]
    assert mix.detail["source"] == "nemweb" and mix.detail["partial"] is True
    assert [m[0] for m in mix.detail["mix"]] == ["rooftop", "wind"]


@respx.mock
async def test_no_mix_at_all(tmp_path):
    mock_all({"status_code": 500})
    respx.get(ROOFTOP_DIR).respond(500)
    ctx = ctx_for(tmp_path)
    p = GridProvider()
    await p.refresh(ctx)
    # wind 354 still present from nemweb; zero it to hit the "none" branch
    zero = DISPATCH.replace(",354,0,x", ",0,0,x")
    respx.get(DISPATCH_DIR + DZ).respond(200, content=make_zip(zero))
    p2 = GridProvider()
    await p2.refresh(ctx)
    by = {i.id: i for i in p2.query(ctx, 0, 0, NOW).items}
    assert by["grid:mix"].detail["source"] == "none" and by["grid:mix"].detail["display"] == "--"
    assert by["grid:price"].name == "Spot price $162/MWh"


@respx.mock
async def test_last_ts_is_data_age_not_poll_time(tmp_path):
    """Review WR-S3: a stalled feed (same newest file) must not look freshly polled."""
    mock_all()
    now = [NOW]
    ctx = ProviderContext(
        settings=None,
        clock=lambda: now[0],
        store=Store(tmp_path / "g.db"),
        http=httpx.AsyncClient(),
    )
    p = GridProvider()
    await p.refresh(ctx)
    now[0] = NOW + 3600  # an hour later AEMO still lists the same file
    await p.refresh(ctx)
    assert p.last_ts == END


@respx.mock
async def test_bad_rooftop_csv_never_fails_price(tmp_path):
    """Review WR-S8: a csv.Error in the best-effort rooftop zip keeps the price refresh."""
    mock_all()
    bad = make_zip('I,X,Y,1\nD,X,Y,"' + "a" * 200_000 + '"\n')  # field over csv's 128 KB limit
    respx.get(ROOFTOP_DIR + RZ).respond(200, content=bad)
    ctx = ctx_for(tmp_path)
    p = GridProvider()
    await p.refresh(ctx)
    assert p.query(ctx, 0, 0, NOW).items[0].name == "Spot price $162/MWh"


@respx.mock
async def test_fetched_time_is_never_in_the_future(tmp_path):
    """Review WR-S9: SETTLEMENTDATE is the interval end; freshness fields use poll time."""
    mock_all()
    ctx = ctx_for(tmp_path)  # NOW = END - 120
    p = GridProvider()
    await p.refresh(ctx)
    layer = p.query(ctx, 0, 0, NOW)
    assert layer.as_of == NOW and layer.rev == int(NOW)
    assert all(i.fetched_at == NOW for i in layer.items)
    assert layer.items[0].target_ts == END
    assert p.query(ctx, 0, 0, END + 900).status == "fresh"
    assert p.query(ctx, 0, 0, END + 901).status == "stale"


@respx.mock
async def test_listing_failure_keeps_previous(tmp_path):
    mock_all()
    ctx = ctx_for(tmp_path)
    p = GridProvider()
    await p.refresh(ctx)
    respx.get(DISPATCH_DIR).respond(500)
    with pytest.raises(httpx.HTTPStatusError):
        await p.refresh(ctx)
    assert p.query(ctx, 0, 0, NOW).items[0].name == "Spot price $162/MWh"


@respx.mock
async def test_rooftop_throttle(tmp_path):
    mock_all()
    ctx = ctx_for(tmp_path)
    p = GridProvider()
    await p.refresh(ctx)
    await p.refresh(ctx)
    assert respx.routes[2].call_count == 1  # rooftop listing fetched once


@respx.mock
async def test_listing_too_big(tmp_path):
    mock_all()
    respx.get(DISPATCH_DIR).respond(200, content=b"a" * 2_000_001)
    with pytest.raises(ValueError):
        await GridProvider().refresh(ctx_for(tmp_path))


def test_price_names():
    assert price_name(15500.0) == "Spot price $15,500/MWh"
    assert price_name(-32.4) == "Spot price -$32/MWh"


def test_pending(tmp_path):
    assert GridProvider().query(ctx_for(tmp_path), 0, 0, NOW).status == "pending"


@respx.mock
async def test_key_header_and_no_leak(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    _, oe = mock_all()
    ctx = ctx_for(tmp_path)
    p = GridProvider()
    await p.refresh(ctx)
    assert "authorization" not in oe.calls[0].request.headers
    k = GridProvider("FAKE-OE-KEY")
    await k.refresh(ctx)
    assert oe.calls[1].request.headers["authorization"] == "Bearer FAKE-OE-KEY"
    assert k.has_key and not p.has_key
    assert "FAKE-OE-KEY" not in caplog.text
    assert "FAKE-OE-KEY" not in k.query(ctx, 0, 0, NOW).model_dump_json()
