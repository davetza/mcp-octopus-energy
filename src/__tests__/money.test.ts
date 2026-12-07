import { describe, expect, it } from "vitest";

import { energyCost, gbp, m3ToKwh } from "../money";

describe("gbp (pence → pounds)", () => {
  it("null → null", () => expect(gbp(null)).toBe(null));
  it("undefined → null", () => expect(gbp(undefined)).toBe(null));
  it("0 → 0", () => expect(gbp(0)).toBe(0));
  it("1234 → 12.34", () => expect(gbp(1234)).toBe(12.34));
  it("negative pence preserved (debit sign): -567 → -5.67", () =>
    expect(gbp(-567)).toBe(-5.67));
  it("rounds to 2dp", () => expect(gbp(1)).toBe(0.01));
});

describe("m3ToKwh (gas m³ → kWh)", () => {
  it("0 m³ → 0 kWh", () => expect(m3ToKwh(0)).toBe(0));
  it("1 m³ at default CV ≈ 11.221 kWh", () =>
    expect(m3ToKwh(1)).toBeCloseTo(11.221, 3));
  it("10 m³ at default CV ≈ 112.206 kWh", () =>
    expect(m3ToKwh(10)).toBeCloseTo(112.206, 3));
  it("honours an explicit calorific value", () =>
    expect(m3ToKwh(1, { calorificValue: 38 })).toBeCloseTo(
      (1 * 1.02264 * 38) / 3.6,
      3,
    ));
  it("rounds to 3dp", () => expect(m3ToKwh(0.1234)).toBe(1.385));
  it("honours a volume-correction override", () =>
    expect(m3ToKwh(1, { volumeCorrection: 1.0 })).toBe(
      Number(((1 * 1.0 * 39.5) / 3.6).toFixed(3)),
    ));
});

describe("energyCost", () => {
  it("computes usage + standing in GBP", () => {
    const r = energyCost({
      kwh: 100,
      unitRateP: 6.5,
      standingChargeP: 30,
      days: 30,
    });
    expect(r.usageCostGbp).toBe(6.5); // 100 × 6.5p = 650p = £6.50
    expect(r.standingCostGbp).toBe(9); // 30p × 30 = 900p = £9.00
    expect(r.totalGbp).toBe(15.5);
  });

  it("zero usage still bills the standing charge", () => {
    const r = energyCost({
      kwh: 0,
      unitRateP: 6.5,
      standingChargeP: 30,
      days: 10,
    });
    expect(r.usageCostGbp).toBe(0);
    expect(r.totalGbp).toBe(3); // 30p × 10 = 300p = £3.00
  });

  it("rounds total from the raw pence sum, not from rounded parts", () => {
    const r = energyCost({
      kwh: 1.234,
      unitRateP: 6.543,
      standingChargeP: 28.123,
      days: 1,
    });
    expect(r.totalGbp).toBe(
      Number(((1.234 * 6.543 + 28.123 * 1) / 100).toFixed(2)),
    );
  });
});
