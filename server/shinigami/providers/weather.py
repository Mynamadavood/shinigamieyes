"""Current weather plus an approximate rain countdown from Open-Meteo, per 0.1 degree cell.

Network only in fetch_cell(). Only the snapped cell centre is sent upstream; the response's
echoed grid coordinates are never stored.
"""

from shinigami.geo import Cell, snap_cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.schema import Item, Layer

URL = "https://api.open-meteo.com/v1/forecast"
ATTRIBUTION = "Weather data by Open-Meteo.com (CC BY 4.0)"
STALE_S = 1800
GUST_STRONG = 50.0
STEP_S = 900

WMO_WORDS = {
    **dict.fromkeys((0, 1), "clear"),
    2: "cloudy",
    3: "overcast",
    **dict.fromkeys((45, 48), "fog"),
    **dict.fromkeys((51, 53, 55, 56, 57), "drizzle"),
    **dict.fromkeys((61, 66, 80), "light rain"),
    **dict.fromkeys((63, 81), "rain"),
    **dict.fromkeys((65, 67, 82), "heavy rain"),
    **dict.fromkeys((71, 73, 75, 77, 85, 86), "snow"),
    95: "storm",
    **dict.fromkeys((96, 99), "hail storm"),
}

RAIN_NAMES = {"rain_start": "Rain starts", "rain_end": "Rain ends", "raining": "Raining now"}


def rain_item(steps, now, horizon=3 * 3600, wet=0.1):
    """steps: [(epoch_start, mm)] 15-min. Returns (kind, target_ts|None) or None."""
    cur = next((i for i, (t, _) in enumerate(steps) if t <= now < t + STEP_S), None)
    if cur is not None and steps[cur][1] >= wet:
        j = cur
        while j < len(steps) and steps[j][1] >= wet:
            j += 1
        return ("rain_end", steps[j][0]) if j < len(steps) else ("raining", None)
    first = next((t for t, mm in steps if mm >= wet and now <= t <= now + horizon), None)
    return ("rain_start", max(first, now)) if first is not None else None


class WeatherProvider(Provider):
    meta = ProviderMeta(
        id="weather", tier="on_demand", ttl_s=600, stale_after_s=STALE_S, attribution=ATTRIBUTION
    )

    async def fetch_cell(self, ctx: ProviderContext, cell: Cell) -> None:
        params = {
            "latitude": cell.lat,
            "longitude": cell.lon,
            "current": "temperature_2m,apparent_temperature,weather_code,precipitation,"
            "wind_speed_10m,wind_gusts_10m",
            "minutely_15": "precipitation",
            "forecast_minutely_15": 16,
            "timezone": "UTC",
            "timeformat": "unixtime",
            "wind_speed_unit": "kmh",
        }
        # errors (HTTP, missing keys, bad shapes) propagate; no row is written on failure
        r = await ctx.http.get(URL, params=params, timeout=10)
        r.raise_for_status()
        body = r.json()
        cur, m = body["current"], body["minutely_15"]
        payload = {
            "temp_c": float(cur["temperature_2m"]),
            "feels_c": float(cur["apparent_temperature"]),
            "code": int(cur["weather_code"]),
            "gust_kmh": float(cur["wind_gusts_10m"]),
            "steps": [
                [float(t), float(mm or 0)]
                for t, mm in zip(m["time"], m["precipitation"], strict=True)
            ],
        }
        ctx.store.put_layer("weather", cell.id, payload, ctx.clock())

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        cell = snap_cell(lat, lon)
        row = ctx.store.get_layer("weather", cell.id) if ctx.store else None
        if row is None:
            return Layer(
                id="weather",
                status="pending",
                rev=int(now),
                as_of=None,
                attribution=ATTRIBUTION,
                items=[],
            )
        p, fetched_at = row
        cond = WMO_WORDS.get(p["code"])
        strong = p["gust_kmh"] >= GUST_STRONG
        display = f"{round(p['temp_c'])}°" + (f" {cond}" if cond else "")
        display += f" · feels {round(p['feels_c'])}°"
        if strong:
            display += f" · gusts {round(p['gust_kmh'])} km/h"
        common = {
            "layer": "weather",
            "kind": "environment",
            "severity": 0,
            "fetched_at": fetched_at,
            "stale_after_s": STALE_S,
        }
        items = [
            Item(
                id="weather:now",
                group="now",
                name="Weather",
                verb="now",
                target_ts=None,
                detail={
                    "display": display,
                    "readout": True,
                    "temp_c": p["temp_c"],
                    "feels_c": p["feels_c"],
                    "code": p["code"],
                    "cond": cond,
                    "gust_kmh": p["gust_kmh"],
                    "wind_strong": strong,
                },
                **common,
            )
        ]
        # review WR-S1: Open-Meteo stamps each 15-min sum at its END; shift to interval start
        rain = rain_item([(t - STEP_S, mm) for t, mm in p["steps"]], now)
        if rain:
            kind, ts = rain
            detail = {"kind": kind, "approx": True}
            if ts is None:
                detail["display"] = "now"
            items.append(
                Item(
                    id="weather:rain",
                    group="rain",
                    name=RAIN_NAMES[kind],
                    verb="rain",
                    target_ts=ts,
                    detail=detail,
                    **common,
                )
            )
        return Layer(
            id="weather",
            status="stale" if now - fetched_at > STALE_S else "fresh",
            rev=int(fetched_at),
            as_of=fetched_at,
            attribution=ATTRIBUTION,
            items=items,
        )
