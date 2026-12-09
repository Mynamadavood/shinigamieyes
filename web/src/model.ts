import { fmtApprox, fmtCountdown } from "./format";
import { ageTag, isStale } from "./freshness";
import { hazardRows } from "./hazards";
import { skyRows } from "./sky";
import type { Item, Layer, Profile } from "./types";

export type RowVM = {
  id: string;
  name: string;
  kindTag: string;
  countdownText: string;
  targetMs: number | null;
  display: string | null;
  isFirst: boolean;
  item: Item;
  ageTag: string;
  stale: boolean;
  urgent: boolean;
  redCountdown: boolean;
  transit?: boolean;
  none?: boolean;
  stopId?: number | null;
  live?: boolean | null;
  leaveText?: string;
  missed?: boolean;
  leaveNow?: boolean;
  leaveNowRed?: boolean;
  note?: string;
  warn?: 0 | 1 | 3;
  endRow?: boolean;
  sev?: 0 | 1 | 3;
  band?: string;
  infoOnly?: boolean;
  redBand?: boolean;
  link?: string;
  /** Tail-tier order for status rows (hazards feed); they rank after every other row. */
  tail?: number;
  /** Tappable sky and bay rows (pass sheet, frame planes or ships); the app routes by id. */
  tap?: boolean;
};

/** Only off-origin URL in the client; opened by a user tap, never taken from the payload (T-04-07-01). */
export const WATER_URL = "https://www.melbournewater.com.au/water-and-environment/water-management/water-storage-levels";
const WATER_TOTAL_GL = "1,812";
const FUELS = new Set(["coal", "gas", "wind", "rooftop", "solar", "hydro", "battery", "other"]);
const BANDS = new Set([
  "GOOD", "FAIR", "POOR", "VERY POOR", "EXTREMELY POOR",
  "NO RATING", "MODERATE", "HIGH", "EXTREME", "CATASTROPHIC", "SEVERE", "WARNING", "LOW", "VERY HIGH",
]);
const PCT = /^-?\d{1,3}(\.\d)?%$/;

const URGENT_MS = 900_000;
export const LEAVE_NOW_MS = 60_000;
export const CATCH_GRACE_MS = 30_000;
export const ROWS_PER_STOP = 2;
export const MAX_DEP_ROWS = 6;
export const MAX_END_ROWS = 2;
export const END_WINDOW_MS = 86_400_000;

const RAIN_TAGS: Record<string, string> = {
  rain_start: "rain · forecast, approx",
  rain_end: "rain · raining now · approx",
  raining: "rain · no end in the next 4 h",
};

const fuel = (v: unknown): string => (typeof v === "string" && FUELS.has(v) ? v : "other");
const pctOf = (v: unknown): string => `${Math.round(Number(v) * 100)}%`;

function mixEntries(d: Record<string, unknown>): [string, number][] {
  const m = Array.isArray(d.mix) ? d.mix : [];
  return m
    .filter((e): e is [unknown, number] => Array.isArray(e) && typeof e[1] === "number" && Number.isFinite(e[1]))
    .map((e) => [fuel(e[0]), e[1]]);
}

function gridWaterKind(item: Item, d: Record<string, unknown>): string | null {
  switch (item.id) {
    case "grid:price":
      return "grid · VIC · next price";
    case "grid:solar":
      return "grid · rooftop + farms, of demand";
    case "grid:mix": {
      const m = mixEntries(d);
      if (d.source === "none" || !m.length) return "grid · mix unavailable";
      if (d.partial === true) return `grid · ${m[1] ? `${m[1][0]} ${pctOf(m[1][1])} · ` : ""}partial mix`;
      return ["grid", ...m.slice(1, 3).map((e) => `${e[0]} ${pctOf(e[1])}`)].join(" · ");
    }
    case "water:storage": {
      if (d.unavailable === true) return "water · open Melbourne Water";
      const v = d.volume_gl;
      return typeof v === "number" && Number.isFinite(v)
        ? `water · ${Math.round(v).toLocaleString("en-US")} of ${WATER_TOTAL_GL} GL`
        : "water · Melbourne Water";
    }
  }
  return null;
}

function kindTag(layer: string, detail?: Record<string, unknown> | null, sev = 0): string {
  if (layer === "uv_now" || layer === "uv_window") return "uv";
  if (sev === 3) {
    if (layer === "air") return detail?.source === "epa" ? "air · EPA" : "air · modelled";
    if (layer === "vic_conditions") {
      if (detail?.warning === true) return "asthma · VicEmergency";
      return detail?.band === "SEVERE" ? "asthma · today" : "fire · today";
    }
  }
  if (layer === "weather") return RAIN_TAGS[String(detail?.kind)] ?? "rain";
  return layer;
}

const COND_LAYERS = new Set(["air", "vic_conditions"]);
const sevOf = (n: number): 0 | 1 | 3 => (n >= 3 ? 3 : n >= 1 ? 1 : 0);

/** Loading / unavailable placeholder for a grid or water layer that has no items yet. */
function placeholder(layer: Layer, nowMs: number): RowVM | null {
  if (layer.items.length || (layer.status !== "pending" && layer.status !== "error")) return null;
  const grid = layer.id === "grid";
  const state = layer.status === "pending" ? "loading" : "unavailable";
  const item: Item = {
    id: grid ? "grid:price" : "water:storage", layer: layer.id, group: grid ? "price" : "storage",
    name: grid ? "Spot price" : "Water storage", verb: "now", target_ts: null, kind: "environment", severity: 0,
    detail: { info_only: true }, geom: null, fetched_at: nowMs / 1000, stale_after_s: null, computed: true,
  };
  const link = !grid && state === "unavailable";
  return {
    id: item.id, name: item.name, kindTag: grid ? `grid · ${state}` : link ? "water · open Melbourne Water" : "water · loading",
    countdownText: "--", targetMs: null, display: null, isFirst: false, item, ageTag: "", stale: false, urgent: false,
    redCountdown: false, infoOnly: true, sev: 0, ...(link ? { link: WATER_URL } : {}),
  };
}

export function selectVisible(profile: Profile | null, nowMs: number): RowVM[] {
  if (!profile) return [];
  const best = new Map<string, Item>();
  const status = new Map<string, Layer["status"]>();
  const holders: RowVM[] = [];
  for (const layer of Object.values(profile.layers)) {
    if (layer.id.startsWith("transit_") || layer.id === "hazards") continue; // transitRows() / hazardRows() own these
    if (layer.id === "planes" || layer.id === "satellites" || layer.id === "ships") continue; // skyRows() owns these
    if (layer.id === "grid" || layer.id === "water") {
      const ph = placeholder(layer, nowMs);
      if (ph) holders.push(ph);
    }
    for (const item of layer.items) {
      if (item.geom) continue; // positioned items live on the map (D-14)
      if (item.detail && (item.detail.summary === true || item.detail.readout === true || item.detail.overlay === true)) continue;
      if (COND_LAYERS.has(item.layer) && item.severity < 3) continue; // chips carry normal conditions (D-07)
      const info = item.detail?.info_only === true;
      const expired = item.target_ts !== null && item.target_ts * 1000 <= nowMs;
      // info rows and approx rain rows are held until the next frame replaces them (WR-01-W)
      if (expired && !info && item.detail?.approx !== true) continue;
      const key = `${item.layer}|${item.group}`;
      const cur = best.get(key);
      const curExpired = cur !== undefined && cur.target_ts !== null && cur.target_ts * 1000 <= nowMs;
      if (!cur || (curExpired && !expired) || (curExpired === expired && (item.target_ts ?? Infinity) < (cur.target_ts ?? Infinity))) {
        best.set(key, item);
        status.set(key, layer.status);
      }
    }
  }
  const rows: RowVM[] = [...best.entries()].map(([key, item]) => {
    const stale = isStale(item, status.get(key) ?? "fresh", nowMs);
    const targetMs = item.target_ts === null ? null : item.target_ts * 1000;
    const d = item.detail ?? {};
    const disp = typeof d.display === "string" ? d.display : null;
    const approx = d.approx === true;
    const info = d.info_only === true;
    const sev = sevOf(item.severity);
    const noUrgent = approx || info || COND_LAYERS.has(item.layer); // D-08, D-24: never the generic red
    const countdown = (): string => (approx ? fmtApprox : fmtCountdown)(((targetMs as number) - nowMs) / 1000);
    let countdownText = targetMs === null ? (disp ?? "") : countdown();
    if (info && targetMs !== null && targetMs <= nowMs) countdownText = "--";
    const approxPassed = approx && targetMs !== null && targetMs <= nowMs;
    if (approxPassed) countdownText = "now"; // text swap, never the expiry pulse (UI-SPEC rain rows)
    const tag = gridWaterKind(item, d);
    if (item.id === "grid:mix") {
      const m = mixEntries(d);
      countdownText = d.source === "none" || !m.length ? "--" : `${m[0][0]} ${pctOf(m[0][1])}`;
    } else if (item.id === "grid:solar" || item.id === "water:storage") {
      countdownText = disp !== null && PCT.test(disp) ? disp : "--";
    }
    const vm: RowVM = {
      id: item.id,
      name: item.id === "water:storage" && d.unavailable === true ? "Water storage" : item.name,
      kindTag: approxPassed ? (d.kind === "rain_start" ? RAIN_TAGS.rain_end : "rain · approx") : tag ?? kindTag(item.layer, item.detail, sev),
      countdownText,
      targetMs: approxPassed ? null : targetMs,
      display: disp,
      isFirst: false,
      item,
      ageTag: ageTag(item, nowMs),
      stale,
      urgent: !noUrgent && !stale && targetMs !== null && targetMs - nowMs > 0 && targetMs - nowMs < URGENT_MS,
      redCountdown: false,
      sev,
    };
    if (info) vm.infoOnly = true;
    if (item.id === "water:storage" && d.unavailable === true) {
      vm.countdownText = "--";
      vm.link = WATER_URL;
    }
    const band = d.band;
    if (typeof band === "string" && BANDS.has(band) && (COND_LAYERS.has(item.layer) || item.layer === "uv_now")) vm.band = band;
    if (sev === 3 && COND_LAYERS.has(item.layer)) {
      if (item.layer === "air") vm.countdownText = disp ?? "--";
      else if (d.warning === true) vm.countdownText = "now";
    }
    return vm;
  });
  rows.sort((x, y) => (x.targetMs ?? Infinity) - (y.targetMs ?? Infinity));
  rows.push(...holders);
  const soonestUrgent = rows.find((r) => r.urgent);
  if (soonestUrgent) soonestUrgent.redCountdown = true;
  const first = rows.find((r) => r.targetMs !== null);
  if (first) first.isFirst = true;
  const tRows = transitRows(profile, nowMs);
  if (tRows.some((r) => r.leaveNowRed)) for (const r of rows) r.redCountdown = false;
  return [...rows, ...hazardRows(profile, nowMs), ...skyRows(profile, nowMs), ...tRows];
}

export type TransitStatus = "loading" | "PTV key not set" | "unavailable" | "no services listed";

function isSummary(i: Item): boolean {
  return !!i.detail && i.detail.summary === true;
}

/** Status text for the single Departures row, or null when no stops exist. */
export function transitStatusText(profile: Profile): TransitStatus | null {
  const stops = profile.layers["transit_stops"];
  if (!stops) return null;
  if (!stops.items.some((i) => i.geom && !isSummary(i))) return null;
  const summary = stops.items.find(isSummary);
  if (summary && summary.detail && summary.detail.ptv === "no_key") return "PTV key not set";
  const deps = profile.layers["transit_departures"];
  if (!deps || deps.status === "pending") return "loading";
  if (deps.status === "error") return "unavailable";
  return "no services listed";
}

/** Transit drawer rows: none-nearby rows and the departures status row. Never urgent, never red. */
export function transitRows(profile: Profile, nowMs: number): RowVM[] {
  const stops = profile.layers["transit_stops"];
  if (!stops) return [];
  const out: RowVM[] = [];
  const base = (id: string, name: string, tag: string, item: Item, extra: Partial<RowVM>): RowVM => ({
    id, name, kindTag: tag, countdownText: "--", targetMs: null, display: null, isFirst: false, item,
    ageTag: ageTag(item, nowMs), stale: false, urgent: false, redCountdown: false, transit: true, ...extra,
  });
  for (const item of stops.items) {
    if (!item.detail || item.detail.none !== true) continue;
    const mode = String(item.detail.mode ?? "");
    out.push(base(`transit:${item.id}`, item.name, `${mode} · none nearby`, item, { none: true, stopId: null }));
  }
  const depRows = departureRows(profile, nowMs);
  applyWarnings(depRows, profile);
  out.push(...depRows);
  const text = depRows.length ? null : transitStatusText(profile);
  if (text) {
    const item = stops.items.find((i) => i.geom && !isSummary(i)) ?? stops.items[0];
    out.push(base("transit:status", "Departures", text, item, { stopId: null }));
  }
  out.push(...endRows(profile, nowMs));
  return out;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function noteFor(d: Record<string, unknown>, live: boolean): string {
  const parts: string[] = [];
  const plat = str(d.platform);
  if (plat) parts.push(d.at_platform === true ? `at plat ${plat}` : `plat ${plat}`);
  const delay = typeof d.delay_s === "number" ? d.delay_s : null;
  if (live && delay !== null) {
    if (delay >= 60) parts.push(`delayed ${Math.round(delay / 60)} min`);
    else if (delay <= -60) parts.push(`${Math.round(-delay / 60)} min early`);
  }
  return parts.join(" · ");
}

/** One catchable departure row per stop and direction group (D-06, D-08, D-09, D-10). */
function departureRows(profile: Profile, nowMs: number): RowVM[] {
  const layer = profile.layers["transit_departures"];
  if (!layer) return [];
  const groups = new Map<string, Item[]>();
  for (const item of layer.items) {
    if (isSummary(item) || item.target_ts === null || !item.detail) continue;
    if (item.target_ts * 1000 <= nowMs - 120_000) continue;
    const arr = groups.get(item.group);
    if (arr) arr.push(item);
    else groups.set(item.group, [item]);
  }
  const leaveOf = (it: Item): number =>
    (it.target_ts as number) * 1000 - Number((it.detail as Record<string, unknown>).walk_s ?? 0) * 1000 - nowMs;
  type Cand = { vm: RowVM; leaveIn: number };
  const cands: Cand[] = [];
  for (const [group, items] of groups) {
    const live = items
      .filter((i) => (i.detail as Record<string, unknown>).cancelled !== true)
      .sort((a, b) => (a.target_ts as number) - (b.target_ts as number));
    if (!live.length) continue;
    let pick = live.find((i) => leaveOf(i) > -CATCH_GRACE_MS);
    const missed = !pick;
    if (!pick) pick = live[0];
    const d = pick.detail as Record<string, unknown>;
    const leaveIn = leaveOf(pick);
    const targetMs = (pick.target_ts as number) * 1000;
    const stale = isStale(pick, layer.status, nowMs);
    const age = ageTag(pick, nowMs);
    const isLive = d.live === true;
    let leaveText = missed ? "too late to catch" : `leave in ${fmtCountdown(Math.max(0, leaveIn) / 1000)}`;
    if (stale) leaveText += ` · ${age}`;
    const vm: RowVM = {
      id: `transit:${group}`, name: pick.name, kindTag: `${str(d.mode)} · ${isLive ? "LIVE" : "SCHED"}`,
      countdownText: fmtCountdown((targetMs - nowMs) / 1000), targetMs, display: null, isFirst: false, item: pick,
      ageTag: age, stale, urgent: false, redCountdown: false, transit: true,
      stopId: typeof d.stop_id === "number" ? d.stop_id : null,
      live: isLive, leaveText, missed, leaveNow: false, leaveNowRed: false, note: noteFor(d, isLive),
    };
    cands.push({ vm, leaveIn });
  }
  const rank = (a: Cand, b: Cand): number =>
    Number(a.vm.missed) - Number(b.vm.missed) || (a.vm.targetMs as number) - (b.vm.targetMs as number);
  cands.sort(rank);
  const perStop = new Map<number | null | undefined, number>();
  const kept: Cand[] = [];
  for (const c of cands) {
    const n = perStop.get(c.vm.stopId) ?? 0;
    if (n >= ROWS_PER_STOP) continue;
    perStop.set(c.vm.stopId, n + 1);
    kept.push(c);
    if (kept.length >= MAX_DEP_ROWS) break;
  }
  const inWindow = kept.filter((c) => !c.vm.missed && !c.vm.stale && c.leaveIn <= LEAVE_NOW_MS && c.leaveIn > -CATCH_GRACE_MS);
  inWindow.forEach((c, i) => {
    c.vm.leaveNow = true;
    c.vm.leaveNowRed = i === 0;
    c.vm.leaveText = i === 0 ? "LEAVE NOW" : "leave now";
  });
  return kept.map((c) => c.vm);
}

function nums(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : [];
}

function disruptionItems(profile: Profile): Item[] {
  const layer = profile.layers["transit_disruptions"];
  if (!layer) return [];
  return layer.items.filter((i) => !!i.detail && !isSummary(i));
}

/** Mark departure rows hit by a shown disruption: 1 info, 3 service-stopping; highest wins (D-16, D-17). */
function applyWarnings(rows: RowVM[], profile: Profile): void {
  const dis = disruptionItems(profile);
  for (const r of rows) {
    r.warn = 0;
    if (!dis.length) continue;
    const d = r.item.detail as Record<string, unknown>;
    const routeId = typeof d.route_id === "number" ? d.route_id : null;
    const stopId = typeof d.stop_id === "number" ? d.stop_id : null;
    const ids = nums(d.disruption_ids);
    let warn: 0 | 1 | 3 = 0;
    for (const x of dis) {
      const xd = x.detail as Record<string, unknown>;
      const hit =
        (routeId !== null && nums(xd.route_ids).includes(routeId)) ||
        (stopId !== null && nums(xd.stop_ids).includes(stopId)) ||
        (typeof xd.disruption_id === "number" && ids.includes(xd.disruption_id));
      if (!hit) continue;
      const w: 1 | 3 = x.severity === 3 ? 3 : 1;
      if (w > warn) warn = w;
    }
    r.warn = warn;
  }
}

function endName(d: Record<string, unknown>): string {
  const labels = Array.isArray(d.route_labels) ? d.route_labels : [];
  const modes = Array.isArray(d.modes) ? d.modes : [];
  const label = typeof labels[0] === "string" ? labels[0] : "";
  const m = label.match(/^\s*([A-Za-z]+)/);
  const word = (m ? m[1] : typeof modes[0] === "string" ? modes[0] : "").toLowerCase();
  const mode = word ? word.charAt(0).toUpperCase() + word.slice(1) : "Transit";
  const num = label.match(/\d+/);
  return `${mode}${num ? ` ${num[0]}` : ""} disruption`;
}

/** Up to MAX_END_ROWS countdown rows for disruptions ending within 24 h (D-16). Never red, never urgent. */
function endRows(profile: Profile, nowMs: number): RowVM[] {
  const out: RowVM[] = [];
  for (const item of disruptionItems(profile)) {
    if (item.target_ts === null) continue;
    const targetMs = item.target_ts * 1000;
    const left = targetMs - nowMs;
    if (left <= 0 || left > END_WINDOW_MS) continue;
    const d = item.detail as Record<string, unknown>;
    out.push({
      id: `transit-end:${String(d.disruption_id ?? item.id)}`, name: endName(d), kindTag: "disruption · ends",
      countdownText: fmtCountdown(left / 1000), targetMs, display: null, isFirst: false, item,
      ageTag: ageTag(item, nowMs), stale: false, urgent: false, redCountdown: false, transit: true,
      endRow: true, stopId: null,
    });
  }
  out.sort((a, b) => (a.targetMs as number) - (b.targetMs as number));
  return out.slice(0, MAX_END_ROWS);
}
