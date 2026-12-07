import { OAuthProvider } from "@cloudflare/workers-oauth-provider";

import { consoleLogger } from "./log.js";
import mcpHandler from "./mcp/handler.js";
import defaultHandler from "./oauth/authorize.js";
import type { Env } from "./types.js";

/**
 * Composition root for the OAuth 2.1 protected Octopus Energy MCP server.
 *
 * Library owns:
 *   - GET  /.well-known/oauth-authorization-server  (RFC 8414)
 *   - GET  /.well-known/oauth-protected-resource    (RFC 9728)
 *   - POST /oauth/token                              (issuance + refresh)
 *   - POST /oauth/register                           (RFC 7591 DCR)
 *
 * defaultHandler owns:
 *   - GET  /authorize?admin=...                      (consent screen)
 *   - POST /authorize?admin=...                      (complete consent)
 *   - GET  /                                         (public health check)
 *
 * apiHandler (/mcp) owns MCP Streamable HTTP after OAuth validation.
 *
 * Security posture:
 *   - allowPlainPKCE: false  → S256 PKCE required (RFC 7636)
 *   - accessTokenTTL: 1h, refreshTokenTTL: 365d
 *   - Admin-gated /authorize prevents random clients attaching themselves
 *   - DCR endpoint rate-limited at 10/min/IP (DCR_RATELIMIT binding)
 */
const provider = new OAuthProvider({
  apiRoute: "/mcp",
  apiHandler: mcpHandler,
  defaultHandler: {
    fetch: (req, env, ctx) => defaultHandler.fetch(req, env, ctx),
  },

  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",

  scopesSupported: ["octopus.read"],
  allowImplicitFlow: false,
  allowPlainPKCE: false,
  disallowPublicClientRegistration: false,

  accessTokenTTL: 3600,
  refreshTokenTTL: 365 * 24 * 3600, // 365d (was 30d) — match freeagent/hmrc; avoid lapse from disuse
  clientRegistrationTTL: 90 * 24 * 3600,
});

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    // Rate-limit DCR (POST /oauth/register). RFC 7591 leaves this endpoint
    // unauthenticated; without a limit, OAUTH_KV can be flooded with junk
    // client registrations from a single IP.
    if (request.method === "POST" && url.pathname === "/oauth/register") {
      const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
      try {
        const { success } = await env.DCR_RATELIMIT.limit({ key: ip });
        if (!success) {
          consoleLogger.warn(`/oauth/register rate-limited for ip=${ip}`);
          return new Response(
            JSON.stringify({
              error: "rate_limit_exceeded",
              error_description: "Too many registration requests. Wait 60s.",
            }),
            {
              status: 429,
              headers: {
                "Content-Type": "application/json",
                "Retry-After": "60",
              },
            },
          );
        }
      } catch (err) {
        // Fail-open on rate-limit binding errors. The library still
        // validates the DCR payload; failing closed would block legitimate
        // clients during a CF infrastructure blip.
        consoleLogger.error(
          `DCR_RATELIMIT error (failing open): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const response = await provider.fetch(request, env, ctx);

    // Apply security headers to ALL responses.
    const headers = new Headers(response.headers);
    headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains; preload",
    );
    headers.set("X-Content-Type-Options", "nosniff");
    if (!headers.has("Referrer-Policy")) {
      headers.set("Referrer-Policy", "no-referrer");
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
