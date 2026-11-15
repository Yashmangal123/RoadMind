'use strict';
/** Fixed-size numeric ring buffer used for latency samples (bounded memory). */
class Ring {
  constructor(size) { this.size = size; this.buf = new Float64Array(size); this.n = 0; this.i = 0; }
  push(v) { this.buf[this.i] = v; this.i = (this.i + 1) % this.size; if (this.n < this.size) this.n++; }
  values() { return Array.from(this.buf.subarray(0, this.n)); }
  stats() {
    if (!this.n) return { n: 0, avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
    const a = Float64Array.from(this.buf.subarray(0, this.n)).sort();
    const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
    let sum = 0; for (let k = 0; k < a.length; k++) sum += a[k];
    return { n: a.length, avg: sum / a.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: a[a.length - 1] };
  }
  clear() { this.n = 0; this.i = 0; }
}
module.exports = { Ring };
