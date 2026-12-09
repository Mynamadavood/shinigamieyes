import { describe, expect, it } from "vitest";
import { hazardCardContent, planeCardContent, shipCardContent, shipTagWord, shipTypeWord } from "./sky-card";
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

function mover(layer: string, detail: Record<string, unknown>): Item {
  return { ...haz(detail, 0), id: `${layer}:x`, layer, name: "n", kind: "aircraft" } as Item;
}
const flat = (c: ReturnType<typeof planeCardContent>) => JSON.stringify(c);

describe("planeCardContent", () => {
  const d = {
    callsign: "QFA401", reg: "VH-VXA", type: "B738", heli: false, alt_m: 3200, gs_kmh: 783, track: 315,
    dist_m: 2100, dir: "NW", pos_ts: NOW / 1000 - 20, emergency: false,
    ownOp: "Qantas", year: "2012", hex: "7c6b2d",
  };
  it("shows vehicle facts in blue and never owner, year or hex", () => {
    const c = planeCardContent(mover("planes", d), NOW, "adsb.lol");
    expect(c.title).toBe("AIRCRAFT");
    expect(c.primary).toBe("QFA401");
    expect(c.extra).toBe("3,200 m · 2.1 km NW");
    expect(c.secondary).toEqual([
      ["Type", "B738"], ["Registration", "VH-VXA"], ["Speed", "780 km/h"], ["Heading", "north-west"], ["Position", "20 s ago"],
    ]);
    expect(c.caveats).toEqual(["Source: adsb.lol (ODbL)"]);
    expect(c.cls).toBe("plane");
    expect(flat(c)).not.toMatch(/Qantas|2012|7c6b2d/);
  });
  it("titles helicopters, adds the emergency squawk and ages past 120 s", () => {
    const c = planeCardContent(
      mover("planes", { ...d, heli: true, emergency: true, squawk: "7700", pos_ts: NOW / 1000 - 130 }), NOW, "adsb.fi",
    );
    expect(c.title).toBe("HELICOPTER");
    expect(c.secondary).toContainEqual(["Squawk", "7700 · emergency"]);
    expect(c.secondary).toContainEqual(["Position", "2 min ago"]);
    expect(c.caveats).toEqual(["Source: adsb.fi"]);
  });
  it("omits missing fields and never says unknown", () => {
    const c = planeCardContent(mover("planes", { alt_m: 400 }), NOW, null);
    expect(c.primary).toBe("Aircraft");
    expect(c.secondary).toEqual([]);
    expect(flat(c)).not.toMatch(/unknown/i);
  });
});

describe("ship words", () => {
  it("maps every type range", () => {
    const w = [20, 30, 31, 35, 36, 37, 45, 50, 51, 52, 65, 75, 85, 99, null].map(shipTypeWord);
    expect(w).toEqual([
      "WIG craft", "fishing", "towing", "military", "sailing", "pleasure craft", "high-speed craft", "pilot",
      "search and rescue", "tug", "passenger", "cargo", "tanker", "vessel", "vessel",
    ]);
    expect(shipTagWord(75)).toBe("Cargo ship");
    expect(shipTagWord(null)).toBe("Vessel");
  });
});

describe("shipCardContent", () => {
  const d = { name: "TASMAN STAR", type_code: 70, sog_kn: 18.2, cog: 45, seen_ts: NOW / 1000 - 180, dist_m: 3800, dir: "SW",
    mmsi: "123456789", imo: "9999999", callsign: "VHXX", destination: "SYDNEY" };
  it("shows type, speed, heading, last seen and the source, never identifiers", () => {
    const c = shipCardContent(mover("ships", d), NOW, "AIS via aisstream.io");
    expect(c.title).toBe("SHIP");
    expect(c.primary).toBe("TASMAN STAR");
    expect(c.secondary).toEqual([["Type", "cargo"], ["Speed", "18 kn"], ["Heading", "north-east"], ["Last seen", "3 min ago"]]);
    expect(c.caveats).toEqual(["Source: AIS via aisstream.io"]);
    expect(c.cls).toBe("ship");
    expect(flat(c)).not.toMatch(/123456789|9999999|VHXX|SYDNEY/);
  });
  it("handles stopped, just now and a missing name", () => {
    const c = shipCardContent(mover("ships", { ...d, name: null, sog_kn: 0.2, seen_ts: NOW / 1000 - 10 }), NOW, "x");
    expect(c.primary).toBe("Cargo ship");
    expect(c.secondary).toContainEqual(["Speed", "stopped"]);
    expect(c.secondary).toContainEqual(["Last seen", "just now"]);
  });
});
