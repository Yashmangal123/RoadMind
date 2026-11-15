import { useState } from 'react';
import { Card, Empty, Pill, useAction, usePoll } from '../components/ui.jsx';
import { get, patch, post } from '../lib/api.js';

const ROLES = ['ADMIN', 'DISPATCHER', 'FLEET_MANAGER', 'OBSERVER', 'RESPONDER'];
const POWER = { ADMIN: 'Everything: simulation lab, users, metrics, dispatch', DISPATCHER: 'Incident queue, assign / override units, acknowledge hazards', FLEET_MANAGER: 'Only their own fleets’ vehicles, telemetry and alerts', OBSERVER: 'Read-only city, hazards, emergencies and metrics', RESPONDER: 'Only their own unit: assignment, route, warnings, status updates' };

export default function UsersAdmin() {
  const [run, busy] = useAction();
  const [data, , ] = usePoll(() => get('/users'), 0);
  const [list, setList] = useState(null);
  const [f, setF] = useState({ email: '', name: '', password: '', role: 'OBSERVER', fleetIds: '', vehicleId: '' });
  const users = list || data?.users;
  const reload = async () => setList((await get('/users')).users);
  const create = async (e) => {
    e.preventDefault();
    const body = { email: f.email, name: f.name, password: f.password, role: f.role, ...(f.fleetIds ? { fleetIds: f.fleetIds.split(',').map((s) => s.trim()).filter(Boolean) } : {}), ...(f.vehicleId ? { vehicleId: f.vehicleId } : {}) };
    if (await run(() => post('/users', body), 'User created')) { setF({ ...f, email: '', name: '', password: '' }); reload(); }
  };
  return (
    <div className="page">
      <h2>Users &amp; roles</h2>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.4fr) minmax(280px, 1fr)', alignItems: 'start' }}>
        <Card title="Accounts" flush>
          {users ? <table className="t"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Scope</th><th>Active</th></tr></thead><tbody>{users.map((u) => (
            <tr key={u.id}><td><b>{u.name}</b></td><td className="muted">{u.email}</td>
              <td><select className="input" style={{ width: 150 }} value={u.role} disabled={busy} onChange={(e) => run(() => patch(`/users/${u.id}`, { role: e.target.value }), 'Role updated').then(reload)} aria-label={`Role for ${u.email}`}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select></td>
              <td className="small muted">{u.fleetIds?.length ? u.fleetIds.join(', ') : u.vehicleId || '—'}</td>
              <td><input type="checkbox" checked={u.active} disabled={busy} onChange={(e) => run(() => patch(`/users/${u.id}`, { active: e.target.checked }), e.target.checked ? 'Account enabled' : 'Account disabled').then(reload)} aria-label={`Active ${u.email}`} /></td></tr>))}</tbody></table> : <Empty>Loading…</Empty>}
        </Card>
        <div className="col">
          <Card title="Create user">
            <form className="col" onSubmit={create}>
              <label className="fld">Name<input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} /></label>
              <label className="fld">Email<input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></label>
              <label className="fld">Password (min 8)<input className="input" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required minLength={8} /></label>
              <label className="fld">Role<select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select></label>
              {f.role === 'FLEET_MANAGER' && <label className="fld">Fleet IDs (comma-separated)<input className="input" value={f.fleetIds} onChange={(e) => setF({ ...f, fleetIds: e.target.value })} placeholder="FLEET-QUICKDROP, FLEET-LOGISTICS" /></label>}
              {f.role === 'RESPONDER' && <label className="fld">Vehicle ID<input className="input" value={f.vehicleId} onChange={(e) => setF({ ...f, vehicleId: e.target.value })} placeholder="AMB-01" /></label>}
              <button className="btn primary" disabled={busy}>Create</button>
            </form>
          </Card>
          <Card title="What each role can do">{ROLES.map((r) => <div key={r} style={{ marginBottom: 8 }}><Pill color="var(--cyan)">{r.replace('_', ' ')}</Pill><div className="small muted">{POWER[r]}</div></div>)}<div className="small faint">Permissions are enforced on the server for REST routes <i>and</i> Socket.IO room subscriptions — hiding a button here is never the only control.</div></Card>
        </div>
      </div>
    </div>
  );
}
