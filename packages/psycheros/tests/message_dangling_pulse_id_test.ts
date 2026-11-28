/**
 * Regression: an auto-delete one-shot Pulse routed into the Flux host
 * deletes its pulse row BEFORE the queued session turn persists the user
 * message carrying pulse_id — the INSERT then failed the foreign key, the
 * rejection surfaced from a fire-and-forget record hook, and the unhandled
 * rejection terminated the daemon. addMessage now drops a dangling
 * pulse_id at the single write choke point (pulse_name survives — it is
 * what the timeline chip renders).
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { initializeSchema } from "../src/db/schema.ts";
import { DBClient } from "../src/db/client.ts";

function makeDb(): { client: DBClient; cleanup: () => void } {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-dangling-pulse-",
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

Deno.test("addMessage drops a pulse_id whose pulse row is gone", () => {
  const { client, cleanup } = makeDb();
  const conv = client.createConversation("dangling-pulse");
  // Create a pulse, then delete it — the exact order the auto-delete race
  // produces (delete lands before the queued Flux turn's insert).
  const pulse = client.createPulse({
    name: "One Shot",
    promptText: "prompt",
    enabled: true,
    triggerType: "cron",
  });
  client.deletePulse(pulse.id);

  const msg = client.addMessage(conv.id, {
    role: "user",
    content: '[System — Pulse "One Shot"] prompt',
    pulseId: pulse.id,
    pulseName: "One Shot",
  });

  assertEquals(msg.pulseId, undefined, "dangling reference must be dropped");
  assertEquals(msg.pulseName, "One Shot", "name survives for the timeline");
  // Row round-trip: persisted null, not the dead id.
  const row = client.getMessages(conv.id).at(-1);
  assertEquals(row?.pulseId, undefined);
  assertEquals(row?.pulseName, "One Shot");
  cleanup();
});

Deno.test("addMessage keeps a pulse_id whose pulse row exists", () => {
  const { client, cleanup } = makeDb();
  const conv = client.createConversation("live-pulse");
  const pulse = client.createPulse({
    name: "Recurring",
    promptText: "prompt",
    enabled: true,
    triggerType: "cron",
  });

  const msg = client.addMessage(conv.id, {
    role: "user",
    content: "text",
    pulseId: pulse.id,
    pulseName: "Recurring",
  });

  assertEquals(msg.pulseId, pulse.id);
  cleanup();
});
