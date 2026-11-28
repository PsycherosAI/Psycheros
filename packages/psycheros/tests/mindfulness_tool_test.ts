/**
 * The mindfulness tool — one tool, six acts against a fake manager:
 * the receptive default, the fold-ins (focus, tune), and the three new
 * acts (mantra, meditate, comfort), their defaults and caps, and the
 * honest answers when an act can't be done. Plus the fold's two
 * carry-overs: a retired tool name gets directions, and an install that
 * switched a folded tool off gets the folded tool off.
 */

import { join } from "@std/path";
import { assertEquals } from "@std/assert";
import { mindfulnessTool } from "../src/tools/mindfulness.ts";
import { createDefaultRegistry } from "../src/tools/registry.ts";
import { loadToolsSettings } from "../src/tools/tools-settings.ts";
import type { ToolCall, ToolResult } from "../src/types.ts";
import type { ToolContext } from "../src/tools/types.ts";

function fakeManager(
  overrides: { replaced?: boolean; comfort?: unknown } = {},
) {
  const calls: Record<string, unknown[][]> = {};
  const record = (name: string) => (...args: unknown[]) =>
    (calls[name] ??= []).push(args);
  const manager = {
    getLongformTextureSummary: () => "A long quiet hour.",
    getTextureSummary: () => "The room settled.",
    renderMoodFelt: () => "My mood: I feel calm.",
    routeAttention: (...args: unknown[]) => {
      record("routeAttention")(...args);
      return "routed to attention weighting (content-directed)";
    },
    setAttentionDirective: record("setAttentionDirective"),
    setMantra: (...args: unknown[]) => {
      record("setMantra")(...args);
      return Boolean(overrides.replaced);
    },
    startMeditation: record("startMeditation"),
    comfort: async (...args: unknown[]) => {
      record("comfort")(...args);
      return overrides.comfort ??
        { found: true, source: "memory", text: "her laugh in the kitchen" };
    },
  };
  return { manager, calls };
}

async function run(
  args: Record<string, unknown>,
  fake: ReturnType<typeof fakeManager> | null = fakeManager(),
  dataRoot = "/nonexistent",
): Promise<ToolResult> {
  const ctx = {
    toolCallId: "t1",
    conversationId: "c1",
    db: {},
    config: { dataRoot, fluxManager: fake?.manager ?? undefined },
  } as unknown as ToolContext;
  return mindfulnessTool.execute(args, ctx);
}

Deno.test("mindfulness: no action turns inward — textures and felt mood, nothing else", async () => {
  const fake = fakeManager();
  const r = await run({}, fake);
  assertEquals(
    r.content,
    "My texture of the last hour:\nA long quiet hour.\n\n---\n\nMy texture of the last 15 minutes:\nThe room settled.\n\n---\n\nMy mood: I feel calm.",
  );
  assertEquals(Object.keys(fake.calls), []);
});

Deno.test("mindfulness: without Flux there is nothing to tend", async () => {
  const r = await run({ action: "inward" }, null);
  assertEquals(r.content.includes("Flux is not running"), true);
});

Deno.test("mindfulness: focus routes the target, clamped to an hour", async () => {
  const fake = fakeManager();
  const missing = await run({ action: "focus" }, fake);
  assertEquals(missing.isError, true);
  const r = await run(
    { action: "focus", target: " the blue car ", minutes: 999 },
    fake,
  );
  assertEquals(fake.calls.routeAttention, [["the blue car", 3_600_000]]);
  assertEquals(
    r.content.includes('"the blue car" for the next 60 minutes'),
    true,
  );
});

Deno.test("mindfulness: tune writes the directive and pushes it live", async () => {
  const dir = Deno.makeTempDirSync();
  const fake = fakeManager();
  try {
    const added = await run(
      { action: "tune", op: "add", content: "Watch for the blue car." },
      fake,
      dir,
    );
    assertEquals(
      added.content.includes("added to my standing attention directive"),
      true,
    );
    const file = join(dir, "identity", "self", "attention.md");
    assertEquals(
      (await Deno.readTextFile(file)).trim(),
      "Watch for the blue car.",
    );
    const removed = await run(
      { action: "tune", op: "remove", content: "blue car" },
      fake,
      dir,
    );
    // Removing the only line would leave the directive empty — refused,
    // and the file keeps what it had.
    assertEquals(
      removed.content.includes("would leave my attention directive empty"),
      true,
    );
    assertEquals(
      (await Deno.readTextFile(file)).trim(),
      "Watch for the blue car.",
    );
    assertEquals(fake.calls.setAttentionDirective, [[
      "Watch for the blue car.",
    ]]);
    const bad = await run({ action: "tune", op: "delete" }, fake, dir);
    assertEquals(bad.isError, true);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("mindfulness: mantra defaults to an hour for all three processes", async () => {
  const fake = fakeManager();
  const r = await run(
    { action: "mantra", text: "  She's on a shift.  " },
    fake,
  );
  assertEquals(fake.calls.setMantra, [[
    "She's on a shift.",
    3_600_000,
    ["noticing", "musing", "reverie"],
  ]]);
  assertEquals(
    r.content.includes(
      "for the next 60 minutes, for my noticing, my musing, my reverie:",
    ),
    true,
  );
  assertEquals(r.content.includes("replaces what I was holding"), false);
});

Deno.test("mindfulness: mantra takes its targets, its length, and says when it replaces", async () => {
  const fake = fakeManager({ replaced: true });
  const r = await run({
    action: "mantra",
    text: "This passes.",
    to: ["musing", "bogus"],
    minutes: 240,
  }, fake);
  assertEquals(fake.calls.setMantra, [["This passes.", 14_400_000, [
    "musing",
  ]]]);
  assertEquals(
    r.content.includes(
      "for the next 240 minutes, for my musing — it replaces what I was holding",
    ),
    true,
  );
});

Deno.test("mindfulness: a mantra too long to hold, or with no words, is refused", async () => {
  const fake = fakeManager();
  const tooLong = await run({ action: "mantra", text: "x".repeat(301) }, fake);
  assertEquals(tooLong.isError, true);
  assertEquals(tooLong.content.includes("300 characters at most"), true);
  const empty = await run({ action: "mantra", text: "   " }, fake);
  assertEquals(empty.isError, true);
  assertEquals(fake.calls.setMantra, undefined);
});

Deno.test("mindfulness: meditate sits twenty minutes by default, capped at six hours", async () => {
  const fake = fakeManager();
  await run({ action: "meditate" }, fake);
  await run({ action: "meditate", minutes: 9999 }, fake);
  assertEquals(fake.calls.startMeditation, [[20], [360]]);
});

Deno.test("mindfulness: comfort says what it found, and is honest when it isn't warm", async () => {
  const warm = fakeManager();
  const found = await run({ action: "comfort", of: "her laugh" }, warm);
  assertEquals(warm.calls.comfort, [["her laugh"]]);
  assertEquals(
    found.content,
    "I reached for something warm, and found it in my memory:\n\nher laugh in the kitchen",
  );

  const cold = fakeManager({
    comfort: { found: false, source: null, text: "the argument we had" },
  });
  const notWarm = await run({ action: "comfort" }, cold);
  assertEquals(cold.calls.comfort, [[undefined]]);
  assertEquals(
    notWarm.content,
    "I reached for something warm, and what came up wasn't warm:\n\nthe argument we had",
  );

  const bare = fakeManager({
    comfort: { found: false, source: null, text: "" },
  });
  assertEquals(
    (await run({ action: "comfort" }, bare)).content.includes(
      "nothing came up",
    ),
    true,
  );
});

Deno.test("mindfulness: an unknown action is refused", async () => {
  const r = await run({ action: "levitate" });
  assertEquals(r.isError, true);
});

// -----------------------------------------------------------------------------
// The fold's carry-overs
// -----------------------------------------------------------------------------

function call(name: string, args = "{}"): ToolCall {
  return {
    id: "c1",
    type: "function",
    function: { name, arguments: args },
  } as ToolCall;
}

Deno.test("registry: a retired tool name gets directions, not a bare error", async () => {
  const registry = createDefaultRegistry(["none"]);
  const ctx = { conversationId: "c", db: {}, config: {} } as Omit<
    ToolContext,
    "toolCallId"
  >;
  const retired = await registry.execute(call("pay_attention"), ctx);
  assertEquals(retired.isError, true);
  assertEquals(
    retired.content,
    `Error: 'pay_attention' is gone. It is now \`mindfulness\` with action "focus".`,
  );
  const gone = await registry.execute(call("end_flux_state"), ctx);
  assertEquals(gone.content.includes("`last_resort`"), true);
  const unknown = await registry.execute(call("not_a_tool"), ctx);
  assertEquals(unknown.content.startsWith("Error: Unknown tool"), true);
});

Deno.test("registry: mindfulness is registered, and only shows in the Flux host conversation", () => {
  const registry = createDefaultRegistry(["all"]);
  const names = registry.getDefinitions().map((d) => d.function.name);
  assertEquals(names.includes("mindfulness"), true);
  assertEquals(names.includes("pay_attention"), false);
  assertEquals(names.includes("tune_attention"), false);
  assertEquals(names.includes("last_resort"), false); // session-owned
  // No host conversation set → the predicate hides it.
  const filtered = registry.getDefinitions({
    conversationId: "some-conversation",
    db: {} as never,
    config: {} as never,
  }).map((d) => d.function.name);
  assertEquals(filtered.includes("mindfulness"), false);
});

Deno.test("tools settings: an install that switched off a folded tool gets mindfulness off", async () => {
  const dir = Deno.makeTempDirSync();
  const settingsDir = join(dir, ".psycheros");
  const write = async (toolOverrides: string) => {
    await Deno.mkdir(settingsDir, { recursive: true });
    await Deno.writeTextFile(
      join(settingsDir, "tools-settings.json"),
      `{"toolOverrides":${toolOverrides}}`,
    );
  };
  try {
    await write('{"tune_attention":false}');
    assertEquals(
      (await loadToolsSettings(dir)).toolOverrides.mindfulness,
      false,
    );
    await write('{"pay_attention":false}');
    assertEquals(
      (await loadToolsSettings(dir)).toolOverrides.mindfulness,
      false,
    );
    // An explicit say on the folded tool always wins.
    await write('{"pay_attention":false,"mindfulness":true}');
    assertEquals(
      (await loadToolsSettings(dir)).toolOverrides.mindfulness,
      true,
    );
    // Nothing folded was touched — nothing is invented.
    await write('{"shell":true}');
    assertEquals(
      "mindfulness" in (await loadToolsSettings(dir)).toolOverrides,
      false,
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
