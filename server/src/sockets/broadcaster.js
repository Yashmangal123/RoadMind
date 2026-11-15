'use strict';
/**
 * Selective, compact Socket.IO broadcasting.
 *
 *  - Never broadcasts full application state. High-volume vehicle movement is batched per
 *    zone/fleet every `positionsMs` and sent as compact arrays only for vehicles that changed.
 *  - Only emits to rooms that currently have members (zero work for empty rooms).
 *  - Critical lifecycle events (hazard / emergency / dispatch / warning) are NEVER throttled or dropped.
 *  - Synthetic stress-test vehicles are routed only to fleet:STRESS (never to map rooms).
 *
 * Row formats (documented in docs/architecture.md):
 *   vehicle:positions   {t, z, r:[[id,lat,lon,speedKmh,heading,statusCode,seq,kindCode]]}
 *   telemetry:batch     {t, f, r:[[id,lat,lon,speed,heading,status,seq,accel,temp,vib,fuel,brake]]}
 *   telemetry:update    {id,e(eventId),s(seq),ts,t(type),p:{...payload}}   (room vehicle:<id>)
 */
const { performance } = require('perf_hooks');
const { AnalyticsSnapshot, Vehicle } = require('../models');
const { EMERGENCY_KINDS } = require('../services/simulation/simVehicle');
const log = require('../utils/logger');

const STATUS = ['IDLE', 'MOVING', 'AVAILABLE', 'DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE', 'RETURNING', 'FAULT', 'OFFLINE'];
const KINDS = ['PERSONAL', 'COMMERCIAL', 'DELIVERY', 'BUS', 'AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY'];
const sCode = Object.fromEntries(STATUS.map((s, i) => [s, i])); const kCode = Object.fromEntries(KINDS.map((s, i) => [s, i]));
const r5 = (v) => Math.round(v * 1e5) / 1e5;

class Broadcaster {
  constructor({ io, ctx }) {
    this.io = io; this.ctx = ctx; const { bus, metrics, config } = ctx; this.cfg = config.broadcast; this.metrics = metrics; this.bus = bus;
    this.dirty = new Map(); this.vehEvents = new Map(); this.timeline = []; this.timers = []; this.naiveBytes = 0; this.lastRiskFull = 0;
    this._wire(bus);
  }
  roomSize(room) { return this.io.sockets.adapter.rooms.get(room)?.size || 0; }
  clients() { return this.io.engine ? this.io.engine.clientsCount : 0; }

  /** Count bytes once per emit (× recipients) so bandwidth figures reflect what actually left the server. */
  _emit(room, event, payload, count = 1) {
    const n = this.roomSize(room); if (!n) return false;
    this.io.to(room).emit(event, payload);
    const bytes = JSON.stringify(payload).length * n;
    this.metrics.inc('emits'); this.metrics.inc('bytesSent', bytes); this.metrics.inc('broadcast', count);
    return true;
  }

  /* ----------------------------- pipeline hooks ----------------------------- */
  onApplied(state, ev) {
    this.dirty.set(state.vehicleId, state);
    if (this.io.sockets.adapter.rooms.has(`vehicle:${state.vehicleId}`)) {
      let a = this.vehEvents.get(state.vehicleId); if (!a) { a = []; this.vehEvents.set(state.vehicleId, a); }
      if (a.length < 40) a.push(ev);
    }
  }

  row(s) { return [s.vehicleId, r5(s.lat), r5(s.lon), Math.round(s.speed), Math.round(s.heading), sCode[s.status] ?? 0, s.seq, kCode[s.kind] ?? 0]; }
  rowFull(s) { return [s.vehicleId, r5(s.lat), r5(s.lon), Math.round(s.speed * 10) / 10, Math.round(s.heading), sCode[s.status] ?? 0, s.seq, s.accel, s.temp, s.vib, s.fuel, s.brake, s.ts]; }

  /* ----------------------------- periodic flushes ----------------------------- */
  start() {
    const c = this.cfg;
    this.timers.push(setInterval(() => this.flushPositions(), c.positionsMs));
    this.timers.push(setInterval(() => this.overviewTick(), c.overviewMs));
    this.timers.push(setInterval(() => this.riskTick(), c.riskMs));
    this.timers.push(setInterval(() => this.persistVehicles().catch(() => {}), c.vehicleStateFlushMs));
    this.timers.push(setInterval(() => this.snapshotAnalytics().catch(() => {}), c.analyticsMs));
    this.timers.push(setInterval(() => this._refreshNaive(), 5000));
    this.timers.forEach((t) => t.unref());
  }
  stop() { this.timers.forEach(clearInterval); this.timers = []; }

  flushPositions() {
    if (!this.dirty.size && !this.vehEvents.size) return;
    const t0 = performance.now(); const now = Date.now(); const byZone = new Map(); const byFleet = new Map(); const unitRows = [];
    let sampled = 0;
    for (const s of this.dirty.values()) {
      if (sampled < 25) { this.metrics.observe('e2e', now - s.ts); sampled++; }
      if (s.synthetic) { this._push(byFleet, 'STRESS', this.rowFull(s)); continue; }
      this._push(byZone, s.zone, this.row(s));
      this._push(byFleet, s.fleetId, this.rowFull(s));
      if (EMERGENCY_KINDS.has(s.kind)) unitRows.push(this.row(s));
    }
    this.dirty.clear();
    for (const [z, r] of byZone) this._emit(`zone:${z}`, 'vehicle:positions', { t: now, z, r }, r.length);
    for (const [f, r] of byFleet) this._emit(`fleet:${f}`, 'telemetry:batch', { t: now, f, r }, r.length);
    if (unitRows.length) this._emit('dispatch:operations', 'units:positions', { t: now, r: unitRows }, unitRows.length);
    for (const [id, evs] of this.vehEvents) {
      if (!this.io.sockets.adapter.rooms.has(`vehicle:${id}`)) continue;
      for (const ev of evs) this._emit(`vehicle:${id}`, 'telemetry:update', { id, e: ev.eventId, s: ev.seq, ts: ev.ts, t: ev.eventType, p: ev.payload });
    }
    this.vehEvents.clear();
    // counterfactual: what a naive "broadcast the whole state to every client every tick" would have cost
    this.metrics.inc('bytesNaiveEstimate', Math.round(this.naiveBytes * this.clients()));
    this.metrics.observe('tick', performance.now() - t0);
  }
  _push(map, key, row) { let a = map.get(key); if (!a) { a = []; map.set(key, a); } a.push(row); }
  _refreshNaive() {
    const arr = []; for (const s of this.ctx.registry.all()) { if (s.synthetic) continue; arr.push({ vehicleId: s.vehicleId, fleetId: s.fleetId, kind: s.kind, lat: s.lat, lon: s.lon, speed: s.speed, heading: s.heading, accel: s.accel, temp: s.temp, vibrationLevel: s.vib, fuel: s.fuel, status: s.status, timestamp: s.ts }); }
    this.naiveBytes = JSON.stringify(arr).length;
  }

  overview() {
    const { registry, hazards, emergencies, metrics, sim, risk, pipeline } = this.ctx;
    let active = 0; let moving = 0; let sum = 0; let avail = 0;
    for (const s of registry.all()) { if (s.synthetic) continue; active++; if (s.speed > 3) { moving++; sum += s.speed; } if (EMERGENCY_KINDS.has(s.kind) && ['AVAILABLE', 'RETURNING'].includes(s.status)) avail++; }
    const idx = risk.indices(); const m = { processedPerSec: +metrics.rate('processed', 3).toFixed(1) };
    return { t: Date.now(), vehicles: active, moving, avgSpeedKmh: moving ? +(sum / moving).toFixed(1) : 0, hazards: hazards.open().filter((h) => ['CORROBORATED', 'ACTIVE', 'ACKNOWLEDGED'].includes(h.state)).length, hazardsDetected: hazards.open().length, emergencies: emergencies.active().length, availableUnits: avail, congestionIndex: idx.congestionIndex, riskIndex: idx.riskIndex, congestedEdges: idx.congestedEdges, riskyEdges: idx.riskyEdges, emerging: idx.emerging, eventsPerSec: m.processedPerSec, clients: this.clients(), queue: pipeline.queueLength, pressure: metrics.pressure, sim: sim.state };
  }
  overviewTick() {
    this._emit('city:overview', 'overview:tick', this.overview());
    if (this.roomSize('metrics:live')) this._emit('metrics:live', 'metrics:update', this.metrics.snapshot());
  }
  riskTick() {
    const upd = this.ctx.risk.compute(Date.now());
    if (upd.length) this._emit('city:overview', 'risk:update', { t: Date.now(), e: upd });
  }

  /* ----------------------------- bus → rooms ----------------------------- */
  _wire(bus) {
    const emitIncident = (em, ev, p) => this._emit(`incident:${em}`, ev, p);
    for (const ev of ['hazard:detected', 'hazard:corroborated', 'hazard:updated', 'hazard:resolved']) bus.on(ev, (h) => this._emit('city:overview', ev, h));
    bus.on('warning:issued', (w) => { this._emit(`vehicle:${w.vehicleId}`, 'warning:issued', w); this._emit(`responder:${w.vehicleId}`, 'warning:issued', w); this._emit('dispatch:operations', 'warning:issued', w); });
    bus.on('emergency:created', (e) => { this._emit('dispatch:operations', 'emergency:created', e); });
    bus.on('emergency:updated', (e) => { this._emit('dispatch:operations', 'emergency:updated', e); emitIncident(e.id, 'emergency:updated', e); for (const u of e.units || []) this._emit(`responder:${u}`, 'emergency:updated', e); });
    bus.on('emergency:assigned', (e) => { this._emit('dispatch:operations', 'emergency:assigned', e); emitIncident(e.emergencyId, 'emergency:assigned', e); this._emit(`responder:${e.vehicleId}`, 'emergency:assigned', e); });
    bus.on('dispatch:updated', (a) => { this._emit('dispatch:operations', 'dispatch:updated', a); emitIncident(a.emergencyId, 'dispatch:updated', a); this._emit(`responder:${a.vehicleId}`, 'dispatch:updated', a); });
    bus.on('route:updated', (p) => { this._emit('dispatch:operations', 'route:updated', p); emitIncident(p.e, 'route:updated', p); this._emit(`responder:${p.v}`, 'route:updated', p); });
    bus.on('corridor:update', (p) => this._emit('dispatch:operations', 'corridor:update', p));
    bus.on('simulation:status', (s) => this._emit('city:overview', 'simulation:status', s));
    bus.on('simulation:reset', () => { this.timeline.length = 0; this._emit('city:overview', 'simulation:reset', { t: Date.now() }); this.ctx.risk.last.clear(); });
    bus.on('vehicle:removed', (p) => this._emit('city:overview', 'vehicle:removed', p));
    bus.on('vehicle:alert', (a) => { this._emit(`fleet:${a.fleetId}`, 'vehicle:alert', a); this._emit(`vehicle:${a.vehicleId}`, 'vehicle:alert', a); if (a.level === 'critical') this._emit('dispatch:operations', 'vehicle:alert', a); });
    bus.on('scenario:step', (s) => { this._emit('city:overview', 'scenario:step', s); });
    bus.on('stress:finished', (s) => this._emit('metrics:live', 'stress:finished', s));
    bus.on('timeline', (t) => {
      const item = { ...t, id: `${t.at}-${this.timeline.length}` }; this.timeline.push(item); if (this.timeline.length > 80) this.timeline.shift();
      this._emit(t.emergencyId ? 'dispatch:operations' : 'city:overview', 'timeline:event', item);
      if (t.emergencyId) this._emit('city:overview', 'timeline:event', item);
    });
  }

  /* ----------------------------- initial snapshots ----------------------------- */
  snapshotFor(room, user) {
    const { registry, hazards, emergencies, dispatch, risk, sim } = this.ctx;
    const [kind, ...r] = room.split(':'); const arg = r.join(':');
    if (kind === 'city') return { overview: this.overview(), hazards: hazards.open().map((h) => hazards.summary(h)), risk: risk.snapshot(), sim: sim.status(), timeline: this.timeline.filter((t) => !t.emergencyId || ['ADMIN', 'DISPATCHER', 'OBSERVER'].includes(user.role)).slice(-40), world: user.role === 'ADMIN' ? sim.world.all() : [] };
    if (kind === 'zone') return { z: arg, r: [...registry.all()].filter((s) => s.zone === arg && !s.synthetic).map((s) => this.row(s)) };
    if (kind === 'fleet') return { f: arg, r: [...registry.all()].filter((s) => s.fleetId === arg).slice(0, 2000).map((s) => this.rowFull(s)) };
    if (kind === 'vehicle') { const s = registry.get(arg); return s ? { state: this.vehicleDto(s) } : null; }
    if (kind === 'dispatch') return { emergencies: emergencies.active().map((e) => emergencies.summary(e)), assignments: dispatch.activeAssignments().map((a) => dispatch.summary(a)), routes: dispatch.activeAssignments().map((a) => dispatch.routePayload(a, { full: true })), units: [...registry.all()].filter((s) => EMERGENCY_KINDS.has(s.kind)).map((s) => this.row(s)) };
    if (kind === 'responder') return { assignments: dispatch.activeAssignments().filter((a) => a.vehicleId === arg).map((a) => dispatch.summary(a)), emergencies: dispatch.activeAssignments().filter((a) => a.vehicleId === arg).map((a) => emergencies.map.get(a.emergencyId)).filter(Boolean).map((e) => emergencies.summary(e)) };
    if (kind === 'incident') { const e = emergencies.map.get(arg); return e ? { emergency: emergencies.summary(e), assignments: dispatch.forEmergency(arg).map((a) => dispatch.summary(a)) } : null; }
    if (kind === 'metrics') return this.metrics.snapshot();
    return null;
  }
  vehicleDto(s) {
    return { id: s.vehicleId, fleetId: s.fleetId, kind: s.kind, name: s.name, lat: s.lat, lon: s.lon, speed: s.speed, heading: s.heading, accel: s.accel, brake: s.brake, temp: s.temp, vib: s.vib, fuel: s.fuel, status: s.status, edgeId: s.edgeId, zone: s.zone, seq: s.seq, ts: s.ts, trust: +s.trust.toFixed(2), noisy: this.ctx.hazards.isNoisy(s.vehicleId), eventId: s.eventId, alerts: this.ctx.vehicleAlerts.list(s.vehicleId), equipment: this.ctx.sim.meta(s.vehicleId)?.equipment || null, depotId: s.depotId };
  }

  /* ----------------------------- persistence jobs ----------------------------- */
  async persistVehicles() {
    if (this._persisting) return; // never overlap flushes (a slow DB must not accumulate concurrent bulk writes)
    this._persisting = true;
    try { await this._persistVehicles(); } finally { this._persisting = false; }
  }
  async _persistVehicles() {
    const ops = []; const { registry } = this.ctx;
    for (const s of registry.all()) {
      if (!s.dirtyPersist || s.synthetic) continue; s.dirtyPersist = false;
      ops.push({ updateOne: { filter: { vehicleId: s.vehicleId }, update: { $set: { fleetId: s.fleetId, kind: s.kind, name: s.name, capabilities: s.capabilities, depotId: s.depotId, lat: s.lat, lon: s.lon, location: { type: 'Point', coordinates: [s.lon, s.lat] }, speed: s.speed, heading: s.heading, accel: s.accel, brake: s.brake, temp: s.temp, vib: s.vib, fuel: s.fuel, status: s.status, edgeId: s.edgeId, zone: s.zone, lastSeq: s.seq, lastTs: new Date(s.ts || Date.now()), lastEventId: s.eventId, trust: s.trust, rev: s.rev } }, upsert: true } });
      if (ops.length >= 400) break;
    }
    const chunk = require('../models').engine.compat ? 3 : 100; // compat engines run each op on its own pooled connection
    for (let i = 0; i < ops.length; i += chunk) { try { await Vehicle.collection.bulkWrite(ops.slice(i, i + chunk), { ordered: false }); } catch (e) { log.warn('vehicle persist failed', e.message?.slice(0, 80)); break; } }
    await this.ctx.vehicleAlerts.flush(); await this.ctx.warnings.flush();
  }
  async snapshotAnalytics() {
    if (this._snapping) return; this._snapping = true;
    try { await this._snapshotAnalytics(); } finally { this._snapping = false; }
  }
  async _snapshotAnalytics() {
    const o = this.overview(); const m = this.metrics.snapshot();
    try {
      await AnalyticsSnapshot.collection.insertOne({ ts: new Date(), vehicles: o.vehicles, moving: o.moving, avgSpeedKmh: o.avgSpeedKmh, congestionIndex: o.congestionIndex, riskIndex: o.riskIndex, hazards: o.hazards, emergencies: o.emergencies, eventsPerSec: m.rates.processedPerSec, queue: o.queue, p95Ms: +m.latencyMs.processing.p95.toFixed(1), clients: o.clients, stress: !!this.ctx.stress?.active });
    } catch (e) { log.warn('analytics snapshot failed', e.message?.slice(0, 80)); }
  }
}
module.exports = { Broadcaster, STATUS, KINDS };
