/**
 * MCP Server Settings Persistence
 *
 * Registry of external MCP servers the entity connects to as a client.
 * Stored in `.psycheros/mcp-servers.json`. Tool opt-ins ride each server
 * entry (the custom-tools pattern: dynamic tools are governed where
 * they're listed — Settings > Plugins > MCP).
 */

import { join } from "@std/path";

/** Server id slug — doubles as the tool namespace (mcp_<id>_<tool>). */
export const MCP_SERVER_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface McpStdioTransport {
  type: "stdio";
  command: string;
  args?: string[];
  /** Extra env vars for the spawned process (user-chosen). */
  env?: Record<string, string>;
}

export interface McpHttpTransport {
  type: "http";
  url: string;
  /** Auth headers etc., sent with every request. */
  headers?: Record<string, string>;
}

export type McpServerTransport = McpStdioTransport | McpHttpTransport;

export interface McpServerConfig {
  id: string;
  name: string;
  enabled: boolean;
  transport: McpServerTransport;
  /**
   * Per-tool opt-in, keyed by the tool name as the SERVER names it.
   * Absent = off. Applied to the current tool list at registration time.
   */
  tools: Record<string, boolean>;
}

export interface McpServersSettings {
  servers: McpServerConfig[];
}

export function getDefaultMcpServersSettings(): McpServersSettings {
  return { servers: [] };
}

export async function loadMcpServersSettings(
  dataRoot: string,
): Promise<McpServersSettings> {
  const settingsPath = join(dataRoot, ".psycheros", "mcp-servers.json");
  try {
    const text = await Deno.readTextFile(settingsPath);
    const saved = JSON.parse(text) as Partial<McpServersSettings>;
    const servers = (saved.servers ?? []).filter(
      (s): s is McpServerConfig =>
        !!s && typeof s.id === "string" && !!s.transport &&
        (s.transport.type === "stdio" || s.transport.type === "http"),
    );
    return { servers: servers.map((s) => ({ ...s, tools: s.tools ?? {} })) };
  } catch {
    return getDefaultMcpServersSettings();
  }
}

export async function saveMcpServersSettings(
  dataRoot: string,
  settings: McpServersSettings,
): Promise<void> {
  const dir = join(dataRoot, ".psycheros");
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(
    join(dir, "mcp-servers.json"),
    JSON.stringify(settings, null, 2) + "\n",
  );
}

/** The wire name for a server tool: `mcp_<server-id>_<tool-name>`, with
 * characters outside the function-name alphabet sanitized. */
export function mcpToolWireName(serverId: string, toolName: string): string {
  const safeTool = toolName.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `mcp_${serverId}_${safeTool}`;
}
