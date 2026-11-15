import { fmtDur } from './format.js';

/**
 * Builds the map comparison overlay for the dispatch workspace from the /dispatch/candidates payload:
 * a ring on each candidate unit and its priced route. Only fields returned by the backend are used.
 */
export function buildOverlay(cand, pick, onPick) {
  if (!cand?.candidates?.length) return null;
  const routes = []; const rings = [];
  for (const c of cand.candidates) {
    const rec = c.vehicleId === cand.recommendedId; const near = c.vehicleId === cand.nearestId; const sel = c.vehicleId === pick;
    const risk = c.riskPenaltyS > 0 ? `+${Math.round(c.riskPenaltyS)} s hazard penalty` : 'no hazard penalty';
    const tip = `<b>${c.vehicleId}</b>${rec ? ' · recommended' : ''}${near ? ' · nearest' : ''}<br/>ETA ${fmtDur(c.etaS)} · ${risk}<br/>score ${c.score} · readiness ${Math.round((c.components?.ready ?? 0) * 100)}%`;
    if (c.lat != null) rings.push({ id: c.vehicleId, vehicleId: c.vehicleId, lat: c.lat, lon: c.lon, radius: sel ? 15 : 11, weight: sel ? 4 : 2, color: rec ? '#7C3AED' : near ? '#0EA5E9' : '#6B6880', dash: near && !rec ? '4 3' : null, tip });
    if (c.route?.nodes?.length > 1) routes.push({ id: `r:${c.vehicleId}`, vehicleId: c.vehicleId, nodes: c.route.nodes, color: sel ? '#1F1D2E' : rec ? '#7C3AED' : near ? '#0EA5E9' : '#6B6880', weight: sel ? 6 : rec ? 4 : 2, opacity: sel ? 0.95 : rec ? 0.85 : 0.35, dash: near && !rec ? '8 6' : null, front: sel, tip });
  }
  const pc = cand.candidates.find((c) => c.vehicleId === pick);
  const sh = pc?.alternatives?.find((a) => a.profiles?.includes('shortest') && !a.chosen);
  if (sh?.nodes?.length > 1) routes.push({ id: 'r:shortest', vehicleId: pick, nodes: sh.nodes, color: '#EF4444', weight: 3, opacity: 0.85, dash: '2 7', tip: `Shortest route for ${pick}<br/>${sh.hazards || 0} hazard(s) crossed · ETA ${fmtDur(sh.etaS)}` });
  return { routes, rings, onPick };
}
