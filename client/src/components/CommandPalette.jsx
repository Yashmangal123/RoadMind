import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CornerDownLeft, Crosshair, LocateFixed, Pause, Play, Search, Siren, Square, Truck, TriangleAlert, Clapperboard } from 'lucide-react';
import { useAuth, CAN } from '../lib/auth.jsx';
import { get, post } from '../lib/api.js';
import { getView, vehicles } from '../lib/store.js';
import { ui, useUI } from '../lib/ui.js';
import { MODES, SECONDARY } from '../lib/nav.js';
import { selectObject } from '../lib/select.js';
import { useToast } from './ui.jsx';

const CANVAS_PATHS = new Set(MODES.map((m) => m.to));
const DONE = ['RESOLVED', 'CANCELLED'];
const match = (q, text) => { const t = text.toLowerCase(); return q.split(/\s+/).filter(Boolean).every((w) => t.includes(w)); };

/** Ctrl/⌘+K command palette: pages, vehicles, hazards, incidents and (admin-only) simulation tools. Role-aware. */
export default function CommandPalette() {
  const open = useUI((s) => s.paletteOpen);
  return open ? <Palette /> : null;
}

function Palette() {
  const { user, city } = useAuth(); const nav = useNavigate(); const loc = useLocation(); const toast = useToast();
  const [q, setQ] = useState(''); const [idx, setIdx] = useState(0); const [scen, setScen] = useState([]);
  const input = useRef(null); const box = useRef(null); const list = useRef(null);
  const admin = CAN.admin(user.role);
  useEffect(() => { const opener = document.activeElement; input.current?.focus(); return () => { if (opener && document.contains(opener)) opener.focus?.({ preventScroll: true }); }; }, []);
  useEffect(() => { if (admin) get('/simulation/scenarios').then((r) => setScen(r.scenarios || [])).catch(() => {}); }, [admin]);

  const toCanvas = () => { if (!CANVAS_PATHS.has(loc.pathname)) nav('/'); };
  const view = getView();
  const items = useMemo(() => {
    const out = []; const query = q.trim().toLowerCase(); const add = (it) => out.push(it);
    for (const n of [...MODES, ...SECONDARY]) if (n.roles.includes(user.role) && (!query || match(query, `${n.label} ${n.blurb}`))) add({ id: `p:${n.to}`, group: 'Go to', label: n.label, hint: n.blurb, icon: n.icon, run: () => nav(n.to) });
    if (user.role !== 'RESPONDER') {
      const vs = [...vehicles.values()].filter((v) => v.lat != null && query && match(query, `${v.id} ${v.kind} ${v.status}`)).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 6);
      vs.forEach((v, i) => {
        add({ id: `v:${v.id}`, group: 'Vehicles', label: `Focus ${v.id}`, hint: `${v.kind?.replace('_', ' ').toLowerCase()} · ${v.status?.toLowerCase()} · ${Math.round(v.speed || 0)} km/h`, icon: Crosshair, run: () => { toCanvas(); selectObject('vehicle', v.id, { city }); } });
        if (i === 0) {
          add({ id: `vf:${v.id}`, group: 'Vehicles', label: `Follow ${v.id}`, hint: 'Keep the map centred on this vehicle', icon: LocateFixed, run: () => { toCanvas(); selectObject('vehicle', v.id, { city }); ui.follow(v.id); } });
          add({ id: `vt:${v.id}`, group: 'Vehicles', label: `Open ${v.id} digital twin`, hint: 'Telemetry, sensors and history', icon: Truck, run: () => nav(`/vehicles?id=${encodeURIComponent(v.id)}`) });
        }
      });
      view.hazards.filter((h) => !['RESOLVED', 'EXPIRED'].includes(h.state)).forEach((h) => {
        const label = `${city?.hazardTypes?.[h.type]?.label || h.type} · ${h.edgeName || ''}`;
        if (!query || match(query, `hazard ${label} ${h.state}`)) add({ id: `h:${h.id}`, group: 'Active hazards', label, hint: `${h.state.replace('_', ' ').toLowerCase()} · ${Math.round(h.confidence * 100)}% confidence`, icon: TriangleAlert, run: () => { toCanvas(); selectObject('hazard', h.id, { city }); } });
      });
      view.emergencies.filter((e) => !DONE.includes(e.status)).forEach((e) => {
        const label = `${e.priority} ${e.category.replace('_', ' ')} · ${e.edgeName}`;
        if (!query || match(query, `incident emergency ${label} ${e.status}`)) add({ id: `e:${e.id}`, group: 'Active incidents', label, hint: e.status.replace('_', ' ').toLowerCase(), icon: Siren, run: () => { toCanvas(); selectObject('emergency', e.id, { city }); } });
      });
    }
    if (admin) {
      const sim = view.sim; const tools = [
        { id: 's:toggle', label: String(sim?.state).toLowerCase() === 'running' ? 'Pause simulation' : 'Resume simulation', hint: 'Simulation control', icon: String(sim?.state).toLowerCase() === 'running' ? Pause : Play, run: () => post(String(sim?.state).toLowerCase() === 'running' ? '/simulation/pause' : '/simulation/resume').then(() => toast('Simulation updated', 'ok')).catch((e) => toast(e.message, 'error')) },
        ...scen.map((n) => (typeof n === 'string' ? n : n.name)).map((n) => ({ id: `s:${n}`, label: `Run scenario: ${n.replace(/-/g, ' ')}`, hint: 'Triggers a scripted scenario in the simulator', icon: Clapperboard, run: () => post(`/simulation/scenarios/${n}/trigger`, { force: true }).then(() => toast('Scenario started', 'ok')).catch((e) => toast(e.message, 'error')) })),
        { id: 's:cancel', label: 'Cancel running scenario', hint: 'Simulation control', icon: Square, run: () => post('/simulation/scenarios/cancel').then(() => toast('Scenario cancelled', 'ok')).catch((e) => toast(e.message, 'error')) },
      ];
      tools.forEach((t) => { if (!query || match(query, `${t.label} ${t.hint} simulation`)) add({ ...t, group: 'Simulation' }); });
    }
    return out.slice(0, 40);
  }, [q, user.role, admin, scen, city, loc.pathname, view.hazards, view.emergencies, view.sim]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setIdx(0), [q]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [idx]);

  const close = () => ui.closePalette();
  const exec = (it) => { close(); setTimeout(() => it.run(), 0); };
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[idx]) exec(items[idx]); }
    else if (e.key === 'Tab') { e.preventDefault(); input.current?.focus(); } // focus trap: the input is the only tab stop
  };
  let last = null;
  return (
    <div className="pal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div ref={box} className="pal" role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={key}>
        <div className="pal-in"><Search size={18} color="var(--faint)" aria-hidden="true" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Jump to a page, vehicle ID, hazard or incident…" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-activedescendant={items[idx] ? `pal-${items[idx].id}` : undefined} aria-autocomplete="list" aria-label="Search commands" autoComplete="off" spellCheck={false} />
        </div>
        <div id="pal-list" ref={list} className="pal-list" role="listbox" aria-label="Results">
          {items.length === 0 && <div className="empty">Nothing matches “{q}”.</div>}
          {items.map((it, i) => {
            const head = it.group !== last; last = it.group;
            return (
              <div key={it.id} style={{ display: 'contents' }}>
                {head && <div className="pal-g" role="presentation">{it.group}</div>}
                <div id={`pal-${it.id}`} role="option" aria-selected={i === idx} className="pal-it" onMouseMove={() => setIdx(i)} onClick={() => exec(it)}>
                  <it.icon size={17} aria-hidden="true" /><span><b style={{ fontWeight: 600 }}>{it.label}</b><small>{it.hint}</small></span>{i === idx && <CornerDownLeft size={14} color="var(--faint)" aria-hidden="true" />}
                </div>
              </div>
            );
          })}
        </div>
        <div className="pal-foot"><span>↑↓ navigate</span><span>↵ select</span><span>esc close</span>{!admin && <span className="spacer" />}</div>
      </div>
    </div>
  );
}
