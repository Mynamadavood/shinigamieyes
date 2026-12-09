import type { RowVM } from "./model";
import { passActionMs } from "./sky";

export const STRIP_SLOTS = 3;
const MAX_STRIP_TRANSIT = 2;

export function isRed(row: RowVM): boolean {
  return row.leaveNowRed === true || row.warn === 3 || (row.transit !== true && row.item.severity === 3);
}

/** Milliseconds until action is needed; Infinity for info rows. */
function actionMs(r: RowVM, nowMs: number): number {
  const d = r.item.detail ?? {};
  if (r.transit === true) {
    if (r.missed || r.none || r.endRow || r.targetMs === null) return Infinity;
    return r.targetMs - Number(d.walk_s ?? 0) * 1000 - nowMs;
  }
  if (r.item.layer === "weather") {
    if (d.kind === "raining" || (d.kind === "rain_start" && r.targetMs === null)) return 0; // started rain (WR-01-W)
    if ((d.kind === "rain_start" || d.kind === "rain_end") && r.targetMs !== null) return r.targetMs - nowMs;
  }
  if (r.item.layer === "uv_window" && r.targetMs !== null) return r.targetMs - nowMs;
  if (r.item.layer === "satellites") return passActionMs(r, nowMs);
  if (r.item.layer === "hazards" && (d.level === "advice" || d.level === "unknown") && hazDist(r) <= 10_000) return 0;
  return Infinity;
}

const hazDist = (r: RowVM): number => (r.item.layer === "hazards" && typeof r.item.detail?.dist_m === "number" ? r.item.detail.dist_m : Infinity);

const byId = (a: RowVM, b: RowVM): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** "Soonest that needs action" order for the next strip (D-10..D-12, D-24). Returns new row copies. */
export function rankStrip(rows: RowVM[], nowMs: number): RowVM[] {
  const all = rows.map((r) => ({ ...r }));
  const copies = all.filter((r) => r.tail === undefined);
  const tailRows = all.filter((r) => r.tail !== undefined).sort((a, b) => (a.tail as number) - (b.tail as number) || byId(a, b));
  const red = copies.filter(isRed);
  const rest = copies.filter((r) => !isRed(r));
  const act = new Map(rest.map((r) => [r, actionMs(r, nowMs)]));
  const soon = rest.filter((r) => Number.isFinite(act.get(r)));
  const info = rest.filter((r) => !Number.isFinite(act.get(r)));
  red.sort((a, b) => (a.targetMs ?? nowMs) - (b.targetMs ?? nowMs) || b.item.severity - a.item.severity || hazDist(a) - hazDist(b) || byId(a, b));
  soon.sort((a, b) => (act.get(a) as number) - (act.get(b) as number) || hazDist(a) - hazDist(b) || byId(a, b));
  const timed = info.filter((r) => r.targetMs !== null).sort((a, b) => (a.targetMs as number) - (b.targetMs as number) || byId(a, b));
  const valued = info.filter((r) => r.targetMs === null).sort((a, b) => hazDist(a) - hazDist(b) || byId(a, b));
  const ordered = [...red, ...soon, ...timed, ...valued, ...tailRows];

  const strip: RowVM[] = [];
  const overflow: RowVM[] = [];
  const tail: RowVM[] = [];
  let transit = 0;
  for (const r of ordered) {
    if (strip.length >= STRIP_SLOTS) tail.push(r);
    else if (r.transit === true && transit >= MAX_STRIP_TRANSIT) overflow.push(r);
    else {
      if (r.transit === true) transit++;
      strip.push(r);
    }
  }
  const out = [...strip, ...overflow, ...tail];
  out.forEach((r, i) => {
    r.isFirst = i === 0;
    if (i > 0) {
      r.leaveNowRed = false;
      r.redCountdown = false;
      r.redBand = false;
    }
  });
  if (out[0]) out[0].redBand = out[0].transit !== true && out[0].item.severity === 3;
  return out;
}
