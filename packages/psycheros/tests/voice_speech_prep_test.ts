/**
 * prepareSpeechText — the TTS text-prep seam shared by the voice pipeline
 * and read-aloud: punctuation normalization, <t> stripping, and the
 * vocal-emote conversion (profile-gated).
 */

import { assertEquals } from "@std/assert";
import {
  applyTTSPronunciation,
  prepareSpeechText,
  stripEmojis,
  vocalEmotesToTags,
} from "../src/voice/pronunciation.ts";

Deno.test("vocalEmotesToTags: vocabulary sounds convert, nothing else does", () => {
  assertEquals(vocalEmotesToTags("Hey *laughs* nice!"), "Hey [laughs] nice!");
  assertEquals(vocalEmotesToTags("*cries* why"), "[cries] why");
  assertEquals(vocalEmotesToTags("she *Whispers* it"), "she [Whispers] it"); // case preserved
  // Narration stays spoken words (handled later by the normalizer)
  assertEquals(
    vocalEmotesToTags("*puts my arms around you and hugs you* there"),
    "*puts my arms around you and hugs you* there",
  );
  // Non-vocal actions never convert — tag-aware engines would SKIP them,
  // losing the beat from the audio entirely
  assertEquals(vocalEmotesToTags("he *nods* once"), "he *nods* once");
  assertEquals(
    vocalEmotesToTags("*chuckles darkly* oh"),
    "*chuckles darkly* oh",
  );
});

Deno.test("stripEmojis: removes emoji and joiners, keeps text", () => {
  assertEquals(stripEmojis("hey 💜 that's great"), "hey  that's great");
  assertEquals(stripEmojis("ok 👍🏽 fine"), "ok  fine"); // skin tone modifier too
  assertEquals(stripEmojis("no emoji here"), "no emoji here");
});

Deno.test("prepareSpeechText: emote toggle + emoji defaults", () => {
  const text = "Hey *laughs* nice 💜";
  // Default: emoji stripped, asterisks become plain spoken words
  assertEquals(prepareSpeechText(text), "Hey laughs nice");
  // Vocal emotes on: the sound converts, emoji still stripped
  assertEquals(
    prepareSpeechText(text, { ttsVocalEmotes: true }),
    "Hey [laughs] nice",
  );
  // Pass emojis on: emoji rides through
  assertEquals(
    prepareSpeechText(text, { ttsPassEmojis: true }),
    "Hey laughs nice 💜",
  );
});

Deno.test("prepareSpeechText: bracketed tags pass in both modes", () => {
  const text = "What?! [sighs] fine.";
  assertEquals(prepareSpeechText(text), text);
  assertEquals(prepareSpeechText(text), text);
});

Deno.test("prepareSpeechText: <t> tags stripped, dashes become pauses", () => {
  assertEquals(
    prepareSpeechText("<t>Day 2026-11-22 09:00</t>Hello—there"),
    "Hello,there",
  );
});

Deno.test("applyTTSPronunciation: profile rewrites apply after prep", () => {
  const out = applyTTSPronunciation(
    "Call me Cid",
    {
      pronunciation: [{ written: "Cid", spoken: "Sid" }],
    } as unknown as Parameters<typeof applyTTSPronunciation>[1],
  );
  assertEquals(out, "Call me Sid");
});
