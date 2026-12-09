import type { Profile } from "../types";

export interface StyleTokens {
  bg: string;
  land: string;
  water: string;
  park: string;
  roadMinor: string;
  roadMajor: string;
  rail: string;
  building: string;
  buildingHot: string;
  mapLabel: string;
  frame: string;
}

export type MapView =
  | { kind: "gps"; lat: number; lon: number; accuracy: number }
  | { kind: "search"; lat: number; lon: number; label: string }
  | { kind: "pin"; lat: number; lon: number; label: string; placeId: string }
  | { kind: "none" };

export interface MapDeps {
  host: HTMLElement;
  controls: HTMLElement;
  origin: string;
  reducedMotion: boolean;
  onLongPress(p: { lat: number; lon: number }): void;
  onUseGps(): void;
  onMapTap(): void;
}

export interface MapHandle {
  setView(v: MapView): void;
  setProfile(p: Profile | null): void;
  resize(): void;
  /** ease to a transit stop in the current profile and open its card; false when absent */
  focusStop(stopId: number): boolean;
  /** ease to a tagged item (stop, hazard, camera) by id and open its card; false when it has no position */
  focusItem(itemId: string): boolean;
  /** frame every rendered tag of a layer (planes, ships) plus David; false when none is rendered */
  fitLayer(layerId: string): boolean;
  destroy(): void;
}
