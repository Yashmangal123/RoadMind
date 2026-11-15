import { useMemo, useState } from 'react';
import { Plus, Siren, X } from 'lucide-react';
import { Empty, PriorityPill, StatusPill, useAction } from './ui.jsx';
import { post } from '../lib/api.js';
import { useStore } from '../lib/store.js';
import { useUI } from '../lib/ui.js';
import { selectObject } from '../lib/select.js';
import { fmtTime } from '../lib/format.js';

const CATS = [['ROAD_ACCIDENT', 'Road accident'], ['MEDICAL', 'Medical'], ['FIRE', 'Fire'], ['BREAKDOWN', 'Breakdown'], ['OBSTRUCTION', 'Obstruction'], ['OTHER', 'Other']];
const PRIO = { P1: 0, P2: 1, P3: 2, P4: 3 };
const DONE = ['RESOLVED', 'CANCELLED'];

export function sortIncidents(list) {
  return [...list].sort((a, b) => (DONE.includes(a.status) - DONE.includes(b.status)) || (PRIO[a.priority] - PRIO[b.priority]) || b.createdAt - a.createdAt);
}

function CreateForm({ onClose, onCreated }) {
  const [run, busy] = useAction();
  const [f, setF] = useState({ category: 'ROAD_ACCIDENT', severity: 3, casualties: 0, col: 9, row: 5, description: '' });
  const submit = async (e) => {
    e.preventDefault();
    const r = await run(() => post('/emergencies', { category: f.category, severity: +f.severity, casualties: +f.casualties, nodeId: `N-${f.col}-${f.row}`, description: f.description || undefined }), 'Incident reported and triaged');
    if (r) onCreated(r.emergency.id);
  };
  return (
    <form className="col" onSubmit={submit} style={{ padding: 12 }} aria-label="Report incident">
      <label className="fld">Category<select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <div className="grid g2" style={{ gap: 8 }}>
        <label className="fld">Severity (1–5)<input className="input" type="number" min={1} max={5} value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })} /></label>
        <label className="fld">Casualties<input className="input" type="number" min={0} max={50} value={f.casualties} onChange={(e) => setF({ ...f, casualties: e.target.value })} /></label>
        <label className="fld">Grid column (0–12)<input className="input" type="number" min={0} max={12} value={f.col} onChange={(e) => setF({ ...f, col: e.target.value })} /></label>
        <label className="fld">Grid row (0–12)<input className="input" type="number" min={0} max={12} value={f.row} onChange={(e) => setF({ ...f, row: e.target.value })} /></label>
      </div>
      <div className="small faint">Columns 0–6 are west of the river, 7–12 east. Bridges cross at rows 2, 6 and 10 — try an incident east of the river while a hazard blocks Central Bridge.</div>
      <label className="fld">Description<input className="input" value={f.description} maxLength={200} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <div className="row"><button className="btn primary" disabled={busy}><Siren size={14} aria-hidden="true" />Report &amp; triage</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
    </form>
  );
}

/** Floating incident queue for Dispatch mode. Selecting an incident focuses the map on it and opens the decision workspace. */
export default function DispatchQueue({ city, canDispatch }) {
  const emergencies = useStore((v) => v.emergencies); const sel = useUI((s) => s.selection);
  const [creating, setCreating] = useState(false);
  const list = useMemo(() => sortIncidents(emergencies), [emergencies]);
  const active = emergencies.filter((e) => !DONE.includes(e.status)).length;
  return (
    <section className="plist" aria-label="Incident queue">
      <div className="plist-h">
        <span className="muted">{active} active incident{active === 1 ? '' : 's'}</span><span className="spacer" />
        {canDispatch && <button type="button" className="btn sm primary" onClick={() => setCreating((c) => !c)} aria-expanded={creating}>{creating ? <X size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}{creating ? 'Close' : 'New'}</button>}
      </div>
      <div>
        {creating && <CreateForm onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); selectObject('emergency', id, { city }); }} />}
        {list.length ? list.map((e) => (
          <button key={e.id} type="button" className="dq-item" aria-pressed={sel?.type === 'emergency' && sel.id === e.id} onClick={() => selectObject('emergency', e.id, { city })}>
            <PriorityPill p={e.priority} /><span style={{ minWidth: 0 }}><b>{e.category.replace('_', ' ')}</b><span className="small muted"> · {e.edgeName}</span></span><StatusPill s={e.status} />
            <span className="small faint" style={{ gridColumn: '1 / 4' }}>{fmtTime(e.createdAt)} · sev {e.severity} · {e.casualties} casualties{e.units?.length ? ` · ${e.units.join(', ')}` : ''}</span>
          </button>
        )) : <Empty>No incidents. {canDispatch ? 'Report one, or run a scenario from the Simulation Lab.' : 'Run a scenario from the Simulation Lab.'}</Empty>}
      </div>
    </section>
  );
}
