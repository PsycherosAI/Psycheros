/**
 * Audio — audio clips and uploaded audio (docs/design/audio-clips.md).
 *
 * Every service the audio module talks to — the four listening services,
 * a call-transcription endpoint, Google Gemini, the active model — is a
 * stand-in here behind a replaced `fetch`. Nothing calls a real service
 * and nothing needs a key.
 */

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { join } from "@std/path";
import {
  applyAudioSettingsPatch,
  type AudioDeps,
  audioDir,
  audioIdFromUrl,
  buildAudioMarker,
  clipListeners,
  DEFAULT_AUDIO_RETENTION_DAYS,
  DESCRIBE_AUDIO_PROMPT,
  describeWithProfile,
  findAudio,
  formatDuration,
  formatInworldVoiceProfile,
  formatSpeechmaticsResult,
  getDefaultAudioSettings,
  isWav,
  listenWith,
  loadAudioSettings,
  markerNeedsRetry,
  parseAudioMarker,
  pcm16ToWav16k,
  purgeAgedAudio,
  resolveAudioAttachment,
  resolveAudioSource,
  resolveAudioUrl,
  retryAudioUnderstanding,
  saveAudioSettings,
  silentWav,
  storeClip,
  storeUpload,
  testListeningProfile,
  understandWithAssemblyAI,
  understandWithGladia,
  understandWithInworld,
  understandWithService,
  understandWithSpeechmatics,
  wavDurationMs,
  wavSampleRate,
  wavToPcm16,
} from "../src/audio/mod.ts";
import { DBClient } from "../src/db/client.ts";
import { getEnabledToolNames } from "../src/tools/tools-settings.ts";
import type { LLMConnectionProfile } from "../src/llm/mod.ts";
import {
  applyVoiceSettingsPatch,
  callVoice,
  clipVoice,
  DEFAULT_CALL_SETTINGS,
  getDefaultVoiceSettings,
  loadVoiceSettings,
  maskVoiceSettings,
  normalizeListening,
  normalizeVoice,
  saveVoiceSettings,
  type ServiceListenProvider,
  type ServiceListenSettings,
  type SttProfile,
  ttsConfigured,
  upsertListening,
  type VoiceSettings,
} from "../src/llm/voice-settings.ts";
import {
  handleAudioStatus,
  handlePurgeAudio,
  handleRetryUnderstanding,
  handleSaveAudioSettings,
  handleServeAudio,
  handleUploadAudio,
} from "../src/server/audio-routes.ts";
import {
  audioDepsFrom,
  handleAudioSettingsFragment,
  handleChat,
  handleDeleteListening,
  handleSaveListening,
  handleToggleTool,
  type RouteContext,
} from "../src/server/routes.ts";
import { getDefaultImageGenSettings } from "../src/llm/image-gen-settings.ts";
import {
  createClientFromProfile,
  getDefaultBLESettings,
  getDefaultButtplugSettings,
  getDefaultDiscordSettings,
  getDefaultHomeSettings,
  getDefaultLovenseSettings,
  getDefaultWebSearchSettings,
} from "../src/llm/mod.ts";
import { ToolRegistry } from "../src/tools/mod.ts";
import { renderMessages } from "../src/server/templates.ts";
import type { EntityConfig } from "../src/entity/loop.ts";
import type { Message } from "../src/types.ts";
import { audioClipTool } from "../src/tools/audio-clip.ts";
import type { ToolContext } from "../src/tools/types.ts";
import { getVoiceSessionManager } from "../src/voice/session-manager.ts";

// =============================================================================
// Helpers
// =============================================================================

const HOSTS =
  /api\.inworld\.ai|asr\.api\.speechmatics\.com|api\.assemblyai\.com|api\.gladia\.io|\.test$|generativelanguage\.googleapis\.com/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** 16 kHz mono WAV of the given length, with a tone rather than zeros. */
function wavOf(ms: number): Uint8Array {
  const pcm = new Uint8Array(Math.round((16000 * 2 * ms) / 1000));
  for (let i = 0; i < pcm.length; i += 2) {
    const sample = Math.round(Math.sin(i / 40) * 8000);
    pcm[i] = sample & 0xff;
    pcm[i + 1] = (sample >> 8) & 0xff;
  }
  return pcm16ToWav16k(pcm);
}

async function tempRoot(prefix: string): Promise<string> {
  return await Deno.makeTempDir({ prefix });
}

interface Seen {
  method: string;
  path: string;
  headers: Headers;
  text: string;
}

/**
 * Answer every request to a stand-in host through `handler` and record
 * what was sent. Other hosts go to the real `fetch`.
 */
function standIn(
  handler: (
    request: Request,
    url: URL,
    text: string,
  ) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const raw = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : (input as Request).url;
    const url = new URL(raw);
    if (!HOSTS.test(url.hostname)) {
      return await original(input as string, init);
    }
    const request = new Request(url, init);
    const text = await request.clone().text();
    seen.push({
      method: request.method,
      path: url.pathname + url.search,
      headers: request.headers,
      text,
    });
    return await handler(request, url, text);
  }) as unknown as typeof fetch;
  return { seen, restore: () => globalThis.fetch = original };
}

function sse(...deltas: object[]): Response {
  const body = deltas.map((delta) =>
    `data: ${
      JSON.stringify({
        id: "c1",
        object: "chat.completion.chunk",
        model: "m",
        choices: [{ index: 0, delta, finish_reason: null }],
      })
    }\n\n`
  ).join("") + "data: [DONE]\n\n";
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

function deps(
  dataRoot: string,
  extra: Partial<AudioDeps> = {},
): AudioDeps {
  return {
    dataRoot,
    getActiveProfile: () => null,
    getVoiceSettings: () => getDefaultVoiceSettings(),
    ...extra,
  };
}

function model(
  extra: Partial<LLMConnectionProfile> = {},
): LLMConnectionProfile {
  return {
    id: "p1",
    name: "Main",
    provider: "custom",
    baseUrl: "https://provider.test/v1/chat/completions",
    apiKey: "test-key",
    model: "m",
    workerModel: "w",
    temperature: 1,
    topP: 0.95,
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
  };
}

/** Two listening services: a self-hosted call transcription with one
 * correction, and the browser's own recognition. Calls hear with the first. */
function sttVoiceSettings(baseUrl: string): VoiceSettings {
  return {
    ...getDefaultVoiceSettings(),
    listening: [
      normalizeListening({
        id: "vp1",
        name: "Calls",
        provider: "custom",
        settings: {
          custom: {
            endpoint: `${baseUrl}/audio/transcriptions`,
            model: "whisper-1",
          },
        },
        corrections: [{ misheard: "sike ros", correct: "Psycheros" }],
      }),
      normalizeListening({
        id: "vp-browser",
        name: "Browser mic",
        provider: "browser",
      }),
    ],
    calls: { ...DEFAULT_CALL_SETTINGS, listeningId: "vp1" },
  };
}

/** One of the services that return more than words: the settings they take. */
function serviceSettings(
  provider: ServiceListenProvider,
  extra: Partial<ServiceListenSettings> = {},
): ServiceListenSettings {
  return { apiKey: `key-${provider}`, language: "en", ...extra };
}

/** The same, as a saved listening profile. */
function serviceProfile(
  provider: ServiceListenProvider,
  extra: Partial<ServiceListenSettings> = {},
): SttProfile {
  return normalizeListening({
    id: `l-${provider}`,
    name: provider,
    description: "",
    provider,
    settings: {
      [provider]: serviceSettings(provider, extra),
    } as SttProfile["settings"],
    corrections: [],
  });
}

function routeCtx(
  dataRoot: string,
  db: DBClient,
  extra: Record<string, unknown> = {},
): RouteContext {
  return {
    dataRoot,
    projectRoot: dataRoot,
    db,
    getActiveLLMProfile: () => null,
    getVoiceSettings: () => getDefaultVoiceSettings(),
    getImageGenSettings: () => getDefaultImageGenSettings(),
    getToolSettings: () => ({ toolOverrides: {} }),
    updateToolSettings: () => Promise.resolve(),
    ...extra,
  } as unknown as RouteContext;
}

// =============================================================================
// The marker
// =============================================================================

Deno.test("marker: the answer stays inside the brackets, whole", () => {
  const marker = buildAudioMarker({
    url: "/audio/clips/a.wav",
    kind: "audio clip",
    durationMs: 41_000,
    answer: "Hello [there].\nA dog is barking | close.",
    message: "typed beside it",
  });
  assertEquals(
    marker,
    "[USER_AUDIO: /audio/clips/a.wav | audio clip, 0:41 | Hello (there). A dog is barking / close.] typed beside it",
  );
  const parsed = parseAudioMarker(marker)!;
  assertEquals(parsed.url, "/audio/clips/a.wav");
  assertEquals(parsed.label, "audio clip, 0:41");
  assertEquals(parsed.answer, "Hello (there). A dog is barking / close.");
  assertEquals(parsed.text, "typed beside it");
  assertEquals(markerNeedsRetry(marker), false);
});

Deno.test("marker: uploads carry their name; audio alone needs no typed text", () => {
  const marker = buildAudioMarker({
    url: "/audio/uploads/b.mp3",
    kind: "audio file",
    durationMs: 192_000,
    name: "my|song.mp3",
    answer: "A slow, warm ballad.",
  });
  assertEquals(
    marker,
    "[USER_AUDIO: /audio/uploads/b.mp3 | audio file, my/song.mp3, 3:12 | A slow, warm ballad.]",
  );
  const parsed = parseAudioMarker(marker)!;
  assertEquals(parsed.text, "");
});

Deno.test("marker: a failed call says so and asks to be retried", () => {
  const marker = buildAudioMarker({
    url: "/audio/clips/c.wav",
    kind: "audio clip",
    durationMs: 20_000,
    failure: "The service did not answer (503).",
  });
  assertStringIncludes(
    marker,
    "[USER_AUDIO: /audio/clips/c.wav | audio clip, 0:20]",
  );
  assertStringIncludes(
    marker,
    "(not understood yet: The service did not answer (503).)",
  );
  const parsed = parseAudioMarker(marker)!;
  assertEquals(parsed.answer, undefined);
  assertEquals(parsed.failure, "The service did not answer (503).");
  assertEquals(parsed.text, "");
  assertEquals(markerNeedsRetry(marker), true);
});

Deno.test("marker: a long answer is capped, and formatDuration stays readable", () => {
  const long = "x".repeat(5000);
  const marker = buildAudioMarker({
    url: "/audio/clips/d.wav",
    kind: "audio clip",
    durationMs: 3_725_000,
    answer: long,
  });
  assertEquals(parseAudioMarker(marker)!.answer?.length, 4000);
  assertEquals(formatDuration(3_725_000), "1:02:05");
  assertEquals(formatDuration(5000), "0:05");
});

// =============================================================================
// Storage, retention
// =============================================================================

Deno.test("storage: a clip and an upload land where expected, each with its sidecar", async () => {
  const root = await tempRoot("psycheros-audio-store-");
  try {
    const wav = wavOf(1500);
    const clip = await storeClip(root, wav);
    assertEquals(clip.url, `/audio/clips/${clip.filename}`);
    assertEquals(clip.durationMs, 1500);
    assertEquals(clip.kind, "clip");
    assertEquals(isWav(await Deno.readFile(clip.path)), true);

    const upload = await storeUpload(
      root,
      new TextEncoder().encode("ID3 not really"),
      "Song.MP3",
      wavOf(900),
    );
    assertEquals(upload.filename.endsWith(".mp3"), true);
    assertEquals(upload.name, "Song.MP3");
    assertEquals(upload.durationMs, 900);

    const foundClip = await findAudio(root, "clips", clip.id);
    assertEquals(foundClip?.wavPath, clip.path);
    const foundUpload = await findAudio(root, "uploads", upload.id);
    assertEquals(foundUpload?.url, upload.url);
    assertEquals(
      foundUpload?.wavPath,
      join(audioDir(root, "uploads"), `${upload.id}.u.wav`),
    );
    assertEquals(
      wavToPcm16(await Deno.readFile(foundUpload!.wavPath)).length,
      16000 * 2 * 0.9,
    );

    assertEquals(await findAudio(root, "clips", crypto.randomUUID()), null);
    assertEquals(await findAudio(root, "clips", "../../etc/passwd"), null);
    assertEquals(audioIdFromUrl(upload.url), upload.id);
    assertEquals(audioIdFromUrl("/audio/uploads/nope"), null);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("storage: a URL never leaves the audio folder", async () => {
  const root = await tempRoot("psycheros-audio-url-");
  try {
    assertEquals(
      resolveAudioUrl(root, "/audio/clips/a.wav"),
      join(audioDir(root, "clips"), "a.wav"),
    );
    assertEquals(
      resolveAudioUrl(root, "/audio/entity/e.wav"),
      join(audioDir(root, "entity"), "e.wav"),
    );
    assertEquals(
      resolveAudioUrl(root, "/audio/clips/../../psycheros.db"),
      null,
    );
    assertEquals(resolveAudioUrl(root, "/audio/clips/.hidden"), null);
    assertEquals(resolveAudioUrl(root, "/audio/other/a.wav"), null);
    assertEquals(resolveAudioUrl(root, "/chat-attachments/a.png"), null);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("retention: age removes the person's old audio only; never touches the entity's", async () => {
  const root = await tempRoot("psycheros-audio-retention-");
  try {
    const old = await storeClip(root, wavOf(500));
    const oldUpload = await storeUpload(
      root,
      new Uint8Array([1]),
      "old.mp3",
      wavOf(500),
    );
    const fresh = await storeClip(root, wavOf(500));
    const entity = await storeClip(root, wavOf(500));
    await Deno.mkdir(audioDir(root, "entity"), { recursive: true });
    await Deno.rename(
      entity.path,
      join(audioDir(root, "entity"), entity.filename),
    );
    await Deno.remove(entity.path.replace(".wav", ".json"));
    const past = new Date(Date.now() - 10 * 86_400_000);
    for (
      const path of [
        old.path,
        `${old.path}`.replace(".wav", ".json"),
        oldUpload.path,
      ]
    ) {
      await Deno.utime(path, past, past);
    }

    assertEquals(await purgeAgedAudio(root, 0), 0, "0 means never");
    assertEquals(await purgeAgedAudio(root, 7), 3);
    assertEquals(
      await Deno.stat(fresh.path).then(() => true),
      true,
      "the fresh clip stays",
    );
    assertEquals(
      await Deno.stat(join(audioDir(root, "entity"), entity.filename)).then(
        () => true,
      ),
      true,
      "the entity's clip never ages out",
    );
    assertEquals(await findAudio(root, "clips", old.id), null);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

// =============================================================================
// Hookups — each against a stand-in of its own documented shape
// =============================================================================

Deno.test("Inworld: raw PCM with the voice profile switched on; the answer carries the labels", async () => {
  const wav = wavOf(600);
  const ep = standIn(async (_request, url) => {
    if (url.pathname !== "/stt/v1/transcribe") return json({}, 404);
    return json({
      transcription: {
        transcript: "Hello there.",
        voiceProfile: {
          emotion: [{ label: "tender", confidence: 0.97 }, {
            label: "sad",
            confidence: 0.03,
          }],
          vocal_style: [{ label: "whispering", confidence: 0.97 }],
          age: [{ label: "young", confidence: 0.78 }],
          gender: [{ label: "female", confidence: 0.91 }],
          accent: [{ label: "en-US", confidence: 0.48 }],
        },
      },
    });
  });
  try {
    const answer = await understandWithInworld(wav, serviceSettings("inworld"));
    assertEquals(
      answer,
      "Hello there. [voice: emotion tender (0.97); vocal style whispering (0.97); age young (0.78); gender female (0.91); accent en-US (0.48)]",
    );
    assertEquals(ep.seen[0].headers.get("authorization"), "Basic key-inworld");
    const body = JSON.parse(ep.seen[0].text);
    assertEquals(body.transcribeConfig.modelId, "inworld/inworld-stt-1");
    assertEquals(body.transcribeConfig.audioEncoding, "LINEAR16");
    assertEquals(body.transcribeConfig.sampleRateHertz, 16000);
    assertEquals(
      body.transcribeConfig.voiceProfileConfig.enableVoiceProfile,
      true,
    );
    assertEquals(body.transcribeConfig.language, "en");
    // Raw samples, not the WAV: the 44-byte header is gone.
    const sent = Uint8Array.from(
      atob(body.audioData.content),
      (c) => c.charCodeAt(0),
    );
    assertEquals(sent.length, wav.byteLength - 44);
  } finally {
    ep.restore();
  }
  assertEquals(formatInworldVoiceProfile(undefined), "");
});

Deno.test("Speechmatics: a batch job with audio events on, polled, then read", async () => {
  const wav = wavOf(700);
  let polls = 0;
  let config: Record<string, unknown> = {};
  let fileBytes = 0;
  const ep = standIn(async (request, url) => {
    if (request.method === "POST" && url.pathname === "/v2/jobs") {
      const form = await request.formData();
      config = JSON.parse(String(form.get("config")));
      fileBytes =
        (await (form.get("data_file") as File).arrayBuffer()).byteLength;
      return json({ id: "job1" });
    }
    if (url.pathname === "/v2/jobs/job1") {
      polls++;
      return polls === 1
        ? json({ job_status: "running" })
        : json({ job_status: "done" });
    }
    if (url.pathname === "/v2/jobs/job1/transcript") {
      assertEquals(url.searchParams.get("format"), "json-v2");
      return json({
        results: [
          {
            type: "word",
            alternatives: [{ content: "Hello", confidence: 0.99 }],
          },
          { type: "punctuation", alternatives: [{ content: "," }] },
          {
            type: "word",
            alternatives: [{ content: "there", confidence: 0.98 }],
          },
          {
            type: "audio_events",
            audio_events: [
              {
                type: "laughter",
                start_time: 19.2,
                end_time: 21.76,
                confidence: 0.75,
              },
              { type: "bg_music", start_time: 0, end_time: 18 },
            ],
            start_time: 0,
            end_time: 22,
          },
        ],
      });
    }
    return json({}, 404);
  });
  try {
    const answer = await understandWithSpeechmatics(
      wav,
      serviceSettings("speechmatics"),
    );
    assertEquals(
      answer,
      "Hello, there [audio events: laughter (19.2s–21.8s), bg music (0.0s–18.0s)]",
    );
    assertEquals(polls, 2);
    assertEquals(
      ep.seen[0].headers.get("authorization"),
      "Bearer key-speechmatics",
    );
    assertEquals(fileBytes, wav.byteLength);
    assertEquals(
      (config.transcription_config as { language: string }).language,
      "en",
    );
    assertEquals("audio_events_config" in config, true);
  } finally {
    ep.restore();
  }
});

Deno.test("AssemblyAI: upload, submit with the language, poll until completed", async () => {
  const wav = wavOf(800);
  const ep = standIn(async (request, url, text) => {
    if (url.pathname === "/v2/upload") {
      assertEquals(request.headers.get("authorization"), "key-assemblyai");
      assertEquals((await request.arrayBuffer()).byteLength, wav.byteLength);
      return json({ upload_url: "https://cdn.test/a.wav" });
    }
    if (url.pathname === "/v2/transcript" && request.method === "POST") {
      assertEquals(JSON.parse(text), {
        audio_url: "https://cdn.test/a.wav",
        language_code: "en",
      });
      return json({ id: "t1", status: "queued" });
    }
    if (url.pathname === "/v2/transcript/t1") {
      return json({ status: "completed", text: "Hello there. (laughing)" });
    }
    return json({}, 404);
  });
  try {
    assertEquals(
      await understandWithAssemblyAI(wav, serviceSettings("assemblyai")),
      "Hello there. (laughing)",
    );
    assertEquals(ep.seen.length, 3);
  } finally {
    ep.restore();
  }
});

Deno.test("Gladia: upload the file, start the job, read the full transcript", async () => {
  const wav = wavOf(800);
  const ep = standIn(async (request, url) => {
    if (url.pathname === "/v2/upload") {
      const form = await request.formData();
      assertEquals((form.get("file") as File).size, wav.byteLength);
      assertEquals(request.headers.get("x-gladia-key"), "key-gladia");
      return json({ audio_url: "https://audio.test/x" });
    }
    if (url.pathname === "/v2/pre-recorded" && request.method === "POST") {
      return json({
        id: "g1",
        result_url: "https://api.gladia.io/v2/transcription/g1",
      });
    }
    if (url.pathname === "/v2/transcription/g1") {
      return json({
        status: "done",
        result: { transcription: { full_transcript: "Hello there." } },
      });
    }
    return json({}, 404);
  });
  try {
    assertEquals(
      await understandWithGladia(wav, serviceSettings("gladia")),
      "Hello there.",
    );
  } finally {
    ep.restore();
  }
});

Deno.test("listening services: a refused request and a masked key both surface as errors; the Test button reports either way", async () => {
  const refused = standIn(() => json({ error: "bad key" }, 401));
  try {
    const answer = await understandWithAssemblyAI(
      wavOf(400),
      serviceSettings("assemblyai"),
    );
    assertEquals(answer, "unreachable");
  } catch (error) {
    assertStringIncludes(String(error), "AssemblyAI error (401");
    assertStringIncludes(String(error), "bad key");
  } finally {
    refused.restore();
  }
  await assertRejects(
    () =>
      understandWithService(wavOf(400), "gladia", {
        apiKey: "••••abcd",
      }),
    Error,
    "No API key saved",
  );

  const empty = standIn(() => json({ transcription: { transcript: "" } }));
  try {
    assertEquals(
      await testListeningProfile(serviceProfile("inworld")),
      { success: true, detail: "Connected — the test tone has no words" },
    );
  } finally {
    empty.restore();
  }
  assertEquals(silentWav(500).byteLength, 44 + 16000);
});

Deno.test("the Speechmatics reader joins words, punctuation and events", () => {
  assertEquals(
    formatSpeechmaticsResult([
      { type: "word", alternatives: [{ content: "Hi" }] },
      { type: "punctuation", alternatives: [{ content: "!" }] },
      {
        type: "audio_events",
        audio_events: [{ type: "applause", start_time: 1, end_time: 2 }],
      },
    ]),
    "Hi! [audio events: applause (1.0s–2.0s)]",
  );
  assertEquals(formatSpeechmaticsResult(undefined), "");
});

// =============================================================================
// Which source answers
// =============================================================================

Deno.test("source: the active model's own toggle wins; otherwise the Clips pick decides", () => {
  const root = "/nowhere";
  const audioModel = deps(root, {
    getActiveProfile: () => model({ acceptsAudio: true }),
  });
  assertEquals(
    resolveAudioSource(getDefaultAudioSettings(), audioModel).kind,
    "main-model",
  );

  const plain = deps(root);
  assertEquals(
    resolveAudioSource(getDefaultAudioSettings(), plain).kind,
    "none",
    "nothing picked",
  );

  const voice = deps(root, {
    getVoiceSettings: () => sttVoiceSettings("https://stt.test"),
  });
  // Only what can be handed a recording is offered to the Clips tab.
  assertEquals(
    clipListeners(sttVoiceSettings("https://stt.test")).map((p) => p.id),
    ["vp1"],
  );
  assertEquals(
    resolveAudioSource(
      {
        ...getDefaultAudioSettings(),
        listener: { kind: "listening", id: "vp-browser" },
      },
      voice,
    ).kind,
    "none",
    "the browser's own recognition cannot be handed a recording",
  );
  assertEquals(
    resolveAudioSource(
      {
        ...getDefaultAudioSettings(),
        listener: { kind: "listening", id: "gone" },
      },
      voice,
    ).kind,
    "none",
    "a pick that no longer exists",
  );
  const viaStt = resolveAudioSource(
    {
      ...getDefaultAudioSettings(),
      listener: { kind: "listening", id: "vp1" },
    },
    voice,
  );
  assertEquals(viaStt.kind, "listening");
  assertEquals(viaStt.kind === "listening" && viaStt.profile.id, "vp1");
});

Deno.test("source: a call-capable listening service gives the words, with the misheard-word corrections", async () => {
  const ep = standIn(async (request, url) => {
    if (url.pathname === "/audio/transcriptions") {
      const form = await request.formData();
      assertEquals(form.get("model"), "whisper-1");
      assertEquals((form.get("file") as File).size, 16000 * 2 * 0.5 + 44);
      return json({ text: "hello from sike ros" });
    }
    return json({}, 404);
  });
  try {
    const voice = sttVoiceSettings("https://stt.test");
    assertEquals(
      await listenWith(wavOf(500), voice.listening[0]),
      "hello from Psycheros",
    );
  } finally {
    ep.restore();
  }
});

Deno.test("source: Google Gemini listening and the active model both get the WAV as it is", async () => {
  const wav = wavOf(300);
  const gemini = standIn(async (request, _url, text) => {
    const body = JSON.parse(text);
    assertEquals(body.contents[0].parts[0].inline_data.mime_type, "audio/wav");
    assertEquals(
      body.contents[0].parts[0].inline_data.data.length,
      Math.ceil(wav.byteLength / 3) * 4,
    );
    assertEquals(body.contents[0].parts[1].text, DESCRIBE_AUDIO_PROMPT);
    assertEquals(request.headers.get("x-goog-api-key"), "g-key");
    return json({
      candidates: [{ content: { parts: [{ text: "Soft piano." }] } }],
    });
  });
  try {
    assertEquals(
      await listenWith(
        wav,
        normalizeListening({
          id: "l-gemini",
          name: "Gemini",
          provider: "gemini",
          settings: { gemini: { apiKey: "g-key", model: "gemini-2.5-flash" } },
        }),
      ),
      "Soft piano.",
    );
  } finally {
    gemini.restore();
  }

  const main = standIn(async (_request, url, text) => {
    if (url.pathname === "/v1/chat/completions") {
      const body = JSON.parse(text);
      assertEquals(body.messages[0].content[0].type, "input_audio");
      assertEquals(
        body.messages[0].content[0].input_audio.data.length,
        Math.ceil(wav.byteLength / 3) * 4,
      );
      assertEquals(body.messages[0].content[1].text, DESCRIBE_AUDIO_PROMPT);
      return sse({ role: "assistant", content: "Someone is " }, {
        content: "crying softly.",
      });
    }
    return json({}, 404);
  });
  try {
    assertEquals(
      await describeWithProfile(wav, model({ acceptsAudio: true })),
      "Someone is crying softly.",
    );
  } finally {
    main.restore();
  }
});

Deno.test("chat: an audio attachment is understood once and sent as its marker", async () => {
  const root = await tempRoot("psycheros-audio-chat-");
  const ep = standIn(async (_request, url) =>
    url.pathname === "/audio/transcriptions"
      ? json({ text: "that is my dog" })
      : json({}, 404)
  );
  try {
    const clip = await storeClip(root, wavOf(2000));
    const settings = getDefaultAudioSettings();
    settings.listener = { kind: "listening", id: "vp1" };
    await saveAudioSettings(root, settings);
    const d = deps(root, {
      getVoiceSettings: () => sttVoiceSettings("https://stt.test"),
    });

    // The browser's placeholder for "nothing typed" never reaches the entity.
    const message = await resolveAudioAttachment(
      d,
      clip.id,
      "(audio attached)",
    );
    assertEquals(
      message,
      "[USER_AUDIO: " + clip.url + " | audio clip, 0:02 | that is my dog]",
    );
    const typed = await resolveAudioAttachment(d, clip.id, "listen to this");
    assertEquals(typed.endsWith("| that is my dog] listen to this"), true);

    assertEquals(
      await resolveAudioAttachment(d, crypto.randomUUID(), ""),
      "(the audio attachment could not be found)",
    );
  } finally {
    ep.restore();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("chat: when the source fails the clip still goes, marked unheard; a retry completes it", async () => {
  const root = await tempRoot("psycheros-audio-retry-");
  const down = standIn(() => json({ error: "down" }, 500));
  let clipUrl = "";
  try {
    const clip = await storeClip(root, wavOf(1000));
    clipUrl = clip.url;
    const settings = getDefaultAudioSettings();
    settings.listener = { kind: "listening", id: "vp1" };
    await saveAudioSettings(root, settings);
    const d = deps(root, {
      getVoiceSettings: () => sttVoiceSettings("https://stt.test"),
    });

    const message = await resolveAudioAttachment(d, clip.id, "");
    assertStringIncludes(message, "(not understood yet: ");
    assertStringIncludes(message, "500");
    assertEquals(markerNeedsRetry(message), true);
    assertEquals(down.seen.length, 1);
  } finally {
    down.restore();
  }
  const up = standIn(async (_request, url) =>
    url.pathname === "/audio/transcriptions"
      ? json({ text: "all good now" })
      : json({}, 404)
  );
  try {
    const d = deps(root, {
      getVoiceSettings: () => sttVoiceSettings("https://stt.test"),
    });
    const result = await retryAudioUnderstanding(d, clipUrl, "");
    assert("content" in result);
    assertEquals(
      result.content,
      `[USER_AUDIO: ${clipUrl} | audio clip, 0:01 | all good now]`,
    );
    const missing = await retryAudioUnderstanding(
      d,
      "/audio/clips/00000000-0000-0000-0000-000000000000.wav",
      "",
    );
    assert("error" in missing);
    assertEquals(missing.status, 404);
  } finally {
    up.restore();
    await Deno.remove(root, { recursive: true });
  }
});

// =============================================================================
// Routes
// =============================================================================

function multipart(fields: Record<string, string | Uint8Array>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    form.append(
      key,
      typeof value === "string"
        ? value
        : new Blob([value as Uint8Array<ArrayBuffer>]),
    );
  }
  return form;
}

Deno.test("route: a clip is stored as sent and a non-WAV or a too-short one is refused", async () => {
  const root = await tempRoot("psycheros-audio-route-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const ctx = routeCtx(root, db);
  try {
    const ok = await handleUploadAudio(
      ctx,
      new Request("http://localhost/api/audio/clips", {
        method: "POST",
        body: multipart({ kind: "clip", wav: wavOf(1300) }),
      }),
    );
    assertEquals(ok.status, 200);
    const stored = await ok.json();
    assertEquals(stored.attachmentKind, "audio");
    assertEquals(stored.audioKind, "clip");
    assertEquals(stored.durationMs, 1300);
    assertEquals(stored.duration, "0:01");

    const upload = await handleUploadAudio(
      ctx,
      new Request("http://localhost/api/audio/clips", {
        method: "POST",
        body: multipart({
          kind: "upload",
          wav: wavOf(2000),
          file: new TextEncoder().encode("fake mp3"),
          name: "memo.m4a",
        }),
      }),
    );
    assertEquals(upload.status, 200);
    assertEquals((await upload.json()).name, "memo.m4a");

    const notWav = await handleUploadAudio(
      ctx,
      new Request("http://localhost/api/audio/clips", {
        method: "POST",
        body: multipart({
          kind: "clip",
          wav: new TextEncoder().encode("not audio at all"),
        }),
      }),
    );
    assertEquals(notWav.status, 400);

    const tooShort = await handleUploadAudio(
      ctx,
      new Request("http://localhost/api/audio/clips", {
        method: "POST",
        body: multipart({ kind: "clip", wav: wavOf(100) }),
      }),
    );
    assertEquals(tooShort.status, 400);
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: audio is served with byte ranges, and the sidecars are not served", async () => {
  const root = await tempRoot("psycheros-audio-serve-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const ctx = routeCtx(root, db);
  try {
    const clip = await storeClip(root, wavOf(500));
    const path = clip.url;

    const whole = await handleServeAudio(
      ctx,
      new Request("http://localhost" + path),
      path,
    );
    assertEquals(whole.status, 200);
    assertEquals(whole.headers.get("content-type"), "audio/wav");
    assertEquals(whole.headers.get("accept-ranges"), "bytes");
    assertEquals((await whole.arrayBuffer()).byteLength, 16044);

    const part = await handleServeAudio(
      ctx,
      new Request("http://localhost" + path, {
        headers: { range: "bytes=0-9" },
      }),
      path,
    );
    assertEquals(part.status, 206);
    assertEquals(part.headers.get("content-range"), "bytes 0-9/16044");
    assertEquals((await part.arrayBuffer()).byteLength, 10);

    const tail = await handleServeAudio(
      ctx,
      new Request("http://localhost" + path, {
        headers: { range: "bytes=-100" },
      }),
      path,
    );
    assertEquals(tail.status, 206);
    assertEquals(tail.headers.get("content-range"), "bytes 15944-16043/16044");

    const beyond = await handleServeAudio(
      ctx,
      new Request("http://localhost" + path, {
        headers: { range: "bytes=99999999-" },
      }),
      path,
    );
    assertEquals(beyond.status, 416);

    assertEquals(
      (await handleServeAudio(
        ctx,
        new Request("http://localhost" + path),
        `/audio/clips/${clip.id}.json`,
      )).status,
      404,
    );
    assertEquals(
      (await handleServeAudio(
        ctx,
        new Request("http://localhost" + path),
        "/audio/clips/none.wav",
      )).status,
      404,
    );
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: the clip pick saves as an overlay; a listening service keeps its masked key", async () => {
  const root = await tempRoot("psycheros-audio-route-settings-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const post = (path: string, body: unknown) =>
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  let stored: VoiceSettings = upsertListening(
    upsertListening(
      getDefaultVoiceSettings(),
      normalizeListening({
        id: "l-inworld",
        name: "Room",
        description: "",
        provider: "inworld",
        settings: { inworld: { apiKey: "sk-inworld-secret-1234" } },
      }),
    ),
    normalizeListening({
      id: "l-browser",
      name: "Browser",
      description: "",
      provider: "browser",
    }),
  );
  const ctx = routeCtx(root, db, {
    getVoiceSettings: () => stored,
    updateVoiceSettings: (next: VoiceSettings) =>
      saveVoiceSettings(root, next).then((saved) => {
        stored = saved;
      }),
  });
  try {
    assertEquals((await loadAudioSettings(root)).listener, { kind: "none" });

    const picked = await handleSaveAudioSettings(
      ctx,
      post("/api/audio/settings", { listener: "l-inworld" }),
    );
    assertEquals(await picked.json(), {
      success: true,
      enabled: false,
      listener: { kind: "listening", id: "l-inworld" },
      retentionDays: DEFAULT_AUDIO_RETENTION_DAYS,
    });
    // Retention alone leaves the pick alone.
    await handleSaveAudioSettings(
      ctx,
      post("/api/audio/settings", { retentionDays: 14 }),
    );
    const saved = await loadAudioSettings(root);
    assertEquals(saved.retentionDays, 14);
    assertEquals(saved.listener, { kind: "listening", id: "l-inworld" });
    // The audio-clips switch is its own field: turned on, it stays on
    // through a later save that does not name it.
    assertEquals(saved.enabled, false);
    const switched = await handleSaveAudioSettings(
      ctx,
      post("/api/audio/settings", { enabled: true }),
    );
    assertEquals((await switched.json()).enabled, true);
    await handleSaveAudioSettings(
      ctx,
      post("/api/audio/settings", { retentionDays: 30 }),
    );
    assertEquals((await loadAudioSettings(root)).enabled, true);
    // The browser's own recognition cannot be handed a clip.
    const refused = await handleSaveAudioSettings(
      ctx,
      post("/api/audio/settings", { listener: "l-browser" }),
    );
    assertEquals(refused.status, 400);
    const missing = await handleSaveAudioSettings(
      ctx,
      post("/api/audio/settings", { listener: "nonsense" }),
    );
    assertEquals(missing.status, 400);
    await handleSaveAudioSettings(
      ctx,
      post("/api/audio/settings", { listener: "none" }),
    );
    assertEquals((await loadAudioSettings(root)).listener, { kind: "none" });

    // A saved service keeps its real key when the form sends the mask back.
    const masked = maskVoiceSettings(stored).listening.find((p) =>
      p.id === "l-inworld"
    )!;
    const renamed = await handleSaveListening(
      ctx,
      post("/api/voice/listening", {
        listening: { ...masked, name: "Renamed" },
      }),
    );
    assertEquals(await renamed.json(), { success: true, id: "l-inworld" });
    const kept = (await loadVoiceSettings(root)).listening.find((p) =>
      p.id === "l-inworld"
    )!;
    assertEquals(kept.name, "Renamed");
    assertEquals(kept.settings.inworld?.apiKey, "sk-inworld-secret-1234");
    // A new service cannot arrive with a masked key: there is no saved one
    // to take.
    const noKey = await handleSaveListening(
      ctx,
      post("/api/voice/listening", {
        listening: {
          id: "l-new",
          name: "New",
          provider: "gladia",
          settings: { gladia: { apiKey: "••••••••" } },
        },
      }),
    );
    assertEquals(noKey.status, 400);
    assertStringIncludes(await noKey.text(), "Enter the API key");

    // Delete; a pick left pointing at nothing resolves to none.
    await handleSaveAudioSettings(
      ctx,
      post("/api/audio/settings", { listener: "l-inworld" }),
    );
    await handleDeleteListening(
      ctx,
      post("/api/voice/listening/delete", { id: "l-inworld" }),
    );
    assertEquals((await loadVoiceSettings(root)).listening.map((p) => p.id), [
      "l-browser",
    ]);
    assertEquals(
      resolveAudioSource(await loadAudioSettings(root), audioDepsFrom(ctx))
        .kind,
      "none",
    );
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: the microphone needs the audio-clips switch AND something that hears", async () => {
  const root = await tempRoot("psycheros-audio-status-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const takesAudio = {
    id: "m",
    name: "Ears",
    provider: "custom",
    baseUrl: "https://llm.test",
    apiKey: "k",
    model: "m",
    acceptsAudio: true,
  } as unknown as LLMConnectionProfile;
  const hear = (active: LLMConnectionProfile | null = null) =>
    routeCtx(root, db, {
      getVoiceSettings: () => sttVoiceSettings("https://stt.test"),
      getActiveLLMProfile: () => active,
    });
  const microphone = async (ctx: RouteContext) => {
    const body = await (await handleAudioStatus(ctx)).json();
    assertEquals(Object.keys(body), ["micAvailable"]);
    return (body as { micAvailable: boolean }).micAvailable;
  };
  try {
    const pick = {
      kind: "listening",
      id: "vp1",
    } as const;
    await saveAudioSettings(root, {
      ...getDefaultAudioSettings(),
      listener: pick,
    });
    assertEquals(
      await microphone(hear()),
      false,
      "a listening service alone never turns Send into a microphone",
    );
    await saveAudioSettings(root, {
      enabled: true,
      listener: pick,
      retentionDays: 7,
    });
    assertEquals(await microphone(hear()), true);
    await saveAudioSettings(root, {
      enabled: true,
      listener: { kind: "none" },
      retentionDays: 7,
    });
    assertEquals(
      await microphone(hear()),
      false,
      "on, with nothing that would hear a clip",
    );
    assertEquals(
      await microphone(hear(takesAudio)),
      true,
      "a model that takes audio hears clips whatever the pick says",
    );
    await saveAudioSettings(root, {
      enabled: false,
      listener: pick,
      retentionDays: 7,
    });
    assertEquals(
      await microphone(hear(takesAudio)),
      false,
      "switched off, even with a listener and a model that hears",
    );
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: purge removes the person's audio and leaves the entity's", async () => {
  const root = await tempRoot("psycheros-audio-purge-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  try {
    await storeClip(root, wavOf(300));
    await storeUpload(root, new Uint8Array([1]), "a.mp3", wavOf(300));
    await Deno.mkdir(audioDir(root, "entity"), { recursive: true });
    await Deno.writeFile(
      join(audioDir(root, "entity"), "keep.wav"),
      wavOf(300),
    );
    const purged = await (await handlePurgeAudio(routeCtx(root, db))).json();
    // clip (wav + json) + upload (original, rendition, json)
    assertEquals(purged.purged, 5);
    assertEquals([...Deno.readDirSync(audioDir(root, "entity"))].length, 1);
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: retry-understanding rewrites the stored message and returns its HTML", async () => {
  const root = await tempRoot("psycheros-audio-route-retry-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const clip = await storeClip(root, wavOf(700));
  const settings = getDefaultAudioSettings();
  settings.listener = { kind: "listening", id: "vp1" };
  await saveAudioSettings(root, settings);
  const ctx = routeCtx(root, db, {
    getVoiceSettings: () => sttVoiceSettings("https://stt.test"),
  });
  const conversation = db.createConversation("audio");
  const unheard = buildAudioMarker({
    url: clip.url,
    kind: "audio clip",
    durationMs: 700,
    failure: "down",
  });
  const message = db.addMessage(conversation.id, {
    role: "user",
    content: unheard,
  });
  const ep = standIn(async (_request, url) =>
    url.pathname === "/audio/transcriptions"
      ? json({ text: "now I hear it" })
      : json({}, 404)
  );
  try {
    const response = await handleRetryUnderstanding(
      ctx,
      message.id,
      new Request("http://localhost/api/messages/x/retry-understanding", {
        method: "POST",
        body: JSON.stringify({ conversationId: conversation.id }),
      }),
    );
    assertEquals(response.status, 200);
    const body = await response.json();
    assertEquals(
      body.content,
      `[USER_AUDIO: ${clip.url} | audio clip, 0:01 | now I hear it]`,
    );
    assertStringIncludes(body.html, "audio-clip");
    // What was heard is in the open — no disclosure to open first.
    assertEquals(body.html.includes("<details"), false);
    assertStringIncludes(
      body.html,
      `<div class="audio-clip-answer-label">What was heard</div><div class="audio-clip-answer-text">now I hear it</div>`,
    );
    assertEquals(db.getMessageById(message.id)?.content, body.content);
    assertEquals(
      db.getMessageById(message.id)?.editedAt,
      undefined,
      "not an edit",
    );

    const again = await handleRetryUnderstanding(
      ctx,
      message.id,
      new Request("http://localhost/api/messages/x/retry-understanding", {
        method: "POST",
        body: "{}",
      }),
    );
    assertEquals(again.status, 400, "nothing left to understand");
  } finally {
    ep.restore();
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

// =============================================================================
// Settings files
// =============================================================================

Deno.test("settings: a missing or broken file loads the defaults; keys survive the masked round-trip", async () => {
  const root = await tempRoot("psycheros-audio-settings-file-");
  try {
    assertEquals(await loadAudioSettings(root), getDefaultAudioSettings());
    await Deno.mkdir(join(root, ".psycheros"), { recursive: true });
    await Deno.writeTextFile(
      join(root, ".psycheros", "audio-settings.json"),
      "{ not json",
    );
    assertEquals(await loadAudioSettings(root), getDefaultAudioSettings());

    // Keys are masked for the page and survive the round trip.
    const withService = upsertListening(
      getDefaultVoiceSettings(),
      serviceProfile("gladia"),
    );
    await saveVoiceSettings(root, withService);
    const loaded = await loadVoiceSettings(root);
    const masked = maskVoiceSettings(loaded).listening[0].settings.gladia
      ?.apiKey;
    assertEquals(masked?.includes("key-gladia"), false);
    const restored = await saveVoiceSettings(root, maskVoiceSettings(loaded));
    assertEquals(
      restored.listening[0].settings.gladia?.apiKey,
      "key-gladia",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("settings: the audio-clips switch is saved with the rest; a file from before it reads as off", async () => {
  const root = await tempRoot("psycheros-audio-settings-switch-");
  const file = join(root, ".psycheros", "audio-settings.json");
  try {
    const on = {
      ...getDefaultAudioSettings(),
      enabled: true,
      listener: { kind: "listening" as const, id: "l1" },
    };
    await saveAudioSettings(root, on);
    assertEquals(await loadAudioSettings(root), on);
    assertEquals(JSON.parse(await Deno.readTextFile(file)).enabled, true);

    await Deno.writeTextFile(
      file,
      JSON.stringify({
        listener: { kind: "listening", id: "l1" },
        retentionDays: 3,
      }),
    );
    assertEquals(await loadAudioSettings(root), {
      enabled: false,
      listener: { kind: "listening", id: "l1" },
      retentionDays: 3,
    });
    assertEquals(
      applyAudioSettingsPatch(
        await loadAudioSettings(root),
        { enabled: "yes" },
      ).enabled,
      false,
      "only true turns it on",
    );
    assertEquals(
      applyAudioSettingsPatch(on, { retentionDays: 9 }),
      { ...on, retentionDays: 9 },
      "a save that does not name the switch leaves it",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

// =============================================================================
// The entity's audio clip tool
// =============================================================================

function ttsVoiceSettings(baseUrl: string): VoiceSettings {
  return {
    ...getDefaultVoiceSettings(),
    voices: [
      normalizeVoice({
        id: "vp-tts",
        name: "My voice",
        provider: "openai",
        settings: {
          openai: { apiKey: "k", baseUrl, voice: "alloy", model: "tts-1" },
        },
        pronunciation: [{ written: "Psycheros", spoken: "sike ros" }],
      }),
    ],
    calls: { ...DEFAULT_CALL_SETTINGS, voiceId: "vp-tts" },
  };
}

function clipCtx(
  root: string,
  db: DBClient,
  voiceSettings: VoiceSettings,
): ToolContext {
  return {
    toolCallId: "tc1",
    conversationId: "c-clip",
    db,
    config: { dataRoot: root, projectRoot: root, voiceSettings },
  } as unknown as ToolContext;
}

async function entityClipNames(root: string): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const entry of Deno.readDir(audioDir(root, "entity"))) {
      names.push(entry.name);
    }
  } catch {
    // No folder yet — nothing was stored.
  }
  return names;
}

/** The speech service: 1.5 s of the PCM it streams back. */
const SPOKEN_PCM = wavOf(1500).slice(44);

function speechService(status = 200): ReturnType<typeof standIn> {
  return standIn((_request, url) =>
    url.pathname === "/v1/audio/speech"
      ? status === 200
        ? new Response(SPOKEN_PCM, {
          headers: { "Content-Type": "audio/pcm; rate=16000" },
        })
        : json({ error: { message: "busy" } }, status)
      : json({}, 404)
  );
}

Deno.test("audio_clip: speaks in the voice the Clips tab picks, else the one calls use", async () => {
  const root = await tempRoot("psycheros-audio-tool-voice-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  // Any speech path answers, so the request's path says which voice was used.
  const service = standIn((_request, url) =>
    url.pathname.endsWith("/audio/speech")
      ? new Response(SPOKEN_PCM, {
        headers: { "Content-Type": "audio/pcm; rate=16000" },
      })
      : json({}, 404)
  );
  const voices = ttsVoiceSettings("https://tts.test/call/v1");
  voices.voices = [
    ...voices.voices,
    normalizeVoice({
      id: "vp-clip",
      name: "Clip voice",
      provider: "openai",
      settings: {
        openai: {
          apiKey: "k",
          baseUrl: "https://tts.test/clip/v1",
          voice: "alloy",
          model: "tts-1",
        },
      },
    }),
  ];
  try {
    const speak = async (settings: VoiceSettings) => {
      service.seen.length = 0;
      const result = await audioClipTool.execute(
        { text: "Hello there." },
        clipCtx(root, db, settings),
      );
      assertEquals(result.isError, undefined);
      return service.seen[0].path;
    };
    assertEquals(
      await speak(voices),
      "/call/v1/audio/speech",
      "no pick: the call's voice",
    );
    assertEquals(
      await speak({ ...voices, clipVoiceId: "vp-clip" }),
      "/clip/v1/audio/speech",
    );
    assertEquals(
      await speak({ ...voices, clipVoiceId: "gone" }),
      "/call/v1/audio/speech",
      "a pick whose voice is gone falls back",
    );
    // Offered only when the voice its clips use is set up.
    assert(voices.voices[1].settings.openai);
    const silent = {
      ...voices,
      clipVoiceId: "vp-clip",
      voices: [
        voices.voices[0],
        normalizeVoice({
          id: "vp-clip",
          name: "Clip voice",
          provider: "openai",
          settings: {
            openai: {
              apiKey: "k",
              baseUrl: "",
              voice: "alloy",
              model: "tts-1",
            },
          },
        }),
      ],
    };
    assertEquals(audioClipTool.visibleIn!(clipCtx(root, db, silent)), false);
    assertEquals(
      audioClipTool.visibleIn!(clipCtx(root, db, {
        ...voices,
        clipVoiceId: "vp-clip",
      })),
      true,
    );
  } finally {
    service.restore();
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("the clip voice: saved with the rest, changed by an overlay that names it", async () => {
  const root = await tempRoot("psycheros-audio-clip-voice-");
  try {
    const voices = ttsVoiceSettings("https://tts.test/v1");
    const picked = applyVoiceSettingsPatch(voices, { clipVoiceId: "vp-tts" });
    assertEquals(picked.clipVoiceId, "vp-tts");
    assertEquals(clipVoice(picked)?.id, "vp-tts");
    assertEquals(
      voices.clipVoiceId,
      null,
      "the patch does not touch its input",
    );
    // A save that does not name the pick leaves it.
    assertEquals(
      applyVoiceSettingsPatch(picked, { enabled: true }).clipVoiceId,
      "vp-tts",
    );
    assertEquals(
      applyVoiceSettingsPatch(picked, { clipVoiceId: null }).clipVoiceId,
      null,
    );
    assertEquals(
      applyVoiceSettingsPatch(picked, { clipVoiceId: 42 }).clipVoiceId,
      "vp-tts",
      "anything but a string or null is not a pick",
    );
    await saveVoiceSettings(root, picked);
    assertEquals((await loadVoiceSettings(root)).clipVoiceId, "vp-tts");
    // A file from before the pick reads as none.
    await saveVoiceSettings(
      root,
      applyVoiceSettingsPatch(picked, { clipVoiceId: null }),
    );
    const raw = JSON.parse(
      await Deno.readTextFile(join(root, ".psycheros", "voice-settings.json")),
    );
    delete raw.clipVoiceId;
    await Deno.writeTextFile(
      join(root, ".psycheros", "voice-settings.json"),
      JSON.stringify(raw),
    );
    assertEquals((await loadVoiceSettings(root)).clipVoiceId, null);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: the audio_clip switch changes one tool and leaves the other switches alone", async () => {
  const root = await tempRoot("psycheros-audio-tool-switch-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const store: { saved: { toolOverrides: Record<string, boolean> } | null } = {
    saved: null,
  };
  const ctx = routeCtx(root, db, {
    getToolSettings: () => ({
      toolOverrides: { audio_clip: true, web_search: false },
    }),
    updateToolSettings: (next: { toolOverrides: Record<string, boolean> }) => {
      store.saved = next;
      return Promise.resolve();
    },
  });
  const post = (body: unknown) =>
    new Request("http://localhost/api/tools-settings/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const off = await handleToggleTool(
      ctx,
      post({ name: "audio_clip", enabled: false }),
    );
    assertEquals(off.status, 200);
    assertEquals(store.saved?.toolOverrides, {
      audio_clip: false,
      web_search: false,
    });
    assertEquals(
      (await handleToggleTool(
        ctx,
        post({ name: "Audio_Clip ", enabled: true }),
      )).status,
      200,
      "the name is matched without case or spare spaces",
    );
    assertEquals(store.saved?.toolOverrides.audio_clip, true);
    assertEquals(
      (await handleToggleTool(ctx, post({ name: "nope", enabled: true })))
        .status,
      404,
    );
    assertEquals(
      (await handleToggleTool(ctx, post({ name: "audio_clip" }))).status,
      400,
    );
    assertEquals(
      (await handleToggleTool(
        ctx,
        post({ name: "audio_clip", enabled: "yes" }),
      )).status,
      400,
    );
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("audio_clip: speaks the text in my voice and keeps the clip for good", async () => {
  const root = await tempRoot("psycheros-audio-tool-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const service = speechService();
  try {
    const result = await audioClipTool.execute(
      { text: "  Hello there, Psycheros.  " },
      clipCtx(root, db, ttsVoiceSettings("https://tts.test/v1")),
    );
    assertEquals(result.isError, undefined);
    assertStringIncludes(result.content, "Audio clip sent");
    const audio = result.metadata?.audio;
    assertEquals(audio?.text, "Hello there, Psycheros.");
    assertEquals(audio?.durationMs, 1500);
    assert(
      audio?.path.match(/^\/audio\/entity\/[a-f0-9-]{36}\.wav$/) !== null,
      audio?.path,
    );
    const stored = join(
      audioDir(root, "entity"),
      audio!.path.split("/").pop()!,
    );
    const bytes = new Uint8Array(await Deno.readFile(stored));
    assertEquals(isWav(bytes), true);
    assertEquals(wavDurationMs(bytes), 1500);
    // The header states the rate the speech came out at, or it plays slow.
    assertEquals(wavSampleRate(bytes), 24000);

    // The speech a live call gets: the pronunciation list applied.
    const sent = JSON.parse(service.seen[0].text) as { input: string };
    // The list keeps the case of the word it replaces.
    assertEquals(sent.input, "Hello there, Sike ros.");

    // On reload the player sits below the tool card; the transcript's
    // text carries no path.
    const html = renderMessages([
      {
        id: "a1",
        role: "assistant",
        content: "",
        createdAt: new Date(),
        toolCalls: [{
          id: "tc1",
          type: "function",
          function: {
            name: "audio_clip",
            arguments: '{"text":"Hello there, Psycheros."}',
          },
        }],
      },
      {
        id: "t1",
        role: "tool",
        toolCallId: "tc1",
        content: result.content,
        metadata: result.metadata,
        createdAt: new Date(),
      },
    ] as unknown as Message[]);
    assertStringIncludes(html, `src="${audio!.path}"`);
    assertStringIncludes(html, "Audio clip, 0:02");
    assertStringIncludes(html, "Hello there, Psycheros.");
    assertEquals(html.includes(".psycheros"), false);
  } finally {
    service.restore();
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("audio_clip: what cannot be spoken comes back as an error, and nothing is stored", async () => {
  const root = await tempRoot("psycheros-audio-tool-refuse-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const voice = ttsVoiceSettings("https://tts.test/v1");
  const refused = speechService(500);
  try {
    const cases: Array<[Record<string, unknown>, VoiceSettings, string]> = [
      [{}, voice, "nothing to speak"],
      [{ text: "" }, voice, "nothing to speak"],
      [{ text: "x".repeat(1001) }, voice, "up to 1000"],
      // A fresh install names a speech provider with nothing behind it.
      [{ text: "hi" }, getDefaultVoiceSettings(), "no voice is set up"],
      [{ text: "hi" }, voice, "did not answer"],
    ];
    for (const [args, settings, expected] of cases) {
      const result = await audioClipTool.execute(
        args,
        clipCtx(root, db, settings),
      );
      assertEquals(result.isError, true, JSON.stringify(args));
      assertStringIncludes(result.content, expected);
      assertEquals(result.metadata, undefined);
    }
    assertEquals(await entityClipNames(root), []);
  } finally {
    refused.restore();
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("audio_clip: off until it is switched on", () => {
  const names = ["audio_clip", "web_search"];
  assertEquals(
    getEnabledToolNames({ toolOverrides: {} }, names, [], []),
    ["web_search"],
    "a fresh install does not offer it",
  );
  assertEquals(
    getEnabledToolNames(
      { toolOverrides: { audio_clip: true } },
      names,
      [],
      [],
    ),
    ["audio_clip", "web_search"],
  );
  assertEquals(
    getEnabledToolNames(
      { toolOverrides: { audio_clip: false } },
      names,
      [],
      [],
    ),
    ["web_search"],
  );
});

Deno.test("audio_clip: offered only where it can be heard and made", async () => {
  const root = await tempRoot("psycheros-audio-visibility-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const view = (config: Record<string, unknown>) =>
    audioClipTool.visibleIn!({
      conversationId: "c-clip",
      db,
      config: config as unknown as EntityConfig,
    });
  try {
    assertEquals(ttsConfigured(undefined), false);
    assertEquals(
      ttsConfigured(callVoice(getDefaultVoiceSettings())),
      false,
    );
    assertEquals(
      callVoice(getDefaultVoiceSettings()),
      undefined,
      "a fresh install has no voice",
    );
    assertEquals(view({}), false);
    assertEquals(
      view({ voiceSettings: getDefaultVoiceSettings() }),
      false,
    );
    assertEquals(
      view({ voiceSettings: ttsVoiceSettings("https://tts.test/v1") }),
      true,
    );
    // A Discord turn's window has no player.
    assertEquals(
      view({
        voiceSettings: ttsVoiceSettings("https://tts.test/v1"),
        discordContext: {},
      }),
      false,
    );
    // A live call already speaks for me.
    const locks = (getVoiceSessionManager() as unknown as {
      conversationLocks: Map<string, string>;
    }).conversationLocks;
    locks.set("c-clip", "stand-in");
    try {
      assertEquals(
        view({ voiceSettings: ttsVoiceSettings("https://tts.test/v1") }),
        false,
      );
    } finally {
      locks.delete("c-clip");
    }
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: the Audio settings page — Profiles, Calls and Clips", async () => {
  const root = await tempRoot("psycheros-audio-settings-page-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  try {
    const voice = upsertListening(
      sttVoiceSettings("https://stt.test"),
      normalizeListening({
        id: "l-gemini",
        name: "Gemini",
        provider: "gemini",
        settings: {
          gemini: {
            apiKey: "sk-gemini-secret-1234",
            model: "gemini-2.5-flash",
          },
        },
      }),
    );
    voice.voices = ttsVoiceSettings("https://tts.test/v1").voices;
    voice.calls.voiceId = "vp-tts";
    const audio = getDefaultAudioSettings();
    audio.listener = { kind: "listening", id: "vp1" };
    await saveAudioSettings(root, audio);
    const ctx = routeCtx(root, db, { getVoiceSettings: () => voice });
    const page = (tab: "profiles" | "calls" | "clips", shell = false) =>
      handleAudioSettingsFragment(ctx, tab, shell).then((r) => r.text());

    const profiles = await page("profiles", true);
    assertStringIncludes(
      profiles,
      'class="settings-tab active" hx-get="/fragments/settings/voice/profiles"',
    );
    assertStringIncludes(profiles, "Voices");
    assertStringIncludes(profiles, "Listening");
    assertStringIncludes(profiles, "Speaks in calls");
    assertStringIncludes(profiles, "Listens to clips");
    assertStringIncludes(profiles, "calls only");
    assertStringIncludes(profiles, "words and how it sounded");

    const calls = await page("calls");
    // A tab click brings the tab bar's new state with it.
    assertStringIncludes(calls, 'hx-swap-oob="true" id="audiotab-calls"');
    assertStringIncludes(calls, `<option value="vp-tts" selected>`);
    assertStringIncludes(calls, `<option value="vp1" selected>`);
    assertEquals(
      calls.includes(`value="l-gemini"`),
      false,
      "a clips-only service cannot hear a call",
    );
    assertStringIncludes(calls, `id="voice-enabled"`);

    const clips = await page("clips");
    assertStringIncludes(clips, "Audio clips and files");
    assertStringIncludes(clips, `<option value="vp1" selected>`);
    assertStringIncludes(clips, `value="l-gemini"`);
    assertEquals(clips.includes(`value="vp-browser"`), false);
    assertStringIncludes(clips, "words only");
    assertStringIncludes(clips, `<option value="7" selected>7 days</option>`);
    assertStringIncludes(clips, `<option value="0">Never</option>`);
    assertStringIncludes(clips, "No recordings are stored right now");
    assertStringIncludes(clips, "like generated images");
    // Clips from the entity: the audio_clip tool's switch (off until the
    // person turns it on) and the voice its clips are spoken in.
    assertStringIncludes(
      clips,
      `id="clip-tool-enabled" role="switch" aria-label="Enable audio_clips tool, allows entity to send audio clips" onchange="toggleClipTool()"`,
    );
    assertStringIncludes(clips, "Voice for entity's audio clips");
    // One section: the tool's switch and its voice sit inside "Audio clips
    // and files", before "Keeping recordings"; there is no section of their own.
    const toolAt = clips.indexOf('id="clip-tool-enabled"');
    assert(
      toolAt > clips.indexOf("Audio clips and files") &&
        toolAt < clips.indexOf("Keeping recordings"),
      "the tool's switch belongs to the one section",
    );
    assertEquals(clips.includes("Clips from the entity"), false);
    assertStringIncludes(clips, `<option value="vp-tts" selected>`);
    assertEquals(clips.includes("listened to once"), false);
    assertEquals(clips.includes("spoken in the call's voice"), false);
    voice.voices = [
      ...voice.voices,
      normalizeVoice({
        id: "vp-clip",
        name: "Clip voice",
        provider: "openai",
        settings: {
          openai: {
            apiKey: "k",
            baseUrl: "https://tts.test/clip/v1",
            voice: "alloy",
            model: "tts-1",
          },
        },
      }),
    ];
    voice.clipVoiceId = "vp-clip";
    const picked = await page("clips");
    assertStringIncludes(picked, `<option value="vp-clip" selected>`);
    assertEquals(
      picked.includes(`<option value="vp-tts" selected>`),
      false,
    );
    voice.clipVoiceId = null;
    // The Calls tab's wording
    assertStringIncludes(
      calls,
      "Adds a per-call camera button to the voice call UI. While on, a single camera frame is sent with each voice call user message sent; frames are not saved in the database.",
    );
    assertEquals(calls.includes("Captioner for video frames"), false);
    // The captioner picker is on the page once a captioner exists.
    const withCaptioner = routeCtx(root, db, {
      getVoiceSettings: () => voice,
      getImageGenSettings: () =>
        ({
          ...getDefaultImageGenSettings(),
          captioners: [{
            id: "cap-1",
            name: "Captions",
            provider: "gemini",
            settings: {
              gemini: { apiKey: "g-key-123456", model: "gemini-2.5-flash" },
            },
          }],
        }) as unknown as ReturnType<typeof getDefaultImageGenSettings>,
    });
    const callsWithCaptions = await handleAudioSettingsFragment(
      withCaptioner,
      "calls",
    ).then((r) => r.text());
    assertStringIncludes(callsWithCaptions, "Captioner for camera frames");
    assertEquals(
      callsWithCaptions.includes("Captioner for video frames"),
      false,
    );
    // The audio-clips switch: off until the person turns it on, and the
    // line under it says what holding Send does in that state.
    assertStringIncludes(
      clips,
      `id="audio-clips-enabled" role="switch" aria-label="Enable audio clips" onchange="toggleAudioClips()"`,
    );
    assertStringIncludes(
      clips,
      "While this is on, press and hold the Send button to record an audio clip. Send stays Send the rest of the time.",
    );
    audio.enabled = true;
    await saveAudioSettings(root, audio);
    const on = await page("clips");
    assertStringIncludes(
      on,
      `id="audio-clips-enabled" role="switch" aria-label="Enable audio clips" checked onchange="toggleAudioClips()"`,
    );
    assertStringIncludes(
      on,
      "Press and hold the Send button in the chat bar to record an audio clip; when released the clip is attached to your message.",
    );
    // The audio_clip tool's switch reads as it is stored: off until it is
    // turned on, on once it is.
    const clipSwitch = async (audio_clip: boolean) =>
      await handleAudioSettingsFragment(
        routeCtx(root, db, {
          getVoiceSettings: () => voice,
          getToolSettings: () => ({ toolOverrides: { audio_clip } }),
        }),
        "clips",
      ).then((r) => r.text());
    assertStringIncludes(
      await clipSwitch(true),
      `id="clip-tool-enabled" role="switch" aria-label="Enable audio_clips tool, allows entity to send audio clips" checked onchange="toggleClipTool()"`,
    );
    assertStringIncludes(
      await clipSwitch(false),
      `id="clip-tool-enabled" role="switch" aria-label="Enable audio_clips tool, allows entity to send audio clips" onchange="toggleClipTool()"`,
    );
    // On, but nothing picked: the tab says why holding Send would record nothing.
    audio.listener = { kind: "none" };
    await saveAudioSettings(root, audio);
    assertStringIncludes(
      await page("clips"),
      "Audio clips are on, but nothing is listening yet, so holding Send records nothing. Choose what listens below.",
    );
    // On, with no service that could take a clip at all.
    const bare = routeCtx(root, db, {
      getVoiceSettings: () => getDefaultVoiceSettings(),
    });
    assertStringIncludes(
      await handleAudioSettingsFragment(bare, "clips").then((r) => r.text()),
      "Audio clips are on, but nothing can hear a clip yet, so holding Send records nothing.",
    );
    // Keys reach the page masked, never in the clear.
    assertEquals(
      clips.includes("sk-gemini-secret-1234") ||
        profiles.includes("sk-gemini-secret-1234"),
      false,
    );
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: a chat send with a clip listens to it once", async () => {
  const root = await tempRoot("psycheros-audio-route-chat-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const clip = await storeClip(root, wavOf(900));
  const settings = getDefaultAudioSettings();
  settings.listener = { kind: "listening", id: "vp1" };
  await saveAudioSettings(root, settings);
  const profile = model();
  const ctx = routeCtx(root, db, {
    getActiveLLMProfile: () => profile,
    llm: createClientFromProfile(profile),
    tools: () => new ToolRegistry(),
    getVoiceSettings: () => sttVoiceSettings("https://stt.test"),
    getWebSearchSettings: () => getDefaultWebSearchSettings(),
    getDiscordSettings: () => getDefaultDiscordSettings(),
    getHomeSettings: () => getDefaultHomeSettings(),
    getLovenseSettings: () => getDefaultLovenseSettings(),
    getButtplugSettings: () => getDefaultButtplugSettings(),
    getBLESettings: () => getDefaultBLESettings(),
    getDeviceStatusCache: () => null,
    fluxSettings: { enabled: false },
  });
  const conversation = db.createConversation("once");
  const fake = standIn((_request, url) =>
    url.pathname === "/audio/transcriptions"
      ? json({ text: "once is enough" })
      : url.pathname === "/v1/chat/completions"
      ? sse({ role: "assistant", content: "heard" }, {})
      : json({}, 404)
  );
  try {
    const response = await handleChat(
      ctx,
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: conversation.id,
          message: "(audio attached)",
          attachmentId: clip.id,
          attachmentKind: "audio",
          deviceType: "desktop",
        }),
      }),
    );
    // Drain the turn so nothing outlives the stand-in.
    assertEquals(response.status, 200);
    await response.text();

    const listened = fake.seen.filter((s) =>
      s.path === "/audio/transcriptions"
    ).length;
    assertEquals(listened, 1, "one clip, one understanding call");
    const stored = db.getMessages(conversation.id).find((m) =>
      m.role === "user"
    );
    assertEquals(
      stored?.content,
      `[USER_AUDIO: ${clip.url} | audio clip, 0:01 | once is enough]`,
    );
  } finally {
    fake.restore();
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});
