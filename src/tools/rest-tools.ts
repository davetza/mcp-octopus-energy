import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  daysBetween,
  isoDaysAgo,
  isoString,
  startOfMonthUTC,
} from "../dates.js";
import {
  energyCost,
  GAS_DEFAULT_CALORIFIC_VALUE,
  GAS_VOLUME_CORRECTION,
  m3ToKwh,
} from "../money.js";
import {
  findActiveAgreement,
  findActiveGasAgreement,
  findGasMeterPoint,
  parseTariffCode,
} from "../octopus/parsing.js";
import { OctopusRestClient } from "../octopus/rest.js";
import type {
  ConsumptionResponse,
  Env,
  ProductDetail,
  RegionTariff,
} from "../types.js";

/**
 * Tools backed by the public Octopus REST API (api.octopus.energy/v1/...).
 * Kraken-backed tools live in ./kraken-tools.ts.
 */
export function registerRestTools(server: McpServer, env: Env): void {
  const client = new OctopusRestClient(env.OCTOPUS_API_KEY);

  // ── 1. Consumption ──────────────────────────────────────────────────
  server.registerTool(
    "get_electricity_consumption",
    {
      title: "Get electricity consumption",
      description:
        'Returns electricity usage in kWh from your smart meter. Defaults to last 7 days grouped by day. Dates are ISO 8601 UTC (e.g. "2026-05-01T00:00:00Z").',
      inputSchema: {
        period_from: isoString()
          .optional()
          .describe("Start of range, ISO 8601 UTC. Default: 7 days ago."),
        period_to: isoString()
          .optional()
          .describe("End of range, ISO 8601 UTC. Default: now."),
        group_by: z
          .enum(["hour", "day", "week", "month", "quarter"])
          .optional()
          .describe("Aggregation. Default: day."),
        page_size: z
          .number()
          .int()
          .min(1)
          .max(25000)
          .optional()
          .describe("Max readings to return. Default: 100."),
      },
    },
    async (input) => {
      const periodFrom = input.period_from ?? isoDaysAgo(7);
      const periodTo = input.period_to ?? new Date().toISOString();
      const groupBy = input.group_by ?? "day";
      const data = await client.getConsumption(
        env.ELECTRICITY_MPAN,
        env.ELECTRICITY_SERIAL,
        {
          periodFrom,
          periodTo,
          groupBy,
          pageSize: input.page_size ?? 100,
        },
      );
      const total = data.results.reduce((s, r) => s + r.consumption, 0);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                period_from: periodFrom,
                period_to: periodTo,
                group_by: groupBy,
                total_kwh: Number(total.toFixed(3)),
                reading_count: data.results.length,
                total_count_in_range: data.count,
                readings: data.results,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ── 1b. Gas consumption ─────────────────────────────────────────────
  server.registerTool(
    "get_gas_consumption",
    {
      title: "Get gas consumption",
      description:
        'Returns gas usage from your smart meter. The gas meter is auto-discovered from the account; when an MPRN has several meters (e.g. after a meter exchange) the most recently reporting one is used. UNITS: SMETS1 meters report kWh, SMETS2 meters report m³ — the response always states the unit, and for m³ meters also returns an ESTIMATED kWh (kWh = m³ × volume_correction × calorific_value ÷ 3.6), clearly flagged. Defaults to last 7 days grouped by day. Dates are ISO 8601 UTC.',
      inputSchema: {
        period_from: isoString()
          .optional()
          .describe("Start of range, ISO 8601 UTC. Default: 7 days ago."),
        period_to: isoString()
          .optional()
          .describe("End of range, ISO 8601 UTC. Default: now."),
        group_by: z
          .enum(["hour", "day", "week", "month", "quarter"])
          .optional()
          .describe("Aggregation. Default: day."),
        page_size: z
          .number()
          .int()
          .min(1)
          .max(25000)
          .optional()
          .describe("Max readings to return. Default: 100."),
        unit: z
          .enum(["auto", "m3", "kwh"])
          .optional()
          .describe(
            'Native unit of the meter. "auto" (default) assumes m³ (modern SMETS2 meters). Use "kwh" for an older SMETS1 meter to skip conversion.',
          ),
        calorific_value: z
          .number()
          .min(20)
          .max(50)
          .optional()
          .describe(
            "Calorific value (MJ/m³) used for m³→kWh, to match your bill. Default 39.5.",
          ),
        meter_serial: z
          .string()
          .regex(/^[A-Za-z0-9]{1,20}$/)
          .optional()
          .describe(
            "Target a specific meter serial. Default: auto-select the active (most recently reporting) meter.",
          ),
      },
    },
    async (input) => {
      const periodFrom = input.period_from ?? isoDaysAgo(7);
      const periodTo = input.period_to ?? new Date().toISOString();
      const groupBy = input.group_by ?? "day";

      const account = await client.getAccount(env.OCTOPUS_ACCOUNT_NUMBER);
      const { mprn, serials } = findGasMeterPoint(account);
      // A user-supplied serial must be one of the account's own meters — it is
      // interpolated into the REST path, so an unconstrained value would be a
      // path-rewrite vector (security-auditor VULN-001).
      if (input.meter_serial && !serials.includes(input.meter_serial)) {
        throw new Error("Unknown gas meter serial for this account");
      }
      const serial =
        input.meter_serial ??
        (await resolveActiveGasSerial(client, mprn, serials));

      const data = await client.getConsumption(
        mprn,
        serial,
        { periodFrom, periodTo, groupBy, pageSize: input.page_size ?? 100 },
        "gas",
      );

      const out = shapeGasConsumption(data, {
        periodFrom,
        periodTo,
        groupBy,
        mprn,
        serial,
        unit: input.unit,
        calorificValue: input.calorific_value,
      });

      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
      };
    },
  );

  // ── 2. Tariff info ──────────────────────────────────────────────────
  server.registerTool(
    "get_tariff_info",
    {
      title: "Get current electricity tariff",
      description:
        "Returns your current Octopus electricity tariff: product/tariff code, unit rate (p/kWh) and standing charge (p/day). All prices are VAT-inclusive (what you actually pay).",
      inputSchema: {},
    },
    async () => {
      const account = await client.getAccount(env.OCTOPUS_ACCOUNT_NUMBER);
      const { tariffCode, productCode } = findActiveAgreement(
        account,
        env.ELECTRICITY_MPAN,
      );
      const [rates, charges] = await Promise.all([
        client.getUnitRates(productCode, tariffCode),
        client.getStandingCharges(productCode, tariffCode),
      ]);
      const unitRate = rates.results[0] ?? null;
      const standingCharge = charges.results[0] ?? null;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                tariff_code: tariffCode,
                product_code: productCode,
                unit_rate_p_per_kwh: unitRate?.value_inc_vat ?? null,
                standing_charge_p_per_day: standingCharge?.value_inc_vat ?? null,
                rate_valid_from: unitRate?.valid_from ?? null,
                rate_valid_to: unitRate?.valid_to ?? null,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ── 3. Bill forecast ────────────────────────────────────────────────
  server.registerTool(
    "get_bill_forecast",
    {
      title: "Forecast current-period electricity bill",
      description:
        "Projects electricity cost for a period: (consumption × unit rate) + (standing charge × days). Defaults to month-to-date. Returns pence and pounds, VAT-inclusive. For ACTUAL issued bills/statements, use list_statements.",
      inputSchema: {
        period_from: isoString()
          .optional()
          .describe(
            "Start of window, ISO 8601 UTC. Default: start of current calendar month UTC.",
          ),
        period_to: isoString()
          .optional()
          .describe("End of window, ISO 8601 UTC. Default: now."),
      },
    },
    async (input) => {
      const now = new Date();
      const periodFrom = input.period_from ?? startOfMonthUTC(now);
      const periodTo = input.period_to ?? now.toISOString();

      const account = await client.getAccount(env.OCTOPUS_ACCOUNT_NUMBER);
      const { tariffCode, productCode } = findActiveAgreement(
        account,
        env.ELECTRICITY_MPAN,
      );
      const [consumption, rates, charges] = await Promise.all([
        client.getConsumption(env.ELECTRICITY_MPAN, env.ELECTRICITY_SERIAL, {
          periodFrom,
          periodTo,
          groupBy: "day",
          pageSize: 100,
        }),
        client.getUnitRates(productCode, tariffCode),
        client.getStandingCharges(productCode, tariffCode),
      ]);

      const totalKwh = consumption.results.reduce(
        (s, r) => s + r.consumption,
        0,
      );
      const unitRate = rates.results[0]?.value_inc_vat ?? 0; // p/kWh
      const standingCharge = charges.results[0]?.value_inc_vat ?? 0; // p/day
      const days = daysBetween(periodFrom, periodTo);
      const usageCostPence = totalKwh * unitRate;
      const standingCostPence = standingCharge * days;
      const totalPence = usageCostPence + standingCostPence;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                period_from: periodFrom,
                period_to: periodTo,
                days,
                total_kwh: Number(totalKwh.toFixed(3)),
                unit_rate_p_per_kwh: unitRate,
                standing_charge_p_per_day: standingCharge,
                usage_cost_gbp: Number((usageCostPence / 100).toFixed(2)),
                standing_cost_gbp: Number((standingCostPence / 100).toFixed(2)),
                total_gbp: Number((totalPence / 100).toFixed(2)),
                tariff_code: tariffCode,
                note: "Forecast assumes constant rate. Octopus Agile/Tracker tariffs vary half-hourly; this MVP averages.",
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ── 5. Gas tariff info ──────────────────────────────────────────────
  server.registerTool(
    "get_gas_tariff_info",
    {
      title: "Get current gas tariff",
      description:
        "Returns your current Octopus GAS tariff: product/tariff code, unit rate (p/kWh) and standing charge (p/day), VAT-inclusive. Gas is billed per kWh even though a SMETS2 meter measures m³.",
      inputSchema: {},
    },
    async () => {
      const account = await client.getAccount(env.OCTOPUS_ACCOUNT_NUMBER);
      const { tariffCode, productCode } = findActiveGasAgreement(account);
      const [rates, charges] = await Promise.all([
        client.getUnitRates(productCode, tariffCode, "gas"),
        client.getStandingCharges(productCode, tariffCode, "gas"),
      ]);
      const unitRate = rates.results[0] ?? null;
      const standingCharge = charges.results[0] ?? null;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                fuel: "gas",
                tariff_code: tariffCode,
                product_code: productCode,
                unit_rate_p_per_kwh: unitRate?.value_inc_vat ?? null,
                standing_charge_p_per_day: standingCharge?.value_inc_vat ?? null,
                rate_valid_from: unitRate?.valid_from ?? null,
                rate_valid_to: unitRate?.valid_to ?? null,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ── 6. Gas bill forecast ────────────────────────────────────────────
  server.registerTool(
    "get_gas_bill_forecast",
    {
      title: "Forecast current-period gas bill",
      description:
        "Projects GAS cost for a period: (kWh × unit rate) + (standing charge × days), VAT-inclusive. SMETS2 meters measure m³, converted to kWh with an assumed calorific value — so the £ is an ESTIMATE. Defaults to month-to-date. For ACTUAL issued bills use list_statements.",
      inputSchema: {
        period_from: isoString()
          .optional()
          .describe(
            "Start of window, ISO 8601 UTC. Default: start of current calendar month UTC.",
          ),
        period_to: isoString()
          .optional()
          .describe("End of window, ISO 8601 UTC. Default: now."),
        calorific_value: z
          .number()
          .min(20)
          .max(50)
          .optional()
          .describe("Calorific value (MJ/m³) for m³→kWh. Default 39.5."),
      },
    },
    async (input) => {
      const now = new Date();
      const periodFrom = input.period_from ?? startOfMonthUTC(now);
      const periodTo = input.period_to ?? now.toISOString();
      const cv = input.calorific_value ?? GAS_DEFAULT_CALORIFIC_VALUE;

      const account = await client.getAccount(env.OCTOPUS_ACCOUNT_NUMBER);
      const { mprn, serials } = findGasMeterPoint(account);
      const serial = await resolveActiveGasSerial(client, mprn, serials);
      const { tariffCode, productCode } = findActiveGasAgreement(account);

      const [consumption, rates, charges] = await Promise.all([
        client.getConsumption(
          mprn,
          serial,
          { periodFrom, periodTo, groupBy: "day", pageSize: 100 },
          "gas",
        ),
        client.getUnitRates(productCode, tariffCode, "gas"),
        client.getStandingCharges(productCode, tariffCode, "gas"),
      ]);

      const rawM3 = consumption.results.reduce((s, r) => s + r.consumption, 0);
      const kwh = m3ToKwh(rawM3, { calorificValue: cv });
      const unitRate = rates.results[0]?.value_inc_vat ?? 0; // p/kWh
      const standingCharge = charges.results[0]?.value_inc_vat ?? 0; // p/day
      const days = daysBetween(periodFrom, periodTo);
      const cost = energyCost({
        kwh,
        unitRateP: unitRate,
        standingChargeP: standingCharge,
        days,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                period_from: periodFrom,
                period_to: periodTo,
                days,
                total_m3: Number(rawM3.toFixed(3)),
                total_kwh: kwh,
                kwh_is_estimated: true,
                calorific_value_mj_per_m3: cv,
                unit_rate_p_per_kwh: unitRate,
                standing_charge_p_per_day: standingCharge,
                usage_cost_gbp: cost.usageCostGbp,
                standing_cost_gbp: cost.standingCostGbp,
                total_gbp: cost.totalGbp,
                tariff_code: tariffCode,
                note: "Gas £ is an ESTIMATE: m³→kWh uses an assumed calorific value and the forecast assumes a constant unit rate. Pass calorific_value to match your bill.",
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ── 7. Meter status ─────────────────────────────────────────────────
  server.registerTool(
    "get_meter_status",
    {
      title: "Meter reporting status",
      description:
        "Lists every electricity and gas meter on the account, when each last sent a reading, and whether it's currently reporting — useful to confirm a newly exchanged meter has started communicating.",
      inputSchema: {},
    },
    async () => {
      const account = await client.getAccount(env.OCTOPUS_ACCOUNT_NUMBER);
      const targets: {
        fuel: "electricity" | "gas";
        id: string;
        serial: string;
      }[] = [];
      for (const prop of account.properties) {
        for (const e of prop.electricity_meter_points ?? []) {
          const serials = (e.meters ?? [])
            .map((m) => m.serial_number)
            .filter(Boolean);
          for (const s of serials.length ? serials : [env.ELECTRICITY_SERIAL]) {
            targets.push({ fuel: "electricity", id: e.mpan, serial: s });
          }
        }
        for (const g of prop.gas_meter_points ?? []) {
          for (const m of g.meters ?? []) {
            targets.push({ fuel: "gas", id: g.mprn, serial: m.serial_number });
          }
        }
      }
      // Wide window so a retired meter still surfaces its LAST reading (→ "stale"
      // with a date) rather than looking like it never reported.
      const probes = await Promise.allSettled(
        targets.map((t) =>
          client.getConsumption(
            t.id,
            t.serial,
            { periodFrom: isoDaysAgo(400), pageSize: 1 },
            t.fuel,
          ),
        ),
      );
      const meters = targets.map((t, i) => {
        const p = probes[i];
        const latest =
          p.status === "fulfilled"
            ? (p.value.results[0]?.interval_start ?? null)
            : null;
        return { fuel: t.fuel, serial: t.serial, latest };
      });
      const out = shapeMeterStatus(meters, Date.now());
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
      };
    },
  );

  // ── 8. List products ────────────────────────────────────────────────
  server.registerTool(
    "list_products",
    {
      title: "List Octopus tariff products",
      description:
        "Lists Octopus energy products (tariffs) you could switch to — code, name, variable/fixed, green, tracker, term. Pass a product `code` to compare_tariffs to see its rates vs your current tariff.",
      inputSchema: {
        is_variable: z
          .boolean()
          .optional()
          .describe("Filter to variable (true) or fixed (false) tariffs."),
        is_green: z.boolean().optional().describe("Filter to green tariffs."),
        brand: z
          .string()
          .regex(/^[A-Z_]{1,40}$/)
          .optional()
          .describe("Brand filter (default OCTOPUS_ENERGY)."),
        page_size: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Max products to return. Default 30."),
      },
    },
    async (input) => {
      const data = await client.getProducts({
        isVariable: input.is_variable,
        isGreen: input.is_green,
        brand: input.brand ?? "OCTOPUS_ENERGY",
        pageSize: input.page_size ?? 30,
      });
      const products = data.results.map((p) => ({
        code: p.code,
        display_name: p.display_name,
        brand: p.brand,
        is_variable: p.is_variable,
        is_green: p.is_green,
        is_tracker: p.is_tracker,
        term_months: p.term,
        available_from: p.available_from,
        available_to: p.available_to,
      }));
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                count: data.count,
                returned: products.length,
                products,
                note: "Pass a product `code` to compare_tariffs to see its unit rate + standing charge against your current tariff.",
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // ── 9. Compare tariffs ──────────────────────────────────────────────
  server.registerTool(
    "compare_tariffs",
    {
      title: "Compare a tariff against your current one",
      description:
        "Compares the electricity + gas unit rate and standing charge of another Octopus product against your CURRENT tariff, for your region (direct-debit monthly, VAT-inclusive). Get product codes from list_products. Rate-only comparison — actual £ saving depends on your usage.",
      inputSchema: {
        product_code: z
          .string()
          .regex(/^[A-Za-z0-9-]{1,40}$/)
          .describe(
            "Product code to compare against (from list_products), e.g. AGILE-24-10-01.",
          ),
      },
    },
    async (input) => {
      const account = await client.getAccount(env.OCTOPUS_ACCOUNT_NUMBER);
      const elecAgr = findActiveAgreement(account, env.ELECTRICITY_MPAN);
      const region = parseTariffCode(elecAgr.tariffCode).region;
      const [currentDetail, altDetail] = await Promise.all([
        client.getProduct(elecAgr.productCode),
        client.getProduct(input.product_code),
      ]);
      const current = extractProductRates(currentDetail, region);
      const alt = extractProductRates(altDetail, region);
      const delta = (a?: number | null, b?: number | null) =>
        a != null && b != null ? Number((b - a).toFixed(4)) : null;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                region,
                current: {
                  product: currentDetail.code,
                  electricity: current.electricity,
                  gas: current.gas,
                },
                alternative: {
                  product: altDetail.code,
                  display_name: altDetail.display_name,
                  is_variable: altDetail.is_variable,
                  is_green: altDetail.is_green,
                  electricity: alt.electricity,
                  gas: alt.gas,
                },
                deltas_p: {
                  electricity_unit: delta(
                    current.electricity?.standard_unit_rate_inc_vat,
                    alt.electricity?.standard_unit_rate_inc_vat,
                  ),
                  electricity_standing: delta(
                    current.electricity?.standing_charge_inc_vat,
                    alt.electricity?.standing_charge_inc_vat,
                  ),
                  gas_unit: delta(
                    current.gas?.standard_unit_rate_inc_vat,
                    alt.gas?.standard_unit_rate_inc_vat,
                  ),
                  gas_standing: delta(
                    current.gas?.standing_charge_inc_vat,
                    alt.gas?.standing_charge_inc_vat,
                  ),
                },
                note: "Rates are p/kWh (unit) and p/day (standing), VAT-inclusive, direct-debit monthly, for your region. A NEGATIVE delta means the alternative is cheaper on that rate. Rate-only — actual £ saving depends on consumption (combine with get_annual_cost_estimate / consumption tools). A null rate means that fuel/region isn't offered on that product.",
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );
}

/**
 * Pick the active gas meter when an MPRN has multiple serials (meter
 * exchanges accumulate retired serials). The meter whose most recent reading
 * is newest wins; meters with no data sort to the back. A single-serial MPRN
 * short-circuits without a probe.
 */
export async function resolveActiveGasSerial(
  client: OctopusRestClient,
  mprn: string,
  serials: string[],
): Promise<string> {
  if (serials.length <= 1) return serials[0];
  // Probe every serial's latest reading concurrently; a meter exchange leaves
  // retired serials behind, so the meter whose newest reading is most recent
  // is the live one. Failed/empty probes sort to the back; if all fail we fall
  // back to the first serial.
  const probes = await Promise.allSettled(
    serials.map((serial) =>
      client.getConsumption(mprn, serial, { pageSize: 1 }, "gas"),
    ),
  );
  let best = serials[0];
  let bestTime = Number.NEGATIVE_INFINITY;
  probes.forEach((probe, i) => {
    if (probe.status !== "fulfilled") return;
    const newest = probe.value.results[0];
    const t = newest
      ? Date.parse(newest.interval_start)
      : Number.NEGATIVE_INFINITY;
    if (t > bestTime) {
      bestTime = t;
      best = serials[i];
    }
  });
  return best;
}

/**
 * Pure shaping of a gas consumption response into the tool's output contract.
 * Extracted so the unit/estimation branching is unit-testable without an MCP
 * server or the network. SMETS1 meters report kWh (no conversion); SMETS2
 * report m³ (kWh is ESTIMATED and flagged).
 */
export function shapeGasConsumption(
  data: ConsumptionResponse,
  ctx: {
    periodFrom: string;
    periodTo: string;
    groupBy: string;
    mprn: string;
    serial: string;
    unit?: "auto" | "m3" | "kwh";
    calorificValue?: number;
  },
): Record<string, unknown> {
  const rawTotal = data.results.reduce((s, r) => s + r.consumption, 0);
  const isKwhMeter = ctx.unit === "kwh";
  const unit = isKwhMeter ? "kWh" : "m³";
  const cv = ctx.calorificValue ?? GAS_DEFAULT_CALORIFIC_VALUE;

  const out: Record<string, unknown> = {
    period_from: ctx.periodFrom,
    period_to: ctx.periodTo,
    group_by: ctx.groupBy,
    mprn: ctx.mprn,
    meter_serial: ctx.serial,
    unit,
    unit_source:
      ctx.unit && ctx.unit !== "auto" ? `explicit_${ctx.unit}` : "assumed_m3",
    total_consumption_raw: Number(rawTotal.toFixed(3)),
    reading_count: data.results.length,
    total_count_in_range: data.count,
    readings: data.results,
  };

  if (isKwhMeter) {
    out.total_kwh = Number(rawTotal.toFixed(3));
    out.kwh_is_estimated = false;
  } else {
    out.total_m3 = Number(rawTotal.toFixed(3));
    out.total_kwh = m3ToKwh(rawTotal, { calorificValue: cv });
    out.kwh_is_estimated = true;
    out.calorific_value_mj_per_m3 = cv;
    out.volume_correction = GAS_VOLUME_CORRECTION;
  }

  if (data.results.length === 0) {
    out.note =
      "No settled gas readings in this window. A recently exchanged meter can take several days to start reporting, and smart reads settle with a 1–3 day lag.";
  } else if (!isKwhMeter) {
    out.note =
      "kWh is ESTIMATED from m³ using an assumed calorific value; pass calorific_value to match your bill exactly.";
  }

  return out;
}

/**
 * Pure classification of meter reporting status from each meter's most recent
 * reading. Extracted so the staleness buckets are unit-testable without the
 * network. `reporting` = ≤2 days, `lagging` = 3–7 (smart-read settlement lag),
 * `stale` = >7 (likely a retired meter), `no_data` = never reported.
 */
export function shapeMeterStatus(
  meters: { fuel: string; serial: string; latest: string | null }[],
  nowMs: number,
): Record<string, unknown> {
  const DAY = 86_400_000;
  const rows = meters.map((m) => {
    if (!m.latest) {
      return {
        fuel: m.fuel,
        serial: m.serial,
        last_reading_at: null,
        days_since_last_reading: null,
        status: "no_data",
      };
    }
    const days = Math.max(0, Math.floor((nowMs - Date.parse(m.latest)) / DAY));
    const status = days <= 2 ? "reporting" : days <= 7 ? "lagging" : "stale";
    return {
      fuel: m.fuel,
      serial: m.serial,
      last_reading_at: m.latest,
      days_since_last_reading: days,
      status,
    };
  });
  return {
    meters: rows,
    note: "status: reporting = read within 2 days; lagging = 3–7 days (settlement lag); stale = >7 days (often a retired meter); no_data = never reported (e.g. a new meter not yet commissioned, or a legacy meter).",
  };
}

/** Pull a region's direct-debit electricity + gas tariff rates from a product. */
export function extractProductRates(
  detail: ProductDetail,
  region: string,
): { electricity: RegionTariff | null; gas: RegionTariff | null } {
  const key = region.startsWith("_") ? region : `_${region}`;
  return {
    electricity:
      detail.single_register_electricity_tariffs?.[key]?.direct_debit_monthly ??
      null,
    gas: detail.single_register_gas_tariffs?.[key]?.direct_debit_monthly ?? null,
  };
}
