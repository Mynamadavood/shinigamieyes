import "../styles/location.css";
import { FAMILIES, type Family, type Toggles } from "../toggles";

export const LAYERS_NOTE =
  "Red warnings always show, even when their layer is off. Hidden on this phone only; data keeps updating.";

const COPY: Record<Family, [string, string]> = {
  hazards: ["Hazards", "Fires, floods, storms and warnings"],
  cameras: ["Cameras", "CCTV and road safety cameras"],
  transit: ["Transit", "Stops, departures and disruptions"],
  vehicles: ["Vehicles", "Live tram and bus positions"],
  radar: ["Radar", "Rain radar on the map"],
  conditions: ["Conditions", "Chips, weather, rain, grid and water"],
  sky: ["Sky", "Sun times and UV"],
  skybay: ["Sky & bay", "Planes, satellite passes and ships"],
};

export class LayersSheet {
  private backdrop = document.createElement("div");
  private sheet = document.createElement("div");
  private title = document.createElement("h2");
  private rows = new Map<Family, { btn: HTMLButtonElement; state: HTMLElement }>();
  private toggles: Toggles | null = null;
  private returnFocus: HTMLElement | null = null;

  // reducedMotion is honoured by CSS (prefers-reduced-motion); kept in opts for parity with the other sheets
  constructor(
    host: HTMLElement,
    private opts: { reducedMotion: boolean; onChange(t: Toggles): void },
  ) {
    this.backdrop.className = "sheet-backdrop";
    this.backdrop.hidden = true;
    this.sheet.className = "sheet";
    this.sheet.setAttribute("role", "dialog");
    this.sheet.setAttribute("aria-modal", "true");
    this.sheet.setAttribute("aria-label", "Layers");
    this.title.className = "sheet-title";
    this.title.tabIndex = -1;
    this.title.textContent = "LAYERS";
    this.sheet.append(this.title);
    for (const f of FAMILIES) this.sheet.append(this.buildRow(f));
    const note = document.createElement("p");
    note.className = "sheet-message";
    note.textContent = LAYERS_NOTE;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "sheet-row";
    close.textContent = "Close";
    close.addEventListener("click", () => this.close());
    this.sheet.append(note, close);
    this.backdrop.append(this.sheet);
    host.append(this.backdrop);
    this.backdrop.addEventListener("click", (e) => {
      if (e.target === this.backdrop) this.close();
    });
    this.backdrop.addEventListener("keydown", (e) => this.onKey(e));
  }

  private buildRow(f: Family): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sheet-row switch-row";
    btn.setAttribute("role", "switch");
    const text = document.createElement("span");
    text.className = "switch-text";
    const name = document.createElement("span");
    name.textContent = COPY[f][0];
    const desc = document.createElement("span");
    desc.className = "switch-desc";
    desc.textContent = COPY[f][1];
    text.append(name, desc);
    const state = document.createElement("span");
    state.className = "switch-state";
    const track = document.createElement("span");
    track.className = "switch";
    track.setAttribute("aria-hidden", "true");
    const thumb = document.createElement("span");
    thumb.className = "switch-thumb";
    track.append(thumb);
    btn.append(text, state, track);
    btn.addEventListener("click", () => {
      if (!this.toggles) return;
      this.toggles = { ...this.toggles, [f]: !this.toggles[f] };
      this.sync();
      this.opts.onChange({ ...this.toggles });
    });
    this.rows.set(f, { btn, state });
    return btn;
  }

  private sync(): void {
    for (const [f, r] of this.rows) {
      const on = this.toggles?.[f] !== false;
      r.btn.setAttribute("aria-checked", String(on));
      r.state.textContent = on ? "ON" : "OFF";
    }
  }

  isOpen(): boolean {
    return !this.backdrop.hidden;
  }

  /** Follow a change made elsewhere (AppHandle, late boot read) while the sheet is open (WR-09-W). */
  update(toggles: Toggles): void {
    if (this.backdrop.hidden) return;
    this.toggles = { ...toggles };
    this.sync();
  }

  open(toggles: Toggles, opener?: HTMLElement): void {
    if (!this.backdrop.hidden) return;
    this.toggles = { ...toggles };
    this.sync();
    this.returnFocus = opener ?? (document.activeElement as HTMLElement | null);
    this.backdrop.hidden = false;
    this.title.focus();
  }

  close(): void {
    if (this.backdrop.hidden) return;
    this.backdrop.hidden = true;
    this.returnFocus?.focus();
    this.returnFocus = null;
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key !== "Tab") return;
    // tab order is the buttons only; the title (tabindex -1) holds focus on open (WR-07-W)
    const f = Array.from(this.sheet.querySelectorAll<HTMLElement>("button:not([disabled])"));
    const first = f[0]!;
    const last = f[f.length - 1]!;
    const cur = document.activeElement;
    if (e.shiftKey && (cur === first || cur === this.title)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && cur === last) {
      e.preventDefault();
      first.focus();
    }
  }
}
