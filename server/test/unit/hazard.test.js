'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { lite } = require('../helpers');

// A pothole-signature observation on a fixed spot of one real road segment
function setup() {
  const k = lite(); const a = k.city.nodeAt(2, 4); const b = k.city.nodeAt(3, 4); const edge = k.city.edgeOf(a.id, b.id);
  const lat = (a.lat + b.lat) / 2; const lon = (a.lon + b.lon) / 2;
  const obs = (vehicleId, now, o = {}) => ({ vehicleId, ts: now, lat, lon, edgeId: edge.id, kind: 'VIBRATION_SPIKE', category: 'POTHOLE', severity: 0.9, value: 0.9, ...o });
  return { ...k, edge, lat, lon, obs };
}

test('a single vehicle only ever produces a DETECTED hazard — never a confirmed one', () => {
  const { hazards, obs } = setup(); const now = Date.now();
  const h = hazards.ingestObservation(obs('V1', now), now);
  assert.strictEqual(h.state, 'DETECTED'); assert.ok(h.confidence < 0.6);
  for (let i = 0; i < 5; i++) hazards.ingestObservation(obs('V1', now + 1000 * (i + 1)), now + 1000 * (i + 1)); // same vehicle repeating itself
  assert.strictEqual(hazards.open().length, 1); assert.strictEqual(hazards.open()[0].byVehicle.size, 1, 'one vehicle counts once');
  assert.strictEqual(hazards.open()[0].state, 'DETECTED');
});
test('progression: DETECTED → UNDER_VERIFICATION → CORROBORATED as independent vehicles agree', () => {
  const { hazards, obs } = setup(); const now = Date.now(); const states = [];
  for (const v of ['V1', 'V2', 'V3', 'V4']) { const h = hazards.ingestObservation(obs(v, now + states.length * 500), now + states.length * 500); states.push(h.state); }
  assert.strictEqual(states[0], 'DETECTED'); assert.strictEqual(states[1], 'UNDER_VERIFICATION');
  assert.ok(['CORROBORATED', 'ACTIVE'].includes(states[2]), `3 vehicles corroborate, got ${states[2]}`);
  const h = hazards.open()[0]; assert.ok(h.confidence >= 0.6); assert.strictEqual(h.vehicleCount, 4);
});
test('nearby observations merge into ONE hazard instead of duplicating it', () => {
  const { hazards, obs } = setup(); const now = Date.now();
  ['V1', 'V2', 'V3'].forEach((v, i) => hazards.ingestObservation(obs(v, now + i * 100, { lat: obs('x', 0).lat + i * 0.00003 }), now + i * 100));
  assert.strictEqual(hazards.open().length, 1);
});
test('far-apart observations create separate hazards', () => {
  const { hazards, obs, city } = setup(); const now = Date.now(); const n = city.nodeAt(10, 10);
  hazards.ingestObservation(obs('V1', now), now); hazards.ingestObservation(obs('V2', now, { lat: n.lat, lon: n.lon, edgeId: null }), now);
  assert.strictEqual(hazards.open().length, 2);
});
test('confidence decays over time and the hazard eventually expires without fresh evidence', async () => {
  const { hazards, obs } = setup(); const t0 = Date.now() - 3600e3; // evidence from an hour ago
  ['V1', 'V2', 'V3'].forEach((v, i) => hazards.ingestObservation(obs(v, t0 + i * 100), t0 + i * 100));
  await hazards.tick();
  const open = hazards.open(); assert.ok(open.length === 0 || open[0].confidence < 0.3, 'stale evidence cannot keep a hazard alive');
});
test('operators can acknowledge and resolve a hazard (audit transitions recorded)', () => {
  const { hazards, obs } = setup(); const now = Date.now();
  ['V1', 'V2', 'V3'].forEach((v, i) => hazards.ingestObservation(obs(v, now + i * 100), now + i * 100));
  const id = hazards.open()[0].hazardId;
  hazards.acknowledge(id, 'dispatcher@x'); assert.strictEqual(hazards.get(id).state, 'ACKNOWLEDGED');
  hazards.resolve(id, 'dispatcher@x', 'cleared'); assert.strictEqual(hazards.get(id).state, 'RESOLVED');
  assert.ok(hazards.get(id).transitions.length >= 3); assert.strictEqual(hazards.open().length, 0);
});
test('explanation exposes steps, factors and the formula', () => {
  const { hazards, obs } = setup(); const now = Date.now();
  ['V1', 'V2', 'V3'].forEach((v, i) => hazards.ingestObservation(obs(v, now + i * 100), now + i * 100));
  const ex = hazards.explain(hazards.open()[0]);
  assert.ok(ex.steps.length >= 3); assert.strictEqual(ex.factors.length, 3); assert.match(ex.formula, /1 − Π/); assert.strictEqual(ex.isPrediction, false);
});
test('a vehicle that keeps reporting uncorroborated hazards loses sensor trust', () => {
  const { hazards, obs, city } = setup(); const t0 = Date.now(); const before = hazards.trust('LIAR');
  for (let i = 0; i < 12; i++) { const n = city.nodeAt(i % 13, 12 - (i % 13)); const t = t0 + i * 1000; hazards.ingestObservation(obs('LIAR', t, { lat: n.lat, lon: n.lon, edgeId: null }), t); }
  assert.ok(hazards.trust('LIAR') <= before, 'trust must not increase for isolated reports');
});
