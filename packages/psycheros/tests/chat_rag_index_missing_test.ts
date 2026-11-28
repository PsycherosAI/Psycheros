/**
 * Chat-memory search's backfill: the stored messages with no embedding get
 * one, and only the ones the chat loop would have indexed — not deleted
 * messages, not workspace scratchpads, not Discord channels.
 */

import { assertEquals, assertStrictEquals } from "@std/assert";
import { join } from "@std/path";
import { ConversationRAG } from "../src/rag/conversation.ts";
import { DBClient } from "../src/db/client.ts";

const NOW = "2026-11-20T10:00:00.000Z";

async function scratch() {
  const dir = await Deno.makeTempDir({ prefix: "psycheros-chat-index-" });
  const db = new DBClient(join(dir, ".psycheros", "psycheros.db"));
  const raw = db.getRawDb();
  const conversation = raw.prepare(
    "INSERT INTO conversations (id, title, created_at, updated_at, source_type) VALUES (?, ?, ?, ?, ?)",
  );
  conversation.run("c-web", "Web", NOW, NOW, "web");
  conversation.run("c-older", "Older", NOW, NOW, null);
  conversation.run("c-import", "Imported", NOW, NOW, "import");
  conversation.run("c-work", "Work", NOW, NOW, "workspace");
  conversation.run("c-channel", "Channel", NOW, NOW, "discord");
  conversation.finalize();
  const message = raw.prepare(
    "INSERT INTO messages (id, conversation_id, role, content, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const add = (
    id: string,
    conv: string,
    role: string,
    content: string,
    deleted: string | null = null,
  ) => message.run(id, conv, role, content, NOW, deleted);
  add("m-web", "c-web", "user", "a message that is long enough");
  add(
    "m-older",
    "c-older",
    "assistant",
    "an answer from before there was a kind",
  );
  add("m-import", "c-import", "user", "brought in from another platform");
  add("m-deleted", "c-web", "user", "a message the entity deleted later", NOW);
  add("m-short", "c-web", "user", "tiny");
  add("m-tool", "c-web", "tool", "a tool result that is long enough");
  add("m-work", "c-work", "user", "a scratchpad turn that is long enough");
  add(
    "m-channel",
    "c-channel",
    "user",
    "said in a channel, and it is long enough",
  );
  message.finalize();
  return { dir, db };
}

/** Stands in for the embedder: records the message and marks it indexed. */
function fakeIndexing(rag: ConversationRAG, db: DBClient, taken: string[]) {
  rag.indexMessage = async (id: string) => {
    taken.push(id);
    db.getRawDb().exec(
      `INSERT INTO message_embeddings (id, message_id, conversation_id, role, content, embedding, created_at)
       VALUES ('e-${id}', '${id}', 'c', 'user', 'x', NULL, '${NOW}')`,
    );
    return id;
  };
}

Deno.test("messages with no embedding get one, only those the chat loop would have indexed", async () => {
  const { dir, db } = await scratch();
  try {
    const rag = new ConversationRAG(db.getRawDb());
    const taken: string[] = [];
    fakeIndexing(rag, db, taken);

    const result = await rag.indexMissing();

    assertEquals(taken.sort(), ["m-import", "m-older", "m-web"]);
    assertEquals(result, { indexed: 3, failed: 0 });
    // A second pass finds nothing to do.
    assertEquals(await rag.indexMissing(), { indexed: 0, failed: 0 });
    assertEquals(taken.length, 3);
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a pass already running is joined, not repeated", async () => {
  const { dir, db } = await scratch();
  try {
    const rag = new ConversationRAG(db.getRawDb());
    const taken: string[] = [];
    fakeIndexing(rag, db, taken);

    const first = rag.indexMissing();
    const second = rag.indexMissing();
    assertStrictEquals(first, second);
    assertEquals(await first, { indexed: 3, failed: 0 });
    assertEquals(taken.length, 3);
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("messages that cannot be embedded are counted and the pass ends", async () => {
  const { dir, db } = await scratch();
  try {
    const rag = new ConversationRAG(db.getRawDb());
    rag.indexMessage = () => Promise.resolve(null);

    // Nothing gets indexed, so the same rows keep coming back; the pass
    // must stop on its own.
    assertEquals(await rag.indexMissing(), { indexed: 0, failed: 3 });
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});
