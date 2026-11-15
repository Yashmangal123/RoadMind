'use strict';
/**
 * Collective road-intelligence engine.
 *
 *   observation ─► spatial/temporal correlation (same type, within radius, still fresh)
 *               ─► one evidence entry per independent vehicle (trust-weighted)
 *               ─► documented noisy-OR confidence  (see confidence.js)
 *               ─► state machine
 *
 *   DETECTED            1 independent vehicle
 *   UNDER_VERIFICATION  ≥2 independent vehicles, confidence below corroboration threshold
 *   CORROBORATED        ≥3 vehicles AND confidence ≥ 0.60       (triggers warnings + routing impact)
 *   ACTIVE              corroborated AND (confidence ≥ 0.75 OR ≥5 vehicles)
 *   ACKNOWLEDGED        operator acknowledged an active hazard
 *   RESOLVED            operator resolved, or confidence collapsed after repeated clear passes
 *   EXPIRED             no supporting evidence for the type's TTL
 *
 * Hysteresis (-0.10) prevents flapping between states when confidence hovers at a threshold.
 * Confidence can fall as evidence ages or as other vehicles drive through without any anomaly.
 */
const { newId } = require('../../utils/ids');
const { haversine, bearing, angleDiff } = require('../geo');
const { computeConfidence } = require('./confidence');
const log = require('../../utils/logger');

const OPEN = new Set(['DETECTED', 'UNDER_VERIFICATION', 'CORROBORATED', 'ACTIVE', 'ACKNOWLEDGED']);
const RANK = { DETECTED: 1, UNDER_VERIFICATION: 2, CORROBORATED: 3, ACTIVE: 4, ACKNOWLEDGED: 4 };

class HazardEngine {
  constructor({ city, edgeState, registry, config, bus, metrics, models }) {
    this.city = city; this.edgeState = edgeState; this.registry = registry; this.cfg = config.intelligence; this.bus = bus;
    this.metrics = metrics; this.models = models;
    this.hazards = new Map(); this.byEdge = new Map(); this.obsBuf = []; this.noise = new Map(); this.noisy = new Map();
    this.dirty = new Set(); this.timer = null; this.heat = new Map(); // edgeId -> {v, t} decayed observation heat
  }

  /* ----------------------------- lifecycle ----------------------------- */
  start() { if (!this.timer) { this.timer = setInterval(() => this.tick().catch((e) => log.error('hazard tick', e.message)), this.cfg.tickMs); this.timer.unref(); } }
  stop() { clearInterval(this.timer); this.timer = null; }
  open() { return [...this.hazards.values()].filter((h) => OPEN.has(h.state)); }
  get(id) { return this.hazards.get(id); }
  trust(vehicleId) {
    const s = this.registry.get(vehicleId); let t = s ? s.trust : this.cfg.trust.initial;
    if (this.noisy.has(vehicleId)) t = Math.min(t, this.cfg.trust.noisyCap);
    return t;
  }
  isNoisy(vehicleId) { return this.noisy.has(vehicleId); }
  reset() { this.hazards.clear(); this.byEdge.clear(); this.noise.clear(); this.noisy.clear(); this.heat.clear(); this.dirty.clear(); }

  /* --------------------------- observation intake ---------------------------- */
  ingestObservation(obs, now = Date.now()) {
    const tcfg = this.cfg.types[obs.category]; if (!tcfg) return null;
    this.metrics.inc('observations');
    this._noiseCheck(obs, now);
    if (!obs.edgeId) { const sn = this.city.snap(obs.lat, obs.lon); obs.edgeId = sn.dist < 60 ? sn.edge.id : null; }
    const h = this._match(obs, tcfg, now) || this._create(obs, tcfg, now);
    obs.hazardId = h.hazardId;
    const prev = h.byVehicle.get(obs.vehicleId);
    const within = prev && (obs.ts - prev.ts) / 1000 < this.cfg.sameVehicleWindowS;
    if (!within || obs.severity > prev.severity) {
      h.byVehicle.set(obs.vehicleId, { vehicleId: obs.vehicleId, ts: obs.ts, lat: obs.lat, lon: obs.lon, severity: obs.severity, trust: this.trust(obs.vehicleId), kind: obs.kind });
    } else {
      prev.ts = Math.max(prev.ts, obs.ts); // same vehicle repeating itself: counts once (refresh recency only)
    }
    h.observationCount++; h.lastObsAt = Math.max(h.lastObsAt, obs.ts);
    this._heat(obs.edgeId, obs.severity, now);
    this._bufferObs(obs);
    this._recompute(h, now, true);
    return h;
  }

  _match(obs, tcfg, now) {
    let best = null; let bd = Infinity;
    for (const h of this.hazards.values()) {
      if (h.type !== obs.category || !OPEN.has(h.state)) continue;
      if ((now - h.lastObsAt) / 1000 > tcfg.ttlS) continue;
      const d = haversine(obs.lat, obs.lon, h.lat, h.lon);
      if (d <= tcfg.radiusM && d < bd) { bd = d; best = h; }
    }
    return best;
  }

  _create(obs, tcfg, now) {
    const id = newId('HZ');
    const edge = obs.edgeId ? this.city.edge(obs.edgeId) : null;
    const h = {
      hazardId: id, type: obs.category, state: 'DETECTED', lat: obs.lat, lon: obs.lon, edgeId: obs.edgeId, edgeName: edge ? edge.name : null,
      zone: this.city.zoneOf(obs.lat, obs.lon), severity: obs.severity, confidence: 0, vehicleCount: 0, observationCount: 0, clearPasses: 0,
      firstSeenAt: obs.ts, lastObsAt: obs.ts, corroboratedAt: null, resolvedAt: null, peakConfidence: 0, rev: 0,
      byVehicle: new Map(), clearBy: new Map(), confidenceHistory: [], lastEmit: { c: -1, st: '', n: 0, t: 0 }, explanation: null,
    };
    this.hazards.set(id, h);
    if (h.edgeId) { if (!this.byEdge.has(h.edgeId)) this.byEdge.set(h.edgeId, new Set()); this.byEdge.get(h.edgeId).add(id); }
    this.metrics.inc('hazardsDetected');
    return h;
  }

  _noiseCheck(obs, now) {
    let a = this.noise.get(obs.vehicleId); if (!a) { a = []; this.noise.set(obs.vehicleId, a); }
    a.push(now); while (a.length && now - a[0] > 60000) a.shift();
    if (a.length > this.cfg.noisySensorObsPerMin && !this.noisy.has(obs.vehicleId)) {
      this.noisy.set(obs.vehicleId, now);
      this.bus.emit('timeline', { kind: 'SENSOR_NOISY', severity: 'moderate', text: `Sensor on ${obs.vehicleId} flagged NOISY (${a.length} observations/min) — trust capped at ${this.cfg.trust.noisyCap}`, vehicleId: obs.vehicleId, at: now });
      this.bus.emit('sensor:noisy', { vehicleId: obs.vehicleId, at: now });
    }
  }
  _heat(edgeId, sev, now) {
    if (!edgeId) return; const h = this.heat.get(edgeId) || { v: 0, t: now };
    h.v = h.v * Math.pow(0.5, (now - h.t) / 90000) + sev; h.t = now; this.heat.set(edgeId, h);
  }
  edgeHeat(edgeId, now = Date.now()) { const h = this.heat.get(edgeId); return h ? h.v * Math.pow(0.5, (now - h.t) / 90000) : 0; }

  /* ----------------------------- clear passes ------------------------------ */
  /** A moving vehicle drove through a hazard location without reporting any anomaly. */
  clearPass(state, now = Date.now()) {
    const set = this.byEdge.get(state.edgeId); if (!set) return;
    if (state.speed < 8 || state.warnHeed) return;
    for (const id of set) {
      const h = this.hazards.get(id); if (!h || !OPEN.has(h.state)) continue;
      const d = haversine(state.lat, state.lon, h.lat, h.lon);
      if (d > this.cfg.clearPassRadiusM) continue;
      // the vehicle must already have PASSED the hazard (hazard is behind it), otherwise it proves nothing
      if (angleDiff(state.heading, bearing(state.lat, state.lon, h.lat, h.lon)) < 110) continue;
      if (now - h.lastObsAt < 4000) continue;
      const prev = h.clearBy.get(state.vehicleId);
      if (prev && now - prev < 30000) continue;
      h.clearBy.set(state.vehicleId, now);
      this._recompute(h, now, true);
    }
  }

  /* ------------------------------ core maths ------------------------------- */
  _recompute(h, now, fromEvent) {
    const tcfg = this.cfg.types[h.type];
    const ev = [...h.byVehicle.values()];
    // refresh trust (it may have changed) and centroid (severity*trust weighted)
    let sx = 0; let sy = 0; let sw = 0;
    for (const e of ev) { e.trust = this.trust(e.vehicleId); const w = e.severity * e.trust + 1e-6; sx += e.lat * w; sy += e.lon * w; sw += w; }
    if (sw > 0) { h.lat = sx / sw; h.lon = sy / sw; }
    for (const e of ev) e.dist = haversine(e.lat, e.lon, h.lat, h.lon);
    const sinceReport = h.lastObsAt - 5000;
    let clear = 0; for (const [, t] of h.clearBy) if (t >= sinceReport && now - t < this.cfg.clearPassWindowS * 1000) clear++;
    h.clearPasses = clear;
    const r = computeConfidence(ev, tcfg, { now, baseWeight: this.cfg.baseWeight, clearPasses: clear, clearPassPenalty: this.cfg.clearPassPenalty });
    h.confidence = r.confidence; h.factors = r; h.vehicleCount = ev.length;
    h.severity = ev.length ? Math.max(...ev.map((e) => e.severity)) : h.severity;
    h.peakConfidence = Math.max(h.peakConfidence, h.confidence);
    // edge may change as centroid refines
    if (h.confidence > 0.2 && fromEvent) {
      const sn = this.city.snap(h.lat, h.lon);
      if (sn.dist < 60 && sn.edge.id !== h.edgeId) this._moveEdge(h, sn.edge);
    }
    if (fromEvent) this._mergeNearby(h, tcfg, now);
    this._evaluate(h, now);
  }

  /** Two clusters whose centres drift within one radius describe the same physical event: merge them. */
  _mergeNearby(h, tcfg, now) {
    for (const o of this.hazards.values()) {
      if (o === h || o.type !== h.type || !OPEN.has(o.state)) continue;
      if (haversine(o.lat, o.lon, h.lat, h.lon) > tcfg.radiusM * 0.9) continue;
      const keep = o.firstSeenAt <= h.firstSeenAt ? o : h; const drop = keep === o ? h : o;
      for (const [vid, e] of drop.byVehicle) { const k = keep.byVehicle.get(vid); if (!k || e.severity > k.severity) keep.byVehicle.set(vid, e); }
      for (const [vid, t] of drop.clearBy) keep.clearBy.set(vid, Math.max(t, keep.clearBy.get(vid) || 0));
      keep.observationCount += drop.observationCount; keep.lastObsAt = Math.max(keep.lastObsAt, drop.lastObsAt);
      drop.state = 'EXPIRED'; drop.resolution = `merged into ${keep.hazardId}`; drop.resolvedAt = now;
      this.edgeState.clearHazard(drop.hazardId); if (drop.edgeId && this.byEdge.has(drop.edgeId)) this.byEdge.get(drop.edgeId).delete(drop.hazardId);
      this.dirty.add(drop.hazardId); drop.rev++; this.bus.emit('hazard:resolved', this.summary(drop));
      if (drop === h) return; // current hazard merged away; keep is recomputed by caller path below
      this._recompute(keep, now, false);
    }
  }
  _moveEdge(h, edge) {
    if (h.edgeId && this.byEdge.has(h.edgeId)) this.byEdge.get(h.edgeId).delete(h.hazardId);
    h.edgeId = edge.id; h.edgeName = edge.name;
    if (!this.byEdge.has(edge.id)) this.byEdge.set(edge.id, new Set()); this.byEdge.get(edge.id).add(h.hazardId);
  }

  _evaluate(h, now) {
    if (!OPEN.has(h.state)) return;
    const c = h.confidence; const n = h.vehicleCount; const cfg = this.cfg; const prev = h.state; const hyst = 0.1;
    const wasCorr = RANK[prev] >= 3;
    let next = prev;
    if (wasCorr && c < cfg.resolveConfidence && h.clearPasses >= cfg.resolveClearPasses) next = 'RESOLVED';
    else if (prev === 'ACKNOWLEDGED') next = c < cfg.resolveConfidence ? 'RESOLVED' : 'ACKNOWLEDGED';
    else {
      const corrOk = n >= cfg.minVehiclesToCorroborate && c >= (wasCorr ? cfg.corroborateConfidence - hyst : cfg.corroborateConfidence);
      if (corrOk) {
        const activeOk = c >= (prev === 'ACTIVE' ? cfg.activeConfidence - hyst : cfg.activeConfidence) || n >= cfg.minVehiclesToCorroborate + 2;
        next = activeOk ? 'ACTIVE' : 'CORROBORATED';
      } else if (n >= cfg.underVerificationVehicles) next = 'UNDER_VERIFICATION';
      else next = 'DETECTED';
    }
    if (next !== prev) this._transition(h, prev, next, now);
    // keep routing belief in sync
    this.edgeState.setHazard(h);
    this.dirty.add(h.hazardId);
    this._maybeEmit(h, now, next !== prev);
  }

  _transition(h, prev, next, now, by = null, note = null) {
    h.state = next; h.explanation = null;
    h.transitions = h.transitions || []; h.transitions.push({ from: prev, to: next, at: now, by: by || 'system', note });
    if (RANK[next] >= 3 && !h.corroboratedAt) {
      h.corroboratedAt = now; h.corroboratedEmitted = false;
      for (const v of h.byVehicle.keys()) this._trustDelta(v, this.cfg.trust.rewardCorroborated);
    }
    if (next === 'RESOLVED' || next === 'EXPIRED') {
      h.resolvedAt = now;
      this.edgeState.clearHazard(h.hazardId);
      if (h.edgeId && this.byEdge.has(h.edgeId)) this.byEdge.get(h.edgeId).delete(h.hazardId);
      if (next === 'EXPIRED' && !h.corroboratedAt) for (const v of h.byVehicle.keys()) this._trustDelta(v, -this.cfg.trust.penaltyUncorroborated);
    }
  }
  _trustDelta(vehicleId, d) {
    const s = this.registry.get(vehicleId); if (!s) return; const t = this.cfg.trust;
    s.trust = Math.max(t.min, Math.min(t.max, s.trust + d)); s.dirtyPersist = true;
  }

  _maybeEmit(h, now, stateChanged) {
    const le = h.lastEmit;
    const confMoved = Math.abs(h.confidence - le.c) >= 0.02 || h.vehicleCount !== le.n;
    if (!stateChanged && !(confMoved && now - le.t >= 400)) return;
    h.rev++;
    if (!h.confidenceHistory.length || now - h.confidenceHistory[h.confidenceHistory.length - 1].t >= 1000 || stateChanged) {
      h.confidenceHistory.push({ t: now, c: +h.confidence.toFixed(3), n: h.vehicleCount, s: h.state });
      if (h.confidenceHistory.length > 80) h.confidenceHistory.shift();
    }
    h.lastEmit = { c: h.confidence, st: h.state, n: h.vehicleCount, t: now };
    const sum = this.summary(h);
    this.bus.emit('hazard:updated', sum);
    const lab = this.cfg.types[h.type].label;
    const where = h.edgeName ? ` on ${h.edgeName}` : '';
    if (h.rev === 1) {
      this.bus.emit('hazard:detected', sum);
      this.bus.emit('timeline', { kind: 'HAZARD_DETECTED', severity: 'low', text: `${lab} detected${where} — 1 vehicle, ${(h.confidence * 100).toFixed(0)}% confidence (unverified)`, hazardId: h.hazardId, at: now });
    }
    if (stateChanged) {
      if (h.state === 'UNDER_VERIFICATION') {
        this.bus.emit('timeline', { kind: 'HAZARD_VERIFYING', severity: 'low', text: `${lab}${where}: ${h.vehicleCount} vehicles now reporting — under verification (${(h.confidence * 100).toFixed(0)}%)`, hazardId: h.hazardId, at: now });
      } else if (RANK[h.state] >= 3 && !h.corroboratedEmitted) {
        h.corroboratedEmitted = true;
        this.bus.emit('hazard:corroborated', sum);
        this.bus.emit('timeline', { kind: 'HAZARD_CORROBORATED', severity: h.severity > 0.75 ? 'critical' : 'high', text: `${lab}${where} CORROBORATED by ${h.vehicleCount} independent vehicles (${(h.confidence * 100).toFixed(0)}% confidence)`, hazardId: h.hazardId, at: now });
      } else if (h.state === 'ACTIVE') {
        this.bus.emit('timeline', { kind: 'HAZARD_ACTIVE', severity: 'high', text: `${lab}${where} is ACTIVE — confidence ${(h.confidence * 100).toFixed(0)}%`, hazardId: h.hazardId, at: now });
      }
      if (h.state === 'RESOLVED' || h.state === 'EXPIRED') {
        this.bus.emit('hazard:resolved', sum);
        this.bus.emit('timeline', { kind: 'HAZARD_RESOLVED', severity: 'info', text: `${lab}${where} ${h.state.toLowerCase()}${h.resolution ? ` — ${h.resolution}` : ''}`, hazardId: h.hazardId, at: now });
      }
    }
  }

  /* ------------------------------- periodic tick ------------------------------- */
  async tick(now = Date.now()) {
    for (const h of [...this.hazards.values()]) {
      if (!OPEN.has(h.state)) { if (h.resolvedAt && now - h.resolvedAt > 10 * 60000) this.hazards.delete(h.hazardId); continue; }
      const tcfg = this.cfg.types[h.type];
      const idle = (now - h.lastObsAt) / 1000;
      const limit = RANK[h.state] >= 3 ? tcfg.ttlS : Math.min(tcfg.ttlS, 120);
      if (idle > limit) { this._transition(h, h.state, 'EXPIRED', now, 'system', `no evidence for ${Math.round(idle)}s`); h.resolution = 'no supporting evidence'; this.dirty.add(h.hazardId); this._maybeEmit(h, now, true); continue; }
      this._recompute(h, now, false); // confidence decays with age
    }
    await this.flush();
  }

  /* ------------------------------- operator actions ------------------------------- */
  acknowledge(id, by) {
    const h = this.hazards.get(id); if (!h) return null;
    if (RANK[h.state] < 3) throw Object.assign(new Error('Only corroborated/active hazards can be acknowledged'), { status: 409 });
    if (h.state !== 'ACKNOWLEDGED') { this._transition(h, h.state, 'ACKNOWLEDGED', Date.now(), by); h.acknowledgedBy = by; this.dirty.add(id); this._maybeEmit(h, Date.now(), true); }
    return h;
  }
  resolve(id, by, note = 'resolved by operator') {
    const h = this.hazards.get(id); if (!h) return null;
    if (!OPEN.has(h.state)) return h;
    h.resolution = note; h.resolvedBy = by;
    this._transition(h, h.state, 'RESOLVED', Date.now(), by, note); this.dirty.add(id); this._maybeEmit(h, Date.now(), true);
    return h;
  }

  /* ------------------------------- serialisation ------------------------------- */
  summary(h) {
    return {
      id: h.hazardId, type: h.type, state: h.state, lat: +h.lat.toFixed(6), lon: +h.lon.toFixed(6), edgeId: h.edgeId, edgeName: h.edgeName, zone: h.zone,
      severity: +h.severity.toFixed(2), confidence: +h.confidence.toFixed(3), vehicles: h.vehicleCount, rev: h.rev,
      firstSeenAt: h.firstSeenAt, lastObsAt: h.lastObsAt, corroboratedAt: h.corroboratedAt, resolvedAt: h.resolvedAt,
    };
  }
  /** "Why this decision?" — the full reasoning for a hazard, computed from the live evidence. */
  explain(h) {
    const tcfg = this.cfg.types[h.type]; const f = h.factors || computeConfidence([], tcfg, { now: Date.now(), baseWeight: this.cfg.baseWeight });
    const steps = [];
    steps.push(`${h.vehicleCount} independent vehicle(s) reported a "${tcfg.label}" signature within ${tcfg.radiusM} m of the same spot${h.edgeName ? ` (${h.edgeName})` : ''}.`);
    steps.push(`Each report is weighted: base ${this.cfg.baseWeight} × severity × sensor-trust × recency × proximity. Combined as independent witnesses: 1 − Π(1 − w) = ${(f.noisyOr * 100).toFixed(1)}%.`);
    if (f.agreement < 1) steps.push(`Readings differ between vehicles, so confidence is reduced by an agreement factor of ${f.agreement.toFixed(2)}.`);
    if (h.clearPasses > 0) steps.push(`${h.clearPasses} vehicle(s) drove through afterwards without any anomaly: confidence × ${this.cfg.clearPassPenalty}^${h.clearPasses} = ×${f.clearPassFactor.toFixed(2)}.`);
    steps.push(`Final confidence = ${(h.confidence * 100).toFixed(1)}%.`);
    const st = h.state;
    if (st === 'DETECTED') steps.push(`State DETECTED: only one vehicle so far. A single report can never exceed ${(this.cfg.baseWeight * 100).toFixed(0)}% so it is NOT treated as a confirmed hazard.`);
    if (st === 'UNDER_VERIFICATION') steps.push(`State UNDER_VERIFICATION: ≥${this.cfg.underVerificationVehicles} vehicles but still below the corroboration rule (≥${this.cfg.minVehiclesToCorroborate} vehicles AND ≥${this.cfg.corroborateConfidence * 100}% confidence).`);
    if (st === 'CORROBORATED' || st === 'ACTIVE' || st === 'ACKNOWLEDGED') steps.push(`State ${st}: corroboration rule satisfied (≥${this.cfg.minVehiclesToCorroborate} vehicles AND ≥${this.cfg.corroborateConfidence * 100}% confidence)${st === 'ACTIVE' ? `, and confidence ≥ ${this.cfg.activeConfidence * 100}% or ≥${this.cfg.minVehiclesToCorroborate + 2} vehicles → ACTIVE` : ''}. Warnings are sent to approaching vehicles and the router now prices this hazard into route costs.`);
    if (st === 'RESOLVED' || st === 'EXPIRED') steps.push(`State ${st}: ${h.resolution || 'evidence faded'}.`);
    return {
      summary: `${tcfg.label}: ${h.state} at ${(h.confidence * 100).toFixed(0)}% confidence from ${h.vehicleCount} vehicle(s).`,
      steps,
      factors: f.factors,
      formula: 'w_i = 0.45 · severity · trust · 0.5^(age/halfLife) · exp(−d²/2σ²);  C = (1 − Π(1 − w_i)) · agreement · 0.75^clearPasses',
      parameters: { baseWeight: this.cfg.baseWeight, halfLifeS: tcfg.halfLifeS, radiusM: tcfg.radiusM, ttlS: tcfg.ttlS, corroborate: { vehicles: this.cfg.minVehiclesToCorroborate, confidence: this.cfg.corroborateConfidence }, active: this.cfg.activeConfidence },
      routingImpact: { slowFactor: tcfg.slow, penaltyS: tcfg.penalty, note: 'Weighted by hazard state/confidence when RescueGrid prices routes.' },
      statePath: (h.transitions || []).map((t) => ({ from: t.from, to: t.to, at: t.at, by: t.by })),
      isPrediction: false,
      disclaimer: 'Rule-based correlation of simulated vehicle sensor data — not a verified real-world hazard.',
    };
  }
  toDoc(h) {
    return {
      hazardId: h.hazardId, type: h.type, state: h.state, lat: h.lat, lon: h.lon, location: { type: 'Point', coordinates: [h.lon, h.lat] }, edgeId: h.edgeId, edgeName: h.edgeName, zone: h.zone,
      severity: h.severity, confidence: h.confidence, vehicleCount: h.vehicleCount, observationCount: h.observationCount, clearPasses: h.clearPasses,
      firstSeenAt: new Date(h.firstSeenAt), lastObsAt: new Date(h.lastObsAt), corroboratedAt: h.corroboratedAt ? new Date(h.corroboratedAt) : null, resolvedAt: h.resolvedAt ? new Date(h.resolvedAt) : null,
      acknowledgedBy: h.acknowledgedBy || null, resolvedBy: h.resolvedBy || null, resolution: h.resolution || null,
      evidence: [...h.byVehicle.values()].slice(0, 40).map((e) => ({ vehicleId: e.vehicleId, ts: e.ts, severity: +e.severity.toFixed(2), trust: +e.trust.toFixed(2), kind: e.kind })),
      confidenceHistory: h.confidenceHistory, peakConfidence: h.peakConfidence, rev: h.rev, transitions: (h.transitions || []).slice(-30),
    };
  }

  /* ------------------------------- persistence ------------------------------- */
  _bufferObs(o) {
    this.obsBuf.push({ obsId: newId('OB'), kind: o.kind, category: o.category, vehicleId: o.vehicleId, ts: new Date(o.ts), lat: o.lat, lon: o.lon, edgeId: o.edgeId, zone: this.city.zoneOf(o.lat, o.lon), severity: +o.severity.toFixed(2), hazardId: o.hazardId, value: +(o.value || 0).toFixed(3) });
    if (this.obsBuf.length > 20000) this.obsBuf.splice(0, this.obsBuf.length - 20000);
  }
  async flush() {
    if (!this.models) return;
    try {
      if (this.obsBuf.length) { const docs = this.obsBuf.splice(0, 1000); await this.models.RoadObservation.collection.insertMany(docs, { ordered: false }).catch(() => {}); }
      if (this.dirty.size) {
        const ids = [...this.dirty]; this.dirty.clear();
        const ops = ids.map((id) => this.hazards.get(id)).filter(Boolean).map((h) => ({ replaceOne: { filter: { hazardId: h.hazardId }, replacement: this.toDoc(h), upsert: true } }));
        if (ops.length) await this.models.Hazard.collection.bulkWrite(ops, { ordered: false });
      }
    } catch (e) { log.warn('hazard flush failed:', e.message?.slice(0, 100)); }
  }
}
module.exports = { HazardEngine, OPEN, RANK };
