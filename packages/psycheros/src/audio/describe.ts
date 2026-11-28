/**
 * The one understanding call — whichever source the person picked. Every
 * function here returns its source's answer as it is: the host never
 * splits it into fields or adds to it (docs/design/audio-clips.md).
 *
 * The input is always a 16 kHz mono WAV — the clip itself, or an upload's
 * rendition — because that is the one format every source takes.
 */

import {
  type ChatMessage,
  LLMClient,
  type LLMConnectionProfile,
} from "../llm/mod.ts";
import { toBase64 } from "./storage.ts";

/** The describing prompt, in the entity's own voice: the entity is the one
 * who will read this in place of hearing the audio. */
export const DESCRIBE_AUDIO_PROMPT =
  "I am the one this audio was sent to, and I cannot hear it. Write down for me, in plain prose with no preamble: the words that are spoken, exactly as said; how the voice sounds — tone, emotion, pace, breath, anything the words alone would not carry; and every other sound present, such as background noise, animals, weather or music. If there is no speech, describe what is heard instead — for music, what it is like and any lyrics.";

const ANSWER_MAX_TOKENS = 600;
const CALL_TIMEOUT_MS = 120_000;

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]/g, "");
}

function errorDetail(response: Response, body: string): string {
  return `${response.status} ${response.statusText}: ${body.slice(0, 300)}`;
}

/** The active model, with its "Accepts audio" toggle on: one pass through
 * the same connection the conversation uses. */
export async function describeWithProfile(
  wav: Uint8Array,
  profile: LLMConnectionProfile,
): Promise<string> {
  const client = new LLMClient({
    baseUrl: profile.baseUrl,
    apiKey: profile.apiKey ?? "",
    model: profile.model,
    thinkingEnabled: false,
    persistentReasoningIntraTurn: false,
    provider: profile.provider,
    maxTokens: ANSWER_MAX_TOKENS,
    useDefaultSampling: profile.useDefaultSampling,
  });
  const messages: ChatMessage[] = [{
    role: "user",
    content: [
      {
        type: "input_audio",
        input_audio: { data: toBase64(wav), format: "wav" },
      },
      { type: "text", text: DESCRIBE_AUDIO_PROMPT },
    ],
  }];
  let answer = "";
  for await (const chunk of client.chatStream(messages)) {
    if (chunk.type === "content") answer += chunk.content;
  }
  const trimmed = answer.trim();
  if (!trimmed) throw new Error("The model returned nothing for the audio.");
  return trimmed;
}

export async function describeViaGemini(
  wav: Uint8Array,
  cfg: { apiKey: string; model: string },
): Promise<string> {
  const model = cfg.model || "gemini-2.5-flash";
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": sanitizeHeaderValue(cfg.apiKey),
      },
      body: JSON.stringify({
        contents: [{
          role: "user",
          parts: [
            { inline_data: { mime_type: "audio/wav", data: toBase64(wav) } },
            { text: DESCRIBE_AUDIO_PROMPT },
          ],
        }],
      }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Google AI Studio error (${
        errorDetail(response, await response.text())
      })`,
    );
  }
  const data = await response.json() as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .map((part) => part.text ?? "")
    .join("").trim();
  if (!text) throw new Error("Google AI Studio returned no content");
  return text;
}
