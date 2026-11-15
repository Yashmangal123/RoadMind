import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Crosshair, Expand } from 'lucide-react';
import { Bar, Empty, StatePill } from '../ui.jsx';
import EvidenceConstellation from './EvidenceConstellation.jsx';
import { get } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { selectObject } from '../../lib/select.js';
import { ui } from '../../lib/ui.js';
import { fmtTime, pct } from '../../lib/format.js';

/** Fetches the full evidence record only once the sheet is expanded (compact view needs just the live summary). */
export function useHazardDetail(id, enabled) {
  const [st, setSt] = useState({ detail: null, loading: false, error: null });
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true; setSt({ detail: null, loading: true, error: null });
    get(`/hazards/${id}`).then((d) => alive && setSt({ detail: d, loading: false, error: null })).catch((e) => alive && setSt({ detail: null, loading: false, error: e }));
    return () => { alive = false; };
  }, [id, enabled]);
  return st;
}

export default function HazardCase({ id, city, size }) {
  const live = useStore((v) => v.hazards).find((h) => h.id === id);
  const { detail, loading, error } = useHazardDetail(id, size === 'expanded');
  const h = live || detail?.hazard;
  if (!h) return error ? <div className="disclaimer" role="alert">{error.message}</div> : size === 'expanded' && loading ? <Empty>Loading hazard…</Empty> : <Empty>This hazard is no longer in the live snapshot. Expand to load its stored record.</Empty>;
  const label = city?.hazardTypes?.[h.type]?.label || h.type;
  const first = h.firstSeenAt; const vehicles = h.vehicles ?? h.vehicleCount ?? detail?.hazard?.vehicles;
  return (
    <>
      <div className="row"><StatePill state={h.state} />{!live && <span className="small faint">historical record</span>}<span className="spacer" /><span className="small muted">{label}</span></div>
      <div><div className="row small" style={{ marginBottom: 4 }}><span className="muted">Confidence</span><span className="spacer" /><b className="mono">{pct(h.confidence)}</b></div><Bar value={h.confidence} color="var(--orange)" /></div>
      <dl className="kv">
        <dt>Road</dt><dd>{h.edgeName || '—'}</dd>
        <dt>First seen</dt><dd>{first ? fmtTime(first) : '—'}</dd>
        <dt>Independent reports</dt><dd>{vehicles ?? detail?.hazard?.evidence?.length ?? '—'}</dd>
      </dl>
      <div className="actions">
        <button type="button" className="btn sm" onClick={() => selectObject('hazard', id, { city, at: h.lat != null ? { lat: h.lat, lon: h.lon } : undefined })}><Crosshair size={13} aria-hidden="true" />Locate</button>
        <Link className="btn sm" to={`/intelligence?hazard=${encodeURIComponent(id)}`}>Detailed intelligence</Link>
      </div>
      <section className="sec">
        <h3>Evidence constellation</h3>
        {size === 'expanded'
          ? <EvidenceConstellation hazard={h} detail={detail} loading={loading} error={error} />
          : <button type="button" className="btn" onClick={() => ui.set({ sheetSize: 'expanded' })}><Expand size={14} aria-hidden="true" />Expand to see who reported this and how much each report counted</button>}
      </section>
      {size === 'expanded' && detail?.explanation && (
        <section className="sec"><h3>How the confidence was reached</h3>
          {detail.explanation.steps?.length > 0 && <ol className="explain" style={{ margin: 0, paddingLeft: 0 }}>{detail.explanation.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
          {detail.explanation.formula && <div className="small faint mono" style={{ overflowWrap: 'anywhere' }}>{detail.explanation.formula}</div>}
          {detail.explanation.routingImpact && <div className="small muted">Routing impact: speed ×{detail.explanation.routingImpact.slowFactor}, +{detail.explanation.routingImpact.penaltyS} s penalty — {detail.explanation.routingImpact.note}</div>}
          {detail.explanation.disclaimer && <div className="disclaimer">{detail.explanation.disclaimer}</div>}
        </section>
      )}
    </>
  );
}
