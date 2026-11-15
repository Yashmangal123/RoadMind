'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { ev } = require('../helpers');
const { validateEvent } = require('../../src/services/telemetry/validator');

const code = (e) => { const r = validateEvent(e); return r.ok ? 'ok' : r.code; };

test('accepts a well-formed telemetry event and normalises it', () => {
  const r = validateEvent(ev({ timestamp: '2026-11-14T10:00:00Z' }));
  assert.strictEqual(r.ok, true); assert.strictEqual(typeof r.ev.ts, 'number'); assert.strictEqual(r.ev.critical, false);
});
test('rejects non-objects and missing identifiers', () => {
  assert.strictEqual(code(null), 'not_object'); assert.strictEqual(code('x'), 'not_object');
  assert.strictEqual(code(ev({ eventId: undefined })), 'bad_eventId');
  assert.strictEqual(code(ev({ eventId: 'has spaces!' })), 'bad_eventId');
  assert.strictEqual(code(ev({ sourceId: '' })), 'bad_sourceId');
  assert.strictEqual(code(ev({ vehicleId: 'a'.repeat(70) })), 'bad_vehicleId');
});
test('rejects bad event types, sequence numbers and timestamps', () => {
  assert.strictEqual(code(ev({ eventType: 'DROP TABLE' })), 'bad_eventType');
  assert.strictEqual(code(ev({ sequenceNumber: -1 })), 'bad_sequence'); assert.strictEqual(code(ev({ sequenceNumber: 1.5 })), 'bad_sequence');
  assert.strictEqual(code(ev({ timestamp: 'not a date' })), 'bad_timestamp'); assert.strictEqual(code(ev({ timestamp: 5 })), 'bad_timestamp');
});
test('rejects out-of-range sensor values', () => {
  assert.strictEqual(code(ev({ payload: { lat: 91 } })), 'bad_position');
  assert.strictEqual(code(ev({ payload: { lon: -181 } })), 'bad_position');
  assert.strictEqual(code(ev({ payload: { speed: -1 } })), 'bad_speed');
  assert.strictEqual(code(ev({ payload: { speed: 301 } })), 'bad_speed');
  assert.strictEqual(code(ev({ payload: { heading: 361 } })), 'bad_heading');
  assert.strictEqual(code(ev({ payload: { temp: 999 } })), 'bad_temp');
  assert.strictEqual(code(ev({ payload: { fuel: 120 } })), 'bad_fuel');
  assert.strictEqual(code(ev({ payload: { lat: NaN } })), 'bad_position');
  assert.strictEqual(code(ev({ payload: { lat: '18.5' } })), 'bad_position');
});
test('marks emergency-grade event types as critical', () => {
  const r = validateEvent(ev({ eventType: 'IMPACT' })); assert.strictEqual(r.ok, true); assert.strictEqual(r.ev.critical, true);
});
