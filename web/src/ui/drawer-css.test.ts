import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Regression (CR-01-W): the footer and credits line sat inside the 240px peek, so slot 3 of the
// strip was clipped. The peek must hold the 3 slots, and the footer and credits stay out of it.
describe("drawer peek budget", () => {
  const tokens = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf8");
  const app = readFileSync(resolve(process.cwd(), "src/styles/app.css"), "utf8");
  const px = (name: string): number => {
    const m = tokens.match(new RegExp(`--${name}:\\s*(\\d+)px`));
    expect(m, name).not.toBeNull();
    return Number(m![1]);
  };

  it("fits border + handle + list padding + slot 1 (72) + slot 2 (60) + slot 3 (60)", () => {
    const gap = px("s-sm");
    const slot1 = 2 * gap + px("lh-display") + px("lh-label") + 2 * px("bw");
    const slot = 2 * gap + px("lh-countdown") + px("lh-label") + 2 * px("bw");
    expect(slot1).toBe(72);
    expect(slot).toBe(60);
    const need = px("bw") + px("drawer-handle") + gap + slot1 + gap + slot + gap + slot;
    expect(px("drawer-peek")).toBeGreaterThanOrEqual(need);
    // no more than one list padding of slack: the bottom of the screen stays uncluttered
    expect(px("drawer-peek")).toBeLessThanOrEqual(need + gap);
  });

  it("hides the footer and credits at peek", () => {
    expect(app).toMatch(/\.drawer:not\(\.open\) \.footer, \.drawer:not\(\.open\) \.footer-attrib \{ display: none; \}/);
  });

  it("keeps a band chip inside the 18px kind line", () => {
    expect(app).toMatch(/\.row-kind \.band \{ height: var\(--lh-label\); \}/);
  });
});
