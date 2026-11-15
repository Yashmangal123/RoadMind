'use strict';
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { User } = require('../models');
const { authorizeRoom, defaultRooms } = require('./rooms');
const log = require('../utils/logger');

/** Creates the Socket.IO server with JWT handshake auth and server-enforced room subscriptions. */
function createSocketServer(httpServer, ctx) {
  const io = new Server(httpServer, {
    cors: { origin: config.clientOrigins, credentials: true },
    transports: ['websocket', 'polling'],
    perMessageDeflate: { threshold: 1024 }, // compress only larger payloads (snapshots / batches)
    maxHttpBufferSize: 1e5, pingInterval: 20000, pingTimeout: 20000,
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.replace(/^Bearer /, '');
      if (!token) return next(new Error('AUTH_REQUIRED'));
      const p = jwt.verify(token, config.jwtSecret);
      const u = await User.findById(p.sub).lean();
      if (!u || !u.active) return next(new Error('AUTH_INVALID'));
      socket.user = { id: String(u._id), email: u.email, name: u.name, role: u.role, fleetIds: u.fleetIds || [], vehicleId: u.vehicleId || null };
      next();
    } catch (e) { next(new Error('AUTH_INVALID')); }
  });

  io.on('connection', (socket) => {
    const user = socket.user;
    for (const r of defaultRooms(user)) socket.join(r);
    ctx.metrics.inc('emits', 0);
    socket.emit('hello', { user: { email: user.email, role: user.role, name: user.name }, rooms: [...socket.rooms].filter((r) => r !== socket.id), serverTime: Date.now() });

    /** subscribe: {rooms:[...], snapshot:true} → ack {joined, denied, snapshots} */
    socket.on('subscribe', (req, ack) => {
      const rooms = Array.isArray(req?.rooms) ? req.rooms.slice(0, 32) : [];
      const joined = []; const denied = []; const snapshots = {};
      for (const room of rooms) {
        if (!authorizeRoom(user, room, ctx)) { denied.push(room); continue; }
        socket.join(room); joined.push(room);
        if (req.snapshot !== false) { const s = ctx.broadcaster.snapshotFor(room, user); if (s) snapshots[room] = s; }
      }
      if (denied.length) log.debug(`socket ${user.email} denied rooms`, denied);
      typeof ack === 'function' && ack({ ok: true, joined, denied, snapshots, serverTime: Date.now() });
    });
    socket.on('unsubscribe', (req, ack) => {
      const rooms = Array.isArray(req?.rooms) ? req.rooms.slice(0, 64) : [];
      for (const r of rooms) { if (typeof r === 'string' && r !== 'city:overview') socket.leave(r); }
      typeof ack === 'function' && ack({ ok: true });
    });
    socket.on('ping:rtt', (_, ack) => typeof ack === 'function' && ack(Date.now()));
    socket.on('client:stats', (s) => {
      if (!s || typeof s !== 'object') return;
      const n = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1e6, v)) : 0);
      ctx.metrics.reportClient(socket.id, { fps: n(s.fps), msgRate: n(s.msgRate), renderMs: n(s.renderMs), dropped: n(s.dropped), rtt: s.rtt != null ? n(s.rtt) : null });
    });
    socket.on('disconnect', () => ctx.metrics.dropClient(socket.id));
  });
  ctx.metrics.gauge('connectedClients', () => io.engine.clientsCount);
  return io;
}
module.exports = { createSocketServer };
