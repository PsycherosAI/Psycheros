/**
 * A worker model that cannot do its job hands it to the main model: its name
 * mistyped, since retired, out of room for the request, or the server down.
 * With no worker named at all, the main model was doing these jobs already.
 * A refused key is not retried (the main model stands behind the same one),
 * and a failure after text has begun stays the caller's.
 *
 * The provider's endpoint is a stand-in that answers each request from a
 * script; nothing here reaches a real API.
 */

import { assert, assertEquals } from "@std/assert";
import { createClientFromProfile, type LLMClient } from "../src/llm/client.ts";
import { LLMError } from "../src/llm/types.ts";
import type { LLMConnectionProfile } from "../src/llm/provider-presets.ts";

const chunk = (delta: object, finish: string | null) =>
  `data: ${
    JSON.stringify({
      id: "c1",
      object: "chat.completion.chunk",
      model: "m",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })
  }\n\n`;

const REPLY = chunk({ role: "assistant", content: "ok" }, null) +
  chunk({}, "stop") + "data: [DONE]\n\n";
const SSE = { "Content-Type": "text/event-stream" };

function profile(extra: Partial<LLMConnectionProfile> = {}) {
  return {
    id: "p1",
    name: "A connection",
    provider: "custom",
    baseUrl: `https://provider.test/${crypto.randomUUID()}/v1/chat/completions`,
    apiKey: "test-key",
    model: "big-model",
    workerModel: "small-model",
    temperature: 0.7,
    topP: 0.9,
    topK: 0,
    frequencyPenalty: 0,
    presencePenalty: 0,
    maxTokens: 4096,
    contextLength: 128000,
    thinkingEnabled: false,
    persistentReasoningIntraTurn: "auto",
    persistentReasoningInterTurns: 0,
    multimodal: false,
    acceptsAudio: false,
    useDefaultSampling: false,
    ...extra,
  } as LLMConnectionProfile;
}

type Step = "ok" | "cut" | number;

/**
 * Answers each request from `script` in turn: "ok" streams a reply, a number
 * answers with that HTTP status, "cut" streams one chunk and then fails.
 * Every request body is recorded.
 */
function standIn(script: Step[]) {
  const sent: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const step = script[sent.length - 1] ?? "ok";
    if (step === "cut") {
      // One chunk is READ, then the connection dies. (Enqueuing a chunk and
      // erroring at once would discard it — a failure before any text.)
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulls++ === 0) {
            controller.enqueue(
              new TextEncoder().encode(chunk({ content: "half" }, null)),
            );
          } else {
            controller.error(new Error("connection reset"));
          }
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: SSE }));
    }
    if (step !== "ok") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              message: `refused (HTTP ${step})`,
              type: "invalid_request_error",
            },
          }),
          { status: step, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response(REPLY, { status: 200, headers: SSE }));
  }) as unknown as typeof fetch;
  return {
    sent,
    restore: () => globalThis.fetch = original,
  };
}

async function ask(who: LLMClient) {
  let text = "";
  for await (
    const part of who.chatStream([{ role: "user", content: "hi" }])
  ) {
    if (part.type === "content") text += part.content;
  }
  return text;
}

/** What asking threw, or null when it answered. */
async function errorOf(who: LLMClient): Promise<Error | null> {
  try {
    await ask(who);
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

Deno.test("a worker that errors hands the job to the main model", async () => {
  // A wrong name and a refused request fail at once. A rate limit or a server
  // error is retried by the client first (seconds of backoff) and then
  // surfaces in the same place, before any text.
  for (const failure of [404, 400]) {
    const ep = standIn([failure, "ok"]);
    try {
      const answer = await ask(
        createClientFromProfile(profile(), { useWorker: true }),
      );
      assertEquals(answer, "ok", `worker answered ${failure}`);
      assertEquals(ep.sent.map((b) => b.model), ["small-model", "big-model"]);
      // The main model does the job with its own settings, not the worker's.
      assertEquals(ep.sent[0].max_tokens, 4096);
      assertEquals("temperature" in ep.sent[0], false);
      assertEquals(ep.sent[1].temperature, 0.7);
      assertEquals(ep.sent[1].top_p, 0.9);
    } finally {
      ep.restore();
    }
  }
});

Deno.test("a refused key is not retried: the main model stands behind the same one", async () => {
  for (const status of [401, 403]) {
    const ep = standIn([status]);
    try {
      const error = await errorOf(
        createClientFromProfile(profile(), { useWorker: true }),
      );
      assert(error instanceof LLMError, String(error));
      assertEquals(error.statusCode, status);
      assertEquals(ep.sent.length, 1, `HTTP ${status} was retried`);
    } finally {
      ep.restore();
    }
  }
});

Deno.test("a failure after text has begun stays the caller's", async () => {
  const ep = standIn(["cut"]);
  try {
    const error = await errorOf(
      createClientFromProfile(profile(), { useWorker: true }),
    );
    assert(error instanceof Error);
    assertEquals(ep.sent.length, 1, "a half-written job was started again");
  } finally {
    ep.restore();
  }
});

Deno.test("with no worker named, the main model does the job itself — as a worker", async () => {
  const ep = standIn(["ok"]);
  try {
    assertEquals(
      await ask(
        createClientFromProfile(profile({ workerModel: "" }), {
          useWorker: true,
        }),
      ),
      "ok",
    );
    assertEquals(ep.sent.length, 1);
    assertEquals(ep.sent[0].model, "big-model");
    assertEquals("temperature" in ep.sent[0], false);
    assertEquals(ep.sent[0].max_tokens, 4096);
  } finally {
    ep.restore();
  }
});

Deno.test("a worker that is the main model has nothing to fall back to", async () => {
  const ep = standIn([404]);
  try {
    const error = await errorOf(
      createClientFromProfile(profile({ workerModel: "big-model" }), {
        useWorker: true,
      }),
    );
    assert(error instanceof LLMError);
    assertEquals(ep.sent.length, 1);
  } finally {
    ep.restore();
  }
});

Deno.test("a worker that answers is not asked twice", async () => {
  const ep = standIn(["ok"]);
  try {
    assertEquals(
      await ask(createClientFromProfile(profile(), { useWorker: true })),
      "ok",
    );
    assertEquals(ep.sent.map((b) => b.model), ["small-model"]);
  } finally {
    ep.restore();
  }
});
