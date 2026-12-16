/**
 * A local server's environment variables — where its keys usually live —
 * survive the settings page.
 *
 * The page holds them in an env box, masked where the name carries a
 * secret; an older page sent a stdio transport with no env at all. Both
 * used to overwrite the stored config: Save erased every variable and
 * relaunched the server without them, and Connect & Browse launched it
 * without them too. Now a save restores masked values from the stored
 * config, a transport with no env keeps the stored one, and only a box
 * the page actually sends — emptied or not — is what counts.
 */

import { assert, assertEquals } from "@std/assert";
import {
  handleGetMcpServers,
  handleSaveMcpServers,
  handleTestMcpServer,
  type RouteContext,
} from "../src/server/routes.ts";
import { maskApiKey } from "../src/llm/settings.ts";
import { getMcpServerManager } from "../src/mcp-servers/manager.ts";
import {
  loadMcpServersSettings,
  type McpServerConfig,
  saveMcpServersSettings,
} from "../src/mcp-servers/settings.ts";

const FIXTURE = new URL(
  "./fixtures/mcp-fixture-env-server.ts",
  import.meta.url,
).pathname;
const TOKEN = "a-key-set-by-hand-1234";

/** The stored config — env included. */
const stored = (): McpServerConfig => ({
  id: "local",
  name: "Local",
  enabled: true,
  transport: {
    type: "stdio",
    command: "deno",
    args: ["run", "-A", FIXTURE],
    env: { FIXTURE_TOKEN: TOKEN },
  },
  tools: { token: true },
});

/** An older page's shape: a command line and no env box. */
const asThePageSendsIt = (tools: Record<string, boolean>): McpServerConfig => ({
  ...stored(),
  transport: {
    type: "stdio" as const,
    command: "deno",
    args: ["run", "-A", FIXTURE],
  },
  tools,
});

const post = (path: string, body: unknown) =>
  new Request("http://localhost" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

Deno.test("a page that sends no env keeps the stored one", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await saveMcpServersSettings(dir, { servers: [stored()] });
    assert(
      !("env" in asThePageSendsIt({}).transport),
      "the page's shape really carries no env",
    );

    // A tool checkbox ticked in the editor, then Save.
    const response = await handleSaveMcpServers(
      { dataRoot: dir } as RouteContext,
      post("/api/mcp-servers", {
        servers: [asThePageSendsIt({ token: true })],
      }),
    );
    assertEquals(await response.json(), { success: true });

    const after = await loadMcpServersSettings(dir);
    assertEquals(
      after.servers[0].transport,
      stored().transport,
      "the env is still in the file",
    );
    assertEquals(
      await getMcpServerManager().callTool("local", "token", {}),
      TOKEN,
      "and the server Save launched was started with it",
    );

    // An env sent on purpose is the one that counts.
    const replaced = asThePageSendsIt({ token: true });
    assert(replaced.transport.type === "stdio");
    replaced.transport.env = { FIXTURE_TOKEN: "a-replaced-key-5678" };
    await handleSaveMcpServers(
      { dataRoot: dir } as RouteContext,
      post("/api/mcp-servers", { servers: [replaced] }),
    );
    const resaved = (await loadMcpServersSettings(dir)).servers[0].transport;
    assertEquals(
      resaved.type === "stdio" ? resaved.env : undefined,
      { FIXTURE_TOKEN: "a-replaced-key-5678" },
    );
  } finally {
    await getMcpServerManager().applySettings({ servers: [] });
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("Connect & Browse launches a saved local server with its env", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await saveMcpServersSettings(dir, { servers: [stored()] });
    const ctx = { dataRoot: dir } as RouteContext;

    // The page's two shapes: a stdio transport with no env at all, and
    // its env box as it is served — the secret masked.
    const withMaskedEnv = asThePageSendsIt({ token: true });
    assert(withMaskedEnv.transport.type === "stdio");
    withMaskedEnv.transport.env = { FIXTURE_TOKEN: maskApiKey(TOKEN) };
    assert(withMaskedEnv.transport.env.FIXTURE_TOKEN.includes("••••"));

    for (const server of [asThePageSendsIt({ token: true }), withMaskedEnv]) {
      const response = await handleTestMcpServer(
        ctx,
        post("/api/mcp-servers/test", { server }),
      );
      const result = await response.json() as {
        ok: boolean;
        error?: string;
        tools: Array<{ name: string }>;
      };
      assertEquals(result.ok, true, result.error);
      assertEquals(
        result.tools.map((t) => t.name),
        ["token"],
        "the probe launched the server with its env",
      );
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a secret in the env is masked for the page and restored on save", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const config = stored();
    assert(config.transport.type === "stdio");
    config.transport.env = { FIXTURE_TOKEN: TOKEN, REGION: "eu-1" };
    await saveMcpServersSettings(dir, { servers: [config] });
    const ctx = { dataRoot: dir } as RouteContext;

    // What the page is served for a saved server.
    const listed = await (await handleGetMcpServers(ctx)).json() as {
      servers: Array<
        { transport: { type: string; env: Record<string, string> } }
      >;
    };
    const served = listed.servers[0].transport;
    assertEquals(served.type, "stdio");
    assert(
      served.env.FIXTURE_TOKEN.includes("••••"),
      "a name that carries a secret is masked",
    );
    assertEquals(served.env.REGION, "eu-1", "an ordinary value stays readable");

    // The page sends that back, one value typed over and one added.
    const page: McpServerConfig = {
      ...config,
      transport: {
        ...config.transport,
        env: { ...served.env, REGION: "us-2", ADDED: "yes" },
      },
    };
    const response = await handleSaveMcpServers(
      ctx,
      post("/api/mcp-servers", { servers: [page] }),
    );
    assertEquals(await response.json(), { success: true });

    const saved = (await loadMcpServersSettings(dir)).servers[0].transport;
    assertEquals(
      saved.type === "stdio" ? saved.env : undefined,
      { FIXTURE_TOKEN: TOKEN, REGION: "us-2", ADDED: "yes" },
      "the masked secret is the stored one; the rest is as typed",
    );
  } finally {
    await getMcpServerManager().applySettings({ servers: [] });
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("an emptied env box removes the env", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await saveMcpServersSettings(dir, { servers: [stored()] });
    const emptied = asThePageSendsIt({ token: true });
    assert(emptied.transport.type === "stdio");
    emptied.transport.env = {};
    const response = await handleSaveMcpServers(
      { dataRoot: dir } as RouteContext,
      post("/api/mcp-servers", { servers: [emptied] }),
    );
    assertEquals(await response.json(), { success: true });
    const saved = (await loadMcpServersSettings(dir)).servers[0].transport;
    assertEquals(saved.type === "stdio" ? saved.env : undefined, {});
  } finally {
    await getMcpServerManager().applySettings({ servers: [] });
    await Deno.remove(dir, { recursive: true });
  }
});
