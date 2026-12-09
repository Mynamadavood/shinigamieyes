"""Provider runtime: event bus, polled refresh loops with backoff, singleflight cell fetches.

Logging rule: only provider id and exception class are ever logged (privacy).
"""

import asyncio
import logging
import random
import threading

from shinigami.geo import Cell
from shinigami.providers.base import Provider, ProviderContext

log = logging.getLogger("shinigami.runtime")

BACKOFF_BASE_S = 30.0
BACKOFF_CAP_S = 1800.0
JITTER = 0.1
NUDGE_MIN_GAP_S = 10.0
# review WR-S5: at most one on-demand fetch per (provider, cell) per min(ttl_s, this)
SPAWN_COOLDOWN_S = 300.0


async def _sleep(seconds: float) -> None:
    await asyncio.sleep(seconds)


class EventBus:
    def __init__(self) -> None:
        self._subs: list[asyncio.Queue[dict]] = []

    def subscribe(self) -> asyncio.Queue[dict]:
        q: asyncio.Queue[dict] = asyncio.Queue(maxsize=100)
        self._subs.append(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[dict]) -> None:
        if q in self._subs:
            self._subs.remove(q)

    def publish(self, event: dict) -> None:
        for q in list(self._subs):
            while True:
                try:
                    q.put_nowait(event)
                    break
                except asyncio.QueueFull:
                    try:
                        q.get_nowait()  # drop oldest
                    except asyncio.QueueEmpty:
                        break


class Runtime:
    def __init__(self, ctx: ProviderContext, providers: list[Provider]) -> None:
        self.ctx = ctx
        self.providers = {p.meta.id: p for p in providers}
        self._loop: asyncio.AbstractEventLoop | None = None
        self._loop_thread: int | None = None
        self._tasks: set[asyncio.Task] = set()
        self._inflight: dict[tuple[str, str], asyncio.Task] = {}
        # shortcut: one float per visited cell, never pruned; fine for one user's cells
        self._last_spawn: dict[tuple[str, str], float] = {}
        # One refresh per provider at a time, poll or nudge (review WR-S1)
        self._running: dict[str, asyncio.Task] = {}
        self._last_nudge: dict[str, float] = {}
        # A nudge that cannot start now is kept, not dropped (review WR-S2): it runs when the
        # in-flight refresh ends, or when the min gap has passed.
        self._pending: set[str] = set()
        self._deferred: dict[str, asyncio.TimerHandle] = {}
        self._stopping = False
        # per-provider poll backoff, so a successful nudge can reset it (review WR-S3)
        self._backoff: dict[str, float] = {}
        self._wake: dict[str, asyncio.Event] = {}

    # lifecycle -------------------------------------------------------------
    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._loop_thread = threading.get_ident()
        self._stopping = False
        for p in self.providers.values():
            if p.meta.tier == "polled":
                t = asyncio.create_task(self._poll_loop(p), name=f"poll:{p.meta.id}")
                self._tasks.add(t)
                t.add_done_callback(self._tasks.discard)

    async def stop(self) -> None:
        self._stopping = True  # cancelled refreshes must not re-arm pending nudges
        tasks = list(self._tasks) + list(self._inflight.values()) + list(self._running.values())
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.wait(tasks, timeout=1.0)
        for h in self._deferred.values():
            h.cancel()
        self._tasks.clear()
        self._inflight.clear()
        self._running.clear()
        self._pending.clear()
        self._deferred.clear()

    # publishing ------------------------------------------------------------
    def _publish_layer(self, provider: Provider, cell_id: str, lat: float, lon: float) -> None:
        bus = self.ctx.bus
        if bus is None:
            return
        if provider.meta.exact_location_only or provider.meta.point_dependent:
            # an exact-location or point-dependent layer depends on each phone's own point: tell
            # the streams to compute it per subscriber (behind the gates) instead of broadcasting (0, 0)
            bus.publish({"type": "touch", "provider": provider.meta.id})
            return
        layer = provider.query(self.ctx, lat, lon, self.ctx.clock())
        bus.publish(
            {
                "type": "layer",
                "provider": provider.meta.id,
                "cell": cell_id,
                "layer": layer.model_dump(mode="json"),
            }
        )

    # polled tier -----------------------------------------------------------
    def _start_refresh(self, provider_id: str, coro) -> asyncio.Task:
        """Run `coro` as the provider's single in-flight refresh (caller checked it is idle)."""
        task = asyncio.create_task(coro, name=f"refresh:{provider_id}")
        self._running[provider_id] = task

        def _done(t: asyncio.Task, pid: str = provider_id) -> None:
            if self._running.get(pid) is t:  # never clear a newer refresh's registration
                del self._running[pid]
            if pid in self._pending and self._loop is not None and not self._loop.is_closed():
                # a nudge arrived mid-refresh; its stops were not in this sweep's snapshot
                self._pending.discard(pid)
                self._loop.call_soon(self._start_nudge, pid)

        task.add_done_callback(_done)
        return task

    async def _wait_idle(self, provider_id: str) -> None:
        """Wait for any in-flight refresh (e.g. a nudge) without inheriting its outcome."""
        while (t := self._running.get(provider_id)) is not None:
            await asyncio.wait({t})

    async def _pause(self, provider_id: str, delay: float) -> bool:
        """Sleep `delay`; return True if a successful nudge cut a backoff sleep short."""
        ev = self._wake.setdefault(provider_id, asyncio.Event())
        ev.clear()
        sleeper = asyncio.ensure_future(_sleep(delay))
        waker = asyncio.ensure_future(ev.wait())
        try:
            await asyncio.wait({sleeper, waker}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            sleeper.cancel()
            waker.cancel()
        return ev.is_set()

    async def _poll_loop(self, p: Provider) -> None:
        pid = p.meta.id
        cap = float(p.meta.backoff_cap_s or BACKOFF_CAP_S)
        self._backoff[pid] = BACKOFF_BASE_S
        interval = float(p.meta.interval_s or p.meta.ttl_s)

        def normal() -> float:
            return interval * random.uniform(1 - JITTER, 1 + JITTER)

        while True:
            try:
                # never run beside a nudge: wait for it, then do the full sweep (review WR-S1)
                await self._wait_idle(pid)
                await self._start_refresh(pid, p.refresh(self.ctx))
                self._publish_layer(p, "global", 0.0, 0.0)
                self._backoff[pid] = BACKOFF_BASE_S
                delay = normal()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - upstream failures must not kill the loop
                log.warning("refresh failed provider=%s err=%s", pid, type(exc).__name__)
                if getattr(exc, "kind", None) == "rate_guard":
                    # our own call budget, not an upstream outage: keep the normal cadence
                    delay = normal()
                else:
                    delay = self._backoff[pid]
                    self._backoff[pid] = min(delay * 2, cap)
            while await self._pause(pid, delay):
                delay = normal()  # a nudge just succeeded: resume the normal cadence from now

    # on-demand tier --------------------------------------------------------
    def request_cell(self, provider_id: str, cell: Cell) -> None:
        """Fire-and-forget singleflight fetch; safe to call from any thread."""
        loop = self._loop
        if loop is None:
            return
        if threading.get_ident() == self._loop_thread:
            self._spawn(provider_id, cell)
        else:
            loop.call_soon_threadsafe(self._spawn, provider_id, cell)

    def nudge(self, provider_id: str) -> None:
        """Fire-and-forget immediate refresh (rate guarded); safe to call from any thread."""
        loop = self._loop
        if loop is None:
            return
        if threading.get_ident() == self._loop_thread:
            self._start_nudge(provider_id)
        else:
            loop.call_soon_threadsafe(self._start_nudge, provider_id)

    def _start_nudge(self, provider_id: str) -> None:
        p = self.providers.get(provider_id)
        if p is None or self._stopping:
            return
        if provider_id in self._running:
            self._pending.add(provider_id)  # re-run once the current refresh ends (WR-S2)
            return
        now = self.ctx.clock()
        last = self._last_nudge.get(provider_id)
        if last is not None and now - last < NUDGE_MIN_GAP_S:
            if provider_id not in self._deferred and self._loop is not None:
                wait = max(0.0, NUDGE_MIN_GAP_S - (now - last))
                self._deferred[provider_id] = self._loop.call_later(
                    wait, self._run_deferred, provider_id
                )
            return
        h = self._deferred.pop(provider_id, None)
        if h is not None:
            h.cancel()  # this nudge covers the deferred one
        self._pending.discard(provider_id)
        self._last_nudge[provider_id] = now
        task = self._start_refresh(provider_id, self._nudge_run(p))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def _run_deferred(self, provider_id: str) -> None:
        self._deferred.pop(provider_id, None)
        self._start_nudge(provider_id)

    async def _nudge_run(self, p: Provider) -> None:
        pid = p.meta.id
        try:
            did = await p.nudge_refresh(self.ctx)
            self._publish_layer(p, "global", 0.0, 0.0)
            if did is not False and self._backoff.get(pid, BACKOFF_BASE_S) > BACKOFF_BASE_S:
                # upstream answered again: end the poll loop's backoff now (review WR-S3)
                self._backoff[pid] = BACKOFF_BASE_S
                ev = self._wake.get(pid)
                if ev is not None:
                    ev.set()
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            log.warning("nudge failed provider=%s err=%s", p.meta.id, type(exc).__name__)

    def _spawn(self, provider_id: str, cell: Cell) -> None:
        key = (provider_id, cell.id)
        provider = self.providers.get(provider_id)
        if provider is None or key in self._inflight:
            return
        # a row that stays unreadable, or an upstream that stays down, must not turn every
        # /api/profile and /api/stream open into an upstream call (review WR-S5)
        now = self.ctx.clock()
        last = self._last_spawn.get(key)
        if last is not None and now - last < min(float(provider.meta.ttl_s), SPAWN_COOLDOWN_S):
            return
        self._last_spawn[key] = now
        task = asyncio.create_task(self._fetch(provider, cell), name=f"fetch:{provider_id}")
        self._inflight[key] = task

        def _done(_t: asyncio.Task, key: tuple[str, str] = key) -> None:
            self._inflight.pop(key, None)

        task.add_done_callback(_done)

    async def _fetch(self, provider: Provider, cell: Cell) -> None:
        try:
            await provider.fetch_cell(self.ctx, cell)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            log.warning("fetch failed provider=%s err=%s", provider.meta.id, type(exc).__name__)
        try:
            # publish even after failure: a fallback estimate may have been stored
            self._publish_layer(provider, cell.id, cell.lat, cell.lon)
        except Exception as exc:  # noqa: BLE001
            log.warning("publish failed provider=%s err=%s", provider.meta.id, type(exc).__name__)
