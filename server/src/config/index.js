'use strict';
/**
 * Central configuration. Everything tunable lives here and can be overridden by
 * environment variables (see .env.example). No secrets are hard-coded: if
 * JWT_SECRET is missing in development a random one is generated per process.
 */
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '../../../.env'), quiet: true });
require('dotenv').config({ path: path.join(__dirname, '../../.env'), quiet: true });

const num = (v, d) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

const env = process.env.NODE_ENV || 'development';

if (env === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}

/** Parses INGEST_API_KEYS="sourceA:key1,sourceB:key2" into {sourceA:'key1',...}. */
function parseKeys(s) {
  const out = {};
  (s || '').split(',').map((x) => x.trim()).filter(Boolean).forEach((pair) => {
    const i = pair.indexOf(':'); // split on the FIRST colon only, so keys may contain ':'
    const id = i > 0 ? pair.slice(0, i).trim() : ''; const key = i > 0 ? pair.slice(i + 1).trim() : '';
    if (id && key) out[id] = key;
  });
  return out;
}

const config = {
  env,
  isTest: env === 'test',
  port: num(process.env.PORT, 4000),
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/roadmind',
  jwtSecret: process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex'),
  jwtExpires: process.env.JWT_EXPIRES || '8h',
  clientOrigins: (process.env.CLIENT_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',').map((s) => s.trim()).filter(Boolean),
  serveClient: bool(process.env.SERVE_CLIENT, true),
  demoMode: bool(process.env.DEMO_MODE, true), // exposes demo account list to login page + seeds demo users
  allowRegistration: bool(process.env.ALLOW_REGISTRATION, false),
  logLevel: process.env.LOG_LEVEL || (env === 'test' ? 'error' : 'info'),

  /* ---------------- Telemetry ingestion pipeline ---------------- */
  ingest: {
    // The well-known dev key is only a fallback outside production; in production no external
    // source can ingest until INGEST_API_KEYS is set explicitly.
    apiKeys: parseKeys(process.env.INGEST_API_KEYS ?? (env === 'production' ? '' : 'external-gw:dev-ingest-key')),
    maxQueue: num(process.env.INGEST_MAX_QUEUE, 20000), // bounded normal-priority queue
    criticalCap: num(process.env.INGEST_CRITICAL_CAP, 5000), // critical events have their own (larger-effective) lane
    highWatermark: 0.7, // >70% full  => DEGRADED (history sampling + producer throttling signal)
    flushMs: num(process.env.INGEST_FLUSH_MS, 40),
    batchSize: num(process.env.INGEST_BATCH_SIZE, 1500),
    persist: bool(process.env.PERSIST_TELEMETRY, true),
    persistBatch: num(process.env.PERSIST_BATCH, 800),
    persistFlushMs: num(process.env.PERSIST_FLUSH_MS, 300),
    maxPersistBuffer: num(process.env.PERSIST_MAX_BUFFER, 60000),
    degradedSampleEvery: 4, // in DEGRADED mode persist 1 of N routine telemetry events (live state still updated)
    maxLatenessMs: num(process.env.MAX_LATENESS_MS, 60000), // older than this (event-time vs now) => rejected TOO_LATE
    maxFutureMs: num(process.env.MAX_FUTURE_MS, 5000), // clock-skew tolerance
    dedupeTtlMs: 10 * 60 * 1000,
    dedupeMax: 300000,
    sourceRate: { eventsPerSec: num(process.env.SOURCE_EVENTS_PER_SEC, 12000), burst: num(process.env.SOURCE_BURST, 24000) },
    maxBatchEvents: num(process.env.MAX_BATCH_EVENTS, 5000),
    historyTtlHours: num(process.env.HISTORY_TTL_HOURS, 48),
  },

  /* ---------------- Socket.IO broadcast ---------------- */
  broadcast: {
    positionsMs: num(process.env.BROADCAST_POSITIONS_MS, 250),
    overviewMs: 1000,
    riskMs: 2000,
    vehicleStateFlushMs: 3000, // current-state snapshot persisted to Vehicles collection
    analyticsMs: num(process.env.ANALYTICS_SNAPSHOT_MS, 10000),
  },

  /* ---------------- Vehicle telemetry warning thresholds (adjustable) ---------------- */
  vehicleThresholds: {
    engineTempWarn: 105, engineTempCritical: 115,
    vibrationWarn: 0.55,
    fuelLowPct: 15, batteryLowPct: 15,
    overspeedRatio: 1.35, // speed / limit
    ewmaAlpha: 0.2, zScoreLimit: 3.5,
  },

  /* ---------------- Collective road intelligence ---------------- */
  intelligence: {
    // Observation extraction thresholds (derived server-side from payload values)
    obs: {
      hardBrakeIntensity: 0.72, hardBrakeAccel: -4.5, // m/s^2
      vibrationSpike: 0.62,
      impactAccel: 9.0, // |a| m/s^2
      obstructionBrake: 0.75, obstructionSpeedKmh: 8,
      lowSpeedRatio: 0.3, // speed/limit under which a *moving* vehicle reports slow traffic
      lowSpeedMinLimitKmh: 30, lowSpeedMinSpeedKmh: 2,
    },
    // Per hazard type correlation parameters.
    // radiusM: observations within this distance of the cluster centroid are the "same event"
    // halfLifeS: recency decay constant used in the confidence formula
    // ttlS: no new evidence for this long => EXPIRED
    types: {
      POTHOLE: { radiusM: 60, halfLifeS: 900, ttlS: 1800, label: 'Pothole / rough surface', slow: 0.75, penalty: 15 },
      BRAKING_CLUSTER: { radiusM: 90, halfLifeS: 150, ttlS: 420, label: 'Sudden-braking cluster', slow: 0.6, penalty: 30 },
      OBSTRUCTION: { radiusM: 80, halfLifeS: 400, ttlS: 900, label: 'Road obstruction', slow: 0.2, penalty: 150 },
      COLLISION: { radiusM: 70, halfLifeS: 600, ttlS: 1200, label: 'Potential collision / impact', slow: 0.15, penalty: 220 },
      CONGESTION: { radiusM: 220, halfLifeS: 120, ttlS: 240, label: 'Congestion formation', slow: 0.5, penalty: 0 },
    },
    baseWeight: 0.45, // max confidence contribution of ONE independent, fully-trusted, severe, fresh, co-located report
    sameVehicleWindowS: 20, // repeat reports from one vehicle inside this window count once
    minVehiclesToCorroborate: 3,
    corroborateConfidence: 0.6,
    activeConfidence: 0.75,
    underVerificationVehicles: 2,
    clearPassRadiusM: 60, clearPassPenalty: 0.75, clearPassWindowS: 180, resolveClearPasses: 4,
    resolveConfidence: 0.15,
    warnRadiusM: 1400, warnHeadingDeg: 70, warnRouteLookaheadEdges: 5,
    noisySensorObsPerMin: 12, // a vehicle producing more observations than this per minute is flagged NOISY (trust floor)
    trust: { initial: 0.75, min: 0.2, max: 1.0, rewardCorroborated: 0.03, penaltyUncorroborated: 0.04, noisyCap: 0.25 },
    tickMs: 1000,
  },

  /* ---------------- RescueGrid dispatch ---------------- */
  dispatch: {
    // Priority = weighted sum then thresholds (see services/emergencies/priority.js)
    categoryBase: { ROAD_ACCIDENT: 3, MEDICAL: 3, FIRE: 4, BREAKDOWN: 1, OBSTRUCTION: 2, OTHER: 1 },
    priorityThresholds: { P1: 8, P2: 6, P3: 4 }, // score >= value (else P4)
    casualtyBonus: 2,
    // Unit selection score weights by priority (sum to 1): ETA, suitability, route safety, readiness
    weights: {
      P1: { eta: 0.55, suit: 0.2, risk: 0.15, ready: 0.1 },
      P2: { eta: 0.45, suit: 0.2, risk: 0.2, ready: 0.15 },
      P3: { eta: 0.35, suit: 0.25, risk: 0.2, ready: 0.2 },
      P4: { eta: 0.25, suit: 0.3, risk: 0.2, ready: 0.25 },
    },
    etaTauS: { P1: 420, P2: 600, P3: 900, P4: 1500 }, // ETA score = exp(-ETA/tau)
    riskCapS: 240, // route risk penalty seconds at which route-safety score reaches 0
    minFuelPct: 15,
    emergencySpeedFactor: 1.3, // lights & sirens (simulation)
    rerouteImprovement: 0.15, // reroute only if >=15% faster
    rerouteCheckMs: 4000,
    corridorLookaheadM: 1200, corridorNotifyRadiusM: 180,
    crew: { ackDelayS: 3, sceneDwellS: 14 },
  },
};

config.parseKeys = parseKeys;
module.exports = config;
