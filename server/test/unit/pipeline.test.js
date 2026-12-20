'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { lite, ev } = require('../helpers');

const drain = (pipeline) => { while (pipeline.flush()); };

test('duplicate events (same source + eventId) are rejected exactly once', () => {
  const { pipeline } = lite(); const e = ev();
  const r = pipeline.submit([e, { ...e }, { ...e }]);
  assert.strictEqual(r.accepted, 1); assert.strictEqual(r.reasons.duplicate, 2);
});
test('same eventId from a different source is NOT a duplicate', () => {
  const { pipeline } = lite(); const e = ev();
  assert.strictEqual(pipeline.submit([e, { ...e, sourceId: 'other-src' }]).accepted, 2);
});
test('invalid, too-late and future-dated events are rejected with reasons', () => {
  const { pipeline, metrics } = lite();
  const r = pipeline.submit([ev({ payload: { lat: 500 } }), ev({ timestamp: Date.now() - 10 * 60e3 }), ev({ timestamp: Date.now() + 60e3 }), ev()]);
  assert.strictEqual(r.accepted, 1); assert.strictEqual(r.reasons.bad_position, 1); assert.strictEqual(r.reasons.too_late, 1); assert.strictEqual(r.reasons.future_timestamp, 1);
  assert.strictEqual(metrics.snapshot().counters.rejectedTooLate, 1);
});
test('critical events tolerate more lateness than routine telemetry', () => {
  const { pipeline } = lite(); const old = Date.now() - 2 * 60e3; // 2 min: > 60 s routine limit, < 300 s critical limit
  assert.strictEqual(pipeline.submit([ev({ timestamp: old })]).accepted, 0);
  assert.strictEqual(pipeline.submit([ev({ timestamp: old, eventType: 'IMPACT' })]).accepted, 1);
});
test('out-of-order arrival: stale events never overwrite newer state but are still counted', () => {
  const { pipeline, registry, persisted } = lite(); const now = Date.now();
  pipeline.submit([ev({ vehicleId: 'OOO', timestamp: now, sequenceNumber: 10, payload: { speed: 80 } }), ev({ vehicleId: 'OOO', timestamp: now - 3000, sequenceNumber: 9, payload: { speed: 5 } })]);
  drain(pipeline);
  const s = registry.get('OOO'); assert.strictEqual(s.speed, 80); assert.strictEqual(s.seq, 10);
  assert.strictEqual(persisted.length, 2, 'the late event is still persisted for history');
  assert.strictEqual(persisted.filter((p) => p.doc.late).length, 1, 'and flagged as late');
});
test('events arriving in order update state and bump the revision', () => {
  const { pipeline, registry } = lite(); const now = Date.now();
  pipeline.submit([ev({ vehicleId: 'ORD', timestamp: now - 2000, sequenceNumber: 1, payload: { speed: 10 } })]); drain(pipeline);
  const r1 = registry.get('ORD').rev;
  pipeline.submit([ev({ vehicleId: 'ORD', timestamp: now, sequenceNumber: 2, payload: { speed: 20 } })]); drain(pipeline);
  assert.strictEqual(registry.get('ORD').speed, 20); assert.ok(registry.get('ORD').rev > r1);
});
test('per-source rate limiting rejects the excess and reports Retry-After', () => {
  const { pipeline } = lite({ ingest: { sourceRate: { eventsPerSec: 5, burst: 10 } } });
  const r = pipeline.submit(Array.from({ length: 30 }, () => ev()), { sourceId: 'test-src' });
  assert.strictEqual(r.accepted, 10); assert.strictEqual(r.reasons.rate_limited, 20); assert.ok(r.retryAfterMs > 0);
});
test('authenticated source cannot spoof another sourceId', () => {
  const { pipeline } = lite(); const r = pipeline.submit([ev({ sourceId: 'someone-else' })], { sourceId: 'test-src' });
  assert.strictEqual(r.accepted, 0); assert.strictEqual(r.reasons.source_mismatch, 1);
});
test('backpressure: a full queue sheds routine events (counted) but NEVER critical ones', () => {
  const { pipeline, metrics } = lite({ ingest: { maxQueue: 50 } });
  const routine = pipeline.submit(Array.from({ length: 80 }, () => ev()));
  assert.strictEqual(routine.accepted, 50); assert.strictEqual(routine.reasons.queue_full, 30); assert.ok(routine.retryAfterMs > 0);
  assert.strictEqual(pipeline.level, 'SATURATED');
  const critical = pipeline.submit(Array.from({ length: 5 }, () => ev({ eventType: 'IMPACT', payload: { accel: -18 } })));
  assert.strictEqual(critical.accepted, 5, 'critical events bypass the bounded queue');
  assert.strictEqual(metrics.snapshot().counters.rejectedShed, 30);
  drain(pipeline); assert.strictEqual(pipeline.level, 'NORMAL', 'recovers once drained');
});
test('degraded level engages at 70% queue pressure', () => {
  const { pipeline } = lite({ ingest: { maxQueue: 100 } });
  pipeline.submit(Array.from({ length: 75 }, () => ev()));
  assert.strictEqual(pipeline.level, 'DEGRADED');
});
test('critical lane: FIFO, served before routine telemetry, and drains a large backlog fully', () => {
  const { pipeline, persisted } = lite({ ingest: { batchSize: 100000 } }); const now = Date.now();
  pipeline.submit([ev({ vehicleId: 'R', timestamp: now - 10 })]);
  const crit = []; for (let i = 0; i < 6000; i++) crit.push(ev({ vehicleId: `C${i % 50}`, eventType: 'IMPACT', timestamp: now, sequenceNumber: i }));
  assert.strictEqual(pipeline.submit(crit).accepted, 6000);
  assert.strictEqual(pipeline.criticalLength, 6000); assert.strictEqual(pipeline.queueLength, 6001);
  drain(pipeline);
  assert.strictEqual(pipeline.queueLength, 0); assert.strictEqual(pipeline.criticalLength, 0);
  assert.strictEqual(persisted.length, 6001);
  assert.ok(persisted.slice(0, 6000).every((p) => p.critical), 'every critical event is processed before the routine one');
  assert.deepStrictEqual(persisted.slice(0, 5).map((p) => p.doc.seq), [0, 1, 2, 3, 4], 'critical events keep arrival order');
});
