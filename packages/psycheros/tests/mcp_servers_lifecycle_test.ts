/**
 * External MCP sessions are disposable (docs/design/mcp-servers.md).
 *
 * A hosted server forgets its sessions on every redeploy, and that used
 * to take the entity's access with it: the manager cached "connected"
 * when it connected, every later request failed with 404, nothing ever
 * reconnected, and the settings page still said connected. Only toggling
 * the server off and on brought it back. These pin the other way — the
 * session is replaced and the refused request goes through — and pin
 * what must NOT happen: a rejected credential is never retried, and a
 * request that may have run is never replayed.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  handleReconnectMcpServer,
  type RouteContext,
} from "../src/server/routes.ts";
import { createDefaultRegistry } from "../src/tools/registry.ts";
import {
  getMcpServerManager,
  McpServerManager,
} from "../src/mcp-servers/manager.ts";
import { syncMcpTools } from "../src/mcp-servers/tools.ts";
import type { McpServerConfig } from "../src/mcp-servers/settings.ts";
import { startMcpHttpStandIn } from "./fixtures/mcp-http-standin.ts";

const KEY = "stand-in-key-1234567890";
const ROTATED = "rotated-key-0987654321";
const MORTAL_FIXTURE = new URL(
  "./fixtures/mcp-fixture-mortal-server.ts",
  import.meta.url,
).pathname;

function mailServer(
  url: string,
  key: string,
  overrides: Partial<McpServerConfig> = {},
  headerOrder: string[] = ["Authorization", "X-Tenant"],
): McpServerConfig {
  const values: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "X-Tenant": "home",
  };
  const headers: Record<string, string> = {};
  for (const name of headerOrder) headers[name] = values[name];
  return {
    id: "mail",
    name: "Mail",
    enabled: true,
    transport: { type: "http", url, headers },
    tools: { ping: true },
    ...overrides,
  };
}

const state = (m: McpServerManager) => m.states().find((s) => s.id === "mail")!;
const callsReached = (
  server: Awaited<ReturnType<typeof startMcpHttpStandIn>>,
) => server.requests.filter((r) => r.method === "tools/call").length;

Deno.test("a session the server forgot is replaced, and the refused call goes through", async () => {
  const server = await startMcpHttpStandIn({ key: KEY });
  const manager = new McpServerManager();
  try {
    await manager.applySettings({ servers: [mailServer(server.url, KEY)] });
    assertEquals(state(manager).status, "connected");
    assertEquals(await manager.callTool("mail", "ping", {}), "pong");
    assertEquals(server.sessionsOpened(), 1);

    server.forgetSessions(); // the redeploy
    assertEquals(
      await manager.callTool("mail", "ping", {}),
      "pong",
      "the entity never sees the dropped session",
    );
    assertEquals(
      server.requests.filter((r) => r.status === 404).length,
      1,
      "the stale session was refused once",
    );
    assertEquals(
      server.sessionsOpened(),
      2,
      "exactly one fresh session, opened with the saved key",
    );
    assert(
      server.requests.every((r) => r.key === KEY),
      "the fresh session used the saved key",
    );
    assertEquals(state(manager).status, "connected");
  } finally {
    await manager.stopAll();
    await server.stop();
  }
});

Deno.test("a rejected credential ends the session and is never retried", async () => {
  const server = await startMcpHttpStandIn({ key: KEY });
  const manager = new McpServerManager();
  try {
    await manager.applySettings({ servers: [mailServer(server.url, KEY)] });
    assertEquals(await manager.callTool("mail", "ping", {}), "pong");
    const before = callsReached(server);

    server.setKey(ROTATED); // the provider revoked the saved key mid-session
    const out = await manager.callTool("mail", "ping", {});
    assertStringIncludes(out, "rejected the credential (HTTP 401)");
    assertEquals(callsReached(server), before + 1, "the call was sent once");
    assertEquals(server.sessionsOpened(), 1, "no fresh session was opened");
    assertEquals(state(manager).status, "error");
    assertStringIncludes(state(manager).lastError!, "rejected the credential");

    // Still refused on the next use — one attempt, the same plain answer.
    assertStringIncludes(
      await manager.callTool("mail", "ping", {}),
      "rejected the credential",
    );
    assertEquals(server.sessionsOpened(), 1);
  } finally {
    await manager.stopAll();
    await server.stop();
  }
});

Deno.test("tools stay offered across a dead session and come back once the key is fixed", async () => {
  const server = await startMcpHttpStandIn({ key: KEY });
  const manager = new McpServerManager();
  const registry = createDefaultRegistry(["none"]);
  try {
    await manager.applySettings({ servers: [mailServer(server.url, KEY)] });
    syncMcpTools(registry, manager);
    assert(registry.listToolNames().includes("mcp_mail_ping"));

    server.setKey(ROTATED);
    assertStringIncludes(
      await manager.callTool("mail", "ping", {}),
      "rejected the credential",
    );
    syncMcpTools(registry, manager);
    assert(
      registry.listToolNames().includes("mcp_mail_ping"),
      "a dead session does not take the tool away mid-conversation",
    );
    assert(registry.listToolNames().includes("mcp_resources"));

    // The person enters the new key and saves.
    await manager.applySettings({
      servers: [mailServer(server.url, ROTATED)],
    });
    assertEquals(state(manager).status, "connected");
    assertEquals(await manager.callTool("mail", "ping", {}), "pong");
  } finally {
    await manager.stopAll();
    await server.stop();
  }
});

Deno.test("a save reconnects only when the transport changed", async () => {
  const server = await startMcpHttpStandIn({ key: KEY });
  const manager = new McpServerManager();
  try {
    await manager.applySettings({ servers: [mailServer(server.url, KEY)] });
    assertEquals(server.sessionsOpened(), 1);

    // A tool toggled off: same server, same session.
    await manager.applySettings({
      servers: [mailServer(server.url, KEY, { tools: {} })],
    });
    assertEquals(server.sessionsOpened(), 1, "a tool toggle keeps the session");

    // The same headers in another key order: still the same transport.
    await manager.applySettings({
      servers: [
        mailServer(server.url, KEY, { tools: { ping: true } }, [
          "X-Tenant",
          "Authorization",
        ]),
      ],
    });
    assertEquals(server.sessionsOpened(), 1, "key order is not a change");

    // The key itself changed — and the provider already rotated it.
    server.setKey(ROTATED);
    await manager.applySettings({
      servers: [mailServer(server.url, ROTATED)],
    });
    assertEquals(server.sessionsOpened(), 2, "a changed key reconnects");
    assertEquals(await manager.callTool("mail", "ping", {}), "pong");
    assert(server.requests.filter((r) => r.status === 401).length === 0);
  } finally {
    await manager.stopAll();
    await server.stop();
  }
});

Deno.test("a server that declares tools but cannot list them has not connected", async () => {
  const server = await startMcpHttpStandIn({ key: KEY, failTools: true });
  const manager = new McpServerManager();
  const registry = createDefaultRegistry(["none"]);
  try {
    await manager.applySettings({ servers: [mailServer(server.url, KEY)] });
    assertEquals(state(manager).status, "error");
    assertStringIncludes(state(manager).lastError!, "listing tools failed");
    syncMcpTools(registry, manager);
    assertEquals(
      registry.listToolNames().filter((n) => n.startsWith("mcp_")),
      [],
    );
  } finally {
    await manager.stopAll();
    await server.stop();
  }
});

Deno.test("a server that offers no tools is connected", async () => {
  const server = await startMcpHttpStandIn({ key: KEY, noTools: true });
  const manager = new McpServerManager();
  try {
    await manager.applySettings({ servers: [mailServer(server.url, KEY)] });
    assertEquals(state(manager).status, "connected");
    assertEquals(state(manager).tools, []);
    assertEquals(state(manager).lastError, undefined);
  } finally {
    await manager.stopAll();
    await server.stop();
  }
});

Deno.test("Refresh opens a fresh session with the saved settings", async () => {
  const server = await startMcpHttpStandIn({ key: KEY });
  const manager = getMcpServerManager(); // the route's manager
  const post = (id: string) =>
    handleReconnectMcpServer(
      { dataRoot: "" } as RouteContext,
      new Request("http://localhost/api/mcp-servers/reconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      }),
    );
  try {
    await manager.applySettings({ servers: [mailServer(server.url, KEY)] });
    server.forgetSessions(); // stale, and nothing has noticed yet
    assertEquals(state(manager).status, "connected");

    const ok = await (await post("mail")).json() as {
      success: boolean;
      connected: boolean;
      status: string;
    };
    assertEquals(ok, { success: true, connected: true, status: "connected" });
    assertEquals(server.sessionsOpened(), 2, "Refresh opened a fresh session");
    assertEquals(await manager.callTool("mail", "ping", {}), "pong");

    const unknown = await post("nosuch");
    assertEquals(unknown.status, 404, "an unconfigured id is not found");

    await manager.applySettings({
      servers: [mailServer(server.url, KEY, { enabled: false })],
    });
    const disabled = await (await post("mail")).json() as {
      success: boolean;
      connected: boolean;
      status: string;
    };
    assertEquals(
      disabled,
      { success: true, connected: false, status: "disabled" },
    );
  } finally {
    await manager.applySettings({ servers: [] });
    await server.stop();
  }
});

Deno.test("a local server that dies is marked, and the next use starts it again", async () => {
  const manager = new McpServerManager();
  const cfg: McpServerConfig = {
    id: "mortal",
    name: "Mortal",
    enabled: true,
    transport: {
      type: "stdio",
      command: "deno",
      args: ["run", "-A", MORTAL_FIXTURE],
    },
    tools: { ping: true, exit: true },
  };
  try {
    await manager.applySettings({ servers: [cfg] });
    const mortal = () => manager.states().find((s) => s.id === "mortal")!;
    assertEquals(mortal().status, "connected");
    assertEquals(await manager.callTool("mortal", "exit", {}), "leaving");

    const deadline = Date.now() + 5_000;
    while (mortal().status !== "error" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assertEquals(mortal().status, "error", "the death is noticed");
    assertStringIncludes(mortal().lastError!, "Connection closed");
    assertEquals(
      mortal().tools.map((t) => t.name),
      ["ping", "exit"],
      "the last good list stays offered",
    );

    assertEquals(await manager.callTool("mortal", "ping", {}), "pong");
    assertEquals(mortal().status, "connected");
  } finally {
    await manager.stopAll();
  }
});
