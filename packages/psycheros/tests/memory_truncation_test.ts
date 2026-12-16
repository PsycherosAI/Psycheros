/**
 * A truncated summary must never become the memory of record.
 *
 * Daily summaries stream from the worker model, and the stream can end
 * early — a token cap the connection profile sized for chat, a provider
 * closing the socket, reasoning burning the budget. The partial text
 * used to be written as the memory and the day marked done, so a cut
 * off mid-word or mid-[chat:…] tag was enshrined forever. Now the
 * stream's own finish_reason is trusted: "length" means the day
 * regenerates on the main model before anything is written.
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { WORKER_MAX_TOKENS } from "../src/llm/mod.ts";
import type { LLMClient } from "../src/llm/mod.ts";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import { summarizeDay } from "../src/memory/summarizer.ts";
import type { MCPClient } from "../src/mcp-client/mod.ts";

const PARTIAL =
  "- only got this far before the wall [chat:imp-a] [via:psycheros]\n- Appendicit";

const FULL =
  "- complete thought one [chat:imp-a] [via:psycheros]\n- complete thought two [chat:imp-a] [via:psycheros]\n";

function truncatingWorker(maxTokensSeen: { value?: number }): LLMClient {
  const worker: Partial<LLMClient> = {
    async *chatStream(_messages, _tools, options) {
      maxTokensSeen.value = options?.maxTokens;
      yield { type: "content", content: PARTIAL };
      yield { type: "done", finishReason: "length" };
    },
  };
  return worker as unknown as LLMClient;
}

function failingWorker(): LLMClient {
  return {
    async *chatStream() {
      yield { type: "content", content: "- half a thought" };
      throw new Error("connection reset by provider");
    },
  } as unknown as LLMClient;
}

function goodMain(): LLMClient {
  return {
    async *chatStream() {
      yield { type: "content", content: FULL };
      yield { type: "done", finishReason: "stop" };
    },
  } as unknown as LLMClient;
}

function makeDb(): { client: DBClient; dbPath: string } {
  const dbPath = Deno.makeTempFileSync({ suffix: ".db" });
  const raw = new Database(dbPath);
  initializeSchema(raw);
  raw.close();
  return { client: new DBClient(dbPath), dbPath };
}

function seedDay(client: DBClient): void {
  const raw = client.getRawDb();
  raw.exec(
    `INSERT INTO conversations (id, title, created_at, updated_at)
     VALUES ('imp-a', 'the day', '2026-12-12T10:00:00.000Z', '2026-12-12T22:00:00.000Z');
     INSERT INTO messages (id, conversation_id, role, content, created_at)
     VALUES ('m1', 'imp-a', 'user', 'hello', '2026-12-12T10:00:00.000Z'),
            ('m2', 'imp-a', 'assistant', 'hi z', '2026-12-12T10:00:05.000Z');`,
  );
}

function memoryCapture(): { mcp: MCPClient; content: () => string | null } {
  let written: string | null = null;
  const mcp = {
    async createMemory(
      _granularity: string,
      _date: string,
      content: string,
      _chatIds: string[],
    ) {
      written = content;
      return true;
    },
  } as unknown as MCPClient;
  return { mcp, content: () => written };
}

Deno.test({
  name: "a worker summary cut at the token limit regenerates on the main model",
  async fn() {
    const { client, dbPath } = makeDb();
    seedDay(client);
    const dataDir = Deno.makeTempDirSync();
    const { mcp, content } = memoryCapture();
    const seen = { value: undefined as number | undefined };
    try {
      const memoryFile = await summarizeDay(
        new Date("2026-12-12T00:00:00Z"),
        client,
        mcp,
        dataDir,
        undefined,
        {
          llm: truncatingWorker(seen),
          mainLlm: goodMain(),
        },
      );
      // The regenerated text is the main model's complete pass.
      assertEquals(memoryFile?.content.includes("complete thought two"), true);
      assertEquals(memoryFile?.content.includes("Appendicit"), false);
      assertEquals(content()?.includes("complete thought two"), true);
      // The worker attempt was offered the summarizer's own room to write.
      assertEquals(seen.value, WORKER_MAX_TOKENS);
    } finally {
      client.close();
      Deno.removeSync(dbPath);
      Deno.removeSync(dataDir);
    }
  },
});

Deno.test({
  name:
    "a worker stream that dies mid-generation regenerates on the main model",
  async fn() {
    const { client, dbPath } = makeDb();
    seedDay(client);
    const dataDir = Deno.makeTempDirSync();
    const { mcp, content } = memoryCapture();
    try {
      const memoryFile = await summarizeDay(
        new Date("2026-12-12T00:00:00Z"),
        client,
        mcp,
        dataDir,
        undefined,
        {
          llm: failingWorker(),
          mainLlm: goodMain(),
        },
      );
      assertEquals(memoryFile?.content.includes("complete thought one"), true);
      assertEquals(content()?.includes("half a thought"), false);
    } finally {
      client.close();
      Deno.removeSync(dbPath);
      Deno.removeSync(dataDir);
    }
  },
});

Deno.test({
  name: "if even the main model truncates, the day fails instead of lying",
  async fn() {
    const { client, dbPath } = makeDb();
    seedDay(client);
    const dataDir = Deno.makeTempDirSync();
    const { mcp, content } = memoryCapture();
    try {
      await summarizeDay(
        new Date("2026-12-12T00:00:00Z"),
        client,
        mcp,
        dataDir,
        undefined,
        {
          llm: truncatingWorker({ value: undefined }),
          mainLlm: truncatingWorker({ value: undefined }),
        },
      );
      throw new Error("summarizeDay should have thrown");
    } catch (error) {
      assertEquals(
        (error as Error).message.includes("output token limit"),
        true,
      );
    }
    // Nothing was written, so the day stays queued for a real retry.
    assertEquals(content(), null);
    assertEquals(
      client.getMemorySummary("2026-12-12", "daily"),
      null,
    );
    client.close();
    Deno.removeSync(dbPath);
    Deno.removeSync(dataDir);
  },
});
