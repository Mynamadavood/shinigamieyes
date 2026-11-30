import struct
import zlib
from pathlib import Path

import pytest
from shinigami.providers.radar import PNG_SIG, parse_loop_page, recolour_png

FIX = Path(__file__).parent / "fixtures"


def chunk(tag: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))


def make_png(size=(4, 4), ctype=3, ents=16, plte_rgb=None) -> bytes:
    w, h = size
    ihdr = struct.pack(">IIBBBBB", w, h, 8, ctype, 0, 0, 0)
    raw = b"".join(b"\x00" + bytes(i % 16 for i in range(w)) for _ in range(h))
    pal = b"".join(bytes(plte_rgb(i) if plte_rgb else (i * 7, i * 3, i)) for i in range(ents))
    return (
        PNG_SIG
        + chunk(b"IHDR", ihdr)
        + chunk(b"PLTE", pal)
        + chunk(b"tRNS", b"\x00")
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


def walk(data: bytes) -> dict[bytes, bytes]:
    out, pos = {}, 8
    while pos < len(data):
        n, tag = struct.unpack(">I4s", data[pos : pos + 8])
        body = data[pos + 8 : pos + 8 + n]
        assert zlib.crc32(tag + body) == struct.unpack(">I", data[pos + 8 + n : pos + 12 + n])[0]
        out[tag] = body
        pos += 12 + n
    return out


def test_parse_loop_page():
    html = (FIX / "bom_idr023_loop.html").read_text(encoding="utf-8")
    assert parse_loop_page(html) == ["202611302309", "202611302314", "202611302319"]


def test_recolour_ramp_and_crc():
    src = make_png()
    got = walk(recolour_png(src, expect_size=(4, 4)))
    ref = walk(src)
    assert got[b"IHDR"] == ref[b"IHDR"] and got[b"IDAT"] == ref[b"IDAT"]
    pal = got[b"PLTE"]
    ents = [pal[i : i + 3].hex() for i in range(0, len(pal), 3)]
    assert ents[3:6] == ["24465f"] * 3 and ents[6:9] == ["5e8aa8"] * 3
    assert ents[9:12] == ["a9c4d8"] * 3 and set(ents[12:]) == {"e8eef4"}
    assert got[b"tRNS"] == bytes([0, 0, 0]) + bytes([255]) * 13
    for e in ents[3:]:
        r, g, b = bytes.fromhex(e)
        assert r <= g and r <= b  # never red


def test_recolour_known_bom_colours_by_rgb():
    legend = [(0, 0, 0)] * 3 + [(0xC8, 0, 0), (0xF5, 0xF5, 0xFF)]
    src = make_png(ents=5, plte_rgb=lambda i: legend[i])
    pal = walk(recolour_png(src, expect_size=(4, 4)))[b"PLTE"]
    assert pal[9:12].hex() == "e8eef4" and pal[12:15].hex() == "24465f"


@pytest.mark.parametrize(
    "data",
    [b"not a png", make_png(ctype=2), make_png(size=(8, 8)), make_png() + b"\x00" * 600_000],
)
def test_recolour_rejects(data):
    with pytest.raises(ValueError):
        recolour_png(data)  # production size 512x512


# ---- provider, route, health ----
import httpx
import respx
from shinigami.providers.base import ProviderContext
from shinigami.providers.radar import (
    CAL_URL,
    LOOP_URL,
    RADAR_BOUNDS,
    RadarProvider,
)
from shinigami.store import Store

LOOP = (FIX / "bom_idr023_loop.html").read_text(encoding="utf-8")
FRAME_URL = "https://reg.bom.gov.au/radar/IDR023.T.{}.png"
SRC = make_png(size=(512, 512))


def mk_ctx(tmp_path, now=1793858400.0):
    return ProviderContext(
        settings=None, clock=lambda: now, store=Store(tmp_path / "r.db"), http=httpx.AsyncClient()
    )


def loop_with(*stamps):
    return "".join(
        f'theImageNames[{i}] = "/radar/IDR023.T.{s}.png"\n' for i, s in enumerate(stamps)
    )


@respx.mock
async def test_refresh_stores_and_skips_known_frame(tmp_path):
    respx.get(LOOP_URL).respond(200, text=LOOP)
    f = respx.get(FRAME_URL.format("202611302319")).respond(200, content=SRC)
    respx.get(CAL_URL).respond(200, content=SRC)
    p, ctx = RadarProvider(), mk_ctx(tmp_path)
    await p.refresh(ctx)
    await p.refresh(ctx)
    assert f.call_count == 1
    assert set(p.frames) == {"202611302319", "cal"}
    assert ctx.store.get_layer("radar", "global")[0]["key"] == "202611302319"


@respx.mock
async def test_only_two_newest_frames_kept(tmp_path):
    p, ctx = RadarProvider(), mk_ctx(tmp_path)
    respx.get(CAL_URL).respond(404)
    for s in ("202611302300", "202611302305", "202611302310"):
        respx.get(LOOP_URL).respond(200, text=loop_with(s))
        respx.get(FRAME_URL.format(s)).respond(200, content=SRC)
        await p.refresh(ctx)
    assert sorted(p.frames) == ["202611302305", "202611302310"]


@respx.mock
async def test_query_item_stale_and_pending(tmp_path):
    respx.get(LOOP_URL).respond(200, text=LOOP)
    respx.get(FRAME_URL.format("202611302319")).respond(200, content=SRC)
    respx.get(CAL_URL).respond(404)
    p, ctx = RadarProvider(), mk_ctx(tmp_path)
    assert p.query(ctx, 0, 0, 1.0).status == "pending"
    await p.refresh(ctx)
    ts = p.last_ts
    lay = p.query(ctx, 0, 0, ts + 60)
    d = lay.items[0].detail
    assert lay.status == "fresh" and lay.items[0].id == "radar:frame"
    assert d["url"] == "/api/radar/202611302319.png" and d["overlay"] is True
    assert tuple(d["bounds"]) == RADAR_BOUNDS and lay.items[0].geom is None
    assert p.query(ctx, 0, 0, ts + 21 * 60).status == "stale"


async def test_route_known_unknown_and_traversal(app, client):
    app.state.radar.frames["202611302319"] = recolour_png(SRC)
    r = await client.get("/api/radar/202611302319.png")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert r.headers["cache-control"] == "public, max-age=86400, immutable"
    assert r.content.startswith(PNG_SIG)
    assert "blob:" not in r.headers["content-security-policy"]
    assert (await client.get("/api/radar/000000000000.png")).status_code == 404
    assert (await client.get("/api/radar/cal.png")).status_code == 404
    for bad in ("..%2Fsecret.png", "abc.png", "2026113023190.png"):
        assert (await client.get(f"/api/radar/{bad}")).status_code in (404, 422)


@respx.mock
async def test_cal_served_or_404_without_breaking_refresh(app, client, tmp_path):
    respx.get(LOOP_URL).respond(200, text=LOOP)
    respx.get(FRAME_URL.format("202611302319")).respond(200, content=SRC)
    respx.get(CAL_URL).respond(200, content=SRC)
    p = app.state.radar
    await p.refresh(mk_ctx(tmp_path))
    r = await client.get("/api/radar/cal.png")
    assert r.status_code == 200 and r.headers["cache-control"] == "public, max-age=3600"
    q = RadarProvider()
    respx.get(CAL_URL).respond(500)
    await q.refresh(mk_ctx(tmp_path))
    assert "cal" not in q.frames and q.last_ts is not None
