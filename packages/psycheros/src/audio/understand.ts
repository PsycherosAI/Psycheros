/**
 * Which service listens to a clip, and the one call it makes.
 *
 * The active model's own "Accepts audio" toggle always wins; otherwise the
 * Clips tab's pick decides — one listening profile. Whatever the service
 * returns is the answer: this file only picks who answers, and knows how to
 * reach each kind.
 */

import type { LLMConnectionProfile } from "../llm/mod.ts";
import {
  type GeminiListenSettings,
  LISTENING_PROVIDERS,
  listeningCanCall,
  listeningConfigured,
  listeningHearsClips,
  type ServiceListenProvider,
  sttOnly,
  type SttProfile,
  type VoiceSettings,
} from "../llm/voice-settings.ts";
import { applySTTCorrections } from "../voice/pronunciation.ts";
import { transcribe } from "../voice/stt.ts";
import { describeViaGemini, describeWithProfile } from "./describe.ts";
import { silentWav, understandWithService } from "./hookups.ts";
import type { AudioSettings } from "./settings.ts";
import { wavToPcm16 } from "./storage.ts";

/** What the audio module needs from the rest of the app. */
export interface AudioDeps {
  dataRoot: string;
  getActiveProfile: () => LLMConnectionProfile | null;
  getVoiceSettings: () => VoiceSettings;
}

export type AudioSource =
  | { kind: "main-model"; profile: LLMConnectionProfile }
  | { kind: "listening"; profile: SttProfile }
  | { kind: "none"; reason: string };

export interface ListeningTestResult {
  success: boolean;
  detail: string;
}

/** Every listening profile that can be handed a recording. */
export function clipListeners(voice: VoiceSettings): SttProfile[] {
  return voice.listening.filter(listeningHearsClips);
}

export function resolveAudioSource(
  audio: AudioSettings,
  deps: AudioDeps,
): AudioSource {
  const active = deps.getActiveProfile();
  if (active?.acceptsAudio) return { kind: "main-model", profile: active };

  const listener = audio.listener;
  if (listener.kind === "none") {
    return {
      kind: "none",
      reason:
        "No listening service is chosen for clips on the Audio settings page.",
    };
  }
  const profile = deps.getVoiceSettings().listening.find((p) =>
    p.id === listener.id
  );
  if (!profile) {
    return {
      kind: "none",
      reason: "The chosen listening service no longer exists.",
    };
  }
  if (!listeningHearsClips(profile)) {
    return {
      kind: "none",
      reason:
        `${profile.name} only works during a live call; it cannot be handed a recording.`,
    };
  }
  if (!listeningConfigured(profile)) {
    return {
      kind: "none",
      reason: `${profile.name} is not set up yet.`,
    };
  }
  return { kind: "listening", profile };
}

/**
 * One listening profile's own call. A call-capable service goes through the
 * call path (`transcribe`, with the same misheard-word corrections a call
 * gets); the others each have their own request.
 */
export async function listenWith(
  wav: Uint8Array,
  profile: SttProfile,
  language?: string,
): Promise<string> {
  if (listeningCanCall(profile)) {
    const runtime = sttOnly(profile);
    const result = await transcribe(wavToPcm16(wav), runtime, language);
    return applySTTCorrections(result.text, runtime).trim();
  }
  if (profile.provider === "gemini") {
    const settings = profile.settings.gemini;
    if (!settings) throw new Error("Google Gemini settings missing");
    return await describeViaGemini(wav, settings as GeminiListenSettings);
  }
  const provider = profile.provider as ServiceListenProvider;
  const settings = profile.settings[provider];
  if (!settings) {
    throw new Error(`${LISTENING_PROVIDERS[provider].label} settings missing`);
  }
  return await understandWithService(wav, provider, settings);
}

/** The one call. Throws when the service fails; the caller records that. */
export async function understandAudio(
  wav: Uint8Array,
  source: AudioSource,
): Promise<string> {
  switch (source.kind) {
    case "main-model":
      return await describeWithProfile(wav, source.profile);
    case "listening":
      return await listenWith(wav, source.profile);
    case "none":
      throw new Error(source.reason);
  }
}

/**
 * The Test button: one real request with a short silence. Silence has no
 * words, so a service that answers "nothing spoken" has still accepted the
 * key and the request — that counts as connected.
 */
export async function testListeningProfile(
  profile: SttProfile,
): Promise<ListeningTestResult> {
  const connected = "Connected — the test tone has no words";
  try {
    const text = await listenWith(silentWav(), profile);
    return {
      success: true,
      detail: text ? `Connected — "${text.slice(0, 80)}"` : connected,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      /no transcript|empty transcript|no content|returned no/i.test(message)
    ) {
      return { success: true, detail: connected };
    }
    return { success: false, detail: message };
  }
}
