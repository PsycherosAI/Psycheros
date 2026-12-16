/**
 * Voice settings — voices, listening services and the call settings; the
 * split of the old bundled profiles; the overlay and per-profile routes.
 * Every service is a stand-in behind a replaced `fetch`.
 */

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
import {
  applyVoiceSettingsPatch,
  callListening,
  callVoice,
  composeCallProfile,
  DEFAULT_CALL_SETTINGS,
  getDefaultVoiceSettings,
  LISTENING_PROVIDERS,
  listeningCanCall,
  listeningConfigured,
  listeningHearsClips,
  listeningWordsOnly,
  loadVoiceSettings,
  maskVoiceSettings,
  normalizeListening,
  normalizeVoice,
  normalizeVoiceProfile,
  removeListening,
  removeVoice,
  saveVoiceSettings,
  sttOnly,
  ttsConfigured,
  ttsOnly,
  type TtsProfile,
  upsertListening,
  upsertVoice,
  type VoiceSettings,
  type VoiceSTTProvider,
} from "../src/llm/voice-settings.ts";
import {
  audioSettingsPath,
  type Raw,
  splitLegacyVoiceSettings,
  voiceSettingsPath,
} from "../src/llm/voice-migration.ts";
import {
  handleDeleteListening,
  handleDeleteVoice,
  handleDuplicateVoiceProfile,
  handleSaveListening,
  handleSaveVoice,
  handleSaveVoiceSettings,
  handleTestListening,
  handleTestTTSConnection,
} from "../src/server/routes.ts";
import type { RouteContext } from "../src/server/routes.ts";
import { DBClient } from "../src/db/client.ts";

// =============================================================================
// Helpers
// =============================================================================

async function tempRoot(prefix: string): Promise<string> {
  return await Deno.makeTempDir({ prefix });
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify(value, null, 2) + "\n");
}

const post = (path: string, body: unknown) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

/** Answer every request to a stand-in host through `handler`. */
function standIn(
  handler: (
    request: Request,
    url: URL,
    text: string,
  ) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    const raw = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : (input as Request).url;
    const url = new URL(raw);
    if (!/\.test$/.test(url.hostname)) return original(input as string, init);
    const request = new Request(url, init);
    return request.text().then((text) => handler(request, url, text));
  }) as unknown as typeof fetch;
  return () => globalThis.fetch = original;
}

function voice(id: string, name: string, extra: Partial<TtsProfile> = {}) {
  return normalizeVoice({
    id,
    name,
    provider: "custom",
    settings: { custom: { baseUrl: `https://${id}.test/v1`, model: "m" } },
    ...extra,
  });
}

function listening(
  id: string,
  provider: VoiceSTTProvider,
  settings: Record<string, unknown> = {},
) {
  return normalizeListening({
    id,
    name: id,
    provider,
    settings: settings as never,
  });
}

/** A settings store that saves to disk, as the server does. */
function settingsCtx(root: string, db: DBClient, initial: VoiceSettings) {
  let stored = initial;
  const ctx = {
    dataRoot: root,
    projectRoot: root,
    db,
    getActiveLLMProfile: () => null,
    getVoiceSettings: () => stored,
    updateVoiceSettings: (next: VoiceSettings) =>
      saveVoiceSettings(root, next).then((saved) => {
        stored = saved;
      }),
  } as unknown as RouteContext;
  return { ctx, current: () => stored };
}

/** The voice settings as they were saved before the split. */
const OLD_PROFILES: Raw[] = [
  {
    id: "vp_a",
    name: "Main Voice",
    description: "the cloud one",
    enabled: true,
    voiceChatDebug: true,
    providerSettings: {
      tts: {
        provider: "minimax",
        minimax: {
          apiKey: "mm-key-123456",
          groupId: "g",
          voiceId: "v",
        },
      },
      stt: { provider: "browser" },
    },
    pronunciation: [{ written: "Psycheros", spoken: "sy-KEH-ros" }],
    sttCorrections: [],
    ttsKeepAliveDays: 3,
    ttsVocalEmotes: true,
    customInstructions: "",
    contextWindowSize: 64000,
    vadThreshold: 0.4,
  },
  {
    id: "vp_b",
    name: "Local",
    description: "",
    enabled: true,
    providerSettings: {
      tts: {
        provider: "custom",
        custom: { baseUrl: "http://localhost:8000/v1", model: "m" },
      },
      stt: { provider: "browser" },
    },
    pronunciation: [],
    sttCorrections: [],
    customInstructions: "Keep it short.",
    contextWindowSize: 32000,
    vadThreshold: 0.6,
    idleTimeoutSeconds: 120,
    disableReasoning: false,
  },
  {
    id: "vp_c",
    name: "Deepgram profile",
    description: "",
    enabled: false,
    providerSettings: {
      tts: { provider: "openai" },
      stt: {
        provider: "deepgram",
        deepgram: {
          apiKey: "dg-key-123456",
          model: "nova-2",
          language: "en",
        },
      },
    },
    sttCorrections: [{ misheard: "sike ros", correct: "Psycheros" }],
  },
];
const OLD_VOICE: Raw = {
  enabled: true,
  activeProfileId: "vp_b",
  pttKeys: ["Space", "KeyV"],
  cameraFramesEnabled: true,
  profiles: OLD_PROFILES,
};

// =============================================================================
// The split
// =============================================================================

Deno.test("split: each old profile becomes a voice and a listening service; identical hearing merges", async () => {
  const root = await tempRoot("voice-split-");
  try {
    await writeJson(voiceSettingsPath(root), OLD_VOICE);
    const settings = await loadVoiceSettings(root);

    // A speech engine that was never set up is not a voice.
    assertEquals(settings.voices.map((v) => v.id), ["vp_a", "vp_b"]);
    assertEquals(settings.voices[0].name, "Main Voice");
    assertEquals(settings.voices[0].description, "the cloud one");
    assertEquals(settings.voices[0].provider, "minimax");
    assertEquals(settings.voices[0].settings.minimax?.apiKey, "mm-key-123456");
    assertEquals(settings.voices[0].pronunciation, [{
      written: "Psycheros",
      spoken: "sy-KEH-ros",
    }]);
    assertEquals(settings.voices[0].ttsKeepAliveDays, 3);
    assertEquals(settings.voices[0].ttsVocalEmotes, true);

    // Two profiles over the browser's own recognition share one service.
    assertEquals(settings.listening.map((p) => p.id), [
      "vp_a-listening",
      "vp_c-listening",
    ]);
    assertEquals(settings.listening[0].name, "Browser speech recognition");
    assertEquals(settings.listening[0].provider, "browser");
    assertEquals(settings.listening[1].provider, "deepgram");
    assertEquals(
      settings.listening[1].settings.deepgram?.apiKey,
      "dg-key-123456",
    );
    assertEquals(settings.listening[1].corrections, [{
      misheard: "sike ros",
      correct: "Psycheros",
    }]);

    // Calls take what calls used before: the profile that was active.
    assertEquals(settings.calls.voiceId, "vp_b");
    assertEquals(
      settings.calls.listeningId,
      "vp_a-listening",
      "the active profile's hearing, merged onto the shared service",
    );
    assertEquals(settings.calls.customInstructions, "Keep it short.");
    assertEquals(settings.calls.contextWindowSize, 32000);
    assertEquals(settings.calls.vadThreshold, 0.6);
    assertEquals(settings.calls.idleTimeoutSeconds, 120);
    assertEquals(settings.calls.disableReasoning, false);

    // The switches stay; the debug flag a profile carried moves up.
    assertEquals(settings.enabled, true);
    assertEquals(settings.pttKeys, ["Space", "KeyV"]);
    assertEquals(settings.cameraFramesEnabled, true);
    assertEquals(settings.voiceChatDebug, true);
    assertEquals(settings.format, 2);

    // The file is the split shape now, and the old one is kept beside it.
    const saved = JSON.parse(
      await Deno.readTextFile(voiceSettingsPath(root)),
    ) as Record<string, unknown>;
    assertEquals(saved.format, 2);
    assertEquals("profiles" in saved, false);
    const backup = await Deno.readTextFile(
      voiceSettingsPath(root) + ".v1.bak",
    );
    assertEquals(JSON.parse(backup), OLD_VOICE);

    // A second load reads the split shape and changes nothing.
    const before = await Deno.readTextFile(voiceSettingsPath(root));
    assertEquals(await loadVoiceSettings(root), settings);
    assertEquals(await Deno.readTextFile(voiceSettingsPath(root)), before);
    assertEquals(
      await Deno.readTextFile(voiceSettingsPath(root) + ".v1.bak"),
      backup,
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("split: the first audio shape comes along — hookups become listening services and the pick carries over", async () => {
  const root = await tempRoot("voice-split-audio-");
  try {
    await writeJson(voiceSettingsPath(root), OLD_VOICE);
    const oldAudio = {
      source: { kind: "hookup", id: "h-inworld" },
      hookups: [{
        id: "h-inworld",
        name: "Room",
        provider: "inworld",
        apiKey: "iw-key-123456",
        language: "en",
      }],
      retentionDays: 14,
    };
    await writeJson(audioSettingsPath(root), oldAudio);
    await loadVoiceSettings(root);

    const voice = JSON.parse(
      await Deno.readTextFile(voiceSettingsPath(root)),
    ) as VoiceSettings;
    const service = voice.listening.find((p) => p.id === "h-inworld");
    assertEquals(service?.name, "Room");
    assertEquals(service?.provider, "inworld");
    assertEquals(service?.settings.inworld?.apiKey, "iw-key-123456");
    assertEquals(service?.settings.inworld?.language, "en");

    const audio = JSON.parse(
      await Deno.readTextFile(audioSettingsPath(root)),
    ) as Record<string, unknown>;
    assertEquals(audio, {
      enabled: false,
      listener: { kind: "listening", id: "h-inworld" },
      retentionDays: 14,
    });
    assertEquals(
      JSON.parse(
        await Deno.readTextFile(audioSettingsPath(root) + ".v1.bak"),
      ),
      oldAudio,
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("split: the old clip pick lands on the new ids, whatever it pointed at", () => {
  const one = {
    enabled: true,
    profiles: [OLD_PROFILES[2], OLD_PROFILES[0]],
  };
  // A voice profile's call transcription → the listening service split from it.
  const viaVoice = splitLegacyVoiceSettings(one, {
    source: { kind: "voice-profile", id: "vp_c" },
  });
  assertEquals(viaVoice.audio?.listener, {
    kind: "listening",
    id: "vp_c-listening",
  });
  // A Gemini captioner ticked for audio → a Gemini listening service.
  const viaCaptioner = splitLegacyVoiceSettings(
    one,
    { source: { kind: "captioner", id: "cap-1" } },
    {
      captioners: [{
        id: "cap-1",
        name: "Default",
        provider: "gemini",
        describes: { images: true, audio: true },
        settings: {
          gemini: { apiKey: "g-key-123456", model: "gemini-2.5-flash" },
        },
      }],
    },
  );
  assertEquals(viaCaptioner.audio?.listener, {
    kind: "listening",
    id: "captioner-cap-1",
  });
  assertEquals(
    (viaCaptioner.listening.find((p) => p.id === "captioner-cap-1")
      ?.settings as {
        gemini?: { apiKey?: string };
      }).gemini?.apiKey,
    "g-key-123456",
  );
  // Anything else comes out unset, and a current file is left alone.
  const none = splitLegacyVoiceSettings(one, {
    source: { kind: "captioner", id: "cap-2" },
  });
  assertEquals(none.audio?.listener, { kind: "none" });
  assertEquals(
    splitLegacyVoiceSettings(one, { listener: { kind: "none" } }).audio,
    null,
  );
});

Deno.test("split: nothing to split leaves no file behind", async () => {
  const root = await tempRoot("voice-split-empty-");
  try {
    assertEquals(await loadVoiceSettings(root), getDefaultVoiceSettings());
    // No old file, so nothing is written until something is saved.
    let exists = true;
    try {
      await Deno.stat(voiceSettingsPath(root));
    } catch {
      exists = false;
    }
    assertEquals(exists, false);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

// =============================================================================
// Composition
// =============================================================================

Deno.test("compose: a call runs on the Calls tab's voice and listening, plus the call settings", () => {
  const settings: VoiceSettings = {
    ...getDefaultVoiceSettings(),
    voices: [
      voice("v1", "First"),
      voice("v2", "Second", {
        pronunciation: [{ written: "a", spoken: "b" }],
        ttsVocalEmotes: true,
      }),
    ],
    listening: [
      listening("l-inworld", "inworld", {
        inworld: { apiKey: "k-inworld-123456" },
      }),
      listening("l-deepgram", "deepgram", {
        deepgram: {
          apiKey: "k-deepgram-123456",
          model: "nova-2",
          language: "en",
        },
      }),
    ],
    calls: {
      ...DEFAULT_CALL_SETTINGS,
      voiceId: "v2",
      listeningId: "l-deepgram",
      vadThreshold: 0.7,
      customInstructions: "ci",
      disableReasoning: false,
    },
  };
  const profile = composeCallProfile(settings);
  assert(profile);
  assertEquals(profile.id, "v2");
  assertEquals(profile.name, "Second");
  assertEquals(profile.enabled, true);
  assertEquals(profile.providerSettings.tts.provider, "custom");
  assertEquals(
    profile.providerSettings.tts.custom?.baseUrl,
    "https://v2.test/v1",
  );
  assertEquals(profile.providerSettings.stt.provider, "deepgram");
  assertEquals(
    profile.providerSettings.stt.deepgram?.apiKey,
    "k-deepgram-123456",
  );
  assertEquals(
    profile.pronunciation,
    [{ written: "a", spoken: "b" }],
  );
  assertEquals(profile.ttsVocalEmotes, true);
  assertEquals(profile.vadThreshold, 0.7);
  assertEquals(profile.customInstructions, "ci");
  assertEquals(profile.disableReasoning, false);
  assertEquals(profile.pushToTalk, false);
  assertEquals(profile.contextWindowSize, 64000);

  // A deleted pick falls back to the first of its kind.
  assertEquals(
    callVoice({ ...settings, calls: { ...settings.calls, voiceId: "gone" } })
      ?.id,
    "v1",
  );
  // A clips-only service can never be what a call hears with.
  assertEquals(
    callListening({
      ...settings,
      calls: { ...settings.calls, listeningId: "l-inworld" },
    })?.id,
    "l-deepgram",
  );
  assertEquals(
    callListening({ ...settings, listening: [settings.listening[0]] }),
    undefined,
  );
  assertEquals(
    composeCallProfile({ ...settings, voices: [] }),
    undefined,
  );
  assertEquals(composeCallProfile(undefined), undefined);
  assertEquals(callVoice(undefined), undefined);
});

Deno.test("speech-only and hearing-only profiles carry just their half", () => {
  const onlyVoice = ttsOnly(voice("v1", "First", { ttsKeepAliveDays: 2 }));
  assertEquals(onlyVoice.providerSettings.tts.provider, "custom");
  assertEquals(onlyVoice.providerSettings.stt.provider, "browser");
  assertEquals(onlyVoice.ttsKeepAliveDays, 2);
  assertEquals(
    sttOnly(listening("l-deepgram", "deepgram", {
      deepgram: { apiKey: "k", model: "nova-2", language: "en" },
    })).providerSettings.stt.provider,
    "deepgram",
  );
  // `transcribe` knows only the call-capable services.
  assertThrows(
    () => sttOnly(listening("l-gladia", "gladia", { gladia: { apiKey: "k" } })),
    Error,
    "cannot be used for transcription",
  );
  // The two speech flags survive normalisation, set or unset.
  assertEquals(
    normalizeVoiceProfile({ ttsVocalEmotes: true }).ttsVocalEmotes,
    true,
  );
  assertEquals(normalizeVoiceProfile({}).ttsVocalEmotes, undefined);
  assertEquals(
    normalizeVoiceProfile({ ttsPassEmojis: true }).ttsPassEmojis,
    true,
  );
});

Deno.test("listening: one table says where each service works and what it returns", () => {
  const expect: Array<[VoiceSTTProvider, boolean, boolean, boolean]> = [
    ["browser", true, false, true],
    ["deepgram", true, true, true],
    ["openai", true, true, true],
    ["custom", true, true, true],
    ["elevenlabs", true, true, true],
    ["gemini", false, true, false],
    ["inworld", false, true, false],
    ["speechmatics", false, true, false],
    ["assemblyai", false, true, false],
    ["gladia", false, true, false],
  ];
  for (const [provider, calls, clips, wordsOnly] of expect) {
    const p = listening(`l-${provider}`, provider);
    assertEquals(listeningCanCall(p), calls, provider);
    assertEquals(listeningHearsClips(p), clips, provider);
    assertEquals(listeningWordsOnly(p), wordsOnly, provider);
    assert(LISTENING_PROVIDERS[provider].label.length > 3, provider);
  }
  // Set up, or not.
  assertEquals(listeningConfigured(listening("l-browser", "browser")), true);
  assertEquals(
    listeningConfigured(listening("l-deepgram", "deepgram")),
    false,
    "no key",
  );
  assertEquals(
    listeningConfigured(
      listening("l-deepgram", "deepgram", { deepgram: { apiKey: "k" } }),
    ),
    true,
  );
  assertEquals(
    listeningConfigured(listening("l-custom", "custom")),
    false,
    "no address",
  );
  assertEquals(
    listeningConfigured(
      listening("l-custom", "custom", { custom: { endpoint: "http://x" } }),
    ),
    true,
    "a local server needs no key",
  );
  assertEquals(
    listeningConfigured(
      listening("l-elevenlabs", "elevenlabs", {
        elevenlabs: { apiKey: "k", model: "scribe_v2" },
      }),
    ),
    true,
  );
  assertEquals(ttsConfigured(voice("v", "V")), true);
  assertEquals(
    ttsConfigured(normalizeVoice({ id: "v", name: "V", provider: "minimax" })),
    false,
    "a named provider with nothing behind it",
  );
});

// =============================================================================
// Changes to the settings
// =============================================================================

Deno.test("overlay: a field that is present replaces its value; one that is absent keeps it", () => {
  const base: VoiceSettings = {
    ...getDefaultVoiceSettings(),
    voices: [voice("v1", "First")],
    calls: { ...DEFAULT_CALL_SETTINGS, voiceId: "v1", vadThreshold: 0.5 },
  };
  const on = applyVoiceSettingsPatch(base, { enabled: true });
  assertEquals(on.enabled, true);
  assertEquals(on.calls.vadThreshold, 0.5);
  assertEquals(on.pttKeys, ["Space"]);

  const tuned = applyVoiceSettingsPatch(on, { calls: { vadThreshold: 0.9 } });
  assertEquals(tuned.calls.vadThreshold, 0.9);
  assertEquals(
    tuned.calls.voiceId,
    "v1",
    "an absent call field keeps its value",
  );

  const keys = applyVoiceSettingsPatch(tuned, {
    pttKeys: ["KeyV", 7 as never],
  });
  assertEquals(keys.pttKeys, ["KeyV"]);
  // Voices and listening never travel through the overlay.
  const sneaked = applyVoiceSettingsPatch(keys, { voices: [] } as never);
  assertEquals(sneaked.voices.map((v) => v.id), ["v1"]);
});

Deno.test("profiles: upsert replaces by id; removing one clears a pick that named it", () => {
  const base = getDefaultVoiceSettings();
  const one = upsertVoice(base, voice("v1", "First"));
  const two = upsertVoice(one, voice("v2", "Second"));
  assertEquals(two.voices.map((v) => v.id), ["v1", "v2"]);
  const replaced = upsertVoice(two, voice("v1", "Renamed"));
  assertEquals(replaced.voices.map((v) => v.name), ["Renamed", "Second"]);

  const picked: VoiceSettings = {
    ...replaced,
    calls: { ...DEFAULT_CALL_SETTINGS, voiceId: "v1" },
  };
  const removed = removeVoice(picked, "v1");
  assertEquals(removed.voices.map((v) => v.id), ["v2"]);
  assertEquals(removed.calls.voiceId, null);
  assertEquals(removeVoice(picked, "nobody"), picked);

  const heard = upsertListening(base, listening("l-deepgram", "deepgram"));
  const gone = removeListening(
    {
      ...heard,
      calls: { ...DEFAULT_CALL_SETTINGS, listeningId: "l-deepgram" },
    },
    "l-deepgram",
  );
  assertEquals(gone.listening, []);
  assertEquals(gone.calls.listeningId, null);
});

// =============================================================================
// Routes
// =============================================================================

Deno.test("route: a voice saves, keeps its masked key, copies and deletes", async () => {
  const root = await tempRoot("voice-route-voice-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const { ctx, current } = settingsCtx(root, db, getDefaultVoiceSettings());
  try {
    const created = await handleSaveVoice(
      ctx,
      post("/api/voice/voice", {
        voice: {
          name: "Local voice",
          provider: "custom",
          settings: {
            custom: {
              baseUrl: "http://localhost:8000/v1",
              model: "m",
              apiKey: "real-key-123456",
            },
          },
        },
      }),
    );
    const { id } = await created.json();
    assert(typeof id === "string" && id);
    assertEquals(current().voices.map((v) => v.name), ["Local voice"]);

    // The page shows the key masked; sent back, the saved one is kept.
    const masked = maskVoiceSettings(current()).voices[0];
    const renamed = await handleSaveVoice(
      ctx,
      post("/api/voice/voice", { voice: { ...masked, name: "Renamed" } }),
    );
    assertEquals(await renamed.json(), { success: true, id });
    assertEquals(current().voices[0].name, "Renamed");
    assertEquals(
      current().voices[0].settings.custom?.apiKey,
      "real-key-123456",
    );
    // On disk too.
    assertEquals(
      (await loadVoiceSettings(root)).voices[0].settings.custom?.apiKey,
      "real-key-123456",
    );

    // A new voice cannot arrive with a masked key.
    const refused = await handleSaveVoice(
      ctx,
      post("/api/voice/voice", {
        voice: {
          provider: "custom",
          settings: { custom: { baseUrl: "http://x", apiKey: "••••••••" } },
        },
      }),
    );
    assertEquals(refused.status, 400);
    assertStringIncludes(await refused.text(), "Enter the API key");

    const copy = await handleDuplicateVoiceProfile(
      ctx,
      post("/api/voice/settings/duplicate", { kind: "voice", id }),
    );
    const copied = await copy.json();
    assertEquals(current().voices.map((v) => v.name), [
      "Renamed",
      "Renamed (copy)",
    ]);
    assertEquals(
      current().voices.find((v) => v.id === copied.id)?.settings.custom?.apiKey,
      "real-key-123456",
      "a copy is made server-side: the real key never takes the masked trip",
    );

    await handleSaveVoiceSettings(
      ctx,
      post("/api/voice/settings", { calls: { voiceId: id } }),
    );
    await handleDeleteVoice(ctx, post("/api/voice/voice/delete", { id }));
    assertEquals(current().voices.map((v) => v.id), [copied.id]);
    assertEquals(current().calls.voiceId, null);
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: a listening service saves, copies, tests and deletes", async () => {
  const root = await tempRoot("voice-route-listening-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const { ctx, current } = settingsCtx(root, db, getDefaultVoiceSettings());
  const fake = standIn((_request, url) =>
    url.pathname === "/audio/transcriptions"
      ? new Response(JSON.stringify({ text: "" }), {
        headers: { "Content-Type": "application/json" },
      })
      : new Response("not found", { status: 404 })
  );
  try {
    const saved = await handleSaveListening(
      ctx,
      post("/api/voice/listening", {
        listening: {
          name: "Local whisper",
          provider: "custom",
          settings: {
            custom: {
              endpoint: "https://stt.test/audio/transcriptions",
              model: "whisper-1",
            },
          },
        },
      }),
    );
    const { id } = await saved.json();
    assertEquals(current().listening.map((p) => p.name), ["Local whisper"]);

    // Test speaks to the service in the form.
    const tested = await handleTestListening(
      ctx,
      post("/api/voice/test-listening", {
        listening: {
          provider: "custom",
          settings: {
            custom: {
              endpoint: "https://stt.test/audio/transcriptions",
              model: "whisper-1",
            },
          },
        },
      }),
    );
    assertEquals(await tested.json(), {
      success: true,
      detail: "Connected — the test tone has no words",
    });
    // The browser's own recognition has nothing to test.
    const browser = await handleTestListening(
      ctx,
      post("/api/voice/test-listening", { listening: { provider: "browser" } }),
    );
    assertEquals((await browser.json()).success, true);
    // A masked key with nothing saved behind it is refused.
    const refused = await handleTestListening(
      ctx,
      post("/api/voice/test-listening", {
        listening: {
          provider: "gladia",
          settings: { gladia: { apiKey: "••••••••" } },
        },
      }),
    );
    assertEquals((await refused.json()).success, false);

    const copy = await handleDuplicateVoiceProfile(
      ctx,
      post("/api/voice/settings/duplicate", { kind: "listening", id }),
    );
    assertEquals(current().listening.map((p) => p.name), [
      "Local whisper",
      "Local whisper (copy)",
    ]);
    const copied = (await copy.json()).id;

    await handleSaveVoiceSettings(
      ctx,
      post("/api/voice/settings", { calls: { listeningId: copied } }),
    );
    await handleDeleteListening(
      ctx,
      post("/api/voice/listening/delete", { id: copied }),
    );
    assertEquals(current().listening.map((p) => p.id), [id]);
    assertEquals(current().calls.listeningId, null);
  } finally {
    fake();
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: the overlay saves switches and call settings without touching the profiles", async () => {
  const root = await tempRoot("voice-route-overlay-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const initial = upsertVoice(getDefaultVoiceSettings(), voice("v1", "First"));
  const { ctx, current } = settingsCtx(root, db, initial);
  try {
    const saved = await handleSaveVoiceSettings(
      ctx,
      post("/api/voice/settings", {
        enabled: true,
        pttKeys: ["KeyV"],
        calls: { vadThreshold: 0.8, customInstructions: "short" },
        cameraFramesEnabled: true,
      }),
    );
    const body = await saved.json();
    assertEquals(body.success, true);
    assertEquals(current().enabled, true);
    assertEquals(current().pttKeys, ["KeyV"]);
    assertEquals(current().cameraFramesEnabled, true);
    assertEquals(current().calls.vadThreshold, 0.8);
    assertEquals(current().calls.customInstructions, "short");
    assertEquals(
      current().calls.voiceId,
      null,
      "an absent call field keeps its value",
    );
    assertEquals(current().voices.map((v) => v.id), ["v1"]);
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("route: Test voice speaks with the voice in the form", async () => {
  const root = await tempRoot("voice-route-test-tts-");
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  const { ctx } = settingsCtx(root, db, getDefaultVoiceSettings());
  const fake = standIn(async (_request, url) =>
    url.pathname === "/audio/speech"
      ? new Response(new Uint8Array(3600), {
        headers: { "Content-Type": "audio/pcm" },
      })
      : new Response("not found", { status: 404 })
  );
  try {
    const ok = await handleTestTTSConnection(
      ctx,
      post("/api/voice/test-tts", {
        voice: {
          provider: "custom",
          settings: { custom: { baseUrl: "https://tts.test", model: "m" } },
        },
      }),
    );
    assertEquals(ok.status, 200);
    assertStringIncludes(ok.headers.get("Content-Type") ?? "", "audio");
    assertEquals(ok.headers.get("X-TTS-Provider"), "custom");

    // Nothing set up: said so, not a broken stream.
    const unset = await handleTestTTSConnection(
      ctx,
      post("/api/voice/test-tts", { voice: { provider: "custom" } }),
    );
    assertEquals((await unset.json()).success, false);
  } finally {
    fake();
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});
