/**
 * Chat RAG retrieval renders a <t> timestamp from RetrievedMessage.createdAt.
 * That value must be the MESSAGE's created_at (when it was said), not the
 * embedding row's created_at (when it was indexed). Live messages embed
 * within seconds, so the two were indistinguishable until history imports
 * and re-index waves: the 2026-12-02 import indexed 2025-era messages, and
 * every retrieved chunk then claimed to have been said at import moment.
 */

import { assert, assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import {
  DEFAULT_EMBEDDING_DIMENSION,
  initializeSchema,
} from "../src/db/schema.ts";
import { loadVectorExtension, serializeVector } from "../src/db/vector.ts";
import {
  type ChatSearchOptions,
  ConversationRAG,
  formatChatHistoryForContext,
  type RetrievedMessage,
} from "../src/rag/conversation.ts";

const SAID_AT = "2025-06-06T15:56:17.875Z";
const INDEXED_AT = "2026-12-03T00:13:52.918Z";

// The vec0 module is gitignored — the daemon boot downloads it. On a fresh
// checkout (CI) it isn't there yet: skip the vec-path test rather than fail.
const vecAvailable = (() => {
  try {
    return loadVectorExtension(new Database(":memory:"));
  } catch {
    return false;
  }
})();

const vecSkipNote =
  "(skipped: no lib/vec0 module yet — the daemon boot downloads it)";

function flatVector(): number[] {
  return Array.from({ length: DEFAULT_EMBEDDING_DIMENSION }, () => 0.1);
}

function scratch(): Database {
  const db = new Database(":memory:");
  loadVectorExtension(db);
  initializeSchema(db);
  db.exec(
    "INSERT INTO conversations (id, title, created_at, updated_at, source_type) VALUES ('c1', 'Imported', ?, ?, 'import')",
    [SAID_AT, SAID_AT],
  );
  db.exec(
    "INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m1', 'c1', 'assistant', 'the wording I used that June night', ?)",
    [SAID_AT],
  );
  const embedding = serializeVector(flatVector());
  db.exec(
    "INSERT INTO message_embeddings (id, message_id, conversation_id, role, content, embedding, created_at) VALUES ('e1', 'm1', 'c1', 'assistant', 'the wording I used that June night', ?, ?)",
    [embedding, INDEXED_AT],
  );
  const row = db.prepare(
    "SELECT rowid FROM message_embeddings WHERE id = 'e1'",
  ).get<{ rowid: number }>();
  db.exec("INSERT INTO vec_messages (rowid, embedding) VALUES (?, ?)", [
    row!.rowid,
    embedding,
  ]);
  return db;
}

const SEARCH_OPTIONS: ChatSearchOptions = {
  query: "wording",
  queryEmbedding: flatVector(),
  limit: 5,
  minScore: 0.5,
};

/** Drive the in-memory fallback directly: wherever lib/vec0.so exists,
 * search() always takes the vec branch, so this branch would otherwise only
 * be exercised on machines without the module (CI). */
function inMemorySearch(rag: ConversationRAG) {
  return (
    rag as unknown as {
      searchInMemory: (
        queryEmbedding: number[],
        options: ChatSearchOptions,
      ) => Promise<RetrievedMessage[]>;
    }
  ).searchInMemory.bind(rag);
}

Deno.test(
  "retrieval carries the message's timestamp, not the index time (sqlite-vec path)",
  async () => {
    if (!vecAvailable) {
      console.log(vecSkipNote);
      return;
    }
    const db = scratch();
    try {
      const results = await new ConversationRAG(db).search(SEARCH_OPTIONS);
      assertEquals(results.length, 1);
      assertEquals(results[0].createdAt.toISOString(), SAID_AT);
    } finally {
      db.close();
    }
  },
);

Deno.test(
  "retrieval carries the message's timestamp, not the index time (in-memory cosine path)",
  async () => {
    const db = scratch();
    try {
      const rag = new ConversationRAG(db);
      const results = await inMemorySearch(rag)(flatVector(), SEARCH_OPTIONS);
      assertEquals(results.length, 1);
      assertEquals(results[0].createdAt.toISOString(), SAID_AT);
      const rendered = formatChatHistoryForContext(results, 1000);
      assert(rendered.includes("2025-06-06"));
      assert(!rendered.includes("2026-12"));
      assert(rendered.includes("[chat:c1]"));
    } finally {
      db.close();
    }
  },
);

Deno.test(
  "deleting a message removes its chunk — the index-time COALESCE stays defensive",
  async () => {
    const db = scratch();
    try {
      // message_embeddings.message_id is ON DELETE CASCADE, so orphan chunks
      // cannot exist through normal semantics; the COALESCE fallback in the
      // search queries is defense-in-depth for paths that bypass the FK.
      db.exec("DELETE FROM messages WHERE id = 'm1'");
      const rag = new ConversationRAG(db);
      const results = await inMemorySearch(rag)(flatVector(), SEARCH_OPTIONS);
      assertEquals(results.length, 0);
    } finally {
      db.close();
    }
  },
);
