'use strict';
/**
 * Converts a raw telemetry event into zero or more road OBSERVATIONS.
 * Observations are derived server-side from the numeric payload (we never trust the
 * client-supplied eventType alone). Each observation maps to the hazard category it can support.
 */
const { KMH } = require('../city/cityGraph');
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

function extractObservations(ev, state, city, cfg) {
  const p = ev.payload; const o = cfg.obs; const out = [];
  const edge = p.edgeId ? city.edge(p.edgeId) : null;
  const limitKmh = edge ? edge.limit / KMH : null;
  const base = { vehicleId: ev.vehicleId, ts: ev.ts, lat: p.lat, lon: p.lon, edgeId: p.edgeId || null };
  const accel = p.accel ?? 0; const brake = p.brake ?? 0; const vib = p.vib ?? 0;

  if (ev.eventType === 'IMPACT' || Math.abs(accel) >= o.impactAccel) {
    out.push({ ...base, kind: 'IMPACT', category: 'COLLISION', severity: clamp(Math.max(0.7, Math.abs(accel) / 20)), value: Math.abs(accel) });
  }
  const stopped = p.speed <= o.obstructionSpeedKmh && limitKmh != null && limitKmh >= 30;
  if (brake >= o.obstructionBrake && stopped) {
    out.push({ ...base, kind: 'OBSTRUCTION_STOP', category: 'OBSTRUCTION', severity: clamp(0.6 + brake * 0.4), value: brake });
  } else if (brake >= o.hardBrakeIntensity || accel <= o.hardBrakeAccel) {
    out.push({ ...base, kind: 'HARD_BRAKE', category: 'BRAKING_CLUSTER', severity: clamp(Math.max(brake, -accel / 9)), value: Math.max(brake, -accel / 9) });
  }
  if (vib >= o.vibrationSpike) {
    out.push({ ...base, kind: 'VIBRATION_SPIKE', category: 'POTHOLE', severity: clamp(vib), value: vib });
  }
  // Slow traffic: the vehicle's own unit flags SUSTAINED slowness (eventType SLOW_TRAFFIC); the server
  // re-verifies the numbers so a single mislabelled event cannot create congestion by itself.
  if (ev.eventType === 'SLOW_TRAFFIC' && limitKmh != null && limitKmh >= o.lowSpeedMinLimitKmh && !p.warnHeed
      && p.speed >= o.lowSpeedMinSpeedKmh && p.speed / limitKmh <= o.lowSpeedRatio) {
    out.push({ ...base, kind: 'SLOW_TRAFFIC', category: 'CONGESTION', severity: clamp(1 - p.speed / limitKmh, 0.4, 1), value: p.speed / limitKmh });
  }
  return out;
}
module.exports = { extractObservations };
