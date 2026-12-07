import { describe, expect, it } from "vitest";

import {
  findActiveAgreement,
  findActiveGasAgreement,
  findGasMeterPoint,
  parseTariffCode,
} from "../octopus/parsing";
import type { Account, Agreement } from "../types";

describe("parseTariffCode", () => {
  it("parses a standard single-rate code", () => {
    expect(parseTariffCode("E-1R-VAR-22-11-01-A")).toEqual({
      fuel: "E",
      variant: "1R",
      productCode: "VAR-22-11-01",
      region: "A",
    });
  });
  it("parses gas fuel and a different region", () => {
    expect(parseTariffCode("G-1R-SVT-21-06-30-C")).toEqual({
      fuel: "G",
      variant: "1R",
      productCode: "SVT-21-06-30",
      region: "C",
    });
  });
  it("preserves a multi-segment product code", () => {
    expect(parseTariffCode("E-2R-AGILE-FLEX-22-11-25-A").productCode).toBe(
      "AGILE-FLEX-22-11-25",
    );
  });
  it("reads the two-rate variant", () => {
    expect(parseTariffCode("E-2R-VAR-22-11-01-A").variant).toBe("2R");
  });
  it("throws on too few segments", () => {
    expect(() => parseTariffCode("E-1R-VAR")).toThrow(/Invalid tariff code/);
  });
});

function account(agreements: Agreement[], mpan = "1900"): Account {
  return {
    number: "A-TEST",
    properties: [
      { id: 1, electricity_meter_points: [{ mpan, agreements }] },
    ],
  };
}

describe("findActiveAgreement", () => {
  const now = new Date("2026-05-21T00:00:00Z");

  it("matches an open-ended agreement", () => {
    const a = account([
      {
        tariff_code: "E-1R-VAR-22-11-01-A",
        valid_from: "2025-01-01T00:00:00Z",
        valid_to: null,
      },
    ]);
    expect(findActiveAgreement(a, "1900", now).tariffCode).toBe(
      "E-1R-VAR-22-11-01-A",
    );
  });

  it("matches an agreement with a future valid_to and returns productCode", () => {
    const a = account([
      {
        tariff_code: "E-1R-VAR-22-11-01-A",
        valid_from: "2025-01-01T00:00:00Z",
        valid_to: "2027-01-01T00:00:00Z",
      },
    ]);
    expect(findActiveAgreement(a, "1900", now).productCode).toBe("VAR-22-11-01");
  });

  it("picks the active one when an expired agreement precedes it", () => {
    const a = account([
      {
        tariff_code: "E-1R-OLD-20-01-01-A",
        valid_from: "2020-01-01T00:00:00Z",
        valid_to: "2025-01-01T00:00:00Z",
      },
      {
        tariff_code: "E-1R-VAR-22-11-01-A",
        valid_from: "2025-01-01T00:00:00Z",
        valid_to: null,
      },
    ]);
    expect(findActiveAgreement(a, "1900", now).tariffCode).toBe(
      "E-1R-VAR-22-11-01-A",
    );
  });

  it("throws when only an expired agreement exists", () => {
    const a = account([
      {
        tariff_code: "E-1R-VAR-22-11-01-A",
        valid_from: "2024-01-01T00:00:00Z",
        valid_to: "2025-01-01T00:00:00Z",
      },
    ]);
    expect(() => findActiveAgreement(a, "1900", now)).toThrow(/No active/);
  });

  it("throws on a wrong MPAN", () => {
    const a = account([
      {
        tariff_code: "E-1R-VAR-22-11-01-A",
        valid_from: "2025-01-01T00:00:00Z",
        valid_to: null,
      },
    ]);
    expect(() => findActiveAgreement(a, "9999", now)).toThrow(/No active/);
  });
});

function gasAccount(serials: string[], mprn = "661623705"): Account {
  return {
    number: "A-TEST",
    properties: [
      {
        id: 1,
        electricity_meter_points: [],
        gas_meter_points: [
          { mprn, meters: serials.map((s) => ({ serial_number: s })) },
        ],
      },
    ],
  };
}

describe("findGasMeterPoint", () => {
  it("returns the MPRN and a single serial", () => {
    expect(findGasMeterPoint(gasAccount(["E6S20125072562"]))).toEqual({
      mprn: "661623705",
      serials: ["E6S20125072562"],
    });
  });

  it("returns every serial when a meter exchange left several", () => {
    const r = findGasMeterPoint(
      gasAccount(["E6S20125072562", "G4W00004002127", "761"]),
    );
    expect(r.serials).toEqual(["E6S20125072562", "G4W00004002127", "761"]);
  });

  it("throws when the property has no gas_meter_points", () => {
    const elecOnly: Account = {
      number: "A-TEST",
      properties: [{ id: 1, electricity_meter_points: [] }],
    };
    expect(() => findGasMeterPoint(elecOnly)).toThrow(/No gas meter/);
  });

  it("throws when a gas meter point carries no serials", () => {
    const empty: Account = {
      number: "A-TEST",
      properties: [
        {
          id: 1,
          electricity_meter_points: [],
          gas_meter_points: [{ mprn: "661623705", meters: [] }],
        },
      ],
    };
    expect(() => findGasMeterPoint(empty)).toThrow(/No gas meter/);
  });

  it("finds gas on a later property", () => {
    const a: Account = {
      number: "A-TEST",
      properties: [
        { id: 1, electricity_meter_points: [], gas_meter_points: [] },
        {
          id: 2,
          electricity_meter_points: [],
          gas_meter_points: [
            {
              mprn: "661623705",
              meters: [{ serial_number: "E6S20125072562" }],
            },
          ],
        },
      ],
    };
    expect(findGasMeterPoint(a).serials).toEqual(["E6S20125072562"]);
  });
});

describe("findActiveGasAgreement", () => {
  const now = new Date("2026-06-03T00:00:00Z");
  function gasAgreementAccount(agreements: Agreement[]): Account {
    return {
      number: "A-TEST",
      properties: [
        {
          id: 1,
          electricity_meter_points: [],
          gas_meter_points: [
            {
              mprn: "661623705",
              meters: [{ serial_number: "E6S20125072562" }],
              agreements,
            },
          ],
        },
      ],
    };
  }

  it("returns the active gas agreement's tariff + product code", () => {
    const a = gasAgreementAccount([
      {
        tariff_code: "G-1R-OE-FIX-12M-25-11-08-J",
        valid_from: "2025-12-27T00:00:00Z",
        valid_to: "2026-12-27T00:00:00Z",
      },
    ]);
    expect(findActiveGasAgreement(a, now)).toEqual({
      tariffCode: "G-1R-OE-FIX-12M-25-11-08-J",
      productCode: "OE-FIX-12M-25-11-08",
    });
  });

  it("skips an expired agreement and picks the open one", () => {
    const a = gasAgreementAccount([
      {
        tariff_code: "G-1R-OLD-20-01-01-J",
        valid_from: "2020-01-01T00:00:00Z",
        valid_to: "2025-01-01T00:00:00Z",
      },
      {
        tariff_code: "G-1R-OE-FIX-12M-25-11-08-J",
        valid_from: "2025-12-27T00:00:00Z",
        valid_to: null,
      },
    ]);
    expect(findActiveGasAgreement(a, now).tariffCode).toBe(
      "G-1R-OE-FIX-12M-25-11-08-J",
    );
  });

  it("throws when no gas agreement is active", () => {
    const a = gasAgreementAccount([
      {
        tariff_code: "G-1R-OLD-20-01-01-J",
        valid_from: "2020-01-01T00:00:00Z",
        valid_to: "2025-01-01T00:00:00Z",
      },
    ]);
    expect(() => findActiveGasAgreement(a, now)).toThrow(/No active gas/);
  });

  it("throws (not TypeErrors) when the gas meter point has no agreements key", () => {
    const a: Account = {
      number: "A-TEST",
      properties: [
        {
          id: 1,
          electricity_meter_points: [],
          gas_meter_points: [
            { mprn: "661623705", meters: [{ serial_number: "E6S20125072562" }] },
          ],
        },
      ],
    };
    expect(() => findActiveGasAgreement(a, now)).toThrow(/No active gas/);
  });

  it("throws when gas_meter_points is an empty array", () => {
    const a: Account = {
      number: "A-TEST",
      properties: [{ id: 1, electricity_meter_points: [], gas_meter_points: [] }],
    };
    expect(() => findActiveGasAgreement(a, now)).toThrow(/No active gas/);
  });

  it("finds the gas agreement on a later property", () => {
    const a: Account = {
      number: "A-TEST",
      properties: [
        { id: 1, electricity_meter_points: [], gas_meter_points: [] },
        {
          id: 2,
          electricity_meter_points: [],
          gas_meter_points: [
            {
              mprn: "661623705",
              meters: [{ serial_number: "X" }],
              agreements: [
                {
                  tariff_code: "G-1R-OE-FIX-12M-25-11-08-J",
                  valid_from: "2025-12-27T00:00:00Z",
                  valid_to: null,
                },
              ],
            },
          ],
        },
      ],
    };
    expect(findActiveGasAgreement(a, now).productCode).toBe("OE-FIX-12M-25-11-08");
  });
});
