"""Shared upstream fetch: stream the body and stop at a byte cap (review WR-S7).

`http.get` reads the whole body before any size check, so a misbehaving upstream could make
the process buffer an unbounded body. Every provider fetch goes through get_capped instead.
"""

import json

JSON_CAP = 1_000_000


async def get_capped(http, url: str, cap: int, *, timeout: float = 10, **kw) -> bytes:
    """GET `url`; raise for a non-2xx status, or ValueError once the body passes `cap` bytes."""
    async with http.stream("GET", url, timeout=timeout, **kw) as r:
        r.raise_for_status()
        buf = bytearray()
        async for chunk in r.aiter_bytes():
            buf += chunk
            if len(buf) > cap:
                raise ValueError("upstream body too large")
    return bytes(buf)


async def get_json(http, url: str, cap: int = JSON_CAP, **kw):
    """get_capped, then parse JSON (a bad body raises ValueError, like httpx's .json())."""
    return json.loads(await get_capped(http, url, cap, **kw))
