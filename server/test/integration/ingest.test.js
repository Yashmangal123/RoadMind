'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { boot, until } = require('./harness');

let h;
test.before(async () => { h = await boot(); });
test.after(async () => { if (h) await h.close(); });
const need = (t) => { if (!h) { t.skip('no MongoDB reachable (set TEST_MONGO_URI)'); return false; } return true; };
const KEY = { 'x-source-id': 'external-gw', 'x-api-key': 'dev-ingest-key' };
let seq = 0; const run = Date.now().toString(36);
const mk = (o = {}) => ({ eventId: `it-${run}-${++seq}`, sourceId: 'external-gw', vehicleId: 'EXT-IT-1', eventType: 'TELEMETRY', timestamp: Date.now(), sequenceNumber: seq, payload: { lat: 18.52, lon: 73.85, speed: 33, heading: 90, ...(o.payload || {}) }, ...o, ...(o.payload ? { payload: { lat: 18.52, lon: 73.85, speed: 33, heading: 90, ...o.payload } } : {}) });

test('ingestion requires credentials; wrong key rejected', async (t) => {
  if (!need(t)) return;
  assert.strictEqual((await h.api('POST', '/telemetry/ingest', { body: mk() })).status, 401);
  assert.strictEqual((await h.api('POST', '/telemetry/ingest', { body: mk(), headers: { 'x-source-id': 'external-gw', 'x-api-key': 'wrong' } })).status, 401);
  assert.strictEqual((await h.api('POST', '/telemetry/ingest', { body: mk(), token: await h.tokens.observer() })).status, 403);
});
test('single and batch ingest: valid accepted, duplicates and invalid rejected with reasons', async (t) => {
  if (!need(t)) return; const e = mk();
  const one = await h.api('POST', '/telemetry/ingest', { body: e, headers: KEY }); assert.strictEqual(one.status, 202); assert.strictEqual(one.data.accepted, 1);
  const batch = await h.api('POST', '/telemetry/ingest/batch', { headers: KEY, body: { events: [e, mk(), mk({ payload: { lat: 999 } }), mk({ eventType: 'NOPE' }), 'junk'] } });
  assert.strictEqual(batch.status, 202); assert.strictEqual(batch.data.accepted, 1); assert.strictEqual(batch.data.reasons.duplicate, 1);
  assert.strictEqual(batch.data.reasons.bad_position, 1); assert.strictEqual(batch.data.reasons.bad_eventType, 1); assert.strictEqual(batch.data.reasons.not_object, 1);
});
test('malformed bodies and oversized batches get 400 / 413', async (t) => {
  if (!need(t)) return;
  assert.strictEqual((await h.api('POST', '/telemetry/ingest/batch', { headers: KEY, body: { nope: 1 } })).status, 400);
  assert.strictEqual((await h.api('POST', '/telemetry/ingest/batch', { headers: KEY, body: { events: [] } })).status, 400);
  assert.strictEqual((await h.api('POST', '/telemetry/ingest/batch', { headers: KEY, body: { events: Array.from({ length: h.ctx.config.ingest.maxBatchEvents + 1 }, () => mk()) } })).status, 413);
});
test('source spoofing: an authenticated source is stamped with its own sourceId', async (t) => {
  if (!need(t)) return; const e = mk({ sourceId: 'victim-source' });
  const r = await h.api('POST', '/telemetry/ingest', { body: e, headers: KEY }); assert.strictEqual(r.status, 202); assert.strictEqual(r.data.accepted, 1);
  await h.ctx.pipeline.drain();
  const doc = await h.ctx.models.TelemetryEvent.findOne({ eventId: e.eventId }).lean(); assert.strictEqual(doc.sourceId, 'external-gw');
});
test('persistence + history: accepted events reach MongoDB, are ordered, and are paginated', async (t) => {
  if (!need(t)) return; const vid = `EXT-HIST-${run}`; const now = Date.now();
  const events = Array.from({ length: 25 }, (_, i) => mk({ vehicleId: vid, timestamp: now - (25 - i) * 1000, sequenceNumber: i + 1 }));
  const r = await h.api('POST', '/telemetry/ingest/batch', { headers: KEY, body: { events } }); assert.strictEqual(r.data.accepted, 25);
  await h.ctx.pipeline.drain();
  const adm = await h.tokens.admin();
  const page1 = await h.api('GET', `/vehicles/${vid}/history?limit=10`, { token: adm });
  assert.strictEqual(page1.status, 200); assert.strictEqual(page1.data.total, 25); assert.strictEqual(page1.data.count, 10);
  const ts = page1.data.events.map((x) => x.ts); assert.deepStrictEqual([...ts].sort((a, b) => b - a), ts, 'newest first');
  const page2 = await h.api('GET', `/vehicles/${vid}/history?limit=10&skip=10`, { token: adm });
  const ids = new Set([...page1.data.events, ...page2.data.events].map((x) => x.eventId)); assert.strictEqual(ids.size, 20, 'pages do not overlap');
  const gen = await h.api('GET', `/telemetry/history?vehicleId=${vid}&limit=5`, { token: adm }); assert.strictEqual(gen.status, 200); assert.ok(gen.data.events.length <= 5);
});
test('the database unique index blocks duplicate (sourceId,eventId) even if the in-memory dedupe cache is cleared', async (t) => {
  if (!need(t)) return; const e = mk({ vehicleId: `EXT-DUP-${run}` });
  await h.api('POST', '/telemetry/ingest', { body: e, headers: KEY }); await h.ctx.pipeline.drain();
  h.ctx.pipeline.seen.clear(); // simulate a restart / cache eviction
  const again = await h.api('POST', '/telemetry/ingest', { body: e, headers: KEY }); assert.strictEqual(again.data.accepted, 1, 'cache no longer knows it');
  await h.ctx.pipeline.drain();
  assert.strictEqual(await h.ctx.models.TelemetryEvent.countDocuments({ eventId: e.eventId }), 1, 'but only one document exists');
});
test('out-of-order ingest never regresses the live vehicle state', async (t) => {
  if (!need(t)) return; const vid = `EXT-OOO-${run}`; const now = Date.now();
  await h.api('POST', '/telemetry/ingest/batch', { headers: KEY, body: { events: [mk({ vehicleId: vid, timestamp: now, sequenceNumber: 50, payload: { speed: 90 } }), mk({ vehicleId: vid, timestamp: now - 5000, sequenceNumber: 49, payload: { speed: 3 } })] } });
  await h.ctx.pipeline.drain(); const v = await h.api('GET', `/vehicles/${vid}`, { token: await h.tokens.admin() });
  assert.strictEqual(v.data.vehicle.speed, 90); assert.strictEqual(v.data.vehicle.seq, 50);
});
test('metrics reflect real traffic (counters, rejections, latency samples)', async (t) => {
  if (!need(t)) return; const m = (await h.api('GET', '/metrics', { token: await h.tokens.admin() })).data;
  assert.ok(m.counters.processed >= 30); assert.ok(m.counters.rejectedDuplicate >= 1); assert.ok(m.counters.rejectedInvalid >= 3); assert.ok(m.latencyMs.processing.n > 0);
});
test('health endpoint reports database and pipeline status without authentication', async (t) => {
  if (!need(t)) return; const r = await h.api('GET', '/health'); assert.strictEqual(r.status, 200); assert.strictEqual(r.data.db, 'connected'); assert.ok('pressure' in r.data);
});
