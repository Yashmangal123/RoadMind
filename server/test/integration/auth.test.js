'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { boot } = require('./harness');

let h;
test.before(async () => { h = await boot(); });
test.after(async () => { if (h) await h.close(); });
const need = (t) => { if (!h) { t.skip('no MongoDB reachable (set TEST_MONGO_URI)'); return false; } return true; };

test('login succeeds with demo credentials and returns the role', async (t) => {
  if (!need(t)) return; const r = await h.api('POST', '/auth/login', { body: { email: 'admin@roadmind.dev', password: 'Admin@123' } });
  assert.strictEqual(r.status, 200); assert.ok(r.data.token); assert.strictEqual(r.data.user.role, 'ADMIN'); assert.strictEqual(r.data.user.passwordHash, undefined, 'never leak the hash');
});
test('wrong password, unknown user and malformed bodies are rejected', async (t) => {
  if (!need(t)) return;
  assert.strictEqual((await h.api('POST', '/auth/login', { body: { email: 'admin@roadmind.dev', password: 'nope' } })).status, 401);
  assert.strictEqual((await h.api('POST', '/auth/login', { body: { email: 'ghost@roadmind.dev', password: 'x' } })).status, 401);
  assert.strictEqual((await h.api('POST', '/auth/login', { body: { email: 'not-an-email', password: 'x' } })).status, 400);
  assert.strictEqual((await h.api('POST', '/auth/login', { body: { email: { $ne: null }, password: { $ne: null } } })).status, 400, 'NoSQL operator injection is rejected by validation');
});
test('protected routes require a valid token', async (t) => {
  if (!need(t)) return;
  assert.strictEqual((await h.api('GET', '/vehicles')).status, 401);
  assert.strictEqual((await h.api('GET', '/vehicles', { token: 'garbage' })).status, 401);
  assert.strictEqual((await h.api('GET', '/vehicles', { token: await h.tokens.observer() })).status, 200);
});
test('RBAC: only dispatch roles can create emergencies; only admins manage users or the simulation', async (t) => {
  if (!need(t)) return; const [obs, disp, adm, fleet, resp] = await Promise.all(['observer', 'dispatcher', 'admin', 'fleet', 'responder'].map((k) => h.tokens[k]()));
  const body = { category: 'MEDICAL', severity: 2, casualties: 0, nodeId: 'N-3-3' };
  assert.strictEqual((await h.api('POST', '/emergencies', { token: obs, body })).status, 403);
  assert.strictEqual((await h.api('POST', '/emergencies', { token: fleet, body })).status, 403);
  assert.strictEqual((await h.api('POST', '/emergencies', { token: resp, body })).status, 403);
  assert.strictEqual((await h.api('POST', '/emergencies', { token: disp, body })).status, 201);
  assert.strictEqual((await h.api('GET', '/users', { token: disp })).status, 403); assert.strictEqual((await h.api('GET', '/users', { token: adm })).status, 200);
  assert.strictEqual((await h.api('POST', '/simulation/reset', { token: disp })).status, 403);
  assert.strictEqual((await h.api('GET', '/metrics', { token: fleet })).status, 403); assert.strictEqual((await h.api('GET', '/metrics', { token: obs })).status, 200);
});
test('fleet managers only see vehicles of their own fleets', async (t) => {
  if (!need(t)) return; const r = await h.api('GET', '/vehicles?limit=300', { token: await h.tokens.fleet() });
  assert.strictEqual(r.status, 200); assert.ok(r.data.vehicles.length > 0);
  assert.ok(r.data.vehicles.every((v) => ['FLEET-QUICKDROP', 'FLEET-LOGISTICS'].includes(v.fleetId)), 'no vehicles from other fleets');
  assert.strictEqual((await h.api('GET', '/vehicles/CAR-001', { token: await h.tokens.fleet() })).status, 404, 'another fleet’s vehicle is not even revealed to exist');
});
test('self-registration is disabled by default; administrators create users', async (t) => {
  if (!need(t)) return;
  assert.strictEqual((await h.api('POST', '/auth/register', { body: { email: 'x@y.dev', name: 'Xavier', password: 'longenough1' } })).status, 403);
  const adm = await h.tokens.admin();
  const c = await h.api('POST', '/users', { token: adm, body: { email: 'new.user@roadmind.dev', name: 'New User', password: 'Sup3rSecret!', role: 'OBSERVER' } });
  assert.strictEqual(c.status, 201); assert.strictEqual((await h.api('POST', '/auth/login', { body: { email: 'new.user@roadmind.dev', password: 'Sup3rSecret!' } })).status, 200);
  assert.strictEqual((await h.api('POST', '/users', { token: adm, body: { email: 'new.user@roadmind.dev', name: 'Dup', password: 'Sup3rSecret!', role: 'OBSERVER' } })).status, 409);
});
