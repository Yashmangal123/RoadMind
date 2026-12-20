import { useEffect, useMemo, useRef, useState } from 'react';
import { TriangleAlert, X } from 'lucide-react';
import MapView from './MapView.jsx';
import StatStrip from './StatStrip.jsx';
import MapTools from './MapTools.jsx';
import OperationalTimeline from './OperationalTimeline.jsx';
import DispatchQueue, { sortIncidents } from './DispatchQueue.jsx';
import Assistant from './Assistant.jsx';
import HazardList from './HazardList.jsx';
import VehicleCase from './cases/VehicleCase.jsx';
import HazardCase from './cases/HazardCase.jsx';
import EmergencyCase from './cases/EmergencyCase.jsx';
import RoadCase from './cases/RoadCase.jsx';
import { useAuth, CAN } from '../lib/auth.jsx';
import { get } from '../lib/api.js';
import { useStore, upsertAssignment, upsertEmergency } from '../lib/store.js';
import { ui, useUI } from '../lib/ui.js';
import { selectObject } from '../lib/select.js';
import { buildOverlay } from '../lib/overlay.js';
import { useCandidates } from '../lib/useCandidates.js';

const TERMINAL_EM = ['RESOLVED', 'CANCELLED']; const TERMINAL_AS = ['RESOLVED', 'CANCELLED', 'REJECTED'];

/** Fall back to the REST record when a selected incident is no longer in the live snapshot (e.g. opened from stored events). */
function useIncident(id, city) {
  const live = useStore((v) => v.emergencies).find((e) => e.id === id); const [fetched, setF] = useState(null);
  useEffect(() => { setF(null); if (!id || live) return undefined; let alive = true; get(`/emergencies/${id}`).then((r) => alive && setF({ ...r.emergency, edgeName: r.emergency.edgeName || city?.edgeIdx?.get(r.emergency.edgeId)?.name })).catch(() => {}); return () => { alive = false; }; }, [id, !!live]); // eslint-disable-line
  return live || (fetched?.id === id ? fetched : null);
}

/**
 * The map pages. Layout: a short stat strip, the map, and ONE right-hand panel with tabs — so nothing floats over the map.
 * mode 'observe' = Command Center (Activity · Hazards · Details). mode 'dispatch' = RescueGrid (Incidents · Details).
 */
export default function MapPage({ mode }) {
  const { city, user } = useAuth(); const canDispatch = CAN.dispatch(user.role);
  const sel = useUI((s) => s.selection); const focus = useUI((s) => s.focus); const followId = useUI((s) => s.followId);
  const view3d = useUI((s) => s.view3d); const layers = useUI((s) => s.layers); const roadMode = useUI((s) => s.roadMode); const filter = useUI((s) => s.filter); const pick = useUI((s) => s.pickedUnit);
  const emergencies = useStore((v) => v.emergencies); const assignments = useStore((v) => v.assignments); const routes = useStore((v) => v.routes); const corridors = useStore((v) => v.corridors);
  const hazards = useStore((v) => v.hazards); const overview = useStore((v) => v.overview);
  const em = useIncident(sel?.type === 'emergency' ? sel.id : null, city);
  const active = em ? assignments.find((a) => a.emergencyId === em.id && !TERMINAL_AS.includes(a.status)) : null;
  const cs = useCandidates(em, active);
  useStore((v) => v.vehicleTick);
  const home = mode === 'dispatch' ? 'incidents' : 'activity';
  const [tab, setTab] = useState(home); const head = useRef(null); const opener = useRef(null);

  useEffect(() => { setTab(home); }, [home]);
  // history (incl. resolved incidents) for the queue; the live snapshot only carries active ones
  useEffect(() => { get('/emergencies?limit=25').then((r) => (r.emergencies || []).forEach((e) => upsertEmergency({ ...e, edgeName: e.edgeName || city?.edgeIdx?.get(e.edgeId)?.name }))).catch(() => {}); get('/dispatch/assignments?limit=40').then((r) => (r.assignments || []).forEach(upsertAssignment)).catch(() => {}); }, [city]);
  // selecting something opens the Details tab; clearing it returns to the list
  useEffect(() => {
    if (sel) { setTab('details'); if (!opener.current) opener.current = document.activeElement; setTimeout(() => head.current?.focus({ preventScroll: true }), 30); }
    else { setTab((t) => (t === 'details' ? home : t)); if (opener.current && opener.current !== document.body && document.contains(opener.current)) opener.current.focus?.({ preventScroll: true }); opener.current = null; }
  }, [sel?.type, sel?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // dispatch works on incidents: keep one selected (most urgent first)
  useEffect(() => {
    if (mode !== 'dispatch') return;
    const cur = ui.get().selection; if (cur?.type === 'emergency') return;
    const first = sortIncidents(emergencies).find((e) => !TERMINAL_EM.includes(e.status));
    if (first) selectObject('emergency', first.id, { city }); else if (cur) ui.clearSelection();
  }, [mode, emergencies.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const key = (e) => {
      if (e.key !== 'Escape' || ui.get().paletteOpen || !ui.get().selection) return;
      const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) { t.blur(); return; }
      ui.clearSelection();
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);

  const selected = useMemo(() => ({ hazardId: sel?.type === 'hazard' ? sel.id : null, emergencyId: sel?.type === 'emergency' ? sel.id : null, edgeId: sel?.type === 'road' ? sel.id : null }), [sel]);
  const terminal = em ? TERMINAL_EM.includes(em.status) : false;
  const overlay = useMemo(() => (mode === 'dispatch' && em && !active && !terminal ? buildOverlay(cs.cand, pick, (id) => ui.set({ pickedUnit: id })) : null), [mode, em?.id, active, terminal, cs.cand, pick]); // eslint-disable-line
  const label = (h) => city?.hazardTypes?.[h.type]?.label || h.type;

  let details = null;
  if (sel?.type === 'vehicle') details = { kind: 'Vehicle', title: sel.id, body: <VehicleCase id={sel.id} city={city} /> };
  else if (sel?.type === 'hazard') { const h = hazards.find((x) => x.id === sel.id); details = { kind: 'Hazard', title: h ? `${label(h)} · ${h.edgeName}` : 'Hazard', body: <HazardCase id={sel.id} city={city} size="expanded" /> }; }
  else if (sel?.type === 'road') details = { kind: 'Road segment', title: city?.edgeIdx?.get(sel.id)?.name || sel.id, body: <RoadCase id={sel.id} city={city} /> };
  else if (sel?.type === 'emergency') details = em ? { kind: 'Incident', title: `${em.category.replace('_', ' ')} · ${em.edgeName}`, body: <EmergencyCase em={em} city={city} mode={mode} size="compact" cs={cs} active={active} routes={routes} corridors={corridors} canDispatch={canDispatch} /> } : { kind: 'Incident', title: 'Loading incident…', body: <div className="empty">Loading…</div> };

  const tabs = mode === 'dispatch' ? [['incidents', 'Incidents']] : [['activity', 'Activity'], ['hazards', `Hazards${hazards.length ? ` · ${hazards.filter((h) => !['RESOLVED', 'EXPIRED'].includes(h.state)).length}` : ''}`]];
  tabs.push(['assistant', 'Ask RoadMind']); // rule-based intent matcher over live data, not an LLM — so not labelled "AI"
  if (details) tabs.push(['details', 'Details']);

  return (
    <div className="cc">
      <div className="cc-main">
        <StatStrip />
        <div className="cc-map">
          {city && (
            <MapView city={city} tilt={view3d} layers={layers} roadMode={roadMode} filter={filter} selectedId={sel?.type === 'vehicle' ? sel.id : null} followId={followId} focus={focus} selected={selected} overlay={overlay}
              onSelectVehicle={(id) => selectObject('vehicle', id, { city, focus: false })}
              onSelectHazard={(id) => selectObject('hazard', id, { city, focus: false })}
              onSelectEmergency={(id) => selectObject('emergency', id, { city, focus: false })}
              onSelectRoad={mode === 'observe' ? (id) => selectObject('road', id, { city, focus: false }) : undefined} />
          )}
          <MapTools />
          {overview && overview.pressure !== 'NORMAL' && <div className="banner" role="status"><TriangleAlert size={15} aria-hidden="true" /><span>Pipeline {overview.pressure}: queue {overview.queue}. Routine telemetry is throttled — critical events are never shed.</span></div>}
        </div>
      </div>
      <aside className="cc-panel" aria-label="Details panel">
        <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
        <div className="panel-body" role="tabpanel">
          {tab === 'activity' && <OperationalTimeline city={city} />}
          {tab === 'hazards' && <HazardList city={city} />}
          {tab === 'assistant' && <Assistant />}
          {tab === 'incidents' && <DispatchQueue city={city} canDispatch={canDispatch} />}
          {tab === 'details' && details && (
            <div className="case">
              <div className="case-h"><div style={{ flex: 1, minWidth: 0 }}><div className="kind">{details.kind}</div><h2 ref={head} tabIndex={-1} style={{ outline: 'none', overflowWrap: 'anywhere' }}>{details.title}</h2></div>
                <button type="button" className="ibtn" onClick={() => ui.clearSelection()} aria-label="Close details"><X size={16} aria-hidden="true" /></button></div>
              <div className="case-b">{details.body}</div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
