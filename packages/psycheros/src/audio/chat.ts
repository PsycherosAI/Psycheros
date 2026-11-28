/**
 * The chat side of audio: understand a stored clip or upload once and
 * build the marker the entity reads. A failed call still sends the clip —
 * the marker says it is not understood yet and the thread offers a retry.
 */

import {
  AUDIO_PLACEHOLDER,
  buildAudioMarker,
  parseAudioMarker,
} from "./marker.ts";
import { loadAudioSettings } from "./settings.ts";
import { AUDIO_URL_PREFIX, findAudio, type FoundAudio } from "./storage.ts";
import {
  type AudioDeps,
  type AudioSource,
  resolveAudioSource,
  understandAudio,
} from "./understand.ts";

/** One source gets this long to answer before the clip is sent unheard. */
const UNDERSTANDING_TIMEOUT_MS = 150_000;

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    timeout,
  ]);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The clip or upload stored under `id`, wherever of the two it lives. */
export async function findStoredAudio(
  dataRoot: string,
  id: string,
): Promise<FoundAudio | null> {
  return await findAudio(dataRoot, "clips", id) ??
    await findAudio(dataRoot, "uploads", id);
}

/** The id inside one of our audio URLs, or null. */
export function audioIdFromUrl(url: string): string | null {
  const name = url.slice(AUDIO_URL_PREFIX.length).split("/").pop() ?? "";
  return /^[a-f0-9-]{36}\.[A-Za-z0-9]+$/.test(name) ? name.split(".")[0] : null;
}

export async function understandStoredAudio(
  deps: AudioDeps,
  found: FoundAudio,
): Promise<{ answer?: string; failure?: string }> {
  const settings = await loadAudioSettings(deps.dataRoot);
  const source: AudioSource = resolveAudioSource(settings, deps);
  try {
    const wav = await Deno.readFile(found.wavPath);
    const answer = await withTimeout(
      understandAudio(wav, source),
      UNDERSTANDING_TIMEOUT_MS,
      "The audio source did not answer in time.",
    );
    const trimmed = answer.trim();
    return trimmed
      ? { answer: trimmed }
      : { failure: "No words were recognised." };
  } catch (error) {
    const failure = errorText(error);
    console.error("[Audio] Understanding failed:", failure);
    return { failure };
  }
}

function markerParts(found: FoundAudio) {
  return {
    url: found.url,
    kind: found.meta.kind === "clip"
      ? "audio clip" as const
      : "audio file" as const,
    durationMs: found.meta.durationMs,
    name: found.meta.name,
  };
}

function typedText(message: string): string | undefined {
  const typed = message.trim();
  return !typed || typed === AUDIO_PLACEHOLDER ? undefined : typed;
}

/** The user's message for an audio attachment. */
export async function resolveAudioAttachment(
  deps: AudioDeps,
  attachmentId: string,
  message: string,
): Promise<string> {
  const found = await findStoredAudio(deps.dataRoot, attachmentId);
  if (!found) {
    return `(the audio attachment could not be found) ${
      typedText(message) ?? ""
    }`.trim();
  }
  const result = await understandStoredAudio(deps, found);
  return buildAudioMarker({
    ...markerParts(found),
    answer: result.answer,
    failure: result.failure,
    message: typedText(message),
  });
}

/**
 * Run the understanding again for a marker that was sent unheard and
 * return the completed marker.
 */
export async function retryAudioUnderstanding(
  deps: AudioDeps,
  markerUrl: string,
  message: string,
): Promise<
  { content: string } | { error: string; status: 400 | 404 | 502 }
> {
  const id = audioIdFromUrl(markerUrl);
  const found = id ? await findStoredAudio(deps.dataRoot, id) : null;
  if (!found) {
    return { error: "The audio file is no longer there.", status: 404 };
  }
  const result = await understandStoredAudio(deps, found);
  if (!result.answer) {
    return { error: result.failure ?? "Still not understood.", status: 502 };
  }
  return {
    content: buildAudioMarker({
      ...markerParts(found),
      answer: result.answer,
      message: message || undefined,
    }),
  };
}

/** Whether a rendered marker should offer the retry link. */
export function markerNeedsRetry(content: string): boolean {
  const parsed = parseAudioMarker(content);
  return !!parsed && !parsed.answer;
}
