/**
 * What a workspace session's result says to the entity: the key information,
 * never the output whole and never cut off mid-thought — the full output is a
 * page away. And the follow-up questions an entity can put to a finished
 * session when it (or its user) wants more.
 */

import { Database } from "@db/sqlite";
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import type { LLMClient } from "../src/llm/client.ts";
import type { ChatMessage } from "../src/llm/types.ts";
import type { ToolContext } from "../src/tools/types.ts";
import { workspaceTool } from "../src/tools/workspace.ts";
import {
  FALLBACK_HEAD_CHARS,
  getWorkspaceSupervisor,
  OUTPUT_PAGE_CHARS,
  OUTPUT_PAGE_MAX_CHARS,
  pageOutput,
  resultForEntity,
  setWorkspaceSupervisor,
  SHORT_OUTPUT_CHARS,
  storedOutputNote,
  WHOLE_OUTPUT_CHARS,
  workerFrom,
  WorkspaceSupervisor,
} from "../src/workspace/mod.ts";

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
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-ws-output-" });
  const path = join(dir, "test.db");
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);
  const conversation = client.createConversation("ws-output");
  const session = client.createWorkspaceSession({
    conversationId: conversation.id,
    sandboxPath: join(dir, "sandbox"),
    mode: "async",
    briefing: { goal: "output test" },
  });
  const previous = getWorkspaceSupervisor();
  const supervisor = new WorkspaceSupervisor({
    workspaceRoot: dir,
    selfOrigin: "http://127.0.0.1:3000",
    db: client,
    projectRoot: dir,
    dataRoot: dir,
    entityName: "the entity",
    contextBlock: "",
  });
  setWorkspaceSupervisor(supervisor);
  const call = (args: Record<string, unknown>) =>
    workspaceTool.execute(args, { toolCallId: "t" } as unknown as ToolContext);
  const cleanup = () => {
    supervisor.dispose();
    setWorkspaceSupervisor(previous as WorkspaceSupervisor);
    client.close();
    Deno.removeSync(dir, { recursive: true });
  };
  return { client, session, call, cleanup };
}

/** Long enough to need more than one page and to exceed the whole-output size. */
function draft(total: number): string {
  const unit = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return unit.repeat(Math.ceil(total / unit.length)).slice(0, total);
}

/** A stand-in for the model that distils: says `reply`, or throws. Records what it was asked. */
function fakeModel(reply: string | Error) {
  const asked: ChatMessage[] = [];
  const model = {
    chatStream: async function* (messages: ChatMessage[]) {
      asked.push(...messages);
      if (reply instanceof Error) throw reply;
      yield { type: "content", content: reply };
    },
  } as unknown as LLMClient;
  return { model, asked };
}

const runOf = (
  finalText?: string,
  extra: Partial<Parameters<typeof resultForEntity>[0]> = {},
) =>
  ({
    sessionId: "s",
    ok: true,
    finalText,
    rawEvents: [],
    ...extra,
  }) as Parameters<typeof resultForEntity>[0];

Deno.test("pageOutput: whole, middle, last, and past the end", () => {
  assertEquals(pageOutput("abcdef", 0, 10), {
    text: "abcdef",
    total: 6,
    from: 0,
  });
  assertEquals(pageOutput("abcdef", 2, 2), {
    text: "cd",
    total: 6,
    from: 2,
    nextOffset: 4,
  });
  assertEquals(pageOutput("abcdef", 4, 10), { text: "ef", total: 6, from: 4 });
  assertEquals(pageOutput("abcdef", 50, 10), { text: "", total: 6, from: 6 });
});

Deno.test("pageOutput: the limit is bounded and garbage falls back to defaults", () => {
  const text = draft(30_000);
  assertEquals(pageOutput(text, 0, 999_999).text.length, OUTPUT_PAGE_MAX_CHARS);
  assertEquals(pageOutput(text, 0, 0).text.length, OUTPUT_PAGE_CHARS);
  assertEquals(pageOutput(text, 0, -5).text.length, 1);
  assertEquals(pageOutput(text, NaN, NaN).from, 0);
  assertEquals(pageOutput(text, 7.9, 10.9), {
    text: text.slice(7, 17),
    total: 30_000,
    from: 7,
    nextOffset: 17,
  });
});

Deno.test("result: a final message shorter than a summary is the result itself", async () => {
  await withoutApiKey(async () => {
    assertEquals(
      await resultForEntity(runOf("The whole answer."), "s", null),
      "The whole answer.",
    );
    assertEquals(
      await resultForEntity(
        runOf("partial", { ok: false, error: "boom" }),
        "s",
        fakeModel("unused").model,
      ),
      "partial\n\n(Note: the workspace reported a failure: boom)",
    );
    assertEquals(
      await resultForEntity(runOf(undefined), "s", null),
      "The workspace produced no final message.",
    );
  });
});

Deno.test("result: a long output is condensed to what the model says the entity needs", async () => {
  // The raw output never enters the entity's context; the pointer to the
  // stored text does.
  const text = draft(WHOLE_OUTPUT_CHARS + 5_000);
  const { model } = fakeModel(
    "Fixed the parser; two files changed in src/, nothing further needed.",
  );
  const result = await resultForEntity(runOf(text), "s1", model);
  assertEquals(
    result,
    "Fixed the parser; two files changed in src/, nothing further needed.\n\n" +
      storedOutputNote("s1", { length: text.length }),
  );
  assertEquals(result.includes(text.slice(0, 200)), false);
  assertEquals(
    storedOutputNote("s1", { length: text.length }),
    'The full output (17000 characters) is stored: workspace action "output", session_id "s1", offset 0. Resuming the session does not retrieve it.',
  );
});

Deno.test("result: with no model to distil, the start of the output and the way to the rest — never the whole", async () => {
  await withoutApiKey(async () => {
    const text = draft(WHOLE_OUTPUT_CHARS + 5_000);
    const expected =
      `(No summary model is configured, so this is the first ${FALLBACK_HEAD_CHARS} characters of the output rather than its key points.)\n\n${
        text.slice(0, FALLBACK_HEAD_CHARS)
      }\n\n${storedOutputNote("s2", { length: text.length })}`;

    assertEquals(await resultForEntity(runOf(text), "s2", null), expected);
    // A model whose call fails is no model.
    assertEquals(
      await resultForEntity(
        runOf(text),
        "s2",
        fakeModel(new Error("502")).model,
      ),
      expected,
    );
    // So is one that says nothing.
    assertEquals(
      await resultForEntity(runOf(text), "s2", fakeModel("").model),
      expected,
    );
  });
});

Deno.test("worker: the supplied model first, the env-keyed one only as a fallback", async () => {
  const mine = fakeModel("x").model;
  assertEquals(workerFrom(() => mine), mine);
  await withoutApiKey(async () => {
    assertEquals(workerFrom(), null);
    assertEquals(workerFrom(() => null), null);
    assertEquals(
      workerFrom(() => {
        throw new Error("no key in profile");
      }),
      null,
    );
  });
});

Deno.test("distiller: a huge transcript is given as its start and its end", async () => {
  const events = Array.from({ length: 400 }, (_, i) => ({
    type: "text",
    part: { text: `step ${i} ${draft(300)}` },
  }));
  const { model, asked } = fakeModel("key info");
  await resultForEntity(
    runOf(draft(2_000), {
      rawEvents: events as Parameters<typeof resultForEntity>[0]["rawEvents"],
    }),
    "s3",
    model,
  );
  const given = String(asked[1].content);
  const full = events.map((e) => e.part.text).join("\n\n");
  const omitted = full.length - 48_000;
  assertEquals(given.startsWith("step 0"), true);
  // The end of the transcript is there in full, the middle is not.
  assertEquals(given.includes("step 399"), true);
  assertEquals(given.endsWith(full.slice(-200)), true);
  assertEquals(given.includes("step 200"), false);
  assertEquals(
    given.includes(`[… ${omitted} characters omitted …]`),
    true,
    `length ${given.length}`,
  );
  assertEquals(given.length < 48_000 + 60, true, String(given.length));
  // And the instruction the model works from.
  const instruction = String(asked[0].content);
  assertEquals(instruction.includes("Write one or two sentences"), true);
  assertEquals(
    instruction.includes(
      "500 tokens is an absolute ceiling for exceptional cases",
    ),
    true,
  );
  assertEquals(instruction.includes("Never list the topics it covers"), true);
});

Deno.test("workspace output: a short stored output comes back whole", async () => {
  const env = makeEnv();
  try {
    env.client.setWorkspaceSessionSummary(env.session.id, "The whole answer.");
    const result = await env.call({
      action: "output",
      session_id: env.session.id,
    });
    assertEquals(result.isError, false);
    assertEquals(
      result.content,
      `Output of session ${env.session.id} (whole, 17 characters):\n\nThe whole answer.`,
    );
  } finally {
    env.cleanup();
  }
});

Deno.test("workspace output: a long stored output is paged to its end", async () => {
  const env = makeEnv();
  try {
    const text = draft(2 * OUTPUT_PAGE_CHARS + 500);
    env.client.setWorkspaceSessionSummary(env.session.id, text);
    // The 8-char prefix an entity sees in `status` is enough.
    const id = env.session.id.slice(0, 8);

    const first = await env.call({ action: "output", session_id: id });
    assertEquals(first.isError, false);
    assertEquals(
      first.content.startsWith(
        `Output of session ${env.session.id}, characters 0–${OUTPUT_PAGE_CHARS} of ${text.length}:\n\n`,
      ),
      true,
      first.content,
    );
    assertEquals(
      first.content.endsWith(`\n\nNext: offset ${OUTPUT_PAGE_CHARS}`),
      true,
    );

    const second = await env.call({
      action: "output",
      session_id: id,
      offset: OUTPUT_PAGE_CHARS,
    });
    assertEquals(
      second.content.includes(
        `\n\n${
          text.slice(OUTPUT_PAGE_CHARS, 2 * OUTPUT_PAGE_CHARS)
        }\n\nNext: offset ${2 * OUTPUT_PAGE_CHARS}`,
      ),
      true,
    );

    const last = await env.call({
      action: "output",
      session_id: id,
      offset: 2 * OUTPUT_PAGE_CHARS,
      limit: 500,
    });
    assertEquals(
      last.content,
      `Output of session ${env.session.id}, characters ${
        2 * OUTPUT_PAGE_CHARS
      }–${text.length} of ${text.length}:\n\n${
        text.slice(2 * OUTPUT_PAGE_CHARS)
      }`,
    );

    const beyond = await env.call({
      action: "output",
      session_id: id,
      offset: 99_999,
    });
    assertEquals(
      beyond.content,
      `Nothing at offset ${text.length}: this text is ${text.length} characters long.`,
    );
  } finally {
    env.cleanup();
  }
});

Deno.test("workspace output: nothing stored, unknown session, missing id", async () => {
  const env = makeEnv();
  try {
    const none = await env.call({
      action: "output",
      session_id: env.session.id,
    });
    assertEquals(none.isError, false);
    assertEquals(
      none.content.startsWith(
        `Session ${env.session.id} has no stored output yet (status:`,
      ),
      true,
      none.content,
    );
    const unknown = await env.call({ action: "output", session_id: "nope" });
    assertEquals(unknown.isError, true);
    const missing = await env.call({ action: "output" });
    assertEquals(missing.isError, true);
  } finally {
    env.cleanup();
  }
});

Deno.test("clarifications: stored beside the session's own output, and paged like it", async () => {
  const env = makeEnv();
  try {
    const id = env.session.id;
    const deliverable = draft(WHOLE_OUTPUT_CHARS + 100);
    env.client.setWorkspaceSessionSummary(id, deliverable);

    // Asking to read an answer before any exists.
    const early = await env.call({
      action: "output",
      session_id: id,
      clarification: 1,
    });
    assertEquals(
      early.content,
      `Session ${id} has 0 clarifications; there is none numbered 1.`,
    );

    const answer = draft(OUTPUT_PAGE_CHARS + 300);
    assertEquals(
      env.client.appendWorkspaceClarification(id, {
        question: "why X?",
        answer: "Because.",
      }),
      1,
    );
    assertEquals(
      env.client.appendWorkspaceClarification(id, {
        question: "and Y?",
        answer,
      }),
      2,
    );
    assertEquals(
      env.client.appendWorkspaceClarification("no-such", {
        question: "q",
        answer: "a",
      }),
      0,
    );
    const stored = env.client.getWorkspaceSession(id)?.clarifications ?? [];
    assertEquals(stored.map((c) => c.question), ["why X?", "and Y?"]);
    assert(stored.every((c) => !Number.isNaN(Date.parse(c.createdAt))));

    // The deliverable is untouched.
    const whole = await env.call({
      action: "output",
      session_id: id.slice(0, 8),
    });
    assertEquals(
      whole.content.startsWith(
        `Output of session ${id}, characters 0–${OUTPUT_PAGE_CHARS} of ${deliverable.length}:`,
      ),
      true,
    );

    const first = await env.call({
      action: "output",
      session_id: id,
      clarification: 1,
    });
    assertEquals(
      first.content,
      `Clarification 1 of session ${id} (asked: "why X?") (whole, 8 characters):\n\nBecause.`,
    );

    const page = await env.call({
      action: "output",
      session_id: id,
      clarification: 2,
    });
    assertEquals(
      page.content,
      `Clarification 2 of session ${id} (asked: "and Y?"), characters 0–${OUTPUT_PAGE_CHARS} of ${answer.length}:\n\n${
        answer.slice(0, OUTPUT_PAGE_CHARS)
      }\n\nNext: offset ${OUTPUT_PAGE_CHARS}`,
    );
    const rest = await env.call({
      action: "output",
      session_id: id,
      clarification: 2,
      offset: OUTPUT_PAGE_CHARS,
    });
    assertEquals(
      rest.content.endsWith(`\n\n${answer.slice(OUTPUT_PAGE_CHARS)}`),
      true,
    );

    const missing = await env.call({
      action: "output",
      session_id: id,
      clarification: 3,
    });
    assertEquals(
      missing.content,
      `Session ${id} has 2 clarifications (status lists them); there is none numbered 3.`,
    );
    const garbage = await env.call({
      action: "output",
      session_id: id,
      clarification: "later",
    });
    assertEquals(
      garbage.content.includes("there is none numbered later"),
      true,
    );
  } finally {
    env.cleanup();
  }
});

Deno.test("workspace status: quotes the start of a long output, points to `output`, lists clarifications", async () => {
  const env = makeEnv();
  try {
    const text = draft(WHOLE_OUTPUT_CHARS + 1);
    env.client.setWorkspaceSessionSummary(env.session.id, text);
    env.client.appendWorkspaceClarification(env.session.id, {
      question: "what about the tests?",
      answer: "They pass.",
    });
    env.client.appendWorkspaceClarification(env.session.id, {
      question: "and lint?",
      answer: "Clean.",
    });
    const result = await env.call({
      action: "status",
      session_id: env.session.id,
    });
    assertEquals(result.isError, false);
    assertEquals(
      result.content.length < 3_000,
      true,
      String(result.content.length),
    );
    assertEquals(
      result.content.includes(
        `(${text.length} characters in total; the rest is in workspace action "output", session_id "${env.session.id}", offset 1500)`,
      ),
      true,
      result.content.slice(-420),
    );
    assertEquals(
      result.content.endsWith(
        `Clarifications: 1. "what about the tests?" 2. "and lint?" (an answer is read with workspace action "output", clarification N)`,
      ),
      true,
      result.content.slice(-200),
    );
  } finally {
    env.cleanup();
  }
});

Deno.test("workspace clarify: refused before any run when it cannot be answered", async () => {
  const env = makeEnv();
  try {
    const id = env.session.id;
    env.client.updateWorkspaceSessionStatus(id, "complete", {
      opencodeSessionId: "ses_1",
    });

    const missingQuestion = await env.call({
      action: "clarify",
      session_id: id,
    });
    assertEquals(missingQuestion.isError, true);
    const unknown = await env.call({
      action: "clarify",
      session_id: "nope",
      question: "why?",
    });
    assertEquals(unknown.isError, true);

    // A session with no OpenCode session behind it.
    const bare = env.client.createWorkspaceSession({
      conversationId: env.client.createConversation("ws-bare").id,
      sandboxPath: "/nowhere",
      mode: "sync",
      briefing: { goal: "bare" },
    });
    env.client.updateWorkspaceSessionStatus(bare.id, "complete");
    const noSession = await env.call({
      action: "clarify",
      session_id: bare.id,
      question: "why?",
    });
    assertEquals(noSession.isError, true);

    for (const status of ["suspended", "running", "pending"] as const) {
      env.client.updateWorkspaceSessionStatus(id, status);
      const refused = await env.call({
        action: "clarify",
        session_id: id,
        question: "why?",
      });
      assertEquals(refused.isError, true, status);
      assertEquals(
        refused.content.includes(`Session ${id} is`),
        true,
        refused.content,
      );
    }
    // Nothing was asked or stored.
    assertEquals(env.client.getWorkspaceSession(id)?.clarifications, undefined);
  } finally {
    env.cleanup();
  }
});

Deno.test("sizes: a summary is worth writing only past the short-output threshold", () => {
  assert(SHORT_OUTPUT_CHARS < OUTPUT_PAGE_CHARS);
  assert(OUTPUT_PAGE_CHARS <= WHOLE_OUTPUT_CHARS);
  assert(WHOLE_OUTPUT_CHARS <= OUTPUT_PAGE_MAX_CHARS);
});
