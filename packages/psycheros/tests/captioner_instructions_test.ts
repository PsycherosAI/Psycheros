/**
 * A captioner profile's custom instructions — the person's own line for a
 * captioner used for something specific. It rides on every request that
 * profile handles, after the built-in prompt and before whatever the one
 * call adds; the captioner answers with ONE description (the two-part
 * SHORT/LONG caption is retired).
 */

import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  type CaptionerConfig,
  type CaptioningSettings,
  getActiveCaptioning,
  getCaptioningFor,
  getDefaultImageGenSettings,
  type ImageGenSettings,
} from "../src/llm/image-gen-settings.ts";
import {
  captionImage,
  fetchAndCaptionUrl,
} from "../src/tools/describe-image.ts";
import { renderVisionCaptionerPage } from "../src/server/templates.ts";
import {
  handleSaveCaptioner,
  type RouteContext,
} from "../src/server/routes.ts";

const BUILTIN_PROMPT =
  "Describe this image in detail. Include information about the subjects, setting, colors, composition, style, mood, and any other notable details. Be thorough and specific.";
const OWN_LINE =
  "Many of these images are screenshots. Transcribe any text you can read exactly as written.";
const FRAME_LINE =
  "This is a single still frame from the user's live camera during a voice call.";

type Sent = { url: string; body: Record<string, unknown> };

/** The captioner's answer and every request the stub saw. */
function stubCaptioner(reply = "A ginger cat asleep on a windowsill."): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    sent.push({
      url: target,
      body: init?.body ? JSON.parse(String(init.body)) : {},
    });
    const gemini = target.startsWith("https://generativelanguage");
    return Promise.resolve(
      Response.json(
        gemini
          ? { candidates: [{ content: { parts: [{ text: reply }] } }] }
          : { choices: [{ message: { content: reply } }] },
      ),
    );
  }) as typeof fetch;
  return sent;
}

function customSettings(
  instructions?: string,
): CaptioningSettings {
  return {
    enabled: true,
    provider: "custom",
    custom: { baseUrl: "http://127.0.0.1:9/v1", model: "vision-m" },
    instructions,
  };
}

/** The text the captioner was asked, from one OpenAI-shaped request. */
function textOf(sent: Sent[]): string {
  const content = sent[0]!.body.messages as Array<{
    content: Array<{ type: string; text?: string }>;
  }>;
  return content[0]!.content.find((p) => p.type === "text")!.text!;
}

Deno.test("caption prompt: the built-in ask alone when the profile has no line", async () => {
  const original = globalThis.fetch;
  const sent = stubCaptioner();
  try {
    const caption = await captionImage(
      "aGVsbG8=",
      "image/png",
      customSettings(),
    );
    assertEquals(caption, "A ginger cat asleep on a windowsill.");
    assertEquals(textOf(sent), BUILTIN_PROMPT);
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("caption prompt: the profile's line follows the built-in ask", async () => {
  const original = globalThis.fetch;
  const sent = stubCaptioner();
  try {
    await captionImage("aGVsbG8=", "image/png", customSettings(OWN_LINE));
    assertEquals(textOf(sent), `${BUILTIN_PROMPT}\n\n${OWN_LINE}`);
    // One description, never the two-part format.
    assertEquals(textOf(sent).includes("SHORT:"), false);
    assertEquals(textOf(sent).includes("two descriptions"), false);
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("caption prompt: what one call adds comes after the profile's line", async () => {
  const original = globalThis.fetch;
  const sent = stubCaptioner();
  try {
    await captionImage(
      "aGVsbG8=",
      "image/jpeg",
      customSettings(OWN_LINE),
      FRAME_LINE,
    );
    assertEquals(
      textOf(sent),
      `${BUILTIN_PROMPT}\n\n${OWN_LINE}\n\n${FRAME_LINE}`,
    );
    // A line of only spaces is no line.
    const bare = stubCaptioner();
    await captionImage("aGVsbG8=", "image/png", customSettings("   "));
    assertEquals(textOf(bare), BUILTIN_PROMPT);
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("caption prompt: Google AI Studio and URL captions carry the line too", async () => {
  const original = globalThis.fetch;
  const sent: Sent[] = [];
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    // The image the URL test fetches; everything else is a captioner.
    if (target === "https://img.test/cat.png") {
      return Promise.resolve(
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      );
    }
    sent.push({
      url: target,
      body: init?.body ? JSON.parse(String(init.body)) : {},
    });
    return Promise.resolve(
      Response.json(
        target.startsWith("https://generativelanguage")
          ? { candidates: [{ content: { parts: [{ text: "A cat." }] } }] }
          : { choices: [{ message: { content: "A cat." } }] },
      ),
    );
  }) as typeof fetch;
  try {
    const caption = await captionImage("aGVsbG8=", "image/png", {
      enabled: true,
      provider: "gemini",
      gemini: { apiKey: "test-key", model: "gemini-2.5-flash" },
      instructions: OWN_LINE,
    });
    assertEquals(caption, "A cat.");
    const body = sent[0]!.body as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    const parts = body.contents[0]!.parts;
    assertEquals(parts[0]!.inline_data !== undefined, true);
    assertEquals(parts[1]!.text, `${BUILTIN_PROMPT}\n\n${OWN_LINE}`);

    // A URL goes through the same prompt.
    assertEquals(
      await fetchAndCaptionUrl(
        "https://img.test/cat.png",
        customSettings(OWN_LINE),
      ),
      "A cat.",
    );
    assertEquals(textOf(sent.slice(1)), `${BUILTIN_PROMPT}\n\n${OWN_LINE}`);
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("settings: the line is the profile's own — the active pick decides whose", () => {
  const withLine = (id: string, instructions?: string): CaptionerConfig => ({
    id,
    name: id,
    provider: "custom",
    instructions,
    settings: { custom: { baseUrl: "u", model: "m" } },
  });
  const settings: ImageGenSettings = {
    ...getDefaultImageGenSettings(),
    captioningEnabled: true,
    captioners: [withLine("a", "for chat"), withLine("b", "for calls")],
    activeCaptionerId: "a",
  };
  assertEquals(getActiveCaptioning(settings)?.instructions, "for chat");
  // A named profile (call frames) brings its own line, not the active one's.
  assertEquals(getCaptioningFor(settings, "b")?.instructions, "for calls");
  assertEquals(getCaptioningFor(settings, "gone")?.instructions, "for chat");
  // An older profile with no line composes to none.
  const legacy: ImageGenSettings = {
    ...settings,
    captioners: [{ ...withLine("a"), instructions: undefined }],
  };
  assertEquals(getActiveCaptioning(legacy)?.instructions, undefined);
});

Deno.test("page: the captioner editor shows the saved line", () => {
  const html = renderVisionCaptionerPage({
    id: "c1",
    name: "Screenshots",
    provider: "custom",
    instructions: OWN_LINE,
    settings: { custom: { baseUrl: "http://127.0.0.1:9/v1", model: "m" } },
  }, "c1");
  assertStringIncludes(html, 'id="cap-instructions"');
  assertStringIncludes(html, `<textarea id="cap-instructions"`);
  assertStringIncludes(html, OWN_LINE);
  assertStringIncludes(html, "Custom instructions");

  const fresh = renderVisionCaptionerPage(null, null);
  assertStringIncludes(fresh, 'id="cap-instructions"');
  assertEquals(fresh.includes(OWN_LINE), false);
});

Deno.test("save: the line is stored trimmed; an emptied box stores none", async () => {
  let settings: ImageGenSettings = {
    ...getDefaultImageGenSettings(),
    captioners: [{
      id: "c1",
      name: "Screenshots",
      provider: "custom",
      instructions: "the old line",
      settings: { custom: { baseUrl: "http://127.0.0.1:9/v1", model: "m" } },
    }],
    activeCaptionerId: "c1",
  };
  const ctx = {
    getImageGenSettings: () => settings,
    updateImageGenSettings: async (next: ImageGenSettings) => {
      settings = next;
    },
  } as unknown as RouteContext;

  const save = (instructions: string) =>
    handleSaveCaptioner(
      ctx,
      new Request("http://x/api/image-gen-settings/captioner", {
        method: "POST",
        body: JSON.stringify({
          captioner: {
            id: "c1",
            name: "Screenshots",
            provider: "custom",
            instructions,
            settings: {
              custom: { baseUrl: "http://127.0.0.1:9/v1", model: "m" },
            },
          },
        }),
      }),
    );

  assertEquals((await save("  read the signs  ")).status, 200);
  assertEquals(settings.captioners[0]!.instructions, "read the signs");
  assertEquals((await save("   ")).status, 200);
  assertEquals("instructions" in settings.captioners[0]!, false);
});
