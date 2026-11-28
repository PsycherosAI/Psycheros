/**
 * Where audio lives: `.psycheros/audio/{clips,uploads,entity}`. Under
 * `.psycheros` on purpose — the folder a container keeps, and one the
 * entity export never bundles (it picks named folders only).
 *
 * `clips/` holds audio clips as 16 kHz mono WAV. `uploads/` holds an
 * uploaded file's original bytes for playback, plus a `<id>.u.wav`
 * rendition (16 kHz mono WAV) that the understanding sources read — the
 * one format every source takes. Each person's file has a `<id>.json`
 * beside it with what the marker needs (kind, name, length). `entity/`
 * holds the entity's own clips. Only retention touches `clips/` and
 * `uploads/`; `entity/` never ages out.
 */

import { join } from "@std/path";
import { pcm16ToWav } from "../voice/stt.ts";

export type AudioKind = "clips" | "uploads" | "entity";

export const AUDIO_URL_PREFIX = "/audio/";
export const SAMPLE_RATE = 16000;
const WAV_HEADER_BYTES = 44;

export function audioDir(dataRoot: string, kind: AudioKind): string {
  return join(dataRoot, ".psycheros", "audio", kind);
}

/** 16 kHz mono Int16 PCM wrapped in the WAV header every source accepts. */
export function pcm16ToWav16k(pcm: Uint8Array): Uint8Array {
  return pcm16ToWav(pcm);
}

/** Int16 mono PCM in a WAV header that states its own sample rate — a
 * header with the wrong rate plays slow and low. */
export function pcm16ToWavAt(
  pcm: Uint8Array,
  sampleRate: number,
): Uint8Array {
  const out = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x52494646, false); // RIFF
  view.setUint32(4, 36 + pcm.byteLength, true);
  view.setUint32(8, 0x57415645, false); // WAVE
  view.setUint32(12, 0x666d7420, false); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461, false); // data
  view.setUint32(40, pcm.byteLength, true);
  out.set(pcm, 44);
  return out;
}

/** Standard base64 for JSON bodies, in chunks so long audio never
 * overflows the string-argument limit. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** A RIFF/WAVE container; anything else is not accepted as audio here. */
export function isWav(bytes: Uint8Array): boolean {
  return bytes.byteLength > WAV_HEADER_BYTES &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 &&
    bytes[11] === 0x45;
}

/** The sample rate a WAV's header states; 0 when the header is missing. */
export function wavSampleRate(wav: Uint8Array): number {
  return wav.byteLength >= 28
    ? new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
      .getUint32(24, true)
    : 0;
}

/** Length of one of our mono WAV files, read from its own header. */
export function wavDurationMs(wav: Uint8Array): number {
  const samples = Math.max(0, wav.byteLength - WAV_HEADER_BYTES) / 2;
  return Math.round((samples / (wavSampleRate(wav) || SAMPLE_RATE)) * 1000);
}

/** The PCM payload of one of our WAV files (what the STT path takes). */
export function wavToPcm16(wav: Uint8Array): Uint8Array {
  return wav.byteLength > WAV_HEADER_BYTES
    ? wav.subarray(WAV_HEADER_BYTES)
    : new Uint8Array(0);
}

/** Extension is charset-checked only — never a path. */
function safeExtension(name: string): string {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : "bin";
}

export interface AudioMeta {
  kind: "clip" | "upload";
  /** The uploaded file's name; clips have none. */
  name?: string;
  durationMs: number;
}

export interface StoredAudio {
  id: string;
  filename: string;
  path: string;
  url: string;
}

async function writeMeta(
  path: string,
  meta: AudioMeta,
): Promise<void> {
  await Deno.writeTextFile(
    path.replace(/\.[A-Za-z0-9]+$/, ".json"),
    JSON.stringify(meta),
  );
}

/** An audio clip: the WAV is both the file and what sources read. */
export async function storeClip(
  dataRoot: string,
  wav: Uint8Array,
): Promise<StoredAudio & AudioMeta> {
  const id = crypto.randomUUID();
  const dir = audioDir(dataRoot, "clips");
  await Deno.mkdir(dir, { recursive: true });
  const filename = `${id}.wav`;
  const path = join(dir, filename);
  await Deno.writeFile(path, wav);
  const meta: AudioMeta = { kind: "clip", durationMs: wavDurationMs(wav) };
  await writeMeta(path, meta);
  return {
    id,
    filename,
    path,
    url: `${AUDIO_URL_PREFIX}clips/${filename}`,
    ...meta,
  };
}

/** An uploaded file: the original for playback, the rendition for sources. */
export async function storeUpload(
  dataRoot: string,
  original: Uint8Array,
  originalName: string,
  renditionWav: Uint8Array,
): Promise<StoredAudio & AudioMeta> {
  const id = crypto.randomUUID();
  const dir = audioDir(dataRoot, "uploads");
  await Deno.mkdir(dir, { recursive: true });
  const filename = `${id}.${safeExtension(originalName)}`;
  const path = join(dir, filename);
  await Deno.writeFile(path, original);
  await Deno.writeFile(join(dir, `${id}.u.wav`), renditionWav);
  const meta: AudioMeta = {
    kind: "upload",
    name: originalName,
    durationMs: wavDurationMs(renditionWav),
  };
  await writeMeta(path, meta);
  return {
    id,
    filename,
    path,
    url: `${AUDIO_URL_PREFIX}uploads/${filename}`,
    ...meta,
  };
}

/** One of the entity's own clips: mono PCM wrapped as a WAV that states
 * its rate, and kept for good. */
export async function storeEntityClip(
  dataRoot: string,
  pcm: Uint8Array,
  sampleRate: number,
): Promise<StoredAudio & { durationMs: number }> {
  const id = crypto.randomUUID();
  const dir = audioDir(dataRoot, "entity");
  await Deno.mkdir(dir, { recursive: true });
  const filename = `${id}.wav`;
  const path = join(dir, filename);
  await Deno.writeFile(path, pcm16ToWavAt(pcm, sampleRate));
  return {
    id,
    filename,
    path,
    url: `${AUDIO_URL_PREFIX}entity/${filename}`,
    durationMs: Math.round((pcm.byteLength / 2 / sampleRate) * 1000),
  };
}

export interface FoundAudio {
  url: string;
  /** The WAV the sources read: the clip itself, or an upload's rendition. */
  wavPath: string;
  meta: AudioMeta;
}

/** The clip or upload stored under `id`, with its metadata. Null when the
 * id is not one of ours or its sidecar is gone. */
export async function findAudio(
  dataRoot: string,
  kind: "clips" | "uploads",
  id: string,
): Promise<FoundAudio | null> {
  if (!/^[a-f0-9-]{36}$/.test(id)) return null;
  const dir = audioDir(dataRoot, kind);
  let filename: string | null = null;
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (
        entry.isFile && entry.name.startsWith(`${id}.`) &&
        !entry.name.endsWith(".json") && !entry.name.endsWith(".u.wav")
      ) {
        filename = entry.name;
        break;
      }
    }
  } catch {
    return null;
  }
  if (!filename) return null;
  try {
    const meta = JSON.parse(
      await Deno.readTextFile(join(dir, `${id}.json`)),
    ) as AudioMeta;
    const original = join(dir, filename);
    return {
      url: `${AUDIO_URL_PREFIX}${kind}/${filename}`,
      wavPath: kind === "uploads" ? join(dir, `${id}.u.wav`) : original,
      meta,
    };
  } catch {
    return null;
  }
}

/**
 * A `/audio/<kind>/<file>` URL back to a path, or null when it is not one
 * of ours. Kind and filename are both checked against fixed shapes, so a
 * crafted URL can never leave the audio folder.
 */
export function resolveAudioUrl(
  dataRoot: string,
  urlPath: string,
): string | null {
  const m = urlPath.match(
    /^\/?audio\/(clips|uploads|entity)\/([A-Za-z0-9._-]+)$/,
  );
  if (!m) return null;
  const name = m[2];
  if (name.includes("..") || name.startsWith(".")) return null;
  return join(audioDir(dataRoot, m[1] as AudioKind), name);
}

export function fileExists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/** Delete a person's clips and uploads older than `days`. Returns the
 * count. The entity's own clips are never touched. */
export async function purgeAgedAudio(
  dataRoot: string,
  days: number,
): Promise<number> {
  if (days <= 0) return 0;
  const cutoff = Date.now() - days * 86_400_000;
  let purged = 0;
  for (const kind of ["clips", "uploads"] as const) {
    const dir = audioDir(dataRoot, kind);
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (!entry.isFile) continue;
        const path = join(dir, entry.name);
        try {
          const stat = await Deno.stat(path);
          if (stat.mtime && stat.mtime.getTime() < cutoff) {
            await Deno.remove(path);
            purged++;
          }
        } catch {
          // raced with another writer
        }
      }
    } catch {
      // folder absent
    }
  }
  return purged;
}

/** Remove every person's clip and upload regardless of age. */
export async function purgeAllAudio(dataRoot: string): Promise<number> {
  let purged = 0;
  for (const kind of ["clips", "uploads"] as const) {
    const dir = audioDir(dataRoot, kind);
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (!entry.isFile) continue;
        await Deno.remove(join(dir, entry.name));
        purged++;
      }
    } catch {
      // folder absent
    }
  }
  return purged;
}

/** `m:ss`, or `h:mm:ss` past an hour. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? h + ":" : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/** How many clips and uploads a person has, and their bytes, for the
 * settings page. The entity's clips are not counted. */
export async function audioUsage(
  dataRoot: string,
): Promise<{ clips: number; uploads: number; bytes: number }> {
  let clips = 0, uploads = 0, bytes = 0;
  for (const kind of ["clips", "uploads"] as const) {
    const dir = audioDir(dataRoot, kind);
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (!entry.isFile || !entry.name.includes(".")) continue;
        if (entry.name.endsWith(".json")) continue;
        if (kind === "clips") clips++;
        else if (!entry.name.endsWith(".u.wav")) uploads++;
        try {
          bytes += (await Deno.stat(join(dir, entry.name))).size;
        } catch {
          // raced
        }
      }
    } catch {
      // folder absent
    }
  }
  return { clips, uploads, bytes };
}

export const AUDIO_MIME_TYPES: Record<string, string> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  webm: "audio/webm",
  caf: "audio/x-caf",
};

export function audioMediaType(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return AUDIO_MIME_TYPES[ext] ?? "application/octet-stream";
}
