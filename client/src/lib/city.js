/** Index the compact city payload ({nodes:[[id,lat,lon,signal]], edges:[[id,a,b,cls,name,lenM,limitKmh]]}). */
export function indexCity(c) {
  const nodes = new Map(); const edges = new Map();
  for (const [id, lat, lon, signal] of c.nodes) nodes.set(id, { id, lat, lon, signal: !!signal });
  for (const [id, a, b, cls, name, lenM, limit] of c.edges) {
    const na = nodes.get(a); const nb = nodes.get(b);
    edges.set(id, { id, a, b, cls, name, lenM, limit, path: [[na.lat, na.lon], [nb.lat, nb.lon]] });
  }
  return { ...c, nodeIdx: nodes, edgeIdx: edges };
}
export const routeLatLngs = (city, nodeIds) => (nodeIds || []).map((id) => city.nodeIdx.get(id)).filter(Boolean).map((n) => [n.lat, n.lon]);
export const nodeLatLng = (city, id) => { const n = city.nodeIdx.get(id); return n ? [n.lat, n.lon] : null; };

/** Smooth 0..1 → green→amber→red ramp (colour-blind friendly enough with the width/opacity cues used alongside). */
export function heatColor(x) {
  x = Math.max(0, Math.min(1, x));
  const stops = [[0, [52, 211, 153]], [0.35, [251, 191, 36]], [0.7, [249, 115, 22]], [1, [239, 68, 68]]];
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [x0, c0] = stops[i - 1]; const [x1, c1] = stops[i]; const t = (x - x0) / (x1 - x0);
      return `rgb(${c0.map((v, k) => Math.round(v + (c1[k] - v) * t)).join(',')})`;
    }
  }
  return 'rgb(255,77,109)';
}
