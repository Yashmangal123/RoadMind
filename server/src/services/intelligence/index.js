'use strict';
/** Wires telemetry events into the collective-intelligence subsystem. */
const { extractObservations } = require('./observations');
const { KMH } = require('../city/cityGraph');

function createIntelligenceHooks({ city, edgeState, hazardEngine, vehicleAlerts, config, metrics }) {
  return {
    onEvent(ev, state, applied) {
      const obs = extractObservations(ev, state, city, config.intelligence);
      // Synthetic load-test vehicles pay the extraction cost (honest CPU measurement) but must never create hazards, congestion or DB writes in the live city.
      if (state.synthetic) return;
      for (const o of obs) hazardEngine.ingestObservation(o);
      if (applied) {
        const p = ev.payload;
        if (!obs.length) hazardEngine.clearPass({ ...state, warnHeed: p.warnHeed }, ev.ts > Date.now() ? Date.now() : Date.now());
        if (p.edgeId && p.speed > 3 && p.status !== 'AVAILABLE') {
          const e = city.edge(p.edgeId);
          if (e && p.speed >= 0) edgeState.reportSpeed(p.edgeId, p.warnHeed ? 1 : (p.speed * KMH) / e.limit);
        }
        vehicleAlerts.check(state, ev);
      }
    },
  };
}
module.exports = { createIntelligenceHooks };
