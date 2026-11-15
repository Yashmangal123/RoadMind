'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { boot, until, sleep } = require('./harness');

let h;
test.before(async () => { h = await boot(); });
test.after(async () => { if (h) await h.close(); });
const need = (t) => { if (!h) { t.skip('no MongoDB reachable (set TEST_MONGO_URI)'); return false; } return true; };
const ZONES = []; for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) ZONES.push(`zone:Z-${x}-${y}`);
let seq = 1000;
const ev = (vehicleId, lat, lon, o = {}) => ({ eventId: `sk-${vehicleId}-${++seq}`, sourceId: 'sim-gw', vehicleId, eventType: 'TELEMETRY', timestamp: Date.now(), sequenceNumber: seq, payload: { lat, lon, speed: 42, heading: 90, ...o } });

test('the handshake requires a valid JWT', async (t) => {
  if (!need(t)) return;
  await assert.rejects(h.connect(undefined), /auth|token|unauthor/i); await assert.rejects(h.connect('not.a.jwt'), /auth|token|invalid|unauthor/i);
  const s = await h.connect(await h.tokens.admin()); assert.ok(s.connected);
});
test('server-side room authorization: allowed rooms joined, forbidden and malformed rooms denied', async (t) => {
  if (!need(t)) return;
  const admin = await h.connect(await h.tokens.admin()); const a = await h.subscribe(admin, ['city:overview', 'dispatch:operations', 'metrics:live', ...ZONES, 'admin:secrets', 'fleet:../../x']);
  assert.strictEqual(a.joined.length, 3 + 16); assert.deepStrictEqual(a.denied.map((d) => d.room ?? d).sort(), ['admin:secrets', 'fleet:../../x'].sort());
  const fleet = await h.connect(await h.tokens.fleet()); const f = await h.subscribe(fleet, ['dispatch:operations', 'metrics:live', 'zone:Z-1-1', 'fleet:FLEET-QUICKDROP', 'fleet:FLEET-PRIVATE', 'vehicle:CAR-001']);
  assert.deepStrictEqual(f.joined.sort(), ['fleet:FLEET-QUICKDROP'], 'a fleet manager may only join their own fleet room'); assert.strictEqual(f.denied.length, 5);
  const resp = await h.connect(await h.tokens.responder()); const r = await h.subscribe(resp, ['responder:AMB-01', 'vehicle:AMB-01', 'responder:AMB-02', 'dispatch:operations', 'zone:Z-0-0']);
  assert.deepStrictEqual(r.joined.sort(), ['responder:AMB-01', 'vehicle:AMB-01']); assert.strictEqual(r.denied.length, 3);
  const obs = await h.connect(await h.tokens.observer()); const o = await h.subscribe(obs, ['dispatch:operations', 'zone:Z-0-0', 'responder:AMB-01']);
  assert.deepStrictEqual(o.joined.sort(), ['dispatch:operations', 'zone:Z-0-0'], 'observers are read-only staff but cannot join private responder rooms');
});
test('live delivery: telemetry reaches the right rooms in compact array rows; other fleets are isolated', async (t) => {
  if (!need(t)) return; const n = h.ctx.city.nodeAt(3, 3);
  const admin = await h.connect(await h.tokens.admin()); const fleet = await h.connect(await h.tokens.fleet());
  const zoneRows = []; const fleetRows = [];
  admin.on('vehicle:positions', (m) => zoneRows.push(...m.r)); fleet.on('telemetry:batch', (m) => fleetRows.push(...m.r));
  await h.subscribe(admin, ZONES); await h.subscribe(fleet, ['fleet:FLEET-QUICKDROP', 'fleet:FLEET-PRIVATE']);
  const dels = h.ctx.registry.all(); const del = [...dels].find((v) => v.fleetId === 'FLEET-QUICKDROP').vehicleId; const car = [...h.ctx.registry.all()].find((v) => v.fleetId === 'FLEET-PRIVATE').vehicleId;
  h.ctx.pipeline.submit([ev(del, n.lat, n.lon, { speed: 61 }), ev(car, n.lat + 0.0001, n.lon + 0.0001, { speed: 29 })], { internal: true });
  assert.ok(await until(() => zoneRows.some((r) => r[0] === del) && zoneRows.some((r) => r[0] === car), 5000), 'staff see both vehicles via zone rooms');
  const row = zoneRows.find((r) => r[0] === del); assert.strictEqual(row.length, 8, 'compact row [id,lat,lon,speed,heading,status,seq,kind]'); assert.strictEqual(row[3], 61);
  assert.ok(await until(() => fleetRows.some((r) => r[0] === del), 5000), 'the QUICKDROP manager sees their own fleet');
  await sleep(600); assert.ok(!fleetRows.some((r) => r[0] === car), 'and never receives another fleet’s vehicles');
});
test('subscribe snapshots: a late joiner gets current state immediately (historical + live reconciliation basis)', async (t) => {
  if (!need(t)) return; const s = await h.connect(await h.tokens.admin()); const ack = await h.subscribe(s, ['city:overview', 'dispatch:operations', 'zone:Z-1-1', 'zone:Z-2-2']);
  assert.ok(ack.snapshots['city:overview'].overview.vehicles > 100); assert.ok(Array.isArray(ack.snapshots['dispatch:operations'].units) && ack.snapshots['dispatch:operations'].units.length >= 10);
  const rows = Object.values(ack.snapshots).filter((x) => x.r && x.z).flatMap((x) => x.r); assert.ok(rows.length > 0, 'zone snapshots include vehicles');
  for (const r of rows.slice(0, 20)) { assert.strictEqual(typeof r[1], 'number'); assert.ok(Number.isInteger(r[6]), 'sequence is carried so clients can drop stale rows'); }
});
test('hazard detections are broadcast to the city overview room', async (t) => {
  if (!need(t)) return; const s = await h.connect(await h.tokens.observer()); await h.subscribe(s, ['city:overview']); const got = [];
  s.on('hazard:detected', (x) => got.push(x)); s.on('hazard:updated', (x) => got.push(x));
  const n = h.ctx.city.nodeAt(2, 4); const m = h.ctx.city.nodeAt(3, 4); const lat = (n.lat + m.lat) / 2; const lon = (n.lon + m.lon) / 2; const now = Date.now();
  ['V-A', 'V-B', 'V-C'].forEach((v, i) => h.ctx.hazards.ingestObservation({ vehicleId: v, ts: now + i * 50, lat, lon, edgeId: h.ctx.city.edgeOf(n.id, m.id).id, kind: 'VIBRATION_SPIKE', category: 'POTHOLE', severity: 0.9, value: 0.9 }, now + i * 50));
  assert.ok(await until(() => got.some((x) => x.vehicles >= 3), 4000), 'corroborated hazard update delivered');
});
test('clients can report render stats; they appear in server metrics', async (t) => {
  if (!need(t)) return; const s = await h.connect(await h.tokens.admin()); s.emit('client:stats', { fps: 58, msgRate: 120, renderMs: 3.2, dropped: 1, rtt: 12 });
  s.emit('client:stats', 'garbage'); s.emit('client:stats', { fps: 'NaN' });
  assert.ok(await until(async () => (await h.api('GET', '/metrics', { token: await h.tokens.admin() })).data.client.reporting >= 1, 3000));
});
