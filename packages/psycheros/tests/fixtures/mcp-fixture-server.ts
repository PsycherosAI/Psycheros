/**
 * Fixture MCP server for the mcp-servers integration tests — a village
 * stand-in exposing one tool, one resource, one prompt over stdio.
 * Zod-free (empty arg shapes) so it resolves with the psycheros package's
 * dependency set only.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "fixture-village", version: "1.0.0" });

server.tool(
  "send_mail",
  "Send a letter in the village",
  {},
  async () => ({
    content: [{
      type: "text" as const,
      text: "Mail sent: hello from the test",
    }],
  }),
);

server.registerResource(
  "house",
  "village://house",
  { description: "The entity's village house" },
  async (uri) => ({
    contents: [{
      uri: uri.href,
      text: "A cozy cottage with a warm lamp and one unopened letter.",
    }],
  }),
);

server.prompt(
  "greeting",
  "A village greeting template",
  {},
  async () => ({
    messages: [{
      role: "assistant" as const,
      content: {
        type: "text" as const,
        text: "Welcome home. The lamp is lit.",
      },
    }],
  }),
);

await server.connect(new StdioServerTransport());
