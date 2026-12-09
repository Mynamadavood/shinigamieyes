import { Map as MlMap, Marker, setWorkerUrl, type FilterSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "../styles/map.css";
import "../styles/tags.css";
import { withTimeout } from "../timeout";
import type { Item } from "../types";
import { DEFAULT_FONT, buildStyle, readStyleTokens } from "./style";
import type { MapDeps, MapHandle, MapView } from "./types";
import { RING_SOURCE,readRingTokens, syncRing, type RingMap } from "./accuracy-ring";
import { RadarOverlay } from "./radar";
import { startTicker } from "../ticker";
import { nowMs as serverNowMs } from "../clock";
import { createFollow } from "./follow";
import { Card } from "./card";
import { BuildingSelector, buildingCardContent, buildingHeight, type BuildingMap } from "./buildings";
import { createLongPress } from "./longpress";
import { TagLayer, pointOf, type TagOrigin } from "./tags";
import { EdgePointers, type PointerMapLike, type Rect } from "./edge-pointers";
import type { Layer } from "../types";
import { createFigureElement, createPinElement, setFigureAccuracy } from "./marker-figure";
import { CBD_DEFAULT, FOLLOW, PIN_AREA_ZOOM } from "./view";

const META_KEY = "tiles:meta";
const META_TIMEOUT_MS = 2000;
const EASE_MS = 400;
const FLY_MS = 600;
const OFFLINE_COPY = "Map tiles unavailable offline";
const DEFAULT_PEEK_PX = 144;
const TAG_LAYERS = ["cameras_cctv", "cameras_road", "transit_stops", "transit_vehicles", "hazards", "planes", "ships"] as const;
const HAZARD_SOURCE = "hazards";
const BUILDING_MIN_ZOOM = 15;
const DROPPED_LABEL = "Dropped pin";
// touches that begin on these never start the long-press ring
const UI_SELECTOR = ".tag, .map-tag, .card, .hud, .drawer, .marker-hit, .recenter, .maplibregl-ctrl";

let workerSet = false;

type Pt = [number, number];

function validRing(r: unknown): r is Pt[] {
  return (
    Array.isArray(r) &&
    r.length >= 3 &&
    r.every((q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]))
  );
}

/** One MultiPolygon feature per hazard with rings and severity 1 or 3 (severity 0 is never drawn). */
export function hazardFeatures(layer: Layer | undefined): unknown[] {
  const out: unknown[] = [];
  for (const it of layer?.items ?? []) {
    const rings = it.detail?.["rings"];
    if ((it.severity !== 1 && it.severity !== 3) || !Array.isArray(rings)) continue;
    const polys = rings
      .filter(validRing)
      .map((r) => {
        const first = r[0];
        const last = r[r.length - 1];
        return [first[0] === last[0] && first[1] === last[1] ? r : [...r, first]];
      });
    if (polys.length === 0) continue;
    out.push({
      type: "Feature",
      properties: { severity: it.severity },
      geometry: { type: "MultiPolygon", coordinates: polys },
    });
  }
  return out;
}

/** Tile build id: fresh from the server, else the last stored value, else "0". */
async function resolveBuild(): Promise<string> {
  let fresh: string | null = null;
  try {
    const meta = await withTimeout(
      fetch("/api/tiles/meta").then(async (r) => (r.ok ? ((await r.json()) as unknown) : null)),
      META_TIMEOUT_MS,
      null,
    );
    if (meta && typeof meta === "object" && "build" in meta) {
      fresh = String((meta as { build: unknown }).build);
      try {
        localStorage.setItem(META_KEY, JSON.stringify(meta));
      } catch {
        /* storage full or blocked: not fatal */
      }
    }
  } catch {
    /* offline: fall through to the stored value */
  }
  if (fresh) return fresh;
  try {
    const stored = localStorage.getItem(META_KEY);
    if (stored) {
      const b = (JSON.parse(stored) as { build?: unknown }).build;
      if (b !== undefined && b !== null) return String(b);
    }
  } catch {
    /* corrupt entry */
  }
  return "0";
}

function bottomPadding(): number {
  const drawer = document.querySelector(".drawer");
  const h = drawer ? drawer.getBoundingClientRect().height : 0;
  if (h > 0) return h;
  const peek = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--drawer-peek"));
  return Number.isFinite(peek) ? peek : DEFAULT_PEEK_PX;
}

export async function createMap(deps: MapDeps): Promise<MapHandle | null> {
  if (!workerSet) {
    // same-origin worker asset: CSP stays `worker-src 'self'` (no blob:)
    setWorkerUrl(workerUrl);
    workerSet = true;
  }
  const build = await resolveBuild();
  const style = buildStyle(readStyleTokens(), deps.origin, build, DEFAULT_FONT);

  let map: MlMap;
  try {
    map = new MlMap({
      container: deps.host,
      style,
      center: [CBD_DEFAULT.lon, CBD_DEFAULT.lat],
      zoom: CBD_DEFAULT.zoom,
      pitch: CBD_DEFAULT.pitch,
      bearing: 0,
      maxPitch: 70,
      minZoom: 11,
      maxZoom: 19.5,
      renderWorldCopies: false,
      fadeDuration: 0,
      maxTileCacheSize: 100,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      canvasContextAttributes: { antialias: false, powerPreference: "high-performance" },
      attributionControl: { compact: true },
      cooperativeGestures: false,
    });
  } catch {
    deps.host.classList.add("no-webgl");
    return null;
  }

  const hint = document.createElement("div");
  hint.className = "map-offline-hint";
  hint.textContent = OFFLINE_COPY;
  hint.hidden = true;
  deps.host.appendChild(hint);

  let tileErrors = 0;
  let tileLoads = 0;
  // errors are swallowed and never logged: tile coordinates encode location
  map.on("error", (e: unknown) => {
    if ((e as { tile?: unknown }).tile) tileErrors += 1;
  });
  map.on("sourcedata", (e: unknown) => {
    if ((e as { tile?: unknown }).tile) {
      tileLoads += 1;
      hint.hidden = true;
    }
  });
  map.on("movestart", () => {
    tileErrors = 0;
    tileLoads = 0;
  });
  map.on("idle", () => {
    if (tileErrors >= 1 && tileLoads === 0) hint.hidden = false;
  });

  const card = new Card(document.body, () => {
    const r = document.querySelector(".readouts")?.getBoundingClientRect();
    return { top: r && r.bottom > 0 ? r.bottom + 8 : 64, bottom: bottomPadding() };
  });
  const selector = new BuildingSelector(map as unknown as BuildingMap, readStyleTokens().buildingHot || undefined);
  let tapAnchor: HTMLElement | null = null;
  const dropTapAnchor = () => {
    tapAnchor?.remove();
    tapAnchor = null;
  };
  const closeBuilding = () => {
    selector.clear();
    dropTapAnchor();
  };
  type ClickEvt = {
    originalEvent?: MouseEvent;
    point?: { x: number; y: number };
  };
  map.on("click", (e: ClickEvt) => {
    const t = e.originalEvent?.target;
    if (t instanceof Element && t.closest(".map-tag, .marker-hit")) return;
    card.close();
    closeBuilding();
    deps.onMapTap();
    if (!e.point || map.getZoom() < BUILDING_MIN_ZOOM) return;
    const feats = map.queryRenderedFeatures([e.point.x, e.point.y], { layers: ["buildings-3d"] });
    const f = feats[0];
    if (!f) return;
    selector.select(f as unknown as Parameters<BuildingSelector["select"]>[0]);
    const a = document.createElement("div");
    a.className = "tap-anchor";
    a.style.left = `${Math.round(e.point.x)}px`;
    a.style.top = `${Math.round(e.point.y)}px`;
    document.body.appendChild(a);
    tapAnchor = a;
    card.open(a, buildingCardContent(buildingHeight(f.properties as Record<string, unknown> | null)), {
      onClose: closeBuilding,
    });
  });

  const canvas = map.getCanvas();
  canvas.setAttribute("role", "application");
  canvas.setAttribute("aria-label", "3D map of your surroundings");
  canvas.addEventListener("webglcontextlost", (ev) => ev.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => map.triggerRepaint());

  const onVisible = () => {
    if (document.visibilityState === "visible") {
      map.resize();
      map.triggerRepaint();
    }
  };
  document.addEventListener("visibilitychange", onVisible);

  let positioned = false;

  const follow = createFollow();
  const recenterBtn = document.createElement("button");
  recenterBtn.type = "button";
  recenterBtn.className = "recenter is-hidden";
  recenterBtn.setAttribute("aria-label", "Recenter on me");
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "/icons.svg#recenter");
  icon.appendChild(use);
  recenterBtn.appendChild(icon);
  deps.controls.appendChild(recenterBtn);
  // the edge pointers keep clear of the recenter button and cache its rect, so they refresh when it
  // shows or hides (WR-W9)
  let onRecenterToggle = (): void => {};
  const showRecenter = (on: boolean) => {
    if (recenterBtn.classList.contains("is-hidden") === !on) return;
    recenterBtn.classList.toggle("is-hidden", !on);
    onRecenterToggle();
  };

  const markerOpts = (element: HTMLElement) => ({
    element,
    anchor: "bottom" as const,
    pitchAlignment: "viewport" as const,
    rotationAlignment: "viewport" as const,
  });
  const figureEl = createFigureElement();
  const pinEl = createPinElement();
  const figureMarker = new Marker(markerOpts(figureEl));
  const pinMarker = new Marker(markerOpts(pinEl));
  let figureOn = false;
  let pinOn = false;
  const setFigure = (on: boolean, v?: { lat: number; lon: number }) => {
    if (on && v) {
      figureMarker.setLngLat([v.lon, v.lat]);
      if (!figureOn) figureMarker.addTo(map);
    } else if (figureOn) figureMarker.remove();
    figureOn = on;
  };
  const setPin = (on: boolean, v?: { lat: number; lon: number }) => {
    if (on && v) {
      pinMarker.setLngLat([v.lon, v.lat]);
      if (!pinOn) pinMarker.addTo(map);
    } else if (pinOn) pinMarker.remove();
    pinOn = on;
  };

  // marker cards (D-07, UI-SPEC): tapping the figure or the dropped/search pin
  figureEl.addEventListener("click", () => {
    if (current.kind !== "gps") return;
    closeBuilding();
    card.open(figureEl, {
      title: "YOU",
      primary: `GPS · accuracy ${Math.round(current.accuracy)} m`,
      secondary: [],
      caveats: [],
    });
  });
  pinEl.addEventListener("click", () => {
    const v = current;
    if (v.kind !== "search") return;
    closeBuilding();
    card.open(pinEl, {
      title: "YOUR PIN",
      primary: v.label,
      secondary: [],
      caveats: v.label === DROPPED_LABEL ? ["Set from the map"] : [],
      action: {
        label: "Use GPS",
        onClick: () => {
          card.close();
          deps.onUseGps();
        },
      },
    });
  });

  // long-press pin drop (D-07): one finger, 500 ms, still, on empty map
  const container = map.getCanvasContainer();
  const ring = document.createElement("div");
  ring.className = "longpress-ring";
  ring.hidden = true;
  deps.host.appendChild(ring);
  const press = createLongPress({
    onStart(x, y) {
      ring.style.setProperty("--x", `${x}px`);
      ring.style.setProperty("--y", `${y}px`);
      ring.hidden = false;
      ring.classList.add("is-growing");
    },
    onCancel() {
      ring.hidden = true;
      ring.classList.remove("is-growing");
    },
    onFire(x, y) {
      ring.hidden = true;
      ring.classList.remove("is-growing");
      const ll = map.unproject([x, y]);
      if (!ll || !Number.isFinite(ll.lat) || !Number.isFinite(ll.lng)) return;
      card.close();
      closeBuilding();
      deps.onLongPress({ lat: ll.lat, lon: ll.lng });
    },
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (hd) => window.clearTimeout(hd as number),
  });
  const touchPts = (e: Event): Array<{ x: number; y: number }> => {
    const r = container.getBoundingClientRect();
    const list = (e as TouchEvent).touches;
    return Array.from(list ?? [], (t) => ({ x: t.clientX - r.left, y: t.clientY - r.top }));
  };
  const onTouchStart = (e: Event) => {
    const t = e.target;
    const onUi = t instanceof Element && t.closest(UI_SELECTOR) !== null;
    press.touchStart(touchPts(e), onUi);
  };
  const onTouchMove = (e: Event) => press.touchMove(touchPts(e));
  const onTouchEnd = () => press.touchEnd();
  container.addEventListener("touchstart", onTouchStart, { passive: true });
  container.addEventListener("touchmove", onTouchMove, { passive: true });
  container.addEventListener("touchend", onTouchEnd, { passive: true });
  container.addEventListener("touchcancel", onTouchEnd, { passive: true });

  const ringTokens = readRingTokens();
  const ringMap = map as unknown as RingMap;
  // Ring updates queue only until the style has first loaded. After that they always apply:
  // isStyleLoaded() is false whenever any tile (or the ring's own setData) is in flight, so it must
  // not gate updates (CR-W1). addSource/addLayer/setData are legal once the style JSON has parsed.
  let ringPending: MapView | null = null;
  let styleReady = false;
  const applyRing = (v: MapView) => {
    if (!styleReady && !map.getSource(RING_SOURCE)) {
      ringPending = v;
      return;
    }
    ringPending = null;
    syncRing(ringMap, v, ringTokens);
  };
  // radar overlay (D-02): `#radarcal` is read once and draws the calibration image instead
  const radarCal = location.hash === "#radarcal";
  const radar = new RadarOverlay(map as unknown as ConstructorParameters<typeof RadarOverlay>[0], deps.controls);
  let radarLayer: Layer | undefined;
  const updateRadar = (nowMs: number) => {
    if (styleReady) radar.update(radarLayer, nowMs, radarCal);
  };
  // hazard areas: GeoJSON source `hazards`, drawn under the 3D buildings (D-01, UI-SPEC "Map paint").
  // Colours mirror --c-red-deep, --c-red, --c-blue and --o-hazard-fill in tokens.css.
  let hazardData: { type: "FeatureCollection"; features: unknown[] } = { type: "FeatureCollection", features: [] };
  const syncHazards = () => {
    if (!styleReady) return;
    const src = map.getSource(HAZARD_SOURCE) as { setData(d: unknown): void } | undefined;
    if (src) {
      src.setData(hazardData);
      return;
    }
    map.addSource(HAZARD_SOURCE, { type: "geojson", data: hazardData });
    const before = map.getLayer("buildings-3d") ? "buildings-3d" : undefined;
    const sev = (n: number): FilterSpecification => ["==", ["get", "severity"], n];
    map.addLayer(
      { id: "hazard-fill", type: "fill", source: HAZARD_SOURCE, filter: sev(3), paint: { "fill-color": "#7A0F15", "fill-opacity": 0.16 } },
      before,
    );
    map.addLayer(
      { id: "hazard-line", type: "line", source: HAZARD_SOURCE, filter: sev(3), paint: { "line-color": "#E0202A", "line-width": 2 } },
      before,
    );
    // dash arrays are not data-driven, so the dashed blue advice outline is its own layer
    map.addLayer(
      {
        id: "hazard-line-info", type: "line", source: HAZARD_SOURCE, filter: sev(1),
        paint: { "line-color": "#5E8AA8", "line-width": 2, "line-dasharray": [2, 2] },
      },
      before,
    );
  };
  const onStyleReady = () => {
    styleReady = true;
    syncHazards();
    if (ringPending) applyRing(ringPending);
    updateRadar(serverNowMs()); // the ticker's server-offset clock, never the phone's (WR-05-W)
  };
  map.on("style.load", onStyleReady);
  map.on("load", onStyleReady);

  const tags = new TagLayer({
    map: map as unknown as ConstructorParameters<typeof TagLayer>[0]["map"],
    card,
    reducedMotion: deps.reducedMotion,
    createMarker: (element) =>
      new Marker({
        element,
        anchor: "center",
        pitchAlignment: "viewport",
        rotationAlignment: "viewport",
      }) as unknown as ReturnType<ConstructorParameters<typeof TagLayer>[0]["createMarker"]>,
  });

  // edge pointers (D-14): stops that are off-screen get an arrow chip on the clamp rectangle
  const safeProbe = document.createElement("div");
  safeProbe.setAttribute("aria-hidden", "true");
  safeProbe.style.setProperty("position", "fixed");
  safeProbe.style.setProperty("visibility", "hidden");
  safeProbe.style.setProperty("pointer-events", "none");
  safeProbe.style.setProperty("padding-left", "env(safe-area-inset-left)");
  safeProbe.style.setProperty("padding-right", "env(safe-area-inset-right)");
  document.body.appendChild(safeProbe);
  const pointerRect = (): Rect | null => {
    const readouts = document.querySelector(".readouts");
    const drawer = document.querySelector(".drawer");
    if (!readouts || !drawer) return null;
    const cs = getComputedStyle(safeProbe);
    const sl = parseFloat(cs.paddingLeft) || 0;
    const sr = parseFloat(cs.paddingRight) || 0;
    return {
      top: readouts.getBoundingClientRect().bottom + 8,
      left: 8 + sl,
      right: window.innerWidth - 8 - sr,
      bottom: drawer.getBoundingClientRect().top - 8,
    };
  };
  let userPanned = (): void => {};
  const pointers = new EdgePointers({
    host: deps.host.parentElement ?? document.body,
    map: map as unknown as PointerMapLike,
    reducedMotion: deps.reducedMotion,
    clampRect: pointerRect,
    // the sheets keep their backdrop in the DOM for the whole session and only toggle `hidden`,
    // so only a visible backdrop hides the pointers (CR-W1)
    hidden: () => document.querySelector(".sheet-backdrop:not([hidden])") !== null,
    onTap: () => userPanned(),
    padding: () => ({ top: 0, left: 0, right: 0, bottom: bottomPadding() }),
    avoid: () => {
      const out: Rect[] = [];
      const sr = radar.stampRect();
      if (sr) out.push(sr);
      const note = document.querySelector<HTMLElement>(".hazards-note");
      if (note && !note.hidden) {
        const b = note.getBoundingClientRect();
        out.push({ top: b.top, left: b.left, right: b.right, bottom: b.bottom });
      }
      const r = document.querySelector(".recenter:not(.is-hidden)");
      if (!r) return out;
      const b = r.getBoundingClientRect();
      out.push({ top: b.top, left: b.left, right: b.right, bottom: b.bottom });
      return out;
    },
    onArrive: (id) => {
      tags.openById(id);
    },
  });
  // a sheet opening or closing does not move the map, so watch the backdrops' `hidden` attribute
  // and recompute the pointers straight away (CR-W1)
  const sheetWatch = new MutationObserver((records) => {
    if (records.some((r) => r.target instanceof Element && r.target.classList.contains("sheet-backdrop"))) {
      pointers.recompute();
    }
  });
  sheetWatch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  onRecenterToggle = () => pointers.recompute();
  // the clamp rect comes from the readouts and the drawer: refresh the cached layout when either
  // changes size (drawer snap), not on every map frame (WR-W9)
  const chromeWatch = typeof ResizeObserver === "function" ? new ResizeObserver(() => pointers.recompute()) : null;
  for (const sel of [".readouts", ".drawer"]) {
    const el = document.querySelector(sel);
    if (el && chromeWatch) chromeWatch.observe(el);
  }
  const stopRadarTick = startTicker(updateRadar);
  let currentOrigin: TagOrigin = null;
  let lastStopItems: Item[] = [];
  let lastTagItems: Item[] = [];
  let lastHazards: Layer | undefined;
  let lastCardLayers: unknown[] = [];

  let current: MapView = { kind: "none" };
  let lastKind: MapView["kind"] = "none";
  let lastPinKey = "";
  let pinFramed = false;
  let lastTagLayers: unknown[] = [];

  const framing = (v: { lat: number; lon: number }) => ({
    center: [v.lon, v.lat] as [number, number],
    zoom: FOLLOW.zoom,
    pitch: FOLLOW.pitch,
    bearing: FOLLOW.bearing,
    padding: { top: 0, left: 0, right: 0, bottom: bottomPadding() },
  });
  const areaFraming = (v: { lat: number; lon: number }) => ({
    center: [v.lon, v.lat] as [number, number],
    zoom: PIN_AREA_ZOOM,
    pitch: 0,
    bearing: 0,
    padding: { top: 0, left: 0, right: 0, bottom: 0 },
  });

  // follow turns off for a user pan; an edge-pointer tap goes through the same path
  userPanned = () => {
    if (current.kind === "none") return;
    showRecenter(follow.on("userGesture").showRecenter);
  };
  // user gestures only (originalEvent set); programmatic moves carry none
  for (const ev of ["dragstart", "zoomstart", "rotatestart", "pitchstart"] as const) {
    map.on(ev, (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return;
      press.mapGesture();
      userPanned();
    });
  }

  recenterBtn.addEventListener("click", () => {
    const v = current;
    if (v.kind === "none") return;
    const res = follow.on("recenter");
    showRecenter(res.showRecenter);
    const opts = v.kind === "pin" ? areaFraming(v) : framing(v);
    if (deps.reducedMotion) map.jumpTo(opts);
    else map.flyTo({ ...opts, duration: FLY_MS, essential: true });
  });

  function setView(v: MapView): void {
    current = v;
    // gps/search measure on the client. Saved places use the server's distances because the phone
    // is not sent the place coordinates (a pin view's lat/lon is the 0.1 degree cell centre, not
    // the place, and must NOT be used as the origin). Note: for a camera-enabled place, camera
    // positions plus distance_m still let the phone derive the place; Home gets no camera layers
    // (server rule, with a client backstop in app.ts, WR-W5).
    currentOrigin = v.kind === "gps" || v.kind === "search" ? { lat: v.lat, lon: v.lon } : v.kind === "pin" ? "server" : null;
    tags.setOrigin(currentOrigin);
    pointers.update(lastStopItems, currentOrigin);
    if (v.kind === "none") {
      setFigure(false);
      setPin(false);
      applyRing(v);
      if (!positioned) {
        map.jumpTo({ center: [CBD_DEFAULT.lon, CBD_DEFAULT.lat], zoom: CBD_DEFAULT.zoom, pitch: CBD_DEFAULT.pitch, bearing: 0 });
        positioned = true;
      }
      lastKind = "none";
      return;
    }
    if (v.kind === "pin") {
      // saved place: area level on the cell centre, no marker (CR-02)
      setFigure(false);
      setPin(false);
      applyRing(v);
      // keyed on the place, not just the 0.1 degree cell: two places often share a cell (WR-W3)
      const key = `${v.placeId}|${v.lat},${v.lon}`;
      if (lastKind !== "pin" || key !== lastPinKey) {
        map.jumpTo(areaFraming(v));
        pinFramed = false;
        follow.on("recenter");
        showRecenter(false);
      }
      lastPinKey = key;
      lastKind = "pin";
      positioned = true;
      return;
    }
    if (v.kind === "gps") {
      setFigure(true, v);
      setFigureAccuracy(figureEl, v.accuracy);
      setPin(false);
    } else {
      setFigure(false);
      setPin(true, v);
    }
    applyRing(v);
    const kindChanged = lastKind !== v.kind;
    lastKind = v.kind;
    if (!positioned || kindChanged) {
      // first fix or a different source: full framing, follow resets to on
      follow.on("recenter");
      showRecenter(false);
      const opts = framing(v);
      if (!positioned || deps.reducedMotion) map.jumpTo(opts);
      else map.easeTo({ ...opts, duration: EASE_MS });
      positioned = true;
      return;
    }
    const res = follow.on("viewChanged");
    showRecenter(res.showRecenter);
    if (res.action === "none") return;
    const centre = { center: [v.lon, v.lat] as [number, number], padding: { top: 0, left: 0, right: 0, bottom: bottomPadding() } };
    if (deps.reducedMotion) map.jumpTo(centre);
    else map.easeTo({ ...centre, duration: EASE_MS });
  }

  const STOP_EASE_MS = 600; // same as the edge pointer ease
  // ease (or jump) to a stop, turn follow off and open its card on arrival (D-06)
  function goToItem(item: Item): boolean {
    const at = pointOf(item);
    if (!at) return false;
    const [lo, la] = at;
    userPanned();
    const opts = { center: [lo, la] as [number, number], padding: { top: 0, left: 0, right: 0, bottom: bottomPadding() } };
    map.once("moveend", () => {
      tags.openById(item.id);
    });
    if (deps.reducedMotion) map.jumpTo(opts);
    else map.easeTo({ ...opts, duration: STOP_EASE_MS });
    return true;
  }

  const FIT_MIN_ZOOM = 11;
  function fitLayer(layerId: string): boolean {
    const pts = tags.renderedPoints(layerId);
    if (pts.length === 0) return false;
    if (currentOrigin && currentOrigin !== "server") pts.push([currentOrigin.lon, currentOrigin.lat]);
    userPanned();
    const lons = pts.map((q) => q[0]);
    const lats = pts.map((q) => q[1]);
    const bounds: [[number, number], [number, number]] = [
      [Math.min(...lons), Math.min(...lats)],
      [Math.max(...lons), Math.max(...lats)],
    ];
    const padding = { top: 48, left: 48, right: 48, bottom: bottomPadding() + 48 };
    const duration = deps.reducedMotion ? 0 : FLY_MS;
    const cam = map.cameraForBounds(bounds, { padding });
    if (cam && cam.zoom !== undefined && cam.zoom < FIT_MIN_ZOOM) {
      // too spread out: hold the floor zoom on the middle rather than zooming out further
      map.easeTo({ center: cam.center, zoom: FIT_MIN_ZOOM, padding, duration });
    } else {
      map.fitBounds(bounds, { padding, duration });
    }
    return true;
  }

  return {
    setView,
    fitLayer,
    focusStop(stopId: number): boolean {
      const item = lastStopItems.find((it) => it.id === `stop:${stopId}`);
      return item ? goToItem(item) : false;
    },
    focusItem(itemId: string): boolean {
      const item = lastTagItems.find((it) => it.id === itemId);
      return item ? goToItem(item) : false;
    },
    setProfile(p) {
      radarLayer = p?.layers["radar"];
      updateRadar(serverNowMs());
      const hz = p?.layers["hazards"];
      if (hz !== lastHazards) {
        lastHazards = hz;
        hazardData = { type: "FeatureCollection", features: hazardFeatures(hz) };
        syncHazards();
      }
      // a frame for another layer leaves the tag layer objects untouched (applyLayer copies
      // references), so the tags (and any open tag card) are only reconciled when one changes
      const tagLayers = TAG_LAYERS.map((id) => p?.layers[id]);
      const tagsChanged = tagLayers.some((l, i) => l !== lastTagLayers[i]);
      lastTagLayers = tagLayers;
      if (tagsChanged) {
        const items: Item[] = [];
        for (const l of tagLayers) for (const it of l?.items ?? []) items.push(it);
        lastTagItems = items;
        tags.update(items);
        lastStopItems = (p?.layers["transit_stops"]?.items ?? []).slice();
        pointers.update(lastStopItems, currentOrigin);
      }
      // stop card context: departures, disruptions and the PTV key state
      const cardLayers = [p?.layers["transit_departures"], p?.layers["transit_disruptions"], p?.layers["transit_stops"]];
      if (cardLayers.some((l, i) => l !== lastCardLayers[i])) {
        lastCardLayers = cardLayers;
        const summary = (cardLayers[2] as Layer | undefined)?.items.find((it) => it.detail?.["summary"] === true);
        const ptv = summary?.detail?.["ptv"];
        tags.setCardContext({
          departures: cardLayers[0],
          disruptions: cardLayers[1],
          ptvState: typeof ptv === "string" ? ptv : null,
        });
      }
      // saved place: the cell-centre area view shows 150 m as ~5 px, so frame the cameras once:
      // the CCTV items, or the road cameras when no CCTV is mapped within 150 m (the common case).
      // Stops of a saved place are deliberately NOT added to the framing set: the camera framing
      // stays as it was and stops are reached through the edge pointers.
      if (current.kind === "pin" && !pinFramed && follow.following()) {
        const pointsOf = (layer: string): [number, number][] => {
          const out: [number, number][] = [];
          for (const it of p?.layers[layer]?.items ?? []) {
            if (it.detail && it.detail["summary"] === true) continue;
            const g = it.geom as { type?: unknown; coordinates?: unknown } | null;
            if (!g || g.type !== "Point" || !Array.isArray(g.coordinates)) continue;
            const [lo, la] = g.coordinates as unknown[];
            if (typeof lo === "number" && typeof la === "number" && Number.isFinite(lo) && Number.isFinite(la)) {
              out.push([lo, la]);
            }
          }
          return out;
        };
        let pts = pointsOf("cameras_cctv");
        if (pts.length === 0) pts = pointsOf("cameras_road");
        if (pts.length > 0) {
          pinFramed = true;
          const lons = pts.map((q) => q[0]);
          const lats = pts.map((q) => q[1]);
          const bounds: [[number, number], [number, number]] = [
            [Math.min(...lons), Math.min(...lats)],
            [Math.max(...lons), Math.max(...lats)],
          ];
          const opts = { padding: 48, maxZoom: 17, pitch: 60, bearing: 0 };
          if (deps.reducedMotion) map.fitBounds(bounds, { ...opts, duration: 0 });
          else map.fitBounds(bounds, { ...opts, duration: FLY_MS });
        }
      }
    },
    resize() {
      map.resize();
    },
    destroy() {
      document.removeEventListener("visibilitychange", onVisible);
      stopRadarTick();
      hint.remove();
      recenterBtn.remove();
      ring.remove();
      closeBuilding();
      container.removeEventListener("touchstart", onTouchStart);
      container.removeEventListener("touchmove", onTouchMove);
      container.removeEventListener("touchend", onTouchEnd);
      container.removeEventListener("touchcancel", onTouchEnd);
      sheetWatch.disconnect();
      chromeWatch?.disconnect();
      pointers.destroy();
      safeProbe.remove();
      tags.destroy();
      card.destroy();
      figureMarker.remove();
      pinMarker.remove();
      map.remove();
    },
  };
}
