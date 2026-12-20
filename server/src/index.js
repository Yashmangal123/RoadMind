'use strict';
/** RoadMind + RescueGrid server entry point. */
const http = require('http');
const mongoose = require('mongoose');
const config = require('./config');
const log = require('./utils/logger');
const { ensureIndexes, Vehicle } = require('./models');
const { createContext } = require('./context');
const { createApp } = require('./app');
const { createSocketServer } = require('./sockets');
const { Broadcaster } = require('./sockets/broadcaster');
const { seedUsers } = require('./seed');

async function main() {
  mongoose.set('strictQuery', true);
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 8000, maxPoolSize: 20 });
  log.info(`MongoDB connected (${config.mongoUri.replace(/\/\/.*@/, '//***@')})`);
  await ensureIndexes(log);
  if (config.demoMode) await seedUsers();

  const ctx = createContext(config);
  const app = createApp(ctx);
  const server = http.createServer(app);
  ctx.io = createSocketServer(server, ctx);
  ctx.broadcaster = new Broadcaster({ io: ctx.io, ctx });

  // Vehicles: identity from simulator seed; current state is restored from MongoDB when available (trust scores persist)
  ctx.sim.seed_();
  try {
    const saved = await Vehicle.find({}, 'vehicleId trust').lean();
    for (const d of saved) { const s = ctx.registry.get(d.vehicleId); if (s && typeof d.trust === 'number') s.trust = d.trust; }
  } catch (e) { log.warn('could not restore vehicle trust', e.message); }
  ctx.broadcaster._refreshNaive();

  ctx.pipeline.start(); ctx.hazards.start(); ctx.warnings.start(); ctx.dispatch.start(); ctx.broadcaster.start();
  ctx.sim.start(); // simulation runs server-side, independent of any browser

  await new Promise((res) => server.listen(config.port, res));
  log.info(`RoadMind listening on :${config.port}  (sim: ${ctx.sim.vehicles.size} vehicles, city "${ctx.city.name}", ${ctx.city.edges.length} road segments)`);

  let stopping = false;
  const shutdown = async (sig) => {
    if (stopping) return; // a second Ctrl+C / SIGTERM must not run the drain twice
    stopping = true;
    log.info(`${sig} received — shutting down`);
    try { ctx.sim.stop(); ctx.pipeline.stop(); ctx.hazards.stop(); ctx.dispatch.stop(); ctx.warnings.stop(); ctx.broadcaster.stop(); await ctx.persister.drain(); await ctx.hazards.flush(); await ctx.broadcaster.persistVehicles(); ctx.io.close(); await mongoose.disconnect(); } catch (e) { log.error(e); }
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT')); process.on('SIGTERM', () => shutdown('SIGTERM'));
  return ctx;
}
if (require.main === module) main().catch((e) => { console.error('Fatal startup error:', e.message); process.exit(1); });
module.exports = { main };
