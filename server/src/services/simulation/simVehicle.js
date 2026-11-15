'use strict';
/**
 * One simulated vehicle: moves along the road graph with simple longitudinal dynamics,
 * reacts to junction signals, world conditions, warnings and emergency corridors, and
 * produces telemetry. Positions evolve continuously along edges — no teleporting.
 */
const { haversine, bearing, angleDiff } = require('../geo');
const { KMH } = require('../city/cityGraph');

const KIND_FACTOR = { PERSONAL: 1.0, COMMERCIAL: 0.85, DELIVERY: 0.95, BUS: 0.8, AMBULANCE: 1, FIRE_ENGINE: 1, POLICE: 1, RECOVERY: 0.9 };
const EMERGENCY_KINDS = new Set(['AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY']);
const MAX_ACCEL = 2.2; const NORMAL_DECEL = 3.2; const HARD_DECEL = 7.2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

class SimVehicle {
  constructor(sim, meta, startNode, rnd) {
    this.sim = sim; this.rnd = rnd; this.meta = meta;
    Object.assign(this, { id: meta.vehicleId, fleetId: meta.fleetId, kind: meta.kind });
    this.route = [startNode]; this.idx = 0; this.edge = null; this.s = 0; this.speed = 0; this.accel = 0; this.brake = 0;
    const n = sim.city.node(startNode); this.lat = n.lat; this.lon = n.lon; this.heading = rnd() * 360;
    this.driver = clamp(0.92 + rnd() * 0.16, 0.85, 1.1); this.kf = KIND_FACTOR[meta.kind] || 1;
    this.temp = 84 + rnd() * 6; this.vib = 0.08; this.fuel = meta.fuel ?? 45 + rnd() * 55;
    this.status = EMERGENCY_KINDS.has(meta.kind) ? 'AVAILABLE' : 'IDLE';
    this.hold = !!meta.hold; this.homeNode = startNode; this.waitS = this.hold ? 0 : rnd() * 4;
    this.stopAtSignal = false; this.loop = meta.loop || null; this.loopIdx = 0;
    this.mission = null; this.seq = 0; this.faulty = false; this.heating = false;
    this.warned = new Set(); this.yieldUntil = 0; this.heed = false; this.lastAhead = new Map(); this.condHit = new Set();
    this.ephemeral = !!meta.ephemeral; this.scriptedPath = meta.scriptedPath || null; this.delayS = meta.delayS || 0;
    this.finished = false; this.sensorSensitivity = 1; this.pending = []; // extra signature events produced this tick
    this.tick = 0; this.slowT = 0; this.slowEmitT = 0; this.edgeEntryT = 0; this.stat = { distance: 0, rerouted: 0, hardBrakes: 0 };
  }

  isEmergency() { return EMERGENCY_KINDS.has(this.kind); }
  nextNode() { return this.edge ? this.route[this.idx + 1] : this.route[this.idx]; }
  /** Remaining nodes ahead (starting with the node we are heading to). */
  remainingNodes() { return this.edge ? this.route.slice(this.idx + 1) : [this.route[this.idx]]; }
  remainingEdges(k = 99) { const r = this.remainingNodes(); const out = []; if (this.edge) out.push(this.edge.id); for (let i = 0; i < r.length - 1 && out.length < k; i++) { const e = this.sim.city.edgeOf(r[i], r[i + 1]); if (e) out.push(e.id); } return out; }
  remainingDistance() { let d = this.edge ? this.edge.lenM - this.s : 0; const r = this.remainingNodes(); for (let i = 0; i < r.length - 1; i++) { const e = this.sim.city.edgeOf(r[i], r[i + 1]); if (e) d += e.lenM; } return d; }

  /** Replace the remaining path (keeps position on the current edge). */
  setPath(path) {
    if (!path || !path.length) return false;
    if (this.edge) { if (path[0] !== this.route[this.idx + 1]) return false; this.route = [this.route[this.idx], ...path]; this.idx = 0; }
    else { if (path[0] !== this.route[this.idx]) path = [this.route[this.idx], ...path.filter((n, i) => !(i === 0 && n === this.route[this.idx]))]; this.route = path; this.idx = 0; this.edge = null; this.s = 0; this._enterEdge(); }
    return true;
  }
  replan(dest, profile = 'fastest') {
    const start = this.nextNode(); const path = this.sim.router.search(start, dest, profile, { sf: 1 });
    return path ? this.setPath(path) : false;
  }
  _enterEdge() {
    if (this.idx >= this.route.length - 1) { this.edge = null; return false; }
    const a = this.route[this.idx]; const b = this.route[this.idx + 1];
    this.edge = this.sim.city.edgeOf(a, b); this.s = this.s || 0; this.lastAhead.clear();
    const node = this.sim.city.node(b);
    const corridor = this.mission && this.mission.phase === 'EN_ROUTE';
    this.stopAtSignal = !!(node.signal && !corridor && this.rnd() < 0.4 && this.idx + 1 < this.route.length - 1);
    return !!this.edge;
  }

  heedFactor() {
    let f = 1; this.heed = false;
    for (const hid of this.warned) {
      const h = this.sim.hazards.get(hid);
      if (!h || ['RESOLVED', 'EXPIRED'].includes(h.state)) { this.warned.delete(hid); continue; }
      const d = haversine(this.lat, this.lon, h.lat, h.lon);
      const ahead = angleDiff(this.heading, bearing(this.lat, this.lon, h.lat, h.lon)) < 75;
      if (d < 280 && ahead) { f = Math.min(f, d < 90 ? 0.3 : 0.45); this.heed = true; }
      else if (d < 60 && !ahead) this.warned.delete(hid);
    }
    return f;
  }

  step(dt, nowMs) {
    this.tick++; this.pending.length = 0;
    const sim = this.sim; const city = sim.city;
    if (this.delayS > 0) { this.delayS -= dt; this.status = 'IDLE'; this.speed = 0; this.accel = 0; this.brake = 0; return; }
    this._thermal(dt);
    if (this.hold && !this.mission) { this.speed = 0; this.accel = 0; this.brake = 0; this.status = this.status === 'RETURNING' ? 'AVAILABLE' : this.status; return; }
    if (this.mission && ['DISPATCHED', 'ACKNOWLEDGED', 'ON_SCENE'].includes(this.mission.phase)) { this.speed = 0; this.accel = 0; this.brake = 0; this.status = this.mission.phase; this._missionTimers(dt); return; }
    if (this.waitS > 0) { this.waitS -= dt; this.accel = 0; this.brake = 0; this.speed = Math.max(0, this.speed - NORMAL_DECEL * dt); if (this.speed > 0.05) this._advance(this.speed * dt, nowMs); this.status = 'IDLE'; return; }
    if (!this.edge) {
      if (!this._pickRoute()) { this.speed = 0; this.accel = 0; this.status = 'IDLE'; return; }
    }
    const edge = this.edge; const len = edge.lenM; const remaining = len - this.s;
    const emergencyRun = this.mission && this.mission.phase === 'EN_ROUTE';
    const phys = Math.min(sim.edgeState.physicalFactor(edge.id), sim.densityFactor(edge.id));
    let vt = edge.limit * this.kf * this.driver;
    if (emergencyRun) vt = edge.limit * sim.cfg.emergencySpeedFactor * Math.max(phys, 0.8); else vt *= phys;
    if (nowMs < this.yieldUntil && !emergencyRun) vt *= 0.4;
    const hf = this.heedFactor(); vt *= hf;
    let maxDecel = NORMAL_DECEL;

    // ---- world conditions on this edge ----
    const conds = sim.world.forEdge(edge.id);
    if (conds.length) {
      const fromA = this.route[this.idx] === edge.a; const x = fromA ? this.s : len - this.s;
      for (const c of conds) {
        const ahead = fromA ? c.offset - x : x - c.offset;
        const prev = this.lastAhead.get(c.id); this.lastAhead.set(c.id, ahead);
        if (c.type === 'OBSTRUCTION' && ahead < 120 && ahead > -6) {
          const aware = this.heed || hf < 1; const look = aware ? 200 : 48;
          if (ahead < look) { vt = Math.min(vt, aware ? 2.0 : 1.5); if (!aware) maxDecel = HARD_DECEL; }
        } else if (c.type === 'POTHOLE' && ahead < 40 && ahead > 0 && (this.heed || hf < 1)) vt = Math.min(vt, 4.5);
        if (prev !== undefined && prev > 0 && ahead <= 0 && !this.condHit.has(c.id)) { this.condHit.add(c.id); this._signature(c, nowMs); }
      }
    }
    // ---- approach profiles ----
    const mustStop = this.idx + 1 >= this.route.length - 1 && !this.loop ? true : (this.idx + 1 >= this.route.length - 1);
    if (mustStop || this.stopAtSignal) vt = Math.min(vt, Math.sqrt(2 * 2.4 * Math.max(0, remaining - 1.0)));
    else vt = Math.min(vt, Math.sqrt(2 * 2.4 * remaining + 7 * 7));
    let a = (vt - this.speed) / dt; a = clamp(a, -maxDecel, this.mission ? 3.2 : MAX_ACCEL);
    const prevSpeed = this.speed;
    this.speed = Math.max(0, this.speed + a * dt); this.accel = (this.speed - prevSpeed) / dt;
    this.brake = this.accel < -0.5 ? clamp(-this.accel / 7.5, 0, 1) : 0;
    if (this.brake > 0.72) this.stat.hardBrakes++;
    this.heating && (this.temp = Math.min(130, this.temp + 1.2 * dt));
    // sustained-slowness detector (onboard): stuck in slow traffic, not merely approaching a stop
    const lim = edge.limit;
    if (!this.mission && this.speed > 0.5 && this.speed / lim <= 0.3 && !mustStop && !this.stopAtSignal && !this.heed && remaining > 40 && this.s > 20 && hf === 1) {
      this.slowT += dt; this.slowEmitT += dt;
      if (this.slowT >= 8 && this.slowEmitT >= 5) { this.slowEmitT = 0; this.pending.push({ eventType: 'SLOW_TRAFFIC', speed: this.speed / KMH, vib: this.vib, accel: this.accel, brake: this.brake }); }
    } else { this.slowT = 0; }
    this.status = this.mission ? this.mission.phase : (this.status === 'RETURNING' ? 'RETURNING' : this.speed > 0.3 ? 'MOVING' : 'IDLE');
    if (this.speed < 0.05 && (mustStop || this.stopAtSignal) && remaining < 1.5) this.s = len; // creep guard
    this._advance(this.speed * dt, nowMs);
  }

  _advance(dist, nowMs) {
    const city = this.sim.city; let d = dist;
    this.stat.distance += d; this.fuel = Math.max(0, this.fuel - (d / 1000) * 0.22 * (this.kind === 'BUS' || this.kind === 'FIRE_ENGINE' ? 2.5 : 1));
    if (!this.edge) return;
    this.s += d;
    while (this.edge && this.s >= this.edge.lenM - 0.05) {
      const over = this.s - this.edge.lenM; const arrivedNode = this.route[this.idx + 1];
      this.idx++; this.s = 0;
      if (this.idx >= this.route.length - 1) { this.edge = null; this.route = [arrivedNode]; this.idx = 0; this._arrive(arrivedNode, nowMs); break; }
      const wasStop = this.stopAtSignal;
      this._enterEdge(); this.s = over;
      if (wasStop) { this.waitS = 2 + this.rnd() * 5; this.speed = 0; this.s = 0; break; }
      if (this.mission && this.mission.phase === 'EN_ROUTE' && city.node(arrivedNode).signal) this.sim.onCorridorJunction(this, arrivedNode);
    }
    if (this.edge) { const p = city.pointOnEdge(this.edge, this.route[this.idx], this.s); this.lat = p.lat; this.lon = p.lon; this.heading = p.heading; }
    else { const n = city.node(this.route[this.idx]); this.lat = n.lat; this.lon = n.lon; }
  }

  _arrive(node, nowMs) {
    if (this.mission) { this.sim.onMissionArrive(this, node, nowMs); return; }
    if (this.status === 'RETURNING') { this.status = 'AVAILABLE'; this.hold = true; }
    if (this.ephemeral && this.scriptedPath) { this.finished = true; return; }
    this.waitS = this.kind === 'BUS' ? 6 + this.rnd() * 6 : 3 + this.rnd() * 8;
  }

  _pickRoute() {
    const sim = this.sim; const here = this.route[this.idx];
    if (this.scriptedPath) { if (this.scriptedPath.length > 1 && !this.scriptedUsed) { this.scriptedUsed = true; this.route = [...this.scriptedPath]; this.idx = 0; this.s = 0; return this._enterEdge(); } this.finished = true; return false; }
    let dest;
    if (this.mission && this.mission.phase === 'RETURNING') dest = this.homeNode;
    else if (this.loop) { this.loopIdx = (this.loopIdx + 1) % this.loop.length; dest = this.loop[this.loopIdx]; }
    else { const cands = sim.randomNodes(6); dest = cands.sort((x, y) => haversine(sim.city.node(y).lat, sim.city.node(y).lon, this.lat, this.lon) - haversine(sim.city.node(x).lat, sim.city.node(x).lon, this.lat, this.lon))[Math.floor(this.rnd() * 3)]; }
    if (!dest || dest === here) return false;
    const path = sim.router.search(here, dest, this.warned.size ? 'aware' : 'fastest', { sf: 1 });
    if (!path || path.length < 2) return false;
    this.route = path; this.idx = 0; this.s = 0; return this._enterEdge();
  }

  /** Signature telemetry produced when passing a real-world condition (what a telematics unit would flag). */
  _signature(c, nowMs) {
    if (this.heed && c.type !== 'OBSTRUCTION') return;
    if (this.rnd() > this.sensorSensitivity) return;
    const base = { speed: this.speed / KMH };
    if (c.type === 'POTHOLE') this.pending.push({ eventType: 'ROUGH_ROAD', ...base, vib: 0.72 + this.rnd() * 0.24, accel: -1.5, brake: 0.1, cond: c });
    else if (c.type === 'OBSTRUCTION') {
      if (this.heed) return; // warned drivers slowed gently: no harsh signature
      this.pending.push({ eventType: 'HARSH_BRAKE', speed: 2 + this.rnd() * 4, vib: 0.2, accel: -6.2 - this.rnd(), brake: 0.84 + this.rnd() * 0.12, cond: c });
    }
  }

  _thermal(dt) {
    const target = (this.heating ? 128 : 80 + this.speed * 0.9 + (this.kind === 'BUS' ? 6 : 0)) + (this.hold ? -8 : 0);
    this.temp += (target - this.temp) * Math.min(1, 0.04 * dt) + this.rnd.normal() * 0.12;
    const base = 0.06 + Math.min(0.2, (this.speed / KMH) * 0.0025);
    this.vib = clamp(base + this.rnd() * 0.04, 0, 1);
    if (this.faulty && this.rnd() < 0.35) this.vib = 0.7 + this.rnd() * 0.25; // broken sensor: random rough-road readings
  }

  _missionTimers(dt) {
    const m = this.mission; const cfg = this.sim.cfg.crew;
    m.timer = (m.timer || 0) + dt;
    if (!this.sim.cfg.autoCrew) return;
    if (m.phase === 'DISPATCHED' && m.timer >= cfg.ackDelayS) this.sim.crewAdvance(this, 'ACKNOWLEDGED');
    else if (m.phase === 'ACKNOWLEDGED' && m.timer >= 1.2) this.sim.crewAdvance(this, 'EN_ROUTE');
    else if (m.phase === 'ON_SCENE' && m.timer >= cfg.sceneDwellS) this.sim.crewAdvance(this, 'RESOLVED');
  }

  /** Telemetry payload (km/h, m/s², 0-1, °C, %) */
  payload() {
    const r = (v, p) => { const m = 10 ** p; return Math.round(v * m) / m; };
    const p = { lat: r(this.lat, 6), lon: r(this.lon, 6), speed: r(this.speed / KMH, 1), heading: Math.round(this.heading), accel: r(this.accel, 2), brake: r(this.brake, 2), temp: r(this.temp, 1), vib: r(this.vib, 3), fuel: r(this.fuel, 1), status: this.status, edgeId: this.edge ? this.edge.id : undefined, fleetId: this.fleetId, kind: this.kind };
    if (this.heed) p.warnHeed = true;
    return p;
  }
}
module.exports = { SimVehicle, EMERGENCY_KINDS, KIND_FACTOR };
