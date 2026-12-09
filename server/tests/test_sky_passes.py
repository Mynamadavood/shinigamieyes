"""Visible-pass maths (05-07).

Fixture celestrak_gp.json is RECORDED (not synthetic): three OMM records fetched once from
https://celestrak.org/NORAD/elements/gp.php?CATNR=<n>&FORMAT=json on 2026-12-09 for ISS (25544,
epoch 2026-12-08T22:31Z), CSS Tianhe (48274, epoch 2026-12-09T00:25Z) and HST (20580, epoch
2026-12-09T02:11Z). Observer is the public Melbourne CBD test point.
"""

import itertools
import json
import math
import time
from datetime import UTC, datetime
from pathlib import Path

from shinigami import sky

OMMS = {
    r["NORAD_CAT_ID"]: r
    for r in json.loads(
        (Path(__file__).parent / "fixtures" / "celestrak_gp.json").read_text(encoding="utf-8")
    )
}
LAT, LON = -37.8136, 144.9631
PEAK = {25544: 20, 48274: 20, 20580: 30}


def _ts(s: str) -> float:
    return datetime.fromisoformat(s).replace(tzinfo=UTC).timestamp()


def _epoch(n: int) -> float:
    return _ts(OMMS[n]["EPOCH"])


def _geodetic(x, y, z):
    lon = math.degrees(math.atan2(y, x))
    p = math.hypot(x, y)
    lat = math.atan2(z, p * (1 - sky.WGS84_E2))
    for _ in range(6):
        n = sky.WGS84_A / math.sqrt(1 - sky.WGS84_E2 * math.sin(lat) ** 2)
        lat = math.atan2(z + sky.WGS84_E2 * n * math.sin(lat), p)
    return math.degrees(lat), lon


def test_topocentric_subpoint_and_antipode():
    sat = sky.make_sat(OMMS[25544])
    ts = _epoch(25544) + 600
    ecef = sky.teme_to_ecef(sky.sat_eci(sat, ts), sky._jd(ts))
    lat, lon = _geodetic(*ecef)
    assert sky.topocentric(ecef, lat, lon)[1] > 85
    assert sky.topocentric(ecef, -lat, lon + 180)[1] < 0


def test_sunlit_cylinder():
    s = (1.0, 0.0, 0.0)
    assert sky.sunlit((7000, 0, 0), s)
    assert not sky.sunlit((-7000, 0, 0), s)
    assert sky.sunlit((-3000, 6500, 0), s)


def test_sun_declination_equinox_and_solstice():
    def dec(ts):
        return math.degrees(math.asin(sky.sun_vector(ts)[2]))

    assert abs(dec(_ts("2026-03-20T14:46:00"))) < 1
    assert abs(dec(_ts("2026-06-21T08:24:00")) - 23.4) < 1


def test_passes_are_visible_sorted_and_non_overlapping():
    total = 0
    for n, rec in OMMS.items():
        t0 = _epoch(n)
        t = time.perf_counter()
        passes = sky.visible_passes(rec, LAT, LON, t0, hours=48, peak_min=PEAK[n])
        assert time.perf_counter() - t < 3
        total += len(passes)
        for a, b in itertools.pairwise(passes):
            assert a["end_ts"] <= b["start_ts"]
        for p in passes:
            assert p["start_ts"] < p["end_ts"]
            assert p["max_el"] >= PEAK[n]
            assert p["duration_s"] == p["end_ts"] - p["start_ts"]
            sat = sky.make_sat(rec)
            ecef = sky.teme_to_ecef(sky.sat_eci(sat, p["start_ts"]), sky._jd(p["start_ts"]))
            assert sky.topocentric(ecef, LAT, LON)[1] >= 10 - 0.01
            sun = sky.sun_vector(p["start_ts"])
            up = sky._basis(LAT, LON)[3]
            sun_el = math.degrees(
                math.asin(sky._dot(sky.teme_to_ecef(sun, sky._jd(p["start_ts"])), up))
            )
            assert sun_el <= -6
    print("48h passes across three objects:", total)


def test_ten_day_iss_scan_finds_a_pass():
    t = time.perf_counter()
    passes = sky.visible_passes(OMMS[25544], LAT, LON, _epoch(25544), hours=240)
    assert time.perf_counter() - t < 10
    assert len(passes) >= 1


def test_broken_record_returns_empty():
    bad = {**OMMS[25544], "ECCENTRICITY": 2.5}
    assert sky.visible_passes(bad, LAT, LON, _epoch(25544), hours=6) == []
    assert sky.visible_passes({"NORAD_CAT_ID": 1}, LAT, LON, _epoch(25544), hours=6) == []
