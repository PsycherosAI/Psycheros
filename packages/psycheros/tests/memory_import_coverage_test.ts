/**
 * Imported threads: history is pre-consumed, future messages are live.
 *
 * The chats importer tags conversations source_type='import'. The
 * catch-up used to exclude that tag wholesale — which also muted every
 * message a resumed thread gained after the import. Now the importer
 * records the dates an import already carries as consumed and the
 * exclusion is gone: only history is pre-marked, only the future is
 * queued. The ledger markers hang off one synthetic memory_summaries
 * parent, which the startup integrity check must leave alone — deleting
 * it would cascade the coverage away and re-open the whole history.
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { DBClient, IMPORT_COVERAGE_SUMMARY_ID } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import { repairOrphanedSummaries } from "../src/memory/trigger.ts";
import type { MCPClient } from "../src/mcp-client/mod.ts";

const MOD = "-13 hours";

function makeClient(): { client: DBClient; dbPath: string } {
  const dbPath = Deno.makeTempFileSync({ suffix: ".db" });
  const raw = new Database(dbPath);
  initializeSchema(raw);
  raw.close();
  return { client: new DBClient(dbPath), dbPath };
}

function insertConversation(
  client: DBClient,
  id: string,
  sourceType: string | null,
): void {
  client.getRawDb().exec(
    `INSERT INTO conversations (id, title, created_at, updated_at, source_type)
     VALUES (?, 'imported thread', '2025-04-25T00:00:00.000Z', '2025-04-25T00:00:00.000Z', ?)`,
    [id, sourceType],
  );
}

function insertMessage(
  client: DBClient,
  id: string,
  conversationId: string,
  createdAt: string | null,
): void {
  client.getRawDb().exec(
    `INSERT INTO messages (id, conversation_id, role, content, created_at)
     VALUES (?, ?, 'user', 'something worth keeping', ?)`,
    [id, conversationId, createdAt],
  );
}

Deno.test({
  name: "the backfill marks imported history as consumed, exactly once",
  fn() {
    const { client, dbPath } = makeClient();
    try {
      insertConversation(client, "imp-a", "import");
      insertMessage(client, "m1", "imp-a", "2025-04-25T20:00:00.000Z");
      insertMessage(client, "m2", "imp-a", "2025-04-26T20:00:00.000Z");
      // A live conversation on its own date stays queued.
      insertConversation(client, "web-a", "web");
      insertMessage(client, "m4", "web-a", "2026-06-01T20:00:00.000Z");

      assertEquals(client.backfillImportChatCoverage(MOD), true);
      assertEquals(client.backfillImportChatCoverage(MOD), false);

      const queued = client.getUnsummarizedDates(MOD);
      assertEquals(queued.includes("2025-04-25"), false);
      assertEquals(queued.includes("2025-04-26"), false);
      assertEquals(queued.includes("2026-06-01"), true);

      const raw = client.getRawDb();
      // No undated junk row.
      assertEquals(
        raw.prepare(
          "SELECT COUNT(*) AS c FROM summarized_chats WHERE message_date IS NULL",
        ).get<{ c: number }>()!.c,
        0,
      );
      // The one-time marker is what makes it one-time.
      assertEquals(
        raw.prepare(
          "SELECT value FROM app_metadata WHERE key = 'import_chat_coverage_backfilled'",
        ).get() !== undefined,
        true,
      );
    } finally {
      client.close();
      Deno.removeSync(dbPath);
    }
  },
});

Deno.test({
  name: "a date an imported thread gains after the backfill stays queued",
  fn() {
    const { client, dbPath } = makeClient();
    try {
      insertConversation(client, "imp-a", "import");
      insertMessage(client, "m1", "imp-a", "2025-04-25T20:00:00.000Z");
      assertEquals(client.backfillImportChatCoverage(MOD), true);

      // The thread keeps being used — that date is live, not history.
      insertMessage(client, "m2", "imp-a", "2025-05-02T20:00:00.000Z");

      assertEquals(
        client.getUnsummarizedDates(MOD).includes("2025-05-02"),
        true,
      );
    } finally {
      client.close();
      Deno.removeSync(dbPath);
    }
  },
});

Deno.test({
  name: "the importer marks a fresh import without arming the backfill",
  fn() {
    const { client, dbPath } = makeClient();
    try {
      insertConversation(client, "imp-b", "import");
      insertMessage(client, "m1", "imp-b", "2025-04-25T20:00:00.000Z");

      client.markImportConversationsCovered(MOD);

      const raw = client.getRawDb();
      assertEquals(
        client.getUnsummarizedDates(MOD).includes("2025-04-25"),
        false,
      );
      // Per-import marking must not trip the one-time boot backfill.
      assertEquals(
        raw.prepare(
          "SELECT value FROM app_metadata WHERE key = 'import_chat_coverage_backfilled'",
        ).get(),
        undefined,
      );
      assertEquals(
        client.backfillImportChatCoverage(MOD),
        true,
      );
    } finally {
      client.close();
      Deno.removeSync(dbPath);
    }
  },
});

Deno.test({
  name: "the startup integrity check leaves the coverage ledger alone",
  async fn() {
    const { client, dbPath } = makeClient();
    try {
      insertConversation(client, "imp-a", "import");
      insertMessage(client, "m1", "imp-a", "2025-04-25T20:00:00.000Z");
      client.backfillImportChatCoverage(MOD);

      // A genuinely orphaned record: no memory behind it.
      client.createMemorySummary(
        "2016-01-01",
        "daily",
        "entity-core://2016-01-01",
        [],
      );

      const stub = {
        async readMemoryOrThrow() {
          return null;
        },
      } as unknown as MCPClient;
      const cleared = await repairOrphanedSummaries(client, stub);

      assertEquals(cleared >= 1, true);
      assertEquals(client.getMemorySummary("2016-01-01", "daily"), null);

      // The coverage parent and its rows survived the walk.
      assertEquals(
        client.getMemorySummary("1970-01-01", "daily")?.filePath,
        "import://backfill",
      );
      assertEquals(
        client.getRawDb().prepare(
          "SELECT COUNT(*) AS c FROM summarized_chats WHERE summary_id = ?",
        ).get<{ c: number }>(IMPORT_COVERAGE_SUMMARY_ID)!.c > 0,
        true,
      );
    } finally {
      client.close();
      Deno.removeSync(dbPath);
    }
  },
});

function insertLoomSummary(
  client: DBClient,
  id: string,
  date: string,
  chatId: string,
  createdAt: string,
): void {
  client.getRawDb().exec(
    `INSERT INTO memory_summaries (id, date, granularity, file_path, chat_ids, created_at)
     VALUES (?, ?, 'daily', 'import://loom', ?, ?)`,
    [id, date, JSON.stringify([chatId]), createdAt],
  );
}

Deno.test({
  name:
    "the coverage line is the import's landing moment, not the ledger's first boot",
  fn() {
    const { client, dbPath } = makeClient();
    try {
      // A legacy import: the loom ledger recorded its landing moment.
      insertConversation(client, "imp-a", "import");
      insertLoomSummary(
        client,
        "loom-daily-2026-12-01",
        "2026-12-01",
        "imp-a",
        "2026-12-02T18:00:00.000Z",
      );
      insertMessage(client, "m1", "imp-a", "2026-12-01T20:00:00.000Z"); // history
      insertMessage(client, "m2", "imp-a", "2026-12-05T20:00:00.000Z"); // after landing
      insertMessage(client, "m3", "imp-a", "2026-12-15T20:00:00.000Z"); // after landing

      client.backfillImportChatCoverage(MOD);

      const queued = client.getUnsummarizedDates(MOD);
      // History through the landing day stays consumed…
      assertEquals(queued.includes("2026-12-01"), false);
      // …and everything the thread gained after landing is queued.
      assertEquals(queued.includes("2026-12-05"), true);
      assertEquals(queued.includes("2026-12-15"), true);
    } finally {
      client.close();
      Deno.removeSync(dbPath);
    }
  },
});

Deno.test({
  name: "the repair releases days a late updater's ledger swallowed",
  fn() {
    const { client, dbPath } = makeClient();
    try {
      insertConversation(client, "imp-a", "import");
      insertLoomSummary(
        client,
        "loom-daily-2026-12-01",
        "2026-12-01",
        "imp-a",
        "2026-12-02T18:00:00.000Z",
      );
      insertMessage(client, "m1", "imp-a", "2026-12-01T20:00:00.000Z");
      insertMessage(client, "m2", "imp-a", "2026-12-15T20:00:00.000Z");

      // The old ledger: everything existing got consumed at boot, including
      // days the thread gained after landing.
      client.markImportConversationsCovered(MOD);
      assertEquals(
        client.getUnsummarizedDates(MOD).includes("2026-12-15"),
        false,
      );

      const released = client.repairImportCoverageForLateUpdaters(MOD);
      assertEquals(released, 1);
      assertEquals(
        client.getUnsummarizedDates(MOD).includes("2026-12-15"),
        true,
      );
      // One-time: a second run releases nothing further.
      assertEquals(client.repairImportCoverageForLateUpdaters(MOD), 0);
      // The import day and its history stay consumed.
      assertEquals(
        client.getUnsummarizedDates(MOD).includes("2026-12-01"),
        false,
      );
    } finally {
      client.close();
      Deno.removeSync(dbPath);
    }
  },
});

Deno.test({
  name: "chats the ledger cannot date stay conservative under the repair",
  fn() {
    const { client, dbPath } = makeClient();
    try {
      insertConversation(client, "imp-a", "import");
      insertLoomSummary(
        client,
        "loom-daily-2026-12-01",
        "2026-12-01",
        "imp-a",
        "2026-12-02T18:00:00.000Z",
      );
      insertMessage(client, "m1", "imp-a", "2026-12-01T20:00:00.000Z");
      // A second import with no ledger date: the landing moment is unknown.
      insertConversation(client, "imp-b", "import");
      insertMessage(client, "m2", "imp-b", "2025-04-25T20:00:00.000Z");
      insertMessage(client, "m3", "imp-b", "2026-06-01T20:00:00.000Z");

      client.backfillImportChatCoverage(MOD);

      // The undated chat keeps the conservative line: everything existing is
      // consumed, including its later history.
      const queued = client.getUnsummarizedDates(MOD);
      assertEquals(queued.includes("2025-04-25"), false);
      assertEquals(queued.includes("2026-06-01"), false);

      // The repair only touches chats it can date, and imp-a has nothing to
      // release (its backfill already drew the line at landing).
      assertEquals(client.repairImportCoverageForLateUpdaters(MOD), 0);
      const after = client.getUnsummarizedDates(MOD);
      assertEquals(after.includes("2025-04-25"), false);
      assertEquals(after.includes("2026-12-01"), false);
    } finally {
      client.close();
      Deno.removeSync(dbPath);
    }
  },
});
