#!/usr/bin/env node
'use strict';
/**
 * External HTTP load generator: posts telemetry batches to /api/telemetry/ingest/batch exactly like a real
 * producer would (API-key auth, JSON over HTTP), with optional chaos (duplicates, late, invalid events).
 *
 *   node simulator/loadgen.js --rate 3000 --vehicles 400 --duration 20 --batch 200 --dup 0.02 --late 0.01 --invalid 0.01
 * Prints a JSON summary of what the CLIENT observed (HTTP codes, 429s, latency); server-side counters come from /api/metrics.
 */
const args = process.argv.slice(2); const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };

async function run(opts = {}) {
  const o = { base: arg('base', 'http://localhost:4000'), rate: +arg('rate', 2000), vehicles: +arg('vehicles', 300), duration: +arg('duration', 15), batch: +arg('batch', 200),
    dup: +arg('dup', 0), late: +arg('late', 0), invalid: +arg('invalid', 0), source: arg('source', 'external-gw'), key: arg('key', 'dev-ingest-key'), ...opts };
  const tag = 'LG' + Date.now().toString(36); const seq = new Array(o.vehicles).fill(0); const lat = new Array(o.vehicles).fill(0).map((_, i) => 40.70 + (i % 50) * 0.0008); const lon = new Array(o.vehicles).fill(0).map((_, i) => -74.00 + Math.floor(i / 50) * 0.001);
  const stat = { sent: 0, requests: 0, http202: 0, http429: 0, httpOther: 0, errors: 0, accepted: 0, rejected: 0, reasons: {}, latMs: [] };
  let n = 0; let lastBatch = null; const t0 = Date.now(); const tickMs = 50; let carry = 0;
  const mk = (i, ts) => ({ eventId: `${tag}-${i}-${seq[i]}`, sourceId: o.source, vehicleId: `${tag}-V${i}`, eventType: 'TELEMETRY', timestamp: ts, sequenceNumber: seq[i]++,
    payload: { lat: lat[i] += 0.00001, lon: lon[i], speed: 30 + (n++ % 20), heading: 90, accel: 0.1, brake: 0, temp: 80, vib: 0.1, fuel: 70, status: 'MOVING', fleetId: 'FLEET-STRESS' } });
  const inflight = new Set();
  const post = async (events) => {
    const s = Date.now(); stat.requests++; stat.sent += events.length;
    try {
      const r = await fetch(`${o.base}/api/telemetry/ingest/batch`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-source-id': o.source, 'x-api-key': o.key }, body: JSON.stringify({ events }) });
      stat.latMs.push(Date.now() - s); const j = await r.json().catch(() => ({}));
      if (r.status === 202) { stat.http202++; stat.accepted += j.accepted || 0; stat.rejected += j.rejected || 0; for (const [k, v] of Object.entries(j.reasons || {})) stat.reasons[k] = (stat.reasons[k] || 0) + v; }
      else if (r.status === 429) { stat.http429++; for (const [k, v] of Object.entries(j.reasons || {})) stat.reasons[k] = (stat.reasons[k] || 0) + v; stat.rejected += events.length; }
      else stat.httpOther++;
    } catch { stat.errors++; }
  };
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if ((Date.now() - t0) / 1000 >= o.duration) { clearInterval(timer); return resolve(); }
      carry += (o.rate * tickMs) / 1000; const cnt = Math.floor(carry); carry -= cnt; const now = Date.now(); let batch = [];
      for (let k = 0; k < cnt; k++) {
        const i = (Math.random() * o.vehicles) | 0; const r = Math.random(); let e;
        if (r < o.invalid) { e = mk(i, now); e.payload.lat = 999; }
        else if (r < o.invalid + o.dup && lastBatch) { e = lastBatch[(Math.random() * lastBatch.length) | 0]; }
        else if (r < o.invalid + o.dup + o.late) { e = mk(i, now - 600000); }
        else e = mk(i, now);
        batch.push(e); if (batch.length >= o.batch) { lastBatch = batch; if (inflight.size < 64) { const p = post(batch).finally(() => inflight.delete(p)); inflight.add(p); } else stat.sent += batch.length, stat.errors++; batch = []; }
      }
      if (batch.length) { lastBatch = batch; if (inflight.size < 64) { const p = post(batch).finally(() => inflight.delete(p)); inflight.add(p); } }
    }, tickMs);
  });
  await Promise.all([...inflight]); const dur = (Date.now() - t0) / 1000; stat.latMs.sort((a, b) => a - b);
  const q = (p) => stat.latMs.length ? stat.latMs[Math.min(stat.latMs.length - 1, Math.floor(stat.latMs.length * p))] : null;
  return { options: o, durationS: +dur.toFixed(1), eventsSentPerSec: Math.round(stat.sent / dur), sent: stat.sent, requests: stat.requests, http202: stat.http202, http429: stat.http429, httpOther: stat.httpOther, clientErrors: stat.errors, accepted: stat.accepted, rejected: stat.rejected, reasons: stat.reasons, httpLatencyMs: { p50: q(0.5), p95: q(0.95), p99: q(0.99) } };
}
module.exports = { run };
if (require.main === module) run().then((r) => console.log(JSON.stringify(r, null, 2))).catch((e) => { console.error(e); process.exit(1); });
