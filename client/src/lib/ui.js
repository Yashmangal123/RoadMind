import { useSyncExternalStore } from 'react';

/**
 * Small UI-state store shared by the canvas, the command palette, the timeline and the guided demo.
 * (Server/live data stays in lib/store.js; this holds only view state: selection, map focus, follow, panel layout.)
 *
 * selection: { type: 'vehicle' | 'hazard' | 'emergency' | 'road', id } | null
 */
const state = {
  selection: null,
  focus: null, // { lat, lon, zoom, k } — k changes on every request so the same target can be re-focused
  followId: null,
  paletteOpen: false,
  pulseCollapsed: false,
  timelineOpen: false,
  sheetSize: 'compact', // 'compact' | 'expanded'
  layers: { vehicles: true, hazards: true, emergencies: true, routes: true, places: true, tiles: false },
  roadMode: 'risk',
  view3d: true, // tilted 3D map plane
  filter: { kinds: new Set(), status: 'ALL', search: '' },
  pickedUnit: null, // dispatch mode: unit highlighted on the map / in the comparison list
  tlOffset: 16, // bottom offset (px) available to the guided-demo bar
};
const subs = new Set();
let snapshot = { ...state };
const emit = () => { snapshot = { ...state }; subs.forEach((f) => f()); };

export const ui = {
  get: () => snapshot,
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  select(selection, { focus = true } = {}) {
    state.selection = selection;
    if (!selection || selection.type !== 'vehicle') state.followId = null;
    if (selection?.type !== 'emergency') state.pickedUnit = null;
    emit();
    return focus;
  },
  clearSelection() { if (state.selection) { state.selection = null; state.followId = null; state.pickedUnit = null; emit(); } },
  focusOn(lat, lon, zoom = 16.5) { if (lat == null || lon == null) return; state.focus = { lat, lon, zoom, k: Math.random() }; emit(); },
  follow(id) { state.followId = id; emit(); },
  set(patch) { Object.assign(state, patch); emit(); },
  setLayers(patch) { state.layers = { ...state.layers, ...patch }; emit(); },
  setFilter(patch) { state.filter = { ...state.filter, ...patch }; emit(); },
  openPalette() { if (!state.paletteOpen) { state.paletteOpen = true; emit(); } },
  closePalette() { if (state.paletteOpen) { state.paletteOpen = false; emit(); } },
};

/** Subscribe to a slice: useUI((s) => s.selection). Primitive/identity-stable slices avoid extra renders. */
export const useUI = (sel = (s) => s) => useSyncExternalStore(ui.subscribe, () => sel(snapshot), () => sel(snapshot));
