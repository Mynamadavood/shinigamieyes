import type { Item, Profile } from "./types";

export type ChipKey = "fire" | "asthma" | "air" | "uv";
export interface Chip {
  key: ChipKey;
  layer: string;
  kind: "FIRE" | "ASTHMA" | "AIR" | "UV";
  band: string;
  red: boolean;
  stale: boolean;
}

const DROP_AFTER_STALE_MS = 2 * 3600 * 1000;
const ORDER: ChipKey[] = ["fire", "asthma", "air", "uv"];
const KIND: Record<ChipKey, Chip["kind"]> = { fire: "FIRE", asthma: "ASTHMA", air: "AIR", uv: "UV" };
const WORDS: Record<ChipKey, string> = { fire: "fire danger", asthma: "thunderstorm asthma", air: "air", uv: "UV" };
// closed table: server band enum -> display words; anything else yields no chip
const BANDS: Record<ChipKey, Record<string, string>> = {
  air: { POOR: "poor", "VERY POOR": "very poor", "EXTREMELY POOR": "extremely poor" },
  fire: { HIGH: "high", EXTREME: "extreme", CATASTROPHIC: "catastrophic" },
  asthma: { SEVERE: "severe", WARNING: "warning" },
  uv: { HIGH: "high", "VERY HIGH": "very high", EXTREME: "extreme" },
};

function keyOf(layer: string, id: string): ChipKey | null {
  if (layer === "air") return "air";
  if (layer === "uv_now") return "uv";
  if (layer === "vic_conditions") {
    if (id === "vic:fire") return "fire";
    if (id === "vic:asthma" || id === "vic:asthma_warning") return "asthma";
  }
  return null;
}

export function chipsFor(profile: Profile | null, nowMs: number): Chip[] {
  if (!profile) return [];
  const found = new Map<ChipKey, Chip>();
  for (const layerId of ["air", "vic_conditions", "uv_now"]) {
    const layer = profile.layers[layerId];
    if (!layer) continue;
    for (const item of layer.items as Item[]) {
      const key = keyOf(layerId, item.id);
      const raw = item.detail?.["band"];
      if (!key || item.severity < 1 || typeof raw !== "string") continue;
      let word = BANDS[key][raw.toUpperCase()];
      if (!word) continue;
      if (item.stale_after_s !== null && nowMs > (item.fetched_at + item.stale_after_s) * 1000 + DROP_AFTER_STALE_MS) continue;
      if (key === "asthma" && item.id === "vic:asthma_warning") word = "warning";
      if (found.has(key) && item.id !== "vic:asthma_warning") continue; // asthma: the warning replaces the forecast chip
      const stale =
        layer.status === "stale" || (item.stale_after_s !== null && nowMs > (item.fetched_at + item.stale_after_s) * 1000);
      found.set(key, { key, layer: layerId, kind: KIND[key], band: word, red: item.severity >= 3, stale });
    }
  }
  const all = ORDER.filter((k) => found.has(k)).map((k) => found.get(k) as Chip);
  return [...all.filter((c) => c.red), ...all.filter((c) => !c.red)];
}

export function chipRowLabel(chips: Chip[]): string {
  return `Conditions: ${chips.map((c) => `${WORDS[c.key]} ${c.band}`).join(", ")}. Show all conditions`;
}
