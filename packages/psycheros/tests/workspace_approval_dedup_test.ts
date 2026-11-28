/**
 * Workspace approval duplicates — a retried write joins the proposal that
 * is already waiting instead of enqueuing a twin. Two proposals for one
 * write meant two approvals and two applications.
 */

import { Database } from "@db/sqlite";
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import {
  type ApprovalProposal,
  getApprovalQueue,
} from "../src/workspace/approval-queue.ts";
import { handleWorkspaceMcpRequest } from "../src/workspace/coordination-layer.ts";

/** The reflection step builds a worker LLM client whenever ZAI_API_KEY is
 * set — on a dev machine that is a real API call from inside a test. Take
 * the key away for the duration; reflection then falls back to "approve". */
async function withoutApiKey<T>(fn: () => Promise<T>): Promise<T> {
  const previous = Deno.env.get("ZAI_API_KEY");
  Deno.env.delete("ZAI_API_KEY");
  try {
    return await fn();
  } finally {
    if (previous !== undefined) Deno.env.set("ZAI_API_KEY", previous);
  }
}

function makeEnv() {
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-ws-dedup-" });
  const path = join(dir, "test.db");
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);
  const origin = client.createConversation("ws-dedup-origin");
  const workspace = client.createConversation("ws-dedup-workspace");
  const session = client.createWorkspaceSession({
    conversationId: workspace.id,
    originConversationId: origin.id,
    sandboxPath: join(dir, "sandbox"),
    mode: "sync",
    briefing: { goal: "dedupe test" },
  });
  const config = { db: client, projectRoot: dir, dataRoot: dir };
  const cleanup = () => {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  };
  return { client, origin, session, config, cleanup };
}

function write(
  config: ReturnType<typeof makeEnv>["config"],
  sessionId: string,
  args: Record<string, unknown>,
) {
  return handleWorkspaceMcpRequest(config, sessionId, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "write_entity_data", arguments: args },
  });
}

/** The text of a tools/call result (or the error, so failures read well). */
function textOf(response: Awaited<ReturnType<typeof write>>): string {
  if ("error" in response) return `ERROR: ${response.error.message}`;
  const result = response.result as { content: Array<{ text: string }> };
  return result.content.map((c) => c.text).join("\n");
}

const tick = () => new Promise((r) => setTimeout(r, 20));

async function until(ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 1_500; i++) {
    if (ready()) return;
    await tick();
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * The one proposal both calls of a retried write are waiting on.
 *
 * A fixed sleep used to stand in for this. On a loaded machine it looked
 * before the calls had reached the queue, and could let the test decide
 * the proposal before the second call arrived to join it — which would
 * have left that call waiting on a proposal of its own for 25 minutes.
 */
async function sharedProposal(
  sessionId: string,
): Promise<ApprovalProposal> {
  const queue = getApprovalQueue();
  const pending = () => queue.listPending(sessionId);
  let reached = false;
  try {
    await until(() => {
      const list = pending();
      if (list.length > 1) {
        throw new Error(
          `${list.length} proposals for one write — the retry did not join`,
        );
      }
      return list.length === 1 && queue.waitingCount(list[0].id) === 2;
    }, "both calls to wait on one proposal");
    reached = true;
    return pending()[0];
  } finally {
    // Let no call wait on the queue once the wait has failed.
    if (!reached) { for (const p of pending()) queue.deny(p.id, "test"); }
  }
}

Deno.test("approval queue: recognises the same write, whatever the key order", () => {
  const queue = getApprovalQueue();
  const sessionId = `twin-${crypto.randomUUID()}`;
  const base = {
    sessionId,
    conversationId: "c",
    originConversationId: null,
    type: "message" as const,
    targetId: "m1",
    justification: "test",
  };
  queue.enqueue({ ...base, changes: { delete: true, reason: "cleanup" } });

  const twin = queue.findPendingTwin({
    sessionId,
    type: "message",
    targetId: "m1",
    changes: { reason: "cleanup", delete: true },
  });
  assertEquals(twin !== null, true);

  // A different write, target or session is not a twin.
  assertEquals(
    queue.findPendingTwin({
      sessionId,
      type: "message",
      targetId: "m1",
      changes: { delete: true, reason: "other" },
    }),
    null,
  );
  assertEquals(
    queue.findPendingTwin({
      sessionId,
      type: "message",
      targetId: "m2",
      changes: { delete: true, reason: "cleanup" },
    }),
    null,
  );
  assertEquals(
    queue.findPendingTwin({
      sessionId: `${sessionId}-elsewhere`,
      type: "message",
      targetId: "m1",
      changes: { delete: true, reason: "cleanup" },
    }),
    null,
  );

  // Once decided, it is no longer a twin — a later retry proposes afresh.
  queue.deny(twin!.id, "user");
  assertEquals(
    queue.findPendingTwin({
      sessionId,
      type: "message",
      targetId: "m1",
      changes: { delete: true, reason: "cleanup" },
    }),
    null,
  );
});

Deno.test("write_entity_data: a retried delete joins the waiting proposal — one approval, applied once", async () => {
  const env = makeEnv();
  try {
    const msg = env.client.addMessage(env.origin.id, {
      role: "user",
      content: "a message two approvals tried to delete twice",
    });

    await withoutApiKey(async () => {
      // Both in flight at once, each still reflecting when the other starts.
      const first = write(env.config, env.session.id, {
        type: "message",
        id: msg.id,
        changes: { delete: true, reason: "cleanup" },
        justification: "remove",
      });
      const retry = write(env.config, env.session.id, {
        type: "message",
        id: msg.id,
        changes: { reason: "cleanup", delete: true },
        justification: "remove (again)",
      });

      const shared = await sharedProposal(env.session.id);

      getApprovalQueue().approve(shared.id, "user");

      // Either call may have reached the queue first: one owns the
      // proposal and applies the write, the other joined it.
      const texts = [textOf(await first), textOf(await retry)];
      assertEquals(
        texts.filter((t) => t.includes("approved and applied")).length,
        1,
        texts.join("\n"),
      );
      assertEquals(
        texts.filter((t) => t.includes("not applied twice")).length,
        1,
        texts.join("\n"),
      );

      const deleted = env.client.getMessageById(msg.id);
      assertEquals(deleted?.deletedAt !== undefined, true);
    });
  } finally {
    env.cleanup();
  }
});

Deno.test("write_entity_data: a retry that arrives later joins the proposal still waiting", async () => {
  const env = makeEnv();
  try {
    const msg = env.client.addMessage(env.origin.id, {
      role: "user",
      content: "a message whose first delete looked like it timed out",
    });

    await withoutApiKey(async () => {
      const first = write(env.config, env.session.id, {
        type: "message",
        id: msg.id,
        changes: { delete: true, reason: "cleanup" },
        justification: "remove",
      });
      const queue = getApprovalQueue();
      await until(
        () =>
          queue.listPending(env.session.id).length === 1 &&
          queue.waitingCount(queue.listPending(env.session.id)[0].id) === 1,
        "the first write's proposal",
      );

      // The retry, long after: joined on the spot, never a second proposal.
      const retry = write(env.config, env.session.id, {
        type: "message",
        id: msg.id,
        changes: { delete: true, reason: "cleanup" },
        justification: "remove (again)",
      });
      const shared = await sharedProposal(env.session.id);
      assertEquals(queue.listPending(env.session.id).length, 1);

      queue.deny(shared.id, "user");
      const [firstText, retryText] = [textOf(await first), textOf(await retry)];
      assertEquals(firstText, "[write_entity_data denied]");
      assertEquals(retryText.includes("already proposed"), true, retryText);
      assertEquals(env.client.getMessageById(msg.id)?.deletedAt, undefined);
    });
  } finally {
    env.cleanup();
  }
});

Deno.test("write_entity_data: a retried batch joins the waiting batch proposal", async () => {
  const env = makeEnv();
  try {
    const m1 = env.client.addMessage(env.origin.id, {
      role: "user",
      content: "one",
    });
    const m2 = env.client.addMessage(env.origin.id, {
      role: "user",
      content: "two",
    });
    const batch = [
      { id: m1.id, changes: { delete: true } },
      { id: m2.id, changes: { delete: true } },
    ];

    await withoutApiKey(async () => {
      const first = write(env.config, env.session.id, {
        type: "message",
        items: batch,
        justification: "clear both",
      });
      const retry = write(env.config, env.session.id, {
        type: "message",
        items: batch,
        justification: "clear both (again)",
      });

      const shared = await sharedProposal(env.session.id);
      getApprovalQueue().deny(shared.id, "user");

      // The owner's result reports the denial; the joiner's says it joined.
      const texts = [textOf(await first), textOf(await retry)];
      assertEquals(
        texts.every((t) => t.includes("denied")),
        true,
        texts.join("\n"),
      );
      assertEquals(
        texts.filter((t) => t.includes("already proposed")).length,
        1,
        texts.join("\n"),
      );
      // Nothing was applied.
      assertEquals(env.client.getMessageById(m1.id)?.deletedAt, undefined);
      assertEquals(env.client.getMessageById(m2.id)?.deletedAt, undefined);
    });
  } finally {
    env.cleanup();
  }
});

Deno.test("write_entity_data: anything but a message is refused before the user is asked", async () => {
  const env = makeEnv();
  try {
    await withoutApiKey(async () => {
      // These used to pass reflection, get approved, and then not apply.
      for (const type of ["identity", "memory", "conversation", "custom"]) {
        const r = await write(env.config, env.session.id, {
          type,
          id: "some-id",
          changes: { content: "new text" },
          justification: "would have been approved, then not applied",
        });
        assertEquals(
          textOf(r).includes("refused: only messages can be written"),
          true,
          `${type}: ${textOf(r)}`,
        );
      }
      const batch = await write(env.config, env.session.id, {
        type: "memory",
        items: [{ id: "2026-09-03", changes: { content: "x" } }],
        justification: "a batch of memory edits",
      });
      assertEquals(textOf(batch).includes("refused"), true);

      // Nothing reached the queue: no prompt, nothing to approve.
      assertEquals(getApprovalQueue().listPending(env.session.id), []);
    });
  } finally {
    env.cleanup();
  }
});
