/**
 * Octopus Energy REST API client (api.octopus.energy/v1/...).
 *
 * Uses HTTP Basic auth: API key as username, empty password. Sister to
 * `kraken.ts` (GraphQL). Errors are sanitised via `sanitisedFetch` — the
 * upstream response body never leaves this module.
 */
import { sanitisedFetch } from "../http.js";
import type {
  Account,
  ConsumptionResponse,
  ProductDetail,
  ProductsListResponse,
  RateOrChargeResponse,
} from "../types.js";

const BASE = "https://api.octopus.energy/v1";

export class OctopusRestClient {
  private authHeader: string;

  constructor(apiKey: string) {
    this.authHeader = "Basic " + btoa(apiKey + ":");
  }

  private async get<T>(
    path: string,
    label: string,
    params?: Record<string, string | number | undefined>,
  ): Promise<T> {
    const url = new URL(BASE + path);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== "") {
          url.searchParams.set(k, String(v));
        }
      }
    }
    // `label` is a STATIC string, never the interpolated path — the
    // consumption path embeds MPAN + meter serial (PII) and a thrown
    // error reaches the MCP client / LLM context. (security-auditor I-2)
    const res = await sanitisedFetch(
      url.toString(),
      {
        headers: {
          Authorization: this.authHeader,
          Accept: "application/json",
        },
      },
      label,
    );
    return (await res.json()) as T;
  }

  getConsumption(
    mpxn: string,
    serial: string,
    opts: {
      periodFrom?: string;
      periodTo?: string;
      groupBy?: "hour" | "day" | "week" | "month" | "quarter";
      pageSize?: number;
      orderBy?: "period" | "-period";
    } = {},
    meterPointType: "electricity" | "gas" = "electricity",
  ): Promise<ConsumptionResponse> {
    // `mpxn` is the MPAN (electricity) or MPRN (gas). The path segment is
    // chosen from a closed union — never interpolated from caller input — so
    // the static error `label` below stays a constant (security-auditor I-2).
    const segment =
      meterPointType === "gas"
        ? "gas-meter-points"
        : "electricity-meter-points";
    return this.get<ConsumptionResponse>(
      `/${segment}/${mpxn}/meters/${serial}/consumption/`,
      "Octopus REST consumption",
      {
        period_from: opts.periodFrom,
        period_to: opts.periodTo,
        group_by: opts.groupBy,
        page_size: opts.pageSize ?? 100,
        order_by: opts.orderBy ?? "-period",
      },
    );
  }

  getAccount(accountNumber: string): Promise<Account> {
    return this.get<Account>(`/accounts/${accountNumber}/`, "Octopus REST account");
  }

  getUnitRates(
    productCode: string,
    tariffCode: string,
    fuel: "electricity" | "gas" = "electricity",
  ): Promise<RateOrChargeResponse> {
    const seg = fuel === "gas" ? "gas-tariffs" : "electricity-tariffs";
    return this.get<RateOrChargeResponse>(
      `/products/${productCode}/${seg}/${tariffCode}/standard-unit-rates/`,
      "Octopus REST unit-rates",
      { page_size: 1 },
    );
  }

  getStandingCharges(
    productCode: string,
    tariffCode: string,
    fuel: "electricity" | "gas" = "electricity",
  ): Promise<RateOrChargeResponse> {
    const seg = fuel === "gas" ? "gas-tariffs" : "electricity-tariffs";
    return this.get<RateOrChargeResponse>(
      `/products/${productCode}/${seg}/${tariffCode}/standing-charges/`,
      "Octopus REST standing-charges",
      { page_size: 1 },
    );
  }

  getProducts(params: {
    isVariable?: boolean;
    isGreen?: boolean;
    brand?: string;
    pageSize?: number;
  }): Promise<ProductsListResponse> {
    return this.get<ProductsListResponse>("/products/", "Octopus REST products", {
      is_variable: params.isVariable === undefined ? undefined : String(params.isVariable),
      is_green: params.isGreen === undefined ? undefined : String(params.isGreen),
      brand: params.brand,
      page_size: params.pageSize ?? 50,
    });
  }

  // `code` must be validated by the caller (alphanumeric + dashes) — it is
  // interpolated into the path. The static error label is preserved.
  getProduct(code: string): Promise<ProductDetail> {
    return this.get<ProductDetail>(`/products/${code}/`, "Octopus REST product");
  }
}
