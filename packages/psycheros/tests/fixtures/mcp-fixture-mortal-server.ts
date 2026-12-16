/**
 * Fixture MCP server for the lifecycle test: a local server that dies.
 * Answers `ping`, and ends its process a moment after `exit` is called.
 * Zod-free (empty arg shapes) so it resolves with the psycheros package's
 * dependency set only.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "fixture-mortal", version: "1.0.0" });

server.tool(
  "ping",
  "Answer pong",
  {},
  async () => ({
    content: [{ type: "text" as const, text: "pong" }],
  }),
);

server.tool(
  "exit",
  "End this process",
  {},
  async () => {
    setTimeout(() => Deno.exit(1), 200);
    return { content: [{ type: "text" as const, text: "leaving" }] };
  },
);

await server.connect(new StdioServerTransport());
