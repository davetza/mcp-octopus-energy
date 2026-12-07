import { describe, expect, it } from "vitest";

import type { OctopusRestClient } from "../octopus/rest";
import {
  extractProductRates,
  resolveActiveGasSerial,
  shapeGasConsumption,
  shapeMeterStatus,
} from "../tools/rest-tools";
import type {
  ConsumptionReading,
  ConsumptionResponse,
  ProductDetail,
} from "../types";

function reading(interval_start: string, consumption = 1): ConsumptionReading {
  return { consumption, interval_start, interval_end: interval_start };
}

function resp(
  results: ConsumptionReading[],
  count = results.length,
): ConsumptionResponse {
  return { count, next: null, previous: null, results };
}

// Minimal stub of the one method resolveActiveGasSerial calls. Keyed by serial;
// an Error value makes that serial's probe reject.
function stubClient(
  bySerial: Record<string, ConsumptionResponse | Error>,
): OctopusRestClient {
  return {
    getConsumption: async (_mprn: string, serial: string) => {
      const v = bySerial[serial];
      if (v instanceof Error) throw v;
      return v ?? resp([]);
    },
  } as unknown as OctopusRestClient;
}

describe("resolveActiveGasSerial", () => {
  it("short-circuits a single serial without probing", async () => {
    expect(await resolveActiveGasSerial(stubClient({}), "M", ["ONLY"])).toBe(
      "ONLY",
    );
  });

  it("picks the serial with the most recent reading", async () => {
    const client = stubClient({
      OLD: resp([reading("2026-03-27T00:00:00Z")]),
      NEW: resp([reading("2026-06-02T00:00:00Z")]),
    });
    expect(await resolveActiveGasSerial(client, "M", ["OLD", "NEW"])).toBe(
      "NEW",
    );
  });

  it("falls back to the first serial when all probes are empty", async () => {
    const client = stubClient({ A: resp([]), B: resp([]) });
    expect(await resolveActiveGasSerial(client, "M", ["A", "B"])).toBe("A");
  });

  it("tolerates a probe error and still picks the live meter", async () => {
    const client = stubClient({
      A: new Error("boom"),
      B: resp([reading("2026-06-02T00:00:00Z")]),
    });
    expect(await resolveActiveGasSerial(client, "M", ["A", "B"])).toBe("B");
  });
});

describe("shapeGasConsumption", () => {
  const base = {
    periodFrom: "2026-05-26T00:00:00Z",
    periodTo: "2026-06-02T00:00:00Z",
    groupBy: "day",
    mprn: "661623705",
    serial: "E6S20125072562",
  };

  it("m³ (auto): estimates kWh and flags the estimate", () => {
    const out = shapeGasConsumption(
      resp([reading("2026-06-02T00:00:00Z", 0.151)]),
      { ...base },
    );
    expect(out.unit).toBe("m³");
    expect(out.unit_source).toBe("assumed_m3");
    expect(out.kwh_is_estimated).toBe(true);
    expect(out.total_m3).toBe(0.151);
    expect(out.total_kwh).toBeCloseTo((0.151 * 1.02264 * 39.5) / 3.6, 3);
    expect(out.calorific_value_mj_per_m3).toBe(39.5);
  });

  it("kwh (explicit): no conversion, not estimated, no m³ field", () => {
    const out = shapeGasConsumption(
      resp([reading("2026-03-27T00:00:00Z", 5)]),
      { ...base, unit: "kwh" },
    );
    expect(out.unit).toBe("kWh");
    expect(out.unit_source).toBe("explicit_kwh");
    expect(out.kwh_is_estimated).toBe(false);
    expect(out.total_kwh).toBe(5);
    expect(out.total_m3).toBeUndefined();
  });

  it("explicit m3 sets unit_source explicit_m3", () => {
    const out = shapeGasConsumption(
      resp([reading("2026-06-02T00:00:00Z", 1)]),
      { ...base, unit: "m3" },
    );
    expect(out.unit_source).toBe("explicit_m3");
  });

  it("empty readings: success with the new-meter note", () => {
    const out = shapeGasConsumption(resp([]), { ...base });
    expect(out.reading_count).toBe(0);
    expect(out.total_kwh).toBe(0);
    expect(String(out.note)).toMatch(/No settled gas readings/);
  });

  it("honours an explicit calorific value in the estimate", () => {
    const out = shapeGasConsumption(
      resp([reading("2026-06-02T00:00:00Z", 1)]),
      { ...base, calorificValue: 38 },
    );
    expect(out.calorific_value_mj_per_m3).toBe(38);
    expect(out.total_kwh).toBeCloseTo((1 * 1.02264 * 38) / 3.6, 3);
  });
});

describe("shapeMeterStatus", () => {
  const now = Date.parse("2026-06-03T12:00:00Z");

  it("classifies reporting / lagging / stale / no_data", () => {
    const out: any = shapeMeterStatus(
      [
        { fuel: "gas", serial: "NEW", latest: "2026-06-02T00:00:00Z" }, // ~1.5d
        { fuel: "electricity", serial: "ELEC", latest: "2026-05-30T00:00:00Z" }, // ~4.5d
        { fuel: "gas", serial: "OLD", latest: "2026-03-27T00:00:00Z" }, // months
        { fuel: "gas", serial: "LEGACY", latest: null },
      ],
      now,
    );
    const status = Object.fromEntries(
      out.meters.map((m: any) => [m.serial, m.status]),
    );
    expect(status.NEW).toBe("reporting");
    expect(status.ELEC).toBe("lagging");
    expect(status.OLD).toBe("stale");
    expect(status.LEGACY).toBe("no_data");
  });

  it("pins the day boundaries (2=reporting, 7=lagging, 8=stale)", () => {
    const fixedNow = 1_780_000_000_000;
    const at = (d: number) => new Date(fixedNow - d * 86_400_000).toISOString();
    const out: any = shapeMeterStatus(
      [
        { fuel: "gas", serial: "D2", latest: at(2) },
        { fuel: "gas", serial: "D7", latest: at(7) },
        { fuel: "gas", serial: "D8", latest: at(8) },
      ],
      fixedNow,
    );
    const m = Object.fromEntries(out.meters.map((r: any) => [r.serial, r]));
    expect(m.D2.status).toBe("reporting");
    expect(m.D2.days_since_last_reading).toBe(2);
    expect(m.D7.status).toBe("lagging");
    expect(m.D8.status).toBe("stale");
  });
});

describe("extractProductRates", () => {
  const detail: ProductDetail = {
    code: "OE-FIX-12M-25-11-08",
    display_name: "Fixed",
    is_variable: false,
    is_green: false,
    single_register_electricity_tariffs: {
      _J: {
        direct_debit_monthly: {
          code: "E-1R-OE-FIX-12M-25-11-08-J",
          standard_unit_rate_inc_vat: 23.4,
          standing_charge_inc_vat: 46.6,
        },
      },
    },
    single_register_gas_tariffs: {
      _J: {
        direct_debit_monthly: {
          code: "G-1R-OE-FIX-12M-25-11-08-J",
          standard_unit_rate_inc_vat: 5.45,
          standing_charge_inc_vat: 32.6,
        },
      },
    },
  };

  it("extracts elec + gas rates for a bare region letter", () => {
    const r = extractProductRates(detail, "J");
    expect(r.electricity?.standard_unit_rate_inc_vat).toBe(23.4);
    expect(r.gas?.standing_charge_inc_vat).toBe(32.6);
  });

  it("accepts a region with a leading underscore", () => {
    expect(extractProductRates(detail, "_J").gas?.code).toBe(
      "G-1R-OE-FIX-12M-25-11-08-J",
    );
  });

  it("returns null for a region not offered", () => {
    const r = extractProductRates(detail, "A");
    expect(r.electricity).toBeNull();
    expect(r.gas).toBeNull();
  });

  it("handles a product with no gas tariffs", () => {
    const elecOnly: ProductDetail = {
      ...detail,
      single_register_gas_tariffs: undefined,
    };
    expect(extractProductRates(elecOnly, "J").gas).toBeNull();
  });

  it("returns null when the region key has no direct_debit_monthly", () => {
    const noDDM: ProductDetail = {
      ...detail,
      single_register_electricity_tariffs: { _J: {} },
    };
    expect(extractProductRates(noDDM, "J").electricity).toBeNull();
  });
});
