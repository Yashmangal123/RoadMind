import { useMemo } from 'react';
import { Bar, Empty, StatePill } from './ui.jsx';
import { useStore } from '../lib/store.js';
import { useUI } from '../lib/ui.js';
import { selectObject } from '../lib/select.js';
import { pct } from '../lib/format.js';

const ORDER = { ACTIVE: 0, CORROBORATED: 1, ACKNOWLEDGED: 2, UNDER_VERIFICATION: 3, DETECTED: 4 };

/** Investigate mode's left panel: every tracked hazard, strongest first. */
export default function HazardList({ city }) {
  const hazards = useStore((v) => v.hazards); const sel = useUI((s) => s.selection);
  const list = useMemo(() => hazards.filter((h) => !['RESOLVED', 'EXPIRED'].includes(h.state)).sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || b.confidence - a.confidence), [hazards]);
  return (
    <section className="plist" aria-label="Tracked hazards">
      <div className="plist-h"><span className="muted">{list.length} open · click a road on the map to inspect its risk</span></div>
      <div>
        {list.length ? list.map((h) => (
          <button key={h.id} type="button" className="dq-item" style={{ gridTemplateColumns: '1fr auto' }} aria-pressed={sel?.type === 'hazard' && sel.id === h.id} onClick={() => selectObject('hazard', h.id, { city })}>
            <span><b>{city?.hazardTypes?.[h.type]?.label || h.type}</b><span className="small muted"> · {h.edgeName}</span></span><StatePill state={h.state} />
            <span className="row" style={{ gridColumn: '1 / 3', flexWrap: 'nowrap' }}><span style={{ flex: 1 }}><Bar value={h.confidence} color="var(--orange)" /></span><span className="mono small">{pct(h.confidence)}</span><span className="small faint">{h.vehicles} veh.</span></span>
          </button>
        )) : <Empty>No hazards tracked. Road conditions nominal.</Empty>}
      </div>
    </section>
  );
}
