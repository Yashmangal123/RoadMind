import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Crosshair, Siren } from 'lucide-react';
import { Empty, Pill, PriorityPill, StatusPill, useAction } from '../ui.jsx';
import DispatchDecisionWorkspace from '../DispatchDecisionWorkspace.jsx';
import { get, patch } from '../../lib/api.js';
import { selectObject } from '../../lib/select.js';
import { fmtDist, fmtDur, fmtTime } from '../../lib/format.js';

export const LIFECYCLE = ['REPORTED', 'TRIAGED', 'ASSIGNED', 'DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE', 'RESOLVED'];
const NEXT = { DISPATCHED: ['ACKNOWLEDGED', 'EN_ROUTE'], ACKNOWLEDGED: ['EN_ROUTE'], EN_ROUTE: ['ON_SCENE'], ON_SCENE: ['RESOLVED'] };
const TERMINAL = ['RESOLVED', 'CANCELLED'];

function useDetail(id, rev, enabled) {
  const [d, setD] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined; let alive = true;
    const load = () => get(`/emergencies/${id}`).then((r) => alive && setD(r)).catch(() => {});
    load(); const t = setInterval(load, 3000); return () => { alive = false; clearInterval(t); };
  }, [id, rev, enabled]);
  return d;
}

export default function EmergencyCase({ em, city, mode, size, cs, active, routes, corridors, canDispatch }) {
  const [run, busy] = useAction(); const nav = useNavigate();
  const terminal = TERMINAL.includes(em.status);
  const wantDetail = mode === 'dispatch' || size === 'expanded';
  const detail = useDetail(em.id, em.rev, wantDetail); const E = detail?.emergency || em;
  const idx = LIFECYCLE.indexOf(em.status); const route = active ? routes[active.id] : null; const corridor = active ? corridors[active.id] : null;
  const next = active ? NEXT[active.status] || [] : [];
  const cand = cs.cand;
  return (
    <>
      <div className="row"><PriorityPill p={em.priority} /><StatusPill s={em.status} /><span className="spacer" /><span className="small faint">{fmtTime(em.createdAt)}</span></div>
      <div className="muted">{em.description || 'No description.'}</div>
      <div className="stat"><div><div className="l">Severity</div><div className="v">{em.severity}/5</div></div><div><div className="l">Casualties</div><div className="v">{em.casualties ?? 0}</div></div><div><div className="l">Units</div><div className="v">{em.units?.length || 0}</div></div></div>
      <section className="sec" aria-label="Lifecycle">
        <div className="life" role="img" aria-label={`Lifecycle stage ${em.status.replace('_', ' ').toLowerCase()}`}>{LIFECYCLE.map((s, i) => <i key={s} className={em.status === 'CANCELLED' ? '' : i === idx ? 'cur' : i < idx ? 'on' : ''} />)}</div>
        <div className="lifelbl"><span>reported</span><span>{em.status === 'CANCELLED' ? 'cancelled' : em.status.replace('_', ' ').toLowerCase()}</span><span>resolved</span></div>
        {E.priorityReason && <div className="small muted"><b>Priority {em.priority}</b> (score {E.priorityScore}): {E.priorityReason.join(' · ')}</div>}
      </section>
      <div className="actions">
        <button type="button" className="btn sm" onClick={() => selectObject('emergency', em.id, { city })}><Crosshair size={13} aria-hidden="true" />Locate</button>
        {canDispatch && !terminal && <button type="button" className="btn sm danger" disabled={busy} onClick={() => run(() => patch(`/emergencies/${em.id}/status`, { status: 'CANCELLED' }), 'Incident cancelled')}>Cancel incident</button>}
        {mode !== 'dispatch' && !terminal && !active && <button type="button" className="btn sm" onClick={() => nav('/dispatch')}><Siren size={13} aria-hidden="true" />Compare units in Dispatch</button>}
      </div>

      {active && (
        <section className="sec" aria-label="Active dispatch"><h3>Active dispatch</h3>
          <div className="row"><b className="mono" style={{ fontSize: 16 }}>{active.vehicleId}</b><StatusPill s={active.status} />{active.recommended ? <Pill color="var(--primary)">recommended</Pill> : <Pill color="var(--amber)">override</Pill>}<span className="spacer" />
            <div style={{ textAlign: 'right' }}><div className="small faint">ETA</div><b className="mono" style={{ fontSize: 18 }}>{active.status === 'EN_ROUTE' ? fmtDur(route?.eta ?? active.etaS) : active.status === 'ON_SCENE' ? 'On scene' : fmtDur(active.etaS)}</b></div></div>
          <div className="stat"><div><div className="l">Remaining</div><div className="v">{fmtDist(route?.rem ?? active.remainingM)}</div></div><div><div className="l">Reroutes</div><div className="v">{route?.rr ?? active.rerouteCount ?? 0}</div></div><div><div className="l">Score</div><div className="v">{active.score?.total ?? '—'}</div></div></div>
          {corridor && <div className="small" style={{ color: 'var(--info)' }}>Emergency corridor active — {corridor.notifiedTotal} vehicle(s) notified, {corridor.junctions?.length || 0} junction(s) pre-cleared (simulated). <span className="faint">{corridor.note}</span></div>}
          {canDispatch && next.length > 0 && <div className="actions">{next.map((s) => <button key={s} type="button" className="btn sm" disabled={busy} onClick={() => run(() => patch(`/dispatch/${active.id}/status`, { status: s }), `Status → ${s}`)}>Mark {s.replace('_', ' ').toLowerCase()}</button>)}</div>}
          {canDispatch && next.length > 0 && <div className="small faint">Autopilot crews acknowledge and drive on their own; manual controls are for demos and overrides.</div>}
        </section>
      )}

      {mode === 'dispatch' && !terminal && <DispatchDecisionWorkspace em={em} cs={cs} active={active} canDispatch={canDispatch} />}
      {mode === 'dispatch' && terminal && cand && <DispatchDecisionWorkspace em={em} cs={cs} active={active} canDispatch={false} />}
      {mode !== 'dispatch' && !active && !terminal && cand && (
        <section className="sec" aria-label="Recommended unit"><h3>Recommended unit</h3>
          <div className="row"><b className="mono">{cand.recommendedId}</b><Pill color="var(--primary)">recommended</Pill>{cand.nearestId !== cand.recommendedId && <><b className="mono">{cand.nearestId}</b><Pill color="var(--info)">nearest</Pill></>}</div>
          <div className="small muted">{cand.reason?.[0]}</div>
        </section>
      )}
      {mode !== 'dispatch' && cs.err && !active && !terminal && <div className="small faint">{cs.err.message}</div>}

      {wantDetail && (
        <section className="sec" aria-label="Audit trail"><h3>Audit trail</h3>
          {(E.transitions || []).length ? E.transitions.map((t, i) => <div key={i} className="small" style={{ display: 'grid', gridTemplateColumns: '58px 1fr auto', gap: 8 }}><span className="mono faint">{fmtTime(t.at)}</span><span><b>{t.from ? `${t.from} → ` : ''}{t.to}</b> <span className="muted">{t.note}</span></span><span className="faint">{t.by}</span></div>) : <Empty>Loading…</Empty>}
        </section>
      )}
    </>
  );
}
