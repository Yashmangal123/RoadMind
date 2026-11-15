'use strict';
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret';

const config = require('../src/config');
const bus = require('../src/utils/bus');
const { build } = require('../src/services/city/cityGraph');
const { EdgeState } = require('../src/services/routing/edgeState');
const { Router } = require('../src/services/routing/router');
const { Metrics } = require('../src/services/metrics/metrics');
const { VehicleRegistry } = require('../src/services/telemetry/vehicleRegistry');
const { Pipeline } = require('../src/services/telemetry/pipeline');
const { HazardEngine } = require('../src/services/intelligence/hazardEngine');

/** Lightweight in-memory stack (no MongoDB, no timers) for unit tests. */
function lite(overrides = {}) {
  const cfg = { ...config, ingest: { ...config.ingest, ...(overrides.ingest || {}) } };
  const city = build(); const metrics = new Metrics(); const registry = new VehicleRegistry(city);
  const edgeState = new EdgeState(city, cfg.intelligence.types); const router = new Router(city, edgeState);
  const persisted = []; const persister = { enabled: true, push: (doc, critical) => persisted.push({ doc, critical }), start() {}, stop() {} };
  const pipeline = new Pipeline({ config: cfg, registry, metrics, persister, hooks: {} });
  const hazards = new HazardEngine({ city, edgeState, registry, config: cfg, bus, metrics, models: null });
  return { config: cfg, city, metrics, registry, edgeState, router, pipeline, persisted, hazards, bus };
}

let n = 0;
/** A valid telemetry event; override any field. */
const ev = (o = {}) => ({
  eventId: `t-${++n}-${Math.random().toString(36).slice(2, 8)}`, sourceId: 'test-src', vehicleId: 'V-1', eventType: 'TELEMETRY',
  timestamp: Date.now(), sequenceNumber: n, ...o, payload: { lat: 18.52, lon: 73.85, speed: 40, heading: 90, ...(o.payload || {}) },
});
module.exports = { lite, ev, config, bus };
