/**
 * Soft-delete tombstone tests — the first archive wins. Deleting an
 * already-deleted message must never re-archive the tombstone notice in
 * place of the original: a retried, twice-approved write did exactly that,
 * and the content was lost for good.
 */

import { Database } from "@db/sqlite";
import { assertEquals } from "@std/assert";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import { manageMessageTool } from "../src/tools/manage-message.ts";
import type { ToolContext } from "../src/tools/types.ts";
import type { ToolResult } from "../src/types.ts";

function makeDb(): { client: DBClient; cleanup: () => void } {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-soft-delete-",
    suffix: ".db",
  });
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);
  const cleanup = () => {
    client.close();
    try {
      Deno.removeSync(path);
    } catch { /* gone */ }
  };
  return { client, cleanup };
}

const ORIGINAL = "the only copy of what was actually said";

function seeded() {
  const { client, cleanup } = makeDb();
  const conv = client.createConversation("soft-delete-test");
  const msg = client.addMessage(conv.id, { role: "user", content: ORIGINAL });
  return { client, cleanup, msg };
}

Deno.test("soft-delete: first delete archives the original and tombstones the content", () => {
  const { client, cleanup, msg } = seeded();
  try {
    const deleted = client.softDeleteMessage(msg.id, {
      deletedBy: "entity",
      reason: "first",
    });
    assertEquals(deleted?.deletedAt !== undefined, true);
    assertEquals(deleted?.content.includes("[message deleted by entity"), true);
    assertEquals(deleted?.content.includes(ORIGINAL), false);
  } finally {
    cleanup();
  }
});

Deno.test("soft-delete: deleting again keeps the first archive — the original survives", () => {
  const { client, cleanup, msg } = seeded();
  try {
    const first = client.softDeleteMessage(msg.id, {
      deletedBy: "entity",
      reason: "first",
    });
    // The re-applied write: a second approval of the same delete.
    const second = client.softDeleteMessage(msg.id, {
      deletedBy: "entity",
      reason: "second",
    });

    assertEquals(second?.content, first?.content);
    assertEquals(second?.deletedAt, first?.deletedAt);

    const restored = client.restoreMessage(msg.id);
    assertEquals(
      restored?.content,
      ORIGINAL,
      "restoring after a double delete must bring back the real original",
    );
  } finally {
    cleanup();
  }
});

Deno.test("soft-delete: unknown id is null", () => {
  const { client, cleanup } = makeDb();
  try {
    assertEquals(client.softDeleteMessage("nope"), null);
  } finally {
    cleanup();
  }
});

Deno.test("manage_message: a repeated delete says so instead of claiming a new one", async () => {
  const { client, cleanup, msg } = seeded();
  try {
    const run = (operation: string): Promise<ToolResult> =>
      manageMessageTool.execute(
        { message_id: msg.id, operation },
        {
          toolCallId: "t",
          conversationId: "c",
          db: client,
          config: {},
        } as unknown as ToolContext,
      );

    const first = await run("delete");
    assertEquals(first.content.includes("soft-deleted (tombstoned)"), true);
    const again = await run("delete");
    assertEquals(again.content.includes("already soft-deleted"), true);
    // A no-op, not a failure — an error result would invite another retry.
    assertEquals(Boolean(again.isError), false);

    // And the original is still what restore brings back.
    const restored = await run("restore");
    assertEquals(restored.content.includes("restored"), true);
    assertEquals(client.getMessageById(msg.id)?.content, ORIGINAL);
  } finally {
    cleanup();
  }
});
