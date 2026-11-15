import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Empty, Kpi, Pill, useAction } from '../components/ui.jsx';
import { get } from '../lib/api.js';
import { onSocket, subscribeRoom, unsubscribeRoom, useStore, vehicles } from '../lib/store.js';
import { mergeTelemetry, normalizeEvent } from '../lib/reconcile.js';
import { useAuth } from '../lib/auth.jsx';
import { fmtTime } from '../lib/format.js';

const TYPES = ['', 'TELEMETRY', 'HARSH_BRAKE', 'ROUGH_ROAD', 'IMPACT', 'SLOW_TRAFFIC', 'STATUS_CHANGE', 'FAULT', 'SOS', 'EMERGENCY', 'HEARTBEAT'];
const PRESETS = [['15', '15 min'], ['60', '1 hour'], ['360', '6 hours'], ['1440', '24 hours']];
const ZONES = Array.from({ length: 16 }, (_, i) => `Z-${i % 4}-${Math.floor(i / 4)}`);
const toLocal = (ms) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
const TT = { background: '#F3F1FA', border: '1px solid #D9D6EA', borderRadius: 8 };

/** Historical telemetry from MongoDB merged with the live Socket.IO stream — de-duplicated by eventId, ordered by (ts, seq). */
export default function HistoryExplorer() {
  const { city } = useAuth();
  const [f, setF] = useState({ preset: '60', from: '', to: '', vehicleId: '', eventType: '', zone: '', edgeId: '' });
  const [events, setEvents] = useState([]); const [total, setTotal] = useState(null); const [live, setLive] = useState(true);
  const [stat, setStat] = useState({ fromHistory: 0, fromLive: 0, dupesDropped: 0 });
  const eventsRef = useRef([]); eventsRef.current = events;
  const [run, busy] = useAction(); const connected = useStore((v) => v.connected);
  const vehicleIds = useMemo(() => [...vehicles.keys()].filter((id) => !id.startsWith('STR-')).sort(), [events.length]); // eslint-disable-line
  const edges = useMemo(() => (city?.edgeIdx ? [...city.edgeIdx.values()].map((e) => ({ id: e.id, name: e.name })) : []), [city]);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const range = useCallback(() => {
    if (f.from) return { from: new Date(f.from).toISOString(), to: f.to ? new Date(f.to).toISOString() : new Date().toISOString() };
    return { from: new Date(Date.now() - +f.preset * 60000).toISOString(), to: new Date().toISOString() };
  }, [f.from, f.to, f.preset]);

  const countDupes = (incoming) => { const have = new Set(eventsRef.current.map((e) => e.eventId)); return incoming.filter((e) => have.has(e.eventId)).length; };

  const search = () => run(async () => {
    const q = new URLSearchParams({ ...range(), limit: '500', order: 'desc' });
    for (const k of ['vehicleId', 'eventType', 'zone', 'edgeId']) if (f[k]) q.set(k, f[k]);
    const h = await get(`/telemetry/history?${q}`);
    const incoming = h.events.map(normalizeEvent);
    const dupes = countDupes(incoming); // computed before queueing state updates (updater functions may run twice in StrictMode)
    setStat((s) => ({ ...s, fromHistory: s.fromHistory + incoming.length, dupesDropped: s.dupesDropped + dupes }));
    setTotal(h.total); setEvents((cur) => mergeTelemetry(cur, incoming, 1000));
  });
  const reset = () => { setEvents([]); setTotal(null); setStat({ fromHistory: 0, fromLive: 0, dupesDropped: 0 }); };

  // Live append: only for a single selected vehicle (its vehicle:<id> room). Filters are applied to live rows too.
  useEffect(() => {
    if (!live || !f.vehicleId || !connected) return undefined;
    const id = f.vehicleId; let alive = true;
    const off = onSocket('telemetry:update', (m) => {
      if (!alive || m.id !== id) return;
      if (f.eventType && m.t !== f.eventType) return; if (f.edgeId && m.p?.edgeId !== f.edgeId) return;
      const e = normalizeEvent(m); const dupe = countDupes([e]);
      setStat((s) => ({ ...s, fromLive: s.fromLive + (dupe ? 0 : 1), dupesDropped: s.dupesDropped + dupe }));
      setEvents((cur) => mergeTelemetry(cur, [e], 1000));
    });
    subscribeRoom(`vehicle:${id}`);
    return () => { alive = false; off(); unsubscribeRoom(`vehicle:${id}`); };
  }, [live, connected, f.vehicleId, f.eventType, f.edgeId]); // eslint-disable-line

  const rows = useMemo(() => [...events].reverse().slice(0, 150), [events]);
  const chart = useMemo(() => events.filter((e) => e.p?.speed != null).slice(-300).map((e) => ({ t: e.ts, speed: e.p.speed })), [events]);
  const csv = () => {
    const head = 'eventId,timestamp,vehicleId,type,speed,lat,lon,edgeId,source\n';
    const body = events.map((e) => [e.eventId, new Date(e.ts).toISOString(), e.vehicleId || f.vehicleId, e.type, e.p?.speed, e.p?.lat, e.p?.lon, e.p?.edgeId || '', e.live ? 'live' : 'history'].join(',')).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([head + body], { type: 'text/csv' })); a.download = 'roadmind-history.csv'; a.click();
  };

  return (
    <div className="page">
      <div className="row"><h2>History Explorer</h2><span className="muted small">stored telemetry (MongoDB) + live stream, de-duplicated by eventId and ordered by (timestamp, sequence)</span></div>
      <Card title="Filters" sub="date · vehicle · location · event type">
        <div className="grid g4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
          <label className="fld">Time window<select className="input" value={f.from ? 'custom' : f.preset} onChange={(e) => (e.target.value === 'custom' ? setF((x) => ({ ...x, from: toLocal(Date.now() - 3600e3), to: toLocal(Date.now()) })) : setF((x) => ({ ...x, preset: e.target.value, from: '', to: '' })))}>{PRESETS.map(([v, l]) => <option key={v} value={v}>Last {l}</option>)}<option value="custom">Custom range…</option></select></label>
          {f.from && <><label className="fld">From<input className="input" type="datetime-local" value={f.from} onChange={set('from')} /></label><label className="fld">To<input className="input" type="datetime-local" value={f.to} onChange={set('to')} /></label></>}
          <label className="fld">Vehicle<input className="input" list="veh-list" placeholder="any (type an id)" value={f.vehicleId} onChange={set('vehicleId')} /><datalist id="veh-list">{vehicleIds.map((v) => <option key={v} value={v} />)}</datalist></label>
          <label className="fld">Event type<select className="input" value={f.eventType} onChange={set('eventType')}>{TYPES.map((t) => <option key={t} value={t}>{t || 'any'}</option>)}</select></label>
          <label className="fld">Zone<select className="input" value={f.zone} onChange={set('zone')}><option value="">any</option>{ZONES.map((z) => <option key={z}>{z}</option>)}</select></label>
          <label className="fld">Road segment<input className="input" list="edge-list" placeholder="any (id or name)" value={f.edgeId} onChange={(e) => setF((x) => ({ ...x, edgeId: e.target.value.split(' ')[0] }))} /><datalist id="edge-list">{edges.slice(0, 400).map((e) => <option key={e.id} value={`${e.id} ${e.name}`} />)}</datalist></label>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn primary" disabled={busy} onClick={search}>{busy ? 'Searching…' : 'Fetch history'}</button>
          <button className="btn" onClick={reset}>Clear</button>
          <label className="chk"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />Append live events {f.vehicleId ? <Pill color="var(--green)">listening on vehicle:{f.vehicleId}</Pill> : <span className="faint small">(pick a vehicle to stream its live events)</span>}</label>
          <span className="spacer" /><button className="btn sm" disabled={!events.length} onClick={csv}>Export CSV</button>
        </div>
      </Card>
      <div className="grid g4">
        <Card><Kpi label="Matched in MongoDB" value={total ?? '—'} detail="for the current filters" /></Card>
        <Card><Kpi label="Loaded from history" value={stat.fromHistory} detail="rows fetched (max 500/query)" /></Card>
        <Card><Kpi label="Appended live" value={stat.fromLive} detail="new events from Socket.IO" color="var(--green)" /></Card>
        <Card><Kpi label="Duplicates ignored" value={stat.dupesDropped} detail="same eventId from both paths" color="var(--amber)" /></Card>
      </div>
      <div className="grid g2" style={{ gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', alignItems: 'start' }}>
        <Card title="Events" sub={`${events.length} merged · newest first`} flush>
          {rows.length ? <div style={{ maxHeight: 460, overflow: 'auto' }}><table className="t"><thead><tr><th>Time</th><th>Vehicle</th><th>Type</th><th>Speed</th><th>Road / pos</th><th>Via</th></tr></thead><tbody>
            {rows.map((e) => <tr key={e.eventId}><td className="mono">{fmtTime(e.ts)}</td><td>{e.vehicleId || f.vehicleId || '·'}</td><td>{e.type}</td><td className="mono">{e.p?.speed != null ? `${Math.round(e.p.speed)} km/h` : '—'}</td><td className="small muted">{e.p?.edgeId || (e.p?.lat != null ? `${(+e.p.lat).toFixed(4)}, ${(+e.p.lon).toFixed(4)}` : '—')}</td><td>{e.live ? <Pill color="var(--green)">live</Pill> : <Pill color="var(--violet)">history</Pill>}</td></tr>)}
          </tbody></table></div> : <Empty>Choose filters and press “Fetch history”. Pick a vehicle to see live events append without duplicates.</Empty>}
        </Card>
        <Card title="Speed over time" sub="history + live on one consistent timeline">
          {chart.length > 1 ? <div style={{ height: 260 }}><ResponsiveContainer><LineChart data={chart}><CartesianGrid vertical={false} /><XAxis dataKey="t" tickFormatter={fmtTime} minTickGap={40} /><YAxis width={34} /><Tooltip contentStyle={TT} labelFormatter={fmtTime} /><Line type="monotone" dataKey="speed" stroke="#0EA5E9" dot={false} strokeWidth={2} isAnimationActive={false} /></LineChart></ResponsiveContainer></div> : <Empty>No speed samples yet.</Empty>}
        </Card>
      </div>
    </div>
  );
}
