import { get, set } from "idb-keyval";
import type { Chip } from "./chips";
import type { RowVM } from "./model";
import { isRed } from "./rank";
import type { Profile } from "./types";

export type Family = "hazards" | "cameras" | "transit" | "vehicles" | "radar" | "conditions" | "sky" | "skybay";
export type Toggles = Record<Family, boolean>;

export const FAMILIES: Family[] = ["hazards", "cameras", "transit", "vehicles", "radar", "conditions", "sky", "skybay"];
const KEY = "toggles:v1";

export const FAMILY_OF_LAYER: Record<string, Family> = {
  cameras_cctv: "cameras", cameras_road: "cameras",
  transit_stops: "transit", transit_departures: "transit", transit_disruptions: "transit",
  transit_vehicles: "vehicles",
  radar: "radar",
  weather: "conditions", air: "conditions", vic_conditions: "conditions", grid: "conditions", water: "conditions",
  sun: "sky", uv_now: "sky", uv_window: "sky",
  hazards: "hazards",
  planes: "skybay", satellites: "skybay", ships: "skybay",
};

export const DEFAULT_TOGGLES: Toggles = {
  hazards: true, cameras: true, transit: true, vehicles: true, radar: true, conditions: true, sky: true, skybay: true,
};

/** Unknown layers return null and are always shown. */
export const familyOf = (layer: string): Family | null =>
  Object.prototype.hasOwnProperty.call(FAMILY_OF_LAYER, layer) ? FAMILY_OF_LAYER[layer] : null;

const isOff = (layer: string, t: Toggles): boolean => {
  const f = familyOf(layer);
  return f !== null && t[f] === false;
};

/** Anything stored that is not a boolean counts as on; unknown keys are ignored. */
export async function loadToggles(): Promise<Toggles> {
  const out = { ...DEFAULT_TOGGLES };
  try {
    const raw = (await get(KEY)) as unknown;
    if (raw && typeof raw === "object") {
      for (const f of FAMILIES) {
        const v = (raw as Record<string, unknown>)[f];
        if (typeof v === "boolean") out[f] = v;
      }
    }
  } catch {
    /* private mode / eviction: defaults */
  }
  return out;
}

export async function saveToggles(t: Toggles): Promise<void> {
  try {
    await set(KEY, { ...t });
  } catch {
    /* ignore */
  }
}

/** Filter only: removes layers of switched-off families, never adds one. Red (severity 3) hazard items always show (D-08). Apply after stripExactLayers. */
export function applyToggles(p: Profile | null, t: Toggles): Profile | null {
  if (!p) return p;
  const layers: Profile["layers"] = {};
  for (const [id, l] of Object.entries(p.layers)) {
    if (!isOff(id, t)) layers[id] = l;
    else if (id === "hazards") {
      const items = l.items.filter((i) => i.severity === 3);
      if (items.length) layers[id] = { ...l, items } as typeof l;
    }
  }
  return { ...p, layers };
}

/** Red rows always show (D-16). */
export const rowVisible = (row: RowVM, t: Toggles): boolean => isRed(row) || !isOff(row.item.layer, t);

export const visibleChips = (chips: Chip[], t: Toggles): Chip[] => chips.filter((c) => c.red || !isOff(c.layer, t));
