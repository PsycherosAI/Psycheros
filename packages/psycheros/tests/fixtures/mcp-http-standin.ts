/**
 * Stand-in hosted MCP server for the external-MCP tests: a stateful
 * streamable-HTTP endpoint written by hand (the SDK's server-side
 * transport wants Node request objects under Deno), behind an
 * Authorization header. It remembers sessions, so a test can make it
 * forget them the way a hosted server does on a redeploy — the client's
 * next request is then answered 404.
 *
 * Hand-written JSON-RPC: initialize, notifications/initialized, ping,
 * tools/list, tools/call (one tool, `ping`).
 */

export interface StandInRequest {
  /** JSON-RPC method (or the HTTP method for a non-POST). */
  method: string;
  /** The bearer token the request carried, without the scheme. */
  key: string | null;
  /** The HTTP status the stand-in answered. */
  status: number;
}

export interface StandInOptions {
  key: string;
  /** tools/list answers an error (a deploy in progress). */
  failTools?: boolean;
  /** The server offers no tools and says so in its capabilities. */
  noTools?: boolean;
}

export interface McpHttpStandIn {
  url: string;
  requests: StandInRequest[];
  /** The provider rotated the key. */
  setKey(key: string): void;
  /** Every session is forgotten; the next request with an old id gets 404. */
  forgetSessions(): void;
  /** Accepted `initialize` requests — one per session the daemon opened. */
  sessionsOpened(): number;
  stop(): Promise<void>;
}

export async function startMcpHttpStandIn(
  opts: StandInOptions,
): Promise<McpHttpStandIn> {
  const requests: StandInRequest[] = [];
  const sessions = new Set<string>();
  let opened = 0;
  const state = { key: opts.key };
  const controller = new AbortController();

  const listener = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: controller.signal },
    async (req) => {
      const auth = req.headers.get("authorization");
      const key = auth?.replace(/^Bearer /, "") ?? null;
      let msg: {
        id?: unknown;
        method?: string;
        params?: Record<string, unknown>;
      } = {};
      try {
        msg = await req.json();
      } catch { /* not JSON */ }
      const method = msg.method ?? req.method;
      const reply = (
        status: number,
        body: unknown,
        extra: Record<string, string> = {},
      ) => {
        requests.push({ method, key, status });
        return new Response(
          body === null ? null : JSON.stringify(body),
          { status, headers: { "content-type": "application/json", ...extra } },
        );
      };
      const rpcError = (code: number, message: string) => ({
        jsonrpc: "2.0",
        id: msg.id ?? null,
        error: { code, message },
      });

      if (req.method !== "POST") {
        return reply(405, rpcError(-32601, "POST only"));
      }
      if (key !== state.key) {
        return reply(401, rpcError(-32001, "unauthorized"));
      }
      const sessionId = req.headers.get("mcp-session-id");
      if (method === "initialize") {
        const id = crypto.randomUUID();
        sessions.add(id);
        opened++;
        return reply(
          200,
          {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
              capabilities: opts.noTools ? {} : { tools: {} },
              serverInfo: { name: "stand-in", version: "1.0.0" },
            },
          },
          { "mcp-session-id": id },
        );
      }
      if (!sessionId || !sessions.has(sessionId)) {
        return reply(404, rpcError(-32001, "Session not found"));
      }
      if (method === "notifications/initialized") return reply(202, null);
      if (method === "ping") {
        return reply(200, { jsonrpc: "2.0", id: msg.id, result: {} });
      }
      if (method === "tools/list") {
        if (opts.failTools) {
          return reply(200, rpcError(-32603, "tools unavailable mid-deploy"));
        }
        return reply(
          200,
          {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: opts.noTools ? [] : [{
                name: "ping",
                description: "ping the mailbox",
                inputSchema: { type: "object", properties: {} },
              }],
            },
          },
        );
      }
      if (method === "tools/call") {
        return reply(
          200,
          {
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: "pong" }] },
          },
        );
      }
      return reply(200, rpcError(-32601, "Method not found"));
    },
  );

  return {
    url: `http://127.0.0.1:${(listener.addr as Deno.NetAddr).port}/mcp`,
    requests,
    setKey: (key) => state.key = key,
    forgetSessions: () => sessions.clear(),
    sessionsOpened: () => opened,
    stop: async () => {
      controller.abort();
      await listener.finished;
    },
  };
}
