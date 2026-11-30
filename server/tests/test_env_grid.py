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
