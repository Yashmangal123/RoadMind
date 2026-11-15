'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { boot, until } = require('./harness');

let h; let adm; let obs;
test.before(async () => { h = await boot(); if (h) { adm = await h.tokens.admin(); obs = await h.tokens.observer(); } });
test.after(async () => { if (h) await h.close(); });
const need = (t) => { if (!h) { t.skip('no MongoDB reachable (set TEST_MONGO_URI)'); return false; } return true; };
const create = (body, token = adm) => h.api('POST', '/emergencies', { token, body: { category: 'ROAD_ACCIDENT', severity: 4, casualties: 2, nodeId: 'N-8-6', ...body } });

test('an emergency is created, auto-triaged with a priority and explanation, and persisted', async (t) => {
  if (!need(t)) return; const r = await create();
  assert.strictEqual(r.status, 201); const e = r.data.emergency; assert.strictEqual(e.priority, 'P1'); assert.strictEqual(e.status, 'TRIAGED'); assert.ok(e.recommended?.vehicleId);
  const full = (await h.api('GET', `/emergencies/${e.id}`, { token: adm })).data.emergency;
  assert.ok(full.priorityReason.length >= 3); assert.deepStrictEqual(full.transitions.map((x) => x.to).slice(0, 2), ['REPORTED', 'TRIAGED']); assert.ok(full.transitions.every((x) => x.at && x.by));
  assert.ok(await h.ctx.models.Emergency.findOne({ emergencyId: e.id }).lean(), 'stored in MongoDB');
});
test('validation: bad category, severity and unknown node are rejected', async (t) => {
  if (!need(t)) return;
  assert.strictEqual((await create({ category: 'ALIENS' })).status, 400); assert.strictEqual((await create({ severity: 9 })).status, 400); assert.strictEqual((await create({ nodeId: 'N-99-99' })).status, 400);
});
test('candidates are ranked by score with per-component explanation and a recommendation', async (t) => {
  if (!need(t)) return; const e = (await create({ nodeId: 'N-9-4' })).data.emergency;
  const c = (await h.api('GET', `/dispatch/candidates?emergencyId=${e.id}`, { token: adm })).data;
  assert.ok(c.candidates.length >= 3); const scores = c.candidates.map((x) => x.score); assert.deepStrictEqual([...scores].sort((a, b) => b - a), scores, 'sorted by score');
  assert.strictEqual(c.recommendedId, c.candidates[0].vehicleId); assert.ok(c.reason.length >= 1); for (const k of ['eta', 'suit', 'risk', 'ready']) assert.ok(k in c.candidates[0].components);
  assert.ok(c.candidates.every((x) => ['AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY'].includes(x.kind)), 'only emergency units are candidates');
  assert.ok(c.candidates[0].route.nodes.length >= 2 && c.candidates[0].alternatives.length >= 1, 'route and alternatives included');
});
test('a corroborated hazard on the Central Bridge changes the ranking away from the bridge-crossing unit', async (t) => {
  if (!need(t)) return; const e = (await create({ nodeId: 'N-8-6' })).data.emergency; // east of the river
  const bridge = h.ctx.city.edge('E153'); const a = h.ctx.city.node(bridge.a);
  h.ctx.edgeState.setHazard({ hazardId: 'H-TEST', type: 'OBSTRUCTION', edgeId: bridge.id, state: 'ACTIVE', confidence: 0.95, severity: 0.9, lat: a.lat, lon: a.lon });
  const after = (await h.api('GET', `/dispatch/candidates?emergencyId=${e.id}`, { token: adm })).data;
  const crossing = (cand) => cand.route.nodes.some((n, i) => i && h.ctx.city.edgeOf(cand.route.nodes[i - 1], n)?.id === bridge.id);
  assert.ok(after.candidates.every((c) => !crossing(c) || c.riskPenaltyS > 0), 'any route over the blocked bridge is penalised');
  const west = after.candidates.filter((c) => c.shortestHazards > 0); assert.ok(west.length >= 1, 'some units’ shortest routes cross the hazard'); assert.ok(west.every((c) => c.routeDiffers || c.riskPenaltyS > 0));
  h.ctx.edgeState.clearHazard('H-TEST');
});
test('assignment: dispatcher assigns, duplicates and illegal transitions are rejected, observers cannot', async (t) => {
  if (!need(t)) return; const e = (await create({ nodeId: 'N-4-9' })).data.emergency; const c = (await h.api('GET', `/dispatch/candidates?emergencyId=${e.id}`, { token: adm })).data;
  assert.strictEqual((await h.api('POST', '/dispatch/assign', { token: obs, body: { emergencyId: e.id, vehicleId: c.recommendedId } })).status, 403);
  const ok = await h.api('POST', '/dispatch/assign', { token: adm, body: { emergencyId: e.id, vehicleId: c.recommendedId } });
  assert.strictEqual(ok.status, 201); assert.strictEqual(ok.data.assignment.status, 'DISPATCHED'); assert.strictEqual(ok.data.assignment.recommended, true);
  assert.strictEqual((await h.api('POST', '/dispatch/assign', { token: adm, body: { emergencyId: e.id, vehicleId: c.recommendedId } })).status, 409, 'unit already assigned');
  const aid = ok.data.assignment.id;
  assert.strictEqual((await h.api('PATCH', `/dispatch/${aid}/status`, { token: adm, body: { status: 'RESOLVED' } })).status, 409, 'cannot skip straight to RESOLVED');
  assert.strictEqual((await h.api('PATCH', `/dispatch/${aid}/status`, { token: adm, body: { status: 'ACKNOWLEDGED' } })).status, 200);
  assert.strictEqual((await h.api('PATCH', `/dispatch/${aid}/status`, { token: adm, body: { status: 'EN_ROUTE' } })).status, 200);
  const em = (await h.api('GET', `/emergencies/${e.id}`, { token: adm })).data.emergency; assert.strictEqual(em.status, 'EN_ROUTE');
  assert.ok(await until(async () => (await h.ctx.models.DispatchAssignment.findOne({ assignmentId: aid }).lean())?.status === 'EN_ROUTE', 3000), 'assignment persisted');
});
test('overriding the recommendation is allowed and recorded with a reason', async (t) => {
  if (!need(t)) return; const e = (await create({ nodeId: 'N-2-11', category: 'MEDICAL', severity: 3, casualties: 1 })).data.emergency; const c = (await h.api('GET', `/dispatch/candidates?emergencyId=${e.id}`, { token: adm })).data;
  const other = c.candidates.find((x) => x.vehicleId !== c.recommendedId && x.kind === 'AMBULANCE') || c.candidates[1];
  const r = await h.api('POST', '/dispatch/assign', { token: adm, body: { emergencyId: e.id, vehicleId: other.vehicleId, overrideReason: 'Crew is closer to the hospital' } });
  assert.strictEqual(r.status, 201); assert.strictEqual(r.data.assignment.override, true); assert.strictEqual(r.data.assignment.overrideReason, 'Crew is closer to the hospital');
});
test('cancelling an emergency cancels its assignments and frees the unit', async (t) => {
  if (!need(t)) return; const e = (await create({ nodeId: 'N-10-9' })).data.emergency; const c = (await h.api('GET', `/dispatch/candidates?emergencyId=${e.id}`, { token: adm })).data;
  const a = (await h.api('POST', '/dispatch/assign', { token: adm, body: { emergencyId: e.id, vehicleId: c.recommendedId } })).data.assignment;
  const cancel = await h.api('PATCH', `/emergencies/${e.id}/status`, { token: adm, body: { status: 'CANCELLED' } }); assert.strictEqual(cancel.status, 200);
  const as = (await h.api('GET', `/dispatch/assignments?emergencyId=${e.id}`, { token: adm })).data.assignments.find((x) => x.id === a.id); assert.strictEqual(as.status, 'CANCELLED');
  assert.strictEqual((await h.api('PATCH', `/emergencies/${e.id}/status`, { token: adm, body: { status: 'TRIAGED' } })).status, 409, 'terminal states are final');
});
test('a responder can only act on their own unit’s assignment', async (t) => {
  if (!need(t)) return; const e = (await create({ nodeId: 'N-5-5' })).data.emergency;
  const r = await h.api('POST', '/dispatch/assign', { token: adm, body: { emergencyId: e.id, vehicleId: 'AMB-02' } }); assert.strictEqual(r.status, 201);
  const resp = await h.tokens.responder(); // linked to AMB-01
  assert.strictEqual((await h.api('PATCH', `/dispatch/${r.data.assignment.id}/status`, { token: resp, body: { status: 'ACKNOWLEDGED' } })).status, 403);
});
