/**
 * Workspace stall watchdog — "stalled" means OpenCode went quiet. In an
 * engaged session the entity takes turns between OpenCode's steps, and a
 * long turn once read as a stall: the heartbeat entry exists for the whole
 * engaged run, and nothing told the watchdog that OpenCode wasn't running.
 */

import { Database } from "@db/sqlite";
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import { WorkspaceSupervisor } from "../src/workspace/supervisor.ts";

const realNow = Date.now;

Deno.test("stall watchdog: rests while the entity takes its turn, then watches OpenCode again", () => {
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-ws-stall-" });
  const path = join(dir, "test.db");
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);
  const conversation = client.createConversation("ws-stall");
  const session = client.createWorkspaceSession({
    conversationId: conversation.id,
    sandboxPath: join(dir, "sandbox"),
    mode: "engaged",
    briefing: { goal: "stall test" },
  });
  client.updateWorkspaceSessionStatus(session.id, "running");

  const supervisor = new WorkspaceSupervisor({
    workspaceRoot: dir,
    selfOrigin: "http://127.0.0.1:3000",
    db: client,
    projectRoot: dir,
    dataRoot: dir,
    entityName: "the entity",
    contextBlock: "",
  });
  // The clock, moved forward by hand; the watchdog itself is poked directly
  // instead of waiting for its 15s interval.
  let offset = 0;
  Date.now = () => realNow() + offset;
  const advance = (ms: number) => {
    offset += ms;
  };
  const tick = () =>
    (supervisor as unknown as { checkStalls(): void }).checkStalls();

  try {
    supervisor.registerHeartbeat(session.id);
    advance(100_000);
    tick();
    assertEquals(
      supervisor.isStalled(session.id),
      true,
      "OpenCode quiet for 100s is stalled",
    );

    supervisor.markSessionActivity(session.id);
    assertEquals(supervisor.isStalled(session.id), false);

    supervisor.beginEntityTurn(session.id);
    advance(500_000);
    tick();
    assertEquals(
      supervisor.isStalled(session.id),
      false,
      "the entity's own turn is not a stall, however long",
    );

    supervisor.endEntityTurn(session.id);
    advance(60_000);
    tick();
    assertEquals(
      supervisor.isStalled(session.id),
      false,
      "the turn counts as activity",
    );
    advance(40_000);
    tick();
    assertEquals(
      supervisor.isStalled(session.id),
      true,
      "OpenCode going quiet after the turn still is",
    );
  } finally {
    Date.now = realNow;
    supervisor.dispose();
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});
