'use strict';
/**
 * Authoritative in-memory CURRENT STATE of every vehicle.
 *
 * Lateness / ordering policy (documented in docs/architecture.md):
 *   1. An event is applied to the current state only if it is NEWER than the state:
 *        ts > state.ts  OR  (ts == state.ts AND seq > state.seq)
 *   2. Otherwise it is "stale": it is still stored in the immutable history (if within the
 *      allowed lateness window) and still used for road observations (which are event-time
 *      based), but it never overwrites the live state and is never broadcast as a live position.
 *   3. Sequence numbers are also used to estimate lost events (gaps).
 */
class VehicleRegistry {
  constructor(city, maxAutoRegister = 5000) {
    this.city = city; this.map = new Map(); this.maxAuto = maxAutoRegister; this.autoCount = 0;
  }
  register(meta) {
    const s = this.map.get(meta.vehicleId) || {};
    const st = {
      vehicleId: meta.vehicleId, fleetId: meta.fleetId, kind: meta.kind, name: meta.name || meta.vehicleId,
      capabilities: meta.capabilities || [], depotId: meta.depotId || null,
      lat: s.lat ?? meta.lat ?? 0, lon: s.lon ?? meta.lon ?? 0, speed: s.speed ?? 0, heading: s.heading ?? 0, accel: s.accel ?? 0,
      brake: s.brake ?? 0, temp: s.temp ?? 85, vib: s.vib ?? 0.1, fuel: s.fuel ?? 100, status: s.status ?? meta.status ?? 'IDLE',
      edgeId: s.edgeId ?? null, zone: s.zone ?? this.city.zoneOf(meta.lat ?? 0, meta.lon ?? 0),
      seq: s.seq ?? -1, ts: s.ts ?? 0, eventId: s.eventId ?? null, trust: meta.trust ?? s.trust ?? 0.75, rev: s.rev ?? 0,
      updatedAt: s.updatedAt ?? 0, dirtyPersist: true, simulated: meta.simulated ?? s.simulated ?? false, lastSeqBySource: s.lastSeqBySource || {},
    };
    this.map.set(meta.vehicleId, st);
    return st;
  }
  get(id) { return this.map.get(id); }
  has(id) { return this.map.has(id); }
  all() { return this.map.values(); }
  get size() { return this.map.size; }

  /** Ensure unknown external vehicles get a record (bounded to avoid memory abuse). */
  ensureFor(ev) {
    let s = this.map.get(ev.vehicleId);
    if (s) return s;
    if (this.autoCount >= this.maxAuto) return null;
    this.autoCount++;
    s = this.register({
      vehicleId: ev.vehicleId, fleetId: ev.payload.fleetId || ev.sourceId, kind: ev.payload.kind || 'PERSONAL',
      lat: ev.payload.lat, lon: ev.payload.lon, simulated: false,
    });
    return s;
  }

  /**
   * @returns {'applied'|'stale'|'unknown'}
   */
  apply(ev) {
    const s = this.ensureFor(ev);
    if (!s) return { result: 'unknown' };
    // sequence-gap accounting (per source stream)
    const last = s.lastSeqBySource[ev.sourceId];
    let gap = 0;
    if (last != null && ev.seq > last + 1) gap = ev.seq - last - 1;
    if (last == null || ev.seq > last) s.lastSeqBySource[ev.sourceId] = ev.seq;
    const newer = ev.ts > s.ts || (ev.ts === s.ts && ev.seq > s.seq);
    if (!newer) return { result: 'stale', state: s, gap };
    const p = ev.payload;
    s.lat = p.lat; s.lon = p.lon; s.speed = p.speed;
    if (p.heading != null) s.heading = p.heading;
    if (p.accel != null) s.accel = p.accel;
    if (p.brake != null) s.brake = p.brake;
    if (p.temp != null) s.temp = p.temp;
    if (p.vib != null) s.vib = p.vib;
    if (p.fuel != null) s.fuel = p.fuel;
    if (p.status != null) s.status = p.status;
    s.edgeId = p.edgeId ?? s.edgeId;
    s.zone = this.city.zoneOf(p.lat, p.lon);
    s.seq = ev.seq; s.ts = ev.ts; s.eventId = ev.eventId; s.updatedAt = Date.now(); s.rev++; s.dirtyPersist = true;
    return { result: 'applied', state: s, gap };
  }
}
module.exports = { VehicleRegistry };
