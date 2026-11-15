'use strict';
/** Builds and wires every service. Used by the server entry point and by integration tests. */
const baseConfig = require('./config');
const bus = require('./utils/bus');
const models = require('./models');
const { build: buildCity } = require('./services/city/cityGraph');
const { EdgeState } = require('./services/routing/edgeState');
const { Router } = require('./services/routing/router');
const { Metrics } = require('./services/metrics/metrics');
const { VehicleRegistry } = require('./services/telemetry/vehicleRegistry');
const { Pipeline } = require('./services/telemetry/pipeline');
const { Persister } = require('./services/telemetry/persister');
const { HazardEngine } = require('./services/intelligence/hazardEngine');
const { RiskMap } = require('./services/intelligence/risk');
const { WarningService } = require('./services/intelligence/warnings');
const { VehicleAlerts } = require('./services/intelligence/vehicleAlerts');
const { createIntelligenceHooks } = require('./services/intelligence');
const { Simulator } = require('./services/simulation/simulator');
const { StressRunner } = require('./services/simulation/stress');
const { ScenarioRunner } = require('./services/simulation/scenarios');
const { EmergencyService } = require('./services/emergencies/emergencyService');
const { DispatchService } = require('./services/dispatch/dispatchService');
const { Analytics } = require('./services/analytics/analytics');

function createContext(config = baseConfig) {
  const metrics = new Metrics(); const city = buildCity(); const registry = new VehicleRegistry(city);
  const edgeState = new EdgeState(city, config.intelligence.types); const router = new Router(city, edgeState);
  const persister = new Persister({ model: models.TelemetryEvent, metrics, config });
  const hazards = new HazardEngine({ city, edgeState, registry, config, bus, metrics, models });
  const vehicleAlerts = new VehicleAlerts({ config, bus, city, models });
  const risk = new RiskMap({ city, edgeState, hazardEngine: hazards, bus, config });
  const hooks = createIntelligenceHooks({ city, edgeState, hazardEngine: hazards, vehicleAlerts, config, metrics });
  const pipeline = new Pipeline({ config, registry, metrics, persister, hooks });
  const sim = new Simulator({ city, router, edgeState, registry, pipeline, hazards, bus, metrics, config });
  const warnings = new WarningService({ city, registry, hazardEngine: hazards, bus, config, metrics, models, routeRelevance: (...a) => sim.routeRelevance(...a) });
  const emergencies = new EmergencyService({ city, models, bus, config, metrics });
  const dispatch = new DispatchService({ city, router, edgeState, registry, sim, bus, config, models, metrics, hazards, emergencies });
  const ctx = { config, bus, models, metrics, city, registry, edgeState, router, persister, hazards, vehicleAlerts, risk, pipeline, sim, warnings, emergencies, dispatch };
  ctx.stress = new StressRunner(ctx); ctx.scenarios = new ScenarioRunner(ctx); ctx.analytics = new Analytics(ctx);
  hooks.onApplied = (state, ev) => ctx.broadcaster && ctx.broadcaster.onApplied(state, ev); pipeline.hooks.onApplied = hooks.onApplied;

  /** Clean slate for repeatable demos: world conditions, hazards, warnings, active emergencies, vehicle positions. */
  ctx.control = {
    async resetWorld() {
      const wasRunning = sim.state === 'running';
      for (const e of emergencies.active()) { try { await emergencies.cancel(e.emergencyId, 'system', 'world reset'); } catch { /* ignore */ } }
      const gone = [...hazards.hazards.values()].map((h) => ({ ...hazards.summary(h), state: 'EXPIRED' }));
      emergencies.reset(); dispatch.reset(); hazards.reset(); warnings.reset(); edgeState.hazards.clear(); edgeState.hazardEdge.clear(); edgeState.measured.clear(); edgeState.bump();
      for (const h of gone) bus.emit('hazard:resolved', h);
      sim.reset(); risk.last.clear(); risk.hist.clear(); risk.current.clear();
      bus.emit('simulation:reset', {});
      if (wasRunning && sim.state !== 'running') sim.start();
      return sim.status();
    },
  };
  return ctx;
}
module.exports = { createContext };
