import math

import pytest
from shinigami.geo import bearing_deg, compass8, dist_to_polygon_m, point_in_ring

LAT, LON = -37.8136, 144.9631
DLAT_1KM = 1000 / 110574
DLON_1KM = 1000 / (math.cos(math.radians(LAT)) * 111320)


@pytest.mark.parametrize(
    ("dlat", "dlon", "want"),
    [(DLAT_1KM, 0, 0), (0, DLON_1KM, 90), (-DLAT_1KM, 0, 180), (0, -DLON_1KM, 270)],
)
def test_bearing_cardinals(dlat, dlon, want):
    b = bearing_deg(LAT, LON, LAT + dlat, LON + dlon)
    assert abs((b - want + 180) % 360 - 180) < 0.5


@pytest.mark.parametrize(
    ("b", "want"),
    [(0, "N"), (22.4, "N"), (22.5, "NE"), (180, "S"), (337.5, "N"), (359.9, "N")],
)
def test_compass8(b, want):
    assert compass8(b) == want


def test_point_in_ring_open_and_closed():
    sq = [(0, 0), (10, 0), (10, 10), (0, 10)]
    for ring in (sq, [*sq, sq[0]]):
        assert point_in_ring(5, 5, ring)
        assert not point_in_ring(15, 5, ring)


def _square(half_km, cx=0.0, cy=0.0):
    dx, dy = half_km * DLON_1KM, half_km * DLAT_1KM
    return [[LON + cx - dx, LAT + cy - dy], [LON + cx + dx, LAT + cy - dy],
            [LON + cx + dx, LAT + cy + dy], [LON + cx - dx, LAT + cy + dy]]  # fmt: skip


def test_dist_to_polygon():
    outer = _square(5)
    assert dist_to_polygon_m(LAT, LON, [outer]) == 0
    hole = _square(1)
    assert dist_to_polygon_m(LAT, LON, [outer, hole]) == pytest.approx(1000, rel=0.01)
    # square centred 3 km east, half-width 1 km: nearest edge is 2 km away
    east = _square(1, cx=3 * DLON_1KM)
    assert dist_to_polygon_m(LAT, LON, [east]) == pytest.approx(2000, rel=0.01)
    assert dist_to_polygon_m(LAT, LON, []) == math.inf
