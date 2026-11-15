import { useState } from 'react';
import { Box, Filter, Layers, Map as MapIcon } from 'lucide-react';
import { KindIcon, KIND_LABEL } from './icons.jsx';
import { ui, useUI } from '../lib/ui.js';

const KINDS = ['PERSONAL', 'COMMERCIAL', 'DELIVERY', 'BUS', 'AMBULANCE', 'FIRE_ENGINE', 'POLICE', 'RECOVERY'];
const LAYERS = [['vehicles', 'Vehicles'], ['hazards', 'Verified hazards'], ['emergencies', 'Emergencies'], ['routes', 'Dispatch routes'], ['places', 'Depots · hospitals · signals'], ['tiles', 'Real map tiles (OSM)']];

/** Layers and vehicle filters — the controls the old toolbar had, now tucked away until needed. */
export default function MapTools() {
  const [open, setOpen] = useState(null);
  const view3d = useUI((s) => s.view3d); const layers = useUI((s) => s.layers); const roadMode = useUI((s) => s.roadMode); const filter = useUI((s) => s.filter);
  const toggleKind = (k) => { const n = new Set(filter.kinds); n.has(k) ? n.delete(k) : n.add(k); ui.setFilter({ kinds: n }); };
  const nFilters = filter.kinds.size + (filter.status !== 'ALL' ? 1 : 0) + (filter.search ? 1 : 0);
  return (
    <div className="maptools">
      <div className="toolrow">
        <button type="button" className={`tbtn ${open === 'layers' ? 'on' : ''}`} aria-expanded={open === 'layers'} aria-controls="tool-layers" onClick={() => setOpen(open === 'layers' ? null : 'layers')}><Layers size={15} aria-hidden="true" />Layers</button>
        <button type="button" className={`tbtn ${open === 'filter' || nFilters ? 'on' : ''}`} aria-expanded={open === 'filter'} aria-controls="tool-filter" onClick={() => setOpen(open === 'filter' ? null : 'filter')}><Filter size={15} aria-hidden="true" />Filter{nFilters ? ` · ${nFilters}` : ''}</button>
        <button type="button" className={`tbtn ${view3d ? 'on' : ''}`} aria-pressed={view3d} onClick={() => ui.set({ view3d: !view3d })} title="Tilt the map into a 3D view"><Box size={14} aria-hidden="true" />3D</button>
      </div>
      {open === 'layers' && (
        <div id="tool-layers" className="glass toolpanel" role="group" aria-label="Map layers">
          {LAYERS.map(([k, l]) => <label key={k} className="chk"><input type="checkbox" checked={!!layers[k]} onChange={(e) => ui.setLayers({ [k]: e.target.checked })} />{l}</label>)}
          <div className="row" style={{ marginTop: 4 }}><MapIcon size={14} aria-hidden="true" /><b>Road colour</b></div>
          <select className="input" value={roadMode} onChange={(e) => ui.set({ roadMode: e.target.value })} aria-label="Road colouring">
            <option value="risk">Risk (anomaly + hazards)</option><option value="congestion">Congestion</option><option value="plain">Plain</option>
          </select>
          <div className="legend" aria-hidden="true"><span>low</span><i /><span>high</span></div>
          <div className="small faint">Blue = emerging risk · red = corroborated hazard. Risk is a heuristic priority score — <b>not</b> an accident probability.</div>
        </div>
      )}
      {open === 'filter' && (
        <div id="tool-filter" className="glass toolpanel" role="group" aria-label="Vehicle filters">
          <input className="input" placeholder="Vehicle ID…" value={filter.search} onChange={(e) => ui.setFilter({ search: e.target.value })} aria-label="Search vehicle ID" />
          <div className="row" style={{ gap: 4 }}>{KINDS.map((k) => <button key={k} type="button" className={`btn kindbtn ${filter.kinds.has(k) ? 'on' : ''}`} aria-pressed={filter.kinds.has(k)} aria-label={KIND_LABEL[k]} title={KIND_LABEL[k]} onClick={() => toggleKind(k)}><KindIcon kind={k} size={16} /></button>)}</div>
          <select className="input" value={filter.status} onChange={(e) => ui.setFilter({ status: e.target.value })} aria-label="Status filter">
            {['ALL', 'MOVING', 'IDLE', 'AVAILABLE', 'DISPATCHED', 'EN_ROUTE', 'ON_SCENE', 'RETURNING', 'FAULT'].map((s) => <option key={s}>{s}</option>)}
          </select>
          {nFilters > 0 && <button type="button" className="btn sm" onClick={() => ui.setFilter({ kinds: new Set(), status: 'ALL', search: '' })}>Clear filters</button>}
        </div>
      )}
    </div>
  );
}
