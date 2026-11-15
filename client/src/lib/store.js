import { useSyncExternalStore } from 'react';
import { io } from 'socket.io-client';
import { SOCKET_URL, getToken, get } from './api.js';

/**
 * Client-side real-time store.
 *
 * Why an external store: socket messages arrive far faster than React should render. Every handler only mutates
 * plain Maps/arrays and marks a slice dirty; a single requestAnimationFrame flush publishes new slice identities
 * (at most once per frame, and the position stream is additionally read by the map straight from `vehicles`).
 * Components subscribe to slices with useSyncExternalStore, so only components that use a changed slice re-render.
 */
const STATUS = ['IDLE', 'MOVING', 'AVAILABLE', 'DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE', 'RETURNING', 'FAULT', 'OFFLINE'];
const KINDS = ['PERSONAL', 'COMMERCIAL', 'DELIVERY', 'BUS', 'AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY'];
const TERMINAL_EM = new Set(['RESOLVED', 'CANCELLED']);
const TERMINAL_AS = new Set(['RESOLVED', 'CANCELLED', 'REJECTED']);

const view = {
  connected: false, rtt: null, city: null, overview: null, sim: null, metrics: null,
  hazards: [], emergencies: [], assignments: [], routes: {}, corridors: {}, timeline: [], warnings: [], alerts: [],
  units: [], vehicleTick: 0, riskTick: 0, scenarioStep: null, notices: [],
};
const raw = {
  hazards: new Map(), emergencies: new Map(), assignments: new Map(), routes: {}, corridors: {},
  timeline: [], timelineIds: new Set(), warnings: [], alerts: [],
};
export const vehicles = new Map(); // id → {id,lat,lon,speed,heading,status,seq,kind,...} (mutable, read by the map each frame)
export const risk = new Map(); // edgeId → [edgeId, risk, congestion, trend, kind]
export const stats = { msgs: 0, dropped: 0, frames: 0, renderMs: 0, renderN: 0, lastFrame: 0, fps: 0, msgRate: 0 };

const listeners = new Set();
const dirty = new Set();
let scheduled = false;
let socket = null;
let user = null;
let statsTimer = null;
let rafId = null;

const emit = () => listeners.forEach((l) => l());
function schedule() {
  if (scheduled) return;
  scheduled = true;
  const run = () => { scheduled = false; flush(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 16);
}
const mark = (k) => { dirty.add(k); schedule(); };

function flush() {
  if (!dirty.size) return;
  const next = { ...view };
  for (const k of dirty) {
    if (k === 'hazards') next.hazards = [...raw.hazards.values()].sort((a, b) => b.confidence - a.confidence);
    else if (k === 'emergencies') next.emergencies = [...raw.emergencies.values()].sort((a, b) => b.createdAt - a.createdAt);
    else if (k === 'assignments') next.assignments = [...raw.assignments.values()].sort((a, b) => b.createdAt - a.createdAt);
    else if (k === 'routes') next.routes = { ...raw.routes };
    else if (k === 'corridors') next.corridors = { ...raw.corridors };
    else if (k === 'timeline') next.timeline = raw.timeline.slice(0, 250);
    else if (k === 'warnings') next.warnings = raw.warnings.slice(0, 120);
    else if (k === 'alerts') next.alerts = raw.alerts.slice(0, 120);
  }
  dirty.clear();
  Object.assign(view, next);
  emit();
}
const setView = (patch) => { Object.assign(view, patch); emit(); };

export const getView = () => view;
export const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
/** Subscribe a component to one slice. Slices only change identity when their data changed. */
export const useStore = (selector) => useSyncExternalStore(subscribe, () => selector(view));

/* ----------------------------- event application (exported for tests) ----------------------------- */
export function applyPositionRows(rows, { full = false } = {}) {
  let n = 0;
  for (const r of rows) {
    const id = r[0];
    let v = vehicles.get(id);
    if (!v) { v = { id, kind: KINDS[r[7]] || 'PERSONAL', fleetId: null, name: id }; vehicles.set(id, v); }
    if (r[6] != null && v.seq != null && r[6] < v.seq && !(v.seq - r[6] > 1000)) continue; // ordering: never apply an older sequence
    v.lat = r[1]; v.lon = r[2]; v.speed = r[3]; v.heading = r[4]; v.status = STATUS[r[5]] || 'IDLE'; v.seq = r[6];
    if (full) { v.accel = r[7]; v.temp = r[8]; v.vib = r[9]; v.fuel = r[10]; v.brake = r[11]; v.ts = r[12]; } else if (r[7] != null) v.kind = KINDS[r[7]] || v.kind;
    n++;
  }
  return n;
}
export function upsertTimeline(ev) {
  const id = ev.id || `${ev.at}-${ev.kind}`;
  if (raw.timelineIds.has(id)) return false;
  raw.timelineIds.add(id);
  raw.timeline.unshift({ ...ev, id });
  mark('timeline');
  if (raw.timeline.length > 400) { const gone = raw.timeline.pop(); raw.timelineIds.delete(gone.id); }
  return true;
}
export function upsertHazard(h) {
  if (['RESOLVED', 'EXPIRED'].includes(h.state)) raw.hazards.delete(h.id); else raw.hazards.set(h.id, h);
  mark('hazards');
}
export function upsertEmergency(e) {
  const old = raw.emergencies.get(e.id);
  if (old && old.rev > e.rev) return;
  raw.emergencies.set(e.id, { ...old, ...e });
  if (raw.emergencies.size > 60) for (const [id, x] of raw.emergencies) if (TERMINAL_EM.has(x.status) && raw.emergencies.size > 40) raw.emergencies.delete(id);
  mark('emergencies');
}
export function upsertAssignment(a) {
  const old = raw.assignments.get(a.id);
  if (old && old.rev > a.rev) return;
  raw.assignments.set(a.id, { ...old, ...a });
  mark('assignments');
}
export function applyRoute(p) {
  const old = raw.routes[p.a] || {};
  raw.routes[p.a] = { ...old, ...p, nodes: p.nodes || old.nodes };
  mark('routes');
}
export function resetWorldState() {
  raw.hazards.clear(); raw.emergencies.clear(); raw.assignments.clear(); raw.routes = {}; raw.corridors = {};
  raw.warnings = []; raw.alerts = []; risk.clear();
  ['hazards', 'emergencies', 'assignments', 'routes', 'corridors', 'warnings', 'alerts'].forEach(mark);
  view.riskTick++;
}

/* ------------------------------------ connection ------------------------------------ */
export function roomsFor(u) {
  const zones = [];
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) zones.push(`zone:Z-${x}-${y}`);
  switch (u.role) {
    case 'ADMIN': case 'DISPATCHER': case 'OBSERVER': return ['city:overview', ...zones, 'dispatch:operations', 'metrics:live'];
    case 'FLEET_MANAGER': return ['city:overview', ...(u.fleetIds || []).map((f) => `fleet:${f}`)];
    case 'RESPONDER': return [...(u.vehicleId ? [`responder:${u.vehicleId}`, `vehicle:${u.vehicleId}`] : []), 'city:overview'];
    default: return ['city:overview'];
  }
}

function applySnapshots(snaps = {}) {
  for (const [room, s] of Object.entries(snaps)) {
    if (!s) continue;
    if (room === 'city:overview') {
      if (s.overview) view.overview = s.overview;
      if (s.sim) view.sim = s.sim;
      raw.hazards.clear(); (s.hazards || []).forEach((h) => raw.hazards.set(h.id, h)); mark('hazards');
      risk.clear(); (s.risk || []).forEach((t) => risk.set(t[0], t)); view.riskTick++;
      (s.timeline || []).slice().reverse().forEach(upsertTimeline); mark('timeline');
    } else if (room === 'dispatch:operations') {
      raw.emergencies.clear(); (s.emergencies || []).forEach((e) => raw.emergencies.set(e.id, e)); mark('emergencies');
      raw.assignments.clear(); (s.assignments || []).forEach((a) => raw.assignments.set(a.id, a)); mark('assignments');
      raw.routes = {}; (s.routes || []).forEach((r) => { raw.routes[r.a] = r; }); mark('routes');
      if (s.units) applyPositionRows(s.units);
    } else if (room.startsWith('zone:') && s.r) applyPositionRows(s.r);
    else if (room.startsWith('fleet:') && s.r) applyPositionRows(s.r, { full: true });
  }
  emit();
}

async function loadRoster() {
  try {
    const { vehicles: list } = await get('/vehicles?limit=300');
    for (const d of list) {
      const v = vehicles.get(d.id) || { id: d.id };
      Object.assign(v, { kind: d.kind, fleetId: d.fleetId, name: d.name, temp: d.temp, vib: d.vib, fuel: d.fuel, accel: d.accel, brake: d.brake });
      if (v.lat == null) Object.assign(v, { lat: d.lat, lon: d.lon, speed: d.speed, heading: d.heading, status: d.status });
      vehicles.set(d.id, v);
    }
  } catch { /* role may not allow listing; the live stream still populates */ }
  view.vehicleTick++; emit();
}

export async function connect(u, city) {
  disconnect();
  user = u; view.city = city; view.units = [];
  loadRoster();
  socket = io(SOCKET_URL, { auth: { token: getToken() }, transports: ['websocket', 'polling'], reconnectionDelayMax: 3000 });
  const on = (ev, fn) => socket.on(ev, (p) => { stats.msgs++; fn(p); });
  socket.on('connect', () => {
    setView({ connected: true });
    // (Re)subscribe on every connect: after a network drop the snapshots replace state, and the seq guard in
    // applyPositionRows prevents any older row from overwriting newer data — historical + live reconciliation.
    socket.emit('subscribe', { rooms: roomsFor(u) }, (ack) => { if (ack?.snapshots) applySnapshots(ack.snapshots); });
    loadRoster();
  });
  socket.on('disconnect', () => setView({ connected: false }));
  socket.on('connect_error', () => setView({ connected: false }));
  on('vehicle:positions', (m) => { applyPositionRows(m.r); view.vehicleTick++; });
  on('telemetry:batch', (m) => { applyPositionRows(m.r, { full: true }); });
  on('units:positions', (m) => { applyPositionRows(m.r); });
  on('overview:tick', (o) => { view.overview = o; emit(); });
  on('metrics:update', (m) => { view.metrics = m; emit(); });
  on('simulation:status', (s) => { view.sim = { ...view.sim, ...s }; emit(); });
  on('simulation:reset', () => resetWorldState());
  on('vehicle:removed', (p) => vehicles.delete(p.id));
  on('risk:update', (m) => { for (const t of m.e) { if (t[1] <= 0.01 && t[2] <= 0.01) risk.delete(t[0]); else risk.set(t[0], t); } view.riskTick++; emit(); });
  for (const ev of ['hazard:detected', 'hazard:updated', 'hazard:corroborated', 'hazard:resolved']) on(ev, upsertHazard);
  on('emergency:created', upsertEmergency); on('emergency:updated', upsertEmergency);
  on('dispatch:updated', upsertAssignment);
  on('route:updated', applyRoute);
  on('corridor:update', (c) => { raw.corridors[c.assignmentId] = { ...c, at: Date.now() }; mark('corridors'); });
  on('timeline:event', (ev) => { if (upsertTimeline(ev)) mark('timeline'); });
  on('warning:issued', (w) => { raw.warnings.unshift({ ...w, at: w.at || Date.now() }); mark('warnings'); });
  on('vehicle:alert', (a) => { raw.alerts.unshift({ ...a, at: a.at || Date.now() }); mark('alerts'); });
  on('scenario:step', (s) => { view.scenarioStep = s; emit(); });
  startStats();
}

export function disconnect() {
  if (socket) { socket.removeAllListeners(); socket.close(); socket = null; }
  if (statsTimer) clearInterval(statsTimer);
  if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
  statsTimer = null; rafId = null;
  vehicles.clear(); risk.clear();
  raw.hazards.clear(); raw.emergencies.clear(); raw.assignments.clear(); raw.routes = {}; raw.corridors = {};
  raw.timeline = []; raw.timelineIds.clear(); raw.warnings = []; raw.alerts = [];
  Object.assign(view, { connected: false, hazards: [], emergencies: [], assignments: [], routes: {}, corridors: {}, timeline: [], warnings: [], alerts: [], overview: null, metrics: null, sim: null });
  emit();
}
export const getSocket = () => socket;
export const subscribeRoom = (room) => new Promise((res) => (socket ? socket.emit('subscribe', { rooms: [room] }, res) : res(null)));
export const unsubscribeRoom = (room) => socket && socket.emit('unsubscribe', { rooms: [room] }, () => {});
export const onSocket = (ev, fn) => { socket?.on(ev, fn); return () => socket?.off(ev, fn); };

/** Reports client-side rendering health to the server (shown in the Performance Center). */
function startStats() {
  stats.lastFrame = performance.now(); stats.frames = 0; stats.msgs = 0; stats.dropped = 0;
  const loop = (t) => {
    stats.frames++; if (t - stats.lastFrame > 50) stats.dropped++; stats.lastFrame = t;
    rafId = requestAnimationFrame(loop);
  };
  if (typeof requestAnimationFrame === 'function') rafId = requestAnimationFrame(loop);
  let last = performance.now();
  statsTimer = setInterval(() => {
    const now = performance.now(); const dt = (now - last) / 1000; last = now;
    stats.fps = stats.frames / dt; stats.msgRate = stats.msgs / dt;
    const t0 = Date.now();
    const report = (rtt) => socket?.emit('client:stats', { fps: stats.fps, msgRate: stats.msgRate, renderMs: stats.renderN ? stats.renderMs / stats.renderN : 0, dropped: stats.dropped, rtt });
    if (socket?.connected) socket.emit('ping:rtt', null, () => { const rtt = Date.now() - t0; view.rtt = rtt; report(rtt); }); else report(null);
    stats.frames = 0; stats.msgs = 0; stats.dropped = 0; stats.renderMs = 0; stats.renderN = 0;
  }, 2000);
}
export const noteRender = (ms) => { stats.renderMs += ms; stats.renderN++; };
