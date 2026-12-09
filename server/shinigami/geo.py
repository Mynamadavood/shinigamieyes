"""Small geo helpers."""

import math
from dataclasses import dataclass

EARTH_RADIUS_M = 6371008.8


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = p2 - p1
    dlmb = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


@dataclass(frozen=True)
class Cell:
    id: str
    lat: float
    lon: float


def snap_cell(lat: float, lon: float, step: float = 0.1) -> Cell:
    """Snap to a grid cell centre; upstream calls use the centre, never raw GPS."""
    slat = round(round(lat / step) * step, 1) + 0.0
    slon = round(round(lon / step) * step, 1) + 0.0
    return Cell(id=f"{slat:.1f},{slon:.1f}", lat=slat, lon=slon)


COMPASS8 = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Initial great-circle bearing in [0, 360), 0 = north."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return math.degrees(math.atan2(y, x)) % 360


def compass8(b: float) -> str:
    return COMPASS8[int((b + 22.5) // 45) % 8]


def point_in_ring(x: float, y: float, ring_xy: list[tuple[float, float]]) -> bool:
    """Even-odd test; the ring may be open or closed."""
    inside = False
    n = len(ring_xy)
    for i in range(n):
        x1, y1 = ring_xy[i]
        x2, y2 = ring_xy[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def _seg_dist(px: float, py: float, a: tuple[float, float], b: tuple[float, float]) -> float:
    dx, dy = b[0] - a[0], b[1] - a[1]
    seg2 = dx * dx + dy * dy
    t = 0.0 if seg2 == 0 else max(0.0, min(1.0, ((px - a[0]) * dx + (py - a[1]) * dy) / seg2))
    return math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy))


def dist_to_polygon_m(lat: float, lon: float, rings: list[list[list[float]]]) -> float:
    """0 when covered (inside outer ring, outside every hole), else metres to the nearest edge.

    shortcut: local flat projection around the observer, fine for hazard-scale distances.
    """
    if not rings:
        return math.inf
    kx = math.cos(math.radians(lat)) * 111320
    proj = [[((p[0] - lon) * kx, (p[1] - lat) * 110574) for p in r] for r in rings]
    if point_in_ring(0, 0, proj[0]) and not any(point_in_ring(0, 0, h) for h in proj[1:]):
        return 0.0
    best = math.inf
    for r in proj:
        for i in range(len(r)):
            best = min(best, _seg_dist(0, 0, r[i], r[(i + 1) % len(r)]))
    return best
