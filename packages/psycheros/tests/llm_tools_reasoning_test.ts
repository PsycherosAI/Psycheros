/**
 * A model that refuses function tools together with reasoning on chat
 * completions — OpenAI's gpt-5.6 family, where the model's default reasoning
 * counts too. Every entity turn carries tools, so such a model failed every
 * turn, and no profile setting could send the "none" the provider asks for.
 * The client now resends once with reasoning off, and remembers the model.
 *
 * The provider's endpoint is a stand-in that answers from a script; nothing
 * here reaches a real API.
 */

import { assert, assertEquals } from "@std/assert";
import { LLMClient } from "../src/llm/client.ts";
import { LLMError } from "../src/llm/types.ts";

const REFUSAL =
  "Function tools with reasoning_effort are not supported for gpt-5.6-sol in /v1/chat/completions. " +
  "To use function tools, use /v1/responses or set reasoning_effort to 'none'.";

const TOOLS = [{
  type: "function" as const,
  function: {
    name: "remember",
    description: "Remember something.",
    parameters: { type: "object", properties: {} },
  },
}];

/** An endpoint address no other test has used — what the client remembers is keyed by it. */
const freshBaseUrl = () =>
  `https://provider.test/${crypto.randomUUID()}/v1/chat/completions`;

/**
 * A stand-in for the provider's endpoint: answers from `script` (the last
 * reply repeats) and records every request body it is given.
 */
function standIn(baseUrl: string, ...script: Array<() => Response>) {
  const sent: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(
      script[Math.min(sent.length - 1, script.length - 1)](),
    );
  }) as unknown as typeof fetch;
  return {
    baseUrl,
    sent,
    restore: () => globalThis.fetch = original,
  };
}

const refused = () =>
  new Response(
    JSON.stringify({
      error: { message: REFUSAL, type: "invalid_request_error", code: null },
    }),
    { status: 400, headers: { "Content-Type": "application/json" } },
  );

const other400 = () =>
  new Response(
    JSON.stringify({
      error: {
        message:
          "Unsupported parameter: 'temperature' is not supported with this model.",
        type: "invalid_request_error",
        code: "unsupported_parameter",
      },
    }),
    { status: 400, headers: { "Content-Type": "application/json" } },
  );

const answering = (text: string) => {
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${
      JSON.stringify({
        id: "c1",
        object: "chat.completion.chunk",
        model: "gpt-5.6-sol",
        choices: [{ index: 0, delta, finish_reason: finish }],
      })
    }\n\n`;
  return new Response(
    chunk({ role: "assistant", content: text }, null) +
      chunk({}, "stop") +
      "data: [DONE]\n\n",
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
};

function client(
  baseUrl: string,
  extra: { model?: string; reasoningEffort?: string } = {},
) {
  return new LLMClient({
    baseUrl,
    apiKey: "test-key",
    model: extra.model ?? "gpt-5.6-sol",
    thinkingEnabled: extra.reasoningEffort !== undefined,
    ...extra,
    persistentReasoningIntraTurn: false,
    maxRetries: 1,
  });
}

/** `tools: null` asks without tools — an omitted argument sends the usual ones. */
async function ask(
  who: LLMClient,
  tools: typeof TOOLS | null = TOOLS,
) {
  let text = "";
  let done = 0;
  for await (
    const chunk of who.chatStream(
      [{ role: "user", content: "hi" }],
      tools ?? undefined,
    )
  ) {
    if (chunk.type === "content") text += chunk.content;
    if (chunk.type === "done") done++;
  }
  return { text, done };
}

/** What asking `who` raised, so a refusal is asserted on instead of escaping the test. */
async function failure(
  who: LLMClient,
  tools: typeof TOOLS | null = TOOLS,
): Promise<LLMError> {
  try {
    await ask(who, tools);
  } catch (error) {
    assert(error instanceof LLMError, String(error));
    return error;
  }
  throw new Error("the request succeeded where a refusal was expected");
}

Deno.test("tools refused with reasoning: the request goes again with reasoning off, and the model is remembered", async () => {
  const base = freshBaseUrl();
  const first = standIn(base, refused, () => answering("hi there"));
  try {
    assertEquals(await ask(client(base)), { text: "hi there", done: 1 });
    assertEquals(first.sent.length, 2);
    // With reasoning off in the profile nothing was sent — the model's own
    // default is what the provider refused.
    assertEquals("reasoning_effort" in first.sent[0], false);
    assertEquals(first.sent[1].reasoning_effort, "none");
    assertEquals(first.sent[1].tools, first.sent[0].tools);
  } finally {
    first.restore();
  }

  // A fresh client, as every turn builds one: no refused request first.
  const later = standIn(base, () => answering("again"));
  try {
    assertEquals(await ask(client(base)), { text: "again", done: 1 });
    assertEquals(later.sent.length, 1);
    assertEquals(later.sent[0].reasoning_effort, "none");
  } finally {
    later.restore();
  }

  // Only where tools go: a request without them is left as it was.
  const plain = standIn(base, () => answering("no tools"));
  try {
    assertEquals(await ask(client(base), null), {
      text: "no tools",
      done: 1,
    });
    assertEquals("reasoning_effort" in plain.sent[0], false);
  } finally {
    plain.restore();
  }
});

Deno.test("tools refused with reasoning: an effort the profile set gives way on tool turns", async () => {
  const base = freshBaseUrl();
  const ep = standIn(base, refused, () => answering("done"));
  try {
    await ask(client(base, { reasoningEffort: "low" }));
    assertEquals(ep.sent.length, 2);
    assertEquals(ep.sent[0].reasoning_effort, "low");
    assertEquals(ep.sent[1].reasoning_effort, "none");
  } finally {
    ep.restore();
  }
});

Deno.test("tools refused with reasoning: another model on the endpoint is not touched", async () => {
  const base = freshBaseUrl();
  const ep = standIn(base, () => answering("fine"));
  try {
    await ask(client(base, { model: "gpt-4o" }));
    assertEquals(ep.sent.length, 1);
    assertEquals(ep.sent[0].model, "gpt-4o");
    assertEquals("reasoning_effort" in ep.sent[0], false);
  } finally {
    ep.restore();
  }
});

Deno.test("tools refused with reasoning: nothing else is retried", async () => {
  // The same refusal on a request without tools is the provider's to explain.
  const base = freshBaseUrl();
  const noTools = standIn(base, refused, () => answering("not reached"));
  try {
    const error = await failure(client(base), null);
    assertEquals(error.statusCode, 400);
    assertEquals(error.message, REFUSAL);
    assertEquals(noTools.sent.length, 1);
  } finally {
    noTools.restore();
  }

  // Any other 400 is raised as it was, after one request.
  const other = standIn(
    freshBaseUrl(),
    other400,
    () => answering("not reached"),
  );
  try {
    const error = await failure(client(other.baseUrl));
    assertEquals(
      error.message,
      "Unsupported parameter: 'temperature' is not supported with this model.",
    );
    assertEquals(other.sent.length, 1);
  } finally {
    other.restore();
  }
});

Deno.test("tools refused with reasoning: a model that refuses reasoning off too is raised, not retried forever", async () => {
  const base = freshBaseUrl();
  const ep = standIn(base, refused);
  try {
    const error = await failure(client(base));
    assertEquals(error.message, REFUSAL);
    assertEquals(ep.sent.length, 2);
    assertEquals(ep.sent[1].reasoning_effort, "none");
  } finally {
    ep.restore();
  }
});

/** The same refusal as `refused`, buried in a proxy's own envelope. */
const wrappedRefusal = () =>
  new Response(
    JSON.stringify({
      error: {
        message: "Provider returned error",
        code: 400,
        metadata: { raw: JSON.stringify({ error: { message: REFUSAL } }) },
      },
    }),
    { status: 400, headers: { "Content-Type": "application/json" } },
  );

Deno.test("tools refused with reasoning: the refusal is recognized through a proxy's envelope", async () => {
  const base = freshBaseUrl();
  const ep = standIn(base, wrappedRefusal, () => answering("hi there"));
  try {
    assertEquals(await ask(client(base)), { text: "hi there", done: 1 });
    assertEquals(ep.sent.length, 2);
    assertEquals(ep.sent[1].reasoning_effort, "none");
  } finally {
    ep.restore();
  }
});
