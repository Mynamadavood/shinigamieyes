import { fmtCountdown } from "./format";
import { ageTag, isStale } from "./freshness";
import { DIR_WORDS } from "./hazards";
import { fmtDistance } from "./map/camera-card";
import { fmtAlt, shipTagWord } from "./map/sky-card";
import type { RowVM } from "./model";
import type { Item, Layer, Profile } from "./types";

/** Closed table: an unknown satellite id from the server is skipped (T-05-12-01). */
export const SAT_NAMES: Record<string, string> = { iss: "ISS", tiangong: "Tiangong", hubble: "Hubble" };

export interface Pass {
  start_ts: number;
  end_ts: number;
  dir: string;
  end_dir: string | null;
  max_el: number;
  duration_s: number;
}

export interface PassSheetRow {
  sat: string;
  name: string;
  startMs: number;
  endMs: number;
  inProgress: boolean;
  line2: string;
  line3: string;
}

const SOON_MS = 1_800_000;
const mel = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const dirOf = (v: unknown): string | null => (typeof v === "string" && v in DIR_WORDS ? v : null);

function asPass(v: unknown): Pass | null {
  if (!v || typeof v !== "object") return null;
  const d = v as Record<string, unknown>;
  const s = num(d.start_ts);
  const e = num(d.end_ts);
  const dir = dirOf(d.dir);
  if (s === null || e === null || dir === null) return null;
  return {
    start_ts: s, end_ts: e, dir, end_dir: dirOf(d.end_dir),
    max_el: Math.round(num(d.max_el) ?? 0), duration_s: num(d.duration_s) ?? e - s,
  };
}

/** Passes of one satellite item (server sends up to 3), not yet over, soonest first. */
function livePasses(item: Item, nowMs: number): Pass[] {
  const d = item.detail ?? {};
  const raw = [d, ...(Array.isArray(d.passes) ? d.passes : [])];
  const seen = new Set<number>();
  const out: Pass[] = [];
  for (const r of raw) {
    const p = asPass(r);
    if (!p || p.end_ts * 1000 <= nowMs || seen.has(p.start_ts)) continue;
    seen.add(p.start_ts);
    out.push(p);
  }
  return out.sort((a, b) => a.start_ts - b.start_ts).slice(0, 3);
}

const satOf = (item: Item): string | null => {
  const s = item.detail?.sat;
  return typeof s === "string" && s in SAT_NAMES ? s : null;
};

const mins = (p: Pass): number => Math.max(1, Math.round(p.duration_s / 60));

function base(item: Item, nowMs: number, layer: Layer): RowVM {
  return {
    id: item.id, name: item.name, kindTag: "", countdownText: "--", targetMs: null, display: null, isFirst: false,
    item: { ...item, severity: 0 }, ageTag: ageTag(item, nowMs), stale: isStale(item, layer.status, nowMs),
    urgent: false, redCountdown: false, sev: 0, infoOnly: true,
  };
}

function passRow(item: Item, layer: Layer, nowMs: number): RowVM | null {
  const sat = satOf(item);
  if (!sat) return null;
  const p = livePasses(item, nowMs)[0];
  if (!p) return null;
  const now = p.start_ts * 1000 <= nowMs;
  const name = SAT_NAMES[sat];
  const vm = base(item, nowMs, layer);
  vm.id = item.id;
  vm.name = now ? `${name} visible now · look ${p.dir}` : `${name} visible · look ${p.dir}`;
  vm.targetMs = (now ? p.end_ts : p.start_ts) * 1000;
  vm.countdownText = fmtCountdown((vm.targetMs - nowMs) / 1000);
  vm.kindTag = now ? `sky · passing · max ${p.max_el}°` : `sky · max ${p.max_el}° · ${mins(p)} min long`;
  vm.infoOnly = false;
  vm.tap = true;
  vm.item = { ...vm.item, target_ts: p.start_ts, detail: { ...(item.detail ?? {}), end_ts: p.end_ts } };
  return vm;
}

const STATUS_LINE: Record<string, string> = {
  loading: "sky · loading",
  none: "sky · no visible pass in the next 10 days",
  unavailable: "sky · satellite data unavailable",
};

function statusRow(layer: Layer, nowMs: number): RowVM {
  const item = layer.items.find((i) => i.id === "sky:passes");
  const st = item?.detail?.state ?? (layer.status === "pending" ? "loading" : undefined);
  const key = typeof st === "string" && st in STATUS_LINE ? st : "unavailable";
  const it: Item =
    item ?? {
      id: "sky:passes", layer: "satellites", group: "passes_status", name: "Satellite passes", verb: "status", target_ts: null,
      kind: "environment", severity: 0, detail: { info_only: true, state: key }, geom: null,
      fetched_at: nowMs / 1000, stale_after_s: null, computed: true,
    };
  const vm = base(it, nowMs, layer);
  vm.name = "Satellite passes";
  vm.kindTag = STATUS_LINE[key];
  vm.none = true;
  vm.tail = 2;
  return vm;
}

function satelliteRows(layer: Layer, nowMs: number): RowVM[] {
  const rows = layer.items.map((i) => (i.id.startsWith("sky:pass:") ? passRow(i, layer, nowMs) : null)).filter((r): r is RowVM => r !== null);
  if (rows.length) return rows;
  return [statusRow(layer, nowMs)];
}

function planesRow(layer: Layer, nowMs: number): RowVM | null {
  const item = layer.items.find((i) => i.id === "sky:planes");
  const d = item?.detail ?? {};
  const state = d.state === "ok" || d.state === "loading" || d.state === "unavailable" ? d.state : layer.status === "pending" ? "loading" : "unavailable";
  const it: Item =
    item ?? {
      id: "sky:planes", layer: "planes", group: "planes_summary", name: "Aircraft overhead", verb: "summary", target_ts: null,
      kind: "environment", severity: 0, detail: { summary: true, state }, geom: null, fetched_at: nowMs / 1000,
      stale_after_s: null, computed: true,
    };
  const vm = base(it, nowMs, layer);
  vm.name = "Aircraft overhead";
  const n = num(d.count) ?? 0;
  if (state === "ok" && item) {
    vm.countdownText = String(n);
    const id = typeof d.nearest_id === "string" && d.nearest_id ? d.nearest_id : "";
    const alt = num(d.nearest_alt_m);
    vm.kindTag = n === 0 ? "sky · none listed within 15 km" : `sky · nearest ${id || "aircraft"}${alt !== null ? ` · ${fmtAlt(alt)}` : ""}`;
    vm.tap = n >= 1;
  } else {
    vm.kindTag = state === "loading" ? "sky · loading" : "sky · aircraft feed unavailable";
    vm.none = true;
  }
  return vm;
}

const SHIP_LINE: Record<string, string> = {
  connecting: "bay · connecting",
  source_offline: "bay · ship feed offline",
  no_key: "bay · no AIS key",
};

function shipsRow(layer: Layer, nowMs: number): RowVM | null {
  if (layer.status === "out_of_coverage") return null;
  const item = layer.items.find((i) => i.id === "bay:ships");
  if (!item) return null;
  const d = item.detail ?? {};
  const vm = base(item, nowMs, layer);
  vm.name = "Ships in the bay";
  const st = typeof d.state === "string" ? d.state : "";
  if (st === "ok") {
    const n = num(d.count) ?? 0;
    vm.countdownText = String(n);
    if (n === 0) vm.kindTag = "bay · none heard recently";
    else {
      const name = typeof d.nearest_name === "string" && d.nearest_name ? d.nearest_name : shipTagWord(d.nearest_type_code);
      const dist = num(d.nearest_dist_m);
      vm.kindTag = `bay · nearest ${name}${dist !== null ? ` · ${fmtDistance(dist)}` : ""}`;
      vm.tap = true;
    }
  } else {
    vm.kindTag = SHIP_LINE[st] ?? SHIP_LINE.source_offline;
    vm.none = true;
    vm.tail = 3;
  }
  return vm;
}

/** Pass, aircraft and ships rows. Never red: severity is forced to 0 and no band is set. */
export function skyRows(profile: Profile, nowMs: number): RowVM[] {
  const L = profile.layers;
  const out: RowVM[] = [];
  if (L["satellites"]) out.push(...satelliteRows(L["satellites"], nowMs));
  if (L["planes"]) {
    const r = planesRow(L["planes"], nowMs);
    if (r) out.push(r);
  }
  if (L["ships"]) {
    const r = shipsRow(L["ships"], nowMs);
    if (r) out.push(r);
  }
  return out;
}

/** Up to 3 passes per satellite, soonest first (max 9), with the sheet's three lines. */
export function passSheetRows(profile: Profile | null, nowMs: number): PassSheetRow[] {
  const layer = profile?.layers["satellites"];
  if (!layer) return [];
  const out: PassSheetRow[] = [];
  for (const item of layer.items) {
    const sat = satOf(item);
    if (!sat) continue;
    for (const p of livePasses(item, nowMs)) {
      const look = p.end_dir ? `${p.dir} → ${p.end_dir}` : p.dir;
      out.push({
        sat, name: SAT_NAMES[sat], startMs: p.start_ts * 1000, endMs: p.end_ts * 1000, inProgress: p.start_ts * 1000 <= nowMs,
        line2: `look ${look} · max ${p.max_el}° · ${mins(p)} min`,
        line3: `starts ${mel.format(p.start_ts * 1000)} · ends ${mel.format(p.end_ts * 1000)}`,
      });
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs).slice(0, 9);
}

/** Action time for a pass row: time to start (0 while passing) within 30 min, else Infinity. */
export function passActionMs(r: RowVM, nowMs: number): number {
  const start = r.item.target_ts === null ? null : r.item.target_ts * 1000;
  if (start === null) return Infinity;
  if (start <= nowMs) return 0;
  return start - nowMs <= SOON_MS ? start - nowMs : Infinity;
}
