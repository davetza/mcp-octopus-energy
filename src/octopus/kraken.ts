/**
 * Octopus Kraken GraphQL client (api.octopus.energy/v1/graphql/).
 *
 * Auth: a short-lived JWT (1-hour TTL) minted from the stable API key via
 * the obtainKrakenToken mutation. The JWT is sent in the Authorization
 * header as the RAW token — NO "Bearer " prefix (Kraken convention; using
 * Bearer fails).
 *
 * JWT cache: two tiers.
 *   L1 — module-level, survives across KrakenClient instances within one
 *        Worker isolate. Fast path, no I/O.
 *   L2 — OAUTH_KV, cross-isolate source of truth, 55-min TTL (5-min safety
 *        buffer under the 60-min JWT expiry).
 * A single-isolate in-flight promise collapses concurrent mints (e.g. the
 * LLM firing several Kraken tools in parallel) into one network call.
 * Cross-isolate races are accepted: re-minting from the API key is
 * idempotent, so a double-mint wastes one request, never corrupts state.
 */
import {
  GRAPHQL_URL,
  OBTAIN_TOKEN,
  type ObtainTokenResult,
} from "./queries.js";

const KV_KEY = "kraken-jwt";
const JWT_TTL_MS = 55 * 60 * 1000; // 55 min
const JWT_TTL_S = 55 * 60;

interface CachedJwt {
  token: string;
  expiresAt: number; // epoch ms
}

// Module-level L1 cache + in-flight collapse. Lives until isolate eviction.
let l1: CachedJwt | null = null;
let inFlight: Promise<string> | null = null;

// Matches "Signature has expired", "Authentication failed", "token", etc.
const AUTH_ERROR = /expire|signature|authenticat|token|unauthor|jwt/i;

interface GraphQLError {
  message: string;
}

interface GraphQLResponse<T> {
  data?: T | null;
  errors?: GraphQLError[];
}

export class KrakenClient {
  constructor(
    private apiKey: string,
    private kv: KVNamespace,
  ) {}

  async query<T>(
    doc: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    let token = await this.getJwt();
    let body = await this.post<T>(doc, variables, token);

    // Auth failure mid-call (rotated key, clock skew). The TTL buffer makes
    // this rare, but invalidate caches and retry exactly once.
    if (body.errors?.some((e) => AUTH_ERROR.test(e.message))) {
      l1 = null;
      await this.kv.delete(KV_KEY).catch(() => {});
      token = await this.getJwt();
      body = await this.post<T>(doc, variables, token);
    }

    if (body.errors && body.errors.length > 0) {
      // Whitelist message only. Kraken error extensions/path can carry
      // token fragments or request echoes — never surface those.
      throw new Error(`Kraken GraphQL: ${body.errors[0].message}`);
    }
    if (body.data == null) {
      throw new Error("Kraken GraphQL: empty response");
    }
    return body.data;
  }

  private async post<T>(
    doc: string,
    variables: Record<string, unknown>,
    token: string,
  ): Promise<GraphQLResponse<T>> {
    const res = await fetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: token, // raw JWT — no Bearer prefix
      },
      body: JSON.stringify({ query: doc, variables }),
    });
    // Transport-level failure (5xx, etc.). Don't leak the body.
    if (!res.ok && res.status !== 401) {
      await res.body?.cancel();
      throw new Error(`Kraken GraphQL transport ${res.status}`);
    }
    return (await res.json()) as GraphQLResponse<T>;
  }

  private async getJwt(): Promise<string> {
    const now = Date.now();
    if (l1 && l1.expiresAt > now) return l1.token;
    if (!inFlight) {
      inFlight = this.loadOrMint(now).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  private async loadOrMint(now: number): Promise<string> {
    // L2 (KV) check
    const cached = (await this.kv
      .get(KV_KEY, "json")
      .catch(() => null)) as CachedJwt | null;
    if (cached && cached.expiresAt > now) {
      l1 = cached;
      return cached.token;
    }
    // Mint fresh
    const token = await this.mint();
    const rec: CachedJwt = { token, expiresAt: now + JWT_TTL_MS };
    l1 = rec;
    await this.kv
      .put(KV_KEY, JSON.stringify(rec), { expirationTtl: JWT_TTL_S })
      .catch(() => {}); // KV write failure is non-fatal; L1 still serves
    return token;
  }

  private async mint(): Promise<string> {
    const res = await fetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: OBTAIN_TOKEN,
        variables: { apiKey: this.apiKey },
      }),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`Kraken token mint failed: HTTP ${res.status}`);
    }
    const body = (await res.json()) as GraphQLResponse<ObtainTokenResult>;
    const token = body.data?.obtainKrakenToken?.token;
    if (!token) {
      // Do not echo body.errors — could contain API-key-related detail.
      throw new Error("Kraken token mint failed: no token returned");
    }
    return token;
  }
}
