'use strict';
/**
 * Hazard confidence — a documented, explainable, noisy-OR model (NOT machine learning).
 *
 * Each independent vehicle i that reported the anomaly contributes a weight
 *
 *     w_i = BASE · severity_i · trust_i · recency_i · proximity_i
 *
 *     BASE        max contribution of one fully-trusted, severe, fresh, co-located report (0.45)
 *     severity_i  0..1  how strong the sensor reading was
 *     trust_i     0.2..1 Sensor Trust Index of the reporting vehicle (faulty/noisy sensors count less)
 *     recency_i   0.5^(age_i / halfLife(type))               older reports fade
 *     proximity_i exp(-d_i² / (2σ²)), σ = radius(type)/2      reports far from the cluster centre count less
 *
 * Independent evidence combines like independent witnesses (noisy-OR):
 *
 *     C_raw = 1 − Π (1 − w_i)
 *
 * Properties: one vehicle can never exceed BASE (0.45) so a single report is never "confirmed";
 * every extra independent vehicle raises C with diminishing returns; confidence decays as
 * reports age.   Two adjustments:
 *
 *     agreement   A = 1 − min(0.4, stdev(severity_i))             disagreeing readings reduce C   (n ≥ 2)
 *     clear-pass  K = 0.75 ^ (vehicles that drove through WITHOUT any anomaly since the last report)
 *
 *     C = C_raw · A · K
 */
function stdev(a) { if (a.length < 2) return 0; const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); }

/**
 * @param evidence [{vehicleId, severity, trust, ts, dist}] one entry per independent vehicle
 * @param type     hazard type config { radiusM, halfLifeS }
 * @param opts     { now, baseWeight, clearPasses, clearPassPenalty }
 */
function computeConfidence(evidence, type, opts) {
  const { now, baseWeight, clearPasses = 0, clearPassPenalty = 0.75 } = opts;
  const sigma = type.radiusM / 2;
  const factors = evidence.map((e) => {
    const ageS = Math.max(0, (now - e.ts) / 1000);
    const recency = Math.pow(0.5, ageS / type.halfLifeS);
    const proximity = Math.exp(-(e.dist ** 2) / (2 * sigma * sigma));
    const weight = baseWeight * e.severity * e.trust * recency * proximity;
    return { vehicleId: e.vehicleId, severity: +e.severity.toFixed(2), trust: +e.trust.toFixed(2), recency: +recency.toFixed(3), proximity: +proximity.toFixed(3), weight: +weight.toFixed(4), ageS: Math.round(ageS) };
  });
  const noisyOr = 1 - factors.reduce((p, f) => p * (1 - f.weight), 1);
  const agreement = factors.length >= 2 ? 1 - Math.min(0.4, stdev(evidence.map((e) => e.severity))) : 1;
  const clear = Math.pow(clearPassPenalty, clearPasses);
  const confidence = Math.max(0, Math.min(1, noisyOr * agreement * clear));
  return { confidence, factors, noisyOr, agreement, clearPassFactor: clear };
}
module.exports = { computeConfidence, stdev };
