import { describe, expect, it } from "vitest";
import { mountShell } from "./shell";

describe("mountShell", () => {
  it("returns connected slots in map, hud, drawer order", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const s = mountShell(root);
    for (const v of Object.values(s)) expect(v.isConnected).toBe(true);
    expect(s.titleText.textContent).toBe("SHINIGAMI EYES");
    const kids = [...root.children];
    expect(kids.indexOf(s.mapHost)).toBeLessThan(kids.indexOf(s.hud));
    expect(kids.indexOf(s.hud)).toBeLessThan(kids.indexOf(s.drawer));
  });
});

describe("chip slot and ChipsRow", () => {
  it("orders hud children and starts hidden", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const s = mountShell(root);
    const kids = [...s.hud.children];
    expect(kids.slice(0, 4)).toEqual([s.titleBar, s.bannerSlot, s.chipSlot, s.locationSlot]);
    expect(s.chipSlot.className).toBe("chip-row");
    expect(s.chipSlot.getAttribute("role")).toBe("button");
    expect(s.chipSlot.getAttribute("tabindex")).toBe("0");
    expect(s.chipSlot.hidden).toBe(true);
  });
  it("updates in place, taps, labels", async () => {
    const { ChipsRow } = await import("./chips-row");
    const host = document.createElement("div");
    let taps = 0;
    const row = new ChipsRow(host, { onTap: () => taps++ });
    row.update([]);
    expect(host.hidden).toBe(true);
    const fire = { key: "fire", layer: "vic_conditions", kind: "FIRE", band: "extreme", red: true, stale: false } as const;
    const air = { key: "air", layer: "air", kind: "AIR", band: "poor", red: false, stale: false } as const;
    row.update([fire, air]);
    expect(host.hidden).toBe(false);
    const [c1, c2] = [...host.children];
    expect(c1.classList.contains("red")).toBe(true);
    expect(c1.querySelector("use")?.getAttribute("href")).toBe("/icons.svg#warn");
    expect(c1.textContent).toBe("FIRE extreme");
    expect(c2.classList.contains("red")).toBe(false);
    row.update([fire, air]);
    expect([...host.children]).toEqual([c1, c2]);
    row.update([fire, { ...air, band: "very poor", red: true }]);
    expect(host.children[1]).toBe(c2);
    expect(c2.classList.contains("red")).toBe(true);
    expect(c2.textContent).toBe("AIR very poor");
    expect(host.getAttribute("aria-label")).toBe("Conditions: fire danger extreme, air very poor. Show all conditions");
    host.click();
    host.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    host.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    expect(taps).toBe(3);
  });
});
