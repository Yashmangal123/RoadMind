import { useState } from 'react';
import { Check, Route as RouteIcon, Star } from 'lucide-react';
import { Bar, Empty, Pill } from './ui.jsx';
import { KindIcon } from './icons.jsx';
import { post } from '../lib/api.js';
import { ui, useUI } from '../lib/ui.js';
import { useAction } from './ui.jsx';
import { fmtDist, fmtDur } from '../lib/format.js';

/**
 * The comparison surface. The map shows each candidate unit and its priced route; this list mirrors it for keyboard and
 * screen-reader use. Everything shown comes from GET /dispatch/candidates — nothing the backend does not return.
 */
export default function DispatchDecisionWorkspace({ em, cs, active, canDispatch }) {
  const [run, busy] = useAction(); const [reason, setReason] = useState('');
  const pick = useUI((s) => s.pickedUnit);
  const { cand, err } = cs;
  if (err) return <Empty>{err.message}</Empty>;
  if (!cand) return <Empty>{active ? 'This incident was dispatched before this view opened, so its original comparison is no longer available.' : 'Scoring available units under live road conditions…'}</Empty>;
  const chosen = cand.candidates.find((c) => c.vehicleId === pick); const override = pick && pick !== cand.recommendedId;
  const assign = () => run(() => post('/dispatch/assign', { emergencyId: em.id, vehicleId: pick, overrideReason: override ? reason || 'Dispatcher judgement' : undefined }), `${pick} dispatched`);
  return (
    <section className="sec" aria-label="Dispatch decision">
      <h3>{active ? 'Decision at dispatch time' : 'Compare units'}</h3>
      <div className="small faint">Weights · ETA {cand.weights.eta} · suitability {cand.weights.suit} · route safety {cand.weights.risk} · readiness {cand.weights.ready}</div>
      <div className="col" style={{ gap: 4 }}>{cand.reason.map((r, i) => <div key={i} className="small" style={{ color: i === 0 ? 'var(--text)' : 'var(--dim)', display: 'flex', gap: 6 }}>{i === 0 ? <Star size={12} color="#7C3AED" style={{ flex: 'none', marginTop: 2 }} aria-hidden="true" /> : <RouteIcon size={12} style={{ flex: 'none', marginTop: 2 }} aria-hidden="true" />}<span>{r}</span></div>)}</div>
      <div className="small faint">On the map: <b style={{ color: 'var(--primary)' }}>purple</b> = recommended · <b style={{ color: 'var(--info)' }}>blue dashed</b> = nearest · <b style={{ color: 'var(--red)' }}>red dotted</b> = shortest path of the selected unit. Click a ring or route to select.</div>
      <div className="cand" role="group" aria-label="Candidate units">
        {cand.candidates.map((c) => {
          const rec = c.vehicleId === cand.recommendedId; const near = c.vehicleId === cand.nearestId;
          return (
            <button key={c.vehicleId} type="button" className={`cand-i ${rec ? 'rec' : ''}`} aria-pressed={pick === c.vehicleId} onClick={() => ui.set({ pickedUnit: c.vehicleId })}>
              <div className="row" style={{ flexWrap: 'nowrap' }}><KindIcon kind={c.kind} size={15} /><b className="mono">{c.vehicleId}</b>{rec && <Pill color="var(--primary)">recommended</Pill>}{near && <Pill color="var(--info)">nearest</Pill>}<span className="spacer" /><b className="mono" title="Weighted dispatch score">{c.score}</b></div>
              <div className="small faint">{c.kind.replace('_', ' ').toLowerCase()} · {c.status.toLowerCase()} · {c.straightM} m away · fuel {Math.round(c.fuel ?? 0)}%</div>
              <div className="row small" style={{ gap: 14 }}>
                <span>ETA <b className="mono">{fmtDur(c.etaS)}</b></span>
                <span style={c.riskPenaltyS > 0 ? { color: 'var(--amber)' } : { color: 'var(--faint)' }}>{c.riskPenaltyS > 0 ? `+${Math.round(c.riskPenaltyS)} s hazard` : 'no hazard penalty'}</span>
                <span>{fmtDist(c.routeDistanceM)}{c.routeDiffers ? ' · rerouted' : ''}</span>
                {c.shortestHazards > 0 && <span style={{ color: 'var(--red)' }}>shortest crosses {c.shortestHazards} hazard(s)</span>}
              </div>
              <div className="minis">{[['ETA', c.components.eta], ['Suit', c.components.suit], ['Safe', c.components.risk], ['Ready', c.components.ready]].map(([l, v]) => <div key={l} className="mini"><span>{l}</span><Bar value={v} color={rec ? 'var(--primary)' : 'var(--info)'} /></div>)}</div>
            </button>
          );
        })}
      </div>
      {cand.unavailable?.length > 0 && <div className="small faint">Unavailable: {cand.unavailable.map((u) => `${u.vehicleId} (${u.reason})`).join(', ')}</div>}
      {chosen?.alternatives?.length > 0 && (
        <details className="fallback" open>
          <summary>Route alternatives for {chosen.vehicleId}, priced under live conditions</summary>
          <table className="t"><thead><tr><th>Profile</th><th>Dist.</th><th>ETA</th><th>Hazards</th><th>Penalty</th></tr></thead>
            <tbody>{chosen.alternatives.map((a) => <tr key={a.profile} style={a.chosen ? { background: 'rgba(184,255,90,.07)' } : undefined}><td>{a.label}{a.chosen && <span className="small" style={{ color: 'var(--live)' }}> · chosen</span>}</td><td className="mono">{fmtDist(a.distanceM)}</td><td className="mono">{fmtDur(a.etaS)}</td><td className="mono" style={a.hazards ? { color: 'var(--red)' } : undefined}>{a.hazards}</td><td className="mono">+{Math.round(a.riskPenaltyS)} s</td></tr>)}</tbody></table>
        </details>
      )}
      {canDispatch && !active && (
        <div className="col stickybar">
          {override && <label className="fld">Override reason (recorded in the audit trail)<input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why not the recommended unit?" /></label>}
          <button type="button" className="btn primary big" disabled={busy || !pick} onClick={assign}><Check size={15} aria-hidden="true" />{override ? `Override: dispatch ${pick}` : `Dispatch ${pick || ''}`}</button>
          {!canDispatch && null}
        </div>
      )}
      {!canDispatch && !active && <div className="small faint">Your role can compare units but not dispatch them.</div>}
    </section>
  );
}
