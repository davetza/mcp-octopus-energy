/**
 * Admin-secret gate for /authorize.
 *
 * The OAuth flow's /authorize endpoint is reachable by anyone on the public
 * internet (it's advertised by /.well-known/oauth-authorization-server). The
 * pre-shared ADMIN_SECRET is appended as ?admin=<secret> and constant-time
 * compared at the top of the consent flow. Without it, the flow renders a
 * static instruction page and never calls completeAuthorization().
 *
 * Pattern adopted verbatim from freeagent-mcp (single-tenant precedent).
 */
export function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function checkAdminSecret(provided: string | null, expected: string): boolean {
  if (!provided || !expected) return false;
  return constantTimeStringEqual(provided, expected);
}

/**
 * Strip the `admin` query parameter from a URL before it can be logged.
 * Cloudflare observability logs URLs verbatim; admin= must be redacted.
 * Case-insensitive walk handles ?ADMIN=<secret> variants.
 */
export function redactAdminParam(urlString: string): string {
  try {
    const u = new URL(urlString);
    const keysToRedact: string[] = [];
    u.searchParams.forEach((_value, key) => {
      if (key.toLowerCase() === "admin") keysToRedact.push(key);
    });
    for (const key of keysToRedact) {
      u.searchParams.set(key, "<redacted>");
    }
    return u.toString();
  } catch {
    return urlString.replace(/([?&])([Aa][Dd][Mm][Ii][Nn])=[^&]+/g, "$1$2=<redacted>");
  }
}
