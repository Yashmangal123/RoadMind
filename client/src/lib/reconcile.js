/**
 * Historical + live reconciliation for a vehicle's telemetry timeline.
 *
 * Guarantees (unit-tested in test/reconcile.test.js):
 *  - events are de-duplicated by eventId (history fetch and the live socket stream overlap by design)
 *  - the result is ordered by (timestamp, sequence) ascending regardless of arrival order
 *  - the list is capped so a long-running view cannot grow without bound
 * Live payloads use the compact shape {id,e,s,ts,t,p}; history uses {eventId,seq,ts,eventType,payload}.
 */
export const normalizeEvent = (ev) => {
  if (!ev) return null;
  if (ev.eventId !== undefined) return { eventId: ev.eventId, ts: ev.ts, seq: ev.seq ?? ev.sequenceNumber ?? 0, type: ev.eventType, p: ev.payload || {}, live: false };
  return { eventId: ev.e, ts: ev.ts, seq: ev.s ?? 0, type: ev.t, p: ev.p || {}, live: true };
};

export function mergeTelemetry(existing, incoming, cap = 400) {
  const byId = new Map();
  for (const e of existing) byId.set(e.eventId, e);
  let added = 0;
  for (const raw of incoming) {
    const e = raw && raw.eventId !== undefined && raw.type !== undefined ? raw : normalizeEvent(raw);
    if (!e || e.eventId == null || byId.has(e.eventId)) continue;
    byId.set(e.eventId, e); added++;
  }
  if (!added) return existing;
  const out = [...byId.values()].sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  return out.length > cap ? out.slice(out.length - cap) : out;
}
