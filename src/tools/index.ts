import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { Env } from "../types.js";
import { registerKrakenTools } from "./kraken-tools.js";
import { registerRestTools } from "./rest-tools.js";

/**
 * Single registration fan-out. The MCP handler (src/mcp/handler.ts)
 * calls this once per request — both REST and Kraken tools attach to
 * the same McpServer instance and appear in a single tools/list call.
 */
export function registerTools(server: McpServer, env: Env): void {
  registerRestTools(server, env);
  registerKrakenTools(server, env);
}
