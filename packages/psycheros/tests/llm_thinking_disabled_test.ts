/**
 * "Thinking off" has to actually reach the provider.
 *
 * A worker call omits every thinking setting — deliberately, since a
 * knob a helper model refuses fails every small job. But omitting the
 * parameter is not disabling it: hybrid reasoners default to thinking
 * on, and their reasoning burns the completion budget before a visible
 * token, which is how daily summaries came back one bullet long or cut
 * mid-word. Where a model family is verified to accept the off-switch,
 * the off-switch goes out; unknown families keep the omission and lean
 * on the summarizer's own output budget and retry ladder.
 */

import { assertEquals } from "@std/assert";
import { createClientFromProfile } from "../src/llm/client.ts";
import type { LLMClient } from "../src/llm/mod.ts";
import type { LLMConnectionProfile } from "../src/llm/provider-presets.ts";

function profile(
  extra: Partial<LLMConnectionProfile> = {},
): LLMConnectionProfile {
  return {
    id: "p1",
    name: "test",
    provider: "zai",
    baseUrl: "https://api.z.ai/v1/chat/completions",
    apiKey: "test-key",
    model: "glm-5.3-flash",
    workerModel: "glm-5.3-flash",
    temperature: 1,
    topP: 0.95,
    topK: 40,
    frequencyPenalty: 0,
    presencePenalty: 0,
    maxTokens: 8192,
    contextLength: 128000,
    thinkingEnabled: false,
    persistentReasoningIntraTurn: "auto",
    persistentReasoningInterTurns: 0,
    multimodal: false,
    acceptsAudio: false,
    useDefaultSampling: true,
    ...extra,
  };
}

function standIn() {
  const sent: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const chunk = (delta: object, finish: string | null) =>
      `data: ${
        JSON.stringify({
          id: "c1",
          object: "chat.completion.chunk",
          model: "m",
          choices: [{ index: 0, delta, finish_reason: finish }],
        })
      }\n\n`;
    return Promise.resolve(
      new Response(
        chunk({ role: "assistant", content: "ok" }, null) +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
  }) as unknown as typeof fetch;
  return {
    sent,
    restore: () => globalThis.fetch = original,
  };
}

async function ask(who: LLMClient): Promise<string> {
  let text = "";
  for await (const chunk of who.chatStream([{ role: "user", content: "hi" }])) {
    if (chunk.type === "content") text += chunk.content;
  }
  return text;
}

Deno.test("a GLM helper runs with thinking explicitly disabled", async () => {
  const ep = standIn();
  try {
    await ask(createClientFromProfile(profile(), { useWorker: true }));
    assertEquals(ep.sent[0].thinking, { type: "disabled" });
  } finally {
    ep.restore();
  }
});

Deno.test("glm-4.5 — the first hybrid generation — gets the switch too", async () => {
  const ep = standIn();
  try {
    await ask(
      createClientFromProfile(profile({ model: "glm-4.5" }), {
        useWorker: true,
      }),
    );
    assertEquals(ep.sent[0].thinking, { type: "disabled" });
  } finally {
    ep.restore();
  }
});

Deno.test("a profile with thinking on still enables it as before", async () => {
  const ep = standIn();
  try {
    await ask(
      createClientFromProfile(
        profile({ thinkingEnabled: true, persistentReasoningIntraTurn: "off" }),
        { useWorker: false },
      ),
    );
    assertEquals(ep.sent[0].thinking, { type: "enabled" });
  } finally {
    ep.restore();
  }
});

Deno.test("a vision glm keeps its own rule — no thinking switch", async () => {
  const ep = standIn();
  try {
    await ask(
      createClientFromProfile(
        profile({ model: "glm-4.5v", workerModel: "glm-4.5v" }),
        {
          useWorker: true,
        },
      ),
    );
    assertEquals(ep.sent[0].thinking, undefined);
  } finally {
    ep.restore();
  }
});

Deno.test("models outside the toggle families keep the omission", async () => {
  const ep = standIn();
  try {
    await ask(
      createClientFromProfile(
        profile({
          provider: "custom",
          baseUrl:
            `https://provider.test/${crypto.randomUUID()}/v1/chat/completions`,
          model: "claude-haiku-5-5",
          workerModel: "claude-haiku-5-5",
        }),
        { useWorker: true },
      ),
    );
    assertEquals(ep.sent[0].thinking, undefined);
    assertEquals(ep.sent[0].reasoning, undefined);
  } finally {
    ep.restore();
  }
});

Deno.test("deepseek's official API takes the same thinking param as Z.ai", async () => {
  const ep = standIn();
  try {
    await ask(
      createClientFromProfile(
        profile({
          provider: "custom",
          baseUrl: "https://api.deepseek.com/chat/completions",
          model: "deepseek-flash",
          workerModel: "deepseek-flash",
        }),
        { useWorker: true },
      ),
    );
    assertEquals(ep.sent[0].thinking, { type: "disabled" });
  } finally {
    ep.restore();
  }
});

Deno.test("Model Studio's Qwen3 helpers get enable_thinking: false", async () => {
  const ep = standIn();
  try {
    await ask(
      createClientFromProfile(
        profile({
          provider: "alibaba",
          baseUrl:
            "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
          model: "qwen3.8-flash",
          workerModel: "qwen3.8-flash",
        }),
        { useWorker: true },
      ),
    );
    assertEquals(ep.sent[0].enable_thinking, false);
    assertEquals(ep.sent[0].thinking, undefined);
  } finally {
    ep.restore();
  }
});

Deno.test("always-thinking hosted models get no switch that would fail", async () => {
  const ep = standIn();
  try {
    // GLM-5.3 direct on Model Studio: enable_thinking only supports
    // true — passing false fails the whole request.
    for (
      const model of ["glm-5.3", "kimi-k3"] as const
    ) {
      await ask(
        createClientFromProfile(
          profile({
            provider: "alibaba",
            baseUrl:
              "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
            model,
            workerModel: model,
          }),
          { useWorker: true },
        ),
      );
    }
    for (const body of ep.sent) {
      assertEquals(body.enable_thinking, undefined);
    }
  } finally {
    ep.restore();
  }
});

Deno.test("openrouter's unified reasoning param carries the off", async () => {
  const ep = standIn();
  try {
    await ask(
      createClientFromProfile(
        profile({
          provider: "openrouter",
          baseUrl: "https://openrouter.ai/api/v1/chat/completions",
          model: "z-ai/glm-4.7",
          workerModel: "z-ai/glm-4.7",
        }),
        { useWorker: true },
      ),
    );
    assertEquals(ep.sent[0].reasoning, { enabled: false });
    assertEquals(ep.sent[0].thinking, undefined);
  } finally {
    ep.restore();
  }
});
