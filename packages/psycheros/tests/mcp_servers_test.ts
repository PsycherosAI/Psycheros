/**
 * MCP server hookups — settings round-trip, name mapping, and a REAL
 * end-to-end: the manager connects to a fixture stdio MCP server, the
 * bridge registers opted-in tools (per-tool opt-in gates everything),
 * and the gateway tools reach the server's resource + prompt.
 */

import { assert, assertEquals } from "@std/assert";
import { createDefaultRegistry } from "../src/tools/registry.ts";
import { McpServerManager } from "../src/mcp-servers/manager.ts";
import { syncMcpTools } from "../src/mcp-servers/tools.ts";
import {
  loadMcpServersSettings,
  MCP_SERVER_ID_RE,
  mcpToolWireName,
  saveMcpServersSettings,
} from "../src/mcp-servers/settings.ts";

const FIXTURE = new URL("./fixtures/mcp-fixture-server.ts", import.meta.url)
  .pathname;

Deno.test({
  name: "settings round-trip preserves servers and tool opt-ins",
  async fn() {
    const dir = await Deno.makeTempDir();
    try {
      await saveMcpServersSettings(dir, {
        servers: [{
          id: "village",
          name: "The Village",
          enabled: true,
          transport: {
            type: "stdio",
            command: "deno",
            args: ["run", "-A", "s.ts"],
          },
          tools: { send_mail: true },
        }],
      });
      const loaded = await loadMcpServersSettings(dir);
      assertEquals(loaded.servers.length, 1);
      assertEquals(loaded.servers[0].tools["send_mail"], true);
      // Absent file / broken JSON → empty defaults.
      await Deno.remove(dir + "/.psycheros/mcp-servers.json");
      assertEquals((await loadMcpServersSettings(dir)).servers, []);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "tool wire names are namespaced and sanitized",
  fn() {
    assertEquals(
      mcpToolWireName("village", "send_mail"),
      "mcp_village_send_mail",
    );
    assertEquals(mcpToolWireName("v", "weird name!"), "mcp_v_weird_name_");
    assert(MCP_SERVER_ID_RE.test("village"));
    assert(!MCP_SERVER_ID_RE.test("Bad Id"));
  },
});

Deno.test({
  name: "end-to-end: connect fixture, opt-in gate, bridge, gateways",
  async fn() {
    const manager = new McpServerManager();
    const registry = createDefaultRegistry(["none"]);

    // Connect the fixture with NO tools opted in yet.
    await manager.applySettings({
      servers: [{
        id: "fixvillage",
        name: "Fixture Village",
        enabled: true,
        transport: {
          type: "stdio",
          command: "deno",
          args: ["run", "-A", FIXTURE],
        },
        tools: {},
      }],
    });
    const state = manager.states().find((s) => s.id === "fixvillage");
    assertEquals(state?.status, "connected");
    assert(state!.tools.some((t) => t.name === "send_mail"));

    // Opt-in gate: nothing registered without the toggle…
    syncMcpTools(registry, manager);
    assertEquals(
      registry.listToolNames().includes("mcp_fixvillage_send_mail"),
      false,
    );
    // …but the gateways appear (a server IS connected).
    assert(registry.listToolNames().includes("mcp_resources"));
    assert(registry.listToolNames().includes("mcp_prompts"));

    // Opt in → the bridged tool registers with the server's description.
    await manager.applySettings({
      servers: [{
        id: "fixvillage",
        name: "Fixture Village",
        enabled: true,
        transport: {
          type: "stdio",
          command: "deno",
          args: ["run", "-A", FIXTURE],
        },
        tools: { send_mail: true },
      }],
    });
    syncMcpTools(registry, manager);
    const defs = registry.getDefinitions();
    const mailDef = defs.find((d) =>
      d.function.name === "mcp_fixvillage_send_mail"
    );
    assert(!!mailDef, "bridged tool registered");
    assert(mailDef!.function.description.includes("Fixture Village"));

    // Execute the bridged tool through the registry (the entity's path).
    const result = await registry.execute(
      {
        id: "call-1",
        type: "function",
        function: { name: "mcp_fixvillage_send_mail", arguments: "{}" },
      },
      {} as Parameters<typeof registry.execute>[1],
    );
    assertEquals(!!result.isError, false);
    assert(result.content.includes("Mail sent"));

    // Gateway: resource read.
    const resource = await manager.readResource(
      "fixvillage",
      "village://house",
    );
    assert(resource.includes("cozy cottage"));
    // Gateway: prompt run.
    const prompt = await manager.runPrompt("fixvillage", "greeting", {});
    assert(prompt.includes("lamp is lit"));

    // Disable → sync unregisters the bridged tool AND the gateways.
    await manager.applySettings({
      servers: [{
        id: "fixvillage",
        name: "Fixture Village",
        enabled: false,
        transport: {
          type: "stdio",
          command: "deno",
          args: ["run", "-A", FIXTURE],
        },
        tools: { send_mail: true },
      }],
    });
    syncMcpTools(registry, manager);
    assertEquals(
      registry.listToolNames().includes("mcp_fixvillage_send_mail"),
      false,
    );
    assertEquals(registry.listToolNames().includes("mcp_resources"), false);

    await manager.stopAll();
  },
});
