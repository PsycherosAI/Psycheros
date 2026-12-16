/**
 * The Discord pre-summary carries a whole day to the model, however long
 * the day is.
 *
 * A busy day used to be squeezed into one request by discarding the
 * overflow from the front of a conversation-grouped list: whole channels
 * vanished, the day's newest message went before older ones, and every
 * conversation was still reported as processed and marked summarized, so
 * the dropped hours never reached the entity's memory. Now the day is
 * walked in time order and cut into batches that each fit, an oversized
 * message arrives in numbered parts, and a batch that fails, comes back
 * empty or is cut off fails the stage — nothing is marked, and no memory
 * is written for the day.
 */

import { assert, assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import type { MCPClient } from "../src/mcp-client/mod.ts";
import { summarizeDiscordActivity } from "../src/memory/mod.ts";
import { splitIntoBatches } from "../src/memory/discord-summarizer.ts";
import { summarizeDay } from "../src/memory/summarizer.ts";

const DAY = "2026-12-13";
const DATE = new Date(`${DAY}T00:00:00Z`);

/** One request's ceiling in the stage. */
const CEILING = 100_000;

interface Reply {
  text?: string;
  finish?: string;
  error?: string;
}

/** A worker that records every prompt and answers from `script`. */
function standIn(script: (call: number, prompt: string) => Reply) {
  const prompts: string[] = [];
  const llm = {
    async *chatStream(messages: Array<{ content: string }>) {
      const prompt = messages[messages.length - 1].content;
      prompts.push(prompt);
      const reply = script(prompts.length, prompt);
      if (reply.error) throw new Error(reply.error);
      if (reply.text) yield { type: "content", content: reply.text };
      yield { type: "done", finishReason: reply.finish ?? "stop" };
    },
  };
  return { llm: llm as never, prompts };
}

const isBatch = (p: string) => p.includes("My Discord conversations:");
const isCombine = (p: string) => p.includes("My partial summaries:");
const markers = (p: string) => p.match(/\[m\d+\]/g) ?? [];

function makeDb(): { client: DBClient; dir: string } {
  const dir = Deno.makeTempDirSync({ prefix: "discord-summary-" });
  const path = `${dir}/psycheros.db`;
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  return { client: new DBClient(path), dir };
}

function discordConversation(client: DBClient, id: string, channel: string) {
  client.getRawDb().exec(
    `INSERT INTO conversations (id, title, created_at, updated_at, source_type, source_server_name, source_channel_name)
     VALUES (?, ?, ?, ?, 'discord', 'Srv', ?)`,
    [id, channel, `${DAY}T00:00:00.000Z`, `${DAY}T00:00:00.000Z`, channel],
  );
}

/** A message on the day; `minute` places it in time. */
function put(
  client: DBClient,
  convId: string,
  role: string,
  content: string,
  minute: number,
  id = crypto.randomUUID(),
) {
  const hh = String(Math.floor(minute / 60)).padStart(2, "0");
  const mm = String(minute % 60).padStart(2, "0");
  client.getRawDb().exec(
    `INSERT INTO messages (id, conversation_id, role, content, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, convId, role, content, `${DAY}T${hh}:${mm}:00.000Z`],
  );
  return id;
}

const filler = (chars: number) =>
  "quiet ordinary talk about nothing in particular ".repeat(
    Math.ceil(chars / 47),
  ).slice(0, chars);

/** `count` messages of `chars` characters each, round-robin over `channels`,
 *  one a minute, each opening with a marker `[m<n>]`. */
function busyDay(
  client: DBClient,
  count: number,
  chars: number,
  channels: string[],
): string[] {
  const ids = channels.map((c) => `conv-${c}`);
  channels.forEach((c, i) => discordConversation(client, ids[i], c));
  const markersOut: string[] = [];
  for (let n = 0; n < count; n++) {
    const marker = `[m${String(n).padStart(2, "0")}]`;
    put(
      client,
      ids[n % ids.length],
      n % 2 === 0 ? "user" : "assistant",
      `${marker} ${filler(chars)}`,
      60 + n,
    );
    markersOut.push(marker);
  }
  return markersOut;
}

Deno.test("every message reaches the model exactly once, in time order, however long the day is", async () => {
  const { client, dir } = makeDb();
  const { llm, prompts } = standIn((n, p) => ({
    text: isCombine(p) ? "- the whole day" : `- part ${n}`,
  }));
  try {
    // 540,000 characters over three interleaved channels: six times the
    // old ceiling.
    const all = busyDay(client, 60, 9_000, ["alpha", "beta", "gamma"]);
    const result = await summarizeDiscordActivity(DATE, client, llm, dir, {});

    assertEquals(result.failed, undefined, result.error);
    assertEquals(result.messageCount, 60);
    assertEquals(result.conversationIds.length, 3);
    assertEquals(result.summary, "- the whole day");
    assert(result.batchCount! >= 2, "the day was split");

    const batches = prompts.filter(isBatch);
    assertEquals(batches.length, result.batchCount);
    // Every message, once.
    const seen = batches.flatMap(markers);
    assertEquals([...seen].sort(), [...all].sort());
    // In time order inside each batch, and the batches in order.
    for (const batch of batches) {
      const positions = markers(batch).map((m) => all.indexOf(m));
      assertEquals(
        positions,
        [...positions].sort((a, b) => a - b),
      );
    }
    assertEquals(batches.flatMap(markers), all);
    // Every request fits the ceiling.
    for (const prompt of prompts) assert(prompt.length <= CEILING);
    // One combining pass, fed every batch's summary.
    const combines = prompts.filter(isCombine);
    assertEquals(combines.length, 1);
    for (let i = 1; i <= result.batchCount!; i++) {
      assert(
        combines[0].includes(`- part ${i}`),
        `part ${i} reached the combine`,
      );
    }
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a conversation cannot vanish, and the newest message is not the one dropped", async () => {
  const { client, dir } = makeDb();
  const { llm, prompts } = standIn(() => ({ text: "- a summary" }));
  try {
    discordConversation(client, "alpha", "alpha");
    discordConversation(client, "beta", "beta");
    put(client, "alpha", "user", "[alpha 01:00] " + filler(70), 60);
    put(client, "beta", "user", "[beta 02:00] " + "b".repeat(55_000), 120);
    put(client, "beta", "assistant", "[beta 03:00] " + "c".repeat(55_000), 180);
    put(client, "alpha", "user", "[alpha 05:00] " + filler(70), 300);

    const result = await summarizeDiscordActivity(DATE, client, llm, dir, {});
    assertEquals(result.failed, undefined, result.error);
    const seen = prompts.filter(isBatch).flatMap((p) =>
      ["[alpha 01:00]", "[beta 02:00]", "[beta 03:00]", "[alpha 05:00]"].filter(
        (m) => p.includes(m),
      )
    );
    assertEquals(seen, [
      "[alpha 01:00]",
      "[beta 02:00]",
      "[beta 03:00]",
      "[alpha 05:00]",
    ]);
    assertEquals(result.conversationIds.sort(), ["alpha", "beta"]);
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a message too long for any batch arrives in numbered parts", async () => {
  const { client, dir } = makeDb();
  const { llm, prompts } = standIn(() => ({ text: "- a summary" }));
  try {
    discordConversation(client, "alpha", "alpha");
    put(client, "alpha", "user", "[before] " + filler(200), 60);
    const long = `[start] ${filler(74_000)} [middle] ${filler(74_000)} [end]`;
    put(client, "alpha", "assistant", long, 61);
    put(client, "alpha", "user", "[after] " + filler(200), 62);

    const result = await summarizeDiscordActivity(DATE, client, llm, dir, {});
    assertEquals(result.failed, undefined, result.error);
    const batches = prompts.filter(isBatch);
    for (
      const marker of ["[before]", "[start]", "[middle]", "[end]", "[after]"]
    ) {
      assertEquals(
        batches.flatMap((p) => (p.includes(marker) ? [marker] : [])).length,
        1,
        `${marker} arrives exactly once`,
      );
    }
    assert(
      batches.some((p) => p.includes("(part 1 of")) &&
        batches.some((p) => p.includes("(part 2 of")),
      "the long message is numbered",
    );
    for (const prompt of prompts) assert(prompt.length <= CEILING);
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a failed batch fails the stage: nothing is marked, nothing summarized", async () => {
  const { client, dir } = makeDb();
  const { llm, prompts } = standIn((n) => ({
    text: "- a summary",
    error: n === 2 ? "connection reset by provider" : undefined,
  }));
  try {
    busyDay(client, 30, 9_000, ["alpha", "beta"]);
    const result = await summarizeDiscordActivity(DATE, client, llm, dir, {});
    assertEquals(result.failed, true);
    assertEquals(result.summary, "");
    assertEquals(result.conversationIds, []);
    assertEquals(result.error, "connection reset by provider");
    assertEquals(prompts.length, 2, "it stops at the failure");
    assert(result.batchCount! >= 2);
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a batch cut off at the output limit is summarized again as two halves", async () => {
  const { client, dir } = makeDb();
  const { llm, prompts } = standIn((n) => ({
    text: "- a summary",
    finish: n === 1 ? "length" : "stop",
  }));
  try {
    discordConversation(client, "alpha", "alpha");
    put(client, "alpha", "user", "[one] " + filler(40_000), 60);
    put(client, "alpha", "assistant", "[two] " + filler(40_000), 61);

    const result = await summarizeDiscordActivity(DATE, client, llm, dir, {});
    assertEquals(result.failed, undefined, result.error);
    assertEquals(prompts.length, 3, "the cut-off try, then its two halves");
    assertEquals(result.summary, "- a summary\n- a summary");
    assertEquals(result.batchCount, 1);
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a single line that still cuts off fails the stage, as does an empty reply", async () => {
  const cutOff = makeDb();
  const cutStandIn = standIn(() => ({ text: "- a summ", finish: "length" }));
  discordConversation(cutOff.client, "alpha", "alpha");
  put(cutOff.client, "alpha", "user", "[one] " + filler(200), 60);
  const cut = await summarizeDiscordActivity(
    DATE,
    cutOff.client,
    cutStandIn.llm,
    cutOff.dir,
    {},
  );
  assertEquals(cut.failed, true);
  assert(cut.error!.includes("cut off"));
  assertEquals(cut.conversationIds, []);

  const empty = makeDb();
  const emptyStandIn = standIn(() => ({ text: "" }));
  discordConversation(empty.client, "alpha", "alpha");
  put(empty.client, "alpha", "user", "[one] " + filler(200), 60);
  const blank = await summarizeDiscordActivity(
    DATE,
    empty.client,
    emptyStandIn.llm,
    empty.dir,
    {},
  );
  assertEquals(blank.failed, true);
  assert(blank.error!.includes("empty"));
  assertEquals(blank.conversationIds, []);

  for (const d of [cutOff, empty]) {
    d.client.close();
    Deno.removeSync(d.dir, { recursive: true });
  }
});

Deno.test("a quiet day is not a failure", async () => {
  const { client, dir } = makeDb();
  const { llm, prompts } = standIn(() => ({ text: "- a summary" }));
  try {
    const result = await summarizeDiscordActivity(DATE, client, llm, dir, {});
    assertEquals(result, {
      summary: "",
      syntheticChatId: "",
      conversationIds: [],
    });
    assertEquals(prompts.length, 0);
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("splitIntoBatches: nothing is lost, order holds, every batch fits", () => {
  const line = (n: number, chars: number) => ({
    id: `id-${n}`,
    conversationId: "c",
    prefix: `[10:00] Srv / #c — **User**`,
    content: `${String(n).padStart(3, "0")}${filler(chars - 3)}`,
  });
  const lines = [
    line(1, 60),
    line(2, 60),
    line(3, 60),
    line(4, 450), // longer than the budget: numbered parts
    line(5, 60),
  ];
  const batches = splitIntoBatches(lines, 150);
  const flat = batches.flat();
  // Every batch within the budget.
  for (const batch of batches) {
    assert(
      batch.reduce((n, l) => n + l.prefix.length + l.content.length + 3, 0) <=
        150,
    );
  }
  // The short lines arrive whole and in order; the long one in parts, in order.
  assertEquals(
    flat.filter((l) => l.id !== "id-4").map((l) => l.content.slice(0, 3)),
    ["001", "002", "003", "005"],
  );
  const parts = flat.filter((l) => l.id === "id-4");
  assert(parts.length > 1);
  assertEquals(
    parts.map((p) => p.content).join(""),
    lines[3].content,
    "the parts carry the whole message",
  );
  assert(parts[0].prefix.includes("(part 1 of"));
  assert(parts.at(-1)!.prefix.includes(`(part ${parts.length} of`));
});

/** The daily writer with Discord switched into daily memories. */
async function writerDay(
  discordReplies: (n: number) => Reply,
): Promise<
  { written: string | null; calls: number; client: DBClient; dir: string }
> {
  const { client, dir } = makeDb();
  Deno.mkdirSync(`${dir}/.psycheros`);
  Deno.writeTextFileSync(
    `${dir}/.psycheros/discord-gateway.json`,
    JSON.stringify({
      includeInDailyMemories: true,
      servers: [{ id: "1", name: "Srv" }],
    }),
  );
  client.getRawDb().exec(
    `INSERT INTO conversations (id, title, created_at, updated_at, source_type)
     VALUES ('web', 'a chat', '${DAY}T01:00:00.000Z', '${DAY}T01:00:00.000Z', 'web')`,
  );
  put(client, "web", "user", "we planned the greenhouse", 61);
  put(client, "web", "assistant", "the seedlings come inside", 62);
  discordConversation(client, "discord", "general");
  put(client, "discord", "user", "[on discord] the boat is back", 63);

  let written: string | null = null;
  const mcp = {
    async createMemory(_g: string, _d: string, content: string) {
      written = content;
      return true;
    },
  } as unknown as MCPClient;
  let discordCalls = 0;
  const { llm } = standIn((_n, prompt) => {
    if (prompt.includes("My Discord conversations:")) {
      discordCalls++;
      return discordReplies(discordCalls);
    }
    return {
      text: "- we planned the greenhouse [chat:web]\n{start}[chat:web]{end}",
      finish: "stop",
    };
  });
  const memory = await summarizeDay(DATE, client, mcp, dir, undefined, {
    llm,
    mainLlm: llm,
  });
  return { written: memory ? written : null, calls: discordCalls, client, dir };
}

Deno.test("when the Discord part fails, no memory is written for the day yet", async () => {
  const day = await writerDay(() => ({ text: "", error: "provider down" }));
  try {
    assertEquals(day.written, null, "nothing was written");
    assertEquals(day.client.getMemorySummary(DAY, "daily"), null, "no record");
    assertEquals(
      day.client.isChatSummarized("discord", DAY),
      false,
      "the Discord conversation is not marked",
    );
    assertEquals(
      day.client.isChatSummarized("web", DAY),
      false,
      "nor is the web one — the day is retried whole",
    );
  } finally {
    day.client.close();
    Deno.removeSync(day.dir, { recursive: true });
  }
});

Deno.test("when the Discord part succeeds, the day's memory carries it and everything is marked", async () => {
  const day = await writerDay(() => ({ text: "- the boat came back" }));
  try {
    assert(day.written !== null, "a memory was written");
    assertEquals(
      day.client.getMemorySummary(DAY, "daily") !== null,
      true,
    );
    assertEquals(day.client.isChatSummarized("discord", DAY), true);
    assertEquals(day.client.isChatSummarized("web", DAY), true);
  } finally {
    day.client.close();
    Deno.removeSync(day.dir, { recursive: true });
  }
});
