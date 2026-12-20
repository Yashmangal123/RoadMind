'use strict';
/**
 * Boots the REAL application (Express + Socket.IO + services + MongoDB) on an ephemeral port.
 * Needs a MongoDB-compatible database: set TEST_MONGO_URI (default mongodb://127.0.0.1:27017) — a throw-away
 * database named roadmind_test_<suite> is created and dropped. If no database is reachable the suite is SKIPPED
 * with a clear message instead of failing (unless REQUIRE_TEST_DB=1, as in CI).
 */
const base = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017';
const suite = (process.argv[1] || 'suite').replace(/.*[\\/]/, '').replace(/\W+/g, '_');
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = `${base.replace(/\/[^/]*$/, (m) => (m.length > 1 && !m.includes(':') ? '' : m))}`.replace(/\/$/, '') + `/roadmind_test_${suite}`;
process.env.LOG_LEVEL = 'error';
process.env.JWT_SECRET = 'integration-test-secret-integration-test-secret';
process.env.DEMO_MODE = 'true';

const http = require('http');
const mongoose = require('mongoose');
const { io: ioc } = require('socket.io-client');
const config = require('../../src/config');
const { ensureIndexes } = require('../../src/models');
const { seedUsers } = require('../../src/seed');
const { createContext } = require('../../src/context');
const { createApp } = require('../../src/app');
const { createSocketServer } = require('../../src/sockets');
const { Broadcaster } = require('../../src/sockets/broadcaster');

async function boot() {
  try { await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 3000 }); } catch (e) {
    // CI sets REQUIRE_TEST_DB=1 so a missing database FAILS the run instead of silently skipping 33 tests.
    if (process.env.REQUIRE_TEST_DB === '1') throw new Error(`REQUIRE_TEST_DB=1 but no MongoDB at ${config.mongoUri}: ${e.message}`);
    return null;
  }
  await mongoose.connection.dropDatabase();
  await ensureIndexes({ warn() {} }); await seedUsers();
  const ctx = createContext(config); const app = createApp(ctx); const server = http.createServer(app);
  ctx.io = createSocketServer(server, ctx); ctx.broadcaster = new Broadcaster({ io: ctx.io, ctx });
  ctx.sim.seed_(); ctx.broadcaster._refreshNaive();
  ctx.pipeline.start(); ctx.hazards.start(); ctx.warnings.start(); ctx.dispatch.start(); ctx.broadcaster.start();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];
  const api = async (method, path, { token, body, headers } = {}) => {
    const res = await fetch(`${url}/api${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null; try { data = await res.json(); } catch { /* empty */ }
    return { status: res.status, data, headers: res.headers };
  };
  const login = async (email, password) => (await api('POST', '/auth/login', { body: { email, password } })).data.token;
  const tokens = {
    admin: () => login('admin@roadmind.dev', 'Admin@123'), dispatcher: () => login('dispatcher@roadmind.dev', 'Dispatch@123'), fleet: () => login('fleet@roadmind.dev', 'Fleet@123'),
    observer: () => login('observer@roadmind.dev', 'Observer@123'), responder: () => login('responder@roadmind.dev', 'Responder@123'),
  };
  const connect = (token) => new Promise((resolve, reject) => {
    const s = ioc(url, { auth: { token }, transports: ['websocket'], reconnection: false }); sockets.push(s);
    s.on('connect', () => resolve(s)); s.on('connect_error', (e) => reject(e));
  });
  const subscribe = (s, rooms) => new Promise((r) => s.emit('subscribe', { rooms }, r));
  const close = async () => {
    sockets.forEach((s) => s.close()); ctx.sim.stop(); ctx.pipeline.stop(); ctx.hazards.stop(); ctx.dispatch.stop(); ctx.warnings.stop(); ctx.broadcaster.stop();
    try { await ctx.persister.drain(); } catch { /* ignore */ }
    await new Promise((r) => ctx.io.close(r)); await new Promise((r) => server.close(r));
    try { await mongoose.connection.dropDatabase(); } catch { /* ignore */ } await mongoose.disconnect();
  };
  return { ctx, url, api, tokens, connect, subscribe, close };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000, step = 50) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(step); } };
module.exports = { boot, sleep, until };
