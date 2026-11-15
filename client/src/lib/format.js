export const fmtDur = (s) => {
  if (s == null || !Number.isFinite(s)) return '—';
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60); const r = s % 60;
  return m < 60 ? `${m}m ${String(r).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
export const fmtDist = (m) => (m == null ? '—' : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
export const pct = (x, d = 0) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
export const fmtNum = (n) => (n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : Math.round(n).toLocaleString());
export const fmtBytes = (b) => (b == null ? '—' : b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : b > 1e3 ? `${(b / 1e3).toFixed(1)} kB` : `${b} B`);
export const fmtTime = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour12: false }) : '—');
export const ago = (ts) => (ts ? fmtDur((Date.now() - ts) / 1000) + ' ago' : '—');
export const cls = (...a) => a.filter(Boolean).join(' ');

export const HAZARD_COLORS = { DETECTED: '#8A87A0', UNDER_VERIFICATION: '#F59E0B', CORROBORATED: '#F97316', ACTIVE: '#EF4444', ACKNOWLEDGED: '#7DD3FC', RESOLVED: '#10B981', EXPIRED: '#556' };
export const PRIORITY_COLORS = { P1: '#EF4444', P2: '#F97316', P3: '#F59E0B', P4: '#8A87A0' };
export const STATUS_COLORS = { IDLE: '#9A97B0', MOVING: '#0EA5E9', AVAILABLE: '#10B981', DISPATCHED: '#F59E0B', ACKNOWLEDGED: '#F59E0B', EN_ROUTE: '#F97316', ON_SCENE: '#EF4444', RETURNING: '#0EA5E9', FAULT: '#EF4444', OFFLINE: '#445' };

/** Risk is a heuristic PRIORITY SCORE 0-100 (bands below), never an accident probability. */
export const riskScore = (r) => Math.round(Math.max(0, Math.min(1, r || 0)) * 100);
export const riskBand = (score) => (score >= 75 ? 'critical' : score >= 50 ? 'high' : score >= 25 ? 'moderate' : 'low');
