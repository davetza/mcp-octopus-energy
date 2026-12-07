import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { registerTools } from "../tools/index.js";
import type { Env } from "../types.js";

/**
 * POST /mcp — the OAuth-protected MCP endpoint.
 *
 * The library validates the issued bearer BEFORE we are called. If we are
 * invoked, the token is valid.
 *
 * Stateless transport (sessionIdGenerator: undefined) + JSON response mode
 * (enableJsonResponse: true): one POST = one JSON response. No SSE,
 * no per-session state. Each request creates a fresh McpServer — cheap
 * because all our tools are stateless wrappers around the Octopus REST API.
 *
 * This pattern avoids Durable Objects entirely (free-tier friendly, simpler
 * wrangler config) and matches the freeagent-mcp precedent.
 */
export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const server = new McpServer({
      name: "octopus-energy",
      version: "0.1.0",
    });
    registerTools(server, env);

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
