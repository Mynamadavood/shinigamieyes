import { chipRowLabel } from "../chips";
import type { Chip } from "../chips";

const SVG_NS = "http://www.w3.org/2000/svg";

interface ChipEls {
  root: HTMLElement;
  kind: HTMLElement;
  band: HTMLElement;
  icon: SVGElement | null;
}

export class ChipsRow {
  private els = new Map<string, ChipEls>();
  private label = "";

  constructor(private host: HTMLElement, opts: { onTap(): void }) {
    host.addEventListener("click", () => opts.onTap());
    host.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        opts.onTap();
      }
    });
  }

  get el(): HTMLElement {
    return this.host;
  }

  update(chips: Chip[]): void {
    this.host.hidden = chips.length === 0;
    const keys = new Set(chips.map((c) => c.key));
    for (const [k, e] of this.els) {
      if (!keys.has(k as Chip["key"])) {
        e.root.remove();
        this.els.delete(k);
      }
    }
    chips.forEach((c, i) => {
      let e = this.els.get(c.key);
      if (!e) {
        const root = document.createElement("span");
        root.className = "chip";
        const kind = document.createElement("b");
        kind.className = "chip-kind";
        const band = document.createElement("span");
        band.className = "chip-band";
        root.append(kind, band);
        e = { root, kind, band, icon: null };
        this.els.set(c.key, e);
      }
      if (e.kind.textContent !== c.kind) e.kind.textContent = c.kind;
      const bandText = ` ${c.band}`;
      if (e.band.textContent !== bandText) e.band.textContent = bandText;
      e.root.classList.toggle("red", c.red);
      e.root.classList.toggle("stale", c.stale);
      if (c.red && !e.icon) {
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", "chip-icon");
        svg.setAttribute("aria-hidden", "true");
        const use = document.createElementNS(SVG_NS, "use");
        use.setAttribute("href", "/icons.svg#warn");
        svg.append(use);
        e.root.prepend(svg);
        e.icon = svg;
      } else if (!c.red && e.icon) {
        e.icon.remove();
        e.icon = null;
      }
      if (this.host.children[i] !== e.root) this.host.insertBefore(e.root, this.host.children[i] ?? null);
    });
    const label = chipRowLabel(chips);
    if (label !== this.label) {
      this.host.setAttribute("aria-label", label);
      this.label = label;
    }
  }
}
