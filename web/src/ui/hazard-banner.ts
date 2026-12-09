import "../styles/banner.css";
import type { BannerView } from "../hazards";

/** How long a new or raised warning stays announceable before age ticks are muted. */
const ANNOUNCE_MS = 1000;

export interface HazardBannerOpts {
  onTap(id: string): void;
  onDismiss(id: string, rank: number): void;
}

/** The red warning banner (D-02): mounted first in the slot, no animation, text nodes only. */
export class HazardBanner {
  private root = document.createElement("div");
  private body = document.createElement("button");
  private level = document.createElement("span");
  private detail = document.createElement("span");
  private dismiss = document.createElement("button");
  private key = "";
  private cur: BannerView | null = null;
  private quiet: ReturnType<typeof setTimeout> | undefined;

  constructor(private slot: HTMLElement, opts: HazardBannerOpts) {
    this.root.className = "hazard-banner";
    this.root.setAttribute("role", "alert");
    this.root.hidden = true;
    this.body.type = "button";
    this.body.className = "hb-body";
    this.level.className = "hb-level";
    this.detail.className = "hb-detail";
    this.body.append(this.level, this.detail);
    this.dismiss.type = "button";
    this.dismiss.className = "hb-dismiss";
    this.dismiss.setAttribute("aria-label", "Dismiss warning");
    const x = document.createElement("span");
    x.className = "hb-x";
    x.setAttribute("aria-hidden", "true");
    x.textContent = "×";
    this.dismiss.append(x);
    this.root.append(this.body, this.dismiss);
    this.body.addEventListener("click", () => this.cur && opts.onTap(this.cur.id));
    this.dismiss.addEventListener("click", () => this.cur && opts.onDismiss(this.cur.id, this.cur.rank));
    slot.prepend(this.root);
  }

  isVisible(): boolean {
    return !this.root.hidden;
  }

  update(view: BannerView | null): void {
    this.cur = view;
    if (!view) {
      this.key = "";
      clearTimeout(this.quiet);
      this.root.hidden = true;
      this.syncSlot();
      return;
    }
    this.level.textContent = view.levelText;
    this.detail.textContent = view.detailText;
    this.body.setAttribute("aria-label", view.ariaLabel);
    const key = `${view.id}|${view.rank}`;
    if (key !== this.key) {
      // new or raised warning: announce it once, then mute the ticking age
      this.key = key;
      this.detail.removeAttribute("aria-live");
      clearTimeout(this.quiet);
      this.quiet = setTimeout(() => this.detail.setAttribute("aria-live", "off"), ANNOUNCE_MS);
    }
    this.root.hidden = false;
    this.syncSlot();
  }

  private syncSlot(): void {
    const og = this.slot.querySelector<HTMLElement>(".offgrid-banner");
    this.slot.classList.toggle("has-banner", !this.root.hidden || (og !== null && !og.hidden));
  }
}
