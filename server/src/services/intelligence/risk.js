'use strict';
/**
 * Live road-segment risk map.
 *
 *   hazardRisk_e  = noisy-OR of  severity · (0.35 + 0.65·beliefWeight)  over hazards on the edge
 *   congestion_e  = 1 − trafficFactor_e   (live measured speed ratio / scenario override)
 *   heat_e        = exponentially-decayed sum of recent anomaly observations on the edge
 *
 *   risk_e = 1 − (1 − hazardRisk_e) · (1 − 0.6·congestion_e) · (1 − min(0.5, 0.12·heat_e))
 *
 * Every class of signal is labelled so the UI never mixes them up:
 *   ANOMALY       risk comes only from unverified (DETECTED / UNDER_VERIFICATION) reports
 *   CORROBORATED  at least one corroborated hazard is present
 *   EMERGING      risk is rising fast (least-squares slope over the last ~60 s) — a HEURISTIC
 *                 extrapolation of the simulated signal. It is NOT an accident probability.
 */
class RiskMap {
  constructor({ city, edgeState, hazardEngine, bus, config }) {
    this.city = city; this.edgeState = edgeState; this.hazards = hazardEngine; this.bus = bus; this.cfg = config;
    this.hist = new Map(); // edgeId -> [{t, r}] last 30 samples (~1 min at 2 s)
    this.last = new Map(); // edgeId -> last emitted tuple
    this.current = new Map();
  }

  /** @returns Array of [edgeId, risk, congestion, trend, kind] for edges whose picture changed (or all). */
  compute(now = Date.now(), all = false) {
    const out = []; const ids = new Set();
    for (const e of this.hazards.byEdge.keys()) ids.add(e);
    for (const e of this.edgeState.measured.keys()) ids.add(e);
    for (const e of this.edgeState.override.keys()) ids.add(e);
    for (const e of this.hazards.heat.keys()) ids.add(e);
    for (const e of this.last.keys()) ids.add(e); // so cleared edges emit a zero
    for (const id of ids) {
      const hz = this.edgeState.edgeRisk(id); const cong = this.edgeState.edgeCongestion(id); const heat = this.hazards.edgeHeat(id, now);
      const risk = 1 - (1 - hz) * (1 - 0.6 * cong) * (1 - Math.min(0.5, 0.12 * heat));
      let h = this.hist.get(id); if (!h) { h = []; this.hist.set(id, h); }
      h.push({ t: now, r: risk }); if (h.length > 30) h.shift();
      const slope = this._slopePerMin(h);
      let kind = 0; // 0 none, 1 anomaly, 2 corroborated, 3 emerging
      const set = this.hazards.byEdge.get(id);
      if (set) for (const hid of set) { const hh = this.hazards.get(hid); if (!hh) continue; if (['CORROBORATED', 'ACTIVE', 'ACKNOWLEDGED'].includes(hh.state)) kind = 2; else if (!kind) kind = 1; }
      if (kind < 2 && slope > 0.12 && risk > 0.08) kind = 3;
      else if (!kind && heat > 0.3) kind = 1;
      const trend = slope > 0.08 ? 1 : slope < -0.08 ? -1 : 0;
      const tuple = [id, +risk.toFixed(2), +cong.toFixed(2), trend, kind];
      this.current.set(id, tuple);
      const l = this.last.get(id);
      const changed = !l || Math.abs(l[1] - tuple[1]) >= 0.03 || Math.abs(l[2] - tuple[2]) >= 0.05 || l[3] !== tuple[3] || l[4] !== tuple[4];
      if (all ? (tuple[1] > 0.01 || tuple[2] > 0.01) : changed) { out.push(tuple); }
      if (changed) this.last.set(id, tuple);
      if (tuple[1] <= 0.01 && tuple[2] <= 0.01 && !set && heat < 0.05) { this.last.delete(id); this.hist.delete(id); this.current.delete(id); }
    }
    return out;
  }
  _slopePerMin(h) {
    if (h.length < 5) return 0;
    const n = h.length; const t0 = h[0].t; let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
    for (const p of h) { const x = (p.t - t0) / 60000; sx += x; sy += p.r; sxx += x * x; sxy += x * p.r; }
    const d = n * sxx - sx * sx; return d === 0 ? 0 : (n * sxy - sx * sy) / d;
  }
  snapshot() { return [...this.current.values()].filter((t) => t[1] > 0.01 || t[2] > 0.01); }

  /** Aggregates for analytics and the KPI bar. */
  indices() {
    const vals = this.snapshot();
    const congested = vals.filter((t) => t[2] > 0.25).length;
    const total = this.city.edges.length;
    const riskIndex = vals.reduce((a, t) => a + t[1], 0) / total;
    return { riskIndex: +riskIndex.toFixed(4), congestionIndex: +(vals.reduce((a, t) => a + t[2], 0) / total).toFixed(4), congestedEdges: congested, riskyEdges: vals.filter((t) => t[1] > 0.3).length, emerging: vals.filter((t) => t[4] === 3).length };
  }
  /** Emerging-risk list with clearly labelled heuristic projection (5 min). */
  emerging() {
    return this.snapshot().filter((t) => t[4] === 3).map((t) => {
      const h = this.hist.get(t[0]); const slope = this._slopePerMin(h || []);
      const e = this.city.edge(t[0]);
      return { edgeId: t[0], name: e?.name, risk: t[1], slopePerMin: +slope.toFixed(3), projected5min: +Math.min(1, t[1] + slope * 5).toFixed(2), label: 'Heuristic extrapolation of simulated signal — not an accident probability' };
    });
  }
}
module.exports = { RiskMap };
