import "../styles/location.css";

export interface StripText {
  source: string;
  label: string;
}

export class LocationStrip {
  readonly pinButton: HTMLButtonElement;
  readonly layersButton: HTMLButtonElement;
  private src = document.createElement("span");
  private lbl = document.createElement("span");

  constructor(slot: HTMLElement, onPin: () => void, onLayers: () => void = () => {}) {
    this.src.className = "loc-source";
    this.lbl.className = "loc-label";
    this.pinButton = document.createElement("button");
    this.pinButton.type = "button";
    this.pinButton.className = "pin-btn";
    this.pinButton.textContent = "PIN";
    this.pinButton.setAttribute("aria-label", "Set location");
    this.pinButton.addEventListener("click", onPin);
    const b = document.createElement("button");
    b.type = "button";
    b.className = "layers-btn";
    b.setAttribute("aria-haspopup", "dialog");
    b.setAttribute("aria-label", "Layers");
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(NS, "use");
    use.setAttribute("href", "/icons.svg#layers");
    svg.append(use);
    b.append(svg);
    b.addEventListener("click", onLayers);
    this.layersButton = b;
    slot.replaceChildren(this.src, this.lbl, b, this.pinButton);
  }

  /** Blue square + label so a hidden layer is never forgotten (T-04-14-01). */
  setSomeOff(on: boolean): void {
    this.layersButton.classList.toggle("some-off", on);
    this.layersButton.setAttribute("aria-label", on ? "Layers, some hidden" : "Layers");
  }

  set(t: StripText): void {
    this.src.textContent = t.source;
    this.lbl.textContent = t.label;
  }
}
