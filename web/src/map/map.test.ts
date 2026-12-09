import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = { opts: undefined as any, instance: undefined as any, throwOnNew: false, zoom: 17.5 };
  return state;
});

vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));
vi.mock("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url", () => ({ default: "/w.js" }));
vi.mock("maplibre-gl", () => {
  class FakeMap {
    handlers: Record<string, Array<(e: any) => void>> = {};
    canvas = document.createElement("canvas");
    jumpTo = vi.fn();
    easeTo = vi.fn();
    flyTo = vi.fn();
    fitBounds = vi.fn();
    cameraForBounds = vi.fn((..._a: unknown[]): any => ({ center: [144.9, -37.8], zoom: 13 }));
    isStyleLoaded = () => false;
    resize = vi.fn();
    triggerRepaint = vi.fn();
    remove = vi.fn();
    constructor(opts: unknown) {
      if (h.throwOnNew) throw new Error("GPUInitializationError");
      h.opts = opts;
      h.instance = this;
    }
    on(ev: string, fn: (e: any) => void) {
      (this.handlers[ev] ??= []).push(fn);
    }
    emit(ev: string, e: any = {}) {
      for (const f of this.handlers[ev] ?? []) f(e);
      const once = this.onceHandlers[ev] ?? [];
      this.onceHandlers[ev] = [];
      for (const f of once) f(e);
    }
    onceHandlers: Record<string, Array<(e: any) => void>> = {};
    once(ev: string, fn: (e: any) => void) {
      (this.onceHandlers[ev] ??= []).push(fn);
    }
    getCenter() {
      return { lng: 144.9, lat: -37.8 };
    }
    getBearing() {
      return 0;
    }
    getBounds() {
      return { contains: (l: [number, number]) => Math.abs(l[0] - 144.9) < 0.002 && Math.abs(l[1] + 37.8) < 0.002 };
    }
    getCanvas() {
      return this.canvas;
    }
    project(l: [number, number]) {
      return { x: (l[0] - 144.9) * 100000, y: (l[1] + 37.8) * 100000 };
    }
    getZoom() {
      return h.zoom;
    }
    container = document.createElement("div");
    getCanvasContainer() {
      return this.container;
    }
    unproject = vi.fn((p: [number, number]) => ({ lng: 144 + p[0] / 1000, lat: -37 - p[1] / 1000 }));
    queryRenderedFeatures = vi.fn((..._a: unknown[]): any[] => []);
    setFeatureState = vi.fn();
    removeFeatureState = vi.fn();
    // stateful sources/layers so the accuracy ring path after `load` really runs
    sources: Record<string, { spec: unknown; setData: ReturnType<typeof vi.fn> }> = {};
    layers: Record<string, unknown> = {};
    getSource = vi.fn((id: string) => this.sources[id]);
    addSource = vi.fn((id: string, spec: unknown) => {
      this.sources[id] = { spec, setData: vi.fn() };
    });
    getLayer = vi.fn((id: string) => this.layers[id]);
    addLayer = vi.fn((spec: { id: string }) => {
      this.layers[spec.id] = spec;
    });
    removeLayer = vi.fn((id: string) => {
      delete this.layers[id];
    });
    setPaintProperty = vi.fn();
    setLayoutProperty = vi.fn();
    off = vi.fn();
  }
  class FakeMarker {
    static all: FakeMarker[] = [];
    el: HTMLElement;
    opts: any;
    added = false;
    lngLat: unknown;
    constructor(opts: any) {
      this.opts = opts;
      this.el = opts.element;
      FakeMarker.all.push(this);
    }
    setLngLat(l: unknown) { this.lngLat = l; return this; }
    addTo() { this.added = true; document.body.appendChild(this.el); return this; }
    remove() { this.added = false; this.el.remove(); return this; }
  }
  return { Map: FakeMap, Marker: FakeMarker, setWorkerUrl: setWorkerUrlMock };
});
const setWorkerUrlMock = vi.hoisted(() => vi.fn());

import * as ml from "maplibre-gl";
import { createMap } from "./map";
import { setOffset } from "../clock";
import { TagLayer } from "./tags";
import type { MapDeps } from "./types";
import { DisruptionSheet } from "../ui/disruption-sheet";
import { LocationSheet } from "../ui/location-sheet";

function mkDeps(over: Partial<MapDeps> = {}): MapDeps {
  return {
    host: document.createElement("div"),
    controls: document.createElement("div"),
    origin: "https://x.ts.net",
    reducedMotion: false,
    onLongPress: vi.fn(),
    onUseGps: vi.fn(),
    onMapTap: vi.fn(),
    ...over,
  };
}

const markers = () => (ml as any).Marker.all as any[];
const figureM = () => markers().find((m) => m.el.classList.contains("marker-figure-wrap"));
const pinM = () => markers().find((m) => m.el.classList.contains("marker-pin"));

const okMeta = (build: string) =>
  vi.fn(async () => new Response(JSON.stringify({ status: "ok", build }), { status: 200 }));

beforeEach(() => {
  h.throwOnNew = false;
  h.zoom = 17.5;
  h.opts = undefined;
  markers().length = 0;
  document.body.replaceChildren();
  localStorage.clear();
  vi.stubGlobal("fetch", okMeta("77"));
});

describe("createMap", () => {
  it("sets the worker url once and constructs with the resilience options", async () => {
    await createMap(mkDeps());
    await createMap(mkDeps());
    expect(setWorkerUrlMock).toHaveBeenCalledTimes(1);
    expect(setWorkerUrlMock).toHaveBeenCalledWith("/w.js");
    expect(h.opts).toMatchObject({
      maxPitch: 70, minZoom: 11, maxZoom: 19.5, renderWorldCopies: false, fadeDuration: 0,
      maxTileCacheSize: 100, cooperativeGestures: false, attributionControl: { compact: true },
    });
    expect(h.opts.pixelRatio).toBeLessThanOrEqual(2);
    expect(h.opts.style.sources.protomaps.tiles[0]).toBe("https://x.ts.net/tiles/{z}/{x}/{y}.mvt?v=77");
    expect(localStorage.getItem("tiles:meta")).toContain("77");
  });

  it("falls back to the stored meta, then to build 0", async () => {
    localStorage.setItem("tiles:meta", JSON.stringify({ build: "55" }));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await createMap(mkDeps());
    expect(h.opts.style.sources.protomaps.tiles[0]).toContain("v=55");
    localStorage.clear();
    await createMap(mkDeps());
    expect(h.opts.style.sources.protomaps.tiles[0]).toContain("v=0");
  });

  it("races the meta fetch against 2 s", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const p = createMap(mkDeps());
    await vi.advanceTimersByTimeAsync(2100);
    await p;
    vi.useRealTimers();
    expect(h.opts.style.sources.protomaps.tiles[0]).toContain("v=0");
  });

  it("returns null and marks no-webgl when the constructor throws", async () => {
    h.throwOnNew = true;
    const deps = mkDeps();
    expect(await createMap(deps)).toBeNull();
    expect(deps.host.classList.contains("no-webgl")).toBe(true);
  });

  it("swallows error events", async () => {
    const spy = vi.spyOn(console, "error");
    await createMap(mkDeps());
    expect(() => h.instance.emit("error", { error: new Error("x"), tile: {} })).not.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  it("first gps view jumps, later ones ease; reduced motion always jumps", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "gps", lat: -37.8, lon: 144.9, accuracy: 10 });
    expect(h.instance.jumpTo).toHaveBeenCalledWith(
      expect.objectContaining({ zoom: 17, pitch: 60, bearing: 0, center: [144.9, -37.8], padding: expect.objectContaining({ bottom: expect.any(Number) }) }),
    );
    handle.setView({ kind: "gps", lat: -37.81, lon: 144.91, accuracy: 10 });
    expect(h.instance.easeTo).toHaveBeenCalledWith(expect.objectContaining({ duration: 400 }));
    const h2 = (await createMap(mkDeps({ reducedMotion: true })))!;
    h2.setView({ kind: "gps", lat: 1, lon: 2, accuracy: 1 });
    h2.setView({ kind: "gps", lat: 1.1, lon: 2, accuracy: 1 });
    expect(h.instance.easeTo).not.toHaveBeenCalled();
    expect(h.instance.jumpTo).toHaveBeenCalledTimes(2);
  });

  it("queues the accuracy ring until load, then applies it", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "gps", lat: -37.8, lon: 144.9, accuracy: 50 });
    expect(h.instance.addSource).not.toHaveBeenCalled();
    h.instance.emit("load");
    expect(h.instance.addSource).toHaveBeenCalledWith("me-acc", expect.anything());
    expect(h.instance.layers["me-acc-ring"]).toBeDefined();
  });

  it("applies ring updates after load even while tiles are loading (isStyleLoaded false)", async () => {
    const handle = (await createMap(mkDeps()))!;
    h.instance.emit("load");
    handle.setView({ kind: "gps", lat: -37.8, lon: 144.9, accuracy: 50 });
    // tiles in flight: isStyleLoaded() stays false in the fake, as it would on a real device
    expect(h.instance.isStyleLoaded()).toBe(false);
    handle.setView({ kind: "gps", lat: -37.81, lon: 144.91, accuracy: 40 });
    const setData = h.instance.sources["me-acc"].setData;
    expect(setData).toHaveBeenLastCalledWith(
      expect.objectContaining({
        features: [expect.objectContaining({ geometry: { type: "Point", coordinates: [144.91, -37.81] } })],
      }),
    );
    // leaving gps removes the ring layer straight away
    handle.setView({ kind: "search", lat: -37.7, lon: 144.8, label: "X" });
    expect(h.instance.layers["me-acc-ring"]).toBeUndefined();
  });

  it("none on first call centres on the CBD", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "none" });
    expect(h.instance.jumpTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [144.9631, -37.8136], zoom: 14, pitch: 0 }),
    );
  });

  it("shows the offline hint only when tiles failed and none loaded", async () => {
    const deps = mkDeps();
    await createMap(deps);
    const hint = deps.host.querySelector<HTMLElement>(".map-offline-hint")!;
    expect(hint.textContent).toBe("Map tiles unavailable offline");
    expect(hint.hidden).toBe(true);
    h.instance.emit("movestart");
    h.instance.emit("error", { tile: {} });
    h.instance.emit("idle");
    expect(hint.hidden).toBe(false);
    h.instance.emit("sourcedata", { tile: {} });
    expect(hint.hidden).toBe(true);
  });

  it("taps off DOM tags collapse the drawer; taps on tags do not", async () => {
    const deps = mkDeps();
    await createMap(deps);
    const tag = document.createElement("div");
    tag.className = "map-tag";
    h.instance.emit("click", { originalEvent: { target: tag } });
    expect(deps.onMapTap).not.toHaveBeenCalled();
    h.instance.emit("click", { originalEvent: { target: document.createElement("canvas") } });
    expect(deps.onMapTap).toHaveBeenCalledTimes(1);
  });

  it("gps shows the figure and no pin; search shows the pin and no figure", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "gps", lat: -37.8, lon: 144.9, accuracy: 20 });
    expect(figureM().added).toBe(true);
    expect(pinM().added).toBe(false);
    handle.setView({ kind: "search", lat: -37.7, lon: 144.8, label: "X" });
    expect(figureM().added).toBe(false);
    expect(pinM().added).toBe(true);
    expect(pinM().lngLat).toEqual([144.8, -37.7]);
    expect(pinM().opts.anchor).toBe("bottom");
  });

  it("pin view shows no marker and jumps to area zoom, pitch 0", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "A", placeId: "a" });
    expect(figureM().added).toBe(false);
    expect(pinM().added).toBe(false);
    expect(h.instance.jumpTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [144.9, -37.8], zoom: 12, pitch: 0 }),
    );
  });

  it("user gesture reveals recenter; click flies back to FOLLOW framing", async () => {
    const deps = mkDeps();
    const handle = (await createMap(deps))!;
    const btn = deps.controls.querySelector<HTMLButtonElement>("button.recenter")!;
    expect(btn.getAttribute("aria-label")).toBe("Recenter on me");
    expect(btn.querySelector("use")!.getAttribute("href")).toBe("/icons.svg#recenter");
    expect(btn.classList.contains("is-hidden")).toBe(true);
    handle.setView({ kind: "gps", lat: -37.8, lon: 144.9, accuracy: 20 });
    h.instance.emit("dragstart", {});
    expect(btn.classList.contains("is-hidden")).toBe(true);
    h.instance.emit("dragstart", { originalEvent: {} });
    expect(btn.classList.contains("is-hidden")).toBe(false);
    h.instance.easeTo.mockClear();
    handle.setView({ kind: "gps", lat: -37.81, lon: 144.9, accuracy: 20 });
    expect(h.instance.easeTo).not.toHaveBeenCalled();
    btn.click();
    expect(h.instance.flyTo).toHaveBeenCalledWith(
      expect.objectContaining({ zoom: 17, pitch: 60, bearing: 0, duration: 600 }),
    );
    expect(btn.classList.contains("is-hidden")).toBe(true);
  });

  it("recenter jumps under reduced motion", async () => {
    const deps = mkDeps({ reducedMotion: true });
    const handle = (await createMap(deps))!;
    handle.setView({ kind: "gps", lat: -37.8, lon: 144.9, accuracy: 20 });
    h.instance.jumpTo.mockClear();
    deps.controls.querySelector<HTMLButtonElement>("button.recenter")!.click();
    expect(h.instance.flyTo).not.toHaveBeenCalled();
    expect(h.instance.jumpTo).toHaveBeenCalledWith(expect.objectContaining({ zoom: 17, pitch: 60, bearing: 0 }));
  });
});

function camItem(id: string, lon: number, lat: number, extra: Record<string, unknown> = {}, group = "cctv"): any {
  return {
    id, layer: "cameras_cctv", group, name: group === "cctv" ? "Camera" : "Speed camera", verb: "", target_ts: null,
    kind: "static", severity: 0, detail: { distance_m: 1, ...extra }, geom: { type: "Point", coordinates: [lon, lat] },
    fetched_at: 0, stale_after_s: null, computed: true,
  };
}
function profileWith(items: any[], roadItems: any[] = []): any {
  const layer = (id: string, its: any[]) => ({ id, status: "fresh", rev: 1, as_of: 0, attribution: "", items: its });
  const layers: Record<string, any> = {};
  if (items.length) layers.cameras_cctv = layer("cameras_cctv", items);
  if (roadItems.length) layers.cameras_road = layer("cameras_road", roadItems);
  return { server_time: 0, rev: 1, location: { source: "gps", lat: null, lon: null }, layers };
}
const tagEls = () => markers().filter((m) => m.el.classList.contains("map-tag"));

describe("camera tags", () => {
  const ORIGIN = { kind: "gps" as const, lat: -37.8, lon: 144.9, accuracy: 10 };
  // made-up points: ~20 m, ~150 m and ~330 m north of the made-up origin
  const items = () => [
    camItem("a", 144.9, -37.79982),
    camItem("b", 144.9, -37.79865, { operator: "Test Council" }),
    camItem("c", 144.9, -37.797, {}),
  ];

  it("creates accessible button markers for positioned items only", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    const summary = camItem("s", 0, 0, { summary: true });
    summary.geom = null;
    handle.setProfile(profileWith([...items(), summary]));
    const tags = tagEls();
    expect(tags).toHaveLength(3);
    for (const t of tags) {
      expect(t.el.getAttribute("role")).toBe("button");
      expect(t.el.getAttribute("tabindex")).toBe("0");
      expect(t.el.getAttribute("aria-label")).toMatch(/^CCTV camera, \d+ metres away$/);
      expect(t.opts.anchor).toBe("center");
    }
    expect(tags.find((t) => t.el.getAttribute("aria-label")!.includes("20 metres"))).toBeDefined();
  });

  it("marks tags within 30 m as near and the rest as blue", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(profileWith(items()));
    const near = tagEls().filter((t) => t.el.classList.contains("near"));
    expect(near).toHaveLength(1);
  });

  it("removes every camera marker when the profile has no camera layers", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(profileWith(items()));
    expect(document.querySelectorAll(".map-tag")).toHaveLength(3);
    handle.setProfile(profileWith([]));
    expect(document.querySelectorAll(".map-tag")).toHaveLength(0);
  });

  it("pin view ranks tags by the server distance_m", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "A", placeId: "a" });
    handle.setProfile(
      profileWith([
        camItem("a", 144.9, -37.79982, { distance_m: 10 }),
        camItem("b", 144.9, -37.79865, { distance_m: 100 }),
        camItem("c", 144.9, -37.797, { distance_m: 400 }),
      ]),
    );
    const tags = tagEls();
    expect(tags).toHaveLength(3);
    expect(tags.filter((t) => t.el.classList.contains("near"))).toHaveLength(1);
    expect(tags.find((t) => t.el.getAttribute("aria-label")!.includes("10 metres"))!.el.classList.contains("near")).toBe(true);
  });

  it("pin view skips items without a finite distance_m", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "A", placeId: "a" });
    const bad = camItem("x", 144.9, -37.79982);
    delete bad.detail.distance_m;
    handle.setProfile(profileWith([bad, camItem("y", 144.9, -37.79865, { distance_m: 100 })]));
    expect(tagEls()).toHaveLength(1);
  });

  it("shows no tags with no view", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "none" });
    handle.setProfile(profileWith(items()));
    expect(document.querySelectorAll(".map-tag")).toHaveLength(0);
  });

  it("pin view frames the CCTV items once, not again on the next profile", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "A", placeId: "a" });
    const p = profileWith([
      camItem("a", 144.901, -37.799, { distance_m: 10 }),
      camItem("b", 144.903, -37.797, { distance_m: 100 }),
    ]);
    handle.setProfile(p);
    expect(h.instance.fitBounds).toHaveBeenCalledTimes(1);
    expect(h.instance.fitBounds).toHaveBeenCalledWith(
      [[144.901, -37.799], [144.903, -37.797]],
      expect.objectContaining({ padding: 48, maxZoom: 17, pitch: 60 }),
    );
    handle.setProfile(p);
    expect(h.instance.fitBounds).toHaveBeenCalledTimes(1);
  });

  it("switching to another place in the same cell re-frames its cameras", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "A", placeId: "a" });
    handle.setProfile(profileWith([camItem("a", 144.901, -37.799, { distance_m: 10 })]));
    expect(h.instance.fitBounds).toHaveBeenCalledTimes(1);
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "B", placeId: "b" });
    handle.setProfile(profileWith([camItem("b", 144.95, -37.81, { distance_m: 20 })]));
    expect(h.instance.fitBounds).toHaveBeenCalledTimes(2);
  });

  it("pin view with no CCTV frames the road cameras instead", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "A", placeId: "a" });
    handle.setProfile(
      profileWith([], [
        camItem("r1", 144.91, -37.79, { distance_m: 600 }, "speed"),
        camItem("r2", 144.92, -37.78, { distance_m: 900 }, "redlight"),
      ]),
    );
    expect(h.instance.fitBounds).toHaveBeenCalledTimes(1);
    expect(h.instance.fitBounds).toHaveBeenCalledWith(
      [[144.91, -37.79], [144.92, -37.78]],
      expect.objectContaining({ padding: 48, maxZoom: 17, pitch: 60 }),
    );
  });

  it("pin view without any camera positions keeps the area framing", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "A", placeId: "a" });
    handle.setProfile(profileWith([]));
    expect(h.instance.fitBounds).not.toHaveBeenCalled();
  });

  it("a click opens the card; a canvas click closes it; Enter also opens", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(profileWith(items(), [camItem("r", 144.9, -37.795, { road: "Test Rd", suburb: "Testville" }, "speed")]));
    const el = tagEls()[0].el;
    el.click();
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:not(.is-hidden)');
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain("Mapped, not exhaustive.");
    expect(el.classList.contains("selected")).toBe(true);
    h.instance.emit("click", { originalEvent: { target: document.createElement("canvas") } });
    expect(dialog()).toBeNull();
    expect(el.classList.contains("selected")).toBe(false);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(dialog()).not.toBeNull();
    const road = tagEls().find((t) => t.el.getAttribute("aria-label")!.startsWith("Speed camera"))!;
    road.el.click();
    expect(dialog()!.textContent).toContain("Static info only.");
    expect(dialog()!.textContent).toContain("Source: OpenStreetMap");
  });

  it("a camera-less profile update does not close a card the tags do not own", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(profileWith([]));
    figureM().el.click();
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:not(.is-hidden)');
    expect(dialog()!.textContent).toContain("YOU");
    handle.setProfile(profileWith([]));
    expect(dialog()).not.toBeNull();
  });

  it("a frame for another layer leaves an open tag card alone", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    const p = profileWith(items());
    handle.setProfile(p);
    tagEls()[0].el.click();
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:not(.is-hidden)');
    expect(dialog()).not.toBeNull();
    const other = { id: "uv_now", status: "fresh", rev: 1, as_of: 0, attribution: "", items: [] };
    handle.setProfile({ ...p, layers: { ...p.layers, uv_now: other } });
    expect(dialog()).not.toBeNull();
  });

  it("re-ranks on moveend debounced 100 ms, not on move", async () => {
    vi.useFakeTimers();
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(profileWith(items()));
    const spy = vi.spyOn(h.instance, "project");
    h.instance.emit("move");
    h.instance.emit("moveend");
    h.instance.emit("moveend");
    expect(spy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(99);
    expect(spy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(spy).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});

describe("long-press, pin and building interactions", () => {
  const touch = (target: Element, type: string, pts: Array<[number, number]>) => {
    const ev = new Event(type, { bubbles: true });
    (ev as any).touches = pts.map(([clientX, clientY]) => ({ clientX, clientY }));
    target.dispatchEvent(ev);
  };
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:not(.is-hidden)');

  it("drops a pin after 500 ms still, via unproject", async () => {
    vi.useFakeTimers();
    const deps = mkDeps();
    await createMap(deps);
    const c = h.instance.container as HTMLElement;
    touch(c, "touchstart", [[100, 200]]);
    expect(deps.host.querySelector<HTMLElement>(".longpress-ring")!.hidden).toBe(false);
    vi.advanceTimersByTime(500);
    expect(h.instance.unproject).toHaveBeenCalledWith([100, 200]);
    expect(deps.onLongPress).toHaveBeenCalledWith({ lat: -37.2, lon: 144.1 });
    vi.useRealTimers();
  });

  it("ignores a non-finite unproject result", async () => {
    vi.useFakeTimers();
    const deps = mkDeps();
    await createMap(deps);
    h.instance.unproject.mockReturnValue({ lng: NaN, lat: NaN });
    touch(h.instance.container, "touchstart", [[1, 2]]);
    vi.advanceTimersByTime(500);
    expect(deps.onLongPress).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("cancels on movement and on a map gesture; never starts on UI", async () => {
    vi.useFakeTimers();
    const deps = mkDeps();
    await createMap(deps);
    const c = h.instance.container as HTMLElement;
    touch(c, "touchstart", [[0, 0]]);
    touch(c, "touchmove", [[20, 0]]);
    vi.advanceTimersByTime(600);
    touch(c, "touchstart", [[0, 0]]);
    h.instance.emit("dragstart", { originalEvent: {} });
    vi.advanceTimersByTime(600);
    for (const cls of ["tag", "card", "hud", "drawer"]) {
      const el = document.createElement("div");
      el.className = cls;
      c.appendChild(el);
      touch(el, "touchstart", [[0, 0]]);
    }
    vi.advanceTimersByTime(600);
    expect(deps.onLongPress).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("dropped pin card has Use GPS", async () => {
    const deps = mkDeps();
    const handle = (await createMap(deps))!;
    handle.setView({ kind: "search", lat: -37.7, lon: 144.8, label: "Dropped pin" });
    pinM().el.click();
    expect(dialog()!.textContent).toContain("YOUR PIN");
    expect(dialog()!.textContent).toContain("Dropped pin");
    expect(dialog()!.textContent).toContain("Set from the map");
    const btn = Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Use GPS")!;
    btn.click();
    expect(deps.onUseGps).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it("figure card shows GPS accuracy", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "gps", lat: -37.8, lon: 144.9, accuracy: 12.2 });
    figureM().el.click();
    expect(dialog()!.textContent).toContain("YOU");
    expect(dialog()!.textContent).toContain("GPS · accuracy 12 m");
  });

  it("building tap selects and opens the card; elsewhere clears", async () => {
    await createMap(mkDeps());
    h.instance.queryRenderedFeatures.mockReturnValue([{ id: 5, properties: { height: 24.4 } }]);
    const target = document.createElement("canvas");
    h.instance.emit("click", { originalEvent: { target }, point: { x: 30, y: 40 } });
    expect(h.instance.queryRenderedFeatures).toHaveBeenCalledWith([30, 40], { layers: ["buildings-3d"] });
    expect(h.instance.setFeatureState).toHaveBeenCalledWith(
      { source: "protomaps", sourceLayer: "buildings", id: 5 }, { selected: true });
    expect(dialog()!.textContent).toContain("BUILDING");
    expect(dialog()!.textContent).toContain("Height: 24 m");
    h.instance.queryRenderedFeatures.mockReturnValue([]);
    h.instance.emit("click", { originalEvent: { target }, point: { x: 1, y: 1 } });
    expect(h.instance.removeFeatureState).toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it("ignores building taps below zoom 15", async () => {
    await createMap(mkDeps());
    h.zoom = 14;
    h.instance.queryRenderedFeatures.mockReturnValue([{ id: 5, properties: {} }]);
    h.instance.emit("click", { originalEvent: { target: document.createElement("canvas") }, point: { x: 1, y: 1 } });
    expect(h.instance.queryRenderedFeatures).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });
});

function stopItem(id: string, lon: number, lat: number, dist: number, extra: Record<string, unknown> = {}): any {
  return {
    id: `stop:${id}`, layer: "transit_stops", group: "tram", name: `Stop ${id}`, verb: "", target_ts: null,
    kind: "static", severity: 0, detail: { distance_m: dist, mode: "tram", ...extra },
    geom: { type: "Point", coordinates: [lon, lat] }, fetched_at: 0, stale_after_s: null, computed: true,
  };
}
const mkLayer = (id: string, its: any[]): any => ({ id, status: "fresh", rev: 1, as_of: 0, attribution: "", items: its });
const stopProfile = (stops: any[], cams: any[] = [], extra: Record<string, any> = {}): any => ({
  server_time: 0, rev: 1, location: { source: "gps", lat: null, lon: null },
  layers: {
    ...(cams.length ? { cameras_cctv: mkLayer("cameras_cctv", cams) } : {}),
    transit_stops: mkLayer("transit_stops", stops),
    ...extra,
  },
});

describe("transit stops and edge pointers", () => {
  const ORIGIN = { kind: "gps" as const, lat: -37.8, lon: 144.9, accuracy: 10 };
  const pointerBtns = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button.edge-pointer:not(.leave)"));
  function chrome() {
    const readouts = document.createElement("div");
    readouts.className = "readouts";
    readouts.getBoundingClientRect = () => ({ top: 0, bottom: 60, left: 0, right: 400, width: 400, height: 60, x: 0, y: 0, toJSON() {} });
    const drawer = document.createElement("div");
    drawer.className = "drawer";
    drawer.getBoundingClientRect = () => ({ top: 700, bottom: 844, left: 0, right: 400, width: 400, height: 144, x: 0, y: 700, toJSON() {} });
    document.body.append(readouts, drawer);
  }
  // the fake project() maps this point to (150, 150): inside the clamp rectangle
  const near = () => stopItem("near", 144.9015, -37.7985, 20);
  const far = () => stopItem("far", 144.91, -37.8, 900);

  it("builds stop tags from transit_stops and only re-reconciles when a tag layer reference changes", async () => {
    const upd = vi.spyOn(TagLayer.prototype, "update");
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    upd.mockClear();
    const p = stopProfile([near()], [camItem("a", 144.9, -37.79982)]);
    handle.setProfile(p);
    expect(upd).toHaveBeenCalledTimes(1);
    expect(upd.mock.calls[0][0].map((i: any) => i.layer).sort()).toEqual(["cameras_cctv", "transit_stops"]);
    expect(tagEls().some((t) => t.el.classList.contains("stop"))).toBe(true);
    handle.setProfile({ ...p, layers: { ...p.layers } });
    expect(upd).toHaveBeenCalledTimes(1);
    handle.setProfile({ ...p, layers: { ...p.layers, transit_stops: mkLayer("transit_stops", [near()]) } });
    expect(upd).toHaveBeenCalledTimes(2);
    upd.mockRestore();
  });

  it("passes transit_vehicles items to tags.update, re-reconciles on a new vehicles layer, and keeps pointers stops-only", async () => {
    chrome();
    const upd = vi.spyOn(TagLayer.prototype, "update");
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    upd.mockClear();
    const v: any = {
      id: "veh:x", layer: "transit_vehicles", group: "tram", name: "Tram 96 to X", verb: "arrives", target_ts: 1,
      kind: "transit_vehicle", severity: 0, detail: { route_number: "96", mode: "tram" },
      geom: { type: "Point", coordinates: [144.9015, -37.7985] }, fetched_at: 0, stale_after_s: null, computed: true,
    };
    const p = stopProfile([near(), far()], [], { transit_vehicles: mkLayer("transit_vehicles", [v]) });
    handle.setProfile(p);
    expect(upd).toHaveBeenCalledTimes(1);
    expect(upd.mock.calls[0][0].map((i: any) => i.layer).sort()).toEqual(["transit_stops", "transit_stops", "transit_vehicles"]);
    handle.setProfile({ ...p, layers: { ...p.layers, transit_vehicles: mkLayer("transit_vehicles", [v]) } });
    expect(upd).toHaveBeenCalledTimes(2);
    expect(pointerBtns()).toHaveLength(1);
    upd.mockRestore();
  });

  it("hands reducedMotion to the TagLayer", async () => {
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const handle = (await createMap(mkDeps({ reducedMotion: true })))!;
    handle.setView(ORIGIN);
    const mk = (lon: number): any => ({
      id: "veh:r", layer: "transit_vehicles", group: "tram", name: "Tram 1 to X", verb: "arrives", target_ts: 1,
      kind: "transit_vehicle", severity: 0, detail: { route_number: "1", mode: "tram" },
      geom: { type: "Point", coordinates: [lon, -37.7985] }, fetched_at: 0, stale_after_s: null, computed: true,
    });
    handle.setProfile(stopProfile([near()], [], { transit_vehicles: mkLayer("transit_vehicles", [mk(144.9015)]) }));
    raf.mockClear();
    handle.setProfile(stopProfile([near()], [], { transit_vehicles: mkLayer("transit_vehicles", [mk(144.9017)]) }));
    expect(raf).not.toHaveBeenCalled();
    raf.mockRestore();
  });

  it("gives the pointers only stop items with the tag origin", async () => {
    chrome();
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(stopProfile([near(), far()], [camItem("c", 144.95, -37.8)]));
    const b = pointerBtns();
    expect(b).toHaveLength(1);
    expect(b[0].getAttribute("aria-label")).toMatch(/^Show Stop far, /);
    expect(b[0].querySelector(".ptr-dist")!.textContent).toMatch(/^ · \d/);
  });

  it("passes the transit card context when departures, disruptions or stops change", async () => {
    const spy = vi.spyOn(TagLayer.prototype, "setCardContext");
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    spy.mockClear();
    const dep = mkLayer("transit_departures", []);
    const dis = mkLayer("transit_disruptions", []);
    const summary = stopItem("s", 0, 0, 0, { summary: true, ptv: "no_key" });
    summary.geom = null;
    const p = stopProfile([near(), summary], [], { transit_departures: dep, transit_disruptions: dis });
    handle.setProfile(p);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith({ departures: dep, disruptions: dis, ptvState: "no_key" });
    handle.setProfile({ ...p, layers: { ...p.layers } });
    expect(spy).toHaveBeenCalledTimes(1);
    handle.setProfile({ ...p, layers: { ...p.layers, transit_disruptions: mkLayer("transit_disruptions", []) } });
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it("a pointer tap turns follow off and opens the stop card after arrival", async () => {
    chrome();
    const open = vi.spyOn(TagLayer.prototype, "openById");
    const deps = mkDeps();
    const handle = (await createMap(deps))!;
    handle.setView(ORIGIN);
    handle.setProfile(stopProfile([near(), far()]));
    const recenter = deps.controls.querySelector<HTMLButtonElement>("button.recenter")!;
    expect(recenter.classList.contains("is-hidden")).toBe(true);
    pointerBtns()[0].click();
    expect(recenter.classList.contains("is-hidden")).toBe(false);
    expect(h.instance.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [144.91, -37.8], duration: 600 }));
    expect(open).not.toHaveBeenCalledWith("stop:far");
    h.instance.emit("moveend");
    expect(open).toHaveBeenCalledWith("stop:far");
    open.mockRestore();
  });

  it("no transit_stops layer (Home) clears the pointers and leaves camera tags only", async () => {
    chrome();
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(stopProfile([far()]));
    expect(pointerBtns()).toHaveLength(1);
    handle.setProfile(profileWith([camItem("a", 144.9, -37.79982)]));
    expect(pointerBtns()).toHaveLength(0);
    expect(document.querySelectorAll(".map-tag")).toHaveLength(1);
    expect(document.querySelectorAll(".map-tag.stop")).toHaveLength(0);
  });

  it("hides pointers while a real sheet is open and when the view has no origin (CR-W1)", async () => {
    chrome();
    // the real sheets: each keeps its .sheet-backdrop in the DOM for the whole session (hidden)
    const loc = new LocationSheet(document.body, { onGps: vi.fn(), onPlace: vi.fn(), onSearch: vi.fn() });
    const dis = new DisruptionSheet(document.body, { reducedMotion: false });
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(stopProfile([far()]));
    expect(document.querySelectorAll(".sheet-backdrop")).toHaveLength(2);
    expect(pointerBtns()).toHaveLength(1);
    // opening a sheet hides the pointers without any map move
    loc.open();
    await Promise.resolve();
    expect(pointerBtns()).toHaveLength(0);
    loc.close();
    await Promise.resolve();
    expect(pointerBtns()).toHaveLength(1);
    dis.open(undefined);
    await Promise.resolve();
    expect(pointerBtns()).toHaveLength(0);
    dis.close();
    await Promise.resolve();
    expect(pointerBtns()).toHaveLength(1);
    handle.setView({ kind: "none" });
    expect(pointerBtns()).toHaveLength(0);
  });

  it("focusStop eases to the stop, turns follow off and opens its card on moveend", async () => {
    chrome();
    const open = vi.spyOn(TagLayer.prototype, "openById");
    const deps = mkDeps();
    const handle = (await createMap(deps))!;
    handle.setView(ORIGIN);
    handle.setProfile(stopProfile([near(), stopItem("2720", 144.91, -37.8, 900)]));
    const recenter = deps.controls.querySelector<HTMLButtonElement>("button.recenter")!;
    expect(handle.focusStop(2720)).toBe(true);
    expect(h.instance.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [144.91, -37.8], duration: 600 }));
    expect(recenter.classList.contains("is-hidden")).toBe(false);
    expect(open).not.toHaveBeenCalledWith("stop:2720");
    h.instance.emit("moveend");
    expect(open).toHaveBeenCalledWith("stop:2720");
    open.mockRestore();
  });

  it("focusStop jumps under reduced motion and still opens the card", async () => {
    chrome();
    const open = vi.spyOn(TagLayer.prototype, "openById");
    const handle = (await createMap(mkDeps({ reducedMotion: true })))!;
    handle.setView(ORIGIN);
    handle.setProfile(stopProfile([stopItem("2720", 144.91, -37.8, 900)]));
    h.instance.easeTo.mockClear();
    expect(handle.focusStop(2720)).toBe(true);
    expect(h.instance.easeTo).not.toHaveBeenCalled();
    expect(h.instance.jumpTo).toHaveBeenCalledWith(expect.objectContaining({ center: [144.91, -37.8] }));
    h.instance.emit("moveend");
    expect(open).toHaveBeenCalledWith("stop:2720");
    open.mockRestore();
  });

  it("focusStop for an absent stop, or with no transit layer (Home), returns false and moves nothing", async () => {
    chrome();
    const handle = (await createMap(mkDeps()))!;
    expect(handle.focusStop(1)).toBe(false);
    handle.setView(ORIGIN);
    handle.setProfile(stopProfile([near()]));
    h.instance.easeTo.mockClear();
    expect(handle.focusStop(9999)).toBe(false);
    handle.setProfile(profileWith([camItem("a", 144.9, -37.79982)]));
    expect(handle.focusStop(2720)).toBe(false);
    expect(h.instance.easeTo).not.toHaveBeenCalled();
    expect(h.instance.jumpTo).not.toHaveBeenCalledWith(expect.objectContaining({ center: [144.91, -37.8] }));
  });

  it("pin framing uses camera items only, not stops", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView({ kind: "pin", lat: -37.8, lon: 144.9, label: "A", placeId: "a" });
    handle.setProfile(stopProfile([stopItem("x", 144.901, -37.799, 100)]));
    expect(h.instance.fitBounds).not.toHaveBeenCalled();
  });
});

describe("radar overlay", () => {
  const radarProfile = (ageS: number, nowS: number): any => {
    const p = profileWith([]);
    p.layers.radar = {
      id: "radar", status: "fresh", rev: 1, as_of: 0, attribution: "",
      items: [{
        id: "radar:frame", layer: "radar", group: "weather", name: "Radar", verb: "", target_ts: null, kind: "info",
        severity: 0, geom: null, fetched_at: nowS - ageS, stale_after_s: null, computed: false,
        detail: { overlay: true, url: "/api/radar/1.png", frame_ts: nowS - ageS, bounds: [140, -39, 150, -34] },
      }],
    };
    return p;
  };
  const nowS = () => Date.now() / 1000;

  it("adds the layer on a radar profile, hides it (source kept) when absent", async () => {
    const handle = (await createMap(mkDeps()))!;
    h.instance.emit("style.load");
    handle.setProfile(radarProfile(60, nowS()));
    expect(h.instance.addSource).toHaveBeenCalledWith("radar", expect.objectContaining({ url: "/api/radar/1.png" }));
    handle.setProfile(profileWith([]));
    expect(h.instance.setLayoutProperty).toHaveBeenCalledWith("radar", "visibility", "none");
    expect(h.instance.sources["radar"]).toBeDefined();
    handle.destroy();
  });

  it("#radarcal draws the calibration image", async () => {
    location.hash = "#radarcal";
    const handle = (await createMap(mkDeps()))!;
    h.instance.emit("style.load");
    handle.setProfile(radarProfile(60, nowS()));
    expect(h.instance.addSource).toHaveBeenCalledWith("radar", expect.objectContaining({ url: "/api/radar/cal.png" }));
    handle.destroy();
    location.hash = "";
  });

  it("ages the frame on the server clock, like the ticker (WR-05-W)", async () => {
    setOffset(-700_000); // phone clock 700 s ahead of the server
    try {
      const handle = (await createMap(mkDeps()))!;
      h.instance.emit("style.load");
      handle.setProfile(radarProfile(60, nowS() - 700));
      const call = h.instance.addLayer.mock.calls.find((c: any[]) => c[0].id === "radar");
      expect(call[0].paint["raster-opacity"]).toBe(0.5);
      handle.destroy();
    } finally {
      setOffset(0);
    }
  });

  it("the 1 s ticker dims a frame crossing 10 min without a new profile", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      const handle = (await createMap(mkDeps()))!;
      h.instance.emit("style.load");
      handle.setProfile(radarProfile(599, nowS()));
      expect(h.instance.setPaintProperty).not.toHaveBeenCalled();
      vi.advanceTimersByTime(3000);
      expect(h.instance.setPaintProperty).toHaveBeenCalledWith("radar", "raster-opacity", 0.3);
      handle.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("hazards on the map", () => {
  const ORIGIN = { kind: "gps" as const, lat: -37.8, lon: 144.9, accuracy: 10 };
  const ring = [[144.9, -37.8], [144.91, -37.8], [144.91, -37.79]];
  const hazItem = (id: string, severity: number, over: Record<string, unknown> = {}, geom: unknown = { type: "Point", coordinates: [144.9015, -37.7985] }): any => ({
    id, layer: "hazards", group: id, name: "Fire", verb: "hazard", target_ts: null, kind: "environment", severity,
    detail: { kind: "grass_fire", level: "advice", dist_m: 100, dir: "NE", rings: [ring], ...over },
    geom, fetched_at: 0, stale_after_s: null, computed: false,
  });
  const hazProfile = (items: any[]): any => ({
    server_time: 0, rev: 1, location: { source: "gps", lat: null, lon: null }, layers: { hazards: mkLayer("hazards", items) },
  });
  const data = () => h.instance.sources["hazards"].setData.mock.calls.at(-1)![0];
  const feats = (): any[] => data().features;

  it("adds the source and under-building layers once, then updates the data", async () => {
    const handle = (await createMap(mkDeps()))!;
    h.instance.layers["buildings-3d"] = {};
    h.instance.emit("style.load");
    handle.setProfile(hazProfile([hazItem("haz:a", 3)]));
    expect(h.instance.addSource.mock.calls.filter((c: any[]) => c[0] === "hazards")).toHaveLength(1);
    const adds = h.instance.addLayer.mock.calls.filter((c: any[]) => String(c[0].id).startsWith("hazard-"));
    expect(adds.map((c: any[]) => c[0].id)).toEqual(["hazard-fill", "hazard-line", "hazard-line-info"]);
    for (const c of adds) expect(c[1]).toBe("buildings-3d");
    expect(adds[0][0].filter).toEqual(["==", ["get", "severity"], 3]);
    expect(adds[0][0].paint).toEqual({ "fill-color": "#7A0F15", "fill-opacity": 0.16 });
    expect(adds[1][0].paint).toEqual({ "line-color": "#E0202A", "line-width": 2 });
    expect(adds[2][0].paint).toEqual({ "line-color": "#5E8AA8", "line-width": 2, "line-dasharray": [2, 2] });
    expect(adds[2][0].filter).toEqual(["==", ["get", "severity"], 1]);
    handle.setProfile(hazProfile([hazItem("haz:b", 1)]));
    expect(h.instance.addSource.mock.calls.filter((c: any[]) => c[0] === "hazards")).toHaveLength(1);
    expect(feats()).toHaveLength(1);
    expect(feats()[0].properties.severity).toBe(1);
    handle.destroy();
  });

  it("draws no polygon for severity 0 or items without rings", async () => {
    const handle = (await createMap(mkDeps()))!;
    h.instance.emit("style.load");
    handle.setProfile(hazProfile([hazItem("haz:z", 0), hazItem("haz:n", 1, { rings: null }), hazItem("haz:r", 3)]));
    expect(feats()).toHaveLength(1);
    expect(feats()[0].geometry.type).toBe("MultiPolygon");
    expect(feats()[0].geometry.coordinates[0][0].at(-1)).toEqual(ring[0]);
    handle.destroy();
  });

  it("applies data queued before the style loaded, and clears it when the layer goes", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setProfile(hazProfile([hazItem("haz:r", 3)]));
    expect(h.instance.sources["hazards"]).toBeUndefined();
    h.instance.emit("style.load");
    expect(h.instance.sources["hazards"].spec.data.features).toHaveLength(1);
    handle.setProfile(profileWith([]));
    expect(feats()).toEqual([]);
    handle.destroy();
  });

  it("focusItem eases to a tagged hazard and opens its card; unknown ids return false", async () => {
    const open = vi.spyOn(TagLayer.prototype, "openById");
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(hazProfile([hazItem("haz:a", 3)]));
    expect(handle.focusItem("haz:a")).toBe(true);
    expect(h.instance.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [144.9015, -37.7985] }));
    h.instance.emit("moveend");
    expect(open).toHaveBeenCalledWith("haz:a");
    expect(handle.focusItem("haz:nope")).toBe(false);
    open.mockRestore();
    handle.destroy();
  });

  it("focusItem jumps under reduced motion", async () => {
    const handle = (await createMap(mkDeps({ reducedMotion: true })))!;
    handle.setView(ORIGIN);
    handle.setProfile(hazProfile([hazItem("haz:a", 1)]));
    h.instance.easeTo.mockClear();
    expect(handle.focusItem("haz:a")).toBe(true);
    expect(h.instance.easeTo).not.toHaveBeenCalled();
    expect(h.instance.jumpTo).toHaveBeenCalledWith(expect.objectContaining({ center: [144.9015, -37.7985] }));
    handle.destroy();
  });

  it("keeps edge pointers out of a visible hazards note", async () => {
    const readouts = document.createElement("div");
    readouts.className = "readouts";
    readouts.getBoundingClientRect = () => ({ top: 0, bottom: 60, left: 0, right: 400, width: 400, height: 60, x: 0, y: 0, toJSON() {} });
    const drawer = document.createElement("div");
    drawer.className = "drawer";
    drawer.getBoundingClientRect = () => ({ top: 700, bottom: 844, left: 0, right: 400, width: 400, height: 144, x: 0, y: 700, toJSON() {} });
    document.body.append(readouts, drawer);
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(stopProfile([stopItem("far", 144.91, -37.8, 900)]));
    const btn = () => document.querySelector<HTMLButtonElement>("button.edge-pointer:not(.leave)")!;
    const before = [btn().style.getPropertyValue("--x"), btn().style.getPropertyValue("--y")];
    const note = document.createElement("div");
    note.className = "hazards-note";
    note.getBoundingClientRect = () => ({ top: 0, bottom: 5000, left: 0, right: 5000, width: 5000, height: 5000, x: 0, y: 0, toJSON() {} });
    document.body.appendChild(note);
    note.hidden = true;
    handle.setView(ORIGIN);
    expect([btn().style.getPropertyValue("--x"), btn().style.getPropertyValue("--y")]).toEqual(before);
    note.hidden = false;
    handle.setView(ORIGIN);
    // the note covers the whole clamp rectangle: no free slot, so the pointer leaves
    expect(document.querySelector("button.edge-pointer:not(.leave)")).toBeNull();
    handle.destroy();
  });
});

describe("fitLayer", () => {
  const ORIGIN = { kind: "gps" as const, lat: -37.8, lon: 144.9, accuracy: 10 };
  const planeItem = (id: string, lon: number, lat: number): any => ({
    id: `plane:${id}`, layer: "planes", group: "aircraft", name: id, verb: "", target_ts: null, kind: "aircraft", severity: 0,
    detail: { callsign: id, alt_m: 1000, pos_ts: Date.now() / 1000, dist_m: 1000, dir: "N" },
    geom: { type: "Point", coordinates: [lon, lat] }, fetched_at: 0, stale_after_s: null, computed: false,
  });
  const withLayer = (id: string, its: any[]): any => {
    const p = profileWith([]);
    p.layers[id] = { id, status: "fresh", rev: 1, as_of: 0, attribution: "", items: its };
    return p;
  };

  it("fits the rendered planes plus David and returns true", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(withLayer("planes", [planeItem("A", 144.95, -37.75), planeItem("B", 144.97, -37.78), planeItem("C", 144.93, -37.7)]));
    h.instance.fitBounds.mockClear();
    expect(handle.fitLayer("planes")).toBe(true);
    expect(h.instance.fitBounds).toHaveBeenCalledWith(
      [[144.9, -37.8], [144.97, -37.7]],
      expect.objectContaining({ duration: 600, padding: expect.objectContaining({ top: 48 }) }),
    );
  });

  it("returns false and does not move when the layer has no rendered tags", async () => {
    const handle = (await createMap(mkDeps()))!;
    handle.setView(ORIGIN);
    handle.setProfile(withLayer("planes", [planeItem("A", 144.95, -37.75)]));
    h.instance.fitBounds.mockClear();
    h.instance.easeTo.mockClear();
    expect(handle.fitLayer("ships")).toBe(false);
    expect(h.instance.fitBounds).not.toHaveBeenCalled();
    expect(h.instance.easeTo).not.toHaveBeenCalled();
  });

  it("uses duration 0 under reduced motion and holds a zoom floor of 11", async () => {
    const handle = (await createMap(mkDeps({ reducedMotion: true })))!;
    handle.setView(ORIGIN);
    handle.setProfile(withLayer("planes", [planeItem("A", 144.95, -37.75)]));
    h.instance.fitBounds.mockClear();
    handle.fitLayer("planes");
    expect(h.instance.fitBounds).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 0 }));
    h.instance.cameraForBounds.mockReturnValueOnce({ center: [145, -37.8], zoom: 8 });
    handle.fitLayer("planes");
    expect(h.instance.easeTo).toHaveBeenCalledWith(expect.objectContaining({ zoom: 11, duration: 0 }));
  });

  it("turns following off after a fit", async () => {
    const deps = mkDeps();
    const handle = (await createMap(deps))!;
    handle.setView(ORIGIN);
    handle.setProfile(withLayer("planes", [planeItem("A", 144.95, -37.75)]));
    const btn = deps.controls.querySelector("button.recenter")!;
    expect(btn.classList.contains("is-hidden")).toBe(true);
    handle.fitLayer("planes");
    expect(btn.classList.contains("is-hidden")).toBe(false);
  });
});
