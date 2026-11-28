/**
 * Band-limited resampler tests. The walkie-talkie TTS pipeline moved from
 * a 16kHz target with linear resampling to a 24kHz target with a
 * windowed-sinc resampler: the linear path aliased on downsampling
 * (energy above the target Nyquist folding back into the audible band —
 * harshness on sibilants) and the 16kHz cap muted treble. These tests pin
 * the replacement contract: passthrough at equal rates, tone frequency
 * preservation, stopband suppression, output length proportionality, and
 * chunking-independence (streamed output must equal one-shot output).
 */

import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import { resampleBandLimited, SincResampler } from "../src/voice/tts.ts";

function sine(
  freqHz: number,
  rate: number,
  seconds: number,
  amp = 0.8,
): Int16Array {
  const n = Math.floor(rate * seconds);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = Math.round(
      Math.sin(2 * Math.PI * freqHz * i / rate) * amp * 32767,
    );
  }
  return out;
}

function rms(pcm: Int16Array): number {
  let acc = 0;
  for (let i = 0; i < pcm.length; i++) acc += pcm[i] * pcm[i];
  return Math.sqrt(acc / Math.max(1, pcm.length)) / 32768;
}

function zeroCrossings(pcm: Int16Array): number {
  let c = 0;
  for (let i = 1; i < pcm.length; i++) {
    if ((pcm[i - 1] < 0 && pcm[i] >= 0) || (pcm[i - 1] >= 0 && pcm[i] < 0)) c++;
  }
  return c;
}

Deno.test("resampler passes through unchanged at equal rates", () => {
  const pcm = sine(1000, 24000, 0.5);
  const out = resampleBandLimited(pcm, 24000, 24000);
  assertEquals(out, pcm);
});

Deno.test("tone frequency preserved across downsampling", () => {
  const pcm = sine(1000, 44100, 1.0);
  const out = resampleBandLimited(pcm, 44100, 24000);
  assertEquals(out.length, 24000);
  // Trim the window edges (first/last outputs read padded silence).
  const core = out.slice(64, out.length - 64);
  const measuredHz = zeroCrossings(core) / 2 / (core.length / 24000);
  assertAlmostEquals(measuredHz, 1000, 15); // within 1.5%
});

Deno.test("above-Nyquist energy is suppressed, not aliased", () => {
  // 15kHz at a 48kHz source is above the 12kHz target Nyquist. With the
  // old linear resampler it folded back into the audible band; the
  // windowed sinc must attenuate it into the stopband instead.
  const pcm = sine(15000, 48000, 1.0);
  const out = resampleBandLimited(pcm, 48000, 24000);
  assert(
    rms(out) < rms(pcm) * 0.05,
    `expected suppression, got ${rms(out)} vs ${rms(pcm)}`,
  );
});

Deno.test("output length is proportional for upsampling", () => {
  const pcm = sine(800, 16000, 0.5);
  assertEquals(resampleBandLimited(pcm, 16000, 24000).length, 12000);
});

Deno.test("streaming output is identical regardless of chunking", () => {
  const pcm = sine(500, 32000, 0.3);
  const oneShot = resampleBandLimited(pcm, 32000, 24000);

  const r = new SincResampler(32000, 24000);
  const sizes = [1, 7, 3, 512, 64, 1000, 5, 2048, 33];
  const parts: Int16Array[] = [];
  let pos = 0;
  let si = 0;
  while (pos < pcm.length) {
    const take = Math.min(sizes[si % sizes.length], pcm.length - pos);
    const out = r.push(pcm.slice(pos, pos + take));
    if (out.length) parts.push(out);
    pos += take;
    si++;
  }
  const tail = r.flush();
  if (tail.length) parts.push(tail);

  const streamed = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    streamed.set(p, o);
    o += p.length;
  }
  assertEquals(streamed.length, oneShot.length);
  assertEquals(streamed, oneShot);
});
