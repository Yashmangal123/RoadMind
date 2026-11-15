'use strict';
/**
 * Vehicle-to-vehicle (V2V) warning service.
 * When a hazard is CORROBORATED/ACTIVE (or later RESOLVED) it finds vehicles that need to know:
 *   distance ≤ warnRadius  AND  (hazard lies ahead within ±warnHeading°  OR  hazard edge is on
 *   the vehicle's remaining route — route relevance supplied by the simulator).
 * Each (hazard, vehicle, state) pair is notified once; a RESOLVED notice follows to vehicles that
 * had been warned. Warnings are delivered through Socket.IO to room vehicle:<id> only.
 */
const { haversine, bearing, angleDiff } = require('../geo');
const { newId } = require('../../utils/ids');

const ADVICE = {
  POTHOLE: 'Reduce speed and keep both hands on the wheel — rough road surface ahead.',
  BRAKING_CLUSTER: 'Vehicles ahead are braking suddenly — increase following distance and slow down.',
  OBSTRUCTION: 'Possible obstruction in the lane ahead — slow down and prepare to stop or change route.',
  COLLISION: 'Possible collision ahead — prepare to stop, expect emergency vehicles, avoid the area if possible.',
  CONGESTION: 'Slow-moving traffic ahead — expect delays and consider an alternate route.',
};
const SEV = (s) => (s >= 0.85 ? 'critical' : s >= 0.65 ? 'high' : s >= 0.4 ? 'moderate' : 'low');

class WarningService {
  constructor({ city, registry, hazardEngine, bus, config, metrics, models, routeRelevance }) {
    this.city = city; this.registry = registry; this.engine = hazardEngine; this.bus = bus; this.cfg = config.intelligence; this.metrics = metrics; this.models = models;
    this.routeRelevance = routeRelevance || (() => false);
    this.sent = new Map(); // `${hazardId}|${vehicleId}` -> last state sent
    this.buf = []; this.timer = null;
    bus.on('hazard:corroborated', (h) => this.evaluate(this.engine.get(h.id)));
    bus.on('hazard:updated', (h) => { if (['ACTIVE', 'CORROBORATED'].includes(h.state)) this.evaluate(this.engine.get(h.id)); else if (h.state === 'RESOLVED' || h.state === 'EXPIRED') this.resolved(this.engine.get(h.id)); });
  }
  start() { this.timer = setInterval(() => { this.sweep(); this.flush().catch(() => {}); }, 2000); this.timer.unref(); }
  stop() { clearInterval(this.timer); }
  reset() { this.sent.clear(); }

  relevant(v, h) {
    if (['OFFLINE'].includes(v.status)) return null;
    if (v.speed < 3 && !['EN_ROUTE', 'DISPATCHED'].includes(v.status)) return null; // parked vehicles don't need warnings
    const d = haversine(v.lat, v.lon, h.lat, h.lon);
    if (d > this.cfg.warnRadiusM || d < 30) return null;
    const ahead = angleDiff(v.heading, bearing(v.lat, v.lon, h.lat, h.lon)) <= this.cfg.warnHeadingDeg;
    const onRoute = this.routeRelevance(v.vehicleId, h.edgeId, this.cfg.warnRouteLookaheadEdges);
    if (!ahead && !onRoute) return null;
    return { distance: d, reason: onRoute ? 'hazard is on your planned route' : 'hazard is ahead of your heading' };
  }

  evaluate(h) {
    if (!h) return;
    for (const v of this.registry.all()) {
      const key = `${h.hazardId}|${v.vehicleId}`; const last = this.sent.get(key);
      if (last === h.state || last === 'RESOLVED') continue;
      if (last && ['CORROBORATED', 'ACTIVE', 'ACKNOWLEDGED'].includes(last) && ['CORROBORATED', 'ACTIVE', 'ACKNOWLEDGED'].includes(h.state)) continue; // already warned for this hazard
      const rel = this.relevant(v, h); if (!rel) continue;
      this.sent.set(key, h.state);
      this._issue(v, h, rel, false);
    }
  }
  sweep() { for (const h of this.engine.open()) if (['CORROBORATED', 'ACTIVE', 'ACKNOWLEDGED'].includes(h.state)) this.evaluate(h); }

  resolved(h) {
    if (!h) return;
    for (const [key, st] of this.sent) {
      if (!key.startsWith(`${h.hazardId}|`) || st === 'RESOLVED') continue;
      const v = this.registry.get(key.split('|')[1]); this.sent.set(key, 'RESOLVED');
      if (v) this._issue(v, h, { distance: haversine(v.lat, v.lon, h.lat, h.lon), reason: 'hazard cleared' }, true);
    }
  }

  _issue(v, h, rel, resolved) {
    const label = this.cfg.types[h.type].label;
    const w = {
      id: newId('W'), kind: 'HAZARD', vehicleId: v.vehicleId, hazardId: h.hazardId, type: h.type, label,
      lat: +h.lat.toFixed(6), lon: +h.lon.toFixed(6), edgeName: h.edgeName, distanceM: Math.round(rel.distance),
      severity: SEV(h.severity), confidence: +h.confidence.toFixed(2), state: h.state, vehicles: h.vehicleCount, resolved,
      advice: resolved ? `${label} reported earlier${h.edgeName ? ` on ${h.edgeName}` : ''} has been cleared. Resume normal driving.` : ADVICE[h.type],
      what: `${label} detected by ${h.vehicleCount} vehicle(s)`, where: h.edgeName ? `${h.edgeName}, ${Math.round(rel.distance)} m ${rel.reason === 'hazard is on your planned route' ? 'along your route' : 'ahead'}` : `${Math.round(rel.distance)} m ahead`,
      reason: rel.reason, at: Date.now(),
    };
    this.metrics.inc('warningsIssued');
    this.bus.emit('warning:issued', w);
    this.bus.emit('timeline', { kind: 'WARNING', severity: resolved ? 'info' : w.severity, text: `${resolved ? 'All-clear' : 'Warning'} sent to ${v.vehicleId}: ${label}${h.edgeName ? ` on ${h.edgeName}` : ''} (${w.distanceM} m)`, vehicleId: v.vehicleId, hazardId: h.hazardId, at: w.at });
    this.buf.push({ type: 'WARNING', vehicleId: v.vehicleId, hazardId: h.hazardId, severity: w.severity, title: resolved ? 'All clear' : label, body: w.advice, data: { distanceM: w.distanceM, confidence: w.confidence, resolved }, at: new Date(w.at) });
  }
  async flush() {
    if (!this.models || !this.buf.length) return;
    const docs = this.buf.splice(0, 500);
    await this.models.Notification.collection.insertMany(docs, { ordered: false }).catch(() => {});
  }
}
module.exports = { WarningService, ADVICE };
