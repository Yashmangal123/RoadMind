'use strict';
const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** Great-circle distance in metres. */
function haversine(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1); const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
/** Initial bearing 0..360 degrees (0 = north). */
function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
/** Smallest absolute angle between two headings (0..180). */
function angleDiff(a, b) { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; }
function lerp(a, b, t) { return a + (b - a) * t; }
/** Fast local-plane projection of point p onto segment ab (fine for city scale). */
function projectOnSegment(plat, plon, alat, alon, blat, blon) {
  const k = Math.cos(rad(alat));
  const ax = alon * k, ay = alat, bx = blon * k, by = blat, px = plon * k, py = plat;
  const dx = bx - ax, dy = by - ay; const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const lat = alat + (blat - alat) * t; const lon = alon + (blon - alon) * t;
  return { t, lat, lon, dist: haversine(plat, plon, lat, lon) };
}
const round = (v, p = 5) => { const m = 10 ** p; return Math.round(v * m) / m; };
module.exports = { haversine, bearing, angleDiff, lerp, projectOnSegment, rad, deg, round };
