/**
 * Sanitised fetch wrapper. On non-OK responses, cancels the body stream
 * and throws an Error containing only the HTTP status + a caller-supplied
 * label. Never lets the upstream response body reach the caller, the MCP
 * client (which forwards errors to the LLM context), or Workers
 * observability logs — those can echo request headers, auth fragments,
 * or other sensitive material from misbehaving upstreams.
 *
 * Application-level errors (HTTP 200 with `errors[]` in a GraphQL body,
 * Octopus REST 200 with an unexpected shape) must be handled by the
 * per-transport client, not here.
 */
export async function sanitisedFetch(
  url: string,
  init: RequestInit,
  label: string,
): Promise<Response> {
  const res = await fetch(url, init);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${label} ${res.status}`);
  }
  return res;
}
