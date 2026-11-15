import { useMemo, useState } from 'react';
import { AlertTriangle, CornerDownRight, Navigation, Siren, TrafficCone } from 'lucide-react';
import { Pill, StatusPill, Card, Empty, PriorityPill, useAction } from '../components/ui.jsx';
import { patch } from '../lib/api.js';
import { useStore, vehicles } from '../lib/store.js';
import { useAuth, CAN } from '../lib/auth.jsx';
import { fmtDist, fmtDur, fmtTime } from '../lib/format.js';

const NEXT = { DISPATCHED: [['ACKNOWLEDGED', 'Acknowledge']], ACKNOWLEDGED: [['EN_ROUTE', 'Start travel']], EN_ROUTE: [['ON_SCENE', 'Arrived on scene']], ON_SCENE: [['RESOLVED', 'Mark resolved']] };

/** Mobile-first driver / responder HUD. Responders see only their own unit; dispatchers can pick any unit to preview it. */
export default function Hud() {
  const { user, city } = useAuth();
  const [run, busy] = useAction();
  const assignments = useStore((v) => v.assignments); const routes = useStore((v) => v.routes); const emergencies = useStore((v) => v.emergencies);
  const warnings = useStore((v) => v.warnings); const corridors = useStore((v) => v.corridors);
  useStore((v) => v.overview);
  const [pickedUnit, setPickedUnit] = useState('AMB-01');
  const unitId = user.role === 'RESPONDER' ? user.vehicleId : pickedUnit;
  const veh = vehicles.get(unitId);
  const mine = assignments.filter((a) => a.vehicleId === unitId);
  const a = mine.find((x) => !['RESOLVED', 'CANCELLED', 'REJECTED'].includes(x.status));
  const em = a && emergencies.find((e) => e.id === a.emergencyId);
  const route = a && routes[a.id]; const cor = a && corridors[a.id];
  const myWarn = warnings.filter((w) => w.vehicleId === unitId).slice(0, 5);
  const units = useMemo(() => [...vehicles.values()].filter((v) => ['AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY'].includes(v.kind)).map((v) => v.id).sort(), [assignments.length]); // eslint-disable-line
  const nextSteps = (NEXT[a?.status] || []).filter(([s]) => CAN.dispatch(user.role) || ['ACKNOWLEDGED', 'EN_ROUTE', 'RESOLVED'].includes(s));
  const turn = route?.nodes && city ? nextHint(route, city) : null;

  return (
    <div className="hud">
      <div className="inner">
        <div className="row"><b style={{ fontSize: 16 }}>{unitId || 'No unit'}</b>{veh && <StatusPill s={veh.status} />}<span className="spacer" />
          {user.role !== 'RESPONDER' && <select className="input" style={{ width: 130 }} value={pickedUnit} onChange={(e) => setPickedUnit(e.target.value)} aria-label="Unit">{units.map((u) => <option key={u}>{u}</option>)}</select>}</div>
        {!unitId && <Card><Empty>Your account is not linked to a vehicle. Ask an administrator.</Empty></Card>}
        {a && em ? (
          <>
            <Card className="pulse-red" >
              <div className="row"><PriorityPill p={em.priority} /><Siren size={18} color="#EF4444" /><b style={{ fontSize: 16 }}>{em.category.replace('_', ' ')}</b></div>
              <div className="muted">{em.edgeName} · {em.casualties} casualties · severity {em.severity}</div>
              <div className="big" style={{ marginTop: 6 }}>{a.status === 'EN_ROUTE' ? fmtDur(route?.eta ?? a.etaS) : a.status === 'ON_SCENE' ? 'ON SCENE' : fmtDur(a.etaS)}</div>
              <div className="small faint">{a.status === 'EN_ROUTE' ? 'estimated arrival · recomputed under live conditions' : 'assigned ETA'}</div>
              <div className="row" style={{ marginTop: 8 }}><Pill color="var(--cyan)"><Navigation size={11} /> {fmtDist(route?.rem ?? a.remainingM ?? a.distanceM)} to go</Pill><Pill color={a.rerouteCount ? 'var(--orange)' : 'var(--green)'}>{route?.rr ?? a.rerouteCount ?? 0} reroutes</Pill><StatusPill s={a.status} /></div>
              {turn && <div className="row" style={{ marginTop: 8, fontSize: 15 }}><CornerDownRight size={16} aria-hidden="true" /> {turn}</div>}
              {cor && <div className="small row" style={{ marginTop: 6, color: 'var(--cyan)' }}><TrafficCone size={13} aria-hidden="true" /> Corridor active: {cor.notifiedTotal} vehicles alerted, junctions pre-cleared (simulated).</div>}
            </Card>
            <div className="col">{nextSteps.map(([s, l]) => <button key={s} className="btn primary big" disabled={busy} onClick={() => run(() => patch(`/dispatch/${a.id}/status`, { status: s }), l)}>{l}</button>)}{!nextSteps.length && a.status !== 'ON_SCENE' && <div className="small faint">Waiting for the next status…</div>}</div>
          </>
        ) : unitId && <Card><Empty>Standing by. No active assignment.</Empty></Card>}
        {myWarn.length > 0 && <Card title="Warnings ahead">{myWarn.map((w, i) => <div key={i} className="row" style={{ padding: '4px 0' }}><AlertTriangle size={14} color="#F59E0B" /><span>{w.label || w.kind}</span><span className="faint small">{w.distanceM != null ? `${w.distanceM} m` : ''} · {fmtTime(w.at)}</span></div>)}</Card>}
        {veh && <Card title="Unit telemetry"><dl className="kv"><dt>Speed</dt><dd className="mono">{Math.round(veh.speed || 0)} km/h</dd><dt>Heading</dt><dd className="mono">{Math.round(veh.heading || 0)}°</dd><dt>Fuel</dt><dd className="mono">{veh.fuel != null ? `${Math.round(veh.fuel)}%` : '—'}</dd></dl></Card>}
        <div className="small faint" style={{ textAlign: 'center' }}>Simulation — not connected to real vehicles or dispatch systems.</div>
      </div>
    </div>
  );
}

function nextHint(route, city) {
  const ids = route.nodes || []; if (ids.length < 3) return 'Approaching destination';
  const edges = [...city.edgeIdx.values()];
  const e = edges.find((x) => (x.a === ids[0] && x.b === ids[1]) || (x.b === ids[0] && x.a === ids[1]));
  return e ? `Continue on ${e.name}` : null;
}
