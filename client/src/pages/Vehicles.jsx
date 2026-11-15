import { useEffect, useMemo, useReducer, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Bar, Card, Empty, Pill, StatusPill } from '../components/ui.jsx';
import { get } from '../lib/api.js';
import { onSocket, subscribeRoom, unsubscribeRoom, vehicles } from '../lib/store.js';
import { mergeTelemetry } from '../lib/reconcile.js';
import { fmtTime, pct } from '../lib/format.js';
import { KindIcon } from '../components/icons.jsx';

const KINDS = ['ALL', 'PERSONAL', 'COMMERCIAL', 'DELIVERY', 'BUS', 'AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY'];

/** Re-render once a second (the position stream is read imperatively; tables only need a periodic refresh). */
function useTicker(ms = 1000) { const [, f] = useReducer((x) => x + 1, 0); useEffect(() => { const t = setInterval(f, ms); return () => clearInterval(t); }, [ms]); }

export default function Vehicles() {
  useTicker(1000);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(''); const [kind, setKind] = useState('ALL'); const [status, setStatus] = useState('ALL'); const [sort, setSort] = useState('id');
  const sel = params.get('id');
  const rows = [...vehicles.values()].filter((v) => v.lat != null && (kind === 'ALL' || v.kind === kind) && (status === 'ALL' || v.status === status) && (!q || v.id.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (sort === 'speed' ? (b.speed || 0) - (a.speed || 0) : sort === 'temp' ? (b.temp || 0) - (a.temp || 0) : a.id.localeCompare(b.id)));
  return (
    <div className="page" style={{ gridTemplateColumns: sel ? 'minmax(420px, 1fr) minmax(420px, 1.1fr)' : '1fr', alignItems: 'start' }}>
      <Card title="Fleet" sub={`${rows.length} vehicles`} flush>
        <div className="row" style={{ padding: '0 14px 10px' }}>
          <input className="input" style={{ maxWidth: 180 }} placeholder="Search ID…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
          <select className="input" style={{ maxWidth: 160 }} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind">{KINDS.map((k) => <option key={k}>{k}</option>)}</select>
          <select className="input" style={{ maxWidth: 150 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">{['ALL', 'MOVING', 'IDLE', 'AVAILABLE', 'DISPATCHED', 'EN_ROUTE', 'ON_SCENE', 'RETURNING', 'FAULT'].map((s) => <option key={s}>{s}</option>)}</select>
          <select className="input" style={{ maxWidth: 140 }} value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort"><option value="id">Sort: ID</option><option value="speed">Sort: speed</option><option value="temp">Sort: temp</option></select>
        </div>
        <div style={{ maxHeight: 'calc(100vh - 190px)', overflow: 'auto' }}>
          <table className="t"><thead><tr><th>Vehicle</th><th>Status</th><th>Speed</th><th>Temp</th><th>Fuel</th><th>Seq</th></tr></thead>
            <tbody>{rows.slice(0, 300).map((v) => (
              <tr key={v.id} data-click className={sel === v.id ? 'sel' : ''} onClick={() => setParams({ id: v.id })}>
                <td><span style={{ color: 'var(--info)' }}><KindIcon kind={v.kind} size={13} /></span> <b className="mono">{v.id}</b> <span className="small faint">{v.fleetId?.replace('FLEET-', '')}</span></td>
                <td><StatusPill s={v.status} /></td><td className="mono">{Math.round(v.speed || 0)}</td>
                <td className="mono" style={v.temp > 105 ? { color: 'var(--red)' } : undefined}>{v.temp != null ? Math.round(v.temp) : '—'}</td><td className="mono">{v.fuel != null ? `${Math.round(v.fuel)}%` : '—'}</td><td className="mono faint">{v.seq}</td>
              </tr>))}</tbody></table>
          {!rows.length && <Empty>No vehicles match.</Empty>}
        </div>
      </Card>
      {sel && <Twin id={sel} onClose={() => setParams({})} />}
    </div>
  );
}

/** Digital twin: current state + thresholds + a telemetry timeline that reconciles history (REST) with live (socket). */
function Twin({ id, onClose }) {
  useTicker(1000);
  const [info, setInfo] = useState(null); const [events, setEvents] = useState([]); const [stored, setStored] = useState(null); const [liveCount, setLiveCount] = useState(0);
  useEffect(() => {
    let alive = true; setInfo(null); setEvents([]); setLiveCount(0);
    // 1) subscribe to the live stream first so nothing is missed between the history query and the subscription…
    const off = onSocket('telemetry:update', (m) => { if (m.id === id && alive) { setLiveCount((n) => n + 1); setEvents((cur) => mergeTelemetry(cur, [m])); } });
    subscribeRoom(`vehicle:${id}`);
    // 2) …then load history; mergeTelemetry de-duplicates the overlap by eventId and orders by (ts, seq).
    get(`/vehicles/${id}/history?limit=120`).then((h) => { if (alive) { setStored(h.total); setEvents((cur) => mergeTelemetry(cur, h.events)); } }).catch(() => {});
    const load = () => get(`/vehicles/${id}`).then((d) => alive && setInfo(d)).catch(() => {});
    load(); const t = setInterval(load, 4000);
    return () => { alive = false; off(); unsubscribeRoom(`vehicle:${id}`); clearInterval(t); };
  }, [id]);
  const v = vehicles.get(id) || info?.vehicle; const th = info?.thresholds;
  const series = useMemo(() => events.filter((e) => e.type === 'TELEMETRY' && e.p.speed != null).map((e) => ({ t: e.ts, speed: e.p.speed, temp: e.p.temp, vib: e.p.vib, fuel: e.p.fuel })), [events]);
  if (!v) return <Card><Empty>Loading…</Empty></Card>;
  const trust = info?.vehicle?.trust;
  return (
    <div className="col">
      <Card>
        <div className="row"><h2 className="mono">{v.id}</h2><Pill color="var(--cyan)">{v.kind}</Pill><StatusPill s={v.status} /><span className="spacer" /><button className="btn sm" onClick={onClose}>Close</button></div>
        <div className="twin" style={{ marginTop: 10 }}>
          <Gauge label="Speed" value={Math.round(v.speed || 0)} unit="km/h" />
          <Gauge label="Engine temp" value={v.temp != null ? Math.round(v.temp) : '—'} unit="°C" warn={th && v.temp > th.engineTempWarn} crit={th && v.temp > th.engineTempCritical} />
          <Gauge label="Vibration" value={v.vib != null ? Number(v.vib).toFixed(2) : '—'} unit="g" warn={th && v.vib > th.vibrationWarn} />
          <Gauge label="Fuel" value={v.fuel != null ? Math.round(v.fuel) : '—'} unit="%" warn={th && v.fuel < th.fuelLowPct} />
          <Gauge label="Accel" value={v.accel != null ? Number(v.accel).toFixed(1) : '—'} unit="m/s²" />
          <Gauge label="Heading" value={Math.round(v.heading || 0)} unit="°" />
        </div>
        <div className="grid g2" style={{ marginTop: 10 }}>
          <div><div className="small faint">SENSOR TRUST INDEX</div><div className="row"><div style={{ flex: 1 }}><Bar value={trust ?? 0.75} color={trust < 0.4 ? 'var(--red)' : trust < 0.6 ? 'var(--amber)' : 'var(--green)'} /></div><span className="mono">{trust != null ? trust.toFixed(2) : '—'}</span></div><div className="small muted">{info?.vehicle?.noisy ? 'Noisy sensor — down-weighted in hazard confidence' : 'weights this vehicle’s hazard reports'}</div></div>
          <dl className="kv"><dt>Zone / edge</dt><dd>{info?.vehicle?.zone} · {info?.vehicle?.edgeId || '—'}</dd><dt>Fleet</dt><dd>{v.fleetId}</dd><dt>Last seq</dt><dd className="mono">{v.seq}</dd></dl>
        </div>
        {info?.mission && <div className="small" style={{ marginTop: 8, color: 'var(--orange)' }}>On mission: phase {info.mission.phase} → {info.mission.destination}</div>}
      </Card>
      <Card title="Telemetry timeline" sub={`${series.length} points · ${stored ?? '…'} stored in MongoDB · ${liveCount} live received`}>
        {series.length > 2 ? (
          <div style={{ height: 230 }}><ResponsiveContainer><LineChart data={series}><CartesianGrid vertical={false} /><XAxis dataKey="t" tickFormatter={fmtTime} minTickGap={50} /><YAxis yAxisId="a" width={36} /><YAxis yAxisId="b" orientation="right" width={36} domain={[40, 130]} />
            <Tooltip labelFormatter={fmtTime} contentStyle={{ background: '#F3F1FA', border: '1px solid #D9D6EA' }} />
            {th && <ReferenceLine yAxisId="b" y={th.engineTempWarn} stroke="#F59E0B" strokeDasharray="4 4" />}
            <Line yAxisId="a" type="monotone" dataKey="speed" name="speed km/h" stroke="#0EA5E9" dot={false} strokeWidth={2} isAnimationActive={false} />
            <Line yAxisId="b" type="monotone" dataKey="temp" name="temp °C" stroke="#F97316" dot={false} strokeWidth={2} isAnimationActive={false} /></LineChart></ResponsiveContainer></div>
        ) : <Empty>Loading history…</Empty>}
        <div className="small faint">History is fetched from MongoDB and merged with the live socket stream; duplicates are removed by event ID and the series is ordered by (timestamp, sequence).</div>
      </Card>
      <Card title="Active alerts"><div className="col">{(info?.vehicle?.alerts || []).length ? info.vehicle.alerts.map((a, i) => <div key={i} className="small"><Pill color={a.severity === 'critical' ? 'var(--red)' : 'var(--amber)'}>{a.severity}</Pill> {a.message || a.label || a.kind}</div>) : <span className="muted small">No active alerts.</span>}</div></Card>
    </div>
  );
}
const Gauge = ({ label, value, unit, warn, crit }) => <div className="gauge"><div className="small faint">{label.toUpperCase()}</div><div className="gv" style={{ color: crit ? 'var(--red)' : warn ? 'var(--amber)' : undefined }}>{value} <span className="small faint">{unit}</span></div></div>;
