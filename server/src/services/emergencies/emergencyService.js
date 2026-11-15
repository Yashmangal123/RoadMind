'use strict';
const { classifyPriority, CATEGORIES, CATEGORY_LABEL } = require('./priority');
const { EMERGENCY_TRANSITIONS, canTransition, TERMINAL, TransitionError, pathBetween } = require('./lifecycle');
const { newId } = require('../../utils/ids');
const log = require('../../utils/logger');

/** RescueGrid emergency records: creation, triage, status transitions, persistence, audit trail. */
class EmergencyService {
  constructor({ city, models, bus, config, metrics }) {
    this.city = city; this.models = models; this.bus = bus; this.cfg = config.dispatch; this.metrics = metrics;
    this.map = new Map(); this.dispatch = null; // set later (circular dependency)
  }
  active() { return [...this.map.values()].filter((e) => !TERMINAL.has(e.status)); }

  async create(input, user = null) {
    if (!CATEGORIES.includes(input.category)) throw Object.assign(new Error(`category must be one of ${CATEGORIES.join(', ')}`), { status: 400 });
    const severity = Math.round(input.severity); if (!(severity >= 1 && severity <= 5)) throw Object.assign(new Error('severity must be 1..5'), { status: 400 });
    const casualties = Math.max(0, Math.min(50, Math.round(input.casualties || 0)));
    let { lat, lon } = input;
    if (input.nodeId && this.city.node(input.nodeId)) { const n = this.city.node(input.nodeId); lat = n.lat; lon = n.lon; }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw Object.assign(new Error('lat/lon required'), { status: 400 });
    const snap = this.city.snap(lat, lon);
    if (snap.dist > 400) throw Object.assign(new Error('location is more than 400 m from any road in the simulated city'), { status: 400 });
    const pr = classifyPriority({ category: input.category, severity, casualties }, this.cfg);
    const now = Date.now();
    const em = {
      emergencyId: newId('EM'), category: input.category, severity, casualties, priority: pr.priority, priorityScore: pr.score, priorityReason: pr.reason,
      description: (input.description || CATEGORY_LABEL[input.category]).slice(0, 300),
      lat: snap.lat, lon: snap.lon, nodeId: input.nodeId || snap.nearNode, edgeId: snap.edge.id, edgeName: snap.edge.name, zone: this.city.zoneOf(snap.lat, snap.lon),
      source: input.source || 'DISPATCHER', reportedBy: user?.email || input.reportedBy || 'system', status: 'REPORTED', assignedUnits: [],
      hazardId: input.hazardId || null, recommended: null, transitions: [{ from: null, to: 'REPORTED', at: now, by: user?.email || 'system', note: 'emergency reported' }],
      timings: { reportedAt: now }, rev: 1, createdAt: now,
    };
    this.map.set(em.emergencyId, em);
    await this.persist(em, true);
    this.bus.emit('emergency:created', this.summary(em));
    this.bus.emit('timeline', { kind: 'EMERGENCY_CREATED', severity: em.priority === 'P1' ? 'critical' : em.priority === 'P2' ? 'high' : 'moderate', text: `${em.priority} ${CATEGORY_LABEL[em.category]} reported on ${em.edgeName} (severity ${severity}${casualties ? `, ${casualties} casualties` : ''}) via ${em.source}`, emergencyId: em.emergencyId, at: now });
    await this.triage(em);
    return em;
  }

  /** TRIAGED: priority assigned and the best response units computed & remembered. */
  async triage(em) {
    if (em.status !== 'REPORTED') return em;
    let rec = null;
    try { rec = this.dispatch ? this.dispatch.recommend(em) : null; } catch (e) { log.warn('triage recommend failed', e.message); }
    if (rec && rec.candidates.length) {
      const top = rec.candidates[0]; em.recommended = { vehicleId: top.vehicleId, score: top.score, etaS: top.etaS, reason: rec.reason[0] || '' };
    }
    await this.transition(em, 'TRIAGED', 'system', rec?.candidates.length ? `priority ${em.priority}; ${rec.candidates.length} candidate unit(s) scored` : `priority ${em.priority}; no eligible unit available`);
    return em;
  }

  /** Validated, persisted, auditable status transition. */
  async transition(em, to, by = 'system', note = null) {
    if (typeof em === 'string') em = await this.get(em);
    if (!em) throw Object.assign(new Error('emergency not found'), { status: 404 });
    if (em.status === to) return em;
    if (!canTransition(EMERGENCY_TRANSITIONS, em.status, to)) throw new TransitionError(`illegal transition ${em.status} → ${to}`);
    const now = Date.now(); const from = em.status;
    em.status = to; em.rev++;
    em.transitions.push({ from, to, at: now, by, note });
    const keyMap = { TRIAGED: 'triagedAt', ASSIGNED: 'assignedAt', DISPATCHED: 'dispatchedAt', ACKNOWLEDGED: 'ackAt', EN_ROUTE: 'enRouteAt', ON_SCENE: 'onSceneAt', RESOLVED: 'resolvedAt', CANCELLED: 'cancelledAt' };
    if (keyMap[to] && !em.timings[keyMap[to]]) em.timings[keyMap[to]] = now;
    await this.persist(em);
    this.bus.emit('emergency:updated', this.summary(em));
    if (['DISPATCHED', 'ON_SCENE', 'RESOLVED', 'CANCELLED', 'EN_ROUTE'].includes(to)) this.bus.emit('timeline', { kind: `EMERGENCY_${to}`, severity: to === 'RESOLVED' ? 'info' : 'moderate', text: `Emergency ${em.emergencyId.slice(-6)} (${CATEGORY_LABEL[em.category]}) → ${to}${note ? ` — ${note}` : ''}`, emergencyId: em.emergencyId, at: now });
    return em;
  }

  /** Walk intermediate states so the audit trail never skips a step. */
  async advanceTo(em, target, by, note) {
    for (const st of pathBetween(em.status, target)) await this.transition(em, st, by, st === target ? note : 'auto-advance');
  }

  async cancel(id, by, note = 'cancelled by dispatcher') {
    const em = await this.get(id); if (!em) throw Object.assign(new Error('emergency not found'), { status: 404 });
    if (this.dispatch) await this.dispatch.cancelAllFor(em, by);
    return this.transition(em, 'CANCELLED', by, note);
  }

  async get(id) {
    if (this.map.has(id)) return this.map.get(id);
    const d = await this.models.Emergency.findOne({ emergencyId: id }).lean();
    return d ? { ...d, createdAt: d.createdAt?.getTime?.() ?? d.createdAt } : null;
  }

  summary(em) {
    return {
      id: em.emergencyId, category: em.category, severity: em.severity, casualties: em.casualties, priority: em.priority, status: em.status, lat: +em.lat.toFixed(6), lon: +em.lon.toFixed(6),
      edgeId: em.edgeId, edgeName: em.edgeName, nodeId: em.nodeId, description: em.description, createdAt: em.createdAt, units: em.assignedUnits, rev: em.rev, recommended: em.recommended, source: em.source, hazardId: em.hazardId,
    };
  }
  toDoc(em) {
    return { emergencyId: em.emergencyId, category: em.category, severity: em.severity, casualties: em.casualties, priority: em.priority, priorityScore: em.priorityScore, priorityReason: em.priorityReason, description: em.description, lat: em.lat, lon: em.lon, location: { type: 'Point', coordinates: [em.lon, em.lat] }, nodeId: em.nodeId, edgeId: em.edgeId, zone: em.zone, source: em.source, reportedBy: em.reportedBy, status: em.status, assignedUnits: em.assignedUnits, recommended: em.recommended, hazardId: em.hazardId, transitions: em.transitions, timings: em.timings, rev: em.rev, createdAt: new Date(em.createdAt), updatedAt: new Date() };
  }
  async persist(em, insert = false) {
    try { await this.models.Emergency.collection.replaceOne({ emergencyId: em.emergencyId }, this.toDoc(em), { upsert: true }); } catch (e) { log.error('emergency persist failed', e.message); }
  }
  reset() { this.map.clear(); }
}
module.exports = { EmergencyService };
