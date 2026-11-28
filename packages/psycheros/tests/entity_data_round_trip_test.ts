/**
 * An entity export brought back: what a restore keeps. A message the entity
 * deleted or flagged stays that way, a conversation keeps its kind, and the
 * search indexes the restore clears are rebuilt.
 */

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import JSZip from "jszip";
import { DBClient } from "../src/db/client.ts";
import { importEntityData } from "../src/server/entity-data.ts";
import { exportBundle } from "../src/server/entity-export.ts";
import type { RouteContext } from "../src/server/routes.ts";

const NOW = "2026-11-20T10:00:00.000Z";

function seed(db: DBClient) {
  const raw = db.getRawDb();
  const conversation = raw.prepare(
    "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
  );
  conversation.run("c-web", "Web chat", NOW, NOW);
  conversation.finalize();
  raw.exec(
    `INSERT INTO conversations (id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name)
     VALUES ('c-channel', 'A channel', '${NOW}', '${NOW}', 'discord', 'srv-1', 'A server', 'ch-1', 'general')`,
  );
  const message = raw.prepare(
    "INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  message.run("m-live", "c-web", "user", "a message that is long enough", NOW);
  message.run(
    "m-channel",
    "c-channel",
    "user",
    "said in a channel, and it is long enough",
    NOW,
  );
  message.finalize();
  raw.exec(
    `INSERT INTO messages (id, conversation_id, role, content, created_at, deleted_at)
     VALUES ('m-deleted', 'c-web', 'assistant', 'a reply the entity deleted later', '${NOW}', '2026-11-21T10:00:00.000Z')`,
  );
  raw.exec(
    `INSERT INTO messages (id, conversation_id, role, content, created_at, is_glitched)
     VALUES ('m-glitched', 'c-web', 'assistant', 'a garbled reply that was flagged', '${NOW}', 1)`,
  );
}

function row(db: DBClient, sql: string, ...params: unknown[]) {
  const stmt = db.getRawDb().prepare(sql);
  try {
    return stmt.get(...params as never[]);
  } finally {
    stmt.finalize();
  }
}

Deno.test("a restored export keeps deleted and flagged messages, and each conversation's kind", async () => {
  const from = await Deno.makeTempDir({ prefix: "psycheros-export-from-" });
  const into = await Deno.makeTempDir({ prefix: "psycheros-export-into-" });
  const source = new DBClient(join(from, ".psycheros", "psycheros.db"));
  const target = new DBClient(join(into, ".psycheros", "psycheros.db"));
  try {
    seed(source);
    const bundle = await exportBundle(
      {
        dataRoot: from,
        projectRoot: from,
        db: source,
      } as unknown as RouteContext,
      { entity: true, media: false, settings: false },
      { skipEntityCore: true },
    );
    const zipBytes = await new Response(bundle.stream).bytes();

    // What the import asks for once the data is in.
    const asked = { chatSearch: 0, vaultSearch: 0 };
    const result = await importEntityData({
      dataRoot: into,
      projectRoot: into,
      db: target,
      chatRAG: {
        indexMissing: () => {
          asked.chatSearch++;
          return Promise.resolve({ indexed: 3, failed: 0 });
        },
      },
      vaultManager: {
        healMissingChunks: () => {
          asked.vaultSearch++;
          return Promise.resolve(2);
        },
      },
    } as unknown as RouteContext, zipBytes);
    assert(result.success, result.error);

    assertEquals(
      row(target, "SELECT deleted_at FROM messages WHERE id = 'm-deleted'"),
      { deleted_at: "2026-11-21T10:00:00.000Z" },
    );
    assertEquals(
      row(target, "SELECT is_glitched FROM messages WHERE id = 'm-glitched'"),
      { is_glitched: 1 },
    );
    assertEquals(
      row(
        target,
        "SELECT deleted_at, is_glitched FROM messages WHERE id = 'm-live'",
      ),
      { deleted_at: null, is_glitched: 0 },
    );
    assertEquals(
      row(
        target,
        "SELECT source_type, source_server_id, source_server_name, source_channel_id, source_channel_name FROM conversations WHERE id = 'c-channel'",
      ),
      {
        source_type: "discord",
        source_server_id: "srv-1",
        source_server_name: "A server",
        source_channel_id: "ch-1",
        source_channel_name: "general",
      },
    );
    // The search indexes the import clears get rebuilt.
    assertEquals(asked, { chatSearch: 1, vaultSearch: 1 });
    assertEquals(result.details?.psycheros.vault_search_reindexed, 2);
    assertEquals(
      result.details?.psycheros.chat_search_rebuild,
      "running in the background",
    );
  } finally {
    source.close();
    target.close();
    await Deno.remove(from, { recursive: true });
    await Deno.remove(into, { recursive: true });
  }
});

Deno.test("an export made before these fields existed still imports", async () => {
  const into = await Deno.makeTempDir({ prefix: "psycheros-export-old-" });
  const target = new DBClient(join(into, ".psycheros", "psycheros.db"));
  try {
    // The shape an older zip has: no conversation kind, no message state.
    const zip = new JSZip();
    zip.file(
      "manifest.json",
      JSON.stringify({
        schema_version: 1,
        parts: { psycheros: { conversations: true } },
      }),
    );
    zip.file(
      "psycheros/conversations.json",
      JSON.stringify([{
        id: "c-old",
        title: "Old chat",
        created_at: NOW,
        updated_at: NOW,
        messages: [{
          id: "m-old",
          role: "user",
          content: "a message from an older export",
          created_at: NOW,
        }],
      }]),
    );

    const result = await importEntityData(
      {
        dataRoot: into,
        projectRoot: into,
        db: target,
      } as unknown as RouteContext,
      await zip.generateAsync({ type: "uint8array" }),
    );
    assert(result.success, result.error);
    assertEquals(
      row(
        target,
        "SELECT source_type, deleted_at, is_glitched FROM conversations, messages WHERE messages.id = 'm-old'",
      ),
      { source_type: null, deleted_at: null, is_glitched: 0 },
    );
  } finally {
    target.close();
    await Deno.remove(into, { recursive: true });
  }
});
