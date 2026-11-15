import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';
import { Empty } from './ui.jsx';
import { get } from '../lib/api.js';
import { useStore } from '../lib/store.js';
import { selectObject } from '../lib/select.js';
import { FILTERS, categoryOf, mergeStream, stripGlyph, targetOf } from '../lib/events.js';
import { fmtTime } from '../lib/format.js';

const WINDOWS = [['15m', 15 * 60e3], ['1h', 3600e3], ['6h', 6 * 3600e3], ['24h', 24 * 3600e3]];
const ts = (x) => (x == null ? null : typeof x === 'number' ? x : +new Date(x));

function Row({ ev, onPick }) {
  const t = targetOf(ev); const cat = categoryOf(ev.kind);
  const body = (<><span className="tm">{fmtTime(ev.at)}</span><span className="sv" aria-hidden="true" /><span className="tx"><span className="sr-only">{ev.severity || 'info'}: </span>{stripGlyph(ev.text)}</span><span className="tg">{cat === 'v2v' ? 'V2V' : cat}</span></>);
  const cls = `ev sev-${ev.severity || 'info'} ${ev.kind === 'SCENARIO' ? 'scn' : ''}`;
  return t ? <button type="button" className={cls} onClick={() => onPick(ev, t)} title="Show on the map">{body}</button> : <div className={cls}>{body}</div>;
}

/**
 * Rebuilds a stored-event review from existing endpoints only. It does NOT reconstruct historical map state.
 * Hazards, incidents and dispatches load first; notable vehicle events (hard braking, impacts, SOS, faults) are slower
 * queries, so they arrive afterwards and are merged in without blocking the list.
 */
async function loadCore(spanMs, city) {
  const since = Date.now() - spanMs; const safe = (p) => p.catch(() => null);
  const [hz, em, asg] = await Promise.all([safe(get('/hazards?limit=100')), safe(get('/emergencies?limit=40')), safe(get('/dispatch/assignments?limit=60'))]);
  const out = [];
  for (const h of hz?.hazards || []) {
    const base = { hazardId: h.id, lat: h.lat, lon: h.lon }; const lbl = `${h.type?.toLowerCase().replace('_', ' ')} on ${h.edgeName || 'unknown road'}`;
    if (ts(h.firstSeenAt)) out.push({ ...base, id: `h1:${h.id}`, at: ts(h.firstSeenAt), kind: 'HAZARD_DETECTED', severity: 'medium', text: `Hazard first detected — ${lbl}` });
    if (ts(h.corroboratedAt)) out.push({ ...base, id: `h2:${h.id}`, at: ts(h.corroboratedAt), kind: 'HAZARD_CORROBORATED', severity: 'high', text: `Hazard corroborated — ${lbl}` });
    if (ts(h.resolvedAt)) out.push({ ...base, id: `h3:${h.id}`, at: ts(h.resolvedAt), kind: 'HAZARD_RESOLVED', severity: 'info', text: `Hazard cleared — ${lbl}` });
  }
  const ems = (em?.emergencies || []).slice(0, 12).map((e) => ({ ...e, edgeName: e.edgeName || city?.edgeIdx?.get(e.edgeId)?.name || 'unknown road' }));
  const details = await Promise.all(ems.map((e) => safe(get(`/emergencies/${e.id}`))));
  ems.forEach((e, i) => {
    const tr = details[i]?.emergency?.transitions; const base = { emergencyId: e.id, lat: e.lat, lon: e.lon };
    if (tr?.length) tr.forEach((x, k) => out.push({ ...base, id: `e:${e.id}:${k}`, at: ts(x.at), kind: `EMERGENCY_${x.to}`, severity: x.to === 'REPORTED' ? 'high' : 'info', text: `${e.category.replace('_', ' ')} · ${e.edgeName}: ${x.from ? `${x.from} → ` : ''}${x.to}${x.note ? ` — ${x.note}` : ''}` }));
    else out.push({ ...base, id: `e:${e.id}`, at: ts(e.createdAt), kind: 'EMERGENCY_CREATED', severity: 'high', text: `${e.priority} ${e.category.replace('_', ' ')} reported · ${e.edgeName}` });
  });
  for (const a of asg?.assignments || []) if (ts(a.createdAt)) out.push({ id: `a:${a.id}`, at: ts(a.createdAt), kind: 'DISPATCHED', severity: 'info', emergencyId: a.emergencyId, vehicleId: a.vehicleId, text: `${a.vehicleId} dispatched${a.recommended ? ' (recommended)' : ' (override)'}` });
  return out.filter((e) => e.at && e.at >= since);
}
async function loadNotable(spanMs, onPart) {
  const from = new Date(Date.now() - spanMs).toISOString();
  await Promise.all(['IMPACT', 'SOS', 'FAULT', 'HARSH_BRAKE'].map((t) => get(`/telemetry/history?eventType=${t}&from=${from}&limit=30`).then((r) => onPart((r.events || []).map((x) => ({ id: `t:${x.eventId}`, at: x.ts, kind: x.eventType, severity: ['IMPACT', 'SOS'].includes(x.eventType) ? 'high' : 'medium', vehicleId: x.vehicleId, text: `${x.vehicleId} reported ${x.eventType.toLowerCase().replace('_', ' ')}${x.payload?.speed != null ? ` at ${Math.round(x.payload.speed)} km/h` : ''}` })))).catch(() => {})));
}

export default function OperationalTimeline({ city }) {
  const timeline = useStore((v) => v.timeline); const warnings = useStore((v) => v.warnings); const connected = useStore((v) => v.connected);
  const [filter, setFilter] = useState('all'); const [pausedAt, setPausedAt] = useState(null); const [review, setReview] = useState(false);
  const [win, setWin] = useState('1h'); const [rv, setRv] = useState({ items: null, loading: false, err: null, notable: 'idle' });
  const stream = useMemo(() => mergeStream(timeline, warnings), [timeline, warnings]);
  const paused = pausedAt != null;
  const visible = paused ? stream.filter((e) => e.at <= pausedAt) : stream; const pending = paused ? stream.length - visible.length : 0;
  const runId = useRef(0);
  const reload = useCallback(() => {
    const id = ++runId.current; const span = WINDOWS.find((w) => w[0] === win)[1];
    setRv({ items: null, loading: true, err: null, notable: 'idle' });
    loadCore(span, city).then((items) => {
      if (id !== runId.current) return;
      setRv({ items: items.sort((a, b) => b.at - a.at), loading: false, err: null, notable: 'loading' });
      const since = Date.now() - span;
      loadNotable(span, (part) => { if (id === runId.current) setRv((s) => ({ ...s, items: [...(s.items || []), ...part.filter((e) => e.at >= since)].sort((a, b) => b.at - a.at) })); })
        .finally(() => { if (id === runId.current) setRv((s) => ({ ...s, notable: 'done' })); });
    }).catch((e) => { if (id === runId.current) setRv({ items: null, loading: false, err: e, notable: 'idle' }); });
  }, [win, city]);
  useEffect(() => { if (review) reload(); }, [review, reload]);

  const src = review ? (rv.items || []) : visible; const list = src.filter((e) => filter === 'all' || categoryOf(e.kind) === filter).slice(0, 150);
  const pick = (ev, t) => selectObject(t.type, t.id, { city, at: ev.lat != null ? { lat: ev.lat, lon: ev.lon } : undefined });

  return (
    <section className="tl-emb" aria-label={review ? 'Stored event review' : 'Live activity'}>
      <div className="plist-h" style={{ flexWrap: 'wrap' }}>
        <div className="seg" role="group" aria-label="Source"><button type="button" aria-pressed={!review} onClick={() => setReview(false)}>{!review && connected ? <span className="dot live" /> : null}Live</button><button type="button" aria-pressed={review} onClick={() => setReview(true)}>Stored</button></div>
        <select className="input" style={{ width: 'auto', padding: '4px 8px' }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter events">{FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <span className="spacer" />
        {review ? <>
          <select className="input" style={{ width: 'auto', padding: '4px 8px' }} value={win} onChange={(e) => setWin(e.target.value)} aria-label="Time window">{WINDOWS.map(([k]) => <option key={k} value={k}>last {k}</option>)}</select>
          <button type="button" className="ibtn" onClick={reload} disabled={rv.loading} aria-label="Reload stored events" title="Reload"><RefreshCw size={14} aria-hidden="true" /></button>
        </> : <button type="button" className="btn sm" onClick={() => setPausedAt(paused ? null : Date.now())} aria-pressed={paused}>{paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}{paused ? `Resume${pending ? ` (${pending} new)` : ''}` : 'Pause'}</button>}
      </div>
      {review && <div className="note">Read back from stored hazards, incidents, dispatches and notable telemetry. <b>The map still shows the live city</b> — past vehicle positions are not reconstructed.{rv.notable === 'loading' ? ' Vehicle events are still loading…' : ''}</div>}
      {paused && !review && <div className="note">Paused — ingestion keeps running. {pending} new event(s) waiting.</div>}
      <div role="log" aria-live="off" aria-label={review ? 'Reviewed events' : 'Live events'}>
        {review && rv.loading && !rv.items ? <Empty>Reading stored events…</Empty> : review && rv.err ? <Empty>{rv.err.message}</Empty> : list.length ? list.map((e) => <Row key={e.id} ev={e} onPick={pick} />) : <Empty>{review ? `No stored events in the last ${win}.` : 'No events for this filter yet.'}</Empty>}
      </div>
    </section>
  );
}
