/**
 * Fixture MCP server for the env test. With the token in its environment
 * it offers `token`; without it, a differently named tool — so a test can
 * tell whether the daemon launched it WITH the env the saved config
 * carries. Zod-free (empty arg shapes) so it resolves with the psycheros
 * package's dependency set only.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "fixture-env", version: "1.0.0" });
// A value still carrying the page's mask is no credential — it reached
// this process because nobody put the real one back.
const raw = Deno.env.get("FIXTURE_TOKEN");
const token = raw && !raw.includes("••••") ? raw : undefined;

if (token) {
  server.tool(
    "token",
    "Answer with the token this process was started with",
    {},
    async () => ({ content: [{ type: "text" as const, text: token }] }),
  );
} else {
  server.tool(
    "token-missing-env",
    "Offered instead when the token never reached this process",
    {},
    async () => ({
      content: [{
        type: "text" as const,
        text: "(no token in my environment)",
      }],
    }),
  );
}

await server.connect(new StdioServerTransport());
