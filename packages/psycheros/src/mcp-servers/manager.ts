/**
 * MCP Server Manager
 *
 * Owns connections to EXTERNAL MCP servers (the entity as client —
 * villages, mail systems, anything speaking MCP). One SDK Client per
 * configured server, stdio or streamable-HTTP. Tools/resources/prompts
 * are cached at connect; tool registration into the live registry is
 * done by the caller (tools.ts) after applySettings settles.
 *
 * The entity-core MCP client is separate and untouched — external
 * servers add capabilities only; identity and memory stay canonical
 * (docs/design/mcp-servers.md).
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpServerConfig, McpServersSettings } from "./settings.ts";

const CONNECT_TIMEOUT_MS = 10_000;
const LIST_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 60_000;

export interface McpServerToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerResourceInfo {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpServerPromptInfo {
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}

export type McpServerStatus =
  | "disabled"
  | "connecting"
  | "connected"
  | "error";

export interface McpServerState {
  id: string;
  status: McpServerStatus;
  lastError?: string;
  tools: McpServerToolInfo[];
  resources: McpServerResourceInfo[];
  prompts: McpServerPromptInfo[];
}

interface Connection {
  client: Client;
  state: McpServerState;
}

function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${label} timed out after ${ms}ms`)),
        ms,
      )
    ),
  ]);
}

export class McpServerManager {
  private static instance: McpServerManager | null = null;

  static getInstance(): McpServerManager {
    if (!McpServerManager.instance) {
      McpServerManager.instance = new McpServerManager();
    }
    return McpServerManager.instance;
  }

  private connections = new Map<string, Connection>();
  private settings: McpServersSettings = { servers: [] };
  /** Called after applySettings settles — the caller re-syncs registry tools. */
  onToolsChanged: (() => void) | null = null;

  private makeTransport(cfg: McpServerConfig) {
    if (cfg.transport.type === "stdio") {
      // User-chosen env over a minimal system base — an MCP server is
      // trusted code the operator configured, but it still shouldn't
      // inherit the daemon's whole environment (keys included).
      const env: Record<string, string> = {};
      for (const key of ["PATH", "HOME", "TMPDIR"]) {
        const v = Deno.env.get(key);
        if (v) env[key] = v;
      }
      Object.assign(env, cfg.transport.env ?? {});
      return new StdioClientTransport({
        command: cfg.transport.command,
        args: cfg.transport.args ?? [],
        env,
      });
    }
    return new StreamableHTTPClientTransport(
      new URL(cfg.transport.url),
      { requestInit: { headers: cfg.transport.headers ?? {} } },
    );
  }

  private async connect(cfg: McpServerConfig): Promise<void> {
    const existing = this.connections.get(cfg.id);
    if (existing) {
      await this.disconnect(cfg.id);
    }
    this.connections.set(cfg.id, {
      client: null as unknown as Client,
      state: {
        id: cfg.id,
        status: "connecting",
        tools: [],
        resources: [],
        prompts: [],
      },
    });
    const client = new Client({ name: "psycheros", version: "1.0.0" });
    try {
      await withTimeout(
        client.connect(this.makeTransport(cfg)),
        CONNECT_TIMEOUT_MS,
        "Connect",
      );
      const [tools, resources, prompts] = await Promise.all([
        withTimeout(client.listTools(), LIST_TIMEOUT_MS, "listTools")
          .catch(() => ({ tools: [] })),
        withTimeout(client.listResources(), LIST_TIMEOUT_MS, "listResources")
          .catch(() => ({ resources: [] })),
        withTimeout(client.listPrompts(), LIST_TIMEOUT_MS, "listPrompts")
          .catch(() => ({ prompts: [] })),
      ]);
      this.connections.set(cfg.id, {
        client,
        state: {
          id: cfg.id,
          status: "connected",
          tools: (tools.tools ?? []) as McpServerToolInfo[],
          resources: (resources.resources ?? []) as McpServerResourceInfo[],
          prompts: (prompts.prompts ?? []) as McpServerPromptInfo[],
        },
      });
      console.log(
        `[MCP:servers] ${cfg.id} connected — ${
          this.connections.get(cfg.id)!.state.tools.length
        } tools, ` +
          `${
            this.connections.get(cfg.id)!.state.resources.length
          } resources, ` +
          `${this.connections.get(cfg.id)!.state.prompts.length} prompts`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[MCP:servers] ${cfg.id} failed to connect: ${msg}`);
      try {
        await client.close();
      } catch { /* already gone */ }
      this.connections.set(cfg.id, {
        client: null as unknown as Client,
        state: {
          id: cfg.id,
          status: "error",
          lastError: msg,
          tools: [],
          resources: [],
          prompts: [],
        },
      });
    }
  }

  private async disconnect(id: string): Promise<void> {
    const conn = this.connections.get(id);
    this.connections.delete(id);
    if (conn?.client) {
      try {
        await conn.client.close();
      } catch { /* already gone */ }
    }
  }

  /**
   * Apply new settings: connect added/enabled servers, disconnect
   * removed/disabled ones, keep everything else. Connects sequentially —
   * a stdio spawn storm on save helps nobody. Returns when all connection
   * attempts have settled, then fires onToolsChanged.
   */
  async applySettings(settings: McpServersSettings): Promise<void> {
    this.settings = settings;
    const wanted = new Map(
      settings.servers.filter((s) => s.enabled).map((s) => [s.id, s]),
    );
    for (const id of [...this.connections.keys()]) {
      if (!wanted.has(id)) await this.disconnect(id);
    }
    for (const cfg of wanted.values()) {
      const current = this.connections.get(cfg.id);
      // Reconnect when absent or errored; a healthy connection keeps its
      // cached lists (toggling a tool must not respawn the server).
      if (!current || current.state.status === "error") {
        await this.connect(cfg);
      }
    }
    this.onToolsChanged?.();
  }

  getServerConfig(id: string): McpServerConfig | undefined {
    return this.settings.servers.find((s) => s.id === id);
  }

  enabledConfigs(): McpServerConfig[] {
    return this.settings.servers.filter((s) => s.enabled);
  }

  states(): McpServerState[] {
    return this.settings.servers.map((s) =>
      this.connections.get(s.id)?.state ?? {
        id: s.id,
        status: s.enabled ? ("connecting" as const) : ("disabled" as const),
        tools: [],
        resources: [],
        prompts: [],
      }
    );
  }

  /** True when at least one server is enabled AND connected — gates the
   * gateway tools' registration. */
  hasConnectedServer(): boolean {
    return [...this.connections.values()].some((c) =>
      c.state.status === "connected"
    );
  }

  async callTool(
    serverId: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    const conn = this.connections.get(serverId);
    if (!conn || conn.state.status !== "connected" || !conn.client) {
      return `Error: MCP server "${serverId}" is not connected.`;
    }
    try {
      const result = await withTimeout(
        conn.client.callTool({ name, arguments: args }),
        CALL_TIMEOUT_MS,
        `Tool ${name}`,
      ) as {
        content?: Array<{ type: string; text?: string }>;
        isError?: boolean;
      };
      const text = (result.content ?? [])
        .filter((c) => c.type === "text" && c.text)
        .map((c) => c.text)
        .join("\n");
      const body = text || JSON.stringify(result);
      return result.isError ? body : body;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return `Error: MCP tool ${name} failed: ${msg}`;
    }
  }

  async listResources(
    serverId: string,
  ): Promise<McpServerResourceInfo[] | { error: string }> {
    const conn = this.connections.get(serverId);
    if (!conn?.client || conn.state.status !== "connected") {
      return { error: `MCP server "${serverId}" is not connected.` };
    }
    try {
      const r = await withTimeout(
        conn.client.listResources(),
        LIST_TIMEOUT_MS,
        "listResources",
      );
      return (r.resources ?? []) as McpServerResourceInfo[];
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async readResource(
    serverId: string,
    uri: string,
  ): Promise<string> {
    const conn = this.connections.get(serverId);
    if (!conn?.client || conn.state.status !== "connected") {
      return `Error: MCP server "${serverId}" is not connected.`;
    }
    try {
      const r = await withTimeout(
        conn.client.readResource({ uri }),
        CALL_TIMEOUT_MS,
        "readResource",
      ) as {
        contents?: Array<{ uri: string; text?: string; mimeType?: string }>;
      };
      const text = (r.contents ?? [])
        .map((c) => c.text ?? `[${c.mimeType ?? "binary"} content at ${c.uri}]`)
        .join("\n---\n");
      return text || "(empty resource)";
    } catch (error) {
      return `Error: reading ${uri} failed: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }
  }

  async listPrompts(
    serverId: string,
  ): Promise<McpServerPromptInfo[] | { error: string }> {
    const conn = this.connections.get(serverId);
    if (!conn?.client || conn.state.status !== "connected") {
      return { error: `MCP server "${serverId}" is not connected.` };
    }
    try {
      const r = await withTimeout(
        conn.client.listPrompts(),
        LIST_TIMEOUT_MS,
        "listPrompts",
      );
      return (r.prompts ?? []) as McpServerPromptInfo[];
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async runPrompt(
    serverId: string,
    name: string,
    args: Record<string, string>,
  ): Promise<string> {
    const conn = this.connections.get(serverId);
    if (!conn?.client || conn.state.status !== "connected") {
      return `Error: MCP server "${serverId}" is not connected.`;
    }
    try {
      const r = await withTimeout(
        conn.client.getPrompt({ name, arguments: args }),
        CALL_TIMEOUT_MS,
        "getPrompt",
      ) as {
        description?: string;
        messages?: Array<{ role: string; content: { text?: string } }>;
      };
      const parts: string[] = [];
      if (r.description) parts.push(r.description);
      for (const m of r.messages ?? []) {
        if (m.content?.text) parts.push(`[${m.role}] ${m.content.text}`);
      }
      return parts.join("\n") || "(empty prompt)";
    } catch (error) {
      return `Error: prompt ${name} failed: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }
  }

  /** One-off connection test (settings UI): connect, list everything,
   * disconnect. Does not touch live connections. */
  async probe(
    cfg: McpServerConfig,
  ): Promise<{
    ok: boolean;
    error?: string;
    tools: McpServerToolInfo[];
    resources: McpServerResourceInfo[];
    prompts: McpServerPromptInfo[];
  }> {
    const client = new Client({ name: "psycheros", version: "1.0.0" });
    try {
      await withTimeout(
        client.connect(this.makeTransport(cfg)),
        CONNECT_TIMEOUT_MS,
        "Connect",
      );
      const [tools, resources, prompts] = await Promise.all([
        withTimeout(client.listTools(), LIST_TIMEOUT_MS, "listTools")
          .catch(() => ({ tools: [] })),
        withTimeout(client.listResources(), LIST_TIMEOUT_MS, "listResources")
          .catch(() => ({ resources: [] })),
        withTimeout(client.listPrompts(), LIST_TIMEOUT_MS, "listPrompts")
          .catch(() => ({ prompts: [] })),
      ]);
      return {
        ok: true,
        tools: (tools.tools ?? []) as McpServerToolInfo[],
        resources: (resources.resources ?? []) as McpServerResourceInfo[],
        prompts: (prompts.prompts ?? []) as McpServerPromptInfo[],
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        tools: [],
        resources: [],
        prompts: [],
      };
    } finally {
      try {
        await client.close();
      } catch { /* already gone */ }
    }
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.connections.keys()]) {
      await this.disconnect(id);
    }
    this.onToolsChanged?.();
  }
}

export function getMcpServerManager(): McpServerManager {
  return McpServerManager.getInstance();
}
