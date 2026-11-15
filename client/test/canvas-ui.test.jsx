import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const auth = { user: { name: 'Test User', role: 'ADMIN' }, city: null, logout: vi.fn() };
vi.mock('../src/lib/auth.jsx', () => ({
  useAuth: () => auth,
  CAN: { dispatch: (r) => ['ADMIN', 'DISPATCHER'].includes(r), admin: (r) => r === 'ADMIN', ops: (r) => ['ADMIN', 'DISPATCHER', 'OBSERVER'].includes(r) },
}));
vi.mock('../src/lib/api.js', async (orig) => ({ ...(await orig()), get: vi.fn(async (p) => (p.includes('scenarios') ? { scenarios: ['combined'] } : {})), post: vi.fn(async () => ({})) }));

import Sidebar from '../src/components/Sidebar.jsx';
import CommandPalette from '../src/components/CommandPalette.jsx';
import OperationalTimeline from '../src/components/OperationalTimeline.jsx';
import EvidenceConstellation from '../src/components/cases/EvidenceConstellation.jsx';
import { ToastProvider } from '../src/components/ui.jsx';
import { ui } from '../src/lib/ui.js';
import { upsertEmergency, upsertHazard, upsertTimeline, resetWorldState, vehicles } from '../src/lib/store.js';

const wrap = (el) => render(<MemoryRouter><ToastProvider>{el}</ToastProvider></MemoryRouter>);
beforeEach(() => { auth.user = { name: 'Test User', role: 'ADMIN' }; resetWorldState(); vehicles.clear(); ui.set({ paletteOpen: false, selection: null }); });
afterEach(() => { ui.closePalette(); });

describe('Sidebar', () => {
  it('shows grouped labelled links for dispatchers', () => {
    auth.user = { name: 'Dana', role: 'DISPATCHER' }; wrap(<Sidebar />);
    for (const l of ['Command Center', 'RescueGrid', 'Road Intelligence']) expect(screen.getByRole('link', { name: new RegExp(l) })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Users/ })).toBeNull();
  });
  it('hides RescueGrid and the lab from fleet managers', () => {
    auth.user = { name: 'Farah', role: 'FLEET_MANAGER' }; wrap(<Sidebar />);
    expect(screen.queryByRole('link', { name: /RescueGrid/ })).toBeNull(); expect(screen.queryByRole('link', { name: /Simulation lab/ })).toBeNull(); expect(screen.getByRole('link', { name: /Analytics/ })).toBeInTheDocument();
  });
  it('responders only get the HUD, and sign-out works', () => {
    auth.user = { name: 'Riya', role: 'RESPONDER' }; wrap(<Sidebar />);
    expect(screen.queryByRole('link', { name: /Command Center/ })).toBeNull(); expect(screen.getByRole('link', { name: /Responder HUD/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' })); expect(auth.logout).toHaveBeenCalled();
  });
});

describe('CommandPalette', () => {
  const open = () => { wrap(<CommandPalette />); act(() => ui.openPalette()); };
  it('is a labelled modal dialog with a focused combobox, and Escape closes it', () => {
    open(); const dlg = screen.getByRole('dialog', { name: 'Command palette' }); expect(dlg).toHaveAttribute('aria-modal', 'true');
    const input = screen.getByRole('combobox'); expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'Escape' }); expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('traps Tab inside the dialog and navigates results with the arrow keys', () => {
    open(); const input = screen.getByRole('combobox');
    fireEvent.keyDown(input, { key: 'Tab' }); expect(document.activeElement).toBe(input);
    const opts = screen.getAllByRole('option'); expect(opts[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowDown' }); expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
  });
  it('lists only pages the role may open and no simulation tools for non-admins', () => {
    auth.user = { name: 'Omar', role: 'OBSERVER' }; open();
    expect(screen.getByText('RescueGrid')).toBeInTheDocument(); expect(screen.queryByText('Users & Roles')).toBeNull(); expect(screen.queryByText(/Run scenario/)).toBeNull(); expect(screen.queryByText('Pause simulation')).toBeNull();
  });
  it('offers simulation tools to admins only', async () => {
    open(); expect(await screen.findByText(/Run scenario: combined/)).toBeInTheDocument(); expect(screen.getByText('Users & Roles')).toBeInTheDocument();
  });
  it('finds vehicles, active hazards and active incidents', async () => {
    vehicles.set('BUS-77', { id: 'BUS-77', lat: 1, lon: 1, kind: 'BUS', status: 'MOVING', speed: 30 });
    act(() => { upsertHazard({ id: 'HZ-1', type: 'OBSTRUCTION', state: 'ACTIVE', confidence: 0.8, edgeName: 'Central Bridge', lat: 1, lon: 1, rev: 1 }); upsertEmergency({ id: 'EM-1', category: 'MEDICAL', priority: 'P2', status: 'TRIAGED', edgeName: 'Avenue 3', lat: 1, lon: 1, rev: 1, createdAt: Date.now() }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    open(); const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'bus-77' } }); expect(screen.getByText('Focus BUS-77')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'bridge' } }); expect(screen.getByText(/Central Bridge/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'medical' } }); expect(screen.getByText(/MEDICAL · Avenue 3/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'zzzzzz' } }); expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
  });
  it('restores focus to the opener when closed', () => {
    const b = document.createElement('button'); document.body.appendChild(b); b.focus();
    open(); act(() => ui.closePalette()); expect(document.activeElement).toBe(b); b.remove();
  });
});

describe('OperationalTimeline', () => {
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  let n = 0;
  const seed = async () => {
    n += 1; const t = Date.now();
    act(() => {
      upsertTimeline({ id: `t1-${n}`, at: t - 3000, kind: 'HAZARD_DETECTED', severity: 'medium', text: 'Hazard detected on Bridge', hazardId: 'HZ-1' });
      upsertTimeline({ id: `t2-${n}`, at: t - 2000, kind: 'EMERGENCY_CREATED', severity: 'high', text: 'Collision reported', emergencyId: 'EM-1' });
      upsertTimeline({ id: `t3-${n}`, at: t - 1000, kind: 'SCENARIO', severity: 'info', text: '▶ Scenario started' });
    });
    await flush();
  };
  it('filters by category and strips glyphs from scenario text', async () => {
    ui.set({ timelineOpen: true }); await seed(); wrap(<OperationalTimeline mode="observe" city={null} />);
    expect(screen.getByText('Scenario started')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter events'), { target: { value: 'hazards' } }); expect(screen.getByText('Hazard detected on Bridge')).toBeInTheDocument(); expect(screen.queryByText('Collision reported')).toBeNull();
    fireEvent.change(screen.getByLabelText('Filter events'), { target: { value: 'dispatch' } }); expect(screen.getByText('Collision reported')).toBeInTheDocument();
  });
  it('pausing freezes the view while new events keep arriving, resuming shows them', async () => {
    ui.set({ timelineOpen: true }); await seed(); wrap(<OperationalTimeline mode="observe" city={null} />);
    fireEvent.click(screen.getByRole('button', { name: /^Pause/ })); expect(screen.getByText(/Paused — ingestion/)).toBeInTheDocument();
    act(() => { upsertTimeline({ id: `t9-${n}`, at: Date.now() + 5000, kind: 'HAZARD_ACTIVE', severity: 'high', text: 'Brand new hazard event' }); });
    await flush();
    expect(screen.queryByText('Brand new hazard event')).toBeNull(); expect(screen.getByRole('button', { name: /Resume \(1 new\)/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Resume/ })); expect(screen.getByText('Brand new hazard event')).toBeInTheDocument();
  });
  it('is a log region that does not announce every event', async () => {
    ui.set({ timelineOpen: true }); await seed(); wrap(<OperationalTimeline mode="observe" city={null} />);
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'off');
  });
});

describe('EvidenceConstellation', () => {
  const hazard = { id: 'HZ-1', state: 'CORROBORATED', confidence: 0.62 };
  const detail = { hazard: { confidence: 0.62, state: 'CORROBORATED', evidence: [] }, explanation: { summary: 'Four vehicles agree.', factors: [{ vehicleId: 'SCN-C1', weight: 0.31, trust: 0.75, severity: 0.8 }, { vehicleId: 'SCN-C2', weight: 0.3, trust: 0.5, severity: 0.7 }] } };
  it('draws one node per report with weight and trust, plus a table fallback', () => {
    render(<EvidenceConstellation hazard={hazard} detail={detail} />);
    expect(screen.getByRole('img', { name: /2 independent vehicle reports/ })).toBeInTheDocument(); expect(screen.getByLabelText(/SCN-C1: w 0.31, sensor trust 0.75/)).toBeInTheDocument();
    expect(screen.getByText('Show the evidence as a table')).toBeInTheDocument(); expect(screen.getByText('Four vehicles agree.')).toBeInTheDocument();
  });
  it('shows loading, error and empty states instead of inventing evidence', () => {
    const { rerender } = render(<EvidenceConstellation hazard={hazard} loading />); expect(screen.getByText(/Loading evidence/)).toBeInTheDocument();
    rerender(<EvidenceConstellation hazard={hazard} error={new Error('boom')} />); expect(screen.getByRole('alert')).toHaveTextContent('boom');
    rerender(<EvidenceConstellation hazard={hazard} detail={{ hazard: {}, explanation: { factors: [] } }} />); expect(screen.getByText(/No individual vehicle reports/)).toBeInTheDocument();
  });
  it('says plainly when weights are unavailable for a historical hazard', () => {
    render(<EvidenceConstellation hazard={hazard} detail={{ hazard: { evidence: [] }, observations: [{ vehicleId: 'A', severity: 0.5 }], explanation: { factors: [] } }} />);
    expect(screen.getByText(/no longer live/)).toBeInTheDocument();
  });
});
