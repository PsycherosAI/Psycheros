/**
 * Pulse scheduler-retry tests.
 *
 * Backs automatic retry-on-error for pulse executions: pulse schedules and
 * enqueued jobs register with PULSE_JOB_MAX_ATTEMPTS so a failed turn
 * re-queues with backoff instead of dead-lettering on the first error, and
 * a re-attempt detects the already-persisted pulse prompt so EntityTurn
 * retry mode reuses the stored row instead of duplicating it.
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { initializeSchema } from "../src/db/schema.ts";
import { DBClient } from "../src/db/client.ts";
import { Scheduler } from "../src/scheduler/scheduler.ts";
import { PulseEngine } from "../src/pulse/engine.ts";

const EXPECTED_MAX_ATTEMPTS = 3;

function makeEngine(): {
  client: DBClient;
  engine: PulseEngine;
  rawDb: Database;
  cleanup: () => void;
} {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-pulse-retry-",
    suffix: ".db",
  });
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);

  const scheduler = new Scheduler({
    db: client.getRawDb(),
    workerId: "test-worker",
    tickIntervalMs: 3_600_000, // never ticks during the test
  });
  const engine = new PulseEngine(
    client,
    scheduler,
    () => {
      throw new Error("LLM not reachable in retry tests");
    },
    () => {
      throw new Error("tools not reachable in retry tests");
    },
    { projectRoot: "/tmp", dataRoot: "/tmp" },
  );

  const cleanup = () => {
    client.close();
    try {
      Deno.removeSync(path);
    } catch { /* already gone */ }
  };
  return { client, engine, rawDb: client.getRawDb(), cleanup };
}

function engineInternals(engine: PulseEngine): {
  enqueueExecution(
    pulseId: string,
    triggerSource: string,
    chainDepth: number,
    parentRunId: string | null,
  ): { maxAttempts: number };
  pulsePromptAlreadyPersisted(conversationId: string, pulseId: string): boolean;
} {
  return engine as unknown as ReturnType<typeof engineInternals>;
}

function scheduleRow(
  rawDb: Database,
  scheduleId: string,
): { maxAttempts: number } | null {
  const stmt = rawDb.prepare(
    "SELECT max_attempts AS maxAttempts FROM schedules WHERE id = ?",
  );
  const rows = stmt.all<{ maxAttempts: number }>(scheduleId);
  stmt.finalize();
  return rows[0] ?? null;
}

Deno.test("recurring cron pulse schedule retries on failure", () => {
  const { client, engine, rawDb, cleanup } = makeEngine();
  const pulse = client.createPulse({
    name: "Nightly Routine",
    promptText: "run the routine",
    enabled: true,
    triggerType: "cron",
    cronExpression: "0 3 * * *",
  });
  engine.registerTriggers(pulse);
  assertEquals(scheduleRow(rawDb, `pulse-${pulse.id}`)?.maxAttempts, 3);
  cleanup();
});

Deno.test("one-shot pulse schedule retries on failure", () => {
  const { client, engine, rawDb, cleanup } = makeEngine();
  const pulse = client.createPulse({
    name: "One Shot",
    promptText: "run once",
    enabled: true,
    triggerType: "cron",
    runAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  engine.registerTriggers(pulse);
  assertEquals(scheduleRow(rawDb, `pulse-${pulse.id}`)?.maxAttempts, 3);
  cleanup();
});

Deno.test("enqueued pulse execution carries retry attempts", () => {
  const { client, engine, cleanup } = makeEngine();
  const pulse = client.createPulse({
    name: "Manual Pulse",
    promptText: "run now",
    enabled: true,
    triggerType: "cron",
  });
  const job = engineInternals(engine).enqueueExecution(
    pulse.id,
    "manual",
    0,
    null,
  );
  assertEquals(job.maxAttempts, EXPECTED_MAX_ATTEMPTS);
  cleanup();
});

Deno.test("pulsePromptAlreadyPersisted: prompt is last user message", () => {
  const { client, engine, cleanup } = makeEngine();
  const pulse = client.createPulse({
    name: "Detected Pulse",
    promptText: "run the routine",
    enabled: true,
    triggerType: "cron",
  });
  const conv = client.createConversation("retry-detect");
  client.addMessage(conv.id, { role: "user", content: "earlier turn" });
  client.addMessage(conv.id, {
    role: "assistant",
    content: "earlier reply",
  });
  client.addMessage(conv.id, {
    role: "user",
    content: "[System — Pulse] run the routine",
    pulseId: pulse.id,
  });
  assertEquals(
    engineInternals(engine).pulsePromptAlreadyPersisted(conv.id, pulse.id),
    true,
  );
  cleanup();
});

Deno.test("pulsePromptAlreadyPersisted: reply follows prompt", () => {
  const { client, engine, cleanup } = makeEngine();
  const pulse = client.createPulse({
    name: "Detected Pulse",
    promptText: "run the routine",
    enabled: true,
    triggerType: "cron",
  });
  const conv = client.createConversation("retry-detect-partial");
  client.addMessage(conv.id, {
    role: "user",
    content: "[System — Pulse] run the routine",
    pulseId: pulse.id,
  });
  // Anything after the prompt row — even a contentless assistant row from a
  // died attempt — means this is not an un-answered re-attempt. Accepted
  // trade-off: a re-run after a mid-reply crash duplicates the prompt row
  // (cosmetic) rather than the old check silently swallowing every second
  // consecutive firing of a recurring pulse.
  client.addMessage(conv.id, {
    role: "assistant",
    content: "", // failed attempt died mid-stream
  });
  assertEquals(
    engineInternals(engine).pulsePromptAlreadyPersisted(conv.id, pulse.id),
    false,
  );
  cleanup();
});

Deno.test("pulsePromptAlreadyPersisted: recurring pulse re-fires after its own reply", () => {
  // The production bug: a recurring pulse (same id every firing) fired
  // twice with no user message between; the old last-USER-message check
  // saw the first firing's prompt row and false-positived the second
  // firing as a scheduler retry — prompt not persisted, not broadcast.
  const { client, engine, cleanup } = makeEngine();
  const pulse = client.createPulse({
    name: "Inactivity",
    promptText: "check in",
    enabled: true,
    triggerType: "inactivity",
  });
  const conv = client.createConversation("retry-detect-recurring");
  client.addMessage(conv.id, {
    role: "user",
    content: "[System — Pulse] check in",
    pulseId: pulse.id,
  });
  client.addMessage(conv.id, {
    role: "assistant",
    content: "first firing's reply",
  });
  assertEquals(
    engineInternals(engine).pulsePromptAlreadyPersisted(conv.id, pulse.id),
    false,
  );
  cleanup();
});

Deno.test("pulsePromptAlreadyPersisted: newer user message intervenes", () => {
  const { client, engine, cleanup } = makeEngine();
  const pulse = client.createPulse({
    name: "Detected Pulse",
    promptText: "run the routine",
    enabled: true,
    triggerType: "cron",
  });
  const conv = client.createConversation("retry-detect-stale");
  client.addMessage(conv.id, {
    role: "user",
    content: "[System — Pulse] run the routine",
    pulseId: pulse.id,
  });
  client.addMessage(conv.id, { role: "user", content: "actual chat message" });
  assertEquals(
    engineInternals(engine).pulsePromptAlreadyPersisted(conv.id, pulse.id),
    false,
  );
  cleanup();
});

Deno.test("pulsePromptAlreadyPersisted: empty conversation", () => {
  const { client, engine, cleanup } = makeEngine();
  const conv = client.createConversation("retry-detect-empty");
  assertEquals(
    engineInternals(engine).pulsePromptAlreadyPersisted(conv.id, "pulse-x"),
    false,
  );
  cleanup();
});
