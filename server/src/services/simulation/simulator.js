'use strict';
/**
 * Vehicle simulator. Runs inside the server process, independent of any browser: closing or
 * reconnecting dashboards never restarts it. It generates telemetry for every vehicle and feeds it
 * through the SAME ingestion pipeline as external producers (validation, dedupe, ordering, queue).
 *
 * Controls: start/pause/resume/reset, speed multiplier, telemetry frequency (tick), vehicle spawn,
 * chaos injection (duplicates / late / invalid events), faults, scenarios (see scenarios.js).
 */
const { mulberry32 } = require('../../utils/prng');
const { haversine } = require('../geo');
const { SimVehicle, EMERGENCY_KINDS } = require('./simVehicle');
const { WorldConditions } = require('./worldConditions');
const log = require('../../utils/logger');

const FLEETS = { PERSONAL: 'FLEET-PRIVATE', COMMERCIAL: 'FLEET-LOGISTICS', DELIVERY: 'FLEET-QUICKDROP', BUS: 'FLEET-METROBUS', AMBULANCE: 'FLEET-EMS', FIRE_ENGINE: 'FLEET-FIRE', POLICE: 'FLEET-POLICE', RECOVERY: 'FLEET-RECOVERY' };
const PREFIX = { PERSONAL: 'CAR', COMMERCIAL: 'TRK', DELIVERY: 'DEL', BUS: 'BUS', AMBULANCE: 'AMB', FIRE_ENGINE: 'FIRE', POLICE: 'POL', RECOVERY: 'TOW' };
const CAPS = { AMBULANCE: ['AMBULANCE'], FIRE_ENGINE: ['FIRE_ENGINE', 'RESCUE'], POLICE: ['POLICE'], RECOVERY: ['RECOVERY'] };
const BUS_LOOPS = [
  [[1, 1], [5, 1], [5, 5], [1, 5]],
  [[8, 7], [11, 7], [11, 11], [8, 11]],
  [[2, 6], [10, 6], [10, 8], [2, 8]], // crosses the river via Central Bridge and back via another
];
const pad = (n, w = 2) => String(n).padStart(w, '0');
const sourceOf = (fleetId) => `gw-${fleetId.toLowerCase().replace('fleet-', '')}`;

class Simulator {
  constructor({ city, router, edgeState, registry, pipeline, hazards, bus, metrics, config, seed = 7 }) {
    Object.assign(this, { city, router, edgeState, registry, pipeline, hazards, bus, metrics, seed });
    this.world = new WorldConditions(city, edgeState);
    this.cfg = {
      tickMs: 500, speed: 1, autoCrew: true, emergencySpeedFactor: config.dispatch.emergencySpeedFactor, crew: { ...config.dispatch.crew },
      civilians: { PERSONAL: 60, COMMERCIAL: 20, DELIVERY: 26, BUS: 14 },
      chaos: { duplicateRate: 0, lateRate: 0, invalidRate: 0, lateMs: 5000 },
    };
    this.state = 'stopped'; this.vehicles = new Map(); this.timer = null; this.tickN = 0; this.runTag = Date.now().toString(36);
    this.edgeCounts = new Map(); this.delayed = []; this.rnd = mulberry32(seed); this.spawnSeq = 0;
    this.stats = { ticks: 0, producerThrottled: 0, warningsHeeded: 0, reroutesFromWarnings: 0, corridorYields: 0, signalsCleared: 0, signalSavedS: 0, chaosDup: 0, chaosLate: 0, chaosInvalid: 0 };
    this.startedAt = null; this.onTick = null;
    bus.on('warning:issued', (w) => this.onWarning(w));
  }

  /* --------------------------------- seeding --------------------------------- */
  seed_() {
    this.vehicles.clear(); this.rnd = mulberry32(this.seed); const rnd = this.rnd; const nodes = this.city.nodes;
    const nodeIds = nodes.map((n) => n.id);
    const mk = (kind, i, extra = {}) => {
      const vehicleId = `${PREFIX[kind]}-${pad(i, kind === 'PERSONAL' || kind === 'DELIVERY' || kind === 'COMMERCIAL' ? 3 : 2)}`;
      return { vehicleId, fleetId: FLEETS[kind], kind, name: vehicleId, capabilities: CAPS[kind] || [], ...extra };
    };
    const add = (meta, node) => { const v = new SimVehicle(this, meta, node, rnd); this.vehicles.set(v.id, v); this.registry.register({ ...meta, lat: v.lat, lon: v.lon, status: v.status, simulated: true }); return v; };
    for (const kind of ['PERSONAL', 'COMMERCIAL', 'DELIVERY']) for (let i = 1; i <= this.cfg.civilians[kind]; i++) add(mk(kind, i), nodeIds[Math.floor(rnd() * nodeIds.length)]);
    // buses on fixed loops
    for (let i = 1; i <= this.cfg.civilians.BUS; i++) {
      const loopDef = BUS_LOOPS[(i - 1) % BUS_LOOPS.length]; const loop = loopDef.map(([a, b]) => this.city.nodeAt(a, b).id);
      const startIdx = (i * 2) % loop.length; const v = add(mk('BUS', i, { loop, fuel: 60 + rnd() * 40 }), loop[startIdx]); v.loopIdx = startIdx;
    }
    // emergency units at depots (hold position, AVAILABLE)
    const counters = {};
    for (const depot of this.city.depots) for (const kind of depot.units) {
      counters[kind] = (counters[kind] || 0) + 1; const i = counters[kind];
      const equipment = kind === 'AMBULANCE' ? (i === 3 ? 'BLS' : 'ALS') : kind === 'FIRE_ENGINE' ? 'LADDER' : 'STANDARD';
      const v = add(mk(kind, i, { depotId: depot.id, hold: true, fuel: 90 + rnd() * 10, equipment }), depot.node);
      v.homeNode = depot.node;
    }
  }
  /** Recommended vehicle metadata (equipment etc.) lives on the sim vehicle. */
  meta(vehicleId) { return this.vehicles.get(vehicleId)?.meta; }
  randomNodes(n) { const ids = this.city.nodes; const out = []; for (let i = 0; i < n; i++) out.push(ids[Math.floor(this.rnd() * ids.length)].id); return out; }

  densityFactor(edgeId) {
    const n = this.edgeCounts.get(edgeId); if (!n || n < 3) return 1;
    const cap = this.city.edge(edgeId).lenM / 22; return 1 - 0.65 * Math.max(0, Math.min(1, (n / cap - 0.45) / 0.8));
  }

  /* --------------------------------- control --------------------------------- */
  start() {
    if (this.state === 'running') return this.status();
    if (!this.vehicles.size) this.seed_();
    this.state = 'running'; this.startedAt = this.startedAt || Date.now(); this._schedule();
    this.bus.emit('simulation:status', this.status()); return this.status();
  }
  pause() { if (this.state === 'running') { this.state = 'paused'; clearTimeout(this.timer); this.bus.emit('simulation:status', this.status()); } return this.status(); }
  resume() { if (this.state === 'paused') { this.state = 'running'; this._schedule(); this.bus.emit('simulation:status', this.status()); } return this.status(); }
  stop() { this.state = 'stopped'; clearTimeout(this.timer); this.bus.emit('simulation:status', this.status()); }
  reset() {
    const was = this.state; clearTimeout(this.timer);
    this.runTag = Date.now().toString(36); // new run => new event IDs (otherwise the dedupe window rejects the restarted sequence)
    for (const v of [...this.vehicles.values()]) if (v.ephemeral) this.removeVehicle(v.id);
    this.world.clear(); this.edgeState.clearOverrides(); this.delayed.length = 0; this.edgeCounts.clear();
    this.cfg.chaos = { duplicateRate: 0, lateRate: 0, invalidRate: 0, lateMs: 5000 };
    this.stats = { ticks: 0, producerThrottled: 0, warningsHeeded: 0, reroutesFromWarnings: 0, corridorYields: 0, signalsCleared: 0, signalSavedS: 0, chaosDup: 0, chaosLate: 0, chaosInvalid: 0 };
    // restore every vehicle to its initial state (same seed => same fleet), keeping identities
    const old = [...this.vehicles.keys()];
    this.seed_(); for (const id of old) if (!this.vehicles.has(id)) this.registry.map.delete(id);
    this.startedAt = Date.now(); this.state = was === 'stopped' ? 'stopped' : was; if (this.state === 'running') this._schedule();
    this.bus.emit('simulation:reset', {}); this.bus.emit('simulation:status', this.status());
    return this.status();
  }
  _schedule() {
    clearTimeout(this.timer);
    const loop = () => { if (this.state !== 'running') return; const t0 = Date.now(); try { this._tick(); } catch (e) { log.error('sim tick', e.stack || e); } this.timer = setTimeout(loop, Math.max(5, this.cfg.tickMs - (Date.now() - t0))); };
    this.timer = setTimeout(loop, this.cfg.tickMs); this.timer.unref?.();
  }
  setConfig(c) {
    if (c.tickMs != null) this.cfg.tickMs = Math.max(50, Math.min(2000, +c.tickMs));
    if (c.speed != null) this.cfg.speed = Math.max(0.25, Math.min(10, +c.speed));
    if (c.autoCrew != null) this.cfg.autoCrew = !!c.autoCrew;
    if (c.chaos) for (const k of ['duplicateRate', 'lateRate', 'invalidRate']) if (c.chaos[k] != null) this.cfg.chaos[k] = Math.max(0, Math.min(0.9, +c.chaos[k]));
    if (c.chaos?.lateMs != null) this.cfg.chaos.lateMs = Math.max(500, Math.min(50000, +c.chaos.lateMs));
    this.bus.emit('simulation:status', this.status()); return this.status();
  }
  status() {
    let moving = 0; let civ = 0; let emer = 0;
    for (const v of this.vehicles.values()) { if (v.speed > 0.5) moving++; if (v.isEmergency()) emer++; else civ++; }
    return { state: this.state, tickMs: this.cfg.tickMs, speed: this.cfg.speed, autoCrew: this.cfg.autoCrew, chaos: { ...this.cfg.chaos }, vehicles: this.vehicles.size, civilian: civ, emergency: emer, moving, startedAt: this.startedAt, stats: { ...this.stats }, worldConditions: this.world.all().length, ticks: this.stats.ticks };
  }

  /* ---------------------------------- tick ---------------------------------- */
  _tick() {
    const now = Date.now(); const dt = (this.cfg.tickMs / 1000) * this.cfg.speed; this.stats.ticks++; this.tickN++;
    this.world.expire(now);
    this.edgeCounts.clear();
    for (const v of this.vehicles.values()) if (v.edge) this.edgeCounts.set(v.edge.id, (this.edgeCounts.get(v.edge.id) || 0) + 1);
    const events = []; const gone = [];
    const throttle = this.pipeline.pressure() > 0.85;
    for (const v of this.vehicles.values()) {
      v.step(dt, now);
      if (v.finished) { gone.push(v.id); continue; }
      const stationary = v.hold && !v.mission;
      const routine = !(stationary && this.tickN % 4 !== 0) && !(throttle && (this.tickN + v.tick) % 2);
      if (throttle && !stationary) this.stats.producerThrottled++;
      if (routine) events.push(this._event(v, 'TELEMETRY', v.payload(), now));
      for (const sg of v.pending) {
        const p = { ...v.payload(), speed: sg.speed, vib: sg.vib, accel: sg.accel, brake: sg.brake };
        events.push(this._event(v, sg.eventType, p, now + 1));
      }
    }
    for (const id of gone) this.removeVehicle(id);
    if (this.tickN % 4 === 0) this.edgeState.decay();
    this.emit(events, now);
    if (this.onTick) this.onTick(now);
  }

  _event(v, type, payload, ts) {
    v.seq++; return { eventId: `${v.id}.${this.runTag}.${v.seq}`, sourceId: sourceOf(v.fleetId), vehicleId: v.id, eventType: type, timestamp: ts, sequenceNumber: v.seq, payload };
  }

  /** Apply chaos (duplicates, late, invalid) then hand the batch to the ingestion pipeline. */
  emit(events, now = Date.now()) {
    const ch = this.cfg.chaos; const out = [];
    for (const e of events) {
      if (ch.invalidRate && this.rnd() < ch.invalidRate) { const bad = JSON.parse(JSON.stringify(e)); bad.eventId = `${e.eventId}.bad`; bad.payload.lat = 999; this.stats.chaosInvalid++; out.push(bad); continue; }
      if (ch.lateRate && this.rnd() < ch.lateRate) { this.delayed.push({ at: now + ch.lateMs, e }); this.stats.chaosLate++; continue; }
      out.push(e);
      if (ch.duplicateRate && this.rnd() < ch.duplicateRate) { out.push({ ...e }); this.stats.chaosDup++; }
    }
    if (this.delayed.length) { const due = []; this.delayed = this.delayed.filter((d) => (d.at <= now ? (due.push(d.e), false) : true)); out.push(...due); }
    if (!out.length) return;
    this.metrics.inc('generated', out.length);
    // group by source like real fleet gateways would
    const by = new Map(); for (const e of out) { let a = by.get(e.sourceId); if (!a) { a = []; by.set(e.sourceId, a); } a.push(e); }
    for (const [sourceId, arr] of by) this.pipeline.submit(arr, { sourceId, internal: true });
  }

  /* ------------------------------ vehicle management ------------------------------ */
  spawn({ count = 10, kind = 'PERSONAL' } = {}) {
    const out = [];
    for (let i = 0; i < count; i++) {
      this.spawnSeq++; const id = `${PREFIX[kind] || 'CAR'}-X${pad(this.spawnSeq, 3)}`;
      const meta = { vehicleId: id, fleetId: FLEETS[kind] || FLEETS.PERSONAL, kind, name: id, capabilities: [], ephemeral: false };
      const node = this.randomNodes(1)[0]; const v = new SimVehicle(this, meta, node, this.rnd); v.waitS = this.rnd() * 3;
      this.vehicles.set(id, v); this.registry.register({ ...meta, lat: v.lat, lon: v.lon, simulated: true }); out.push(id);
    }
    return out;
  }
  addScenarioVehicle(meta, path) {
    const m = { capabilities: [], ephemeral: true, scriptedPath: path, ...meta };
    const v = new SimVehicle(this, m, path[0], this.rnd); v.speed = 0; v.waitS = 0; v.delayS = meta.delayS || 0; if (meta.speedFactor) v.kf *= meta.speedFactor;
    v.driver = 1; this.vehicles.set(v.id, v); const st = this.registry.register({ ...m, lat: v.lat, lon: v.lon, simulated: true, trust: meta.trust ?? 0.9 }); st.trust = meta.trust ?? 0.9;
    return v;
  }
  removeVehicle(id) { this.vehicles.delete(id); this.registry.map.delete(id); this.bus.emit('vehicle:removed', { vehicleId: id }); }
  injectFault(vehicleId, kind) {
    const v = this.vehicles.get(vehicleId); if (!v) throw Object.assign(new Error('vehicle not found'), { status: 404 });
    if (kind === 'OVERHEAT') v.heating = true; else if (kind === 'FAULTY_SENSOR') { v.faulty = true; } else if (kind === 'CLEAR') { v.heating = false; v.faulty = false; } else if (kind === 'LOW_FUEL') v.fuel = 9;
    else throw Object.assign(new Error('unknown fault'), { status: 400 });
    return { vehicleId, kind };
  }

  /* ------------------------------ reactions & hooks ------------------------------ */
  onWarning(w) {
    const v = this.vehicles.get(w.vehicleId); if (!v) return;
    if (w.kind === 'HAZARD') {
      if (w.resolved) { v.warned.delete(w.hazardId); return; }
      if (v.isEmergency()) return;
      if (!v.warned.has(w.hazardId)) { v.warned.add(w.hazardId); this.stats.warningsHeeded++; }
      const h = this.hazards.get(w.hazardId);
      const canReroute = v.meta.allowReroute === true || (!v.scriptedPath && v.meta.allowReroute !== false);
      if (h && h.edgeId && canReroute) {
        if (v.remainingEdges(8).includes(h.edgeId)) {
          const dest = v.route[v.route.length - 1];
          if (dest && v.replan(dest, 'aware')) { this.stats.reroutesFromWarnings++; v.stat.rerouted++; v.reroutedBy = w.hazardId; this.bus.emit('timeline', { kind: 'REROUTE', severity: 'info', text: `${v.id} rerouted around ${h.edgeName || 'hazard'} after warning`, vehicleId: v.id, at: Date.now() }); }
        }
      }
    }
  }
  yieldVehicle(vehicleId, untilMs) { const v = this.vehicles.get(vehicleId); if (v && !v.isEmergency()) { v.yieldUntil = untilMs; this.stats.corridorYields++; } }
  routeRelevance(vehicleId, edgeId, k) { const v = this.vehicles.get(vehicleId); return !!(v && edgeId && v.remainingEdges(k).includes(edgeId)); }
  onCorridorJunction(v, node) { this.stats.signalsCleared++; this.stats.signalSavedS += 3; if (v.mission) { v.mission.signals = (v.mission.signals || 0) + 1; } }

  /* ------------------------------ dispatch integration ------------------------------ */
  unitStart(vehicleId) {
    const v = this.vehicles.get(vehicleId); if (!v) return null;
    if (v.edge) return { node: v.route[v.idx + 1], offsetS: (v.edge.lenM - v.s) / Math.max(v.speed, 5), moving: true };
    return { node: v.route[v.idx], offsetS: 0, moving: false };
  }
  /** Begin a mission. The unit stays put until ACKNOWLEDGED → EN_ROUTE. */
  dispatchUnit(vehicleId, { path, destNode, emergencyId, assignmentId }) {
    const v = this.vehicles.get(vehicleId); if (!v) throw Object.assign(new Error('unit not simulated'), { status: 409 });
    v.mission = { emergencyId, assignmentId, destNode, path, phase: 'DISPATCHED', timer: 0, signals: 0 }; v.status = 'DISPATCHED';
    this._statusEvent(v);
  }
  crewAdvance(v, phase) { this.setMissionPhase(v.id, phase, true); }
  setMissionPhase(vehicleId, phase, fromCrew = false) {
    const v = this.vehicles.get(vehicleId); if (!v || !v.mission) return false;
    const m = v.mission; const prev = m.phase;
    if (phase === 'RESOLVED') {
      m.phase = 'RESOLVED'; this.bus.emit('unit:phase', { vehicleId, assignmentId: m.assignmentId, emergencyId: m.emergencyId, phase: 'RESOLVED', fromCrew, signals: m.signals });
      v.mission = null; v.hold = false; v.status = 'RETURNING';
      if (!v.replan(v.homeNode, 'fastest')) { v.hold = true; v.status = 'AVAILABLE'; }
      this._statusEvent(v); return true;
    }
    m.phase = phase; m.timer = 0; v.status = phase;
    if (phase === 'EN_ROUTE') { v.hold = false; v.waitS = 0; if (!v.setPath(m.path)) { /* route no longer valid from current node */ v.replan(m.destNode, 'aware'); } }
    this.bus.emit('unit:phase', { vehicleId, assignmentId: m.assignmentId, emergencyId: m.emergencyId, phase, prev, fromCrew });
    this._statusEvent(v); return true;
  }
  setMissionPath(vehicleId, path) { const v = this.vehicles.get(vehicleId); if (!v || !v.mission) return false; v.mission.path = path; return v.mission.phase === 'EN_ROUTE' ? v.setPath(path) : true; }
  onMissionArrive(v, node) { if (v.mission.phase === 'EN_ROUTE') this.setMissionPhase(v.id, 'ON_SCENE', true); }
  _statusEvent(v) { this.emit([this._event(v, 'STATUS_CHANGE', v.payload(), Date.now())]); }

  missionInfo(vehicleId) {
    const v = this.vehicles.get(vehicleId); if (!v || !v.mission) return null;
    return { phase: v.mission.phase, remainingDistanceM: v.remainingDistance(), remainingNodes: v.remainingNodes(), edgeId: v.edge?.id || null, speed: v.speed, signals: v.mission.signals || 0, lat: v.lat, lon: v.lon, remainingEdges: v.remainingEdges(40) };
  }
  placeUnit(vehicleId, nodeId) { // staging: only for idle units parked at a depot
    const v = this.vehicles.get(vehicleId); if (!v || v.mission || v.edge) return false;
    const n = this.city.node(nodeId); v.route = [nodeId]; v.idx = 0; v.lat = n.lat; v.lon = n.lon; v.homeNode = nodeId; return true;
  }
}
module.exports = { Simulator, FLEETS, PREFIX, sourceOf, EMERGENCY_KINDS, BUS_LOOPS };
