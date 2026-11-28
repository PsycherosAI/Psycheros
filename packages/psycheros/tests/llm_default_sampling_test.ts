/**
 * A model that refuses sampling parameters. Anthropic answers 400 to any
 * request carrying temperature together with top_p, and its newest models
 * refuse both outright — while the sliders in Settings always carry a
 * value, so such a connection failed every turn and nothing in the profile
 * could stop them going out. A connection's default-sampling switch now
 * withholds them, and the model samples with its own defaults.
 *
 * The provider's endpoint is a stand-in that records every request body;
 * nothing here reaches a real API.
 */

import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { createClientFromProfile, type LLMClient } from "../src/llm/client.ts";
import {
  createDefaultProfile,
  type LLMConnectionProfile,
  type LLMProfileSettings,
} from "../src/llm/provider-presets.ts";
import { loadProfileSettings } from "../src/llm/settings.ts";
import {
  handleDuplicateLLMProfile,
  handleSaveLLMProfile,
  type RouteContext,
} from "../src/server/routes.ts";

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
    baseUrl: `https://provider.test/${crypto.randomUUID()}/v1/chat/completions`,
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
 * A stand-in for the provider's endpoint: answers one streamed line and
 * records every request body it is given.
 */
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

async function ask(
  who: LLMClient,
  options?: { temperature?: number; maxTokens?: number },
) {
  let text = "";
  for await (
    const chunk of who.chatStream(
      [{ role: "user", content: "hi" }],
      undefined,
      options,
    )
  ) {
    if (chunk.type === "content") text += chunk.content;
  }
  return text;
}

function fakeContext(settings: LLMProfileSettings) {
  const ctx = {
    settings,
    getLLMProfileSettings: () => ctx.settings,
    updateLLMProfileSettings: async (next: LLMProfileSettings) => {
      ctx.settings = next;
    },
  };
  return ctx as unknown as RouteContext & { settings: LLMProfileSettings };
}

const post = (path: string, body: unknown) =>
  new Request(`https://psycheros.test${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

Deno.test("default sampling off: the profile's settings go out as before", async () => {
  const ep = standIn();
  try {
    assertEquals(await ask(createClientFromProfile(profile())), "ok");
    assertEquals(ep.sent.length, 1);
    assertEquals(ep.sent[0].temperature, 1);
    assertEquals(ep.sent[0].top_p, 0.95);
    assertEquals(ep.sent[0].top_k, 40);
    assertEquals(ep.sent[0].max_tokens, 4096);
  } finally {
    ep.restore();
  }
});

Deno.test("default sampling on: no sampling setting leaves — main model and worker alike", async () => {
  const ep = standIn();
  try {
    for (const useWorker of [false, true]) {
      assertEquals(
        await ask(
          createClientFromProfile(profile({ useDefaultSampling: true }), {
            useWorker,
          }),
        ),
        "ok",
      );
    }
    assertEquals(ep.sent.length, 2);
    assertEquals(ep.sent[0].model, "claude-opus-5-5");
    assertEquals(ep.sent[1].model, "claude-haiku-5-5");
    for (const body of ep.sent) {
      for (const key of SAMPLING_KEYS) {
        assertEquals(key in body, false, `${key} was sent`);
      }
      assertEquals(body.max_tokens, 4096);
    }
  } finally {
    ep.restore();
  }
});

Deno.test("default sampling on: a per-call temperature is withheld too", async () => {
  const ep = standIn();
  try {
    await ask(createClientFromProfile(profile({ useDefaultSampling: true })), {
      temperature: 0.2,
    });
    assertEquals("temperature" in ep.sent[0], false);
    // Off, the same call still carries its override.
    await ask(createClientFromProfile(profile()), { temperature: 0.2 });
    assertEquals(ep.sent[1].temperature, 0.2);
  } finally {
    ep.restore();
  }
});

Deno.test("a profile saved before the switch existed loads with it off", async () => {
  const dataRoot = await Deno.makeTempDir();
  try {
    const settingsPath = join(dataRoot, ".psycheros", "llm-settings.json");
    await Deno.mkdir(join(dataRoot, ".psycheros"));

    const older = { ...profile() } as Partial<LLMConnectionProfile>;
    delete older.useDefaultSampling;
    await Deno.writeTextFile(
      settingsPath,
      JSON.stringify({ profiles: [older], activeProfileId: "p1" }),
    );
    assertEquals(
      (await loadProfileSettings(dataRoot)).profiles[0].useDefaultSampling,
      false,
    );

    // One saved with the switch on keeps it.
    await Deno.writeTextFile(
      settingsPath,
      JSON.stringify({
        profiles: [profile({ useDefaultSampling: true })],
        activeProfileId: "p1",
      }),
    );
    assertEquals(
      (await loadProfileSettings(dataRoot)).profiles[0].useDefaultSampling,
      true,
    );

    // A legacy flat settings file migrates in with it off, as a new profile starts.
    await Deno.writeTextFile(
      settingsPath,
      JSON.stringify({
        baseUrl: "https://provider.test/v1/chat/completions",
        apiKey: "k",
        model: "m",
        workerModel: "w",
      }),
    );
    assertEquals(
      (await loadProfileSettings(dataRoot)).profiles[0].useDefaultSampling,
      false,
    );
    assertEquals(createDefaultProfile().useDefaultSampling, false);
  } finally {
    await Deno.remove(dataRoot, { recursive: true });
  }
});

Deno.test("saving a profile: the switch is stored as sent, and an older form's payload stores it off", async () => {
  const ctx = fakeContext({ profiles: [], activeProfileId: "" });
  await handleSaveLLMProfile(
    ctx,
    post("/api/llm-settings/profile", {
      profile: profile({ useDefaultSampling: true }),
    }),
  );
  assertEquals(ctx.settings.profiles[0].useDefaultSampling, true);

  const older = { ...profile() } as Partial<LLMConnectionProfile>;
  delete older.useDefaultSampling;
  await handleSaveLLMProfile(
    ctx,
    post("/api/llm-settings/profile", { profile: older }),
  );
  assertEquals(ctx.settings.profiles.length, 1);
  assertEquals(ctx.settings.profiles[0].useDefaultSampling, false);
});

Deno.test("duplicating a profile copies the switch", async () => {
  const ctx = fakeContext({
    profiles: [profile({ useDefaultSampling: true })],
    activeProfileId: "p1",
  });
  await handleDuplicateLLMProfile(
    ctx,
    post("/api/llm-settings/duplicate", { profileId: "p1" }),
  );
  assertEquals(ctx.settings.profiles.length, 2);
  assertEquals(ctx.settings.profiles[1].useDefaultSampling, true);
});

Deno.test("the worker model is sent no sampling setting and no thinking setting — only a capped token limit", async () => {
  const ep = standIn();
  try {
    // A main model with everything turned up: sampling, thinking, effort and
    // a token limit beyond what many smaller models accept.
    const big = profile({
      maxTokens: 40_000,
      topK: 40,
      thinkingEnabled: true,
      reasoningEffort: "high",
    });
    assertEquals(
      await ask(createClientFromProfile(big, { useWorker: true })),
      "ok",
    );
    const sent = ep.sent[0];
    assertEquals(sent.model, "claude-haiku-5-5");
    for (const key of SAMPLING_KEYS) {
      assertEquals(key in sent, false, `${key} was sent to the worker`);
    }
    for (const key of ["thinking", "reasoning", "reasoning_effort"]) {
      assertEquals(key in sent, false, `${key} was sent to the worker`);
    }
    assertEquals(sent.max_tokens, 8_192);

    // Not even a per-call temperature reaches a worker.
    assertEquals(
      await ask(createClientFromProfile(big, { useWorker: true }), {
        temperature: 0.9,
      }),
      "ok",
    );
    assertEquals("temperature" in ep.sent[1], false);

    // A smaller limit on the connection stays as it is — the cap only lowers.
    assertEquals(
      await ask(createClientFromProfile(profile(), { useWorker: true })),
      "ok",
    );
    assertEquals(ep.sent[2].max_tokens, 4096);

    // The main model of the same connection still carries its settings.
    assertEquals(await ask(createClientFromProfile(big)), "ok");
    const main = ep.sent[3];
    assertEquals(main.model, "claude-opus-5-5");
    assertEquals(main.temperature, 1);
    assertEquals(main.top_p, 0.95);
    assertEquals(main.top_k, 40);
    assertEquals(main.max_tokens, 40_000);
  } finally {
    ep.restore();
  }
});
