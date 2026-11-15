import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { solveHomography, applyHomography } from '../lib/homography.js';
import 'leaflet/dist/leaflet.css';
import { vehicles, risk, getView, subscribe, noteRender } from '../lib/store.js';
import { routeLatLngs, nodeLatLng, heatColor } from '../lib/city.js';
import { HAZARD_COLORS, PRIORITY_COLORS, STATUS_COLORS } from '../lib/format.js';

const KIND_COLOR = { PERSONAL: '#8A87A0', COMMERCIAL: '#8A87A0', DELIVERY: '#0EA5E9', BUS: '#F59E0B', AMBULANCE: '#EF4444', FIRE_ENGINE: '#F97316', POLICE: '#0EA5E9', RECOVERY: '#F5C26B' };
const EMERGENCY_KINDS = new Set(['AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY']);
const CLS_WIDTH = { BRIDGE: 6, RING: 4, ARTERIAL: 3.5, LOCAL: 1.8 };
const ROAD_IDLE = '#CBC8E0'; // inactive roads stay quiet so hazards, routes and selections carry the contrast

/**
 * Canvas-rendered live map (Leaflet, preferCanvas).
 *  - Default basemap is a "blueprint": the simulated road graph itself, so nothing implies these are real roads.
 *  - Optional real tiles (OpenStreetMap data via CARTO, attributed) can be toggled for context.
 *  - Vehicles are read straight from the store's mutable Map at ~12 fps and eased toward their latest position, so a
 *    burst of socket messages never forces React renders.
 */
const reduceMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export default function MapView({ city, layers, roadMode = 'risk', filter, selectedId, selected, onSelectVehicle, onSelectHazard, onSelectEmergency, onSelectRoad, overlay, focus, followId, className, padding, tilt }) {
  const el = useRef(null);
  const S = useRef({}); // imperative state
  const props = useRef({}); props.current = { layers, roadMode, filter, selectedId, selected, followId, onSelectVehicle, onSelectHazard, onSelectEmergency, onSelectRoad, overlay, padding };

  useEffect(() => {
    const map = L.map(el.current, { preferCanvas: true, zoomControl: false, attributionControl: true, zoomSnap: 0.25, minZoom: 12, maxZoom: 18 });
    // 3D view: the map plane is CSS-tilted, so map pointer events are mapped back to flat container coordinates exactly.
    const box = map.getContainer(); const orig = map.mouseEventToContainerPoint.bind(map);
    const marks = [0, 1, 2, 3].map(() => { const d = document.createElement('i'); d.className = 'hcorner'; d.setAttribute('aria-hidden', 'true'); box.appendChild(d); return d; });
    map.mouseEventToContainerPoint = (e) => {
      if (!box.classList.contains('tilt3d')) return orig(e);
      const w = box.clientWidth; const h = box.clientHeight; const pts = [[0, 0], [w, 0], [w, h], [0, h]];
      const scr = marks.map((m, i) => { m.style.left = `${pts[i][0]}px`; m.style.top = `${pts[i][1]}px`; const r = m.getBoundingClientRect(); return [r.left, r.top]; });
      const H = solveHomography(scr, pts); if (!H) return orig(e);
      const [x, y] = applyHomography(H, e.clientX, e.clientY); return L.point(x, y);
    };
    L.control.zoom({ position: 'topleft', zoomInTitle: 'Zoom in', zoomOutTitle: 'Zoom out' }).addTo(map);
    const b = city.bounds; const pad = props.current.padding || { tl: [24, 24], br: [24, 24] }; map.fitBounds([[b.minLat, b.minLon], [b.maxLat, b.maxLon]], { paddingTopLeft: pad.tl, paddingBottomRight: pad.br, animate: false });
    map.attributionControl.setPrefix(false);
    map.attributionControl.addAttribution('Simulated city “Rivermark” — roads and vehicles are synthetic');
    const canvas = L.canvas({ padding: 0.3 });
    const groups = { roads: L.layerGroup().addTo(map), places: L.layerGroup().addTo(map), routes: L.layerGroup().addTo(map), cand: L.layerGroup().addTo(map), hazards: L.layerGroup().addTo(map), emergencies: L.layerGroup().addTo(map), vehicles: L.layerGroup().addTo(map), sel: L.layerGroup().addTo(map) };
    const s = S.current = { map, canvas, groups, roads: new Map(), veh: new Map(), hz: new Map(), em: new Map(), rt: new Map(), cand: new Map(), tile: null, lastRisk: -1, lastView: null };

    for (const e of city.edgeIdx.values()) {
      const line = L.polyline(e.path, { renderer: canvas, color: ROAD_IDLE, weight: CLS_WIDTH[e.cls] || 2, opacity: 0.9, lineCap: 'round' });
      line.on('click', () => props.current.onSelectRoad?.(e.id));
      line.bindTooltip(() => { const t = risk.get(e.id); return `<b>${e.name}</b> · ${e.cls.toLowerCase()} · ${e.lenM} m<br/>limit ${e.limit} km/h${t ? `<br/>risk score ${Math.round(t[1] * 100)}/100 (heuristic) · congestion ${(t[2] * 100).toFixed(0)}%` : ''}`; }, { sticky: true });
      line.addTo(groups.roads); s.roads.set(e.id, line);
    }
    for (const n of city.nodeIdx.values()) if (n.signal) L.circleMarker([n.lat, n.lon], { renderer: canvas, radius: 2.2, color: '#F59E0B', weight: 1, fillOpacity: 0.9, interactive: false }).addTo(groups.places);
    for (const d of city.depots) { const n = city.nodeIdx.get(d.node); if (n) L.circleMarker([n.lat, n.lon], { renderer: canvas, radius: 6, color: '#0EA5E9', weight: 1.5, fillColor: '#FFFFFF', fillOpacity: 1 }).bindTooltip(`${d.name}`).addTo(groups.places); }
    for (const h of city.hospitals) { const n = city.nodeIdx.get(h.node); if (n) L.circleMarker([n.lat, n.lon], { renderer: canvas, radius: 7, color: '#EF4444', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`Hospital · ${h.name}`).addTo(groups.places); }

    let raf = 0; let last = 0; let alive = true;
    const frame = (t) => {
      if (!alive) return; raf = requestAnimationFrame(frame);
      if (t - last < 80) return; last = t;
      const t0 = performance.now(); paintVehicles(s, props.current); noteRender(performance.now() - t0);
    };
    raf = requestAnimationFrame(frame);
    const unsub = subscribe(() => syncOverlays(s, city, props.current));
    syncOverlays(s, city, props.current);
    return () => { alive = false; cancelAnimationFrame(raf); unsub(); map.remove(); S.current = {}; };
  }, [city]);

  useEffect(() => { const s = S.current; if (s.map) { applyRoads(s, props.current); syncOverlays(s, city, props.current); } }, [roadMode, layers, filter, selectedId]);
  useEffect(() => { // real-tile toggle (attribution required by OSM / CARTO)
    const s = S.current; if (!s.map) return;
    if (layers.tiles && !s.tile) { s.tile = L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { attribution: '© OpenStreetMap contributors © CARTO', maxZoom: 19, opacity: 0.55 }).addTo(s.map); s.tile.bringToBack(); }
    if (!layers.tiles && s.tile) { s.map.removeLayer(s.tile); s.tile = null; }
  }, [layers.tiles]);
  useEffect(() => { const s = S.current; if (!s.map || !focus) return; if (reduceMotion()) s.map.setView([focus.lat, focus.lon], focus.zoom || 16, { animate: false }); else s.map.flyTo([focus.lat, focus.lon], focus.zoom || 16, { duration: 0.8 }); }, [focus]);
  useEffect(() => { const s = S.current; if (s.map) syncCandidates(s, city, props.current); }, [overlay, city]);
  useEffect(() => { const s = S.current; if (s.map) { syncOverlays(s, city, props.current); applyRoads(s, props.current); } }, [selected]); // eslint-disable-line
  useEffect(() => { const s = S.current; if (s.map) for (const k of ['roads', 'places', 'routes', 'cand', 'hazards', 'emergencies', 'vehicles']) { const on = k === 'roads' || k === 'cand' ? true : k === 'places' ? layers.places !== false : layers[k] !== false; const g = s.groups[k]; if (on && !s.map.hasLayer(g)) g.addTo(s.map); if (!on && s.map.hasLayer(g)) s.map.removeLayer(g); } }, [layers]);

  return <div ref={el} className={`map ${tilt ? 'tilt3d' : ''} ${className || ''}`} role="application" aria-label="Live city map" />;
}

function applyRoads(s, p) {
  const mode = p.roadMode;
  for (const [id, line] of s.roads) {
    const t = risk.get(id); const e = null; void e;
    let color = ROAD_IDLE; let opacity = 0.85; let extra = 0;
    if (t && mode !== 'plain') {
      const v = mode === 'congestion' ? t[2] : t[1];
      if (v > 0.03) { color = heatColor(v); opacity = 0.55 + 0.4 * v; extra = v > 0.5 ? 1.5 : 0; }
      if (t[4] === 2) { color = '#EF4444'; opacity = 1; extra = 2; } // corroborated hazard on this segment
      else if (t[4] === 3 && mode === 'risk') { color = '#0EA5E9'; opacity = 0.95; extra = 1; } // emerging
    }
    const base = line.options._w || (line.options._w = line.options.weight);
    if (p.selected?.edgeId === id) { color = '#1F1D2E'; opacity = 1; extra = 3; }
    line.setStyle({ color, opacity, weight: base + extra });
  }
}

function paintVehicles(s, p) {
  const { groups, veh } = s; const f = p.filter || {};
  if (s.lastRisk !== getView().riskTick) { s.lastRisk = getView().riskTick; applyRoads(s, p); }
  for (const v of vehicles.values()) {
    if (v.lat == null) continue;
    let m = veh.get(v.id);
    const isEm = EMERGENCY_KINDS.has(v.kind);
    const visible = !(f.kinds && f.kinds.size && !f.kinds.has(v.kind)) && !(f.status && f.status !== 'ALL' && v.status !== f.status) && !(f.search && !v.id.toLowerCase().includes(f.search.toLowerCase()));
    if (!m) {
      m = L.circleMarker([v.lat, v.lon], { renderer: s.canvas, radius: isEm ? 6 : v.kind === 'BUS' ? 4.5 : 3.2, color: isEm ? '#1F1D2E' : 'rgba(255,255,255,.95)', weight: isEm ? 1.5 : 1, fillColor: KIND_COLOR[v.kind] || '#8aa', fillOpacity: 1 });
      m.on('click', () => p.onSelectVehicle?.(v.id));
      m.bindTooltip(() => { const c = vehicles.get(v.id); return `<b>${v.id}</b> · ${v.kind?.toLowerCase().replace('_', ' ')}<br/>${Math.round(c?.speed || 0)} km/h · ${c?.status || ''}`; }, { direction: 'top', offset: [0, -4] });
      m._d = { lat: v.lat, lon: v.lon }; m._vis = false; veh.set(v.id, m);
    }
    const d = m._d; d.lat += (v.lat - d.lat) * 0.35; d.lon += (v.lon - d.lon) * 0.35; // ease toward the last reported position
    if (visible) { if (!m._vis) { m.addTo(groups.vehicles); m._vis = true; } m.setLatLng([d.lat, d.lon]); }
    else if (m._vis) { groups.vehicles.removeLayer(m); m._vis = false; }
    const emActive = isEm && !['AVAILABLE', 'IDLE', 'RETURNING'].includes(v.status);
    const wantFill = isEm ? (STATUS_COLORS[v.status] || KIND_COLOR[v.kind]) : v.status === 'FAULT' ? '#EF4444' : (KIND_COLOR[v.kind] || '#8aa');
    if (m._fill !== wantFill) { m.setStyle({ fillColor: wantFill }); m._fill = wantFill; }
    const wantR = isEm ? (emActive ? 8 : 5.5) : v.kind === 'BUS' ? 4.5 : 3.2;
    if (m._r !== wantR) { m.setRadius(wantR); m._r = wantR; }
  }
  for (const [id, m] of veh) if (!vehicles.has(id)) { groups.vehicles.removeLayer(m); veh.delete(id); }
  // selection ring (follows the vehicle)
  const sel = p.selectedId && veh.get(p.selectedId);
  if (sel && sel._vis) {
    if (!s.ring) s.ring = L.circleMarker(sel.getLatLng(), { renderer: s.canvas, radius: 13, color: '#0EA5E9', weight: 2, fillOpacity: 0, interactive: false }).addTo(groups.sel);
    s.ring.setLatLng(sel.getLatLng());
    if (p.followId === p.selectedId) s.map.panTo(sel.getLatLng(), { animate: false });
  } else if (s.ring) { groups.sel.removeLayer(s.ring); s.ring = null; }
}

function syncOverlays(s, city, p) {
  if (!s.map) return; const v = getView(); const { groups } = s;
  // hazards
  const seen = new Set();
  for (const h of v.hazards) {
    seen.add(h.id); const col = HAZARD_COLORS[h.state] || '#F59E0B'; const spec = city.hazardTypes?.[h.type] || { radiusM: 70, label: h.type };
    let c = s.hz.get(h.id);
    if (!c) { c = L.circle([h.lat, h.lon], { renderer: s.canvas, radius: spec.radiusM, color: col, weight: 2, fillColor: col, fillOpacity: 0.18 }); c.on('click', () => p.onSelectHazard?.(h.id)); c.addTo(groups.hazards); s.hz.set(h.id, c); }
    const isSel = p.selected?.hazardId === h.id;
    c.setStyle({ color: isSel ? '#1F1D2E' : col, fillColor: col, weight: isSel ? 4 : 2, fillOpacity: 0.12 + 0.3 * h.confidence, dashArray: ['DETECTED', 'UNDER_VERIFICATION'].includes(h.state) ? '4 4' : null });
    if (isSel) c.bringToFront();
    c.setTooltipContent?.(''); c.unbindTooltip(); c.bindTooltip(`<b>${spec.label}</b> · ${h.state.replace('_', ' ').toLowerCase()}<br/>${h.edgeName} — ${Math.round(h.confidence * 100)}% · ${h.vehicles} vehicle(s)`);
  }
  for (const [id, c] of s.hz) if (!seen.has(id)) { groups.hazards.removeLayer(c); s.hz.delete(id); }
  // emergencies
  const eseen = new Set();
  for (const e of v.emergencies) {
    if (['RESOLVED', 'CANCELLED'].includes(e.status)) continue; eseen.add(e.id);
    let m = s.em.get(e.id); const col = PRIORITY_COLORS[e.priority] || '#EF4444';
    if (!m) { m = L.circleMarker([e.lat, e.lon], { renderer: s.canvas, radius: 10, weight: 3, fillOpacity: 0.25 }); m.on('click', () => p.onSelectEmergency?.(e.id)); m.addTo(groups.emergencies); s.em.set(e.id, m); }
    const emSel = p.selected?.emergencyId === e.id; m.setStyle({ color: emSel ? '#1F1D2E' : col, fillColor: col, weight: emSel ? 5 : 3, fillOpacity: emSel ? 0.45 : 0.25 }); m.setRadius(emSel ? 14 : 10); m.unbindTooltip(); m.bindTooltip(`<b>${e.priority} · ${e.category.replace('_', ' ')}</b><br/>${e.status.replace('_', ' ')} — ${e.edgeName || ''}`);
  }
  for (const [id, m] of s.em) if (!eseen.has(id)) { groups.emergencies.removeLayer(m); s.em.delete(id); }
  // routes of active assignments
  const rseen = new Set();
  for (const a of v.assignments) {
    if (['RESOLVED', 'CANCELLED', 'REJECTED'].includes(a.status)) continue;
    const r = v.routes[a.id]; if (!r?.nodes) continue; rseen.add(a.id);
    const pts = routeLatLngs(city, r.nodes); let ln = s.rt.get(a.id);
    const col = a.status === 'EN_ROUTE' ? '#F97316' : '#F59E0B';
    if (!ln) { ln = L.polyline(pts, { renderer: s.canvas, color: col, weight: 5, opacity: 0.9, dashArray: '10 6' }); ln.addTo(groups.routes); s.rt.set(a.id, ln); }
    ln.setLatLngs(pts); ln.setStyle({ color: col });
    const cor = v.corridors[a.id]; ln._cor = !!cor; if (cor) ln.setStyle({ weight: 7, opacity: 1 });
  }
  for (const [id, ln] of s.rt) if (!rseen.has(id)) { groups.routes.removeLayer(ln); s.rt.delete(id); }
  applyRoads(s, p);
}

/** Dispatch comparison overlay: candidate routes (clickable) and unit rings, all taken from the /dispatch/candidates payload. */
function syncCandidates(s, city, p) {
  const o = p.overlay; const g = s.groups.cand; const seen = new Set();
  for (const r of o?.routes || []) {
    seen.add(r.id); const pts = routeLatLngs(city, r.nodes); let ln = s.cand.get(r.id);
    const style = { color: r.color, weight: r.weight, opacity: r.opacity, dashArray: r.dash || null };
    if (!ln) { ln = L.polyline(pts, { renderer: s.canvas, ...style }); ln.on('click', () => o.onPick?.(r.vehicleId)); ln.addTo(g); s.cand.set(r.id, ln); }
    ln.setLatLngs(pts); ln.setStyle(style); ln.unbindTooltip(); if (r.tip) ln.bindTooltip(r.tip, { sticky: true });
    if (r.front) ln.bringToFront();
  }
  for (const r of o?.rings || []) {
    const id = `ring:${r.id}`; seen.add(id); let m = s.cand.get(id);
    const style = { color: r.color, weight: r.weight, dashArray: r.dash || null, fillOpacity: 0 };
    if (!m) { m = L.circleMarker([r.lat, r.lon], { renderer: s.canvas, radius: r.radius, ...style }); m.on('click', () => o.onPick?.(r.vehicleId)); m.addTo(g); s.cand.set(id, m); }
    m.setLatLng([r.lat, r.lon]); m.setRadius(r.radius); m.setStyle(style); m.unbindTooltip(); if (r.tip) m.bindTooltip(r.tip, { direction: 'top' });
  }
  for (const [id, l] of s.cand) if (!seen.has(id)) { g.removeLayer(l); s.cand.delete(id); }
}
