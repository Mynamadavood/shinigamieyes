"""Air quality banded per EPA Victoria, per 0.1 degree cell.

Network only in fetch_cell(). Only the snapped cell centre is sent upstream; response
coordinates are never stored. Keyless source is the Open-Meteo CAMS model; an EPA key
switches the source with no other change (D-17).
"""

from dataclasses import dataclass

import httpx

from shinigami.geo import Cell, snap_cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.schema import Item, Layer

URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
EPA_URL = "https://portal.api.epa.vic.gov.au/environment-monitoring/v1/sites/parameters"
ATTR_MODEL = "Air quality modelled by CAMS via Open-Meteo.com"
ATTR_EPA = "Air quality: EPA Victoria (CC BY 4.0)"
TTL_S = 3600
STALE_S = 7200
O3_UG_PER_PPB = 1.96  # [ASSUMED] RESEARCH A4
NO2_UG_PER_PPB = 1.88  # [ASSUMED] RESEARCH A4

BANDS = ("GOOD", "FAIR", "POOR", "VERY POOR", "EXTREMELY POOR")
SEVERITY = {"GOOD": 0, "FAIR": 0, "POOR": 1, "VERY POOR": 3, "EXTREMELY POOR": 3}
# upper-exclusive edges of Good, Fair, Poor, Very Poor
EDGES = {
    "pm2_5": (12.5, 25, 50, 150),
    "pm10": (40, 80, 120, 300),
    "o3": (50, 100, 150, 300),
    "no2": (40, 80, 120, 240),
}
UNITS = {"pm2_5": "µg/m³", "pm10": "µg/m³", "o3": "ppb", "no2": "ppb"}
LABELS = {"pm2_5": "PM2.5", "pm10": "PM10", "o3": "O3", "no2": "NO2"}


@dataclass
class AirReading:
    pm25: float | None
    pm10: float | None
    o3_ppb: float | None
    no2_ppb: float | None
    category: str | None = None
    site: str | None = None


def _num(v) -> float | None:
    return None if v is None else float(v)


def epa_category(pm25, pm10, o3_ppb, no2_ppb):
    """Return (band, worst, value, unit); worst pollutant wins, ties to first in order."""
    best = None
    for key, v in (("pm2_5", pm25), ("pm10", pm10), ("o3", o3_ppb), ("no2", no2_ppb)):
        if v is None:
            continue
        idx = sum(v >= e for e in EDGES[key])
        if best is None or idx > best[0]:
            best = (idx, key, v)
    if best is None:
        raise ValueError("no pollutant values")
    idx, key, v = best
    return BANDS[idx], key, v, UNITS[key]


class OpenMeteoAirSource:
    name = "model"

    async def current(self, http, cell: Cell) -> AirReading:
        params = {
            "latitude": cell.lat,
            "longitude": cell.lon,
            "current": "pm2_5,pm10,ozone,nitrogen_dioxide",
            "timezone": "UTC",
            "timeformat": "unixtime",
        }
        r = await http.get(URL, params=params, timeout=10)
        r.raise_for_status()
        cur = r.json()["current"]
        o3, no2 = _num(cur.get("ozone")), _num(cur.get("nitrogen_dioxide"))
        return AirReading(
            _num(cur.get("pm2_5")),
            _num(cur.get("pm10")),
            None if o3 is None else o3 / O3_UG_PER_PPB,
            None if no2 is None else no2 / NO2_UG_PER_PPB,
        )


class EpaAirSource:
    name = "epa"

    def __init__(self, key: str) -> None:
        self._key = key

    async def current(self, http, cell: Cell) -> AirReading:
        # fixture is a guess; replace with a recorded response when the key arrives
        # X-API-Key is an ASSUMED header name
        r = await http.get(EPA_URL, headers={"X-API-Key": self._key}, timeout=10)
        r.raise_for_status()
        # shortcut: first site in the response, add nearest-site selection with the real site list
        s = r.json()["sites"][0]
        cat = s.get("category")
        cat = str(cat).upper() if cat else None
        return AirReading(
            _num(s.get("pm2_5")),
            _num(s.get("pm10")),
            _num(s.get("o3_ppb")),
            _num(s.get("no2_ppb")),
            cat if cat in BANDS else None,
            str(s["site"]) if s.get("site") else None,
        )


class AirProvider(Provider):
    meta = ProviderMeta(
        id="air", tier="on_demand", ttl_s=TTL_S, stale_after_s=STALE_S, attribution=ATTR_MODEL
    )

    def __init__(self, epa_key: str | None = None) -> None:
        self._source = EpaAirSource(epa_key) if epa_key else OpenMeteoAirSource()
        self.epa_state = "idle" if epa_key else "no_key"

    @property
    def source_name(self) -> str:
        return self._source.name

    async def fetch_cell(self, ctx: ProviderContext, cell: Cell) -> None:
        try:
            rd = await self._source.current(ctx.http, cell)
            band, worst, value, unit = epa_category(rd.pm25, rd.pm10, rd.o3_ppb, rd.no2_ppb)
        except (httpx.HTTPError, KeyError, IndexError, ValueError, TypeError):
            if self.source_name == "epa":
                self.epa_state = "error"
            raise
        if rd.category:
            band = rd.category
        if self.source_name == "epa":
            self.epa_state = "ok"
        ctx.store.put_layer(
            "air",
            cell.id,
            {
                "band": band,
                "worst": worst,
                "value": round(value),
                "unit": unit,
                "source": self.source_name,
                "site": rd.site,
            },
            ctx.clock(),
        )

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        cell = snap_cell(lat, lon)
        row = ctx.store.get_layer("air", cell.id) if ctx.store else None
        if row is None:
            return Layer(
                id="air", status="pending", rev=int(now), as_of=None, attribution=ATTR_MODEL, items=[]
            )
        p, fetched_at = row
        attribution = ATTR_EPA if p["source"] == "epa" else ATTR_MODEL
        item = Item(
            id="air:now",
            layer="air",
            group="air",
            name="Air quality",
            verb="now",
            target_ts=None,
            kind="environment",
            severity=SEVERITY[p["band"]],
            detail={
                "band": p["band"],
                "worst": p["worst"],
                "value": p["value"],
                "unit": p["unit"],
                "source": p["source"],
                "site": p["site"],
                "display": f"{LABELS[p['worst']]} {p['value']}",
            },
            fetched_at=fetched_at,
            stale_after_s=STALE_S,
        )
        return Layer(
            id="air",
            status="stale" if now - fetched_at > STALE_S else "fresh",
            rev=int(fetched_at),
            as_of=fetched_at,
            attribution=attribution,
            items=[item],
        )
