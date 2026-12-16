/**
 * Voice settings — the voices, the listening services, and what a call or a
 * clip uses (Settings > Audio: Profiles / Calls / Clips).
 *
 * Saved at `.psycheros/voice-settings.json` in the split shape (`format: 2`):
 * a voice is one speech service; a listening profile is one service that
 * turns sound into words; the Calls and Clips tabs each say which ones they
 * use. A live call still receives ONE `VoiceProfile` — composed here at read
 * time from those picks — so the call pipeline never sees the split. A file
 * saved in the old bundled shape is split by `voice-migration.ts` on load.
 */

import { dirname } from "@std/path";
import { maskApiKey } from "./settings.ts";
import {
  audioSettingsPath,
  imageGenSettingsPath,
  isLegacyAudioSettings,
  LISTENING_LABELS,
  type SplitAudioSettings,
  splitLegacyAudioSettings,
  splitLegacyVoiceSettings,
  TTS_LABELS,
  voiceSettingsPath,
} from "./voice-migration.ts";

// =============================================================================
// Provider Types
// =============================================================================

export type VoiceTTSProvider = "minimax" | "elevenlabs" | "openai" | "custom";

/** Listening that can run inside a live call. */
export type CallSTTProvider =
  | "browser"
  | "deepgram"
  | "openai"
  | "custom"
  | "elevenlabs";

/** Every service that turns sound into words. The last five take a whole
 * recording and answer afterwards, so they are for clips, not calls. */
export type ServiceListenProvider =
  | "inworld"
  | "speechmatics"
  | "assemblyai"
  | "gladia";

export type VoiceSTTProvider =
  | CallSTTProvider
  | "gemini"
  | ServiceListenProvider;

// =============================================================================
// Provider Settings
// =============================================================================

export interface MinimaxTTSSettings {
  apiKey: string;
  groupId: string;
  voiceId: string;
  model?: string;
}

export interface ElevenLabsTTSSettings {
  apiKey: string;
  voiceId: string;
  model: string;
}

export interface OpenAITTSSettings {
  apiKey: string;
  baseUrl: string;
  voice: string;
  model: string;
  /**
   * Sample rate (Hz) the server emits for raw PCM responses. Raw PCM has
   * no in-band rate metadata; when the server sends no Content-Type
   * `rate=` hint, this overrides the 24000 Hz default. Ignored for
   * WAV/MP3 responses (rate is read from the file).
   */
  pcmSampleRate?: number;
}

// Custom OpenAI-compatible TTS (Kokoro, Chatterbox, NeuTTS, local TTS
// servers, etc.). Point baseUrl at any server that speaks the OpenAI
// `/audio/speech` shape.
export interface CustomTTSSettings {
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** Voice id for servers that use one. Omitted from the request when
   * blank — servers like Breeze TTS 2 have no voice parameter (voices
   * come from prompt instructions or reference audio) and may reject
   * unknown fields. */
  voice?: string;
  pcmSampleRate?: number;
}

/**
 * Browser-native STT via the Web Speech API (`SpeechRecognition` /
 * `webkitSpeechRecognition`). Runs entirely in the browser — the daemon
 * receives transcribed text, never audio. No API key, no server-side
 * call. It listens to the live microphone during a call and cannot be
 * handed a recording.
 */
export interface BrowserSTTSettings {
  /** BCP-47 language code (e.g. "en-US"), empty for browser default */
  language?: string;
}

export interface DeepgramSTTSettings {
  apiKey: string;
  model: string;
  language: string;
}

export interface OpenAISTTSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  /** Optional BCP-47 language code for the OpenAI Whisper API */
  language?: string;
}

// Custom OpenAI-compatible STT (e.g. local Whisper HTTP server, remote
// Whisper endpoint): any server that speaks the OpenAI
// `/audio/transcriptions` shape — an audio file and a model.
export interface CustomSTTSettings {
  /** The full URL of the server's transcription endpoint, called exactly
   *  as saved — nothing is appended to it. */
  endpoint: string;
  apiKey?: string;
  model: string;
  language?: string;
}

/** ElevenLabs speech-to-text (Scribe): a recording in, the words out. */
export interface ElevenLabsListenSettings {
  apiKey: string;
  /** The Scribe model the recording is sent with, e.g. `scribe_v2`. */
  model: string;
  /** ISO language code; omitted, the language is detected per recording. */
  language?: string;
}

/** Google Gemini reading a recording: the words and how they sounded. */
export interface GeminiListenSettings {
  apiKey: string;
  model: string;
}

/** A transcription service that returns more than words (Inworld,
 * Speechmatics, AssemblyAI, Gladia). */
export interface ServiceListenSettings {
  apiKey: string;
  /** ISO language hint; blank lets the service detect. */
  language?: string;
}

// =============================================================================
// Pronunciation & Audio Effects
// =============================================================================

export interface PronunciationEntry {
  /** The word or phrase as it appears in text */
  written: string;
  /** Phonetic spelling for TTS (e.g. "sy-KEH-ros" for "Psycheros") */
  spoken: string;
}

/**
 * STT correction entry. Maps a common misrecognition to the correct
 * spelling. Applied as post-processing on STT output before the LLM
 * sees it. Useful for proper nouns that Whisper/Deepgram consistently
 * mishear (e.g. "sih keh ros" → "Psycheros").
 */
export interface STTCorrectionEntry {
  /** The text as the STT model tends to transcribe it */
  misheard: string;
  /** The correct spelling to substitute */
  correct: string;
}

export type AudioEffectType = "gain" | "equalizer" | "reverb" | "compressor";

export interface AudioEffect {
  id: string;
  name: string;
  type: AudioEffectType;
  params: Record<string, number>;
  enabled: boolean;
}

export type VoiceEffectType =
  | "none"
  | "comms"
  | "robot"
  | "telephone"
  | "deep"
  | "cavern";

// =============================================================================
// The runtime profile a call receives (composed — never saved)
// =============================================================================

export interface VoiceProviderSettings {
  tts: {
    provider: VoiceTTSProvider;
    minimax?: MinimaxTTSSettings;
    elevenlabs?: ElevenLabsTTSSettings;
    openai?: OpenAITTSSettings;
    custom?: CustomTTSSettings;
  };
  stt: {
    provider: CallSTTProvider;
    browser?: BrowserSTTSettings;
    deepgram?: DeepgramSTTSettings;
    openai?: OpenAISTTSettings;
    custom?: CustomSTTSettings;
    elevenlabs?: ElevenLabsListenSettings;
  };
}

/**
 * What a live call runs on. Composed at read time from a voice, a
 * call-capable listening profile and the call settings (`composeCallProfile`)
 * — never saved. The pipeline, the session manager, `streamTTS`,
 * `transcribe` and the call view all take this one object.
 */
export interface VoiceProfile {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  providerSettings: VoiceProviderSettings;
  pronunciation: PronunciationEntry[];
  /** STT corrections — applied to recognized text before the LLM sees it */
  sttCorrections: STTCorrectionEntry[];
  /**
   * Conversation languages (ISO codes, e.g. ["en", "vi"]) for multilingual
   * households. First entry is the default; the rest become switchable
   * mid-call from the action drawer's Voice row. "auto" is allowed —
   * Whisper-family providers then auto-detect per utterance (Deepgram
   * defaults to English when the language is omitted). Empty/undefined =
   * the provider's own language setting, no switching.
   */
  sttLanguages?: string[];
  customInstructions: string;
  audioEffects: AudioEffect[];
  /** Rolling context window size for voice mode in tokens (default 64000) */
  contextWindowSize: number;
  /**
   * Speech-detection sensitivity 0.0–1.0 (default 0.5). Higher = less
   * sensitive: the mic must be louder before a sound counts as the user
   * speaking. Feeds the browser silence detector (server-side STT modes)
   * as an RMS gate — 0.5 maps to ~0.0525 RMS, above a typical room's
   * ambient noise. Not the pause length (that's endOfTurnSilence).
   */
  vadThreshold: number;
  /** Idle timeout in seconds before session auto-ends (default 300) */
  idleTimeoutSeconds: number;
  /** TTS keep-alive interval in days (0 = disabled, default 0). Prevents voice deletion on providers like Minimax. */
  ttsKeepAliveDays: number;
  /** Last keep-alive timestamp (ISO string). Updated automatically by the scheduler. */
  lastKeepAlive?: string;
  /**
   * Push-to-talk mode. Not a per-call setting any more (the browser sends
   * `pttMode` per session); always false on a composed profile.
   */
  pushToTalk: boolean;
  /**
   * Disable LLM reasoning/thinking tokens for calls (default true).
   * Saves latency and tokens on providers that support it — important for
   * voice where every second of wait is felt. Passed to the LLM client as
   * `thinkingEnabled: !disableReasoning`.
   */
  disableReasoning: boolean;
  /** Seconds of silence before ending user's turn (default 1.5). Higher = more tolerant of pauses. */
  endOfTurnSilence: number;
  /**
   * Browser STT phrase debounce in milliseconds (default 1200). Chrome
   * Android fires a "final" SpeechRecognition result at every natural
   * phrase pause; this batches consecutive finals into one utterance
   * before sending. Only used by browser STT — server-side STT modes
   * have their own turn endpointing via the VAD silence detector.
   */
  phraseDebounceMs: number;
  /**
   * Show diagnostic toasts for browser STT events during voice calls
   * (default false).
   */
  sttDebug: boolean;
  /**
   * Voice effect preset applied to TTS playback. "none" = clean playback.
   * All presets use cheap Web Audio nodes (filters, delays) — negligible
   * CPU overhead. Designed to "embrace the synthetic" character of budget
   * TTS rather than trying to make it sound human.
   */
  voiceEffect: VoiceEffectType;
  /**
   * Convert asterisk-wrapped VOCAL SOUND actions (*laughs*, *sighs*) to
   * bracket tags for TTS providers that perform them (ElevenLabs v3+,
   * MiniMax speech-2.8+, Chatterbox, Omnivoice). Vocabulary-gated —
   * narration-length and non-vocal actions keep their long-standing
   * spoken-words treatment. Default false (Kokoro, speech-02, etc. have
   * no tag support). Bracket tags already written by the entity always
   * pass through regardless.
   */
  ttsVocalEmotes?: boolean;
  /**
   * Pass emoji through to TTS (default false = strip). Most engines
   * ignore emoji, some read their names, local models can garble; only
   * enable for a provider documented to use them for emotion control.
   */
  ttsPassEmojis?: boolean;
}

// =============================================================================
// What is saved: voices, listening, call settings
// =============================================================================

/** A voice: one speech service, and how the entity sounds through it. */
export interface TtsProfile {
  id: string;
  name: string;
  description: string;
  provider: VoiceTTSProvider;
  settings: {
    minimax?: MinimaxTTSSettings;
    elevenlabs?: ElevenLabsTTSSettings;
    openai?: OpenAITTSSettings;
    custom?: CustomTTSSettings;
  };
  pronunciation: PronunciationEntry[];
  /** Keep-alive interval in days (0 = off). Prevents voice deletion on providers like Minimax. */
  ttsKeepAliveDays: number;
  /** Last keep-alive timestamp (ISO string). Written by the scheduler. */
  lastKeepAlive?: string;
  voiceEffect: VoiceEffectType;
  ttsVocalEmotes?: boolean;
  ttsPassEmojis?: boolean;
}

/**
 * A listening profile: one service that turns sound into words. The same
 * list holds a call's transcription and a clip's describing service —
 * which of the two a profile can do is a fact about its provider
 * (`LISTENING_PROVIDERS`).
 */
export interface SttProfile {
  id: string;
  name: string;
  description: string;
  provider: VoiceSTTProvider;
  settings: {
    browser?: BrowserSTTSettings;
    deepgram?: DeepgramSTTSettings;
    openai?: OpenAISTTSettings;
    custom?: CustomSTTSettings;
    elevenlabs?: ElevenLabsListenSettings;
    gemini?: GeminiListenSettings;
    inworld?: ServiceListenSettings;
    speechmatics?: ServiceListenSettings;
    assemblyai?: ServiceListenSettings;
    gladia?: ServiceListenSettings;
  };
  /** Applied to what the service hears before the entity reads it. */
  corrections: STTCorrectionEntry[];
  /** Conversation languages for calls (see `VoiceProfile.sttLanguages`). */
  languages?: string[];
}

/** What a call uses, and how it behaves. One set — not per voice. */
export interface CallSettings {
  voiceId: string | null;
  listeningId: string | null;
  /** Rolling context window size for calls in tokens (default 64000) */
  contextWindowSize: number;
  /** Speech-detection sensitivity 0.0–1.0 (default 0.5). */
  vadThreshold: number;
  /** Seconds of silence before ending the user's turn (default 1.5). */
  endOfTurnSilence: number;
  /** Browser listening phrase debounce in milliseconds (default 1200). */
  phraseDebounceMs: number;
  /** Diagnostic toasts for browser listening events during calls. */
  sttDebug: boolean;
  /** Idle timeout in seconds before a call auto-ends (default 300). */
  idleTimeoutSeconds: number;
  /** Disable LLM reasoning tokens for calls (default true). */
  disableReasoning: boolean;
  /** Words added to every call's context. */
  customInstructions: string;
}

export interface VoiceSettings {
  format: 2;
  /** Master feature flag — when false, voice calls are disabled */
  enabled: boolean;
  voices: TtsProfile[];
  listening: SttProfile[];
  calls: CallSettings;
  /** The voice the entity's audio clips are spoken in — the Clips tab's
   * pick. Null means the one calls use. */
  clipVoiceId: string | null;
  /**
   * Key bindings that trigger push-to-talk hold/release. Each entry is a
   * KeyboardEvent.code (e.g., "Space", "KeyV", "MediaPlayPause") or a
   * mouse button reference ("Mouse3" for back, "Mouse4" for forward).
   */
  pttKeys: string[];
  /**
   * Global enable for live camera frames in voice calls (default false).
   * When true, the voice overlay gains a per-call camera button: while
   * lit, a camera frame rides each spoken utterance to the entity.
   * Frames are one-and-done — never written to chat attachments or the
   * gallery. Per-call camera state lives in the browser only.
   */
  cameraFramesEnabled: boolean;
  /**
   * Captioner profile used for live video-call frames (default null =
   * follow the active captioner). A named profile here feeds ONLY the
   * voice frame path.
   */
  cameraFramesCaptionerId: string | null;
  /**
   * Show the diagnostic log for the voice call pipeline (default false).
   * Output goes to the "Debug" section of the Calls tab.
   */
  voiceChatDebug: boolean;
}

// =============================================================================
// Defaults
// =============================================================================

export const DEFAULT_CALL_SETTINGS: CallSettings = {
  voiceId: null,
  listeningId: null,
  contextWindowSize: 64000,
  vadThreshold: 0.5,
  endOfTurnSilence: 1.5,
  phraseDebounceMs: 1200,
  sttDebug: false,
  idleTimeoutSeconds: 300,
  disableReasoning: true,
  customInstructions: "",
};

export function getDefaultVoiceSettings(): VoiceSettings {
  return {
    format: 2,
    enabled: false,
    voices: [],
    listening: [],
    calls: { ...DEFAULT_CALL_SETTINGS },
    clipVoiceId: null,
    pttKeys: ["Space"],
    cameraFramesEnabled: false,
    cameraFramesCaptionerId: null,
    voiceChatDebug: false,
  };
}

// =============================================================================
// Providers
// =============================================================================

/** What each listening provider is and can do — the one table. */
export const LISTENING_PROVIDERS: Record<
  VoiceSTTProvider,
  { label: string; calls: boolean; wordsOnly: boolean }
> = {
  browser: {
    label: LISTENING_LABELS.browser,
    calls: true,
    wordsOnly: true,
  },
  deepgram: { label: LISTENING_LABELS.deepgram, calls: true, wordsOnly: true },
  openai: { label: LISTENING_LABELS.openai, calls: true, wordsOnly: true },
  custom: { label: LISTENING_LABELS.custom, calls: true, wordsOnly: true },
  elevenlabs: {
    label: LISTENING_LABELS.elevenlabs,
    calls: true,
    wordsOnly: true,
  },
  gemini: { label: LISTENING_LABELS.gemini, calls: false, wordsOnly: false },
  inworld: { label: LISTENING_LABELS.inworld, calls: false, wordsOnly: false },
  speechmatics: {
    label: LISTENING_LABELS.speechmatics,
    calls: false,
    wordsOnly: false,
  },
  assemblyai: {
    label: LISTENING_LABELS.assemblyai,
    calls: false,
    wordsOnly: false,
  },
  gladia: { label: LISTENING_LABELS.gladia, calls: false, wordsOnly: false },
};

export const TTS_PROVIDERS: Record<VoiceTTSProvider, string> = {
  minimax: TTS_LABELS.minimax,
  elevenlabs: TTS_LABELS.elevenlabs,
  openai: TTS_LABELS.openai,
  custom: TTS_LABELS.custom,
};

/** Whether a listening profile can run inside a live call. */
export function listeningCanCall(profile: SttProfile): boolean {
  return LISTENING_PROVIDERS[profile.provider]?.calls ?? false;
}

/** Whether a listening profile can be handed a recording. The browser's
 * own recognition only hears the live microphone. */
export function listeningHearsClips(profile: SttProfile): boolean {
  return profile.provider !== "browser";
}

/** Whether a listening profile returns words only, rather than words and
 * how they sounded. */
export function listeningWordsOnly(profile: SttProfile): boolean {
  return LISTENING_PROVIDERS[profile.provider]?.wordsOnly ?? true;
}

/** Whether a voice has what a speech request needs. The provider name
 * alone is filled in on a fresh install and says nothing. */
export function ttsConfigured(
  voice: TtsProfile | undefined,
): voice is TtsProfile {
  switch (voice?.provider) {
    case "minimax":
      return !!voice.settings.minimax;
    case "elevenlabs":
      return !!voice.settings.elevenlabs;
    case "openai":
      return !!voice.settings.openai?.baseUrl;
    case "custom":
      return !!voice.settings.custom?.baseUrl;
    default:
      return false;
  }
}

/** Whether a listening profile has what its service needs. */
export function listeningConfigured(profile: SttProfile | undefined): boolean {
  if (!profile) return false;
  switch (profile.provider) {
    case "browser":
      return true;
    case "deepgram":
      return !!profile.settings.deepgram?.apiKey;
    case "openai":
      return !!profile.settings.openai?.baseUrl;
    case "custom":
      return !!profile.settings.custom?.endpoint;
    case "elevenlabs":
      return !!profile.settings.elevenlabs?.apiKey;
    case "gemini":
      return !!profile.settings.gemini?.apiKey;
    case "inworld":
    case "speechmatics":
    case "assemblyai":
    case "gladia":
      return !!profile.settings[profile.provider]?.apiKey;
  }
}

// =============================================================================
// Normalisation
// =============================================================================

function listOf(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((entry) => entry && typeof entry === "object") as Array<
      Record<string, unknown>
    >
    : [];
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** A voice as saved, with every field present. */
export function normalizeVoice(voice: Partial<TtsProfile>): TtsProfile {
  return {
    id: voice.id || crypto.randomUUID(),
    name: voice.name?.trim() || "Unnamed voice",
    description: voice.description ?? "",
    provider: voice.provider && voice.provider in TTS_PROVIDERS
      ? voice.provider
      : "openai",
    settings: voice.settings ?? {},
    pronunciation: Array.isArray(voice.pronunciation)
      ? voice.pronunciation
      : [],
    ttsKeepAliveDays: numberOr(voice.ttsKeepAliveDays, 0),
    ...(voice.lastKeepAlive !== undefined
      ? { lastKeepAlive: voice.lastKeepAlive }
      : {}),
    voiceEffect: (voice.voiceEffect as VoiceEffectType | undefined) ?? "none",
    ...(voice.ttsVocalEmotes === undefined
      ? {}
      : { ttsVocalEmotes: voice.ttsVocalEmotes }),
    ...(voice.ttsPassEmojis === undefined
      ? {}
      : { ttsPassEmojis: voice.ttsPassEmojis }),
  };
}

/** A listening profile as saved, with every field present. */
/**
 * The Custom listening address is the full endpoint since 2026-12-16. A
 * profile saved before then holds the server's base URL under `baseUrl`,
 * to which `/audio/transcriptions` was appended; it is converted here, on
 * every load, so an old file keeps working and the next save writes the
 * new shape. A pasted full endpoint was always accepted and still is.
 */
function withCustomSttEndpoint(
  settings: Partial<SttProfile["settings"]>,
): Partial<SttProfile["settings"]> {
  const custom = settings.custom as
    | (CustomSTTSettings & { baseUrl?: string })
    | undefined;
  if (!custom) return settings;
  const { baseUrl, ...rest } = custom;
  if (rest.endpoint || !baseUrl) return { ...settings, custom: rest };
  const endpoint = baseUrl.trim().replace(/\/+$/, "")
    .replace(/\/audio\/transcriptions\/?$/i, "") + "/audio/transcriptions";
  return { ...settings, custom: { ...rest, endpoint } };
}

export function normalizeListening(
  profile: Partial<SttProfile>,
): SttProfile {
  return {
    id: profile.id || crypto.randomUUID(),
    name: profile.name?.trim() || "Unnamed listening service",
    description: profile.description ?? "",
    provider: profile.provider && profile.provider in LISTENING_PROVIDERS
      ? profile.provider
      : "browser",
    settings: withCustomSttEndpoint(
      profile.settings ?? {},
    ) as SttProfile["settings"],
    corrections: Array.isArray(profile.corrections) ? profile.corrections : [],
    ...(profile.languages && profile.languages.length
      ? { languages: profile.languages }
      : {}),
  };
}

export function normalizeCalls(calls: Partial<CallSettings>): CallSettings {
  return {
    voiceId: calls.voiceId || null,
    listeningId: calls.listeningId || null,
    contextWindowSize: numberOr(calls.contextWindowSize, 64000),
    vadThreshold: numberOr(calls.vadThreshold, 0.5),
    endOfTurnSilence: numberOr(calls.endOfTurnSilence, 1.5),
    phraseDebounceMs: numberOr(calls.phraseDebounceMs, 1200),
    sttDebug: booleanOr(calls.sttDebug, false),
    idleTimeoutSeconds: numberOr(calls.idleTimeoutSeconds, 300),
    disableReasoning: booleanOr(calls.disableReasoning, true),
    customInstructions: typeof calls.customInstructions === "string"
      ? calls.customInstructions
      : "",
  };
}

function normalizeSaved(raw: Record<string, unknown>): VoiceSettings {
  const defaults = getDefaultVoiceSettings();
  return {
    format: 2,
    enabled: booleanOr(raw.enabled, defaults.enabled),
    voices: listOf(raw.voices).map((voice) => normalizeVoice(voice)),
    listening: listOf(raw.listening).map((p) => normalizeListening(p)),
    calls: normalizeCalls(
      raw.calls && typeof raw.calls === "object"
        ? raw.calls as Partial<CallSettings>
        : {},
    ),
    pttKeys: Array.isArray(raw.pttKeys)
      ? raw.pttKeys.filter((key): key is string => typeof key === "string")
      : defaults.pttKeys,
    cameraFramesEnabled: booleanOr(
      raw.cameraFramesEnabled,
      defaults.cameraFramesEnabled,
    ),
    cameraFramesCaptionerId: typeof raw.cameraFramesCaptionerId === "string" &&
        raw.cameraFramesCaptionerId
      ? raw.cameraFramesCaptionerId
      : null,
    clipVoiceId: typeof raw.clipVoiceId === "string" && raw.clipVoiceId
      ? raw.clipVoiceId
      : null,
    voiceChatDebug: booleanOr(raw.voiceChatDebug, defaults.voiceChatDebug),
  };
}

/**
 * Apply defaults to a runtime profile, filling in any field the caller
 * left out. Keeps composed profiles forward-compatible when new fields
 * are added.
 */
export function normalizeVoiceProfile(
  profile: Partial<VoiceProfile>,
): VoiceProfile {
  return {
    id: profile.id ?? crypto.randomUUID(),
    name: profile.name ?? "Unnamed profile",
    description: profile.description ?? "",
    enabled: profile.enabled ?? true,
    providerSettings: profile.providerSettings ?? {
      tts: { provider: "openai" },
      stt: { provider: "browser" },
    },
    pronunciation: profile.pronunciation ?? [],
    sttCorrections: profile.sttCorrections ?? [],
    sttLanguages: profile.sttLanguages ?? [],
    customInstructions: profile.customInstructions ?? "",
    audioEffects: profile.audioEffects ?? [],
    contextWindowSize: numberOr(profile.contextWindowSize, 64000),
    vadThreshold: numberOr(profile.vadThreshold, 0.5),
    idleTimeoutSeconds: numberOr(profile.idleTimeoutSeconds, 300),
    ttsKeepAliveDays: numberOr(profile.ttsKeepAliveDays, 0),
    lastKeepAlive: profile.lastKeepAlive,
    pushToTalk: profile.pushToTalk ?? false,
    disableReasoning: profile.disableReasoning ?? true,
    endOfTurnSilence: numberOr(profile.endOfTurnSilence, 1.5),
    phraseDebounceMs: numberOr(profile.phraseDebounceMs, 1200),
    sttDebug: profile.sttDebug ?? false,
    voiceEffect: (profile.voiceEffect as VoiceEffectType | undefined) ?? "none",
    ttsVocalEmotes: profile.ttsVocalEmotes,
    ttsPassEmojis: profile.ttsPassEmojis,
  };
}

// =============================================================================
// Composition — what a call, a clip or a test runs on
// =============================================================================

/** The voice calls use: the one the Calls tab names, else the first. */
export function callVoice(
  settings: VoiceSettings | undefined,
): TtsProfile | undefined {
  if (!settings) return undefined;
  return settings.voices.find((voice) => voice.id === settings.calls.voiceId) ??
    settings.voices[0];
}

/** The voice the entity's audio clips are spoken in: the Clips tab's pick,
 * else the one calls use. A pick whose voice is gone falls back the same
 * way. */
export function clipVoice(
  settings: VoiceSettings | undefined,
): TtsProfile | undefined {
  if (!settings) return undefined;
  return settings.voices.find((voice) => voice.id === settings.clipVoiceId) ??
    callVoice(settings);
}

/** The listening a call uses: the call-capable profile the Calls tab
 * names, else the first call-capable one. */
export function callListening(
  settings: VoiceSettings | undefined,
): SttProfile | undefined {
  if (!settings) return undefined;
  const capable = settings.listening.filter(listeningCanCall);
  return capable.find((p) => p.id === settings.calls.listeningId) ?? capable[0];
}

/** The one profile a live call runs on. Undefined when there is no voice
 * or nothing that can listen in a call. */
export function composeCallProfile(
  settings: VoiceSettings | undefined,
): VoiceProfile | undefined {
  const voice = callVoice(settings);
  const hearing = callListening(settings);
  if (!voice || !hearing || !settings) return undefined;
  const calls = settings.calls;
  return normalizeVoiceProfile({
    id: voice.id,
    name: voice.name,
    description: voice.description,
    providerSettings: {
      tts: { provider: voice.provider, ...voice.settings },
      stt: {
        provider: hearing.provider as CallSTTProvider,
        ...hearing.settings,
      },
    },
    pronunciation: voice.pronunciation,
    sttCorrections: hearing.corrections,
    sttLanguages: hearing.languages,
    ttsKeepAliveDays: voice.ttsKeepAliveDays,
    lastKeepAlive: voice.lastKeepAlive,
    voiceEffect: voice.voiceEffect,
    ttsVocalEmotes: voice.ttsVocalEmotes,
    ttsPassEmojis: voice.ttsPassEmojis,
    contextWindowSize: calls.contextWindowSize,
    vadThreshold: calls.vadThreshold,
    endOfTurnSilence: calls.endOfTurnSilence,
    phraseDebounceMs: calls.phraseDebounceMs,
    sttDebug: calls.sttDebug,
    idleTimeoutSeconds: calls.idleTimeoutSeconds,
    disableReasoning: calls.disableReasoning,
    customInstructions: calls.customInstructions,
  });
}

/** A voice on its own, for anything that only speaks: read-aloud, the
 * Test button, keep-alive, the entity's clips. */
export function ttsOnly(voice: TtsProfile): VoiceProfile {
  return normalizeVoiceProfile({
    id: voice.id,
    name: voice.name,
    description: voice.description,
    providerSettings: {
      tts: { provider: voice.provider, ...voice.settings },
      stt: { provider: "browser" },
    },
    pronunciation: voice.pronunciation,
    ttsKeepAliveDays: voice.ttsKeepAliveDays,
    lastKeepAlive: voice.lastKeepAlive,
    voiceEffect: voice.voiceEffect,
    ttsVocalEmotes: voice.ttsVocalEmotes,
    ttsPassEmojis: voice.ttsPassEmojis,
  });
}

/** A call-capable listening profile on its own, for `transcribe()`. The
 * clip-only services are dispatched on the profile itself — `transcribe()`
 * knows only the call-capable providers. */
export function sttOnly(profile: SttProfile): VoiceProfile {
  if (!listeningCanCall(profile)) {
    throw new Error(`${profile.provider} cannot be used for transcription.`);
  }
  return normalizeVoiceProfile({
    id: profile.id,
    name: profile.name,
    description: profile.description,
    providerSettings: {
      tts: { provider: "openai" },
      stt: {
        provider: profile.provider as CallSTTProvider,
        ...profile.settings,
      },
    },
    sttCorrections: profile.corrections,
    sttLanguages: profile.languages,
  });
}

// =============================================================================
// Masked keys
// =============================================================================

/** Mask marker used in masked API key display. U+2022 (BULLET) repeated. */
export const API_KEY_MASK = "••••••••";

/** True if the value looks like a masked API key (contains the mask marker). */
export function isMaskedApiKey(value: string | undefined | null): boolean {
  return !!value && value.includes("••••");
}

/** Every `apiKey` string in a structure, masked for the page. */
function maskKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(maskKeys) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (
      const [key, entry] of Object.entries(value as Record<string, unknown>)
    ) {
      out[key] = key === "apiKey" && typeof entry === "string" && entry
        ? maskApiKey(entry)
        : maskKeys(entry);
    }
    return out as T;
  }
  return value;
}

/** Settings with every API key masked, for the page and the API. */
export function maskVoiceSettings(settings: VoiceSettings): VoiceSettings {
  return maskKeys(settings);
}

/** The paths of `apiKey` fields that arrive masked. A profile that is new
 * cannot bring a masked key: there is nothing to take the real one from. */
function maskedKeyPaths(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      maskedKeyPaths(entry, `${path}[${index}]`)
    );
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap((
      [key, entry],
    ) =>
      key === "apiKey" && isMaskedApiKey(entry as string)
        ? [path ? `${path}.${key}` : key]
        : maskedKeyPaths(entry, path ? `${path}.${key}` : key)
    );
  }
  return [];
}

export function hasMaskedKey(profile: unknown): boolean {
  return maskedKeyPaths(profile).length > 0;
}

/** `incoming` with each masked key replaced by the stored value at the
 * same place. Anything the stored copy lacks stays as it came. */
function restoreKeys<T>(incoming: T, stored: unknown): T {
  if (Array.isArray(incoming)) {
    return incoming.map((entry, index) =>
      restoreKeys(entry, Array.isArray(stored) ? stored[index] : undefined)
    ) as unknown as T;
  }
  if (incoming && typeof incoming === "object") {
    const out = { ...(incoming as Record<string, unknown>) };
    const kept = stored && typeof stored === "object" && !Array.isArray(stored)
      ? stored as Record<string, unknown>
      : {};
    for (const key of Object.keys(out)) {
      const entry = out[key];
      if (key === "apiKey") {
        if (
          isMaskedApiKey(entry as string) && typeof kept.apiKey === "string"
        ) {
          out[key] = kept.apiKey;
        }
      } else if (entry && typeof entry === "object") {
        out[key] = restoreKeys(entry, kept[key]);
      }
    }
    return out as T;
  }
  return incoming;
}

/** Keys restored for one profile against its stored copy. Throws when a
 * masked key arrives for a profile that has no stored copy. */
export function restoreProfileKeys<T extends { id: string }>(
  incoming: T,
  stored: T | undefined,
  what: string,
): T {
  if (!stored && hasMaskedKey(incoming)) {
    throw new Error(`Enter the API key for this ${what}.`);
  }
  return restoreKeys(incoming, stored);
}

// =============================================================================
// Changes to the saved settings
// =============================================================================

/** What `POST /api/voice/settings` may carry: the switches and the call
 * settings. Voices and listening profiles go through their own routes, so
 * a save never carries every key at once. */
export interface VoiceSettingsPatch {
  enabled?: unknown;
  pttKeys?: unknown;
  cameraFramesEnabled?: unknown;
  cameraFramesCaptionerId?: unknown;
  voiceChatDebug?: unknown;
  clipVoiceId?: unknown;
  calls?: unknown;
}

/** A patch over the current settings: a field that is present replaces
 * its value, one that is absent keeps it. */
export function applyVoiceSettingsPatch(
  current: VoiceSettings,
  patch: VoiceSettingsPatch,
): VoiceSettings {
  const next = { ...current };
  if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
  if (Array.isArray(patch.pttKeys)) {
    next.pttKeys = patch.pttKeys.filter((key): key is string =>
      typeof key === "string"
    );
  }
  if (typeof patch.cameraFramesEnabled === "boolean") {
    next.cameraFramesEnabled = patch.cameraFramesEnabled;
  }
  if (
    patch.cameraFramesCaptionerId === null ||
    typeof patch.cameraFramesCaptionerId === "string"
  ) {
    next.cameraFramesCaptionerId = patch.cameraFramesCaptionerId || null;
  }
  if (typeof patch.voiceChatDebug === "boolean") {
    next.voiceChatDebug = patch.voiceChatDebug;
  }
  if (patch.clipVoiceId === null || typeof patch.clipVoiceId === "string") {
    next.clipVoiceId = patch.clipVoiceId || null;
  }
  if (patch.calls && typeof patch.calls === "object") {
    const merged: Record<string, unknown> = { ...current.calls };
    for (const [key, value] of Object.entries(patch.calls)) {
      if (value !== undefined) merged[key] = value;
    }
    next.calls = normalizeCalls(merged as Partial<CallSettings>);
  }
  return next;
}

/** Add or replace a voice. */
export function upsertVoice(
  settings: VoiceSettings,
  voice: TtsProfile,
): VoiceSettings {
  const exists = settings.voices.some((v) => v.id === voice.id);
  return {
    ...settings,
    voices: exists
      ? settings.voices.map((v) => v.id === voice.id ? voice : v)
      : [...settings.voices, voice],
  };
}

/** Add or replace a listening profile. */
export function upsertListening(
  settings: VoiceSettings,
  profile: SttProfile,
): VoiceSettings {
  const exists = settings.listening.some((p) => p.id === profile.id);
  return {
    ...settings,
    listening: exists
      ? settings.listening.map((p) => p.id === profile.id ? profile : p)
      : [...settings.listening, profile],
  };
}

/** Remove a voice. A call that used it falls back to another voice. */
export function removeVoice(
  settings: VoiceSettings,
  id: string,
): VoiceSettings {
  if (!settings.voices.some((v) => v.id === id)) return settings;
  return {
    ...settings,
    voices: settings.voices.filter((v) => v.id !== id),
    calls: settings.calls.voiceId === id
      ? { ...settings.calls, voiceId: null }
      : settings.calls,
  };
}

/** Remove a listening profile. A call or the clips that used it fall back
 * to another one. */
export function removeListening(
  settings: VoiceSettings,
  id: string,
): VoiceSettings {
  if (!settings.listening.some((p) => p.id === id)) return settings;
  return {
    ...settings,
    listening: settings.listening.filter((p) => p.id !== id),
    calls: settings.calls.listeningId === id
      ? { ...settings.calls, listeningId: null }
      : settings.calls,
  };
}

// =============================================================================
// Load / Save
// =============================================================================

interface Read {
  ok: boolean;
  text: string;
  json: Record<string, unknown> | undefined;
}

async function read(file: string): Promise<Read> {
  try {
    const text = await Deno.readTextFile(file);
    try {
      const parsed: unknown = JSON.parse(text);
      return {
        ok: true,
        text,
        json: parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : undefined,
      };
    } catch {
      return { ok: true, text, json: undefined };
    }
  } catch {
    return { ok: false, text: "", json: undefined };
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await Deno.mkdir(dirname(file), { recursive: true });
  await Deno.writeTextFile(file, JSON.stringify(value, null, 2) + "\n");
}

/** A copy of a file's contents, the first time only — never overwritten,
 * so it always holds what was there before the split. */
async function backupOnce(file: string, text: string): Promise<void> {
  try {
    await Deno.writeTextFile(`${file}.v1.bak`, text, { createNew: true });
  } catch (error) {
    if (!(error instanceof Deno.errors.AlreadyExists)) throw error;
  }
}

/** The settings on disk, for key restore: current, or the old shape split
 * in memory. Writes nothing. */
async function readStored(dataRoot: string): Promise<VoiceSettings> {
  const file = await read(voiceSettingsPath(dataRoot));
  const raw = file.json;
  if (!raw) return getDefaultVoiceSettings();
  if (raw.format === 2) return normalizeSaved(raw);
  const split = splitLegacyVoiceSettings(raw);
  return normalizeSaved({ ...raw, ...split });
}

/**
 * Load voice settings. A file saved before the split (one bundled profile
 * per voice) is split here — once: the old files are copied beside
 * themselves and the new ones written, so the next load reads the split
 * shape straight away.
 */
export async function loadVoiceSettings(
  dataRoot: string,
): Promise<VoiceSettings> {
  const voiceFile = await read(voiceSettingsPath(dataRoot));
  const voiceRaw = voiceFile.json;
  if (voiceRaw?.format === 2) return normalizeSaved(voiceRaw);

  const audioFile = await read(audioSettingsPath(dataRoot));
  const legacyAudio = isLegacyAudioSettings(audioFile.json)
    ? audioFile.json
    : undefined;
  if (!voiceRaw && !legacyAudio) return getDefaultVoiceSettings();

  const imageFile = await read(imageGenSettingsPath(dataRoot));
  const split = splitLegacyVoiceSettings(voiceRaw, legacyAudio, imageFile.json);
  const settings = normalizeSaved({
    ...(voiceRaw ?? {}),
    ...split.top,
    ...split,
  });

  try {
    if (voiceFile.ok) {
      await backupOnce(voiceSettingsPath(dataRoot), voiceFile.text);
    }
    if (legacyAudio && audioFile.ok) {
      await backupOnce(audioSettingsPath(dataRoot), audioFile.text);
    }
    // Audio first: the voice file's format is what marks the split as done,
    // so a run that stops in between picks up where it left off.
    if (split.audio) {
      await writeJson(
        audioSettingsPath(dataRoot),
        withClipsSwitchOff(split.audio),
      );
    }
    await writeJson(voiceSettingsPath(dataRoot), settings);
  } catch (error) {
    console.error(
      "[Voice] The split voice settings could not be written:",
      error instanceof Error ? error.message : String(error),
    );
  }
  return settings;
}

/**
 * Save voice settings to disk.
 *
 * A masked API key in the incoming settings (containing the mask marker)
 * is replaced with the real key from the stored profile with the same id.
 * Returns the corrected settings so callers can update their in-memory
 * state to match what was actually persisted — otherwise the in-memory
 * state would still hold the masked values, and the next voice session
 * would fail at the fetch site with a ByteString error.
 */
export async function saveVoiceSettings(
  dataRoot: string,
  settings: VoiceSettings,
): Promise<VoiceSettings> {
  const stored = await readStored(dataRoot);
  const corrected: VoiceSettings = {
    ...settings,
    format: 2,
    voices: settings.voices.map((voice) =>
      restoreKeys(voice, stored.voices.find((v) => v.id === voice.id))
    ),
    listening: settings.listening.map((profile) =>
      restoreKeys(profile, stored.listening.find((p) => p.id === profile.id))
    ),
  };
  await writeJson(voiceSettingsPath(dataRoot), corrected);
  return corrected;
}

/** Clip settings as they are written back by a migration: the microphone's
 * switch starts off, whatever heard clips before. */
function withClipsSwitchOff(
  split: SplitAudioSettings,
): SplitAudioSettings & { enabled: boolean } {
  return { enabled: false, ...split };
}

/** The audio settings for a file saved before `{ enabled, listener,
 * retentionDays }`, written back in the current shape when that is what it
 * was. */
export async function migrateAudioSettings(
  dataRoot: string,
): Promise<SplitAudioSettings | null> {
  const file = await read(audioSettingsPath(dataRoot));
  const split = splitLegacyAudioSettings(file.json);
  if (!split || !file.ok) return split;
  try {
    await backupOnce(audioSettingsPath(dataRoot), file.text);
    await writeJson(audioSettingsPath(dataRoot), withClipsSwitchOff(split));
  } catch (error) {
    console.error(
      "[Voice] The audio settings could not be rewritten:",
      error instanceof Error ? error.message : String(error),
    );
  }
  return split;
}
