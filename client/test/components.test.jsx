import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Kpi, StatePill, PriorityPill, RiskChip, ToastProvider } from '../src/components/ui.jsx';

vi.mock('../src/lib/api.js', async (orig) => ({ ...(await orig()), get: vi.fn(async () => ({ accounts: [{ email: 'admin@roadmind.dev', password: 'Admin@123', role: 'ADMIN', name: 'Alex Admin', blurb: 'Full access' }] })) }));
const calls = []; let impl = async () => ({ role: 'ADMIN' });
const login = (...a) => { calls.push(a); return impl(...a); };
vi.mock('../src/lib/auth.jsx', () => ({ useAuth: () => ({ login, user: null }), CAN: { dispatch: () => true, admin: () => true, ops: () => true } }));
import Login from '../src/pages/Login.jsx';

describe('UI primitives', () => {
  it('renders KPI label, value and detail', () => { render(<Kpi label="Vehicles" value={135} detail="111 moving" />); expect(screen.getByText('Vehicles')).toBeInTheDocument(); expect(screen.getByText('135')).toBeInTheDocument(); expect(screen.getByText('111 moving')).toBeInTheDocument(); });
  it('renders hazard state and priority pills readably', () => { render(<><StatePill state="UNDER_VERIFICATION" /><PriorityPill p="P1" /></>); expect(screen.getByText('UNDER VERIFICATION')).toBeInTheDocument(); expect(screen.getByText('P1')).toBeInTheDocument(); });
});

describe('RiskChip', () => {
  it('shows an 0-100 score and band, never a percentage probability', () => {
    render(<RiskChip risk={0.8} />); const el = screen.getByText('80'); expect(el.className).toContain('critical'); expect(el.title).toMatch(/not an accident probability/i); expect(el.textContent).not.toContain('%');
  });
});

describe('Login page', () => {
  beforeEach(() => { calls.length = 0; impl = async () => ({ role: 'ADMIN' }); });
  const setup = () => render(<MemoryRouter><ToastProvider><Login /></ToastProvider></MemoryRouter>);
  it('lists demo accounts for one-click sign-in', async () => {
    setup(); expect(await screen.findByText('Alex Admin')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Alex Admin')); await waitFor(() => expect(calls[0]).toEqual(['admin@roadmind.dev', 'Admin@123']));
  });
  it('submits typed credentials and shows an error message on failure', async () => {
    impl = async () => { throw new Error('Invalid email or password'); }; setup();
    fireEvent.click(screen.getAllByRole('button', { name: /^sign in$/i })[0]); const dlg = screen.getByRole('dialog', { name: 'Sign in' });
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.dev' } }); fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'wrong' } });
    fireEvent.click(within(dlg).getByRole('button', { name: /^sign in$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password'); expect(calls[0]).toEqual(['a@b.dev', 'wrong']);
  });
  it('states clearly that this is a simulation', async () => { setup(); expect(screen.getByText(/no real dispatch or signal control/i)).toBeInTheDocument(); });
});
