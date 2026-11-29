/**
 * Tests for generate-image.ts — the OpenRouter image generator and its base
 * URL normalization. OpenRouter serves image models on its Images endpoint;
 * every generation is posted there.
 */

import { assertEquals, assertRejects } from "@std/assert";
import {
  normalizeOpenRouterBaseUrl,
  runImageGenerator,
  uint8ToBase64,
} from "../src/tools/generate-image.ts";
import type { ImageGenConfig } from "../src/llm/image-gen-settings.ts";

/** A stand-in OpenRouter: every request is recorded (url, bearer, body) and
 * answered from the script, the last answer repeating. It replaces `fetch`
 * for the whole process — restore it in a `finally`. */
function standIn(...script: Array<() => Response>) {
  const sent: Array<{
    url: string;
    auth: string | null;
    body: Record<string, unknown> | undefined;
  }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    sent.push({
      url: String(input),
      auth: new Headers(init?.headers).get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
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

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** An image answered inline — the endpoint's default. */
const inlineImage = () =>
  json({
    created: 1,
    data: [{ b64_json: "SU1BR0U=", media_type: "image/webp" }],
    expires_at: 2,
    usage: { cost: 0.01 },
  });

/** What OpenRouter's chat endpoint says to an image-only model. */
const CHAT_REFUSAL =
  '{"error":{"message":"openai/gpt-image-2.5-flare is an image generation model and cannot be used with the chat/completions endpoint. Use the /api/v1/images endpoint instead.","code":404},"user_id":"user_x"}';

function generator(
  openrouter: Record<string, unknown> = {},
  params: Record<string, unknown> = {},
): ImageGenConfig {
  return {
    id: "g1",
    name: "Images",
    description: "",
    enabled: true,
    nsfw: false,
    provider: "openrouter",
    settings: {
      params: {
        width: 1024,
        height: 1024,
        steps: 30,
        negative_prompt: "",
        ...params,
      },
      openrouter: {
        apiKey: "sk-or-test",
        model: "openai/gpt-image-2.5-flare",
        baseUrl: "https://openrouter.test/api/v1",
        ...openrouter,
      },
    },
  };
}

// =============================================================================
// normalizeOpenRouterBaseUrl
// =============================================================================

Deno.test("normalizeOpenRouterBaseUrl: bare api base unchanged", () => {
  assertEquals(
    normalizeOpenRouterBaseUrl("https://openrouter.ai/api/v1"),
    "https://openrouter.ai/api/v1",
  );
});

Deno.test("normalizeOpenRouterBaseUrl: trailing slash stripped", () => {
  assertEquals(
    normalizeOpenRouterBaseUrl("https://openrouter.ai/api/v1/"),
    "https://openrouter.ai/api/v1",
  );
});

Deno.test("normalizeOpenRouterBaseUrl: full endpoint collapsed to base", () => {
  assertEquals(
    normalizeOpenRouterBaseUrl(
      "https://openrouter.ai/api/v1/chat/completions",
    ),
    "https://openrouter.ai/api/v1",
  );
  assertEquals(
    normalizeOpenRouterBaseUrl(
      "https://openrouter.ai/api/v1/chat/completions/",
    ),
    "https://openrouter.ai/api/v1",
  );
});

Deno.test("normalizeOpenRouterBaseUrl: the images endpoint collapsed to base", () => {
  assertEquals(
    normalizeOpenRouterBaseUrl("https://openrouter.ai/api/v1/images"),
    "https://openrouter.ai/api/v1",
  );
  assertEquals(
    normalizeOpenRouterBaseUrl("https://openrouter.ai/api/v1/images/"),
    "https://openrouter.ai/api/v1",
  );
  assertEquals(
    normalizeOpenRouterBaseUrl(
      "https://openrouter.ai/api/v1/images/generations",
    ),
    "https://openrouter.ai/api/v1",
  );
});

Deno.test("normalizeOpenRouterBaseUrl: whitespace trimmed", () => {
  assertEquals(
    normalizeOpenRouterBaseUrl("  https://openrouter.ai/api/v1  "),
    "https://openrouter.ai/api/v1",
  );
});

// =============================================================================
// The Images endpoint
// =============================================================================

Deno.test("OpenRouter images: every model is asked on the Images endpoint", async () => {
  // The model OpenRouter's chat endpoint refuses, and one it serves there too.
  for (
    const model of ["openai/gpt-image-2.5-flare", "openai/gpt-5.4-image-2"]
  ) {
    const or = standIn(inlineImage);
    try {
      const out = await runImageGenerator(
        generator({ model }),
        "a lighthouse at dusk",
      );
      assertEquals(or.sent.length, 1);
      assertEquals(or.sent[0].url, "https://openrouter.test/api/v1/images");
      assertEquals(or.sent[0].auth, "Bearer sk-or-test");
      assertEquals(out, { imageData: "SU1BR0U=", mediaType: "image/webp" });
    } finally {
      or.restore();
    }
  }
});

Deno.test("OpenRouter images: the request is model, prompt, aspect ratio and size", async () => {
  const or = standIn(inlineImage);
  try {
    await runImageGenerator(generator(), "a lighthouse at dusk");
    assertEquals(or.sent[0].body, {
      model: "openai/gpt-image-2.5-flare",
      prompt: "a lighthouse at dusk",
      aspect_ratio: "1:1",
      resolution: "1K",
    });
  } finally {
    or.restore();
  }
});

Deno.test("OpenRouter images: the aspect ratio asked for wins", async () => {
  const or = standIn(inlineImage);
  try {
    await runImageGenerator(generator(), "a lighthouse", {
      aspectRatio: "16:9",
    });
    assertEquals(or.sent[0].body?.aspect_ratio, "16:9");
  } finally {
    or.restore();
  }
});

Deno.test("OpenRouter images: the generator's size always rides, as a tier", async () => {
  const sized = standIn(inlineImage);
  try {
    await runImageGenerator(
      generator({}, { width: 2048, height: 2048 }),
      "a lighthouse",
    );
    assertEquals(sized.sent[0].body?.resolution, "2K");
  } finally {
    sized.restore();
  }
  // Below the 2K tier it is the 1K tier — still sent.
  const below = standIn(inlineImage);
  try {
    await runImageGenerator(
      generator({}, { width: 1920, height: 1080 }),
      "a lighthouse",
    );
    assertEquals(below.sent[0].body?.resolution, "1K");
    assertEquals(below.sent[0].body?.aspect_ratio, "16:9");
  } finally {
    below.restore();
  }
});

Deno.test("OpenRouter images: a reference image rides as an input reference", async () => {
  const or = standIn(inlineImage);
  try {
    await runImageGenerator(generator(), "the same lighthouse, at dawn", {
      inputImage: { data: "QUJD", mediaType: "image/png" },
    });
    assertEquals(or.sent[0].body?.input_references, [
      { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
    ]);
  } finally {
    or.restore();
  }
});

Deno.test("OpenRouter images: an image answered as a URL is downloaded", async () => {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const or = standIn(
    () =>
      json({
        created: 1,
        data: [{ url: "https://media.test/img.png", media_type: "image/png" }],
      }),
    () =>
      new Response(bytes, {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }),
  );
  try {
    const out = await runImageGenerator(generator(), "a lighthouse");
    assertEquals(or.sent.map((r) => r.url), [
      "https://openrouter.test/api/v1/images",
      "https://media.test/img.png",
    ]);
    assertEquals(out, {
      imageData: uint8ToBase64(bytes),
      mediaType: "image/png",
    });
  } finally {
    or.restore();
  }
});

Deno.test("OpenRouter images: an error comes back whole", async () => {
  const or = standIn(
    () =>
      new Response(CHAT_REFUSAL, {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
  );
  try {
    const err = await assertRejects(() =>
      runImageGenerator(generator(), "a lighthouse")
    );
    assertEquals(
      (err as Error).message,
      `OpenRouter API error (404): ${CHAT_REFUSAL}`,
    );
    assertEquals(or.sent.length, 1, "nothing else is tried");
  } finally {
    or.restore();
  }
});

Deno.test("OpenRouter images: an answer with no image is an error", async () => {
  const or = standIn(() => json({ created: 1, data: [] }));
  try {
    await assertRejects(
      () => runImageGenerator(generator(), "a lighthouse"),
      Error,
      "OpenRouter returned no image in the response",
    );
  } finally {
    or.restore();
  }
});

Deno.test("OpenRouter images: a base URL pasted with the endpoint lands once", async () => {
  const pasted = standIn(inlineImage);
  try {
    await runImageGenerator(
      generator({ baseUrl: "https://openrouter.test/api/v1/images/" }),
      "a lighthouse",
    );
    assertEquals(pasted.sent[0].url, "https://openrouter.test/api/v1/images");
  } finally {
    pasted.restore();
  }
  // Left empty, the base URL is OpenRouter's own.
  const own = standIn(inlineImage);
  try {
    await runImageGenerator(generator({ baseUrl: "" }), "a lighthouse");
    assertEquals(own.sent[0].url, "https://openrouter.ai/api/v1/images");
  } finally {
    own.restore();
  }
});

Deno.test("OpenRouter images: a generator without OpenRouter settings says so", async () => {
  const g = generator();
  delete g.settings.openrouter;
  await assertRejects(
    () => runImageGenerator(g, "a lighthouse"),
    Error,
    "OpenRouter settings not configured for this generator",
  );
});
