import { describe, expect, it } from "vitest";
import { selectVisible, transitRows, transitStatusText } from "./model";
import { fmtCountdown } from "./format";
import type { Item, Profile } from "./types";

function item(p: Partial<Item> & { id: string }): Item {
  return {
    layer: "sun", group: "g", name: p.id, verb: "ends", target_ts: null, kind: "environment",
    severity: 0, detail: null, geom: null, fetched_at: 0, stale_after_s: null, computed: true, ...p,
  };
}
function prof(items: Item[]): Profile {
  return {
    server_time: 0, rev: 1,
    location: { source: "default", lat: null, lon: null },
    layers: { sun: { id: "sun", status: "fresh", rev: 1, as_of: 0, attribution: "", items } },
  };
}
const NOW = 1_000_000;

describe("selectVisible", () => {
  it("skips positioned and summary items", () => {
    const p = prof([
      item({ id: "cam", geom: { type: "Point", coordinates: [144.9, -37.8] }, target_ts: NOW / 1000 + 60 }),
      item({ id: "sum", detail: { summary: true }, target_ts: NOW / 1000 + 60 }),
      item({ id: "sun", group: "s", target_ts: NOW / 1000 + 90 }),
    ]);
    expect(selectVisible(p, NOW).map((r) => r.id)).toEqual(["sun"]);
  });

  it("null -> []", () => expect(selectVisible(null, NOW)).toEqual([]));

  it("keeps earliest unexpired per group, sorted, one isFirst", () => {
    const p = prof([
      item({ id: "a2", group: "a", target_ts: NOW / 1000 + 700 }),
      item({ id: "a1", group: "a", target_ts: NOW / 1000 + 60 }),
      item({ id: "b1", group: "b", target_ts: NOW / 1000 + 30 }),
    ]);
    const rows = selectVisible(p, NOW);
    expect(rows.map((r) => r.id)).toEqual(["b1", "a1"]);
    expect(rows.filter((r) => r.isFirst)).toHaveLength(1);
    expect(rows[0].isFirst).toBe(true);
    expect(rows[1].countdownText).toBe("01:00");
  });

  it("drops started item and shows the ends row", () => {
    const p = prof([
      item({ id: "s", group: "g", verb: "starts", target_ts: NOW / 1000 - 10 }),
      item({ id: "e", group: "g", verb: "ends", target_ts: NOW / 1000 + 120 }),
    ]);
    expect(selectVisible(p, NOW).map((r) => r.id)).toEqual(["e"]);
  });

  it("null-target rows last, show detail.display", () => {
    const p = prof([
      item({ id: "n", group: "n", detail: { display: "UV 7" } }),
      item({ id: "t", group: "t", target_ts: NOW / 1000 + 5 }),
    ]);
    const rows = selectVisible(p, NOW);
    expect(rows.map((r) => r.id)).toEqual(["t", "n"]);
    expect(rows[1].countdownText).toBe("UV 7");
    expect(rows[1].isFirst).toBe(false);
  });

  it("urgent under 15 min, only soonest gets red countdown", () => {
    const p = prof([
      item({ id: "u2", group: "u2", target_ts: NOW / 1000 + 600 }),
      item({ id: "u1", group: "u1", target_ts: NOW / 1000 + 100 }),
      item({ id: "far", group: "far", target_ts: NOW / 1000 + 901 }),
      item({ id: "val", group: "val", detail: { display: "UV 3" } }),
    ]);
    const rows = selectVisible(p, NOW);
    expect(rows.map((r) => r.urgent)).toEqual([true, true, false, false]);
    expect(rows.map((r) => r.redCountdown)).toEqual([true, false, false, false]);
  });

  it("stale rows are never urgent and carry ageTag/stale", () => {
    const p = prof([item({ id: "s", target_ts: NOW / 1000 + 60, computed: false, fetched_at: NOW / 1000 - 7300, stale_after_s: 1800 })]);
    const [r] = selectVisible(p, NOW);
    expect(r.stale).toBe(true);
    expect(r.urgent).toBe(false);
    expect(r.redCountdown).toBe(false);
    expect(r.ageTag).toBe("2h old");
  });

  it("computed rows show 'computed'", () => {
    const [r] = selectVisible(prof([item({ id: "c", target_ts: NOW / 1000 + 5000 })]), NOW);
    expect(r.ageTag).toBe("computed");
    expect(r.stale).toBe(false);
  });
});

function tlayer(id: string, status: "fresh" | "pending" | "error", items: Item[]) {
  return { id, status, rev: 1, as_of: 0, attribution: "", items };
}
const stopItem = item({ id: "stop:1", layer: "transit_stops", geom: { type: "Point", coordinates: [1, 2] }, detail: { mode: "tram", stop_id: 1 } });
const noneItem = item({ id: "none:tram", layer: "transit_stops", name: "No tram stop within 800 m", detail: { mode: "tram", none: true, limit_m: 800 } });
const sumItem = (ptv: string) => item({ id: "sum", layer: "transit_stops", detail: { summary: true, ptv } });
function tprof(stops: Item[] | null, deps: ReturnType<typeof tlayer> | null, extra: Item[] = []): Profile {
  const p = prof(extra);
  if (stops) p.layers["transit_stops"] = tlayer("transit_stops", "fresh", stops);
  if (deps) p.layers["transit_departures"] = deps;
  return p;
}

describe("transit rows", () => {
  it("generic loop skips transit_* layers", () => {
    const p = tprof([], null);
    p.layers["transit_departures"] = tlayer("transit_departures", "fresh", [
      item({ id: "d1", layer: "transit_departures", group: "x", target_ts: NOW / 1000 + 60 }),
    ]);
    expect(selectVisible(p, NOW).map((r) => r.id)).toEqual([]);
  });

  it("none item gives a quiet none row sorted after timed rows", () => {
    const p = tprof([noneItem, sumItem("ok")], null, [item({ id: "t", group: "t", target_ts: NOW / 1000 + 5 })]);
    const rows = selectVisible(p, NOW);
    expect(rows.map((r) => r.id)).toEqual(["t", "transit:none:tram"]);
    const n = rows[1];
    expect(n.name).toBe("No tram stop within 800 m");
    expect(n.countdownText).toBe("--");
    expect(n.kindTag).toBe("tram · none nearby");
    expect([n.transit, n.none, n.targetMs, n.urgent, n.redCountdown]).toEqual([true, true, null, false, false]);
  });

  it("status row precedence", () => {
    const dep = (s: "fresh" | "pending" | "error", items: Item[] = []) => tlayer("transit_departures", s, items);
    const st = (p: Profile) => transitRows(p, NOW).find((r) => r.id === "transit:status");
    expect(st(tprof([stopItem, sumItem("no_key")], dep("fresh")))?.kindTag).toBe("PTV key not set");
    expect(st(tprof([stopItem, sumItem("ok")], null))?.kindTag).toBe("loading");
    expect(st(tprof([stopItem, sumItem("ok")], dep("pending")))?.kindTag).toBe("loading");
    expect(st(tprof([stopItem, sumItem("ok")], dep("error")))?.kindTag).toBe("unavailable");
    expect(st(tprof([stopItem, sumItem("ok")], dep("fresh")))?.kindTag).toBe("no services listed");
    expect(st(tprof([stopItem, sumItem("ok")], dep("fresh")))?.name).toBe("Departures");
    expect(st(tprof([noneItem, sumItem("ok")], dep("fresh")))).toBeUndefined();
    expect(transitStatusText(tprof([noneItem], null))).toBeNull();
  });

  it("no transit_stops layer (Home) gives no transit rows", () => {
    expect(transitRows(tprof(null, null), NOW)).toEqual([]);
  });
});

const nowS = NOW / 1000;
function dep(id: string, group: string, inS: number, d: Record<string, unknown> = {}, extra: Partial<Item> = {}): Item {
  return item({
    id, layer: "transit_departures", group, name: `Tram 96 to ${id}`, target_ts: nowS + inS, computed: false,
    fetched_at: nowS, stale_after_s: 120, kind: "transit_vehicle",
    detail: { live: true, delay_s: null, mode: "tram", platform: null, at_platform: null, walk_s: 120, stop_id: 1, cancelled: false, ...d },
    ...extra,
  });
}
function dprof(items: Item[], status: "fresh" | "pending" | "error" = "fresh"): Profile {
  return tprof([stopItem, sumItem("ok")], tlayer("transit_departures", status, items));
}
const deps = (items: Item[], status: "fresh" | "pending" | "error" = "fresh") =>
  transitRows(dprof(items, status), NOW).filter((r) => r.id.startsWith("transit:1:") || r.id.startsWith("transit:s"));

describe("departure rows", () => {
  it("catchable pick with leave-in", () => {
    const r = deps([dep("A", "1:a", 240), dep("B", "1:a", 600)]);
    expect(r).toHaveLength(1);
    expect([r[0].id, r[0].name, r[0].countdownText, r[0].leaveText]).toEqual(["transit:1:a", "Tram 96 to A", "04:00", "leave in 02:00"]);
    expect(r[0].stopId).toBe(1);
  });
  it("skips uncatchable beyond grace, keeps within grace", () => {
    expect(deps([dep("A", "1:a", 60), dep("B", "1:a", 600)])[0].name).toBe("Tram 96 to B");
    const g = deps([dep("A", "1:a", 100), dep("B", "1:a", 600)])[0];
    expect(g.name).toBe("Tram 96 to A");
    expect(g.leaveText).toBe("LEAVE NOW");
  });
  it("all missed shows soonest, never red", () => {
    const r = deps([dep("A", "1:a", 30), dep("B", "1:a", 60)])[0];
    expect([r.name, r.missed, r.leaveText, r.leaveNowRed, r.leaveNow]).toEqual(["Tram 96 to A", true, "too late to catch", false, false]);
  });
  it("cancelled skipped", () => {
    expect(deps([dep("A", "1:a", 300, { cancelled: true }), dep("B", "1:a", 600)])[0].name).toBe("Tram 96 to B");
  });
  it("only one red row in leave-now window", () => {
    const r = deps([dep("A", "1:a", 150), dep("B", "1:b", 170)]);
    const a = r.find((x) => x.id === "transit:1:a")!;
    const b = r.find((x) => x.id === "transit:1:b")!;
    expect([a.leaveNowRed, a.leaveText]).toEqual([true, "LEAVE NOW"]);
    expect([b.leaveNow, b.leaveNowRed, b.leaveText]).toEqual([true, false, "leave now"]);
  });
  it("stale rows never red and carry age", () => {
    const r = deps([dep("A", "1:a", 150, {}, { fetched_at: nowS - 300 })])[0];
    expect(r.stale).toBe(true);
    expect(r.leaveNowRed).toBe(false);
    expect(r.leaveText).toBe("leave in 00:30 · 5m old");
    expect(deps([dep("A", "1:a", 150)], "fresh")[0].leaveNowRed).toBe(true);
  });
  it("kind tag and notes", () => {
    const live = deps([dep("A", "1:a", 600, { platform: "4", delay_s: 180, mode: "train" })])[0];
    expect([live.kindTag, live.note]).toEqual(["train · LIVE", "plat 4 · delayed 3 min"]);
    const at = deps([dep("A", "1:a", 600, { platform: "4", at_platform: true, delay_s: -120 })])[0];
    expect(at.note).toBe("at plat 4 · 2 min early");
    const sched = deps([dep("A", "1:a", 600, { live: false, mode: "bus", delay_s: 300 })])[0];
    expect([sched.kindTag, sched.note, sched.live]).toEqual(["bus · SCHED", "", false]);
  });
  it("caps rows per stop and overall", () => {
    const three = deps([dep("A", "1:a", 600), dep("B", "1:b", 700), dep("C", "1:c", 500)]);
    expect(three.map((r) => r.id).sort()).toEqual(["transit:1:a", "transit:1:c"]);
    const many: Item[] = [];
    for (let s = 1; s <= 5; s++) for (const g of ["a", "b"]) many.push(dep(`${s}${g}`, `${s}:${g}`, 300 + s * 10 + (g === "b" ? 5 : 0), { stop_id: s }));
    const all = transitRows(dprof(many), NOW).filter((r) => r.id.startsWith("transit:") && /^transit:\d:/.test(r.id));
    expect(all).toHaveLength(6);
    expect(all.some((r) => r.id === "transit:5:b")).toBe(false);
  });
  it("status row disappears with departure rows", () => {
    expect(transitRows(dprof([dep("A", "1:a", 600)]), NOW).some((r) => r.id === "transit:status")).toBe(false);
    expect(transitRows(dprof([]), NOW).some((r) => r.id === "transit:status")).toBe(true);
  });
  it("transit rows never urgent; red leave-now clears generic red countdown", () => {
    const p = dprof([dep("A", "1:a", 150)]);
    p.layers["sun"].items.push(item({ id: "t", group: "t", target_ts: nowS + 100 }));
    const rows = selectVisible(p, NOW);
    expect(rows.find((r) => r.id === "t")!.urgent).toBe(true);
    expect(rows.find((r) => r.id === "t")!.redCountdown).toBe(false);
    expect(rows.filter((r) => r.transit).every((r) => !r.urgent && !r.redCountdown)).toBe(true);
    const p2 = dprof([dep("A", "1:a", 900)]);
    p2.layers["sun"].items.push(item({ id: "t", group: "t", target_ts: nowS + 100 }));
    expect(selectVisible(p2, NOW).find((r) => r.id === "t")!.redCountdown).toBe(true);
  });
});

function disItem(id: number, over: Partial<Item> = {}, d: Record<string, unknown> = {}): Item {
  return item({
    id: `dis:${id}`, layer: "transit_disruptions", group: "disruption", name: `Disruption ${id}`, verb: "ends",
    target_ts: null, kind: "infrastructure", severity: 0, geom: null, stale_after_s: 600,
    detail: {
      disruption_id: id, title: `Disruption ${id}`, status: "Current", updated_ts: nowS, from_ts: null, to_ts: null,
      route_ids: [], route_labels: ["Tram 96"], stop_ids: [], stop_names: [], modes: ["tram"], service_stopped: false, ...d,
    },
    ...over,
  });
}
function wprof(deps_: Item[], dis: Item[] | null): Profile {
  const p = dprof(deps_);
  if (dis) p.layers["transit_disruptions"] = tlayer("transit_disruptions", "fresh", dis);
  return p;
}
const wrow = (p: Profile) => transitRows(p, NOW).find((r) => r.id === "transit:1:a");

describe("disruption warnings and end rows", () => {
  it("no disruptions layer gives warn 0", () => {
    expect(wrow(wprof([dep("A", "1:a", 600, { route_id: 7 })], null))?.warn).toBe(0);
  });
  it("matches by route, stop, and disruption_ids; severity maps to 1 or 3", () => {
    const d = dep("A", "1:a", 600, { route_id: 7 });
    expect(wrow(wprof([d], [disItem(1, {}, { route_ids: [7] })]))?.warn).toBe(1);
    expect(wrow(wprof([d], [disItem(1, { severity: 3 }, { route_ids: [7] })]))?.warn).toBe(3);
    expect(wrow(wprof([d], [disItem(2, {}, { stop_ids: [1] })]))?.warn).toBe(1);
    const viaIds = dep("A", "1:a", 600, { route_id: 9, stop_id: 5, disruption_ids: [3] });
    expect(wrow(wprof([viaIds], [disItem(3)]))?.warn).toBe(1);
    expect(wrow(wprof([d], [disItem(4, {}, { route_ids: [8] })]))?.warn).toBe(0);
  });
  it("highest severity wins", () => {
    const d = dep("A", "1:a", 600, { route_id: 7 });
    const p = wprof([d], [disItem(1, {}, { route_ids: [7] }), disItem(2, { severity: 3 }, { route_ids: [7] })]);
    expect(wrow(p)?.warn).toBe(3);
  });
  it("end row for a disruption ending in 2 h", () => {
    const p = wprof([], [disItem(5, { target_ts: nowS + 7200 }, { to_ts: nowS + 7200 })]);
    const r = transitRows(p, NOW).find((x) => x.id === "transit-end:5");
    expect(r).toBeDefined();
    expect([r!.name, r!.kindTag, r!.countdownText, r!.urgent, r!.redCountdown, r!.transit, r!.endRow]).toEqual([
      "Tram 96 disruption", "disruption · ends", fmtCountdown(7200), false, false, true, true,
    ]);
  });
  it("no end row beyond 24 h or with null end; train label has no number", () => {
    const p = wprof([], [disItem(6, { target_ts: nowS + 90000 }), disItem(7)]);
    expect(transitRows(p, NOW).some((r) => r.endRow)).toBe(false);
    const t = wprof([], [disItem(8, { target_ts: nowS + 600 }, { route_labels: ["Train"], modes: ["train"] })]);
    expect(transitRows(t, NOW).find((r) => r.endRow)?.name).toBe("Train disruption");
    const b = wprof([], [disItem(9, { target_ts: nowS + 600 }, { route_labels: ["Bus 907"], modes: ["bus"] })]);
    expect(transitRows(b, NOW).find((r) => r.endRow)?.name).toBe("Bus 907 disruption");
  });
  it("caps at 2 soonest end rows; never become generic rows", () => {
    const p = wprof([], [3000, 1000, 2000].map((s, i) => disItem(10 + i, { target_ts: nowS + s })));
    expect(transitRows(p, NOW).filter((r) => r.endRow).map((r) => r.id)).toEqual(["transit-end:11", "transit-end:12"]);
    expect(selectVisible(p, NOW).filter((r) => r.id.startsWith("dis:"))).toEqual([]);
  });
});

describe("env row guards (04-02)", () => {
  const wx = (id: string, detail: Record<string, unknown>, target: number | null, name = id): Item =>
    item({ id, layer: "weather", group: id, name, detail, target_ts: target });
  const wprof = (items: Item[]): Profile => {
    const p = prof(items.filter((i) => i.layer === "sun"));
    p.layers["weather"] = { id: "weather", status: "fresh", rev: 1, as_of: 0, attribution: "", items: items.filter((i) => i.layer === "weather") };
    return p;
  };

  it("rain_start row: approx text, tag, never urgent or red", () => {
    const p = wprof([wx("weather:rain", { kind: "rain_start", approx: true }, NOW / 1000 + 31 * 60, "Rain starts")]);
    const [r] = selectVisible(p, NOW);
    expect(r.countdownText).toBe("~30 min");
    expect(r.kindTag).toBe("rain · forecast, approx");
    expect(r.urgent).toBe(false);
    expect(r.redCountdown).toBe(false);
    const soon = wprof([wx("weather:rain", { kind: "rain_start", approx: true }, NOW / 1000 + 600, "Rain starts")]);
    expect(selectVisible(soon, NOW)[0].redCountdown).toBe(false);
  });

  it("rain_end and raining rows", () => {
    const end = wprof([wx("weather:rain", { kind: "rain_end", approx: true }, NOW / 1000 + 45 * 60)]);
    expect(selectVisible(end, NOW)[0].kindTag).toBe("rain · raining now · approx");
    const now = wprof([wx("weather:rain", { kind: "raining", approx: true, display: "now" }, null)]);
    const [r] = selectVisible(now, NOW);
    expect(r.countdownText).toBe("now");
    expect(r.kindTag).toBe("rain · no end in the next 4 h");
  });

  // WR-01-W: an approx rain row whose forecast time passed swaps text instead of vanishing
  it("passed rain_start/rain_end rows stay as text swaps with no target", () => {
    const start = wprof([wx("weather:rain", { kind: "rain_start", approx: true }, NOW / 1000 - 60, "Rain starts")]);
    const [r] = selectVisible(start, NOW);
    expect([r.countdownText, r.kindTag, r.targetMs, r.urgent]).toEqual(["now", "rain · raining now · approx", null, false]);
    const end = wprof([wx("weather:rain", { kind: "rain_end", approx: true }, NOW / 1000 - 60, "Rain ends")]);
    const [e] = selectVisible(end, NOW);
    expect([e.countdownText, e.kindTag, e.targetMs]).toEqual(["now", "rain · approx", null]);
  });

  it("readout and overlay items produce no row", () => {
    const p = wprof([
      wx("weather:now", { readout: true, temp_c: 18 }, null),
      wx("weather:ov", { overlay: true }, NOW / 1000 + 60),
    ]);
    expect(selectVisible(p, NOW)).toEqual([]);
  });

  it("info_only is never urgent; sun row keeps the red", () => {
    const p = wprof([
      wx("grid:x", { info_only: true }, NOW / 1000 + 180),
      item({ id: "sun1", group: "s", target_ts: NOW / 1000 + 600 }),
    ]);
    const rows = selectVisible(p, NOW);
    expect(rows.find((r) => r.id === "grid:x")).toMatchObject({ urgent: false, redCountdown: false });
    expect(rows.find((r) => r.id === "sun1")?.redCountdown).toBe(true);
  });
});

describe("selectVisible env rows (04-07)", () => {
  const S = NOW / 1000;
  const mk = (layer: string, id: string, extra: Partial<Item>) =>
    item({ id, layer, group: id, kind: "environment", ...extra });
  const lprof = (layers: Record<string, { status?: "fresh" | "pending" | "error"; items: Item[] }>): Profile => ({
    server_time: 0, rev: 1, location: { source: "default", lat: null, lon: null },
    layers: Object.fromEntries(
      Object.entries(layers).map(([id, l]) => [id, { id, status: l.status ?? "fresh", rev: 1, as_of: S, attribution: "", items: l.items }]),
    ),
  });
  const one = (layer: string, i: Item, status: "fresh" | "pending" | "error" = "fresh") =>
    selectVisible(lprof({ [layer]: { status, items: [i] } }), NOW);

  it("sev 0/1 fire, asthma and air are not rows", () => {
    const p = lprof({
      vic_conditions: {
        items: [
          mk("vic_conditions", "vic:fire", { severity: 1, target_ts: S + 600, detail: { band: "HIGH" } }),
          mk("vic_conditions", "vic:asthma", { severity: 0, target_ts: S + 600, detail: { band: "MODERATE" } }),
        ],
      },
      air: { items: [mk("air", "air:now", { severity: 1, detail: { band: "POOR", display: "PM2.5 30" } })] },
    });
    expect(selectVisible(p, NOW)).toEqual([]);
  });

  it("fire sev 3 shapes a red condition row", () => {
    const [r] = one("vic_conditions", mk("vic_conditions", "vic:fire", {
      name: "Fire danger · Central", severity: 3, target_ts: S + 3600, detail: { band: "EXTREME", display: "EXTREME" },
    }));
    expect(r).toMatchObject({ name: "Fire danger · Central", band: "EXTREME", sev: 3, kindTag: "fire · today", countdownText: "1h 0m" });
    expect(r.urgent).toBe(false);
  });

  it("asthma severe, warning and air very poor", () => {
    const [a] = one("vic_conditions", mk("vic_conditions", "vic:asthma", { severity: 3, target_ts: S + 600, detail: { band: "SEVERE" } }));
    expect(a.kindTag).toBe("asthma · today");
    const [w] = one("vic_conditions", mk("vic_conditions", "vic:asthma_warning", {
      severity: 3, detail: { band: "WARNING", warning: true, display: "now" },
    }));
    expect(w).toMatchObject({ countdownText: "now", kindTag: "asthma · VicEmergency", band: "WARNING" });
    const [q] = one("air", mk("air", "air:now", { severity: 3, detail: { band: "VERY POOR", source: "model", display: "PM2.5 62" } }));
    expect(q).toMatchObject({ countdownText: "PM2.5 62", kindTag: "air · modelled", band: "VERY POOR" });
  });

  it("grid:price is info, never urgent, held with -- after its interval", () => {
    const g = (t: number) => mk("grid", "grid:price", { name: "Spot price $162/MWh", target_ts: t, detail: { info_only: true } });
    const [r] = one("grid", g(S + 192));
    expect(r).toMatchObject({ infoOnly: true, kindTag: "grid · VIC · next price", countdownText: "03:12", urgent: false });
    const [old] = one("grid", g(S - 60), "fresh");
    expect(old).toMatchObject({ countdownText: "--", urgent: false });
    const both = selectVisible(lprof({ grid: { items: [g(S - 60), { ...g(S + 300) }] } }), NOW);
    expect(both).toHaveLength(1);
    expect(both[0].countdownText).toBe("05:00");
  });

  it("grid mix and solar", () => {
    const mix = (d: Record<string, unknown>) =>
      one("grid", mk("grid", "grid:mix", { name: "Grid mix", detail: { info_only: true, ...d } }))[0];
    expect(mix({ source: "oe", mix: [["coal", 0.65], ["wind", 0.12], ["gas", 0.08]] })).toMatchObject({
      countdownText: "coal 65%", kindTag: "grid · wind 12% · gas 8%",
    });
    expect(mix({ source: "nemweb", partial: true, mix: [["coal", 0.65], ["wind", 0.06]] }).kindTag).toBe("grid · wind 6% · partial mix");
    expect(mix({ source: "none", mix: [] })).toMatchObject({ countdownText: "--", kindTag: "grid · mix unavailable" });
    expect(mix({ source: "oe", mix: [["unobtanium", 0.5], ["wind", 0.1]] }).countdownText).toBe("other 50%");
    const [s] = one("grid", mk("grid", "grid:solar", { name: "Solar share", detail: { info_only: true, display: "19%" } }));
    expect(s).toMatchObject({ countdownText: "19%", kindTag: "grid · rooftop + farms, of demand" });
  });

  it("water rows", () => {
    const w = (d: Record<string, unknown>) =>
      one("water", mk("water", "water:storage", { name: "Water storage", detail: { info_only: true, ...d } }))[0];
    expect(w({ percent: 78.4, volume_gl: 1421, display: "78.4%" })).toMatchObject({ countdownText: "78.4%", kindTag: "water · 1,421 of 1,812 GL" });
    expect(w({ percent: 78.4, volume_gl: null, display: "78.4%" }).kindTag).toBe("water · Melbourne Water");
    expect(w({ unavailable: true, display: "--" })).toMatchObject({
      name: "Water storage", countdownText: "--", kindTag: "water · open Melbourne Water",
      link: "https://www.melbournewater.com.au/water-and-environment/water-management/water-storage-levels",
    });
  });

  it("pending/error grid and water layers with no items get placeholder rows", () => {
    const p = lprof({ grid: { status: "pending", items: [] }, water: { status: "pending", items: [] } });
    const rows = selectVisible(p, NOW);
    expect(rows.map((r) => [r.name, r.countdownText, r.kindTag])).toEqual([
      ["Spot price", "--", "grid · loading"], ["Water storage", "--", "water · loading"],
    ]);
    expect(selectVisible(lprof({ grid: { status: "error", items: [] } }), NOW)[0].kindTag).toBe("grid · unavailable");
  });
});

describe("selectVisible hazards", () => {
  it("returns hazardRows (geom items included) and the generic loop adds nothing", () => {
    const hz = (id: string, extra: Partial<Item>): Item =>
      item({ id, layer: "hazards", group: id, fetched_at: 1000, ...extra });
    const p = prof([]);
    p.layers.hazards = {
      id: "hazards", status: "fresh", rev: 1, as_of: 1000, attribution: "",
      items: [
        hz("haz:a", { severity: 1, geom: { type: "Point", coordinates: [144.9, -37.8] }, detail: { kind: "flood", level: "advice", dist_m: 2000, dir: "N" } }),
        hz("haz:feed", { group: "feed", detail: { feed: true, info_only: true, state: "ok", count_near: 1, as_of: 1000 } }),
      ],
    };
    const rows = selectVisible(p, NOW).filter((r) => r.item.layer === "hazards");
    expect(rows.map((r) => r.id)).toEqual(["haz:a", "haz:feed"]);
    expect(rows[0].name).toBe("Flood");
  });
});
