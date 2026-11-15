import { useEffect, useState } from 'react';
import { Crosshair } from 'lucide-react';
import { RiskChip, Empty, StatePill, Bar } from '../ui.jsx';
import { get } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { selectObject } from '../../lib/select.js';

/** A road segment: its heuristic risk score and exactly what contributed to it (from GET /risk/:edgeId). */
export default function RoadCase({ id, city }) {
  const edge = city?.edgeIdx?.get(id); const hazards = useStore((v) => v.hazards).filter((h) => h.edgeId === id);
  const [d, setD] = useState(null); const [err, setErr] = useState(null);
  useEffect(() => { let alive = true; setD(null); setErr(null); get(`/risk/${id}`).then((r) => alive && setD(r)).catch((e) => alive && setErr(e)); return () => { alive = false; }; }, [id]);
  if (!edge && !d) return err ? <Empty>{err.message}</Empty> : <Empty>Loading road segment…</Empty>;
  return (
    <>
      <div className="row"><b>{edge?.name || d?.name}</b><span className="small faint">{edge?.cls?.toLowerCase()} · {edge?.lenM} m · limit {edge?.limit} km/h</span></div>
      {d && <div className="row"><RiskChip risk={d.score / 100} /><span className="small muted">{d.band}</span></div>}
      <div className="disclaimer">{d?.meaning || 'Heuristic priority score 0–100 for operators. It is NOT the probability of an accident.'}</div>
      {err && <div className="disclaimer" role="alert">{err.message}</div>}
      {d && <section className="sec"><h3>What contributes</h3>
        {d.contributions.map((c) => <div key={c.factor} className="col" style={{ gap: 3 }}><div className="row small"><span>{c.factor}</span><span className="spacer" /><b className="mono">{Math.round(c.value * 100)}</b></div><Bar value={c.value} color="var(--amber)" /></div>)}
        <div className="small faint mono" style={{ overflowWrap: 'anywhere' }}>{d.formula}</div>
      </section>}
      <section className="sec"><h3>Hazards on this segment</h3>
        {hazards.length ? hazards.map((h) => <button key={h.id} type="button" className="btn sm" style={{ justifyContent: 'space-between' }} onClick={() => selectObject('hazard', h.id, { city })}><span>{city?.hazardTypes?.[h.type]?.label || h.type}</span><StatePill state={h.state} /></button>) : <span className="small faint">No tracked hazards here right now.</span>}
      </section>
      <div className="actions"><button type="button" className="btn sm" onClick={() => selectObject('road', id, { city })}><Crosshair size={13} aria-hidden="true" />Locate</button></div>
    </>
  );
}
