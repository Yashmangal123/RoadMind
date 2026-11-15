'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const { authRouter, usersRouter } = require('./routes/auth');

function createApp(ctx) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: config.clientOrigins, credentials: true }));
  app.use(compression({ threshold: 2048 }));
  app.use(express.json({ limit: '6mb' }));
  // REST response latency (all /api calls except high-volume telemetry ingest, which has its own latency metric)
  app.use('/api', (req, res, next) => { const t0 = process.hrtime.bigint(); res.on('finish', () => { if (!req.originalUrl.startsWith('/api/telemetry/ingest')) ctx.metrics.lat.http.push(Number(process.hrtime.bigint() - t0) / 1e6); }); next(); });
  const api = express.Router();
  // general API limiter (ingestion has its own per-source token bucket + 429 backpressure)
  api.use(rateLimit({ windowMs: 60000, limit: config.isTest ? 1e6 : 3000, standardHeaders: true, legacyHeaders: false, skip: (req) => req.path.startsWith('/telemetry/ingest'), message: { error: 'TooManyRequests', message: 'Rate limit exceeded' } }));
  api.get('/', (req, res) => res.json({ name: 'RoadMind + RescueGrid API', version: '1.0.0', docs: 'See docs/api.md', endpoints: ['/auth/*', '/vehicles', '/telemetry/*', '/hazards', '/emergencies', '/dispatch/*', '/simulation/*', '/analytics/*', '/metrics', '/health', '/city', '/users'] }));
  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use(require('./routes/vehicles')(ctx));
  api.use(require('./routes/operations')(ctx));
  api.use(require('./routes/admin')(ctx));
  api.use(notFound);
  app.use('/api', api);

  // Serve the built React app (single-service deployment)
  const dist = path.join(__dirname, '../../client/dist');
  if (config.serveClient && fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { maxAge: '1h', index: false }));
    app.get(/^\/(?!api|socket\.io).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else app.get('/', (req, res) => res.json({ name: 'RoadMind API', hint: 'Frontend not built. Run `npm run build` or start the Vite dev server.' }));
  app.use(errorHandler);
  return app;
}
module.exports = { createApp };
