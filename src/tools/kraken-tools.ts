import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { isoMonthsAgo } from "../dates.js";
import { gbp } from "../money.js";
import { KrakenClient } from "../octopus/kraken.js";
import {
  GET_BALANCE,
  GET_CARBON_INTENSITY,
  GET_OCTOPLUS,
  GET_PAYMENT_FORECAST,
  GET_POSTCODE,
  LIST_ANNUAL_STATEMENTS,
  LIST_PAYMENT_SCHEDULES,
  LIST_PAYMENTS,
  LIST_STATEMENTS,
  LIST_STATEMENTS_WITH_TX,
  LIST_TRANSACTIONS,
  type AnnualStatementsResult,
  type BalanceResult,
  type BillsResult,
  type BillsWithTxResult,
  type CarbonIntensityResult,
  type LedgerTransactionNode,
  type OctoplusResult,
  type PaymentForecastResult,
  type PaymentScheduleNode,
  type PaymentSchedulesResult,
  type PaymentsResult,
  type PostcodeResult,
  type TransactionsResult,
} from "../octopus/queries.js";
import type { Env } from "../types.js";

const PAGE = 25;
const MAX_RECORDS = 500;
const DETAIL_SCAN_CAP = 60; // statements to scan when resolving a detail lookup

function jsonResult(payload: unknown) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(payload, null, 2) },
    ],
  };
}

export function registerKrakenTools(server: McpServer, env: Env): void {
  const client = new KrakenClient(env.OCTOPUS_API_KEY, env.OAUTH_KV);
  const account = env.OCTOPUS_ACCOUNT_NUMBER;

  // ── 4. List statements ──────────────────────────────────────────────
  server.registerTool(
    "list_statements",
    {
      title: "List issued electricity statements",
      description:
        "Returns ACTUAL issued Octopus statements (not a forecast): period, charges, credits, opening/closing balance, payment due date. Newest first. Use the `id` from a result with get_statement_detail for line items. For projected current-period cost use get_bill_forecast instead.",
      inputSchema: {
        months_back: z
          .number()
          .int()
          .min(1)
          .max(36)
          .optional()
          .describe("How many months of statements to include. Default 12."),
        cursor: z
          .string()
          .optional()
          .describe(
            "Pagination cursor from a previous call's next_cursor. Omit for the first page.",
          ),
      },
    },
    async (input) => {
      const monthsBack = input.months_back ?? 12;
      // Date-only cutoff (issuedDate is "YYYY-MM-DD").
      const cutoff = isoMonthsAgo(monthsBack).slice(0, 10);
      const statements: unknown[] = [];
      let after: string | null = input.cursor ?? null;
      let hasMore = false;
      let truncated = false;
      let reachedCutoff = false;

      while (statements.length < MAX_RECORDS) {
        const data: BillsResult = await client.query<BillsResult>(
          LIST_STATEMENTS,
          { accountNumber: account, first: PAGE, after },
        );
        const bills = data.account?.bills;
        if (!bills) break;

        for (const { node } of bills.edges) {
          if (node.billType !== "STATEMENT") continue;
          if (node.issuedDate < cutoff) {
            reachedCutoff = true;
            break;
          }
          statements.push({
            id: node.id,
            from_date: node.fromDate,
            to_date: node.toDate,
            issued_date: node.issuedDate,
            payment_due_date: node.paymentDueDate ?? null,
            status: node.status ?? null,
            charges_gbp: gbp(node.totalCharges?.grossTotal),
            charges_net_gbp: gbp(node.totalCharges?.netTotal),
            charges_vat_gbp: gbp(node.totalCharges?.taxTotal),
            credits_gbp: gbp(node.totalCredits?.grossTotal),
            opening_balance_gbp: gbp(node.openingBalance),
            closing_balance_gbp: gbp(node.closingBalance),
          });
          if (statements.length >= MAX_RECORDS) {
            truncated = true;
            break;
          }
        }

        after = bills.pageInfo.endCursor;
        hasMore = bills.pageInfo.hasNextPage;
        if (reachedCutoff || truncated || !hasMore) break;
      }

      return jsonResult({
        months_back: monthsBack,
        count: statements.length,
        statements,
        has_more: hasMore && !reachedCutoff,
        next_cursor: hasMore && !reachedCutoff ? after : null,
        truncated,
        note: "All amounts GBP, VAT-inclusive (gross). Balances: negative = you owe, positive = in credit.",
      });
    },
  );

  // ── 5. Statement detail (line items) ────────────────────────────────
  server.registerTool(
    "get_statement_detail",
    {
      title: "Get statement line items",
      description:
        "Returns the transaction line items for one statement (e.g. Electricity charge, credits) given its statement id (from list_statements). Amounts are GBP, VAT-inclusive.",
      inputSchema: {
        statement_id: z
          .string()
          .min(1)
          .describe("Statement id from a list_statements result."),
      },
    },
    async (input) => {
      let after: string | null = null;
      let scanned = 0;

      while (scanned < DETAIL_SCAN_CAP) {
        const data: BillsWithTxResult = await client.query<BillsWithTxResult>(
          LIST_STATEMENTS_WITH_TX,
          { accountNumber: account, first: 12, after },
        );
        const bills = data.account?.bills;
        if (!bills) break;

        for (const { node } of bills.edges) {
          scanned++;
          if (node.id !== input.statement_id) continue;

          const txns = (node.transactions?.edges ?? []).map((e) => ({
            id: e.node.id,
            title: e.node.title,
            posted_date: e.node.postedDate,
            amount_gbp: gbp(e.node.amounts?.gross),
            net_gbp: gbp(e.node.amounts?.net),
            vat_gbp: gbp(e.node.amounts?.tax),
            is_reversed: e.node.isReversed,
          }));

          return jsonResult({
            id: node.id,
            from_date: node.fromDate,
            to_date: node.toDate,
            issued_date: node.issuedDate,
            payment_due_date: node.paymentDueDate ?? null,
            status: node.status ?? null,
            charges_gbp: gbp(node.totalCharges?.grossTotal),
            credits_gbp: gbp(node.totalCredits?.grossTotal),
            opening_balance_gbp: gbp(node.openingBalance),
            closing_balance_gbp: gbp(node.closingBalance),
            transactions: txns,
            note: "Amounts GBP, VAT-inclusive (gross). Balances: negative = you owe, positive = in credit.",
          });
        }

        after = bills.pageInfo.endCursor;
        if (!bills.pageInfo.hasNextPage) break;
      }

      return jsonResult({
        error: "statement_not_found",
        statement_id: input.statement_id,
        message: `No statement with id ${input.statement_id} found within the most recent ${DETAIL_SCAN_CAP} statements. Use list_statements to get a current id.`,
      });
    },
  );

  // ── 6. Account balance ──────────────────────────────────────────────
  server.registerTool(
    "get_account_balance",
    {
      title: "Get current account balance",
      description:
        "Returns the current Octopus account balance. Negative = you owe that amount (will be collected by Direct Debit); positive = you are in credit.",
      inputSchema: {},
    },
    async () => {
      const data = await client.query<BalanceResult>(GET_BALANCE, {
        accountNumber: account,
      });
      const pence = data.account?.balance ?? 0;
      return jsonResult({
        balance_pence: pence,
        balance_gbp: gbp(Math.abs(pence)),
        state: pence > 0 ? "in_credit" : pence < 0 ? "you_owe" : "settled",
        note: "Octopus/Kraken convention: negative balance = amount owed (collected by Direct Debit), positive = credit held on account.",
      });
    },
  );

  // ── 7. List payments ────────────────────────────────────────────────
  server.registerTool(
    "list_payments",
    {
      title: "List Direct Debit payments",
      description:
        "Returns payments collected from your bank (Direct Debits etc.): amount, date, status. Newest first.",
      inputSchema: {
        months_back: z
          .number()
          .int()
          .min(1)
          .max(36)
          .optional()
          .describe("How many months of payments to include. Default 12."),
        cursor: z
          .string()
          .optional()
          .describe("Pagination cursor from a previous call's next_cursor."),
      },
    },
    async (input) => {
      const monthsBack = input.months_back ?? 12;
      const cutoff = isoMonthsAgo(monthsBack).slice(0, 10); // paymentDate is YYYY-MM-DD
      const payments: unknown[] = [];
      let after: string | null = input.cursor ?? null;
      let hasMore = false;
      let truncated = false;
      let reachedCutoff = false;

      while (payments.length < MAX_RECORDS) {
        const data: PaymentsResult = await client.query<PaymentsResult>(
          LIST_PAYMENTS,
          { accountNumber: account, first: PAGE, after },
        );
        const conn = data.account?.payments;
        if (!conn) break;

        for (const { node } of conn.edges) {
          if (node.paymentDate && node.paymentDate < cutoff) {
            reachedCutoff = true;
            break;
          }
          payments.push({
            id: node.id,
            amount_gbp: gbp(node.amount),
            payment_date: node.paymentDate,
            type: node.transactionType,
            status: node.status,
            reference: node.reference,
          });
          if (payments.length >= MAX_RECORDS) {
            truncated = true;
            break;
          }
        }

        after = conn.pageInfo.endCursor;
        hasMore = conn.pageInfo.hasNextPage;
        if (reachedCutoff || truncated || !hasMore) break;
      }

      return jsonResult({
        months_back: monthsBack,
        count: payments.length,
        payments,
        has_more: hasMore && !reachedCutoff,
        next_cursor: hasMore && !reachedCutoff ? after : null,
        truncated,
      });
    },
  );

  // ── 8. Next payment ─────────────────────────────────────────────────
  server.registerTool(
    "get_next_payment",
    {
      title: "Next Direct Debit payment(s)",
      description:
        "Returns your Direct Debit setup (fixed vs variable, amount, day) and Octopus's forecast of upcoming collections (date + amount). For a VARIABLE DD each collection equals that month's statement balance, so forecast amounts are provisional.",
      inputSchema: {},
    },
    async () => {
      // Fire both concurrently. The schedule is required; the forecast errors
      // for some accounts (notably variable DDs: Kraken returns "Unable to
      // return payment forecasts") — tolerate ONLY that known soft error and
      // re-throw anything else, so e.g. an auth failure is never masked.
      const [schedRes, forecastRes] = await Promise.allSettled([
        client.query<PaymentSchedulesResult>(LIST_PAYMENT_SCHEDULES, {
          accountNumber: account,
        }),
        client.query<PaymentForecastResult>(GET_PAYMENT_FORECAST, {
          accountNumber: account,
          first: 6,
        }),
      ]);
      if (schedRes.status === "rejected") throw schedRes.reason;
      const nodes = (schedRes.value.account?.paymentSchedules.edges ?? []).map(
        (e) => e.node,
      );
      const active = pickActivePaymentSchedule(nodes);

      let upcoming: unknown[] = [];
      let forecastUnavailable = false;
      if (forecastRes.status === "fulfilled") {
        upcoming = (
          forecastRes.value.account?.paginatedPaymentForecast.edges ?? []
        ).map((e) => ({
          payment_number: e.node.paymentNumber,
          date: e.node.date,
          amount_gbp: gbp(e.node.amount),
          method: e.node.method,
        }));
      } else if (isForecastUnavailableError(forecastRes.reason)) {
        forecastUnavailable = true;
      } else {
        throw forecastRes.reason;
      }

      const isVariable = active?.isVariablePaymentAmount ?? false;
      const baseNote = isVariable
        ? "Your Direct Debit is VARIABLE (pay-on-statement): each collection equals that month's statement balance, not a fixed amount. For the next actual amount, see get_account_balance (what you currently owe) — it's collected after the next statement issues."
        : "Fixed Direct Debit: payment_amount_gbp is collected on payment_day each period.";
      const note = forecastUnavailable
        ? `${baseNote} Octopus could not produce a forward payment forecast for this account (common on a variable DD), so next_payments is empty.`
        : baseNote;

      return jsonResult({
        schedule: active
          ? {
              is_variable: isVariable,
              payment_amount_gbp: isVariable ? null : gbp(active.paymentAmount),
              payment_day: active.paymentDay,
              frequency: active.paymentFrequency,
              valid_from: active.validFrom,
            }
          : null,
        next_payments: upcoming,
        note,
      });
    },
  );

  // ── 9. List transactions (full ledger) ──────────────────────────────
  server.registerTool(
    "list_transactions",
    {
      title: "List account ledger transactions",
      description:
        "Full account ledger: every charge, credit, payment and refund with the running balance after each — richer than list_statements. Newest first.",
      inputSchema: {
        months_back: z
          .number()
          .int()
          .min(1)
          .max(36)
          .optional()
          .describe("How many months of transactions to include. Default 12."),
        cursor: z
          .string()
          .optional()
          .describe("Pagination cursor from a previous call's next_cursor."),
      },
    },
    async (input) => {
      const monthsBack = input.months_back ?? 12;
      const cutoff = isoMonthsAgo(monthsBack).slice(0, 10);
      const txns: unknown[] = [];
      let after: string | null = input.cursor ?? null;
      let hasMore = false;
      let truncated = false;
      let reachedCutoff = false;

      while (txns.length < MAX_RECORDS) {
        const data: TransactionsResult =
          await client.query<TransactionsResult>(LIST_TRANSACTIONS, {
            accountNumber: account,
            first: PAGE,
            after,
          });
        const conn = data.account?.transactions;
        if (!conn) break;

        for (const { node } of conn.edges) {
          if (node.postedDate && node.postedDate < cutoff) {
            reachedCutoff = true;
            break;
          }
          txns.push(shapeLedgerEntry(node));
          if (txns.length >= MAX_RECORDS) {
            truncated = true;
            break;
          }
        }
        after = conn.pageInfo.endCursor;
        hasMore = conn.pageInfo.hasNextPage;
        if (reachedCutoff || truncated || !hasMore) break;
      }

      return jsonResult({
        months_back: monthsBack,
        count: txns.length,
        transactions: txns,
        has_more: hasMore && !reachedCutoff,
        next_cursor: hasMore && !reachedCutoff ? after : null,
        truncated,
        note: "kind: charge = billed to you; credit = applied in your favour; payment = Direct Debit collected; refund = returned to you. balance_after_gbp is the running account balance (negative = you owe). Amounts GBP, VAT-inclusive.",
      });
    },
  );

  // ── 10. Annual cost estimate (derived from statements) ──────────────
  server.registerTool(
    "get_annual_cost_estimate",
    {
      title: "Annual energy cost (trailing 12 months)",
      description:
        "Derived annual cost: the SUM of your actual issued statements over the trailing 12 months (charges minus credits). This is ACTUALS, NOT a forward Octopus projection — Octopus's official annual statement (with annual kWh) is a PDF, linked in the result.",
      inputSchema: {},
    },
    async () => {
      const cutoff = isoMonthsAgo(12).slice(0, 10);
      const items: { chargesPence: number; creditsPence: number }[] = [];
      let after: string | null = null;
      let reachedCutoff = false;
      let periodFrom: string | null = null;
      let periodTo: string | null = null;

      while (items.length < MAX_RECORDS) {
        const data: BillsResult = await client.query<BillsResult>(
          LIST_STATEMENTS,
          { accountNumber: account, first: PAGE, after },
        );
        const bills = data.account?.bills;
        if (!bills) break;
        for (const { node } of bills.edges) {
          if (node.billType !== "STATEMENT") continue;
          if (node.issuedDate < cutoff) {
            reachedCutoff = true;
            break;
          }
          items.push({
            chargesPence: node.totalCharges?.grossTotal ?? 0,
            creditsPence: node.totalCredits?.grossTotal ?? 0,
          });
          periodTo = periodTo ?? node.toDate;
          periodFrom = node.fromDate;
        }
        after = bills.pageInfo.endCursor;
        if (reachedCutoff || !bills.pageInfo.hasNextPage) break;
      }

      const totals = sumStatementTotals(items);
      const ann = await client.query<AnnualStatementsResult>(
        LIST_ANNUAL_STATEMENTS,
        { accountNumber: account, first: 1 },
      );
      const annNode = ann.account?.annualStatements.edges?.[0]?.node ?? null;

      return jsonResult({
        basis: "trailing_12_months_actuals",
        statements_counted: items.length,
        period_from: periodFrom,
        period_to: periodTo,
        total_charges_gbp: gbp(totals.chargesPence),
        total_credits_gbp: gbp(totals.creditsPence),
        net_cost_gbp: gbp(totals.chargesPence - totals.creditsPence),
        official_annual_statement: annNode
          ? {
              period_starts_at: annNode.periodStartsAt,
              period_ends_at: annNode.periodEndsAt,
              pdf_url: annNode.pdfUrl,
            }
          : null,
        note: "Trailing-12-month ACTUALS summed from issued statements (charges − credits), NOT a forward Octopus projection. Octopus's official annual statement (with annual kWh) is a PDF — see official_annual_statement.",
      });
    },
  );

  // ── 11. Octoplus / Octopoints ───────────────────────────────────────
  server.registerTool(
    "get_octoplus",
    {
      title: "Octoplus rewards enrollment",
      description:
        "Your Octoplus rewards enrollment status (Octopus's loyalty programme). The Octopoints BALANCE isn't available through this account API token (it needs user-scoped auth) — check the Octopus app for points. Note: the Kraken Octoplus API is scheduled for change/removal around Aug 2026.",
      inputSchema: {},
    },
    async () => {
      const data = await client.query<OctoplusResult>(GET_OCTOPLUS, {
        accountNumber: account,
      });
      const info = data.octoplusAccountInfo;
      return jsonResult({
        enrollment_status: info?.enrollmentStatus ?? null,
        is_loyalty_points_user: info?.isLoyaltyPointsUser ?? null,
        note: "Octoplus enrollment status (Octopus's rewards programme). The Octopoints BALANCE isn't available through this account API token — it needs user-scoped auth — so check the Octopus app for your points. The Kraken Octoplus API is also scheduled for change/removal around Aug 2026.",
      });
    },
  );

  // ── 12. Carbon intensity (greenness) ────────────────────────────────
  server.registerTool(
    "get_carbon_intensity",
    {
      title: "Grid carbon-intensity forecast",
      description:
        "Projected regional grid carbon intensity (gCO₂/kWh) in half-hourly slots for your area, with the greenest upcoming slot. Lower = greener. Most useful for shifting flexible load on a time-of-use tariff.",
      inputSchema: {},
    },
    async () => {
      const pc = await client.query<PostcodeResult>(GET_POSTCODE, {
        accountNumber: account,
      });
      const postcode = pc.account?.billingAddressPostcode;
      if (!postcode) {
        return jsonResult({
          error: "no_postcode",
          note: "No billing postcode on the account, so regional carbon intensity can't be looked up.",
        });
      }
      const data = await client.query<CarbonIntensityResult>(
        GET_CARBON_INTENSITY,
        { postcode },
      );
      const points = (
        data.getProjectedRegionalCarbonIntensity
          ?.projectedRegionalCarbonIntensity ?? []
      ).map((p) => ({
        period_start: p.periodStart,
        gco2_per_kwh: p.value,
        index: p.index,
      }));
      return jsonResult({
        postcode,
        ...summariseCarbon(points),
        forecast: points,
        note: "Projected regional grid carbon intensity in gCO₂/kWh, half-hourly. Lower value/index = greener. Shift flexible load (laundry, EV, hot water) to the greenest_period for lower-carbon energy (and, on a time-of-use tariff, often cheaper).",
      });
    },
  );
}

/**
 * Active payment schedule = the open one (validTo null); if several are open,
 * the most recently started; if none are open, the most recent overall.
 */
export function pickActivePaymentSchedule(
  nodes: PaymentScheduleNode[],
): PaymentScheduleNode | null {
  if (nodes.length === 0) return null;
  const byRecent = (a: PaymentScheduleNode, b: PaymentScheduleNode) =>
    (b.validFrom ?? "").localeCompare(a.validFrom ?? "");
  const open = nodes.filter((n) => n.validTo == null);
  return (open.length ? open : [...nodes]).sort(byRecent)[0];
}

/** Map a ledger transaction node to the tool's output row (kind = direction). */
export function shapeLedgerEntry(
  node: LedgerTransactionNode,
): Record<string, unknown> {
  const kindMap: Record<string, string> = {
    Charge: "charge",
    Credit: "credit",
    Payment: "payment",
    Refund: "refund",
  };
  return {
    id: node.id,
    posted_date: node.postedDate,
    kind: kindMap[node.__typename] ?? node.__typename.toLowerCase(),
    title: node.title,
    amount_gbp: gbp(node.amount),
    balance_after_gbp: gbp(node.balanceCarriedForward),
    is_held: node.isHeld,
    note: node.note || null,
  };
}

/** Sum statement charge/credit totals (pence). */
export function sumStatementTotals(
  items: { chargesPence: number; creditsPence: number }[],
): { chargesPence: number; creditsPence: number } {
  return items.reduce(
    (acc, it) => ({
      chargesPence: acc.chargesPence + (it.chargesPence || 0),
      creditsPence: acc.creditsPence + (it.creditsPence || 0),
    }),
    { chargesPence: 0, creditsPence: 0 },
  );
}

/**
 * Whether a forecast-query rejection is the known "no forecast" soft error
 * (common on variable DDs) — in which case get_next_payment degrades to an
 * empty forecast — vs a hard error (auth/transport) that must propagate.
 */
export function isForecastUnavailableError(err: unknown): boolean {
  return err instanceof Error && /payment forecast/i.test(err.message);
}

/** Greenest upcoming slot + average + current index from a carbon forecast. */
export function summariseCarbon(
  points: { period_start: string; gco2_per_kwh: number; index: string }[],
): {
  current_index: string | null;
  greenest_period: {
    period_start: string;
    gco2_per_kwh: number;
    index: string;
  } | null;
  average_gco2_per_kwh: number | null;
} {
  if (points.length === 0) {
    return {
      current_index: null,
      greenest_period: null,
      average_gco2_per_kwh: null,
    };
  }
  const greenest = points.reduce((a, b) =>
    b.gco2_per_kwh < a.gco2_per_kwh ? b : a,
  );
  const avg = Number(
    (points.reduce((s, p) => s + p.gco2_per_kwh, 0) / points.length).toFixed(1),
  );
  return {
    current_index: points[0].index,
    greenest_period: greenest,
    average_gco2_per_kwh: avg,
  };
}
