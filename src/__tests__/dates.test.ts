import { describe, expect, it } from "vitest";

import {
  daysBetween,
  ISO8601_UTC,
  isoDaysAgo,
  isoMonthsAgo,
  isoString,
  startOfMonthUTC,
} from "../dates";

describe("isoMonthsAgo", () => {
  it("1 month earlier, same day", () => {
    const ref = new Date("2026-05-21T00:00:00Z");
    expect(isoMonthsAgo(1, ref).slice(0, 10)).toBe("2026-04-21");
  });
  it("12 months rolls the year back", () => {
    const ref = new Date("2026-05-21T00:00:00Z");
    expect(isoMonthsAgo(12, ref).slice(0, 10)).toBe("2025-05-21");
  });
  it("clamps 31 Mar − 1 month to 28 Feb (non-leap year)", () => {
    const ref = new Date("2026-03-31T00:00:00Z");
    expect(isoMonthsAgo(1, ref).slice(0, 10)).toBe("2026-02-28");
  });
  it("clamps 31 Mar − 1 month to 29 Feb (leap year)", () => {
    const ref = new Date("2024-03-31T00:00:00Z");
    expect(isoMonthsAgo(1, ref).slice(0, 10)).toBe("2024-02-29");
  });
});

describe("isoDaysAgo", () => {
  it("returns a valid ISO 8601 UTC string", () => {
    expect(ISO8601_UTC.test(isoDaysAgo(7))).toBe(true);
  });
});

describe("startOfMonthUTC", () => {
  it("returns day=01 at 00:00:00.000Z", () => {
    expect(startOfMonthUTC(new Date("2026-05-21T13:45:30Z"))).toBe(
      "2026-05-01T00:00:00.000Z",
    );
  });
});

describe("daysBetween", () => {
  it("same instant floors to 1", () => {
    expect(
      daysBetween("2026-05-21T00:00:00Z", "2026-05-21T00:00:00Z"),
    ).toBe(1);
  });
  it("exactly 1 day → 1", () => {
    expect(
      daysBetween("2026-05-20T00:00:00Z", "2026-05-21T00:00:00Z"),
    ).toBe(1);
  });
  it("1 day + 1 second → 2 (ceiling)", () => {
    expect(
      daysBetween("2026-05-20T00:00:00Z", "2026-05-21T00:00:01Z"),
    ).toBe(2);
  });
  it("30-day span → 30", () => {
    expect(
      daysBetween("2026-04-01T00:00:00Z", "2026-05-01T00:00:00Z"),
    ).toBe(30);
  });
  it("negative span floors to 1", () => {
    expect(
      daysBetween("2026-05-01T00:00:00Z", "2026-04-01T00:00:00Z"),
    ).toBe(1);
  });
});

describe("isoString validator", () => {
  it("accepts a valid UTC datetime", () =>
    expect(isoString().safeParse("2026-05-21T00:00:00Z").success).toBe(true));
  it("accepts milliseconds", () =>
    expect(isoString().safeParse("2026-05-21T13:45:00.123Z").success).toBe(
      true,
    ));
  it("rejects a missing Z", () =>
    expect(isoString().safeParse("2026-05-21T00:00:00").success).toBe(false));
  it("rejects a space separator", () =>
    expect(isoString().safeParse("2026-05-21 00:00:00Z").success).toBe(false));
});
