'use strict';
const express = require('express');
const { authenticate, requireRole, ingestAuth, httpError, STAFF } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');

/** Role-scoped visibility of a vehicle. */
function canSee(user, v) {
  if (STAFF.includes(user.role)) return true;
  if (user.role === 'FLEET_MANAGER') return user.fleetIds.includes(v.fleetId);
  if (user.role === 'RESPONDER') return user.vehicleId === v.vehicleId;
  return false;
}

module.exports = (ctx) => {
  const { registry, analytics, pipeline, metrics } = ctx; const broadcaster = { vehicleDto: (v) => ctx.broadcaster.vehicleDto(v) };
  const r = express.Router();
  const vehicles = express.Router(); vehicles.use(authenticate);

  vehicles.get('/', validate(z.object({ kind: z.string().optional(), fleetId: z.string().optional(), status: z.string().optional(), q: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(1000).default(300), skip: z.coerce.number().int().min(0).default(0) }), 'query'), (req, res) => {
    const { kind, fleetId, status, q, limit, skip } = req.query; const ql = q?.toLowerCase();
    let list = [...registry.all()].filter((v) => !v.synthetic && canSee(req.user, v));
    if (kind) list = list.filter((v) => v.kind === kind); if (fleetId) list = list.filter((v) => v.fleetId === fleetId); if (status) list = list.filter((v) => v.status === status);
    if (ql) list = list.filter((v) => v.vehicleId.toLowerCase().includes(ql) || v.fleetId.toLowerCase().includes(ql));
    list.sort((a, b) => a.vehicleId.localeCompare(b.vehicleId));
    res.json({ total: list.length, skip, limit, serverTime: Date.now(), vehicles: list.slice(skip, skip + limit).map((v) => broadcaster.vehicleDto(v)) });
  });
  vehicles.get('/:id', (req, res) => {
    const v = registry.get(req.params.id); if (!v || !canSee(req.user, v)) throw httpError(404, 'Vehicle not found');
    const dto = broadcaster.vehicleDto(v); const mission = ctx.sim.missionInfo(v.vehicleId);
    const assignments = ctx.dispatch.activeAssignments().filter((a) => a.vehicleId === v.vehicleId).map((a) => ctx.dispatch.summary(a));
    const sv = ctx.sim.vehicles.get(v.vehicleId);
    res.json({ vehicle: dto, mission, assignments, route: sv ? { nodes: sv.remainingNodes().slice(0, 40), destination: sv.route[sv.route.length - 1] } : null, thresholds: ctx.config.vehicleThresholds, serverTime: Date.now() });
  });
  vehicles.get('/:id/history', validate(z.object({ from: z.string().optional(), to: z.string().optional(), limit: z.coerce.number().int().min(1).max(5000).default(300), skip: z.coerce.number().int().min(0).default(0), order: z.enum(['asc', 'desc']).default('desc'), eventType: z.string().optional(), bucketMs: z.coerce.number().int().min(1000).optional() }), 'query'), async (req, res) => {
    const v = registry.get(req.params.id); if (!v || !canSee(req.user, v)) throw httpError(404, 'Vehicle not found');
    res.json(await analytics.telemetryHistory({ ...req.query, vehicleId: req.params.id }));
  });
  r.use('/vehicles', vehicles);

  /* ---------------- telemetry ---------------- */
  const tel = express.Router();
  const sendResult = (res, result) => {
    const total429 = result.rejected && result.accepted === 0 && (result.reasons.queue_full || result.reasons.rate_limited || result.reasons.critical_overflow);
    if (total429) { metrics.inc('http429'); res.set('Retry-After', String(Math.max(1, Math.ceil((result.retryAfterMs || 1000) / 1000)))); return res.status(429).json({ error: 'TooManyRequests', message: 'Ingestion overloaded — back off and retry', ...result }); }
    if (result.rejected && result.reasons.rate_limited) res.set('Retry-After', String(Math.max(1, Math.ceil((result.retryAfterMs || 1000) / 1000))));
    return res.status(202).json(result);
  };
  tel.post('/ingest', ingestAuth, (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw httpError(400, 'Body must be a single event object');
    const ev = req.source.sourceId ? { ...req.body, sourceId: req.source.sourceId } : req.body;
    sendResult(res, pipeline.submit([ev], { sourceId: req.source.sourceId || ev.sourceId }));
  });
  tel.post('/ingest/batch', ingestAuth, (req, res) => {
    const events = req.body?.events; if (!Array.isArray(events)) throw httpError(400, 'Body must be {"events":[...]}');
    if (events.length === 0) throw httpError(400, 'events must not be empty');
    if (events.length > ctx.config.ingest.maxBatchEvents) throw httpError(413, `Batch too large (max ${ctx.config.ingest.maxBatchEvents} events)`);
    const sid = req.source.sourceId;
    sendResult(res, pipeline.submit(sid ? events.map((e) => (e && typeof e === 'object' ? { ...e, sourceId: sid } : e)) : events, { sourceId: sid || (events[0] && events[0].sourceId) || 'admin' }));
  });
  tel.get('/history', authenticate, validate(z.object({ vehicleId: z.string().max(64).optional(), fleetId: z.string().max(64).optional(), eventType: z.string().max(32).optional(), zone: z.string().regex(/^Z-\d-\d$/).optional(), edgeId: z.string().max(64).optional(), from: z.string().optional(), to: z.string().optional(), limit: z.coerce.number().int().min(1).max(5000).default(300), skip: z.coerce.number().int().min(0).default(0), order: z.enum(['asc', 'desc']).default('desc'), bucketMs: z.coerce.number().int().min(1000).optional(), incidentId: z.string().max(64).optional() }), 'query'), async (req, res) => {
    const q = { ...req.query };
    if (req.user.role === 'FLEET_MANAGER') { if (q.fleetId && !req.user.fleetIds.includes(q.fleetId)) throw httpError(403, 'Not your fleet'); if (q.vehicleId) { const v = registry.get(q.vehicleId); if (!v || !req.user.fleetIds.includes(v.fleetId)) throw httpError(403, 'Not your vehicle'); } if (!q.fleetId && !q.vehicleId) q.fleetIds = req.user.fleetIds; }
    else if (req.user.role === 'RESPONDER') { if (q.vehicleId && q.vehicleId !== req.user.vehicleId) throw httpError(403, 'Not your unit'); q.vehicleId = req.user.vehicleId; }
    if (q.incidentId) { // telemetry of the units assigned to an incident during its lifetime
      const em = await ctx.emergencies.get(q.incidentId); if (!em) throw httpError(404, 'Incident not found');
      const units = em.assignedUnits || []; if (!units.length) return res.json({ total: 0, count: 0, events: [] });
      const t = em.timings || {}; q.from = new Date(t.dispatchedAt || em.createdAt).toISOString(); q.to = new Date((t.resolvedAt || Date.now()) + 1000).toISOString(); q.vehicleId = units[0];
    }
    res.json(await analytics.telemetryHistory(q));
  });
  r.use('/telemetry', tel);
  return r;
};
module.exports.canSee = canSee;
