/** Timeline categorisation. Everything here derives from the existing event kinds; nothing is invented. */
export const FILTERS = [['all', 'All'], ['hazards', 'Hazards'], ['v2v', 'V2V warnings'], ['dispatch', 'Dispatch'], ['system', 'System']];

export function categoryOf(kind = '') {
  if (kind.startsWith('HAZARD')) return 'hazards';
  if (kind === 'WARNING' || kind === 'V2V') return 'v2v';
  if (kind.startsWith('EMERGENCY') || ['DISPATCHED', 'RESOLVED', 'REROUTE', 'ASSIGNMENT'].includes(kind)) return 'dispatch';
  return 'system';
}

/** Merge live timeline items with V2V warnings into one newest-first stream. */
export function mergeStream(timeline, warnings) {
  const w = (warnings || []).slice(0, 80).map((x, i) => ({
    id: `w:${x.at}:${x.vehicleId}:${i}`, at: x.at, kind: 'V2V', severity: 'info', vehicleId: x.vehicleId, hazardId: x.hazardId,
    text: `${x.vehicleId} warned · ${x.label || x.kind || 'hazard ahead'}${x.distanceM != null ? ` · ${x.distanceM} m` : ''}`,
  }));
  // the server's plain-text WARNING timeline rows duplicate the structured V2V warnings, so only the structured ones are shown
  return [...(timeline || []).filter((t) => t.kind !== 'WARNING'), ...w].sort((a, b) => b.at - a.at);
}

/** Which map object does a stream item point at? */
export function targetOf(ev) {
  if (ev.hazardId) return { type: 'hazard', id: ev.hazardId };
  if (ev.emergencyId) return { type: 'emergency', id: ev.emergencyId };
  if (ev.vehicleId) return { type: 'vehicle', id: ev.vehicleId };
  return null;
}
export const stripGlyph = (t = '') => t.replace(/^[^\p{L}\p{N}]+/u, '');
