import "../styles/location.css";
import { nowMs } from "../clock";
import { fmtCountdown } from "../format";
import { passSheetRows } from "../sky";
import type { PassSheetRow } from "../sky";
import { startTicker } from "../ticker";
import type { Profile } from "../types";

export const NO_PASSES = "No visible pass in the next 10 days.";
export const VISIBLE_NOTE = "Visible means a dark sky, the satellite sunlit and at least 10° up.";
export const CELESTRAK_CREDIT = "Satellite elements: CelesTrak";

const el = (tag: string, cls: string, text?: string): HTMLElement => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** VISIBLE PASSES: up to 3 passes per satellite in the next 10 days, soonest first (D-05). */
export class PassSheet {
  private backdrop = el("div", "sheet-backdrop");
  private sheet = el("div", "sheet");
  private title = el("h2", "sheet-title", "VISIBLE PASSES");
  private list = el("div", "pass-list");
  private foot = el("div", "dis-foot");
  private closeBtn = el("button", "sheet-row dis-close", "Close") as HTMLButtonElement;
  private returnFocus: HTMLElement | null = null;
  private stopTicker: (() => void) | null = null;
  private countdowns: Array<{ el: HTMLElement; row: PassSheetRow }> = [];
  private profile: Profile | null = null;

  constructor(host: HTMLElement, _opts: { reducedMotion: boolean }) {
    this.backdrop.hidden = true;
    this.sheet.setAttribute("role", "dialog");
    this.sheet.setAttribute("aria-modal", "true");
    this.sheet.setAttribute("aria-label", "Visible passes");
    this.title.tabIndex = -1;
    this.closeBtn.type = "button";
    this.closeBtn.addEventListener("click", () => this.close());
    this.foot.append(el("div", "cond-foot-line", VISIBLE_NOTE), el("div", "cond-foot-line", CELESTRAK_CREDIT));
    this.sheet.append(this.title, this.list, this.foot, this.closeBtn);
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
    this.render(nowMs());
    this.backdrop.hidden = false;
    this.title.focus();
    this.stopTicker = startTicker((now) => this.tick(now));
  }

  /** Follow a new held profile while open (frames replace the object). */
  update(profile: Profile | null): void {
    if (this.backdrop.hidden || profile === this.profile) return;
    this.profile = profile;
    this.render(nowMs());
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

  private cd(r: PassSheetRow, now: number): string {
    return fmtCountdown(((now >= r.startMs ? r.endMs : r.startMs) - now) / 1000);
  }

  private render(now: number): void {
    this.countdowns = [];
    const rows = passSheetRows(this.profile, now);
    if (rows.length === 0) {
      this.list.replaceChildren(el("p", "sheet-message", NO_PASSES));
      return;
    }
    this.list.replaceChildren(
      ...rows.map((r) => {
        const row = el("div", "pass-row");
        const l1 = el("div", "pass-l1");
        const cd = el("span", "pass-countdown", this.cd(r, now));
        l1.append(el("span", "pass-name", r.inProgress ? `${r.name} now` : r.name), cd);
        row.append(l1, el("div", "pass-l2", r.line2), el("div", "pass-l3", r.line3));
        this.countdowns.push({ el: cd, row: r });
        return row;
      }),
    );
  }

  private tick(now: number): void {
    // a pass started or ended while open: rebuild so the rows roll on or drop
    if (this.countdowns.some((c) => c.row.endMs <= now || c.row.inProgress !== c.row.startMs <= now)) {
      this.render(now);
      return;
    }
    for (const c of this.countdowns) {
      const t = this.cd(c.row, now);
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
      e.preventDefault();
      this.closeBtn.focus();
    } else if (!e.shiftKey && cur === this.closeBtn) {
      e.preventDefault();
      this.title.focus();
    }
  }
}
