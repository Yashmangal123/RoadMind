'use strict';
/**
 * Real measurements only. Nothing in here is hard-coded sample data.
 *
 * Definitions (also shown in the Performance Center):
 *  received    events presented to the pipeline (HTTP, in-process simulator, load generator)
 *  accepted    passed validation + dedupe + queue admission
 *  rejected    invalid | duplicate | tooLate | future | shed (queue saturated)
 *  processed   dequeued and applied (state, intelligence, persistence buffer, broadcast marking)
 *  persisted   confirmed inserted in MongoDB (unique-index duplicates excluded)
 *  broadcast   individual vehicle updates placed into Socket.IO emits (a vehicle update sent to
 *              N rooms counts once per emit)
 *  processing latency = time from queue admission to processed (ms)
 *  persist latency    = duration of one MongoDB insertMany batch (ms)
 *  e2e latency        = event timestamp -> Socket.IO emit (ms); same-host clock for built-in
 *                       simulator so it is accurate; for remote producers it includes clock skew
 *  client RTT         = Socket.IO ack round trip measured by each browser and reported back
 */
const { performance, monitorEventLoopDelay } = require('perf_hooks');
const { Ring } = require('../../utils/ring');

const RATE_KEYS = ['received', 'accepted', 'processed', 'persisted', 'broadcast', 'generated'];

class Metrics {
  constructor() {
    this.startedAt = Date.now();
    this.c = {
      generated: 0, received: 0, accepted: 0, processed: 0, persisted: 0, broadcast: 0,
      rejectedInvalid: 0, rejectedDuplicate: 0, rejectedTooLate: 0, rejectedFuture: 0, rejectedShed: 0, rejectedRateLimit: 0,
      outOfOrder: 0, persistSampledOut: 0, persistDropped: 0, persistErrors: 0, persistDuplicates: 0,
      backpressureActivations: 0, http429: 0, criticalProcessed: 0,
      emits: 0, bytesSent: 0, bytesNaiveEstimate: 0, observations: 0, warningsIssued: 0, hazardsDetected: 0,
      seqGaps: 0,
    };
    this.rateHist = Object.fromEntries(RATE_KEYS.map((k) => [k, []])); // last 120 per-second deltas
    this._last = Object.fromEntries(RATE_KEYS.map((k) => [k, 0]));
    this.peak = { processed: 0, received: 0 };
    this.lat = { proc: new Ring(8000), persist: new Ring(500), e2e: new Ring(8000), rtt: new Ring(1000), http: new Ring(4000), tick: new Ring(600) };
    this.gauges = {};
    this.loop = monitorEventLoopDelay({ resolution: 10 }); this.loop.enable();
    this.pressure = 'NORMAL';
    this.pressureSince = null;
    this.clientStats = new Map(); // socketId -> {fps, rate, renderMs, at}
    this._timer = setInterval(() => this.tick(), 1000); this._timer.unref();
  }
  inc(k, n = 1) { this.c[k] += n; }
  gauge(name, fn) { this.gauges[name] = fn; }
  observe(name, v) { this.lat[name].push(v); }

  setPressure(level) {
    if (level !== this.pressure) {
      if (level !== 'NORMAL' && this.pressure === 'NORMAL') this.c.backpressureActivations++;
      this.pressure = level; this.pressureSince = Date.now();
    }
  }

  tick() {
    for (const k of RATE_KEYS) {
      const d = this.c[k] - this._last[k]; this._last[k] = this.c[k];
      const h = this.rateHist[k]; h.push(d); if (h.length > 120) h.shift();
      if (k === 'processed' || k === 'received') this.peak[k] = Math.max(this.peak[k], d);
    }
  }
  rate(k, seconds = 1) { const h = this.rateHist[k]; if (!h.length) return 0; const s = h.slice(-seconds); return s.reduce((a, b) => a + b, 0) / s.length; }

  reportClient(id, stats) { this.clientStats.set(id, { ...stats, at: Date.now() }); if (stats.rtt != null) this.lat.rtt.push(stats.rtt); }
  dropClient(id) { this.clientStats.delete(id); }

  snapshot() {
    const mem = process.memoryUsage();
    const g = {}; for (const [k, fn] of Object.entries(this.gauges)) { try { g[k] = fn(); } catch { g[k] = null; } }
    const uptimeS = (Date.now() - this.startedAt) / 1000;
    const cs = [...this.clientStats.values()].filter((x) => Date.now() - x.at < 15000);
    const avg = (f) => (cs.length ? cs.reduce((a, x) => a + (x[f] || 0), 0) / cs.length : 0);
    const loopMs = (v) => v / 1e6;
    return {
      ts: Date.now(), uptimeS: +uptimeS.toFixed(1), pressure: this.pressure,
      counters: { ...this.c },
      rates: {
        receivedPerSec: +this.rate('received', 3).toFixed(1), processedPerSec: +this.rate('processed', 3).toFixed(1),
        persistedPerSec: +this.rate('persisted', 3).toFixed(1), broadcastPerSec: +this.rate('broadcast', 3).toFixed(1),
        generatedPerSec: +this.rate('generated', 3).toFixed(1),
        avgProcessedPerSec: +(this.c.processed / Math.max(1, uptimeS)).toFixed(1),
        peakProcessedPerSec: this.peak.processed, peakReceivedPerSec: this.peak.received,
      },
      history: { // last 60s for charts
        processed: this.rateHist.processed.slice(-60), received: this.rateHist.received.slice(-60),
        persisted: this.rateHist.persisted.slice(-60), broadcast: this.rateHist.broadcast.slice(-60),
      },
      latencyMs: { processing: this.lat.proc.stats(), persist: this.lat.persist.stats(), endToEnd: this.lat.e2e.stats(), clientRtt: this.lat.rtt.stats(), httpResponse: this.lat.http.stats(), broadcastTick: this.lat.tick.stats() },
      eventLoop: { meanMs: +loopMs(this.loop.mean).toFixed(2), p99Ms: +loopMs(this.loop.percentile(99)).toFixed(2), maxMs: +loopMs(this.loop.max).toFixed(2) },
      memory: { rssMB: +(mem.rss / 1048576).toFixed(1), heapUsedMB: +(mem.heapUsed / 1048576).toFixed(1) },
      client: { reporting: cs.length, avgFps: +avg('fps').toFixed(1), avgMsgPerSec: +avg('msgRate').toFixed(1), avgRenderMs: +avg('renderMs').toFixed(2), avgDroppedFrames: +avg('dropped').toFixed(1) },
      bandwidth: { bytesSent: this.c.bytesSent, naiveFullStateBytesEstimate: this.c.bytesNaiveEstimate, savedPct: this.c.bytesNaiveEstimate > 0 ? +(100 * (1 - this.c.bytesSent / this.c.bytesNaiveEstimate)).toFixed(1) : 0 },
      gauges: g,
    };
  }
  resetCounters() {
    for (const k of Object.keys(this.c)) this.c[k] = 0;
    for (const k of RATE_KEYS) { this.rateHist[k] = []; this._last[k] = 0; }
    this.peak = { processed: 0, received: 0 };
    Object.values(this.lat).forEach((r) => r.clear()); this.loop.reset();
  }
  stop() { clearInterval(this._timer); this.loop.disable(); }
}
module.exports = { Metrics, now: () => performance.now() };
