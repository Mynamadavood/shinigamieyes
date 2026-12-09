import { ageTag } from "../freshness";
import { ACTION_WORDS, DIR_WORDS, HAZARD_NAMES, LEVEL_CHIPS, STATUS_WORDS, VICEMERGENCY_URL, hazDistText } from "../hazards";
import type { Item } from "../types";
import { fmtDistance } from "./camera-card";
import type { CardContent } from "./card";

const MAX_LOC = 60;

/** Card copy for a hazard item: closed tables plus the sanitised `loc`; never cap/text/webBody/sourceTitle. */
export function hazardCardContent(item: Item, nowMs: number, approx: boolean): CardContent {
  const d = item.detail ?? {};
  const planned = d["planned"] === true;
  const title = planned
    ? "PLANNED BURN"
    : d["level"] === null || d["level"] === undefined
      ? "INCIDENT"
      : (LEVEL_CHIPS[String(d["level"])] ?? LEVEL_CHIPS["unknown"]).text;
  const secondary: Array<[string, string]> = [];
  const status = STATUS_WORDS[String(d["status"])];
  if (status) secondary.push(["Status", status]);
  const action = ACTION_WORDS[String(d["action"])];
  if (action) secondary.push(["Action", action]);
  const loc = typeof d["loc"] === "string" ? d["loc"].trim().slice(0, MAX_LOC) : "";
  if (loc) secondary.push(["Place", loc]);
  const upd = d["updated_ts"];
  if (typeof upd === "number" && Number.isFinite(upd)) {
    secondary.push(["Updated", ageTag({ ...item, fetched_at: upd, computed: false }, nowMs)]);
  }
  return {
    title,
    primary: HAZARD_NAMES[String(d["kind"])] ?? "Incident",
    extra: hazDistText(d, approx),
    secondary,
    caveats: ["Source: VicEmergency"],
    link: { text: "Open VicEmergency", href: VICEMERGENCY_URL },
    cls: item.severity === 3 && !planned ? "hazard red" : "hazard",
  };
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, max = 20): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Heading word from an angle in degrees, or null. */
function headingWord(deg: unknown): string | null {
  const a = num(deg);
  return a === null ? null : (DIR_WORDS[COMPASS[Math.round((((a % 360) + 360) % 360) / 45) % 8]] ?? null);
}

/** `3,200 m` (the server already rounds to 100 m). */
export function fmtAlt(m: number): string {
  return `${Math.round(m).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")} m`;
}

/** Tag and card id for an aircraft: callsign, else registration, else ICAO type, else `Aircraft`. */
export function planeId(d: Record<string, unknown>): string {
  return str(d["callsign"], 8) || str(d["reg"], 8) || str(d["type"], 8) || "Aircraft";
}

function distLine(d: Record<string, unknown>, alt: string | null): string {
  const m = num(d["dist_m"]);
  const dir = typeof d["dir"] === "string" && d["dir"] in DIR_WORDS ? ` ${d["dir"]}` : "";
  const far = m === null ? "" : `${fmtDistance(m)}${dir}`;
  return [alt, far].filter(Boolean).join(" · ");
}

/** Card for a plane: vehicle facts only, never owner, operator, year or the hex id. */
export function planeCardContent(item: Item, nowMs: number, source: string | null): CardContent {
  const d = item.detail ?? {};
  const alt = num(d["alt_m"]);
  const rows: Array<[string, string]> = [];
  const type = str(d["type"], 8);
  if (type) rows.push(["Type", type]);
  const reg = str(d["reg"], 8);
  if (reg) rows.push(["Registration", reg]);
  const gs = num(d["gs_kmh"]);
  if (gs !== null) rows.push(["Speed", `${Math.round(gs / 10) * 10} km/h`]);
  const head = headingWord(d["track"]);
  if (head) rows.push(["Heading", head]);
  if (d["emergency"] === true && str(d["squawk"], 4)) rows.push(["Squawk", `${str(d["squawk"], 4)} · emergency`]);
  const ts = num(d["pos_ts"]);
  if (ts !== null) {
    const s = Math.max(0, Math.round(nowMs / 1000 - ts));
    rows.push(["Position", s < 120 ? `${s} s ago` : `${Math.floor(s / 60)} min ago`]);
  }
  return {
    title: d["heli"] === true ? "HELICOPTER" : "AIRCRAFT",
    primary: planeId(d),
    extra: distLine(d, alt === null ? null : fmtAlt(alt)),
    secondary: rows,
    caveats: [source === "adsb.fi" ? "Source: adsb.fi" : "Source: adsb.lol (ODbL)"],
    cls: "plane",
  };
}

const SHIP_TYPES: Array<[number, number, string, string]> = [
  [20, 29, "WIG craft", "Vessel"], [30, 30, "fishing", "Fishing boat"], [31, 32, "towing", "Tug"],
  [35, 35, "military", "Vessel"], [36, 36, "sailing", "Sailing boat"], [37, 37, "pleasure craft", "Vessel"],
  [40, 49, "high-speed craft", "Vessel"], [50, 50, "pilot", "Pilot boat"], [51, 51, "search and rescue", "Vessel"],
  [52, 52, "tug", "Tug"], [60, 69, "passenger", "Passenger ship"], [70, 79, "cargo", "Cargo ship"],
  [80, 89, "tanker", "Tanker"],
];
const shipRow = (code: unknown) =>
  typeof code === "number" ? SHIP_TYPES.find(([lo, hi]) => code >= lo && code <= hi) : undefined;

/** Card word for an ITU ship type code. */
export const shipTypeWord = (code: unknown): string => shipRow(code)?.[2] ?? "vessel";
/** Tag fallback word while a ship has no name. */
export const shipTagWord = (code: unknown): string => shipRow(code)?.[3] ?? "Vessel";

/** Card for a ship: type, speed, heading and last seen; never MMSI, IMO, call sign or destination. */
export function shipCardContent(item: Item, nowMs: number, sourceName: string | null): CardContent {
  const d = item.detail ?? {};
  const rows: Array<[string, string]> = [["Type", shipTypeWord(d["type_code"])]];
  const sog = num(d["sog_kn"]);
  if (sog !== null) rows.push(["Speed", sog < 0.5 ? "stopped" : `${Math.round(sog)} kn`]);
  const head = headingWord(d["cog"]);
  if (head) rows.push(["Heading", head]);
  const ts = num(d["seen_ts"]);
  if (ts !== null) {
    const s = Math.max(0, nowMs / 1000 - ts);
    rows.push(["Last seen", s < 60 ? "just now" : `${Math.floor(s / 60)} min ago`]);
  }
  const name = str(d["name"]);
  return {
    title: "SHIP",
    primary: name || shipTagWord(d["type_code"]),
    extra: distLine(d, null),
    secondary: rows,
    caveats: sourceName ? [`Source: ${str(sourceName, 40)}`] : [],
    cls: "ship",
  };
}
