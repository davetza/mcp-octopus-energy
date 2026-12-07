import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";

import { errorPage } from "../html.js";
import { consoleLogger } from "../log.js";
import type { Env } from "../types.js";
import { checkAdminSecret, redactAdminParam } from "./adminGate.js";
import { adminRequiredPage, consentPage } from "./consent.js";

/**
 * defaultHandler for @cloudflare/workers-oauth-provider.
 *
 * The library routes:
 *   - GET  /authorize  → consent screen (admin-gated)
 *   - POST /authorize  → completeAuthorization (admin-gated)
 *   - Anything else    → 404 from this handler
 *
 * The library itself owns:
 *   - GET  /.well-known/oauth-authorization-server   (RFC 8414)
 *   - GET  /.well-known/oauth-protected-resource     (RFC 9728)
 *   - POST /oauth/token
 *   - POST /oauth/register                            (RFC 7591 DCR)
 *
 * Anything matching apiRoute (/mcp) bypasses this handler entirely.
 *
 * Simpler than freeagent-mcp: no inner upstream OAuth — Octopus uses a
 * static API key stored as a Wrangler secret.
 */
interface ExtendedEnv extends Env {
  OAUTH_PROVIDER: OAuthHelpers;
}

const app = new Hono<{ Bindings: ExtendedEnv }>();

// ─── GET /authorize — render consent screen (admin-gated) ───
app.get("/authorize", async (c) => {
  const url = new URL(c.req.url);
  const adminProvided = url.searchParams.get("admin");
  const adminCorrect = checkAdminSecret(adminProvided, c.env.ADMIN_SECRET);

  consoleLogger.info(
    `GET /authorize from ${c.req.header("cf-connecting-ip") ?? "?"} url=${redactAdminParam(c.req.url)}`,
  );

  if (!adminCorrect) {
    return adminRequiredPage(c.req.url);
  }

  let authRequest;
  try {
    authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    consoleLogger.warn(`parseAuthRequest failed: ${redactAdminParam(message)}`);
    return errorPage(
      400,
      "Invalid OAuth Request",
      "The OAuth authorization request could not be parsed. Re-initiate from your MCP client.",
    );
  }

  const client = await c.env.OAUTH_PROVIDER.lookupClient(authRequest.clientId);
  if (!client) {
    return errorPage(
      400,
      "Unknown Client",
      `No registered OAuth client with id ${authRequest.clientId}.`,
    );
  }

  return consentPage({
    client,
    scope: authRequest.scope ?? [],
    adminSecret: adminProvided!,
    requestUrl: c.req.url,
  });
});

// ─── POST /authorize — complete consent (admin-gated) ───
app.post("/authorize", async (c) => {
  const form = await c.req.formData().catch(() => new FormData());
  const adminFromForm = (form.get("admin") as string | null) ?? null;
  const adminFromQuery = new URL(c.req.url).searchParams.get("admin");
  const adminProvided = adminFromForm ?? adminFromQuery;
  const adminCorrect = checkAdminSecret(adminProvided, c.env.ADMIN_SECRET);

  if (!adminCorrect) {
    consoleLogger.warn(`POST /authorize without valid admin secret — refused`);
    return adminRequiredPage(c.req.url);
  }

  let authRequest;
  try {
    authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    consoleLogger.warn(`POST parseAuthRequest failed: ${redactAdminParam(message)}`);
    return errorPage(
      400,
      "Invalid OAuth Request",
      "The OAuth authorization request could not be parsed. Re-initiate from your MCP client.",
    );
  }

  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request: authRequest,
    userId: "david",
    metadata: {
      issued_at: new Date().toISOString(),
      client_name: (await c.env.OAUTH_PROVIDER.lookupClient(authRequest.clientId))?.clientName,
    },
    scope: authRequest.scope ?? ["octopus.read"],
    props: { tenant: "david" },
  });

  consoleLogger.info(
    `Consent approved for client=${authRequest.clientId} → redirecting to ${new URL(redirectTo).origin}/...`,
  );

  return Response.redirect(redirectTo, 302);
});

// ─── GET / — public health check / endpoint listing ───
app.get("/", (c) =>
  c.text(
    "octopus-mcp (OAuth 2.1 protected)\n" +
      "Endpoints:\n" +
      "  POST /mcp                                      — MCP Streamable HTTP (requires OAuth bearer)\n" +
      "  GET  /authorize?admin=...                      — Consent screen (admin-gated)\n" +
      "  POST /authorize?admin=...                      — Approve client (admin-gated)\n" +
      "  GET  /.well-known/oauth-authorization-server   — RFC 8414 metadata (library)\n" +
      "  GET  /.well-known/oauth-protected-resource     — RFC 9728 metadata (library)\n" +
      "  POST /oauth/token                              — Token endpoint (library)\n" +
      "  POST /oauth/register                           — Dynamic Client Registration (library, rate-limited)\n",
    200,
  ),
);

app.all("*", (c) => c.text("Not found", 404));

export default app;
