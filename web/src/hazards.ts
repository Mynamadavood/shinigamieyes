import { get, set } from "idb-keyval";
import { ageTag, isStale } from "./freshness";
import { fmtDistance, spokenDistance } from "./map/camera-card";
import type { RowVM } from "./model";
import type { Item, Layer, Profile } from "./types";

/** Only off-origin URL for hazards; opened by a user tap in Safari, never taken from the payload (T-05-04-03). */
export const VICEMERGENCY_URL = "https://emergency.vic.gov.au/respond/";

const MAX_HAZARD_ROWS = 5;

// Closed tables keyed by server enums; anything unknown falls back (T-05-04-01).
export const HAZARD_NAMES: Record<string, string> = {
  bushfire: "Bushfire", grass_fire: "Grass fire", structure_fire: "Structure fire", vehicle_fire: "Vehicle fire",
  fire: "Fire", planned_burn: "Planned burn", flood: "Flood", storm: "Storm", gale: "Gale warning",
  weather: "Weather warning", tree_down: "Tree down", road_crash: "Road crash", rescue: "Rescue",
  hazmat: "Hazmat incident",
};
export const STATUS_WORDS: Record<string, string> = {
  not_under_control: "not yet under control", under_control: "under control", responding: "crews responding",
  on_scene: "crews on scene", patrolled: "patrolled", assistance: "assistance requested", resolved: "resolved",
};
export const LEVEL_CHIPS: Record<string, { text: string; sev: 0 | 1 | 3 }> = {
  emergency_warning: { text: "EMERGENCY WARNING", sev: 3 },
  watch_and_act: { text: "WATCH AND ACT", sev: 3 },
  advice: { text: "ADVICE", sev: 1 },
  community_update: { text: "UPDATE", sev: 0 },
  unknown: { text: "WARNING", sev: 1 },
};
export const ACTION_WORDS: Record<string, string> = {
  leave_now: "leave now", prepare_to_leave: "prepare to leave", shelter: "take shelter now",
  stay_informed: "stay informed", avoid_area: "avoid the area",
};
export const DIR_WORDS: Record<string, string> = {
  N: "north", NE: "north-east", E: "east", SE: "south-east", S: "south", SW: "south-west", W: "west", NW: "north-west",
};

type Detail = Record<string, unknown>;

/** `here`, `6.2 km NE`, `640 m SW`; pins give whole km with `~` (T-05-04-04). */
export function hazDistText(d: Detail, approx: boolean): string {
  if (d.covers === true) return "here";
  const m = typeof d.dist_m === "number" && Number.isFinite(d.dist_m) ? d.dist_m : 0;
  const dir = typeof d.dir === "string" && d.dir in DIR_WORDS ? ` ${d.dir}` : "";
  return `${approx ? `~${Math.max(1, Math.round(m / 1000))} km` : fmtDistance(m)}${dir}`;
}

function levelOf(d: Detail): { text: string; sev: 0 | 1 | 3 } | null {
  if (d.planned === true) return { text: "PLANNED", sev: 0 };
  if (d.level === null || d.level === undefined) return null;
  return LEVEL_CHIPS[String(d.level)] ?? LEVEL_CHIPS.unknown;
}

function hazardTag(d: Detail): string {
  if (d.level === "unknown" || (d.level != null && d.planned !== true && !(String(d.level) in LEVEL_CHIPS))) {
    return "hazard · level not recognised";
  }
  const s = STATUS_WORDS[String(d.status)];
  if (s) return `hazard · ${s}`;
  return d.level != null && d.planned !== true ? "hazard · warning" : "hazard";
}

type FeedState = "loading" | "ok" | "stale" | "unavailable" | "empty";

type Feed = { state: FeedState; count: number | null; asOf: number | null };

/** The feed state from the `haz:feed` item, else synthesised from the layer status (never zero rows). */
function feedOf(layer: Layer): Feed {
  const fi = layer.items.find((i) => i.id === "haz:feed");
  if (fi) {
    const d = fi.detail ?? {};
    const s = String(d.state);
    const state: FeedState = ["loading", "ok", "stale", "unavailable", "empty"].includes(s) ? (s as FeedState) : "unavailable";
    return {
      state,
      count: typeof d.count_near === "number" ? d.count_near : null,
      asOf: typeof d.as_of === "number" ? d.as_of : layer.as_of,
    };
  }
  const state: FeedState = layer.status === "pending" ? "loading" : layer.status === "stale" ? "stale" : "unavailable";
  return { state, count: null, asOf: layer.as_of };
}

function feedItem(asOf: number | null, nowMs: number): Item {
  return {
    id: "haz:feed", layer: "hazards", group: "feed", name: "Hazards feed", verb: "feed", target_ts: null,
    kind: "environment", severity: 0, detail: { feed: true, info_only: true }, geom: null,
    fetched_at: asOf ?? nowMs / 1000, stale_after_s: null, computed: false,
  };
}

function feedRow(layer: Layer, nowMs: number): RowVM {
  const f = feedOf(layer);
  const item = feedItem(f.asOf, nowMs);
  const age = f.asOf === null ? "" : ageTag(item, nowMs);
  const link = f.state === "unavailable" || f.state === "empty";
  const name = f.state === "loading" ? "Hazards feed · loading" : `Hazards feed · ${link ? f.state : age}`;
  const n = f.count ?? 0;
  const tag =
    f.state === "loading" ? "hazards · first read pending"
    : link ? "hazards · open VicEmergency"
    : f.state === "stale" ? "hazards · feed late · last known shown"
    : n === 0 ? "hazards · none listed within 20 km"
    : `hazards · ${n} within 20 km`;
  const count = f.state === "loading" || link ? "--" : String(n);
  return {
    id: "haz:feed", name, kindTag: tag, countdownText: count, targetMs: null, display: null, isFirst: false, item,
    ageTag: "", stale: false, urgent: false, redCountdown: false, none: true, infoOnly: true, sev: 0, tail: 1,
    ...(link ? { link: VICEMERGENCY_URL } : {}),
  };
}

/** Hazard rows (max 5, severity 3 first then nearest) plus the always-present feed row; [] without the layer. */
export function hazardRows(profile: Profile, nowMs: number): RowVM[] {
  const layer = profile.layers["hazards"];
  if (!layer) return [];
  const approx = profile.location.source === "pin";
  const dist = (i: Item): number => (typeof i.detail?.dist_m === "number" ? i.detail.dist_m : Infinity);
  const items = layer.items
    .filter((i) => i.id !== "haz:feed" && i.detail?.feed !== true)
    .sort((a, b) => b.severity - a.severity || dist(a) - dist(b))
    .slice(0, MAX_HAZARD_ROWS);
  const rows = items.map((item): RowVM => {
    const d = item.detail ?? {};
    const chip = levelOf(d);
    const upd = typeof d.updated_ts === "number" ? d.updated_ts : null;
    const vm: RowVM = {
      id: item.id, name: HAZARD_NAMES[String(d.kind)] ?? "Incident", kindTag: hazardTag(d),
      countdownText: hazDistText(d, approx), targetMs: null, display: null, isFirst: false, item,
      ageTag: ageTag(upd === null ? item : { ...item, fetched_at: upd, computed: false }, nowMs),
      stale: isStale(item, layer.status, nowMs), urgent: false, redCountdown: false,
      sev: chip ? chip.sev : item.severity >= 1 ? 1 : 0,
    };
    if (chip) vm.band = chip.text;
    return vm;
  });
  return [...rows, feedRow(layer, nowMs)];
}

/** Corner note text for a late, down or empty feed; null otherwise. */
export function hazardsNote(profile: Profile, nowMs: number): string | null {
  const layer = profile.layers["hazards"];
  if (!layer) return null;
  const f = feedOf(layer);
  if (f.state === "unavailable" || f.state === "empty") return `Hazards feed · ${f.state}`;
  if (f.state === "stale") return `Hazards feed · ${f.asOf === null ? "late" : ageTag(feedItem(f.asOf, nowMs), nowMs)}`;
  return null;
}

const DISMISS_KEY = "hazard-dismissed:v1";
export type Dismissed = Record<string, number>;

/** Anything not a finite number is ignored; storage failure gives {} (T-05-08-02). */
export async function loadDismissed(): Promise<Dismissed> {
  const out: Dismissed = {};
  try {
    const raw = (await get(DISMISS_KEY)) as unknown;
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
      }
    }
  } catch {
    /* private mode / eviction: nothing dismissed, the banner just shows again */
  }
  return out;
}

export async function saveDismissed(d: Dismissed): Promise<void> {
  try {
    await set(DISMISS_KEY, { ...d });
  } catch {
    /* in memory only */
  }
}

/** Drops ids no longer in the layer; returns the same object when nothing changed. */
export function pruneDismissed(d: Dismissed, layer: Layer | undefined): Dismissed {
  const ids = new Set(layer?.items.map((i) => i.id) ?? []);
  const keys = Object.keys(d);
  if (keys.every((k) => ids.has(k))) return d;
  const out: Dismissed = {};
  for (const k of keys) if (ids.has(k)) out[k] = d[k];
  return out;
}

const rankOf = (i: Item): number => (typeof i.detail?.rank === "number" ? i.detail.rank : 0);
const distOf = (i: Item): number => (typeof i.detail?.dist_m === "number" ? i.detail.dist_m : Infinity);

export interface BannerPick { item: Item; rank: number; more: number }

/**
 * The warning the red banner shows (D-02): highest rank, nearest, lowest id. Dismissal holds while
 * `dismissed[id] >= rank`; a new warning ranking below a dismissed one stays hidden too.
 */
export function pickBanner(layer: Layer | undefined, dismissed: Dismissed): BannerPick | null {
  if (!layer) return null;
  const cands = layer.items.filter((i) => i.detail?.banner === true && rankOf(i) >= 2);
  const live = cands
    .filter((i) => !((dismissed[i.id] ?? -Infinity) >= rankOf(i)))
    .sort((a, b) => rankOf(b) - rankOf(a) || distOf(a) - distOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!live.length) return null;
  const best = rankOf(live[0]);
  if (cands.some((i) => rankOf(i) > best && !live.includes(i))) return null;
  return { item: live[0], rank: best, more: live.length - 1 };
}

export interface BannerView { id: string; rank: number; levelText: string; detailText: string; ariaLabel: string }

/** Pure text for the banner; stale (feed late) appends the feed age (D-03). */
export function bannerView(layer: Layer, pick: BannerPick, nowMs: number, approx: boolean): BannerView {
  const d = pick.item.detail ?? {};
  const name = HAZARD_NAMES[String(d.kind)] ?? "Incident";
  const dist = hazDistText(d, approx);
  const emergency = pick.rank >= 3;
  const stale = layer.status === "stale";
  const asOf = feedOf(layer).asOf;
  let text = `${name} · ${dist}`;
  if (pick.more > 0) text += ` · +${pick.more} more`;
  if (stale) text += ` · ${asOf === null ? "late" : ageTag(feedItem(asOf, nowMs), nowMs)}`;
  const dirWord = d.covers !== true && typeof d.dir === "string" ? DIR_WORDS[d.dir] : undefined;
  const m = typeof d.dist_m === "number" && Number.isFinite(d.dist_m) ? d.dist_m : 0;
  const far = approx ? `about ${Math.max(1, Math.round(m / 1000))} kilometres` : spokenDistance(m);
  const where = d.covers === true ? "here" : `${far}${dirWord ? ` ${dirWord}` : ""}`;
  return {
    id: pick.item.id, rank: pick.rank,
    levelText: emergency ? "EMERGENCY WARNING" : "WATCH AND ACT",
    detailText: text,
    ariaLabel: `${emergency ? "Emergency warning" : "Watch and act"}: ${name}, ${where}. Show on map`,
  };
}
