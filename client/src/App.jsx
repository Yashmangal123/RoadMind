import { Suspense, lazy, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth.jsx';
import { ui } from './lib/ui.js';
import { MODES, SECONDARY, allowedPath, homeFor } from './lib/nav.js';
import { ToastProvider } from './components/ui.jsx';
import Sidebar from './components/Sidebar.jsx';
import Topbar from './components/Topbar.jsx';
import MapPage from './components/MapPage.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import DemoConductor from './components/DemoConductor.jsx';
import Login from './pages/Login.jsx';

// Secondary pages are code-split: the login screen and live map load first, and the chart-heavy
// pages (Recharts) are fetched only when a user opens them.
const Intelligence = lazy(() => import('./pages/Intelligence.jsx'));
const Vehicles = lazy(() => import('./pages/Vehicles.jsx'));
const Analytics = lazy(() => import('./pages/Analytics.jsx'));
const SimLab = lazy(() => import('./pages/SimLab.jsx'));
const Performance = lazy(() => import('./pages/Performance.jsx'));
const UsersAdmin = lazy(() => import('./pages/UsersAdmin.jsx'));
const Hud = lazy(() => import('./pages/Hud.jsx'));
const HistoryExplorer = lazy(() => import('./pages/HistoryExplorer.jsx'));

export { homeFor };

/** Secondary pages keep their content and role rules; only the shell around them changed. */
const PAGES = { '/intelligence': Intelligence, '/vehicles': Vehicles, '/history': HistoryExplorer, '/analytics': Analytics, '/lab': SimLab, '/performance': Performance, '/hud': Hud, '/users': UsersAdmin };

function Guard({ path, children }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (!allowedPath(user.role, path)) return <Navigate to={homeFor(user.role)} replace />;
  return children;
}

function Shell() {
  const { user } = useAuth(); const { pathname } = useLocation();
  const mode = MODES.find((m) => m.to === pathname);
  const secondary = SECONDARY.find((n) => n.to === pathname);
  const meta = mode || secondary || MODES[0];
  const onMap = !!mode;

  // subtle 3D tilt on the stat cards that follows the pointer (CSS vars only; the map is never transformed)
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    const move = (e) => { const c = e.target.closest?.('.stat-card'); if (!c) return; const r = c.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width - 0.5; const y = (e.clientY - r.top) / r.height - 0.5; c.style.setProperty('--ry', `${(x * 10).toFixed(1)}deg`); c.style.setProperty('--rx', `${(-y * 10).toFixed(1)}deg`); };
    const leave = (e) => { const c = e.target.closest?.('.stat-card'); if (c) { c.style.removeProperty('--rx'); c.style.removeProperty('--ry'); } };
    document.addEventListener('pointermove', move); document.addEventListener('pointerout', leave);
    return () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerout', leave); };
  }, []);
  useEffect(() => { document.title = `RoadMind · ${meta.label}`; }, [meta.label]);
  useEffect(() => {
    const key = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ui.get().paletteOpen ? ui.closePalette() : ui.openPalette(); } };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);

  return (
    <div className={`shell ${onMap ? 'on-map' : ''}`}>
      <Sidebar />
      <div className="col-main">
        <Topbar meta={meta} />
        <main className="main" id="main">
          {onMap ? <Guard path={pathname}><MapPage mode={mode.id} /></Guard> : (
            <Suspense fallback={<div className="muted" style={{ padding: 24 }}>Loading…</div>}>
              <Routes>
                {Object.entries(PAGES).map(([to, Page]) => <Route key={to} path={to} element={<Guard path={to}><Page /></Guard>} />)}
                <Route path="*" element={<Navigate to={homeFor(user.role)} replace />} />
              </Routes>
            </Suspense>
          )}
        </main>
      </div>
      <CommandPalette />
      {user.role === 'ADMIN' && <DemoConductor />}
    </div>
  );
}

export default function App() {
  const { user, booting } = useAuth();
  if (booting) return <div className="login"><span className="muted">Loading…</span></div>;
  return (
    <ToastProvider>
      <Routes>
        <Route path="/login" element={user ? <Navigate to={homeFor(user.role)} replace /> : <Login />} />
        <Route path="/*" element={user ? <Shell /> : <Navigate to="/login" replace />} />
      </Routes>
    </ToastProvider>
  );
}
