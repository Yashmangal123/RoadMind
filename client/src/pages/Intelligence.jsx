import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Empty, StatePill, Bar, Pill, RiskChip, useAction, usePoll } from '../components/ui.jsx';
import { get, post } from '../lib/api.js';
import { useStore } from '../lib/store.js';
import { useAuth, CAN } from '../lib/auth.jsx';
import { fmtTime, pct, ago, riskScore } from '../lib/format.js';

export default function Intelligence() {
  const { city, user } = useAuth();
  const live = useStore((v) => v.hazards);
  const [params, setParams] = useSearchParams();
  const [history] = usePoll(() => get('/hazards?limit=30'), 8000);
  const [analytics] = usePoll(() => get('/hazards/analytics'), 8000);
  const [sel, setSel] = useState(params.get('hazard'));
  const [why, setWhy] = useState(null);
  const whyRoad = (edgeId) => get(`/risk/${edgeId}`).then(setWhy).catch(() => setWhy(null));
  const rows = useMemo(() => { const m = new Map(); (history?.hazards || []).forEach((h) => m.set(h.id, h)); live.forEach((h) => m.set(h.id, { ...m.get(h.id), ...h })); return [...m.values()].sort((a, b) => (b.firstSeenAt || 0) - (a.firstSeenAt || 0)); }, [history, live]);
  useEffect(() => { if (!sel && rows.length) setSel(rows[0].id); }, [rows, sel]);
  const choose = (id) => { setSel(id); setParams({ hazard: id }, { replace: true }); };

  return (
    <div className="page" style={{ gridTemplateColumns: 'minmax(300px, 380px) 1fr', alignItems: 'start' }}>
      <div className="col">
        <Card title="Hazards" sub={`${rows.length} shown · live + history`} flush>
          <div style={{ maxHeight: 420, overflow: 'auto' }}>
            {rows.length ? <table className="t"><tbody>{rows.map((h) => (
              <tr key={h.id} data-click className={sel === h.id ? 'sel' : ''} onClick={() => choose(h.id)}>
                <td><b>{city?.hazardTypes?.[h.type]?.label || h.type}</b><div className="small muted">{h.edgeName} · {fmtTime(h.firstSeenAt)}</div></td>
                <td style={{ textAlign: 'right' }}><StatePill state={h.state} /><div className="small mono muted">{pct(h.confidence)} · {h.vehicles}v</div></td>
              </tr>))}</tbody></table> : <Empty>No hazards yet. Run the flagship scenario from the Simulation Lab.</Empty>}
          </div>
        </Card>
        <Card title="Live risk hotspots" sub="score 0–100 · click a road for “why”">
          <div className="disclaimer" style={{ marginBottom: 10 }}>Risk is a <b>heuristic priority score</b>: 80/100 means “high priority by our rules”, <b>not</b> an 80% chance of an accident.</div>
          {analytics?.liveTopRisk?.length ? analytics.liveTopRisk.slice(0, 6).map((r) => (
            <div key={r.edgeId} className="col" style={{ gap: 4, marginBottom: 8, cursor: 'pointer' }} onClick={() => whyRoad(r.edgeId)}>
              <div className="row"><b>{r.name}</b><span className="spacer" />{r.kind === 2 && <Pill color="var(--red)">hazard</Pill>}{r.kind === 3 && <Pill color="var(--violet)">emerging</Pill>}<RiskChip risk={r.risk} /></div>
              <div className="rkbar"><i style={{ width: `${riskScore(r.risk)}%` }} /></div>
            </div>)) : <Empty>No risky segments right now.</Empty>}
          {why && <div className="col" style={{ borderTop: '1px solid var(--line)', paddingTop: 10, marginTop: 6 }}>
            <div className="row"><b>Why {why.name} scores {why.score}/100 ({why.band})</b></div>
            {why.contributions.map((c) => <div key={c.factor} className="factor" style={{ gridTemplateColumns: '1fr 90px 40px' }}><span className="muted">{c.factor}</span><Bar value={c.value} color="var(--orange)" /><span className="mono small">{c.value}</span></div>)}
            <code className="mono small" style={{ color: 'var(--cyan)', whiteSpace: 'pre-wrap' }}>{why.formula}</code>
            <span className="small faint">Bands: {Object.entries(why.bands).map(([k, v]) => `${k} ${v}`).join(' · ')}. {why.meaning}</span>
          </div>}
        </Card>
        <Card title="How confidence is computed">
          <div className="small muted col">
            <code className="mono" style={{ color: 'var(--cyan)', whiteSpace: 'pre-wrap' }}>{'w_i = 0.45 · severity · trust\n      · 0.5^(age/halfLife) · exp(−d²/2σ²)\nC = (1 − Π(1 − w_i)) · agreement\n      · 0.75^clearPasses'}</code>
            <span>Independent vehicles act as witnesses (noisy-OR). One report can never exceed 45%. Confirmation needs ≥3 vehicles and C ≥ 0.60. Vehicles that later drive through without anomaly reduce confidence.</span>
          </div>
        </Card>
      </div>
      {sel ? <HazardDetail id={sel} canAct={CAN.dispatch(user.role)} city={city} /> : <Card><Empty>Select a hazard to see why the platform trusts it.</Empty></Card>}
    </div>
  );
}

function HazardDetail({ id, canAct, city }) {
  const [run, busy] = useAction();
  const [d, err] = usePoll(() => get(`/hazards/${id}`), 2500, [id]);
  if (err && !d) return <Card><Empty>Could not load hazard ({err.message}).</Empty></Card>;
  if (!d) return <Card><Empty>Loading…</Empty></Card>;
  const h = d.hazard; const ex = d.explanation; const spec = city?.hazardTypes?.[h.type];
  const series = (h.confidenceHistory || []).map((p) => ({ t: p.t, c: Math.round(p.c * 100), n: p.n }));
  const open = !['RESOLVED', 'EXPIRED'].includes(h.state);
  return (
    <div className="col">
      <Card>
        <div className="row"><h2>{spec?.label || h.type}</h2><StatePill state={h.state} />{d.live ? <Pill color="var(--green)">live</Pill> : <Pill color="var(--faint)">historical record</Pill>}<span className="spacer" />
          {canAct && open && <><button className="btn sm" disabled={busy || h.state === 'ACKNOWLEDGED'} onClick={() => run(() => post(`/hazards/${id}/acknowledge`), 'Hazard acknowledged')}>Acknowledge</button><button className="btn sm good" disabled={busy} onClick={() => run(() => post(`/hazards/${id}/resolve`, { note: 'Resolved by operator' }), 'Hazard resolved')}>Resolve</button></>}</div>
        <div className="muted" style={{ marginTop: 4 }}>{h.edgeName} · severity {pct(h.severity)} · first seen {fmtTime(h.firstSeenAt)} ({ago(h.firstSeenAt)}){h.corroboratedAt ? ` · corroborated after ${Math.round((h.corroboratedAt - h.firstSeenAt) / 1000)} s` : ''}</div>
        <div className="grid g3" style={{ marginTop: 12 }}>
          <div><div className="small faint">CONFIDENCE</div><div className="kpi"><span className="v" style={{ color: h.confidence >= 0.75 ? 'var(--red)' : h.confidence >= 0.6 ? 'var(--orange)' : 'var(--amber)' }}>{pct(h.confidence)}</span></div><Bar value={h.confidence} color="var(--orange)" /></div>
          <div><div className="small faint">INDEPENDENT VEHICLES</div><div className="kpi"><span className="v">{h.vehicles}</span></div><div className="small muted">need ≥ 3 to corroborate</div></div>
          <div><div className="small faint">PEAK CONFIDENCE</div><div className="kpi"><span className="v">{pct(h.peakConfidence)}</span></div></div>
        </div>
      </Card>

      <Card title="Why this decision?" sub={ex?.isPrediction ? 'prediction' : 'rule-based correlation'}>
        {ex?.steps?.length ? <ol className="explain" style={{ margin: 0, paddingLeft: 0 }}>{ex.steps.map((s, i) => <li key={i} className="step done" style={{ listStyle: 'none', marginLeft: 0 }}><span className="n">{i + 1}</span><span>{s}</span></li>)}</ol> : <Empty>No explanation available.</Empty>}
        {ex?.formula && <div className="small mono" style={{ color: 'var(--cyan)', marginTop: 8 }}>{ex.formula}</div>}
        {ex?.routingImpact && <div className="small muted" style={{ marginTop: 6 }}>Routing impact: speed ×{ex.routingImpact.slowFactor}, +{ex.routingImpact.penaltyS} s penalty — {ex.routingImpact.note}</div>}
        {ex?.disclaimer && <div className="small faint" style={{ marginTop: 6 }}>{ex.disclaimer}</div>}
      </Card>

      {ex?.factors?.length > 0 && (
        <Card title="Per-vehicle evidence weights" sub="w = 0.45 · severity · trust · recency · proximity">
          <table className="t"><thead><tr><th>Vehicle</th><th>Severity</th><th>Sensor trust</th><th>Recency</th><th>Proximity</th><th style={{ width: '28%' }}>Weight w</th></tr></thead>
            <tbody>{ex.factors.map((f) => <tr key={f.vehicleId}><td className="mono">{f.vehicleId}</td><td className="mono">{f.severity}</td><td className="mono">{f.trust}</td><td className="mono">{f.recency}</td><td className="mono">{f.proximity}</td><td><div className="row"><div style={{ flex: 1 }}><Bar value={f.weight / 0.45} color="var(--blue)" /></div><span className="mono small">{f.weight}</span></div></td></tr>)}</tbody></table>
        </Card>
      )}

      <div className="grid g2">
        <Card title="Confidence over time" sub="corroboration threshold 60%">
          {series.length > 1 ? <div style={{ height: 190 }}><ResponsiveContainer><LineChart data={series}><CartesianGrid vertical={false} /><XAxis dataKey="t" tickFormatter={fmtTime} minTickGap={40} /><YAxis domain={[0, 100]} unit="%" width={40} /><Tooltip labelFormatter={fmtTime} formatter={(v, n) => (n === 'c' ? [`${v}%`, 'confidence'] : [v, n])} contentStyle={{ background: '#F3F1FA', border: '1px solid #D9D6EA' }} /><ReferenceLine y={60} stroke="#F59E0B" strokeDasharray="4 4" /><Line type="stepAfter" dataKey="c" stroke="#F97316" strokeWidth={2} dot={false} isAnimationActive={false} /></LineChart></ResponsiveContainer></div> : <Empty>Not enough history yet.</Empty>}
        </Card>
        <Card title="State path (audit)">
          {(ex?.statePath?.length ? ex.statePath : []).map((s, i) => <div key={i} className="row small" style={{ padding: '3px 0' }}><span className="mono faint">{fmtTime(s.at)}</span><span>{s.from || '∅'} → <b>{s.to}</b></span><span className="faint">{s.by}</span></div>)}
          {!ex?.statePath?.length && <Empty>No transitions recorded.</Empty>}
        </Card>
      </div>

      <Card title="Observations" sub={`${d.observations?.length || 0} stored in MongoDB`}>
        <div style={{ maxHeight: 200, overflow: 'auto' }}><table className="t"><thead><tr><th>Time</th><th>Vehicle</th><th>Signal</th><th>Severity</th></tr></thead><tbody>{(d.observations || []).map((o) => <tr key={o.id}><td className="mono">{fmtTime(o.ts)}</td><td className="mono">{o.vehicleId}</td><td>{o.kind}</td><td className="mono">{o.severity}</td></tr>)}</tbody></table></div>
      </Card>
    </div>
  );
}
