'use strict';
const jwt = require('jsonwebtoken');
const config = require('../config');
const { User } = require('../models');

const httpError = (status, message, extra) => Object.assign(new Error(message), { status, ...extra });
const STAFF = ['ADMIN', 'DISPATCHER', 'OBSERVER'];

const safeEq = (a, b) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && require('crypto').timingSafeEqual(x, y); };
function sign(user) { return jwt.sign({ sub: String(user._id), role: user.role }, config.jwtSecret, { expiresIn: config.jwtExpires }); }

/** Verifies the Bearer JWT and loads the user (so disabled users lose access immediately). */
async function authenticate(req, res, next) {
  const h = req.headers.authorization || ''; const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) throw httpError(401, 'Authentication required');
  let p; try { p = jwt.verify(token, config.jwtSecret); } catch { throw httpError(401, 'Invalid or expired token'); }
  const u = await User.findById(p.sub).lean();
  if (!u || !u.active) throw httpError(401, 'Account unavailable');
  req.user = { id: String(u._id), email: u.email, name: u.name, role: u.role, fleetIds: u.fleetIds || [], vehicleId: u.vehicleId || null };
  next();
}
/** Role gate: requireRole('ADMIN','DISPATCHER') */
const requireRole = (...roles) => (req, res, next) => { if (!roles.includes(req.user.role)) throw httpError(403, `Role ${req.user.role} is not permitted to perform this action`); next(); };

/** Telemetry producers authenticate with x-source-id + x-api-key, or with an ADMIN JWT. */
async function ingestAuth(req, res, next) {
  const sid = req.headers['x-source-id']; const key = req.headers['x-api-key'];
  if (sid && key) {
    const expected = config.ingest.apiKeys[sid];
    if (expected && safeEq(String(key), expected)) { req.source = { sourceId: sid }; return next(); }
    throw httpError(401, 'Invalid source credentials');
  }
  await authenticate(req, res, () => {});
  if (req.user?.role !== 'ADMIN') throw httpError(403, 'Ingestion requires a source API key or an ADMIN token');
  req.source = { sourceId: null }; next();
}
module.exports = { authenticate, requireRole, ingestAuth, sign, httpError, STAFF };
