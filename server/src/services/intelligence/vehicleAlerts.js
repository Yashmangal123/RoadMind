'use strict';
/**
 * Per-vehicle telemetry anomaly detection with hysteresis (alerts don't flap).
 *   - configurable thresholds (config.vehicleThresholds)
 *   - EWMA + z-score on engine temperature to catch abrupt jumps below the static threshold
 */
class VehicleAlerts {
  constructor({ config, bus, city, models }) {
    this.t = config.vehicleThresholds; this.bus = bus; this.city = city; this.models = models;
    this.active = new Map(); // vehicleId -> Map(code -> {level, since, message})
    this.ew = new Map(); // vehicleId -> {m, v}
    this.streak = new Map(); // `${vehicleId}|${code}` -> consecutive samples over threshold (debounce)
    this.buf = [];
  }
  list(vehicleId) { const m = this.active.get(vehicleId); return m ? [...m.entries()].map(([code, a]) => ({ code, ...a })) : []; }
  countActive() { let n = 0; for (const m of this.active.values()) n += m.size; return n; }

  check(state, ev) {
    const t = this.t; const p = ev.payload; const found = [];
    if (state.temp >= t.engineTempCritical) found.push(['ENGINE_OVERHEAT', 'critical', `Engine temperature ${state.temp.toFixed(0)}°C exceeds critical limit (${t.engineTempCritical}°C)`]);
    else if (state.temp >= t.engineTempWarn) found.push(['ENGINE_HOT', 'high', `Engine temperature ${state.temp.toFixed(0)}°C above warning level (${t.engineTempWarn}°C)`]);
    if (state.vib >= t.vibrationWarn && state.speed > 5) found.push(['HIGH_VIBRATION', 'moderate', `Vibration ${(state.vib * 100).toFixed(0)}% above threshold`]);
    const lowLimit = ['EV', 'ELECTRIC'].includes(state.kind) ? t.batteryLowPct : t.fuelLowPct;
    if (state.fuel <= lowLimit) found.push(['LOW_FUEL', state.fuel <= lowLimit / 2 ? 'high' : 'moderate', `Fuel/battery at ${state.fuel.toFixed(0)}%`]);
    const edge = state.edgeId ? this.city.edge(state.edgeId) : null;
    if (edge && !['AMBULANCE', 'FIRE_ENGINE', 'POLICE'].includes(state.kind)) {
      const lim = edge.limit * 3.6; if (state.speed / lim >= t.overspeedRatio) found.push(['OVERSPEED', 'moderate', `Speed ${state.speed.toFixed(0)} km/h vs limit ${lim.toFixed(0)} km/h`]);
    }
    // EWMA z-score on temperature
    let e = this.ew.get(state.vehicleId);
    if (!e) { e = { m: state.temp, v: 1, n: 0 }; this.ew.set(state.vehicleId, e); }
    const dev = state.temp - e.m; const sd = Math.max(Math.sqrt(e.v), 1.5);
    if (e.n > 20 && dev >= 6 && dev / sd > t.zScoreLimit && state.temp > 92) found.push(['TEMP_ANOMALY', 'high', `Engine temperature jumped ${dev.toFixed(1)}°C above its running average (z=${(dev / sd).toFixed(1)})`]);
    e.m += t.ewmaAlpha * dev * 0.5; e.v = (1 - t.ewmaAlpha) * (e.v + t.ewmaAlpha * dev * dev * 0.5); e.n++;

    let m = this.active.get(state.vehicleId); const codes = new Set(found.map((f) => f[0]));
    const NEED = { HIGH_VIBRATION: 4, OVERSPEED: 4, TEMP_ANOMALY: 2, ENGINE_HOT: 2, ENGINE_OVERHEAT: 2, LOW_FUEL: 2 };
    for (const c of ['HIGH_VIBRATION', 'OVERSPEED', 'TEMP_ANOMALY', 'ENGINE_HOT', 'ENGINE_OVERHEAT', 'LOW_FUEL']) { const k = `${state.vehicleId}|${c}`; if (codes.has(c)) this.streak.set(k, (this.streak.get(k) || 0) + 1); else this.streak.delete(k); }
    for (const [code, level, message] of found) {
      if ((this.streak.get(`${state.vehicleId}|${code}`) || 0) < (NEED[code] || 2)) continue;
      if (!m) { m = new Map(); this.active.set(state.vehicleId, m); }
      const cur = m.get(code);
      if (!cur || cur.level !== level) {
        m.set(code, { level, since: Date.now(), message });
        this._emit(state, code, level, message, true);
      } else cur.message = message;
    }
    if (m) for (const [code, a] of [...m]) {
      if (!codes.has(code)) {
        // hysteresis: clear only when comfortably below the trigger
        if (code === 'ENGINE_OVERHEAT' && state.temp > t.engineTempCritical - 4) continue;
        if (code === 'ENGINE_HOT' && state.temp > t.engineTempWarn - 4) continue;
        m.delete(code); this._emit(state, code, a.level, 'cleared', false);
      }
    }
  }
  _emit(state, code, level, message, raised) {
    const a = { vehicleId: state.vehicleId, fleetId: state.fleetId, code, level, message, raised, at: Date.now() };
    this.bus.emit('vehicle:alert', a);
    if (raised) {
      this.bus.emit('timeline', { kind: 'VEHICLE_ALERT', severity: level, text: `${state.vehicleId}: ${message}`, vehicleId: state.vehicleId, at: a.at });
      this.buf.push({ type: 'ALERT', vehicleId: state.vehicleId, severity: level, title: code, body: message, at: new Date(a.at) });
    }
  }
  async flush() {
    if (!this.models || !this.buf.length) return;
    await this.models.Notification.collection.insertMany(this.buf.splice(0, 500), { ordered: false }).catch(() => {});
  }
}
module.exports = { VehicleAlerts };
