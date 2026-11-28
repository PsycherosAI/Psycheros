/**
 * readMemory answers null both for "entity-core has no such memory" and for
 * a call that could not be completed. A caller that deletes on "missing"
 * needs that difference — readMemoryOrThrow keeps it.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import type { MemoryEntry } from "../src/mcp-client/mod.ts";
import { MCPClient } from "../src/mcp-client/mod.ts";

type Call = { name: string; arguments: Record<string, unknown> };

const ENTRY: MemoryEntry = {
  id: "daily-2026-03-14",
  granularity: "daily",
  date: "2026-03-14",
  content: "# a day",
  chatIds: [],
  sourceInstance: "psycheros",
  version: 1,
  createdAt: "",
  updatedAt: "",
};

const text = (value: unknown) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});

/** A connected client whose transport answers `answer` to every call. */
function connected(answer: unknown): { client: MCPClient; calls: Call[] } {
  const client = new MCPClient({ command: "mock", instanceId: "read-test" });
  const calls: Call[] = [];
  (client as unknown as { client: unknown }).client = {
    callTool: (params: Call) => {
      calls.push(params);
      return Promise.resolve(answer);
    },
  };
  return { client, calls };
}

async function withLoggedErrors(fn: (lines: string[]) => Promise<void>) {
  const original = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    await fn(lines);
  } finally {
    console.error = original;
  }
}

Deno.test("memory read, not connected: readMemoryOrThrow rejects, readMemory answers null", async () => {
  const client = new MCPClient({ command: "mock", instanceId: "read-test" });
  await assertRejects(
    () => client.readMemoryOrThrow("daily", "2026-03-14"),
    Error,
    "Not connected",
  );
  assertEquals(await client.readMemory("daily", "2026-03-14"), null);
});

Deno.test("memory read: an entry entity-core holds comes back from both", async () => {
  const { client, calls } = connected(text({ success: true, memory: ENTRY }));
  assertEquals(await client.readMemoryOrThrow("daily", "2026-03-14"), ENTRY);
  assertEquals(await client.readMemory("daily", "2026-03-14"), ENTRY);
  assertEquals(calls[0].arguments, {
    granularity: "daily",
    date: "2026-03-14",
  });
});

Deno.test("memory read: entity-core's 'none' is null from both", async () => {
  const { client } = connected(
    text({
      success: false,
      message: "No memory found for daily/2026-03-14.",
    }),
  );
  assertEquals(await client.readMemoryOrThrow("daily", "2026-03-14"), null);
  assertEquals(await client.readMemory("daily", "2026-03-14"), null);
});

Deno.test("memory read: a tool error rejects the strict read and is logged by the lenient one", async () => {
  const { client } = connected({
    isError: true,
    content: [{ type: "text", text: "Store not initialized" }],
  });
  await assertRejects(
    () => client.readMemoryOrThrow("daily", "2026-03-14"),
    Error,
    "Store not initialized",
  );
  await withLoggedErrors(async (lines) => {
    assertEquals(await client.readMemory("daily", "2026-03-14"), null);
    assertEquals(lines.length, 1);
    assert(lines[0].includes("Store not initialized"));
  });
});

Deno.test("memory read: an answer that is not JSON rejects the strict read", async () => {
  const { client } = connected({
    content: [{ type: "text", text: "<not json>" }],
  });
  await assertRejects(() => client.readMemoryOrThrow("daily", "2026-03-14"));
  await withLoggedErrors(async () => {
    assertEquals(await client.readMemory("daily", "2026-03-14"), null);
  });
});

Deno.test("memory read: slug and instance reach entity-core only when asked for", async () => {
  const { client, calls } = connected(text({ success: true, memory: ENTRY }));
  await client.readMemoryOrThrow("daily", "2026-03-14", undefined, "psycheros");
  await client.readMemoryOrThrow("significant", "2026-03-14", "a-slug");
  assertEquals(calls[0].arguments, {
    granularity: "daily",
    date: "2026-03-14",
    instanceId: "psycheros",
  });
  assertEquals(calls[1].arguments, {
    granularity: "significant",
    date: "2026-03-14",
    slug: "a-slug",
  });
});
