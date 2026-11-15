'use strict';
/** Simulation control, analytics, metrics, health, city. */
const express = require('express');
const mongoose = require('mongoose');
const { authenticate, requireRole, httpError, STAFF } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');

module.exports = (ctx) => {
  const { sim, metrics, scenarios, stress, analytics, city } = ctx; const r = express.Router();

  /* ---------- public health ---------- */
  r.get('/health', (req, res) => {
    const db = mongoose.connection.readyState === 1;
    const s = metrics.snapshot();
    res.status(db ? 200 : 503).json({ status: db ? 'ok' : 'degraded', db: db ? 'connected' : 'disconnected', uptimeS: s.uptimeS, simulation: sim.state, queue: ctx.pipeline.queueLength, pressure: s.pressure, vehicles: ctx.registry.size, clients: ctx.broadcaster?.clients?.() ?? 0, memory: s.memory, version: '1.0.0', time: new Date().toISOString() });
  });
  r.use(authenticate);

  r.get('/city', (req, res) => res.json({ ...city.toClient(), statusCodes: require('../sockets/broadcaster').STATUS, kindCodes: require('../sockets/broadcaster').KINDS, hazardTypes: ctx.config.intelligence.types, serverTime: Date.now() }));

  /* ---------- simulation ---------- */
  const sm = express.Router();
  sm.get('/status', (req, res) => res.json({ ...sim.status(), scenario: scenarios.status(), stress: { active: stress.active, config: stress.cfg, last: stress.lastResult && { durationS: stress.lastResult.durationS } }, scenarios: scenarios.list() }));
  const admin = requireRole('ADMIN');
  sm.post('/start', admin, (req, res) => res.json(sim.start()));
  sm.post('/pause', admin, (req, res) => res.json(sim.pause()));
  sm.post('/resume', admin, (req, res) => res.json(sim.resume()));
  sm.post('/reset', admin, async (req, res) => { if (req.query.hard === 'true') { await Promise.all(['TelemetryEvent', 'RoadObservation', 'Hazard', 'Emergency', 'DispatchAssignment', 'RouteSnapshot', 'Notification', 'AnalyticsSnapshot'].map((m) => ctx.models[m].deleteMany({}))); metrics.resetCounters(); } res.json(await ctx.control.resetWorld()); });
  sm.patch('/config', admin, validate(z.object({ tickMs: z.coerce.number().min(50).max(2000).optional(), speed: z.coerce.number().min(0.25).max(10).optional(), autoCrew: z.boolean().optional(), chaos: z.object({ duplicateRate: z.coerce.number().min(0).max(0.9).optional(), lateRate: z.coerce.number().min(0).max(0.9).optional(), invalidRate: z.coerce.number().min(0).max(0.9).optional(), lateMs: z.coerce.number().min(500).max(50000).optional() }).optional() })), (req, res) => res.json(sim.setConfig(req.body)));
  sm.post('/spawn', admin, validate(z.object({ count: z.coerce.number().int().min(1).max(500).default(10), kind: z.enum(['PERSONAL', 'COMMERCIAL', 'DELIVERY', 'BUS']).default('PERSONAL') })), (req, res) => res.status(201).json({ spawned: sim.spawn(req.body) }));
  sm.post('/fault', admin, validate(z.object({ vehicleId: z.string().max(40), kind: z.enum(['OVERHEAT', 'FAULTY_SENSOR', 'LOW_FUEL', 'CLEAR']) })), (req, res) => res.json(sim.injectFault(req.body.vehicleId, req.body.kind)));
  sm.get('/scenarios', (req, res) => res.json({ scenarios: scenarios.list(), current: scenarios.status() }));
  sm.post('/scenarios/:name/trigger', admin, validate(z.object({}).passthrough()), async (req, res) => res.status(202).json(await scenarios.trigger(req.params.name, { ...req.body, user: req.user }, req.user)));
  sm.post('/scenarios/cancel', admin, (req, res) => { scenarios.cancel(); res.json({ ok: true }); });
  sm.get('/world', admin, (req, res) => res.json({ conditions: sim.world.all() }));
  sm.post('/stress/start', admin, validate(z.object({ vehicles: z.coerce.number().int().min(10).max(20000).optional(), eventsPerSec: z.coerce.number().int().min(10).max(60000).optional(), durationS: z.coerce.number().min(3).max(300).optional(), batchSize: z.coerce.number().int().min(1).max(2000).optional(), duplicateRate: z.coerce.number().min(0).max(0.9).optional(), invalidRate: z.coerce.number().min(0).max(0.9).optional(), lateRate: z.coerce.number().min(0).max(0.9).optional() })), (req, res) => res.status(202).json(stress.start(req.body)));
  sm.post('/stress/stop', admin, (req, res) => { stress.stop(); res.json({ ok: true }); });
  sm.get('/stress/result', (req, res) => res.json({ active: stress.active, config: stress.cfg, result: stress.lastResult }));
  r.use('/simulation', sm);

  /* ---------- analytics ---------- */
  const an = express.Router(); const q = z.object({ from: z.string().optional(), to: z.string().optional(), rangeMs: z.coerce.number().optional(), bucketMs: z.coerce.number().min(1000).optional() }).passthrough();
  an.use(requireRole('ADMIN', 'DISPATCHER', 'OBSERVER', 'FLEET_MANAGER'));
  an.get('/overview', async (req, res) => res.json(await analytics.overview()));
  an.get('/traffic', validate(q, 'query'), async (req, res) => res.json(await analytics.traffic(req.query)));
  an.get('/hazards', validate(q, 'query'), async (req, res) => res.json(await analytics.hazards(req.query)));
  an.get('/emergencies', requireRole('ADMIN', 'DISPATCHER', 'OBSERVER'), validate(q, 'query'), async (req, res) => res.json(await analytics.emergencies(req.query)));
  an.get('/fleets', validate(q, 'query'), async (req, res) => { const out = await analytics.fleetActivity(req.query); if (req.user.role === 'FLEET_MANAGER') out.fleets = out.fleets.filter((f) => req.user.fleetIds.includes(f.fleetId)); res.json(out); });
  an.get('/patterns', validate(q, 'query'), async (req, res) => res.json(await analytics.patterns(req.query)));
  r.use('/analytics', an);


  /* ---------- explainable risk score ---------- */
  r.get('/risk/:edgeId', authenticate, (req, res) => {
    const e = city.edge(req.params.edgeId); if (!e) throw httpError(404, 'Unknown road segment');
    const { edgeState, hazards } = ctx; const hz = edgeState.edgeRisk(e.id); const cong = edgeState.edgeCongestion(e.id); const heat = hazards.edgeHeat(e.id);
    const risk = 1 - (1 - hz) * (1 - 0.6 * cong) * (1 - Math.min(0.5, 0.12 * heat)); const score = Math.round(risk * 100);
    const band = score >= 75 ? 'CRITICAL' : score >= 50 ? 'HIGH' : score >= 25 ? 'MODERATE' : 'LOW';
    res.json({ edgeId: e.id, name: e.name, score, band, meaning: 'Heuristic priority score 0-100 for operators. It is NOT the probability of an accident.',
      formula: 'risk = 1 − (1 − hazardRisk) · (1 − 0.6·congestion) · (1 − min(0.5, 0.12·recentReportHeat))',
      components: { hazardRisk: +hz.toFixed(3), congestion: +cong.toFixed(3), recentReportHeat: +heat.toFixed(3) },
      contributions: [ { factor: 'Confirmed/suspected hazards on this segment', value: +hz.toFixed(2) }, { factor: 'Congestion (weight 0.6)', value: +(0.6 * cong).toFixed(2) }, { factor: 'Recent unverified reports (capped 0.5)', value: +Math.min(0.5, 0.12 * heat).toFixed(2) } ],
      bands: { LOW: '0-24', MODERATE: '25-49', HIGH: '50-74', CRITICAL: '75-100' } });
  });

  /* ---------- metrics ---------- */
  r.get('/metrics', requireRole('ADMIN', 'DISPATCHER', 'OBSERVER'), (req, res) => res.json(metrics.snapshot()));
  r.post('/metrics/reset', requireRole('ADMIN'), (req, res) => { metrics.resetCounters(); res.json({ ok: true }); });
  return r;
};
