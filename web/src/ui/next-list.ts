import type { RowVM } from "../model";
import { STRIP_SLOTS } from "../rank";

interface RowEls {
  root: HTMLElement;
  name: HTMLElement;
  count: HTMLElement;
  kind: HTMLElement;
  fresh: HTMLElement;
  live: HTMLElement;
  note: Text;
  leave: HTMLElement;
  leaveWords: Text;
  leaveVal: HTMLElement;
  chip: HTMLElement;
  warn: SVGSVGElement | null;
  isLink: boolean;
  bandEl: HTMLElement | null;
  bandSev: number;
  vm: RowVM | null;
  labelMinute: number;
  targetMs: number | null;
}

function span(cls: string): HTMLElement {
  const s = document.createElement("span");
  s.className = cls;
  return s;
}

export type ListState = "loading" | "empty" | "no-data-offline" | "ready";

const EXPIRE_MS = 1200;
const EXPIRE_REDUCED_MS = 300;
const SVG_NS = "http://www.w3.org/2000/svg";
const LINK_LABEL = "Water storage unavailable here. Open Melbourne Water in Safari";

/** Departure and end rows, hazard rows (not the feed row) which focus the map (05-08), and sky/bay rows flagged `tap` (05-12). */
function rowTappable(vm: RowVM): boolean {
  if (vm.tap === true) return true;
  if (vm.transit === true) return !vm.none && (vm.stopId != null || vm.endRow === true);
  return vm.item.layer === "hazards" && !vm.none && vm.link === undefined;
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export class NextList {
  private rows = new Map<string, RowEls>();
  private stateEl: HTMLElement | null = null;
  private lastState: ListState | null = null;
  private divider: HTMLElement | null = null;

  constructor(private host: HTMLElement, private opts: { onRowTap?(row: RowVM): void } = {}) {
    host.setAttribute("role", "list");
  }

  private create(link = false): RowEls {
    const root: HTMLElement = document.createElement(link ? "a" : "div");
    root.className = "row entering";
    if (link) {
      root.setAttribute("target", "_blank");
      root.setAttribute("rel", "noopener noreferrer");
      root.setAttribute("aria-label", LINK_LABEL);
    } else root.setAttribute("role", "listitem");
    const l1 = document.createElement("div");
    l1.className = "row-line";
    const l2 = document.createElement("div");
    l2.className = "row-line";
    const name = span("row-name");
    const count = span("row-count");
    const kind = span("row-kind");
    const fresh = span("row-fresh");
    const live = span("row-live");
    const note = document.createTextNode("");
    const leave = span("row-leave");
    const leaveWords = document.createTextNode("");
    const leaveVal = span("leave-val");
    const chip = span("leave-chip");
    leave.append(leaveWords, leaveVal, chip);
    l1.append(name, count);
    l2.append(kind, leave, fresh);
    root.append(l1, l2);
    const els: RowEls = { root, name, count, kind, fresh, live, note, leave, leaveWords, leaveVal, chip, warn: null, isLink: link, bandEl: null, bandSev: 0, vm: null, labelMinute: -1, targetMs: null };
    const tap = (): void => {
      const vm = els.vm;
      if (vm && rowTappable(vm) && this.opts.onRowTap) this.opts.onRowTap(vm);
    };
    root.addEventListener("click", tap);
    root.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && root.getAttribute("role") === "button") {
        e.preventDefault();
        tap();
      }
    });
    return els;
  }

  private clearState(): void {
    if (this.stateEl) {
      this.stateEl.remove();
      this.stateEl = null;
    }
  }

  private clearRows(): void {
    for (const r of this.rows.values()) r.root.remove();
    this.rows.clear();
    this.divider?.remove();
  }

  private block(heading: string, body: string): void {
    const el = document.createElement("div");
    el.className = "list-state";
    const h = document.createElement("div");
    h.className = "list-state-head";
    h.textContent = heading;
    const b = document.createElement("div");
    b.className = "list-state-body";
    b.textContent = body;
    el.append(h, b);
    this.host.append(el);
    this.stateEl = el;
  }

  setState(state: ListState): void {
    if (state === this.lastState) return;
    this.lastState = state;
    if (state === "ready") {
      this.clearState();
      return;
    }
    this.clearState();
    this.clearRows();
    if (state === "loading") {
      const el = document.createElement("div");
      el.className = "list-state-rows";
      for (let i = 0; i < 3; i++) {
        const row = this.create();
        row.root.classList.add("placeholder");
        row.root.classList.remove("entering");
        row.name.textContent = "--";
        row.count.textContent = "--";
        row.kind.textContent = "loading";
        el.append(row.root);
      }
      this.host.append(el);
      this.stateEl = el;
    } else if (state === "empty") {
      this.block("Nothing on the radar", "No items for this spot yet. Pick another place or check back soon.");
    } else {
      this.block("No data yet", "Connect to your tailnet to load your first profile.");
    }
  }

  private label(vm: RowVM): string {
    if (vm.transit && vm.leaveText !== undefined) {
      const leave = vm.leaveText.startsWith("leave in") ? vm.leaveText.split(" · ")[0] : vm.leaveText.toLowerCase();
      return `${vm.name}, departs in ${vm.countdownText}, ${vm.live ? "live" : "scheduled"}, ${leave}`;
    }
    if (vm.item.detail?.approx === true) {
      const kind = vm.item.detail.kind;
      if (kind === "raining") return "Raining now, no end in the next 4 hours";
      if (vm.targetMs === null) return kind === "rain_end" ? "Rain ends about now" : "Rain expected about now";
      const m = /^~(?:(\d+)h )?(\d+)\s?m(?:in)?$/.exec(vm.countdownText);
      const spoken = m ? `${m[1] ? `${m[1]} ${m[1] === "1" ? "hour" : "hours"} ` : ""}${Number(m[2])} minutes` : vm.countdownText;
      return kind === "rain_end" ? `Rain ends in about ${spoken}` : `Rain expected in about ${spoken}`;
    }
    if (vm.band) return `${vm.name}, ${vm.band}, ${vm.countdownText}`;
    const base = vm.endRow ? `${vm.name}, ends in ${vm.countdownText}` : `${vm.name}, ${vm.countdownText}, ${vm.ageTag}`;
    return base;
  }

  private warnSuffix(vm: RowVM): string {
    return vm.warn === 3 ? ", service stopped" : vm.warn === 1 ? ", disruption" : "";
  }

  private updateWarn(r: RowEls, vm: RowVM): void {
    const w = vm.warn ?? 0;
    if (w === 0) {
      if (r.warn) {
        r.warn.remove();
        r.warn = null;
      }
      return;
    }
    if (!r.warn) {
      const NS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(NS, "svg");
      svg.setAttribute("aria-hidden", "true");
      const use = document.createElementNS(NS, "use");
      use.setAttribute("href", "/icons.svg#warn");
      svg.append(use);
      r.warn = svg;
    }
    r.warn.setAttribute("class", w === 3 ? "row-warn stop" : "row-warn info");
    if (r.kind.firstChild !== r.warn) r.kind.prepend(r.warn);
  }

  private updateDeparture(r: RowEls, vm: RowVM): void {
    const kindText = vm.live ? "LIVE" : "SCHED";
    if (r.live.textContent !== kindText) r.live.textContent = kindText;
    r.live.classList.toggle("sched", !vm.live);
    const note = vm.note ? ` ${vm.note}` : "";
    if (r.live.parentNode !== r.kind) {
      r.kind.textContent = "";
      const mode = vm.kindTag.split(" · ")[0];
      r.kind.append(document.createTextNode(`${mode} · `), r.live, r.note);
    }
    const mode = vm.kindTag.split(" · ")[0];
    const head = r.live.previousSibling as Text;
    if (head.data !== `${mode} · `) head.data = `${mode} · `;
    if (r.note.data !== note) r.note.data = note;
    const text = vm.leaveText ?? "";
    r.leave.hidden = false;
    let words = "";
    let val = "";
    let chip = "";
    if (vm.leaveNowRed) chip = "LEAVE NOW";
    else if (text.startsWith("leave in ")) {
      words = "leave in ";
      val = text.slice(9);
    } else words = text;
    if (r.leaveWords.data !== words) r.leaveWords.data = words;
    if (r.leaveVal.textContent !== val) r.leaveVal.textContent = val;
    if (r.chip.textContent !== chip) r.chip.textContent = chip;
    r.chip.hidden = chip === "";
    const fresh = vm.stale ? vm.ageTag : "";
    if (r.fresh.textContent !== fresh) r.fresh.textContent = fresh;
  }

  private updateKind(r: RowEls, vm: RowVM): void {
    const band = vm.band ?? "";
    if (r.kind.textContent !== band + vm.kindTag) {
      r.kind.textContent = vm.kindTag;
      r.bandEl = null;
    }
    const sev = vm.sev === 3 ? 3 : 1;
    if (r.bandEl && r.bandSev !== sev) {
      r.bandEl.remove();
      r.bandEl = null;
    }
    if (!band) {
      r.bandEl?.remove();
      r.bandEl = null;
      return;
    }
    if (!r.bandEl) {
      const chip = span(`band s${sev}`);
      if (sev === 3) {
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("class", "dis-glyph");
        const use = document.createElementNS(SVG_NS, "use");
        use.setAttribute("href", "/icons.svg#warn");
        svg.append(use);
        chip.append(svg);
      }
      chip.append(document.createTextNode(band));
      r.bandEl = chip;
      r.bandSev = sev;
    }
    if (r.kind.firstChild !== r.bandEl) r.kind.prepend(r.bandEl);
  }

  private expire(r: RowEls): void {
    r.root.classList.add("expiring");
    const ms = reducedMotion() ? EXPIRE_REDUCED_MS : EXPIRE_MS;
    setTimeout(() => r.root.remove(), ms);
  }

  private placeDivider(rows: RowVM[]): void {
    const third = rows.length > STRIP_SLOTS ? this.rows.get(rows[STRIP_SLOTS - 1].id) : undefined;
    if (!third) {
      this.divider?.remove();
      return;
    }
    if (!this.divider) {
      const d = document.createElement("div");
      d.className = "strip-end";
      d.setAttribute("role", "separator");
      this.divider = d;
    }
    const text = `everything else · ${rows.length - STRIP_SLOTS}`;
    if (this.divider.textContent !== text) this.divider.textContent = text;
    if (third.root.nextElementSibling !== this.divider) third.root.after(this.divider);
  }

  update(rows: RowVM[], nowMs: number): void {
    if (rows.length > 0) {
      this.clearState();
      this.lastState = "ready";
    }
    const seen = new Set<string>();
    const minute = Math.floor(nowMs / 60000);
    let cursor: Element | null = this.host.firstElementChild;
    for (const vm of rows) {
      seen.add(vm.id);
      let r = this.rows.get(vm.id);
      const wantLink = vm.link !== undefined;
      if (r && r.isLink !== wantLink) {
        if (cursor === r.root) cursor = cursor.nextElementSibling;
        r.root.remove();
        this.rows.delete(vm.id);
        r = undefined;
      }
      if (!r) {
        r = this.create(wantLink);
        this.rows.set(vm.id, r);
      }
      r.targetMs = vm.targetMs;
      if (r.name.textContent !== vm.name) r.name.textContent = vm.name;
      if (r.count.textContent !== vm.countdownText) r.count.textContent = vm.countdownText;
      r.vm = vm;
      const departure = vm.transit === true && vm.leaveText !== undefined;
      if (departure) {
        this.updateDeparture(r, vm);
      } else {
        this.updateKind(r, vm);
        if (r.fresh.textContent !== vm.ageTag) r.fresh.textContent = vm.ageTag;
        r.leave.hidden = true;
      }
      this.updateWarn(r, vm);
      if (vm.link !== undefined) r.root.setAttribute("href", vm.link);
      const tappable = rowTappable(vm);
      if (tappable && r.root.getAttribute("role") !== "button") {
        r.root.setAttribute("role", "button");
        r.root.tabIndex = 0;
      } else if (!tappable && r.root.getAttribute("role") === "button") {
        r.root.setAttribute("role", "listitem");
        r.root.removeAttribute("tabindex");
      }
      r.root.classList.toggle("leave-now", vm.leaveNowRed === true);
      r.root.classList.toggle("missed", vm.missed === true);
      r.root.classList.toggle("sched", vm.transit === true && vm.live === false);
      r.root.classList.toggle("first", vm.isFirst);
      r.root.classList.toggle("stale", vm.stale);
      r.root.classList.toggle("urgent", vm.urgent);
      r.root.classList.toggle("red-countdown", vm.redCountdown && vm.infoOnly !== true);
      r.root.classList.toggle("red-band", vm.redBand === true);
      r.root.classList.toggle("info", vm.infoOnly === true || wantLink);
      r.root.classList.toggle("link", wantLink);
      r.root.classList.toggle("transit", vm.transit === true);
      r.root.classList.toggle("end", vm.endRow === true);
      r.root.classList.toggle("none", vm.none === true);
      const labelKey = minute * 4 + (vm.warn ?? 0);
      if (!wantLink && r.labelMinute !== labelKey) {
        r.root.setAttribute("aria-label", this.label(vm) + this.warnSuffix(vm));
        r.labelMinute = labelKey;
      }
      while (cursor && cursor !== r.root && (cursor.classList.contains("expiring") || cursor === this.divider)) cursor = cursor.nextElementSibling;
      if (cursor === r.root) {
        cursor = cursor.nextElementSibling;
      } else {
        this.host.insertBefore(r.root, cursor);
      }
    }
    this.placeDivider(rows);
    for (const [id, r] of this.rows) {
      if (seen.has(id)) continue;
      this.rows.delete(id);
      // info rows hold `--` until replaced; they never pulse or expire (D-23); approx rain neither (WR-01-W)
      if (r.targetMs !== null && r.targetMs <= nowMs && r.vm?.infoOnly !== true && r.vm?.item.detail?.approx !== true) this.expire(r);
      else r.root.remove();
    }
  }
}
