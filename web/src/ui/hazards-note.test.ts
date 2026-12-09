import { describe, expect, it } from "vitest";
import { HazardsNote } from "./hazards-note";

describe("HazardsNote", () => {
  it("shows, hides and skips equal updates", () => {
    const host = document.createElement("div");
    const n = new HazardsNote(host);
    expect(n.el.hidden).toBe(true);
    n.update("Hazards feed · 12m old");
    expect(n.el.hidden).toBe(false);
    expect(n.el.textContent).toBe("Hazards feed · 12m old");
    const node = n.el.firstChild;
    n.update("Hazards feed · 12m old");
    expect(n.el.firstChild).toBe(node);
    n.update(null);
    expect(n.el.hidden).toBe(true);
  });
});
