/**
 * Format-detection tests for the custom TTS path. The bare MPEG-sync
 * heuristic (0xFF + high-3-bits) collides with quiet PCM onsets: an int16
 * sample of -1 IS the bytes FF FF, and a sentence starting at that sample
 * was pushed through the MP3 decoder as cassette-chew garbage (diagnosed
 * 2026-11-13 — journal "Custom server returned mp3" against a
 * Content-Type: audio/pcm response). These tests pin the trust order:
 * unambiguous magics > explicit Content-Type > validated MPEG sync > PCM
 * default, with every demotion producing a note for the journal.
 */

import { assertEquals } from "@std/assert";
import { detectAudioFormat } from "../src/voice/tts.ts";

const hex = (s: string) =>
  Uint8Array.from(s.split(" ").map((b) => parseInt(b, 16)));

Deno.test("int16 -1 onset (FF FF 00 00) with audio/pcm stays PCM", () => {
  // The exact byte shape of the garbled sentence at 2026-11-13 11:23:47.
  const r = detectAudioFormat("audio/pcm", hex("ff ff 00 00 ff ff 02 00"));
  assertEquals(r.format, "pcm");
  assertEquals(typeof r.note, "string");
});

Deno.test("int16 -1 onset with no content-type fails frame validation", () => {
  // FF FF 00 00 parses as a pseudo-legal "free-format" frame; free-format
  // is rejected, so this must demote to PCM with a note.
  const r = detectAudioFormat(null, hex("ff ff 00 00"));
  assertEquals(r.format, "pcm");
  assertEquals(typeof r.note, "string");
});

Deno.test("real MPEG1 Layer III frame with no content-type detects as MP3", () => {
  // FF FB 90 00: MPEG1 Layer III, 128 kbps, 44100 Hz — legal frame.
  const r = detectAudioFormat(null, hex("ff fb 90 00 00 00 00 00"));
  assertEquals(r.format, "mp3");
  assertEquals(r.note, undefined);
});

Deno.test("real MP3 frame behind application/json still detects", () => {
  // The case magic detection was built for: servers that send JSON
  // content-types for binary bodies.
  const r = detectAudioFormat(
    "application/json",
    hex("ff fb 90 00 00 00 00 00"),
  );
  assertEquals(r.format, "mp3");
});

Deno.test("ID3 tag beats a lying audio/pcm content-type", () => {
  const head = new TextEncoder().encode("ID3\x04\x00\x00\x00\x00\x00\x00");
  const r = detectAudioFormat("audio/pcm", head);
  assertEquals(r.format, "mp3");
});

Deno.test("RIFF/WAVE header beats a lying audio/pcm content-type", () => {
  const head = new TextEncoder().encode("RIFF\x24\x00\x00\x00WAVEfmt ");
  const r = detectAudioFormat("audio/pcm", head);
  assertEquals(r.format, "wav");
});

Deno.test("quiet onset at sample -2 (FE FF) is plain PCM, no note", () => {
  const r = detectAudioFormat("audio/pcm", hex("fe ff fe ff fd ff ff ff"));
  assertEquals(r.format, "pcm");
  assertEquals(r.note, undefined);
});

Deno.test("audio/mpeg content-type is trusted regardless of bytes", () => {
  const r = detectAudioFormat("audio/mpeg", hex("00 00 00 00"));
  assertEquals(r.format, "mp3");
});

Deno.test("too-short head defaults to PCM", () => {
  assertEquals(detectAudioFormat(null, hex("ff")).format, "pcm");
  assertEquals(detectAudioFormat("audio/pcm", new Uint8Array(0)).format, "pcm");
});

Deno.test("no signal at all defaults to PCM", () => {
  const r = detectAudioFormat(null, hex("00 00 01 00 02 00"));
  assertEquals(r.format, "pcm");
  assertEquals(r.note, undefined);
});
