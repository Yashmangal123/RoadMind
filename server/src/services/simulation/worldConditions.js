'use strict';
/**
 * Ground-truth road conditions of the SIMULATED WORLD (potholes, obstructions, crash scenes).
 * The intelligence engine never reads this: it only sees what vehicle telemetry reveals.
 * That separation is what makes the hazard-detection demonstration honest.
 */
const { newId } = require('../../utils/ids');
class WorldConditions {
  constructor(city, edgeState) { this.city = city; this.edgeState = edgeState; this.list = new Map(); this.byEdge = new Map(); }
  add({ type, edgeId, offsetFrac = 0.5, label, durationS = null, impact = false }) {
    const e = this.city.edge(edgeId); if (!e) throw new Error(`unknown edge ${edgeId}`);
    const c = { id: newId('WC'), type, edgeId, offset: e.lenM * offsetFrac, label: label || type, createdAt: Date.now(), expiresAt: durationS ? Date.now() + durationS * 1000 : null, impact };
    this.list.set(c.id, c);
    if (!this.byEdge.has(edgeId)) this.byEdge.set(edgeId, []);
    this.byEdge.get(edgeId).push(c);
    if (type === 'OBSTRUCTION') this.edgeState.setOverride(edgeId, 0.4); // queue forms behind it
    return c;
  }
  remove(id) {
    const c = this.list.get(id); if (!c) return false;
    this.list.delete(id);
    const arr = (this.byEdge.get(c.edgeId) || []).filter((x) => x.id !== id);
    if (arr.length) this.byEdge.set(c.edgeId, arr); else { this.byEdge.delete(c.edgeId); if (c.type === 'OBSTRUCTION') this.edgeState.setOverride(c.edgeId, null); }
    return true;
  }
  forEdge(edgeId) { return this.byEdge.get(edgeId) || []; }
  expire(now = Date.now()) { for (const c of [...this.list.values()]) if (c.expiresAt && now > c.expiresAt) this.remove(c.id); }
  clear() { for (const id of [...this.list.keys()]) this.remove(id); }
  all() { return [...this.list.values()]; }
}
module.exports = { WorldConditions };
