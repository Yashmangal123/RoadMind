'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { mulberry32 } = require('../../src/utils/prng'); const { Ring } = require('../../src/utils/ring');

test('seeded PRNG is deterministic and in [0,1)', () => {
  const a = mulberry32(42); const b = mulberry32(42); const xs = Array.from({ length: 200 }, () => a());
  assert.deepStrictEqual(xs, Array.from({ length: 200 }, () => b())); assert.ok(xs.every((x) => x >= 0 && x < 1)); assert.notDeepStrictEqual(xs, Array.from({ length: 200 }, mulberry32(43)));
});
test('ring buffer keeps only the newest N items', () => {
  const r = new Ring(3); [1, 2, 3, 4, 5].forEach((x) => r.push(x)); assert.deepStrictEqual(r.values().sort(), [3, 4, 5]);
  const st = r.stats(); assert.strictEqual(st.n, 3); assert.strictEqual(st.max, 5); assert.ok(Math.abs(st.avg - 4) < 1e-9);
});
