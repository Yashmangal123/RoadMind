import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pause, Play, RotateCcw, Rocket, Zap, Bug, Wrench, Flame, Siren, Waves, Trash2 } from 'lucide-react';
import { Bar, Card, Empty, Kpi, Pill, useAction, usePoll } from '../components/ui.jsx';
import { get, patch, post } from '../lib/api.js';
import { useStore } from '../lib/store.js';
import { useAuth, CAN } from '../lib/auth.jsx';
import { fmtDur, fmtNum, fmtTime } from '../lib/format.js';

const SCENARIOS = [
  { id: 'hazard-discovery', icon: Waves, label: 'Hazard discovery', text: 'Several vehicles hit the same pothole. Watch DETECTED → VERIFYING → CORROBORATED.' },
  { id: 'emergency-response', icon: Siren, label: 'Emergency response', text: 'A collision is reported; the best unit is scored and dispatched.' },
  { id: 'congestion', icon: Waves, label: 'Congestion', text: 'A queue builds on an arterial and is detected from slowdowns alone.' },
  { id: 'faulty-sensor', icon: Wrench, label: 'Faulty sensor', text: 'One vehicle reports a phantom hazard. Its trust index drops and it is out-voted.' },
  { id: 'engine-overheat', icon: Flame, label: 'Engine overheat', text: 'A vehicle’s temperature climbs; an onboard alert fires.' },
  { id: 'chaos-network', icon: Bug, label: 'Chaos network', text: 'Duplicates, late and malformed events are injected; integrity counters prove they are handled.' },
  { id: 'clear-world', icon: Trash2, label: 'Clear world', text: 'Remove injected conditions and return to a clean baseline.' },
];

export default function SimLab() {
  const { user } = useAuth(); const admin = CAN.admin(user.role);
  const [run, busy] = useAction();
  const [status] = usePoll(() => get('/simulation/status'), 1500);
  const sim = useStore((v) => v.sim) || status; const m = useStore((v) => v.metrics);
  const steps = status?.scenario?.steps || [];
  const [speed, setSpeed] = useState(2); const [auto, setAuto] = useState(true);
  const [chaos, setChaos] = useState({ duplicateRate: 0.05, lateRate: 0.05, invalidRate: 0.03, lateMs: 8000 });
  const [stress, setStress] = useState({ vehicles: 1000, eventsPerSec: 5000, durationS: 20, batchSize: 250 });
  const [fault, setFault] = useState({ vehicleId: 'CAR-001', kind: 'OVERHEAT' });
  const [stressRes] = usePoll(() => get('/simulation/stress/result'), 2000);
  const running = status?.scenario?.status === 'RUNNING';
  const c = m?.counters || {}; const st = sim?.stats || {};

  return (
    <div className="page">
      {!admin && <div className="alertbar" style={{ borderColor: 'var(--amber)', color: 'var(--amber)' }}>Read-only: simulation controls require the Administrator role.</div>}
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)' }}>
        <Card className="" title="Flagship scenario" sub="deterministic · repeatable · ~100 s at ×3">
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <h2 style={{ fontSize: 18 }}>From Road Hazard to Emergency Response</h2>
              <p className="muted" style={{ margin: '6px 0 10px' }}>A stalled vehicle blocks Central Bridge — one of only three river crossings. Four independent vehicles report it, the platform corroborates the hazard, nearby vehicles are warned and reroute, then a P1 collision east of the river is triaged. The nearest ambulance would cross the blocked bridge; RescueGrid scores units under live conditions and dispatches a different one along a safe route, clearing signals ahead of it.</p>
              <div className="row">
                <button className="btn primary big" disabled={!admin || busy} onClick={() => run(() => post('/simulation/scenarios/combined/trigger', { force: true, speed, autoDispatch: auto }), 'Flagship scenario started')}><Rocket size={16} />{running && status.scenario.scenario === 'combined' ? 'Restart flagship' : 'Run flagship'}</button>
                {running && <button className="btn danger" disabled={!admin} onClick={() => run(() => post('/simulation/scenarios/cancel'), 'Scenario cancelled')}>Cancel</button>}
                <label className="chk"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Autopilot dispatch</label>
                <Link className="btn" to="/">Watch on map</Link>
              </div>
            </div>
          </div>
          <h3 style={{ margin: '14px 0 6px' }}>Run log {status?.scenario && <Pill color={status.scenario.status === 'RUNNING' ? 'var(--green)' : 'var(--faint)'}>{status.scenario.scenario} · {status.scenario.status.toLowerCase()}</Pill>}</h3>
          <div style={{ maxHeight: 270, overflow: 'auto' }}>
            {steps.length ? steps.slice().reverse().map((s) => <div key={s.idx} className="tl scn" style={{ gridTemplateColumns: '62px 1fr' }}><span className="tm">{fmtTime(s.at)}</span><span className="tx">{s.text}</span></div>) : <Empty>No scenario run yet.</Empty>}
          </div>
        </Card>

        <div className="col">
          <Card title="Simulation engine" sub="runs server-side — independent of any browser">
            <div className="row"><Pill color={sim?.state === 'running' ? 'var(--green)' : 'var(--amber)'}>{sim?.state || '—'}</Pill><span className="mono small muted">{sim?.vehicles} vehicles · {sim?.moving} moving · tick {sim?.tickMs} ms</span></div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn sm" disabled={!admin || busy} onClick={() => run(() => post('/simulation/start'))}><Play size={12} />Start</button>
              <button className="btn sm" disabled={!admin || busy} onClick={() => run(() => post('/simulation/pause'))}><Pause size={12} />Pause</button>
              <button className="btn sm" disabled={!admin || busy} onClick={() => run(() => post('/simulation/resume'))}>Resume</button>
              <button className="btn sm danger" disabled={!admin || busy} onClick={() => run(() => post('/simulation/reset'), 'World reset to baseline')}><RotateCcw size={12} />Reset</button>
            </div>
            <label className="fld" style={{ marginTop: 10 }}>Speed ×{speed}<input type="range" min={0.5} max={6} step={0.5} value={speed} onChange={(e) => setSpeed(+e.target.value)} onMouseUp={() => admin && run(() => patch('/simulation/config', { speed }))} onKeyUp={() => admin && run(() => patch('/simulation/config', { speed }))} disabled={!admin} /></label>
            <label className="chk" style={{ marginTop: 6 }}><input type="checkbox" checked={sim?.autoCrew ?? true} disabled={!admin} onChange={(e) => run(() => patch('/simulation/config', { autoCrew: e.target.checked }))} />Responder crews drive automatically</label>
            <div className="row" style={{ marginTop: 8 }}>{[10, 50, 200].map((n) => <button key={n} className="btn sm" disabled={!admin || busy} onClick={() => run(() => post('/simulation/spawn', { count: n, kind: 'PERSONAL' }), `Spawned ${n} vehicles`)}>+{n} vehicles</button>)}</div>
          </Card>
          <Card title="Measured behaviour of warned vehicles" sub="counted, not assumed">
            <div className="grid g2">
              <Kpi label="Warnings heeded" value={st.warningsHeeded ?? 0} detail="vehicles that slowed" />
              <Kpi label="Reroutes from warnings" value={st.reroutesFromWarnings ?? 0} detail="vehicles that avoided the hazard" />
              <Kpi label="Corridor yields" value={st.corridorYields ?? 0} detail="cars gave way" />
              <Kpi label="Signals cleared" value={st.signalsCleared ?? 0} detail={`~${Math.round(st.signalSavedS ?? 0)} s saved (simulated)`} />
            </div>
          </Card>
        </div>
      </div>

      <div className="grid g3">
        {SCENARIOS.map((s) => (
          <Card key={s.id}><div className="row"><s.icon size={16} color="var(--blue)" /><b>{s.label}</b><span className="spacer" /><button className="btn sm" disabled={!admin || busy} onClick={() => run(() => post(`/simulation/scenarios/${s.id}/trigger`, { force: true }), `${s.label} triggered`)}>Trigger</button></div><div className="muted small" style={{ marginTop: 6 }}>{s.text}</div></Card>
        ))}
        <Card title="Inject vehicle fault"><div className="row" style={{ flexWrap: 'nowrap' }}><input className="input" value={fault.vehicleId} onChange={(e) => setFault({ ...fault, vehicleId: e.target.value })} aria-label="Vehicle ID" /><select className="input" value={fault.kind} onChange={(e) => setFault({ ...fault, kind: e.target.value })} aria-label="Fault kind">{['OVERHEAT', 'FAULTY_SENSOR', 'LOW_FUEL', 'CLEAR'].map((k) => <option key={k}>{k}</option>)}</select></div><button className="btn sm" style={{ marginTop: 8 }} disabled={!admin || busy} onClick={() => run(() => post('/simulation/fault', fault), 'Fault injected')}><Wrench size={12} />Inject</button></Card>
      </div>

      <div className="grid g2">
        <Card title="Chaos injector" sub="dirty data on purpose — then prove it was handled">
          <div className="grid g2">
            {[['duplicateRate', 'Duplicate events'], ['lateRate', 'Late events'], ['invalidRate', 'Invalid events']].map(([k, l]) => <label key={k} className="fld">{l}: {Math.round(chaos[k] * 100)}%<input type="range" min={0} max={0.5} step={0.01} value={chaos[k]} onChange={(e) => setChaos({ ...chaos, [k]: +e.target.value })} disabled={!admin} /></label>)}
            <label className="fld">Lateness: {fmtDur(chaos.lateMs / 1000)}<input type="range" min={1000} max={30000} step={1000} value={chaos.lateMs} onChange={(e) => setChaos({ ...chaos, lateMs: +e.target.value })} disabled={!admin} /></label>
          </div>
          <div className="row" style={{ marginTop: 8 }}><button className="btn primary" disabled={!admin || busy} onClick={() => run(() => patch('/simulation/config', { chaos }), 'Chaos enabled')}><Bug size={13} />Apply chaos</button><button className="btn" disabled={!admin || busy} onClick={() => run(() => patch('/simulation/config', { chaos: { duplicateRate: 0, lateRate: 0, invalidRate: 0 } }), 'Chaos off')}>Turn off</button></div>
          <h3 style={{ margin: '12px 0 6px' }}>Integrity counters</h3>
          <table className="t"><thead><tr><th>Counter</th><th>Injected</th><th>Platform handled</th></tr></thead><tbody>
            <tr><td>Duplicates</td><td className="mono">{st.chaosDup ?? 0}</td><td className="mono">{c.rejectedDuplicate ?? 0} rejected</td></tr>
            <tr><td>Late / out of order</td><td className="mono">{st.chaosLate ?? 0}</td><td className="mono">{c.outOfOrder ?? 0} reordered · {c.rejectedTooLate ?? 0} too late</td></tr>
            <tr><td>Invalid</td><td className="mono">{st.chaosInvalid ?? 0}</td><td className="mono">{c.rejectedInvalid ?? 0} rejected</td></tr>
            <tr><td>Stored duplicate IDs</td><td className="mono">—</td><td className="mono">{c.persistDuplicates ?? 0} (unique index)</td></tr></tbody></table>
        </Card>
        <Card title="Stress test" sub="synthetic fleet → real ingestion pipeline">
          <div className="grid g2">
            {[['vehicles', 'Synthetic vehicles', 10, 20000], ['eventsPerSec', 'Events / second', 10, 60000], ['durationS', 'Duration (s)', 3, 300], ['batchSize', 'Batch size', 1, 2000]].map(([k, l, mn, mx]) => <label key={k} className="fld">{l}<input className="input" type="number" min={mn} max={mx} value={stress[k]} onChange={(e) => setStress({ ...stress, [k]: +e.target.value })} disabled={!admin} /></label>)}
          </div>
          <div className="row" style={{ marginTop: 8 }}><button className="btn primary" disabled={!admin || busy || stressRes?.active} onClick={() => run(() => post('/simulation/stress/start', stress), 'Stress test started')}><Zap size={13} />Start</button><button className="btn danger" disabled={!admin || !stressRes?.active} onClick={() => run(() => post('/simulation/stress/stop'))}>Stop</button>{stressRes?.active && <Pill color="var(--amber)">running — pressure {m?.pressure}</Pill>}</div>
          {stressRes?.result ? <StressResult r={stressRes.result} /> : <div className="small faint" style={{ marginTop: 10 }}>Results appear here when a run finishes. Generation, ingestion and persistence rates are measured and reported separately.</div>}
        </Card>
      </div>
    </div>
  );
}

function StressResult({ r }) {
  return (
    <div style={{ marginTop: 12 }}>
      <h3 style={{ marginBottom: 6 }}>Last result · {r.durationS}s{r.aborted ? ' (stopped)' : ''}</h3>
      <div className="grid g3">
        <Kpi label="Generated" value={fmtNum(r.generated)} detail={`${fmtNum(r.throughput.generatedPerSec)}/s target`} />
        <Kpi label="Processed" value={fmtNum(r.processed)} detail={`${fmtNum(r.throughput.avgProcessedPerSec)}/s avg · peak ${fmtNum(r.throughput.peakProcessedPerSec)}`} color="var(--green)" />
        <Kpi label="Persisted" value={fmtNum(r.persisted)} detail={`dropped ${r.persistDropped} · sampled out ${r.persistSampledOut}`} />
        <Kpi label="Shed (counted)" value={fmtNum(r.rejected.shed)} detail={`rate-limited ${r.rejected.rateLimited}`} color={r.rejected.shed ? 'var(--amber)' : undefined} />
        <Kpi label="p95 processing" value={`${r.latencyMs.processing.p95.toFixed(0)} ms`} detail={`p99 ${r.latencyMs.processing.p99.toFixed(0)} ms`} />
        <Kpi label="Queue high-water" value={fmtNum(r.queueHighWater)} detail={`backpressure ×${r.backpressureActivations}`} />
      </div>
      <div className="small faint" style={{ marginTop: 6 }}>{r.note}</div>
    </div>
  );
}
