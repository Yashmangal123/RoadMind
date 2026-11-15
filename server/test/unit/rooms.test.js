'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { authorizeRoom, defaultRooms } = require('../../src/sockets/rooms');
const { build } = require('../../src/services/city/cityGraph');

const city = build();
const ctx = { city, registry: { get: (id) => (id === 'CAR-1' ? { fleetId: 'FLEET-A' } : null) }, emergencies: { map: new Map([['EM-1', { assignedUnits: ['AMB-01'] }]]) } };
const U = { admin: { role: 'ADMIN' }, disp: { role: 'DISPATCHER' }, obs: { role: 'OBSERVER' }, fleet: { role: 'FLEET_MANAGER', fleetIds: ['FLEET-A'] }, resp: { role: 'RESPONDER', vehicleId: 'AMB-01' } };
const can = (u, room) => authorizeRoom(U[u], room, ctx);

test('everyone may join the public city overview; nobody can join unknown room kinds', () => {
  for (const u of Object.keys(U)) { assert.ok(can(u, 'city:overview'), u); assert.ok(!can(u, 'admin:secrets'), u); assert.ok(!can(u, 'city:other'), u); }
});
test('staff roles may join zone, dispatch and metrics rooms; fleet managers and responders may not', () => {
  for (const u of ['admin', 'disp', 'obs']) for (const r of ['zone:Z-1-2', 'dispatch:operations', 'metrics:live']) assert.ok(can(u, r), `${u} ${r}`);
  for (const u of ['fleet', 'resp']) for (const r of ['zone:Z-1-2', 'dispatch:operations', 'metrics:live']) assert.ok(!can(u, r), `${u} ${r}`);
});
test('zone ids are validated against the real grid', () => { assert.ok(!can('admin', 'zone:Z-9-9')); assert.ok(!can('admin', 'zone:../etc')); });
test('fleet managers can only join their own fleet rooms', () => {
  assert.ok(can('fleet', 'fleet:FLEET-A')); assert.ok(!can('fleet', 'fleet:FLEET-B')); assert.ok(can('admin', 'fleet:FLEET-B')); assert.ok(!can('resp', 'fleet:FLEET-A'));
});
test('vehicle rooms: responders only their own unit; fleet managers only vehicles of their fleet', () => {
  assert.ok(can('resp', 'vehicle:AMB-01')); assert.ok(!can('resp', 'vehicle:AMB-02')); assert.ok(can('fleet', 'vehicle:CAR-1')); assert.ok(!can('fleet', 'vehicle:CAR-2')); assert.ok(!can('obs', 'vehicle:CAR-1') === false);
});
test('responder rooms are private to the unit (and dispatch staff)', () => {
  assert.ok(can('resp', 'responder:AMB-01')); assert.ok(!can('resp', 'responder:AMB-02')); assert.ok(can('disp', 'responder:AMB-02')); assert.ok(!can('obs', 'responder:AMB-01')); assert.ok(!can('fleet', 'responder:AMB-01'));
});
test('incident rooms: responders only for incidents they are assigned to', () => {
  assert.ok(can('resp', 'incident:EM-1')); assert.ok(!can('resp', 'incident:EM-2')); assert.ok(can('disp', 'incident:EM-2')); assert.ok(!can('fleet', 'incident:EM-1'));
});
test('malformed room names are rejected (injection, length, non-strings)', () => {
  for (const r of ['fleet:../../x', 'vehicle:a b', 'fleet:' + 'x'.repeat(100), '', 'zone', null, 42, {}, ['city:overview']]) assert.ok(!authorizeRoom(U.admin, r, ctx), String(r));
});
test('default rooms follow the role', () => {
  assert.ok(defaultRooms(U.admin).includes('dispatch:operations')); assert.ok(!defaultRooms(U.fleet).includes('dispatch:operations'));
  assert.deepStrictEqual(defaultRooms(U.fleet).sort(), ['city:overview', 'fleet:FLEET-A']); assert.ok(defaultRooms(U.resp).includes('responder:AMB-01'));
});
