'use strict';
/**
 * Emergency triage rules (configurable in config.dispatch).
 *
 *   score = categoryBase + severity(1..5) + casualtyBonus(if casualties>0) + 1(if casualties>=3)
 *   P1 ≥ 8   P2 ≥ 6   P3 ≥ 4   else P4
 *
 * Also defines which unit types can serve which category and how suitable they are (0..1).
 */
const CATEGORIES = ['ROAD_ACCIDENT', 'MEDICAL', 'FIRE', 'BREAKDOWN', 'OBSTRUCTION', 'OTHER'];

function classifyPriority({ category, severity, casualties = 0 }, cfg) {
  const base = cfg.categoryBase[category] ?? cfg.categoryBase.OTHER;
  let score = base + severity; const reason = [`category ${category} base ${base}`, `severity ${severity}`];
  if (casualties > 0) { score += cfg.casualtyBonus; reason.push(`casualties reported (+${cfg.casualtyBonus})`); }
  if (casualties >= 3) { score += 1; reason.push('mass casualty (+1)'); }
  const t = cfg.priorityThresholds;
  const priority = score >= t.P1 ? 'P1' : score >= t.P2 ? 'P2' : score >= t.P3 ? 'P3' : 'P4';
  reason.push(`score ${score} → ${priority} (P1≥${t.P1}, P2≥${t.P2}, P3≥${t.P3})`);
  return { priority, score, reason };
}

/** Unit-type suitability per emergency category (primary role = 1.0). */
const SUITABILITY = {
  ROAD_ACCIDENT: { AMBULANCE: 1, FIRE_ENGINE: 0.6, POLICE: 0.4, RECOVERY: 0.2 },
  MEDICAL: { AMBULANCE: 1, FIRE_ENGINE: 0.45, POLICE: 0.3 },
  FIRE: { FIRE_ENGINE: 1 },
  BREAKDOWN: { RECOVERY: 1, POLICE: 0.4 },
  OBSTRUCTION: { POLICE: 1, RECOVERY: 0.8, FIRE_ENGINE: 0.3 },
  OTHER: { POLICE: 1, AMBULANCE: 0.3 },
};
/** Additional units recommended for severe incidents. */
function secondaryRequirements({ category, severity, casualties = 0 }) {
  const out = [];
  if (category === 'ROAD_ACCIDENT') { if (severity >= 4) out.push('FIRE_ENGINE'); if (severity >= 3) out.push('POLICE'); }
  if (category === 'FIRE' && casualties > 0) out.push('AMBULANCE');
  if (category === 'OBSTRUCTION' && severity >= 3) out.push('RECOVERY');
  return out;
}
const PRIMARY_KIND = { ROAD_ACCIDENT: 'AMBULANCE', MEDICAL: 'AMBULANCE', FIRE: 'FIRE_ENGINE', BREAKDOWN: 'RECOVERY', OBSTRUCTION: 'POLICE', OTHER: 'POLICE' };
const CATEGORY_LABEL = { ROAD_ACCIDENT: 'Road accident', MEDICAL: 'Medical emergency', FIRE: 'Fire incident', BREAKDOWN: 'Vehicle breakdown', OBSTRUCTION: 'Road obstruction', OTHER: 'Other emergency' };
module.exports = { classifyPriority, SUITABILITY, secondaryRequirements, PRIMARY_KIND, CATEGORIES, CATEGORY_LABEL };
