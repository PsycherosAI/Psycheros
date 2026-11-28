/**
 * The listening services that return more than words — the transcript and
 * the labels the service attached to it (docs/design/audio-clips.md). Each
 * function returns what its service returned, in the service's own terms.
 * The host adds nothing.
 *
 * Shapes follow each service's documentation (2026-11-25). Each function
 * takes a 16 kHz mono WAV and the service's key; a service that wants raw
 * PCM gets the payload without the WAV header.
 */

import { pcm16ToWav16k, toBase64, wavToPcm16 } from "./storage.ts";
import {
  LISTENING_PROVIDERS,
  type ServiceListenProvider,
  type ServiceListenSettings,
} from "../llm/voice-settings.ts";

const REQUEST_TIMEOUT_MS = 60_000;
const JOB_TIMEOUT_MS = 180_000;

const ENDPOINTS = {
  inworld: "https://api.inworld.ai",
  speechmatics: "https://eu1.asr.api.speechmatics.com",
  assemblyai: "https://api.assemblyai.com",
  gladia: "https://api.gladia.io",
};

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]/g, "");
}

async function fail(label: string, response: Response): Promise<never> {
  const body = (await response.text()).slice(0, 300);
  throw new Error(
    `${label} error (${response.status} ${response.statusText}: ${body})`,
  );
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<Response> {
  return await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function getJson(
  url: string,
  headers: Record<string, string>,
): Promise<Response> {
  return await fetch(url, {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Call `read` until it returns a value, backing off between calls. */
async function pollUntil<T>(read: () => Promise<T | null>): Promise<T> {
  const until = Date.now() + JOB_TIMEOUT_MS;
  let delay = 700;
  while (Date.now() < until) {
    const value = await read();
    if (value !== null) return value;
    await sleep(delay);
    delay = Math.min(delay * 1.5, 3000);
  }
  throw new Error("The service did not finish in time.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// =============================================================================
// Inworld — transcript + voice profile (emotion, vocal style, age, gender,
// accent), each the service's top label with its confidence
// =============================================================================

const INWORLD_PROFILE_ORDER: Array<[string, string]> = [
  ["emotion", "emotion"],
  ["vocalStyle", "vocal style"],
  ["age", "age"],
  ["gender", "gender"],
  ["accent", "accent"],
];

/** `[voice: emotion tender (0.97); vocal style whispering (0.97)]` — only the
 * categories the service reported. */
export function formatInworldVoiceProfile(
  profile: unknown,
): string {
  if (!isRecord(profile)) return "";
  const parts: string[] = [];
  for (const [key, label] of INWORLD_PROFILE_ORDER) {
    const camel = profile[key];
    const snake = profile[key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)];
    const entries =
      (Array.isArray(camel) ? camel : Array.isArray(snake) ? snake : [])
        .filter(isRecord);
    const top = entries[0];
    if (typeof top?.label !== "string") continue;
    const confidence = typeof top.confidence === "number"
      ? ` (${top.confidence.toFixed(2)})`
      : "";
    parts.push(`${label} ${top.label.replace(/_/g, " ")}${confidence}`);
  }
  return parts.length ? `[voice: ${parts.join("; ")}]` : "";
}

export async function understandWithInworld(
  wav: Uint8Array,
  settings: ServiceListenSettings,
): Promise<string> {
  const voiceProfileConfig: Record<string, unknown> = {
    enableVoiceProfile: true,
    topN: 2,
  };
  const response = await postJson(
    `${ENDPOINTS.inworld}/stt/v1/transcribe`,
    {
      "Content-Type": "application/json",
      "Authorization": `Basic ${sanitizeHeaderValue(settings.apiKey)}`,
    },
    {
      transcribeConfig: {
        modelId: "inworld/inworld-stt-1",
        audioEncoding: "LINEAR16",
        sampleRateHertz: 16000,
        numberOfChannels: 1,
        ...(settings.language ? { language: settings.language } : {}),
        voiceProfileConfig,
      },
      audioData: { content: toBase64(wavToPcm16(wav)) },
    },
  );
  if (!response.ok) await fail("Inworld", response);
  const data = await response.json() as {
    transcription?: { transcript?: string; voiceProfile?: unknown };
  };
  const transcript = (data.transcription?.transcript ?? "").trim();
  if (!transcript) throw new Error("Inworld returned no transcript.");
  const voice = formatInworldVoiceProfile(data.transcription?.voiceProfile);
  return voice ? `${transcript} ${voice}` : transcript;
}

// =============================================================================
// Speechmatics — batch job: words plus labelled audio events
// =============================================================================

export function formatSpeechmaticsResult(results: unknown): string {
  let transcript = "";
  const events: string[] = [];
  for (const result of Array.isArray(results) ? results : []) {
    if (!isRecord(result)) continue;
    if (result.type === "word") {
      const word =
        (result.alternatives as Array<{ content?: string }> | undefined)?.[0]
          ?.content;
      if (word) transcript += `${transcript ? " " : ""}${word}`;
    } else if (result.type === "punctuation") {
      const mark =
        (result.alternatives as Array<{ content?: string }> | undefined)?.[0]
          ?.content;
      if (mark) transcript += mark;
    } else if (
      result.type === "audio_events" && Array.isArray(result.audio_events)
    ) {
      for (const event of result.audio_events.filter(isRecord)) {
        if (typeof event.type !== "string") continue;
        const start = Number(event.start_time), end = Number(event.end_time);
        const span = Number.isFinite(start) && Number.isFinite(end)
          ? ` (${start.toFixed(1)}s–${end.toFixed(1)}s)`
          : "";
        events.push(`${event.type.replace(/_/g, " ")}${span}`);
      }
    }
  }
  const labelled = events.length
    ? `${transcript ? " " : ""}[audio events: ${events.join(", ")}]`
    : "";
  return `${transcript}${labelled}`.trim();
}

export async function understandWithSpeechmatics(
  wav: Uint8Array,
  settings: ServiceListenSettings,
): Promise<string> {
  const base = ENDPOINTS.speechmatics;
  const headers = {
    Authorization: `Bearer ${sanitizeHeaderValue(settings.apiKey)}`,
  };
  const form = new FormData();
  form.append(
    "config",
    JSON.stringify({
      type: "transcription",
      transcription_config: { language: settings.language || "en" },
      audio_events_config: {},
    }),
  );
  form.append(
    "data_file",
    new Blob([wav as Uint8Array<ArrayBuffer>], { type: "audio/wav" }),
    "audio.wav",
  );
  const created = await fetch(`${base}/v2/jobs`, {
    method: "POST",
    headers,
    body: form,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!created.ok) await fail("Speechmatics", created);
  const job = await created.json() as { id?: string };
  if (!job.id) throw new Error("Speechmatics returned no job id.");

  const done = await pollUntil(async () => {
    const status = await getJson(`${base}/v2/jobs/${job.id}`, headers);
    if (!status.ok) await fail("Speechmatics", status);
    const body = await status.json() as { job_status?: string };
    if (body.job_status === "done") return true;
    if (body.job_status === "rejected" || body.job_status === "deleted") {
      throw new Error(`Speechmatics job ${body.job_status}.`);
    }
    return null;
  });
  if (!done) throw new Error("Speechmatics job did not finish.");

  const transcript = await getJson(
    `${base}/v2/jobs/${job.id}/transcript?format=json-v2`,
    headers,
  );
  if (!transcript.ok) await fail("Speechmatics", transcript);
  const text = formatSpeechmaticsResult(
    (await transcript.json() as { results?: unknown }).results,
  );
  if (!text) throw new Error("Speechmatics returned an empty transcript.");
  return text;
}

// =============================================================================
// AssemblyAI — upload, submit, poll; audio events ride inline in the text
// =============================================================================

export async function understandWithAssemblyAI(
  wav: Uint8Array,
  settings: ServiceListenSettings,
): Promise<string> {
  const base = ENDPOINTS.assemblyai;
  const headers = { authorization: sanitizeHeaderValue(settings.apiKey) };
  const uploaded = await fetch(`${base}/v2/upload`, {
    method: "POST",
    headers,
    body: wav as Uint8Array<ArrayBuffer>,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!uploaded.ok) await fail("AssemblyAI", uploaded);
  const { upload_url: uploadUrl } = await uploaded.json() as {
    upload_url?: string;
  };
  if (!uploadUrl) throw new Error("AssemblyAI returned no upload URL.");

  const submitted = await postJson(`${base}/v2/transcript`, headers, {
    audio_url: uploadUrl,
    ...(settings.language ? { language_code: settings.language } : {}),
  });
  if (!submitted.ok) await fail("AssemblyAI", submitted);
  const job = await submitted.json() as { id?: string };
  if (!job.id) throw new Error("AssemblyAI returned no transcript id.");

  const text = await pollUntil(async () => {
    const status = await getJson(`${base}/v2/transcript/${job.id}`, headers);
    if (!status.ok) await fail("AssemblyAI", status);
    const body = await status.json() as {
      status?: string;
      text?: string;
      error?: string;
    };
    if (body.status === "completed") return body.text ?? "";
    if (body.status === "error") {
      throw new Error(`AssemblyAI error (${body.error ?? "unknown"}).`);
    }
    return null;
  });
  if (!text.trim()) throw new Error("AssemblyAI returned an empty transcript.");
  return text.trim();
}

// =============================================================================
// Gladia — upload, start, poll
// =============================================================================

export async function understandWithGladia(
  wav: Uint8Array,
  settings: ServiceListenSettings,
): Promise<string> {
  const base = ENDPOINTS.gladia;
  const headers = { "x-gladia-key": sanitizeHeaderValue(settings.apiKey) };
  const form = new FormData();
  form.append(
    "file",
    new Blob([wav as Uint8Array<ArrayBuffer>], { type: "audio/wav" }),
    "audio.wav",
  );
  const uploaded = await fetch(`${base}/v2/upload`, {
    method: "POST",
    headers,
    body: form,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!uploaded.ok) await fail("Gladia", uploaded);
  const { audio_url: audioUrl } = await uploaded.json() as {
    audio_url?: string;
  };
  if (!audioUrl) throw new Error("Gladia returned no audio URL.");

  const started = await postJson(
    `${base}/v2/pre-recorded`,
    { ...headers, "Content-Type": "application/json" },
    {
      audio_url: audioUrl,
      ...(settings.language ? { language: settings.language } : {}),
    },
  );
  if (!started.ok) await fail("Gladia", started);
  const job = await started.json() as { id?: string; result_url?: string };
  const resultUrl = job.result_url ??
    (job.id ? `${base}/v2/pre-recorded/${job.id}` : "");
  if (!resultUrl) throw new Error("Gladia returned no job id.");

  const text = await pollUntil(async () => {
    const status = await getJson(resultUrl, headers);
    if (!status.ok) await fail("Gladia", status);
    const body = await status.json() as {
      status?: string;
      error_message?: string;
      result?: { transcription?: { full_transcript?: string } };
    };
    if (body.status === "done") {
      return body.result?.transcription?.full_transcript ?? "";
    }
    if (body.status === "error") {
      throw new Error(`Gladia error (${body.error_message ?? "unknown"}).`);
    }
    return null;
  });
  if (!text.trim()) throw new Error("Gladia returned an empty transcript.");
  return text.trim();
}

// =============================================================================
// Dispatch
// =============================================================================

const SERVICES: Record<
  ServiceListenProvider,
  (wav: Uint8Array, settings: ServiceListenSettings) => Promise<string>
> = {
  inworld: understandWithInworld,
  speechmatics: understandWithSpeechmatics,
  assemblyai: understandWithAssemblyAI,
  gladia: understandWithGladia,
};

/** One of the services that return more than words. */
export async function understandWithService(
  wav: Uint8Array,
  provider: ServiceListenProvider,
  settings: ServiceListenSettings,
): Promise<string> {
  const run = SERVICES[provider];
  if (!run) throw new Error(`Unknown listening service: ${provider}`);
  if (!settings.apiKey || settings.apiKey.includes("••")) {
    throw new Error(
      `No API key saved for ${LISTENING_PROVIDERS[provider].label}.`,
    );
  }
  return await run(wav, settings);
}

/** Half a second of silence — enough to prove a key and a request shape. */
export function silentWav(ms = 500): Uint8Array {
  return pcm16ToWav16k(new Uint8Array(Math.round((16000 * 2 * ms) / 1000)));
}
