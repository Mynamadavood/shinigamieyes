import { describe, expect, it, vi } from "vitest";
import type { Item, Layer } from "../types";
import { RadarOverlay, radarState } from "./radar";

const NOW = 1_800_000_000_000;
const B = [140, -39, 150, -34];
function layer(ageMin: number, over: Record<string, unknown> = {}, status: Layer["status"] = "fresh"): Layer {
  const item = {
    id: "radar:frame", layer: "radar", group: "weather", name: "Radar", verb: "", target_ts: null, kind: "info",
    severity: 0, geom: null, fetched_at: NOW / 1000 - ageMin * 60, stale_after_s: null, computed: false,
    detail: { overlay: true, url: "/api/radar/1.png", frame_ts: NOW / 1000 - ageMin * 60, bounds: B, ...over },
  } as unknown as Item;
  return { id: "radar", status, rev: 1, as_of: null, items: [item] } as unknown as Layer;
}

describe("radarState", () => {
  it("absent layer hides with no stamp", () => {
    expect(radarState(undefined, NOW, false)).toMatchObject({ show: false, stamp: null });
  });
  it("fresh frame", () => {
    const s = radarState(layer(4), NOW, false);
    expect(s).toMatchObject({ show: true, opacity: 0.5, stamp: "Radar · 4m old" });
    expect(s.coords).toEqual([[140, -34], [150, -34], [150, -39], [140, -39]]);
  });
  it("dims at 15 min, hides at 25 min or stale", () => {
    expect(radarState(layer(15), NOW, false).opacity).toBe(0.3);
    expect(radarState(layer(25), NOW, false)).toMatchObject({ show: false, stamp: "Radar · no recent frame" });
    expect(radarState(layer(2, {}, "stale"), NOW, false)).toMatchObject({ show: false, stamp: "Radar · no recent frame" });
  });
  it("rejects external, blob and bad bounds", () => {
    expect(radarState(layer(1, { url: "https://evil.example/x.png" }), NOW, false).show).toBe(false);
    expect(radarState(layer(1, { url: "blob:abc" }), NOW, false).show).toBe(false);
    expect(radarState(layer(1, { bounds: [1, NaN, 3, 4] }), NOW, false).show).toBe(false);
  });
  it("cal mode", () => {
    expect(radarState(layer(1), NOW, true)).toMatchObject({ show: true, url: "/api/radar/cal.png", opacity: 0.8 });
  });
});

describe("RadarOverlay", () => {
  function fake() {
    return {
      addSource: vi.fn(), addLayer: vi.fn(), setPaintProperty: vi.fn(), setLayoutProperty: vi.fn(),
      removeSource: vi.fn(), updateImage: vi.fn(),
      getSource() { return { updateImage: this.updateImage }; },
      getLayer: vi.fn(() => ({})),
    };
  }
  it("rebuilds after a style reload drops the source; no buildings layer adds on top (WR-06-W)", () => {
    const m = fake();
    const o = new RadarOverlay(m, document.createElement("div"));
    o.update(layer(1), NOW);
    m.getSource = () => undefined as never;
    m.getLayer.mockReturnValue(undefined as never);
    expect(() => o.update(layer(1, { url: "/api/radar/2.png" }), NOW)).not.toThrow();
    expect(m.addSource).toHaveBeenCalledTimes(2);
    expect(m.addLayer).toHaveBeenLastCalledWith(expect.objectContaining({ id: "radar" }), undefined);
  });
  it("creates once, swaps in place, dims, hides without removing the source", () => {
    const m = fake();
    const o = new RadarOverlay(m, document.createElement("div"));
    o.update(layer(1), NOW);
    expect(m.addSource).toHaveBeenCalledWith("radar", expect.objectContaining({
      attribution: "Radar © Commonwealth of Australia, Bureau of Meteorology",
    }));
    expect(m.addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: "radar" }), "buildings-3d");
    o.update(layer(1), NOW);
    expect(m.updateImage).not.toHaveBeenCalled();
    o.update(layer(1, { url: "/api/radar/2.png" }), NOW);
    expect(m.updateImage).toHaveBeenCalledTimes(1);
    o.update(layer(15, { url: "/api/radar/2.png" }), NOW);
    expect(m.setPaintProperty).toHaveBeenCalledTimes(1);
    o.update(layer(16, { url: "/api/radar/2.png" }), NOW);
    expect(m.setPaintProperty).toHaveBeenCalledTimes(1);
    o.update(undefined, NOW);
    expect(m.setLayoutProperty).toHaveBeenCalledWith("radar", "visibility", "none");
    expect(m.removeSource).not.toHaveBeenCalled();
    o.update(layer(1, { url: "/api/radar/2.png" }), NOW);
    expect(m.setLayoutProperty).toHaveBeenLastCalledWith("radar", "visibility", "visible");
  });
  it("stamp text and rect", () => {
    const host = document.createElement("div");
    const o = new RadarOverlay(fake(), host);
    expect(o.stampRect()).toBeNull();
    o.update(layer(6), NOW);
    expect(host.querySelector(".radar-stamp")?.textContent).toBe("Radar · 6m old");
  });
});
