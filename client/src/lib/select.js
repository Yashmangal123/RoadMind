import { ui } from './ui.js';
import { getView, vehicles } from './store.js';

/** Select a map object and (optionally) fly to it. `at` overrides the position when the object is not in the live store. */
export function selectObject(type, id, { city, focus = true, at, zoom } = {}) {
  ui.select({ type, id });
  if (!focus) return;
  let p = at ? [at.lat, at.lon, zoom || 16.5] : null;
  if (!p && type === 'vehicle') { const v = vehicles.get(id); if (v?.lat != null) p = [v.lat, v.lon, zoom || 16.5]; }
  if (!p && type === 'hazard') { const h = getView().hazards.find((x) => x.id === id); if (h) p = [h.lat, h.lon, zoom || 16.5]; }
  if (!p && type === 'emergency') { const e = getView().emergencies.find((x) => x.id === id); if (e) p = [e.lat, e.lon, zoom || 15.5]; }
  if (!p && type === 'road') {
    const e = city?.edgeIdx?.get(id);
    if (e?.path?.length) { const m = e.path[Math.floor(e.path.length / 2)]; p = [m[0], m[1], zoom || 16.5]; }
  }
  if (p) ui.focusOn(p[0], p[1], p[2]);
}
