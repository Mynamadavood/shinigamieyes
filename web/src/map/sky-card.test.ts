import { describe, expect, it } from "vitest";
import { hazardCardContent } from "./sky-card";
import { VICEMERGENCY_URL } from "../hazards";
import type { Item } from "../types";

const NOW = 1_800_000_000_000;

function haz(detail: Record<string, unknown>, severity = 3): Item {
  return {
    id: "haz:x", layer: "hazards", group: "fire", name: "Fire", verb: "", target_ts: null, kind: "environment",
    severity: severity as Item["severity"], detail, geom: { type: "Point", coordinates: [144.9, -37.8] },
    fetched_at: NOW / 1000, stale_after_s: null, computed: false,
  };
}

describe("hazardCardContent", () => {
  it("builds the watch and act card", () => {
    const c = hazardCardContent(
      haz({
        kind: "grass_fire", level: "watch_and_act", status: "not_under_control", action: "prepare_to_leave",
        dist_m: 6200, dir: "NE", loc: "Bulla Rd, Keilor North", updated_ts: NOW / 1000 - 240,
      }),
      NOW,
      false,
    );
    expect(c.title).toBe("WATCH AND ACT");
    expect(c.primary).toBe("Grass fire");
    expect(c.extra).toBe("6.2 km NE");
    expect(c.secondary).toEqual([
      ["Status", "not yet under control"],
      ["Action", "prepare to leave"],
      ["Place", "Bulla Rd, Keilor North"],
      ["Updated", "4m old"],
    ]);
    expect(c.link).toEqual({ text: "Open VicEmergency", href: VICEMERGENCY_URL });
    expect(c.caveats).toEqual(["Source: VicEmergency"]);
    expect(c.cls).toBe("hazard red");
  });
  it("titles by level, planned burn and incident", () => {
    const t = (d: Record<string, unknown>, sev = 1) => hazardCardContent(haz({ kind: "fire", ...d }, sev), NOW, false);
    expect(t({ level: null }).title).toBe("INCIDENT");
    expect(t({ level: "advice" }).title).toBe("ADVICE");
    expect(t({ level: "community_update" }, 0).title).toBe("UPDATE");
    expect(t({ level: "nonsense" }).title).toBe("WARNING");
    expect(t({ level: "unknown" }).title).toBe("WARNING");
    expect(t({ level: "emergency_warning" }, 3).title).toBe("EMERGENCY WARNING");
    const burn = t({ planned: true, level: null }, 3);
    expect(burn.title).toBe("PLANNED BURN");
    expect(burn.cls).toBe("hazard");
    expect(t({ level: null }).cls).toBe("hazard");
  });
  it("omits missing rows, never unknown", () => {
    const c = hazardCardContent(haz({ kind: "flood", status: "weird", action: "weird", loc: "  " }), NOW, false);
    expect(c.secondary).toEqual([]);
    expect(JSON.stringify(c)).not.toContain("unknown");
  });
  it("keeps markup as literal text and never carries cap/text/webBody/sourceTitle", () => {
    const c = hazardCardContent(
      haz({ kind: "fire", loc: "<b>x</b>", cap: "CAPSECRET", text: "TEXTSECRET", webBody: "BODYSECRET", sourceTitle: "TITLESECRET" }),
      NOW,
      false,
    );
    expect(c.secondary).toEqual([["Place", "<b>x</b>"]]);
    const s = JSON.stringify(c);
    for (const w of ["CAPSECRET", "TEXTSECRET", "BODYSECRET", "TITLESECRET"]) expect(s).not.toContain(w);
  });
  it("rounds to whole km with ~ for pins", () => {
    expect(hazardCardContent(haz({ kind: "fire", dist_m: 6200, dir: "NE" }), NOW, true).extra).toBe("~6 km NE");
  });
});
