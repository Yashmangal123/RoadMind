'use strict';
/**
 * Deterministic synthetic city ("Rivermark") used as the road network for the
 * simulation, routing engine and risk map.
 *
 *   - 13 x 13 jittered street grid, ~380 m spacing  (~4.5 km across)
 *   - A RIVER splits the city between columns 6 and 7. Only three bridges cross it,
 *     so a hazard on a bridge forces dramatic detours (great for demonstrating
 *     "shortest route != best route").
 *   - Road classes: LOCAL 40 km/h, ARTERIAL 60, RING 70, BRIDGE 50.
 *   - Signalised junctions on arterial crossings (simulated delay only).
 *   - 4x4 geographic zones for Socket.IO zone rooms.
 *
 * The graph is generated from a seed so every run (and every judge) sees the same city.
 * It is an abstract network: we do NOT claim it matches real OSM roads.
 */
const { mulberry32 } = require('../../utils/prng');
const { haversine, bearing, projectOnSegment } = require('../geo');

const CENTER = { lat: 18.5204, lon: 73.8567 };
const N = 13;
const SPACING_M = 380;
const RIVER_AFTER_COL = 6;
const BRIDGE_ROWS = [2, 6, 10];
const KMH = 1000 / 3600;
const LIMITS = { LOCAL: 40 * KMH, ARTERIAL: 60 * KMH, RING: 70 * KMH, BRIDGE: 50 * KMH };
const BRIDGE_NAMES = { 2: 'Southgate Bridge', 6: 'Central Bridge', 10: 'Northgate Bridge' };

/** Emergency depots: where response units are stationed. */
const DEPOTS = [
  { id: 'D-WEST-EMS', name: 'Westgate Medical Station', at: [4, 6], units: ['AMBULANCE'] },
  { id: 'D-EAST-EMS', name: 'Eastside EMS', at: [12, 9], units: ['AMBULANCE', 'AMBULANCE'] },
  { id: 'D-NORTH-EMS', name: 'Northbridge Station', at: [3, 10], units: ['AMBULANCE', 'AMBULANCE'] },
  { id: 'D-FIRE-1', name: 'Fire Station 1 – Southwest', at: [5, 3], units: ['FIRE_ENGINE'] },
  { id: 'D-FIRE-2', name: 'Fire Station 2 – Southeast', at: [9, 3], units: ['FIRE_ENGINE'] },
  { id: 'D-FIRE-3', name: 'Fire Station 3 – North', at: [8, 11], units: ['FIRE_ENGINE', 'AMBULANCE'] },
  { id: 'D-POL-W', name: 'Police Post West', at: [5, 8], units: ['POLICE', 'POLICE'] },
  { id: 'D-POL-E', name: 'Police Post East', at: [10, 10], units: ['POLICE', 'POLICE'] },
  { id: 'D-REC-1', name: 'Road Recovery Depot', at: [2, 2], units: ['RECOVERY'] },
  { id: 'D-REC-2', name: 'Eastern Recovery Yard', at: [12, 5], units: ['RECOVERY'] },
];
const HOSPITALS = [
  { id: 'H-GENERAL', name: 'City General Hospital', at: [6, 9] },
  { id: 'H-EAST', name: 'Eastside Medical Centre', at: [10, 5] },
];

const nodeId = (i, j) => `N-${i}-${j}`;

function build(seed = 20260614) {
  const rnd = mulberry32(seed);
  const dLat = SPACING_M / 111320;
  const dLon = SPACING_M / (111320 * Math.cos((CENTER.lat * Math.PI) / 180));
  const nodes = []; const nodeById = new Map();
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const jitLat = (rnd() - 0.5) * 2 * (55 / 111320);
      const jitLon = (rnd() - 0.5) * 2 * (55 / (111320 * Math.cos((CENTER.lat * Math.PI) / 180)));
      const n = { id: nodeId(i, j), i, j, lat: CENTER.lat + (j - 6) * dLat + jitLat, lon: CENTER.lon + (i - 6) * dLon + jitLon, signal: false, deg: 0 };
      nodes.push(n); nodeById.set(n.id, n);
    }
  }
  // ---- candidate edges ----
  const edges = [];
  const addEdge = (a, b, horizontal, row, col) => {
    const A = nodeById.get(a); const B = nodeById.get(b);
    const isBridge = horizontal && A.i === RIVER_AFTER_COL && B.i === RIVER_AFTER_COL + 1;
    if (isBridge && !BRIDGE_ROWS.includes(row)) return; // river: no crossing here
    const ringA = Math.max(Math.abs(A.i - 6), Math.abs(A.j - 6)); const ringB = Math.max(Math.abs(B.i - 6), Math.abs(B.j - 6));
    let cls = 'LOCAL'; let name;
    if (isBridge) { cls = 'BRIDGE'; name = BRIDGE_NAMES[row]; }
    else if (ringA === 4 && ringB === 4) { cls = 'RING'; name = 'Ring Road'; }
    else if ((horizontal && row % 4 === 0) || (!horizontal && col % 4 === 0)) { cls = 'ARTERIAL'; name = horizontal ? `Arterial ${String.fromCharCode(65 + row / 4)}` : `Avenue ${col / 4 + 1}`; }
    else name = horizontal ? `${row + 1}th Street` : `${String.fromCharCode(65 + col)} Lane`;
    const lenM = haversine(A.lat, A.lon, B.lat, B.lon);
    edges.push({ id: '', a, b, cls, name, bridge: isBridge, lenM, limit: LIMITS[cls], horizontal });
  };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    if (i + 1 < N) addEdge(nodeId(i, j), nodeId(i + 1, j), true, j, i);
    if (j + 1 < N) addEdge(nodeId(i, j), nodeId(i, j + 1), false, j, i);
  }
  // ---- randomly drop ~7% of LOCAL edges while preserving connectivity ----
  const connectedWithout = (skip) => {
    const adj = new Map(nodes.map((n) => [n.id, []]));
    edges.forEach((e, k) => { if (k !== skip && !e.dropped) { adj.get(e.a).push(e.b); adj.get(e.b).push(e.a); } });
    const seen = new Set([nodes[0].id]); const st = [nodes[0].id];
    while (st.length) { const x = st.pop(); for (const y of adj.get(x)) if (!seen.has(y)) { seen.add(y); st.push(y); } }
    return seen.size === nodes.length;
  };
  const localIdx = edges.map((e, k) => (e.cls === 'LOCAL' ? k : -1)).filter((k) => k >= 0);
  const dropTarget = Math.floor(localIdx.length * 0.07);
  let dropped = 0;
  for (let tries = 0; tries < localIdx.length && dropped < dropTarget; tries++) {
    const k = localIdx[Math.floor(rnd() * localIdx.length)];
    if (edges[k].dropped) continue;
    if (connectedWithout(k)) { edges[k].dropped = true; dropped++; }
  }
  const finalEdges = edges.filter((e) => !e.dropped);
  finalEdges.forEach((e, k) => { e.id = `E${k}`; delete e.dropped; });

  const edgeById = new Map(finalEdges.map((e) => [e.id, e]));
  const adjacency = new Map(nodes.map((n) => [n.id, []]));
  for (const e of finalEdges) {
    adjacency.get(e.a).push({ to: e.b, edgeId: e.id });
    adjacency.get(e.b).push({ to: e.a, edgeId: e.id });
    nodeById.get(e.a).deg++; nodeById.get(e.b).deg++;
  }
  // Signalised junctions: arterial/ring/bridge crossing with >=3 approaches
  const arterialNodes = new Set();
  finalEdges.forEach((e) => { if (e.cls !== 'LOCAL') { arterialNodes.add(e.a); arterialNodes.add(e.b); } });
  nodes.forEach((n) => { n.signal = arterialNodes.has(n.id) && n.deg >= 3 && (n.i + n.j) % 2 === 0; });
  const edgeBetween = new Map();
  for (const e of finalEdges) { edgeBetween.set(`${e.a}>${e.b}`, e); edgeBetween.set(`${e.b}>${e.a}`, e); }

  const lats = nodes.map((n) => n.lat); const lons = nodes.map((n) => n.lon);
  const bounds = { minLat: Math.min(...lats) - 0.0015, maxLat: Math.max(...lats) + 0.0015, minLon: Math.min(...lons) - 0.0015, maxLon: Math.max(...lons) + 0.0015 };
  const ZN = 4;

  const city = {
    seed, name: 'Rivermark', center: CENTER, bounds, zoneGrid: ZN,
    nodes, nodeById, edges: finalEdges, edgeById, adjacency, edgeBetween,
    depots: DEPOTS.map((d) => ({ ...d, node: nodeId(d.at[0], d.at[1]) })),
    hospitals: HOSPITALS.map((h) => ({ ...h, node: nodeId(h.at[0], h.at[1]) })),
    bridges: finalEdges.filter((e) => e.bridge),
    node: (id) => nodeById.get(id),
    nodeAt: (i, j) => nodeById.get(nodeId(i, j)),
    edge: (id) => edgeById.get(id),
    edgeOf: (a, b) => edgeBetween.get(`${a}>${b}`),

    /** Zone id like "Z-2-1" (col,row) for a coordinate, clamped to the grid. */
    zoneOf(lat, lon) {
      const cx = Math.min(ZN - 1, Math.max(0, Math.floor(((lon - bounds.minLon) / (bounds.maxLon - bounds.minLon)) * ZN)));
      const cy = Math.min(ZN - 1, Math.max(0, Math.floor(((lat - bounds.minLat) / (bounds.maxLat - bounds.minLat)) * ZN)));
      return `Z-${cx}-${cy}`;
    },
    zoneIds() { const out = []; for (let y = 0; y < ZN; y++) for (let x = 0; x < ZN; x++) out.push(`Z-${x}-${y}`); return out; },
    zoneBounds(zid) {
      const m = /^Z-(\d)-(\d)$/.exec(zid); if (!m) return null; const x = +m[1]; const y = +m[2];
      const w = (bounds.maxLon - bounds.minLon) / ZN; const h = (bounds.maxLat - bounds.minLat) / ZN;
      return { minLon: bounds.minLon + x * w, maxLon: bounds.minLon + (x + 1) * w, minLat: bounds.minLat + y * h, maxLat: bounds.minLat + (y + 1) * h };
    },
    isZone: (z) => /^Z-[0-3]-[0-3]$/.test(z),

    /** Interpolated position on an edge from node a (or b if `reverse`) at `s` metres. */
    pointOnEdge(edge, fromNode, s) {
      const A = nodeById.get(fromNode); const B = nodeById.get(fromNode === edge.a ? edge.b : edge.a);
      const t = Math.max(0, Math.min(1, s / edge.lenM));
      return { lat: A.lat + (B.lat - A.lat) * t, lon: A.lon + (B.lon - A.lon) * t, heading: bearing(A.lat, A.lon, B.lat, B.lon) };
    },
    /** Snap an arbitrary coordinate to the nearest road edge. Returns {edge, t, lat, lon, dist, nearNode}. */
    snap(lat, lon) {
      let best = null;
      for (const e of finalEdges) {
        const A = nodeById.get(e.a); const B = nodeById.get(e.b);
        const p = projectOnSegment(lat, lon, A.lat, A.lon, B.lat, B.lon);
        if (!best || p.dist < best.dist) best = { edge: e, t: p.t, lat: p.lat, lon: p.lon, dist: p.dist };
      }
      best.nearNode = best.t < 0.5 ? best.edge.a : best.edge.b;
      return best;
    },
    nearestNode(lat, lon) {
      let best = null; let bd = Infinity;
      for (const n of nodes) { const d = haversine(lat, lon, n.lat, n.lon); if (d < bd) { bd = d; best = n; } }
      return best;
    },
    /** Lightweight serialisable form sent to the browser (compact arrays). */
    toClient() {
      return {
        name: 'Rivermark', center: CENTER, bounds, zoneGrid: ZN,
        nodes: nodes.map((n) => [n.id, +n.lat.toFixed(6), +n.lon.toFixed(6), n.signal ? 1 : 0]),
        edges: finalEdges.map((e) => [e.id, e.a, e.b, e.cls, e.name, Math.round(e.lenM), Math.round(e.limit / KMH)]),
        depots: this.depots.map((d) => ({ id: d.id, name: d.name, node: d.node })),
        hospitals: this.hospitals.map((h) => ({ id: h.id, name: h.name, node: h.node })),
        bridges: this.bridges.map((b) => b.id),
      };
    },
  };
  return city;
}

module.exports = { build, KMH, CENTER, nodeId, BRIDGE_ROWS, DEPOTS };
