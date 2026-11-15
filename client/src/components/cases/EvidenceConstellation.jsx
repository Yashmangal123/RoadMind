import { useMemo } from 'react';
import { HAZARD_COLORS, fmtTime, pct } from '../../lib/format.js';
import { Empty } from '../ui.jsx';

const MAX = 12;

/** Turn the /hazards/:id payload into constellation nodes. Live hazards carry per-vehicle weights; historical ones only severity. */
export function nodesFrom(detail) {
  if (!detail) return { nodes: [], mode: 'none' };
  const factors = detail.explanation?.factors || [];
  const ev = detail.hazard?.evidence || [];
  if (factors.length) {
    const byV = new Map(ev.map((e) => [e.vehicleId, e]));
    return { mode: 'weighted', nodes: factors.map((f) => ({ id: f.vehicleId, weight: f.weight, trust: f.trust, severity: f.severity, recency: f.recency, proximity: f.proximity, ageS: f.ageS, kind: byV.get(f.vehicleId)?.kind, distM: byV.get(f.vehicleId)?.distM })).sort((a, b) => b.weight - a.weight) };
  }
  const src = ev.length ? ev : (detail.observations || []);
  const seen = new Map();
  for (const o of src) { const k = o.vehicleId; const cur = seen.get(k); if (!cur || (o.severity || 0) > (cur.severity || 0)) seen.set(k, { id: k, severity: o.severity, trust: o.trust, kind: o.kind, distM: o.distM, ts: o.ts }); }
  return { mode: 'reports', nodes: [...seen.values()] };
}

/**
 * Hazard in the centre, each independent vehicle report as a node around it. Node size = sensor trust (or severity when trust
 * was not stored); line weight = the evidence weight that went into the confidence formula. Real API data only.
 */
export default function EvidenceConstellation({ hazard, detail, loading, error }) {
  const { nodes, mode } = useMemo(() => nodesFrom(detail), [detail]);
  const col = HAZARD_COLORS[hazard.state] || '#F97316';
  const shown = nodes.slice(0, MAX); const extra = nodes.length - shown.length;
  const conf = detail?.hazard?.confidence ?? hazard.confidence;
  const state = detail?.hazard?.state || hazard.state;
  const W = 360; const H = 290; const cx = W / 2; const cy = H / 2; const R = 104;
  const maxW = Math.max(0.0001, ...shown.map((n) => n.weight || 0));
  const alt = `Evidence constellation: ${nodes.length} independent vehicle report${nodes.length === 1 ? '' : 's'} support this ${String(state).toLowerCase().replace('_', ' ')} hazard at ${pct(conf)} confidence.`;

  if (loading) return <Empty>Loading evidence…</Empty>;
  if (error) return <div className="disclaimer" role="alert">Could not load the evidence for this hazard: {error.message}</div>;
  if (!nodes.length) return <Empty>No individual vehicle reports are recorded for this hazard.</Empty>;

  return (
    <div>
      <div className="const">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={alt}>
          {shown.map((n, i) => {
            const a = (i / shown.length) * Math.PI * 2 - Math.PI / 2; const x = cx + R * Math.cos(a); const y = cy + R * Math.sin(a);
            const w = mode === 'weighted' ? (n.weight || 0) / maxW : (n.severity || 0.5);
            return <line key={`l${n.id}`} className="edge" x1={cx} y1={cy} x2={x} y2={y} strokeWidth={0.8 + 3.2 * w} strokeLinecap="round" />;
          })}
          <circle cx={cx} cy={cy} r={34} fill={col} opacity=".16" />
          <circle cx={cx} cy={cy} r={28} fill={col} />
          <text className="core-t" x={cx} y={cy - 1} textAnchor="middle">{pct(conf)}</text>
          <text className="core-t" x={cx} y={cy + 10} textAnchor="middle" style={{ fontSize: 7 }}>confidence</text>
          {shown.map((n, i) => {
            const a = (i / shown.length) * Math.PI * 2 - Math.PI / 2; const x = cx + R * Math.cos(a); const y = cy + R * Math.sin(a);
            const t = n.trust ?? n.severity ?? 0.5; const r = 7 + 9 * Math.max(0, Math.min(1, t));
            const ly = y > cy ? y + r + 11 : y - r - 14; const label = mode === 'weighted' ? `w ${(n.weight ?? 0).toFixed(2)}` : `sev ${(n.severity ?? 0).toFixed(2)}`; const sub = n.trust != null ? `${label} · trust ${n.trust.toFixed(2)}` : label;
            return (
              <g key={n.id} className="node" tabIndex={0} role="img" aria-label={`${n.id}: ${label}${n.trust != null ? `, sensor trust ${n.trust.toFixed(2)}` : ''}`}>
                <title>{`${n.id} · ${label}${n.trust != null ? ` · trust ${n.trust.toFixed(2)}` : ''}${n.distM != null ? ` · ${Math.round(n.distM)} m away` : ''}`}</title>
                <circle cx={x} cy={y} r={r} fill="#F3F1FA" stroke="#0EA5E9" strokeWidth={1.5 + (n.trust ?? 0.5) * 2} />
                <text className="nlabel" x={x} y={ly} textAnchor="middle">{n.id.length > 9 ? `${n.id.slice(0, 8)}…` : n.id}</text>
                <text className="nw" x={x} y={ly + 10} textAnchor="middle">{sub}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="const-sum">
        <span className="faint">Result</span><span><b className="mono">{pct(conf)}</b> confidence · <b>{String(state).replace('_', ' ')}</b>{extra > 0 ? ` · ${extra} more report(s) not drawn` : ''}</span>
        <span className="faint">Reading</span><span className="muted">{detail?.explanation?.summary || 'Each node is one vehicle. Larger nodes carry higher sensor trust; thicker lines contributed more to the confidence.'}</span>
        {mode === 'reports' && <><span className="faint">Note</span><span className="muted">This hazard is no longer live, so per-report evidence weights were not retained — only the stored reports and their severity are shown.</span></>}
      </div>
      <details className="fallback">
        <summary>Show the evidence as a table</summary>
        <table className="t"><thead><tr><th>Vehicle</th><th>{mode === 'weighted' ? 'Weight' : 'Severity'}</th><th>Trust</th><th>Severity</th><th>Distance</th></tr></thead>
          <tbody>{nodes.map((n) => <tr key={n.id}><td className="mono">{n.id}</td><td className="mono">{mode === 'weighted' ? (n.weight ?? 0).toFixed(3) : (n.severity ?? 0).toFixed(2)}</td><td className="mono">{n.trust != null ? n.trust.toFixed(2) : '—'}</td><td className="mono">{n.severity != null ? n.severity.toFixed(2) : '—'}</td><td className="mono">{n.distM != null ? `${Math.round(n.distM)} m` : n.ts ? fmtTime(n.ts) : '—'}</td></tr>)}</tbody></table>
      </details>
    </div>
  );
}
