#!/usr/bin/env node
'use strict';
/**
 * Connected-client load test. Opens N real Socket.IO clients (JWT-authenticated, websocket transport) against a RUNNING
 * server, each subscribing to city:overview plus a few random zone rooms, optionally while the server is also under
 * synthetic ingestion load. Everything reported is measured by this process or read from /api/metrics.
 *
 *   node simulator/clients.js --levels 50,100,250,500 --duration 15 --stress 3000 --out docs/performance-report.md --append
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
let io; try { io = require('socket.io-client').io; } catch { io = require(path.join(__dirname, '../server/node_modules/socket.io-client')).io; }
const args = process.argv.slice(2); const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const BASE = arg('base', 'http://localhost:4000'); const LEVELS = arg('levels', '50,100,250,500').split(',').map(Number); const DUR = +arg('duration', 15);
const STRESS = +arg('stress', 0); const OUT = arg('out', path.join(__dirname, '../docs/performance-report.md')); const APPEND = args.includes('--append');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pctl = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null);
let T; const api = async (m, u, b) => { const r = await fetch(`${BASE}/api${u}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${T}` }, body: b ? JSON.stringify(b) : undefined }); return r.json().catch(() => ({})); };

async function level(n) {
  const clients = []; const lat = []; let msgs = 0; let bytes = 0; let connected = 0; let failed = 0; let posRows = 0; const t0 = Date.now(); const connectMs = [];
  const zones = Array.from({ length: 16 }, (_, i) => `zone:Z-${i % 4}-${Math.floor(i / 4)}`);
  await Promise.all(Array.from({ length: n }, (_, i) => new Promise((resolve) => {
    const s = io(BASE, { auth: { token: T }, transports: ['websocket'], reconnection: false, forceNew: true }); const cs = Date.now();
    s.on('connect', () => {
      connected++; connectMs.push(Date.now() - cs);
      const rooms = ['city:overview', ...Array.from({ length: 4 }, () => zones[(Math.random() * 16) | 0])];
      s.emit('subscribe', { rooms: [...new Set(rooms)] }, () => {});
      try { s.io.engine.on('data', (d) => { bytes += typeof d === 'string' ? d.length : d.byteLength || 0; }); } catch { /* ignore */ }
      resolve();
    });
    s.on('connect_error', () => { failed++; resolve(); });
    s.onAny((ev, m) => { msgs++; if (ev === 'vehicle:positions' && m && m.t) { posRows += (m.r || []).length; if (i % 5 === 0) lat.push(Date.now() - m.t); } });
    clients.push(s); setTimeout(resolve, 20000);
  })));
  const connectedAt = Date.now() - t0;
  // optional server-side ingestion load while clients are connected
  let stressCfg = null; if (STRESS) { stressCfg = { vehicles: 1000, eventsPerSec: STRESS, durationS: DUR + 2 }; await api('POST', '/simulation/stress/start', stressCfg); }
  const m0 = (await api('GET', '/metrics')); const w0 = Date.now(); msgs = 0; bytes = 0; posRows = 0; lat.length = 0;
  await sleep(DUR * 1000);
  const secs = (Date.now() - w0) / 1000; const m1 = (await api('GET', '/metrics')); lat.sort((a, b) => a - b); connectMs.sort((a, b) => a - b);
  const stillConnected = clients.filter((c) => c.connected).length;
  clients.forEach((c) => c.close()); if (STRESS) { await api('POST', '/simulation/stress/stop'); await sleep(1500); }
  return { requested: n, connected: stillConnected, failed, connectAllMs: connectedAt, connectP95Ms: pctl(connectMs, 0.95), msgsPerClientPerSec: +(msgs / n / secs).toFixed(1), kbPerClientPerSec: +(bytes / n / secs / 1024).toFixed(1), totalMBreceived: +(bytes / 1048576).toFixed(1), positionRowsPerClientPerSec: +(posRows / n / secs).toFixed(1),
    deliveryLatencyMs: { p50: pctl(lat, 0.5), p95: pctl(lat, 0.95), p99: pctl(lat, 0.99), samples: lat.length }, serverEventLoopP99Ms: m1.eventLoop && m1.eventLoop.p99Ms, serverRssMB: m1.memory && m1.memory.rssMB, serverClientsGauge: m1.gauges && m1.gauges.connectedClients, stress: stressCfg && STRESS, processedDuringWindow: m1.counters.processed - m0.counters.processed, shedDuringWindow: m1.counters.rejectedShed - m0.counters.rejectedShed };
}

(async () => {
  const lg = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@roadmind.dev', password: 'Admin@123' }) })).json(); T = lg.token; if (!T) throw new Error('login failed');
  const res = []; for (const n of LEVELS) { console.log('clients', n); res.push(await level(n)); await sleep(2000); }
  const f = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US')); const cpu = os.cpus();
  let md = `${APPEND ? '\n---\n\n' : ''}# D. Connected Socket.IO clients (${DUR}s per level${STRESS ? `, with ${f(STRESS)} ev/s synthetic ingestion running` : ''})\n\nGenerated by \`simulator/clients.js\` on ${new Date().toISOString()}. Real websocket clients, JWT-authenticated, each subscribed to \`city:overview\` + up to 4 random zone rooms, running **on the same ${cpu.length}-vCPU machine as the server** (so client-side CPU competes with the server; a separate load host would score better). Latency = client receive time − the server timestamp \`t\` inside each \`vehicle:positions\` message (same clock, so no skew).\n\n| Clients requested | Connected & stayed | Failed | Connect all (ms) | Msgs/client/s | KB/client/s | Position rows/client/s | Delivery latency p50/p95/p99 (ms) | Server event-loop p99 (ms) | Server RSS (MB) | Events processed in window | Shed |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n`;
  for (const r of res) md += `| ${f(r.requested)} | ${f(r.connected)} | ${f(r.failed)} | ${f(r.connectAllMs)} | ${r.msgsPerClientPerSec} | ${r.kbPerClientPerSec} | ${r.positionRowsPerClientPerSec} | ${f(r.deliveryLatencyMs.p50)}/${f(r.deliveryLatencyMs.p95)}/${f(r.deliveryLatencyMs.p99)} | ${f(r.serverEventLoopP99Ms)} | ${f(r.serverRssMB)} | ${f(r.processedDuringWindow)} | ${f(r.shedDuringWindow)} |\n`;
  md += `\nNotes: only the highest level tested is a *tested* figure, not a limit — the run stops where we stopped it. Browsers add rendering cost that this headless test does not measure.\n`;
  if (APPEND) fs.appendFileSync(OUT, md); else fs.writeFileSync(OUT, md);
  console.log(JSON.stringify(res, null, 1)); console.log('wrote', OUT);
})().catch((e) => { console.error(e); process.exit(1); });
