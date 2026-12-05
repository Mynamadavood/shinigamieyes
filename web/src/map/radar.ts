import { ageTag } from "../freshness";
import type { Item, Layer } from "../types";
import type { Rect } from "./edge-pointers";

type Coords = [[number, number], [number, number], [number, number], [number, number]];
export interface RadarState {
  show: boolean;
  url: string | null;
  coords: Coords | null;
  opacity: 0.5 | 0.3 | 0.8;
  stamp: string | null;
}

const ATTRIBUTION = "Radar © Commonwealth of Australia, Bureau of Meteorology";
const CAL_URL = "/api/radar/cal.png";
const NO_FRAME = "Radar · no recent frame";
const HIDDEN: RadarState = { show: false, url: null, coords: null, opacity: 0.5, stamp: null };

function boundsCoords(b: unknown): Coords | null {
  if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  const [w, s, e, n] = b as number[];
  return [[w!, n!], [e!, n!], [e!, s!], [w!, s!]];
}

/** Pure: what the radar overlay should look like for this layer at this time (D-02). */
export function radarState(layer: Layer | undefined, nowMs: number, cal: boolean): RadarState {
  const item: Item | undefined = layer?.items.find((it) => it.id === "radar:frame");
  if (!layer || !item) return HIDDEN;
  const d = item.detail ?? {};
  const coords = boundsCoords(d["bounds"]);
  const url = typeof d["url"] === "string" ? d["url"] : "";
  // same-origin radar URLs only: never a third-party or in-memory image (T-04-11-01)
  if (!coords || !url.startsWith("/api/radar/")) return HIDDEN;
  if (cal) return { show: true, url: CAL_URL, coords, opacity: 0.8, stamp: null };
  const ts = typeof d["frame_ts"] === "number" && Number.isFinite(d["frame_ts"]) ? d["frame_ts"] : item.fetched_at;
  const ageS = nowMs / 1000 - ts;
  if (layer.status === "stale" || layer.status === "error" || ageS > 1200) {
    return { show: false, url: null, coords: null, opacity: 0.5, stamp: NO_FRAME };
  }
  return {
    show: true,
    url,
    coords,
    opacity: ageS <= 600 ? 0.5 : 0.3,
    stamp: `Radar · ${ageTag({ ...item, fetched_at: ts, computed: false }, nowMs)}`,
  };
}

interface RadarMap {
  addSource(id: string, spec: unknown): unknown;
  addLayer(spec: unknown, before?: string): unknown;
  getSource(id: string): unknown;
  getLayer(id: string): unknown;
  setPaintProperty(id: string, prop: string, v: unknown): unknown;
  setLayoutProperty(id: string, prop: string, v: unknown): unknown;
}
interface ImageSourceLike {
  updateImage(o: { url: string; coordinates: Coords }): void;
}

export class RadarOverlay {
  private created = false;
  private url: string | null = null;
  private opacity: number | null = null;
  private visible: boolean | null = null;
  private readonly stampEl: HTMLElement;

  constructor(private readonly map: RadarMap, host: HTMLElement) {
    this.stampEl = document.createElement("div");
    this.stampEl.className = "radar-stamp";
    this.stampEl.hidden = true;
    host.appendChild(this.stampEl);
  }

  update(layer: Layer | undefined, nowMs: number, cal = false): void {
    const st = radarState(layer, nowMs, cal);
    this.stampEl.hidden = st.stamp === null;
    this.stampEl.textContent = st.stamp ?? "";
    // a style reload drops the source: build it again rather than call into undefined (WR-06-W)
    if (this.created && !this.map.getSource("radar")) {
      this.created = false;
      this.url = null;
      this.opacity = null;
      this.visible = null;
    }
    if (st.show && st.url && st.coords) {
      if (!this.created) {
        this.map.addSource("radar", { type: "image", url: st.url, coordinates: st.coords, attribution: ATTRIBUTION });
        this.map.addLayer(
          {
            id: "radar",
            type: "raster",
            source: "radar",
            paint: { "raster-opacity": st.opacity, "raster-fade-duration": 0, "raster-resampling": "nearest" },
          },
          this.map.getLayer("buildings-3d") ? "buildings-3d" : undefined,
        );
        this.created = true;
        this.url = st.url;
        this.opacity = st.opacity;
        this.visible = true;
        return;
      }
      if (st.url !== this.url) {
        (this.map.getSource("radar") as ImageSourceLike).updateImage({ url: st.url, coordinates: st.coords });
        this.url = st.url;
      }
      if (st.opacity !== this.opacity) {
        this.map.setPaintProperty("radar", "raster-opacity", st.opacity);
        this.opacity = st.opacity;
      }
      this.setVisible(true);
    } else if (this.created) {
      this.setVisible(false); // source stays loaded so a toggle back on is instant (D-15)
    }
  }

  private setVisible(v: boolean): void {
    if (this.visible === v) return;
    this.map.setLayoutProperty("radar", "visibility", v ? "visible" : "none");
    this.visible = v;
  }

  stampRect(): Rect | null {
    if (this.stampEl.hidden) return null;
    const b = this.stampEl.getBoundingClientRect();
    if (b.width === 0 && b.height === 0) return null;
    return { top: b.top, left: b.left, right: b.right, bottom: b.bottom };
  }
}
