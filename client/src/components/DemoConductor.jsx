import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Clapperboard, ChevronRight, Square, X } from 'lucide-react';
import { get, patch, post } from '../lib/api.js';
import { getView } from '../lib/store.js';
import { ui } from '../lib/ui.js';
import { selectObject } from '../lib/select.js';
import { useToast } from './ui.jsx';

const live = () => getView();
const obst = () => live().hazards.find((h) => h.type === 'OBSTRUCTION' && ['CORROBORATED', 'ACTIVE', 'ACKNOWLEDGED'].includes(h.state)) || live().hazards.find((h) => h.type === 'OBSTRUCTION');
const openEm = () => live().emergencies.find((e) => !['RESOLVED', 'CANCELLED'].includes(e.status));
const liveAssign = () => live().assignments.find((a) => ['DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE'].includes(a.status));
/** Each step: where to be, what to say, and the live condition that lets the tour move on by itself (with a timeout). */
const STEPS = [
  { route: '/', act: () => { ui.clearSelection(); return true; }, title: '1 · A live city', text: 'Vehicles stream telemetry into the platform over HTTP and Socket.IO. Roads glow by anomaly score; everything you see is simulated.', until: () => true, minMs: 5000 },
  { route: '/', act: () => { const h = obst(); if (!h) return false; selectObject('hazard', h.id); return true; }, title: '2 · A hazard appears — one report is not trusted', text: 'A stalled vehicle blocks Central Bridge. The first hard-brake report only creates an unverified DETECTED hazard.', until: () => live().hazards.some((h) => h.type === 'OBSTRUCTION'), maxMs: 60000 },
  { route: '/', title: '3 · Corroboration and V2V warnings', text: 'Independent vehicles confirm the hazard. Nearby cars are warned — watch them slow and reroute around the bridge.', until: () => live().hazards.some((h) => h.type === 'OBSTRUCTION' && ['CORROBORATED', 'ACTIVE'].includes(h.state)), maxMs: 90000 },
  { route: '/intelligence', act: () => { ui.clearSelection(); return true; }, title: '4 · Why this decision?', text: 'Road Intelligence shows the evidence: per-vehicle weights, sensor trust, the noisy-OR confidence formula and its history. (Click any hazard on the Command Center map for the evidence constellation.)', until: () => true, minMs: 9000 },
  { route: '/dispatch', act: () => { const e = openEm(); if (!e) return false; selectObject('emergency', e.id); return true; }, title: '5 · An emergency is triaged', text: 'A P1 collision east of the river. RescueGrid scores every unit under live conditions — the nearest ambulance would cross the blocked bridge.', until: () => live().emergencies.some((e) => !['RESOLVED', 'CANCELLED'].includes(e.status)), maxMs: 90000, minMs: 6000 },
  { route: '/dispatch', act: () => { const e = openEm(); if (!e) return false; const sel = ui.get().selection; if (sel?.type !== 'emergency') selectObject('emergency', e.id); return true; }, title: '6 · Best unit, not nearest unit', text: 'Compare the recommended unit with the nearest one: hazard-aware ETA, route alternatives and an explanation. The dispatcher can accept or override.', until: () => live().assignments.some((a) => ['DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(a.status)), maxMs: 60000, minMs: 7000 },
  { route: '/', act: () => { const a = liveAssign(); if (!a) return false; selectObject('vehicle', a.vehicleId); ui.follow(a.vehicleId); return true; }, title: '7 · Emergency corridor', text: 'The unit drives its hazard-aware route. Nearby vehicles yield and signals ahead are pre-cleared (simulated green wave).', until: () => live().assignments.some((a) => ['ON_SCENE', 'RESOLVED'].includes(a.status)), maxMs: 150000, minMs: 8000 },
  { route: '/analytics', act: () => { ui.clearSelection(); return true; }, title: '8 · Outcomes from MongoDB', text: 'Response times, hazard history and unit utilisation come from persisted records.', until: () => true, minMs: 8000 },
  { route: '/performance', title: '9 · Measured, not claimed', text: 'Throughput, latency percentiles, backpressure counters and bandwidth saved — all measured live. Try the stress test and chaos injector in the Simulation Lab.', until: () => true, minMs: 10000 },
];

export default function DemoConductor() {
  const [i, setI] = useState(-1); const nav = useNavigate(); const loc = useLocation(); const toast = useToast();
  const t0 = useRef(0); const timer = useRef(null); const started = useRef(false);
  const step = STEPS[i];

  const start = async () => {
    try {
      await post('/simulation/start').catch(() => {}); await patch('/simulation/config', { speed: 3 });
      await post('/simulation/scenarios/combined/trigger', { force: true, speed: 3, autoDispatch: true });
      started.current = true; setI(0);
    } catch (e) { toast(e.message || 'Could not start the demo', 'error'); }
  };
  const stop = () => { clearInterval(timer.current); started.current = false; setI(-1); ui.clearSelection(); post('/simulation/scenarios/cancel').catch(() => {}); };

  useEffect(() => {
    if (i < 0) return undefined;
    if (STEPS[i].route !== loc.pathname) nav(STEPS[i].route);
    t0.current = Date.now(); clearInterval(timer.current); let acted = !STEPS[i].act;
    const tryAct = () => { if (!acted) { try { acted = !!STEPS[i].act(); } catch { acted = true; } } };
    tryAct();
    timer.current = setInterval(() => {
      tryAct(); const s = STEPS[i]; const el = Date.now() - t0.current;
      if (el >= (s.minMs || 0) && (s.until() || el >= (s.maxMs || 45000))) { clearInterval(timer.current); if (i + 1 < STEPS.length) setI(i + 1); else setI(-2); }
    }, 700);
    return () => clearInterval(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i]);

  if (i === -1) return (
    <button type="button" className="btn primary demo-fab" onClick={start} title="Runs the flagship scenario and narrates it across the app"><Clapperboard size={15} aria-hidden="true" />Demo Conductor</button>
  );
  if (i === -2) return (
    <div className="conductor"><div className="row"><b>Demo complete</b><span className="spacer" /><button type="button" className="btn sm" onClick={() => setI(-1)}><X size={12} aria-hidden="true" />Close</button></div><div className="muted">Every figure shown was measured live. Re-run any time, or explore the Simulation Lab (chaos injector, stress test, faulty sensor).</div></div>
  );
  return (
    <div className="conductor" role="dialog" aria-label="Guided demo">
      <div className="prog">{STEPS.map((_, k) => <i key={k} className={k < i ? 'on' : k === i ? 'cur' : ''} />)}</div>
      <div className="row"><b style={{ fontSize: 14 }}>{step.title}</b><span className="spacer" /><button className="btn sm" onClick={() => setI(i + 1 < STEPS.length ? i + 1 : -2)}>Next<ChevronRight size={12} /></button><button className="btn sm danger" onClick={stop}><Square size={11} />End</button></div>
      <div className="muted">{step.text}</div>
    </div>
  );
}
