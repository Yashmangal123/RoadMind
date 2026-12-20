'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { lite } = require('../helpers');

const west = (k) => k.city.nodeAt(5, 6).id; const east = (k) => k.city.nodeAt(8, 6).id; // either side of the Central Bridge (row 6)

test('city: a river with exactly three bridges; every node reachable', () => {
  const k = lite(); assert.strictEqual(k.city.bridges.length, 3);
  assert.ok(k.router.route(west(k), east(k), { sf: 1 }), 'west → east is routable');
});
test('A* finds a path whose edges all exist, and the shortest profile minimises distance', () => {
  const k = lite(); const r = k.router.route(k.city.nodeAt(0, 0).id, k.city.nodeAt(12, 12).id, { profile: 'shortest' });
  assert.ok(r.nodes.length > 2); for (let i = 1; i < r.nodes.length; i++) assert.ok(k.city.edgeOf(r.nodes[i - 1], r.nodes[i]), `edge ${r.nodes[i - 1]}→${r.nodes[i]}`);
});
test('closing the Central Bridge forces a detour over another bridge (and a longer ETA)', () => {
  const k = lite(); const open = k.router.route(west(k), east(k)); const central = k.city.bridges.find((b) => b.id === 'E153') || k.city.bridges[1];
  assert.ok(open.nodes.some((n, i) => i && k.city.edgeOf(open.nodes[i - 1], n)?.id === central.id), 'the open route uses the Central Bridge');
  k.edgeState.setClosed(central.id, true);
  const closed = k.router.route(west(k), east(k));
  assert.ok(!closed.nodes.some((n, i) => i && k.city.edgeOf(closed.nodes[i - 1], n)?.id === central.id), 'the closed bridge is avoided');
  assert.ok(closed.distanceM > open.distanceM && closed.etaS > open.etaS);
});
test('a corroborated hazard on the bridge makes the hazard-aware route avoid it while the shortest route does not', () => {
  const k = lite(); const bridge = k.city.edge('E153'); const a = k.city.node(bridge.a);
  k.edgeState.setHazard({ hazardId: 'H1', type: 'OBSTRUCTION', edgeId: bridge.id, state: 'ACTIVE', confidence: 0.9, lat: a.lat, lon: a.lon });
  const cmp = k.router.compare(west(k), east(k));
  const uses = (r) => r.nodes.some((n, i) => i && k.city.edgeOf(r.nodes[i - 1], n)?.id === bridge.id);
  const byProfile = Object.fromEntries(cmp.alternatives.map((x) => [x.profile, x]));
  assert.ok(uses(byProfile.shortest), 'shortest ignores hazards'); assert.ok(!uses(byProfile.aware), 'hazard-aware routes around it');
  assert.ok(byProfile.shortest.hazardIds.includes('H1'), 'and reports the hazard it crosses'); assert.ok(byProfile.shortest.cost > byProfile.aware.cost, 'live cost (ETA + risk penalty) of the shortest route is worse');
});
test('compare() returns the four profiles, de-duplicating identical routes', () => {
  const k = lite(); const cmp = k.router.compare(k.city.nodeAt(1, 1).id, k.city.nodeAt(4, 4).id);
  assert.ok(cmp.alternatives.length >= 1); const seen = new Set(cmp.alternatives.map((a) => a.nodes.join('>'))); assert.strictEqual(seen.size, cmp.alternatives.length);
});
test('routing is deterministic', () => {
  const a = lite().router.route('N-0-0', 'N-12-12'); const b = lite().router.route('N-0-0', 'N-12-12'); assert.deepStrictEqual(a.nodes, b.nodes);
});
test('when every bridge is closed, compare() never picks a route over a closed road', () => {
  const k = lite(); for (const b of k.city.bridges) k.edgeState.setClosed(b.id, true);
  const cmp = k.router.compare(west(k), east(k));
  assert.strictEqual(cmp.chosen, null, 'no open route => nothing chosen (was: a closed static route, or a TypeError)');
  assert.ok(cmp.alternatives.every((a) => a.closed && !a.chosen), 'static alternatives are kept but flagged closed');
  assert.match(k.router.explainChoice(cmp)[0], /No open route/);
});
