#!/usr/bin/env node
'use strict';
/**
 * End-to-end smoke test against a RUNNING server (REST + Socket.IO), mirroring the 12-step demo:
 *   login → command center → start sim → moving vehicles → trigger hazard → corroboration →
 *   warning delivery → emergency → assign → route/status changes → history → metrics
 *
 *   node simulator/smoke.js [--base http://localhost:4000] [--speed 3]
 */
const path = require('path');
let io;
try { io = require('socket.io-client').io; } catch { io = require(path.join(__dirname, '../server/node_modules/socket.io-client')).io; }

const args = process.argv.slice(2); const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const BASE = arg('base', 'http://localhost:4000'); const SPEED = +arg('speed', 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SMK = 'smoke-' + Date.now().toString(36);
let pass = 0; let fail = 0; const results = [];
const check = (name, ok, detail = '') => { (ok ? pass++ : fail++); results.push({ name, ok, detail }); console.log(`${ok ? '  ✔' : '  ✘'} ${name}${detail ? ` — ${detail}` : ''}`); return ok; };
const until = async (cond, ms, every = 200) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = cond(); if (v) return v; await sleep(every); } return null; };

async function api(method, url, token, body) {
  const res = await fetch(`${BASE}/api${url}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({})); return { status: res.status, data };
}

(async () => {
  console.log(`RoadMind smoke test → ${BASE}`);
  // 1 login
  const login = await api('POST', '/auth/login', null, { email: 'admin@roadmind.dev', password: 'Admin@123' });
  check('1. Log in as administrator', login.status === 200 && login.data.token, `role ${login.data.user?.role}`);
  const T = login.data.token; if (!T) process.exit(1);
  const bad = await api('POST', '/auth/login', null, { email: 'admin@roadmind.dev', password: 'wrong' });
  check('   wrong password rejected (401)', bad.status === 401);
  const noauth = await api('GET', '/vehicles', null); check('   protected API requires token (401)', noauth.status === 401);

  // 2 command center: socket + snapshot
  const sock = io(BASE, { auth: { token: T }, transports: ['websocket'] });
  const pos = new Map(); const events = { hazard: [], warn: [], route: [], dispatch: [], assigned: [], timeline: [], corridor: [] }; let maxJump = 0; let posMsgs = 0;
  sock.on('vehicle:positions', (m) => { for (const r of m.r) { posMsgs++; const p = pos.get(r[0]); if (p) { const d = Math.hypot((r[1] - p[0]) * 111320, (r[2] - p[1]) * 111320 * 0.95); if (m.t - p[2] < 2000) maxJump = Math.max(maxJump, d / ((m.t - p[2]) / 1000)); } pos.set(r[0], [r[1], r[2], m.t]); } });
  sock.on('hazard:updated', (h) => events.hazard.push(h)); sock.on('hazard:corroborated', (h) => events.hazard.push({ ...h, _corr: true }));
  sock.on('warning:issued', (w) => events.warn.push(w)); sock.on('route:updated', (r) => events.route.push(r)); sock.on('dispatch:updated', (d) => events.dispatch.push(d));
  sock.on('emergency:assigned', (a) => events.assigned.push(a)); sock.on('corridor:update', (c) => events.corridor.push(c)); sock.on('timeline:event', (t) => events.timeline.push(t));
  await new Promise((res, rej) => { sock.on('connect', res); sock.on('connect_error', (e) => rej(e)); });
  const zones = []; for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) zones.push(`zone:Z-${x}-${y}`);
  const sub = await new Promise((r) => sock.emit('subscribe', { rooms: ['city:overview', ...zones, 'dispatch:operations', 'metrics:live'] }, r));
  const snapVeh = Object.values(sub.snapshots).filter((s) => s.z).reduce((n, s) => n + s.r.length, 0);
  check('2. Command center: authenticated socket + zone snapshots', sub.joined.length >= 19 && snapVeh > 50, `${sub.joined.length} rooms, ${snapVeh} vehicles in snapshot`);
  const deny = await new Promise((r) => sock.emit('subscribe', { rooms: ['fleet:../../etc', 'admin:secrets'] }, r));
  check('   malformed/unknown rooms are denied by the server', deny.joined.length === 0 && deny.denied.length === 2);

  // 3 start sim (reset to clean state first)
  await api('POST', '/simulation/reset', T); await api('POST', '/simulation/start', T); await api('PATCH', '/simulation/config', T, { speed: SPEED });
  const st = await api('GET', '/simulation/status', T); check('3. Simulation running server-side', st.data.state === 'running', `${st.data.vehicles} vehicles`);

  // 4 moving vehicles
  await sleep(4000);
  check('4. Vehicles move continuously (no teleporting)', posMsgs > 100 && maxJump < 120, `${posMsgs} position rows, max apparent speed ${maxJump.toFixed(0)} m/s`);

  // 5 trigger hazard
  const trig = await api('POST', '/simulation/scenarios/hazard-discovery/trigger', T, { force: true }); check('5. Trigger road hazard scenario', trig.status === 202, trig.data.runId);
  // 6 corroboration
  const corr = await until(() => events.hazard.find((h) => h.state === 'CORROBORATED' || h.state === 'ACTIVE'), 120000);
  const seq = [...new Set(events.hazard.filter((h) => h.type === 'POTHOLE').map((h) => h.state))];
  check('6. Multi-vehicle corroboration (single report never confirms)', !!corr && corr.vehicles >= 3 && seq[0] === 'DETECTED', `states seen: ${seq.join(' → ')}; ${corr?.vehicles} vehicles, ${((corr?.confidence || 0) * 100).toFixed(0)}%`);
  const hid = corr?.id;
  const detail = hid && (await api('GET', `/hazards/${hid}`, T)).data;
  check('   "Why this decision?" explanation available', !!detail?.explanation?.steps?.length && detail.explanation.factors.length >= 3, `${detail?.explanation?.factors?.length} weighted factors`);
  // 7 warnings
  const warn = await until(() => events.warn.find((w) => w.kind === 'HAZARD' && !w.resolved), 60000);
  check('7. V2V warning delivered to an approaching vehicle', !!warn, warn ? `${warn.vehicleId}: ${warn.label}, ${warn.distanceM} m, ${warn.severity}` : 'none');

  // 8 emergency near hazard (manual dispatcher flow)
  const em = await api('POST', '/emergencies', T, { category: 'ROAD_ACCIDENT', severity: 4, casualties: 2, nodeId: 'N-8-6', description: 'Smoke-test collision' });
  check('8. Emergency created and auto-triaged', em.status === 201 && em.data.emergency.priority === 'P1' && em.data.emergency.status === 'TRIAGED', `${em.data.emergency?.priority} ${em.data.emergency?.status}`);
  const eid = em.data.emergency?.id;
  const cand = await api('GET', `/dispatch/candidates?emergencyId=${eid}`, T);
  const top = cand.data.candidates?.[0];
  check('   ranked candidates with explanation', cand.data.candidates?.length >= 3 && top.components && cand.data.reason?.length > 0, `${cand.data.candidates?.length} units; top ${top?.vehicleId} score ${top?.score}, ETA ${Math.round(top?.etaS)} s`);
  // 9 assign
  const asg = await api('POST', '/dispatch/assign', T, { emergencyId: eid, vehicleId: top.vehicleId });
  check('9. Dispatcher assigns recommended unit', asg.status === 201 && asg.data.assignment.status === 'DISPATCHED', `${asg.data.assignment?.vehicleId} ${asg.data.assignment?.status}`);
  const dupe = await api('POST', '/dispatch/assign', T, { emergencyId: eid, vehicleId: top.vehicleId }); check('   double-assign rejected (409)', dupe.status === 409);
  const aid = asg.data.assignment?.id;
  // 10 route + status
  const seen = new Set(); const sawEnRoute = await until(() => { events.dispatch.filter((d) => d.id === aid).forEach((d) => seen.add(d.status)); return seen.has('EN_ROUTE'); }, 60000);
  const moving = await until(() => events.route.some((r) => r.a === aid && r.st === 'EN_ROUTE' && r.eta > 0 && r.rem > 0), 30000);
  await sleep(5000); // let several ETA updates accumulate
  const etas = events.route.filter((r) => r.a === aid && r.st === 'EN_ROUTE').map((r) => r.eta);
  check('10. Unit en route with live ETA updates', !!sawEnRoute && !!moving && etas.length >= 3, `ETA ${etas[0]} s → ${etas[etas.length - 1]} s over ${etas.length} updates`);
  const resolved = await until(() => { events.dispatch.filter((d) => d.id === aid).forEach((d) => seen.add(d.status)); return seen.has('RESOLVED'); }, 240000, 500);
  check('    lifecycle completes: DISPATCHED → ACK → EN_ROUTE → ON_SCENE → RESOLVED', !!resolved, [...seen].join(' → '));
  check('    emergency corridor alerts issued', events.corridor.length > 0 || events.warn.some((w) => w.kind === 'CORRIDOR'), `${events.corridor.length} corridor updates`);
  await sleep(1500);
  const emF = await api('GET', `/emergencies/${eid}`, T);
  check('    audit trail persisted', emF.data.emergency?.transitions?.length >= 6 && emF.data.emergency.status === 'RESOLVED', `${emF.data.emergency?.transitions?.length} transitions, status ${emF.data.emergency?.status}`);

  // 11 history
  const vid = top.vehicleId; await sleep(1500);
  const hist = await api('GET', `/vehicles/${vid}/history?limit=50`, T);
  check('11. Historical telemetry from MongoDB', hist.data.count > 10 && hist.data.events?.[0]?.eventId, `${hist.data.total} stored events for ${vid}`);
  const ids = hist.data.events.map((e) => e.eventId); check('    no duplicate event IDs in history', new Set(ids).size === ids.length);
  const hh = await api('GET', '/hazards?limit=10', T); check('    hazard history persisted', hh.data.hazards?.some((h) => h.id === hid), `${hh.data.total} hazards stored`);
  const an = await api('GET', '/analytics/emergencies', T); check('    emergency analytics from stored data', an.data.total >= 1 && an.data.resolved >= 1, `avg response ${an.data.avgResponseS}s`);

  // 12 metrics
  const m = (await api('GET', '/metrics', T)).data;
  check('12. Performance metrics are measured', m.counters.processed > 500 && m.counters.persisted > 0 && m.latencyMs.processing.n > 0, `processed ${m.counters.processed}, persisted ${m.counters.persisted}, p95 ${m.latencyMs.processing.p95.toFixed(1)} ms, ${m.rates.processedPerSec}/s`);
  // ingestion edge cases
  const KEY = { 'x-source-id': 'external-gw', 'x-api-key': 'dev-ingest-key' };
  const ing = await fetch(`${BASE}/api/telemetry/ingest/batch`, { method: 'POST', headers: { 'content-type': 'application/json', ...KEY }, body: JSON.stringify({ events: [{ eventId: SMK + '-1', sourceId: 'external-gw', vehicleId: 'EXT-1', eventType: 'TELEMETRY', timestamp: Date.now(), sequenceNumber: 1, payload: { lat: 18.52, lon: 73.85, speed: 40 } }, { eventId: SMK + '-1', sourceId: 'external-gw', vehicleId: 'EXT-1', eventType: 'TELEMETRY', timestamp: Date.now(), sequenceNumber: 1, payload: { lat: 18.52, lon: 73.85, speed: 40 } }, { eventId: SMK + '-bad', sourceId: 'external-gw', vehicleId: 'EXT-1', eventType: 'TELEMETRY', timestamp: Date.now(), sequenceNumber: 2, payload: { lat: 400, lon: 73.85, speed: 40 } }] }) });
  const ij = await ing.json(); check('    external ingest: dedupe + validation', ing.status === 202 && ij.accepted === 1 && ij.reasons.duplicate === 1 && ij.reasons.bad_position === 1, JSON.stringify(ij.reasons));
  sock.close();
  console.log(`\n${fail === 0 ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} — ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('smoke test crashed:', e); process.exit(2); });
