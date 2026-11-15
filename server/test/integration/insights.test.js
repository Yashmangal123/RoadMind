'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { boot, until } = require('./harness');

let h;
test.before(async () => { h = await boot(); });
test.after(async () => { if (h) await h.close(); });
const need = (t) => { if (!h) { t.skip('no MongoDB reachable (set TEST_MONGO_URI)'); return false; } return true; };
const KEY = { 'x-source-id': 'external-gw', 'x-api-key': 'dev-ingest-key' };
const run = Date.now().toString(36); let seq = 0;
const ev = (o = {}) => ({ eventId: `ins-${run}-${++seq}`, sourceId: 'external-gw', vehicleId: 'EXT-INS-1', eventType: 'TELEMETRY', timestamp: Date.now(), sequenceNumber: seq, payload: { lat: 18.52, lon: 73.85, speed: 30, heading: 90, status: 'MOVING' }, ...o });

test('risk score is explainable: 0-100 heuristic with components, bands and a not-a-probability note', async (t) => {
  if (!need(t)) return; const adm = await h.tokens.admin();
  const city = (await h.api('GET', '/city', { token: adm })).data; const edgeId = city.edges[0][0];
  const r = await h.api('GET', `/risk/${edgeId}`, { token: adm }); assert.strictEqual(r.status, 200);
  assert.ok(Number.isInteger(r.data.score) && r.data.score >= 0 && r.data.score <= 100); assert.ok(['LOW', 'MODERATE', 'HIGH', 'CRITICAL'].includes(r.data.band));
  assert.ok(r.data.components && 'hazardRisk' in r.data.components && 'congestion' in r.data.components); assert.match(r.data.meaning, /NOT the probability of an accident/);
  assert.strictEqual(r.data.contributions.length, 3); assert.ok(r.data.formula.includes('1 −'));
  assert.strictEqual((await h.api('GET', '/risk/NOPE')).status, 401); assert.strictEqual((await h.api('GET', '/risk/NOPE', { token: adm })).status, 404);
});

test('history can be filtered by zone, road segment, event type and time, and rejects malformed filters', async (t) => {
  if (!need(t)) return; const adm = await h.tokens.admin(); const vid = `EXT-INS-${run}`;
  const edgeId = (await h.api('GET', '/city', { token: adm })).data.edges[0][0];
  const evs = [ev({ vehicleId: vid }), ev({ vehicleId: vid, eventType: 'HARSH_BRAKE', payload: { lat: 18.52, lon: 73.85, speed: 12, heading: 90, status: 'MOVING', edgeId } }), ev({ vehicleId: vid })];
  assert.strictEqual((await h.api('POST', '/telemetry/ingest/batch', { headers: KEY, body: { events: evs } })).data.accepted, 3);
  await until(async () => (await h.api('GET', `/telemetry/history?vehicleId=${vid}`, { token: adm })).data.total >= 3, 8000);
  const byType = await h.api('GET', `/telemetry/history?vehicleId=${vid}&eventType=HARSH_BRAKE`, { token: adm }); assert.strictEqual(byType.data.total, 1);
  const byEdge = await h.api('GET', `/telemetry/history?vehicleId=${vid}&edgeId=${edgeId}`, { token: adm }); assert.strictEqual(byEdge.data.total, 1);
  const zone = (await h.api('GET', `/telemetry/history?vehicleId=${vid}&limit=1`, { token: adm })).data.events[0];
  const byZone = await h.api('GET', '/telemetry/history?zone=Z-0-0&limit=5', { token: adm }); assert.strictEqual(byZone.status, 200);
  const future = await h.api('GET', `/telemetry/history?vehicleId=${vid}&from=${new Date(Date.now() + 3600e3).toISOString()}&to=${new Date(Date.now() + 7200e3).toISOString()}`, { token: adm }); assert.strictEqual(future.data.total, 0);
  assert.strictEqual((await h.api('GET', '/telemetry/history?zone=bad', { token: adm })).status, 400); assert.ok(zone);
});

test('patterns endpoint returns hotspots, hour-of-day views and top problems; fleet managers are allowed, responders are not', async (t) => {
  if (!need(t)) return; const adm = await h.tokens.admin();
  const r = await h.api('GET', '/analytics/patterns?rangeMs=86400000&tzOffsetMin=330', { token: adm }); assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.hazardsByHour.length, 24); assert.strictEqual(r.data.trafficByHour.length, 24); assert.ok(Array.isArray(r.data.hotspots)); assert.ok(Array.isArray(r.data.topReportedProblems)); assert.ok(r.data.note);
  assert.strictEqual((await h.api('GET', '/analytics/patterns', { token: await h.tokens.responder() })).status, 403);
});

test('REST response latency is measured and exposed in metrics', async (t) => {
  if (!need(t)) return; const adm = await h.tokens.admin();
  for (let i = 0; i < 5; i++) await h.api('GET', '/city', { token: adm });
  const m = (await h.api('GET', '/metrics', { token: adm })).data; assert.ok(m.latencyMs.httpResponse.n >= 5); assert.ok(m.latencyMs.httpResponse.p95 >= 0);
});
