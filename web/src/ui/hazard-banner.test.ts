import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { HazardBanner } from "./hazard-banner";
import type { BannerView } from "../hazards";

const view = (over: Partial<BannerView> = {}): BannerView => ({
  id: "haz:a", rank: 2, levelText: "WATCH AND ACT", detailText: "Bushfire · 4.2 km NE",
  ariaLabel: "Watch and act: Bushfire, 4.2 kilometres north-east. Show on map", ...over,
});

let slot: HTMLElement;
let tap: ReturnType<typeof vi.fn<(id: string) => void>>;
let dis: ReturnType<typeof vi.fn<(id: string, rank: number) => void>>;
beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div class="banner-slot"><div class="offgrid-banner" hidden></div></div>';
  slot = document.querySelector(".banner-slot")!;
  tap = vi.fn();
  dis = vi.fn();
});
afterEach(() => vi.useRealTimers());
const mk = () => new HazardBanner(slot, { onTap: tap, onDismiss: dis });
const root = () => slot.querySelector<HTMLElement>(".hazard-banner")!;
const detail = () => root().querySelector<HTMLElement>(".hb-detail")!;

describe("HazardBanner", () => {
  it("prepends above OFF-GRID; has-banner while shown", () => {
    const b = mk();
    expect(slot.firstElementChild).toBe(root());
    expect(root().hidden).toBe(true);
    b.update(view());
    expect(root().hidden).toBe(false);
    expect(slot.classList.contains("has-banner")).toBe(true);
    b.update(null);
    expect(slot.classList.contains("has-banner")).toBe(false);
  });

  it("shows at once with level and detail; null hides at once with no fade class", () => {
    const b = mk();
    b.update(view());
    expect(root().querySelector(".hb-level")!.textContent).toBe("WATCH AND ACT");
    expect(detail().textContent).toBe("Bushfire · 4.2 km NE");
    b.update(null);
    expect(root().hidden).toBe(true);
    expect(root().className).toBe("hazard-banner");
  });

  it("role alert; announcement muted after the first show and re-enabled by a rise or new id", () => {
    const b = mk();
    expect(root().getAttribute("role")).toBe("alert");
    b.update(view());
    vi.advanceTimersByTime(1100);
    expect(detail().getAttribute("aria-live")).toBe("off");
    b.update(view({ detailText: "Bushfire · 4.3 km NE" })); // a tick
    expect(detail().getAttribute("aria-live")).toBe("off");
    b.update(view({ rank: 3 }));
    expect(detail().hasAttribute("aria-live")).toBe(false);
    vi.advanceTimersByTime(1100);
    expect(detail().getAttribute("aria-live")).toBe("off");
    b.update(view({ id: "haz:b", rank: 3 }));
    expect(detail().hasAttribute("aria-live")).toBe(false);
  });

  it("dismiss and body taps carry the id and rank; labels are set", () => {
    const b = mk();
    b.update(view({ rank: 3 }));
    const d = root().querySelector<HTMLButtonElement>(".hb-dismiss")!;
    expect(d.getAttribute("aria-label")).toBe("Dismiss warning");
    expect(d.type).toBe("button");
    d.click();
    expect(dis).toHaveBeenCalledWith("haz:a", 3);
    const body = root().querySelector<HTMLButtonElement>(".hb-body")!;
    expect(body.getAttribute("aria-label")).toBe("Watch and act: Bushfire, 4.2 kilometres north-east. Show on map");
    body.click();
    expect(tap).toHaveBeenCalledWith("haz:a");
  });

  it("no style attributes, no animation or transition in the css", () => {
    mk().update(view());
    expect(root().querySelectorAll("[style]").length).toBe(0);
    expect(root().hasAttribute("style")).toBe(false);
    const css = readFileSync("src/styles/banner.css", "utf-8");
    const block = css.slice(css.indexOf(".hazard-banner {"));
    expect(block).not.toMatch(/animation|transition/);
  });
});
