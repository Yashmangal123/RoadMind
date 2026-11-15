import { useState } from 'react';
import { Area, AreaChart, Bar as RBar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Empty, Kpi, RiskChip, usePoll } from '../components/ui.jsx';
import { get } from '../lib/api.js';
import { useAuth, CAN } from '../lib/auth.jsx';
import { fmtDur, fmtNum, fmtTime, HAZARD_COLORS, pct } from '../lib/format.js';

const TT = { background: '#F3F1FA', border: '1px solid #D9D6EA', borderRadius: 8 };
const RANGES = [['10', '10 min'], ['30', '30 min'], ['60', '1 h'], ['240', '4 h']];

export default function Analytics() {
  const { user } = useAuth();
  const [mins, setMins] = useState('30');
  const [traffic] = usePoll(() => get(`/analytics/traffic?minutes=${mins}`), 8000, [mins]);
  const [hz] = usePoll(() => get('/hazards/analytics'), 8000);
  const [em] = usePoll(() => (CAN.ops(user.role) ? get('/analytics/emergencies') : Promise.resolve(null)), 8000);
  const [fl] = usePoll(() => get('/analytics/fleets'), 15000);
  const [ov] = usePoll(() => get('/analytics/overview'), 10000);
  const [pt] = usePoll(() => get(`/analytics/patterns?rangeMs=604800000&tzOffsetMin=${-new Date().getTimezoneOffset()}`), 30000);
  const hourRows = (pt?.trafficByHour || []).map((h, i) => ({ hour: `${String(h.hour).padStart(2, '0')}h`, congestion: h.congestionPct, speed: h.avgSpeedKmh, moving: h.avgMoving, hazards: pt.hazardsByHour?.[i]?.hazards ?? 0 }));
  const series = (traffic?.series || []).map((p) => ({ ...p, congestionPct: +(p.congestion * 100).toFixed(1), riskPct: +(p.risk * 100).toFixed(1) }));
  const byType = Object.entries(hz?.byType || {}).map(([k, v]) => ({ name: k.replace('_', ' ').toLowerCase(), v }));
  const byState = Object.entries(hz?.byState || {}).map(([k, v]) => ({ name: k, v }));
  const cats = Object.entries(em?.byCategory || {}).map(([k, v]) => ({ name: k.replace('_', ' ').toLowerCase(), v }));

  return (
    <div className="page">
      <div className="row"><h2>Analytics</h2><span className="muted small">computed from MongoDB-persisted telemetry, hazards and dispatch records</span><span className="spacer" />
        <div className="tabs" style={{ margin: 0, border: 0 }}>{RANGES.map(([v, l]) => <button key={v} className={mins === v ? 'on' : ''} onClick={() => setMins(v)}>{l}</button>)}</div></div>
      <div className="grid g4">
        <Card><Kpi label="Telemetry stored" value={ov?.telemetryEventsStored != null ? fmtNum(ov.telemetryEventsStored) : 'counting…'} detail={`${ov?.observationsStored != null ? fmtNum(ov.observationsStored) : '…'} road observations`} /></Card>
        <Card><Kpi label="Hazards (all time)" value={hz?.total ?? '—'} detail={`${hz?.corroborated ?? 0} corroborated · avg ${hz?.avgTimeToCorroborateS ?? '—'} s to confirm`} /></Card>
        <Card><Kpi label="Avg emergency response" value={em ? fmtDur(em.avgResponseS) : '—'} detail={em ? `dispatch ${fmtDur(em.avgDispatchS)} · travel ${fmtDur(em.avgTravelS)}` : 'restricted'} color="var(--green)" /></Card>
        <Card><Kpi label="Incidents handled" value={em ? `${em.resolved}/${em.total}` : '—'} detail={em ? `${em.cancelled} cancelled · ${em.active} active` : ''} /></Card>
      </div>
      <div className="grid g2">
        <Card title="City speed &amp; congestion" sub={`${series.length} buckets`}>
          {series.length ? <div style={{ height: 240 }}><ResponsiveContainer><AreaChart data={series}><CartesianGrid vertical={false} /><XAxis dataKey="t" tickFormatter={fmtTime} minTickGap={50} /><YAxis yAxisId="l" width={36} /><YAxis yAxisId="r" orientation="right" width={40} unit="%" /><Tooltip labelFormatter={fmtTime} contentStyle={TT} /><Legend />
            <Area yAxisId="l" type="monotone" dataKey="avgSpeedKmh" name="avg speed km/h" stroke="#0EA5E9" fill="#0EA5E933" isAnimationActive={false} />
            <Area yAxisId="r" type="monotone" dataKey="congestionPct" name="congestion %" stroke="#F97316" fill="#F9731633" isAnimationActive={false} /></AreaChart></ResponsiveContainer></div> : <Empty>Collecting data…</Empty>}
        </Card>
        <Card title="Risk score &amp; hazards" sub="0–100 heuristic priority, not an accident probability">
          {series.length ? <div style={{ height: 240 }}><ResponsiveContainer><LineChart data={series}><CartesianGrid vertical={false} /><XAxis dataKey="t" tickFormatter={fmtTime} minTickGap={50} /><YAxis yAxisId="l" width={36} domain={[0, 100]} /><YAxis yAxisId="r" orientation="right" width={30} allowDecimals={false} /><Tooltip labelFormatter={fmtTime} contentStyle={TT} /><Legend />
            <Line yAxisId="l" type="monotone" dataKey="riskPct" name="risk score /100 (heuristic)" stroke="#7DD3FC" dot={false} strokeWidth={2} isAnimationActive={false} />
            <Line yAxisId="r" type="stepAfter" dataKey="hazards" name="confirmed hazards" stroke="#EF4444" dot={false} strokeWidth={2} isAnimationActive={false} />
            <Line yAxisId="r" type="stepAfter" dataKey="emergencies" name="emergencies" stroke="#10B981" dot={false} strokeWidth={2} isAnimationActive={false} /></LineChart></ResponsiveContainer></div> : <Empty>Collecting data…</Empty>}
        </Card>
        <Card title="Hazards by type">
          {byType.length ? <div style={{ height: 200 }}><ResponsiveContainer><BarChart data={byType}><CartesianGrid vertical={false} /><XAxis dataKey="name" /><YAxis allowDecimals={false} width={30} /><Tooltip contentStyle={TT} /><RBar dataKey="v" name="hazards" fill="#F97316" radius={[4, 4, 0, 0]} isAnimationActive={false} /></BarChart></ResponsiveContainer></div> : <Empty>No hazards recorded.</Empty>}
        </Card>
        <Card title="Hazard lifecycle states">
          {byState.length ? <div style={{ height: 200 }}><ResponsiveContainer><BarChart data={byState} layout="vertical"><CartesianGrid horizontal={false} /><XAxis type="number" allowDecimals={false} /><YAxis type="category" dataKey="name" width={130} /><Tooltip contentStyle={TT} /><RBar dataKey="v" name="hazards" radius={[0, 4, 4, 0]} isAnimationActive={false}>{byState.map((s) => <Cell key={s.name} fill={HAZARD_COLORS[s.name] || '#0EA5E9'} />)}</RBar></BarChart></ResponsiveContainer></div> : <Empty>No hazards recorded.</Empty>}
        </Card>
        <Card title="Emergency categories">
          {cats.length ? <div style={{ height: 200 }}><ResponsiveContainer><BarChart data={cats}><CartesianGrid vertical={false} /><XAxis dataKey="name" /><YAxis allowDecimals={false} width={30} /><Tooltip contentStyle={TT} /><RBar dataKey="v" name="incidents" fill="#EF4444" radius={[4, 4, 0, 0]} isAnimationActive={false} /></BarChart></ResponsiveContainer></div> : <Empty>No emergencies yet.</Empty>}
        </Card>
        <Card title="Unit utilisation" sub="from stored assignments">
          {em?.unitUtilization?.length ? <table className="t"><thead><tr><th>Unit</th><th>Assignments</th><th>Busy time</th><th>Reroutes</th><th>Overrides</th></tr></thead><tbody>{em.unitUtilization.map((u) => <tr key={u.vehicleId}><td className="mono">{u.vehicleId}</td><td className="mono">{u.assignments}</td><td className="mono">{fmtDur(u.busyS)}</td><td className="mono">{u.reroutes}</td><td className="mono">{u.overrides}</td></tr>)}</tbody></table> : <Empty>No assignments yet.</Empty>}
        </Card>
      </div>
      <div className="row"><h2>Patterns &amp; history</h2><span className="muted small">last 7 days of stored data · {pt ? `${pt.hazardsConsidered} hazards, ${pt.observationsConsidered} observations, ${pt.snapshotsConsidered} traffic snapshots` : 'loading…'}</span></div>
      <div className="grid g2">
        <Card title="Areas with frequent hazards" sub="road segments ranked by hazard count">
          {pt?.hotspots?.length ? <table className="t"><thead><tr><th>Road</th><th>Zone</th><th>Hazards</th><th>Worst severity</th><th>Types</th></tr></thead><tbody>{pt.hotspots.map((h) => <tr key={h.edgeId}><td><b>{h.name}</b></td><td className="mono">{h.zone}</td><td className="mono">{h.count}</td><td><RiskChip risk={h.maxSeverity} title="Hazard severity shown as a 0–100 heuristic score" /></td><td className="small muted">{Object.entries(h.types).map(([k, v]) => `${k.toLowerCase()} ×${v}`).join(', ')}</td></tr>)}</tbody></table> : <Empty>No stored hazards yet.</Empty>}
        </Card>
        <Card title="Most frequently reported road problems" sub="vehicle observations by kind">
          {pt?.topReportedProblems?.length ? <div style={{ height: 230 }}><ResponsiveContainer><BarChart data={pt.topReportedProblems.map((p) => ({ name: p.kind.replace(/_/g, ' ').toLowerCase(), v: p.count }))} layout="vertical"><CartesianGrid horizontal={false} /><XAxis type="number" allowDecimals={false} /><YAxis type="category" dataKey="name" width={130} /><Tooltip contentStyle={TT} /><RBar dataKey="v" name="reports" fill="#EF4444" radius={[0, 5, 5, 0]} isAnimationActive={false} /></BarChart></ResponsiveContainer></div> : <Empty>No observations stored yet.</Empty>}
        </Card>
        <Card title="Peak traffic hours" sub={pt?.peakCongestionHour ? `peak congestion ${pt.peakCongestionHour.congestionPct}% around ${String(pt.peakCongestionHour.hour).padStart(2, '0')}:00 (your time)` : 'by hour of day (your time zone)'}>
          {hourRows.some((h) => h.congestion != null) ? <div style={{ height: 230 }}><ResponsiveContainer><BarChart data={hourRows}><CartesianGrid vertical={false} /><XAxis dataKey="hour" interval={1} /><YAxis width={34} /><Tooltip contentStyle={TT} /><RBar dataKey="congestion" name="congestion %" fill="#F59E0B" radius={[4, 4, 0, 0]} isAnimationActive={false} /></BarChart></ResponsiveContainer></div> : <Empty>Collecting data… (needs stored traffic snapshots)</Empty>}
          <div className="small faint">The city is simulated with no daily rhythm; this view shows how the analysis works on stored data, and fills out the longer the platform runs.</div>
        </Card>
        <Card title="Vehicle activity over time" sub="average vehicles moving, by hour of day">
          {hourRows.some((h) => h.moving != null) ? <div style={{ height: 230 }}><ResponsiveContainer><AreaChart data={hourRows}><CartesianGrid vertical={false} /><XAxis dataKey="hour" interval={1} /><YAxis width={34} /><Tooltip contentStyle={TT} /><Area type="monotone" dataKey="moving" name="avg moving vehicles" stroke="#0EA5E9" fill="#0EA5E933" isAnimationActive={false} /><Area type="monotone" dataKey="hazards" name="hazards started" stroke="#EF4444" fill="#ff4f8b2222" isAnimationActive={false} /></AreaChart></ResponsiveContainer></div> : <Empty>Collecting data…</Empty>}
        </Card>
      </div>
      <Card title="Fleet activity" sub={`last ${mins} min · aggregation engine: ${fl?.engine || '…'}`}>
        {fl?.fleets?.length ? <table className="t"><thead><tr><th>Fleet</th><th>Vehicles</th><th>Events</th><th>Avg speed</th></tr></thead><tbody>{fl.fleets.map((f) => <tr key={f.fleetId}><td><b>{f.fleetId}</b></td><td className="mono">{f.vehicles}</td><td className="mono">{fmtNum(f.events)}</td><td className="mono">{f.avgSpeedKmh} km/h</td></tr>)}</tbody></table> : <Empty>No fleet data.</Empty>}
      </Card>
    </div>
  );
}
