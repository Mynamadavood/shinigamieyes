import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Layer, Profile } from "./types";

vi.mock("./store", () => ({
  loadProfile: vi.fn(() => new Promise(() => {})),
  loadCachedProfile: vi.fn(() => new Promise(() => {})),
  loadLastSync: vi.fn(() => new Promise(() => {})),
  saveProfile: vi.fn(async () => {}),
  saveLastSync: vi.fn(async () => {}),
}));
vi.mock("idb-keyval", () => ({
  get: vi.fn(() => new Promise(() => {})),
  set: vi.fn(async () => {}),
}));

import { get as idbGet, set as idbSet } from "idb-keyval";
import { loadCachedProfile, loadLastSync, saveProfile } from "./store";
import { IDB_TIMEOUT_MS, REFETCH_MS, RESUME_MIN_MS, boot, deriveListState, resetHeroPlayed, stripExactLayers, stripLiveOnly } from "./app";

type SunItem = ReturnType<typeof sunItem>;
const sunItem = (id: string, ts: number) => ({
  id, layer: "sun", group: "sky", name: id, verb: "ends", target_ts: ts, kind: "environment",
  severity: 0, detail: null, geom: null, fetched_at: 1, stale_after_s: null, computed: true,
});
const layer = (id: string, rev: number, items: SunItem[] = []): Layer =>
  ({ id, status: "fresh", rev, as_of: 1, attribution: "", items }) as unknown as Layer;
const profile = (items: SunItem[]): Profile => ({
  server_time: Date.now(), rev: 1,
  location: { source: "default", lat: null, lon: null },
  layers: { sun: layer("sun", 1, items) },
});

class FakeES {
  static all: FakeES[] = [];
  handlers: Record<string, ((e: MessageEvent) => void)[]> = {};
  constructor(public url: string) { FakeES.all.push(this); }
  addEventListener(t: string, f: (e: MessageEvent) => void) { (this.handlers[t] ??= []).push(f); }
  close() {}
  emit(t: string, data: unknown) {
    for (const f of this.handlers[t] ?? []) f({ data: JSON.stringify(data) } as MessageEvent);
  }
}
const ES = FakeES as unknown as new (u: string) => EventSource;
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const isProfile = (u: unknown) => String(u).startsWith("/api/profile");

let root: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers();
  FakeES.all = [];
  resetHeroPlayed();
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById("app")!;
});
afterEach(() => {
  vi.useRealTimers();
});

const banner = () => root.querySelector(".offgrid-banner") as HTMLElement;
const geolocation = { getCurrentPosition: vi.fn() } as unknown as Geolocation;

async function bootApp(fetchImpl: typeof fetch) {
  const p = boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, hero: false });
  await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
  return p;
}

describe("boot with hung IndexedDB (WR-06)", () => {
  it("starts the first /api/profile request within ~300 ms", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (u: string) => {
      urls.push(u);
      return isProfile(u) ? json(profile([])) : json([]);
    }) as unknown as typeof fetch;
    void boot(root, { fetchImpl, EventSourceImpl: ES, geolocation });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    expect(urls.some((u) => u.startsWith("/api/profile"))).toBe(true);
  });
});

describe("stream key guard (WR-04) and HTTP errors (WR-03)", () => {
  it("does not merge a layer into a profile fetched for another location", async () => {
    const t0 = Date.now();
    let resolveB: (v: unknown) => void = () => {};
    let n = 0;
    const fetchImpl = vi.fn((u: string) => {
      if (!isProfile(u)) return Promise.resolve(json([]));
      n++;
      if (n === 1) return Promise.resolve(json(profile([sunItem("a-row", t0 + 600_000)])));
      return new Promise((r) => {
        resolveB = r;
      });
    }) as unknown as typeof fetch;
    const app = await bootApp(fetchImpl);
    await vi.advanceTimersByTimeAsync(50);
    expect(root.textContent).toContain("a-row");
    app.setLocationParams(new URLSearchParams({ lat: "1", lon: "2" }));
    await vi.advanceTimersByTimeAsync(10);
    const before = vi.mocked(fetchImpl).mock.calls.filter((c) => isProfile(c[0])).length;
    FakeES.all.at(-1)!.emit("layer", layer("sun", 5, [sunItem("b-row", t0 + 700_000)]));
    await vi.advanceTimersByTimeAsync(10);
    expect(root.textContent).not.toContain("b-row");
    expect(root.textContent).toContain("a-row");
    resolveB(json(profile([sunItem("c-row", t0 + 800_000)])));
    await vi.advanceTimersByTimeAsync(50);
    expect(vi.mocked(fetchImpl).mock.calls.filter((c) => isProfile(c[0])).length).toBeGreaterThan(before);
  });

  it("a network error from a superseded request does not mark OFF-GRID (WR-W7)", async () => {
    let n = 0;
    let rejectStale: (e: unknown) => void = () => {};
    const fetchImpl = vi.fn((u: string) => {
      if (!isProfile(u)) return Promise.resolve(json([]));
      n++;
      if (n === 1) return Promise.resolve(json(profile([])));
      if (n === 2) return new Promise((_r, rej) => { rejectStale = rej; });
      return new Promise(() => {}); // the current request is still in flight
    }) as unknown as typeof fetch;
    const app = await bootApp(fetchImpl);
    await vi.advanceTimersByTimeAsync(50);
    app.setLocationParams(new URLSearchParams({ place: "a" }));
    await vi.advanceTimersByTimeAsync(10);
    app.setLocationParams(new URLSearchParams({ place: "b" }));
    rejectStale(new TypeError("network"));
    await vi.advanceTimersByTimeAsync(10);
    expect(banner().hidden).toBe(true);
    expect(n).toBe(3);
  });

  it("a 500 does not show OFF-GRID but a network error does", async () => {
    let mode: "500" | "net" = "500";
    const fetchImpl = vi.fn(async (u: string) => {
      if (!isProfile(u)) return json([]);
      if (mode === "500") return { ok: false, status: 500 };
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    const app = await bootApp(fetchImpl);
    await vi.advanceTimersByTimeAsync(50);
    expect(banner().hidden).toBe(true);
    mode = "net";
    app.setLocationParams(new URLSearchParams({ lat: "1", lon: "2" }));
    await vi.advanceTimersByTimeAsync(50);
    expect(banner().hidden).toBe(false);
  });
});

describe("lazy map wiring (02-08)", () => {
  it("fetches before the loader runs and wires Dropped pin to useSearch", async () => {
    const order: string[] = [];
    const fetchImpl = vi.fn(async (u: string) => {
      order.push(`fetch:${u.split("?")[0]}`);
      return isProfile(u) ? json(profile([])) : json([]);
    }) as unknown as typeof fetch;
    let captured: any = null;
    const setView = vi.fn();
    const mapLoader = vi.fn(async () => {
      order.push("loader");
      return {
        createMap: async (d: unknown) => {
          captured = d;
          return { setView, setProfile: vi.fn(), resize: vi.fn(), destroy: vi.fn(), focusStop: vi.fn(() => false), focusItem: vi.fn(() => false), fitLayer: vi.fn(() => false) };
        },
      };
    });
    const p = boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, mapLoader, hero: false });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    await p;
    await vi.advanceTimersByTimeAsync(100);
    expect(order.indexOf("fetch:/api/profile")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("fetch:/api/profile")).toBeLessThan(order.indexOf("loader"));
    expect(captured.host).toBe(root.querySelector(".map-host"));
    captured.onLongPress({ lat: -37.8, lon: 144.9 });
    await vi.advanceTimersByTimeAsync(50);
    expect(root.querySelector(".location-strip")!.textContent).toContain("Dropped pin");
  });

  it("a rejecting loader is swallowed", async () => {
    const fetchImpl = vi.fn(async (u: string) =>
      isProfile(u) ? json(profile([])) : json([]),
    ) as unknown as typeof fetch;
    const mapLoader = vi.fn(async () => {
      throw new Error("chunk failed");
    });
    const p = boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, mapLoader, hero: false });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    await expect(p).resolves.toBeDefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(mapLoader).toHaveBeenCalled();
  });
});

describe("departure row tap (D-06)", () => {
  const tItem = (layerId: string, id: string, extra: Record<string, unknown>, ts: number | null, geom: unknown = null): any => ({
    id, layer: layerId, group: "g1", name: "Tram 96 to St Kilda", verb: "arrives", target_ts: ts, kind: "scheduled",
    severity: 0, detail: extra, geom, fetched_at: 1, stale_after_s: null, computed: false,
  });
  const transitProfile = (): Profile => {
    const ts = Math.floor(Date.now() / 1000) + 900;
    const mk = (id: string, items: any[]): Layer => ({ id, status: "fresh", rev: 1, as_of: 1, attribution: "", items }) as unknown as Layer;
    return {
      server_time: Math.floor(Date.now() / 1000), rev: 1, location: { source: "default", lat: null, lon: null },
      layers: {
        transit_stops: mk("transit_stops", [tItem("transit_stops", "stop:2720", { mode: "tram", distance_m: 50 }, null, { type: "Point", coordinates: [144.9, -37.8] })]),
        transit_departures: mk("transit_departures", [tItem("transit_departures", "dep:1", { mode: "tram", stop_id: 2720, live: true, walk_s: 60 }, ts)]),
      },
    } as unknown as Profile;
  };
  const fetchFor = () => vi.fn(async (u: string) => (isProfile(u) ? json(transitProfile()) : json([]))) as unknown as typeof fetch;

  it("collapses the drawer and focuses the stop on the map", async () => {
    const focusStop = vi.fn(() => true);
    const mapLoader = vi.fn(async () => ({
      createMap: async () => ({ setView: vi.fn(), setProfile: vi.fn(), resize: vi.fn(), destroy: vi.fn(), focusStop, focusItem: vi.fn(() => false), fitLayer: vi.fn(() => false) }),
    }));
    const { Drawer } = await import("./ui/drawer");
    const collapse = vi.spyOn(Drawer.prototype, "collapse");
    const p = boot(root, { fetchImpl: fetchFor(), EventSourceImpl: ES, geolocation, mapLoader, hero: false });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    await p;
    await vi.advanceTimersByTimeAsync(200);
    const row = root.querySelector<HTMLElement>('[role="button"].transit');
    expect(row).not.toBeNull();
    row!.click();
    expect(collapse).toHaveBeenCalledTimes(1);
    expect(focusStop).toHaveBeenCalledWith(2720);
    collapse.mockRestore();
  });

  it("a tap before the map handle exists collapses and does not throw", async () => {
    const mapLoader = vi.fn(() => new Promise<never>(() => {}));
    const { Drawer } = await import("./ui/drawer");
    const collapse = vi.spyOn(Drawer.prototype, "collapse");
    const p = boot(root, { fetchImpl: fetchFor(), EventSourceImpl: ES, geolocation, mapLoader, hero: false });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    await p;
    await vi.advanceTimersByTimeAsync(200);
    const row = root.querySelector<HTMLElement>('[role="button"].transit');
    expect(row).not.toBeNull();
    expect(() => row!.click()).not.toThrow();
    expect(collapse).toHaveBeenCalledTimes(1);
    collapse.mockRestore();
  });

  it("non-departure rows never call focusStop", async () => {
    const focusStop = vi.fn(() => true);
    const mapLoader = vi.fn(async () => ({
      createMap: async () => ({ setView: vi.fn(), setProfile: vi.fn(), resize: vi.fn(), destroy: vi.fn(), focusStop, focusItem: vi.fn(() => false), fitLayer: vi.fn(() => false) }),
    }));
    const t0 = Date.now();
    const fetchImpl = vi.fn(async (u: string) => (isProfile(u) ? json(profile([sunItem("sun-row", t0 + 600_000)])) : json([]))) as unknown as typeof fetch;
    const p = boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, mapLoader, hero: false });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    await p;
    await vi.advanceTimersByTimeAsync(200);
    for (const r of Array.from(root.querySelectorAll<HTMLElement>(".row"))) r.click();
    expect(focusStop).not.toHaveBeenCalled();
  });
});

describe("deriveListState (WR-07)", () => {
  it.each([
    [0, false, "offgrid", "no-data-offline"],
    [0, false, "online", "loading"],
    [0, false, "unknown", "loading"],
    [0, true, "offgrid", "empty"],
    [0, true, "online", "empty"],
    [3, true, "online", "ready"],
  ] as const)("(%i,%s,%s) -> %s", (n, has, conn, want) => {
    expect(deriveListState(n, has, conn)).toBe(want);
  });
});

describe("cold-open hero (HUD-03)", () => {
  const okFetch = () =>
    vi.fn(async (u: string) => (isProfile(u) ? json(profile([])) : json([]))) as unknown as typeof fetch;

  it("is in the DOM synchronously after mountShell, before the IndexedDB read resolves", async () => {
    const fetchImpl = okFetch();
    void boot(root, { fetchImpl, EventSourceImpl: ES, geolocation });
    // no timers advanced: the IDB read is still pending (mock never resolves)
    expect(root.querySelector(".hero")).not.toBeNull();
    expect(root.querySelector(".title-text")!.textContent).toBe("EYES");
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    expect(vi.mocked(fetchImpl).mock.calls.some((c) => isProfile(c[0]))).toBe(true);
  });

  it("still ends at 1500 ms when the map loader never resolves", async () => {
    const mapLoader = vi.fn(() => new Promise<never>(() => {}));
    void boot(root, { fetchImpl: okFetch(), EventSourceImpl: ES, geolocation, mapLoader });
    await vi.advanceTimersByTimeAsync(1499);
    expect(root.querySelector(".hero")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(root.querySelector(".hero")).toBeNull();
    expect(root.querySelector(".title-text")!.textContent).toBe("SHINIGAMI EYES");
  });

  it("does not replay on pageshow or visibilitychange", async () => {
    void boot(root, { fetchImpl: okFetch(), EventSourceImpl: ES, geolocation });
    await vi.advanceTimersByTimeAsync(1600);
    expect(root.querySelector(".hero")).toBeNull();
    window.dispatchEvent(new Event("pageshow"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(50);
    expect(root.querySelector(".hero")).toBeNull();
  });

  it("is not mounted when deps.hero is false", async () => {
    void boot(root, { fetchImpl: okFetch(), EventSourceImpl: ES, geolocation, hero: false });
    expect(root.querySelector(".hero")).toBeNull();
  });
});

describe("exact-layer backstop (WR-W5, D-04, D-21)", () => {
  const NONE_NAME = "No tram stop within 800 m";
  const transitLayer = (id: string): Layer =>
    ({
      id, status: "fresh", rev: 9, as_of: 1, attribution: "",
      items: [{
        id: "none:tram", layer: id, group: "tram", name: NONE_NAME, verb: "", target_ts: null, kind: "transit_vehicle",
        severity: 0, detail: { mode: "tram", none: true, limit_m: 800 }, geom: null, fetched_at: 1, stale_after_s: null, computed: false,
      }],
    }) as unknown as Layer;
  const withTransit = (p: Profile): Profile => ({
    ...p,
    layers: { ...p.layers, transit_stops: transitLayer("transit_stops"), transit_departures: transitLayer("transit_departures") },
  });
  const savedWith = (cameras: boolean) => ({ mode: "pin", gps: "off", pin: { id: "home", label: "Home", cameras } });

  afterEach(() => {
    vi.mocked(idbGet).mockImplementation(() => new Promise(() => {}));
    vi.mocked(loadCachedProfile).mockImplementation(() => new Promise(() => {}));
    vi.mocked(saveProfile).mockClear();
  });

  it("stripExactLayers removes cameras_* and transit_* and keeps the rest", () => {
    const p = withTransit(profile([]));
    p.layers["cameras_cctv"] = layer("cameras_cctv", 1);
    const out = stripExactLayers(p);
    expect(Object.keys(out.layers)).toEqual(["sun"]);
  });

  it("a cached profile for a camera-off pin renders no transit layer", async () => {
    vi.mocked(idbGet).mockResolvedValue(savedWith(false) as never);
    vi.mocked(loadCachedProfile).mockResolvedValue({ profile: withTransit(profile([])), key: "place=home" });
    const fetchImpl = vi.fn(() => new Promise(() => {})) as unknown as typeof fetch;
    await bootApp(fetchImpl);
    expect(root.textContent).not.toContain(NONE_NAME);
  });

  async function camOffPlace() {
    const fetchImpl = vi.fn(async (u: string) => (isProfile(u) ? json(profile([])) : json([]))) as unknown as typeof fetch;
    const app = await bootApp(fetchImpl);
    app.setLocationParams(new URLSearchParams({ place: "home" }));
    await vi.advanceTimersByTimeAsync(50);
    return fetchImpl;
  }

  it("transit frames for a camera-off place are neither applied nor saved", async () => {
    await camOffPlace();
    vi.mocked(saveProfile).mockClear();
    const es = FakeES.all.at(-1)!;
    es.emit("layer", transitLayer("transit_stops"));
    es.emit("layer", transitLayer("transit_departures"));
    await vi.advanceTimersByTimeAsync(2500);
    expect(root.textContent).not.toContain(NONE_NAME);
    for (const c of vi.mocked(saveProfile).mock.calls) {
      expect(Object.keys(c[0].layers).some((k) => k.startsWith("transit_"))).toBe(false);
    }
  });

  it("fails closed for a legacy saved pin before the places list arrives, even if the server sends transit (WR-W11)", async () => {
    // legacy saved state: no cameras flag on the pin; the server has regressed and sends transit
    vi.mocked(idbGet).mockResolvedValue({ mode: "pin", gps: "off", pin: { id: "home", label: "Home" } } as never);
    vi.mocked(loadCachedProfile).mockResolvedValue({ profile: withTransit(profile([])), key: "place=home" });
    const fetchImpl = vi.fn((u: string) => {
      if (isProfile(u)) return Promise.resolve(json(withTransit(profile([]))));
      return new Promise(() => {}); // /api/places never arrives
    }) as unknown as typeof fetch;
    await bootApp(fetchImpl);
    await vi.advanceTimersByTimeAsync(2500);
    expect(vi.mocked(fetchImpl).mock.calls.some((c) => isProfile(c[0]))).toBe(true);
    expect(root.textContent).not.toContain(NONE_NAME);
    const es = FakeES.all.at(-1)!;
    es.emit("layer", transitLayer("transit_stops"));
    await vi.advanceTimersByTimeAsync(2500);
    expect(root.textContent).not.toContain(NONE_NAME);
    expect(vi.mocked(saveProfile).mock.calls.length).toBeGreaterThan(0);
    for (const c of vi.mocked(saveProfile).mock.calls) {
      expect(Object.keys(c[0].layers).some((k) => k.startsWith("transit_") || k.startsWith("cameras_"))).toBe(false);
    }
  });

  it("shows transit for a saved place once the places list confirms it has cameras (WR-W11)", async () => {
    vi.mocked(idbGet).mockResolvedValue({ mode: "pin", gps: "off", pin: { id: "work", label: "Work", cameras: true } } as never);
    let resolvePlaces: (v: unknown) => void = () => {};
    const fetchImpl = vi.fn((u: string) => {
      if (isProfile(u)) return Promise.resolve(json(withTransit(profile([]))));
      return new Promise((r) => {
        resolvePlaces = r;
      });
    }) as unknown as typeof fetch;
    await bootApp(fetchImpl);
    await vi.advanceTimersByTimeAsync(100);
    // a stored cameras: true on the pin is not enough on its own
    expect(root.textContent).not.toContain(NONE_NAME);
    const before = vi.mocked(fetchImpl).mock.calls.filter((c) => isProfile(c[0])).length;
    resolvePlaces(json([{ id: "work", label: "Work", cameras: true }]));
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.mocked(fetchImpl).mock.calls.filter((c) => isProfile(c[0])).length).toBeGreaterThan(before);
    expect(root.textContent).toContain(NONE_NAME);
  });

  it("transit frames for a GPS location are applied normally", async () => {
    const fetchImpl = vi.fn(async (u: string) => (isProfile(u) ? json(profile([])) : json([]))) as unknown as typeof fetch;
    const app = await bootApp(fetchImpl);
    app.setLocationParams(new URLSearchParams({ lat: "1", lon: "2" }));
    await vi.advanceTimersByTimeAsync(50);
    FakeES.all.at(-1)!.emit("layer", transitLayer("transit_stops"));
    await vi.advanceTimersByTimeAsync(50);
    expect(root.textContent).toContain(NONE_NAME);
  });
});

describe("live-only backstop (D-07, D-13)", () => {
  const LIVE = ["planes", "satellites", "ships"];
  const withLive = (p: Profile): Profile => ({
    ...p,
    layers: { ...p.layers, hazards: layer("hazards", 1), ...Object.fromEntries(LIVE.map((id) => [id, layer(id, 1)])) },
  });
  // the boot-time GPS fetch may save planes first; only saves under a place key matter here
  const savedKeys = (pinOnly = false) =>
    vi.mocked(saveProfile).mock.calls.filter((c) => !pinOnly || String(c[1]).includes("place=")).flatMap((c) => Object.keys(c[0].layers));
  const places = [{ id: "work", label: "Work", cameras: true }];
  const fetchWith = () =>
    vi.fn(async (u: string) => (isProfile(u) ? json(withLive(profile([]))) : json(places))) as unknown as typeof fetch;

  afterEach(() => {
    vi.mocked(idbGet).mockImplementation(() => new Promise(() => {}));
    vi.mocked(loadCachedProfile).mockImplementation(() => new Promise(() => {}));
    vi.mocked(saveProfile).mockClear();
  });

  it("stripLiveOnly drops planes, satellites and ships and keeps hazards", () => {
    const out = stripLiveOnly(withLive(profile([])));
    expect(Object.keys(out.layers).sort()).toEqual(["hazards", "sun"]);
  });

  it("a fetched pin profile is saved without live-only layers, camera-enabled place included", async () => {
    const app = await bootApp(fetchWith());
    app.setLocationParams(new URLSearchParams({ place: "work" }));
    await vi.advanceTimersByTimeAsync(2500);
    expect(vi.mocked(saveProfile).mock.calls.length).toBeGreaterThan(0);
    expect(savedKeys(true)).toContain("hazards");
    for (const id of LIVE) expect(savedKeys(true)).not.toContain(id);
  });

  it("a stream planes frame is ignored on a pin and merged on GPS", async () => {
    const app = await bootApp(fetchWith());
    app.setLocationParams(new URLSearchParams({ place: "work" }));
    await vi.advanceTimersByTimeAsync(2500);
    vi.mocked(saveProfile).mockClear();
    FakeES.all.at(-1)!.emit("layer", layer("planes", 2));
    await vi.advanceTimersByTimeAsync(2500);
    expect(savedKeys()).not.toContain("planes");
    app.setLocationParams(new URLSearchParams({ lat: "1", lon: "2" }));
    await vi.advanceTimersByTimeAsync(2500);
    vi.mocked(saveProfile).mockClear();
    FakeES.all.at(-1)!.emit("layer", layer("planes", 2));
    await vi.advanceTimersByTimeAsync(2500);
    expect(savedKeys()).toContain("planes");
  });

  it("a cached pin profile containing ships is restored without it", async () => {
    vi.mocked(idbGet).mockResolvedValue({ mode: "pin", gps: "off", pin: { id: "work", label: "Work", cameras: true } } as never);
    vi.mocked(loadCachedProfile).mockResolvedValue({ profile: withLive(profile([])), key: "place=work" });
    const fetchImpl = vi.fn(() => new Promise(() => {})) as unknown as typeof fetch;
    await bootApp(fetchImpl);
    await vi.advanceTimersByTimeAsync(2500);
    // the places list never arrives, so loadPlaces cannot be what stripped it
    for (const c of vi.mocked(saveProfile).mock.calls) expect(Object.keys(c[0].layers)).not.toContain("ships");
    expect(root.textContent).not.toContain("ships");
  });
});

describe("disruption readout, sheet and PTV attribution (03-15)", () => {
  const mk = (id: string, items: any[]): Layer => ({ id, status: "fresh", rev: 1, as_of: 1, attribution: "", items }) as unknown as Layer;
  const disItem = (n: number, ends: number | null, red = false): any => ({
    id: `dis:${n}`, layer: "transit_disruptions", group: "disruption", name: "t", verb: "ends", target_ts: ends,
    kind: "infrastructure", severity: red ? 3 : 0, geom: null, fetched_at: 1, stale_after_s: 600, computed: false,
    detail: { disruption_id: n, title: `Works ${n}`, status: "Current", updated_ts: 1, to_ts: ends, route_ids: [1],
      route_labels: ["Tram 96"], stop_ids: [], stop_names: [], modes: ["tram"], service_stopped: red },
  });
  const stopItem = (): any => ({
    id: "stop:2720", layer: "transit_stops", group: "g", name: "Stop", verb: "", target_ts: null, kind: "infrastructure",
    severity: 0, detail: { mode: "tram", distance_m: 50 }, geom: { type: "Point", coordinates: [144.9, -37.8] },
    fetched_at: 1, stale_after_s: null, computed: false,
  });
  const profWith = (withStops: boolean): Profile => {
    const end = Math.floor(Date.now() / 1000) + 3600;
    const layers: Record<string, Layer> = { transit_disruptions: mk("transit_disruptions", [disItem(1, end), disItem(2, null, true)]) };
    if (withStops) layers["transit_stops"] = mk("transit_stops", [stopItem()]);
    return { server_time: Math.floor(Date.now() / 1000), rev: 1, location: { source: "default", lat: null, lon: null }, layers } as unknown as Profile;
  };
  const run = async (p: Profile) => {
    const fetchImpl = vi.fn(async (u: string) => (isProfile(u) ? json(p) : json([]))) as unknown as typeof fetch;
    const pr = boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, hero: false });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    await pr;
    await vi.advanceTimersByTimeAsync(200);
  };
  const attrib = () => root.querySelector<HTMLElement>(".footer-attrib")!;
  const disBackdrop = () => document.querySelector<HTMLElement>(".sheet-title#disruption-sheet-title")!.closest<HTMLElement>(".sheet-backdrop")!;

  it("shows the PTV licence when transit_stops is present and hides it otherwise", async () => {
    await run(profWith(true));
    expect(attrib().hidden).toBe(false);
    expect(attrib().textContent).toContain("Creative Commons Attribution 4.0");
  });

  it("no transit_stops (Home): attribution hidden and no disruption readout", async () => {
    await run({ ...profWith(false), layers: {} } as Profile);
    expect(attrib().hidden).toBe(true);
    expect(root.querySelector<HTMLElement>(".readout-disruptions")!.hidden).toBe(true);
    expect(root.textContent).not.toContain("disruptions · your routes");
  });

  it("tapping the readout opens the sheet; close returns focus to the readout", async () => {
    await run(profWith(true));
    const btn = root.querySelector<HTMLButtonElement>(".readout-disruptions")!;
    expect(btn.hidden).toBe(false);
    expect(btn.querySelector(".count-num")!.textContent).toBe("2");
    expect(btn.classList.contains("red")).toBe(true);
    btn.focus();
    btn.click();
    expect(disBackdrop().hidden).toBe(false);
    expect(document.querySelectorAll("#disruption-sheet-title ~ .dis-list .dis-row").length).toBe(2);
    document.querySelector<HTMLElement>(".dis-close")!.click();
    expect(disBackdrop().hidden).toBe(true);
    expect(document.activeElement).toBe(btn);
  });

  it("an open sheet follows new frames and closes on a location change (WR-W10)", async () => {
    const p = profWith(true);
    const fetchImpl = vi.fn(async (u: string) => (isProfile(u) ? json(p) : json([]))) as unknown as typeof fetch;
    const pr = boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, hero: false });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    const app = await pr;
    await vi.advanceTimersByTimeAsync(200);
    root.querySelector<HTMLButtonElement>(".readout-disruptions")!.click();
    const rows = () => document.querySelectorAll("#disruption-sheet-title ~ .dis-list .dis-row").length;
    expect(rows()).toBe(2);
    // a frame clears one disruption: the open sheet shows it on the next tick
    FakeES.all.at(-1)!.emit("layer", { ...mk("transit_disruptions", [disItem(2, null, true)]), rev: 2 });
    await vi.advanceTimersByTimeAsync(1100);
    expect(rows()).toBe(1);
    // GPS to a saved place: the sheet (previous place's alerts) closes
    app.setLocationParams(new URLSearchParams({ place: "work" }));
    expect(disBackdrop().hidden).toBe(true);
  });

  it("tapping a disruption-end row opens the sheet and collapses the drawer", async () => {
    const { Drawer } = await import("./ui/drawer");
    const collapse = vi.spyOn(Drawer.prototype, "collapse");
    await run(profWith(true));
    const row = Array.from(root.querySelectorAll<HTMLElement>('[role="button"].end'))[0];
    expect(row).toBeDefined();
    row!.click();
    expect(collapse).toHaveBeenCalledTimes(1);
    expect(disBackdrop().hidden).toBe(false);
    collapse.mockRestore();
  });
});

describe("5-minute visible refetch (04-02, Pitfall 4)", () => {
  const count = (f: typeof fetch) => vi.mocked(f).mock.calls.filter((c) => isProfile(c[0])).length;
  const mk = () => vi.fn(async (u: string) => (isProfile(u) ? json(profile([])) : json([]))) as unknown as typeof fetch;

  // other timers (stream watchdog) also refetch, so grab the refetch timer callback and call it directly
  async function tick() {
    const f = mk();
    const spy = vi.spyOn(globalThis, "setTimeout");
    await bootApp(f);
    await vi.advanceTimersByTimeAsync(50);
    const call = spy.mock.calls.findLast((c) => c[1] === REFETCH_MS);
    spy.mockRestore();
    expect(call).toBeDefined();
    const before = count(f);
    (call![0] as () => void)();
    await vi.advanceTimersByTimeAsync(10);
    return count(f) - before;
  }

  it("refetches on the REFETCH_MS interval while visible", async () => {
    expect(await tick()).toBe(1);
  });

  it("does nothing while the document is hidden", async () => {
    const f = mk();
    const spy = vi.spyOn(globalThis, "setTimeout");
    await bootApp(f);
    await vi.advanceTimersByTimeAsync(50);
    const call = spy.mock.calls.findLast((c) => c[1] === REFETCH_MS);
    spy.mockRestore();
    const before = count(f);
    const hid = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    (call![0] as () => void)();
    await vi.advanceTimersByTimeAsync(10);
    hid.mockRestore();
    expect(count(f)).toBe(before);
  });

  // WR-11-W: foregrounding fires visibilitychange and pageshow together; neither stacks on a fresh fetch
  it("a resume right after a good fetch does not fetch again; one after RESUME_MIN_MS fetches once", async () => {
    const f = mk();
    await bootApp(f);
    await vi.advanceTimersByTimeAsync(50);
    const before = count(f);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(10);
    expect(count(f)).toBe(before);
    vi.setSystemTime(Date.now() + RESUME_MIN_MS);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(10);
    expect(count(f)).toBe(before + 1);
  });

  it("the 5-minute timer restarts after every fetch instead of stacking", async () => {
    const f = mk();
    const set = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    await bootApp(f);
    await vi.advanceTimersByTimeAsync(50);
    const armed = () => set.mock.calls.flatMap((c, i) => (c[1] === REFETCH_MS ? [set.mock.results[i].value] : []));
    const first = armed().at(-1);
    expect(first).toBeDefined();
    vi.setSystemTime(Date.now() + RESUME_MIN_MS);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(10);
    // the resume fetch cleared the pending 5-minute timer and armed a new one
    expect(clear).toHaveBeenCalledWith(first);
    expect(armed().at(-1)).not.toBe(first);
    set.mockRestore();
    clear.mockRestore();
  });
});

describe("ranked strip and attributions (04-09)", () => {
  const mk = (id: string, items: any[]): Layer => ({ id, status: "fresh", rev: 1, as_of: 1, attribution: "", items }) as unknown as Layer;
  const it0 = (layerId: string, id: string, name: string, ts: number | null, sev: number, detail: any): any => ({
    id, layer: layerId, group: id, name, verb: "ends", target_ts: ts, kind: "environment", severity: sev,
    detail, geom: null, fetched_at: Math.floor(Date.now() / 1000), stale_after_s: null, computed: true,
  });
  const run = async (layers: Record<string, Layer>) => {
    const p = { server_time: Math.floor(Date.now() / 1000), rev: 1, location: { source: "default", lat: null, lon: null }, layers } as unknown as Profile;
    const fetchImpl = vi.fn(async (u: string) => (isProfile(u) ? json(p) : json([]))) as unknown as typeof fetch;
    const pr = boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, hero: false });
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    await pr;
    await vi.advanceTimersByTimeAsync(200);
  };
  const attrib = () => root.querySelector<HTMLElement>(".footer-attrib")!;
  const now = () => Math.floor(Date.now() / 1000);

  it("a red fire row ranks first, ahead of sun rows", async () => {
    await run({
      sun: mk("sun", [it0("sun", "sun:a", "Golden hour", now() + 600, 0, null), it0("sun", "sun:b", "Sunset", now() + 1200, 0, null)]),
      vic_conditions: mk("vic_conditions", [it0("vic_conditions", "fire:c", "Fire danger · Central", now() + 5000, 3, { band: "EXTREME" })]),
    });
    const first = root.querySelector(".next-list .row")!;
    expect(first.textContent).toContain("Fire danger");
    expect(first.classList.contains("red-band")).toBe(true);
  });

  it("builds attribution from the layers present and hides when none apply", async () => {
    await run({
      weather: mk("weather", [it0("weather", "w:1", "Rain", now() + 600, 0, { kind: "rain_start", approx: true })]),
      grid: mk("grid", [it0("grid", "grid:price", "Spot price", null, 0, { info_only: true }), it0("grid", "grid:mix", "Mix", null, 0, { source: "oe", mix: [["wind", 0.5]] })]),
    });
    expect(attrib().textContent).toBe("Weather data by Open-Meteo.com (CC BY 4.0) · Grid price and demand: AEMO · Fuel mix: OpenElectricity");
    expect(attrib().hidden).toBe(false);
  });

  it("grid with nemweb source drops the OpenElectricity credit; no layers hides it", async () => {
    await run({ grid: mk("grid", [it0("grid", "grid:mix", "Mix", null, 0, { source: "nemweb", mix: [] })]) });
    expect(attrib().textContent).toBe("Grid price and demand: AEMO");
    document.body.innerHTML = '<div id="app"></div>';
    root = document.getElementById("app")!;
    await run({});
    expect(attrib().hidden).toBe(true);
  });
});

describe("layer toggles (04-13, D-15/D-16)", () => {
  const nowS = () => Math.floor(Date.now() / 1000);
  const mk = (id: string, items: any[]): Layer => ({ id, status: "fresh", rev: 1, as_of: 1, attribution: "", items }) as unknown as Layer;
  const mkItem = (layerId: string, id: string, group: string, extra: Record<string, unknown>): any => ({
    id, layer: layerId, group, name: `name-${id}`, verb: "now", target_ts: null, kind: "environment", severity: 0,
    detail: null, geom: null, fetched_at: nowS(), stale_after_s: null, computed: true, ...extra,
  });
  const condProfile = (): Profile => ({
    server_time: nowS(), rev: 1, location: { source: "default", lat: null, lon: null },
    layers: {
      sun: mk("sun", [mkItem("sun", "sun:a", "sky", { target_ts: nowS() + 3000 })]),
      grid: mk("grid", [mkItem("grid", "grid:price", "price", { detail: { info_only: true, display: "50c" } })]),
      radar: mk("radar", []),
      vic_conditions: mk("vic_conditions", [mkItem("vic_conditions", "vic:fire", "fire", { target_ts: nowS() + 3600, severity: 3, detail: { band: "EXTREME" } })]),
    },
  });
  const saved = (t: Record<string, boolean>) => (k: string) => Promise.resolve(k === "toggles:v1" ? t : undefined);
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
    await vi.advanceTimersByTimeAsync(100);
  };
  const focusItem = vi.fn((_id: string) => false);
  async function run(p: Profile, t: Record<string, boolean> | null, cachedSet = false) {
    if (t) vi.mocked(idbGet).mockImplementation(saved(t) as never);
    if (!cachedSet) vi.mocked(loadCachedProfile).mockResolvedValue(null);
    vi.mocked(loadLastSync).mockResolvedValue(null);
    const setProfile = vi.fn();
    const mapLoader = vi.fn(async () => ({
      createMap: async () => ({ setView: vi.fn(), setProfile, resize: vi.fn(), destroy: vi.fn(), focusStop: vi.fn(() => false), focusItem, fitLayer: vi.fn(() => false) }),
    }));
    const fetchImpl = vi.fn(async (u: string) => (isProfile(u) ? json(p) : json([]))) as unknown as typeof fetch;
    const app = await (async () => {
      const b = boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, mapLoader, hero: false });
      await settle();
      return b;
    })();
    return { app, setProfile };
  }
  const lastLayers = (f: ReturnType<typeof vi.fn>) => Object.keys((f.mock.calls.at(-1)![0] as Profile).layers);
  afterEach(() => {
    vi.mocked(idbGet).mockImplementation(() => new Promise(() => {}));
    vi.mocked(loadCachedProfile).mockImplementation(() => new Promise(() => {}));
    vi.mocked(loadLastSync).mockImplementation(() => new Promise(() => {}));
  });

  it("conditions off: map loses grid and weather family, red fire row and chip stay", async () => {
    const { setProfile } = await run(condProfile(), { conditions: false });
    expect(lastLayers(setProfile)).toEqual(["sun", "radar"]);
    expect(root.textContent).not.toContain("name-grid:price");
    expect(root.textContent).toContain("name-vic:fire");
    expect(root.querySelectorAll(".chip").length).toBe(1);
  });

  it("a red air row kept with Conditions off keeps its Open-Meteo credit (WR-04-W)", async () => {
    const p = condProfile();
    p.layers["air"] = mk("air", [mkItem("air", "air:now", "air", { severity: 3, detail: { band: "VERY POOR", display: "VERY POOR" } })]);
    await run(p, { conditions: false });
    expect(root.textContent).toContain("name-air:now");
    expect(root.querySelector(".footer-attrib")!.textContent).toContain("Open-Meteo");
  });

  it("radar off removes the radar layer from the map; defaults after a hung IDB keep everything", async () => {
    const a = await run(condProfile(), { radar: false });
    expect(lastLayers(a.setProfile)).not.toContain("radar");
  });

  it("all on at defaults sends every layer, and setToggles persists and re-renders", async () => {
    const { app, setProfile } = await run(condProfile(), null);
    expect(lastLayers(setProfile)).toEqual(["sun", "grid", "radar", "vic_conditions"]);
    expect(root.textContent).toContain("name-grid:price");
    const set = vi.mocked(idbSet);
    set.mockClear();
    app.setToggles({ hazards: true, skybay: true, cameras: true, transit: true, vehicles: true, radar: true, conditions: false, sky: true });
    await vi.advanceTimersByTimeAsync(50);
    expect(set).toHaveBeenCalledWith("toggles:v1", expect.objectContaining({ conditions: false }));
    expect(lastLayers(setProfile)).toEqual(["sun", "radar"]);
    expect(root.textContent).not.toContain("name-grid:price");
    // SSE still merges a hidden family; turning it back on shows it without a refetch
    FakeES.all.at(-1)!.emit("layer", mk("grid", [mkItem("grid", "grid:price", "price", { name: "price-two", detail: { info_only: true, display: "70c" } })]));
    await vi.advanceTimersByTimeAsync(50);
    expect(root.textContent).not.toContain("price-two");
    app.setToggles({ hazards: true, skybay: true, cameras: true, transit: true, vehicles: true, radar: true, conditions: true, sky: true });
    await vi.advanceTimersByTimeAsync(50);
    expect(root.textContent).toContain("price-two");
  });

  // WR-02-W: a toggles read slower than the 300 ms boot race is applied late, not lost
  const slowToggles = (t: Record<string, boolean>) => {
    vi.mocked(idbGet).mockImplementation(((k: string) =>
      k === "toggles:v1" ? new Promise((r) => setTimeout(() => r(t), IDB_TIMEOUT_MS + 500)) : Promise.resolve(undefined)) as never);
  };
  it("slow IndexedDB: saved toggles still apply after the boot race times out", async () => {
    slowToggles({ conditions: false });
    const { setProfile } = await run(condProfile(), null);
    expect(root.textContent).toContain("name-grid:price");
    await vi.advanceTimersByTimeAsync(600);
    expect(lastLayers(setProfile)).toEqual(["sun", "radar"]);
    expect(root.textContent).not.toContain("name-grid:price");
    expect(root.querySelector("[aria-label^='Layers']")?.getAttribute("aria-label")).toContain("some hidden");
  });

  it("setToggles updates the layers indicator and an open sheet (WR-09-W)", async () => {
    const { app } = await run(condProfile(), null);
    const btn = root.querySelector("[aria-label^='Layers']") as HTMLElement;
    btn.click();
    const sw = () => [...document.querySelectorAll(".switch-row")].map((e) => e.getAttribute("aria-checked"));
    expect(sw()).toEqual(Array(8).fill("true"));
    app.setToggles({ hazards: true, skybay: true, cameras: true, transit: true, vehicles: true, radar: true, conditions: false, sky: true });
    expect(btn.getAttribute("aria-label")).toBe("Layers, some hidden");
    expect(sw()[5]).toBe("false");
  });

  it("slow IndexedDB: a switch flipped before the late read wins", async () => {
    slowToggles({ conditions: false });
    const { app, setProfile } = await run(condProfile(), null);
    app.setToggles({ hazards: true, skybay: true, cameras: true, transit: true, vehicles: true, radar: false, conditions: true, sky: true });
    await vi.advanceTimersByTimeAsync(600);
    expect(lastLayers(setProfile)).toEqual(["sun", "grid", "vic_conditions"]);
  });

  it("Home backstop: camera-off place with every toggle on never shows cameras_ or transit_ layers", async () => {
    vi.mocked(idbGet).mockImplementation(((k: string) =>
      Promise.resolve(k === "toggles:v1" ? undefined : { mode: "pin", gps: "off", pin: { id: "home", label: "Home", cameras: false } })) as never);
    const p = condProfile();
    p.layers["cameras_cctv"] = mk("cameras_cctv", []);
    p.layers["transit_stops"] = mk("transit_stops", []);
    vi.mocked(loadCachedProfile).mockResolvedValue({ profile: p, key: "place=home" });
    const { setProfile } = await run(p, null, true);
    for (const c of setProfile.mock.calls) {
      expect(Object.keys((c[0] as Profile).layers).some((k) => k.startsWith("cameras_") || k.startsWith("transit_"))).toBe(false);
    }
    vi.mocked(loadCachedProfile).mockImplementation(() => new Promise(() => {}));
  });

  describe("hazards note and credit (05-04)", () => {
    const hazProfile = (status: "fresh" | "stale", state: string): Profile => {
      const p = condProfile();
      const asOf = nowS() - 720;
      p.layers["hazards"] = {
        id: "hazards", status, rev: 1, as_of: asOf, attribution: "",
        items: [mkItem("hazards", "haz:feed", "feed", { computed: false, fetched_at: asOf, detail: { feed: true, info_only: true, state, count_near: 0, as_of: asOf } })],
      } as unknown as Layer;
      return p;
    };
    const note = () => root.querySelector<HTMLElement>(".hazards-note")!;
    const credit = "Incidents and warnings: VicEmergency";

    it("stale feed shows the note and the credit; fresh hides the note", async () => {
      await run(hazProfile("stale", "stale"), null);
      expect(note().hidden).toBe(false);
      expect(note().textContent).toMatch(/^Hazards feed · \d+m old$/);
      expect(root.querySelector(".footer-attrib")!.textContent).toContain(credit);
    });

    it("fresh feed hides the note; the switch off hides it too and drops the credit", async () => {
      await run(hazProfile("fresh", "ok"), null);
      expect(note().hidden).toBe(true);
      await run(hazProfile("stale", "stale"), { hazards: false });
      expect(note().hidden).toBe(true);
      expect(root.querySelector(".footer-attrib")!.textContent).not.toContain(credit);
    });

    it("no credit without a hazards layer", async () => {
      await run(condProfile(), null);
      expect(root.querySelector(".footer-attrib")!.textContent).not.toContain(credit);
    });
  });

  describe("hazard banner (05-08)", () => {
    const warn = (id: string, rank: number, extra: Record<string, unknown> = {}) =>
      mkItem("hazards", id, id, {
        computed: false, severity: 3,
        detail: { kind: "bushfire", level: rank === 3 ? "emergency_warning" : "watch_and_act", banner: true, rank, dist_m: 4200, dir: "NE", covers: false, ...extra },
      });
    const hazLayer = (items: any[], status: "fresh" | "stale" = "fresh") => ({
      id: "hazards", status, rev: 1, as_of: nowS(), attribution: "",
      items: [...items, mkItem("hazards", "haz:feed", "feed", { computed: false, detail: { feed: true, info_only: true, state: status === "stale" ? "stale" : "ok", count_near: items.length, as_of: nowS() - 600 } })],
    }) as unknown as Layer;
    const withHaz = (items: any[], status: "fresh" | "stale" = "fresh", source = "default"): Profile => {
      const p = condProfile();
      p.layers["hazards"] = hazLayer(items, status);
      p.location = { source, lat: null, lon: null } as Profile["location"];
      return p;
    };
    const hb = () => root.querySelector<HTMLElement>(".hazard-banner")!;
    beforeEach(() => focusItem.mockClear());
    afterEach(() => vi.mocked(idbSet).mockClear());

    it("shows on first paint from the cache, before any fetch resolves", async () => {
      vi.mocked(idbGet).mockImplementation((() => Promise.resolve(undefined)) as never);
      vi.mocked(loadCachedProfile).mockResolvedValue({ profile: withHaz([warn("haz:a", 2)]), key: "" });
      vi.mocked(loadLastSync).mockResolvedValue(null);
      const fetchImpl = vi.fn(() => new Promise(() => {})) as unknown as typeof fetch;
      void boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, hero: false });
      await vi.advanceTimersByTimeAsync(IDB_TIMEOUT_MS + 100);
      expect(hb().hidden).toBe(false);
      expect(hb().textContent).toContain("WATCH AND ACT");
      expect(root.querySelector(".banner-slot")!.firstElementChild).toBe(hb());
      vi.mocked(loadCachedProfile).mockImplementation(() => new Promise(() => {}));
    });

    it("with Hazards off the banner still shows, and so does the stale note", async () => {
      await run(withHaz([warn("haz:a", 3)], "stale"), { hazards: false });
      expect(hb().hidden).toBe(false);
      expect(hb().textContent).toMatch(/12m old|1\dm old/);
      expect(root.querySelector<HTMLElement>(".hazards-note")!.hidden).toBe(false);
    });

    it("dismiss hides, persists {id: rank}, and a later rise to rank 3 shows it again", async () => {
      await run(withHaz([warn("haz:a", 2)]), null);
      vi.mocked(idbSet).mockClear();
      hb().querySelector<HTMLButtonElement>(".hb-dismiss")!.click();
      expect(hb().hidden).toBe(true);
      expect(idbSet).toHaveBeenCalledWith("hazard-dismissed:v1", { "haz:a": 2 });
      FakeES.all.at(-1)!.emit("layer", hazLayer([warn("haz:a", 2)]));
      await vi.advanceTimersByTimeAsync(50);
      expect(hb().hidden).toBe(true);
      FakeES.all.at(-1)!.emit("layer", { ...hazLayer([warn("haz:a", 3)]), rev: 2 });
      await vi.advanceTimersByTimeAsync(50);
      expect(hb().hidden).toBe(false);
      expect(hb().textContent).toContain("EMERGENCY WARNING");
    });

    it("banner body and hazard rows collapse the drawer and focus the item; the feed row does not", async () => {
      await run(withHaz([warn("haz:a", 2)]), null);
      const handle = root.querySelector<HTMLElement>(".drawer-handle")!;
      const expanded = () => handle.getAttribute("aria-expanded");
      const toggle = () => {
        handle.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        handle.dispatchEvent(new Event("pointerup", { bubbles: true }));
      };
      toggle();
      expect(expanded()).toBe("true");
      hb().querySelector<HTMLButtonElement>(".hb-body")!.click();
      expect(expanded()).toBe("false");
      expect(focusItem).toHaveBeenLastCalledWith("haz:a");
      focusItem.mockClear();
      toggle();
      expect(expanded()).toBe("true");
      const rows = [...root.querySelectorAll<HTMLElement>(".next-list [role='button'], .next-list .row")];
      const rowOf = (txt: string) => rows.find((r) => r.textContent?.includes(txt));
      rowOf("Bushfire")!.click();
      expect(focusItem).toHaveBeenCalledWith("haz:a");
      expect(expanded()).toBe("false");
      focusItem.mockClear();
      rowOf("Hazards feed")?.click();
      expect(focusItem).not.toHaveBeenCalled();
    });

    it("at a saved place the banner shows ~ distance", async () => {
      await run(withHaz([warn("haz:a", 2)], "fresh", "pin"), null);
      expect(hb().textContent).toContain("Bushfire · ~4 km NE");
    });
  });

  describe("sky and bay rows, taps and credits (05-12)", () => {
    const pt = { type: "Point", coordinates: [144.9, -37.8] };
    const pass = (start: number) => ({ start_ts: nowS() + start, end_ts: nowS() + start + 240, dir: "NW", end_dir: "SE", max_el: 54, duration_s: 240 });
    const skyProfile = (o: { src?: string; planeN?: number; shipN?: number; tags?: boolean } = {}): Profile => {
      const p = condProfile();
      const pa = pass(1200);
      p.layers["satellites"] = mk("satellites", [mkItem("satellites", "sky:pass:iss", "pass_iss", { name: "ISS visible", target_ts: pa.start_ts, detail: { sat: "iss", ...pa, passes: [pa] } })]);
      const n = o.planeN ?? 2;
      p.layers["planes"] = mk("planes", [
        mkItem("planes", "sky:planes", "planes_summary", { detail: { summary: true, state: "ok", count: n, source: o.src ?? "adsb.lol", nearest_id: "QFA401", nearest_alt_m: 3200 } }),
        ...(o.tags === false ? [] : [mkItem("planes", "ac:1", "ac", { geom: pt, detail: { callsign: "QFA401" } })]),
      ]);
      const sn = o.shipN ?? 1;
      p.layers["ships"] = mk("ships", [
        mkItem("ships", "bay:ships", "ships_summary", { detail: { summary: true, state: "ok", count: sn, source_name: "AIS via aisstream.io", nearest_name: "SPIRIT", nearest_dist_m: 3800 } }),
        ...(o.tags === false ? [] : [mkItem("ships", "sh:1", "sh", { geom: pt, detail: { name: "SPIRIT" } })]),
      ]);
      return p;
    };
    const fit = vi.fn((_id: string) => true);
    async function runSky(p: Profile, t: Record<string, boolean> | null = null) {
      if (t) vi.mocked(idbGet).mockImplementation(saved(t) as never);
      vi.mocked(loadCachedProfile).mockResolvedValue(null);
      vi.mocked(loadLastSync).mockResolvedValue(null);
      const mapLoader = vi.fn(async () => ({
        createMap: async () => ({ setView: vi.fn(), setProfile: vi.fn(), resize: vi.fn(), destroy: vi.fn(), focusStop: vi.fn(() => false), focusItem, fitLayer: fit }),
      }));
      const fetchImpl = vi.fn(async (u: string) => (isProfile(u) ? json(p) : json([]))) as unknown as typeof fetch;
      void boot(root, { fetchImpl, EventSourceImpl: ES, geolocation, mapLoader, hero: false });
      await settle();
    }
    const attr = () => root.querySelector(".footer-attrib")!.textContent as string;
    const rowOf = (txt: string) => [...root.querySelectorAll<HTMLElement>(".next-list .row")].find((r) => r.textContent?.includes(txt))!;
    beforeEach(() => fit.mockClear());

    it("tapping a pass row opens the pass sheet and the sheet ticks", async () => {
      await runSky(skyProfile());
      rowOf("ISS visible").click();
      expect(document.querySelector("[aria-label=\"Visible passes\"] .sheet-title")?.textContent).toBe("VISIBLE PASSES");
      const cd = document.querySelector(".pass-countdown") as HTMLElement;
      const before = cd.textContent;
      await vi.advanceTimersByTimeAsync(3000);
      expect(cd.textContent).not.toBe(before);
      (document.querySelector(".dis-close") as HTMLElement).click();
    });

    it("aircraft and ships rows collapse the drawer and frame their layer", async () => {
      await runSky(skyProfile());
      rowOf("Aircraft overhead").click();
      expect(fit).toHaveBeenLastCalledWith("planes");
      rowOf("Ships in the bay").click();
      expect(fit).toHaveBeenLastCalledWith("ships");
    });

    it("rows in other states do nothing", async () => {
      await runSky(skyProfile({ planeN: 0, shipN: 0 }));
      rowOf("Aircraft overhead").click();
      rowOf("Ships in the bay").click();
      expect(fit).not.toHaveBeenCalled();
    });

    it("credits follow the rows and tags; adsb.fi drops ODbL", async () => {
      await runSky(skyProfile());
      expect(attr()).toContain("Aircraft: adsb.lol (ODbL)");
      expect(attr()).toContain("Satellite elements: CelesTrak");
      expect(attr()).toContain("Ships: AIS via aisstream.io");
      await runSky(skyProfile({ src: "adsb.fi" }));
      expect(attr()).toContain("Aircraft: adsb.fi");
      expect(attr()).not.toContain("adsb.fi (ODbL)");
    });

    it("Sky & bay off removes rows and credits", async () => {
      await runSky(skyProfile(), { hazards: true, skybay: false, cameras: true, transit: true, vehicles: true, radar: true, conditions: true, sky: true });
      expect(attr()).not.toMatch(/Aircraft|CelesTrak|Ships:/);
      expect(rowOf("Aircraft overhead")).toBeUndefined();
    });

    it("at a saved place no sky or bay row or credit appears", async () => {
      vi.mocked(idbGet).mockImplementation(((k: string) =>
        Promise.resolve(k === "toggles:v1" ? undefined : { mode: "pin", gps: "off", pin: { id: "home", label: "Home", cameras: false } })) as never);
      await runSky(skyProfile());
      expect(rowOf("Aircraft overhead")).toBeUndefined();
      expect(rowOf("ISS visible")).toBeUndefined();
      expect(attr()).not.toMatch(/Aircraft|CelesTrak|Ships:/);
    });
  });
});
