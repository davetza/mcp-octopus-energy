/**
 * Octopus Kraken GraphQL documents + matching TS result types.
 * Fragment shapes follow the canonical UK Kraken schema (cross-checked
 * against marco-sparko and the HomeAssistant-OctopusEnergy integration).
 *
 * All money fields are INTEGER PENCE. Convert to pounds only at the tool
 * boundary (kraken-tools.ts), never here.
 *
 * `account.bills` returns the BillInterface union (StatementType /
 * InvoiceType / PeriodBasedDocumentType). We select interface fields on
 * every node and StatementType-specific fields via an inline fragment;
 * non-statement nodes return null/undefined for the fragment fields, so
 * the tool layer filters on `billType === "STATEMENT"`.
 */

export const GRAPHQL_URL = "https://api.octopus.energy/v1/graphql/";

// ─── Auth ───────────────────────────────────────────────────────────
export const OBTAIN_TOKEN = /* GraphQL */ `
mutation ObtainToken($apiKey: String!) {
  obtainKrakenToken(input: { APIKey: $apiKey }) { token }
}`;

export interface ObtainTokenResult {
  obtainKrakenToken: { token: string } | null;
}

// ─── Shared money shapes ────────────────────────────────────────────
export interface ChargeTotals {
  netTotal: number; // pence
  grossTotal: number;
  taxTotal: number;
}

export interface TxAmounts {
  net: number; // pence
  tax: number;
  gross: number;
}

export interface PageInfo {
  endCursor: string | null;
  hasNextPage: boolean;
}

// ─── Statements (account.bills) ─────────────────────────────────────
export interface StatementNode {
  id: string;
  billType: string;
  fromDate: string;
  toDate: string;
  issuedDate: string;
  // StatementType fragment fields — present only when billType === STATEMENT
  openingBalance?: number; // pence
  closingBalance?: number;
  paymentDueDate?: string | null;
  status?: string | null;
  totalCharges?: ChargeTotals | null;
  totalCredits?: ChargeTotals | null;
}

export interface BillsResult {
  account: {
    bills: {
      pageInfo: PageInfo;
      edges: { node: StatementNode }[];
    };
  } | null;
}

export const LIST_STATEMENTS = /* GraphQL */ `
query ListStatements($accountNumber: String!, $first: Int!, $after: String) {
  account(accountNumber: $accountNumber) {
    bills(first: $first, after: $after) {
      pageInfo { endCursor hasNextPage }
      edges {
        node {
          id billType fromDate toDate issuedDate
          ... on StatementType {
            openingBalance
            closingBalance
            paymentDueDate
            status
            totalCharges { netTotal grossTotal taxTotal }
            totalCredits { netTotal grossTotal taxTotal }
          }
        }
      }
    }
  }
}`;

// ─── Statement detail (bills + transactions, filtered client-side) ──
export interface TransactionNode {
  id: string;
  title: string | null;
  postedDate: string | null;
  amounts: TxAmounts | null;
  isReversed: boolean;
}

export interface StatementWithTxNode extends StatementNode {
  transactions?: {
    edges: { node: TransactionNode }[];
  };
}

export interface BillsWithTxResult {
  account: {
    bills: {
      pageInfo: PageInfo;
      edges: { node: StatementWithTxNode }[];
    };
  } | null;
}

export const LIST_STATEMENTS_WITH_TX = /* GraphQL */ `
query ListStatementsWithTx($accountNumber: String!, $first: Int!, $after: String) {
  account(accountNumber: $accountNumber) {
    bills(first: $first, after: $after) {
      pageInfo { endCursor hasNextPage }
      edges {
        node {
          id billType fromDate toDate issuedDate
          ... on StatementType {
            openingBalance
            closingBalance
            paymentDueDate
            status
            totalCharges { netTotal grossTotal taxTotal }
            totalCredits { netTotal grossTotal taxTotal }
            transactions(first: 100) {
              edges {
                node { id title postedDate amounts { net tax gross } isReversed }
              }
            }
          }
        }
      }
    }
  }
}`;

// ─── Account balance ────────────────────────────────────────────────
export interface BalanceResult {
  account: { balance: number } | null; // pence
}

export const GET_BALANCE = /* GraphQL */ `
query Balance($accountNumber: String!) {
  account(accountNumber: $accountNumber) { balance }
}`;

// ─── Payments ───────────────────────────────────────────────────────
export interface PaymentNode {
  id: string;
  amount: number; // pence
  paymentDate: string | null;
  reference: string | null;
  transactionType: string | null;
  status: string | null;
}

export interface PaymentsResult {
  account: {
    payments: {
      pageInfo: PageInfo;
      edges: { node: PaymentNode }[];
    };
  } | null;
}

export const LIST_PAYMENTS = /* GraphQL */ `
query ListPayments($accountNumber: String!, $first: Int!, $after: String) {
  account(accountNumber: $accountNumber) {
    payments(first: $first, after: $after) {
      pageInfo { endCursor hasNextPage }
      edges {
        node { id amount paymentDate reference transactionType status }
      }
    }
  }
}`;

// ─── Payment schedule (Direct Debit setup) ──────────────────────────
export interface PaymentScheduleNode {
  id: string;
  paymentAmount: number; // pence (0 when variable)
  paymentDay: number | null;
  paymentFrequency: string | null;
  paymentFrequencyMultiplier: number | null;
  isVariablePaymentAmount: boolean;
  validFrom: string | null;
  validTo: string | null;
  totalDebtAmount: number | null; // pence
}

export interface PaymentSchedulesResult {
  account: {
    paymentSchedules: { edges: { node: PaymentScheduleNode }[] };
  } | null;
}

export const LIST_PAYMENT_SCHEDULES = /* GraphQL */ `
query PaymentSchedules($accountNumber: String!) {
  account(accountNumber: $accountNumber) {
    paymentSchedules(first: 10) {
      edges { node {
        id paymentAmount paymentDay paymentFrequency paymentFrequencyMultiplier
        isVariablePaymentAmount validFrom validTo totalDebtAmount
      } }
    }
  }
}`;

// ─── Payment forecast (upcoming collections) ────────────────────────
export interface PaymentForecastNode {
  paymentNumber: number | null;
  date: string | null;
  amount: number; // pence
  method: string | null;
}

export interface PaymentForecastResult {
  account: {
    paginatedPaymentForecast: { edges: { node: PaymentForecastNode }[] };
  } | null;
}

export const GET_PAYMENT_FORECAST = /* GraphQL */ `
query PaymentForecast($accountNumber: String!, $first: Int!) {
  account(accountNumber: $accountNumber) {
    paginatedPaymentForecast(first: $first) {
      edges { node { paymentNumber date amount method } }
    }
  }
}`;

// ─── Transaction ledger (account.transactions) ──────────────────────
export interface LedgerTransactionNode {
  __typename: string; // Charge | Credit | Payment | Refund
  id: string;
  postedDate: string | null;
  title: string | null;
  amount: number; // pence (positive magnitude; direction is __typename)
  balanceCarriedForward: number; // pence (running balance)
  isHeld: boolean;
  note: string | null;
}

export interface TransactionsResult {
  account: {
    transactions: {
      pageInfo: PageInfo;
      edges: { node: LedgerTransactionNode }[];
    };
  } | null;
}

export const LIST_TRANSACTIONS = /* GraphQL */ `
query ListTransactions($accountNumber: String!, $first: Int!, $after: String) {
  account(accountNumber: $accountNumber) {
    transactions(first: $first, after: $after) {
      pageInfo { endCursor hasNextPage }
      edges { node {
        __typename id postedDate title amount balanceCarriedForward isHeld note
      } }
    }
  }
}`;

// ─── Annual statements (period + PDF only; no queryable £/kWh) ───────
export interface AnnualStatementNode {
  periodStartsAt: string | null;
  periodEndsAt: string | null;
  pdfUrl: string | null;
}

export interface AnnualStatementsResult {
  account: {
    annualStatements: { edges: { node: AnnualStatementNode }[] };
  } | null;
}

export const LIST_ANNUAL_STATEMENTS = /* GraphQL */ `
query AnnualStatements($accountNumber: String!, $first: Int!) {
  account(accountNumber: $accountNumber) {
    annualStatements(first: $first) {
      edges { node { periodStartsAt periodEndsAt pdfUrl } }
    }
  }
}`;

// ─── Octoplus + Octopoints ──────────────────────────────────────────
// Note: loyaltyPointsBalance (the Octopoints balance) returns "Unauthorized"
// with an account-scoped API key — it needs a user-scoped token — so this tool
// only reports Octoplus enrollment, not the points balance.
export interface OctoplusResult {
  octoplusAccountInfo: {
    enrollmentStatus: string | null;
    isLoyaltyPointsUser: boolean | null;
  } | null;
}

export const GET_OCTOPLUS = /* GraphQL */ `
query Octoplus($accountNumber: String!) {
  octoplusAccountInfo(accountNumber: $accountNumber) {
    enrollmentStatus
    isLoyaltyPointsUser
  }
}`;

// ─── Account postcode (for carbon-intensity lookup) ─────────────────
export interface PostcodeResult {
  account: { billingAddressPostcode: string | null } | null;
}

export const GET_POSTCODE = /* GraphQL */ `
query Postcode($accountNumber: String!) {
  account(accountNumber: $accountNumber) { billingAddressPostcode }
}`;

// ─── Projected regional carbon intensity (greenness) ────────────────
export interface CarbonIntensityPoint {
  periodStart: string;
  value: number; // gCO2/kWh
  index: string; // VERY_LOW | LOW | MODERATE | HIGH | VERY_HIGH
}

export interface CarbonIntensityResult {
  getProjectedRegionalCarbonIntensity: {
    projectedRegionalCarbonIntensity: CarbonIntensityPoint[];
  } | null;
}

export const GET_CARBON_INTENSITY = /* GraphQL */ `
query CarbonIntensity($postcode: String!) {
  getProjectedRegionalCarbonIntensity(postcode: $postcode) {
    projectedRegionalCarbonIntensity { periodStart value index }
  }
}`;
