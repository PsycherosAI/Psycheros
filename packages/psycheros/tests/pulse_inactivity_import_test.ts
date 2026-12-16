/**
 * Inactivity pulses count the messages a thread gained after an import.
 *
 * The inactivity clock reads the newest user message through a source
 * filter written before source_type='import' existed, so a thread brought
 * in by the chats importer never moved it: an install with only imported
 * threads skipped every tick with "No user message yet", and an install
 * with a web thread too went by that thread's last message while the
 * person was talking in the imported one.
 *
 * The engine constructor only stores references (no timers, no I/O), so
 * dummy LLM/tool handles are safe; the gate under test reads DBClient
 * state alone.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Database } from "@db/sqlite";
import { initializeSchema } from "../src/db/schema.ts";
import { DBClient } from "../src/db/client.ts";
import { Scheduler } from "../src/scheduler/scheduler.ts";
import { PulseEngine } from "../src/pulse/engine.ts";
import type { PulseRow } from "../src/types.ts";

const THRESHOLD_SECONDS = 900; // 15 min — the reported pulse

function makeEngine(): {
  client: DBClient;
  engine: PulseEngine;
  cleanup: () => void;
} {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-inactivity-import-",
    suffix: ".db",
  });
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);

  const scheduler = new Scheduler({
    db: client.getRawDb(),
    workerId: "test-worker",
    tickIntervalMs: 3_600_000, // never ticks on its own during the test
  });
  const engine = new PulseEngine(
    client,
    scheduler,
    () => {
      throw new Error("LLM not reachable in gate tests");
    },
    () => {
      throw new Error("tools not reachable in gate tests");
    },
    { projectRoot: "/tmp", dataRoot: "/tmp" },
  );

  const cleanup = () => {
    client.close();
    try {
      Deno.removeSync(path);
    } catch { /* already gone */ }
  };
  return { client, engine, cleanup };
}

function gate(engine: PulseEngine) {
  const inner = engine as unknown as {
    checkInactivityEligibility(
      pulse: PulseRow,
    ): { ok: true } | { ok: false; reason: string };
  };
  return (pulse: PulseRow) => inner.checkInactivityEligibility(pulse);
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function thread(client: DBClient, sourceType: string): string {
  return client.createConversation(`thread (${sourceType})`, { sourceType })
    .id;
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

function makePulse(client: DBClient): PulseRow {
  const pulse = client.createPulse({
    name: "Check-in",
    promptText: "check in",
    enabled: true,
    triggerType: "inactivity",
    inactivityThresholdSeconds: THRESHOLD_SECONDS,
  });
  return client.getPulse(pulse.id)!;
}

Deno.test("an imported thread's message starts the inactivity clock", () => {
  const { client, engine, cleanup } = makeEngine();
  try {
    const at = minutesAgo(30);
    userMessage(client, thread(client, "import"), at);
    const pulse = makePulse(client);

    assertEquals(
      client.getLastUserMessageTimestamp(),
      at,
      "the imported thread's message is the newest user message",
    );
    assertEquals(
      gate(engine)(pulse),
      { ok: true },
      "30 quiet minutes in an imported thread clear a 15-minute threshold",
    );
  } finally {
    cleanup();
  }
});

Deno.test("a new message in an imported thread resets the clock", () => {
  const { client, engine, cleanup } = makeEngine();
  try {
    const imported = thread(client, "import");
    userMessage(client, imported, minutesAgo(30));
    const pulse = makePulse(client);
    assertEquals(gate(engine)(pulse), { ok: true }, "quiet long enough");

    userMessage(client, imported, minutesAgo(2));
    const result = gate(engine)(pulse);
    assert(!result.ok, "a message two minutes ago holds the pulse");
    assertStringIncludes(result.reason, "Below inactivity threshold");
  } finally {
    cleanup();
  }
});

Deno.test("the imported thread outranks an older web thread", () => {
  const { client, engine, cleanup } = makeEngine();
  try {
    userMessage(client, thread(client, "web"), minutesAgo(180));
    const at = minutesAgo(2);
    userMessage(client, thread(client, "import"), at);
    const pulse = makePulse(client);

    assertEquals(client.getLastUserMessageTimestamp(), at);
    const result = gate(engine)(pulse);
    assert(!result.ok, "the person is talking in the imported thread");
    assertStringIncludes(result.reason, "Below inactivity threshold");
  } finally {
    cleanup();
  }
});

Deno.test("pulse, discord and workspace messages still leave the clock alone", () => {
  const { client, engine, cleanup } = makeEngine();
  try {
    const at = minutesAgo(30);
    userMessage(client, thread(client, "web"), at);
    const pulse = makePulse(client);

    userMessage(client, thread(client, "web"), minutesAgo(1), pulse.id);
    userMessage(client, thread(client, "discord"), minutesAgo(1));
    userMessage(client, thread(client, "workspace"), minutesAgo(1));

    assertEquals(
      client.getLastUserMessageTimestamp(),
      at,
      "none of the newer messages is the person's",
    );
    assertEquals(gate(engine)(pulse), { ok: true });
  } finally {
    cleanup();
  }
});
