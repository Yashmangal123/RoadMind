import { useEffect, useState, useCallback, createContext, useContext } from 'react';
import { HAZARD_COLORS, PRIORITY_COLORS, STATUS_COLORS, riskBand, riskScore } from '../lib/format.js';

export const Pill = ({ color = '#6B6880', children, title }) => <span className="pill" style={{ color }} title={title}>{children}</span>;
export const StatePill = ({ state }) => <Pill color={HAZARD_COLORS[state] || '#6B6880'}>{String(state).replace('_', ' ')}</Pill>;
export const PriorityPill = ({ p }) => <Pill color={PRIORITY_COLORS[p]}>{p}</Pill>;
export const StatusPill = ({ s }) => <Pill color={STATUS_COLORS[s] || '#6B6880'}>{String(s).replace('_', ' ')}</Pill>;
export const Bar = ({ value, color }) => <div className="bar"><i style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%`, background: color }} /></div>;
export const Kpi = ({ label, value, detail, color }) => <div className="kpi"><span className="l">{label}</span><span className="v" style={color ? { color } : undefined}>{value}</span>{detail != null && <span className="d">{detail}</span>}</div>;
export const Card = ({ title, sub, children, className = '', flush, actions }) => (
  <section className={`card ${flush ? 'flush' : ''} ${className}`}>
    {(title || actions) && <div className="hd" style={flush ? { padding: '10px 14px 0' } : undefined}>{title && <h3>{title}</h3>}{sub && <span className="sub">{sub}</span>}{actions}</div>}
    {children}
  </section>
);
export const RiskChip = ({ risk, title }) => { const sc = riskScore(risk); const b = riskBand(sc); return <span className={`rk ${b}`} title={title || `Heuristic priority score ${sc}/100 (${b}). Not an accident probability.`}>{sc}<small>/100 {b.toUpperCase()}</small></span>; };
export const Empty = ({ children }) => <div className="empty">{children}</div>;

const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((text, kind = 'info') => {
    const id = Math.random().toString(36).slice(2);
    setItems((a) => [...a.slice(-3), { id, text, kind }]);
    setTimeout(() => setItems((a) => a.filter((x) => x.id !== id)), 4800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast" role="status" aria-live="polite">{items.map((t) => <div key={t.id} style={t.kind === 'error' ? { borderLeftColor: 'var(--red)' } : t.kind === 'ok' ? { borderLeftColor: 'var(--green)' } : undefined}>{t.text}</div>)}</div>
    </ToastCtx.Provider>
  );
}

/** Runs an async action with a busy flag and toast on error. */
export function useAction() {
  const toast = useToast(); const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn, okMsg) => {
    setBusy(true);
    try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); return r; } catch (e) { toast(e.message || 'Request failed', 'error'); return null; } finally { setBusy(false); }
  }, [toast]);
  return [run, busy];
}

/** Polls a REST endpoint; used by analytics pages. */
export function usePoll(fn, ms = 5000, deps = []) {
  const [data, setData] = useState(null); const [err, setErr] = useState(null);
  useEffect(() => {
    let alive = true; let t;
    const tick = async () => { try { const d = await fn(); if (alive) { setData(d); setErr(null); } } catch (e) { if (alive) setErr(e); } if (alive && ms) t = setTimeout(tick, ms); };
    tick(); return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return [data, err];
}
