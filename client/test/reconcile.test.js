import { describe, it, expect } from 'vitest';
import { mergeTelemetry, normalizeEvent } from '../src/lib/reconcile.js';

const hist = (id, ts, seq) => ({ eventId: id, ts, seq, eventType: 'TELEMETRY', payload: { speed: 10 } });
const live = (id, ts, s) => ({ id: 'V', e: id, ts, s, t: 'TELEMETRY', p: { speed: 20 } });

describe('historical + live reconciliation', () => {
  it('normalises both history and live payload shapes', () => {
    expect(normalizeEvent(hist('a', 5, 1))).toMatchObject({ eventId: 'a', ts: 5, seq: 1, live: false });
    expect(normalizeEvent(live('b', 6, 2))).toMatchObject({ eventId: 'b', ts: 6, seq: 2, live: true, type: 'TELEMETRY' });
    expect(normalizeEvent(null)).toBeNull();
  });
  it('de-duplicates events that appear in both the history fetch and the live stream', () => {
    const merged = mergeTelemetry([], [hist('a', 1, 1), hist('b', 2, 2)]);
    const again = mergeTelemetry(merged, [live('b', 2, 2), live('c', 3, 3)]);
    expect(again.map((e) => e.eventId)).toEqual(['a', 'b', 'c']);
  });
  it('orders by timestamp then sequence regardless of arrival order', () => {
    const m = mergeTelemetry([], [hist('c', 30, 3), hist('a', 10, 1), hist('b2', 20, 5), hist('b1', 20, 4)]);
    expect(m.map((e) => e.eventId)).toEqual(['a', 'b1', 'b2', 'c']);
  });
  it('returns the same array instance when nothing new arrived (no needless re-render)', () => {
    const m = mergeTelemetry([], [hist('a', 1, 1)]); expect(mergeTelemetry(m, [live('a', 1, 1)])).toBe(m);
  });
  it('caps the list, keeping the newest events', () => {
    const many = Array.from({ length: 50 }, (_, i) => hist(`e${i}`, i, i)); const m = mergeTelemetry([], many, 10);
    expect(m).toHaveLength(10); expect(m[0].eventId).toBe('e40'); expect(m[9].eventId).toBe('e49');
  });
  it('ignores malformed entries', () => {
    expect(mergeTelemetry([], [null, undefined, {}, { e: null }])).toEqual([]);
  });
});
