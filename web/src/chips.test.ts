import { describe, expect, it } from "vitest";
import { chipRowLabel, chipsFor } from "./chips";
import type { Item, Profile } from "./types";

const NOW = 1_000_000_000_000;
function it2(layer: string, id: string, band: string, severity: number, p: Partial<Item> = {}): Item {
  return {
    id, layer, group: "env", name: id, verb: "", target_ts: null, kind: "environment", severity,
    detail: { band }, geom: null, fetched_at: NOW / 1000, stale_after_s: 1800, computed: false, ...p,
  };
}
function prof(items: Item[], status: "fresh" | "stale" = "fresh"): Profile {
  const layers: Profile["layers"] = {};
  for (const i of items) {
    layers[i.layer] ??= { id: i.layer, status, rev: 1, as_of: null, attribution: "", items: [] };
    layers[i.layer].items.push(i);
  }
  return { server_time: 0, rev: 1, location: { source: "default", lat: null, lon: null }, layers };
}
const fmt = (c: ReturnType<typeof chipsFor>) => c.map((x) => `${x.kind} ${x.band}${x.red ? "!" : ""}`);

describe("chipsFor", () => {
  it("calm -> none", () => {
    const p = prof([it2("vic_conditions", "vic:fire", "NO RATING", 0), it2("uv_now", "uv:now", "MODERATE", 0), it2("vic_conditions", "vic:asthma", "Moderate", 0)]);
    expect(chipsFor(p, NOW)).toEqual([]);
    expect(chipsFor(null, NOW)).toEqual([]);
  });
  it("blue chips", () => {
    const p = prof([it2("vic_conditions", "vic:fire", "HIGH", 1), it2("uv_now", "uv:now", "VERY HIGH", 1)]);
    expect(fmt(chipsFor(p, NOW))).toEqual(["FIRE high", "UV very high"]);
  });
  it("red first", () => {
    const p = prof([it2("air", "air:now", "POOR", 1), it2("vic_conditions", "vic:fire", "EXTREME", 3), it2("vic_conditions", "vic:asthma", "SEVERE", 3)]);
    expect(fmt(chipsFor(p, NOW))).toEqual(["FIRE extreme!", "ASTHMA severe!", "AIR poor"]);
  });
  it("asthma dedupes, warning wins", () => {
    const a = it2("vic_conditions", "vic:asthma", "SEVERE", 3);
    const w = it2("vic_conditions", "vic:asthma_warning", "WARNING", 3);
    for (const items of [[a, w], [w, a]]) expect(fmt(chipsFor(prof(items), NOW))).toEqual(["ASTHMA warning!"]);
  });
  it("grid/water/weather never chip", () => {
    const p = prof([it2("grid", "g", "HIGH", 1), it2("water", "w", "HIGH", 3), it2("weather", "wx", "HIGH", 1)]);
    expect(chipsFor(p, NOW)).toEqual([]);
  });
  it("unknown band -> none", () => {
    expect(chipsFor(prof([it2("vic_conditions", "vic:fire", "PURPLE", 3)]), NOW)).toEqual([]);
  });
  it("stale handling", () => {
    const old = it2("uv_now", "uv:now", "HIGH", 1, { fetched_at: NOW / 1000 - 1800 - 3 * 3600 });
    expect(chipsFor(prof([old]), NOW)).toEqual([]);
    const recent = it2("uv_now", "uv:now", "HIGH", 1, { fetched_at: NOW / 1000 - 1800 - 600 });
    expect(chipsFor(prof([recent]), NOW)[0].stale).toBe(true);
    expect(chipsFor(prof([it2("uv_now", "uv:now", "HIGH", 1)], "stale"), NOW)[0].stale).toBe(true);
  });
  it("label", () => {
    const p = prof([it2("vic_conditions", "vic:fire", "HIGH", 1), it2("air", "air:now", "POOR", 1)]);
    expect(chipRowLabel(chipsFor(p, NOW))).toBe("Conditions: fire danger high, air poor. Show all conditions");
  });
});
