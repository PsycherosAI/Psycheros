/**
 * Streaming TTS provider implementations for the walkie-talkie pipeline.
 *
 * Each provider function is an async generator that yields Int16 PCM 24kHz
 * mono bytes as they arrive from the upstream API. The session manager
 * forwards these binary frames directly to the browser, which plays them
 * through a 24kHz PCM playback queue (see `web/js/voice.js` — the mic/STT
 * path is separate and stays 16kHz).
 *
 * All providers are coerced to Int16 PCM 24kHz:
 * - MiniMax: request `format: "pcm"`, `sample_rate: 24000`, parse SSE hex
 *   chunks. Ported from `FixedMiniMaxTTSService` in the shelved
 *   `pipecat-shelved/bot.py` (the buffer_remaining bug fix lives here too —
 *   we process whatever's left in the buffer after the stream ends).
 * - ElevenLabs: request `output_format: "pcm_24000"`, stream raw bytes.
 *   Auth is `xi-api-key` (NOT `Authorization: Bearer` — ElevenLabs rejects
 *   Bearer with "Provided authorization header was invalid").
 * - OpenAI / custom: request `response_format: "pcm"`, stream raw bytes.
 *   Raw PCM carries no in-band rate metadata, so the source rate is
 *   resolved as: Content-Type `rate=` hint (when the server sends one) →
 *   the profile's `pcmSampleRate` setting → 24000. Rates other than 24kHz
 *   go through the band-limited resampler below.
 *
 * The non-streaming test endpoint (`callTTS` in `routes.ts`) is separate
 * and unchanged — it keeps using MP3 because it returns a single blob for
 * a one-shot play, where MP3's smaller payload is worth the decode cost.
 */

import type {
  CustomTTSSettings,
  ElevenLabsTTSSettings,
  MinimaxTTSSettings,
  OpenAITTSSettings,
  VoiceProfile,
} from "../llm/voice-settings.ts";
import { isMaskedApiKey } from "../llm/voice-settings.ts";
import { MPEGDecoder } from "mpg123-decoder";

export const TARGET_SAMPLE_RATE = 24000;

/** Assumed source rate for raw PCM when neither header nor setting says. */
const DEFAULT_PCM_SOURCE_RATE = 24000;

export type PCMAudioChunk = Uint8Array;

/**
 * Throw a clear error if the API key looks masked. Masked keys (containing
 * U+2022 bullet characters) aren't valid HTTP ByteString values, so without
 * this check the fetch fails with a cryptic "Failed to construct 'Request'"
 * error. This usually means an older version of the daemon persisted the
 * masked display value instead of the real key.
 */
/** Header-phase timeout for synthesis fetches: a hung request (flaky
 * proxy, dead tailscale path) must never wedge the voice pipeline —
 * flushSentence awaits this fetch with no other deadline, and a hang
 * there froze whole calls with zero error output (2026-11-18 handoff,
 * failure mode B). The timer covers CONNECT + HEADERS only — streamed
 * audio bodies legitimately run long, so it clears the moment the
 * response arrives. */
// 25s: sized for degraded-provider days (2026-12-02: MiniMax took 10-20s to
// open the stream at p90; a 10s guard aborted half of all replies) while
// still catching truly hung requests within one retry cycle.
const TTS_FETCH_TIMEOUT_MS = 25_000;
async function fetchWithHeaderTimeout(
  input: string,
  init: RequestInit,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TTS_FETCH_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function ensureRealKey(provider: string, key: string | undefined): void {
  if (isMaskedApiKey(key)) {
    throw new Error(
      `${provider} API key looks masked ("${key}"). Re-enter the real key ` +
        "in Settings → Voice to fix this.",
    );
  }
}

// ===========================================================================
// Band-limited resampling (Hann-windowed sinc, polyphase).
//
// Linear interpolation is not an anti-aliasing filter: downsampling with it
// folds energy above the target Nyquist back into the audible band, which
// reads as harshness on sibilants. A windowed-sinc kernel with the cutoff
// at 95% of the lower Nyquist suppresses that fold for any integer rate
// pair, at negligible cost (per-phase kernels are precomputed once per
// stream). Kernel length scales with src/dst so its TIME span stays
// constant (~1.3 ms) — a fixed input-tap count would leave a transition
// band wide enough to leak near-Nyquist energy when decimating by 2 or
// more (measured: only -7 dB at 15 kHz for a 48k→24k, 32-tap kernel).
// ===========================================================================

/** Kernel half-width in OUTPUT-rate samples; span doubles when decimating. */
const SINC_HALF_TAPS = 16;

function gcdInt(a: number, b: number): number {
  while (b) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

/** Clamp a candidate PCM rate to something plausible; null when unusable. */
function sanePcmRate(rate: number | undefined | null): number | null {
  if (rate == null || !Number.isFinite(rate)) return null;
  const r = Math.round(rate);
  return r >= 8000 && r <= 96000 ? r : null;
}

/** Extract `rate=` from a Content-Type like `audio/pcm;rate=24000`. */
function rateFromContentType(contentType: string | null): number | null {
  if (!contentType) return null;
  const m = /rate\s*=\s*(\d+)/i.exec(contentType);
  return m ? sanePcmRate(parseInt(m[1], 10)) : null;
}

/**
 * Stateful streaming resampler. `push()` emits every output whose tap
 * window is fully covered by input received so far; `flush()` zero-pads
 * the tail and emits the remainder. All bookkeeping is in absolute sample
 * indices, so output is byte-identical regardless of how the input was
 * chunked.
 */
export class SincResampler {
  private readonly phaseKernels: Float32Array[];
  /** Reduced fraction src/dst = step/phaseCount — exact integer phase math. */
  private readonly step: number;
  private readonly phaseCount: number;
  /** Kernel half-width in INPUT samples (scales with the decimation ratio). */
  private readonly halfTaps: number;
  private buf = new Float32Array(0);
  /** Absolute input index of buf[0]. */
  private bufStart = 0;
  private inCount = 0;
  private nextOut = 0;

  constructor(readonly srcRate: number, readonly dstRate: number) {
    const g = gcdInt(srcRate, dstRate);
    this.step = srcRate / g;
    this.phaseCount = dstRate / g;
    this.halfTaps = Math.ceil(SINC_HALF_TAPS * Math.max(1, srcRate / dstRate));
    // The first outputs' windows extend before sample 0; lead with L-1
    // zeros so those taps read silence instead of negative indices.
    this.buf = new Float32Array(this.halfTaps - 1);
    this.bufStart = -(this.halfTaps - 1);
    const cutoff = 0.5 * Math.min(1, dstRate / srcRate) * 0.95;
    this.phaseKernels = [];
    for (let p = 0; p < this.phaseCount; p++) {
      const f = p / this.phaseCount;
      const taps = new Float32Array(this.halfTaps * 2);
      let sum = 0;
      for (let k = 0; k < taps.length; k++) {
        // Output n sits at source position t = i0 + f; the window covers
        // input i0-(L-1) .. i0+L, i.e. tap k reads i0 + k - (L-1). Impulse
        // response of a brickwall at `cutoff` is sin(2π·cutoff·x)/(π·x).
        const x = f - (k - (this.halfTaps - 1));
        const s = Math.abs(x) < 1e-9
          ? 2 * cutoff
          : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
        const w = 0.5 * (1 + Math.cos(Math.PI * x / this.halfTaps));
        taps[k] = s * w;
        sum += taps[k];
      }
      // Unit DC gain per phase — avoids ripple on flat regions.
      if (Math.abs(sum) > 1e-9) {
        for (let k = 0; k < taps.length; k++) taps[k] /= sum;
      }
      this.phaseKernels.push(taps);
    }
  }

  push(chunk: Int16Array): Int16Array {
    if (chunk.length === 0) return new Int16Array(0);
    const merged = new Float32Array(this.buf.length + chunk.length);
    merged.set(this.buf);
    for (let i = 0; i < chunk.length; i++) {
      merged[this.buf.length + i] = chunk[i];
    }
    this.buf = merged;
    this.inCount += chunk.length;
    const out = this.drain(Infinity);
    this.compact();
    return out;
  }

  /** Zero-pad the window tail and emit the remaining outputs. */
  flush(): Int16Array {
    const maxOut = Math.round(this.inCount * this.dstRate / this.srcRate);
    if (this.nextOut >= maxOut) return new Int16Array(0);
    const pad = new Float32Array(this.halfTaps * 2);
    const merged = new Float32Array(this.buf.length + pad.length);
    merged.set(this.buf);
    merged.set(pad, this.buf.length);
    this.buf = merged;
    this.inCount += pad.length;
    const out = this.drain(maxOut);
    this.buf = new Float32Array(0);
    return out;
  }

  private drain(outLimit: number): Int16Array {
    const outs: number[] = [];
    const windowSpan = this.halfTaps * 2;
    while (this.nextOut < outLimit) {
      const i0 = Math.floor(this.nextOut * this.step / this.phaseCount);
      if (i0 + this.halfTaps > this.inCount - 1) break;
      const p = (this.nextOut * this.step) % this.phaseCount;
      const taps = this.phaseKernels[p];
      const base = i0 - (this.halfTaps - 1) - this.bufStart;
      let acc = 0;
      for (let k = 0; k < windowSpan; k++) {
        acc += this.buf[base + k] * taps[k];
      }
      outs.push(Math.max(-32768, Math.min(32767, Math.round(acc))));
      this.nextOut++;
    }
    const out = new Int16Array(outs.length);
    for (let i = 0; i < outs.length; i++) out[i] = outs[i];
    return out;
  }

  /** Drop history no future output's window can reach. */
  private compact(): void {
    const nextI0 = Math.floor(this.nextOut * this.step / this.phaseCount);
    const keepFrom = Math.max(this.bufStart, nextI0 - (this.halfTaps - 1));
    if (keepFrom <= this.bufStart) return;
    const drop = keepFrom - this.bufStart;
    this.buf = this.buf.slice(drop);
    this.bufStart = keepFrom;
  }
}

/** One-shot band-limited resample for whole-buffer paths (WAV, MP3). */
export function resampleBandLimited(
  pcm: Int16Array,
  srcRate: number,
  dstRate: number,
): Int16Array {
  if (srcRate === dstRate) return pcm;
  const r = new SincResampler(srcRate, dstRate);
  const a = r.push(pcm);
  const b = r.flush();
  if (b.length === 0) return a;
  const out = new Int16Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

function int16BytesToView(bytes: Uint8Array): Int16Array {
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
}

function viewToInt16Bytes(view: Int16Array): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

/**
 * Re-emit chunks with guaranteed even byte length so consumers can safely
 * construct Int16Array views. Odd bytes from upstream are carried into the
 * next chunk as `leftover`. Provider chunk boundaries are not sample-aligned
 * — HTTP/2 framing can split a 2-byte Int16 sample across two chunks, and
 * treating each chunk independently turns the second half into static.
 * Final trailing odd byte is zero-padded so the stream ends cleanly.
 */
async function* alignChunks(
  source: AsyncGenerator<PCMAudioChunk> | ReadableStream<Uint8Array>,
): AsyncGenerator<PCMAudioChunk> {
  let leftover = new Uint8Array(0);
  for await (const chunk of source) {
    if (!(chunk instanceof Uint8Array) || chunk.length === 0) continue;
    const combined = new Uint8Array(leftover.length + chunk.length);
    combined.set(leftover);
    combined.set(chunk, leftover.length);
    const evenLength = combined.length - (combined.length % 2);
    if (evenLength < 2) {
      leftover = combined;
      continue;
    }
    leftover = combined.slice(evenLength);
    yield combined.slice(0, evenLength);
  }
  if (leftover.length === 1) {
    const padded = new Uint8Array(2);
    padded.set(leftover);
    yield padded;
  } else if (leftover.length >= 2) {
    yield leftover;
  }
}

// ===========================================================================
// Format detection + decoding for the custom OpenAI-compatible path.
//
// Third-party "OpenAI-compatible" TTS servers (PocketTTS, Kokoro, etc.)
// routinely IGNORE `response_format: "pcm"` and return MP3 or WAV instead.
// Without detection, those bytes get played as raw PCM and the user hears
// static. The user shouldn't have to write a translation layer.
//
// Detection order (2026-11-13 revision): unambiguous magics (RIFF-hdr WAV,
// ID3 tag) win over everything — they cannot collide with PCM bytes. An
// explicit `audio/pcm` Content-Type is trusted over the bare MPEG sync
// heuristic: quiet PCM onsets collide with it (an int16 sample of -1 IS the
// two-byte sync FF FF — a misdetected sentence got pushed through the MP3
// decoder and came out as cassette-chew garbage). The bare sync only runs
// when the Content-Type carries no format information, and then only with
// full MPEG frame-header validation. Every demotion is reported in the
// result note so the caller can log it — no silent behavior flips.
// ===========================================================================

type DetectedAudioFormat = "pcm" | "wav" | "mp3";

export type FormatDetection = {
  format: DetectedAudioFormat;
  /** Set when magic bytes suggested a container we overrode — caller logs. */
  note?: string;
};

/**
 * MPEG audio frame header validation. A bare 0xFF sync + 0xE0 mask matches
 * ~1/2048 random byte pairs; the version/layer/bitrate/samplerate fields
 * must also be legal for a real frame. Free-format bitrate (index 0) is
 * rejected too: no encoder emits it by default, and int16 -1 (FF FF 00 00)
 * parses as exactly that pseudo-legal shape.
 */
function looksLikeMpegAudioFrame(head: Uint8Array): boolean {
  if (head.length < 4) return false;
  if (head[0] !== 0xFF || (head[1] & 0xE0) !== 0xE0) return false;
  const versionBits = (head[1] >> 3) & 0x3; // 11=MPEG1 10=MPEG2 00=MPEG2.5 01=reserved
  const layerBits = (head[1] >> 1) & 0x3; // 01=III 10=II 11=I 00=reserved
  if (versionBits === 0x1 || layerBits === 0x0) return false;
  const bitrateIndex = (head[2] >> 4) & 0xf;
  if (bitrateIndex === 0x0 || bitrateIndex === 0xf) return false;
  const sampleRateIndex = (head[2] >> 2) & 0x3;
  if (sampleRateIndex === 0x3) return false;
  return true;
}

/**
 * Identify the audio container from the first non-empty chunk + Content-Type.
 * See the section comment for the trust order and why the bare MPEG sync
 * alone is never enough.
 */
export function detectAudioFormat(
  contentType: string | null,
  head: Uint8Array,
): FormatDetection {
  const ct = (contentType || "").toLowerCase();
  const bareSync = head.length >= 2 && head[0] === 0xFF &&
    (head[1] & 0xE0) === 0xE0;
  // WAV: "RIFF"...."WAVE" — 8 specific bytes, cannot collide with PCM.
  if (
    head.length >= 12 &&
    head[0] === 0x52 && head[1] === 0x49 &&
    head[2] === 0x46 && head[3] === 0x46 &&
    head[8] === 0x57 && head[9] === 0x41 &&
    head[10] === 0x56 && head[11] === 0x45
  ) {
    return { format: "wav" };
  }
  // MP3 with an ID3 tag — "ID3", cannot collide with PCM.
  if (
    head.length >= 3 && head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33
  ) {
    return { format: "mp3" };
  }
  if (ct.includes("mpeg") || ct.includes("mp3")) {
    return { format: "mp3" };
  }
  if (ct.includes("wav") || ct.includes("wave") || ct.includes("x-wav")) {
    return { format: "wav" };
  }
  if (ct.includes("pcm")) {
    // The server declared raw PCM — trust it over the sync heuristic.
    if (bareSync) {
      return {
        format: "pcm",
        note:
          `first bytes looked like an MPEG sync but Content-Type says PCM — ` +
          `trusting Content-Type (quiet-onset sample collision guard)`,
      };
    }
    return { format: "pcm" };
  }
  if (bareSync) {
    if (looksLikeMpegAudioFrame(head)) return { format: "mp3" };
    return {
      format: "pcm",
      note:
        `first bytes matched the MPEG sync but failed frame validation — treating as PCM`,
    };
  }
  return { format: "pcm" };
}

/**
 * Parse a WAV container and return mono Int16 PCM samples + the source sample
 * rate. Walks chunks to find fmt + data (handles LIST/INFO chunks between
 * them). Supports 16-bit signed PCM only — that's what TTS servers return.
 * Stereo input is downmixed to mono.
 */
function parseWav(
  buffer: Uint8Array,
): { samples: Int16Array; sampleRate: number } {
  if (buffer.length < 44) {
    throw new Error(`WAV too short (${buffer.length} bytes)`);
  }
  const view = new DataView(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  );
  let offset = 12; // skip RIFF header
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let dataOffset = 0;
  let dataLength = 0;
  while (offset + 8 <= buffer.length) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      if (offset + 24 > buffer.length) break;
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bitsPerSample = view.getUint16(offset + 22, true);
    } else if (id === "data") {
      dataOffset = offset + 8;
      dataLength = Math.min(size, buffer.length - dataOffset);
      break;
    }
    // Chunks are word-aligned (padded to even length).
    offset += 8 + size + (size % 2);
  }
  if (!sampleRate || !dataOffset) {
    throw new Error("WAV missing fmt or data chunk");
  }
  if (bitsPerSample !== 16) {
    throw new Error(
      `WAV unsupported bit depth: ${bitsPerSample} (only 16-bit supported)`,
    );
  }
  if (channels < 1 || channels > 2) {
    throw new Error(`WAV unsupported channel count: ${channels}`);
  }
  const sampleCount = Math.floor(dataLength / 2);
  const interleaved = new Int16Array(
    buffer.buffer,
    buffer.byteOffset + dataOffset,
    sampleCount,
  );
  if (channels === 1) {
    // Copy out so callers don't hold the full body buffer alive.
    return { samples: interleaved.slice(), sampleRate };
  }
  // Stereo → mono downmix.
  const mono = new Int16Array(Math.floor(sampleCount / 2));
  for (let i = 0, j = 0; i < mono.length; i++, j += 2) {
    const mixed = (interleaved[j] + interleaved[j + 1]) * 0.5;
    mono[i] = Math.max(-32768, Math.min(32767, Math.round(mixed)));
  }
  return { samples: mono, sampleRate };
}

/**
 * Module-level MPEGDecoder singleton. WASM compile is ~50ms one-time; keep
 * the instance alive across TTS calls. The decoder caches prior frame state
 * for the MP3 bit reservoir, so `reset()` between unrelated streams is
 * mandatory (called in decodeMp3).
 */
let mp3DecoderInstance: MPEGDecoder | null = null;
let mp3DecoderInitPromise: Promise<MPEGDecoder> | null = null;

async function getMp3Decoder(): Promise<MPEGDecoder> {
  if (mp3DecoderInstance) return mp3DecoderInstance;
  if (!mp3DecoderInitPromise) {
    mp3DecoderInitPromise = (async () => {
      const dec = new MPEGDecoder();
      await dec.ready;
      mp3DecoderInstance = dec;
      return dec;
    })();
  }
  return mp3DecoderInitPromise;
}

/**
 * Decode a complete MP3 byte buffer to mono Int16 PCM. mpg123-decoder returns
 * Float32 planar samples at the MP3's native sample rate (usually 24kHz for
 * TTS, but we trust whatever the decoder reports). Caller resamples to the
 * pipeline rate.
 */
async function decodeMp3(
  bytes: Uint8Array,
): Promise<{ samples: Int16Array; sampleRate: number }> {
  const decoder = await getMp3Decoder();
  await decoder.reset();
  const decoded = decoder.decode(bytes);
  if (!decoded || !decoded.channelData || !decoded.channelData.length) {
    throw new Error("MP3 decoder returned no samples");
  }
  const left = decoded.channelData[0];
  const right = decoded.channelData[1];
  const out = new Int16Array(left.length);
  if (right) {
    for (let i = 0; i < left.length; i++) {
      const m = (left[i] + right[i]) * 0.5;
      out[i] = Math.max(-1, Math.min(1, m)) * 0x7FFF;
    }
  } else {
    for (let i = 0; i < left.length; i++) {
      out[i] = Math.max(-1, Math.min(1, left[i])) * 0x7FFF;
    }
  }
  return { samples: out, sampleRate: decoded.sampleRate };
}

/**
 * Parse MiniMax SSE chunks. Each `data:` block contains JSON with hex-encoded
 * PCM in `data.audio`. Skip `extra_info` blocks. Flush whatever remains in
 * the buffer after the stream ends — this is the buffer_remaining bug from
 * the shelved Pipecat code.
 */
async function* streamMinimax(
  text: string,
  settings: MinimaxTTSSettings,
): AsyncGenerator<PCMAudioChunk> {
  ensureRealKey("Minimax TTS", settings.apiKey);
  const resp = await fetchWithHeaderTimeout(
    "https://api.minimax.io/v1/t2a_v2",
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${settings.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: settings.model || "speech-2.8-hd",
        text,
        stream: true,
        output_format: "hex",
        voice_setting: {
          voice_id: settings.voiceId,
          speed: 1,
          vol: 1,
          pitch: 0,
        },
        audio_setting: {
          sample_rate: TARGET_SAMPLE_RATE,
          bitrate: 128000,
          format: "pcm",
          channel: 1,
        },
      }),
    },
  );

  if (!resp.ok) {
    let msg = `MiniMax HTTP ${resp.status}`;
    try {
      const body = await resp.json() as Record<string, unknown>;
      const baseResp = body.base_resp as Record<string, unknown> | undefined;
      if (baseResp?.status_msg) msg = String(baseResp.status_msg);
    } catch { /* ignore */ }
    throw new Error(msg);
  }

  if (!resp.body) throw new Error("MiniMax response body is null");

  const decoder = new TextDecoder();
  let buffer = new Uint8Array(0);
  let dataBlocksFound = 0;

  const parseDataBlock = (data: Uint8Array): Uint8Array | null => {
    const text = decoder.decode(data).trim();
    const jsonStr = text.startsWith("data:") ? text.slice(5).trim() : text;
    if (!jsonStr) return null;
    try {
      const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
      if ("extra_info" in parsed) return null;
      const chunkData = parsed.data as Record<string, unknown> | undefined;
      const hex = chunkData?.audio as string | undefined;
      if (!hex) return null;
      const bytes = new Uint8Array(hex.length / 2);
      for (let i = 0; i < hex.length; i += 2) {
        bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
      }
      return bytes;
    } catch {
      return null;
    }
  };

  yield* alignChunks((async function* () {
    for await (const chunk of resp.body!) {
      const newBuffer = new Uint8Array(buffer.length + chunk.length);
      newBuffer.set(buffer);
      newBuffer.set(chunk, buffer.length);
      buffer = newBuffer;

      while (true) {
        const start = buffer.findIndex((b, i) =>
          i + 4 < buffer.length &&
          b === 0x64 && buffer[i + 1] === 0x61 &&
          buffer[i + 2] === 0x74 && buffer[i + 3] === 0x61 &&
          buffer[i + 4] === 0x3a
        );
        if (start === -1) break;
        const nextStart = buffer.findIndex((b, i) =>
          i > start + 5 && i + 4 < buffer.length &&
          b === 0x64 && buffer[i + 1] === 0x61 &&
          buffer[i + 2] === 0x74 && buffer[i + 3] === 0x61 &&
          buffer[i + 4] === 0x3a
        );
        if (nextStart === -1) {
          if (start > 0) buffer = buffer.slice(start);
          break;
        }
        const dataBlock = buffer.slice(start, nextStart);
        buffer = buffer.slice(nextStart);
        dataBlocksFound++;
        const audio = parseDataBlock(dataBlock);
        if (audio && audio.length) yield audio;
      }
    }
    // Flush remaining buffer (the buffer_remaining fix from FixedMiniMaxTTSService)
    if (buffer.length > 5) {
      dataBlocksFound++;
      const audio = parseDataBlock(buffer);
      if (audio && audio.length) yield audio;
    }
    console.log(
      `[Voice:tts] MiniMax stream done: ${dataBlocksFound} data blocks`,
    );
  })());
}

async function* streamElevenLabs(
  text: string,
  settings: ElevenLabsTTSSettings,
): AsyncGenerator<PCMAudioChunk> {
  ensureRealKey("ElevenLabs TTS", settings.apiKey);
  const resp = await fetchWithHeaderTimeout(
    `https://api.elevenlabs.io/v1/text-to-speech/${settings.voiceId}?output_format=pcm_24000`,
    {
      method: "POST",
      headers: {
        "xi-api-key": settings.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text,
        model_id: settings.model,
        voice_settings: { stability: 0.5, similarity_boost: 0.5 },
      }),
    },
  );

  if (!resp.ok) {
    let msg = `ElevenLabs HTTP ${resp.status}`;
    try {
      const err = await resp.json() as Record<string, unknown>;
      const detail = err.detail as Record<string, unknown> | undefined;
      if (detail?.message) msg = String(detail.message);
    } catch { /* ignore */ }
    // 404 is almost always a voice_id that doesn't exist on the calling
    // account. Surface the suffix + model so users self-diagnose instead of
    // pasting bare "404" into a bug report.
    if (resp.status === 404) {
      const v = settings.voiceId || "(none)";
      const vSuffix = v.length > 4 ? v.slice(-4) : v;
      msg += ` — voiceId ends "${vSuffix}", model="${
        settings.model || "(default)"
      }". 404 usually means the voice ID isn't on this account.`;
    }
    throw new Error(msg);
  }

  if (!resp.body) throw new Error("ElevenLabs response body is null");
  // ElevenLabs streams raw PCM_24000 bytes; chunk boundaries are HTTP-framed
  // and can split Int16 samples. Align before yielding.
  yield* alignChunks(resp.body);
}

async function* streamOpenAICompatible(
  text: string,
  settings: OpenAITTSSettings | CustomTTSSettings,
): AsyncGenerator<PCMAudioChunk> {
  ensureRealKey("TTS", settings.apiKey);
  const baseUrl = settings.baseUrl.replace(/\/+$/, "");
  const resp = await fetchWithHeaderTimeout(`${baseUrl}/audio/speech`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${settings.apiKey || "not-needed"}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: settings.model,
      input: text,
      // Voice omitted when blank — some OpenAI-compatible servers
      // (Breeze TTS 2 via vLLM-Omni) have no voice field at all.
      ...(settings.voice ? { voice: settings.voice } : {}),
      response_format: "pcm",
    }),
  });

  if (!resp.ok) {
    let msg = `TTS HTTP ${resp.status}`;
    try {
      const err = await resp.json() as { error?: { message?: string } };
      if (err.error?.message) msg = err.error.message;
    } catch { /* ignore */ }
    // For custom OpenAI-compatible servers, 404 usually means the baseUrl
    // doesn't expose /audio/speech (some servers put it under /v1/ or use
    // a different route entirely). Surface what we hit so the user can
    // spot the mismatch in logs.
    if (resp.status === 404) {
      msg +=
        ` — POST ${baseUrl}/audio/speech not found. Check baseUrl (some servers want /v1, custom routes, or an adapter).`;
    }
    throw new Error(msg);
  }

  if (!resp.body) throw new Error("TTS response body is null");

  // We request `response_format: "pcm"` for low-latency streaming. Most
  // spec-compliant servers honor it and return raw 24kHz Int16 PCM that
  // passes straight through. But many "OpenAI-compatible" servers
  // (PocketTTS, Kokoro, etc.) ignore the parameter and return MP3 or WAV
  // instead. Detect on the first chunk and switch paths accordingly.
  //
  // MP3/WAV can't be played by streaming chunks — they have headers + (for
  // MP3) a bit reservoir that requires the whole file. So those paths
  // buffer the entire body and decode at the end. The latency hit is real
  // (a sentence-length decode is ~50-100ms on top of the network wait), but
  // it's better than static, and the walkie-talkie model tolerates it.
  const contentType = resp.headers.get("Content-Type");
  // Raw PCM carries no in-band rate metadata. Resolution order: a
  // Content-Type `rate=` hint (servers that send one are authoritative
  // about their own stream), then the profile's pcmSampleRate setting,
  // then the 24000 assumption (what OpenAI's `pcm` format emits).
  const headerRate = rateFromContentType(contentType);
  const configuredRate = sanePcmRate(settings.pcmSampleRate);
  const srcRate = headerRate ?? configuredRate ?? DEFAULT_PCM_SOURCE_RATE;
  let format: DetectedAudioFormat | null = null;
  let leftover = new Uint8Array(0);
  const buffered: Uint8Array[] = [];
  let bufferedTotal = 0;
  let resampler: SincResampler | undefined;

  for await (const chunk of resp.body) {
    if (!(chunk instanceof Uint8Array) || chunk.length === 0) continue;
    if (format === null) {
      const detection = detectAudioFormat(contentType, chunk);
      format = detection.format;
      if (format !== "pcm") {
        console.log(
          `[Voice:tts] Custom server returned ${format} ` +
            `(requested pcm) — decoding transparently. Content-Type: ${
              contentType || "(none)"
            }`,
        );
      } else if (detection.note) {
        // Not silent: a misdetection here is what garbled sentences sound
        // like, so every override says so in the journal.
        console.log(
          `[Voice:tts] Custom PCM retained despite suspicious first bytes — ${detection.note}. Content-Type: ${
            contentType || "(none)"
          }`,
        );
      } else if (srcRate !== TARGET_SAMPLE_RATE) {
        const source = headerRate
          ? "Content-Type"
          : configuredRate
          ? "pcmSampleRate setting"
          : "default assumption";
        console.log(
          `[Voice:tts] Custom PCM source rate ${srcRate} Hz (${source}) — ` +
            `resampling to ${TARGET_SAMPLE_RATE} Hz. If pitch/speed sound ` +
            `wrong, set the PCM rate in Settings → Voice.`,
        );
      }
    }
    if (format !== "pcm") {
      buffered.push(chunk);
      bufferedTotal += chunk.length;
      continue;
    }
    // Raw PCM streaming path: byte-align chunks, then resample to the
    // pipeline rate on the fly (or pass through when rates already match).
    const combined = new Uint8Array(leftover.length + chunk.length);
    combined.set(leftover);
    combined.set(chunk, leftover.length);
    const evenLength = combined.length - (combined.length % 2);
    if (evenLength < 2) {
      leftover = combined;
      continue;
    }
    const usable = combined.slice(0, evenLength);
    leftover = combined.slice(evenLength);
    if (srcRate === TARGET_SAMPLE_RATE) {
      yield usable;
      continue;
    }
    resampler ??= new SincResampler(srcRate, TARGET_SAMPLE_RATE);
    const out = resampler.push(int16BytesToView(usable));
    if (out.length) yield viewToInt16Bytes(out);
  }

  // Raw PCM final flush.
  if (format === "pcm") {
    if (resampler !== undefined) {
      const tail = resampler.flush();
      if (tail.length) yield viewToInt16Bytes(tail);
    } else if (leftover.length >= 2) {
      yield leftover;
    }
    return;
  }

  // No data arrived at all — common when a server accepts /audio/speech
  // but returns 200 with an empty body (Pocket's wrapper did this).
  if (format === null || bufferedTotal === 0) {
    throw new Error(
      "TTS returned 200 OK but empty body — server may not support this request shape. " +
        `Try a different response_format or check that ${baseUrl}/audio/speech is correct.`,
    );
  }

  // Combine buffered chunks for whole-file decode.
  const body = new Uint8Array(bufferedTotal);
  let offset = 0;
  for (const c of buffered) {
    body.set(c, offset);
    offset += c.length;
  }

  if (format === "wav") {
    const { samples, sampleRate } = parseWav(body);
    const rate = sanePcmRate(sampleRate);
    if (!rate) throw new Error(`WAV unsupported sample rate: ${sampleRate}`);
    const resampled = resampleBandLimited(samples, rate, TARGET_SAMPLE_RATE);
    yield viewToInt16Bytes(resampled);
    return;
  }

  // format === "mp3"
  const { samples, sampleRate } = await decodeMp3(body);
  const rate = sanePcmRate(sampleRate);
  if (!rate) throw new Error(`MP3 unsupported sample rate: ${sampleRate}`);
  const resampled = resampleBandLimited(samples, rate, TARGET_SAMPLE_RATE);
  yield viewToInt16Bytes(resampled);
}

/**
 * Stream synthesized speech for `text` from the profile's TTS provider.
 * Yields Int16 PCM at `TARGET_SAMPLE_RATE` mono, the rate the browser's
 * audio queue expects.
 */
export async function* streamTTS(
  text: string,
  profile: VoiceProfile,
): AsyncGenerator<PCMAudioChunk> {
  if (!text.trim()) return;
  const tts = profile.providerSettings.tts;

  if (tts.provider === "minimax") {
    if (!tts.minimax) throw new Error("Minimax TTS settings missing");
    yield* streamMinimax(text, tts.minimax);
    return;
  }
  if (tts.provider === "elevenlabs") {
    if (!tts.elevenlabs) throw new Error("ElevenLabs TTS settings missing");
    yield* streamElevenLabs(text, tts.elevenlabs);
    return;
  }
  if (tts.provider === "openai") {
    if (!tts.openai) throw new Error("OpenAI TTS settings missing");
    yield* streamOpenAICompatible(text, tts.openai);
    return;
  }
  if (tts.provider === "custom") {
    if (!tts.custom) throw new Error("Custom TTS settings missing");
    yield* streamOpenAICompatible(text, tts.custom);
    return;
  }
  throw new Error(`Unknown TTS provider: ${tts.provider}`);
}
