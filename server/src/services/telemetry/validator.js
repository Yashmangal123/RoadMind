'use strict';
/**
 * Hot-path telemetry validator (hand-written: ~10x faster than schema libraries for tens of
 * thousands of events/second). Returns a normalised event or a machine-readable error code.
 *
 * Wire format:
 *  { eventId, sourceId, vehicleId, eventType, timestamp (epoch ms | ISO), sequenceNumber,
 *    payload: { lat, lon, speed(km/h), heading, accel(m/s2), brake(0-1), temp(C), vib(0-1),
 *               fuel(%), status, edgeId?, fleetId?, kind? } }
 */
const EVENT_TYPES = new Set(['TELEMETRY', 'HARSH_BRAKE', 'ROUGH_ROAD', 'IMPACT', 'STATUS_CHANGE', 'SLOW_TRAFFIC', 'EMERGENCY', 'SOS', 'FAULT', 'HEARTBEAT']);
const CRITICAL_TYPES = new Set(['IMPACT', 'EMERGENCY', 'SOS', 'STATUS_CHANGE', 'FAULT']);
const STATUSES = new Set(['IDLE', 'MOVING', 'AVAILABLE', 'DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE', 'RETURNING', 'FAULT', 'OFFLINE']);
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const inRange = (v, lo, hi) => isNum(v) && v >= lo && v <= hi;

/** @returns {{ok:true, ev:object}|{ok:false, code:string, detail:string}} */
function validateEvent(raw) {
  if (!raw || typeof raw !== 'object') return bad('not_object', 'event must be an object');
  const { eventId, sourceId, vehicleId, eventType, sequenceNumber, payload } = raw;
  if (typeof eventId !== 'string' || !ID_RE.test(eventId)) return bad('bad_eventId', 'eventId must match [A-Za-z0-9_.:-]{1,64}');
  if (typeof sourceId !== 'string' || !ID_RE.test(sourceId)) return bad('bad_sourceId', 'sourceId invalid');
  if (typeof vehicleId !== 'string' || !ID_RE.test(vehicleId)) return bad('bad_vehicleId', 'vehicleId invalid');
  if (!EVENT_TYPES.has(eventType)) return bad('bad_eventType', `eventType must be one of ${[...EVENT_TYPES].join(',')}`);
  if (!Number.isInteger(sequenceNumber) || sequenceNumber < 0 || sequenceNumber > 2147483647) return bad('bad_sequence', 'sequenceNumber must be a non-negative int32');
  let ts = raw.timestamp;
  if (typeof ts === 'string') ts = Date.parse(ts);
  if (!isNum(ts) || ts < 1.5e12 || ts > 4.1e12) return bad('bad_timestamp', 'timestamp must be epoch ms or ISO date');
  if (!payload || typeof payload !== 'object') return bad('bad_payload', 'payload required');
  const p = payload;
  if (!inRange(p.lat, -90, 90) || !inRange(p.lon, -180, 180)) return bad('bad_position', 'lat/lon out of range');
  if (!inRange(p.speed, 0, 300)) return bad('bad_speed', 'speed 0..300 km/h');
  if (p.heading != null && !inRange(p.heading, 0, 360)) return bad('bad_heading', 'heading 0..360');
  if (p.accel != null && !inRange(p.accel, -40, 40)) return bad('bad_accel', 'accel -40..40');
  if (p.brake != null && !inRange(p.brake, 0, 1)) return bad('bad_brake', 'brake 0..1');
  if (p.temp != null && !inRange(p.temp, -40, 250)) return bad('bad_temp', 'temp -40..250');
  if (p.vib != null && !inRange(p.vib, 0, 1)) return bad('bad_vib', 'vib 0..1');
  if (p.fuel != null && !inRange(p.fuel, 0, 100)) return bad('bad_fuel', 'fuel 0..100');
  if (p.status != null && !STATUSES.has(p.status)) return bad('bad_status', 'unknown status');
  if (p.edgeId != null && (typeof p.edgeId !== 'string' || p.edgeId.length > 16)) return bad('bad_edge', 'edgeId invalid');
  return {
    ok: true,
    ev: { eventId, sourceId, vehicleId, eventType, ts, seq: sequenceNumber, critical: CRITICAL_TYPES.has(eventType), payload: p },
  };
}
const bad = (code, detail) => ({ ok: false, code, detail });

module.exports = { validateEvent, EVENT_TYPES, CRITICAL_TYPES, STATUSES };
