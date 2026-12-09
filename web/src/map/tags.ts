import { nowMs } from "../clock";
import { fmtCountdown } from "../format";
import { startTicker } from "../ticker";
import { haversineM } from "../location";
import type { Item } from "../types";
import type { Card } from "./card";
import { cameraCardContent, fmtDistance, spokenDistance } from "./camera-card";
import { modeName, modeWord, shortStopName, walkMinText, walkSecondsFor } from "../transit";
import { stopCardContent, stopDisruptions, vehicleCardContent, type TransitCardContext } from "./transit-card";
import { fmtAlt, hazardCardContent, planeCardContent, planeId, shipCardContent, shipTagWord, shipTypeWord } from "./sky-card";
import { DIR_WORDS, HAZARD_NAMES, LEVEL_CHIPS, STATUS_WORDS } from "../hazards";
import type { CardContent } from "./card";

export const MAX_FULL = 20;
export const MAX_TOTAL = 60;
export const NEAR_M = 30;
export const RED_CAP = 3;
export const EXPAND_ZOOM = 17.5;
/** labelled tags allowed before the zoom-in expansion (D-11: only the nearest get labels) */
export const BASE_FULL = 8;
export const CLUSTER_PX = 96;
export const CLUSTER_MAX = 6;
/** vehicle markers rendered at most (D-13); the rest are dropped, soonest arrival kept */
export const MAX_VEHICLES = 8;
/** linear glide between two vehicle positions */
export const GLIDE_MS = 1000;
/** a vehicle move longer than this is a data correction and jumps */
export const JUMP_M = 500;
/** a position older than this fades, and one older than REMOVE_AFTER_S is removed */
export const FADE_AFTER_S = 120;
export const REMOVE_AFTER_S = 180;

/** Moving kinds: render cap, jump threshold, and fade/remove ages from the item's own timestamp. */
interface MoveRule {
  max: number;
  jumpM: number;
  fadeS: number;
  removeS: number;
  tsKey: string;
}
export const MAX_PLANES = 8;
export const MAX_SHIPS = 8;
const MOVE: Record<string, MoveRule> = {
  transit_vehicles: { max: MAX_VEHICLES, jumpM: JUMP_M, fadeS: FADE_AFTER_S, removeS: REMOVE_AFTER_S, tsKey: "pos_ts" },
  planes: { max: MAX_PLANES, jumpM: 20_000, fadeS: 90, removeS: 120, tsKey: "pos_ts" },
  ships: { max: MAX_SHIPS, jumpM: 2000, fadeS: 600, removeS: 1800, tsKey: "seen_ts" },
};

/** CSS max-width of the label chip, used when the real width is not measurable */
export const LABEL_MAX_W = 144;
/** keep labels this far inside the viewport edge (same margin as the card) */
export const LABEL_EDGE = 16;

/** Which side of the icon the label chip goes: left only when right would clip and left fits. */
export function labelSide(x: number, labelW: number, viewportW: number, iconW = 32): "right" | "left" {
  const w = labelW > 0 ? labelW : LABEL_MAX_W;
  const rightEnd = x + iconW / 2 + w;
  const leftStart = x - iconW / 2 - w;
  return rightEnd > viewportW - LABEL_EDGE && leftStart >= LABEL_EDGE ? "left" : "right";
}

/** Shared label-budget priority, lowest first (UI-SPEC "Label Budget"); red guarantees are handled in assignTags. */
export const PRIO = { stop: 0, vehicle: 1, plane: 2, ship: 3, hazard: 4, camera: 5 } as const;
export type Prio = (typeof PRIO)[keyof typeof PRIO];

export type TagIcon =
  | "haz-fire"
  | "haz-flood"
  | "haz-storm"
  | "warn"
  | "cctv"
  | "speed-cam"
  | "redlight-cam"
  | "stop-train"
  | "stop-tram"
  | "stop-bus"
  | "veh-tram"
  | "veh-bus"
  | "plane"
  | "heli"
  | "ship";

export interface TagCand {
  id: string;
  x: number;
  y: number;
  dist: number;
  label: string;
  icon: TagIcon;
  prio: Prio;
  /** severity-3 hazard: one of up to RED_CAP always-labelled red hazards */
  red?: boolean;
}

/** Stop tags are 40px tall, everything else 32px (collision test). */
const STOP_H = 40;

/** Priority first, then within 30 m first (ascending), then the rest by ascending distance. */
export function rankTags(c: TagCand[]): TagCand[] {
  return [...c].sort(
    (a, b) =>
      a.prio - b.prio ||
      (a.dist <= NEAR_M ? 0 : 1) - (b.dist <= NEAR_M ? 0 : 1) ||
      a.dist - b.dist,
  );
}

export function assignTags(
  ranked: TagCand[],
  zoom: number,
  w = 176,
  h = 32,
): { full: Set<string>; red: Set<string>; rendered: TagCand[] } {
  // guarantees: up to RED_CAP red hazards, then up to RED_CAP within-30 m cameras (nearest first)
  const red = new Set<string>();
  let redHaz = 0;
  let redCam = 0;
  for (const c of ranked) {
    if (c.prio === PRIO.hazard && c.red && redHaz < RED_CAP) {
      redHaz++;
      red.add(c.id);
    }
  }
  for (const c of ranked) {
    if (c.prio === PRIO.camera && c.dist <= NEAR_M && redCam < RED_CAP) {
      redCam++;
      red.add(c.id);
    }
  }

  const cap = zoom >= EXPAND_ZOOM ? MAX_FULL : BASE_FULL;
  const full = new Set<string>();
  const boxes: TagCand[] = [];
  // order of take: stops, vehicles, red hazards, red cameras, then planes, ships, hazards, cameras.
  // stops are always labelled, never demoted, and keep their boxes for collision
  for (const c of ranked) {
    if (c.prio !== PRIO.stop) continue;
    full.add(c.id);
    boxes.push(c);
  }
  // vehicles are labelled (their badge is the label), exempt from cap and overlap, at most MAX_VEHICLES
  const vehicles = new Set<string>();
  for (const c of ranked) {
    if (c.prio !== PRIO.vehicle || vehicles.size >= MAX_VEHICLES) continue;
    vehicles.add(c.id);
    full.add(c.id);
    boxes.push(c);
  }
  // red hazards, then red cameras: always labelled and exempt from cap and overlap (D-13, WR-W6)
  for (const kind of [PRIO.hazard, PRIO.camera]) {
    for (const c of ranked) {
      if (c.prio !== kind || !red.has(c.id)) continue;
      full.add(c.id);
      boxes.push(c);
    }
  }
  for (const c of ranked) {
    if (c.prio === PRIO.stop || c.prio === PRIO.vehicle || red.has(c.id)) continue;
    if (full.size >= cap) continue;
    // a lower-ranked label that would overlap a kept one is demoted to a compact icon
    if (
      boxes.some(
        (b) =>
          Math.abs(b.x - c.x) < w &&
          Math.abs(b.y - c.y) < (b.prio === PRIO.stop || c.prio === PRIO.stop ? STOP_H : h),
      )
    ) {
      continue;
    }
    full.add(c.id);
    boxes.push(c);
  }

  // dense compact clusters: at most CLUSTER_MAX within CLUSTER_PX of each other, nearest first
  const kept: TagCand[] = [];
  const keptCompact: TagCand[] = [];
  for (const c of ranked) {
    if (c.prio === PRIO.vehicle && !vehicles.has(c.id)) continue;
    if (full.has(c.id)) {
      kept.push(c);
      continue;
    }
    const near = keptCompact.filter((k) => Math.hypot(k.x - c.x, k.y - c.y) <= CLUSTER_PX).length;
    if (near >= CLUSTER_MAX) continue;
    keptCompact.push(c);
    kept.push(c);
  }
  return { full, red, rendered: kept.slice(0, MAX_TOTAL) };
}

const NS = "http://www.w3.org/2000/svg";
const DEBOUNCE_MS = 100;

export interface MarkerLike {
  setLngLat(l: [number, number]): MarkerLike;
  addTo(map: never): MarkerLike;
  remove(): MarkerLike;
}

export interface TagMapLike {
  project(l: [number, number]): { x: number; y: number };
  getZoom(): number;
  on(ev: string, fn: () => void): unknown;
}

export interface TagLayerDeps {
  map: TagMapLike;
  card: Card;
  createMarker(el: HTMLElement): MarkerLike;
  viewportWidth?(): number;
  reducedMotion?: boolean;
}

interface Entry {
  item: Item;
  el: HTMLElement;
  marker: MarkerLike;
  lngLat: [number, number];
  dist: number;
  walkS: number;
  added: boolean;
  metaEl: HTMLElement | null;
  /** vehicle: badge element and the position shown while a glide runs */
  badgeEl?: HTMLElement | null;
  shown?: [number, number];
  /** vehicle: what the aria-label was last written for (item, state and minute, WR-W8) */
  labelKey?: string;
  labelItem?: Item;
}

interface Glide {
  from: [number, number];
  to: [number, number];
  start: number;
}

interface KindDesc {
  prio: Prio;
  icon(item: Item): TagIcon;
  /** `approx`: the origin is a saved place, so hazard distances are whole km (T-05-04-04) */
  spoken(item: Item, dist: number, walkS: number, approx?: boolean): string;
  cardContent(
    item: Item,
    dist: number,
    walkS: number,
    ctx: TransitCardContext | null,
    nowMs: number,
    approx?: boolean,
  ): CardContent;
}

function stopMode(item: Item): "train" | "tram" | "bus" {
  const m = item.detail?.["mode"];
  return modeWord(typeof m === "string" ? m : item.group);
}

const CAMERA_DESC: KindDesc = {
  prio: PRIO.camera,
  icon: (item) => iconFor(item.group),
  spoken: (item, dist) => `${spokenType(item.group)}, ${spokenDistance(dist)} away`,
  cardContent: (item, dist) => cameraCardContent(item, dist),
};

const STOP_DESC: KindDesc = {
  prio: PRIO.stop,
  icon: (item) => `stop-${stopMode(item)}` as TagIcon,
  spoken: (item, dist, walkS) => {
    const mode = stopMode(item);
    const noun = mode === "train" ? "station" : "stop";
    const mins = Math.max(1, Math.ceil(walkS / 60));
    return `${modeName(mode)} ${noun}, ${item.name}, ${spokenDistance(dist)} away, ${mins} ${mins === 1 ? "minute" : "minutes"} walk`;
  },
  cardContent: (item, dist, walkS, ctx, nowMs) => stopCardContent(item, dist, walkS, ctx, nowMs),
};

function vehMode(item: Item): "tram" | "bus" {
  const m = item.detail?.["mode"];
  return m === "bus" ? "bus" : "tram";
}

function vehRoute(item: Item): string {
  const r = item.detail?.["route_number"];
  return typeof r === "string" || typeof r === "number" ? String(r).trim().slice(0, 6) : "";
}

function isEst(item: Item): boolean {
  return item.detail?.["pos_src"] === "est";
}

function vehEta(item: Item): number {
  const e = item.detail?.["eta_ts"];
  return typeof e === "number" ? e : item.target_ts ?? Infinity;
}

function vehPosTs(item: Item): number | null {
  const t = item.detail?.["pos_ts"];
  return typeof t === "number" && Number.isFinite(t) ? t : null;
}

function vehSpoken(item: Item, nowMs: number): string {
  const d = item.detail ?? {};
  const dest = typeof d["destination"] === "string" ? d["destination"].trim() : "";
  const stop = shortStopName(typeof d["heading_stop_name"] === "string" ? d["heading_stop_name"] : "");
  const eta = vehEta(item);
  const left = Number.isFinite(eta) ? fmtCountdown(eta - nowMs / 1000) : "";
  let t = `${modeName(vehMode(item))} ${vehRoute(item)}${dest ? ` to ${dest}` : ""}`;
  if (stop && left) t += `, arrives at ${stop} in ${left}`;
  if (isEst(item)) t += ", estimated position";
  return t;
}

const VEHICLE_DESC: KindDesc = {
  prio: PRIO.vehicle,
  icon: (item) => `veh-${vehMode(item)}` as TagIcon,
  spoken: (item) => vehSpoken(item, nowMs()),
  cardContent: (item, _dist, _walkS, _ctx, now) => vehicleCardContent(item, now),
};

const HAZ_ICONS: Record<string, TagIcon> = {
  bushfire: "haz-fire", grass_fire: "haz-fire", structure_fire: "haz-fire", vehicle_fire: "haz-fire",
  fire: "haz-fire", planned_burn: "haz-fire", flood: "haz-flood", storm: "haz-storm", gale: "haz-storm",
  weather: "haz-storm",
};

function hazName(item: Item): string {
  return HAZARD_NAMES[String(item.detail?.["kind"])] ?? "Incident";
}

function isRedHazard(item: Item): boolean {
  return item.severity === 3 && item.detail?.["planned"] !== true;
}

const HAZARD_DESC: KindDesc = {
  prio: PRIO.hazard,
  icon: (item) => HAZ_ICONS[String(item.detail?.["kind"])] ?? "warn",
  spoken: (item, dist, _walkS, approx) => {
    const d = item.detail ?? {};
    const dir = typeof d["dir"] === "string" ? DIR_WORDS[d["dir"]] : undefined;
    const km = Math.max(1, Math.round(dist / 1000));
    const far = approx ? `about ${km} ${km === 1 ? "kilometre" : "kilometres"}` : `${spokenDistance(dist)}`;
    const where = d["covers"] === true ? "here" : `${far}${dir ? ` ${dir}` : ""}`;
    const level = d["planned"] === true ? "planned" : LEVEL_CHIPS[String(d["level"])]?.text.toLowerCase();
    const tail = level ?? STATUS_WORDS[String(d["status"])];
    return `${hazName(item)}, ${where}${tail ? `, ${tail}` : ""}`;
  },
  cardContent: (item, _dist, _walkS, _ctx, now, approx) => hazardCardContent(item, now, approx === true),
};

/** Feed names from the summary items (adsb.lol / adsb.fi, the AIS source), kept for the cards. */
const skySource: { plane: string | null; ship: string | null } = { plane: null, ship: null };

const isHeli = (item: Item) => item.detail?.["heli"] === true;
const numOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function skyWhere(item: Item, dist: number): string {
  const dir = item.detail?.["dir"];
  const dirWord = typeof dir === "string" ? DIR_WORDS[dir] : undefined;
  return `${spokenDistance(dist)}${dirWord ? ` ${dirWord}` : ""}`;
}

const PLANE_DESC: KindDesc = {
  prio: PRIO.plane,
  icon: (item) => (isHeli(item) ? "heli" : "plane"),
  spoken: (item, dist) => {
    const alt = numOf(item.detail?.["alt_m"]);
    const altText = alt === null ? "" : `, ${Math.round(alt)} metres`;
    return `${isHeli(item) ? "Helicopter" : "Aircraft"} ${planeId(item.detail ?? {})}${altText}, ${skyWhere(item, dist)}`;
  },
  cardContent: (item, _dist, _walkS, _ctx, now) => planeCardContent(item, now, skySource.plane),
};

function shipLabel(item: Item): string {
  const n = item.detail?.["name"];
  return (typeof n === "string" ? n.trim().slice(0, 20) : "") || shipTagWord(item.detail?.["type_code"]);
}

const SHIP_DESC: KindDesc = {
  prio: PRIO.ship,
  icon: () => "ship",
  spoken: (item, dist) => {
    const seen = numOf(item.detail?.["seen_ts"]);
    const mins = seen === null ? null : Math.max(0, Math.floor((nowMs() / 1000 - seen) / 60));
    const tail = mins === null ? "" : mins === 0 ? ", last seen just now" : `, last seen ${mins} ${mins === 1 ? "minute" : "minutes"} ago`;
    const word = shipTypeWord(item.detail?.["type_code"]);
    return `${shipLabel(item)}, ${word}, ${skyWhere(item, dist)}${tail}`;
  },
  cardContent: (item, _dist, _walkS, _ctx, now) => shipCardContent(item, now, skySource.ship),
};

function descFor(item: Item): KindDesc {
  if (item.layer === "hazards") return HAZARD_DESC;
  if (item.layer === "planes") return PLANE_DESC;
  if (item.layer === "ships") return SHIP_DESC;
  return item.layer === "transit_stops" ? STOP_DESC : item.layer === "transit_vehicles" ? VEHICLE_DESC : CAMERA_DESC;
}

function stopMeta(dist: number, walkS: number): string {
  return `${fmtDistance(dist)} · ${walkMinText(walkS)}`;
}

interface Located {
  item: Item;
  lngLat: [number, number];
}

function iconFor(group: string): TagIcon {
  return group === "speed" ? "speed-cam" : group === "redlight" ? "redlight-cam" : "cctv";
}

function spokenType(group: string): string {
  if (group === "guard") return "Guard post";
  return group === "speed" ? "Speed camera" : group === "redlight" ? "Red-light camera" : "CCTV camera";
}

function lonLat(c: unknown): [number, number] | null {
  if (!Array.isArray(c)) return null;
  const [lon, lat] = c as unknown[];
  if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) {
    return null;
  }
  return [lon, lat];
}

/** The tag position: a Point geom, or for a polygon-only hazard the server's `detail.label_pt`. */
export function pointOf(item: Item): [number, number] | null {
  const g = item.geom as { type?: unknown; coordinates?: unknown } | null;
  const p = g && g.type === "Point" ? lonLat(g.coordinates) : null;
  return p ?? (item.layer === "hazards" ? lonLat(item.detail?.["label_pt"]) : null);
}

/** A point the phone knows, "server" (saved place: use detail.distance_m) or null (hide all). */
export type TagOrigin = { lat: number; lon: number } | "server" | null;

/** Floating icon + label tags for positioned items; re-ranks on profile/view change and moveend only. */
export class TagLayer {
  private readonly entries = new Map<string, Entry>();
  private located: Located[] = [];
  private origin: TagOrigin = null;
  private selectedId: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private raf = 0;
  private groupMarked = false;
  private cardCtx: TransitCardContext | null = null;
  private readonly glides = new Map<string, Glide>();
  private glideRaf = 0;
  private stopAgeing: (() => void) | null = null;
  private readonly metas = new WeakMap<HTMLElement, HTMLElement | null>();
  private readonly badges = new WeakMap<HTMLElement, HTMLElement>();

  constructor(private readonly deps: TagLayerDeps) {
    deps.map.on("moveend", () => {
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.reconcile();
      }, DEBOUNCE_MS);
    });
    deps.map.on("move", () => {
      if (!deps.card.isOpen() || this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        deps.card.update();
      });
    });
  }

  /** Positioned (non-summary) camera items; replaces the previous set. */
  update(items: Item[]): void {
    const next: Located[] = [];
    for (const item of items) {
      if (item.detail?.["summary"] === true) {
        const src = item.detail[item.layer === "ships" ? "source_name" : "source"];
        if (item.layer === "planes") skySource.plane = typeof src === "string" ? src : null;
        else if (item.layer === "ships") skySource.ship = typeof src === "string" ? src : null;
      }
      if (item.detail && (item.detail["summary"] === true || item.detail["none"] === true)) continue;
      const lngLat = pointOf(item);
      if (lngLat) next.push({ item, lngLat });
    }
    this.located = next;
    this.reconcile();
  }

  /**
   * Where distances are measured from. gps/search: a point the client knows. "server": a saved
   * place whose coordinates the phone never has, so distances come from the server's
   * detail.distance_m. null hides all tags.
   */
  setOrigin(o: TagOrigin): void {
    this.origin = o;
    this.reconcile();
  }

  private makeEl(item: Item): HTMLElement {
    const el = document.createElement("div");
    el.className = "map-tag";
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    const icon = document.createElement("div");
    icon.className = "tag-icon";
    const svg = document.createElementNS(NS, "svg");
    const use = document.createElementNS(NS, "use");
    use.setAttribute("href", `/icons.svg#${descFor(item).icon(item)}`);
    svg.appendChild(use);
    icon.appendChild(svg);
    if (descFor(item).prio === PRIO.hazard) {
      el.classList.add("hazard");
      if (isRedHazard(item)) el.classList.add("red");
      else if (item.detail?.["planned"] === true) el.classList.add("burn");
    }
    if (descFor(item).prio === PRIO.vehicle) {
      el.classList.add("vehicle");
      const badge = document.createElement("div");
      badge.className = "veh-badge";
      el.append(icon, badge);
      this.metas.set(el, null);
      this.badges.set(el, badge);
      const vid = item.id;
      el.addEventListener("click", () => this.select(vid));
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.select(vid);
        }
      });
      return el;
    }
    const chip = document.createElement("div");
    chip.className = "tag-label";
    let metaEl: HTMLElement | null = null;
    const prio = descFor(item).prio;
    if (prio === PRIO.plane || prio === PRIO.ship) {
      el.classList.add(prio === PRIO.plane ? "plane" : "ship");
      if (isHeli(item)) el.classList.add("heli");
      if (prio === PRIO.plane) {
        const idEl = document.createElement("span");
        idEl.className = "tag-id";
        const altEl = document.createElement("span");
        altEl.className = "tag-alt";
        chip.append(idEl, altEl);
      }
    }
    if (descFor(item).prio === PRIO.stop) {
      el.classList.add("stop");
      const nameEl = document.createElement("span");
      nameEl.className = "stop-name";
      nameEl.textContent = shortStopName(item.name);
      metaEl = document.createElement("span");
      metaEl.className = "stop-meta";
      chip.append(nameEl, metaEl);
    } else if (prio !== PRIO.plane && prio !== PRIO.ship) {
      chip.textContent = prio === PRIO.hazard ? hazName(item) : item.name;
    }
    const tick = document.createElement("div");
    tick.className = "tag-tick";
    el.append(icon, chip, tick);
    const id = item.id;
    this.metas.set(el, metaEl);
    el.addEventListener("click", () => this.select(id));
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.select(id);
      }
    });
    return el;
  }

  private reconcile(): void {
    const { map } = this.deps;
    const o = this.origin;
    if (!o || this.located.length === 0) {
      this.clearAll();
      return;
    }
    const byId = new Map<string, Located>();
    const cands: TagCand[] = [];
    const walks = new Map<string, number>();
    const now = nowMs();
    // moving kinds: drop positions that are too old, keep each kind's cap (vehicles: soonest arrival;
    // planes: helicopters, lowest, nearest; ships: nearest)
    const away = (l: Located) => (o === "server" ? 0 : haversineM(o.lat, o.lon, l.lngLat[1], l.lngLat[0]));
    const byId2 = (a: Located, b: Located) => (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0);
    const order: Record<string, (a: Located, b: Located) => number> = {
      transit_vehicles: (a, b) => vehEta(a.item) - vehEta(b.item),
      planes: (a, b) =>
        Number(isHeli(b.item)) - Number(isHeli(a.item)) ||
        (numOf(a.item.detail?.["alt_m"]) ?? Infinity) - (numOf(b.item.detail?.["alt_m"]) ?? Infinity) ||
        away(a) - away(b) || byId2(a, b),
      ships: (a, b) => away(a) - away(b) || byId2(a, b),
    };
    const moverOk = new Set<string>();
    for (const [layer, rule] of Object.entries(MOVE)) {
      this.located
        .filter((l) => l.item.layer === layer && !this.tooOld(l.item, now))
        .sort(order[layer])
        .slice(0, rule.max)
        .forEach((l) => moverOk.add(l.item.id));
    }
    for (const l of this.located) {
      const isVeh = l.item.layer in MOVE;
      if (isVeh && !moverOk.has(l.item.id)) continue;
      byId.set(l.item.id, l);
      let dist: number;
      let walkS: number;
      if (isVeh) {
        dist = o === "server" ? 0 : haversineM(o.lat, o.lon, l.lngLat[1], l.lngLat[0]);
        walkS = 0;
      } else if (l.item.layer === "hazards") {
        // the server measured to the nearest part of the area, which a tag point cannot show
        const dm = Number(l.item.detail?.["dist_m"]);
        dist = Number.isFinite(dm) ? dm : o === "server" ? 0 : haversineM(o.lat, o.lon, l.lngLat[1], l.lngLat[0]);
        walkS = 0;
      } else if (o === "server") {
        dist = Number(l.item.detail?.["distance_m"]);
        if (!Number.isFinite(dist)) continue;
        const ws = Number(l.item.detail?.["walk_s"]);
        walkS = Number.isFinite(ws) ? ws : walkSecondsFor(dist);
      } else {
        dist = haversineM(o.lat, o.lon, l.lngLat[1], l.lngLat[0]);
        walkS = walkSecondsFor(dist);
      }
      walks.set(l.item.id, walkS);
      const desc = descFor(l.item);
      const p = map.project(l.lngLat);
      cands.push({
        id: l.item.id,
        x: p.x,
        y: p.y,
        dist,
        label: desc.prio === PRIO.hazard ? hazName(l.item) : l.item.name,
        icon: desc.icon(l.item),
        prio: desc.prio,
        ...(isRedHazard(l.item) && desc.prio === PRIO.hazard ? { red: true } : {}),
      });
    }
    const { full, red, rendered } = assignTags(rankTags(cands), map.getZoom());
    const keep = new Set<string>();
    for (const c of rendered) {
      const l = byId.get(c.id);
      if (!l) continue;
      keep.add(c.id);
      const walkS = walks.get(c.id) ?? 0;
      let e = this.entries.get(c.id);
      if (!e) {
        const el = this.makeEl(l.item);
        const marker = this.deps.createMarker(el).setLngLat(l.lngLat);
        e = {
          item: l.item, el, marker, lngLat: l.lngLat, dist: c.dist, walkS, added: false,
          metaEl: this.metas.get(el) ?? null,
        };
        this.entries.set(c.id, e);
      }
      const prevItem = e.item;
      e.item = l.item;
      e.dist = c.dist;
      e.walkS = walkS;
      const desc = descFor(l.item);
      if (l.item.layer in MOVE) {
        const moved = this.syncVehicle(e, l.lngLat, now);
        // a new ETA, LIVE/SCHED or heading stop at the same position still refreshes the open card (WR-W7)
        if (!moved && prevItem !== l.item && c.id === this.selectedId && this.deps.card.isOpen()) {
          this.deps.card.replace(desc.cardContent(e.item, e.dist, 0, null, nowMs()));
        }
      }
      if (!e.added) {
        e.marker.addTo(map as never);
        e.added = true;
        this.markGroup(e.el);
      }
      if (desc.prio === PRIO.vehicle) {
        e.el.classList.add("full");
        e.el.classList.remove("compact", "near", "flip");
        this.applyVehicleLook(e, now);
        continue;
      }
      const isFull = full.has(c.id);
      e.el.classList.toggle("full", isFull);
      e.el.classList.toggle("compact", !isFull);
      e.el.classList.toggle("near", desc.prio === PRIO.camera && red.has(c.id));
      if (isFull) {
        const chip = e.el.querySelector<HTMLElement>(".tag-label");
        const vw = this.deps.viewportWidth ? this.deps.viewportWidth() : window.innerWidth;
        e.el.classList.toggle("flip", labelSide(c.x, chip?.offsetWidth ?? 0, vw, desc.prio === PRIO.stop ? STOP_H : 32) === "left");
      } else {
        e.el.classList.remove("flip");
      }
      if (e.metaEl) {
        const meta = stopMeta(c.dist, walkS);
        if (e.metaEl.textContent !== meta) e.metaEl.textContent = meta;
      }
      if (l.item.layer in MOVE) this.applySkyLook(e, now);
      this.applyBadge(e);
    }
    for (const [id, e] of this.entries) {
      if (keep.has(id)) continue;
      this.dropEntry(id, e);
    }
    this.syncAgeing();
  }

  private tooOld(item: Item, now: number): boolean {
    const rule = MOVE[item.layer];
    const t = rule ? numOf(item.detail?.[rule.tsKey]) : null;
    return rule !== undefined && t !== null && now / 1000 - t >= rule.removeS;
  }

  /** Plane and ship label text, plane rotation and the fading class. */
  private applySkyLook(e: Entry, now: number): void {
    const rule = MOVE[e.item.layer];
    if (!rule || e.item.layer === "transit_vehicles") return;
    const set = (el: Element | null, t: string) => {
      if (el && el.textContent !== t) el.textContent = t;
    };
    const d = e.item.detail ?? {};
    if (e.item.layer === "planes") {
      const alt = numOf(d["alt_m"]);
      set(e.el.querySelector(".tag-id"), planeId(d));
      set(e.el.querySelector(".tag-alt"), alt === null ? "" : ` · ${fmtAlt(alt)}`);
      const svg = e.el.querySelector<SVGElement>(".tag-icon svg");
      const track = numOf(d["track"]);
      if (svg) {
        if (!isHeli(e.item) && track !== null) svg.style.setProperty("--rot", `${track}deg`);
        else svg.style.removeProperty("--rot");
      }
    } else {
      set(e.el.querySelector(".tag-label"), shipLabel(e.item));
    }
    const t = numOf(d[rule.tsKey]);
    e.el.classList.toggle("fading", t !== null && now / 1000 - t > rule.fadeS);
  }

  private dropEntry(id: string, e: Entry): void {
    if (id === this.selectedId) this.deps.card.close();
    this.glides.delete(id);
    e.marker.remove();
    this.entries.delete(id);
  }

  /** Badge text, estimated class, fading class and aria-label of a vehicle marker. */
  private applyVehicleLook(e: Entry, now: number): void {
    const est = isEst(e.item);
    const badge = e.badgeEl;
    if (badge) {
      const text = `${est ? "~" : ""}${vehRoute(e.item)}`;
      if (badge.textContent !== text) badge.textContent = text;
    }
    e.el.classList.toggle("est", est);
    const t = vehPosTs(e.item);
    const fading = t !== null && now / 1000 - t > FADE_AFTER_S;
    e.el.classList.toggle("fading", fading);
    // the label holds a seconds countdown: rewrite it only on a new item, a state change or a new
    // minute, so VoiceOver is not re-announcing a focused marker every second (WR-W8)
    const key = `${Math.floor(now / 60_000)}|${est}|${fading}`;
    if (e.labelItem !== e.item || e.labelKey !== key) {
      e.el.setAttribute("aria-label", vehSpoken(e.item, now));
      e.labelItem = e.item;
      e.labelKey = key;
    }
  }

  /**
   * Set up a new vehicle entry's badge, or move an existing one (glide, or jump when far or
   * reduced motion). True when it moved (the move already refreshed an open card).
   */
  private syncVehicle(e: Entry, to: [number, number], now: number): boolean {
    void now;
    if (!e.badgeEl) e.badgeEl = this.badges.get(e.el) ?? null;
    if (e.shown === undefined) e.shown = e.lngLat;
    if (to[0] === e.lngLat[0] && to[1] === e.lngLat[1]) return false;
    const from = e.shown;
    e.lngLat = to;
    this.moveVehicle(e, from, to);
    return true;
  }

  private moveVehicle(e: Entry, from: [number, number], to: [number, number]): void {
    const id = e.item.id;
    const far = haversineM(from[1], from[0], to[1], to[0]) > (MOVE[e.item.layer]?.jumpM ?? JUMP_M);
    if (far || this.deps.reducedMotion) {
      this.glides.delete(id);
      e.shown = to;
      e.marker.setLngLat(to);
    } else {
      this.glides.set(id, { from, to, start: performance.now() });
      this.scheduleGlide();
    }
    if (id === this.selectedId && this.deps.card.isOpen()) {
      this.deps.card.replace(descFor(e.item).cardContent(e.item, e.dist, 0, null, nowMs()));
      this.deps.card.update();
    }
  }

  private scheduleGlide(): void {
    if (this.glideRaf || this.glides.size === 0) return;
    this.glideRaf = requestAnimationFrame(() => {
      this.glideRaf = 0;
      const t = performance.now();
      for (const [id, g] of this.glides) {
        const e = this.entries.get(id);
        if (!e) {
          this.glides.delete(id);
          continue;
        }
        const k = Math.min(1, (t - g.start) / GLIDE_MS);
        const pos: [number, number] =
          k >= 1 ? g.to : [g.from[0] + (g.to[0] - g.from[0]) * k, g.from[1] + (g.to[1] - g.from[1]) * k];
        e.shown = pos;
        e.marker.setLngLat(pos);
        if (k >= 1) this.glides.delete(id);
      }
      if (this.selectedId !== null && this.deps.card.isOpen()) this.deps.card.update();
      this.scheduleGlide();
    });
  }

  /** The 1 s ageing ticker runs only while vehicle markers exist. */
  private syncAgeing(): void {
    const any = [...this.entries.values()].some((e) => e.item.layer in MOVE);
    if (any && !this.stopAgeing) {
      // placeholder first: startTicker ticks once synchronously, which re-enters syncAgeing
      this.stopAgeing = () => {};
      const stop = startTicker((now) => this.ageVehicles(now));
      if (this.stopAgeing) this.stopAgeing = stop;
      else stop();
    } else if (!any && this.stopAgeing) {
      this.stopAgeing();
      this.stopAgeing = null;
    }
  }

  private ageVehicles(now: number): void {
    for (const [id, e] of [...this.entries]) {
      if (!(e.item.layer in MOVE)) continue;
      if (this.tooOld(e.item, now)) {
        this.dropEntry(id, e);
        continue;
      }
      if (e.item.layer === "transit_vehicles") this.applyVehicleLook(e, now);
      else this.applySkyLook(e, now);
    }
    this.syncAgeing();
  }

  /** Warning badge and aria suffix for a stop tag from the card context disruptions (D-16, D-17). */
  private applyBadge(e: Entry): void {
    const desc = descFor(e.item);
    let label = desc.spoken(e.item, e.dist, e.walkS, this.origin === "server");
    let warn: 0 | 1 | 3 = 0;
    if (e.item.layer === "transit_stops") {
      const list = stopDisruptions(e.item, this.cardCtx);
      if (list.length > 0) warn = list.some((x) => x.severity === 3) ? 3 : 1;
    }
    const icon = e.el.querySelector<HTMLElement>(".tag-icon");
    const cur = e.el.querySelector<HTMLElement>(".tag-warn");
    if (warn === 0) {
      cur?.remove();
    } else {
      label += warn === 3 ? ", service stopped" : ", disruption";
      const cls = `tag-warn ${warn === 3 ? "stop" : "info"}`;
      if (cur) {
        cur.className = cls;
      } else if (icon) {
        const badge = document.createElement("span");
        badge.className = cls;
        const svg = document.createElementNS(NS, "svg");
        svg.setAttribute("aria-hidden", "true");
        const use = document.createElementNS(NS, "use");
        use.setAttribute("href", "/icons.svg#warn");
        svg.appendChild(use);
        badge.appendChild(svg);
        icon.appendChild(badge);
      }
    }
    e.el.setAttribute("aria-label", label);
  }

  private markGroup(el: HTMLElement): void {
    if (this.groupMarked) return;
    const parent = el.parentElement;
    if (!parent) return;
    parent.setAttribute("role", "group");
    parent.setAttribute("aria-label", "Map tags");
    this.groupMarked = true;
  }

  private clearAll(): void {
    // the Card is shared with the building, YOU and pin cards: close it only when a tag owns it
    if (this.selectedId !== null) {
      this.deps.card.close();
      this.selectedId = null;
    }
    for (const e of this.entries.values()) e.marker.remove();
    this.entries.clear();
    this.glides.clear();
    this.syncAgeing();
  }

  private select(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    const { card } = this.deps;
    const desc = descFor(e.item);
    card.open(e.el, desc.cardContent(e.item, e.dist, e.walkS, this.cardCtx, nowMs(), this.origin === "server"), {
      near: desc.prio === PRIO.camera && e.dist <= NEAR_M,
      onClose: () => {
        e.el.classList.remove("selected");
        if (this.selectedId === id) this.selectedId = null;
      },
    });
    this.selectedId = id;
    e.el.classList.add("selected");
  }

  /** Positions of the rendered tags of one layer (for framing). */
  renderedPoints(layerId: string): Array<[number, number]> {
    return [...this.entries.values()].filter((e) => e.item.layer === layerId).map((e) => e.lngLat);
  }

  /** Open the card for a rendered tag; false when that id has no tag. */
  openById(id: string): boolean {
    if (!this.entries.has(id)) return false;
    this.select(id);
    return true;
  }

  setCardContext(ctx: TransitCardContext | null): void {
    const prev = this.cardCtx;
    this.cardCtx = ctx;
    if (prev?.disruptions !== ctx?.disruptions || prev?.departures !== ctx?.departures) {
      for (const e of this.entries.values()) if (e.item.layer === "transit_stops") this.applyBadge(e);
    }
    const id = this.selectedId;
    if (id === null || !this.deps.card.isOpen()) return;
    const e = this.entries.get(id);
    if (!e || e.item.layer !== "transit_stops") return;
    const desc = descFor(e.item);
    this.deps.card.replace(desc.cardContent(e.item, e.dist, e.walkS, ctx, nowMs()));
  }

  destroy(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.glideRaf) cancelAnimationFrame(this.glideRaf);
    this.glideRaf = 0;
    this.clearAll();
  }
}
