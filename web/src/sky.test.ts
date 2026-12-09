import { describe, expect, it } from "vitest";
import { selectVisible } from "./model";
import { passSheetRows, skyRows } from "./sky";
import type { Item, Layer, Profile } from "./types";

const NOW = 1_800_000_000_000;
const S = NOW / 1000;

function item(p: Partial<Item> & { id: string; layer: string }): Item {
  return {
    group: "g", name: p.id, verb: "v", target_ts: null, kind: "environment", severity: 0, detail: null, geom: null,
    fetched_at: S, stale_after_s: null, computed: true, ...p,
  };
}
const layer = (id: string, items: Item[], status: Layer["status"] = "fresh"): Layer => ({ id, status, rev: 1, as_of: S, attribution: "", items });
function prof(...ls: Layer[]): Profile {
  return {
    server_time: S, rev: 1, location: { source: "gps", lat: null, lon: null },
    layers: Object.fromEntries(ls.map((l) => [l.id, l])),
  };
}
const pass = (start: number, over: Record<string, unknown> = {}) => ({
  start_ts: S + start, end_ts: S + start + 240, dir: "NW", end_dir: "SE", max_el: 54, duration_s: 240, ...over,
});
const passItem = (sat: string, start: number, extra: Record<string, unknown> = {}) => {
  const p = pass(start);
  return item({ id: `sky:pass:${sat}`, layer: "satellites", target_ts: p.start_ts, detail: { sat, ...p, passes: [p], ...extra } });
};
const planes = (d: Record<string, unknown>, status: Layer["status"] = "fresh") =>
  layer("planes", [item({ id: "sky:planes", layer: "planes", detail: { summary: true, ...d } })], status);
const ships = (d: Record<string, unknown>, status: Layer["status"] = "fresh") =>
  layer("ships", [item({ id: "bay:ships", layer: "ships", detail: { summary: true, ...d } })], status);

describe("pass rows", () => {
  it("names the pass, counts down to start, line 2 has elevation and minutes", () => {
    const [r] = skyRows(prof(layer("satellites", [passItem("iss", 6120)])), NOW);
    expect(r.name).toBe("ISS visible · look NW");
    expect(r.countdownText).toBe("1h 42m");
    expect(r.targetMs).toBe(NOW + 6_120_000);
    expect(r.kindTag).toBe("sky · max 54° · 4 min long");
    expect(r.severity).toBeUndefined();
    expect(r.item.severity).toBe(0);
    expect(r.redBand).toBeUndefined();
  });

  it("duration is at least 1 min", () => {
    const p = passItem("hubble", 600, { duration_s: 20 });
    const [r] = skyRows(prof(layer("satellites", [p])), NOW);
    expect(r.kindTag).toBe("sky · max 54° · 1 min long");
  });

  it("in progress counts down to the end", () => {
    const p = passItem("iss", -60);
    const [r] = skyRows(prof(layer("satellites", [p])), NOW);
    expect(r.name).toBe("ISS visible now · look NW");
    expect(r.targetMs).toBe(NOW + 180_000);
    expect(r.kindTag).toBe("sky · passing · max 54°");
  });

  it("rolls to the next pass after the end and drops with none left", () => {
    const first = pass(-300);
    const next = pass(3600);
    const it = item({ id: "sky:pass:iss", layer: "satellites", target_ts: first.start_ts, detail: { sat: "iss", ...first, passes: [first, next] } });
    const [r] = skyRows(prof(layer("satellites", [it])), NOW);
    expect(r.name).toBe("ISS visible · look NW");
    expect(r.targetMs).toBe(NOW + 3_600_000);
    const only = item({ id: "sky:pass:iss", layer: "satellites", target_ts: first.start_ts, detail: { sat: "iss", ...first, passes: [first] } });
    expect(skyRows(prof(layer("satellites", [only])), NOW).filter((x) => x.id === "sky:pass:iss")).toEqual([]);
  });

  it("skips an unknown satellite", () => {
    const rows = skyRows(prof(layer("satellites", [passItem("mir", 600)])), NOW);
    expect(rows.some((r) => r.id === "sky:pass:mir")).toBe(false);
  });
});

describe("satellite status row", () => {
  const status = (state: string, st: Layer["status"] = "fresh") =>
    layer("satellites", [item({ id: "sky:passes", layer: "satellites", detail: { info_only: true, state } })], st);
  it.each([
    ["loading", "sky · loading"],
    ["none", "sky · no visible pass in the next 48 h"],
    ["unavailable", "sky · satellite data unavailable"],
  ])("%s", (state, line) => {
    const [r] = skyRows(prof(status(state)), NOW);
    expect([r.name, r.countdownText, r.kindTag, r.none, r.infoOnly, r.tail]).toEqual(["Satellite passes", "--", line, true, true, 2]);
  });
  it("pending layer reads loading", () => {
    const [r] = skyRows(prof(layer("satellites", [], "pending")), NOW);
    expect(r.kindTag).toBe("sky · loading");
  });
  it("absent when a pass row exists", () => {
    const rows = skyRows(prof(layer("satellites", [passItem("iss", 600)])), NOW);
    expect(rows.map((r) => r.id)).toEqual(["sky:pass:iss"]);
  });
});

describe("aircraft row", () => {
  it("n >= 1 names the nearest", () => {
    const [r] = skyRows(prof(planes({ state: "ok", count: 3, source: "adsb.lol", nearest_id: "QFA401", nearest_alt_m: 3200 })), NOW);
    expect([r.name, r.countdownText, r.kindTag, r.tap]).toEqual(["Aircraft overhead", "3", "sky · nearest QFA401 · 3,200 m", true]);
  });
  it("n = 0", () => {
    const [r] = skyRows(prof(planes({ state: "ok", count: 0, source: "adsb.lol" })), NOW);
    expect([r.countdownText, r.kindTag, r.tap]).toEqual(["0", "sky · none listed within 15 km", false]);
  });
  it("loading and unavailable", () => {
    expect(skyRows(prof(planes({ state: "loading" })), NOW)[0].kindTag).toBe("sky · loading");
    const u = skyRows(prof(planes({ state: "unavailable" })), NOW)[0];
    expect([u.countdownText, u.kindTag]).toEqual(["--", "sky · aircraft feed unavailable"]);
  });
  it("stale layer marks the row stale", () => {
    expect(skyRows(prof(planes({ state: "ok", count: 1 }, "stale")), NOW)[0].stale).toBe(true);
  });
});

describe("ships row", () => {
  it("ok with a name, and with only a type", () => {
    const named = skyRows(prof(ships({ state: "ok", count: 2, nearest_name: "SPIRIT", nearest_dist_m: 3800 })), NOW)[0];
    expect([named.name, named.countdownText, named.kindTag, named.tap]).toEqual(["Ships in the bay", "2", "bay · nearest SPIRIT · 3.8 km", true]);
    const typed = skyRows(prof(ships({ state: "ok", count: 1, nearest_name: null, nearest_type_code: 70, nearest_dist_m: 900 })), NOW)[0];
    expect(typed.kindTag).toBe("bay · nearest Cargo ship · 900 m");
  });
  it("ok with none says none heard, never no ships", () => {
    const r = skyRows(prof(ships({ state: "ok", count: 0 })), NOW)[0];
    expect([r.countdownText, r.kindTag]).toEqual(["0", "bay · none heard recently"]);
  });
  it.each([
    ["connecting", "bay · connecting"],
    ["source_offline", "bay · ship feed offline"],
    ["no_key", "bay · no AIS key"],
  ])("%s", (state, line) => {
    const r = skyRows(prof(ships({ state })), NOW)[0];
    expect([r.countdownText, r.kindTag, r.none, r.tail]).toEqual(["--", line, true, 3]);
    expect(r.kindTag.toLowerCase()).not.toMatch(/no ships|all clear/);
  });
  it("out of coverage has no row", () => {
    expect(skyRows(prof(layer("ships", [], "out_of_coverage")), NOW)).toEqual([]);
  });
});

describe("selectVisible integration", () => {
  it("adds each sky row once", () => {
    const p = prof(layer("satellites", [passItem("iss", 600)]), planes({ state: "ok", count: 0 }), ships({ state: "no_key" }));
    expect(selectVisible(p, NOW).map((r) => r.id).sort()).toEqual(["bay:ships", "sky:pass:iss", "sky:planes"]);
  });
});

describe("passSheetRows", () => {
  it("up to 3 per satellite, soonest first, with Melbourne times", () => {
    const ps = [pass(600), pass(7200), pass(20000), pass(40000)];
    const a = item({ id: "sky:pass:iss", layer: "satellites", target_ts: ps[0].start_ts, detail: { sat: "iss", ...ps[0], passes: ps } });
    const b = passItem("hubble", 1200);
    const rows = passSheetRows(prof(layer("satellites", [a, b])), NOW);
    expect(rows.map((r) => `${r.sat}`)).toEqual(["iss", "hubble", "iss", "iss"]);
    expect(rows[0].line2).toBe("look NW → SE · max 54° · 4 min");
    expect(rows[0].line3).toMatch(/^starts \d\d:\d\d · ends \d\d:\d\d$/);
    // 1_800_000_600 s is 2027-01-15T08:10:00Z = 19:10 AEDT
    expect(rows[0].line3).toBe("starts 19:10 · ends 19:14");
  });
  it("omits the end direction when absent and is empty without passes", () => {
    const it = passItem("iss", 600, { end_dir: null });
    expect(passSheetRows(prof(layer("satellites", [it])), NOW)[0].line2).toBe("look NW · max 54° · 4 min");
    expect(passSheetRows(prof(layer("satellites", [], "fresh")), NOW)).toEqual([]);
    expect(passSheetRows(null, NOW)).toEqual([]);
  });
});
