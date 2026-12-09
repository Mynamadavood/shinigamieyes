import json
import time

import httpx
from shinigami.api import health
from shinigami.main import create_app


async def test_health_payload(client):
    r = await client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["version"] == "0.1.0"
    assert abs(body["server_time"] - time.time()) < 5
    assert r.headers["cache-control"] == "no-store"
    assert body["cameras"] == {"loaded": False, "count": 0, "age_days": None}
    assert body["transit"] == {
        "stops": {"loaded": False, "count": 0, "age_days": None},
        "ptv": "no_key",
        "live_age_s": None,
    }


async def test_health_air_default(client):
    body = (await client.get("/api/health")).json()
    assert body["air"] == {"source": "model", "epa": "no_key"}


async def test_health_air_with_key_never_leaks(settings, monkeypatch):
    monkeypatch.setenv("EPA_API_KEY", "FAKE-EPA-KEY")
    paths = {
        k: getattr(settings, k)
        for k in type(settings).model_fields
        if k.endswith(("_dir", "_path"))
    }
    keyed = type(settings)(
        **paths, ptv_devid=None, ptv_key=None
    )  # epa key comes from the env alias
    assert keyed.epa_api_key.get_secret_value() == "FAKE-EPA-KEY"
    app = create_app(keyed, start_runtime=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        r = await c.get("/api/health")
    assert r.json()["air"]["epa"] in ("idle", "ok", "error")
    assert "FAKE-EPA-KEY" not in r.text


async def test_health_reports_camera_store(settings):
    # Review WR-S8: verify.sh needs to tell a loaded dataset from pending layers.
    import json

    settings.cameras_path.write_text(
        json.dumps(
            {
                "version": 1,
                "built_at": time.time() - 3 * 86400 - 60,
                "source": "t",
                "cameras": [
                    {"id": "a", "k": "cctv", "lat": 1.25, "lon": 2.25},
                    {"id": "b", "k": "speed", "lat": 3.25, "lon": 4.25},
                ],
            }
        )
    )
    app = create_app(settings, start_runtime=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        r = await c.get("/api/health")
    assert r.json()["cameras"] == {"loaded": True, "count": 2, "age_days": 3}
    assert "1.25" not in r.text and "2.25" not in r.text


async def test_security_headers(client):
    r = await client.get("/api/health")
    csp = r.headers["content-security-policy"]
    assert "default-src 'self'" in csp
    assert "frame-ancestors 'none'" in csp
    # HUD-10: same-origin only, no third-party host, no blob:
    assert "blob:" not in csp
    assert "http:" not in csp and "https:" not in csp
    assert "*" not in csp
    for directive in (
        "connect-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "worker-src 'self'",
    ):
        assert directive in csp
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["referrer-policy"] == "no-referrer"


async def test_tiles_carry_csp(client):
    r = await client.get("/tiles/0/0/0.mvt")  # 204/404/503 is fine, the header must still be there
    assert "blob:" not in r.headers["content-security-policy"]
    assert "connect-src 'self'" in r.headers["content-security-policy"]


async def test_static_cache_headers(settings):
    d = settings.static_dir
    (d / "assets").mkdir(parents=True)
    (d / "index.html").write_text("<html>Shinigami Eyes</html>")
    (d / "sw.js").write_text("//sw")
    (d / "assets" / "app-abc.js").write_text("//js")
    app = create_app(settings)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        assert (await c.get("/")).headers["cache-control"] == "no-cache"
        assert (await c.get("/sw.js")).headers["cache-control"] == "no-cache"
        assert "immutable" in (await c.get("/assets/app-abc.js")).headers["cache-control"]
        assert (await c.get("/api/health")).status_code == 200


async def test_missing_static_dir_ok(client, settings):
    assert not settings.static_dir.exists()
    assert (await client.get("/api/health")).status_code == 200


async def test_sse_probe_ticks(client, monkeypatch):
    monkeypatch.setattr(health, "PROBE_INTERVAL_S", 0.01)
    r = await client.get("/api/_sse_probe?n=2")
    assert r.headers["content-type"].startswith("text/event-stream")
    assert r.text.count("event: tick") == 2


async def test_sse_probe_bounded(client):
    assert (await client.get("/api/_sse_probe?n=500")).status_code == 422


async def test_health_grid_default(client):
    body = (await client.get("/api/health")).json()
    assert body["grid"] == {"age_s": None, "mix_source": None, "oe_key": False}


async def test_health_uptime(client):
    up = (await client.get("/api/health")).json()["uptime_s"]
    assert isinstance(up, int) and 0 <= up < 60


async def test_health_radar_age(client):
    assert (await client.get("/api/health")).json()["radar"] == {"age_s": None}


async def test_health_water_default(client):
    assert (await client.get("/api/health")).json()["water"] == {"state": "ok", "age_s": None}


async def test_health_hazards_default(client):
    body = (await client.get("/api/health")).json()
    assert body["hazards"] == {"state": "pending", "age_s": None}
    assert "emergency.vic.gov.au" not in json.dumps(body)


async def test_health_planes_default(client):
    body = (await client.get("/api/health")).json()
    assert body["planes"] == {"state": "pending", "source": None, "budget_left": 450}
    assert "adsb" not in json.dumps(body["planes"])


async def test_health_satellites_default(client):
    body = (await client.get("/api/health")).json()
    assert body["satellites"] == {"elements_age_s": None, "state": "pending"}
