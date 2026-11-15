import { describe, it, expect, beforeEach } from 'vitest';
import { applyPositionRows, upsertTimeline, upsertHazard, upsertEmergency, applyRoute, roomsFor, vehicles, getView, resetWorldState } from '../src/lib/store.js';

const flush = () => new Promise((r) => setTimeout(r, 40));
beforeEach(() => { vehicles.clear(); resetWorldState(); });

describe('position stream', () => {
  it('applies compact rows and decodes status/kind codes', () => {
    applyPositionRows([['CAR-1', 18.5, 73.8, 42, 90, 1, 5, 0], ['AMB-1', 18.6, 73.9, 80, 10, 5, 9, 4]]);
    expect(vehicles.get('CAR-1')).toMatchObject({ lat: 18.5, speed: 42, status: 'MOVING', kind: 'PERSONAL', seq: 5 });
    expect(vehicles.get('AMB-1')).toMatchObject({ status: 'EN_ROUTE', kind: 'AMBULANCE' });
  });
  it('never lets an older sequence overwrite a newer one (out-of-order delivery)', () => {
    applyPositionRows([['X', 1, 1, 50, 0, 1, 10, 0]]); applyPositionRows([['X', 9, 9, 5, 0, 1, 7, 0]]);
    expect(vehicles.get('X')).toMatchObject({ lat: 1, speed: 50, seq: 10 });
    applyPositionRows([['X', 2, 2, 60, 0, 1, 11, 0]]); expect(vehicles.get('X').lat).toBe(2);
  });
  it('accepts a restarted sequence (simulation reset) instead of ignoring the vehicle forever', () => {
    applyPositionRows([['Y', 1, 1, 10, 0, 1, 5000, 0]]); applyPositionRows([['Y', 3, 3, 10, 0, 1, 2, 0]]);
    expect(vehicles.get('Y').lat).toBe(3);
  });
  it('full rows carry the extra telemetry fields', () => {
    applyPositionRows([['Z', 1, 1, 30, 0, 1, 3, -2.5, 88, 0.2, 55, 0.1, 12345]], { full: true });
    expect(vehicles.get('Z')).toMatchObject({ accel: -2.5, temp: 88, vib: 0.2, fuel: 55, brake: 0.1 });
  });
});

describe('timeline, hazards, emergencies', () => {
  it('de-duplicates timeline events that arrive through two rooms', () => {
    expect(upsertTimeline({ id: 't1', at: 1, text: 'x', kind: 'K' })).toBe(true); expect(upsertTimeline({ id: 't1', at: 1, text: 'x', kind: 'K' })).toBe(false);
  });
  it('tracks hazards and drops them when resolved or expired', async () => {
    upsertHazard({ id: 'H1', state: 'ACTIVE', confidence: 0.9 }); upsertHazard({ id: 'H2', state: 'DETECTED', confidence: 0.3 }); await flush();
    expect(getView().hazards.map((h) => h.id)).toEqual(['H1', 'H2']); // sorted by confidence
    upsertHazard({ id: 'H1', state: 'RESOLVED', confidence: 0 }); await flush(); expect(getView().hazards.map((h) => h.id)).toEqual(['H2']);
  });
  it('ignores stale emergency revisions', async () => {
    upsertEmergency({ id: 'E1', status: 'EN_ROUTE', rev: 5, createdAt: 1 }); upsertEmergency({ id: 'E1', status: 'TRIAGED', rev: 2, createdAt: 1 }); await flush();
    expect(getView().emergencies[0].status).toBe('EN_ROUTE');
  });
  it('keeps the route geometry when later updates are compact', async () => {
    applyRoute({ a: 'A1', nodes: ['N-1', 'N-2'], eta: 90 }); applyRoute({ a: 'A1', eta: 80 }); await flush();
    expect(getView().routes.A1).toMatchObject({ eta: 80, nodes: ['N-1', 'N-2'] });
  });
});

describe('room selection by role', () => {
  it('staff subscribe to all zones plus operations rooms', () => {
    const r = roomsFor({ role: 'DISPATCHER' }); expect(r).toContain('dispatch:operations'); expect(r.filter((x) => x.startsWith('zone:'))).toHaveLength(16);
  });
  it('fleet managers only request their fleets; responders only their unit', () => {
    expect(roomsFor({ role: 'FLEET_MANAGER', fleetIds: ['F1', 'F2'] })).toEqual(['city:overview', 'fleet:F1', 'fleet:F2']);
    expect(roomsFor({ role: 'RESPONDER', vehicleId: 'AMB-01' })).toEqual(['responder:AMB-01', 'vehicle:AMB-01', 'city:overview']);
  });
});
