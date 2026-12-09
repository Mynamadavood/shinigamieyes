import { ageTag } from "../freshness";
import { ACTION_WORDS, HAZARD_NAMES, LEVEL_CHIPS, STATUS_WORDS, VICEMERGENCY_URL, hazDistText } from "../hazards";
import type { Item } from "../types";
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
