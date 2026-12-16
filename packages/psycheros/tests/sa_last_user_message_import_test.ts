/**
 * The <last_user_message> lines of the <situational_awareness> block count
 * the messages a thread gained after an import.
 *
 * The lookup behind them carried the same pre-import source filter the
 * inactivity clock did (pulse_inactivity_import_test.ts): while the person
 * was writing in an imported thread, the entity was told their last
 * message was an older one in a web thread — or was told nothing.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Database } from "@db/sqlite";
import { initializeSchema } from "../src/db/schema.ts";
import { DBClient } from "../src/db/client.ts";
import { buildSituationalAwareness } from "../src/entity/turn-context.ts";

function makeClient(): { client: DBClient; cleanup: () => void } {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-sa-import-",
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
    } catch { /* already gone */ }
  };
  return { client, cleanup };
}

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

function thread(
  client: DBClient,
  title: string,
  sourceType: string,
): string {
  return client.createConversation(title, { sourceType }).id;
}

function userMessage(
  client: DBClient,
  conversationId: string,
  createdAt: string,
  pulseId: string | null = null,
): void {
  client.getRawDb().exec(
    `INSERT INTO messages (id, conversation_id, role, content, created_at, pulse_id)
     VALUES (?, ?, 'user', 'a message', ?, ?)`,
    [crypto.randomUUID(), conversationId, createdAt, pulseId],
  );
}

/** The block as the entity reads it in the given thread, from the live lookup. */
function blockIn(client: DBClient, conversationId: string, title: string) {
  const block = buildSituationalAwareness({
    lastInteraction: client.getLatestUserInteraction(),
    conversation: { id: conversationId, title },
  });
  assert(block !== undefined, "the block renders");
  return block;
}

Deno.test("a message in an imported thread is the entity's last user message", () => {
  const { client, cleanup } = makeClient();
  try {
    const imported = thread(client, "Trip planning", "import");
    const at = minutesAgo(30);
    userMessage(client, imported, at);

    assertEquals(client.getLatestUserInteraction(), {
      createdAt: at,
      conversationId: imported,
      title: "Trip planning",
    });

    const block = blockIn(client, imported, "Trip planning");
    assertStringIncludes(
      block,
      "<last_user_message>",
      "the lines are there at all",
    );
    assertStringIncludes(
      block,
      `<conversation id="${imported}" title="Trip planning" />`,
      "and they name the imported thread",
    );
  } finally {
    cleanup();
  }
});

Deno.test("the imported thread outranks an older web thread", () => {
  const { client, cleanup } = makeClient();
  try {
    userMessage(client, thread(client, "Older thread", "web"), minutesAgo(180));
    const imported = thread(client, "Trip planning", "import");
    const at = minutesAgo(2);
    userMessage(client, imported, at);

    assertEquals(client.getLatestUserInteraction(), {
      createdAt: at,
      conversationId: imported,
      title: "Trip planning",
    });
  } finally {
    cleanup();
  }
});

Deno.test("pulse, discord and workspace messages are not the person's", () => {
  const { client, cleanup } = makeClient();
  try {
    const web = thread(client, "Web thread", "web");
    const at = minutesAgo(30);
    userMessage(client, web, at);

    const pulse = client.createPulse({
      name: "Check-in",
      promptText: "check in",
      enabled: true,
      triggerType: "inactivity",
      inactivityThresholdSeconds: 900,
    });
    userMessage(client, web, minutesAgo(1), pulse.id);
    userMessage(client, thread(client, "Channel", "discord"), minutesAgo(1));
    userMessage(
      client,
      thread(client, "Scratchpad", "workspace"),
      minutesAgo(1),
    );

    assertEquals(client.getLatestUserInteraction(), {
      createdAt: at,
      conversationId: web,
      title: "Web thread",
    });
  } finally {
    cleanup();
  }
});
