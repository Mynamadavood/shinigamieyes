import { describe, expect, it } from "vitest";
import type { Item, Layer, Profile } from "../types";
import { conditionRows } from "./conditions-sheet";

const NOW = 1_700_000_000_000;
const S = NOW / 1000;

function item(layer: string, id: string, detail: Record<string, unknown>, sev = 0, target: number | null = null, name = id): Item {
  return {
    id, layer, group: "g", name, verb: "", target_ts: target, kind: "environment", severity: sev,
    detail, geom: null, fetched_at: S - 120, stale_after_s: 1800, computed: false,
  };
}
const lay = (id: string, items: Item[], status: Layer["status"] = "fresh"): Layer => ({
  id, status, rev: 1, as_of: null, attribution: "", items,
});
function prof(layers: Layer[], source: Profile["location"]["source"] = "gps"): Profile {
  return {
    server_time: S, rev: 1, location: { source, lat: null, lon: null },
    layers: Object.fromEntries(layers.map((l) => [l.id, l])),
  };
}

const weather = item("weather", "weather:now", { readout: true, temp_c: 18, feels_c: 16, cond: "cloudy", gust_kmh: 20, wind_strong: false });
const rain = (kind: string, ts: number | null) => item("weather", "weather:rain", { kind, approx: true }, 0, ts);
const air = (band: string, sev: number, extra: Record<string, unknown> = {}) =>
  item("air", "air:now", { band, worst: "pm2_5", value: 14.2, unit: "µg/m³", source: "model", site: null, ...extra }, sev);
const fire = item("vic_conditions", "vic:fire", { band: "HIGH", district: "Central", tomorrow_band: "EXTREME", day_end_ts: S + 3600 }, 1, S + 3600);
const uv = item("uv_now", "uv_now:melbourne", { band: "VERY HIGH", index: 9 }, 1);

describe("conditionRows", () => {
  it("full profile in fixed order", () => {
    const p = prof([
      lay("uv_now", [uv]), lay("air", [air("POOR", 1)]),
      lay("weather", [weather, rain("rain_start", S + 1800)]), lay("vic_conditions", [fire]),
    ]);
    expect(conditionRows(p, NOW).map((r) => r.key)).toEqual(["weather", "rain", "air", "fire", "uv"]);
  });
  it("weather row", () => {
    const r = conditionRows(prof([lay("weather", [weather])]), NOW)[0]!;
    expect(r).toMatchObject({ name: "Weather", band: null, line2: "18° cloudy · feels 16°", line3: "updated 2m ago" });
  });
  it("rain row, none when dry", () => {
    const r = conditionRows(prof([lay("weather", [weather, rain("rain_start", S + 1800)])]), NOW)[1]!;
    expect(r).toMatchObject({ key: "rain", line2: "rain starts", line3: "forecast, approx", approx: true, targetMs: (S + 1800) * 1000 });
    expect(conditionRows(prof([lay("weather", [weather])]), NOW).some((x) => x.key === "rain")).toBe(false);
  });
  it("air POOR modelled", () => {
    const r = conditionRows(prof([lay("air", [air("POOR", 1)])]), NOW)[0]!;
    expect(r).toMatchObject({ name: "Air quality", band: "POOR", sev: 1, line2: "PM2.5 14 µg/m³ · worst: PM2.5" });
    expect(r.line3.startsWith("modelled, not a monitor · updated")).toBe(true);
  });
  it("air from EPA shows the site; bad unit and band are dropped", () => {
    const r = conditionRows(prof([lay("air", [air("GOOD", 0, { source: "epa", site: "Alphington", unit: "<b>" })])]), NOW)[0]!;
    expect(r.line3.startsWith("EPA site Alphington · updated")).toBe(true);
    expect(r.line2).toBe("PM2.5 14 · worst: PM2.5");
    expect(conditionRows(prof([lay("air", [air("<script>", 0)])]), NOW)).toEqual([]);
  });
  it("fire with tomorrow, and without", () => {
    const r = conditionRows(prof([lay("vic_conditions", [fire])]), NOW)[0]!;
    expect(r).toMatchObject({
      name: "Fire danger · Central", band: "HIGH", line2: "today · Central district",
      line3: "tomorrow EXTREME in", targetMs: (S + 3600) * 1000,
    });
    const noTom = item("vic_conditions", "vic:fire", { band: "HIGH", district: "Central", tomorrow_band: null, day_end_ts: S + 3600 }, 1);
    const r2 = conditionRows(prof([lay("vic_conditions", [noTom])]), NOW)[0]!;
    expect(r2.line3).not.toContain("tomorrow");
    expect(r2.targetMs).toBeNull();
  });
  it("unknown district is omitted", () => {
    const bad = item("vic_conditions", "vic:fire", { band: "HIGH", district: "Narnia" }, 1);
    expect(conditionRows(prof([lay("vic_conditions", [bad])]), NOW)[0]!.name).toBe("Fire danger");
  });
  it("asthma warning is WARNING sev 3; Minor gives no row", () => {
    const w = item("vic_conditions", "vic:asthma_warning", { band: "WARNING", warning: true }, 3);
    const r = conditionRows(prof([lay("vic_conditions", [w])]), NOW)[0]!;
    expect(r).toMatchObject({ key: "asthma", band: "WARNING", sev: 3 });
    expect(conditionRows(prof([lay("vic_conditions", [])]), NOW)).toEqual([]);
  });
  it("uv with window", () => {
    const win = item("uv_window", "uv_window:starts:d", {}, 0, S + 600, "UV high starts");
    const r = conditionRows(prof([lay("uv_now", [uv]), lay("uv_window", [win])]), NOW)[0]!;
    expect(r).toMatchObject({ name: "UV index", band: "VERY HIGH", line2: "UV 9 · Melbourne", line3: "UV high starts", targetMs: (S + 600) * 1000 });
  });
  it("passed UV window and fire day end are not shown as 00:00 (WR-08-W)", () => {
    const old = item("uv_window", "uv_window:starts:a", {}, 0, S - 60, "UV high starts");
    const next = item("uv_window", "uv_window:ends:b", {}, 0, S + 900, "UV high ends");
    const r = conditionRows(prof([lay("uv_now", [uv]), lay("uv_window", [old, next])]), NOW)[0]!;
    expect(r).toMatchObject({ line3: "UV high ends", targetMs: (S + 900) * 1000 });
    const f = conditionRows(prof([lay("vic_conditions", [fire])]), NOW + 3_601_000)[0]!;
    expect(f.targetMs).toBeNull();
    expect(f.line3).toBe("");
  });
  it("pending and error air layers", () => {
    expect(conditionRows(prof([lay("air", [], "pending")]), NOW)[0]).toMatchObject({ key: "air", band: null, state: "loading" });
    expect(conditionRows(prof([lay("air", [], "error")]), NOW)[0]).toMatchObject({ state: "unavailable" });
  });
  it("empty profile", () => {
    expect(conditionRows(prof([]), NOW)).toEqual([]);
    expect(conditionRows(null, NOW)).toEqual([]);
  });
});

import { afterEach, vi } from "vitest";
import { ConditionsSheet } from "./conditions-sheet";

describe("ConditionsSheet", () => {
  afterEach(() => document.body.replaceChildren());
  function setup(p: Profile) {
    document.body.replaceChildren();
    const opener = document.createElement("button");
    document.body.append(opener);
    const sheet = new ConditionsSheet(document.body, { reducedMotion: true });
    sheet.open(p, opener);
    return { sheet, opener };
  }
  const q = (s: string) => document.querySelector(s);
  const red = prof([lay("air", [air("VERY POOR", 3)]), lay("vic_conditions", [fire])]);

  it("opens as dialog, focuses title, closes on Escape and returns focus", () => {
    const { sheet, opener } = setup(red);
    expect(q(".sheet")!.getAttribute("aria-label")).toBe("All conditions");
    expect(q(".sheet-title")!.textContent).toBe("CONDITIONS");
    expect(document.activeElement).toBe(q(".sheet-title"));
    q(".sheet-backdrop")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sheet.isOpen()).toBe(false);
    expect(document.activeElement).toBe(opener);
  });
  it("Shift+Tab from Close stays on Close (WR-07-W)", () => {
    setup(red);
    const close = q(".dis-close") as HTMLElement;
    close.focus();
    const ev = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    close.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);
  });
  it("a rain row whose target passes while open is dropped on the next tick (WR-08-W)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      setup(prof([lay("weather", [weather, rain("rain_start", S + 2)])]));
      expect(q(".cond-list")!.textContent).toContain("rain starts");
      vi.advanceTimersByTime(3000);
      expect(q(".cond-list")!.textContent).not.toContain("rain starts");
    } finally {
      vi.useRealTimers();
    }
  });
  it("severity classes and warn glyph", () => {
    setup(red);
    expect(q(".cond-row.s3 .band.s3 svg")).not.toBeNull();
    expect(q(".cond-row.s1 .band.s1")).not.toBeNull();
  });
  it("pin shows the area note, others do not", () => {
    setup(prof([lay("air", [air("POOR", 1)])], "pin"));
    expect((q(".sheet > .sheet-message") as HTMLElement).hidden).toBe(false);
    document.body.replaceChildren();
    setup(prof([lay("air", [air("POOR", 1)])]));
    expect((q(".sheet > .sheet-message") as HTMLElement).hidden).toBe(true);
  });
  it("footer and empty state", () => {
    setup(prof([]));
    expect(q(".cond-list")!.textContent).toBe("No conditions loaded yet.");
    expect(q(".dis-foot")!.textContent).toContain("Air quality modelled by CAMS via Open-Meteo.com");
    expect(q(".dis-foot")!.textContent).toContain("UV: ARPANSA");
  });
});
