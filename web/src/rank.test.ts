import { describe, expect, it } from "vitest";
import type { RowVM } from "./model";
import { STRIP_SLOTS, isRed, rankStrip } from "./rank";
import type { Item } from "./types";

const NOW = 1_000_000;
const MIN = 60_000;

function row(id: string, targetMs: number | null, extra: Partial<RowVM> & { it?: Partial<Item> } = {}): RowVM {
  const { it, ...rest } = extra;
  return {
    id, name: id, kindTag: "", countdownText: "", targetMs, display: null, isFirst: false,
    item: { layer: "sun", severity: 0, detail: null, ...it } as Item,
    ageTag: "", stale: false, urgent: false, redCountdown: false, ...rest,
  };
}
const dep = (id: string, mins: number, extra: Partial<RowVM> = {}) =>
  row(id, NOW + mins * MIN, { transit: true, it: { layer: "transit_departures", detail: { walk_s: 0 } }, ...extra });
const rain = (mins: number) => row("rain", NOW + mins * MIN, { it: { layer: "weather", detail: { kind: "rain_start" } } });
const ids = (rs: RowVM[]) => rs.map((r) => r.id);

describe("rankStrip", () => {
  it("is exported with 3 slots", () => expect(STRIP_SLOTS).toBe(3));

  it("tiers: action-soon by action time, info last", () => {
    const rows = [row("golden", NOW + 10 * MIN), rain(40), dep("d", 5)];
    expect(ids(rankStrip(rows, NOW))).toEqual(["d", "rain", "golden"]);
  });

  it("red first, sooner target wins slot 1, loser is not styled red but keeps band", () => {
    const fire = row("fire", NOW + 600 * MIN, { band: "EXTREME", redBand: true, it: { layer: "vic_conditions", severity: 3 } });
    const d1 = dep("d1", 1);
    expect(ids(rankStrip([d1, fire], NOW))).toEqual(["fire", "d1"]);
    const leave = dep("leave", 1, { leaveNowRed: true, leaveNow: true });
    const out = rankStrip([fire, leave], NOW);
    expect(ids(out)).toEqual(["leave", "fire"]);
    expect(out[0].leaveNowRed).toBe(true);
    expect(out[1].band).toBe("EXTREME");
    expect(out[1].redBand).toBe(false);
    const out2 = rankStrip([leave, row("fire2", NOW + 2 * MIN, { band: "SEVERE", it: { layer: "vic_conditions", severity: 3 } })], NOW);
    expect(ids(out2)).toEqual(["leave", "fire2"]);
    const out3 = rankStrip([leave, row("fire3", NOW + 30_000, { it: { layer: "vic_conditions", severity: 3 } })], NOW);
    expect(out3[0].id).toBe("fire3");
    expect(out3[0].redBand).toBe(true);
    expect(out3[1].leaveNowRed).toBe(false);
    expect(out3[1].leaveNow).toBe(true);
  });

  it("caps transit at 2 in the strip, extras follow", () => {
    const out = rankStrip([dep("d1", 1), dep("d2", 2), dep("d3", 3), dep("d4", 4), rain(30)], NOW);
    expect(ids(out)).toEqual(["d1", "d2", "rain", "d3", "d4"]);
  });

  it("info rows only fill leftover slots", () => {
    const info = [row("price", NOW + MIN, { infoOnly: true }), row("water", null), row("uv", null)];
    const out = rankStrip([...info, dep("d1", 1), dep("d2", 2), rain(20)], NOW);
    expect(ids(out).slice(0, 3)).toEqual(["d1", "d2", "rain"]);
  });

  it("only index 0 keeps isFirst and red styling", () => {
    const sun = row("sun", NOW + 5 * MIN, { isFirst: true, redCountdown: true });
    const out = rankStrip([dep("d1", 1), dep("d2", 2), sun], NOW);
    expect(out.filter((r) => r.isFirst)).toHaveLength(1);
    expect(out[0].id).toBe("d1");
    expect(out[2].redCountdown).toBe(false);
    expect(rankStrip([sun], NOW)[0]).toMatchObject({ redCountdown: true, isFirst: true });
  });

  it("warn 3 departure is red, transit severity 3 end row is not", () => {
    const w = dep("w", 20, { warn: 3 });
    const end = row("end", NOW + MIN, { transit: true, endRow: true, it: { layer: "transit_disruptions", severity: 3 } });
    expect(isRed(w)).toBe(true);
    expect(isRed(end)).toBe(false);
    expect(ids(rankStrip([dep("d", 1), w], NOW))).toEqual(["w", "d"]);
  });

  it("stable by id, no in-place reorder, empty", () => {
    const input = [row("b", null), row("a", null)];
    expect(ids(rankStrip(input, NOW))).toEqual(["a", "b"]);
    expect(ids(input)).toEqual(["b", "a"]);
    expect(rankStrip([], NOW)).toEqual([]);
  });
});
