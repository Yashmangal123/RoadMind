'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { config } = require('../helpers');
const { classifyPriority, SUITABILITY, secondaryRequirements } = require('../../src/services/emergencies/priority');
const { scoreUnit, equipmentFactor } = require('../../src/services/dispatch/scoring');
const { canTransition, EMERGENCY_TRANSITIONS, ASSIGNMENT_TRANSITIONS, pathBetween, TERMINAL } = require('../../src/services/emergencies/lifecycle');
const cfg = config.dispatch;

test('priority: severe collision with casualties is P1', () => {
  const r = classifyPriority({ category: 'ROAD_ACCIDENT', severity: 4, casualties: 2 }, cfg);
  assert.strictEqual(r.priority, 'P1'); assert.ok(r.reason.some((x) => /casualties/.test(x)));
});
test('priority: minor breakdown is low priority', () => assert.strictEqual(classifyPriority({ category: 'BREAKDOWN', severity: 1 }, cfg).priority, 'P4'));
test('priority is monotonic in severity and casualties', () => {
  const rank = (p) => ['P1', 'P2', 'P3', 'P4'].indexOf(p);
  for (const category of ['ROAD_ACCIDENT', 'MEDICAL', 'FIRE', 'OBSTRUCTION']) {
    let prev = 9; for (let s = 1; s <= 5; s++) { const r = rank(classifyPriority({ category, severity: s }, cfg).priority); assert.ok(r <= prev, `${category} sev ${s}`); prev = r; }
    assert.ok(rank(classifyPriority({ category, severity: 3, casualties: 3 }, cfg).priority) <= rank(classifyPriority({ category, severity: 3, casualties: 0 }, cfg).priority));
  }
});
test('priority thresholds match the documented P1≥8 / P2≥6 / P3≥4', () => {
  assert.deepStrictEqual(cfg.priorityThresholds, { P1: 8, P2: 6, P3: 4 });
  assert.strictEqual(classifyPriority({ category: 'FIRE', severity: 4 }, cfg).priority, 'P1'); // 4 + 4 = 8
  assert.strictEqual(classifyPriority({ category: 'OBSTRUCTION', severity: 4 }, cfg).priority, 'P2'); // 2 + 4 = 6
});
test('suitability: a fire engine is primary for fire, an ambulance for medical', () => {
  assert.strictEqual(SUITABILITY.FIRE.FIRE_ENGINE, 1); assert.strictEqual(SUITABILITY.MEDICAL.AMBULANCE, 1); assert.strictEqual(SUITABILITY.FIRE.AMBULANCE, undefined);
});
test('severe accidents recommend secondary units', () => assert.ok(secondaryRequirements({ category: 'ROAD_ACCIDENT', severity: 5, casualties: 3 }).length >= 1));

const unit = (o = {}) => ({ etaS: 100, suitability: 1, riskPenaltyS: 0, status: 'AVAILABLE', fuel: 100, ...o });
test('scoring: weights for every priority sum to 1', () => { for (const p of Object.keys(cfg.weights)) assert.ok(Math.abs(Object.values(cfg.weights[p]).reduce((a, b) => a + b, 0) - 1) < 1e-9, p); });
test('scoring: shorter ETA → higher score (all else equal)', () => assert.ok(scoreUnit(unit({ etaS: 60 }), 'P1', cfg).total > scoreUnit(unit({ etaS: 300 }), 'P1', cfg).total));
test('scoring: route risk penalty lowers the score', () => assert.ok(scoreUnit(unit({ riskPenaltyS: 200 }), 'P1', cfg).total < scoreUnit(unit(), 'P1', cfg).total));
test('scoring: poor suitability, low fuel and RETURNING status all lower the score', () => {
  const best = scoreUnit(unit(), 'P2', cfg).total;
  assert.ok(scoreUnit(unit({ suitability: 0.3 }), 'P2', cfg).total < best); assert.ok(scoreUnit(unit({ fuel: 10 }), 'P2', cfg).total < best); assert.ok(scoreUnit(unit({ status: 'RETURNING' }), 'P2', cfg).total < best);
});
test('scoring: a nearer unit whose route crosses a hazard can LOSE to a farther unit with a clear route', () => {
  const near = scoreUnit(unit({ etaS: 120, riskPenaltyS: cfg.riskCapS }), 'P2', cfg); const far = scoreUnit(unit({ etaS: 170, riskPenaltyS: 0 }), 'P2', cfg);
  assert.ok(far.total > near.total, `${far.total} vs ${near.total}`);
});
test('scoring: components are exposed in [0,1] for explanation', () => { const s = scoreUnit(unit(), 'P3', cfg); for (const v of Object.values(s.components)) assert.ok(v >= 0 && v <= 1); });
test('equipment: a BLS ambulance is penalised for severe incidents only', () => {
  assert.ok(equipmentFactor('AMBULANCE', 'BLS', { severity: 5, casualties: 0 }) < 1); assert.strictEqual(equipmentFactor('AMBULANCE', 'BLS', { severity: 2, casualties: 0 }), 1); assert.strictEqual(equipmentFactor('AMBULANCE', 'ALS', { severity: 5, casualties: 3 }), 1);
});

test('lifecycle: legal forward transitions are allowed, skipping and going backwards are not', () => {
  assert.ok(canTransition(EMERGENCY_TRANSITIONS, 'REPORTED', 'TRIAGED')); assert.ok(canTransition(EMERGENCY_TRANSITIONS, 'EN_ROUTE', 'ON_SCENE'));
  assert.ok(!canTransition(EMERGENCY_TRANSITIONS, 'REPORTED', 'RESOLVED')); assert.ok(!canTransition(EMERGENCY_TRANSITIONS, 'ON_SCENE', 'EN_ROUTE')); assert.ok(!canTransition(ASSIGNMENT_TRANSITIONS, 'DISPATCHED', 'ON_SCENE'));
});
test('lifecycle: terminal states have no outgoing transitions; anything active can be cancelled', () => {
  for (const t of TERMINAL) assert.deepStrictEqual(EMERGENCY_TRANSITIONS[t], []);
  for (const s of ['REPORTED', 'TRIAGED', 'ASSIGNED', 'DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE']) assert.ok(canTransition(EMERGENCY_TRANSITIONS, s, 'CANCELLED'), s);
});
test('lifecycle: pathBetween walks every intermediate state', () => assert.deepStrictEqual(pathBetween('TRIAGED', 'DISPATCHED'), ['ASSIGNED', 'DISPATCHED']));
