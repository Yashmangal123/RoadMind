'use strict';
/**
 * Deterministic demonstration scenarios. Nothing here fakes detection or dispatch: scripts only
 * (a) place real-world conditions in the simulated world and (b) move scripted vehicles through them.
 * The hazard engine, warning service, router and dispatch scorer then do their normal work.
 */
const { newId } = require('../../utils/ids');
const { RANK } = require('../intelligence/hazardEngine');
const { ScenarioRun } = require('../../models');
const log = require('../../utils/logger');

const NAMES = ['hazard-discovery', 'emergency-response', 'combined', 'congestion', 'stress', 'road-hazard', 'emergency', 'faulty-sensor', 'engine-overheat', 'chaos-network', 'clear-world'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ScenarioRunner {
  constructor(ctx) { this.ctx = ctx; this.current = null; this.history = []; }
  list() { return NAMES; }
  status() { return this.current ? { runId: this.current.runId, scenario: this.current.scenario, status: this.current.status, steps: this.current.steps } : null; }

  async trigger(name, params = {}, user = null) {
    if (!NAMES.includes(name)) throw Object.assign(new Error(`unknown scenario ${name}. Available: ${NAMES.join(', ')}`), { status: 404 });
    if (this.current && this.current.status === 'RUNNING' && ['hazard-discovery', 'emergency-response', 'combined', 'congestion'].includes(name)) {
      if (!params.force) throw Object.assign(new Error(`scenario ${this.current.scenario} is still running (pass force=true to cancel it)`), { status: 409 });
      this.cancel();
    }
    const run = { runId: newId('SR'), scenario: name, status: 'RUNNING', params, steps: [], startedAt: Date.now(), cancelled: false, by: user?.email };
    this.current = run;
    this.step(run, `Scenario "${name}" started`);
    const fn = { 'hazard-discovery': this.hazardDiscovery, 'emergency-response': this.emergencyResponse, combined: this.combined, congestion: this.congestion, stress: this.stress, 'road-hazard': this.roadHazard, emergency: this.quickEmergency, 'faulty-sensor': this.faultySensor, 'engine-overheat': this.overheat, 'chaos-network': this.chaos, 'clear-world': this.clearWorld }[name];
    // fire and forget: run async, return immediately with run handle
    Promise.resolve().then(() => fn.call(this, run, params)).then(() => { if (run.status === 'RUNNING') { run.status = run.cancelled ? 'CANCELLED' : 'COMPLETED'; this.step(run, run.cancelled ? 'Scenario cancelled' : 'Scenario complete'); } })
      .catch((e) => { run.status = 'FAILED'; this.step(run, `Scenario failed: ${e.message}`); log.error('scenario', e.stack || e); })
      .finally(() => { run.endedAt = Date.now(); this.persist(run); this.ctx.bus.emit('scenario:step', { runId: run.runId, scenario: name, status: run.status, final: true, text: `Scenario ${run.status}`, at: Date.now() }); });
    return { runId: run.runId, scenario: name, status: run.status };
  }
  cancel() { if (this.current) { this.current.cancelled = true; this.current.status = 'CANCELLED'; } }

  step(run, text, extra = {}) {
    const s = { idx: run.steps.length, at: Date.now(), text, ...extra }; run.steps.push(s);
    this.ctx.bus.emit('scenario:step', { runId: run.runId, scenario: run.scenario, status: run.status, ...s });
    this.ctx.bus.emit('timeline', { kind: 'SCENARIO', severity: 'info', text: `▶ ${text}`, at: s.at });
  }
  persist(run) { ScenarioRun.collection.replaceOne({ runId: run.runId }, { runId: run.runId, scenario: run.scenario, status: run.status, params: run.params, steps: run.steps, startedAt: new Date(run.startedAt), endedAt: new Date(run.endedAt), startedBy: run.by }, { upsert: true }).catch(() => {}); }
  async until(run, cond, timeoutMs = 90000, every = 250) { const t0 = Date.now(); while (!run.cancelled) { if (cond()) return true; if (Date.now() - t0 > timeoutMs) return false; await sleep(every); } return false; }
  ensureRunning() { if (this.ctx.sim.state !== 'running') this.ctx.sim.start(); }
  node(i, j) { return this.ctx.city.nodeAt(i, j).id; }
  path(a, b) { return this.ctx.router.search(a, b, 'fastest'); }

  /** Cars that drive THROUGH an edge so their sensors observe whatever is there. */
  async sendPassers(run, edge, { count, prefix, startGap = 2.5, startDelay = 0, trust = 0.9 }) {
    const { sim, city } = this.ctx; const out = []; const end = city.adjacency.get(edge.b).find((n) => n.to !== edge.a)?.to || edge.b;
    const path = edge.b === end ? [edge.a, edge.b] : [edge.a, edge.b, end];
    for (let i = 0; i < count; i++) out.push(sim.addScenarioVehicle({ vehicleId: `${prefix}${i + 1}`, fleetId: 'FLEET-PRIVATE', kind: i % 3 === 2 ? 'DELIVERY' : 'PERSONAL', delayS: startDelay + i * startGap, trust, allowReroute: false }, path).id);
    return out;
  }
  /** A car approaching the edge from further upstream (will receive a V2V warning). */
  approacher(edge, { id, delayS, reroute = true }) {
    const { sim, city } = this.ctx; const prev = city.adjacency.get(edge.a).find((n) => n.to !== edge.b)?.to; if (!prev) return null;
    const prev2 = city.adjacency.get(prev).find((n) => n.to !== edge.a)?.to; const next = city.adjacency.get(edge.b).find((n) => n.to !== edge.a)?.to || edge.b;
    const p = [prev2, prev, edge.a, edge.b, next].filter(Boolean).filter((n, i, a) => i === 0 || city.edgeOf(a[i - 1], n));
    return sim.addScenarioVehicle({ vehicleId: id, fleetId: 'FLEET-PRIVATE', kind: 'PERSONAL', delayS, trust: 0.9, allowReroute: reroute }, p);
  }
  edgeBetween(a, b) { return this.ctx.city.edgeOf(this.node(...a), this.node(...b)); }

  /* ---------------------------- Scenario A: hazard discovery ---------------------------- */
  async hazardDiscovery(run, params) {
    const { sim, hazards } = this.ctx; this.ensureRunning();
    const edge = this.edgeBetween([3, 4], [4, 4]);
    this.step(run, `Planting a rough-road surface (pothole) on ${edge.name} — invisible to the platform until vehicles feel it`);
    sim.world.add({ type: 'POTHOLE', edgeId: edge.id, offsetFrac: 0.5, label: 'Pothole (ground truth)' });
    const ids = await this.sendPassers(run, edge, { count: 5, prefix: 'SCN-A', startGap: 2.5 });
    this.approacher(edge, { id: 'SCN-AW', delayS: 7 });
    this.step(run, 'Spawned 5 independent vehicles driving over the spot, plus 1 approaching vehicle that should be warned');
    await this.until(run, () => hazards.open().some((h) => h.type === 'POTHOLE' && h.edgeId === edge.id), 60000);
    this.step(run, 'First vehicle reports vibration → hazard DETECTED (single report is never trusted)');
    await this.until(run, () => hazards.open().some((h) => h.type === 'POTHOLE' && h.edgeId === edge.id && RANK[h.state] >= 3), 90000);
    const h = hazards.open().find((x) => x.type === 'POTHOLE' && x.edgeId === edge.id);
    if (h) this.step(run, `Hazard CORROBORATED by ${h.vehicleCount} independent vehicles — confidence ${(h.confidence * 100).toFixed(0)}% — risk map updated`, { hazardId: h.hazardId });
    await this.until(run, () => this.ctx.metrics.c.warningsIssued > 0, 40000);
    this.step(run, 'Approaching vehicle(s) received V2V warnings and slowed / rerouted');
    await sleep(2500);
  }

  /* ---------------------------- Scenario B: emergency response ---------------------------- */
  async emergencyResponse(run, params) {
    const { emergencies, dispatch } = this.ctx; this.ensureRunning();
    this.step(run, 'Dispatcher receives a road-accident report with injuries');
    const em = await emergencies.create({ category: 'ROAD_ACCIDENT', severity: 3, casualties: 1, nodeId: this.node(5, 7), description: 'Two-vehicle collision, one injured', source: 'SIMULATION_LAB' }, params.user);
    const rec = dispatch.recommend(em);
    this.step(run, `Triaged as ${em.priority}. ${rec.candidates.length} units scored — recommended: ${rec.recommendedId}`, { emergencyId: em.emergencyId });
    for (const l of rec.reason.slice(0, 2)) this.step(run, l);
    if (params.autoDispatch === false) { this.step(run, 'Waiting for the dispatcher to assign a unit (autoDispatch=false)'); return; }
    await sleep(2500); if (run.cancelled) return;
    const a = await dispatch.assign({ emergencyId: em.emergencyId, vehicleId: rec.recommendedId }, { email: 'dispatcher (demo)' });
    this.step(run, `${a.vehicleId} dispatched — ETA ${Math.round(a.etaS)} s`);
    await this.until(run, () => a.status === 'ON_SCENE' || a.status === 'RESOLVED', 240000);
    this.step(run, `${a.vehicleId} on scene`); await this.until(run, () => a.status === 'RESOLVED', 90000);
    this.step(run, 'Emergency resolved');
  }

  /* ---------------------------- Scenario C: flagship ---------------------------- */
  async combined(run, params) {
    const { sim, hazards, emergencies, dispatch, control } = this.ctx; const auto = params.autoDispatch !== false;
    this.step(run, 'Resetting the world to a clean, repeatable state');
    await control.resetWorld(); this.ensureRunning();
    const prevSpeed = sim.cfg.speed; sim.setConfig({ speed: params.speed || 2 });
    const bridge = this.edgeBetween([6, 6], [7, 6]);
    try {
      this.step(run, `A stalled vehicle with debris blocks ${bridge.name} (ground truth, hidden from the platform)`);
      sim.world.add({ type: 'OBSTRUCTION', edgeId: bridge.id, offsetFrac: 0.5, label: 'Stalled vehicle + debris', impact: true });
      await this.sendPassers(run, bridge, { count: 4, prefix: 'SCN-C', startGap: 3 });
      this.step(run, '4 independent vehicles are driving onto the bridge');
      await this.until(run, () => hazards.open().some((h) => h.type === 'OBSTRUCTION' && h.edgeId === bridge.id), 60000);
      this.step(run, 'First hard-brake report received → hazard DETECTED (not yet trusted)');
      const ok = await this.until(run, () => hazards.open().some((h) => h.type === 'OBSTRUCTION' && h.edgeId === bridge.id && RANK[h.state] >= 3), 90000);
      const h = hazards.open().find((x) => x.type === 'OBSTRUCTION' && x.edgeId === bridge.id);
      if (!ok || !h) { this.step(run, 'Hazard was not corroborated in time — aborting flagship'); return; }
      this.step(run, `RoadMind CORROBORATED the obstruction: ${h.vehicleCount} vehicles, ${(h.confidence * 100).toFixed(0)}% confidence. Risk map and routing graph updated`, { hazardId: h.hazardId });
      // vehicles that should receive warnings
      this.approacher(bridge, { id: 'SCN-CW1', delayS: 2 }); this.approacher(bridge, { id: 'SCN-CW2', delayS: 6 });
      await sleep(3500); if (run.cancelled) return;
      this.step(run, `${this.ctx.metrics.c.warningsIssued} V2V warning(s) delivered to approaching vehicles`);
      this.step(run, 'Accident reported just east of the bridge — RescueGrid triage begins');
      const em = await emergencies.create({ category: 'ROAD_ACCIDENT', severity: 4, casualties: 2, nodeId: this.node(8, 6), description: 'Multi-vehicle collision east of Central Bridge — 2 injured', source: 'SIMULATION_LAB', hazardId: h.hazardId }, params.user);
      const rec = dispatch.recommend(em);
      this.step(run, `${em.priority} emergency triaged. Candidates scored: ${rec.candidates.map((c) => `${c.vehicleId} ${c.score}`).join(', ')}`, { emergencyId: em.emergencyId });
      for (const l of rec.reason) this.step(run, l);
      if (!auto) { this.step(run, 'Autopilot off: open RescueGrid and assign a unit'); await this.until(run, () => em.status === 'RESOLVED' || em.status === 'CANCELLED', 300000); return; }
      this.step(run, 'Dispatcher is reviewing the ranked candidates…');
      await sleep((params.dispatchDelayS ?? 9) * 1000); if (run.cancelled) return; // time to read the comparison on screen
      let a = dispatch.forEmergency(em.emergencyId)[0];
      if (!a) { a = await dispatch.assign({ emergencyId: em.emergencyId, vehicleId: rec.recommendedId }, { email: 'dispatcher (autopilot)' }); this.step(run, `Recommendation accepted: ${a.vehicleId} dispatched, ETA ${Math.round(a.etaS)} s, route ${(a.route.distanceM / 1000).toFixed(1)} km`); }
      await this.until(run, () => a.status === 'EN_ROUTE', 30000);
      this.step(run, `${a.vehicleId} is EN ROUTE; nearby vehicles are being alerted along the emergency corridor`);
      await this.until(run, () => a.status === 'ON_SCENE' || a.status === 'RESOLVED', 240000);
      this.step(run, `${a.vehicleId} ON SCENE`);
      await this.until(run, () => a.status === 'RESOLVED', 60000);
      this.step(run, `Emergency resolved. Response time ${Math.round(((em.timings.resolvedAt || Date.now()) - em.timings.reportedAt) / 1000)} s; ${a.rerouteCount} reroute(s); ${a.signalsCleared || 0} signalised junction(s) cleared (simulated)`);
    } finally { sim.setConfig({ speed: prevSpeed }); }
  }

  /* ---------------------------- Scenario D: congestion ---------------------------- */
  async congestion(run, params) {
    const { sim, edgeState, hazards, city } = this.ctx; this.ensureRunning();
    const a = [2, 8]; const e1 = this.edgeBetween([2, 8], [3, 8]); const e2 = this.edgeBetween([3, 8], [4, 8]);
    this.step(run, `Traffic density rises on ${e1.name}: speeds drop to ~20% of the limit`);
    edgeState.setOverride(e1.id, 0.22); edgeState.setOverride(e2.id, 0.22);
    const path = [e1.a, e1.b, e2.b]; const n = params.vehicles || 24;
    for (let i = 0; i < n; i++) sim.addScenarioVehicle({ vehicleId: `SCN-D${String(i + 1).padStart(2, '0')}`, fleetId: i % 2 ? 'FLEET-LOGISTICS' : 'FLEET-PRIVATE', kind: i % 2 ? 'COMMERCIAL' : 'PERSONAL', delayS: i * 1.5, trust: 0.85, allowReroute: false }, path);
    this.step(run, `Spawned ${n} vehicles entering the congested segment`);
    await this.until(run, () => hazards.open().some((h) => h.type === 'CONGESTION' && h.vehicleCount >= 3), 120000);
    const h = hazards.open().find((x) => x.type === 'CONGESTION' && x.vehicleCount >= 3);
    if (h) this.step(run, `Congestion cluster detected (${h.vehicleCount} vehicles, ${(h.confidence * 100).toFixed(0)}%) — traffic heat map updated, routes recalculated`, { hazardId: h.hazardId });
    await sleep((params.durationS || 60) * 1000);
    edgeState.setOverride(e1.id, null); edgeState.setOverride(e2.id, null);
    this.step(run, 'Congestion eased — speeds recovering');
  }

  async stress(run, params) {
    const r = this.ctx.stress.start({ vehicles: params.vehicles, eventsPerSec: params.eventsPerSec, durationS: params.durationS, batchSize: params.batchSize, duplicateRate: params.duplicateRate, invalidRate: params.invalidRate, lateRate: params.lateRate });
    this.step(run, `Stress test: ${r.vehicles} vehicles, ${r.eventsPerSec} events/s, ${r.durationS}s`);
    await this.until(run, () => !this.ctx.stress.active, (r.durationS + 30) * 1000, 500);
    await sleep(1500);
    const s = this.ctx.stress.lastResult; if (s) this.step(run, `Processed ${s.processed} events (avg ${s.throughput.avgProcessedPerSec}/s, peak ${s.throughput.peakProcessedPerSec}/s), p95 latency ${s.latencyMs.processing.p95.toFixed(1)} ms, rejected ${Object.values(s.rejected).reduce((a, b) => a + b, 0)}`);
  }

  async roadHazard(run, params) {
    const { sim, city } = this.ctx; this.ensureRunning();
    const type = ['POTHOLE', 'OBSTRUCTION'].includes(params.type) ? params.type : 'POTHOLE';
    let edge = params.edgeId ? city.edge(params.edgeId) : null;
    if (!edge) { const arts = city.edges.filter((e) => e.cls === 'ARTERIAL' || e.cls === 'RING'); edge = arts[Math.floor(sim.rnd() * arts.length)]; }
    sim.world.add({ type, edgeId: edge.id, offsetFrac: 0.5, label: `${type} (ground truth)` });
    await this.sendPassers(run, edge, { count: 4, prefix: `SCN-H${Date.now().toString(36).slice(-3).toUpperCase()}`, startGap: 2.5 });
    this.step(run, `${type === 'POTHOLE' ? 'Pothole' : 'Obstruction'} placed on ${edge.name}; 4 vehicles will drive over it`);
  }
  async quickEmergency(run, params) {
    const { emergencies, city, sim } = this.ctx; this.ensureRunning();
    const cats = ['ROAD_ACCIDENT', 'MEDICAL', 'FIRE', 'BREAKDOWN', 'OBSTRUCTION'];
    const category = cats.includes(params.category) ? params.category : cats[Math.floor(sim.rnd() * cats.length)];
    const node = params.nodeId && city.node(params.nodeId) ? params.nodeId : city.nodes[Math.floor(sim.rnd() * city.nodes.length)].id;
    const em = await emergencies.create({ category, severity: params.severity || 2 + Math.floor(sim.rnd() * 3), casualties: params.casualties ?? (category === 'ROAD_ACCIDENT' ? 1 : 0), nodeId: node, source: params.source || 'TEST_GENERATOR', description: params.description }, params.user);
    this.step(run, `${em.priority} ${category.toLowerCase().replace('_', ' ')} created on ${em.edgeName}`, { emergencyId: em.emergencyId });
  }
  async faultySensor(run, params) {
    const { sim } = this.ctx; const id = params.vehicleId || 'CAR-007';
    sim.injectFault(id, 'FAULTY_SENSOR'); this.step(run, `Sensor on ${id} now emits random vibration spikes — watch it be flagged NOISY and lose trust`);
  }
  async overheat(run, params) {
    const id = params.vehicleId || 'DEL-003'; this.ctx.sim.injectFault(id, 'OVERHEAT'); this.step(run, `Engine overheating injected on ${id} — telemetry alerts will fire`);
  }
  async chaos(run, params) {
    this.ctx.sim.setConfig({ chaos: { duplicateRate: params.duplicateRate ?? 0.08, lateRate: params.lateRate ?? 0.1, invalidRate: params.invalidRate ?? 0.03 } });
    this.step(run, 'Network chaos enabled: 8% duplicates, 10% late (out-of-order) and 3% malformed events. Watch the Performance Center integrity counters');
  }
  async clearWorld(run) { await this.ctx.control.resetWorld(); this.step(run, 'World reset: conditions, hazards and active emergencies cleared'); }
}
module.exports = { ScenarioRunner, NAMES };
