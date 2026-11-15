'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { User } = require('../models');
const { authenticate, requireRole, sign, httpError } = require('../middleware/auth');
const { validate, z } = require('../middleware/validate');
const { DEMO_USERS } = require('../seed');

const router = express.Router();
const loginLimiter = rateLimit({ windowMs: 60000, limit: config.isTest ? 10000 : 30, standardHeaders: true, legacyHeaders: false, message: { error: 'TooManyRequests', message: 'Too many login attempts, try again in a minute' } });
const publicUser = (u) => ({ id: String(u._id), email: u.email, name: u.name, role: u.role, fleetIds: u.fleetIds || [], vehicleId: u.vehicleId || null, active: u.active });

router.post('/login', loginLimiter, validate(z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) })), async (req, res) => {
  const u = await User.findOne({ email: req.body.email });
  const ok = u && u.active && await bcrypt.compare(req.body.password, u.passwordHash);
  if (!ok) throw httpError(401, 'Invalid email or password');
  u.lastLoginAt = new Date(); await u.save();
  res.json({ token: sign(u), user: publicUser(u) });
});

router.post('/register', validate(z.object({ email: z.string().trim().toLowerCase().email(), name: z.string().trim().min(2).max(80), password: z.string().min(8).max(200) })), async (req, res) => {
  if (!config.allowRegistration) throw httpError(403, 'Self-registration is disabled. Ask an administrator to create your account.');
  if (await User.findOne({ email: req.body.email })) throw httpError(409, 'Email already registered');
  const u = await User.create({ email: req.body.email, name: req.body.name, role: 'OBSERVER', passwordHash: await bcrypt.hash(req.body.password, 10) });
  res.status(201).json({ token: sign(u), user: publicUser(u) });
});

router.get('/me', authenticate, (req, res) => res.json({ user: req.user }));
router.get('/demo-accounts', (req, res) => {
  if (!config.demoMode) throw httpError(404, 'Not available');
  res.json({ accounts: DEMO_USERS.map(({ email, password, role, name, blurb }) => ({ email, password, role, name, blurb })) });
});

/* ---- user administration (ADMIN) ---- */
const users = express.Router();
users.use(authenticate, requireRole('ADMIN'));
users.get('/', async (req, res) => res.json({ users: (await User.find().sort({ createdAt: 1 }).lean()).map(publicUser) }));
users.post('/', validate(z.object({ email: z.string().trim().toLowerCase().email(), name: z.string().trim().min(2).max(80), password: z.string().min(8).max(200), role: z.enum(['ADMIN', 'DISPATCHER', 'FLEET_MANAGER', 'OBSERVER', 'RESPONDER']), fleetIds: z.array(z.string().max(40)).max(20).optional(), vehicleId: z.string().max(40).optional() })), async (req, res) => {
  if (await User.findOne({ email: req.body.email })) throw httpError(409, 'Email already exists');
  const u = await User.create({ ...req.body, passwordHash: await bcrypt.hash(req.body.password, 10) });
  res.status(201).json({ user: publicUser(u) });
});
users.patch('/:id', validate(z.object({ role: z.enum(['ADMIN', 'DISPATCHER', 'FLEET_MANAGER', 'OBSERVER', 'RESPONDER']).optional(), active: z.boolean().optional(), fleetIds: z.array(z.string().max(40)).optional(), vehicleId: z.string().max(40).nullable().optional() })), async (req, res) => {
  if (req.params.id === req.user.id && (req.body.active === false || (req.body.role && req.body.role !== 'ADMIN'))) throw httpError(400, 'You cannot disable or demote your own account');
  const u = await User.findByIdAndUpdate(req.params.id, req.body, { new: true }); if (!u) throw httpError(404, 'User not found');
  res.json({ user: publicUser(u) });
});
module.exports = { authRouter: router, usersRouter: users };
