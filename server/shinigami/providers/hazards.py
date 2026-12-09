"""VicEmergency incidents and warnings near the query point (HAZ-01..03).

Network only via the shared VicFeed in refresh(); query() is store reads and maths. Only enumerated
feed fields are read; free text is never stored, logged or shown (only a sanitised `loc`).
"""

import logging
import math
import re
from datetime import datetime

from shinigami.geo import bearing_deg, compass8, dist_to_polygon_m, haversine_m
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.providers.vic_conditions import VicFeed
from shinigami.schema import Item, Layer

ATTRIBUTION = "Incidents and warnings: VicEmergency"
RADIUS_M = 20_000
BANNER_M = 10_000
STALE_AFTER_S = 300
MAX_ITEMS = 30
MAX_VERTS = 500

log = logging.getLogger("shinigami.hazards")

# (category1 regex, category2 regex) -> kind; first match wins, "" matches anything.
KIND_RULES = [
    (r"planned burn", ""),
    ("", r"planned burn"),
    ("", r"bush|forest"),
    ("", r"grass"),
    ("", r"structure|building|house"),
    ("", r"vehicle"),
    (r"^fire", ""),
    ("", r"flood"),
    ("", r"gale|strong wind|damaging wind"),
    (r"^met", r"storm|thunder"),
    (r"^met", ""),
    ("", r"tree"),
    ("", r"road|accident|crash"),
    ("", r"rescue"),
    ("", r"hazmat|hazardous"),
]
KINDS = [
    "planned_burn", "planned_burn", "bushfire", "grass_fire", "structure_fire", "vehicle_fire",
    "fire", "flood", "gale", "storm", "weather", "tree_down", "road_crash", "rescue", "hazmat",
]  # fmt: skip
NAMES = {
    "bushfire": "Bushfire",
    "grass_fire": "Grass fire",
    "structure_fire": "Structure fire",
    "vehicle_fire": "Vehicle fire",
    "fire": "Fire",
    "planned_burn": "Planned burn",
    "flood": "Flood",
    "storm": "Storm",
    "gale": "Gale warning",
    "weather": "Weather warning",
    "tree_down": "Tree down",
    "road_crash": "Road crash",
    "rescue": "Rescue",
    "hazmat": "Hazmat incident",
    "incident": "Incident",
}
LEVELS = {
    "emergency warning": ("emergency_warning", 3),
    "watch and act": ("watch_and_act", 2),
    "advice": ("advice", 1),
    "community update": ("community_update", 0),
}
STATUS = {
    "not yet under control": "not_under_control",
    "not under control": "not_under_control",
    "under control": "under_control",
    "responding": "responding",
    "on scene": "on_scene",
    "patrolled": "patrolled",
    "request for assistance": "assistance",
    "assistance requested": "assistance",
    "safe": "resolved",
}
ACTIONS = {
    "leave now": "leave_now",
    "prepare to leave": "prepare_to_leave",
    "shelter": "shelter",
    "take shelter now": "shelter",
    "stay informed": "stay_informed",
    "avoid the area": "avoid_area",
    "avoid area": "avoid_area",
}
# Only the leading level of the warning text is read, and never stored.
TEXT_PREFIX = re.compile(r"^\s*([A-Za-z ]{3,30}?)\s+-\s")
_CTRL = re.compile(r"[\x00-\x1f\x7f]+")
_ID_BAD = re.compile(r"[^A-Za-z0-9_-]")


def _s(v) -> str:
    return v.strip() if isinstance(v, str) else ""


def _kind(c1: str, c2: str) -> str:
    for (r1, r2), kind in zip(KIND_RULES, KINDS, strict=True):
        if (not r1 or re.search(r1, c1, re.IGNORECASE)) and (
            not r2 or re.search(r2, f"{c1} {c2}", re.IGNORECASE)
        ):
            return kind
    return "incident"


def _loc(v) -> str | None:
    s = " ".join(_CTRL.sub(" ", _s(v)).split())[:60]
    return s or None


def _ts(v) -> float | None:
    try:
        return datetime.fromisoformat(_s(v)).timestamp()
    except ValueError:
        return None


def _collect(g, pts: list, rings: list) -> None:
    if not isinstance(g, dict):
        return
    t, c = g.get("type"), g.get("coordinates")
    try:
        if t == "Point":
            pts.append([round(float(c[0]), 5), round(float(c[1]), 5)])
        elif t in ("Polygon", "MultiPolygon"):
            polys = [c] if t == "Polygon" else c
            for poly in polys:
                for ring in poly:
                    rings.append([[round(float(x), 5), round(float(y), 5)] for x, y, *_ in ring])
        elif t == "GeometryCollection":
            for sub in g.get("geometries") or []:
                _collect(sub, pts, rings)
    except (TypeError, ValueError, IndexError):
        return


def parse_hazards(feed: dict) -> list[dict]:
    """Reduce the feed to compact records; features without usable geometry are dropped."""
    out = []
    for ft in feed.get("features") or []:
        p = ft.get("properties") if isinstance(ft, dict) else None
        if not isinstance(p, dict):
            continue
        pts: list = []
        rings: list = []
        _collect(ft.get("geometry"), pts, rings)
        rings = [r for r in rings if len(r) >= 3]
        if not pts and not rings:
            continue
        warning = _s(p.get("feedType")).lower() == "warning"
        c1, c2 = _s(p.get("category1")), _s(p.get("category2"))
        level = None
        rank = 0
        if warning:
            raw = c1.lower()
            if raw not in LEVELS:
                m = TEXT_PREFIX.match(p.get("text") if isinstance(p.get("text"), str) else "")
                raw = m.group(1).strip().lower() if m else raw
            if raw in LEVELS:
                level, rank = LEVELS[raw]
            else:
                level, rank = "unknown", 1
                log.info("hazards: unknown level")
        planned = bool(re.search("planned burn", f"{c1} {c2}", re.IGNORECASE))
        kind = _kind("" if warning else c1, c2)
        allv = [v for r in rings for v in r] + pts
        lons, lats = [v[0] for v in allv], [v[1] for v in allv]
        out.append(
            {
                "id": _ID_BAD.sub("", _s(p.get("id")) or str(len(out)))[:40] or str(len(out)),
                "feed": "warning" if warning else "incident",
                "kind": kind,
                "level": level,
                "rank": rank,
                "status": STATUS.get(_s(p.get("status")).lower()),
                "action": ACTIONS.get(_s(p.get("action")).lower()) if warning else None,
                "planned": planned,
                "loc": _loc(p.get("location")),
                "upd": _ts(p.get("updated")),
                "pts": pts,
                "rings": rings,
                "bbox": [min(lons), min(lats), max(lons), max(lats)],
            }
        )
    return out


def _decimate(ring: list, budget: int) -> list:
    if len(ring) <= budget:
        return ring
    step = len(ring) / budget
    return [ring[int(i * step)] for i in range(budget)]


def _round4(rings: list) -> list | None:
    total = sum(len(r) for r in rings)
    if not rings or total == 0:
        return None
    out = []
    for r in rings:
        n = max(3, int(MAX_VERTS * len(r) / total))
        out.append([[round(x, 4), round(y, 4)] for x, y in _decimate(r, n)])
    return out


def _severity(r: dict) -> int:
    if r["planned"]:
        return 0
    if r["rank"] >= 2:
        return 3
    if r["feed"] == "warning" and r["rank"] == 1:
        return 1
    if r["kind"].endswith("fire") and r["status"] == "not_under_control":
        return 1
    return 0


class HazardsProvider(Provider):
    meta = ProviderMeta(
        id="hazards",
        tier="polled",
        ttl_s=60,
        stale_after_s=STALE_AFTER_S,
        attribution=ATTRIBUTION,
        interval_s=60,
        point_dependent=True,
    )

    def __init__(self, feed: VicFeed) -> None:
        self.feed = feed
        self.state = "pending"  # ok | empty | error | pending
        self.last_ts: float | None = None

    async def refresh(self, ctx: ProviderContext) -> None:
        try:
            fetched_at, feed = await self.feed.get(ctx)
            features = feed.get("features") or []
            payload = {"records": parse_hazards(feed), "statewide": len(features)}
        except Exception:
            if ctx.store.get_layer("hazards", "global") is None:
                self.state = "error"
            raise  # runtime backs off; any previous row stays
        ctx.store.put_layer("hazards", "global", payload, fetched_at)
        self.state = "ok" if features else "empty"
        self.last_ts = fetched_at

    def _layer(self, status, as_of, items, now) -> Layer:
        return Layer(
            id="hazards",
            status=status,
            rev=int(as_of or now),
            as_of=as_of,
            attribution=ATTRIBUTION,
            items=items,
        )

    def _feed_item(self, state: str, count, as_of, statewide, now) -> Item:
        return Item(
            id="haz:feed",
            layer="hazards",
            group="feed",
            name="Hazards feed",
            verb="feed",
            target_ts=None,
            kind="environment",
            severity=0,
            detail={
                "feed": True,
                "info_only": True,
                "state": state,
                "count_near": count,
                "as_of": as_of,
                "statewide": statewide,
            },
            fetched_at=as_of or now,
            stale_after_s=STALE_AFTER_S,
        )

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        row = ctx.store.get_layer("hazards", "global") if ctx.store else None
        if row is None:
            err = self.state == "error"
            fi = self._feed_item("unavailable" if err else "loading", None, None, None, now)
            return self._layer("error" if err else "pending", None, [fi], now)
        p, fetched_at = row
        dlat = RADIUS_M / 111_000
        dlon = dlat / max(0.01, math.cos(math.radians(lat)))
        found = []
        for r in p.get("records") or []:
            b = r["bbox"]
            if b[2] < lon - dlon or b[0] > lon + dlon or b[3] < lat - dlat or b[1] > lat + dlat:
                continue
            best_d, best_pt = math.inf, None
            for x, y in r["pts"]:
                d = haversine_m(lat, lon, y, x)
                if d < best_d:
                    best_d, best_pt = d, [x, y]
            covers = False
            ring_pt, ring_d = None, math.inf
            for ring in r["rings"]:
                # shortcut: each ring is its own outer ring (holes ignored); revisit if holes matter
                d = dist_to_polygon_m(lat, lon, [ring])
                for x, y in ring:
                    vd = haversine_m(lat, lon, y, x)
                    if vd < ring_d:
                        ring_d, ring_pt = vd, [x, y]
                if d == 0:
                    covers = True
                best_d = min(best_d, d)
            if covers:
                best_d = 0.0
            if best_d > RADIUS_M:
                continue
            label_pt = None if r["pts"] else ring_pt
            pt_d = haversine_m(lat, lon, best_pt[1], best_pt[0]) if best_pt else math.inf
            near = ring_pt if ring_d < pt_d else best_pt
            geom_pt = best_pt or ring_pt
            sev = _severity(r)
            found.append((sev, best_d, r, covers, near, label_pt, geom_pt))
        found.sort(key=lambda t: (-t[0], t[1]))
        count = len(found)
        items = []
        for sev, d, r, covers, near, label_pt, geom_pt in found[:MAX_ITEMS]:
            hid = f"haz:{r['id']}"
            direction = (
                None
                if covers or near is None
                else compass8(bearing_deg(lat, lon, near[1], near[0]))
            )
            items.append(
                Item(
                    id=hid,
                    layer="hazards",
                    group=hid,
                    name=NAMES[r["kind"]],
                    verb="hazard",
                    target_ts=None,
                    kind="environment",
                    severity=sev,
                    detail={
                        "kind": r["kind"],
                        "level": r["level"],
                        "rank": r["rank"],
                        "status": r["status"],
                        "action": r["action"],
                        "planned": r["planned"],
                        "dist_m": int(d),
                        "dir": direction,
                        "covers": covers,
                        "banner": r["feed"] == "warning" and r["rank"] >= 2 and d <= BANNER_M,
                        "loc": r["loc"],
                        "updated_ts": r["upd"],
                        "rings": _round4(r["rings"]) if sev >= 1 else None,
                        "label_pt": label_pt,
                    },
                    geom={"type": "Point", "coordinates": geom_pt} if geom_pt else None,
                    fetched_at=fetched_at,
                    stale_after_s=STALE_AFTER_S,
                )
            )
        stale = now - fetched_at > STALE_AFTER_S
        state = "stale" if stale else ("empty" if p.get("statewide") == 0 else "ok")
        items.append(self._feed_item(state, count, fetched_at, p.get("statewide"), now))
        return self._layer("stale" if stale else "fresh", fetched_at, items, now)
