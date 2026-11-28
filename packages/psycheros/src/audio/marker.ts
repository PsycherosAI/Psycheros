/**
 * The audio marker — the one text form an audio attachment takes in the
 * transcript:
 *
 *   [USER_AUDIO: /audio/clips/<id>.wav | audio clip, 0:41 | <answer>]
 *   [USER_AUDIO: /audio/uploads/<id>.mp3 | audio file, song.mp3, 3:12 | <answer>]
 *
 * The kind and length describe the file. The answer is whatever the chosen
 * source returned, word for word, kept whole: the host only runs it onto
 * one line, closes brackets that would end the marker early, and caps it
 * at the same length as Discord attachment markers. When nothing was
 * heard, a note closes the message instead:
 *
 *   [USER_AUDIO: /audio/clips/<id>.wav | audio clip, 0:41] (not understood yet: <why>)
 */

import { formatDuration } from "./storage.ts";

export const AUDIO_ANSWER_MAX_CHARS = 4000;
/** What the browser sends when the person typed nothing beside the audio. */
export const AUDIO_PLACEHOLDER = "(audio attached)";
const NOT_UNDERSTOOD = "(not understood yet: ";

export interface AudioMarkerParts {
  url: string;
  kind: "audio clip" | "audio file";
  durationMs: number;
  /** The uploaded file's name; clips have none. */
  name?: string;
  /** The source's answer. Absent when the call failed. */
  answer?: string;
  /** Why the call failed, for the transcript and the person. */
  failure?: string;
  /** What the person typed alongside the audio. */
  message?: string;
}

export interface ParsedAudioMarker {
  url: string;
  /** `audio clip, 0:41` or `audio file, song.mp3, 3:12`. */
  label: string;
  answer?: string;
  failure?: string;
  /** The typed text, empty when the person sent audio alone. */
  text: string;
}

/** One line, no characters that would end the marker early. */
function field(value: string): string {
  return value.replace(/\s+/g, " ").replace(
    /[[\]|]/g,
    (c) => c === "|" ? "/" : c === "]" ? ")" : "(",
  ).trim();
}

export function audioLabel(
  kind: "audio clip" | "audio file",
  durationMs: number,
  name?: string,
): string {
  const length = formatDuration(durationMs);
  return kind === "audio clip"
    ? `audio clip, ${length}`
    : `audio file, ${name ? field(name) + ", " : ""}${length}`;
}

export function buildAudioMarker(parts: AudioMarkerParts): string {
  const answer = parts.answer?.trim();
  const body = answer
    ? ` | ${field(answer).slice(0, AUDIO_ANSWER_MAX_CHARS)}`
    : "";
  const marker = `[USER_AUDIO: ${parts.url} | ${
    audioLabel(parts.kind, parts.durationMs, parts.name)
  }${body}]`;
  const typed = parts.message?.trim();
  const withText = typed ? `${marker} ${typed}` : marker;
  // The note closes the whole message: a failure text may hold its own
  // brackets, so its end is the end of the content, never a paren.
  return !answer && parts.failure
    ? `${withText} ${NOT_UNDERSTOOD}${field(parts.failure).slice(0, 300)})`
    : withText;
}

export function parseAudioMarker(content: string): ParsedAudioMarker | null {
  const m = content.match(
    /^\[USER_AUDIO:\s*(\/audio\/[^\s\]]+)(?:\s*\|([^\]]*))?\]\s?([\s\S]*)$/,
  );
  if (!m) return null;
  const fields = (m[2] ?? "").split(" | ");
  let rest = m[3] ?? "";
  let failure: string | undefined;
  if (rest.endsWith(")")) {
    const at = rest.lastIndexOf(NOT_UNDERSTOOD);
    if (at >= 0) {
      failure = rest.slice(at + NOT_UNDERSTOOD.length, -1).trim();
      rest = rest.slice(0, at);
    }
  }
  return {
    url: m[1],
    label: (fields[0] ?? "").trim(),
    // A " | " inside an answer is the source's own punctuation.
    answer: fields.length > 1 ? fields.slice(1).join(" | ").trim() : undefined,
    failure,
    text: rest === AUDIO_PLACEHOLDER ? "" : rest.trim(),
  };
}
