'use strict';
/**
 * Batched, bounded, idempotent persistence of immutable telemetry history.
 *  - one in-flight insertMany at a time (no unbounded concurrency against MongoDB)
 *  - ordered:false so a duplicate (unique index sourceId+eventId) never blocks the rest
 *  - bounded buffer: on overflow the OLDEST ROUTINE telemetry is dropped and COUNTED;
 *    critical events (impact/emergency/status) are never dropped.
 */
const { performance } = require('perf_hooks');
const log = require('../../utils/logger');

class Persister {
  constructor({ model, metrics, config }) {
    this.model = model; this.metrics = metrics; this.cfg = config.ingest;
    this.routine = []; this.critical = []; this.inflight = false; this.timer = null; this.enabled = config.ingest.persist;
  }
  get size() { return this.routine.length + this.critical.length; }
  start() { if (!this.timer) { this.timer = setInterval(() => this.flush().catch(() => {}), this.cfg.persistFlushMs); this.timer.unref(); } }
  stop() { clearInterval(this.timer); this.timer = null; }

  push(doc, critical) {
    if (!this.enabled) return;
    if (critical) this.critical.push(doc);
    else {
      this.routine.push(doc);
      if (this.routine.length > this.cfg.maxPersistBuffer) { // overload protection
        const drop = this.routine.length - this.cfg.maxPersistBuffer;
        this.routine.splice(0, drop); this.metrics.inc('persistDropped', drop);
      }
    }
    if (this.size >= this.cfg.persistBatch && !this.inflight) this.flush().catch(() => {});
  }

  async flush() {
    if (this.inflight || !this.size) return;
    this.inflight = true;
    try {
      while (this.size) {
        const take = this.cfg.persistBatch * 2;
        const docs = this.critical.splice(0, take);
        if (docs.length < take) docs.push(...this.routine.splice(0, take - docs.length));
        const t0 = performance.now();
        try {
          await this.model.collection.insertMany(docs, { ordered: false });
          this.metrics.inc('persisted', docs.length);
        } catch (e) {
          const werr = e.writeErrors || [];
          const dups = werr.filter((w) => (w.code ?? w.err?.code) === 11000).length;
          const other = werr.length - dups;
          const inserted = Math.max(0, docs.length - werr.length);
          this.metrics.inc('persisted', inserted); this.metrics.inc('persistDuplicates', dups);
          if (other > 0 || !werr.length) { this.metrics.inc('persistErrors', other || docs.length); log.warn('persist error:', e.message?.slice(0, 120)); }
        }
        this.metrics.observe('persist', performance.now() - t0);
        if (this.size < this.cfg.persistBatch) break; // let timer pick up the remainder
      }
    } finally { this.inflight = false; }
  }
  /** Flush everything (used on shutdown and in tests). */
  async drain() { while (this.size || this.inflight) { await this.flush(); await new Promise((r) => setTimeout(r, 5)); } }
}
module.exports = { Persister };
