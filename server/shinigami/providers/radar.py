"""BOM IDR023 (Melbourne) rain radar: newest frame recoloured to the HUD ramp, served same-origin."""

import logging
import re
import struct
import time
import zlib
from datetime import UTC, datetime

from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.schema import Item, Layer

log = logging.getLogger("shinigami")

# shortcut: HTTPS only; add an ftplib fallback (ftp.bom.gov.au/anon/gen/radar) if reg.bom.gov.au blocks us
BASE = "https://reg.bom.gov.au"
LOOP_URL = f"{BASE}/products/IDR023.loop.shtml"
CAL_URL = f"{BASE}/products/radar_transparencies/IDR023.topography.png"
STALE_AFTER_S = 1200
MAX_FRAME = 512 * 1024
MAX_PAGE = 1024 * 1024
KEEP = 2
CAL_EVERY_S = 86400
# (w, s, e, n): 128 km radius (500 m/px x 512 px, ASSUMED) around the radar site.
RADAR_BOUNDS = (143.2985, -39.0048, 146.2115, -36.7052)

PNG_SIG = b"\x89PNG\r\n\x1a\n"
LIGHT, MODERATE, HEAVY, VERY_HEAVY = (
    bytes.fromhex(h) for h in ("24465F", "5E8AA8", "A9C4D8", "E8EEF4")
)
# BOM palette indices are in first-use order, not intensity, so known legend colours map by RGB.
BY_RGB = {
    **dict.fromkeys(("f5f5ff", "b4b4ff"), LIGHT),
    **dict.fromkeys(("7878ff", "1414ff", "00d8c3"), MODERATE),
    **dict.fromkeys(("009690", "006666", "ffff00"), HEAVY),
    **dict.fromkeys(("ffc800", "ff9600", "ff6400", "ff0000", "c80000", "ffffff"), VERY_HEAVY),
}
LOOP_RE = re.compile(r'theImageNames\[\d+\]\s*=\s*"/radar/(IDR023\.T\.(\d{12})\.png)"')


def parse_loop_page(html: str) -> list[str]:
    """Frame timestamps (yyyymmddHHMM, UTC), oldest first."""
    return sorted({m.group(2) for m in LOOP_RE.finditer(html)})


def _chunk(tag: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))


def _ramp(idx: int, rgb: bytes) -> bytes:
    hit = BY_RGB.get(rgb.hex())
    if hit:
        return hit
    return LIGHT if idx < 6 else MODERATE if idx < 9 else HEAVY if idx < 12 else VERY_HEAVY


def recolour_png(data: bytes, expect_size: tuple[int, int] | None = (512, 512)) -> bytes:
    """Rewrite the palette to the blue/white ramp; indices 0-2 (background, grey, black) clear."""
    if len(data) > MAX_FRAME or not data.startswith(PNG_SIG):
        raise ValueError("not a PNG")
    out, pos, ihdr_ok, plte = [PNG_SIG], 8, False, False
    while pos + 12 <= len(data):
        n, tag = struct.unpack(">I4s", data[pos : pos + 8])
        body = data[pos + 8 : pos + 8 + n]
        crc = data[pos + 8 + n : pos + 12 + n]
        if len(body) != n or len(crc) != 4 or zlib.crc32(tag + body) != struct.unpack(">I", crc)[0]:
            raise ValueError("bad chunk")
        pos += 12 + n
        if tag == b"IHDR":
            w, h, _, ctype = struct.unpack(">IIBB", body[:10])
            if ctype != 3 or (expect_size and (w, h) != expect_size):
                raise ValueError("unexpected image")
            ihdr_ok = True
        elif tag == b"tRNS":
            continue  # rewritten right after PLTE
        elif tag == b"PLTE":
            if not ihdr_ok or n % 3 or not n:
                raise ValueError("bad palette")
            ents = [body[i : i + 3] for i in range(0, n, 3)]
            out.append(_chunk(b"PLTE", b"".join(_ramp(i, e) for i, e in enumerate(ents))))
            out.append(_chunk(b"tRNS", bytes(0 if i < 3 else 255 for i in range(len(ents)))))
            plte = True
            continue
        out.append(_chunk(tag, body))
        if tag == b"IEND":
            break
    if not (ihdr_ok and plte):
        raise ValueError("incomplete PNG")
    return b"".join(out)


def _epoch(ts: str) -> float:
    return datetime.strptime(ts, "%Y%m%d%H%M").replace(tzinfo=UTC).timestamp()


class RadarProvider(Provider):
    meta = ProviderMeta(
        id="radar",
        tier="polled",
        ttl_s=300,
        stale_after_s=STALE_AFTER_S,
        attribution="Radar © Commonwealth of Australia, Bureau of Meteorology",
        interval_s=300,
        backoff_cap_s=1800,
    )

    def __init__(self) -> None:
        self.frames: dict[str, bytes] = {}
        self.last_ts: float | None = None
        self._cal_at = 0.0

    async def refresh(self, ctx: ProviderContext) -> None:
        r = await ctx.http.get(LOOP_URL, timeout=10)
        r.raise_for_status()
        if len(r.content) > MAX_PAGE:
            raise ValueError("loop page too large")
        stamps = parse_loop_page(r.text)
        if not stamps:
            raise ValueError("no frames")
        newest = stamps[-1]
        if newest not in self.frames:
            f = await ctx.http.get(f"{BASE}/radar/IDR023.T.{newest}.png", timeout=10)
            f.raise_for_status()
            self.frames[newest] = recolour_png(f.content)
            keys = sorted(k for k in self.frames if k != "cal")
            for old in keys[:-KEEP]:
                del self.frames[old]
        self.last_ts = _epoch(newest)
        ctx.store.put_layer(
            "radar", "global", {"frame_ts": self.last_ts, "key": newest}, ctx.clock()
        )
        await self._refresh_cal(ctx)

    async def _refresh_cal(self, ctx: ProviderContext) -> None:
        if time.time() - self._cal_at < CAL_EVERY_S:
            return
        self._cal_at = time.time()  # also throttles retries after a failure
        try:
            c = await ctx.http.get(CAL_URL, timeout=10)
            c.raise_for_status()
            if len(c.content) <= MAX_PAGE and c.content.startswith(PNG_SIG):
                self.frames["cal"] = c.content
        except Exception as e:  # noqa: BLE001 - best effort; class name only
            log.info("radar cal fetch failed: %s", type(e).__name__)

    def query(self, ctx: ProviderContext, lat: float, lon: float, now: float) -> Layer:
        row = ctx.store.get_layer("radar", "global") if ctx.store else None
        if row is None:
            return Layer(
                id="radar",
                status="pending",
                rev=int(now),
                as_of=None,
                attribution=self.meta.attribution,
                items=[],
            )
        payload, _ = row
        ts = float(payload["frame_ts"])
        item = Item(
            id="radar:frame",
            layer="radar",
            group="radar",
            name="Radar",
            verb="frame",
            target_ts=None,
            kind="environment",
            severity=0,
            detail={
                "overlay": True,
                "url": f"/api/radar/{payload['key']}.png",
                "frame_ts": ts,
                "bounds": list(RADAR_BOUNDS),
            },
            fetched_at=ts,
            stale_after_s=STALE_AFTER_S,
        )
        return Layer(
            id="radar",
            status="stale" if now - ts > STALE_AFTER_S else "fresh",
            rev=int(ts),
            as_of=ts,
            attribution=self.meta.attribution,
            items=[item],
        )
