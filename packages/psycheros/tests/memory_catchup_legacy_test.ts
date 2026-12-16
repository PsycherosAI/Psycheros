/**
 * Legacy memory_summaries rows must not stop the daily catch-up.
 *
 * entity-loom-era rows carried over by imports keep chat_ids as bare
 * comma-joined id strings, not JSON. The catch-up skip branch re-reads
 * those rows for dates entity-core already owns — a strict JSON.parse
 * there once killed the whole loop on its first owned date: silently,
 * every day, so no daily memory after that date was ever written again.
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { DBClient, parseChatIds } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import { catchUpSummarization } from "../src/memory/trigger.ts";
import type { MCPClient } from "../src/mcp-client/mod.ts";

const LEGACY_CHAT_IDS =
  "680bca46-ae14-8009-ac08-8dd3a34c003b,680bd0df-43c0-8009-bf0e-d9f0615b360f";

Deno.test({
  name: "parseChatIds reads both stored shapes",
  fn() {
    assertEquals(parseChatIds('["a","b"]'), ["a", "b"]);
    assertEquals(parseChatIds(LEGACY_CHAT_IDS), [
      "680bca46-ae14-8009-ac08-8dd3a34c003b",
      "680bd0df-43c0-8009-bf0e-d9f0615b360f",
    ]);
    // Whitespace around a legacy id is noise, not part of the id.
    assertEquals(parseChatIds("a, b"), ["a", "b"]);
    assertEquals(parseChatIds(""), []);
    assertEquals(parseChatIds("[]"), []);
  },
});

Deno.test({
  name: "getMemorySummary reads an entity-loom-era comma-joined row",
  fn() {
    const path = Deno.makeTempFileSync({ suffix: ".db" });
    const raw = new Database(path);
    initializeSchema(raw);
    raw.exec(
      `INSERT INTO memory_summaries (id, date, granularity, file_path, chat_ids, created_at)
       VALUES ('loom-daily-2025-04-25', '2025-04-25', 'daily', 'entity-core://2025-04-25', '${LEGACY_CHAT_IDS}', '2026-05-03T21:18:00.387Z')`,
    );
    raw.close();
    const client = new DBClient(path);
    try {
      const summary = client.getMemorySummary("2025-04-25", "daily");
      assertEquals(summary?.id, "loom-daily-2025-04-25");
      assertEquals(summary?.chatIds, [
        "680bca46-ae14-8009-ac08-8dd3a34c003b",
        "680bd0df-43c0-8009-bf0e-d9f0615b360f",
      ]);
      // The reuse path the skip branch takes survives the same row.
      const reused = client.upsertMemorySummary(
        "2025-04-25",
        "daily",
        "entity-core://2025-04-25",
        [],
      );
      assertEquals(reused, "loom-daily-2025-04-25");
    } finally {
      client.close();
      Deno.removeSync(path);
    }
  },
});

/**
 * Simulates any throw inside a skip-branch date (the poisoned legacy row
 * is the historical one) and asserts the days queued behind it still get
 * their markers instead of starving behind a dead loop.
 */
class PoisonedDateDB extends DBClient {
  override upsertMemorySummary(
    date: string,
    granularity: "daily" | "weekly" | "monthly" | "yearly",
    filePath: string,
    chatIds: string[],
  ): string {
    if (date === "2025-04-25") {
      throw new Error("simulated legacy-row poison");
    }
    return super.upsertMemorySummary(date, granularity, filePath, chatIds);
  }
}

Deno.test({
  name: "a poisoned owned date does not starve the days queued behind it",
  async fn() {
    const dbPath = Deno.makeTempFileSync({ suffix: ".db" });
    const dataDir = Deno.makeTempDirSync();
    const raw = new Database(dbPath);
    initializeSchema(raw);
    raw.exec(
      `INSERT INTO conversations (id, title, created_at, updated_at)
       VALUES ('chat-a', NULL, '2025-04-26T12:00:00.000Z', '2025-04-26T12:00:00.000Z'),
              ('chat-b', NULL, '2025-04-25T12:00:00.000Z', '2025-04-25T12:00:00.000Z');
       INSERT INTO messages (id, conversation_id, role, content, created_at)
       VALUES ('m-a', 'chat-a', 'user', 'hello from the day after', '2025-04-26T12:00:00.000Z'),
              ('m-b', 'chat-b', 'user', 'hello from the poisoned day', '2025-04-25T12:00:00.000Z');`,
    );
    raw.close();
    const client = new PoisonedDateDB(dbPath);
    // Both queued dates are owned by entity-loom memories, so the loop
    // stays on the skip branch and never reaches the summarizer.
    const ownedLoomDays = {
      async listMemories() {
        return {
          memories: [
            {
              date: "2025-04-25_entity-loom.md",
              sourceInstance: "entity-loom",
            },
            {
              date: "2025-04-26_entity-loom.md",
              sourceInstance: "entity-loom",
            },
          ],
          total: 2,
        };
      },
    } as unknown as MCPClient;
    try {
      const summarized = await catchUpSummarization(
        client,
        ownedLoomDays,
        dataDir,
      );
      assertEquals(summarized, 0);
      // The poisoned day logged and moved on: the day behind it got its
      // conversation markers and leaves the queue.
      assertEquals(client.getUnsummarizedDates().includes("2025-04-26"), false);
      // The poisoned day itself stays queued — the next catch-up retries
      // it, and a healthy row lets the skip branch finish the job.
      assertEquals(client.getUnsummarizedDates().includes("2025-04-25"), true);
    } finally {
      client.close();
      Deno.removeSync(dbPath);
      Deno.removeSync(dataDir, { recursive: true });
    }
  },
});
