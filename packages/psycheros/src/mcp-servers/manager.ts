/**
 * MCP Server Manager
 *
 * Owns connections to EXTERNAL MCP servers (the entity as client —
 * villages, mail systems, anything speaking MCP). One SDK Client per
 * configured server, stdio or streamable-HTTP. Tools/resources/prompts
 * are cached at connect; tool registration into the live registry is
 * done by the caller (tools.ts) after applySettings settles.
 *
 * A connection is not expected to last: hosted servers forget their
 * sessions, local processes die. The cached lists stay what the entity
 * is offered, and a request the server refused at the door is sent once
 * more on a fresh session opened with the saved config.
 *
 * The entity-core MCP client is separate and untouched — external
 * servers add capabilities only; identity and memory stay canonical
 * (docs/design/mcp-servers.md).
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  McpServerConfig,
  McpServersSettings,
  McpServerTransport,
} from "./settings.ts";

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
  /** Null whenever no session is open (connecting, error). */
  client: Client | null;
  /** The transport this connection was built from. */
  transportKey: string;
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

/** The transport a connection was built from, whatever the key order —
 * a save that changes it reconnects the server, one that only toggles
 * tools doesn't. */
function transportKey(transport: McpServerTransport): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value !== null && typeof value === "object"
      ? Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
          .map(([k, v]) => [k, sorted(v)]),
      )
      : value;
  return JSON.stringify(sorted(transport));
}

/** The server no longer knows the session — streamable HTTP answers 404
 * (410) once it forgot the id. The request was refused before anything
 * ran, so sending it again on a fresh session is safe. A failure
 * mid-request may have run, and is never replayed. */
function isSessionLost(error: unknown): boolean {
  return error instanceof StreamableHTTPError &&
    (error.code === 404 || error.code === 410);
}

/** A rejected credential is the one failure a fresh session cannot fix. */
function isCredentialRejected(error: unknown): boolean {
  return error instanceof StreamableHTTPError && error.code === 401;
}

function describeError(error: unknown): string {
  if (isCredentialRejected(error)) {
    return "The server rejected the credential (HTTP 401).";
  }
  const msg = error instanceof Error ? error.message : String(error);
  return msg.length > 200 ? msg.slice(0, 200) + "…" : msg;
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
  /** Connect attempts in flight, one per server — joined, never raced. */
  private connecting = new Map<string, Promise<void>>();
  private settings: McpServersSettings = { servers: [] };
  /** Called after applySettings settles, and after a reconnect changed a
   * tool list — the caller re-syncs registry tools. */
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

  /** Open a session for a server. An attempt already running for it is
   * joined. Never rejects — the outcome is the server's state. */
  private connect(cfg: McpServerConfig): Promise<void> {
    const running = this.connecting.get(cfg.id);
    if (running) return running;
    const attempt = this.doConnect(cfg).finally(() =>
      this.connecting.delete(cfg.id)
    );
    this.connecting.set(cfg.id, attempt);
    return attempt;
  }

  private async doConnect(cfg: McpServerConfig): Promise<void> {
    const prev = this.connections.get(cfg.id)?.state;
    await this.disconnect(cfg.id);
    this.connections.set(cfg.id, {
      client: null,
      transportKey: transportKey(cfg.transport),
      state: {
        id: cfg.id,
        status: "connecting",
        // The last good lists stay offered while connecting and when the
        // attempt fails; only a success replaces them.
        tools: prev?.tools ?? [],
        resources: prev?.resources ?? [],
        prompts: prev?.prompts ?? [],
      },
    });
    const client = new Client({ name: "psycheros", version: "1.0.0" });
    try {
      await withTimeout(
        client.connect(this.makeTransport(cfg)),
        CONNECT_TIMEOUT_MS,
        "Connect",
      );
      client.onclose = () => this.onClosed(cfg.id, client);
      const [tools, resources, prompts] = await Promise.all([
        this.discoverTools(client).catch((error) => {
          throw new Error(
            `Connected, but listing tools failed: ${describeError(error)}`,
          );
        }),
        withTimeout(client.listResources(), LIST_TIMEOUT_MS, "listResources")
          .catch(() => ({ resources: [] })),
        withTimeout(client.listPrompts(), LIST_TIMEOUT_MS, "listPrompts")
          .catch(() => ({ prompts: [] })),
      ]);
      if (!this.getServerConfig(cfg.id)?.enabled) {
        // Disabled or removed while connecting — leave nothing running.
        await this.disconnect(cfg.id);
        return;
      }
      const state: McpServerState = {
        id: cfg.id,
        status: "connected",
        tools,
        resources: (resources.resources ?? []) as McpServerResourceInfo[],
        prompts: (prompts.prompts ?? []) as McpServerPromptInfo[],
      };
      this.connections.set(cfg.id, {
        client,
        transportKey: transportKey(cfg.transport),
        state,
      });
      console.log(
        `[MCP:servers] ${cfg.id} connected — ${state.tools.length} tools, ` +
          `${state.resources.length} resources, ${state.prompts.length} prompts`,
      );
      if (prev && JSON.stringify(prev.tools) !== JSON.stringify(state.tools)) {
        this.onToolsChanged?.();
      }
    } catch (error) {
      const why = describeError(error);
      console.warn(`[MCP:servers] ${cfg.id} failed to connect: ${why}`);
      try {
        await client.close();
      } catch { /* already gone */ }
      const entry = this.connections.get(cfg.id);
      if (entry) {
        entry.client = null;
        entry.state = { ...entry.state, status: "error", lastError: why };
      }
    }
  }

  /**
   * The tool list, or nothing for a server that offers no tools. A server
   * that declares tools and cannot list them has not really connected —
   * the entity would be offered nothing while the page said "connected".
   */
  private async discoverTools(
    client: Client,
  ): Promise<McpServerToolInfo[]> {
    if (!client.getServerCapabilities()?.tools) return [];
    const result = await withTimeout(
      client.listTools(),
      LIST_TIMEOUT_MS,
      "listTools",
    );
    return (result.tools ?? []) as McpServerToolInfo[];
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

  /** The session went away under us — a local process died, or the SDK
   * gave up. The lists stay offered: the next request makes one fresh
   * attempt. Nothing here reconnects on its own, so a server that dies
   * on start cannot loop. */
  private onClosed(serverId: string, client: Client): void {
    const conn = this.connections.get(serverId);
    if (!conn || conn.client !== client) return;
    conn.client = null;
    conn.state = {
      ...conn.state,
      status: "error",
      lastError: "Connection closed — the next use reconnects.",
    };
    console.warn(`[MCP:servers] ${serverId}: connection closed`);
  }

  /** A failure the saved credentials cannot fix: end the session and
   * say why. */
  private fail(serverId: string, why: string): void {
    const conn = this.connections.get(serverId);
    if (!conn) return;
    const client = conn.client;
    conn.client = null;
    conn.state = { ...conn.state, status: "error", lastError: why };
    if (client) {
      try {
        client.close();
      } catch { /* already gone */ }
    }
  }

  /**
   * Apply new settings: connect added/enabled servers, disconnect
   * removed/disabled ones, reconnect one whose transport was saved
   * differently, keep everything else. Connects sequentially — a stdio
   * spawn storm on save helps nobody. Returns when all connection
   * attempts have settled, then fires onToolsChanged.
   */
  async applySettings(settings: McpServersSettings): Promise<void> {
    this.settings = settings;
    const wanted = new Map(
      settings.servers.filter((s) => s.enabled).map((s) => [s.id, s]),
    );
    for (const id of [...this.connections.keys()]) {
      if (wanted.has(id)) continue;
      await this.connecting.get(id);
      await this.disconnect(id);
    }
    for (const cfg of wanted.values()) {
      await this.connecting.get(cfg.id);
      const current = this.connections.get(cfg.id);
      // Reconnect when absent, errored, or saved with a different
      // transport; a healthy connection keeps its session and cached
      // lists (toggling a tool must not respawn the server).
      if (
        !current || current.state.status === "error" ||
        current.transportKey !== transportKey(cfg.transport)
      ) {
        await this.connect(cfg);
      }
    }
    this.onToolsChanged?.();
  }

  /** The settings card's Refresh: drop the session and open a fresh one
   * from the saved config. False when nothing is there to connect. */
  async reconnectServer(id: string): Promise<boolean> {
    const cfg = this.getServerConfig(id);
    if (!cfg?.enabled) return false;
    await this.connect(cfg);
    this.onToolsChanged?.();
    return this.connections.get(id)?.state.status === "connected";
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

  /** True once an enabled server has connected at least once and was not
   * disabled since — gates the gateway tools' registration. A session
   * that later died still counts: the next request opens a fresh one. */
  hasDiscoveredServer(): boolean {
    return this.enabledConfigs().some((cfg) => {
      const conn = this.connections.get(cfg.id);
      return !!conn &&
        (conn.state.status === "connected" ||
          conn.state.tools.length + conn.state.resources.length +
                conn.state.prompts.length > 0);
    });
  }

  /**
   * One request against a server. A session the server no longer knows
   * is replaced — same saved config, the request sent once more — so a
   * call refused at the door still goes through. A rejected credential
   * ends the session and is never retried; a failure mid-request is
   * never replayed. With no open session, one attempt is made first.
   */
  private async request(
    serverId: string,
    label: string,
    timeoutMs: number,
    run: (client: Client) => Promise<unknown>,
  ): Promise<unknown> {
    const cfg = this.getServerConfig(serverId);
    if (!cfg?.enabled) {
      throw new Error(`MCP server "${serverId}" is not enabled.`);
    }
    const conn = this.connections.get(serverId);
    if (conn?.client && conn.client.transport) {
      try {
        return await withTimeout(run(conn.client), timeoutMs, label);
      } catch (error) {
        if (isCredentialRejected(error)) {
          const why = describeError(error);
          this.fail(serverId, why);
          throw new Error(why);
        }
        if (!isSessionLost(error)) throw error;
        console.log(
          `[MCP:servers] ${serverId}: the server no longer knows this session — opening a fresh one and sending the request again`,
        );
      }
    }
    await this.connect(cfg);
    const fresh = this.connections.get(serverId);
    if (!fresh?.client) {
      throw new Error(
        fresh?.state.lastError ??
          `MCP server "${serverId}" is not connected.`,
      );
    }
    return await withTimeout(run(fresh.client), timeoutMs, label);
  }

  async callTool(
    serverId: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    try {
      const result = await this.request(
        serverId,
        `Tool ${name}`,
        CALL_TIMEOUT_MS,
        (client) => client.callTool({ name, arguments: args }),
      ) as {
        content?: Array<{ type: string; text?: string }>;
      };
      const text = (result.content ?? [])
        .filter((c) => c.type === "text" && c.text)
        .map((c) => c.text)
        .join("\n");
      return text || JSON.stringify(result);
    } catch (error) {
      return `Error: MCP tool ${name} failed: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }
  }

  async listResources(
    serverId: string,
  ): Promise<McpServerResourceInfo[] | { error: string }> {
    try {
      const r = await this.request(
        serverId,
        "listResources",
        LIST_TIMEOUT_MS,
        (client) => client.listResources(),
      ) as { resources?: McpServerResourceInfo[] };
      return r.resources ?? [];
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
    try {
      const r = await this.request(
        serverId,
        "readResource",
        CALL_TIMEOUT_MS,
        (client) => client.readResource({ uri }),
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
    try {
      const r = await this.request(
        serverId,
        "listPrompts",
        LIST_TIMEOUT_MS,
        (client) => client.listPrompts(),
      ) as { prompts?: McpServerPromptInfo[] };
      return r.prompts ?? [];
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
    try {
      const r = await this.request(
        serverId,
        "getPrompt",
        CALL_TIMEOUT_MS,
        (client) => client.getPrompt({ name, arguments: args }),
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
        this.discoverTools(client).catch((error) => {
          throw new Error(
            `Connected, but listing tools failed: ${describeError(error)}`,
          );
        }),
        withTimeout(client.listResources(), LIST_TIMEOUT_MS, "listResources")
          .catch(() => ({ resources: [] })),
        withTimeout(client.listPrompts(), LIST_TIMEOUT_MS, "listPrompts")
          .catch(() => ({ prompts: [] })),
      ]);
      return {
        ok: true,
        tools,
        resources: (resources.resources ?? []) as McpServerResourceInfo[],
        prompts: (prompts.prompts ?? []) as McpServerPromptInfo[],
      };
    } catch (error) {
      return {
        ok: false,
        error: describeError(error),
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
    for (const attempt of this.connecting.values()) await attempt;
    for (const id of [...this.connections.keys()]) {
      await this.disconnect(id);
    }
    this.onToolsChanged?.();
  }
}

export function getMcpServerManager(): McpServerManager {
  return McpServerManager.getInstance();
}
