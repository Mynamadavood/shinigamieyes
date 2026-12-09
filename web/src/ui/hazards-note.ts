/** Corner note for a late, down or empty hazards feed. aria-hidden: the feed row carries the same text. */
export class HazardsNote {
  readonly el: HTMLElement;
  private text: string | null = null;

  constructor(host: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "hazards-note";
    this.el.hidden = true;
    this.el.setAttribute("aria-hidden", "true");
    host.appendChild(this.el);
  }

  update(text: string | null): void {
    if (text === this.text) return;
    this.text = text;
    this.el.hidden = text === null;
    this.el.textContent = text ?? "";
  }
}
