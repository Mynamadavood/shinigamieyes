import { nowMs, setOffset } from "./clock";
import { pad2 } from "./format";
import { selectVisible, type RowVM } from "./model";
import { rankStrip } from "./rank";
import { HttpError, applyLayer, fetchProfile, openStream } from "./net";
import type { StreamHandle } from "./net";
import { createLocation, haversineM, loadPlaces, loadSavedState, toParams } from "./location";
import type { LocationState, PlaceRef } from "./location";
import { createConnectivity } from "./offgrid";
import { loadCachedProfile, loadLastSync, saveLastSync, saveProfile } from "./store";
import type { CachedProfile } from "./store";
import { startTicker } from "./ticker";
import { withTimeout } from "./timeout";
import type { Layer, Profile } from "./types";
import type { ConnState } from "./offgrid";
import { GPS_OFF_COPY, LocationSheet } from "./ui/location-sheet";
import { LocationStrip } from "./ui/location-strip";
import type { StripText } from "./ui/location-strip";
import { Drawer } from "./ui/drawer";
import { NextList } from "./ui/next-list";
import type { ListState } from "./ui/next-list";
import { OffgridBanner } from "./ui/offgrid-banner";
import { ConditionsSheet } from "./ui/conditions-sheet";
import { PassSheet } from "./ui/pass-sheet";
import { DisruptionSheet, PTV_LICENCE } from "./ui/disruption-sheet";
import { Readouts } from "./ui/readouts";
import { HazardsNote } from "./ui/hazards-note";
import { HazardBanner } from "./ui/hazard-banner";
import { bannerView, hazardsNote, loadDismissed, pickBanner, pruneDismissed, saveDismissed } from "./hazards";
import type { Dismissed } from "./hazards";
import { chipsFor } from "./chips";
import { LayersSheet } from "./ui/layers-sheet";
import { DEFAULT_TOGGLES, FAMILIES, applyToggles, loadToggles, rowVisible, saveToggles, visibleChips } from "./toggles";
import type { Toggles } from "./toggles";
import { ChipsRow } from "./ui/chips-row";
import { mountHero, shouldPlayHero } from "./ui/hero";
import type { HeroHandle } from "./ui/hero";
import { mountShell } from "./ui/shell";
import type { MapDeps, MapHandle } from "./map/types";
import { mapViewFor } from "./map/view";

export interface BootDeps {
  fetchImpl?: typeof fetch;
  EventSourceImpl?: new (url: string) => EventSource;
  now?: () => number;
  geolocation?: Geolocation;
  /** Lazy map chunk loader; default is a dynamic import so the map is off the cached-paint path. */
  mapLoader?: () => Promise<{ createMap: (d: MapDeps) => Promise<MapHandle | null> }>;
  /** Cold-open hero; default true. Tests disable it. */
  hero?: boolean;
}
export interface AppHandle {
  setLocationParams(params: URLSearchParams | null): void;
  /** Phone-only layer switches (D-15): persist, then re-render from the held profile. */
  setToggles(t: Toggles): void;
}

export const REFETCH_MS = 300_000;
export const IDB_TIMEOUT_MS = 300;
/** A foreground resume within this long of the last good fetch does not fetch again (WR-11-W). */
export const RESUME_MIN_MS = 30_000;
const SAVE_DEBOUNCE_MS = 1000;
const PREVIOUS_LOCATION_M = 500;
/** WR-W1: with a cached profile on screen, the hero covers it for at most this long. */
export const CACHED_HERO_MS = 600;

/** Strip text per UI-SPEC location states. */
export function stripText(s: LocationState, p: Profile | null): StripText {
  if (s.mode === "pin") return { source: "PIN", label: s.pin?.label ?? "" };
  if (s.mode === "search") return { source: "PIN", label: s.search?.label ?? "" };
  if (s.gps === "off") return { source: "GPS off", label: "" };
  const fix = s.lastAccepted;
  if (!fix) return { source: "GPS", label: "locating..." };
  const loc = p?.location;
  if (
    !loc ||
    loc.source !== "gps" ||
    loc.lat === null ||
    loc.lon === null ||
    haversineM(loc.lat, loc.lon, fix.lat, fix.lon) > PREVIOUS_LOCATION_M
  ) {
    return { source: "GPS", label: "previous location" };
  }
  return { source: "GPS", label: loc.label ?? "current location" };
}

/** List state is derived every tick so it can never stick (WR-07). */
export function deriveListState(rowCount: number, hasProfile: boolean, conn: ConnState): ListState {
  if (rowCount > 0) return "ready";
  if (hasProfile) return "empty";
  if (conn === "offgrid") return "no-data-offline";
  return "loading";
}

/** Module-level so the hero plays at most once per page lifetime (UI-SPEC). */
let heroPlayed = false;
/** Test hook: forget that the hero has played. */
export function resetHeroPlayed(): void {
  heroPlayed = false;
}

const paramKey = (p: URLSearchParams | null): string => (p ? p.toString() : "");

/**
 * Which location a params key is for, coarse enough that a GPS profile still shows as
 * "previous location" after a move: pin:<place id>, search:<lat>,<lon>, gps, or none.
 */
export function locationIdentity(key: string): string {
  const q = new URLSearchParams(key);
  const place = q.get("place");
  if (place) return `pin:${place}`;
  if (q.get("src") === "search") return `search:${q.get("lat")},${q.get("lon")}`;
  if (q.has("lat")) return "gps";
  return "none";
}

const isExactLayer = (id: string): boolean => id.startsWith("cameras_") || id.startsWith("transit_");

/** D-13: planes, satellites and ships are for live GPS and search only, never a saved place or Home. */
const LIVE_ONLY_LAYERS = new Set(["planes", "satellites", "ships"]);

const isPinKey = (key: string): boolean => new URLSearchParams(key).has("place");

/** The profile without its live-only layers (D-13 client backstop). */
export function stripLiveOnly(p: Profile): Profile {
  const layers: Record<string, Layer> = {};
  for (const [id, l] of Object.entries(p.layers)) if (!LIVE_ONLY_LAYERS.has(id)) layers[id] = l;
  return { ...p, layers };
}

/** The profile without its cameras_* and transit_* layers (WR-W5, D-04 client backstop for camera-off places). */
export function stripExactLayers(p: Profile): Profile {
  const layers: Record<string, Layer> = {};
  for (const [id, l] of Object.entries(p.layers)) if (!isExactLayer(id)) layers[id] = l;
  return { ...p, layers };
}

/** Identity of a cached profile: from its stored params key, else (legacy) from its location. */
function cachedIdentity(c: CachedProfile): string | null {
  if (c.key !== null) return locationIdentity(c.key);
  const l = c.profile.location;
  if (l?.source === "pin") return l.place_id ? `pin:${l.place_id}` : null;
  if (l?.source === "gps") return "gps";
  if (l?.source === "default") return "none";
  return null; // a legacy search profile cannot be matched to its point
}

export async function boot(root: HTMLElement, deps: BootDeps = {}): Promise<AppHandle> {
  const wall = deps.now ?? Date.now;
  const slots = mountShell(root);
  let hero: HeroHandle | null = null;
  // HUD-03: the hero takes no data and is never awaited, so it cannot delay the cached paint.
  const navType = (
    typeof performance !== "undefined" && performance.getEntriesByType
      ? (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)
      : undefined
  )?.type;
  if (deps.hero !== false && shouldPlayHero(navType, false, heroPlayed)) {
    heroPlayed = true;
    hero = mountHero(
      root,
      { titleBar: slots.titleBar, titleText: slots.titleText },
      {
        reducedMotion:
          typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
      },
    );
  }
  let mapHandle: MapHandle | null = null;
  const drawer = new Drawer(slots.drawer);
  // single routing point for drawer row taps (D-06); departure rows go to the stop card
  const reducedMotion =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const disSheet = new DisruptionSheet(document.body, { reducedMotion });
  const openDisruptions = (): void => {
    disSheet.open(profile?.layers["transit_disruptions"], readouts.disruptionsEl ?? undefined);
  };
  const condSheet = new ConditionsSheet(document.body, { reducedMotion });
  const passSheet = new PassSheet(document.body, { reducedMotion });
  const onRowTap = (row: RowVM): void => {
    if (row.id.startsWith("sky:pass:")) {
      passSheet.open(profile, document.activeElement as HTMLElement | null ?? undefined);
      return;
    }
    if (row.id === "sky:planes" || row.id === "bay:ships") {
      drawer.collapse();
      mapHandle?.fitLayer(row.id === "sky:planes" ? "planes" : "ships");
      return;
    }
    if (row.endRow) {
      drawer.collapse();
      openDisruptions();
      return;
    }
    if (row.transit && !row.none && typeof row.stopId === "number") {
      drawer.collapse();
      mapHandle?.focusStop(row.stopId);
      return;
    }
    if (row.item.layer === "hazards" && !row.none && row.link === undefined) focusHazard(row.id);
  };
  /** Banner body and hazard rows: collapse the drawer, ease the map to the hazard, open its card (D-02). */
  const focusHazard = (id: string): void => {
    drawer.collapse();
    mapHandle?.focusItem(id);
  };
  const list = new NextList(slots.listHost, { onRowTap: (row) => onRowTap(row) });
  const readouts = new Readouts(slots.readoutsLeft, slots.readoutsRight, {
    onDisruptionsTap: () => openDisruptions(),
    onWeatherTap: () => condSheet.open(profile, readouts.weatherEl ?? undefined),
  });
  const hazNote = new HazardsNote(slots.mapHost);
  const chipsRow = new ChipsRow(slots.chipSlot, { onTap: () => condSheet.open(profile, chipsRow.el) });
  const conn = createConnectivity();
  /** Banner dismissals by item id -> the rank dismissed (D-02); in memory when storage fails. */
  let dismissed: Dismissed = {};
  // constructed first: it prepends, so the red warning sits above OFF-GRID
  const hazBanner = new HazardBanner(slots.bannerSlot, {
    onTap: (id) => focusHazard(id),
    onDismiss: (id, rank) => {
      dismissed = { ...dismissed, [id]: Math.max(rank, dismissed[id] ?? 0) };
      void saveDismissed(dismissed);
      render();
    },
  });
  const banner = new OffgridBanner(slots.bannerSlot, conn, wall);
  let profile: Profile | null = null;
  let toggles: Toggles = { ...DEFAULT_TOGGLES };
  /** WR-02-W: a slow boot toggles read is applied late only if David has not flipped a switch since. */
  let userChangedToggles = false;
  let params: URLSearchParams | null = null;
  let profileKey: string | null = null;
  let stream: StreamHandle | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let mapViewKey = "";
  let inflight = false;
  let queued = false;
  let refetchTimer: ReturnType<typeof setTimeout> | undefined;
  let lastOkAt = -Infinity;
  let places: PlaceRef[] = [];
  /** Saved places whose profile came back with no camera layers: Home-like, never show cameras. */
  const noCameraPlaces = new Set<string>();

  /**
   * WR-W5 defence in depth: for a camera-off place (Home), camera layers are never rendered or
   * stored even if the server ever regressed and sent them, because camera positions plus
   * distance_m would trilaterate the place. For camera-enabled (public) places the phone can
   * still derive the place from its cameras; that risk is accepted.
   * WR-W11: fail closed. A saved place is camera-off until the places list (live, or its
   * IndexedDB copy) confirms `cameras: true`; a legacy saved pin or a places list that has not
   * arrived yet never lets transit_* or cameras_* through.
   */
  function camerasOff(key: string): boolean {
    const id = new URLSearchParams(key).get("place");
    if (!id) return false;
    if (noCameraPlaces.has(id)) return true;
    return !places.some((pl) => pl.id === id && pl.cameras === true);
  }

  /** Every profile held, rendered or stored passes through here: live-only for pins, then camera-off. */
  function guard(p: Profile, key: string): Profile {
    const q = isPinKey(key) ? stripLiveOnly(p) : p;
    return camerasOff(key) ? stripExactLayers(q) : q;
  }

  list.setState("loading");
  const handle: AppHandle = {
    setLocationParams(p) {
      // the disruption sheet lists the previous place's alerts: close it on a location change (WR-W10)
      if (locationIdentity(paramKey(p)) !== locationIdentity(paramKey(params))) {
        disSheet.close();
        condSheet.close();
        passSheet.close();
      }
      params = p;
      void refetch();
      stream?.reopen(p);
    },
    setToggles: (t) => applyToggleChange(t),
  };

  const layersSheet = new LayersSheet(document.body, {
    reducedMotion,
    onChange: (t) => applyToggleChange(t),
  });
  const strip: LocationStrip = new LocationStrip(
    slots.locationSlot,
    () => sheet.open(),
    () => layersSheet.open(toggles, strip.layersButton),
  );
  const sheet: LocationSheet = new LocationSheet(root, {
    onGps: () => loc.useGps(),
    onPlace: (pl) => loc.usePlace(pl),
    onSearch: (r) => loc.useSearch(r),
  });
  const geo: Geolocation =
    deps.geolocation ??
    (typeof navigator !== "undefined" && navigator.geolocation
      ? navigator.geolocation
      : ({
          getCurrentPosition: (_ok: unknown, err: (e: unknown) => void) => err({ code: 2 }),
        } as unknown as Geolocation));
  const loc = createLocation({
    geolocation: geo,
    now: deps.now,
    onChange: (p) => handle.setLocationParams(p),
    onGpsOff: () => sheet.open(GPS_OFF_COPY),
    onState: () => renderLocation(),
  });

  function renderLocation(): void {
    strip.set(stripText(loc.state(), profile));
    sheet.setActive(loc.state());
    syncMap();
  }

  /** Push the current location and profile into the map (if it has loaded). */
  function syncMap(): void {
    if (!mapHandle) return;
    const view = mapViewFor(loc.state(), profile);
    const key = JSON.stringify(view);
    if (key !== mapViewKey) {
      mapViewKey = key;
      mapHandle.setView(view);
    }
    mapHandle.setProfile(shown());
  }

  /** The held profile (already stripped) with switched-off families filtered out; never adds layers. */
  function shown(): Profile | null {
    return applyToggles(profile, toggles);
  }

  function applyToggleChange(t: Toggles): void {
    userChangedToggles = true;
    toggles = { ...t };
    void saveToggles(toggles);
    // every path (sheet or AppHandle) keeps the indicator and an open sheet in step (WR-09-W)
    strip.setSomeOff(FAMILIES.some((f) => !toggles[f]));
    layersSheet.update(toggles);
    syncMap();
    render();
  }

  async function startMap(): Promise<void> {
    try {
      const loader = deps.mapLoader ?? (() => import("./map/map"));
      const { createMap } = await loader();
      const h = await createMap({
        host: slots.mapHost,
        controls: slots.controls,
        origin: location.origin,
        reducedMotion:
          typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
        // D-07: a dropped pin behaves like a search pin
        onLongPress: (p) => loc.useSearch({ lat: p.lat, lon: p.lon, label: "Dropped pin" }),
        onUseGps: () => loc.useGps(),
        onMapTap: () => drawer.collapse(),
      });
      if (!h) return;
      mapHandle = h;
      syncMap();
    } catch {
      /* the grid stays; no raw error ever shows (D-15) */
    }
  }

  function renderFooter(now: number): void {
    const d = new Date(now);
    slots.footer.textContent = `server ${pad2(d.getHours())}:${pad2(d.getMinutes())} · v0.1.0`;
  }

  function attributionText(rows: RowVM[]): string {
    const L = shown()?.layers ?? {};
    const parts: string[] = [];
    // credits follow what is on screen: a red row kept with its family off still needs its source (WR-04-W)
    if (L["weather"]?.items.length || L["air"]?.items.length || rows.some((r) => r.item.layer === "air")) {
      parts.push("Weather data by Open-Meteo.com (CC BY 4.0)");
    }
    if (L["grid"]?.items.length) {
      const oe = L["grid"].items.some((i) => i.id === "grid:mix" && i.detail?.source === "oe");
      parts.push(`Grid price and demand: AEMO${oe ? " · Fuel mix: OpenElectricity" : ""}`);
    }
    if (rows.some((r) => r.id === "water:storage" && r.countdownText.endsWith("%"))) parts.push("Water storage: Melbourne Water");
    if (L["transit_stops"] || rows.some((r) => r.transit === true)) parts.push(PTV_LICENCE);
    if (rows.some((r) => r.item.layer === "hazards")) parts.push("Incidents and warnings: VicEmergency");
    const hasTags = (id: string): boolean => !!L[id]?.items.some((i) => i.geom);
    if (rows.some((r) => r.item.layer === "planes") || hasTags("planes")) {
      const src = L["planes"]?.items.find((i) => i.id === "sky:planes")?.detail?.source;
      parts.push(src === "adsb.fi" ? "Aircraft: adsb.fi" : "Aircraft: adsb.lol (ODbL)");
    }
    if (rows.some((r) => r.item.layer === "satellites" && r.id.startsWith("sky:pass:"))) parts.push("Satellite elements: CelesTrak");
    if (hasTags("ships")) {
      const name = L["ships"]?.items.find((i) => i.id === "bay:ships")?.detail?.source_name;
      if (typeof name === "string" && name) parts.push(`Ships: ${name.slice(0, 60)}`);
    }
    return parts.join(" · ");
  }

  function renderRows(now: number): void {
    const rows = selectVisible(profile, now).filter((r) => rowVisible(r, toggles));
    const ranked = rankStrip(rows, now);
    const attr = attributionText(rows);
    if (slots.attribution.textContent !== attr) slots.attribution.textContent = attr;
    slots.attribution.hidden = attr === "";
    list.setState(deriveListState(ranked.length, profile !== null, conn.state()));
    list.update(ranked, now);
    readouts.update(rows, shown(), now, toggles.cameras);
    // D-08: the banner reads the unfiltered profile, so the Hazards switch never hides it
    const hz = profile?.layers["hazards"];
    if (hz) {
      const pruned = pruneDismissed(dismissed, hz);
      if (pruned !== dismissed) {
        dismissed = pruned;
        void saveDismissed(dismissed);
      }
    }
    const pick = pickBanner(hz, dismissed);
    hazBanner.update(pick && hz && profile ? bannerView(hz, pick, now, profile.location.source === "pin") : null);
    hazNote.update(profile && (toggles.hazards || hazBanner.isVisible()) ? hazardsNote(profile, now) : null);
    chipsRow.update(visibleChips(chipsFor(profile, now), toggles));
    // an open disruption sheet follows new frames like the corner readout (WR-W10)
    if (disSheet.isOpen()) disSheet.update(profile?.layers["transit_disruptions"]);
    if (condSheet.isOpen()) condSheet.update(profile);
    if (passSheet.isOpen()) passSheet.update(profile);
  }

  function render(): void {
    renderRows(nowMs());
  }

  const bootStart = Date.now();
  // (2) cached-first: IndexedDB is read before any network request is started.
  const togglesP = loadToggles();
  const dismissedP = loadDismissed();
  const [cached, lastSync, savedLoc, loadedToggles, loadedDismissed] = await withTimeout(
    Promise.all([loadCachedProfile(), loadLastSync(), loadSavedState(), togglesP, dismissedP]),
    IDB_TIMEOUT_MS,
    [null, null, undefined, DEFAULT_TOGGLES, {}] as [CachedProfile | null, number | null, LocationState | undefined, Toggles, Dismissed],
  );
  dismissed = { ...loadedDismissed, ...dismissed };
  // a read slower than the boot race still applies, never lowering a dismissal made since
  void dismissedP.then((d) => {
    const merged = { ...dismissed };
    for (const [k, v] of Object.entries(d)) merged[k] = Math.max(v, merged[k] ?? 0);
    if (Object.keys(merged).length !== Object.keys(dismissed).length || Object.keys(merged).some((k) => merged[k] !== dismissed[k])) {
      dismissed = merged;
      render();
    }
  });
  toggles = { ...loadedToggles };
  strip.setSomeOff(FAMILIES.some((f) => !toggles[f]));
  // WR-02-W: if the shared race timed out, the saved switches still arrive; never save defaults over them
  void togglesP.then((t) => {
    if (userChangedToggles || FAMILIES.every((f) => t[f] === toggles[f])) return;
    toggles = { ...t };
    strip.setSomeOff(FAMILIES.some((f) => !toggles[f]));
    layersSheet.update(toggles);
    syncMap();
    render();
  });
  conn.seedSync(lastSync);
  // WR-W4: only adopt a cached profile fetched for the location being restored; a profile for
  // another place must never show under this one's label or have its frames merged into it
  const restoredKey = paramKey(toParams(savedLoc ?? { mode: "gps", gps: "locating" }));
  if (cached && cachedIdentity(cached) === locationIdentity(restoredKey)) {
    // the same fail-closed check as every other path (WR-W11): the places list is not loaded yet
    profile = guard(cached.profile, restoredKey);
    // the exact key it was fetched for: stream frames merge only while params match it
    profileKey = cached.key;
    renderLocation();
    render();
    // Core Value: the cached HUD must be visible in under a second, so the full hero only plays
    // when there is nothing cached to show; reduced motion is still respected inside the hero
    hero?.shortenTo(CACHED_HERO_MS);
  }
  void loadPlaces(deps.fetchImpl)
    .then((l) => {
      const wasOff = profileKey !== null && camerasOff(profileKey);
      places = l;
      sheet.setPlaces(l);
      if (!profile || profileKey === null) return;
      // make sure nothing exact or live-only is on screen or stored (WR-W11, D-13)
      const stripped = guard(profile, profileKey);
      if (Object.keys(stripped.layers).length !== Object.keys(profile.layers).length) {
        profile = stripped;
        void saveProfile(stripped, profileKey);
        syncMap();
        render();
      }
      if (!camerasOff(profileKey) && wasOff) {
        // the list confirmed this place has cameras: fetch the layers that were held back
        void refetch();
      }
    })
    .catch(() => {
      /* the sheet keeps its previous list; never an unhandled rejection (WR-W6) */
    });
  renderLocation();
  // location restore is an IndexedDB read only; the GPS fix itself never blocks anything
  // shares the single IDB_TIMEOUT_MS budget with the cached read, so first request <= ~300 ms
  await withTimeout(loc.start(), Math.max(0, IDB_TIMEOUT_MS - (Date.now() - bootStart)), undefined);

  // (3) ticker
  startTicker((now) => {
    renderRows(now);
    banner.refresh();
    renderFooter(now);
  });

  // (3b) map chunk: two frames after first paint, never awaited by boot (RESEARCH Pattern 9)
  requestAnimationFrame(() => requestAnimationFrame(() => void startMap()));

  // (4) live fetch
  async function refetch(): Promise<void> {
    if (inflight) {
      queued = true;
      return;
    }
    inflight = true;
    const key = paramKey(params);
    try {
      const { profile: p, offsetMs } = await fetchProfile(params, {
        timeoutMs: 4000,
        fetchImpl: deps.fetchImpl,
      });
      if (paramKey(params) !== key) return; // location changed mid-flight; newer fetch is queued
      setOffset(offsetMs);
      const place = new URLSearchParams(key).get("place");
      if (place && !Object.keys(p.layers).some(isExactLayer)) noCameraPlaces.add(place);
      const safe = guard(p, key);
      profile = safe;
      profileKey = key;
      renderLocation();
      const t = wall();
      void saveProfile(safe, key);
      void saveLastSync(t);
      conn.markOnline(t);
      lastOkAt = t;
      render();
    } catch (e) {
      lastOkAt = -Infinity; // after a failure, coming back online always fetches
      // a superseded request may not change the mode or mark off-grid; the queued one decides (WR-W7)
      if (paramKey(params) !== key) return;
      if (e instanceof HttpError) {
        if (e.status === 422 && loc.state().mode === "pin") loc.useGps();
      } else {
        conn.markOffgrid();
      }
      render();
    } finally {
      inflight = false;
      if (queued) {
        queued = false;
        void refetch();
      } else armRefetch();
    }
  }

  /** One timer, restarted after every fetch, so a resume fetch and the 5-minute one never stack (WR-11-W). */
  function armRefetch(): void {
    clearTimeout(refetchTimer);
    refetchTimer = setTimeout(() => {
      // rain and weather must not freeze while the app stays open (Pitfall 4)
      if (!document.hidden) void refetch();
      else armRefetch();
    }, REFETCH_MS);
  }

  function scheduleSave(): void {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (profile && profileKey !== null) {
        void saveProfile(guard(profile, profileKey), profileKey);
      }
    }, SAVE_DEBOUNCE_MS);
  }

  if (!inflight) void refetch();

  // (5) stream
  stream = openStream(
    params,
    {
      onHello: () => {
        const t = wall();
        conn.markOnline(t);
        void saveLastSync(t);
      },
      onLayer: (layer) => {
        // frames for another location must never merge into this profile (WR-04, WR-W4)
        if (!profile || profileKey === null || paramKey(params) !== profileKey) {
          void refetch();
          return;
        }
        if (isExactLayer(layer.id) && camerasOff(profileKey)) return; // WR-W5
        if (LIVE_ONLY_LAYERS.has(layer.id) && isPinKey(profileKey)) return; // D-13
        profile = applyLayer(profile, layer);
        syncMap();
        render();
        scheduleSave();
      },
      onDead: () => void refetch(),
    },
    { EventSourceImpl: deps.EventSourceImpl },
  );

  // (6) foregrounding: stream reconnect is handled inside openStream
  // visibilitychange and pageshow fire together on foregrounding: one fetch, and none right after a good one
  const resume = () => {
    if (!document.hidden && !inflight && wall() - lastOkAt >= RESUME_MIN_MS) void refetch();
  };
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pageshow", resume);
  window.addEventListener("online", resume);

  return handle;
}
