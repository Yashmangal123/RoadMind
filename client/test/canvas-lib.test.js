import { describe, it, expect } from 'vitest';
import { categoryOf, mergeStream, targetOf, stripGlyph } from '../src/lib/events.js';
import { MODES, SECONDARY, allowedPath, homeFor, modesFor, secondaryFor } from '../src/lib/nav.js';
import { buildOverlay } from '../src/lib/overlay.js';
import { nodesFrom } from '../src/components/cases/EvidenceConstellation.jsx';
import { ui } from '../src/lib/ui.js';

describe('timeline helpers', () => {
  it('categorises event kinds into the filter groups', () => {
    expect(categoryOf('HAZARD_CORROBORATED')).toBe('hazards');
    expect(categoryOf('EMERGENCY_CREATED')).toBe('dispatch');
    expect(categoryOf('DISPATCHED')).toBe('dispatch');
    expect(categoryOf('V2V')).toBe('v2v');
    expect(categoryOf('STRESS_START')).toBe('system');
    expect(categoryOf('SCENARIO')).toBe('system');
  });
  it('merges V2V warnings newest-first and drops the duplicate plain-text WARNING rows', () => {
    const out = mergeStream([{ id: 'a', at: 10, kind: 'HAZARD_DETECTED', text: 'x' }, { id: 'b', at: 30, kind: 'WARNING', text: 'dup' }], [{ at: 20, vehicleId: 'CAR-1', label: 'Road obstruction', distanceM: 120 }]);
    expect(out.map((e) => e.at)).toEqual([20, 10]);
    expect(out[0].text).toContain('CAR-1'); expect(out[0].kind).toBe('V2V'); expect(out.some((e) => e.kind === 'WARNING')).toBe(false);
  });
  it('links events to the map object they describe', () => {
    expect(targetOf({ hazardId: 'HZ-1', vehicleId: 'V' })).toEqual({ type: 'hazard', id: 'HZ-1' });
    expect(targetOf({ emergencyId: 'EM-1' })).toEqual({ type: 'emergency', id: 'EM-1' });
    expect(targetOf({ vehicleId: 'BUS-1' })).toEqual({ type: 'vehicle', id: 'BUS-1' });
    expect(targetOf({ text: 'system' })).toBeNull();
  });
  it('strips leading glyphs from scenario text', () => { expect(stripGlyph('▶ Scenario started')).toBe('Scenario started'); expect(stripGlyph('Plain')).toBe('Plain'); });
});

describe('navigation model', () => {
  it('keeps the original role rules', () => {
    expect(modesFor('FLEET_MANAGER').map((m) => m.id)).toEqual(['observe']);
    expect(modesFor('OBSERVER').map((m) => m.id)).toEqual(['observe', 'dispatch']);
    expect(modesFor('RESPONDER')).toEqual([]);
    expect(secondaryFor('RESPONDER').map((n) => n.to)).toEqual(['/hud']);
    expect(secondaryFor('ADMIN').map((n) => n.to)).toContain('/users');
    expect(secondaryFor('DISPATCHER').map((n) => n.to)).not.toContain('/users');
    expect(secondaryFor('FLEET_MANAGER').map((n) => n.to)).not.toContain('/lab');
  });
  it('guards paths by role and routes responders to the HUD', () => {
    expect(allowedPath('FLEET_MANAGER', '/dispatch')).toBe(false); expect(allowedPath('OBSERVER', '/dispatch')).toBe(true); expect(allowedPath('RESPONDER', '/')).toBe(false); expect(allowedPath('RESPONDER', '/hud')).toBe(true);
    expect(homeFor('RESPONDER')).toBe('/hud'); expect(homeFor('ADMIN')).toBe('/');
  });
  it('exposes the two map modes with distinct routes and every page once', () => {
    expect(MODES.map((m) => m.to)).toEqual(['/', '/dispatch']);
    const all = [...MODES, ...SECONDARY].map((n) => n.to); expect(new Set(all).size).toBe(all.length);
  });
});

describe('dispatch map overlay', () => {
  const cand = { recommendedId: 'AMB-06', nearestId: 'AMB-01', candidates: [
    { vehicleId: 'AMB-06', lat: 1, lon: 2, etaS: 100, riskPenaltyS: 0, score: 88, components: { ready: 1 }, route: { nodes: ['a', 'b'] }, alternatives: [] },
    { vehicleId: 'AMB-01', lat: 3, lon: 4, etaS: 240, riskPenaltyS: 90, score: 70, components: { ready: 1 }, route: { nodes: ['c', 'd'] }, alternatives: [{ profiles: ['shortest'], chosen: false, nodes: ['c', 'x', 'd'], hazards: 2, etaS: 250 }] },
  ] };
  it('draws a ring and a route per candidate and distinguishes recommended from nearest', () => {
    const o = buildOverlay(cand, 'AMB-06', () => {});
    expect(o.rings).toHaveLength(2); expect(o.routes.filter((r) => r.id.startsWith('r:AMB'))).toHaveLength(2);
    const rec = o.rings.find((r) => r.id === 'AMB-06'); const near = o.rings.find((r) => r.id === 'AMB-01');
    expect(rec.color).toBe('#7C3AED'); expect(near.color).toBe('#0EA5E9'); expect(near.dash).toBeTruthy(); expect(rec.weight).toBeGreaterThan(near.weight);
    expect(near.tip).toContain('90 s hazard');
  });
  it('adds the selected unit\'s shortest route only when the backend returned one', () => {
    expect(buildOverlay(cand, 'AMB-06', () => {}).routes.some((r) => r.id === 'r:shortest')).toBe(false);
    expect(buildOverlay(cand, 'AMB-01', () => {}).routes.some((r) => r.id === 'r:shortest')).toBe(true);
    expect(buildOverlay(null, null)).toBeNull();
  });
});

describe('evidence constellation data', () => {
  it('uses per-vehicle weights and trust for live hazards', () => {
    const { mode, nodes } = nodesFrom({ hazard: { evidence: [{ vehicleId: 'A', kind: 'x', distM: 5 }] }, explanation: { factors: [{ vehicleId: 'A', weight: 0.2, trust: 0.75, severity: 0.6 }, { vehicleId: 'B', weight: 0.3, trust: 0.5, severity: 0.4 }] } });
    expect(mode).toBe('weighted'); expect(nodes.map((n) => n.id)).toEqual(['B', 'A']); expect(nodes[1].distM).toBe(5);
  });
  it('falls back to stored reports (no invented weights) for historical hazards', () => {
    const { mode, nodes } = nodesFrom({ hazard: { evidence: [] }, observations: [{ vehicleId: 'A', severity: 0.4 }, { vehicleId: 'A', severity: 0.9 }, { vehicleId: 'B', severity: 0.5 }], explanation: { factors: [] } });
    expect(mode).toBe('reports'); expect(nodes).toHaveLength(2); expect(nodes.find((n) => n.id === 'A').severity).toBe(0.9); expect(nodes.every((n) => n.weight === undefined)).toBe(true);
  });
  it('returns nothing when there is no evidence', () => { expect(nodesFrom(null).nodes).toEqual([]); expect(nodesFrom({ hazard: {}, explanation: {} }).nodes).toEqual([]); });
});

describe('ui store', () => {
  it('selects, focuses and clears; follow only applies to vehicles', () => {
    ui.select({ type: 'vehicle', id: 'V1' }); ui.follow('V1'); expect(ui.get().followId).toBe('V1');
    ui.select({ type: 'hazard', id: 'H1' }); expect(ui.get().followId).toBeNull();
    ui.focusOn(1, 2); const k1 = ui.get().focus.k; ui.focusOn(1, 2); expect(ui.get().focus.k).not.toBe(k1);
    ui.clearSelection(); expect(ui.get().selection).toBeNull();
  });
});
