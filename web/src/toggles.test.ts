import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, unknown>();
let boom = false;
vi.mock("idb-keyval", () => ({
  get: vi.fn(async (k: string) => {
    if (boom) throw new Error("idb");
    return store.get(k);
  }),
  set: vi.fn(async (k: string, v: unknown) => {
    store.set(k, v);
  }),
}));

import type { Chip } from "./chips";
import type { RowVM } from "./model";
import type { Item, Layer, Profile } from "./types";
import {
  DEFAULT_TOGGLES, applyToggles, familyOf, loadToggles, rowVisible, saveToggles, visibleChips,
  type Toggles,
} from "./toggles";

const off = (...f: (keyof Toggles)[]): Toggles => ({ ...DEFAULT_TOGGLES, ...Object.fromEntries(f.map((k) => [k, false])) });
const row = (id: string, layer: string, extra: Partial<RowVM> & { sev?: number } = {}): RowVM => {
  const { sev = 0, ...rest } = extra;
  return {
    id, name: id, kindTag: "", countdownText: "", targetMs: null, display: null, isFirst: false,
    item: { layer, severity: sev, detail: null } as Item,
    ageTag: "", stale: false, urgent: false, redCountdown: false, ...rest,
  };
};
const chip = (key: Chip["key"], layer: string, red: boolean): Chip => ({ key, layer, kind: "AIR", band: "x", red, stale: false });
const prof = (ids: string[]): Profile => ({
  server_time: 1, rev: 1, location: { source: "default", lat: null, lon: null },
  layers: Object.fromEntries(ids.map((i) => [i, { id: i, status: "fresh", rev: 1, as_of: 1, attribution: "", items: [] } as unknown as Layer])),
});

beforeEach(() => {
  store.clear();
  boom = false;
});

describe("loadToggles / saveToggles", () => {
  it("defaults to all on", async () => expect(await loadToggles()).toEqual(DEFAULT_TOGGLES));
  it("coerces non-booleans and ignores unknown keys", async () => {
    store.set("toggles:v1", { cameras: false, bogus: 1, sky: "no" });
    expect(await loadToggles()).toEqual({ ...DEFAULT_TOGGLES, cameras: false });
  });
  it("is all on when idb throws", async () => {
    boom = true;
    expect(await loadToggles()).toEqual(DEFAULT_TOGGLES);
  });
  it("round-trips", async () => {
    await saveToggles(off("radar", "sky"));
    expect(await loadToggles()).toEqual(off("radar", "sky"));
  });
});

describe("applyToggles", () => {
  it("removes the conditions family, keeps the rest and unknown layers, never adds", () => {
    const all = ["weather", "air", "vic_conditions", "grid", "water", "sun", "radar", "foo"];
    const out = applyToggles(prof(all), off("conditions"))!;
    expect(Object.keys(out.layers)).toEqual(["sun", "radar", "foo"]);
    expect(Object.keys(applyToggles(prof(["sun"]), DEFAULT_TOGGLES)!.layers)).toEqual(["sun"]);
    expect(applyToggles(null, DEFAULT_TOGGLES)).toBeNull();
  });
  it("familyOf is null for unknown and ignores prototype keys", () => {
    expect(familyOf("foo")).toBeNull();
    expect(familyOf("constructor")).toBeNull();
    expect(familyOf("transit_vehicles")).toBe("vehicles");
  });
});

describe("rowVisible", () => {
  it("red always shows, others follow the family", () => {
    expect(rowVisible(row("fire", "vic_conditions", { sev: 3 }), off("conditions"))).toBe(true);
    expect(rowVisible(row("g", "grid"), off("conditions"))).toBe(false);
    expect(rowVisible(row("d", "transit_departures", { leaveNowRed: true }), off("transit"))).toBe(true);
    expect(rowVisible(row("s", "sun"), off("sky"))).toBe(false);
    expect(rowVisible(row("s", "sun"), DEFAULT_TOGGLES)).toBe(true);
  });
});

describe("visibleChips", () => {
  it("keeps red chips and follows the family for the rest", () => {
    const chips = [chip("fire", "vic_conditions", true), chip("air", "air", false), chip("uv", "uv_now", false), chip("uv", "uv_now", true)];
    expect(visibleChips(chips, off("conditions")).map((c) => c.layer + c.red)).toEqual(["vic_conditionstrue", "uv_nowfalse", "uv_nowtrue"]);
    expect(visibleChips(chips, off("conditions", "sky")).map((c) => c.layer + c.red)).toEqual(["vic_conditionstrue", "uv_nowtrue"]);
  });
});
