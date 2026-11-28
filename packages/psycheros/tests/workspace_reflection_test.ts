/**
 * The reflection on a workspace write proposal — the LLM pass that can deny
 * it or send the workspace back to the entity — runs on the worker model the
 * install configured. It used to be built from the ZAI_* variables alone, so an
 * install that set its model through the UI never reflected: every proposal
 * came with "approve".
 */

import { Database } from "@db/sqlite";
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import type { LLMClient } from "../src/llm/client.ts";
import type { ChatMessage } from "../src/llm/types.ts";
import { getApprovalQueue } from "../src/workspace/approval-queue.ts";
import { handleWorkspaceMcpRequest } from "../src/workspace/coordination-layer.ts";

/** The env-keyed worker client exists whenever ZAI_API_KEY is set — on this
 * machine it is. Take the key away where "no model" is what's under test. */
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
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-ws-reflection-" });
  const path = join(dir, "test.db");
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);
  const origin = client.createConversation("ws-reflection-origin");
  const workspace = client.createConversation("ws-reflection-workspace");
  const session = client.createWorkspaceSession({
    conversationId: workspace.id,
    originConversationId: origin.id,
    sandboxPath: join(dir, "sandbox"),
    mode: "sync",
    briefing: { goal: "tidy the notes" },
  });
  const msg = client.addMessage(origin.id, {
    role: "user",
    content: "a message a write wants to delete",
  });
  const config = { db: client, projectRoot: dir, dataRoot: dir };
  const cleanup = () => {
    for (const p of getApprovalQueue().listPending(session.id)) {
      getApprovalQueue().deny(p.id, "test");
    }
    client.close();
    Deno.removeSync(dir, { recursive: true });
  };
  return { client, origin, session, msg, config, cleanup };
}

type Config = ReturnType<typeof makeEnv>["config"] & {
  createWorker?: () => LLMClient | null;
};

/**
 * A stand-in for the worker model. It answers each call with the next of
 * `replies` (the last one repeats) and records what it was asked; an Error in
 * place of a reply is thrown, as a failed call is.
 */
function fakeWorker(...replies: Array<string | Error>) {
  const asked: ChatMessage[] = [];
  let calls = 0;
  const model = {
    chatStream: async function* (messages: ChatMessage[]) {
      asked.push(...messages);
      const reply = replies[Math.min(calls, replies.length - 1)];
      calls++;
      if (reply instanceof Error) throw reply;
      yield { type: "content", content: reply };
    },
  } as unknown as LLMClient;
  return { model, asked, calls: () => calls };
}

const deletion = (id: string) => ({
  type: "message",
  id,
  changes: { delete: true, reason: "cleanup" },
  justification: "remove a message",
});

function write(
  config: Config,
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

function textOf(response: Awaited<ReturnType<typeof write>>): string {
  if ("error" in response) return `ERROR: ${response.error.message}`;
  const result = response.result as { content: Array<{ text: string }> };
  return result.content.map((c) => c.text).join("\n");
}

/** The proposal a write is waiting on, once it has reached the queue. */
async function pendingProposal(sessionId: string) {
  const queue = getApprovalQueue();
  for (let i = 0; i < 1_500; i++) {
    const list = queue.listPending(sessionId);
    if (list.length === 1) return list[0];
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting for the proposal");
}

Deno.test("write reflection: the configured worker model judges the proposal", async () => {
  const env = makeEnv();
  try {
    const deny = fakeWorker(
      '{"action": "deny", "reasoning": "not in the goal"}',
    );
    const response = await write(
      { ...env.config, createWorker: () => deny.model },
      env.session.id,
      deletion(env.msg.id),
    );
    assertEquals(
      textOf(response),
      "[write_entity_data denied by reflection: not in the goal]",
    );
    // Nothing reached the user.
    assertEquals(getApprovalQueue().listPending(env.session.id).length, 0);
    // It was asked about this proposal.
    assertEquals(deny.calls(), 1);
    const asked = String(deny.asked[1].content);
    assertEquals(asked.includes("Workspace goal: tidy the notes"), true, asked);
    assertEquals(asked.includes(env.msg.id), true, asked);
  } finally {
    env.cleanup();
  }
});

Deno.test("write reflection: escalate sends the workspace back to the entity; approve reaches the user with its reasoning", async () => {
  const env = makeEnv();
  try {
    const escalate = fakeWorker(
      '{"action": "escalate", "reasoning": "ask first"}',
    );
    const response = await write(
      { ...env.config, createWorker: () => escalate.model },
      env.session.id,
      deletion(env.msg.id),
    );
    assertEquals(
      textOf(response),
      "[reflection recommends escalation — call ask_origin_conversation before re-proposing. Reasoning: ask first]",
    );
    assertEquals(getApprovalQueue().listPending(env.session.id).length, 0);

    // Prose and a fence around the JSON are read through.
    const approve = fakeWorker(
      'Looks fine.\n```json\n{"action": "approve", "reasoning": "in scope"}\n```',
    );
    const call = write(
      { ...env.config, createWorker: () => approve.model },
      env.session.id,
      deletion(env.msg.id),
    );
    const proposal = await pendingProposal(env.session.id);
    assertEquals(proposal.reflectionRecommendation, {
      action: "approve",
      reasoning: "in scope",
    });
    getApprovalQueue().deny(proposal.id, "user", "not this one");
    assertEquals(
      textOf(await call),
      "[write_entity_data denied: not this one]",
    );
  } finally {
    env.cleanup();
  }
});

Deno.test("write reflection: one denied item rejects the whole batch", async () => {
  const env = makeEnv();
  try {
    const other = env.client.addMessage(env.origin.id, {
      role: "user",
      content: "another message",
    });
    const worker = fakeWorker(
      '{"action": "approve", "reasoning": "fine"}',
      '{"action": "deny", "reasoning": "unrelated"}',
    );
    const response = await write(
      { ...env.config, createWorker: () => worker.model },
      env.session.id,
      {
        type: "message",
        justification: "tidy two",
        items: [
          { id: env.msg.id, changes: { delete: true, reason: "cleanup" } },
          { id: other.id, changes: { delete: true, reason: "cleanup" } },
        ],
      },
    );
    assertEquals(
      textOf(response),
      `[write_entity_data batch denied by reflection on item ${other.id}: unrelated]`,
    );
    assertEquals(worker.calls(), 2);
    assertEquals(getApprovalQueue().listPending(env.session.id).length, 0);
  } finally {
    env.cleanup();
  }
});

Deno.test("write reflection: with no model anywhere, the proposal is not reflected on", async () => {
  await withoutApiKey(async () => {
    const env = makeEnv();
    try {
      const call = write(
        { ...env.config, createWorker: () => null },
        env.session.id,
        deletion(env.msg.id),
      );
      const proposal = await pendingProposal(env.session.id);
      assertEquals(proposal.reflectionRecommendation, {
        action: "approve",
        reasoning: "(reflection unavailable — no worker LLM configured)",
      });
      getApprovalQueue().deny(proposal.id, "user", "not this one");
      assertEquals(
        textOf(await call),
        "[write_entity_data denied: not this one]",
      );
    } finally {
      env.cleanup();
    }
  });
});

Deno.test("write reflection: a model whose call fails is no model", async () => {
  await withoutApiKey(async () => {
    const env = makeEnv();
    try {
      const broken = fakeWorker(new Error("502")).model;
      const call = write(
        { ...env.config, createWorker: () => broken },
        env.session.id,
        deletion(env.msg.id),
      );
      const proposal = await pendingProposal(env.session.id);
      assertEquals(proposal.reflectionRecommendation, {
        action: "approve",
        reasoning: "(reflection produced unparseable output)",
      });
      getApprovalQueue().deny(proposal.id, "user", "not this one");
      assertEquals(
        textOf(await call),
        "[write_entity_data denied: not this one]",
      );
    } finally {
      env.cleanup();
    }
  });
});
