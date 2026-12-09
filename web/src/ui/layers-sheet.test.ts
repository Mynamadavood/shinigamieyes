import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TOGGLES } from "../toggles";
import { LAYERS_NOTE, LayersSheet } from "./layers-sheet";

function setup() {
  document.body.replaceChildren();
  const opener = document.createElement("button");
  document.body.append(opener);
  const onChange = vi.fn();
  const sheet = new LayersSheet(document.body, { reducedMotion: false, onChange });
  sheet.open({ ...DEFAULT_TOGGLES }, opener);
  const rows = Array.from(document.querySelectorAll<HTMLButtonElement>(".switch-row"));
  return { opener, onChange, sheet, rows };
}

describe("LayersSheet", () => {
  beforeEach(() => document.body.replaceChildren());

  it("Shift+Tab from the title or first switch wraps to Close; Tab from Close to the first switch (WR-07-W)", () => {
    const { rows } = setup();
    const back = document.querySelector(".sheet-backdrop")!;
    const tab = (shiftKey: boolean) => {
      const ev = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    const close = Array.from(back.querySelectorAll("button")).at(-1)!;
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(close);
    rows[0].focus();
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(close);
    expect(tab(false)).toBe(true);
    expect(document.activeElement).toBe(rows[0]);
  });

  it("lists eight switches in order with exact copy", () => {
    const { rows } = setup();
    const d = document.querySelector(".sheet")!;
    expect(d.getAttribute("aria-label")).toBe("Layers");
    expect(d.getAttribute("role")).toBe("dialog");
    expect(document.querySelector(".sheet-title")!.textContent).toBe("LAYERS");
    expect(rows.map((r) => r.querySelector(".switch-text")!.textContent)).toEqual([
      "HazardsFires, floods, storms and warnings",
      "CamerasCCTV and road safety cameras",
      "TransitStops, departures and disruptions",
      "VehiclesLive tram and bus positions",
      "RadarRain radar on the map",
      "ConditionsChips, weather, rain, grid and water",
      "SkySun times and UV",
      "Sky & bayPlanes, satellite passes and ships",
    ]);
    for (const r of rows) {
      expect(r.getAttribute("role")).toBe("switch");
      expect(r.getAttribute("aria-checked")).toBe("true");
      expect(r.querySelector(".switch-state")!.textContent).toBe("ON");
    }
    expect(document.querySelector(".sheet-message")!.textContent).toBe(LAYERS_NOTE);
  });

  it("flipping Conditions reports only that change", () => {
    const { rows, onChange } = setup();
    rows[5]!.click();
    expect(rows[5]!.getAttribute("aria-checked")).toBe("false");
    expect(rows[5]!.querySelector(".switch-state")!.textContent).toBe("OFF");
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_TOGGLES, conditions: false });
    rows[5]!.click();
    expect(onChange).toHaveBeenLastCalledWith(DEFAULT_TOGGLES);
  });

  it("flipping Sky & bay reports only that change", () => {
    const { rows, onChange } = setup();
    rows[7]!.click();
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_TOGGLES, skybay: false });
  });

  it("closes on Escape, backdrop and Close, returning focus", () => {
    for (const how of ["esc", "backdrop", "close"]) {
      const { opener, sheet } = setup();
      const bd = document.querySelector(".sheet-backdrop") as HTMLElement;
      if (how === "esc") bd.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      else if (how === "backdrop") bd.click();
      else (document.querySelector(".sheet > button:last-child") as HTMLElement).click();
      expect(sheet.isOpen()).toBe(false);
      expect(document.activeElement).toBe(opener);
    }
  });
});

describe("LocationStrip layers button", () => {
  it("sits before PIN and flags hidden layers", async () => {
    const { LocationStrip } = await import("./location-strip");
    const slot = document.createElement("div");
    const onLayers = vi.fn();
    const strip = new LocationStrip(slot, () => {}, onLayers);
    expect(strip.layersButton.nextElementSibling).toBe(strip.pinButton);
    expect(strip.layersButton.getAttribute("aria-label")).toBe("Layers");
    strip.setSomeOff(true);
    expect(strip.layersButton.classList.contains("some-off")).toBe(true);
    expect(strip.layersButton.getAttribute("aria-label")).toBe("Layers, some hidden");
    strip.layersButton.click();
    expect(onLayers).toHaveBeenCalled();
  });
});
