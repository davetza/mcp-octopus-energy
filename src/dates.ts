/**
 * Date helpers used by both REST and Kraken tool layers. Pure functions,
 * no I/O, no Worker runtime deps. UTC throughout — Octopus's API returns
 * UTC timestamps and the MCP client must not interpret tool outputs in
 * any other timezone without explicit conversion.
 */
import { z } from "zod";

export const DAY_MS = 24 * 60 * 60 * 1000;

// Strict ISO 8601 UTC datetime: YYYY-MM-DDTHH:mm:ss(.sss)?Z.
// Loose strings could log-pollute or (with a crafted value) cause an
// upstream parse error that leaks. Examples that match:
// "2026-05-21T00:00:00Z", "2026-05-21T13:45:00.123Z".
export const ISO8601_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export const isoString = () =>
  z
    .string()
    .regex(ISO8601_UTC, "Must be ISO 8601 UTC (e.g. 2026-05-21T00:00:00Z)");

export function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

export function isoMonthsAgo(months: number, ref: Date = new Date()): string {
  // Clamp the day to the target month's last day so e.g. "31 Mar − 1 month"
  // yields 28/29 Feb, not 3 Mar (naive Date.UTC overflow). Matters because
  // this drives the pagination cutoff in list_statements/list_payments — a
  // few days' drift could include or drop a boundary record.
  const year = ref.getUTCFullYear();
  const month = ref.getUTCMonth() - months;
  const day = ref.getUTCDate();
  // Day 0 of (month+1) = last day of `month`, with JS normalising negatives.
  const lastDayOfTarget = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTarget);
  const d = new Date(
    Date.UTC(
      year,
      month,
      clampedDay,
      ref.getUTCHours(),
      ref.getUTCMinutes(),
      ref.getUTCSeconds(),
      ref.getUTCMilliseconds(),
    ),
  );
  return d.toISOString();
}

export function startOfMonthUTC(now: Date): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  ).toISOString();
}

export function daysBetween(fromISO: string, toISO: string): number {
  return Math.max(
    1,
    Math.ceil(
      (new Date(toISO).getTime() - new Date(fromISO).getTime()) / DAY_MS,
    ),
  );
}
