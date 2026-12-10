import { afterEach, describe, expect, it, vi } from "vitest";
import type { Item, Profile } from "../types";
import { PassSheet } from "./pass-sheet";

const NOW = 1_800_000_000_000;
const S = NOW / 1000;

function pass(start: number, dir = "NW") {
  return { start_ts: S + start, end_ts: S + start + 240, dir, end_dir: "SE", max_el: 54, duration_s: 240 };
}
function profile(starts: number[] = [600]): Profile {
  const items: Item[] = [
    {
      id: "sky:pass:iss", layer: "satellites", group: "pass_iss", name: "ISS visible", verb: "visible",
      target_ts: S + starts[0], kind: "environment", severity: 0, geom: null, fetched_at: S, stale_after_s: null, computed: true,
      detail: { sat: "iss", ...pass(starts[0]), passes: starts.map((s) => pass(s)) },
    },
  ];
  return {
    server_time: S, rev: 1, location: { source: "gps", lat: null, lon: null },
    layers: { satellites: { id: "satellites", status: "fresh", rev: 1, as_of: S, attribution: "", items } },
  };
}

describe("PassSheet", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });
  function setup() {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    document.body.replaceChildren();
    const btn = document.createElement("button");
    document.body.append(btn);
    return { btn, sheet: new PassSheet(document.body, { reducedMotion: false }) };
  }

  it("is a labelled modal dialog titled VISIBLE PASSES with focus on the title", () => {
    const { sheet, btn } = setup();
    sheet.open(profile(), btn);
    const d = document.querySelector(".sheet") as HTMLElement;
    expect(d.getAttribute("role")).toBe("dialog");
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(d.getAttribute("aria-label")).toBe("Visible passes");
    expect(document.querySelector(".sheet-title")?.textContent).toBe("VISIBLE PASSES");
    expect(document.activeElement).toBe(document.querySelector(".sheet-title"));
    sheet.close();
  });

  it("lists passes soonest first with the three lines in Melbourne time", () => {
    const { sheet, btn } = setup();
    sheet.open(profile([600, 7200]), btn);
    const rows = [...document.querySelectorAll(".pass-row")];
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector(".pass-name")?.textContent).toBe("ISS");
    expect(rows[0].querySelector(".pass-countdown")?.textContent).toBe("10:00");
    expect(rows[0].querySelector(".pass-l2")?.textContent).toBe("look NW → SE · max 54° · 4 min");
    expect(rows[0].querySelector(".pass-l3")?.textContent).toBe("starts 19:10 · ends 19:14");
    expect(rows[1].querySelector(".pass-countdown")?.textContent).toBe("2h 0m");
    sheet.close();
  });

  it("shows the empty message and the footer", () => {
    const { sheet, btn } = setup();
    sheet.open({ ...profile(), layers: {} }, btn);
    expect(document.querySelector(".pass-list .sheet-message")?.textContent).toBe("No visible pass in the next 10 days.");
    expect(document.querySelector(".dis-foot")?.textContent).toContain("Visible means a dark sky, the satellite sunlit and at least 10° up.");
    expect(document.querySelector(".dis-foot")?.textContent).toContain("Satellite elements: CelesTrak");
    sheet.close();
  });

  it("ticks countdown text nodes only", () => {
    const { sheet, btn } = setup();
    sheet.open(profile([600]), btn);
    const cd = document.querySelector(".pass-countdown") as HTMLElement;
    const row = document.querySelector(".pass-row");
    vi.advanceTimersByTime(5000);
    expect(document.querySelector(".pass-row")).toBe(row);
    expect(cd.textContent).toBe("09:55");
    sheet.close();
    vi.advanceTimersByTime(5000);
    expect(cd.textContent).toBe("09:55");
  });

  it("closes by Close, backdrop and Escape, returning focus; Tab is trapped", () => {
    const { sheet, btn } = setup();
    sheet.open(profile(), btn);
    (document.querySelector(".dis-close") as HTMLElement).click();
    expect(sheet.isOpen()).toBe(false);
    expect(document.activeElement).toBe(btn);
    sheet.open(profile(), btn);
    (document.querySelector(".sheet-backdrop") as HTMLElement).click();
    expect(sheet.isOpen()).toBe(false);
    sheet.open(profile(), btn);
    const close = document.querySelector(".dis-close") as HTMLElement;
    close.focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    close.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(document.querySelector(".sheet-title"));
    document.querySelector(".sheet")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sheet.isOpen()).toBe(false);
  });

  it("has no style attribute anywhere", () => {
    const { sheet, btn } = setup();
    sheet.open(profile([600, 7200]), btn);
    expect(document.querySelector("[style]")).toBeNull();
    sheet.close();
  });
});
