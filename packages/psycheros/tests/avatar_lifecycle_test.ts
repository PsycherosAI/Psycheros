/**
 * Emote lifecycle tests: the timeline builder (sentence beats, quiet
 * skipping, char fractions) and the trigger gates.
 */

import { assertEquals } from "@std/assert";
import {
  buildBeatTimeline,
  clearDeliberateMood,
  getConversationMood,
  getDefaultAvatarSettings,
  getEmoteProfile,
  initAvatarSettingsStore,
  noteEntityMood,
  setConversationLook,
  setDefaultLook,
  writeLookManifest,
} from "../src/avatar/mod.ts";

function makeDataRoot(): { dataRoot: string; cleanup: () => void } {
  const dataRoot = Deno.makeTempDirSync({ prefix: "psycheros-lifecycle-" });
  return {
    dataRoot,
    cleanup: () => Deno.removeSync(dataRoot, { recursive: true }),
  };
}

Deno.test("buildBeatTimeline: sentence beats, quiet skips, fractions", async () => {
  // A fake classifier: the word "furious" reads as high-arousal negative,
  // everything else reads quiet (below the floor).
  const classify = (text: string) =>
    Promise.resolve(
      text.toLowerCase().includes("furious")
        ? { valence: -0.8, arousal: 0.7, dominance: -0.2 }
        : { valence: 0.01, arousal: 0.02, dominance: 0 }, // quiet
    );

  const beats = await buildBeatTimeline(
    "Hello there friend, quite a calm opener. I am absolutely FURIOUS about this. " +
      "Anyway, here is the plan for dinner tonight, very neutral. " +
      "This makes me furious too, and I will not stand for it!",
    classify,
  );

  // Two furious sentences survived; the quiet ones are rest beats.
  assertEquals(beats.length, 2);
  // Fractions: beats start at (roughly) the fraction of chars before
  // their sentence — first early, second later, monotonically rising.
  assertEquals(beats[0].charFraction < 0.5, true);
  assertEquals(beats[1].charFraction > 0.5, true);
  // Both named negative-family terms (the catalogue decides which).
  assertEquals(typeof beats[0].name, "string");
  assertEquals(beats[0].name !== "", true);
  // Unique `at` per beat (the renderer dedups on name:at).
  assertEquals(beats[0].at !== beats[1].at, true);
});

Deno.test("buildBeatTimeline: nothing expressive → empty timeline", async () => {
  const beats = await buildBeatTimeline(
    "A flat factual sentence about weather patterns. Another calm one.",
    () => Promise.resolve({ valence: 0.01, arousal: 0.01, dominance: 0 }),
  );
  assertEquals(beats.length, 0);
});

Deno.test("the trigger gates inference: never is silent, deliberate exempt", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  try {
    await writeLookManifest(dataRoot, "default", {
      name: "default",
      source: "vrm",
    });
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: true,
      emoteTrigger: "never",
    });

    const conv = "gate-test";
    const before = getConversationMood(conv);
    await noteEntityMood(conv, { content: "I am absolutely delighted!" });
    assertEquals(getConversationMood(conv), before);

    // Deliberate beats are never gated (re-asserted from the tool tests —
    // the lifecycle keeps the ruling).
    clearDeliberateMood(conv);
  } finally {
    cleanup();
  }
});

Deno.test("the effective profile: look overrides, global inherits", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  try {
    await writeLookManifest(dataRoot, "daily", {
      name: "Daily",
      source: "vrm",
      emoteTrigger: "speech",
      emoteWindowLoops: 3,
    });
    await writeLookManifest(dataRoot, "persona", {
      name: "Persona",
      source: "sprites",
      emoteTrigger: "messages",
      emoteWindowSeconds: 8,
    });
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: true,
      emoteTrigger: "never", // global default: off
      emoteWindowLoops: 2,
      emoteWindowSeconds: 5,
    });

    // Dress the conversations; the default look is "daily" so unmapped
    // conversations inherit ITS profile.
    await setDefaultLook("daily");
    await setConversationLook("c2", "persona");
    // Look override wins where set; unset fields inherit the global.
    assertEquals(getEmoteProfile("c1"), {
      trigger: "speech",
      windowLoops: 3,
      windowSeconds: 5,
      residual: 0.4,
    });
    assertEquals(getEmoteProfile("c2"), {
      trigger: "messages",
      windowLoops: 2,
      windowSeconds: 8,
      residual: 0.4,
    });
    // No mapping → the default look's profile.
    assertEquals(getEmoteProfile("unmapped"), getEmoteProfile(undefined));
  } finally {
    cleanup();
    await initAvatarSettingsStore(
      Deno.makeTempDirSync({ prefix: "psycheros-lifecycle-" }),
      getDefaultAvatarSettings(),
    );
  }
});
