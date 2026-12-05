"""Victorian grid: AEMO spot price, generation mix and solar share. Network only in refresh().

Price and solar come from official keyless AEMO nemweb; the fuel mix comes from
OpenElectricity while it answers, else nemweb's partial mix (D-22). Never red (D-08).
"""

import contextlib
import csv
import io
import re
import zipfile
from datetime import datetime, timedelta, timezone

import httpx

from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.schema import Item, Layer

NEM_TZ = timezone(timedelta(hours=10))  # AEST all year, never Melbourne local time

BASE = "https://nemweb.com.au/Reports/Current/"
DISPATCH_DIR = BASE + "DispatchIS_Reports/"
ROOFTOP_DIR = BASE + "ROOFTOP_PV/ACTUAL/"
DISPATCH_PREFIX = "PUBLIC_DISPATCHIS_"
ROOFTOP_PREFIX = "PUBLIC_ROOFTOP_PV_ACTUAL_SATELLITE_"
OE_URL = "https://api.openelectricity.org.au/v4/data/network/NEM"
REGION = "VIC1"

LISTING_CAP = 2_000_000
ZIP_CAP = 1_000_000
MEMBER_CAP = 5_000_000
ROOFTOP_EVERY_S = 900
STALE_AFTER_S = 900

BAD_UPSTREAM = (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError, zipfile.BadZipFile)
NAME_RE = re.compile(r"^PUBLIC_[A-Z_]+_\d{12,14}_\d+\.zip$")
HREF_RE = re.compile(r'href="([^"]+)"', re.IGNORECASE)

FUELS = {
    "wind": "wind",
    "hydro": "hydro",
    "solar_rooftop": "rooftop",
    "solar_utility": "solar",
    "battery_discharging": "battery",
    "battery": "battery",
}


def merge_fuel(raw: str) -> str | None:
    """Map an OE fueltech to a closed fuel word; None for battery charging (a load)."""
    if raw == "battery_charging":
        return None
    if raw.startswith("coal_"):
        return "coal"
    if raw.startswith("gas_"):
        return "gas"
    return FUELS.get(raw, "other")


def _rows(zbytes: bytes) -> list[dict]:
    """Header-driven rows of the single CSV member; each dict also has `_table`."""
    zf = zipfile.ZipFile(io.BytesIO(zbytes))
    members = [i for i in zf.infolist() if i.filename.lower().endswith(".csv")]
    if len(members) != 1:
        raise ValueError("expected one CSV member")
    if members[0].file_size > MEMBER_CAP:
        raise ValueError("CSV member too large")
    text = zf.read(members[0]).decode("utf-8", "replace")
    hdr: dict[str, list[str]] = {}
    out = []
    for r in csv.reader(io.StringIO(text)):
        if r[:1] == ["I"] and len(r) > 2:
            hdr[r[1] + "," + r[2]] = r
        elif r[:1] == ["D"] and len(r) > 2 and (r[1] + "," + r[2]) in hdr:
            d = dict(zip(hdr[r[1] + "," + r[2]], r, strict=False))
            d["_table"] = r[2]
            out.append(d)
    return out


def _nem_ts(s: str) -> float:
    return datetime.strptime(s, "%Y/%m/%d %H:%M:%S").replace(tzinfo=NEM_TZ).timestamp()


def parse_dispatchis(zbytes: bytes, region: str = REGION) -> dict:
    price = summ = None
    for d in _rows(zbytes):
        if d.get("REGIONID") != region or d.get("INTERVENTION", "0") != "0":
            continue
        if d["_table"] == "PRICE":
            price = d
        elif d["_table"] == "REGIONSUM":
            summ = d
    if price is None:
        raise ValueError("no PRICE row")
    out = {"end_ts": _nem_ts(price["SETTLEMENTDATE"]), "rrp": float(price["RRP"])}
    if summ is not None:
        for key, col in (
            ("demand_mw", "TOTALDEMAND"),
            ("wind_mw", "SS_WIND_CLEAREDMW"),
            ("utility_solar_mw", "SS_SOLAR_CLEAREDMW"),
        ):
            try:
                out[key] = float(summ[col])
            except (KeyError, ValueError):
                out[key] = None
    return out


def parse_rooftop(zbytes: bytes, region: str = REGION) -> float:
    rows = [d for d in _rows(zbytes) if d.get("REGIONID") == region and d.get("POWER")]
    if not rows:
        raise ValueError("no rooftop row")
    return float(max(rows, key=lambda d: d["INTERVAL_DATETIME"])["POWER"])


def newest_zip(listing: str, prefix: str) -> str | None:
    names = {
        h.rsplit("/", 1)[-1]
        for h in HREF_RE.findall(listing)
        if h.rsplit("/", 1)[-1].startswith(prefix)
    }
    ok = sorted(n for n in names if NAME_RE.match(n))
    return ok[-1] if ok else None


def parse_oe_mix(data: dict) -> dict[str, float]:
    mix: dict[str, float] = {}
    for res in data["data"][0]["results"]:
        fuel = merge_fuel(res["columns"]["fueltech"])
        if fuel is None:
            continue
        mw = next((p[1] for p in reversed(res["data"]) if p[1] is not None), None)
        if mw is not None and mw > 0:
            mix[fuel] = mix.get(fuel, 0.0) + float(mw)
    return mix


def shares(mw: dict[str, float]) -> list[list]:
    tot = sum(v for v in mw.values() if v > 0)
    if tot <= 0:
        return []
    ranked = sorted(((k, v / tot) for k, v in mw.items() if v > 0), key=lambda kv: -kv[1])
    return [[k, round(s, 4)] for k, s in ranked]


def price_name(rrp: float) -> str:
    n = round(rrp)
    return f"Spot price {'-' if n < 0 else ''}${abs(n):,}/MWh"


async def _get_capped(http, url: str, cap: int, **kw) -> bytes:
    async with http.stream("GET", url, timeout=10, **kw) as r:
        r.raise_for_status()
        buf = bytearray()
        async for chunk in r.aiter_bytes():
            buf += chunk
            if len(buf) > cap:
                raise ValueError("upstream body too large")
    return bytes(buf)


class GridProvider(Provider):
    meta = ProviderMeta(
        id="grid",
        tier="polled",
        ttl_s=300,
        stale_after_s=STALE_AFTER_S,
        attribution="Grid price and demand: AEMO",
        interval_s=120,
        backoff_cap_s=900,
    )

    def __init__(self, oe_key: str | None = None) -> None:
        self._key = oe_key
        self._name: str | None = None
        self._dispatch: dict | None = None
        self._rooftop_name: str | None = None
        self._rooftop: float | None = None
        self._rooftop_at = 0.0
        self.last_ts: float | None = None  # interval end of the newest dispatch data
        self.mix_source: str | None = None

    @property
    def has_key(self) -> bool:
        return self._key is not None

    async def _latest(self, http, dir_url: str, prefix: str, cur: str | None):
        """Return (name, parsed-bytes or None when the newest name is unchanged)."""
        listing = (await _get_capped(http, dir_url, LISTING_CAP)).decode("utf-8", "replace")
        name = newest_zip(listing, prefix)
        if name is None:
            raise ValueError("no matching zip in listing")
        if name == cur:
            return name, None
        return name, await _get_capped(http, dir_url + name, ZIP_CAP)

    async def _oe_mix(self, http, now: float) -> dict[str, float] | None:
        start = datetime.fromtimestamp(now - 1800, NEM_TZ).strftime("%Y-%m-%dT%H:%M:%S")
        params = {
            "metrics": "power",
            "interval": "5m",
            "network_region": REGION,
            "primary_grouping": "network_region",
            "secondary_grouping": "fueltech",
            "date_start": start,
        }
        # ASSUMED (A6): bearer token header form; only sent when a key is configured
        headers = {"Authorization": f"Bearer {self._key}"} if self._key else {}
        try:
            r = await http.get(OE_URL, params=params, headers=headers, timeout=10)
            r.raise_for_status()
            if len(r.content) > MEMBER_CAP:
                return None
            mix = parse_oe_mix(r.json())
        except BAD_UPSTREAM:  # any OE failure falls back to nemweb's partial mix
            return None
        return mix or None

    async def refresh(self, ctx: ProviderContext) -> None:
        now = ctx.clock()
        name, zbytes = await self._latest(ctx.http, DISPATCH_DIR, DISPATCH_PREFIX, self._name)
        if zbytes is not None:
            self._dispatch = parse_dispatchis(zbytes)
            self._name = name
        d = self._dispatch
        if d is None:
            raise ValueError("no dispatch data")

        if now - self._rooftop_at >= ROOFTOP_EVERY_S:
            self._rooftop_at = now  # also throttles retries after a failure
            # rooftop is best-effort; keep the last value on failure
            with contextlib.suppress(*BAD_UPSTREAM):
                rname, rz = await self._latest(
                    ctx.http, ROOFTOP_DIR, ROOFTOP_PREFIX, self._rooftop_name
                )
                if rz is not None:
                    self._rooftop = parse_rooftop(rz)
                    self._rooftop_name = rname

        rooftop = self._rooftop
        oe = await self._oe_mix(ctx.http, now)
        if oe:
            mix, source, partial = shares(oe), "oe", False
        else:
            part = {
                "wind": d.get("wind_mw"),
                "solar": d.get("utility_solar_mw"),
                "rooftop": rooftop,
            }
            mix = shares({k: v for k, v in part.items() if v})
            source, partial = ("nemweb", True) if mix else ("none", True)
        payload = {
            "end_ts": d["end_ts"],
            "rrp": d["rrp"],
            "demand_mw": d.get("demand_mw"),
            "rooftop_mw": rooftop,
            "utility_solar_mw": d.get("utility_solar_mw"),
            "wind_mw": d.get("wind_mw"),
            "mix": mix,
            "partial": partial,
            "mix_source": source,
        }
        ctx.store.put_layer("grid", "global", payload, d["end_ts"])
        # review WR-S3: health reports the age of the data, not of the last poll, so a stalled
        # AEMO feed (same newest file every poll) shows up as an ageing grid
        self.last_ts = d["end_ts"]
        self.mix_source = source

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        row = ctx.store.get_layer("grid", "global") if ctx.store else None
        if row is None:
            return Layer(
                id="grid",
                status="pending",
                rev=int(now),
                as_of=None,
                attribution=self.meta.attribution,
                items=[],
            )
        p, fetched = row
        fetched = float(fetched)

        def item(sub, group, name, verb, target, detail):
            return Item(
                id=f"grid:{sub}",
                layer="grid",
                group=group,
                name=name,
                verb=verb,
                target_ts=target,
                kind="environment",
                severity=0,
                detail={"info_only": True, **detail},
                fetched_at=fetched,
                stale_after_s=STALE_AFTER_S,
            )

        mix = p["mix"]
        mix_display = f"{mix[0][0]} {round(mix[0][1] * 100)}%" if mix else "--"
        items = [
            item(
                "price",
                "price",
                price_name(p["rrp"]),
                "next price",
                p["end_ts"],
                {"price": p["rrp"]},
            ),
            item(
                "mix",
                "mix",
                "Grid mix",
                "now",
                None,
                {
                    "mix": mix,
                    "partial": p["partial"],
                    "source": p["mix_source"],
                    "display": mix_display,
                },
            ),
        ]
        demand = p.get("demand_mw")
        if demand is not None:
            roof = p.get("rooftop_mw") or 0.0
            share = round(100 * (roof + (p.get("utility_solar_mw") or 0.0)) / (demand + roof))
            items.append(
                item(
                    "solar",
                    "solar",
                    "Solar share",
                    "now",
                    None,
                    {"share": share, "display": f"{share}%"},
                )
            )
        attr = self.meta.attribution
        if p["mix_source"] == "oe":
            attr += " · Fuel mix: OpenElectricity"
        return Layer(
            id="grid",
            status="stale" if now - fetched > STALE_AFTER_S else "fresh",
            rev=int(fetched),
            as_of=fetched,
            attribution=attr,
            items=items,
        )
