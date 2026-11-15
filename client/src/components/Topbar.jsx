import { Search } from 'lucide-react';
import { useStore } from '../lib/store.js';
import { ui } from '../lib/ui.js';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

/** Page title on the left; search and a calm status on the right. */
export default function Topbar({ meta }) {
  const connected = useStore((v) => v.connected); const rtt = useStore((v) => v.rtt); const sim = useStore((v) => v.sim);
  return (
    <header className="topbar">
      <div className="ttl"><h1>{meta.label}</h1><span>{meta.blurb}</span></div>
      <span className="spacer" />
      <span className="tag-sim" title="Every vehicle, road and incident is simulated. No real dispatch or traffic-signal control.">Simulation</span>
      <span className="status" role="status"><span className={`dot ${connected ? 'live' : 'bad'}`} />{connected ? `Live${rtt != null ? ` · ${Math.round(rtt)} ms` : ''}` : 'Reconnecting…'}{sim ? <span className="faint"> · {sim.state} ×{sim.speed}</span> : null}</span>
      <button type="button" className="kbtn" onClick={() => ui.openPalette()} aria-label="Open search" aria-haspopup="dialog"><Search size={15} aria-hidden="true" /><span className="lbl">Search</span><kbd>{isMac ? '⌘' : 'Ctrl'} K</kbd></button>
    </header>
  );
}
