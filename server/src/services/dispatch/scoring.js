'use strict';
/**
 * Response-unit selection score (pure, unit-tested). Higher is better, 0..100.
 *
 *   score = 100 · ( wE·ETAscore + wS·Suitability + wR·RouteSafety + wA·Readiness )
 *
 *   ETAscore     = exp(−ETA / τ(priority))         faster is better; τ shrinks for critical incidents
 *   Suitability  = unit-type suitability for the category × equipment factor (ALS vs BLS …)
 *   RouteSafety  = 1 − min(1, hazardRiskPenalty / riskCap)      penalises routes through corroborated hazards
 *   Readiness    = 0.6·statusFactor + 0.4·min(1, fuel/60)       AVAILABLE=1, RETURNING=0.75
 *
 * Weights depend on priority (P1 leans heavily on ETA). This is deliberately NOT "nearest vehicle".
 */
function scoreUnit({ etaS, suitability, riskPenaltyS, status, fuel }, priority, cfg) {
  const w = cfg.weights[priority]; const tau = cfg.etaTauS[priority];
  const eta = Math.exp(-etaS / tau);
  const risk = 1 - Math.min(1, riskPenaltyS / cfg.riskCapS);
  const ready = 0.6 * (status === 'RETURNING' ? 0.75 : 1) + 0.4 * Math.min(1, fuel / 60);
  const suit = suitability;
  const total = 100 * (w.eta * eta + w.suit * suit + w.risk * risk + w.ready * ready);
  return { total: +total.toFixed(1), components: { eta: +eta.toFixed(3), suit: +suit.toFixed(3), risk: +risk.toFixed(3), ready: +ready.toFixed(3) }, weights: w, tau };
}
function equipmentFactor(kind, equipment, { severity, casualties }) {
  if (kind === 'AMBULANCE' && equipment === 'BLS' && (severity >= 4 || casualties >= 2)) return 0.85; // needs advanced life support
  return 1;
}
module.exports = { scoreUnit, equipmentFactor };
