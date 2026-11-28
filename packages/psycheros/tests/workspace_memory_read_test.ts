/**
 * Memory reads in the workspace — read-only, always through the injected
 * entity-core reader, and bounded: a result lands in another process's
 * context.
 */

import { Database } from "@db/sqlite";
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import {
  handleWorkspaceMcpRequest,
  memoryReaderFromMcp,
  type WorkspaceMemoryReader,
} from "../src/workspace/coordination-layer.ts";

/** A fake entity-core: records what it was asked, returns scripted data. */
function fakeMemory(overrides: Partial<WorkspaceMemoryReader> = {}) {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const reader: WorkspaceMemoryReader = {
    search: async (query, max) => {
      calls.push({ op: "search", args: [query, max] });
      return [{ granularity: "daily", date: "2026-09-03", excerpt: "a hit" }];
    },
    read: async (granularity, date) => {
      calls.push({ op: "read", args: [granularity, date] });
      return `The ${granularity} memory for ${date}.`;
    },
    list: async (granularity, limit) => {
      calls.push({ op: "list", args: [granularity, limit] });
      return [{ granularity: "daily", date: "2026-09-03" }];
    },
    grep: async (text, max) => {
      calls.push({ op: "grep", args: [text, max] });
      return [
        {
          granularity: "daily",
          date: "2026-09-03",
          title: "a title",
          context: "some surrounding context",
        },
      ];
    },
    ...overrides,
  };
  return { reader, calls };
}

function makeEnv(memory?: WorkspaceMemoryReader) {
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-ws-memory-" });
  const path = join(dir, "test.db");
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);
  const workspace = client.createConversation("ws-memory-workspace");
  const session = client.createWorkspaceSession({
    conversationId: workspace.id,
    sandboxPath: join(dir, "sandbox"),
    mode: "sync",
    briefing: { goal: "memory read test" },
  });
  const config = { db: client, projectRoot: dir, dataRoot: dir, memory };
  const cleanup = () => {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  };
  return { session, config, cleanup };
}

type Response = Awaited<ReturnType<typeof handleWorkspaceMcpRequest>>;

async function read(
  config: ReturnType<typeof makeEnv>["config"],
  sessionId: string,
  args: Record<string, unknown>,
): Promise<{ text: string; error: string | null }> {
  const r: Response = await handleWorkspaceMcpRequest(config, sessionId, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "read_entity_data",
      arguments: { type: "memory", ...args },
    },
  });
  if ("error" in r) return { text: "", error: r.error.message };
  const result = r.result as { content: Array<{ text: string }> };
  return { text: result.content.map((c) => c.text).join("\n"), error: null };
}

Deno.test("memory read: without entity-core it says so, plainly", async () => {
  const env = makeEnv();
  try {
    const r = await read(env.config, env.session.id, {});
    assertEquals(r.error !== null, true);
    assert(r.error!.includes("entity-core"));
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: no query lists what exists, bounded", async () => {
  const fake = fakeMemory();
  const env = makeEnv(fake.reader);
  try {
    const r = await read(env.config, env.session.id, {});
    assertEquals(r.error, null);
    assertEquals(fake.calls, [{ op: "list", args: [undefined, 200] }]);
    assertEquals(JSON.parse(r.text), [{
      granularity: "daily",
      date: "2026-09-03",
    }]);

    await read(env.config, env.session.id, {
      granularity: "weekly",
      limit: 5,
    });
    assertEquals(fake.calls.at(-1)?.args, ["weekly", 5]);

    // The cap holds even when asked for more.
    await read(env.config, env.session.id, { limit: 99_999 });
    assertEquals(fake.calls.at(-1)?.args, [undefined, 1000]);
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: a query searches, and long excerpts are clipped with a way to read on", async () => {
  const long = "x".repeat(2_000);
  const fake = fakeMemory({
    search:
      async () => [{ granularity: "daily", date: "2026-09-03", excerpt: long }],
  });
  const env = makeEnv(fake.reader);
  try {
    const r = await read(env.config, env.session.id, { query: "the kitchen" });
    assertEquals(r.error, null);
    const hit = JSON.parse(r.text)[0];
    assertEquals(hit.excerpt.startsWith("x".repeat(600)), true);
    assert(hit.excerpt.includes("clipped, 1400 more characters"));
    assert(hit.excerpt.includes("granularity + date"));
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: the search cap holds even when asked for more", async () => {
  const fake = fakeMemory();
  const env = makeEnv(fake.reader);
  try {
    await read(env.config, env.session.id, { query: "k", limit: 999 });
    assertEquals(fake.calls, [{ op: "search", args: ["k", 25] }]);
    await read(env.config, env.session.id, { query: "k" });
    assertEquals(fake.calls.at(-1)?.args, ["k", 10]);
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: no search hits is said, not an empty array", async () => {
  const fake = fakeMemory({ search: async () => [] });
  const env = makeEnv(fake.reader);
  try {
    const r = await read(env.config, env.session.id, { query: "nothing" });
    assertEquals(r.text, 'No memories match "nothing".');
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: grep needs a query, is bounded, and clips context", async () => {
  // One fake that both records and returns an over-long context.
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const fake = fakeMemory({
    grep: async (text, max) => {
      calls.push({ op: "grep", args: [text, max] });
      return [
        {
          granularity: "daily",
          date: "2026-09-03",
          title: "a title",
          context: "y".repeat(900),
        },
      ];
    },
  });
  const env = makeEnv(fake.reader);
  try {
    const missing = await read(env.config, env.session.id, { grep: true });
    assert(missing.error!.includes("needs `query`"));
    assertEquals(calls, []);

    const r = await read(env.config, env.session.id, {
      grep: true,
      query: "kitchen",
    });
    assertEquals(calls, [{ op: "grep", args: ["kitchen", 20] }]);
    const hit = JSON.parse(r.text)[0];
    assertEquals(hit.title, "a title");
    assertEquals(hit.context.length < 500, true);
    assert(hit.context.includes("clipped"));

    await read(env.config, env.session.id, {
      grep: true,
      query: "kitchen",
      limit: 5_000,
    });
    assertEquals(calls.at(-1)?.args, ["kitchen", 50]);
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: a date reads that one memory in full", async () => {
  const fake = fakeMemory();
  const env = makeEnv(fake.reader);
  try {
    const daily = await read(env.config, env.session.id, {
      date: "2026-09-03",
    });
    assertEquals(daily.text, "The daily memory for 2026-09-03.");
    assertEquals(fake.calls.at(-1)?.args, ["daily", "2026-09-03"]);

    const weekly = await read(env.config, env.session.id, {
      date: "2026-09-W36",
      granularity: "weekly",
    });
    assertEquals(weekly.text, "The weekly memory for 2026-09-W36.");
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: a missing memory and a bad granularity are named", async () => {
  const fake = fakeMemory({ read: async () => null });
  const env = makeEnv(fake.reader);
  try {
    const missing = await read(env.config, env.session.id, {
      date: "1999-01-01",
    });
    assertEquals(missing.error, "No daily memory for 1999-01-01");

    const bad = await read(env.config, env.session.id, {
      granularity: "hourly",
    });
    assert(bad.error!.includes('"hourly"'));
    assert(bad.error!.includes("significant"));
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: a very long memory is clipped rather than dumped whole", async () => {
  const fake = fakeMemory({ read: async () => "z".repeat(30_000) });
  const env = makeEnv(fake.reader);
  try {
    const r = await read(env.config, env.session.id, { date: "2026-09-03" });
    assertEquals(r.text.startsWith("z".repeat(20_000)), true);
    assert(r.text.includes("clipped"));
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: the graph is still not readable, and says what is", async () => {
  const env = makeEnv(fakeMemory().reader);
  try {
    const r = await read(env.config, env.session.id, { query: "anything" });
    assertEquals(r.error, null);
    const graph: Response = await handleWorkspaceMcpRequest(
      env.config,
      env.session.id,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "read_entity_data",
          arguments: { type: "graph", query: "anything" },
        },
      },
    );
    assert("error" in graph);
    assert(graph.error.message.includes('type:"memory"'));
  } finally {
    env.cleanup();
  }
});

Deno.test("memory read: the tool tells the entity how to use it", async () => {
  const env = makeEnv(fakeMemory().reader);
  try {
    const list: Response = await handleWorkspaceMcpRequest(
      env.config,
      env.session.id,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      },
    );
    assert(!("error" in list));
    type ToolDef = {
      name: string;
      inputSchema: { properties: Record<string, { description?: string }> };
    };
    const tools = (list.result as { tools: ToolDef[] }).tools;
    const tool = tools.find((t) => t.name === "read_entity_data")!;
    assertEquals(Object.keys(tool.inputSchema.properties).sort(), [
      "conversation_id",
      "date",
      "granularity",
      "grep",
      "limit",
      "query",
      "role",
      "type",
    ]);
    // The type list the entity reads names the memory variants.
    assert(
      tool.inputSchema.properties.type.description!.includes('"memory"'),
    );
    assert(tool.inputSchema.properties.type.description!.includes("read-only"));
  } finally {
    env.cleanup();
  }
});

Deno.test("memory reader: the entity-core adapter passes reads through and drops what the workspace doesn't need", async () => {
  const asked: Array<{ op: string; args: unknown[] }> = [];
  const client = {
    readMemory: async (...args: unknown[]) => {
      asked.push({ op: "readMemory", args });
      return { content: "the memory text" };
    },
    searchMemories: async (...args: unknown[]) => {
      asked.push({ op: "searchMemories", args });
      return [
        {
          granularity: "daily",
          date: "2026-09-03",
          score: 0.9,
          excerpt: "hit",
        },
      ];
    },
    grepMemories: async (...args: unknown[]) => {
      asked.push({ op: "grepMemories", args });
      return [
        {
          granularity: "daily",
          date: "2026-09-03",
          score: 1,
          title: undefined,
          context: "ctx",
        },
      ];
    },
    listMemories: async (...args: unknown[]) => {
      asked.push({ op: "listMemories", args });
      return {
        memories: [
          {
            granularity: "daily",
            date: "2026-09-03",
            preview: "p",
            sourceInstance: "x",
          },
        ],
        total: 1,
      };
    },
  };
  const reader = memoryReaderFromMcp(
    client as unknown as Parameters<typeof memoryReaderFromMcp>[0],
  );
  assertEquals(await reader.search("q", 7), [
    { granularity: "daily", date: "2026-09-03", excerpt: "hit" },
  ]);
  assertEquals(await reader.read("daily", "2026-09-03"), "the memory text");
  assertEquals(await reader.list(undefined, 50), [
    { granularity: "daily", date: "2026-09-03" },
  ]);
  assertEquals(await reader.grep("q", 3), [
    { granularity: "daily", date: "2026-09-03", context: "ctx" },
  ]);
  assertEquals(asked.map((a) => a.op + " " + JSON.stringify(a.args)), [
    'searchMemories ["q",{"maxResults":7}]',
    'readMemory ["daily","2026-09-03"]',
    "listMemories [null,50]",
    'grepMemories ["q",{"maxResults":3}]',
  ]);
});
