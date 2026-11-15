'use strict';
/** Historical analytics computed from MongoDB (never hard-coded). Prefers server-side aggregation; falls back to JS. */
const { Emergency, Hazard, TelemetryEvent, RoadObservation, AnalyticsSnapshot, DispatchAssignment } = require('../../models');

const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const countBy = (arr, f) => { const m = {}; for (const x of arr) { const k = f(x); m[k] = (m[k] || 0) + 1; } return m; };
function bucketize(items, tsOf, bucketMs, fn) { const m = new Map(); for (const it of items) { const k = Math.floor(tsOf(it) / bucketMs) * bucketMs; if (!m.has(k)) m.set(k, []); m.get(k).push(it); } return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([t, arr]) => ({ t, ...fn(arr) })); }
const rangeOf = (q, defMs = 3600e3) => { const to = q.to ? new Date(q.to) : new Date(); const from = q.from ? new Date(q.from) : new Date(to.getTime() - (q.rangeMs ? +q.rangeMs : defMs)); return { from, to }; };

class Analytics {
  constructor(ctx) { this.ctx = ctx; }

  async emergencies(q = {}) {
    const { from, to } = rangeOf(q, 24 * 3600e3);
    const docs = await Emergency.find({ createdAt: { $gte: from, $lte: to } }).sort({ createdAt: -1 }).limit(5000).lean();
    const asg = await DispatchAssignment.find({ createdAt: { $gte: from, $lte: to } }).limit(5000).lean();
    const sec = (a, b) => (a && b ? (b - a) / 1000 : null);
    const resp = []; const disp = []; const travel = [];
    for (const e of docs) { const t = e.timings || {}; const r = sec(t.reportedAt, t.onSceneAt); if (r != null) resp.push(r); const d = sec(t.reportedAt, t.dispatchedAt); if (d != null) disp.push(d); const tr = sec(t.enRouteAt, t.onSceneAt); if (tr != null) travel.push(tr); }
    const resolved = docs.filter((e) => e.status === 'RESOLVED').length; const cancelled = docs.filter((e) => e.status === 'CANCELLED').length;
    const byUnit = {}; for (const a of asg) { const u = (byUnit[a.vehicleId] ||= { vehicleId: a.vehicleId, assignments: 0, busyS: 0, reroutes: 0, overrides: 0 }); u.assignments++; u.reroutes += a.rerouteCount || 0; if (!a.recommended) u.overrides++; const t = a.timings || {}; if (t.dispatchedAt) u.busyS += ((t.resolvedAt || t.cancelledAt || Date.now()) - t.dispatchedAt) / 1000; }
    const trend = bucketize(docs.filter((e) => e.timings?.reportedAt), (e) => e.timings.reportedAt, q.bucketMs ? +q.bucketMs : 600e3, (arr) => ({ count: arr.length, avgResponseS: +avg(arr.map((e) => sec(e.timings.reportedAt, e.timings.onSceneAt)).filter((x) => x != null)).toFixed(1) }));
    return {
      total: docs.length, active: docs.filter((e) => !['RESOLVED', 'CANCELLED'].includes(e.status)).length, resolved, cancelled, pending: docs.length - resolved - cancelled,
      avgResponseS: +avg(resp).toFixed(1), avgDispatchS: +avg(disp).toFixed(1), avgTravelS: +avg(travel).toFixed(1), samples: { response: resp.length, dispatch: disp.length },
      byCategory: countBy(docs, (e) => e.category), bySeverity: countBy(docs, (e) => `S${e.severity}`), byPriority: countBy(docs, (e) => e.priority), byStatus: countBy(docs, (e) => e.status),
      unitUtilization: Object.values(byUnit).map((u) => ({ ...u, busyS: Math.round(u.busyS) })).sort((a, b) => b.assignments - a.assignments),
      overrides: asg.filter((a) => !a.recommended).length, assignments: asg.length, trend, range: { from, to },
    };
  }

  async hazards(q = {}) {
    const { from, to } = rangeOf(q, 24 * 3600e3);
    const docs = await Hazard.find({ firstSeenAt: { $gte: from, $lte: to } }).sort({ firstSeenAt: -1 }).limit(5000).lean();
    const ttc = docs.filter((h) => h.corroboratedAt && h.firstSeenAt).map((h) => (h.corroboratedAt - h.firstSeenAt) / 1000);
    const sevBucket = (s) => (s >= 0.85 ? 'Critical' : s >= 0.65 ? 'High' : s >= 0.4 ? 'Moderate' : 'Low');
    const trend = bucketize(docs, (h) => +h.firstSeenAt, q.bucketMs ? +q.bucketMs : 600e3, (arr) => ({ count: arr.length, corroborated: arr.filter((h) => h.corroboratedAt).length, avgConfidence: +avg(arr.map((h) => h.peakConfidence || 0)).toFixed(2) }));
    const live = this.ctx.risk.snapshot().sort((a, b) => b[1] - a[1]).slice(0, 8).map((t) => ({ edgeId: t[0], name: this.ctx.city.edge(t[0])?.name, risk: t[1], congestion: t[2], kind: t[4] }));
    const dist = { low: 0, moderate: 0, high: 0, critical: 0 }; for (const t of this.ctx.risk.snapshot()) { const r = t[1]; dist[r >= 0.7 ? 'critical' : r >= 0.45 ? 'high' : r >= 0.2 ? 'moderate' : 'low']++; }
    return {
      total: docs.length, corroborated: docs.filter((h) => h.corroboratedAt).length, active: docs.filter((h) => ['CORROBORATED', 'ACTIVE', 'ACKNOWLEDGED'].includes(h.state)).length, resolved: docs.filter((h) => ['RESOLVED', 'EXPIRED'].includes(h.state)).length,
      avgTimeToCorroborateS: +avg(ttc).toFixed(1), avgPeakConfidence: +avg(docs.map((h) => h.peakConfidence || 0)).toFixed(2),
      byType: countBy(docs, (h) => h.type), byState: countBy(docs, (h) => h.state), bySeverity: countBy(docs, (h) => sevBucket(h.severity || 0)), byZone: countBy(docs, (h) => h.zone || 'n/a'),
      trend, liveTopRisk: live, liveRiskDistribution: dist, emerging: this.ctx.risk.emerging(), range: { from, to },
    };
  }

  async traffic(q = {}) {
    const { from, to } = rangeOf(q, 3600e3);
    const snaps = await AnalyticsSnapshot.find({ ts: { $gte: from, $lte: to } }).sort({ ts: 1 }).limit(20000).lean();
    const bucketMs = q.bucketMs ? +q.bucketMs : Math.max(10000, Math.round((to - from) / 120 / 10000) * 10000);
    const series = bucketize(snaps, (s) => +s.ts, bucketMs, (arr) => ({ avgSpeedKmh: +avg(arr.map((s) => s.avgSpeedKmh)).toFixed(1), moving: Math.round(avg(arr.map((s) => s.moving))), vehicles: Math.round(avg(arr.map((s) => s.vehicles))), congestion: +avg(arr.map((s) => s.congestionIndex)).toFixed(4), risk: +avg(arr.map((s) => s.riskIndex)).toFixed(4), hazards: Math.round(avg(arr.map((s) => s.hazards))), emergencies: Math.round(avg(arr.map((s) => s.emergencies))), eventsPerSec: +avg(arr.map((s) => s.eventsPerSec)).toFixed(1), p95Ms: +avg(arr.map((s) => s.p95Ms)).toFixed(1) }));
    return { bucketMs, points: series.length, series, range: { from, to } };
  }

  /** Vehicle activity per fleet from stored telemetry (server-side $group, JS fallback). */
  async fleetActivity(q = {}) {
    const { from, to } = rangeOf(q, 15 * 60e3);
    try {
      const rows = await TelemetryEvent.aggregate([{ $match: { ts: { $gte: from, $lte: to }, fleetId: { $ne: 'FLEET-STRESS' } } }, { $group: { _id: '$fleetId', events: { $sum: 1 }, avgSpeed: { $avg: '$payload.speed' }, vehicles: { $addToSet: '$vehicleId' } } }]);
      return { range: { from, to }, engine: 'aggregate', fleets: rows.map((r) => ({ fleetId: r._id, events: r.events, avgSpeedKmh: +(r.avgSpeed || 0).toFixed(1), vehicles: r.vehicles.length })).sort((a, b) => b.events - a.events) };
    } catch (e) {
      const docs = await TelemetryEvent.find({ ts: { $gte: from, $lte: to }, fleetId: { $ne: 'FLEET-STRESS' } }).select('fleetId vehicleId payload.speed').limit(30000).lean();
      const m = {}; for (const d of docs) { const f = (m[d.fleetId] ||= { fleetId: d.fleetId, events: 0, sp: 0, v: new Set() }); f.events++; f.sp += d.payload?.speed || 0; f.v.add(d.vehicleId); }
      return { range: { from, to }, engine: 'js-fallback', fleets: Object.values(m).map((f) => ({ fleetId: f.fleetId, events: f.events, avgSpeedKmh: +(f.sp / f.events).toFixed(1), vehicles: f.v.size })) };
    }
  }

  /** Stored-document counts are refreshed in the background and served from cache: on large collections a COUNT can
   *  take seconds on some engines (FerretDB: ~20 s per 180k docs) and must never block an API request. */
  storedCounts() {
    const c = (this._counts ||= { tel: null, obs: null, at: 0, busy: false });
    if (!c.busy && Date.now() - c.at > 60000) {
      c.busy = true;
      Promise.all([TelemetryEvent.estimatedDocumentCount(), require('../../models').RoadObservation.estimatedDocumentCount()])
        .then(([t, o]) => { c.tel = t; c.obs = o; }).catch(() => {}).finally(() => { c.at = Date.now(); c.busy = false; });
    }
    return c;
  }
  async overview() {
    const [em, hz] = await Promise.all([this.emergencies({ rangeMs: 7 * 24 * 3600e3 }), this.hazards({ rangeMs: 7 * 24 * 3600e3 })]);
    const { tel, obs } = this.storedCounts();
    return { telemetryEventsStored: tel, observationsStored: obs, emergencies: { total: em.total, active: em.active, avgResponseS: em.avgResponseS }, hazards: { total: hz.total, active: hz.active, avgTimeToCorroborateS: hz.avgTimeToCorroborateS }, liveVehicles: this.ctx.registry.size };
  }

  /**
   * Telemetry history with optional server-side downsampling:
   *   bucketMs>0 → $group by time bucket (avg speed/temp/vib…), else raw paginated events.
   */

  /** Historical pattern analysis over stored hazards, observations and traffic snapshots (hour-of-day uses the caller's UTC offset). */
  async patterns(q = {}) {
    const { from, to } = rangeOf(q, 7 * 24 * 3600e3); const tz = (+q.tzOffsetMin || 0) * 60000; const hourOf = (t) => new Date(+t + tz).getUTCHours();
    const [hz, obs, snaps] = await Promise.all([
      Hazard.find({ firstSeenAt: { $gte: from, $lte: to } }).select('type edgeId edgeName zone severity state firstSeenAt peakConfidence').limit(5000).lean(),
      RoadObservation.find({ ts: { $gte: from, $lte: to } }).select('kind ts').limit(30000).lean(),
      AnalyticsSnapshot.find({ ts: { $gte: from, $lte: to }, stress: { $ne: true } }).select('ts moving vehicles avgSpeedKmh congestionIndex').limit(30000).lean(),
    ]);
    const byEdge = new Map();
    for (const h of hz) { if (!h.edgeId) continue; const k = h.edgeId; const e = byEdge.get(k) || { edgeId: k, name: h.edgeName || k, zone: h.zone, count: 0, maxSeverity: 0, types: {} }; e.count++; e.maxSeverity = Math.max(e.maxSeverity, h.severity || 0); e.types[h.type] = (e.types[h.type] || 0) + 1; byEdge.set(k, e); }
    const hotspots = [...byEdge.values()].sort((a, b) => b.count - a.count || b.maxSeverity - a.maxSeverity).slice(0, 8);
    const hazardsByHour = Array.from({ length: 24 }, (_, h) => ({ hour: h, hazards: 0 })); for (const h of hz) hazardsByHour[hourOf(h.firstSeenAt)].hazards++;
    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, n: 0, speed: 0, congestion: 0, moving: 0 }));
    for (const s of snaps) { const b = hours[hourOf(s.ts)]; b.n++; b.speed += s.avgSpeedKmh || 0; b.congestion += s.congestionIndex || 0; b.moving += s.moving || 0; }
    const trafficByHour = hours.map((b) => ({ hour: b.hour, samples: b.n, avgSpeedKmh: b.n ? +(b.speed / b.n).toFixed(1) : null, congestionPct: b.n ? +((b.congestion / b.n) * 100).toFixed(1) : null, avgMoving: b.n ? Math.round(b.moving / b.n) : null }));
    const withData = trafficByHour.filter((b) => b.samples > 0); const peak = withData.length ? withData.reduce((a, b) => (b.congestionPct > a.congestionPct ? b : a)) : null;
    const problems = Object.entries(countBy(obs, (o) => o.kind)).map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count);
    const hazardTypes = Object.entries(countBy(hz, (h) => h.type)).map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count);
    return { range: { from, to }, hazardsConsidered: hz.length, observationsConsidered: obs.length, snapshotsConsidered: snaps.length, hotspots, hazardsByHour, trafficByHour, peakCongestionHour: peak && { hour: peak.hour, congestionPct: peak.congestionPct }, topReportedProblems: problems, hazardTypes,
      note: 'Computed from whatever history is stored; on a fresh database it only covers the time the simulation has been running.' };
  }

  async telemetryHistory(q) {
    const { from, to } = rangeOf(q, 15 * 60e3); const filter = { ts: { $gte: from, $lte: to } };
    if (q.vehicleId) filter.vehicleId = q.vehicleId; if (q.fleetId) filter.fleetId = q.fleetId; if (q.eventType) filter.eventType = q.eventType; if (q.zone) filter.zone = q.zone; if (q.edgeId) filter['payload.edgeId'] = q.edgeId;
    if (q.fleetIds) filter.fleetId = { $in: q.fleetIds };
    const limit = Math.min(5000, Math.max(1, +q.limit || 500)); const skip = Math.max(0, +q.skip || 0);
    if (q.bucketMs && +q.bucketMs >= 1000) {
      const b = +q.bucketMs;
      try {
        const rows = await TelemetryEvent.aggregate([{ $match: filter }, { $group: { _id: { $subtract: [{ $toLong: '$ts' }, { $mod: [{ $toLong: '$ts' }, b] }] }, n: { $sum: 1 }, speed: { $avg: '$payload.speed' }, temp: { $avg: '$payload.temp' }, vib: { $avg: '$payload.vib' }, maxVib: { $max: '$payload.vib' } } }, { $sort: { _id: 1 } }, { $limit: limit }]);
        return { engine: 'aggregate', bucketMs: b, points: rows.map((r) => ({ t: r._id, n: r.n, speed: +(r.speed || 0).toFixed(1), temp: +(r.temp || 0).toFixed(1), vib: +(r.vib || 0).toFixed(3), maxVib: +(r.maxVib || 0).toFixed(3) })) };
      } catch (e) {
        const docs = await TelemetryEvent.find(filter).select('ts payload.speed payload.temp payload.vib').sort({ ts: 1 }).limit(20000).lean();
        return { engine: 'js-fallback', bucketMs: b, points: bucketize(docs, (d) => +d.ts, b, (arr) => ({ n: arr.length, speed: +avg(arr.map((d) => d.payload?.speed || 0)).toFixed(1), temp: +avg(arr.map((d) => d.payload?.temp || 0)).toFixed(1), vib: +avg(arr.map((d) => d.payload?.vib || 0)).toFixed(3), maxVib: Math.max(...arr.map((d) => d.payload?.vib || 0)) })).slice(0, limit) };
      }
    }
    const order = q.order === 'asc' ? 1 : -1;
    const [items, total] = await Promise.all([TelemetryEvent.find(filter).sort({ ts: order, seq: order }).skip(skip).limit(limit).lean(), TelemetryEvent.countDocuments(filter)]);
    return { total, count: items.length, skip, limit, order: order === 1 ? 'asc' : 'desc', range: { from, to }, serverTime: Date.now(), events: items.map((d) => ({ eventId: d.eventId, sourceId: d.sourceId, vehicleId: d.vehicleId, fleetId: d.fleetId, eventType: d.eventType, ts: +d.ts, seq: d.seq, late: !!d.late, payload: d.payload })) };
  }
}
module.exports = { Analytics };
