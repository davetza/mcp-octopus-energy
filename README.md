# mcp-octopus-energy

> I built this for myself and I run it every day. The code is here as a reference. Hostnames, IDs and email addresses are placeholders, so set your own before you deploy.

Read-only MCP server wrapping the [Octopus Energy](https://octopus.energy/) REST API and Kraken GraphQL API. Deployed as an OAuth 2.1 protected Cloudflare Worker at `https://octopus-mcp.example.com/mcp`.

Single-tenant. Simpler than the freeagent-mcp sister project: no inner upstream OAuth dance -- Octopus uses a static API key stored as a Wrangler secret.

## Tools

### REST tools (consumption + tariff)

| Tool | What it returns | Defaults |
|---|---|---|
| `get_electricity_consumption` | kWh readings from your smart meter, summed to the requested granularity | Last 7 days, grouped by day, page_size 100 |
| `get_gas_consumption` | Gas usage from your smart meter; MPRN + active meter auto-discovered from the account. SMETS1 reports kWh, SMETS2 reports m³ (with an estimated kWh). | Last 7 days, grouped by day, page_size 100 |
| `get_tariff_info` | Current **electricity** product/tariff code, unit rate (p/kWh), standing charge (p/day) -- all VAT-inclusive | No parameters |
| `get_bill_forecast` | Projected **electricity** cost for a window: (kWh x unit rate) + (standing charge x days), in pence and GBP | Month-to-date |
| `get_gas_tariff_info` | Current **gas** product/tariff code, unit rate (p/kWh), standing charge (p/day) -- VAT-inclusive. Gas is billed per kWh even though a SMETS2 meter measures m³. | No parameters |
| `get_gas_bill_forecast` | Projected **gas** cost for a window: (estimated kWh x unit rate) + (standing charge x days), in pence and GBP. kWh is estimated from m³ via calorific value. | Month-to-date |
| `get_meter_status` | Per-meter reporting status for every electricity and gas meter on the account: `reporting` / `lagging` / `stale` / `no_data`, plus last reading timestamp | No parameters |
| `list_products` | Octopus tariff products available to browse or switch to: code, name, variable/fixed, green, tracker, term. Filter by `is_variable`, `is_green`, `brand`. | page_size 30, brand OCTOPUS_ENERGY |
| `compare_tariffs` | Compares another product's electricity + gas unit rate and standing charge against your current tariff, for your region (direct-debit monthly, VAT-inclusive). Rate-only -- actual £ saving depends on usage. | Requires `product_code` |

`get_electricity_consumption` and `get_gas_consumption` share four common params: `period_from`, `period_to` (ISO 8601 UTC), `group_by` (`hour` | `day` | `week` | `month` | `quarter`), and `page_size` (1--25000). `get_bill_forecast` and `get_gas_bill_forecast` each accept `period_from` and `period_to`.

`list_products` and `compare_tariffs` work together: call `list_products` to find a product code, then pass it to `compare_tariffs` to see the per-region unit rate and standing charge delta vs your current tariff. The comparison is rate-only -- actual £ saving requires multiplying the delta by your consumption (use `get_annual_cost_estimate` or the consumption tools for that). A null rate in the delta means that fuel or region is not offered on the alternative product.

`get_tariff_info` and `get_bill_forecast` are **electricity-only**. The gas equivalents -- `get_gas_tariff_info` and `get_gas_bill_forecast` -- are separate tools that auto-discover the gas tariff from the account rather than using the `ELECTRICITY_MPAN`/`ELECTRICITY_SERIAL` secrets.

`get_gas_bill_forecast` also accepts:

| Parameter | Type | Default | Purpose |
|---|---|---|---|
| `calorific_value` | number (20--50) | `39.5` MJ/m³ | Override to match the calorific value printed on your gas bill; affects the m³→kWh estimate and therefore the forecast £ |

`get_gas_consumption` also accepts:

| Parameter | Type | Default | Purpose |
|---|---|---|---|
| `unit` | `auto` \| `m3` \| `kwh` | `auto` (assumes m³) | Set to `kwh` for an older SMETS1 meter that reports in kWh natively |
| `calorific_value` | number (20--50) | `39.5` MJ/m³ | Override to match the calorific value printed on your gas bill |
| `meter_serial` | string (alphanumeric) | auto (most recent reading) | Pin to a specific serial when an MPRN has several meters. Must be one of the account's own serials. |

**Units & estimation caveat:** SMETS2 meters (most modern installs) report **m³**; SMETS1 meters report **kWh**. The response always includes `unit` and `unit_source`. For m³ meters `total_kwh` is also returned as `m³ × 1.02264 × calorific_value ÷ 3.6` with `kwh_is_estimated: true` — pass `calorific_value` to match your bill exactly (the 39.5 MJ/m³ default is a UK average).

**Auto-discovery:** the tool calls `GET /accounts/{account_number}/`, walks `gas_meter_points` for the MPRN, and — when a meter exchange has left several serials — probes each concurrently and picks the one with the most recent reading. No gas MPRN/serial secrets are needed.

### Kraken GraphQL tools (billing + payments)

| Tool | What it returns | Defaults |
|---|---|---|
| `list_statements` | Issued statements: period, gross/net/VAT charges, credits, opening/closing balance, payment due date. Newest first. | Last 12 months |
| `get_statement_detail` | Line-item transactions for one statement (e.g. "Electricity £141.15 = £134.43 + £6.72 VAT") | Requires `statement_id` |
| `get_account_balance` | Current account balance in pence | No parameters |
| `list_payments` | Direct Debit history: amount, date, type, status | Last 12 months |
| `get_next_payment` | Direct Debit setup (fixed vs variable, amount, day) plus a forecast of upcoming collections when Kraken can produce one | No parameters |
| `list_transactions` | Full account ledger -- every charge, credit, payment, and refund with the running balance after each entry. Newest first. | Last 12 months |
| `get_annual_cost_estimate` | Trailing-12-month actual cost: sum of issued statement charges minus credits. Links the official annual-statement PDF. | No parameters |
| `get_octoplus` | Octoplus rewards enrollment status (`enrollmentStatus`, `isLoyaltyPointsUser`). The Octopoints **balance** is unavailable with an account-scoped API token -- check the Octopus app for points. | No parameters |
| `get_carbon_intensity` | Projected regional grid carbon intensity (gCO₂/kWh) in half-hourly slots for your billing postcode: full forecast, greenest upcoming slot, average, current index. Most useful on a time-of-use tariff (Agile, Tracker) to shift flexible load. | No parameters |

`list_statements` and `list_payments` accept `months_back` (default 12) and an optional `cursor` for pagination. Both return `next_cursor`, `has_more`, and `truncated` fields -- `truncated` is set when a response would exceed 500 records and has been cut short.

**Balance sign convention:** `get_account_balance` returns a signed integer. **Negative = you owe money** (will be collected by Direct Debit). **Positive = you are in credit.** This matches Octopus's own convention but is the opposite of what most people expect -- document this clearly in any downstream use.

**`get_statement_detail` gotcha:** the Kraken `bill(id:)` field returns null in practice even with a valid statement ID. The implementation works around this by querying the `bills()` connection and filtering client-side. This is an undocumented Kraken API behaviour; do not attempt to simplify `get_statement_detail` to use `bill(id:)` directly.

**`get_next_payment` -- variable DD:** `is_variable: true` means each Direct Debit collection equals that month's statement balance rather than a fixed amount. In that case `payment_amount_gbp` is null and Kraken frequently cannot produce a forward payment forecast, so `next_payments` will be empty. Use `get_account_balance` (what you currently owe) as the best proxy for the next amount to be collected.

**`get_annual_cost_estimate` -- actuals, not a projection:** the figure is the trailing-12-month sum of *issued statements* (charges minus credits). It is backward-looking. Octopus's own official annual statement (a PDF with annual kWh) is linked in the `official_annual_statement` field of the response when available -- it is a separate Kraken document and may cover a different 12-month window.

Example queries Claude can answer with these tools:

- "How many kWh did I use last week?"
- "How much gas did I use last week?"
- "What is my current unit rate and standing charge?"
- "What's my electricity bill looking like so far this month?"
- "What's my gas bill forecast for this month?"
- "What is my current gas unit rate and standing charge?"
- "How much did I spend on electricity in April?"
- "Show me my last three statements."
- "What are the line items on my January statement?"
- "Am I in credit or do I owe money right now?"
- "What Direct Debits has Octopus taken in the last six months?"
- "When is my next Direct Debit and how much will it be?"
- "Show me my full transaction ledger for the last three months."
- "What did I spend on energy in the last year?"
- "Show me the Octopus tariffs available to switch to."
- "Compare the Agile tariff rates against what I'm paying now."
- "Am I enrolled in Octoplus rewards?"
- "When is the grid greenest in my area today?"

## Architecture

```
Claude (Code / Web / iOS)
        |
        | 1. Discovers /.well-known/oauth-authorization-server
        | 2. Registers via POST /oauth/register  (RFC 7591 DCR, rate-limited)
        | 3. Redirects browser to GET /authorize?admin=<ADMIN_SECRET>&...
        |    -- browser lands on consent screen; operator clicks Approve
        | 4. POST /oauth/token  -- code exchange -> access token (1h) + refresh token (30d)
        |
        | 5. POST /mcp  Authorization: Bearer <issued_token>
        v
  Cloudflare Worker (octopus-mcp.example.com)
        |
        | Library validates token, calls apiHandler
        v
  mcp/handler.ts  -- McpServer + WebStandardStreamableHTTPServerTransport
        |              JSON response mode, stateless (no Durable Objects)
        v
  tools/index.ts  -- registerTools()
        |
        +-- tools/rest-tools.ts -- get_electricity_consumption, get_gas_consumption,
        |                          get_tariff_info, get_bill_forecast,
        |                          get_gas_tariff_info, get_gas_bill_forecast,
        |                          get_meter_status, list_products,
        |                          compare_tariffs
        |         |
        |         v
        |   octopus/rest.ts -- OctopusRestClient -> api.octopus.energy/v1
        |
        +-- tools/kraken-tools.ts -- list_statements, get_statement_detail,
                                     get_account_balance, list_payments,
                                     get_next_payment, list_transactions,
                                     get_annual_cost_estimate, get_octoplus,
                                     get_carbon_intensity
                  |
                  v
            octopus/kraken.ts -- OctopusKrakenClient -> api.octopus.energy/v1/graphql/
                  |
                  v
            octopus/queries.ts  -- GraphQL query strings: adds GET_OCTOPLUS,
            |                      GET_POSTCODE, GET_CARBON_INTENSITY
            octopus/parsing.ts  -- response normalisation (unchanged)
```

### Dual-transport design

The server uses two separate Octopus API surfaces:

- **REST** (`api.octopus.energy/v1`) -- consumption readings, tariff agreements, and unit rate/standing charge schedules. These endpoints are account-level and meter-level; they require MPAN + serial number.
- **Kraken GraphQL** (`api.octopus.energy/v1/graphql/`) -- billing statements, payments, and account balance. These are exposed only through the Kraken graph. The REST API has no equivalent.

Both transports authenticate with the same `OCTOPUS_API_KEY`. The GraphQL transport also requires a short-lived JWT (see Kraken JWT caching below).

### Source files

```
src/
├── index.ts              Composition root. Constructs OAuthProvider, applies DCR
│                         rate-limit, adds HSTS + security headers.
├── types.ts              Env type (bindings + secrets), shared response shapes.
├── http.ts               Shared fetch wrapper used by both REST and Kraken clients.
├── log.ts                console.log logger.
├── html.ts               Generic HTML response helpers (error pages).
├── money.ts              gbp() pence→pounds; m3ToKwh() gas m³→kWh (+ CV constants);
│                         energyCost() shared bill-forecast helper (usage + standing).
├── octopus/
│   ├── rest.ts           OctopusRestClient: getConsumption (electricity + gas),
│   │                     getAccount, getUnitRates/getStandingCharges (fuel-aware:
│   │                     electricity-tariffs or gas-tariffs path chosen by fuel arg).
│   ├── kraken.ts         OctopusKrakenClient: obtainKrakenToken + generic query()
│   │                     wrapper. JWT obtained via mutation, cached in KV (55 min)
│   │                     + in-isolate L1. All Kraken tools call query() directly.
│   ├── queries.ts        GraphQL query strings: LIST_STATEMENTS, LIST_STATEMENTS_WITH_TX,
│   │                     GET_BALANCE, LIST_PAYMENTS, LIST_PAYMENT_SCHEDULES,
│   │                     GET_PAYMENT_FORECAST, LIST_TRANSACTIONS,
│   │                     LIST_ANNUAL_STATEMENTS, GET_OCTOPLUS, GET_POSTCODE,
│   │                     GET_CARBON_INTENSITY, OBTAIN_TOKEN.
│   └── parsing.ts        Pure helpers: parseTariffCode, findActiveAgreement,
│                         findActiveGasAgreement, findGasMeterPoint. No network;
│                         unit-tested.
├── tools/
│   ├── rest-tools.ts     Registers the 9 REST MCP tools. shapeGasConsumption,
│   │                     shapeMeterStatus, resolveActiveGasSerial, and
│   │                     extractProductRates helpers (exported, unit-tested).
│   ├── kraken-tools.ts   Registers the 9 Kraken MCP tools. summariseCarbon
│   │                     helper (exported, unit-tested).
│   └── index.ts          Re-exports registerTools(), calls both registration functions.
├── oauth/
│   ├── authorize.ts      Hono app: GET/POST /authorize (admin-gated consent), GET / (health).
│   ├── adminGate.ts      Constant-time admin secret check + URL log redaction.
│   └── consent.ts        HTML pages: admin-required instruction + consent screen.
└── mcp/
    └── handler.ts        POST /mcp: creates McpServer + stateless transport, calls registerTools.
```

`@cloudflare/workers-oauth-provider` owns `/.well-known/*`, `/oauth/token`, and `/oauth/register`. The app owns `/authorize` and `/mcp`.

### Kraken JWT caching

The Kraken GraphQL API requires a short-lived JWT rather than the raw API key. The JWT is obtained by calling `obtainKrakenToken` (a GraphQL mutation) with the `OCTOPUS_API_KEY`.

Caching strategy (two-tier):

1. **OAUTH_KV** (KV namespace, key `"kraken-jwt"`, TTL 55 minutes) -- persists across Worker isolate restarts and across concurrent requests. Prevents repeated token mints from multiple in-flight requests.
2. **In-isolate L1** (module-level variable) -- avoids a KV read on every tool call within the same isolate lifetime.

No new secret is required; the JWT is derived from `OCTOPUS_API_KEY`. If the API key is rotated, any cached JWT keeps working until its TTL expires, then the client re-mints automatically.

## Setup

### Prerequisites

- Node.js 20+
- Wrangler v4 (`npm install -g wrangler` or use `npx`)
- A Cloudflare account with the Worker and KV namespace already configured (see wrangler.toml)

### First-time deployment

```bash
git clone <repo>
cd octopus-mcp-worker
npm install

npx wrangler login

# If deploying to a fresh account (KV namespace not yet created):
npx wrangler kv namespace create OAUTH_KV
# Paste the returned namespace ID into wrangler.toml under [[kv_namespaces]].

# Set secrets (prompted for value each time):
npx wrangler secret put OCTOPUS_API_KEY        # sk_live_... from octopus.energy/developer
npx wrangler secret put OCTOPUS_ACCOUNT_NUMBER # A-XXXXXXXX from your account page
npx wrangler secret put ELECTRICITY_MPAN       # 13-digit MPAN on your bill
npx wrangler secret put ELECTRICITY_SERIAL     # Meter serial number
npx wrangler secret put ADMIN_SECRET           # openssl rand -hex 32  (save to ~/.cloudflare/)
npx wrangler secret put STATE_SIGNING_SECRET   # openssl rand -hex 32

npx wrangler deploy
```

### Local development

Copy `.dev.vars.example` to `.dev.vars`, fill in real values, then:

```bash
npm run dev   # wrangler dev
```

`.dev.vars` is gitignored. Never commit it.

## Adding to Claude clients

### Claude Code (HTTP MCP)

```bash
claude mcp add --transport http octopus-energy https://octopus-mcp.example.com/mcp
```

On first use Claude Code will detect the 401, open a browser to `/authorize`, and start the OAuth flow. When the browser lands on the "admin secret required" page, append `&admin=<ADMIN_SECRET>` to the URL bar and reload. You will see the consent screen -- click Approve.

### claude.ai connector

1. Settings -> Integrations -> Add custom integration.
2. URL: `https://octopus-mcp.example.com/mcp`
3. Leave OAuth Client ID and Secret blank (DCR is automatic).
4. On first connection your browser is redirected to `/authorize`. Append `&admin=<ADMIN_SECRET>` to the URL and reload, then click Approve.

The admin secret gates the consent screen. Without it the page shows a static instruction and never calls `completeAuthorization()`. The same URL works for all MCP clients.

## Secrets reference

| Secret | Purpose | How to find it |
|---|---|---|
| `OCTOPUS_API_KEY` | Authenticates all Octopus API calls: REST (HTTP Basic) and Kraken JWT mint | octopus.energy/dashboard/developer-settings |
| `OCTOPUS_ACCOUNT_NUMBER` | Identifies your account for tariff/agreement lookups and Kraken queries | octopus.energy/dashboard -> Account number (A-XXXXXXXX) |
| `ELECTRICITY_MPAN` | 13-digit meter point reference for consumption queries | Your electricity bill or octopus.energy/dashboard |
| `ELECTRICITY_SERIAL` | Meter serial number paired with MPAN | Same sources |
| Gas (MPRN / serial) | **Not a secret — not required.** Auto-discovered at runtime from `OCTOPUS_ACCOUNT_NUMBER` via the account endpoint, so a meter exchange needs no reconfiguration. | -- |
| `ADMIN_SECRET` | Gates `/authorize` -- whoever has this can attach new OAuth clients | Generated by you; store at `~/.cloudflare/octopus-mcp-admin.txt` |
| `STATE_SIGNING_SECRET` | HMAC key reserved for future signed state. Currently unused at runtime. | Generated by you (`openssl rand -hex 32`) |

## Operations

### Logs

```bash
npx wrangler tail
```

The admin secret is redacted from all log lines by `oauth/adminGate.ts`.

### Redeploy

```bash
npm run deploy   # alias for npx wrangler deploy
```

### Rotating ADMIN_SECRET

Rotate if the secret is suspected seen (e.g. visible in a screen recording):

```bash
NEW=$(openssl rand -hex 32)
echo "$NEW" > ~/.cloudflare/octopus-mcp-admin.txt
chmod 600 ~/.cloudflare/octopus-mcp-admin.txt
printf '%s' "$NEW" | npx wrangler secret put ADMIN_SECRET
unset NEW
```

No deploy required -- secrets are read at request time. All OAuth tokens already issued to clients remain valid; only the ability to attach new clients changes.

### Rotating OCTOPUS_API_KEY

```bash
printf '%s' "<new-key>" | npx wrangler secret put OCTOPUS_API_KEY
npx wrangler deploy
```

After the key is rotated the cached Kraken JWT (OAUTH_KV key `"kraken-jwt"`) will remain valid until its TTL expires (up to 55 minutes), then the Worker will re-mint a new one automatically using the updated key. No manual KV cleanup is needed.

### Revoking all issued OAuth clients (panic button)

Wipe OAUTH_KV to invalidate all tokens and registered clients. Clients will re-register automatically on next connection; you re-approve each through the admin gate.

```bash
# Get namespace ID from wrangler.toml, then:
npx wrangler kv key list --namespace-id=<OAUTH_KV_ID> | \
  jq -r '.[].name' | \
  xargs -I {} npx wrangler kv key delete --namespace-id=<OAUTH_KV_ID> "{}"
```

Note: this also deletes the cached Kraken JWT (`"kraken-jwt"`), which will be re-minted on the next GraphQL tool call.

## What is not included

- **Agile / Tracker half-hourly optimisation** -- `get_bill_forecast` and `get_gas_bill_forecast` average the current unit rate across the period. For Agile tariffs this is approximate. Half-hourly rate-aware forecasting is out of scope.
- **Octopoints balance** -- `get_octoplus` reports enrollment status only. The loyalty points balance (`loyaltyPointsBalance`) requires a user-scoped token rather than an account API key; Kraken returns "Unauthorized" with the static API key used here. Use the Octopus app to check your points. Note: the Kraken Octoplus API is scheduled for change/removal around Aug 2026.
- **Saving Sessions event detail** -- Octopus's Demand Flexibility Service / Saving Sessions are accessible through Kraken but the event-participation and reward endpoints are deprecated or subject to change; they are intentionally not included to avoid building on an unstable surface.
- **Per-client scopes** -- single tenant, single scope (`octopus.read`). All approved clients get full read access.
- **Server-sent events / resource subscriptions** -- transport is JSON response mode (one POST = one JSON response). SSE would require a different transport and likely Durable Objects.
