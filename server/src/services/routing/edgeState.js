'use strict';
/**
 * Live, mutable condition of every road edge. This is the "belief" the platform holds about
 * the road network and is shared by the simulator, router, risk map and dispatch scoring.
 *
 *   override[e]  - explicit slow-down (scenario congestion / road works), 1 = free flow
 *   measured[e]  - EMA of observed speed/limit ratio from vehicles that drove the edge
 *   closed       - road restrictions (simulation only), cost = Infinity
 *   hazards[e]   - active hazard effects (derived from the collective-intelligence engine)
 */
class EdgeState {
  constructor(city, hazardTypes) {
    this.city = city;
    this.types = hazardTypes;
    this.override = new Map();
    this.measured = new Map();
    this.closed = new Set();
    this.hazards = new Map(); // edgeId -> Map(hazardId -> effect)
    this.hazardEdge = new Map(); // hazardId -> edgeId
    this.version = 0;
  }
  bump() { this.version++; }

  setOverride(edgeId, factor) {
    if (factor == null || factor >= 0.999) this.override.delete(edgeId); else this.override.set(edgeId, factor);
    this.bump();
  }
  clearOverrides() { this.override.clear(); this.closed.clear(); this.bump(); }
  setClosed(edgeId, closed) { if (closed) this.closed.add(edgeId); else this.closed.delete(edgeId); this.bump(); }

  /** EMA update from a vehicle's observed speed ratio on the edge. */
  reportSpeed(edgeId, ratio) {
    const prev = this.measured.get(edgeId) ?? 1;
    this.measured.set(edgeId, prev + 0.15 * (Math.min(1, ratio) - prev));
  }
  /** Measured values relax back to free-flow when no vehicle refreshes them. */
  decay() {
    for (const [k, v] of this.measured) {
      const nv = v + (1 - v) * 0.04;
      if (nv > 0.985) this.measured.delete(k); else this.measured.set(k, nv);
    }
  }

  /** Factor physically experienced by simulated vehicles (explicit overrides only). */
  physicalFactor(edgeId) { return this.override.get(edgeId) ?? 1; }
  /** Factor the router/dispatcher believes (live feed: explicit + measured). */
  trafficFactor(edgeId) {
    return Math.max(0.08, Math.min(this.override.get(edgeId) ?? 1, this.measured.get(edgeId) ?? 1));
  }

  /** Weight with which a hazard in a given state influences routing (belief strength). */
  static hazardWeight(h) {
    switch (h.state) {
      case 'ACTIVE': case 'ACKNOWLEDGED': return 1;
      case 'CORROBORATED': return 0.85;
      case 'UNDER_VERIFICATION': return 0.6 * h.confidence;
      case 'DETECTED': return 0.3 * h.confidence;
      default: return 0;
    }
  }
  setHazard(h) {
    const w = EdgeState.hazardWeight(h);
    const prevEdge = this.hazardEdge.get(h.hazardId);
    if (prevEdge && prevEdge !== h.edgeId) this.clearHazard(h.hazardId);
    if (w <= 0 || !h.edgeId) { this.clearHazard(h.hazardId); return; }
    const t = this.types[h.type] || { slow: 1, penalty: 0 };
    const congestion = h.type === 'CONGESTION';
    if (!this.hazards.has(h.edgeId)) this.hazards.set(h.edgeId, new Map());
    this.hazards.get(h.edgeId).set(h.hazardId, {
      id: h.hazardId, type: h.type, weight: w,
      slow: congestion ? 1 : Math.pow(t.slow, w), // congestion delay is already in measured traffic
      penalty: t.penalty * w, severity: h.severity, confidence: h.confidence,
    });
    this.hazardEdge.set(h.hazardId, h.edgeId);
    this.bump();
  }
  clearHazard(hazardId) {
    const e = this.hazardEdge.get(hazardId);
    if (!e) return;
    const m = this.hazards.get(e); if (m) { m.delete(hazardId); if (!m.size) this.hazards.delete(e); }
    this.hazardEdge.delete(hazardId); this.bump();
  }
  /** Combined hazard effect on an edge. */
  hazardEffect(edgeId) {
    const m = this.hazards.get(edgeId);
    if (!m) return { slow: 1, penalty: 0, ids: [] };
    let slow = 1; let penalty = 0; const ids = [];
    for (const e of m.values()) { slow *= e.slow; penalty += e.penalty; ids.push(e.id); }
    return { slow: Math.max(0.05, slow), penalty, ids };
  }
  /** Per-edge risk 0..1 and congestion 0..1 for the live risk map. */
  edgeRisk(edgeId) {
    const m = this.hazards.get(edgeId); let r = 0;
    if (m) for (const e of m.values()) r = 1 - (1 - r) * (1 - Math.min(1, e.severity * (0.35 + 0.65 * e.weight)));
    return r;
  }
  edgeCongestion(edgeId) { return 1 - this.trafficFactor(edgeId); }
}
module.exports = { EdgeState };
