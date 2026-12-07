/**
 * Money conversion helpers. Octopus/Kraken return all monetary values as
 * INTEGER PENCE; convert to pounds only at the tool-output boundary.
 * Extracted so the conversion is unit-testable (a silent pence/pound mixup
 * would corrupt figures feeding a home-office-expense workflow).
 */

// Integer pence → pounds, 2dp. null/undefined pass through as null.
export function gbp(pence: number | null | undefined): number | null {
  if (pence == null) return null;
  return Number((pence / 100).toFixed(2));
}

// SMETS2 gas meters report volume in m³; convert to energy in kWh using the
// UK industry formula: kWh = m³ × volume_correction × calorific_value ÷ 3.6.
// The calorific value varies daily/regionally (~37.5–43 MJ/m³) and is NOT in
// the API, so the kWh figure is an ESTIMATE — callers must surface the
// constants used and flag the value as estimated.
export const GAS_VOLUME_CORRECTION = 1.02264;
export const GAS_DEFAULT_CALORIFIC_VALUE = 39.5; // MJ/m³

export function m3ToKwh(
  m3: number,
  opts: { calorificValue?: number; volumeCorrection?: number } = {},
): number {
  const cv = opts.calorificValue ?? GAS_DEFAULT_CALORIFIC_VALUE;
  const vc = opts.volumeCorrection ?? GAS_VOLUME_CORRECTION;
  return Number(((m3 * vc * cv) / 3.6).toFixed(3));
}

// Energy cost: (kWh × unit rate p/kWh) + (standing charge p/day × days), all in
// pence, returned as GBP (2dp). Pure + unit-tested so the bill-forecast £ figures
// can't silently drift. Shared by gas (and available for electricity).
export function energyCost(opts: {
  kwh: number;
  unitRateP: number;
  standingChargeP: number;
  days: number;
}): { usageCostGbp: number; standingCostGbp: number; totalGbp: number } {
  const usagePence = opts.kwh * opts.unitRateP;
  const standingPence = opts.standingChargeP * opts.days;
  return {
    usageCostGbp: Number((usagePence / 100).toFixed(2)),
    standingCostGbp: Number((standingPence / 100).toFixed(2)),
    totalGbp: Number(((usagePence + standingPence) / 100).toFixed(2)),
  };
}
