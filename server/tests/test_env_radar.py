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
    raw = b"".join(b"\x00" + bytes(range(w)) for _ in range(h))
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
