import { describe, expect, it, vi } from "vitest";
import type { RowVM } from "../model";
import type { Profile } from "../types";
import { Readouts, cameraCountText, cornerRows, disruptionReadout, weatherReadout } from "./readouts";

function row(id: string, targetMs: number | null, extra: Partial<RowVM> = {}): RowVM {
  return {
    id, name: id, kindTag: "", countdownText: targetMs === null ? "5" : "01:00", targetMs, display: null,
    isFirst: false, item: {} as RowVM["item"], ageTag: "", stale: false, urgent: false, redCountdown: false, ...extra,
  };
}

describe("cornerRows", () => {
  it("max 2, timed first by soonest, then value-only", () => {
    const out = cornerRows([row("v", null), row("b", 200), row("a", 100), row("c", 300)]);
    expect(out.map((r) => r.id)).toEqual(["a", "b"]);
    expect(cornerRows([row("v", null), row("a", 100)]).map((r) => r.id)).toEqual(["a", "v"]);
  });
});

describe("cornerRows transit", () => {
  it("ignores transit rows", () => {
    const out = cornerRows([row("t", 50, { transit: true }), row("n", null, { transit: true, none: true }), row("a", 100)]);
    expect(out.map((r) => r.id)).toEqual(["a"]);
  });
});

describe("cornerRows env exclusions", () => {
  const mk = (extra: Record<string, unknown>) => ({ item: extra as unknown as RowVM["item"] });
  it("excludes info_only and sev 3 rows, keeps rain", () => {
    const out = cornerRows([
      row("price", 120, mk({ detail: { info_only: true } })),
      row("fire", 10, mk({ severity: 3 })),
      row("sun", 1800),
      row("rain", 900, { countdownText: "~30 min", ...mk({ layer: "weather", detail: { kind: "rain_start" } }) }),
    ]);
    expect(out.map((r) => r.id)).toEqual(["rain", "sun"]);
    expect(out[0].countdownText).toBe("~30 min");
  });
});

describe("Readouts", () => {
  it("renders name/countdown, urgent class, in-place update, aria once a minute", () => {
    const l = document.createElement("div");
    const r = document.createElement("div");
    const ro = new Readouts(l, r);
    ro.update([row("a", 100, { redCountdown: true })], null, 0);
    const node = l.querySelector(".readout") as HTMLElement;
    expect(node.querySelector(".readout-name")?.textContent).toBe("a");
    expect(node.querySelector(".readout-countdown")?.textContent).toBe("01:00");
    expect(node.classList.contains("urgent")).toBe(true);
    expect(node.getAttribute("aria-label")).toBe("a, 01:00");
    ro.update([row("a", 100, { countdownText: "00:59" })], null, 1000);
    expect(l.querySelector(".readout")).toBe(node);
    expect(node.querySelector(".readout-countdown")?.textContent).toBe("00:59");
    expect(node.classList.contains("urgent")).toBe(false);
    expect(node.getAttribute("aria-label")).toBe("a, 01:00");
    ro.update([row("a", 100, { countdownText: "00:01" })], null, 61_000);
    expect(node.getAttribute("aria-label")).toBe("a, 00:01");
  });
});

describe("cameraCountText", () => {
  const prof = (count: number | null, source: "gps" | "pin" = "gps", status = "fresh"): Profile => ({
    server_time: 0, rev: 0,
    location: { source, lat: null, lon: null },
    layers: count === null ? {} : {
      cameras_cctv: {
        id: "cameras_cctv", status: status as "fresh", rev: 0, as_of: 0, attribution: "",
        items: [{ id: "s", layer: "cameras_cctv", group: "summary", name: "summary", verb: "", target_ts: null,
          kind: "infrastructure", severity: 0, detail: { summary: true, count, radius_m: 150 }, geom: null,
          fetched_at: 0, stale_after_s: null, computed: true }],
      },
    },
  });
  it("covers the six copy cases", () => {
    expect(cameraCountText(prof(6))).toEqual({ num: "6", rest: " cameras · 150 m · mapped, not exhaustive" });
    expect(cameraCountText(prof(1))).toEqual({ num: "1", rest: " camera · 150 m · mapped, not exhaustive" });
    expect(cameraCountText(prof(0))).toEqual({ num: "0", rest: " mapped cameras · 150 m · not exhaustive" });
    expect(cameraCountText(prof(null))).toEqual({ num: null, rest: "Cameras · not loaded yet" });
    expect(cameraCountText(prof(3, "gps", "pending"))).toEqual({ num: null, rest: "Cameras · not loaded yet" });
    const noLayer = prof(3, "pin");
    delete (noLayer.layers as Record<string, unknown>)["cameras_cctv"];
    expect(cameraCountText(noLayer)).toEqual({ num: null, rest: "Cameras · not shown for saved places" });
    expect(cameraCountText(prof(4, "pin"))).toEqual({ num: "4", rest: " cameras · 150 m · mapped, not exhaustive" });
    expect(cameraCountText(null)).toEqual({ num: null, rest: "Cameras · not loaded yet" });
  });
  it("hides when the Cameras family is off instead of a false reason (WR-03-W)", () => {
    const r = document.createElement("div");
    const ro = new Readouts(document.createElement("div"), r);
    ro.update([], prof(4), 0, false);
    const el = r.querySelector(".readout-cameras") as HTMLElement;
    expect(el.hidden).toBe(true);
    ro.update([], prof(4), 1, true);
    expect(el.hidden).toBe(false);
    expect(el.querySelector(".count-num")?.textContent).toBe("4");
  });
  it("renders in the right column without red or 'no cameras'", () => {
    const l = document.createElement("div");
    const r = document.createElement("div");
    const ro = new Readouts(l, r);
    ro.update([], prof(0), 0);
    const el = r.querySelector(".readout-cameras") as HTMLElement;
    expect(el.textContent?.toLowerCase()).not.toContain("no cameras");
    expect(el.classList.contains("urgent")).toBe(false);
    expect(el.querySelector(".count-num")?.textContent).toBe("0");
    ro.update([], prof(6), 1);
    expect(r.querySelectorAll(".readout-cameras").length).toBe(1);
    expect(el.querySelector(".count-num")?.textContent).toBe("6");
  });
});

describe("disruption readout", () => {
  const di = (sev: number, n = 0) => ({
    id: `dis:${sev}:${n}`, layer: "transit_disruptions", group: "disruption", name: "x", verb: "ends",
    target_ts: null, kind: "infrastructure" as const, severity: sev, detail: { title: "t" }, geom: null,
    fetched_at: 0, stale_after_s: 600, computed: false,
  });
  const prof = (items: ReturnType<typeof di>[] | null, status = "fresh"): Profile => ({
    server_time: 0, rev: 0, location: { source: "gps", lat: null, lon: null },
    layers: items === null ? {} : {
      transit_disruptions: { id: "transit_disruptions", status: status as "fresh", rev: 0, as_of: 0, attribution: "", items },
    },
  });
  it("computes visibility, count copy and red", () => {
    expect(disruptionReadout(prof([di(0, 1), di(0, 2)]))).toMatchObject({ visible: true, n: 2, red: false, text: { num: "2", rest: " disruptions · your routes" } });
    expect(disruptionReadout(prof([di(0)])).text.rest).toBe(" disruption · your routes");
    expect(disruptionReadout(prof([])).visible).toBe(false);
    expect(disruptionReadout(prof([di(0)], "pending")).visible).toBe(false);
    expect(disruptionReadout(prof(null)).visible).toBe(false);
    expect(disruptionReadout(null).visible).toBe(false);
    expect(disruptionReadout(prof([di(0), di(3)])).red).toBe(true);
  });
  it("renders a button below cameras, hides, toggles red, taps", () => {
    const l = document.createElement("div");
    const r = document.createElement("div");
    const tap = vi.fn();
    const ro = new Readouts(l, r, { onDisruptionsTap: tap });
    ro.update([], prof([di(0, 1), di(0, 2)]), 0);
    const b = r.querySelector("button.readout.readout-disruptions") as HTMLButtonElement;
    expect(r.children[1]).toBe(r.querySelector(".readout-cameras"));
    expect(r.children[2]).toBe(b);
    expect(b.hidden).toBe(false);
    expect(b.querySelector(".count-num")?.textContent).toBe("2");
    expect(b.getAttribute("aria-label")).toBe("2 disruptions on your routes, show list");
    expect(b.classList.contains("red")).toBe(false);
    ro.update([], prof([di(3)]), 1);
    expect(b.classList.contains("red")).toBe(true);
    expect(b.getAttribute("aria-label")).toBe("1 disruption on your routes, show list, service stopped on at least one");
    b.click();
    expect(tap).toHaveBeenCalledTimes(1);
    ro.update([], prof([]), 2);
    expect(b.hidden).toBe(true);
    ro.update([], null, 3);
    expect(b.hidden).toBe(true);
  });
});

describe("weatherReadout (04-02)", () => {
  const NOWMS = 1_000_000;
  const wx = (detail: Record<string, unknown>, status = "fresh", fetched = NOWMS / 1000): Profile =>
    ({
      server_time: 0, rev: 1, location: { source: "default", lat: null, lon: null },
      layers: {
        weather: {
          id: "weather", status, rev: 1, as_of: 0, attribution: "",
          items: Object.keys(detail).length
            ? [{ id: "weather:now", layer: "weather", group: "now", name: "Weather", verb: "", target_ts: null, kind: "environment",
                severity: 0, detail: { readout: true, ...detail }, geom: null, fetched_at: fetched, stale_after_s: 1800, computed: false }]
            : [],
        },
      },
    }) as unknown as Profile;
  const base = { temp_c: 18.2, feels_c: 16.1, cond: "cloudy", gust_kmh: 22, wind_strong: false };

  it("fresh", () => {
    const w = weatherReadout(wx(base), NOWMS);
    expect(w).toMatchObject({ visible: true, line1: "18\u00b0 cloudy", line2: "feels 16\u00b0", line3: null, stale: false });
    expect(w.label).toBe("Weather 18 degrees, cloudy, feels like 16. Show all conditions");
  });
  it("strong gusts", () => {
    const w = weatherReadout(wx({ ...base, gust_kmh: 52, wind_strong: true }), NOWMS);
    expect(w.line3).toBe("gusts 52 km/h");
    expect(w.label).toContain(", gusts 52 kilometres an hour");
  });
  it("null cond and negative temp", () => {
    expect(weatherReadout(wx({ ...base, cond: null }), NOWMS).line1).toBe("18\u00b0");
    expect(weatherReadout(wx({ ...base, temp_c: -2.4 }), NOWMS).line1.startsWith("\u22122\u00b0")).toBe(true);
  });
  it("loading, unavailable, stale, absent", () => {
    expect(weatherReadout(wx({}, "pending"), NOWMS)).toMatchObject({ line1: "Weather", line2: "loading" });
    expect(weatherReadout(wx({}, "error"), NOWMS)).toMatchObject({ line1: "Weather", line2: "unavailable" });
    const s = weatherReadout(wx(base, "stale", NOWMS / 1000 - 1500), NOWMS);
    expect(s.stale).toBe(true);
    expect(s.line2).toBe("feels 16\u00b0 \u00b7 25m old");
    expect(weatherReadout(prof0(), NOWMS).visible).toBe(false);
  });
  function prof0(): Profile {
    return { server_time: 0, rev: 1, location: { source: "default", lat: null, lon: null }, layers: {} } as unknown as Profile;
  }

  it("is first child of the right column, taps through, hides without layer", () => {
    const l = document.createElement("div");
    const r = document.createElement("div");
    const onWeatherTap = vi.fn();
    const ro = new Readouts(l, r, { onWeatherTap });
    ro.update([], wx(base), NOWMS);
    const btn = r.firstElementChild as HTMLButtonElement;
    expect(btn.classList.contains("readout-weather")).toBe(true);
    expect(btn.hidden).toBe(false);
    expect(ro.weatherEl).toBe(btn);
    expect(btn.querySelector(".rw-1")?.textContent).toBe("18\u00b0 cloudy");
    expect(btn.classList.contains("urgent")).toBe(false);
    btn.click();
    expect(onWeatherTap).toHaveBeenCalledOnce();
    ro.update([], prof0(), NOWMS);
    expect(btn.hidden).toBe(true);
  });
});

describe("cornerRows sky and bay", () => {
  const NOW = 1_000_000;
  const mk = (id: string, layer: string, startMin: number) =>
    row(id, NOW + startMin * 60_000, { item: { layer, target_ts: (NOW + startMin * 60_000) / 1000, severity: 0 } as unknown as RowVM["item"] });
  it("a pass within 10 min or in progress is eligible; later passes, planes and ships are not", () => {
    const out = cornerRows(
      [mk("p5", "satellites", 5), mk("pnow", "satellites", -1), mk("p30", "satellites", 30), mk("air", "planes", 1), mk("bay", "ships", 1)],
      NOW,
    );
    expect(out.map((r) => r.id)).toEqual(["pnow", "p5"]);
  });
});
