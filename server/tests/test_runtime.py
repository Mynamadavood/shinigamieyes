import asyncio
import time

import httpx
from shinigami import runtime as rt
from shinigami.geo import Cell
from shinigami.providers.base import Provider, ProviderContext, ProviderMeta
from shinigami.runtime import EventBus, Runtime
from shinigami.schema import Layer
from shinigami.store import Store


def test_bus_fanout_overflow_unsubscribe():
    bus = EventBus()
    a, b = bus.subscribe(), bus.subscribe()
    bus.publish({"n": 1})
    assert a.get_nowait() == {"n": 1} and b.get_nowait() == {"n": 1}
    for i in range(150):
        bus.publish({"n": i})
    assert a.qsize() == 100
    assert a.get_nowait() == {"n": 50}  # oldest dropped
    bus.unsubscribe(b)
    bus.publish({"n": "x"})
    assert b.qsize() == 100 and a.qsize() == 100


class FakeCellProvider(Provider):
    meta = ProviderMeta(
        id="uv_window", tier="on_demand", ttl_s=1, stale_after_s=None, attribution="x"
    )

    def __init__(self):
        self.calls = 0

    async def fetch_cell(self, ctx, cell):
        self.calls += 1
        await asyncio.sleep(0.05)

    def query(self, ctx, lat, lon, now):
        return Layer(id="uv_window", status="fresh", rev=1, as_of=now, attribution="x", items=[])


class FlakyPolled(Provider):
    meta = ProviderMeta(
        id="uv_now", tier="polled", ttl_s=300, stale_after_s=None, attribution="x", interval_s=300
    )

    def __init__(self, fails):
        self.fails = fails
        self.calls = 0

    async def refresh(self, ctx):
        self.calls += 1
        if self.calls <= self.fails:
            raise httpx.ConnectError("boom")

    def query(self, ctx, lat, lon, now):
        return Layer(id="uv_now", status="fresh", rev=1, as_of=now, attribution="x", items=[])


def make_ctx(tmp_path):
    return ProviderContext(
        settings=None, clock=time.time, store=Store(tmp_path / "r.db"), bus=EventBus()
    )


async def test_singleflight_and_publish(tmp_path):
    ctx = make_ctx(tmp_path)
    q = ctx.bus.subscribe()
    p = FakeCellProvider()
    runtime = Runtime(ctx, [p])
    await runtime.start()
    cell = Cell("-37.8,145.0", -37.8, 145.0)
    for _ in range(5):
        runtime.request_cell("uv_window", cell)
    ev = await asyncio.wait_for(q.get(), 2)
    assert p.calls == 1
    assert ev["type"] == "layer" and ev["provider"] == "uv_window" and ev["cell"] == cell.id
    assert ev["layer"]["id"] == "uv_window"
    await runtime.stop()


async def test_request_cell_from_thread(tmp_path):
    ctx = make_ctx(tmp_path)
    q = ctx.bus.subscribe()
    p = FakeCellProvider()
    runtime = Runtime(ctx, [p])
    await runtime.start()
    cell = Cell("c", -37.8, 145.0)
    await asyncio.to_thread(runtime.request_cell, "uv_window", cell)
    await asyncio.wait_for(q.get(), 2)
    assert p.calls == 1
    await runtime.stop()


async def test_polled_backoff_then_publish(tmp_path, monkeypatch):
    delays = []
    real_sleep = asyncio.sleep

    async def fake_sleep(s):
        delays.append(s)
        await real_sleep(0)

    monkeypatch.setattr(rt, "_sleep", fake_sleep)
    ctx = make_ctx(tmp_path)
    q = ctx.bus.subscribe()
    p = FlakyPolled(fails=7)
    runtime = Runtime(ctx, [p])
    await runtime.start()
    ev = await asyncio.wait_for(q.get(), 2)
    assert ev["provider"] == "uv_now" and ev["cell"] == "global"
    assert delays[:7] == [30, 60, 120, 240, 480, 960, 1800]
    await runtime.stop()


async def test_stop_is_fast(tmp_path):
    ctx = make_ctx(tmp_path)
    runtime = Runtime(ctx, [FlakyPolled(fails=0), FakeCellProvider()])
    await runtime.start()
    runtime.request_cell("uv_window", Cell("c", 0.0, 0.0))
    await asyncio.sleep(0.01)
    t0 = time.perf_counter()
    await runtime.stop()
    assert time.perf_counter() - t0 < 1.0


async def test_lifespan_wiring(settings):
    from shinigami.main import create_app

    app = create_app(settings, start_runtime=False)
    async with app.router.lifespan_context(app):
        assert app.state.ctx.runtime is None
    app2 = create_app(settings, start_runtime=True)
    async with app2.router.lifespan_context(app2):
        assert app2.state.ctx.runtime is not None


class ExactPolled(Provider):
    meta = ProviderMeta(
        id="dep_stub",
        tier="polled",
        ttl_s=300,
        stale_after_s=None,
        attribution="x",
        interval_s=300,
        exact_location_only=True,
    )

    def __init__(self, fail=False, gate=None):
        self.calls = 0
        self.queries: list[tuple[float, float]] = []
        self.fail = fail
        self.gate = gate

    async def refresh(self, ctx):
        self.calls += 1
        if self.gate is not None:
            await self.gate.wait()
        if self.fail:
            raise ValueError("secret message text")

    def query(self, ctx, lat, lon, now):
        self.queries.append((lat, lon))
        return Layer(id="dep_stub", status="fresh", rev=1, as_of=now, attribution="x", items=[])


async def test_exact_polled_publishes_touch_only(tmp_path):
    ctx = make_ctx(tmp_path)
    q = ctx.bus.subscribe()
    p = ExactPolled()
    runtime = Runtime(ctx, [p])
    await runtime.start()
    ev = await asyncio.wait_for(q.get(), 2)
    assert ev == {"type": "touch", "provider": "dep_stub"}
    assert q.empty()
    assert p.queries == []
    await runtime.stop()


async def test_nudge_rate_guard_and_unknown(tmp_path):
    ctx = make_ctx(tmp_path)
    now = {"t": 1000.0}
    ctx.clock = lambda: now["t"]
    q = ctx.bus.subscribe()
    gate = asyncio.Event()
    gate.set()
    p = ExactPolled(gate=gate)
    runtime = Runtime(ctx, [p])
    runtime._loop = asyncio.get_running_loop()
    runtime._loop_thread = __import__("threading").get_ident()
    runtime.nudge("nope")
    runtime.nudge("dep_stub")
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.05)
    assert p.calls == 1
    assert q.get_nowait() == {"type": "touch", "provider": "dep_stub"}
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.05)
    assert p.calls == 1
    now["t"] += rt.NUDGE_MIN_GAP_S + 1
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.05)
    assert p.calls == 2
    await runtime.stop()


async def test_nudge_skips_while_refreshing(tmp_path):
    ctx = make_ctx(tmp_path)
    gate = asyncio.Event()
    p = ExactPolled(gate=gate)
    runtime = Runtime(ctx, [p])
    await runtime.start()
    await asyncio.sleep(0.05)  # poll loop refresh is now blocked on the gate
    assert p.calls == 1
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.05)
    assert p.calls == 1
    await runtime.stop()


async def test_nudge_from_thread_and_failure_log(tmp_path, caplog):
    ctx = make_ctx(tmp_path)
    p = ExactPolled(fail=True)
    runtime = Runtime(ctx, [])
    runtime.providers = {"dep_stub": p}
    runtime._loop = asyncio.get_running_loop()
    runtime._loop_thread = -1  # force the thread-safe path
    caplog.set_level("DEBUG")
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.1)
    msgs = [r.getMessage() for r in caplog.records if r.name == "shinigami.runtime"]
    assert msgs == ["nudge failed provider=dep_stub err=ValueError"]
    await runtime.stop()


def test_nudge_before_start_is_noop(tmp_path):
    Runtime(make_ctx(tmp_path), [ExactPolled()]).nudge("dep_stub")


class CountingPolled(ExactPolled):
    def __init__(self, gate):
        super().__init__(gate=gate)
        self.active = 0
        self.max_active = 0

    async def refresh(self, ctx):
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        try:
            await super().refresh(ctx)
        finally:
            self.active -= 1


async def test_poll_waits_for_inflight_nudge_and_never_overlaps(tmp_path, monkeypatch):
    # review WR-S1: poll and nudge share one single-flight guard
    forever = asyncio.Event()

    async def park(_s):
        await forever.wait()

    monkeypatch.setattr(rt, "_sleep", park)
    ctx = make_ctx(tmp_path)
    now = {"t": 1000.0}
    ctx.clock = lambda: now["t"]
    gate = asyncio.Event()
    p = CountingPolled(gate)
    runtime = Runtime(ctx, [p])
    runtime._loop = asyncio.get_running_loop()
    runtime._loop_thread = __import__("threading").get_ident()
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.02)
    assert p.calls == 1
    poll = asyncio.create_task(runtime._poll_loop(p))
    await asyncio.sleep(0.02)
    assert p.calls == 1  # the poll tick waits for the nudge instead of running beside it
    gate.set()
    await asyncio.sleep(0.05)
    assert p.calls == 2 and p.max_active == 1
    assert "dep_stub" not in runtime._running
    poll.cancel()
    await runtime.stop()


def _attach(runtime):
    runtime._loop = asyncio.get_running_loop()
    runtime._loop_thread = __import__("threading").get_ident()


async def test_nudge_during_refresh_runs_once_after_it(tmp_path, monkeypatch):
    # review WR-S2: a nudge that lands mid-refresh is kept and re-run, not lost
    monkeypatch.setattr(rt, "NUDGE_MIN_GAP_S", 0.0)
    ctx = make_ctx(tmp_path)
    gate = asyncio.Event()
    p = CountingPolled(gate)
    runtime = Runtime(ctx, [p])
    _attach(runtime)
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.02)
    for _ in range(3):  # several first-open nudges while the sweep is in flight
        runtime.nudge("dep_stub")
    await asyncio.sleep(0.02)
    assert p.calls == 1
    gate.set()
    await asyncio.sleep(0.05)
    assert p.calls == 2 and p.max_active == 1  # exactly one follow-up refresh
    await runtime.stop()


async def test_nudge_inside_min_gap_is_deferred_not_dropped(tmp_path, monkeypatch):
    monkeypatch.setattr(rt, "NUDGE_MIN_GAP_S", 0.1)
    ctx = make_ctx(tmp_path)
    gate = asyncio.Event()
    gate.set()
    p = ExactPolled(gate=gate)
    runtime = Runtime(ctx, [p])
    _attach(runtime)
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.02)
    runtime.nudge("dep_stub")
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.02)
    assert p.calls == 1  # still rate limited
    await asyncio.sleep(0.15)
    assert p.calls == 2  # ...but it ran once the gap passed
    await runtime.stop()


async def test_stop_does_not_rearm_pending_nudge(tmp_path, monkeypatch):
    monkeypatch.setattr(rt, "NUDGE_MIN_GAP_S", 0.0)
    ctx = make_ctx(tmp_path)
    p = ExactPolled(gate=asyncio.Event())
    runtime = Runtime(ctx, [p])
    _attach(runtime)
    runtime.nudge("dep_stub")
    await asyncio.sleep(0.02)
    runtime.nudge("dep_stub")
    await runtime.stop()
    await asyncio.sleep(0.02)
    assert p.calls == 1 and runtime._running == {}


class KindError(Exception):
    def __init__(self, kind):
        super().__init__(kind)
        self.kind = kind


class ScriptedPolled(Provider):
    def __init__(self, script, cap=None):
        self.meta = ProviderMeta(
            id="dep_stub", tier="polled", ttl_s=30, stale_after_s=None, attribution="x",
            interval_s=30, exact_location_only=True, backoff_cap_s=cap,
        )  # fmt: skip
        self.script = list(script)
        self.calls = 0

    async def refresh(self, ctx):
        self.calls += 1
        step = self.script.pop(0) if self.script else None
        if step is not None:
            raise KindError(step)

    def query(self, ctx, lat, lon, now):
        return Layer(id="dep_stub", status="fresh", rev=1, as_of=now, attribution="x", items=[])


async def _poll_delays(tmp_path, monkeypatch, provider, n):
    delays = []
    done = asyncio.Event()
    real_sleep = asyncio.sleep

    async def fake_sleep(s):
        delays.append(s)
        if len(delays) >= n:
            done.set()
        await real_sleep(0)

    monkeypatch.setattr(rt, "_sleep", fake_sleep)
    runtime = Runtime(make_ctx(tmp_path), [provider])
    await runtime.start()
    await asyncio.wait_for(done.wait(), 2)
    await runtime.stop()
    return delays[:n]


async def test_rate_guard_rejection_does_not_back_off(tmp_path, monkeypatch):
    # review WR-S3: our own 60/min guard is not an upstream outage
    p = ScriptedPolled(["rate_guard"] * 4 + ["http_5xx"])
    delays = await _poll_delays(tmp_path, monkeypatch, p, 5)
    assert all(27 <= d <= 33 for d in delays[:4])  # normal 30 s cadence with jitter
    assert delays[4] == rt.BACKOFF_BASE_S  # a real failure still starts the backoff


async def test_per_provider_backoff_cap(tmp_path, monkeypatch):
    p = ScriptedPolled(["http_5xx"] * 6, cap=120)
    delays = await _poll_delays(tmp_path, monkeypatch, p, 6)
    assert delays == [30, 60, 120, 120, 120, 120]


async def test_successful_nudge_ends_poll_backoff(tmp_path, monkeypatch):
    delays = []
    forever = asyncio.Event()

    async def park(s):
        delays.append(s)
        await forever.wait()

    monkeypatch.setattr(rt, "_sleep", park)
    monkeypatch.setattr(rt, "NUDGE_MIN_GAP_S", 0.0)
    p = ScriptedPolled(["http_5xx", "http_5xx"])
    runtime = Runtime(make_ctx(tmp_path), [p])
    await runtime.start()
    await asyncio.sleep(0.02)
    assert p.calls == 1 and delays == [30] and runtime._backoff["dep_stub"] == 60
    runtime.nudge("dep_stub")  # fails too: backoff unchanged, poll keeps sleeping
    await asyncio.sleep(0.02)
    assert p.calls == 2 and delays == [30] and runtime._backoff["dep_stub"] == 60
    runtime.nudge("dep_stub")  # succeeds: the poll wakes and resumes the normal cadence
    await asyncio.sleep(0.02)
    assert p.calls == 3 and runtime._backoff["dep_stub"] == rt.BACKOFF_BASE_S
    assert len(delays) == 2 and 27 <= delays[1] <= 33
    await runtime.stop()


async def test_failing_query_refetch_has_cooldown(tmp_path):
    """Review WR-S5: a row that stays unreadable requests one fetch per cooldown window."""
    from shinigami.assemble import assemble_profile
    from shinigami.schema import ProfileLocation

    class Broken(FakeCellProvider):
        meta = ProviderMeta(
            id="uv_window", tier="on_demand", ttl_s=600, stale_after_s=None, attribution="x"
        )

        async def fetch_cell(self, ctx, cell):
            self.calls += 1  # writes "fine", but query still cannot read the row

        def query(self, ctx, lat, lon, now):
            raise KeyError("old payload shape")

    clock = [1000.0]
    ctx = ProviderContext(
        settings=None, clock=lambda: clock[0], store=Store(tmp_path / "r.db"), bus=EventBus()
    )
    p = Broken()
    runtime = Runtime(ctx, [p])
    ctx.runtime = runtime
    await runtime.start()
    loc = ProfileLocation(source="gps", lat=None, lon=None)

    async def burst():
        for _ in range(20):
            assemble_profile(ctx, [p], loc, -37.8, 145.0)
            await asyncio.sleep(0.01)  # let each fetch finish, so single-flight is not the guard

    await burst()
    assert p.calls == 1
    cooldown = min(p.meta.ttl_s, rt.SPAWN_COOLDOWN_S)
    clock[0] += cooldown - 1
    await burst()
    assert p.calls == 1
    clock[0] += 1
    await burst()
    assert p.calls == 2
    await runtime.stop()


def test_on_demand_refetch_after_ttl_even_when_fresh(tmp_path):
    """Review WR-S6: on-demand layers refresh past ttl_s, not only once stale."""
    from shinigami.assemble import assemble_profile
    from shinigami.schema import ProfileLocation

    class Aged(FakeCellProvider):
        meta = ProviderMeta(
            id="uv_window", tier="on_demand", ttl_s=600, stale_after_s=1800, attribution="x"
        )

        def __init__(self, age):
            super().__init__()
            self.age = age

        def query(self, ctx, lat, lon, now):
            return Layer(
                id="uv_window",
                status="fresh",
                rev=1,
                as_of=now - self.age,
                attribution="x",
                items=[],
            )

    class Rec:
        def __init__(self):
            self.requests = []

        def request_cell(self, pid, cell):
            self.requests.append(pid)

    loc = ProfileLocation(source="gps", lat=None, lon=None)
    for age, want in ((599, []), (601, ["uv_window"])):
        ctx = ProviderContext(settings=None, clock=lambda: 10_000.0, runtime=Rec())
        assemble_profile(ctx, [Aged(age)], loc, -37.8, 145.0)
        assert ctx.runtime.requests == want, age
