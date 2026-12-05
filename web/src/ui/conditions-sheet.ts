import "../styles/location.css";
import { nowMs } from "../clock";
import { fmtApprox, fmtCountdown } from "../format";
import { startTicker } from "../ticker";
import type { Item, Layer, Profile } from "../types";

export const PIN_AREA_NOTE = "Values for the surrounding area, about 10 km.";
export const NO_CONDITIONS = "No conditions loaded yet.";

export type CondKey = "weather" | "rain" | "air" | "fire" | "asthma" | "uv";
export interface CondRow {
  key: CondKey;
  name: string;
  band: string | null;
  sev: 0 | 1 | 3;
  line2: string;
  line3: string;
  targetMs: number | null;
  approx: boolean;
  state: "ok" | "loading" | "unavailable";
}

// closed tables: server enum -> shown word; anything else is dropped (T-04-05-01)
const AIR_BANDS = new Set(["GOOD", "FAIR", "POOR", "VERY POOR", "EXTREMELY POOR"]);
const FIRE_BANDS = new Set(["NO RATING", "MODERATE", "HIGH", "EXTREME", "CATASTROPHIC"]);
const ASTHMA_BANDS = new Set(["MODERATE", "SEVERE", "WARNING"]);
const UV_BANDS = new Set(["LOW", "MODERATE", "HIGH", "VERY HIGH", "EXTREME"]);
const POLLUTANTS: Record<string, string> = { pm2_5: "PM2.5", pm10: "PM10", o3: "O3", no2: "NO2" };
const UNITS = new Set(["µg/m³", "ppb"]);
const DISTRICTS = new Set([
  "Mallee", "Wimmera", "South West", "North Central", "Northern Country", "North East",
  "East Gippsland", "West and South Gippsland", "Central",
]);
const SITE_RE = /^[A-Za-z0-9 .'-]{1,40}$/;

const numOr = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const sevOf = (n: number): 0 | 1 | 3 => (n >= 3 ? 3 : n >= 1 ? 1 : 0);
const word = (v: unknown, set: Set<string>): string | null =>
  typeof v === "string" && set.has(v.toUpperCase()) ? v.toUpperCase() : null;

function age(fetchedS: number, nowMillis: number): string {
  const a = Math.max(0, nowMillis / 1000 - fetchedS);
  if (a < 60) return "just now";
  if (a < 3600) return `${Math.floor(a / 60)}m ago`;
  if (a < 86400) return `${Math.floor(a / 3600)}h ago`;
  return `${Math.floor(a / 86400)}d ago`;
}

const deg = (n: number): string => `${n < 0 ? "−" : ""}${Math.abs(Math.round(n))}°`;

function stateRow(key: CondKey, name: string, layer: Layer | undefined): CondRow | null {
  if (!layer || (layer.status !== "pending" && layer.status !== "error")) return null;
  return {
    key, name, band: null, sev: 0, line2: layer.status === "pending" ? "loading" : "unavailable",
    line3: "", targetMs: null, approx: false, state: layer.status === "pending" ? "loading" : "unavailable",
  };
}

const find = (layer: Layer | undefined, id: string): Item | undefined => layer?.items.find((i) => i.id === id);

function weatherRow(layer: Layer | undefined, now: number): CondRow | null {
  const it = layer?.items.find((i) => i.detail?.["readout"] === true);
  const temp = numOr(it?.detail?.["temp_c"]);
  if (!it || temp === null) return stateRow("weather", "Weather", layer);
  const d = it.detail as Record<string, unknown>;
  const cond = typeof d["cond"] === "string" && d["cond"] ? ` ${d["cond"]}` : "";
  const feels = numOr(d["feels_c"]);
  const gust = numOr(d["gust_kmh"]);
  const parts = [`${deg(temp)}${cond}`];
  if (feels !== null) parts.push(`feels ${deg(feels)}`);
  if (d["wind_strong"] === true && gust !== null) parts.push(`gusts ${Math.round(gust)} km/h`);
  return {
    key: "weather", name: "Weather", band: null, sev: 0, line2: parts.join(" · "),
    line3: `updated ${age(it.fetched_at, now)}`, targetMs: null, approx: false, state: "ok",
  };
}

function rainRow(layer: Layer | undefined, now: number): CondRow | null {
  const it = find(layer, "weather:rain");
  const kind = it?.detail?.["kind"];
  if (!it || (kind !== "rain_start" && kind !== "rain_end" && kind !== "raining")) return null;
  const targetMs = it.target_ts !== null && kind !== "raining" ? it.target_ts * 1000 : null;
  if (kind !== "raining" && (targetMs === null || targetMs <= now)) return null;
  // the time lives only in the ticking countdown span, so the two never disagree (WR-08-W)
  return {
    key: "rain", name: "Rain", band: null, sev: 0,
    line2: kind === "raining" ? "raining now" : kind === "rain_start" ? "rain starts" : "rain ends",
    line3: "forecast, approx", targetMs, approx: true, state: "ok",
  };
}

function airRow(layer: Layer | undefined, now: number): CondRow | null {
  const it = find(layer, "air:now");
  const band = word(it?.detail?.["band"], AIR_BANDS);
  if (!it || !band) return stateRow("air", "Air quality", layer);
  const d = it.detail as Record<string, unknown>;
  const pol = typeof d["worst"] === "string" ? POLLUTANTS[d["worst"]] : undefined;
  const value = numOr(d["value"]);
  const unit = typeof d["unit"] === "string" && UNITS.has(d["unit"]) ? ` ${d["unit"]}` : "";
  const facts = [value !== null && pol ? `${pol} ${Math.round(value)}${unit}` : "", pol ? `worst: ${pol}` : ""].filter(Boolean);
  const site = typeof d["site"] === "string" && SITE_RE.test(d["site"]) ? d["site"] : null;
  const upd = `updated ${age(it.fetched_at, now)}`;
  return {
    key: "air", name: "Air quality", band, sev: sevOf(it.severity), line2: facts.join(" · "),
    line3: d["source"] === "epa" ? `${site ? `EPA site ${site} · ` : "EPA · "}${upd}` : `modelled, not a monitor · ${upd}`,
    targetMs: null, approx: false, state: "ok",
  };
}

function districtRow(
  key: "fire" | "asthma", label: string, it: Item | undefined, bands: Set<string>, layer: Layer | undefined, now: number,
): CondRow | null {
  const band = word(it?.detail?.["band"], bands);
  if (!it || !band) return key === "fire" ? stateRow("fire", label, layer) : null;
  const d = it.detail as Record<string, unknown>;
  const district = typeof d["district"] === "string" && DISTRICTS.has(d["district"]) ? d["district"] : null;
  const tb = word(d["tomorrow_band"], bands);
  const end = numOr(d["day_end_ts"]);
  const hasTomorrow = tb !== null && end !== null && end * 1000 > now; // a passed day end never reads 00:00 (WR-08-W)
  return {
    key, name: district ? `${label} · ${district}` : label, band, sev: sevOf(it.severity),
    line2: district ? `today · ${district} district` : "today",
    line3: hasTomorrow ? `tomorrow ${tb} in` : "", targetMs: hasTomorrow ? end * 1000 : null, approx: false, state: "ok",
  };
}

function asthmaRow(layer: Layer | undefined, now: number): CondRow | null {
  const warn = find(layer, "vic:asthma_warning");
  const fc = districtRow("asthma", "Thunderstorm asthma", find(layer, "vic:asthma"), ASTHMA_BANDS, layer, now);
  if (!warn) return fc;
  // an issued warning replaces the forecast band, keeping the district facts
  return { ...(fc ?? { key: "asthma", name: "Thunderstorm asthma", line2: "warning in force", line3: "", targetMs: null, approx: false, state: "ok" }), band: "WARNING", sev: 3 };
}

function uvRow(profile: Profile, now: number): CondRow | null {
  const layer = profile.layers["uv_now"];
  const it = layer?.items[0];
  const band = word(it?.detail?.["band"], UV_BANDS);
  const idx = numOr(it?.detail?.["index"]);
  if (!it || !band || idx === null) return stateRow("uv", "UV index", layer);
  const win = profile.layers["uv_window"]?.items.find((i) => i.target_ts !== null && i.target_ts * 1000 > now);
  return {
    key: "uv", name: "UV index", band, sev: sevOf(it.severity), line2: `UV ${Math.round(idx)} · Melbourne`,
    line3: win ? win.name : "", targetMs: win && win.target_ts !== null ? win.target_ts * 1000 : null,
    approx: false, state: "ok",
  };
}

/** The full conditions list in fixed order; rows with nothing to say are absent (D-06). */
export function conditionRows(profile: Profile | null, nowMillis: number): CondRow[] {
  if (!profile) return [];
  const L = profile.layers;
  return [
    weatherRow(L["weather"], nowMillis),
    rainRow(L["weather"], nowMillis),
    airRow(L["air"], nowMillis),
    districtRow("fire", "Fire danger", find(L["vic_conditions"], "vic:fire"), FIRE_BANDS, L["vic_conditions"], nowMillis),
    asthmaRow(L["vic_conditions"], nowMillis),
    uvRow(profile, nowMillis),
  ].filter((r): r is CondRow => r !== null);
}

function warnGlyph(): SVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "dis-glyph");
  const use = document.createElementNS(NS, "use");
  use.setAttribute("href", "/icons.svg#warn");
  svg.append(use);
  return svg;
}

const el = (tag: string, cls: string, text?: string): HTMLElement => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export class ConditionsSheet {
  private backdrop = el("div", "sheet-backdrop");
  private sheet = el("div", "sheet");
  private title = el("h2", "sheet-title", "CONDITIONS");
  private note = el("p", "sheet-message", PIN_AREA_NOTE);
  private list = el("div", "cond-list");
  private foot = el("div", "dis-foot");
  private closeBtn = el("button", "sheet-row dis-close", "Close") as HTMLButtonElement;
  private returnFocus: HTMLElement | null = null;
  private stopTicker: (() => void) | null = null;
  private countdowns: Array<{ el: HTMLElement; target: number; approx: boolean }> = [];
  private profile: Profile | null = null;

  constructor(host: HTMLElement, _opts: { reducedMotion: boolean }) {
    this.backdrop.hidden = true;
    this.sheet.setAttribute("role", "dialog");
    this.sheet.setAttribute("aria-modal", "true");
    this.sheet.setAttribute("aria-label", "All conditions");
    this.title.tabIndex = -1;
    this.closeBtn.type = "button";
    this.closeBtn.addEventListener("click", () => this.close());
    this.sheet.append(this.title, this.note, this.list, this.foot, this.closeBtn);
    this.backdrop.append(this.sheet);
    host.append(this.backdrop);
    this.backdrop.addEventListener("click", (e) => {
      if (e.target === this.backdrop) this.close();
    });
    this.backdrop.addEventListener("keydown", (e) => this.onKey(e));
  }

  isOpen(): boolean {
    return !this.backdrop.hidden;
  }

  open(profile: Profile | null, opener?: HTMLElement): void {
    if (!this.backdrop.hidden) return;
    this.returnFocus = opener ?? (document.activeElement as HTMLElement | null);
    this.profile = profile;
    this.render();
    this.backdrop.hidden = false;
    this.title.focus();
    this.stopTicker = startTicker((now) => this.tick(now));
  }

  /** Follow a new held profile while open (frames replace the object). */
  update(profile: Profile | null): void {
    if (this.backdrop.hidden || profile === this.profile) return;
    this.profile = profile;
    this.render();
  }

  close(): void {
    if (this.backdrop.hidden) return;
    this.stopTicker?.();
    this.stopTicker = null;
    this.backdrop.hidden = true;
    this.countdowns = [];
    this.profile = null;
    this.returnFocus?.focus();
    this.returnFocus = null;
  }

  private render(): void {
    const now = nowMs();
    const p = this.profile;
    this.countdowns = [];
    // pin: area note only, never coordinates (T-04-05-02)
    this.note.hidden = p?.location.source !== "pin";
    const rows = conditionRows(p, now);
    if (rows.length === 0) {
      this.list.replaceChildren(el("p", "sheet-message", NO_CONDITIONS));
    } else {
      this.list.replaceChildren(...rows.map((r) => this.rowEl(r, now)));
    }
    const epa = p?.layers["air"]?.items.find((i) => i.id === "air:now")?.detail?.["source"] === "epa";
    this.foot.replaceChildren(
      ...[
        "Weather data by Open-Meteo.com (CC BY 4.0)",
        epa ? "Air quality: EPA Victoria (CC BY 4.0)" : "Air quality modelled by CAMS via Open-Meteo.com",
        "Radar © Commonwealth of Australia, Bureau of Meteorology",
        "Fire danger and thunderstorm asthma: VicEmergency",
        "UV: ARPANSA",
      ].map((t) => el("div", "cond-foot-line", t)),
    );
  }

  private rowEl(r: CondRow, now: number): HTMLElement {
    const row = el("div", `cond-row${r.sev === 3 ? " s3" : r.sev === 1 ? " s1" : ""}`);
    const l1 = el("div", "cond-l1");
    l1.append(el("span", "cond-name", r.name));
    if (r.band) {
      const chip = el("span", `band${r.sev === 3 ? " s3" : r.sev === 1 ? " s1" : ""}`);
      if (r.sev === 3) chip.append(warnGlyph());
      chip.append(document.createTextNode(r.band));
      l1.append(chip);
    }
    const l2 = el("div", r.state === "ok" ? "cond-l2" : "cond-l2 dim");
    const l3 = el("div", "dis-meta");
    l3.append(el("span", "", r.line3));
    l2.textContent = r.line2;
    if (r.targetMs !== null) {
      const cd = el("span", "dis-countdown", this.cdText(r.targetMs, r.approx, now));
      l3.append(cd);
      this.countdowns.push({ el: cd, target: r.targetMs, approx: r.approx });
    }
    row.append(l1, l2, l3);
    return row;
  }

  private cdText(target: number, approx: boolean, now: number): string {
    const s = (target - now) / 1000;
    return approx ? (s > 0 ? fmtApprox(s) : "") : fmtCountdown(s);
  }

  private tick(now: number): void {
    // a target passed while open: rebuild so the row rolls on or drops (WR-08-W)
    if (this.countdowns.some((c) => c.target <= now)) {
      this.render();
      return;
    }
    for (const c of this.countdowns) {
      const t = this.cdText(c.target, c.approx, now);
      if (c.el.textContent !== t) c.el.textContent = t;
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key !== "Tab") return;
    const cur = document.activeElement;
    if (e.shiftKey && (cur === this.title || cur === this.closeBtn)) {
      // Close is the only tab stop: Shift+Tab never leaves the dialog (WR-07-W)
      e.preventDefault();
      this.closeBtn.focus();
    } else if (!e.shiftKey && cur === this.closeBtn) {
      e.preventDefault();
      this.title.focus();
    }
  }
}
