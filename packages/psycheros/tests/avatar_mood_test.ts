/**
 * Avatar mood engine tests: sprite-name matching, umbrella assignment
 * (derived feelings-wheel), and the grouped vocabulary.
 */

import { assertEquals } from "@std/assert";
import {
  catalogueByUmbrella,
  matchEmotionTerm,
  UMBRELLA_TERMS,
  umbrellaFor,
} from "../src/avatar/mod.ts";

Deno.test("matchEmotionTerm resolves exact, case, and punctuation", () => {
  assertEquals(matchEmotionTerm("joy")?.term, "joy");
  assertEquals(matchEmotionTerm("JOY")?.term, "joy");
  assertEquals(matchEmotionTerm("Affection!")?.term, "affection");
});

Deno.test("matchEmotionTerm resolves substrings and near-misses", () => {
  assertEquals(matchEmotionTerm("joyful")?.term, "joy");
  assertEquals(matchEmotionTerm("angery")?.term, "anger");
});

Deno.test("matchEmotionTerm rejects unrecognized names", () => {
  assertEquals(matchEmotionTerm("smug"), null);
  assertEquals(matchEmotionTerm(""), null);
  assertEquals(matchEmotionTerm("12345"), null);
});

Deno.test("every catalogue term maps to an umbrella", () => {
  const groups = catalogueByUmbrella();
  const umbrellas = Object.keys(groups);
  assertEquals(umbrellas.length, UMBRELLA_TERMS.length);
  for (const terms of Object.values(groups)) {
    for (const term of terms) {
      assertEquals(
        umbrellas.includes(umbrellaFor(term)),
        true,
        `${term} resolved outside the umbrella set`,
      );
    }
  }
});

Deno.test("umbrella assignment matches the derived feelings-wheel", () => {
  // Grounded against real catalogue coordinates — geometry-derived, with
  // the wheel overrides for the interpersonal-warmth family.
  assertEquals(umbrellaFor("desire"), "affection");
  assertEquals(umbrellaFor("lust"), "affection");
  assertEquals(umbrellaFor("love"), "affection");
  assertEquals(umbrellaFor("passion"), "affection");
  assertEquals(umbrellaFor("being moved"), "affection");
  assertEquals(umbrellaFor("longing"), "affection");
  assertEquals(umbrellaFor("terror"), "fear");
  assertEquals(umbrellaFor("gloom"), "sadness");
  assertEquals(umbrellaFor("rage"), "anger");
  assertEquals(umbrellaFor("disgust"), "anger");
  assertEquals(umbrellaFor("shock"), "surprise");
  assertEquals(umbrellaFor("thrill"), "surprise");
});

Deno.test("umbrella terms umbrella to themselves", () => {
  for (const term of UMBRELLA_TERMS) {
    assertEquals(umbrellaFor(term), term);
  }
});
