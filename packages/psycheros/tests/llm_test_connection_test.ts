/**
 * Test Connection once sent a bare request of its own — address, key, model
 * name and a 50-token "Hi" — so it passed while every real turn was refused
 * for a setting it never carried. It now sends one short turn through the
 * client a real message uses: the connection's settings as they stand, and no
 * tools.
 *
 * The provider's endpoint is a stand-in that records each request and answers
 * from a script; nothing here reaches a real API.
 */

import { assert, assertEquals } from "@std/assert";
import type {
  LLMConnectionProfile,
  LLMProfileSettings,
} from "../src/llm/provider-presets.ts";
import {
  handleTestLLMConnection,
  type RouteContext,
} from "../src/server/routes.ts";

const BASE = `https://provider.test/${crypto.randomUUID()}/v1/chat/completions`;
const REFUSAL =
  "temperature and top_p cannot both be specified for this model. Please use only one.";
const SAMPLING_KEYS = [
  "temperature",
  "top_p",
  "top_k",
  "frequency_penalty",
  "presence_penalty",
];

function profile(
  extra: Partial<LLMConnectionProfile> = {},
): LLMConnectionProfile {
  return {
    id: "p1",
    name: "Claude",
    provider: "custom",
    baseUrl: BASE,
    apiKey: "test-key",
    model: "claude-opus-5-5",
    workerModel: "claude-haiku-5-5",
    temperature: 1,
    topP: 0.95,
    topK: 40,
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
  };
}

/**
 * A stand-in for the provider's endpoint: records each request and answers
 * from `script` (the last reply repeats).
 */
function standIn(...script: Array<() => Response>) {
  const sent: Array<{
    url: string;
    headers: Headers;
    body: Record<string, unknown>;
  }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    sent.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return Promise.resolve(
      script[Math.min(sent.length - 1, script.length - 1)](),
    );
  }) as unknown as typeof fetch;
  return {
    sent,
    restore: () => globalThis.fetch = original,
  };
}

const chunk = (delta: object, finish: string | null) =>
  `data: ${
    JSON.stringify({
      id: "c1",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })
  }\n\n`;

const streamed = () =>
  new Response(
    chunk({ role: "assistant", content: "OK" }, null) +
      chunk({}, "stop") +
      "data: [DONE]\n\n",
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );

const refused = () =>
  new Response(
    JSON.stringify({
      error: { message: REFUSAL, type: "invalid_request_error" },
    }),
    { status: 400, headers: { "Content-Type": "application/json" } },
  );

/** Saved connections, the first of them active. */
function holding(...profiles: LLMConnectionProfile[]) {
  const ctx = {
    settings: {
      profiles,
      activeProfileId: profiles[0]?.id ?? "",
    } as LLMProfileSettings,
    getLLMProfileSettings: () => ctx.settings,
    getActiveLLMProfile: () => ctx.settings.profiles[0] ?? null,
  };
  return ctx as unknown as RouteContext;
}

/** `body` left out sends an empty request, as a form with nothing in it would. */
const runTest = (ctx: RouteContext, body?: unknown) =>
  handleTestLLMConnection(
    ctx,
    new Request(
      "https://psycheros.test/api/llm-settings/test",
      body === undefined ? { method: "POST" } : {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),
  );

Deno.test("Test Connection sends the connection as configured, without tools", async () => {
  const ep = standIn(streamed);
  try {
    const result = await (await runTest(holding(), profile())).json();
    assertEquals(result.success, true);
    assert(typeof result.latency === "number");
    assertEquals(ep.sent.length, 1);
    assertEquals(ep.sent[0].url, BASE);
    assertEquals(ep.sent[0].headers.get("authorization"), "Bearer test-key");
    assertEquals(ep.sent[0].body.model, "claude-opus-5-5");
    assertEquals(ep.sent[0].body.messages, [{ role: "user", content: "Hi" }]);
    assertEquals(ep.sent[0].body.temperature, 1);
    assertEquals(ep.sent[0].body.top_p, 0.95);
    assertEquals(ep.sent[0].body.top_k, 40);
    assertEquals(ep.sent[0].body.max_tokens, 4096);
    assertEquals("tools" in ep.sent[0].body, false);
    assertEquals("tool_choice" in ep.sent[0].body, false);
  } finally {
    ep.restore();
  }
});

Deno.test("Test Connection honors the default-sampling switch", async () => {
  const ep = standIn(streamed);
  try {
    const result = await (await runTest(
      holding(),
      profile({ useDefaultSampling: true }),
    )).json();
    assertEquals(result.success, true);
    for (const key of SAMPLING_KEYS) {
      assertEquals(key in ep.sent[0].body, false, `${key} was sent`);
    }
    assertEquals(ep.sent[0].body.max_tokens, 4096);
  } finally {
    ep.restore();
  }
});

Deno.test("Test Connection fails with the provider's own message when a setting is refused", async () => {
  const ep = standIn(refused);
  try {
    const result = await (await runTest(holding(), profile())).json();
    assertEquals(result.success, false);
    assertEquals(result.error, REFUSAL);
    assert(typeof result.latency === "number");
    assertEquals(ep.sent.length, 1);
  } finally {
    ep.restore();
  }
});

Deno.test("Test Connection tests an unsaved edit, and a masked key brings in the stored one", async () => {
  const edited = "https://provider.test/edited/v1/chat/completions";
  const ep = standIn(streamed);
  try {
    const result = await (await runTest(
      holding(profile({ apiKey: "stored-key" })),
      {
        id: "p1",
        baseUrl: edited,
        apiKey: "••••••••",
        model: "claude-haiku-5-5",
        temperature: 0.4,
      },
    )).json();
    assertEquals(result.success, true);
    assertEquals(ep.sent[0].url, edited);
    assertEquals(ep.sent[0].headers.get("authorization"), "Bearer stored-key");
    assertEquals(ep.sent[0].body.model, "claude-haiku-5-5");
    assertEquals(ep.sent[0].body.temperature, 0.4);
    // Left alone in the form, so the saved value still goes out.
    assertEquals(ep.sent[0].body.top_p, 0.95);
  } finally {
    ep.restore();
  }
});

Deno.test("Test Connection filters like a real turn: a GPT-5 model gets only the completion-token limit", async () => {
  const ep = standIn(streamed);
  try {
    const result =
      await (await runTest(holding(), profile({ model: "gpt-5.5" })))
        .json();
    assertEquals(result.success, true);
    assertEquals(ep.sent[0].body.max_completion_tokens, 4096);
    assertEquals("max_tokens" in ep.sent[0].body, false);
    for (const key of SAMPLING_KEYS) {
      assertEquals(key in ep.sent[0].body, false, `${key} was sent`);
    }
  } finally {
    ep.restore();
  }
});

Deno.test("Test Connection carries a provider's own settings and headers", async () => {
  const ep = standIn(streamed);
  try {
    const result = await (await runTest(
      holding(),
      profile({
        provider: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1/chat/completions",
        thinkingEnabled: true,
      }),
    )).json();
    assertEquals(result.success, true);
    assertEquals("reasoning" in ep.sent[0].body, true);
    assert(ep.sent[0].headers.get("http-referer"));
    assertEquals(ep.sent[0].headers.get("x-title"), "Psycheros");
  } finally {
    ep.restore();
  }
});

Deno.test("Test Connection falls back to the active connection, and says so when none is configured", async () => {
  const ep = standIn(streamed);
  try {
    const result = await (await runTest(holding(profile()))).json();
    assertEquals(result.success, true);
    assertEquals(ep.sent.length, 1);
    assertEquals(ep.sent[0].url, BASE);

    const none = await (await runTest(holding())).json();
    assertEquals(none, {
      success: false,
      error: "No model, API key or base URL configured",
    });
    assertEquals(ep.sent.length, 1, "nothing was sent");
  } finally {
    ep.restore();
  }
});
