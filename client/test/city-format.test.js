import { describe, it, expect } from 'vitest';
import { indexCity, routeLatLngs, heatColor } from '../src/lib/city.js';
import { fmtDur, fmtDist, pct, fmtNum, fmtBytes, cls, riskScore, riskBand } from '../src/lib/format.js';

const city = { nodes: [['A', 1, 2, 0], ['B', 3, 4, 1]], edges: [['E1', 'A', 'B', 'BRIDGE', 'Central Bridge', 100, 50]] };
describe('city index', () => {
  it('indexes nodes and edges with geometry', () => {
    const c = indexCity(city); expect(c.nodeIdx.get('B')).toMatchObject({ lat: 3, signal: true }); expect(c.edgeIdx.get('E1').path).toEqual([[1, 2], [3, 4]]);
    expect(routeLatLngs(c, ['A', 'B', 'missing'])).toEqual([[1, 2], [3, 4]]);
  });
  it('heat colour ramps mint → pink and clamps', () => {
    expect(heatColor(0)).toBe('rgb(52,211,153)'); expect(heatColor(1)).toBe('rgb(239,68,68)'); expect(heatColor(-5)).toBe(heatColor(0)); expect(heatColor(9)).toBe(heatColor(1));
  });
});
describe('formatters', () => {
  it('formats durations, distances, percentages and sizes', () => {
    expect(fmtDur(45)).toBe('45s'); expect(fmtDur(125)).toBe('2m 05s'); expect(fmtDur(null)).toBe('—'); expect(fmtDist(750)).toBe('750 m'); expect(fmtDist(1500)).toBe('1.5 km');
    expect(pct(0.256)).toBe('26%'); expect(pct(0.256, 1)).toBe('25.6%'); expect(fmtNum(12345)).toBe('12.3k'); expect(fmtNum(2500000)).toBe('2.50M'); expect(fmtBytes(2048)).toBe('2.0 kB');
    expect(cls('a', false, 'b')).toBe('a b');
  });
});

describe('risk score (heuristic priority 0-100, not a probability)', () => {
  it('rounds and clamps to 0-100', () => { expect(riskScore(0.804)).toBe(80); expect(riskScore(-1)).toBe(0); expect(riskScore(7)).toBe(100); expect(riskScore(undefined)).toBe(0); });
  it('maps scores to the documented bands', () => { expect(riskBand(0)).toBe('low'); expect(riskBand(24)).toBe('low'); expect(riskBand(25)).toBe('moderate'); expect(riskBand(50)).toBe('high'); expect(riskBand(75)).toBe('critical'); expect(riskBand(100)).toBe('critical'); });
});
