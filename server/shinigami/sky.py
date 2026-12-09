"""Visible satellite passes from stored OMM elements. Pure maths, no network.

A pass is visible to the eye when the satellite is >= 10 deg up, the observer's sun is <= -6 deg
and the satellite is in sunlight. Polar motion, nutation and UT1-UTC are ignored (sub-km, well
inside the 30 s step), and the Earth shadow is a cylinder (penumbra is a few seconds).
"""

import math

from sgp4 import omm
from sgp4.api import Satrec

from shinigami.geo import compass8

EARTH_R = 6371.0
WGS84_A = 6378.137
WGS84_E2 = 0.00669437999014
MIN_EL = 10.0
MAX_SUN_EL = -6.0


def _jd(ts: float) -> float:
    return ts / 86400.0 + 2440587.5


def _gmst(jd: float) -> float:
    d = jd - 2451545.0
    return math.radians((280.46061837 + 360.98564736629 * d + 0.000387933 * (d / 36525) ** 2) % 360)


def teme_to_ecef(r: tuple[float, float, float], jd: float) -> tuple[float, float, float]:
    c, s = math.cos(_gmst(jd)), math.sin(_gmst(jd))
    return (r[0] * c + r[1] * s, -r[0] * s + r[1] * c, r[2])


def sun_vector(ts: float) -> tuple[float, float, float]:
    """Unit vector to the Sun in the equatorial frame of date (Meeus ch. 25, low precision)."""
    t = (_jd(ts) - 2451545.0) / 36525
    m = math.radians(357.52911 + 35999.05029 * t)
    lon = 280.46646 + 36000.76983 * t
    lon += (1.914602 - 0.004817 * t) * math.sin(m) + 0.019993 * math.sin(2 * m)
    lon = math.radians(lon - 0.00569 - 0.00478 * math.sin(math.radians(125.04 - 1934.136 * t)))
    eps = math.radians(23.43929111 - 0.0130042 * t)
    return (math.cos(lon), math.cos(eps) * math.sin(lon), math.sin(eps) * math.sin(lon))


def sunlit(r: tuple[float, float, float], sun: tuple[float, float, float]) -> bool:
    d = r[0] * sun[0] + r[1] * sun[1] + r[2] * sun[2]
    if d > 0:
        return True
    return r[0] ** 2 + r[1] ** 2 + r[2] ** 2 - d * d > EARTH_R**2


def _basis(lat: float, lon: float):
    p, lam = math.radians(lat), math.radians(lon)
    n = WGS84_A / math.sqrt(1 - WGS84_E2 * math.sin(p) ** 2)
    pos = (
        n * math.cos(p) * math.cos(lam),
        n * math.cos(p) * math.sin(lam),
        n * (1 - WGS84_E2) * math.sin(p),
    )
    east = (-math.sin(lam), math.cos(lam), 0.0)
    north = (-math.sin(p) * math.cos(lam), -math.sin(p) * math.sin(lam), math.cos(p))
    up = (math.cos(p) * math.cos(lam), math.cos(p) * math.sin(lam), math.sin(p))
    return pos, east, north, up


def _dot(a, b) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _azel(basis, ecef) -> tuple[float, float]:
    pos, east, north, up = basis
    d = (ecef[0] - pos[0], ecef[1] - pos[1], ecef[2] - pos[2])
    rng = math.sqrt(_dot(d, d))
    return (
        math.degrees(math.atan2(_dot(d, east), _dot(d, north))) % 360,
        math.degrees(math.asin(_dot(d, up) / rng)),
    )


def topocentric(
    sat_ecef: tuple[float, float, float], lat: float, lon: float
) -> tuple[float, float]:
    """(azimuth deg, elevation deg) of an ECEF position in km seen from a geodetic observer."""
    return _azel(_basis(lat, lon), sat_ecef)


def make_sat(record: dict) -> Satrec | None:
    try:
        sat = Satrec()
        omm.initialize(sat, record)
        return sat
    except (KeyError, ValueError, TypeError):
        return None


def sat_eci(sat: Satrec, ts: float):
    """TEME position in km at unix ts, or None on an sgp4 error."""
    jd = _jd(ts)
    whole = math.floor(jd)
    err, r, _v = sat.sgp4(whole, jd - whole)
    return None if err else r


def visible_passes(
    record: dict,
    lat: float,
    lon: float,
    start_ts: float,
    hours: float = 48,
    step_s: int = 30,
    peak_min: float = 20,
) -> list[dict]:
    sat = make_sat(record)
    if sat is None:
        return []
    basis = _basis(lat, lon)
    up = basis[3]
    passes: list[dict] = []
    cur: dict | None = None

    def close() -> None:
        nonlocal cur
        if cur and cur["max_el"] >= peak_min and cur["end_ts"] > cur["start_ts"]:
            passes.append(
                {
                    "start_ts": cur["start_ts"],
                    "end_ts": cur["end_ts"],
                    "dir": compass8(cur["az0"]),
                    "end_dir": compass8(cur["az1"]),
                    "max_el": round(cur["max_el"]),
                    "duration_s": int(cur["end_ts"] - cur["start_ts"]),
                }
            )
        cur = None

    ts = start_ts
    stop = start_ts + hours * 3600
    while ts <= stop:
        eci = sat_eci(sat, ts)
        vis = False
        if eci is not None:
            ecef = teme_to_ecef(eci, _jd(ts))
            az, el = _azel(basis, ecef)
            if el >= MIN_EL:
                sun = sun_vector(ts)
                sun_el = math.degrees(math.asin(_dot(teme_to_ecef(sun, _jd(ts)), up)))
                vis = sun_el <= MAX_SUN_EL and sunlit(eci, sun)
        if vis:
            if cur is None:
                cur = {"start_ts": ts, "az0": az, "max_el": el}
            cur.update(end_ts=ts + step_s, az1=az, max_el=max(cur["max_el"], el))
        elif cur:
            close()
        ts += step_s
    close()
    return passes
