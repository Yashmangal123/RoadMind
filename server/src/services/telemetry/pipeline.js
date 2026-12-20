'use strict';
/**
 * Telemetry ingestion pipeline.
 *
 *  producers ─► submit() ──validate─► time checks ─► dedupe ─► admission control ─► bounded queues
 *                                                                              │
 *                          flush loop (every flushMs, batch of N, yields to event loop)
 *                                                                              ▼
 *      registry.apply (ordering)  →  hooks (road intelligence, vehicle alerts)  →  persister buffer
 *                                                                              →  broadcaster (dirty set)
 *
 * Overload behaviour ("what happens when the system is overloaded?"):
 *   NORMAL     queue < 70%   : everything accepted.
 *   DEGRADED   70–100%       : critical events + live state still processed in full; routine
 *                              telemetry is persisted at 1-in-N (live view unaffected); producers
 *                              are told to slow down (pressure signal / Retry-After).
 *   SATURATED  queue full    : NEW routine events are rejected with a counted "shed" reason (HTTP
 *                              429 + Retry-After). Critical events keep their own lane and are
 *                              never shed (hard-capped at 2x only to protect memory; counted).
 */
const { performance } = require('perf_hooks');
const { validateEvent } = require('./validator');

class TokenBucket {
  constructor(rate, burst) { this.rate = rate; this.burst = burst; this.tokens = burst; this.last = Date.now(); }
  take(n) {
    const now = Date.now(); this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate); this.last = now;
    const granted = Math.min(n, Math.floor(this.tokens)); this.tokens -= granted; return granted;
  }
}

class Pipeline {
  constructor({ config, registry, metrics, persister, hooks = {} }) {
    this.cfg = config.ingest; this.registry = registry; this.metrics = metrics; this.persister = persister; this.hooks = hooks;
    this.normal = []; this.critical = []; this.head = 0; this.cHead = 0; // array + head index = O(1) dequeue (Array.shift is O(n))
    this.seen = new Map(); this.buckets = new Map();
    this.timer = null; this.running = false; this.level = 'NORMAL'; this.degradedCounter = 0;
    this._pruneTimer = null;
    metrics.gauge('queueLength', () => this.queueLength);
    metrics.gauge('criticalQueueLength', () => this.criticalLength);
    metrics.gauge('persistBuffer', () => this.persister.size);
    metrics.gauge('dedupeCacheSize', () => this.seen.size);
    metrics.gauge('queueCapacity', () => this.cfg.maxQueue);
  }
  get criticalLength() { return this.critical.length - this.cHead; }
  get queueLength() { return this.normal.length - this.head + this.criticalLength; }

  start() {
    if (this.running) return; this.running = true;
    const loop = () => { if (!this.running) return; const more = this.flush(); this.timer = more ? setImmediate(loop) : setTimeout(loop, this.cfg.flushMs); };
    this.timer = setTimeout(loop, this.cfg.flushMs);
    this._pruneTimer = setInterval(() => this.prune(), 5000); this._pruneTimer.unref();
    this.persister.start();
  }
  stop() { this.running = false; clearTimeout(this.timer); clearImmediate(this.timer); clearInterval(this._pruneTimer); this.persister.stop(); }

  setPressure() {
    const ratio = (this.normal.length - this.head) / this.cfg.maxQueue;
    const lvl = ratio >= 1 ? 'SATURATED' : ratio >= this.cfg.highWatermark ? 'DEGRADED' : 'NORMAL';
    this.level = lvl; this.metrics.setPressure(lvl);
    return lvl;
  }
  /** Producer-facing signal: 0 (free) .. 1 (full). The simulator uses it to throttle itself. */
  pressure() { return Math.min(1, (this.normal.length - this.head) / this.cfg.maxQueue); }

  prune() {
    const cutoff = Date.now() - this.cfg.dedupeTtlMs;
    for (const [k, t] of this.seen) { if (t < cutoff || this.seen.size > this.cfg.dedupeMax) this.seen.delete(k); else break; }
  }

  /**
   * Validate and admit a batch of events.
   * @param {object[]} rawEvents
   * @param {{sourceId?:string, internal?:boolean}} opts internal=true skips per-source rate limiting
   */
  submit(rawEvents, opts = {}) {
    const n = rawEvents.length; const m = this.metrics; const now = Date.now();
    const res = { received: n, accepted: 0, rejected: 0, reasons: {}, errors: [], pressure: this.level, retryAfterMs: 0 };
    const rej = (code, counter, detail) => { res.rejected++; res.reasons[code] = (res.reasons[code] || 0) + 1; m.inc(counter); if (detail && res.errors.length < 5) res.errors.push({ code, detail }); };
    m.inc('received', n);

    let budget = n;
    if (!opts.internal && opts.sourceId) {
      let b = this.buckets.get(opts.sourceId);
      if (!b) { b = new TokenBucket(this.cfg.sourceRate.eventsPerSec, this.cfg.sourceRate.burst); this.buckets.set(opts.sourceId, b); }
      budget = b.take(n);
      if (budget < n) res.retryAfterMs = Math.ceil(((n - budget) / this.cfg.sourceRate.eventsPerSec) * 1000);
    }
    for (let i = 0; i < n; i++) {
      if (i >= budget) { rej('rate_limited', 'rejectedRateLimit'); continue; }
      const v = validateEvent(rawEvents[i]);
      if (!v.ok) { rej(v.code, 'rejectedInvalid', v.detail); continue; }
      const ev = v.ev;
      if (opts.sourceId && ev.sourceId !== opts.sourceId) { rej('source_mismatch', 'rejectedInvalid', 'sourceId must match authenticated source'); continue; }
      if (ev.ts > now + this.cfg.maxFutureMs) { rej('future_timestamp', 'rejectedFuture'); continue; }
      const maxLate = ev.critical ? this.cfg.maxLatenessMs * 5 : this.cfg.maxLatenessMs;
      if (ev.ts < now - maxLate) { rej('too_late', 'rejectedTooLate'); continue; }
      const key = `${ev.sourceId}|${ev.eventId}`;
      if (this.seen.has(key)) { rej('duplicate', 'rejectedDuplicate'); continue; }
      // admission control
      if (ev.critical) {
        if (this.criticalLength >= this.cfg.criticalCap * 2) { rej('critical_overflow', 'rejectedShed'); continue; }
        this.critical.push({ ev, t: performance.now() });
      } else {
        if (this.normal.length - this.head >= this.cfg.maxQueue) { rej('queue_full', 'rejectedShed'); continue; }
        this.normal.push({ ev, t: performance.now() });
      }
      this.seen.set(key, now);
      res.accepted++;
    }
    m.inc('accepted', res.accepted);
    res.pressure = this.setPressure();
    if (res.reasons.queue_full && !res.retryAfterMs) res.retryAfterMs = Math.min(5000, Math.max(200, Math.round((this.queueLength / Math.max(500, m.rate('processed', 3))) * 1000)));
    return res;
  }

  /** Process up to one batch. Returns true if more work remains (loop continues without sleeping). */
  flush() {
    const budgetMs = 25; const t0 = performance.now(); let n = 0; const max = this.cfg.batchSize;
    const take = () => {
      if (this.cHead < this.critical.length) return this.critical[this.cHead++];
      if (this.head < this.normal.length) return this.normal[this.head++];
      return null;
    };
    for (;;) {
      if (n >= max || (n % 64 === 63 && performance.now() - t0 > budgetMs)) break;
      const item = take(); if (!item) break;
      this.process(item); n++;
    }
    if (this.head > 4096 && this.head * 2 > this.normal.length) { this.normal = this.normal.slice(this.head); this.head = 0; }
    if (this.head >= this.normal.length) { this.normal.length = 0; this.head = 0; }
    if (this.cHead > 1024 && this.cHead * 2 > this.critical.length) { this.critical = this.critical.slice(this.cHead); this.cHead = 0; }
    if (this.cHead >= this.critical.length) { this.critical.length = 0; this.cHead = 0; }
    this.setPressure();
    if (n && this.hooks.onBatchDone) this.hooks.onBatchDone(n);
    return this.queueLength > 0;
  }

  process({ ev, t }) {
    const m = this.metrics; const r = this.registry.apply(ev);
    if (r.result === 'unknown') { m.inc('rejectedInvalid'); return; }
    if (r.gap) m.inc('seqGaps', r.gap);
    const stale = r.result === 'stale';
    if (stale) m.inc('outOfOrder');
    try { if (this.hooks.onEvent) this.hooks.onEvent(ev, r.state, !stale); } catch (e) { require('../../utils/logger').error('hook error', e.stack || e); }
    if (!stale && this.hooks.onApplied) this.hooks.onApplied(r.state, ev);
    // persistence (routine telemetry sampled when DEGRADED; critical always kept)
    let keep = true;
    if (this.level !== 'NORMAL' && !ev.critical && ev.eventType === 'TELEMETRY') {
      keep = (++this.degradedCounter % this.cfg.degradedSampleEvery) === 0;
      if (!keep) m.inc('persistSampledOut');
    }
    if (keep && this.persister.enabled) {
      this.persister.push({
        eventId: ev.eventId, sourceId: ev.sourceId, vehicleId: ev.vehicleId, fleetId: r.state.fleetId, eventType: ev.eventType,
        ts: new Date(ev.ts), seq: ev.seq, zone: r.state.zone, payload: ev.payload, rcv: new Date(), ...(stale ? { late: true } : {}),
      }, ev.critical);
    }
    m.inc('processed'); if (ev.critical) m.inc('criticalProcessed');
    m.observe('proc', performance.now() - t);
  }

  /** Process everything currently queued (tests, shutdown). */
  async drain() { while (this.queueLength) this.flush(); await this.persister.drain(); }
}
module.exports = { Pipeline, TokenBucket };
