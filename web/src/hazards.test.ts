import { describe, expect, it, vi } from "vitest";

const idb = vi.hoisted(() => ({ store: new Map<string, unknown>(), fail: false }));
vi.mock("idb-keyval", () => ({
  get: async (k: string) => { if (idb.fail) throw new Error("idb"); return idb.store.get(k); },
  set: async (k: string, v: unknown) => { if (idb.fail) throw new Error("idb"); idb.store.set(k, v); },
}));

import {
  ACTION_WORDS, DIR_WORDS, HAZARD_NAMES, LEVEL_CHIPS, STATUS_WORDS, VICEMERGENCY_URL, bannerView, hazDistText, hazardRows, hazardsNote,
  loadDismissed, pickBanner, pruneDismissed, saveDismissed,
} from "./hazards";
import type { Item, Layer, LayerStatus, Profile } from "./types";

const NOW_S = 1_800_000_000;
const NOW = NOW_S * 1000;

function haz(id: string, d: Record<string, unknown>, severity = 0): Item {
  return {
    id: `haz:${id}`, layer: "hazards", group: `haz:${id}`, name: "x", verb: "hazard", target_ts: null, kind: "environment",
    severity, detail: { kind: "grass_fire", level: null, status: null, planned: false, dist_m: 1000, dir: "N", covers: false, ...d },
    geom: null, fetched_at: NOW_S - 240, stale_after_s: 300, computed: false,
  };
}
function feed(state: string, count: number | null, asOf: number | null = NOW_S - 120): Item {
  return {
    id: "haz:feed", layer: "hazards", group: "feed", name: "Hazards feed", verb: "feed", target_ts: null, kind: "environment",
    severity: 0, detail: { feed: true, info_only: true, state, count_near: count, as_of: asOf }, geom: null,
    fetched_at: asOf ?? NOW_S, stale_after_s: 300, computed: false,
  };
}
function prof(items: Item[], status: LayerStatus = "fresh", asOf: number | null = NOW_S - 120, source = "gps"): Profile {
  const layer: Layer = { id: "hazards", status, rev: 1, as_of: asOf, attribution: "", items };
  return { server_time: NOW_S, rev: 1, location: { source, lat: null, lon: null } as Profile["location"], layers: { hazards: layer } } as Profile;
}

describe("hazDistText", () => {
  it("covers, live and pin forms", () => {
    expect(hazDistText({ covers: true }, false)).toBe("here");
    expect(hazDistText({ dist_m: 6200, dir: "NE" }, false)).toBe("6.2 km NE");
    expect(hazDistText({ dist_m: 640, dir: "SW" }, false)).toBe("640 m SW");
    expect(hazDistText({ dist_m: 6200, dir: "NE" }, true)).toBe("~6 km NE");
    expect(hazDistText({ dist_m: 300, dir: "NE" }, true)).toBe("~1 km NE");
  });
});

describe("hazardRows", () => {
  it("returns [] without the layer", () => {
    expect(hazardRows({ ...prof([]), layers: {} }, NOW)).toEqual([]);
  });

  it("caps at 5, severity 3 first then nearest, feed last", () => {
    const items = [
      ...[900, 800, 700, 600, 500, 400].map((m, i) => haz(`i${i}`, { dist_m: m }, 1)),
      haz("w", { level: "watch_and_act", dist_m: 9000 }, 3),
      feed("ok", 7),
    ];
    const rows = hazardRows(prof(items), NOW);
    expect(rows.length).toBe(6);
    expect(rows[0].id).toBe("haz:w");
    expect(rows.slice(1, 5).map((r) => r.id)).toEqual(["haz:i5", "haz:i4", "haz:i3", "haz:i2"]);
    expect(rows[5].id).toBe("haz:feed");
  });

  it("level, status and name rows", () => {
    const r = hazardRows(prof([
      haz("a", { kind: "bushfire", level: "watch_and_act", status: "not_under_control" }, 3),
      haz("b", { level: "watch_and_act" }, 3),
      haz("c", { planned: true, level: "advice", status: "patrolled" }),
      haz("d", { level: "unknown" }, 1),
      haz("e", { kind: "zzz", level: null }),
      feed("ok", 5),
    ]), NOW);
    const by = (id: string) => r.find((x) => x.id === `haz:${id}`) as (typeof r)[number];
    expect(by("a")).toMatchObject({ name: "Bushfire", band: "WATCH AND ACT", sev: 3, kindTag: "hazard · not yet under control", ageTag: "4m old" });
    expect(by("b").kindTag).toBe("hazard · warning");
    expect(by("c")).toMatchObject({ band: "PLANNED", sev: 0 });
    expect(by("d")).toMatchObject({ band: "WARNING", kindTag: "hazard · level not recognised", sev: 1 });
    expect(by("e")).toMatchObject({ name: "Incident", kindTag: "hazard" });
    expect(by("e").band).toBeUndefined();
  });

  it("pins render approximate distances", () => {
    const r = hazardRows(prof([haz("a", { dist_m: 6200, dir: "NE" }), feed("ok", 1)], "fresh", NOW_S, "pin"), NOW);
    expect(r[0].countdownText).toBe("~6 km NE");
  });

  it("feed row states", () => {
    const row = (items: Item[], st: LayerStatus = "fresh") => hazardRows(prof(items, st), NOW).at(-1)!;
    expect(row([feed("ok", 3)])).toMatchObject({ name: "Hazards feed · 2m old", countdownText: "3", kindTag: "hazards · 3 within 20 km" });
    expect(row([feed("ok", 0)])).toMatchObject({ countdownText: "0", kindTag: "hazards · none listed within 20 km" });
    expect(row([feed("loading", null, null)], "pending")).toMatchObject({ name: "Hazards feed · loading", countdownText: "--", kindTag: "hazards · first read pending" });
    expect(row([feed("stale", 2, NOW_S - 720)], "stale")).toMatchObject({ name: "Hazards feed · 12m old", kindTag: "hazards · feed late · last known shown" });
    for (const s of ["unavailable", "empty"]) {
      const f = row([feed(s, null, null)], "error");
      expect(f).toMatchObject({ name: `Hazards feed · ${s}`, countdownText: "--", kindTag: "hazards · open VicEmergency", link: VICEMERGENCY_URL });
    }
    const f = row([feed("ok", 1)]);
    expect(f).toMatchObject({ none: true, infoOnly: true, tail: 1 });
    expect(f.sev).toBe(0);
  });

  it("synthesises the feed row when haz:feed is missing", () => {
    const err = hazardRows(prof([], "error", null), NOW);
    expect(err.length).toBe(1);
    expect(err[0]).toMatchObject({ name: "Hazards feed · unavailable", kindTag: "hazards · open VicEmergency", link: VICEMERGENCY_URL });
    expect(hazardsNote(prof([], "error", null), NOW)).toBe("Hazards feed · unavailable");
    const st = hazardRows(prof([], "stale", NOW_S - 720), NOW);
    expect(st).toHaveLength(1);
    expect(st[0]).toMatchObject({ name: "Hazards feed · 12m old", kindTag: "hazards · feed late · last known shown" });
    expect(hazardsNote(prof([], "stale", NOW_S - 720), NOW)).toBe("Hazards feed · 12m old");
    const pend = hazardRows(prof([], "pending", null), NOW);
    expect(pend[0].name).toBe("Hazards feed · loading");
    expect(hazardsNote(prof([], "pending", null), NOW)).toBeNull();
  });
});

describe("hazardsNote", () => {
  it("only in stale, unavailable, empty", () => {
    expect(hazardsNote(prof([feed("stale", 1, NOW_S - 720)], "stale"), NOW)).toBe("Hazards feed · 12m old");
    expect(hazardsNote(prof([feed("unavailable", null, null)], "error"), NOW)).toBe("Hazards feed · unavailable");
    expect(hazardsNote(prof([feed("empty", null)]), NOW)).toBe("Hazards feed · empty");
    expect(hazardsNote(prof([feed("ok", 1)]), NOW)).toBeNull();
    expect(hazardsNote(prof([feed("loading", null, null)], "pending"), NOW)).toBeNull();
    expect(hazardsNote({ ...prof([]), layers: {} }, NOW)).toBeNull();
  });
});

describe("never claims safety", () => {
  it("no forbidden phrase in any table, row or note", () => {
    const bad = /all clear|safe|no hazards|no warnings|nothing nearby/i;
    const strings: string[] = [
      ...Object.values(HAZARD_NAMES), ...Object.values(STATUS_WORDS), ...Object.values(ACTION_WORDS),
      ...Object.values(DIR_WORDS), ...Object.values(LEVEL_CHIPS).map((c) => c.text),
    ];
    const items = Object.keys(LEVEL_CHIPS).flatMap((level) =>
      Object.keys(STATUS_WORDS).map((status, i) => haz(`${level}${i}`, { level, status }, 1)));
    for (const state of ["loading", "ok", "stale", "unavailable", "empty"]) {
      for (const status of ["fresh", "stale", "pending", "error"] as LayerStatus[]) {
        for (const n of [0, 3]) {
          const p = prof([...items.slice(0, 4), feed(state, n)], status);
          for (const r of hazardRows(p, NOW)) strings.push(r.name, r.kindTag, r.countdownText, r.band ?? "");
          strings.push(hazardsNote(p, NOW) ?? "");
        }
      }
    }
    for (const r of hazardRows(prof(items.concat(feed("ok", 3))), NOW)) strings.push(r.name, r.kindTag, r.band ?? "");
    for (const s of strings) expect(s).not.toMatch(bad);
    expect(STATUS_WORDS.resolved).toBe("resolved");
  });
});

describe("pickBanner and bannerView (05-08)", () => {
  const b = (id: string, rank: number, dist_m: number, extra: Record<string, unknown> = {}) =>
    haz(id, { banner: true, rank, dist_m, kind: "bushfire", level: rank === 3 ? "emergency_warning" : "watch_and_act", ...extra }, 3);
  const layerOf = (items: Item[], status: LayerStatus = "fresh") => prof(items, status).layers["hazards"];

  it("null without candidates; Advice never raises it", () => {
    expect(pickBanner(layerOf([feed("ok", 0)]), {})).toBeNull();
    expect(pickBanner(layerOf([haz("a", { level: "advice", dist_m: 2000, rank: 1 }, 1)]), {})).toBeNull();
    expect(pickBanner(undefined, {})).toBeNull();
  });

  it("highest rank first, then nearest, then lowest id; counts the rest", () => {
    const l = layerOf([b("w", 2, 4000), b("e", 3, 8000)]);
    const p = pickBanner(l, {})!;
    expect(p.item.id).toBe("haz:e");
    expect(p.more).toBe(1);
    expect(pickBanner(layerOf([b("a", 3, 9000), b("b", 3, 2000)]), {})!.item.id).toBe("haz:b");
    expect(pickBanner(layerOf([b("b", 3, 2000), b("a", 3, 2000)]), {})!.item.id).toBe("haz:a");
  });

  it("dismissal holds at the same rank, lifts on a rise, and a new equal-or-higher id shows", () => {
    expect(pickBanner(layerOf([b("w", 2, 4000)]), { "haz:w": 2 })).toBeNull();
    expect(pickBanner(layerOf([b("w", 3, 4000)]), { "haz:w": 2 })!.rank).toBe(3);
    expect(pickBanner(layerOf([b("w", 2, 4000), b("n", 2, 9000)]), { "haz:w": 2 })!.item.id).toBe("haz:n");
    // a lower new warning does not break through a dismissed higher one
    expect(pickBanner(layerOf([b("e", 3, 4000), b("n", 2, 1000)]), { "haz:e": 3 })).toBeNull();
  });

  it("pruneDismissed drops ids not in the layer", () => {
    const l = layerOf([b("w", 2, 4000)]);
    expect(pruneDismissed({ "haz:w": 2, "haz:gone": 3 }, l)).toEqual({ "haz:w": 2 });
    const same = { "haz:w": 2 };
    expect(pruneDismissed(same, l)).toBe(same);
    expect(pruneDismissed({ "haz:w": 2 }, undefined)).toEqual({});
  });

  it("load/save round-trip, corrupt values ignored, failures swallowed", async () => {
    idb.fail = false;
    await saveDismissed({ "haz:a": 2 });
    expect(await loadDismissed()).toEqual({ "haz:a": 2 });
    idb.store.set("hazard-dismissed:v1", { "haz:a": "x", "haz:b": 3 });
    expect(await loadDismissed()).toEqual({ "haz:b": 3 });
    idb.store.set("hazard-dismissed:v1", "junk");
    expect(await loadDismissed()).toEqual({});
    idb.fail = true;
    expect(await loadDismissed()).toEqual({});
    await expect(saveDismissed({ x: 1 })).resolves.toBeUndefined();
    idb.fail = false;
  });

  it("banner text: distance, more, covering, pin, stale age, spoken label", () => {
    const l = layerOf([b("w", 2, 4200, { dir: "NE" }), b("x", 2, 9000)]);
    const v = bannerView(l, pickBanner(l, {})!, NOW, false);
    expect(v.detailText).toBe("Bushfire · 4.2 km NE · +1 more");
    expect(v.levelText).toBe("WATCH AND ACT");
    expect(v.ariaLabel).toBe("Watch and act: Bushfire, 4.2 kilometres north-east. Show on map");
    const c = layerOf([b("f", 3, 0, { kind: "flood", covers: true })]);
    const cv = bannerView(c, pickBanner(c, {})!, NOW, false);
    expect(cv.detailText).toBe("Flood · here");
    expect(cv.levelText).toBe("EMERGENCY WARNING");
    const pl = layerOf([b("p", 2, 4200, { dir: "NE" })]);
    expect(bannerView(pl, pickBanner(pl, {})!, NOW, true).detailText).toBe("Bushfire · ~4 km NE");
    const st = layerOf([b("p", 2, 4200, { dir: "NE" }), feed("stale", 1, NOW_S - 720)], "stale");
    expect(bannerView(st, pickBanner(st, {})!, NOW, false).detailText).toBe("Bushfire · 4.2 km NE · 12m old");
  });
});
