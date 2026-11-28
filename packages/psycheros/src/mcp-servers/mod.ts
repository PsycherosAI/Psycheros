/**
 * MCP Servers — the entity as a client of external MCP servers.
 * Settings, connection manager, and the tool bridge. docs/design/mcp-servers.md.
 */

export {
  getDefaultMcpServersSettings,
  loadMcpServersSettings,
  MCP_SERVER_ID_RE,
  type McpHttpTransport,
  type McpServerConfig,
  type McpServersSettings,
  type McpServerTransport,
  type McpStdioTransport,
  mcpToolWireName,
  saveMcpServersSettings,
} from "./settings.ts";

export {
  getMcpServerManager,
  McpServerManager,
  type McpServerState,
  type McpServerStatus,
} from "./manager.ts";

export { buildMcpTools, syncMcpTools } from "./tools.ts";
