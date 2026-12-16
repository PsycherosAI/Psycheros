/**
 * The split of the old bundled voice profile — speech, hearing and call
 * behaviour in one saved object — into a voice, a listening profile and the
 * call settings, and of the first audio-clips shape into
 * `{ listener, retentionDays }`.
 *
 * Pure: this takes the raw JSON as it was saved and returns plain data.
 * `voice-settings.ts` runs it once at load and writes the result. Nothing
 * here imports the rest of the app, so either settings module can use it.
 *
 * Ids are deterministic, so running it twice on the same files gives the same
 * result: a voice keeps its old profile id, the listening profile split from
 * it is `<old id>-listening`, and the old clip hookups keep their own ids.
 */

import { join } from "@std/path";

// =============================================================================
// Files
// =============================================================================

const SETTINGS_DIR = ".psycheros";
export const VOICE_SETTINGS_FILE = "voice-settings.json";
export const AUDIO_SETTINGS_FILE = "audio-settings.json";
const IMAGE_GEN_SETTINGS_FILE = "image-gen-settings.json";

export function voiceSettingsPath(dataRoot: string): string {
  return join(dataRoot, SETTINGS_DIR, VOICE_SETTINGS_FILE);
}

export function audioSettingsPath(dataRoot: string): string {
  return join(dataRoot, SETTINGS_DIR, AUDIO_SETTINGS_FILE);
}

export function imageGenSettingsPath(dataRoot: string): string {
  return join(dataRoot, SETTINGS_DIR, IMAGE_GEN_SETTINGS_FILE);
}

// =============================================================================
// Provider labels
// =============================================================================

export const TTS_LABELS: Record<string, string> = {
  minimax: "Minimax",
  elevenlabs: "ElevenLabs",
  openai: "OpenAI",
  custom: "Custom endpoint (OpenAI-compatible)",
};

export const LISTENING_LABELS: Record<string, string> = {
  browser: "Browser speech recognition",
  deepgram: "Deepgram",
  openai: "OpenAI",
  custom: "Custom endpoint (OpenAI-compatible)",
  elevenlabs: "ElevenLabs",
  gemini: "Google Gemini",
  inworld: "Inworld",
  speechmatics: "Speechmatics",
  assemblyai: "AssemblyAI",
  gladia: "Gladia",
};

// =============================================================================
// Shapes
// =============================================================================

export type Raw = Record<string, unknown>;

export type SplitListener =
  | { kind: "listening"; id: string }
  | { kind: "none" };

export interface SplitAudioSettings {
  listener: SplitListener;
  retentionDays: number;
}

export interface VoiceSplit {
  voices: Raw[];
  listening: Raw[];
  calls: Raw;
  /** Null when the audio file is already current or was never there. */
  audio: SplitAudioSettings | null;
  /** Top-level switches the old file carried somewhere else. */
  top: Raw;
}

const HOOKUP_PROVIDERS = new Set([
  "inworld",
  "speechmatics",
  "assemblyai",
  "gladia",
]);

const TTS_BLOCKS = ["minimax", "elevenlabs", "openai", "custom"];
const STT_BLOCKS = ["browser", "deepgram", "openai", "custom"];

// =============================================================================
// Reading help
// =============================================================================

function raw(value: unknown): Raw {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Raw
    : {};
}

function list(value: unknown): Raw[] {
  return Array.isArray(value)
    ? value.filter((v) => v && typeof v === "object") as Raw[]
    : [];
}

function pick(value: Raw, keys: string[]): Raw {
  const out: Raw = {};
  for (const key of keys) {
    if (value[key] !== undefined) out[key] = value[key];
  }
  return out;
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function idOf(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** Whether an audio settings file still holds the first shape (a `source`
 * pick and its hookups) rather than `{ listener, retentionDays }`. */
export function isLegacyAudioSettings(audioRaw: Raw | undefined): boolean {
  return !!audioRaw && !("listener" in audioRaw);
}

// =============================================================================
// The audio settings
// =============================================================================

/**
 * The current audio settings for a file saved in the first shape, without
 * the voice split's id map: a hookup keeps its id, and a pick that pointed
 * at a voice profile or a captioner has no counterpart and comes out unset.
 * Null when there is nothing to convert.
 */
export function splitLegacyAudioSettings(
  audioRaw: Raw | undefined,
): SplitAudioSettings | null {
  if (!audioRaw || !isLegacyAudioSettings(audioRaw)) return null;
  const source = raw(audioRaw.source);
  const id = idOf(source.id);
  const listener: SplitListener = source.kind === "hookup" && id
    ? { kind: "listening", id }
    : { kind: "none" };
  return {
    listener,
    retentionDays: num(audioRaw.retentionDays, 7),
  };
}

// =============================================================================
// The voice split
// =============================================================================

/**
 * Split a bundled-profiles voice settings file. `audioRaw` is the first-shape
 * audio settings when one exists (its hookups become listening profiles and
 * its pick is carried over); `captionersRaw` is the image generation
 * settings, or its `captioners` array, for captioners that were ticked to
 * describe audio.
 */
export function splitLegacyVoiceSettings(
  voiceRaw: Raw | undefined,
  audioRaw: Raw | undefined = undefined,
  captionersRaw: unknown = undefined,
): VoiceSplit {
  const profiles = list(voiceRaw?.profiles);

  const voices: Raw[] = [];
  const voiceIds = new Set<string>();
  const listening: Raw[] = [];
  const listeningBySignature = new Map<string, string>();
  const listeningIds = new Set<string>();
  const listeningNames = new Set<string>();
  /** Old profile id → the listening profile split from it. */
  const listeningOfProfile = new Map<string, string>();

  for (const profile of profiles) {
    const id = idOf(profile.id) ?? crypto.randomUUID();
    const providers = raw(profile.providerSettings);
    const tts = raw(providers.tts);
    const stt = raw(providers.stt);

    // A speech engine that was never set up (the untouched default) is not
    // a voice; anything the person configured is.
    const untouchedTts = (tts.provider ?? "openai") === "openai" &&
      tts.openai === undefined;
    if (providers.tts && !untouchedTts) {
      voices.push({
        id,
        name: profile.name ?? "Unnamed voice",
        description: profile.description ?? "",
        provider: tts.provider ?? "openai",
        settings: pick(tts, TTS_BLOCKS),
        pronunciation: list(profile.pronunciation),
        ttsKeepAliveDays: num(profile.ttsKeepAliveDays, 0),
        ...(profile.lastKeepAlive !== undefined
          ? { lastKeepAlive: profile.lastKeepAlive }
          : {}),
        voiceEffect: profile.voiceEffect ?? "none",
        ...(profile.ttsVocalEmotes !== undefined
          ? { ttsVocalEmotes: bool(profile.ttsVocalEmotes, false) }
          : {}),
        ...(profile.ttsPassEmojis !== undefined
          ? { ttsPassEmojis: bool(profile.ttsPassEmojis, false) }
          : {}),
      });
      voiceIds.add(id);
    }

    // Identical hearing configurations (two profiles over the browser's
    // own recognition, say) become one listening profile.
    const provider = typeof stt.provider === "string" && stt.provider
      ? stt.provider
      : "browser";
    const settings = pick(stt, STT_BLOCKS);
    const corrections = list(profile.sttCorrections);
    const languages = Array.isArray(profile.sttLanguages)
      ? profile.sttLanguages.filter((v): v is string => typeof v === "string")
      : undefined;
    const signature = JSON.stringify({
      provider,
      settings,
      corrections,
      languages,
    });
    const existing = listeningBySignature.get(signature);
    if (existing) {
      listeningOfProfile.set(id, existing);
      continue;
    }
    const listeningId = `${id}-listening`;
    const base = LISTENING_LABELS[provider] ?? provider;
    const name = listeningNames.has(base)
      ? `${base} — ${profile.name ?? "voice"}`
      : base;
    listening.push({
      id: listeningId,
      name,
      description: "",
      provider,
      settings,
      corrections,
      ...(languages && languages.length ? { languages } : {}),
    });
    listeningBySignature.set(signature, listeningId);
    listeningIds.add(listeningId);
    listeningNames.add(name);
    listeningOfProfile.set(id, listeningId);
  }

  // Calls take what calls used before: the profile the old chain picked.
  const picked = profiles.find((p) => p.id === voiceRaw?.activeProfileId) ??
    profiles.find((p) => p.enabled !== false) ??
    profiles[0];
  const firstVoice = voices[0]?.id;
  const firstListening = listening[0]?.id;
  const pickedId = picked ? idOf(picked.id) ?? "" : "";
  const calls: Raw = {
    voiceId: voiceIds.has(pickedId) ? pickedId : firstVoice ?? null,
    listeningId: listeningOfProfile.get(pickedId) ?? firstListening ?? null,
    contextWindowSize: num(picked?.contextWindowSize, 64000),
    vadThreshold: num(picked?.vadThreshold, 0.5),
    endOfTurnSilence: num(picked?.endOfTurnSilence, 1.5),
    phraseDebounceMs: num(picked?.phraseDebounceMs, 1200),
    sttDebug: bool(picked?.sttDebug, false),
    idleTimeoutSeconds: num(picked?.idleTimeoutSeconds, 300),
    disableReasoning: bool(picked?.disableReasoning, true),
    customInstructions: typeof picked?.customInstructions === "string"
      ? picked.customInstructions
      : "",
  };

  // The first audio-clips shape: its hookups are listening profiles.
  const addService = (entry: Raw) => {
    const id = idOf(entry.id);
    const provider = idOf(entry.provider);
    if (!id || !provider || listeningIds.has(id)) return;
    listeningIds.add(id);
    const name = idOf(entry.name) || LISTENING_LABELS[provider] || provider;
    listening.push({
      id,
      name,
      description: "",
      provider,
      settings: {
        [provider]: {
          ...(entry.apiKey !== undefined ? { apiKey: entry.apiKey } : {}),
          ...(idOf(entry.language) ? { language: entry.language } : {}),
        },
      },
      corrections: [],
    });
  };
  for (const hookup of list(raw(audioRaw).hookups)) {
    if (HOOKUP_PROVIDERS.has(idOf(hookup.provider) ?? "")) addService(hookup);
  }

  // A captioning profile that was ticked to describe audio, when it is a
  // Gemini one, becomes a Gemini listening profile.
  const captioners = list(
    Array.isArray(captionersRaw)
      ? captionersRaw
      : raw(captionersRaw).captioners,
  );
  for (const captioner of captioners) {
    const captionerId = idOf(captioner.id);
    const gemini = raw(raw(captioner.settings).gemini);
    const listeningId = captionerId ? `captioner-${captionerId}` : "";
    if (
      !listeningId || listeningIds.has(listeningId) ||
      captioner.provider !== "gemini" ||
      raw(captioner.describes).audio !== true || gemini.apiKey === undefined
    ) continue;
    listeningIds.add(listeningId);
    listening.push({
      id: listeningId,
      name: idOf(captioner.name) ?? LISTENING_LABELS.gemini,
      description: "",
      provider: "gemini",
      settings: {
        gemini: { apiKey: gemini.apiKey, model: gemini.model ?? "" },
      },
      corrections: [],
    });
  }

  // The old clip pick, on the new ids.
  let audio: SplitAudioSettings | null = null;
  if (audioRaw && isLegacyAudioSettings(audioRaw)) {
    const source = raw(audioRaw.source);
    const sourceId = idOf(source.id) ?? "";
    let listener: SplitListener = { kind: "none" };
    if (source.kind === "hookup" && listeningIds.has(sourceId)) {
      listener = { kind: "listening", id: sourceId };
    } else if (source.kind === "voice-profile") {
      const mapped = listeningOfProfile.get(sourceId);
      if (mapped) listener = { kind: "listening", id: mapped };
    } else if (
      source.kind === "captioner" && listeningIds.has(`captioner-${sourceId}`)
    ) {
      listener = { kind: "listening", id: `captioner-${sourceId}` };
    }
    audio = { listener, retentionDays: num(audioRaw.retentionDays, 7) };
  }

  // The debug switch used to sit on a profile; when the top level never
  // set it, a profile that had it on still turns it on.
  const top: Raw = {};
  if (
    voiceRaw?.voiceChatDebug === undefined &&
    profiles.some((p) =>
      p.voiceChatDebug === true || p.micPermissionDebug === true
    )
  ) {
    top.voiceChatDebug = true;
  }
  // Push-to-talk is a per-call switch now; an old file's flag is dropped.
  return { voices, listening, calls, audio, top };
}
