/**
 * An endpoint that refuses requests which turn reasoning off — OpenRouter's
 * "reasoning is mandatory" models. Every small job (titles, peeks, memories,
 * voice) runs with thinking off, and on such an endpoint each of those
 * requests was refused outright with "Reasoning is mandatory for this
 * endpoint and cannot be disabled". The client now resends once without any
 * reasoning off-switch, and remembers the endpoint.
 *
 * The provider's endpoint is a stand-in that answers from a script; nothing
 * here reaches a real API.
 */

import { assert, assertEquals } from "@std/assert";
import { LLMClient } from "../src/llm/client.ts";
import { LLMError } from "../src/llm/types.ts";

const MANDATORY =
  "Reasoning is mandatory for this endpoint and cannot be disabled.";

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
      error: {
        message: MANDATORY,
        code: 400,
        metadata: { model: "stealth/ox-alpha" },
      },
    }),
    { status: 400, headers: { "Content-Type": "application/json" } },
  );

/** The same refusal, buried in a proxy's own envelope. */
const wrappedRefusal = () =>
  new Response(
    JSON.stringify({
      error: {
        message: "Provider returned error",
        code: 400,
        metadata: { raw: JSON.stringify({ error: { message: MANDATORY } }) },
      },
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
        model: "stealth-ox",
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
  extra: { model?: string } = {},
) {
  return new LLMClient({
    baseUrl,
    apiKey: "test-key",
    model: extra.model ?? "stealth-ox",
    thinkingEnabled: false,
    provider: "openrouter",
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

Deno.test("reasoning mandatory: the off-switch gives way, and the endpoint is remembered", async () => {
  const base = freshBaseUrl();
  const first = standIn(base, refused, () => answering("hi there"));
  try {
    assertEquals(await ask(client(base)), { text: "hi there", done: 1 });
    assertEquals(first.sent.length, 2);
    assertEquals(first.sent[0].reasoning, { enabled: false });
    assertEquals("reasoning" in first.sent[1], false);
  } finally {
    first.restore();
  }

  // A fresh client, as every small job builds one: no refused request first.
  const later = standIn(base, () => answering("again"));
  try {
    assertEquals(await ask(client(base)), { text: "again", done: 1 });
    assertEquals(later.sent.length, 1);
    assertEquals("reasoning" in later.sent[0], false);
  } finally {
    later.restore();
  }
});

Deno.test("reasoning mandatory: a refusal wrapped in a proxy's envelope is recognized", async () => {
  const base = freshBaseUrl();
  const ep = standIn(base, wrappedRefusal, () => answering("done"));
  try {
    assertEquals(await ask(client(base)), { text: "done", done: 1 });
    assertEquals(ep.sent.length, 2);
    assertEquals("reasoning" in ep.sent[1], false);
  } finally {
    ep.restore();
  }
});

Deno.test("reasoning mandatory: tools go out with the retry untouched", async () => {
  const base = freshBaseUrl();
  const ep = standIn(base, refused, () => answering("done"));
  try {
    assertEquals(await ask(client(base)), { text: "done", done: 1 });
    assertEquals(ep.sent.length, 2);
    assertEquals(ep.sent[1].tools, ep.sent[0].tools);
  } finally {
    ep.restore();
  }
});

Deno.test("reasoning mandatory: another model on the endpoint is not touched", async () => {
  const base = freshBaseUrl();
  const first = standIn(base, refused, () => answering("done"));
  try {
    await ask(client(base));
  } finally {
    first.restore();
  }

  const second = standIn(base, () => answering("fine"));
  try {
    await ask(client(base, { model: "other-model" }));
    assertEquals(second.sent.length, 1);
    assertEquals(second.sent[0].reasoning, { enabled: false });
  } finally {
    second.restore();
  }
});

Deno.test("reasoning mandatory: nothing else is retried", async () => {
  const base = freshBaseUrl();
  const other = standIn(base, other400, () => answering("not reached"));
  try {
    const error = await failure(client(base));
    assertEquals(error.statusCode, 400);
    assertEquals(
      error.message,
      "Unsupported parameter: 'temperature' is not supported with this model.",
    );
    assertEquals(other.sent.length, 1);
  } finally {
    other.restore();
  }
});

Deno.test("an endpoint that is both mandatory and refuses tools with reasoning is raised, not retried forever", async () => {
  const base = freshBaseUrl();
  const toolsRefused = () =>
    new Response(
      JSON.stringify({
        error: {
          message:
            "Function tools with reasoning_effort are not supported for stealth-ox in /v1/chat/completions.",
          type: "invalid_request_error",
          code: null,
        },
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  const ep = standIn(base, refused, toolsRefused);
  try {
    const error = await failure(client(base));
    assertEquals(error.statusCode, 400);
    assertEquals(ep.sent.length, 3);
    // The last request carried no off-switch for either refusal to blame.
    assertEquals("reasoning" in ep.sent[2], false);
    assertEquals("reasoning_effort" in ep.sent[2], false);
  } finally {
    ep.restore();
  }
});
