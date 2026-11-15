'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { computeConfidence } = require('../../src/services/intelligence/confidence');
const { config } = require('../helpers');

const type = config.intelligence.types.POTHOLE; const base = config.intelligence.baseWeight;
const now = 1_800_000_000_000;
const e = (o = {}) => ({ vehicleId: 'V' + Math.random(), severity: 1, trust: 1, ts: now, dist: 0, ...o });
const C = (ev, opts = {}) => computeConfidence(ev, type, { now, baseWeight: base, ...opts });

test('no evidence → zero confidence', () => assert.strictEqual(C([]).confidence, 0));
test('a single perfect report can never exceed the base weight (cannot self-confirm)', () => {
  assert.ok(Math.abs(C([e()]).confidence - base) < 1e-9);
  assert.ok(C([e()]).confidence < config.intelligence.corroborateConfidence);
});
test('noisy-OR: independent vehicles combine as 1 − Π(1 − w)', () => {
  const r = C([e(), e(), e()]); const expected = 1 - Math.pow(1 - base, 3);
  assert.ok(Math.abs(r.noisyOr - expected) < 1e-3);
  assert.ok(r.confidence > C([e(), e()]).confidence, 'more witnesses → more confidence');
});
test('three strong, trusted, fresh reports clear the corroboration threshold', () => {
  assert.ok(C([e({ severity: 0.9 }), e({ severity: 0.9 }), e({ severity: 0.9 })]).confidence >= config.intelligence.corroborateConfidence);
  assert.ok(C([e({ severity: 0.9 }), e({ severity: 0.9 })]).confidence < C([e({ severity: 0.9 }), e({ severity: 0.9 }), e({ severity: 0.9 })]).confidence);
});
test('low sensor trust down-weights a report', () => {
  assert.ok(C([e({ trust: 0.2 })]).confidence < C([e({ trust: 1 })]).confidence);
});
test('older reports decay with the hazard half-life', () => {
  const fresh = C([e()]).confidence; const old = C([e({ ts: now - type.halfLifeS * 1000 })]).confidence;
  assert.ok(Math.abs(old - fresh / 2) < 1e-6, 'one half-life halves the weight');
});
test('reports far from the cluster centre contribute less (Gaussian proximity)', () => {
  assert.ok(C([e({ dist: type.radiusM })]).confidence < C([e({ dist: 0 })]).confidence * 0.5);
});
test('vehicles that drove through without any anomaly reduce confidence by 0.75^n', () => {
  const ev = [e(), e(), e()]; const a = C(ev).confidence; const b = C(ev, { clearPasses: 2 }).confidence;
  assert.ok(Math.abs(b - a * 0.5625) < 1e-9);
});
test('disagreeing severities reduce confidence via the agreement factor (max −40%)', () => {
  const agree = C([e({ severity: 0.8 }), e({ severity: 0.8 })]); const split = C([e({ severity: 1 }), e({ severity: 0.2 })]);
  assert.strictEqual(agree.agreement, 1); assert.ok(split.agreement < 1 && split.agreement >= 0.6);
});
test('confidence is always within [0, 1]', () => {
  const huge = C(Array.from({ length: 50 }, () => e())); assert.ok(huge.confidence <= 1 && huge.confidence >= 0);
});
test('every factor is reported per vehicle for explainability', () => {
  const r = C([e({ vehicleId: 'A' }), e({ vehicleId: 'B' })]);
  assert.deepStrictEqual(r.factors.map((f) => f.vehicleId), ['A', 'B']);
  for (const f of r.factors) for (const k of ['severity', 'trust', 'recency', 'proximity', 'weight', 'ageS']) assert.ok(k in f);
});
