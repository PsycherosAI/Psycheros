/**
 * Where a listening service is called.
 *
 * The Custom option used to append `/audio/transcriptions` to whatever
 * address was saved. That fits an OpenAI-shaped server and nothing else:
 * a service with its own path could not be reached at any address. The
 * saved address is now the full endpoint, called exactly as written;
 * profiles saved the old way hold a base URL and are converted when the
 * settings load. ElevenLabs, which speaks its own shape (`/v1/speech-to-text`,
 * `model_id`, its own key header), is an option of its own.
 */

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { listenWith, pcm16ToWav16k } from "../src/audio/mod.ts";
import {
  listeningCanCall,
  listeningConfigured,
  normalizeListening,
  sttOnly,
} from "../src/llm/voice-settings.ts";
import { renderListeningEditPage } from "../src/server/templates.ts";
import { transcribe } from "../src/voice/stt.ts";
import type { SttProfile } from "../src/llm/voice-settings.ts";

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  fields: FormData;
}

/** Answer every request to the stand-in hosts through `handler` and keep
 *  what was sent. */
function standIn(
  handler: (seen: Seen) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  const seen: Seen[] = [];
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    const raw = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : (input as Request).url;
    const url = new URL(raw);
    if (!/\.test$/.test(url.hostname) && url.hostname !== "api.elevenlabs.io") {
      return original(input as string, init);
    }
    const request = new Request(url, init);
    const record: Seen = {
      url: url.href,
      method: request.method,
      headers: request.headers,
      fields: null as unknown as FormData,
    };
    seen.push(record);
    return request.formData().then((fields) => {
      record.fields = fields;
      return handler(record);
    });
  }) as unknown as typeof fetch;
  return { seen, restore: () => globalThis.fetch = original };
}

function wavOf(ms: number): Uint8Array {
  const pcm = new Uint8Array(Math.round((16000 * 2 * ms) / 1000));
  return pcm16ToWav16k(pcm);
}

const listening = (profile: Partial<SttProfile>): SttProfile =>
  normalizeListening(profile);

const ok = (text: string) =>
  new Response(JSON.stringify({ text }), {
    headers: { "Content-Type": "application/json" },
  });

Deno.test("a Custom listening service is called at the address exactly as saved", async () => {
  const service = standIn(() => ok("as typed"));
  try {
    const profile = listening({
      id: "c",
      name: "Custom",
      provider: "custom",
      settings: {
        custom: {
          endpoint: "https://stt.test/odd/path/transcribe?v=2/",
          model: "m",
        },
      },
    });
    assertEquals(await listenWith(wavOf(300), profile), "as typed");
    assertEquals(service.seen.length, 1);
    // Nothing appended; the query kept; only the trailing slash dropped.
    assertEquals(
      service.seen[0].url,
      "https://stt.test/odd/path/transcribe?v=2",
    );
    assertEquals(service.seen[0].method, "POST");
    assertEquals(service.seen[0].fields.get("model"), "m");
    assert(service.seen[0].fields.get("file") instanceof File);
  } finally {
    service.restore();
  }
});

Deno.test("a profile saved with a base URL keeps reaching /audio/transcriptions", async () => {
  const service = standIn(() => ok("old shape"));
  try {
    const profile = listening({
      id: "c",
      name: "Custom",
      provider: "custom",
      settings: {
        custom: { baseUrl: "https://stt.test/v1/", model: "m" },
      } as never,
    });
    assertEquals(
      profile.settings.custom?.endpoint,
      "https://stt.test/v1/audio/transcriptions",
    );
    assertEquals(
      "baseUrl" in (profile.settings.custom ?? {}),
      false,
      "the old field does not survive the load",
    );
    assertEquals(await listenWith(wavOf(300), profile), "old shape");
    assertEquals(
      service.seen[0].url,
      "https://stt.test/v1/audio/transcriptions",
    );
    assertEquals(listeningConfigured(profile), true);
  } finally {
    service.restore();
  }
});

Deno.test("a full endpoint saved the old way is not doubled", () => {
  const profile = listening({
    id: "c",
    name: "Custom",
    provider: "custom",
    settings: {
      custom: {
        baseUrl: "https://stt.test/v1/audio/transcriptions",
        model: "m",
      },
    } as never,
  });
  assertEquals(
    profile.settings.custom?.endpoint,
    "https://stt.test/v1/audio/transcriptions",
  );
  // An address saved in the new shape is left alone.
  const fresh = listening({
    id: "c",
    name: "Custom",
    provider: "custom",
    settings: { custom: { endpoint: "https://stt.test/x", model: "m" } },
  });
  assertEquals(fresh.settings.custom?.endpoint, "https://stt.test/x");
  // Nothing behind it: not configured.
  assertEquals(
    listeningConfigured(listening({ id: "c", name: "C", provider: "custom" })),
    false,
  );
});

Deno.test("ElevenLabs: the request is ElevenLabs' own shape", async () => {
  const service = standIn(() => ok("hello there"));
  try {
    const profile = listening({
      id: "e",
      name: "ElevenLabs",
      provider: "elevenlabs",
      settings: { elevenlabs: { apiKey: "xi-key", model: "scribe_v2" } },
    });
    assertEquals(await listenWith(wavOf(300), profile), "hello there");
    const sent = service.seen[0];
    assertEquals(
      sent.url,
      "https://api.elevenlabs.io/v1/speech-to-text",
    );
    assertEquals(sent.method, "POST");
    assertEquals(sent.headers.get("xi-api-key"), "xi-key");
    assertEquals(sent.fields.get("model_id"), "scribe_v2");
    const file = sent.fields.get("file");
    assert(file instanceof File);
    assertEquals(file.name, "voice.wav");
    assertEquals(
      sent.fields.get("language_code"),
      null,
      "the language is detected unless one is set",
    );
    assertEquals(listeningConfigured(profile), true);

    // A set language is passed as language_code; "auto" leaves it out.
    const french = listening({
      id: "e",
      name: "ElevenLabs",
      provider: "elevenlabs",
      settings: {
        elevenlabs: { apiKey: "xi-key", model: "scribe_v2", language: "fr" },
      },
    });
    await listenWith(wavOf(300), french);
    assertEquals(service.seen[1].fields.get("language_code"), "fr");
    await listenWith(wavOf(300), french, "auto");
    assertEquals(service.seen[2].fields.get("language_code"), null);
  } finally {
    service.restore();
  }
});

Deno.test("ElevenLabs hears a live call too, and a failure says so", async () => {
  const service = standIn((sent) =>
    sent.fields.get("model_id") === "scribe_v2"
      ? ok("from the call")
      : new Response("denied", { status: 401 })
  );
  try {
    const profile = listening({
      id: "e",
      name: "ElevenLabs",
      provider: "elevenlabs",
      settings: { elevenlabs: { apiKey: "xi-key", model: "scribe_v2" } },
    });
    assert(listeningCanCall(profile), "it runs inside a call");
    const runtime = sttOnly(profile);
    const heard = await transcribe(
      new Uint8Array(16000),
      runtime,
    );
    assertEquals(heard.text, "from the call");
    assertEquals(
      service.seen[0].url,
      "https://api.elevenlabs.io/v1/speech-to-text",
    );

    const refused = listening({
      id: "e2",
      name: "ElevenLabs",
      provider: "elevenlabs",
      settings: { elevenlabs: { apiKey: "xi-key", model: "other" } },
    });
    const error = await assertRejects(() =>
      listenWith(wavOf(300), refused)
    ) as Error;
    assertStringIncludes(error.message, "STT HTTP 401");
  } finally {
    service.restore();
  }
});

Deno.test("the listening page offers ElevenLabs and asks Custom for the endpoint", () => {
  const fresh = renderListeningEditPage(null);
  assertStringIncludes(fresh, '<option value="elevenlabs"');
  assertStringIncludes(fresh, "ElevenLabs");
  assertStringIncludes(fresh, 'id="stt-fields-elevenlabs"');
  assertStringIncludes(fresh, 'id="stt-elevenlabs-api-key"');
  assertStringIncludes(fresh, "scribe_v2");

  const custom = renderListeningEditPage(
    listening({
      id: "c",
      name: "Custom",
      provider: "custom",
      settings: {
        custom: {
          endpoint: "https://stt.test/v1/audio/transcriptions",
          model: "m",
        },
      },
    }),
  );
  assertStringIncludes(custom, "Transcription endpoint");
  assertStringIncludes(
    custom,
    'id="stt-custom-endpoint"',
  );
  assertStringIncludes(
    custom,
    'value="https://stt.test/v1/audio/transcriptions"',
  );
  assertEquals(custom.includes("&lt;this&gt;/audio/transcriptions"), false);
});
