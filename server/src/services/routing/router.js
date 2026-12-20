'use strict';
/**
 * Explainable road router: A* over the city graph with configurable, documented edge costs.
 *
 * Edge traversal TIME (seconds) for a vehicle with speed multiplier `sf` (1 = normal traffic,
 * 1.3 = emergency lights & sirens):
 *
 *   free      = length / (limit * sf)
 *   congested = length / (limit * sf * trafficFactor)             trafficFactor in (0.08..1]
 *   hazarded  = length / (limit * sf * trafficFactor * hazardSlow) hazardSlow in (0.05..1]
 *
 * plus per-junction signal delay (normal 4 s; emergency corridor 1 s).
 *
 * Edge COST used by the search for the hazard-aware profile:
 *
 *   cost = hazarded_time + lambda * hazardRiskPenaltySeconds
 *
 * Profiles ("what kind of navigator are you?"):
 *   shortest : geometric distance only            (ignores live data)       -> naive baseline
 *   fastest  : free-flow time                     (static navigation app)   -> naive baseline
 *   aware    : live traffic + hazards + lambda=1  (RescueGrid default)
 *   lowrisk  : live traffic + hazards + lambda=3  (avoid anything dodgy)
 *
 * Every candidate path is then re-evaluated with the SAME live-condition model, so the UI can
 * honestly show "the shortest path would take 311 s (obstruction on Central Bridge), the
 * chosen path takes 204 s".
 */
class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(k, v) { const a = this.a; a.push([k, v]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a; const top = a[0]; const last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { let l = 2 * i + 1; const r = l + 1; if (l >= a.length) break; if (r < a.length && a[r][0] < a[l][0]) l = r; if (a[i][0] <= a[l][0]) break; [a[i], a[l]] = [a[l], a[i]]; i = l; } } return top; }
}

const PROFILES = {
  shortest: { label: 'Shortest distance', dynamic: false, metric: 'distance', lambda: 0 },
  fastest: { label: 'Fastest (static map)', dynamic: false, metric: 'time', lambda: 0 },
  aware: { label: 'Hazard-aware (RescueGrid)', dynamic: true, metric: 'time', lambda: 1 },
  lowrisk: { label: 'Lowest risk', dynamic: true, metric: 'time', lambda: 3 },
};

class Router {
  constructor(city, edgeState) {
    this.city = city; this.edgeState = edgeState;
    this.vmax = Math.max(...city.edges.map((e) => e.limit));
  }

  signalDelay(nodeId, sf, corridor) {
    const n = this.city.node(nodeId);
    if (!n || !n.signal) return 0;
    return corridor ? 1 : 4;
  }

  /** Time (s) to traverse an edge under the requested view of the world. */
  edgeTime(edge, sf, dynamic) {
    const base = edge.lenM / (edge.limit * sf);
    if (!dynamic) return base;
    const tf = this.edgeState.trafficFactor(edge.id);
    const hz = this.edgeState.hazardEffect(edge.id);
    return base / (tf * hz.slow);
  }

  /** Detailed, explainable evaluation of a node path under current live conditions. */
  evaluate(nodes, { sf = 1, corridor = false, startOffsetS = 0 } = {}) {
    const segs = []; let dist = 0; let free = 0; let cong = 0; let haz = 0; let risk = 0; let signal = 0;
    const hazardIds = new Set(); let closed = false;
    for (let k = 0; k < nodes.length - 1; k++) {
      const e = this.city.edgeOf(nodes[k], nodes[k + 1]);
      if (!e) return null;
      const f = e.lenM / (e.limit * sf);
      const tf = this.edgeState.trafficFactor(e.id);
      const hz = this.edgeState.hazardEffect(e.id);
      const withCong = f / tf; const withAll = withCong / hz.slow;
      if (this.edgeState.closed.has(e.id)) closed = true;
      free += f; cong += withCong - f; haz += withAll - withCong; risk += hz.penalty; dist += e.lenM;
      hz.ids.forEach((id) => hazardIds.add(id));
      segs.push({ edgeId: e.id, name: e.name, lenM: Math.round(e.lenM), timeS: +withAll.toFixed(1), congestion: +(1 - tf).toFixed(2), hazardIds: hz.ids });
      if (k + 1 < nodes.length - 1) signal += this.signalDelay(nodes[k + 1], sf, corridor);
    }
    const etaS = startOffsetS + free + cong + haz + signal;
    return {
      nodes, distanceM: Math.round(dist), etaS: +etaS.toFixed(1), riskPenaltyS: +risk.toFixed(1), closed,
      breakdown: { freeFlowS: +free.toFixed(1), congestionDelayS: +cong.toFixed(1), hazardDelayS: +haz.toFixed(1), signalDelayS: +signal.toFixed(1), startOffsetS: +startOffsetS.toFixed(1) },
      hazardIds: [...hazardIds], segments: segs,
    };
  }

  /** A* shortest path. Returns node id list or null. */
  search(from, to, profileName = 'aware', { sf = 1 } = {}) {
    const prof = PROFILES[profileName] || PROFILES.aware;
    if (from === to) return [from];
    const city = this.city; const goal = city.node(to);
    const h = (id) => {
      const n = city.node(id); const dx = (n.lat - goal.lat) * 111320; const dy = (n.lon - goal.lon) * 111320 * Math.cos((goal.lat * Math.PI) / 180);
      const d = Math.sqrt(dx * dx + dy * dy);
      return prof.metric === 'distance' ? d : d / (this.vmax * sf);
    };
    const g = new Map([[from, 0]]); const prev = new Map(); const open = new MinHeap(); open.push(h(from), from); const done = new Set();
    while (open.size) {
      const [, cur] = open.pop();
      if (done.has(cur)) continue; done.add(cur);
      if (cur === to) { const path = [to]; let c = to; while (prev.has(c)) { c = prev.get(c); path.push(c); } return path.reverse(); }
      for (const { to: nxt, edgeId } of city.adjacency.get(cur)) {
        if (done.has(nxt)) continue;
        const e = city.edge(edgeId);
        if (prof.dynamic && this.edgeState.closed.has(edgeId)) continue;
        let c;
        if (prof.metric === 'distance') c = e.lenM;
        else if (!prof.dynamic) c = this.edgeTime(e, sf, false);
        else c = this.edgeTime(e, sf, true) + prof.lambda * this.edgeState.hazardEffect(edgeId).penalty + this.signalDelay(nxt, sf, false) * 0.5;
        const ng = g.get(cur) + c;
        if (ng < (g.get(nxt) ?? Infinity)) { g.set(nxt, ng); prev.set(nxt, cur); open.push(ng + h(nxt), nxt); }
      }
    }
    return null;
  }

  /**
   * Compute the chosen route plus explained alternatives, each evaluated under live conditions.
   * `startOffsetS` is time already needed to reach `from` (e.g. finish the current edge).
   */
  compare(from, to, { sf = 1, corridor = false, startOffsetS = 0, profiles = ['aware', 'shortest', 'fastest', 'lowrisk'] } = {}) {
    const out = []; const seen = new Map();
    for (const p of profiles) {
      const nodes = this.search(from, to, p, { sf });
      if (!nodes) continue;
      const key = nodes.join('>');
      if (seen.has(key)) { seen.get(key).profiles.push(p); continue; }
      const ev = this.evaluate(nodes, { sf, corridor, startOffsetS });
      if (!ev) continue;
      const alt = { profile: p, profiles: [p], label: PROFILES[p].label, ...ev };
      // Comparable cost: ETA plus risk penalty (lambda = 1 for comparison)
      alt.cost = +(ev.etaS + ev.riskPenaltyS).toFixed(1);
      seen.set(key, alt); out.push(alt);
    }
    out.sort((a, b) => a.cost - b.cost);
    // Only an OPEN route may be chosen. The static profiles ignore closures, so when no
    // hazard-aware route exists their paths may cross a closed road: keep them as
    // (explained) alternatives, but never dispatch along them.
    const chosen = out.find((r) => r.profiles.includes('aware')) || out.find((r) => !r.closed) || null;
    if (chosen) chosen.chosen = true;
    return { chosen, alternatives: out };
  }

  /** Convenience: chosen hazard-aware route only. */
  route(from, to, opts = {}) {
    const nodes = this.search(from, to, opts.profile || 'aware', { sf: opts.sf || 1 });
    if (!nodes) return null;
    return this.evaluate(nodes, opts);
  }

  /** Human-readable reason why alt route X was (not) chosen, used by "Why this decision?". */
  explainChoice(cmp) {
    const { chosen, alternatives } = cmp; const lines = [];
    if (!chosen) return ['No open route exists to the destination under current closures.'];
    const shortest = alternatives.find((a) => a.profiles.includes('shortest'));
    if (shortest && shortest !== chosen) {
      const saved = shortest.cost - chosen.cost;
      const why = [];
      if (shortest.hazardIds.length) why.push(`${shortest.hazardIds.length} hazard(s) on the shortest path`);
      if (shortest.breakdown.congestionDelayS > 5) why.push(`+${Math.round(shortest.breakdown.congestionDelayS)} s congestion`);
      if (shortest.breakdown.hazardDelayS > 5) why.push(`+${Math.round(shortest.breakdown.hazardDelayS)} s hazard slowdown`);
      lines.push(`The shortest path (${shortest.distanceM} m) was rejected: it would cost ${shortest.cost} s-equivalent vs ${chosen.cost} s for the chosen route${why.length ? ` because of ${why.join(', ')}` : ''}.`);
      lines.push(`Chosen route is ${chosen.distanceM - shortest.distanceM >= 0 ? '+' : ''}${chosen.distanceM - shortest.distanceM} m in distance but ${saved > 0 ? Math.round(saved) + ' s cheaper' : 'comparable'} once live conditions are priced in.`);
    } else if (shortest) {
      lines.push('The shortest path is also the best path under current conditions: no hazard or congestion changes the ranking.');
    }
    return lines;
  }
}
module.exports = { Router, PROFILES, MinHeap };
