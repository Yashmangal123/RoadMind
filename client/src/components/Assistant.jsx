import { useRef, useState } from 'react';
import { Sparkles, SendHorizontal } from 'lucide-react';
import { useStore } from '../lib/store.js';
import { selectObject } from '../lib/select.js';
import { useAuth } from '../lib/auth.jsx';
import { riskScore } from '../lib/format.js';

const OPEN_H = (h) => !['RESOLVED', 'EXPIRED'].includes(h.state);
const OPEN_E = (e) => !['RESOLVED', 'CANCELLED'].includes(e.status);
const SUGGEST = ['City summary', 'Top hazards', 'Active incidents', 'Which units are free?', 'Pipeline health'];

/**
 * "Ask RoadMind": an in-app assistant that answers from the LIVE data already on screen.
 * It is a keyword intent matcher over the store — not a language model — so it never invents facts,
 * and each answer links to the objects it mentions.
 */
export default function Assistant() {
  const { city } = useAuth();
  const hazards = useStore((v) => v.hazards); const ems = useStore((v) => v.emergencies); const o = useStore((v) => v.overview); const m = useStore((v) => v.metrics);
  const [log, setLog] = useState([{ who: 'bot', text: 'Hi — I answer from the live city data. Pick a question or type one.', links: [] }]); const [q, setQ] = useState(''); const end = useRef(null);
  const label = (h) => city?.hazardTypes?.[h.type]?.label || h.type;

  const answer = (raw) => {
    const t = raw.toLowerCase();
    const oh = hazards.filter(OPEN_H); const oe = ems.filter(OPEN_E);
    if (/hazard|road|risk|danger/.test(t)) {
      const top = [...oh].sort((a, b) => (b.confidence || 0) - (a.confidence || 0)).slice(0, 4);
      if (!top.length) return { text: 'No open hazards right now.', links: [] };
      return { text: `${oh.length} open hazard(s). Highest confidence first (confidence is evidence strength, not accident probability):`, links: top.map((h) => ({ l: `${label(h)} · ${h.edgeName} · ${Math.round((h.confidence || 0) * 100)}% · ${h.state}`, type: 'hazard', id: h.id })) };
    }
    if (/incident|emergenc|ambulance|dispatch|case/.test(t)) {
      if (!oe.length) return { text: 'No active incidents.', links: [] };
      return { text: `${oe.length} active incident(s):`, links: oe.slice(0, 5).map((e) => ({ l: `${e.category.replace('_', ' ')} · ${e.edgeName || e.edgeId} · ${e.status}`, type: 'emergency', id: e.id })) };
    }
    if (/unit|free|available|crew/.test(t)) return { text: o ? `${o.availableUnits ?? '—'} response unit(s) currently available. Open an incident in RescueGrid to compare them by ETA, risk and route.` : 'Unit data is not loaded yet.', links: [] };
    if (/pipeline|latency|queue|health|throughput/.test(t)) return { text: o ? `Pipeline ${o.pressure}: ${Math.round(o.eventsPerSec)} events/s, queue ${o.queue}${m?.latencyMs?.processing?.p95 != null ? `, p95 processing ${m.latencyMs.processing.p95.toFixed(0)} ms` : ''}.` : 'Metrics are not loaded yet.', links: [] };
    if (/summary|overview|status|city|how/.test(t) || !t.trim()) return { text: o ? `${o.vehicles} vehicles online (${o.moving} moving, avg ${o.avgSpeedKmh} km/h). ${oh.length} open hazard(s), ${oe.length} active incident(s). Mean road risk ${riskScore(o.riskIndex)}/100 — a heuristic priority score.` : 'Data is not loaded yet.', links: [] };
    return { text: "I can answer about the city summary, hazards, incidents, free units and pipeline health. Try one of the suggestions.", links: [] };
  };
  const ask = (text) => { if (!text.trim()) return; const a = answer(text); setLog((l) => [...l, { who: 'me', text }, { who: 'bot', ...a }]); setQ(''); setTimeout(() => end.current?.scrollIntoView?.({ block: 'end' }), 30); };

  return (
    <div className="asst">
      <div className="asst-log" role="log" aria-live="polite" aria-label="Assistant conversation">
        {log.map((m2, i) => (
          <div key={i} className={`bub ${m2.who}`}>
            {m2.who === 'bot' && <span className="bot-ico" aria-hidden="true"><Sparkles size={13} /></span>}
            <div><div>{m2.text}</div>{m2.links?.map((k) => <button key={k.id} type="button" className="lnk" onClick={() => selectObject(k.type, k.id, { city })}>{k.l}</button>)}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="asst-sug">{SUGGEST.map((s) => <button key={s} type="button" className="btn sm" onClick={() => ask(s)}>{s}</button>)}</div>
      <form className="asst-in" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask about hazards, incidents, units…" aria-label="Ask RoadMind" />
        <button type="submit" className="ibtn" aria-label="Send"><SendHorizontal size={16} aria-hidden="true" /></button>
      </form>
      <p className="small faint" style={{ margin: '0 16px 12px' }}>Answers come from live data on this screen; this is not a language model.</p>
    </div>
  );
}
