/**
 * Pure parsing helpers for the Octopus REST account shape. Extracted
 * from rest.ts so tariff-code parsing and active-agreement lookup can
 * be unit-tested without instantiating a client or touching the network.
 */
import type { Account, ParsedTariff } from "../types.js";

// "E-1R-VAR-22-11-01-A" -> { fuel:'E', variant:'1R', productCode:'VAR-22-11-01', region:'A' }
export function parseTariffCode(code: string): ParsedTariff {
  const parts = code.split("-");
  if (parts.length < 4) {
    throw new Error(`Invalid tariff code: ${code}`);
  }
  return {
    fuel: parts[0] as "E" | "G",
    variant: parts[1],
    productCode: parts.slice(2, -1).join("-"),
    region: parts[parts.length - 1],
  };
}

export function findActiveAgreement(
  account: Account,
  mpan: string,
  now: Date = new Date(),
): { tariffCode: string; productCode: string } {
  for (const prop of account.properties) {
    for (const point of prop.electricity_meter_points) {
      if (point.mpan !== mpan) continue;
      const active = point.agreements.find((a) => {
        const from = new Date(a.valid_from);
        const to = a.valid_to ? new Date(a.valid_to) : null;
        return from <= now && (to === null || to > now);
      });
      if (active) {
        const parsed = parseTariffCode(active.tariff_code);
        return {
          tariffCode: active.tariff_code,
          productCode: parsed.productCode,
        };
      }
    }
  }
  throw new Error(`No active electricity agreement found for MPAN ${mpan}`);
}

/**
 * Active gas agreement → its tariff + product code, for gas tariff/forecast
 * lookups. Mirrors findActiveAgreement but walks gas_meter_points[].agreements.
 * Static throw message (no MPRN). parseTariffCode already handles fuel "G".
 */
export function findActiveGasAgreement(
  account: Account,
  now: Date = new Date(),
): { tariffCode: string; productCode: string } {
  for (const prop of account.properties) {
    for (const point of prop.gas_meter_points ?? []) {
      const active = (point.agreements ?? []).find((a) => {
        const from = new Date(a.valid_from);
        const to = a.valid_to ? new Date(a.valid_to) : null;
        return from <= now && (to === null || to > now);
      });
      if (active) {
        const parsed = parseTariffCode(active.tariff_code);
        return { tariffCode: active.tariff_code, productCode: parsed.productCode };
      }
    }
  }
  throw new Error("No active gas agreement found on account");
}

/**
 * Locate the gas meter point on the account. Returns the MPRN and ALL meter
 * serials under it (a meter exchange leaves retired serials in the array);
 * choosing the active meter among them needs consumption data and is done at
 * the tool layer. Throws a static message (no MPRN) when there is no gas.
 */
export function findGasMeterPoint(account: Account): {
  mprn: string;
  serials: string[];
} {
  for (const prop of account.properties) {
    for (const point of prop.gas_meter_points ?? []) {
      const serials = (point.meters ?? [])
        .map((m) => m.serial_number)
        .filter((s): s is string => Boolean(s));
      if (serials.length > 0) {
        return { mprn: point.mprn, serials };
      }
    }
  }
  throw new Error("No gas meter found on account");
}
