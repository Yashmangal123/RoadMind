import { Activity, AlertTriangle, Car, Gauge, Siren } from 'lucide-react';
import { useStore } from '../lib/store.js';
import { fmtNum, riskScore } from '../lib/format.js';

/** Five quiet numbers instead of a wall of KPI cards. Same metric definitions as before. */
export default function StatStrip() {
  const o = useStore((v) => v.overview); const m = useStore((v) => v.metrics); const ems = useStore((v) => v.emergencies);
  const active = ems.filter((e) => !['RESOLVED', 'CANCELLED'].includes(e.status)).length;
  const p95 = m?.latencyMs?.processing?.p95;
  const cards = [
    { icon: Car, l: 'Vehicles online', v: o?.vehicles ?? '—', d: o ? `${o.moving} moving` : '', tone: 'info' },
    { icon: AlertTriangle, l: 'Confirmed hazards', v: o?.hazards ?? '—', d: o ? `${o.emerging ?? 0} emerging · risk ${riskScore(o.riskIndex)}/100` : '', tone: o?.hazards ? 'warn' : 'ok', title: 'Risk is a heuristic 0–100 priority score (mean across roads). It is not an accident probability.' },
    { icon: Siren, l: 'Active incidents', v: active, d: o ? `${o.availableUnits ?? '—'} units available` : '', tone: active ? 'alert' : 'ok' },
    { icon: Gauge, l: 'Average speed', v: o ? o.avgSpeedKmh : '—', d: 'km/h while moving', tone: 'info' },
    { icon: Activity, l: 'Pipeline', v: o?.pressure ?? '—', d: o ? `${fmtNum(o.eventsPerSec)} ev/s${p95 != null ? ` · p95 ${p95.toFixed(0)} ms` : ''}` : '', tone: o?.pressure === 'NORMAL' ? 'ok' : 'warn' },
  ];
  return (
    <div className="stats" role="list" aria-label="City summary">
      {cards.map((c) => (
        <div key={c.l} role="listitem" className={`stat-card ${c.tone}`} title={c.title}>
          <span className="ico"><c.icon size={18} aria-hidden="true" /></span>
          <div><div className="l">{c.l}</div><div className="v">{c.v}</div><div className="d">{c.d}</div></div>
        </div>
      ))}
    </div>
  );
}
