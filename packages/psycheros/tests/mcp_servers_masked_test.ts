/**
 * "Connect & Browse" on a saved server tests it with the SAVED key.
 *
 * The settings page never holds a header's real value — the daemon masks
 * it — and the test route used to hand that masked value straight to the
 * probe, so the button failed on every saved server with a secret header
 * ("Failed to construct 'Headers': Argument 1 is not a valid ByteString")
 * until the key was typed in again.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  handleGetMcpServers,
  handleTestMcpServer,
  type RouteContext,
} from "../src/server/routes.ts";
import { saveMcpServersSettings } from "../src/mcp-servers/settings.ts";
import { startMcpHttpStandIn } from "./fixtures/mcp-http-standin.ts";

const KEY = "stand-in-key-1234567890";

Deno.test("Connect & Browse reaches a saved server with the key the page never shows", async () => {
  const server = await startMcpHttpStandIn({ key: KEY });
  const dir = await Deno.makeTempDir();
  try {
    await saveMcpServersSettings(dir, {
      servers: [{
        id: "mail",
        name: "Mail",
        enabled: true,
        transport: {
          type: "http",
          url: server.url,
          headers: { Authorization: `Bearer ${KEY}` },
        },
        tools: { ping: true },
      }],
    });
    const ctx = { dataRoot: dir } as RouteContext;

    // What the page holds for a saved server: the masked settings.
    const listed = await (await handleGetMcpServers(ctx)).json() as {
      servers: Array<{
        id: string;
        name: string;
        enabled: boolean;
        transport: {
          type: "http";
          url: string;
          headers: Record<string, string>;
        };
        tools: Record<string, boolean>;
      }>;
    };
    const asThePageSendsIt = listed.servers[0];
    assertStringIncludes(
      asThePageSendsIt.transport.headers.Authorization,
      "••••",
      "the page only ever holds the mask",
    );

    const response = await handleTestMcpServer(
      ctx,
      new Request("http://localhost/api/mcp-servers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ server: asThePageSendsIt }),
      }),
    );
    const result = await response.json() as {
      ok: boolean;
      error?: string;
      tools: Array<{ name: string }>;
    };

    assertEquals(result.ok, true, result.error);
    assertEquals(result.tools.map((t) => t.name), ["ping"]);
    assert(
      server.requests.every((r) => r.key === KEY),
      "the server saw the stored key, never the mask",
    );
    assertEquals(
      server.requests.filter((r) => r.status === 401),
      [],
    );
  } finally {
    await server.stop();
    await Deno.remove(dir, { recursive: true });
  }
});
