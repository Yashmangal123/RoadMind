import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Empty, Kpi, Pill, useAction, Bar } from '../components/ui.jsx';
import { post } from '../lib/api.js';
import { useStore, stats } from '../lib/store.js';
import { useAuth, CAN } from '../lib/auth.jsx';
import { fmtBytes, fmtNum } from '../lib/format.js';

const TT = { background: '#F3F1FA', border: '1px solid #D9D6EA', borderRadius: 8 };
const LAT = [['processing', 'Ingest → state applied', 'validation, dedupe, ordering, intelligence hooks'], ['persist', 'MongoDB batch write', 'insertMany of a flushed batch'], ['endToEnd', 'Event → socket emit', 'event timestamp to server emit (excludes network)'], ['clientRtt', 'Socket round-trip', 'measured by connected clients'], ['httpResponse', 'REST response time', 'all /api calls except telemetry ingest']];

export default function Performance() {
  const { user } = useAuth(); const [run] = useAction();
  const m = useStore((v) => v.metrics);
  if (!m) return <div className="page"><Card><Empty>Waiting for live metrics… (requires the Administrator, Dispatcher or Observer role)</Empty></Card></div>;
  const h = m.history || {}; const n = (h.processed || []).length;
  const chart = Array.from({ length: n }, (_, i) => ({ s: i - n + 1, received: h.received?.[i] ?? 0, processed: h.processed?.[i] ?? 0, persisted: h.persisted?.[i] ?? 0, broadcast: h.broadcast?.[i] ?? 0 }));
  const c = m.counters; const g = m.gauges || {}; const r = m.rates; const lat = m.latencyMs || {}; const bw = m.bandwidth || {};
  const rejected = (c.rejectedInvalid || 0) + (c.rejectedDuplicate || 0) + (c.rejectedTooLate || 0) + (c.rejectedFuture || 0) + (c.rejectedShed || 0) + (c.rejectedRateLimit || 0);
  const pressureColor = m.pressure === 'NORMAL' ? 'var(--green)' : m.pressure === 'DEGRADED' ? 'var(--amber)' : 'var(--red)';
  return (
    <div className="page">
      <div className="row"><h2>Performance Center</h2><Pill color={pressureColor}>{m.pressure}</Pill><span className="muted small">all figures are measured on this running server · uptime {Math.round(m.uptimeS)} s</span><span className="spacer" />
        {CAN.admin(user.role) && <button className="btn sm" onClick={() => run(() => post('/metrics/reset'), 'Counters reset')}>Reset counters</button>}</div>
      <div className="grid g4">
        <Card><Kpi label="Ingest rate" value={`${fmtNum(r.receivedPerSec)}/s`} detail={`peak ${fmtNum(r.peakReceivedPerSec)}/s`} /></Card>
        <Card><Kpi label="Processed" value={`${fmtNum(r.processedPerSec)}/s`} detail={`${fmtNum(c.processed)} total`} color="var(--green)" /></Card>
        <Card><Kpi label="Persisted to MongoDB" value={`${fmtNum(r.persistedPerSec)}/s`} detail={`${fmtNum(c.persisted)} total · ${c.persistErrors} errors`} /></Card>
        <Card><Kpi label="Rejected / shed" value={fmtNum(rejected)} detail={`shed ${c.rejectedShed} · HTTP 429 ${c.http429}`} color={c.rejectedShed ? 'var(--amber)' : undefined} /></Card>
      </div>
      <div className="grid g4">
        <Card><Kpi label="Socket.IO clients connected" value={fmtNum(g.connectedClients ?? 0)} detail="right now" color="var(--blue)" /></Card>
        <Card><Kpi label="Avg processing time" value={`${(lat.processing?.avg ?? 0).toFixed(1)} ms`} detail={`p95 ${(lat.processing?.p95 ?? 0).toFixed(1)} ms`} /></Card>
        <Card><Kpi label="REST response time" value={`${(lat.httpResponse?.p50 ?? 0).toFixed(1)} ms`} detail={`p95 ${(lat.httpResponse?.p95 ?? 0).toFixed(1)} ms · n=${lat.httpResponse?.n ?? 0}`} /></Card>
        <Card><Kpi label="Dropped / rejected events" value={fmtNum(rejected)} detail="invalid · duplicate · late · shed · rate-limited" color={rejected ? 'var(--amber)' : undefined} /></Card>
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)' }}>
        <Card title="Throughput (events / s, last 60 s)">
          <div style={{ height: 230 }}><ResponsiveContainer><AreaChart data={chart}><CartesianGrid vertical={false} /><XAxis dataKey="s" tickFormatter={(s) => `${s}s`} minTickGap={30} /><YAxis width={42} /><Tooltip contentStyle={TT} labelFormatter={(s) => `${s} s`} /><Legend />
            <Area type="monotone" dataKey="received" stroke="#0EA5E9" fill="#0EA5E922" isAnimationActive={false} /><Area type="monotone" dataKey="processed" stroke="#10B981" fill="#10B98122" isAnimationActive={false} /><Area type="monotone" dataKey="persisted" stroke="#7DD3FC" fill="#7DD3FC22" isAnimationActive={false} /><Area type="monotone" dataKey="broadcast" stroke="#F59E0B" fill="#F59E0B22" isAnimationActive={false} /></AreaChart></ResponsiveContainer></div>
        </Card>
        <Card title="Latency (ms)" sub="rolling window">
          <table className="t"><thead><tr><th>Stage</th><th>avg</th><th>p50</th><th>p95</th><th>p99</th></tr></thead><tbody>
            {LAT.map(([k, l, d]) => { const x = lat[k]; return <tr key={k}><td title={d}>{l}</td>{x && x.n ? [x.avg, x.p50, x.p95, x.p99].map((v, i) => <td key={i} className="mono">{v.toFixed(1)}</td>) : <td colSpan={4} className="faint">no samples</td>}</tr>; })}
          </tbody></table>
          <div className="small faint" style={{ marginTop: 6 }}>Processing and end-to-end latency are dominated by the deliberate 40 ms batch flush and 250 ms broadcast coalescing window — trading a few hundred ms for large throughput and bandwidth savings.</div>
        </Card>
      </div>
      <div className="grid g3">
        <Card title="Backpressure &amp; queues">
          <Bar value={(g.queueLength || 0) / (g.queueCapacity || 20000)} color={pressureColor} />
          <dl className="kv" style={{ marginTop: 8 }}><dt>Queue</dt><dd className="mono">{g.queueLength} / {fmtNum(g.queueCapacity)}</dd><dt>Critical lane</dt><dd className="mono">{g.criticalQueueLength}</dd><dt>Persist buffer</dt><dd className="mono">{g.persistBuffer}</dd><dt>Dedupe cache</dt><dd className="mono">{fmtNum(g.dedupeCacheSize)}</dd><dt>Backpressure activations</dt><dd className="mono">{c.backpressureActivations}</dd><dt>Routine telemetry sampled out</dt><dd className="mono">{c.persistSampledOut}</dd><dt>Critical processed (never shed)</dt><dd className="mono">{c.criticalProcessed}</dd></dl>
        </Card>
        <Card title="Data integrity">
          <dl className="kv"><dt>Accepted</dt><dd className="mono">{fmtNum(c.accepted)}</dd><dt>Invalid rejected</dt><dd className="mono">{c.rejectedInvalid}</dd><dt>Duplicates rejected</dt><dd className="mono">{c.rejectedDuplicate}</dd><dt>Too late / future</dt><dd className="mono">{c.rejectedTooLate} / {c.rejectedFuture}</dd><dt>Out-of-order handled</dt><dd className="mono">{c.outOfOrder}</dd><dt>Duplicate DB writes blocked</dt><dd className="mono">{c.persistDuplicates}</dd><dt>Persist dropped</dt><dd className="mono">{c.persistDropped}</dd></dl>
        </Card>
        <Card title="Server runtime">
          <dl className="kv"><dt>Event-loop lag (mean / p99)</dt><dd className="mono">{m.eventLoop?.meanMs} / {m.eventLoop?.p99Ms} ms</dd><dt>Memory (RSS / heap)</dt><dd className="mono">{m.memory?.rssMB} / {m.memory?.heapUsedMB} MB</dd><dt>Connected clients</dt><dd className="mono">{g.connectedClients}</dd><dt>Broadcast rows emitted</dt><dd className="mono">{fmtNum(c.broadcast)}</dd></dl>
        </Card>
      </div>
      <div className="grid g2">
        <Card title="Selective broadcasting" sub="counterfactual estimate — labelled">
          <div className="row"><Kpi label="Bandwidth saved" value={bw.savedPct != null ? `${bw.savedPct}%` : '—'} color="var(--green)" detail="vs. a naive broadcast of full vehicle state to everyone" /></div>
          <dl className="kv" style={{ marginTop: 8 }}><dt>Actually sent</dt><dd className="mono">{fmtBytes(bw.bytesSent)}</dd><dt>Naive full-state estimate</dt><dd className="mono">{fmtBytes(bw.naiveFullStateBytesEstimate)}</dd></dl>
          <div className="small faint" style={{ marginTop: 6 }}>Zone rooms, compact array rows, 250 ms coalescing and send-only-what-changed. The naive figure is computed from the same events as if each client received every vehicle’s full JSON state — it is an estimate, not a measurement of a second system.</div>
        </Card>
        <Card title="This browser" sub="client-side rendering health">
          <dl className="kv"><dt>Frames / s</dt><dd className="mono">{stats.fps.toFixed(0)}</dd><dt>Socket messages / s</dt><dd className="mono">{stats.msgRate.toFixed(0)}</dd><dt>Dropped frames (2 s)</dt><dd className="mono">{stats.dropped}</dd></dl>
          <div className="small faint" style={{ margin: '8px 0 4px' }}>Reported by all connected clients (every 2 s):</div>
          <dl className="kv"><dt>Reporting clients</dt><dd className="mono">{m.client?.reporting}</dd><dt>Avg FPS</dt><dd className="mono">{m.client?.avgFps?.toFixed?.(0)}</dd><dt>Avg msgs/s</dt><dd className="mono">{m.client?.avgMsgPerSec?.toFixed?.(0)}</dd><dt>Avg map paint</dt><dd className="mono">{m.client?.avgRenderMs?.toFixed?.(2)} ms</dd></dl>
        </Card>
      </div>
      <Card title="Overload policy"><div className="small muted">NORMAL (&lt;70% queue) → everything persisted · DEGRADED (≥70%) → routine telemetry persisted 1-in-4, producers asked to slow down (HTTP 429 + Retry-After) · SATURATED (full) → routine events shed and counted. <b>Critical events (emergencies, hazard signals, collisions) bypass the bounded queue via a separate lane and are never shed.</b> See docs/performance-report.md for stress runs measured on the development machine.</div></Card>
    </div>
  );
}
