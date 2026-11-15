'use strict';
require('mongoose').set('autoIndex', false); require('mongoose').set('autoCreate', false); // indexes are created explicitly (and safely) by ensureIndexes()
/**
 * Mongoose schemas. Design rules:
 *  - Vehicles        = CURRENT state (one mutable doc per vehicle)
 *  - TelemetryEvents = immutable HISTORY (append-only, unique (sourceId,eventId))
 *  - Hazards / Emergencies / DispatchAssignments carry a monotonically increasing `rev`
 *    so clients can ignore stale updates, and an embedded `transitions` audit trail.
 */
const mongoose = require('mongoose');
const { Schema } = mongoose;
const opts = { versionKey: false, minimize: false };

const ROLES = ['ADMIN', 'DISPATCHER', 'FLEET_MANAGER', 'OBSERVER', 'RESPONDER'];

const User = mongoose.model('User', new Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, required: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ROLES, required: true },
  fleetIds: { type: [String], default: [] }, // FLEET_MANAGER scope
  vehicleId: { type: String, default: null }, // RESPONDER's own unit
  active: { type: Boolean, default: true },
  lastLoginAt: Date,
}, { ...opts, timestamps: true }));

const geoPoint = { type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], default: undefined } };

const Vehicle = mongoose.model('Vehicle', new Schema({
  vehicleId: { type: String, required: true, unique: true },
  fleetId: { type: String, required: true, index: true },
  kind: { type: String, required: true }, // PERSONAL, COMMERCIAL, DELIVERY, BUS, AMBULANCE, FIRE_ENGINE, POLICE, RECOVERY
  name: String,
  capabilities: [String],
  depotId: String,
  // current state
  lat: Number, lon: Number, location: geoPoint,
  speed: Number, heading: Number, accel: Number, brake: Number, temp: Number, vib: Number, fuel: Number,
  status: { type: String, default: 'IDLE' },
  edgeId: String, zone: String,
  lastSeq: { type: Number, default: 0 }, lastTs: Date, lastEventId: String,
  trust: { type: Number, default: 0.75 },
  rev: { type: Number, default: 0 },
}, { ...opts, timestamps: true }));

const TelemetryEvent = mongoose.model('TelemetryEvent', new Schema({
  eventId: { type: String, required: true },
  sourceId: { type: String, required: true },
  vehicleId: { type: String, required: true },
  fleetId: String,
  eventType: { type: String, required: true },
  ts: { type: Date, required: true }, // event time (device clock)
  seq: { type: Number, required: true },
  zone: String,
  payload: Schema.Types.Mixed,
  rcv: { type: Date, default: Date.now }, // ingest time
  late: Boolean, // arrived out of order
}, { ...opts, collection: 'telemetryevents' }));

const RoadObservation = mongoose.model('RoadObservation', new Schema({
  obsId: { type: String, required: true, unique: true },
  kind: { type: String, required: true }, // VIBRATION_SPIKE, HARD_BRAKE, OBSTRUCTION_STOP, IMPACT, SLOW_TRAFFIC
  category: String, // hazard category it can support
  vehicleId: String, ts: Date, lat: Number, lon: Number, edgeId: String, zone: String,
  severity: Number, hazardId: String, value: Number,
}, { ...opts }));

const Hazard = mongoose.model('Hazard', new Schema({
  hazardId: { type: String, required: true, unique: true },
  type: { type: String, required: true },
  state: { type: String, required: true },
  lat: Number, lon: Number, location: geoPoint, edgeId: String, edgeName: String, zone: String,
  severity: Number, confidence: Number, vehicleCount: Number, observationCount: Number,
  clearPasses: { type: Number, default: 0 },
  firstSeenAt: Date, lastObsAt: Date, corroboratedAt: Date, resolvedAt: Date,
  acknowledgedBy: String, resolvedBy: String, resolution: String,
  evidence: [Schema.Types.Mixed],
  confidenceHistory: [Schema.Types.Mixed],
  peakConfidence: Number,
  rev: { type: Number, default: 0 },
}, { ...opts, timestamps: true }));

const Emergency = mongoose.model('Emergency', new Schema({
  emergencyId: { type: String, required: true, unique: true },
  category: { type: String, required: true },
  severity: { type: Number, min: 1, max: 5, required: true },
  casualties: { type: Number, default: 0 },
  priority: String, priorityScore: Number, priorityReason: [String],
  description: String,
  lat: Number, lon: Number, location: geoPoint, nodeId: String, edgeId: String, zone: String,
  source: String, reportedBy: String,
  status: { type: String, required: true },
  assignedUnits: [String],
  recommended: Schema.Types.Mixed, // snapshot of the top recommendation at triage time
  hazardId: String,
  transitions: [Schema.Types.Mixed],
  timings: Schema.Types.Mixed,
  rev: { type: Number, default: 0 },
}, { ...opts, timestamps: true }));

const DispatchAssignment = mongoose.model('DispatchAssignment', new Schema({
  assignmentId: { type: String, required: true, unique: true },
  emergencyId: { type: String, required: true, index: true },
  vehicleId: { type: String, required: true },
  role: { type: String, default: 'PRIMARY' },
  status: { type: String, required: true },
  recommended: Boolean, overrideReason: String, assignedBy: String,
  score: Schema.Types.Mixed, etaAtDispatchS: Number, etaS: Number,
  route: Schema.Types.Mixed,
  rerouteCount: { type: Number, default: 0 }, deviations: { type: Number, default: 0 },
  transitions: [Schema.Types.Mixed],
  timings: Schema.Types.Mixed,
  rev: { type: Number, default: 0 },
}, { ...opts, timestamps: true }));

const RouteSnapshot = mongoose.model('RouteSnapshot', new Schema({
  emergencyId: String, vehicleId: String, assignmentId: String,
  reason: String, // CANDIDATE | INITIAL | REROUTE
  chosenProfile: String, chosen: Schema.Types.Mixed, alternatives: [Schema.Types.Mixed],
  at: { type: Date, default: Date.now },
}, { ...opts }));

const Notification = mongoose.model('Notification', new Schema({
  type: { type: String, required: true }, // WARNING | ALERT | DISPATCH | CORRIDOR | SYSTEM
  vehicleId: String, hazardId: String, emergencyId: String,
  severity: String, title: String, body: String, data: Schema.Types.Mixed,
  at: { type: Date, default: Date.now },
}, { ...opts }));

const ScenarioRun = mongoose.model('ScenarioRun', new Schema({
  runId: { type: String, required: true, unique: true },
  scenario: String, status: String, params: Schema.Types.Mixed, steps: [Schema.Types.Mixed],
  startedAt: Date, endedAt: Date, startedBy: String,
}, { ...opts }));

const AnalyticsSnapshot = mongoose.model('AnalyticsSnapshot', new Schema({
  ts: { type: Date, required: true },
  vehicles: Number, moving: Number, avgSpeedKmh: Number, congestionIndex: Number, riskIndex: Number,
  hazards: Number, emergencies: Number, eventsPerSec: Number, queue: Number, p95Ms: Number, clients: Number,
  stress: Boolean,
}, { ...opts }));

/** Indexes are created individually so one unsupported index type (e.g. 2dsphere on a
 *  compatibility engine) never prevents the app from starting. */
async function ensureIndexes(log = console) {
  // Detect compatibility engines (FerretDB) so unsupported index types are skipped up-front instead of failing.
  let compat = false;
  try { const bi = await require('mongoose').connection.db.admin().buildInfo(); compat = !!(bi.ferretdb || bi.buildEnvironment?.['go.version']) || process.env.COMPAT_DB === '1'; engine.compat = compat; } catch { /* real MongoDB */ }
  const hist = 3600 * require('../config').ingest.historyTtlHours;
  const specs = [
    [TelemetryEvent, { sourceId: 1, eventId: 1 }, { unique: true, name: 'uniq_source_event' }],
    [TelemetryEvent, { vehicleId: 1, ts: -1 }, { name: 'vehicle_ts' }],
    [TelemetryEvent, { fleetId: 1, ts: -1 }, { name: 'fleet_ts' }],
    [TelemetryEvent, { eventType: 1, ts: -1 }, { name: 'type_ts' }],
    [TelemetryEvent, { zone: 1, ts: -1 }, { name: 'zone_ts' }],
    [TelemetryEvent, { rcv: 1 }, { name: 'ttl_rcv', expireAfterSeconds: hist }],
    [RoadObservation, { hazardId: 1, ts: -1 }, { name: 'hazard_ts' }],
    [RoadObservation, { vehicleId: 1, ts: -1 }, { name: 'vehicle_ts' }],
    [Hazard, { state: 1, createdAt: -1 }, { name: 'state_created' }],
    [Hazard, { zone: 1, state: 1 }, { name: 'zone_state' }],
    [Hazard, { location: '2dsphere' }, { name: 'geo', sparse: true }],
    [Emergency, { status: 1, severity: -1 }, { name: 'status_sev' }],
    [Emergency, { createdAt: -1 }, { name: 'created' }],
    [Emergency, { location: '2dsphere' }, { name: 'geo', sparse: true }],
    [DispatchAssignment, { vehicleId: 1, createdAt: -1 }, { name: 'vehicle_created' }],
    [DispatchAssignment, { status: 1 }, { name: 'status' }],
    [Vehicle, { location: '2dsphere' }, { name: 'geo', sparse: true }],
    [Vehicle, { kind: 1, status: 1 }, { name: 'kind_status' }],
    [Notification, { at: -1 }, { name: 'at' }],
    [Notification, { vehicleId: 1, at: -1 }, { name: 'vehicle_at' }],
    [AnalyticsSnapshot, { ts: -1 }, { name: 'ts' }],
  ];
  const skipped = [];
  // Collections are created one at a time (concurrent createCollection races wedge some compat engines).
  for (const M of Object.values(require('mongoose').models)) { try { await M.createCollection(); } catch (e) { if (e.code !== 48 && !/already exists/i.test(e.message)) skipped.push(`${M.modelName}: ${e.message.slice(0, 50)}`); } }
  for (const [M, keys, o] of specs) {
    if (compat && (o.expireAfterSeconds || Object.values(keys).includes('2dsphere'))) { skipped.push(`${M.modelName}.${o.name}: not supported by compat engine`); continue; }
    try { await M.collection.createIndex(keys, o); } catch (e) { skipped.push(`${M.modelName}.${o.name}: ${e.message.slice(0, 60)}`); }
  }
  if (skipped.length) log.warn?.(`Some indexes unavailable on this MongoDB engine (continuing): ${skipped.join(' | ')}`);
  return { skipped };
}

const engine = { compat: false }; // set by ensureIndexes() after detecting the server
module.exports = { engine, User, Vehicle, TelemetryEvent, RoadObservation, Hazard, Emergency, DispatchAssignment, RouteSnapshot, Notification, ScenarioRun, AnalyticsSnapshot, ensureIndexes, ROLES };
