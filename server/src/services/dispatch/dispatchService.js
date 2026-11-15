'use strict';
/**
 * RescueGrid dispatch: recommend → assign → monitor (ETA, reroutes, corridor) → lifecycle.
 * (Simulation only: no real emergency service is contacted and no real traffic signal is touched.)
 */
const { SUITABILITY, secondaryRequirements, PRIMARY_KIND, CATEGORY_LABEL } = require('../emergencies/priority');
const { ASSIGNMENT_TRANSITIONS, canTransition, TERMINAL, TransitionError, rank } = require('../emergencies/lifecycle');
const { scoreUnit, equipmentFactor } = require('./scoring');
const { haversine } = require('../geo');
const { newId } = require('../../utils/ids');
const { EMERGENCY_KINDS } = require('../simulation/simVehicle');
const log = require('../../utils/logger');

const ORDER = ['ASSIGNED', 'DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE', 'RESOLVED'];

class DispatchService {
  constructor({ city, router, edgeState, registry, sim, bus, config, models, metrics, hazards, emergencies }) {
    Object.assign(this, { city, router, edgeState, registry, sim, bus, models, metrics, hazards, emergencies });
    this.cfg = config.dispatch; this.assignments = new Map(); this.timer = null; this.lastReroute = new Map(); this.corridorSent = new Map(); this.routeSig = new Map();
    emergencies.dispatch = this;
    bus.on('unit:phase', (e) => this.onUnitPhase(e).catch((err) => log.warn('unit phase', err.message)));
  }
  start() { this.timer = setInterval(() => this.monitor().catch((e) => log.warn('dispatch monitor', e.message)), 1000); this.timer.unref(); }
  stop() { clearInterval(this.timer); }
  activeAssignments() { return [...this.assignments.values()].filter((a) => !TERMINAL.has(a.status)); }
  forEmergency(id) { return [...this.assignments.values()].filter((a) => a.emergencyId === id); }
  reset() { this.assignments.clear(); this.lastReroute.clear(); this.corridorSent.clear(); this.routeSig.clear(); }

  /* ------------------------------ recommendation ------------------------------ */
  /**
   * Score every eligible unit. Returns ranked candidates with explainable components and routes.
   * @param {object} em emergency
   */
  recommend(em) {
    const suitMap = SUITABILITY[em.category] || {}; const prio = em.priority; const cands = []; const unavailable = [];
    const assignedBusy = new Set(this.activeAssignments().map((a) => a.vehicleId));
    for (const st of this.registry.all()) {
      if (!EMERGENCY_KINDS.has(st.kind)) continue;
      const suit0 = suitMap[st.kind]; if (!suit0) continue;
      const simV = this.sim.vehicles.get(st.vehicleId); if (!simV) continue;
      if (st.status === 'OFFLINE' || st.status === 'FAULT') { unavailable.push({ vehicleId: st.vehicleId, kind: st.kind, reason: `unit ${st.status.toLowerCase()}` }); continue; }
      if (simV.mission || assignedBusy.has(st.vehicleId)) { unavailable.push({ vehicleId: st.vehicleId, kind: st.kind, reason: `busy (${simV.mission?.phase || 'assigned'})` }); continue; }
      if (!['AVAILABLE', 'RETURNING'].includes(st.status)) { unavailable.push({ vehicleId: st.vehicleId, kind: st.kind, reason: `status ${st.status}` }); continue; }
      if (st.fuel < this.cfg.minFuelPct) { unavailable.push({ vehicleId: st.vehicleId, kind: st.kind, reason: `fuel ${st.fuel.toFixed(0)}% below ${this.cfg.minFuelPct}%` }); continue; }
      const start = this.sim.unitStart(st.vehicleId); if (!start) continue;
      const cmp = this.router.compare(start.node, em.nodeId, { sf: this.cfg.emergencySpeedFactor, corridor: true, startOffsetS: start.offsetS });
      if (!cmp.chosen) { unavailable.push({ vehicleId: st.vehicleId, kind: st.kind, reason: 'no route to incident' }); continue; }
      const chosen = cmp.chosen; const shortest = cmp.alternatives.find((a) => a.profiles.includes('shortest')) || chosen;
      const suitability = suit0 * equipmentFactor(st.kind, simV.meta.equipment, em);
      const sc = scoreUnit({ etaS: chosen.etaS, suitability, riskPenaltyS: chosen.riskPenaltyS, status: st.status, fuel: st.fuel }, prio, this.cfg);
      cands.push({
        vehicleId: st.vehicleId, kind: st.kind, equipment: simV.meta.equipment, depotId: simV.meta.depotId, status: st.status, fuel: +st.fuel.toFixed(0),
        lat: +st.lat.toFixed(6), lon: +st.lon.toFixed(6), straightM: Math.round(haversine(st.lat, st.lon, em.lat, em.lon)),
        etaS: chosen.etaS, routeDistanceM: chosen.distanceM, riskPenaltyS: chosen.riskPenaltyS, hazardIds: chosen.hazardIds,
        shortestEtaS: shortest.etaS, shortestHazards: shortest.hazardIds.length, shortestDistanceM: shortest.distanceM, routeDiffers: shortest !== chosen,
        score: sc.total, components: sc.components, suitability: +suitability.toFixed(2),
        route: { nodes: chosen.nodes, breakdown: chosen.breakdown, segments: chosen.segments.map((s) => ({ e: s.edgeId, n: s.name, t: s.timeS, h: s.hazardIds.length, c: s.congestion })) },
        alternatives: cmp.alternatives.map((a) => ({ profile: a.profile, profiles: a.profiles, label: a.label, nodes: a.nodes, distanceM: a.distanceM, etaS: a.etaS, riskPenaltyS: a.riskPenaltyS, cost: a.cost, hazards: a.hazardIds.length, breakdown: a.breakdown, chosen: !!a.chosen })),
        routeExplain: this.router.explainChoice(cmp),
      });
    }
    cands.sort((a, b) => b.score - a.score);
    cands.forEach((c, i) => { c.rank = i + 1; c.recommended = i === 0; });
    // "nearest" = the primary-type unit with the smallest straight-line distance
    const primaryKind = PRIMARY_KIND[em.category];
    const nearest = [...cands].filter((c) => c.kind === primaryKind).sort((a, b) => a.straightM - b.straightM)[0] || [...cands].sort((a, b) => a.straightM - b.straightM)[0];
    if (nearest) nearest.nearest = true;
    const reason = this._reasons(cands, nearest, em);
    return { emergencyId: em.emergencyId, priority: prio, category: em.category, categoryLabel: CATEGORY_LABEL[em.category], primaryKind, secondaryKinds: secondaryRequirements(em), weights: this.cfg.weights[prio], etaTauS: this.cfg.etaTauS[prio], candidates: cands, unavailable, recommendedId: cands[0]?.vehicleId || null, nearestId: nearest?.vehicleId || null, reason, generatedAt: Date.now() };
  }

  _reasons(cands, nearest, em) {
    if (!cands.length) return ['No eligible response unit is currently available.'];
    const top = cands[0]; const lines = [];
    if (nearest && nearest.vehicleId !== top.vehicleId) {
      const hz = nearest.hazardIds.length ? ` and its best route still passes ${nearest.hazardIds.length} known hazard(s)` : '';
      lines.push(`${top.vehicleId} is recommended over ${nearest.vehicleId}, the geographically nearest ${nearest.kind.toLowerCase().replace('_', ' ')} (${nearest.straightM} m vs ${top.straightM} m straight-line): ${nearest.vehicleId}'s hazard-aware ETA is ${Math.round(nearest.etaS)} s${hz}, while ${top.vehicleId} arrives in ${Math.round(top.etaS)} s.`);
      if (nearest.shortestHazards > 0) lines.push(`${nearest.vehicleId}'s shortest-distance route (${nearest.shortestDistanceM} m) crosses ${nearest.shortestHazards} corroborated hazard(s) and would take ${Math.round(nearest.shortestEtaS)} s under live conditions.`);
      lines.push(`Score ${top.score} vs ${nearest.score}: ETA ${top.components.eta} vs ${nearest.components.eta}, route safety ${top.components.risk} vs ${nearest.components.risk}.`);
    } else {
      lines.push(`${top.vehicleId} is both the nearest suitable unit and the best overall (score ${top.score}, ETA ${Math.round(top.etaS)} s${top.hazardIds.length ? '' : ', no hazards on route'}).`);
    }
    if (cands[1]) lines.push(`Runner-up ${cands[1].vehicleId}: score ${cands[1].score}, ETA ${Math.round(cands[1].etaS)} s (+${Math.round(cands[1].etaS - top.etaS)} s).`);
    if (top.routeDiffers) lines.push(...top.routeExplain);
    return lines;
  }

  /* --------------------------------- assignment --------------------------------- */
  async assign({ emergencyId, vehicleId, overrideReason = null, role = 'PRIMARY' }, user) {
    const em = await this.emergencies.get(emergencyId);
    if (!em) throw Object.assign(new Error('emergency not found'), { status: 404 });
    if (['REPORTED', 'RESOLVED', 'CANCELLED'].includes(em.status)) throw new TransitionError(`cannot assign units to an emergency in status ${em.status}`);
    if (this.forEmergency(emergencyId).filter((a) => !TERMINAL.has(a.status)).length >= 4) throw new TransitionError('maximum of 4 units per emergency');
    if (this.forEmergency(emergencyId).some((a) => a.vehicleId === vehicleId && !TERMINAL.has(a.status))) throw new TransitionError('unit already assigned to this emergency');
    const rec = this.recommend(em);
    const cand = rec.candidates.find((c) => c.vehicleId === vehicleId);
    if (!cand) { const u = rec.unavailable.find((x) => x.vehicleId === vehicleId); throw new TransitionError(`unit ${vehicleId} is not eligible${u ? `: ${u.reason}` : ''}`); }
    const now = Date.now(); const email = user?.email || 'system';
    const a = {
      assignmentId: newId('AS'), emergencyId, vehicleId, role, status: 'ASSIGNED', recommended: rec.recommendedId === vehicleId, overrideReason, assignedBy: email,
      score: { total: cand.score, components: cand.components, weights: rec.weights, rank: cand.rank }, etaAtDispatchS: cand.etaS, etaS: cand.etaS,
      route: { nodes: cand.route.nodes, distanceM: cand.routeDistanceM, breakdown: cand.route.breakdown, hazardIds: cand.hazardIds, explain: cand.routeExplain, alternatives: cand.alternatives },
      rerouteCount: 0, deviations: 0, transitions: [{ from: null, to: 'ASSIGNED', at: now, by: email, note: cand.recommended ? 'accepted recommendation' : `override${overrideReason ? `: ${overrideReason}` : ''} (rank ${cand.rank})` }],
      timings: { assignedAt: now }, rev: 1, createdAt: now, plannedEdges: new Set(),
    };
    for (let i = 0; i < cand.route.nodes.length - 1; i++) { const e = this.city.edgeOf(cand.route.nodes[i], cand.route.nodes[i + 1]); if (e) a.plannedEdges.add(e.id); }
    this.assignments.set(a.assignmentId, a);
    em.assignedUnits = [...new Set([...em.assignedUnits, vehicleId])];
    await this.emergencies.advanceTo(em, 'ASSIGNED', email, `${vehicleId} assigned${cand.recommended ? ' (recommended)' : ' (override)'}`);
    // dispatch command → unit (simulator)
    this.sim.dispatchUnit(vehicleId, { path: cand.route.nodes, destNode: em.nodeId, emergencyId, assignmentId: a.assignmentId });
    await this._setStatus(a, 'DISPATCHED', email, 'dispatch command sent to unit');
    await this.emergencies.advanceTo(em, 'DISPATCHED', email, `${vehicleId} dispatched`);
    this._snapshot(a, 'INITIAL', cand);
    this.bus.emit('emergency:assigned', { emergencyId, assignmentId: a.assignmentId, vehicleId, recommended: a.recommended, etaS: a.etaS, score: a.score.total });
    this.bus.emit('route:updated', this.routePayload(a, { full: true, reason: 'initial dispatch' }));
    this.bus.emit('timeline', { kind: 'DISPATCHED', severity: 'high', text: `${vehicleId} dispatched to ${em.edgeName} — ETA ${Math.round(a.etaS)} s (score ${a.score.total}${a.recommended ? ', recommended' : ', dispatcher override'})`, emergencyId, vehicleId, at: now });
    return a;
  }

  /* --------------------------- status & lifecycle --------------------------- */
  async _setStatus(a, to, by, note) {
    if (a.status === to) return a;
    if (!canTransition(ASSIGNMENT_TRANSITIONS, a.status, to)) throw new TransitionError(`illegal assignment transition ${a.status} → ${to}`);
    const now = Date.now(); const from = a.status; a.status = to; a.rev++;
    a.transitions.push({ from, to, at: now, by, note });
    const key = { DISPATCHED: 'dispatchedAt', ACKNOWLEDGED: 'ackAt', EN_ROUTE: 'enRouteAt', ON_SCENE: 'onSceneAt', RESOLVED: 'resolvedAt', CANCELLED: 'cancelledAt' }[to];
    if (key) a.timings[key] = now;
    await this.persistAssignment(a);
    this.bus.emit('dispatch:updated', this.summary(a));
    return a;
  }

  /** Dispatcher / responder initiated status change (validated + role scoped by the route layer). */
  async updateStatus(assignmentId, to, user, note = null) {
    const a = this.assignments.get(assignmentId) || await this._load(assignmentId);
    if (!a) throw Object.assign(new Error('assignment not found'), { status: 404 });
    const by = user?.email || 'system';
    if (to === 'ON_SCENE') { const info = this.sim.missionInfo(a.vehicleId); if (!info || info.remainingDistanceM > 150) throw new TransitionError('unit has not reached the scene yet'); }
    if (to === 'CANCELLED') { await this._setStatus(a, 'CANCELLED', by, note || 'assignment cancelled'); this.sim.setMissionPhase(a.vehicleId, 'RESOLVED', false); await this._syncEmergency(a, by); return a; }
    await this._setStatus(a, to, by, note);
    this.sim.setMissionPhase(a.vehicleId, to, false);
    await this._syncEmergency(a, by);
    return a;
  }

  /** The simulated crew (or arrival detection) advanced the unit. */
  async onUnitPhase({ assignmentId, phase }) {
    const a = this.assignments.get(assignmentId); if (!a || TERMINAL.has(a.status)) return;
    if (rank(phase) <= rank(a.status) && !(phase === 'RESOLVED')) return;
    // walk intermediate steps if needed (e.g. DISPATCHED → EN_ROUTE)
    const path = ORDER.slice(ORDER.indexOf(a.status) + 1, ORDER.indexOf(phase) + 1);
    for (const st of path) await this._setStatus(a, st, 'crew', st === phase ? `unit reported ${st}` : 'auto');
    await this._syncEmergency(a, 'crew');
  }
  async _syncEmergency(a, by) {
    const em = await this.emergencies.get(a.emergencyId); if (!em || TERMINAL.has(em.status)) return;
    const all = this.forEmergency(a.emergencyId).filter((x) => x.status !== 'CANCELLED');
    if (!all.length) { if (em.status !== 'TRIAGED' && em.status !== 'REPORTED') await this.emergencies.transition(em, 'TRIAGED', by, 'all units cancelled'); return; }
    const open = all.filter((x) => x.status !== 'RESOLVED');
    const target = open.length ? open.reduce((m, x) => (ORDER.indexOf(x.status) > ORDER.indexOf(m) ? x.status : m), 'ASSIGNED') : 'RESOLVED';
    await this.emergencies.advanceTo(em, target, by, `unit status ${target}`);
    if (target === 'RESOLVED') this.bus.emit('timeline', { kind: 'RESOLVED', severity: 'info', text: `Emergency ${em.emergencyId.slice(-6)} resolved — response time ${Math.round(((em.timings.resolvedAt || Date.now()) - em.timings.reportedAt) / 1000)} s`, emergencyId: em.emergencyId, at: Date.now() });
  }
  async cancelAllFor(em, by) {
    for (const a of this.forEmergency(em.emergencyId)) if (!TERMINAL.has(a.status)) { await this._setStatus(a, 'CANCELLED', by, 'emergency cancelled'); this.sim.setMissionPhase(a.vehicleId, 'RESOLVED', false); }
  }

  /* ------------------------------- monitoring ------------------------------- */
  async monitor() {
    const now = Date.now();
    for (const a of this.activeAssignments()) {
      const info = this.sim.missionInfo(a.vehicleId); if (!info) continue;
      const em = this.emergencies.map.get(a.emergencyId); if (!em) continue;
      if (a.status === 'EN_ROUTE') {
        const offsetS = info.edgeId ? (this.city.edge(info.edgeId).lenM - 0) * 0 : 0;
        const ev = this.router.evaluate(info.remainingNodes, { sf: this.cfg.emergencySpeedFactor, corridor: true });
        const eta = ev ? ev.etaS : a.etaS;
        a.etaS = a.etaS == null ? eta : a.etaS + 0.5 * (eta - a.etaS); // smoothed
        a.remainingM = Math.round(info.remainingDistanceM); a.pos = [info.lat, info.lon]; a.signalsCleared = info.signals;
        if (info.edgeId && !a.plannedEdges.has(info.edgeId)) { a.deviations++; a.plannedEdges.add(info.edgeId); }
        this.bus.emit('route:updated', this.routePayload(a, {}));
        if (now - (this.lastReroute.get(a.assignmentId) || 0) > this.cfg.rerouteCheckMs) { this.lastReroute.set(a.assignmentId, now); await this._maybeReroute(a, em, info, ev); }
        this._corridor(a, info, now);
      } else {
        a.pos = [info.lat, info.lon];
      }
    }
  }

  async _maybeReroute(a, em, info, curEval) {
    const nodes = info.remainingNodes; if (nodes.length < 2 || !curEval) return;
    const start = nodes[0]; const cmp = this.router.compare(start, em.nodeId, { sf: this.cfg.emergencySpeedFactor, corridor: true });
    const best = cmp.chosen; if (!best || best.nodes.join('>') === nodes.join('>')) return;
    const curCost = curEval.etaS + curEval.riskPenaltyS; const newCost = best.etaS + best.riskPenaltyS;
    if (newCost >= curCost * (1 - this.cfg.rerouteImprovement)) return;
    this.sim.setMissionPath(a.vehicleId, best.nodes);
    a.rerouteCount++; a.rev++;
    a.plannedEdges = new Set(); for (let i = 0; i < best.nodes.length - 1; i++) { const e = this.city.edgeOf(best.nodes[i], best.nodes[i + 1]); if (e) a.plannedEdges.add(e.id); }
    const why = curEval.hazardIds.length ? `${curEval.hazardIds.length} hazard(s) on the remaining route` : curEval.breakdown.congestionDelayS > 5 ? `congestion (+${Math.round(curEval.breakdown.congestionDelayS)} s) on the remaining route` : 'live conditions changed';
    const reason = `Re-routed because of ${why}: cost ${Math.round(curCost)} s → ${Math.round(newCost)} s (${Math.round((1 - newCost / curCost) * 100)}% better)`;
    a.route = { ...a.route, nodes: best.nodes, distanceM: best.distanceM, breakdown: best.breakdown, hazardIds: best.hazardIds, explain: [reason], alternatives: cmp.alternatives.map((x) => ({ profile: x.profile, label: x.label, nodes: x.nodes, distanceM: x.distanceM, etaS: x.etaS, riskPenaltyS: x.riskPenaltyS, cost: x.cost, hazards: x.hazardIds.length, chosen: !!x.chosen })) };
    this._snapshot(a, 'REROUTE', { route: { nodes: best.nodes }, alternatives: cmp.alternatives, etaS: best.etaS });
    this.bus.emit('route:updated', this.routePayload(a, { full: true, reason }));
    this.bus.emit('timeline', { kind: 'REROUTE', severity: 'high', text: `${a.vehicleId} re-routed: ${reason}`, emergencyId: a.emergencyId, vehicleId: a.vehicleId, at: Date.now() });
    await this.persistAssignment(a);
  }

  /** Emergency corridor: tell vehicles on the next ~1.2 km of the route to give way (simulation only). */
  _corridor(a, info, now) {
    const edges = []; let dist = 0;
    for (const eid of info.remainingEdges) { edges.push(eid); dist += this.city.edge(eid).lenM; if (dist >= this.cfg.corridorLookaheadM) break; }
    const set = new Set(edges); let notified = 0; const unit = this.registry.get(a.vehicleId);
    for (const v of this.registry.all()) {
      if (v.vehicleId === a.vehicleId || EMERGENCY_KINDS.has(v.kind) || !v.edgeId || !set.has(v.edgeId)) continue;
      const key = `${a.assignmentId}|${v.vehicleId}`; const last = this.corridorSent.get(key) || 0;
      if (now - last < 25000) continue; this.corridorSent.set(key, now); notified++;
      this.sim.yieldVehicle(v.vehicleId, now + 9000);
      const w = { id: newId('W'), kind: 'CORRIDOR', vehicleId: v.vehicleId, emergencyId: a.emergencyId, unitId: a.vehicleId, title: 'Emergency vehicle approaching', severity: 'high', resolved: false,
        advice: `${a.vehicleId} (${(unit?.kind || '').toLowerCase().replace('_', ' ')}) is approaching along your road — slow down, move to the side and give way. (Simulation)`, distanceM: unit ? Math.round(haversine(v.lat, v.lon, unit.lat, unit.lon)) : null, etaS: Math.round(a.etaS || 0), at: now };
      this.bus.emit('warning:issued', w); this.metrics.inc('warningsIssued');
    }
    const junctions = []; const nodes = info.remainingNodes.slice(0, 8);
    for (const n of nodes) if (this.city.node(n)?.signal) junctions.push(n);
    if (notified || a.corridorEdges?.join() !== edges.join()) {
      a.corridorEdges = edges; a.corridorNotified = (a.corridorNotified || 0) + notified;
      this.bus.emit('corridor:update', { assignmentId: a.assignmentId, emergencyId: a.emergencyId, vehicleId: a.vehicleId, edges, notifiedTotal: a.corridorNotified, junctions, note: 'Simulated corridor advisory — no real signal control' });
    }
  }

  /* ------------------------------- serialisation ------------------------------- */
  routePayload(a, { full = false, reason = null } = {}) {
    const p = { a: a.assignmentId, e: a.emergencyId, v: a.vehicleId, st: a.status, eta: Math.round(a.etaS || 0), rem: a.remainingM ?? null, pos: a.pos || null, rr: a.rerouteCount, dev: a.deviations, sc: a.signalsCleared || 0, rev: a.rev };
    if (full) { p.nodes = a.route.nodes; p.reason = reason; p.dist = a.route.distanceM; }
    return p;
  }
  summary(a) {
    return { id: a.assignmentId, emergencyId: a.emergencyId, vehicleId: a.vehicleId, role: a.role, status: a.status, recommended: a.recommended, override: !a.recommended, overrideReason: a.overrideReason, assignedBy: a.assignedBy, etaS: Math.round(a.etaS || 0), etaAtDispatchS: Math.round(a.etaAtDispatchS || 0), score: a.score, rerouteCount: a.rerouteCount, deviations: a.deviations, rev: a.rev, createdAt: a.createdAt, timings: a.timings, routeNodes: a.route?.nodes, distanceM: a.route?.distanceM, remainingM: a.remainingM ?? null, signalsCleared: a.signalsCleared || 0, corridorNotified: a.corridorNotified || 0 };
  }
  toDoc(a) { return { assignmentId: a.assignmentId, emergencyId: a.emergencyId, vehicleId: a.vehicleId, role: a.role, status: a.status, recommended: a.recommended, overrideReason: a.overrideReason, assignedBy: a.assignedBy, score: a.score, etaAtDispatchS: a.etaAtDispatchS, etaS: a.etaS, route: { nodes: a.route.nodes, distanceM: a.route.distanceM, breakdown: a.route.breakdown, hazardIds: a.route.hazardIds, explain: a.route.explain }, rerouteCount: a.rerouteCount, deviations: a.deviations, transitions: a.transitions, timings: a.timings, rev: a.rev, createdAt: new Date(a.createdAt), updatedAt: new Date() }; }
  async persistAssignment(a) { try { await this.models.DispatchAssignment.collection.replaceOne({ assignmentId: a.assignmentId }, this.toDoc(a), { upsert: true }); } catch (e) { log.error('assignment persist failed', e.message); } }
  async _load(id) { const d = await this.models.DispatchAssignment.findOne({ assignmentId: id }).lean(); return d ? { ...d, plannedEdges: new Set(), createdAt: d.createdAt?.getTime?.() } : null; }
  _snapshot(a, reason, cand) {
    this.models.RouteSnapshot.collection.insertOne({ emergencyId: a.emergencyId, vehicleId: a.vehicleId, assignmentId: a.assignmentId, reason, chosenProfile: 'aware', chosen: { nodes: cand.route?.nodes, etaS: cand.etaS }, alternatives: (cand.alternatives || []).map((x) => ({ profile: x.profile, distanceM: x.distanceM, etaS: x.etaS, riskPenaltyS: x.riskPenaltyS, hazards: x.hazards ?? x.hazardIds?.length })), at: new Date() }).catch(() => {});
  }
}
module.exports = { DispatchService };
