'use strict';
/** Hazards, emergencies, dispatch routes. */
const express = require('express');
const { Hazard, RoadObservation } = require('../models');
const { authenticate, requireRole, httpError, STAFF } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
const { CATEGORIES } = require('../services/emergencies/priority');
const { EMERGENCY_STATUSES } = require('../services/emergencies/lifecycle');

module.exports = (ctx) => {
  const { hazards, emergencies, dispatch, sim, risk } = ctx; const r = express.Router();

  /* ======================= hazards ======================= */
  const hz = express.Router(); hz.use(authenticate);
  hz.get('/analytics', async (req, res) => res.json(await ctx.analytics.hazards(req.query)));
  hz.get('/', validate(z.object({ state: z.string().optional(), type: z.string().optional(), active: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(500).default(100), skip: z.coerce.number().int().min(0).default(0) }), 'query'), async (req, res) => {
    const { state, type, active, limit, skip } = req.query;
    if (active === 'true') {
      let list = hazards.open(); if (type) list = list.filter((h) => h.type === type); if (state) list = list.filter((h) => h.state === state);
      return res.json({ total: list.length, hazards: list.map((h) => hazards.summary(h)), emerging: risk.emerging() });
    }
    const f = {}; if (state) f.state = state; if (type) f.type = type;
    const [docs, total] = await Promise.all([Hazard.find(f).sort({ firstSeenAt: -1 }).skip(skip).limit(limit).lean(), Hazard.countDocuments(f)]);
    res.json({ total, skip, limit, hazards: docs.map((d) => ({ id: d.hazardId, type: d.type, state: d.state, lat: d.lat, lon: d.lon, edgeId: d.edgeId, edgeName: d.edgeName, zone: d.zone, severity: d.severity, confidence: d.confidence, peakConfidence: d.peakConfidence, vehicles: d.vehicleCount, firstSeenAt: +d.firstSeenAt, corroboratedAt: d.corroboratedAt ? +d.corroboratedAt : null, resolvedAt: d.resolvedAt ? +d.resolvedAt : null, rev: d.rev })) });
  });
  hz.get('/:id', async (req, res) => {
    const live = hazards.get(req.params.id);
    if (live) return res.json({ hazard: { ...hazards.summary(live), evidence: [...live.byVehicle.values()].map((e) => ({ vehicleId: e.vehicleId, ts: e.ts, severity: +e.severity.toFixed(2), trust: +e.trust.toFixed(2), kind: e.kind, distM: Math.round(e.dist || 0) })), confidenceHistory: live.confidenceHistory, clearPasses: live.clearPasses, observationCount: live.observationCount, acknowledgedBy: live.acknowledgedBy, resolvedBy: live.resolvedBy, resolution: live.resolution }, explanation: hazards.explain(live), live: true });
    const d = await Hazard.findOne({ hazardId: req.params.id }).lean(); if (!d) throw httpError(404, 'Hazard not found');
    const obs = await RoadObservation.find({ hazardId: d.hazardId }).sort({ ts: 1 }).limit(100).lean();
    res.json({ hazard: { id: d.hazardId, type: d.type, state: d.state, lat: d.lat, lon: d.lon, edgeName: d.edgeName, severity: d.severity, confidence: d.confidence, peakConfidence: d.peakConfidence, vehicles: d.vehicleCount, firstSeenAt: +d.firstSeenAt, corroboratedAt: d.corroboratedAt ? +d.corroboratedAt : null, resolvedAt: d.resolvedAt ? +d.resolvedAt : null, evidence: d.evidence, confidenceHistory: d.confidenceHistory, resolution: d.resolution }, observations: obs.map((o) => ({ id: o.obsId, kind: o.kind, vehicleId: o.vehicleId, ts: +o.ts, severity: o.severity })), explanation: { summary: `Historical record: ${d.state} (peak confidence ${(d.peakConfidence * 100).toFixed(0)}% from ${d.vehicleCount} vehicle(s))`, steps: (d.transitions || []).map((t) => `${new Date(t.at).toISOString().slice(11, 19)} ${t.from} → ${t.to} (${t.by}${t.note ? ': ' + t.note : ''})`), factors: [], isPrediction: false }, live: false });
  });
  hz.post('/:id/acknowledge', requireRole('ADMIN', 'DISPATCHER'), (req, res) => { const h = hazards.acknowledge(req.params.id, req.user.email); if (!h) throw httpError(404, 'Hazard not found or no longer active'); res.json({ hazard: hazards.summary(h) }); });
  hz.post('/:id/resolve', requireRole('ADMIN', 'DISPATCHER'), validate(z.object({ note: z.string().max(200).optional() })), (req, res) => {
    const h = hazards.resolve(req.params.id, req.user.email, req.body.note || 'resolved by operator (repair crew dispatched — simulated)'); if (!h) throw httpError(404, 'Hazard not found');
    // simulated repair: remove ground-truth conditions on that road so the hazard doesn't instantly re-appear
    for (const c of sim.world.all().filter((c) => c.edgeId === h.edgeId)) sim.world.remove(c.id);
    res.json({ hazard: hazards.summary(h) });
  });
  r.use('/hazards', hz);

  /* ======================= emergencies ======================= */
  const em = express.Router(); em.use(authenticate);
  const scope = (user, e) => STAFF.includes(user.role) || (user.role === 'RESPONDER' && (e.assignedUnits || []).includes(user.vehicleId));
  em.get('/', requireRole('ADMIN', 'DISPATCHER', 'OBSERVER', 'RESPONDER'), validate(z.object({ status: z.string().optional(), active: z.enum(['true', 'false']).optional(), category: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(100), skip: z.coerce.number().int().min(0).default(0) }), 'query'), async (req, res) => {
    const { status, active, category, limit, skip } = req.query;
    if (active === 'true') { let l = emergencies.active(); if (category) l = l.filter((e) => e.category === category); l = l.filter((e) => scope(req.user, e)); return res.json({ total: l.length, emergencies: l.map((e) => emergencies.summary(e)) }); }
    const f = {}; if (status) f.status = status; if (category) f.category = category;
    const [docs, total] = await Promise.all([ctx.models.Emergency.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), ctx.models.Emergency.countDocuments(f)]);
    res.json({ total, skip, limit, emergencies: docs.filter((d) => scope(req.user, d)).map((d) => emergencies.summary({ ...d, createdAt: +d.createdAt })) });
  });
  em.post('/', requireRole('ADMIN', 'DISPATCHER'), validate(z.object({ category: z.enum(CATEGORIES), severity: z.coerce.number().int().min(1).max(5), casualties: z.coerce.number().int().min(0).max(50).optional(), description: z.string().trim().max(300).optional(), lat: z.coerce.number().min(-90).max(90).optional(), lon: z.coerce.number().min(-180).max(180).optional(), nodeId: z.string().max(20).optional(), source: z.enum(['DISPATCHER', 'SIMULATION_LAB', 'TEST_GENERATOR']).optional() }).refine((v) => v.nodeId || (v.lat != null && v.lon != null), { message: 'provide nodeId or lat+lon' })), async (req, res) => {
    const e = await emergencies.create({ ...req.body, source: req.body.source || 'DISPATCHER' }, req.user);
    res.status(201).json({ emergency: emergencies.summary(e) });
  });
  em.get('/:id', requireRole('ADMIN', 'DISPATCHER', 'OBSERVER', 'RESPONDER'), async (req, res) => {
    const e = await emergencies.get(req.params.id); if (!e || !scope(req.user, e)) throw httpError(404, 'Emergency not found');
    const live = emergencies.map.has(e.emergencyId);
    const assignments = dispatch.forEmergency(e.emergencyId).map((a) => dispatch.summary(a));
    let recommendation = null; if (live && !['RESOLVED', 'CANCELLED'].includes(e.status) && STAFF.includes(req.user.role)) recommendation = dispatch.recommend(e);
    res.json({ emergency: { ...emergencies.summary(e), priorityScore: e.priorityScore, priorityReason: e.priorityReason, transitions: e.transitions, timings: e.timings, reportedBy: e.reportedBy }, assignments, recommendation, live });
  });
  em.patch('/:id/status', requireRole('ADMIN', 'DISPATCHER'), validate(z.object({ status: z.enum(EMERGENCY_STATUSES), note: z.string().max(200).optional() })), async (req, res) => {
    const e = await emergencies.get(req.params.id); if (!e) throw httpError(404, 'Emergency not found');
    if (req.body.status === 'CANCELLED') await emergencies.cancel(e.emergencyId, req.user.email, req.body.note);
    else if (req.body.status === 'RESOLVED') {
      for (const a of dispatch.forEmergency(e.emergencyId)) { if (!['RESOLVED', 'CANCELLED'].includes(a.status)) { if (a.status === 'ON_SCENE') await dispatch.updateStatus(a.assignmentId, 'RESOLVED', req.user, req.body.note); else throw httpError(409, 'Units are still en route — wait for ON_SCENE or cancel the assignment'); } }
      if (!['RESOLVED'].includes(e.status)) await emergencies.advanceTo(e, 'RESOLVED', req.user.email, req.body.note);
    } else await emergencies.transition(e, req.body.status, req.user.email, req.body.note);
    res.json({ emergency: emergencies.summary(await emergencies.get(e.emergencyId)) });
  });
  r.use('/emergencies', em);

  /* ======================= dispatch ======================= */
  const dp = express.Router(); dp.use(authenticate);
  dp.get('/candidates', requireRole('ADMIN', 'DISPATCHER', 'OBSERVER'), validate(z.object({ emergencyId: z.string().max(64) }), 'query'), async (req, res) => {
    const e = await emergencies.get(req.query.emergencyId); if (!e) throw httpError(404, 'Emergency not found');
    res.json(dispatch.recommend(e));
  });
  dp.post('/assign', requireRole('ADMIN', 'DISPATCHER'), validate(z.object({ emergencyId: z.string().max(64), vehicleId: z.string().max(64), overrideReason: z.string().max(200).optional(), role: z.enum(['PRIMARY', 'SECONDARY']).optional() })), async (req, res) => {
    const a = await dispatch.assign(req.body, req.user); res.status(201).json({ assignment: dispatch.summary(a), alternatives: a.route.alternatives, routeExplain: a.route.explain });
  });
  dp.get('/assignments', validate(z.object({ emergencyId: z.string().optional(), active: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }), 'query'), async (req, res) => {
    const u = req.user;
    if (!['ADMIN', 'DISPATCHER', 'OBSERVER', 'RESPONDER'].includes(u.role)) throw httpError(403, 'Forbidden');
    const f = {}; if (req.query.emergencyId) f.emergencyId = req.query.emergencyId; if (u.role === 'RESPONDER') f.vehicleId = u.vehicleId;
    if (req.query.active === 'true') { let l = dispatch.activeAssignments(); if (f.emergencyId) l = l.filter((a) => a.emergencyId === f.emergencyId); if (f.vehicleId) l = l.filter((a) => a.vehicleId === f.vehicleId); return res.json({ total: l.length, assignments: l.map((a) => dispatch.summary(a)) }); }
    const docs = await ctx.models.DispatchAssignment.find(f).sort({ createdAt: -1 }).limit(req.query.limit).lean();
    res.json({ total: docs.length, assignments: docs.map((d) => ({ id: d.assignmentId, emergencyId: d.emergencyId, vehicleId: d.vehicleId, status: d.status, recommended: d.recommended, etaS: d.etaS, score: d.score, rerouteCount: d.rerouteCount, transitions: d.transitions, timings: d.timings })) });
  });
  dp.get('/units', requireRole('ADMIN', 'DISPATCHER', 'OBSERVER'), (req, res) => {
    const kinds = new Set(['AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY']);
    res.json({ units: [...ctx.registry.all()].filter((v) => kinds.has(v.kind)).map((v) => ({ ...ctx.broadcaster.vehicleDto(v), mission: sim.missionInfo(v.vehicleId) && { phase: sim.missionInfo(v.vehicleId).phase } })) });
  });
  const ROLE_ALLOWED = { RESPONDER: new Set(['ACKNOWLEDGED', 'EN_ROUTE', 'RESOLVED']) };
  dp.patch('/:id/status', requireRole('ADMIN', 'DISPATCHER', 'RESPONDER'), validate(z.object({ status: z.enum(['DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE', 'RESOLVED', 'CANCELLED']), note: z.string().max(200).optional() })), async (req, res) => {
    const a = dispatch.assignments.get(req.params.id); if (!a) throw httpError(404, 'Assignment not found');
    if (req.user.role === 'RESPONDER') { if (a.vehicleId !== req.user.vehicleId) throw httpError(403, 'Not your assignment'); if (!ROLE_ALLOWED.RESPONDER.has(req.body.status)) throw httpError(403, 'Responders may only acknowledge, start travel or mark resolved'); }
    await dispatch.updateStatus(a.assignmentId, req.body.status, req.user, req.body.note);
    res.json({ assignment: dispatch.summary(a) });
  });
  r.use('/dispatch', dp);
  return r;
};
