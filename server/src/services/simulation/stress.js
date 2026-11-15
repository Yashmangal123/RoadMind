'use strict';
/**
 * Scenario E — high-frequency stress test.
 * Generates synthetic telemetry from N virtual vehicles at a configurable events/second directly into the
 * SAME ingestion pipeline (validation → dedupe → bounded queue → state → persistence → broadcast) and records
 * what actually happened. Synthetic vehicles are routed only to room fleet:STRESS (never to map rooms).
 *
 * The run reports measured values only:  generated, accepted, rejected(by reason), processed, persisted, broadcast,
 * peak/avg throughput, queue high-water mark, processing latency percentiles, backpressure activations.
 */
const { mulberry32 } = require('../../utils/prng');
const log = require('../../utils/logger');

class StressRunner {
  constructor(ctx) { this.ctx = ctx; this.active = false; this.timer = null; this.lastResult = null; this.cfg = null; this.vehicles = []; }

  start({ vehicles = 500, eventsPerSec = 2000, durationS = 30, batchSize = 250, anomalyRate = 0.002, duplicateRate = 0, invalidRate = 0, lateRate = 0 } = {}) {
    if (this.active) throw Object.assign(new Error('stress test already running'), { status: 409 });
    const { registry, city, metrics, pipeline, bus } = this.ctx;
    vehicles = Math.max(10, Math.min(20000, Math.round(vehicles))); eventsPerSec = Math.max(10, Math.min(60000, Math.round(eventsPerSec))); durationS = Math.max(3, Math.min(300, durationS)); batchSize = Math.max(1, Math.min(2000, Math.round(batchSize)));
    this.cfg = { vehicles, eventsPerSec, durationS, batchSize, anomalyRate, duplicateRate, invalidRate, lateRate };
    const rnd = mulberry32(99); const tag = Date.now().toString(36); const b = city.bounds;
    this.vehicles = [];
    for (let i = 0; i < vehicles; i++) {
      const id = `STR-${String(i).padStart(5, '0')}`;
      const lat = b.minLat + rnd() * (b.maxLat - b.minLat); const lon = b.minLon + rnd() * (b.maxLon - b.minLon);
      const st = registry.register({ vehicleId: id, fleetId: 'FLEET-STRESS', kind: 'PERSONAL', lat, lon, simulated: true }); st.synthetic = true;
      this.vehicles.push({ id, lat, lon, seq: 0, hd: rnd() * 360, sp: 20 + rnd() * 40 });
    }
    metrics.resetCounters(); metrics.setPressure('NORMAL');
    const startSnap = metrics.snapshot(); const t0 = Date.now();
    this.run = { startedAt: t0, generated: 0, acceptedLocal: 0, rejectedLocal: 0, reasons: {}, maxQueue: 0, maxClients: 0, samples: [] };
    this.active = true; let carry = 0; let rr = 0; const tickMs = 50;
    this.timer = setInterval(() => {
      const elapsed = (Date.now() - t0) / 1000;
      if (elapsed >= durationS) { this.finish(startSnap); return; }
      carry += (eventsPerSec * tickMs) / 1000; const n = Math.floor(carry); carry -= n; if (!n) return;
      const now = Date.now(); let batch = [];
      const flush = () => { if (!batch.length) return; const r = pipeline.submit(batch, { sourceId: 'stress-gen', internal: true }); this.run.acceptedLocal += r.accepted; this.run.rejectedLocal += r.rejected; for (const [k, v] of Object.entries(r.reasons)) this.run.reasons[k] = (this.run.reasons[k] || 0) + v; batch = []; };
      for (let i = 0; i < n; i++) {
        const v = this.vehicles[rr++ % this.vehicles.length]; v.seq++;
        v.hd += (rnd() - 0.5) * 20; const step = 0.00002 + rnd() * 0.00003; v.lat = Math.min(b.maxLat, Math.max(b.minLat, v.lat + Math.cos(v.hd * Math.PI / 180) * step)); v.lon = Math.min(b.maxLon, Math.max(b.minLon, v.lon + Math.sin(v.hd * Math.PI / 180) * step));
        const anomaly = rnd() < anomalyRate;
        const ev = { eventId: `${v.id}.${tag}.${v.seq}`, sourceId: 'stress-gen', vehicleId: v.id, eventType: anomaly ? 'ROUGH_ROAD' : 'TELEMETRY', timestamp: now - Math.floor(rnd() * 15), sequenceNumber: v.seq,
          payload: { lat: +v.lat.toFixed(6), lon: +v.lon.toFixed(6), speed: +(v.sp + (rnd() - 0.5) * 6).toFixed(1), heading: Math.round((v.hd + 360) % 360), accel: +((rnd() - 0.5) * 2).toFixed(2), brake: 0, temp: +(85 + rnd() * 6).toFixed(1), vib: anomaly ? 0.8 : +(0.05 + rnd() * 0.1).toFixed(3), fuel: 70, status: 'MOVING', fleetId: 'FLEET-STRESS', kind: 'PERSONAL' } };
        if (invalidRate && rnd() < invalidRate) ev.payload.lat = 999;
        if (lateRate && rnd() < lateRate) ev.timestamp = now - 120000;
        batch.push(ev);
        if (duplicateRate && rnd() < duplicateRate) batch.push({ ...ev });
        if (batch.length >= batchSize) flush();
      }
      flush(); metrics.inc('generated', n);
      this.run.generated += n;
      this.run.maxQueue = Math.max(this.run.maxQueue, pipeline.queueLength);
      this.run.maxClients = Math.max(this.run.maxClients, this.ctx.broadcaster?.clients?.() || 0);
    }, tickMs);
    this.timer.unref?.();
    bus.emit('timeline', { kind: 'STRESS_START', severity: 'info', text: `Stress test started: ${vehicles} vehicles @ ${eventsPerSec} events/s for ${durationS}s`, at: Date.now() });
    return { started: true, ...this.cfg };
  }

  stop() { if (this.active) this.finish(null, true); }

  finish(startSnap, aborted = false) {
    clearInterval(this.timer); this.active = false;
    const { metrics, registry, pipeline, bus } = this.ctx;
    // let the queue drain so "processed" reflects the run, then summarise
    const t1 = Date.now();
    const summarise = () => {
      const s = metrics.snapshot(); const dur = (Date.now() - this.run.startedAt) / 1000;
      const c = s.counters;
      this.lastResult = {
        aborted, config: this.cfg, durationS: +dur.toFixed(1), startedAt: this.run.startedAt,
        generated: this.run.generated, received: c.received, accepted: c.accepted, rejected: { invalid: c.rejectedInvalid, duplicate: c.rejectedDuplicate, tooLate: c.rejectedTooLate, shed: c.rejectedShed, future: c.rejectedFuture, rateLimited: c.rejectedRateLimit },
        processed: c.processed, persisted: c.persisted, persistDropped: c.persistDropped, persistSampledOut: c.persistSampledOut, persistErrors: c.persistErrors, broadcastUpdates: c.broadcast, bytesSent: c.bytesSent, outOfOrder: c.outOfOrder,
        throughput: { generatedPerSec: +(this.run.generated / Math.max(1, this.cfg.durationS)).toFixed(0), avgProcessedPerSec: +(c.processed / Math.max(1, dur)).toFixed(0), peakProcessedPerSec: s.rates.peakProcessedPerSec, peakReceivedPerSec: s.rates.peakReceivedPerSec },
        latencyMs: s.latencyMs, queueHighWater: this.run.maxQueue, backpressureActivations: c.backpressureActivations, maxClientsConnected: this.run.maxClients, memory: s.memory, eventLoop: s.eventLoop,
        note: 'Measured on this server instance. Generation, ingestion and client-render rates are reported separately.',
      };
      for (const v of this.vehicles) registry.map.delete(v.id);
      this.vehicles = []; bus.emit('stress:finished', this.lastResult);
      bus.emit('timeline', { kind: 'STRESS_END', severity: 'info', text: `Stress test finished: processed ${this.lastResult.processed} of ${this.lastResult.generated} generated events (${this.lastResult.throughput.avgProcessedPerSec}/s avg)`, at: Date.now() });
    };
    const wait = () => { if (pipeline.queueLength > 0 && Date.now() - t1 < 10000) setTimeout(wait, 100); else setTimeout(summarise, 800); };
    wait();
  }
}
module.exports = { StressRunner };
