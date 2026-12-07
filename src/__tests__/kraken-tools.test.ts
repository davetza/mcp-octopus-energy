import { describe, expect, it } from "vitest";

import type {
  LedgerTransactionNode,
  PaymentScheduleNode,
} from "../octopus/queries";
import {
  isForecastUnavailableError,
  pickActivePaymentSchedule,
  shapeLedgerEntry,
  summariseCarbon,
  sumStatementTotals,
} from "../tools/kraken-tools";

function sched(p: Partial<PaymentScheduleNode>): PaymentScheduleNode {
  return {
    id: "s",
    paymentAmount: 0,
    paymentDay: null,
    paymentFrequency: "Monthly",
    paymentFrequencyMultiplier: 1,
    isVariablePaymentAmount: true,
    validFrom: "2020-01-01",
    validTo: null,
    totalDebtAmount: 0,
    ...p,
  };
}

describe("pickActivePaymentSchedule", () => {
  it("returns null when there are no schedules", () => {
    expect(pickActivePaymentSchedule([])).toBeNull();
  });

  it("prefers the open (validTo null) schedule over a closed one", () => {
    const r = pickActivePaymentSchedule([
      sched({ id: "old", validFrom: "2021-01-01", validTo: "2022-01-01" }),
      sched({ id: "open", validFrom: "2022-01-01", validTo: null }),
    ]);
    expect(r?.id).toBe("open");
  });

  it("picks the most recently started when several are open", () => {
    const r = pickActivePaymentSchedule([
      sched({ id: "a", validFrom: "2020-01-01", validTo: null }),
      sched({ id: "b", validFrom: "2023-01-01", validTo: null }),
    ]);
    expect(r?.id).toBe("b");
  });

  it("falls back to the most recent when none are open", () => {
    const r = pickActivePaymentSchedule([
      sched({ id: "a", validFrom: "2020-01-01", validTo: "2021-01-01" }),
      sched({ id: "b", validFrom: "2022-01-01", validTo: "2023-01-01" }),
    ]);
    expect(r?.id).toBe("b");
  });

  it("sorts a null validFrom last among open schedules", () => {
    const r = pickActivePaymentSchedule([
      sched({ id: "nullfrom", validFrom: null, validTo: null }),
      sched({ id: "dated", validFrom: "2020-01-01", validTo: null }),
    ]);
    expect(r?.id).toBe("dated");
  });
});

function tx(
  typename: string,
  p: Partial<LedgerTransactionNode> = {},
): LedgerTransactionNode {
  return {
    __typename: typename,
    id: "1",
    postedDate: "2026-06-01",
    title: "X",
    amount: 1234,
    balanceCarriedForward: -5000,
    isHeld: false,
    note: "",
    ...p,
  };
}

describe("shapeLedgerEntry", () => {
  it("maps __typename to a direction kind", () => {
    expect((shapeLedgerEntry(tx("Charge")) as any).kind).toBe("charge");
    expect((shapeLedgerEntry(tx("Credit")) as any).kind).toBe("credit");
    expect((shapeLedgerEntry(tx("Payment")) as any).kind).toBe("payment");
    expect((shapeLedgerEntry(tx("Refund")) as any).kind).toBe("refund");
  });

  it("lowercases an unknown typename", () => {
    expect((shapeLedgerEntry(tx("Adjustment")) as any).kind).toBe("adjustment");
  });

  it("converts pence to GBP and empties an empty note to null", () => {
    const r: any = shapeLedgerEntry(
      tx("Charge", { amount: 5086, balanceCarriedForward: -15201, note: "" }),
    );
    expect(r.amount_gbp).toBe(50.86);
    expect(r.balance_after_gbp).toBe(-152.01);
    expect(r.note).toBeNull();
  });

  it("passes through a null postedDate and title", () => {
    const r: any = shapeLedgerEntry(
      tx("Charge", { postedDate: null, title: null }),
    );
    expect(r.posted_date).toBeNull();
    expect(r.title).toBeNull();
  });
});

describe("sumStatementTotals", () => {
  it("sums charges and credits in pence", () => {
    expect(
      sumStatementTotals([
        { chargesPence: 10000, creditsPence: 0 },
        { chargesPence: 5000, creditsPence: 4000 },
      ]),
    ).toEqual({ chargesPence: 15000, creditsPence: 4000 });
  });

  it("empty input → zeros", () => {
    expect(sumStatementTotals([])).toEqual({
      chargesPence: 0,
      creditsPence: 0,
    });
  });

  it("guards null pence values to 0 (no NaN)", () => {
    expect(
      sumStatementTotals([{ chargesPence: null as any, creditsPence: 100 }]),
    ).toEqual({ chargesPence: 0, creditsPence: 100 });
  });
});

describe("isForecastUnavailableError", () => {
  it("matches the Kraken forecast-unavailable soft error", () => {
    expect(
      isForecastUnavailableError(
        new Error("Kraken GraphQL: Unable to return payment forecasts."),
      ),
    ).toBe(true);
  });

  it("does NOT match a hard error (auth) — it must propagate", () => {
    expect(
      isForecastUnavailableError(new Error("Kraken GraphQL: Unauthorized")),
    ).toBe(false);
  });

  it("does NOT match a non-Error value", () => {
    expect(isForecastUnavailableError("nope")).toBe(false);
  });
});

describe("summariseCarbon", () => {
  it("empty forecast → nulls", () => {
    expect(summariseCarbon([])).toEqual({
      current_index: null,
      greenest_period: null,
      average_gco2_per_kwh: null,
    });
  });

  it("finds the greenest slot, average, and current index", () => {
    const r = summariseCarbon([
      { period_start: "t1", gco2_per_kwh: 120, index: "MODERATE" },
      { period_start: "t2", gco2_per_kwh: 80, index: "LOW" },
      { period_start: "t3", gco2_per_kwh: 100, index: "MODERATE" },
    ]);
    expect(r.current_index).toBe("MODERATE");
    expect(r.greenest_period?.period_start).toBe("t2");
    expect(r.greenest_period?.gco2_per_kwh).toBe(80);
    expect(r.average_gco2_per_kwh).toBe(100);
  });

  it("handles a single-slot forecast", () => {
    const r = summariseCarbon([
      { period_start: "t1", gco2_per_kwh: 50, index: "VERY_LOW" },
    ]);
    expect(r.current_index).toBe("VERY_LOW");
    expect(r.greenest_period?.period_start).toBe("t1");
    expect(r.average_gco2_per_kwh).toBe(50);
  });

  it("keeps the earlier slot on a tie for greenest", () => {
    const r = summariseCarbon([
      { period_start: "t1", gco2_per_kwh: 80, index: "LOW" },
      { period_start: "t2", gco2_per_kwh: 80, index: "LOW" },
      { period_start: "t3", gco2_per_kwh: 100, index: "MODERATE" },
    ]);
    expect(r.greenest_period?.period_start).toBe("t1");
  });

  it("rounds the average to 1dp", () => {
    expect(
      summariseCarbon([
        { period_start: "t1", gco2_per_kwh: 100, index: "LOW" },
        { period_start: "t2", gco2_per_kwh: 101, index: "LOW" },
      ]).average_gco2_per_kwh,
    ).toBe(100.5);
  });
});
