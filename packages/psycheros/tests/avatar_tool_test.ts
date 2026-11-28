/**
 * Avatar omnitool tests: move family resolution, deliberate beats, and
 * the deliberate-over-inference suppression.
 */

import { assertEquals } from "@std/assert";
import { avatarTool, buildWardrobeIndex } from "../src/tools/avatar.ts";
import {
  clearAllPoses,
  clearDeliberateMood,
  deleteLook,
  getAvatarSettings,
  getAvatarSettingsGlobals,
  getConversationLookKey,
  getDefaultAvatarSettings,
  getSustainedPose,
  getWornLookKey,
  initAvatarSettingsStore,
  isDeliberateMoodSuppressed,
  matchEmotionTerm,
  noteDeliberateMood,
  noteEntityMood,
  purgeConversationLookMappings,
  resolveMoveFamily,
  scanLooks,
  setConversationLook,
  setDefaultLook,
  writeLookManifest,
} from "../src/avatar/mod.ts";
import type { ConversationLookAdapter } from "../src/avatar/mod.ts";
import { invalidateLookCache } from "../src/avatar/looks.ts";
import { join } from "@std/path";

// The mood engine reads the emotes switch from the settings store.
await initAvatarSettingsStore(
  Deno.makeTempDirSync({ prefix: "psycheros-avatar-tool-test-" }),
  getDefaultAvatarSettings(),
);

const POOL = [
  "action_greeting.bvh",
  "action_greeting1.bvh",
  "action_jump.bvh",
  "action_walk.bvh",
  "action_run.bvh",
  "action_gaming.bvh",
  "dance_1.bvh",
  "dance_gangnam_style.bvh",
  "dance_rumba.bvh",
  "sit_idle.bvh",
  "kneel_idle.bvh",
  "laying_idle.bvh",
  "neutral.bvh",
  "anger.bvh",
];

Deno.test("move families resolve by alias, token, and fuzzy", () => {
  assertEquals(resolveMoveFamily("wave", POOL), [
    "action_greeting.bvh",
    "action_greeting1.bvh",
  ]);
  assertEquals(resolveMoveFamily("hello", POOL).length, 2);
  assertEquals(resolveMoveFamily("dance", POOL).length, 3);
  assertEquals(resolveMoveFamily("jump", POOL), ["action_jump.bvh"]);
  // Alias: lie → lay matches laying_idle.
  assertEquals(resolveMoveFamily("lie down", POOL), ["laying_idle.bvh"]);
  // Fuzzy: "walks" near-misses "walk".
  assertEquals(resolveMoveFamily("walks", POOL), ["action_walk.bvh"]);
  assertEquals(resolveMoveFamily("nonexistent", POOL), []);
});

Deno.test("deliberate beats carry term coordinates and suppress inference", async () => {
  const conv = "tool-test-conv";
  const beat = await noteDeliberateMood(conv, matchEmotionTerm("desire")!.term);
  assertEquals(beat?.name, "desire");
  // Deliberate axes are the catalogue coordinates ÷2 — non-trivial.
  if (beat) {
    assertEquals(beat.valence > 0.3, true);
    assertEquals(beat.arousal > 0, true);
  }

  // The inference defers to the deliberate choice for the WHOLE turn —
  // a tool-loop turn persists generations before AND after the tool.
  await noteEntityMood(conv, {
    thinking: "I am absolutely furious and screaming",
    content: "RAAAAAAGE",
  });
  await noteEntityMood(conv, {
    thinking: "still furious, planning my furious reply",
    content: "STILL RAGING",
  });
  const after = await import("../src/avatar/mod.ts").then((m) =>
    m.getConversationMood(conv)
  );
  assertEquals(after?.name, "desire");

  // NEXT TURN (a user message persisted): suppression lifts. The
  // timestamp-pair version latched permanently here when the deliberate
  // beat was the conversation's first mood event.
  assertEquals(isDeliberateMoodSuppressed(conv), true);
  clearDeliberateMood(conv);
  assertEquals(isDeliberateMoodSuppressed(conv), false);
  // (Real inference needs the classifier; the no-model test environment
  // asserts the guard, not the classification.)
});

Deno.test("deliberate neutral as first mood event does not latch", async () => {
  const conv = "latch-test-conv";
  await noteDeliberateMood(conv, null);
  const stored = await import("../src/avatar/mod.ts").then((m) =>
    m.getConversationMood(conv)
  );
  assertEquals(stored?.name, null);
  assertEquals(stored?.valence, 0);
  // Same turn: suppressed.
  await noteEntityMood(conv, { content: "furious words" });
  assertEquals(isDeliberateMoodSuppressed(conv), true);
  // Next turn: the lift works even when the deliberate beat was the
  // conversation's FIRST mood event.
  clearDeliberateMood(conv);
  assertEquals(isDeliberateMoodSuppressed(conv), false);
});

Deno.test("the trigger gates the classifier, never deliberate beats", async () => {
  const mod = await import("../src/avatar/mod.ts");
  const conv = "toggle-test-conv";
  await mod.initAvatarSettingsStore("/tmp/psycheros-avatar-tool-test-", {
    ...getDefaultAvatarSettings(),
    emoteTrigger: "never",
  });
  try {
    // Inferred: gated — the stored mood doesn't move (real inference
    // needs the classifier; the guard is what's asserted).
    const storedBefore = mod.getConversationMood(conv);
    await mod.noteEntityMood(conv, { content: "I am absolutely delighted!" });
    assertEquals(mod.getConversationMood(conv), storedBefore);
    // Deliberate: NOT gated — the entity's own choice always lands
    // (owner's ruling 2026-11-12), flagged deliberate for renderers.
    const beat = await mod.noteDeliberateMood(
      conv,
      matchEmotionTerm("rage")!.term,
    );
    assertEquals(beat?.name, "rage");
    assertEquals(beat?.deliberate, true);
    assertEquals(mod.getConversationMood(conv)?.name, "rage");
  } finally {
    await mod.initAvatarSettingsStore("/tmp/psycheros-avatar-tool-test-", {
      ...getDefaultAvatarSettings(),
    });
  }
});

Deno.test("wardrobe index + switching read the discovered looks", async () => {
  const dataRoot = Deno.makeTempDirSync({
    prefix: "psycheros-avatar-wardrobe-test-",
  });
  try {
    await writeLookManifest(dataRoot, "default", {
      name: "default",
      source: "sprites",
    });
    await writeLookManifest(dataRoot, "blue-outfit", {
      name: "Blue Outfit",
      source: "sprites",
    });
    await initAvatarSettingsStore(dataRoot, getDefaultAvatarSettings());

    // The wardrobe line comes from the scan, worn marker and all.
    assertEquals(
      buildWardrobeIndex(),
      "My wardrobe: Blue Outfit (2D sprite), default (2D sprite) — my everyday default.",
    );

    // Switching validates against a fresh scan and composes the target.
    const switched = await setDefaultLook("blue-outfit");
    assertEquals(switched?.defaultLook, "blue-outfit");
    assertEquals(getAvatarSettings().sprites.neutral, null);
    assertEquals(await setDefaultLook("nope"), null);

    // The scan still sees both looks after the switch.
    assertEquals((await scanLooks(dataRoot)).length, 2);
  } finally {
    Deno.removeSync(dataRoot, { recursive: true });
    await initAvatarSettingsStore(
      Deno.makeTempDirSync({ prefix: "psycheros-avatar-tool-test-" }),
      getDefaultAvatarSettings(),
    );
  }
});

/** In-memory conversation→look persistence (the DB adapter's stand-in). */
function fakeAdapter() {
  const rows = new Map<string, string>();
  const adapter: ConversationLookAdapter & { dump: () => Map<string, string> } =
    {
      list: () =>
        [...rows].map(([conversationId, lookKey]) => ({
          conversationId,
          lookKey,
        })),
      set: (c, k) => rows.set(c, k),
      clear: (c) => rows.delete(c),
      purgeLook: (k) => {
        for (const [c, key] of rows) if (key === k) rows.delete(c);
      },
      dump: () => rows,
    };
  return adapter;
}

Deno.test("a conversation wears its own look until reset", async () => {
  const dataRoot = Deno.makeTempDirSync({
    prefix: "psycheros-avatar-scene-test-",
  });
  const adapter = fakeAdapter();
  try {
    await writeLookManifest(dataRoot, "default", {
      name: "default",
      source: "vrm",
    });
    await writeLookManifest(dataRoot, "costume", {
      name: "Costume",
      source: "sprites",
    });
    await initAvatarSettingsStore(
      dataRoot,
      getDefaultAvatarSettings(),
      adapter,
    );

    // Undressed: every conversation composes the default.
    assertEquals(getAvatarSettings("date").source, "vrm");
    assertEquals(getWornLookKey("date"), "default");

    // The entity dresses the date conversation.
    assertEquals(await setConversationLook("date", "costume"), true);
    assertEquals(getAvatarSettings("date").source, "sprites");
    assertEquals(getWornLookKey("date"), "costume");
    // ...without touching anyone else.
    assertEquals(getAvatarSettings("study").source, "vrm");
    assertEquals(getConversationLookKey("study"), null);

    // Unknown looks are refused.
    assertEquals(await setConversationLook("date", "nope"), false);

    // Reset returns the conversation to the everyday default.
    assertEquals(await setConversationLook("date", null), true);
    assertEquals(getConversationLookKey("date"), null);
    assertEquals(getAvatarSettings("date").source, "vrm");

    // Mapping survives a store re-init (adapter is the persistence).
    await setConversationLook("date", "costume");
    await initAvatarSettingsStore(
      dataRoot,
      getDefaultAvatarSettings(),
      adapter,
    );
    assertEquals(getAvatarSettings("date").source, "sprites");

    // A mapping to a deleted look falls back to the default at compose.
    await deleteLook(dataRoot, "costume");
    await scanLooks(dataRoot);
    assertEquals(getAvatarSettings("date").source, "vrm");

    // The purge helper drops mapping state for a dying look.
    await setConversationLook("study", "default");
    purgeConversationLookMappings("default");
    assertEquals(adapter.dump().has("study"), false);
  } finally {
    Deno.removeSync(dataRoot, { recursive: true });
    await initAvatarSettingsStore(
      Deno.makeTempDirSync({ prefix: "psycheros-avatar-tool-test-" }),
      getDefaultAvatarSettings(),
    );
  }
});

Deno.test("a look named default is wearable by name; reset words take only unknown names", async () => {
  const dataRoot = Deno.makeTempDirSync({
    prefix: "psycheros-avatar-namedefault-test-",
  });
  try {
    await writeLookManifest(dataRoot, "default", {
      name: "default",
      source: "vrm",
    });
    await writeLookManifest(dataRoot, "sample", {
      name: "Sample",
      source: "sprites",
    });
    await initAvatarSettingsStore(dataRoot, getDefaultAvatarSettings());
    // The everyday default is sample — "default" is a look like any other
    // (the seeded first look on every install wears this key).
    await setDefaultLook("sample");
    const ctx = {
      toolCallId: "test",
      conversationId: "namedefault-conv",
      config: { dataRoot },
    } as Parameters<typeof avatarTool.execute>[1];

    // change look:"default" WEARS the look — the reset word must not
    // shadow it (it used to, which un-adressed the seeded VRM look).
    await avatarTool.execute({ action: "change", look: "default" }, ctx);
    assertEquals(getConversationLookKey("namedefault-conv"), "default");

    // everywhere:true can tag the look named "default" as everyday.
    await avatarTool.execute(
      { action: "change", look: "default", everywhere: true },
      ctx,
    );
    assertEquals(getAvatarSettingsGlobals().defaultLook, "default");

    // Reset still works, through its other words.
    await avatarTool.execute({ action: "change", look: "reset" }, ctx);
    assertEquals(getConversationLookKey("namedefault-conv"), null);

    // everywhere + a reset word is refused — no default change.
    const refused = await avatarTool.execute(
      { action: "change", look: "reset", everywhere: true },
      ctx,
    );
    assertEquals(getAvatarSettingsGlobals().defaultLook, "default");
    assertEquals(refused.content.includes("resets me"), true);
  } finally {
    Deno.removeSync(dataRoot, { recursive: true });
    await initAvatarSettingsStore(
      Deno.makeTempDirSync({ prefix: "psycheros-avatar-tool-test-" }),
      getDefaultAvatarSettings(),
    );
  }
});

Deno.test("the pose action records sustained poses and clears on reset", async () => {
  const dataRoot = Deno.makeTempDirSync({
    prefix: "psycheros-avatar-pose-test-",
  });
  clearAllPoses();
  try {
    await writeLookManifest(dataRoot, "default", {
      name: "default",
      source: "vrm",
    });
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: true,
    });
    // A shared animation pool with a dance family take.
    Deno.mkdirSync(`${dataRoot}/.psycheros/avatar/animations`, {
      recursive: true,
    });
    Deno.writeTextFileSync(
      `${dataRoot}/.psycheros/avatar/animations/dance_1.bvh`,
      "fake",
    );

    const ctx = {
      toolCallId: "test",
      conversationId: "pose-conv",
      config: { dataRoot },
    } as Parameters<typeof avatarTool.execute>[1];

    // Sustained: recorded for SA + the late-join seed.
    await avatarTool.execute(
      { action: "pose", pose: "dance", sustain: true },
      ctx,
    );
    assertEquals(getSustainedPose("pose-conv")?.family, "dance");
    assertEquals(getSustainedPose("pose-conv")?.file, "dance_1.bvh");
    // The clip's address rides along — a pipeline's renderer fetches it.
    const url = getAvatarSettings("pose-conv").pose?.url ?? "";
    assertEquals(
      url.startsWith("/avatar-assets/animations/dance_1.bvh?v="),
      true,
      url,
    );

    // Transient: no sustained record (the tool-call history is it).
    await avatarTool.execute({ action: "pose", pose: "dance" }, ctx);
    assertEquals(getSustainedPose("pose-conv"), null);

    // Sustain then reset: cleared.
    await avatarTool.execute(
      { action: "pose", pose: "dance", sustain: true },
      ctx,
    );
    await avatarTool.execute({ action: "pose", pose: "neutral" }, ctx);
    assertEquals(getSustainedPose("pose-conv"), null);
  } finally {
    Deno.removeSync(dataRoot, { recursive: true });
    clearAllPoses();
    await initAvatarSettingsStore(
      Deno.makeTempDirSync({ prefix: "psycheros-avatar-tool-test-" }),
      getDefaultAvatarSettings(),
    );
  }
});

Deno.test("a look from a custom pipeline takes poses; a flat look still refuses them", async () => {
  const dataRoot = Deno.makeTempDirSync({
    prefix: "psycheros-avatar-pose-pipeline-",
  });
  clearAllPoses();
  try {
    await writeLookManifest(dataRoot, "default", {
      name: "default",
      source: "sprites",
    });
    await writeLookManifest(dataRoot, "paper", {
      name: "Paper",
      source: "canvas-puppet",
    });
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: true,
    });
    Deno.mkdirSync(`${dataRoot}/.psycheros/avatar/animations`, {
      recursive: true,
    });
    Deno.writeTextFileSync(
      `${dataRoot}/.psycheros/avatar/animations/dance_1.bvh`,
      "fake",
    );

    const ctx = {
      toolCallId: "test",
      conversationId: "pipeline-conv",
      config: { dataRoot },
    } as Parameters<typeof avatarTool.execute>[1];

    // A sprite look has no body to pose: refused, nothing recorded.
    const flat = await avatarTool.execute(
      { action: "pose", pose: "dance", sustain: true },
      ctx,
    );
    assertEquals(String(flat.content).includes("flat image"), true);
    assertEquals(getSustainedPose("pipeline-conv"), null);

    // The pipeline's look: posed like a 3D one, and the renderer is given
    // the clip's address.
    await setConversationLook("pipeline-conv", "paper");
    const posed = await avatarTool.execute(
      { action: "pose", pose: "dance", sustain: true },
      ctx,
    );
    assertEquals(
      posed.content,
      "I hold the pose — dance 1 — until I change it. My expressions keep moving; my body stays.",
    );
    const held = getSustainedPose("pipeline-conv");
    assertEquals(held?.file, "dance_1.bvh");
    assertEquals(
      String(held?.url).startsWith("/avatar-assets/animations/dance_1.bvh?v="),
      true,
      String(held?.url),
    );
    const composed = getAvatarSettings("pipeline-conv");
    assertEquals(composed.source, "canvas-puppet");
    assertEquals(composed.pose?.sustained, true);
    assertEquals(composed.pose?.url, held?.url);

    // Reset reaches the pipeline the same way.
    await avatarTool.execute({ action: "pose", pose: "neutral" }, ctx);
    assertEquals(getSustainedPose("pipeline-conv"), null);
    assertEquals(getAvatarSettings("pipeline-conv").pose, null);
  } finally {
    Deno.removeSync(dataRoot, { recursive: true });
    clearAllPoses();
    await initAvatarSettingsStore(
      Deno.makeTempDirSync({ prefix: "psycheros-avatar-tool-test-" }),
      getDefaultAvatarSettings(),
    );
  }
});

Deno.test("special emotes: scan, resolution, hold, and reset", async () => {
  const dataRoot = Deno.makeTempDirSync({ prefix: "psycheros-specials-" });
  invalidateLookCache();
  try {
    await writeLookManifest(dataRoot, "default", {
      name: "Default",
      source: "sprites",
    });
    const lookPath = join(
      dataRoot,
      ".psycheros",
      "avatar",
      "looks",
      "default",
    );
    Deno.mkdirSync(lookPath, { recursive: true });
    const px = new Uint8Array([1, 2, 3]);
    Deno.writeFileSync(join(lookPath, "sprite-neutral.png"), px);
    Deno.writeFileSync(join(lookPath, "sprite-special-tip-hat.png"), px);
    Deno.writeFileSync(join(lookPath, "sprite-special-wink.png"), px);
    Deno.writeFileSync(join(lookPath, "sprite-special-wink-2.png"), px);
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: true,
      defaultLook: "default",
    });
    await scanLooks(dataRoot);

    // Scan: terms discovered, takes pooled.
    const settings = getAvatarSettings("conv-1");
    assertEquals(
      Object.keys(settings.specialEmotes).sort(),
      ["tip-hat", "wink"],
    );
    assertEquals(settings.specialEmotes.wink.length, 2);

    const mod = await import("../src/avatar/mod.ts");
    const ctx = {
      toolCallId: "t",
      conversationId: "conv-1",
      config: { dataRoot },
    } as never;

    // A loosely typed name resolves the special (exact after
    // normalization); specials beat the emotion vocabulary.
    const r1 = await avatarTool.execute(
      { action: "emote", emote: "Tip Hat!" },
      ctx,
    );
    assertEquals(r1.content.includes("perform tip-hat"), true);
    assertEquals(mod.getConversationSpecial("conv-1")?.term, "tip-hat");
    assertEquals(mod.getConversationSpecial("conv-1")?.hold, false);

    // hold:true rides the payload (held until changed).
    await avatarTool.execute(
      { action: "emote", emote: "wink", hold: true },
      ctx,
    );
    assertEquals(mod.getConversationSpecial("conv-1")?.hold, true);

    // A reset word settles the face AND clears the special.
    await avatarTool.execute({ action: "emote", emote: "neutral" }, ctx);
    assertEquals(mod.getConversationSpecial("conv-1"), null);

    // Emotions still resolve (no shadowing — different names), and the
    // legacy `emotion` alias keeps remembered old-style calls working.
    const r4 = await avatarTool.execute(
      { action: "emote", emotion: "joy" },
      ctx,
    );
    assertEquals(r4.content.includes("joy"), true);
  } finally {
    invalidateLookCache();
    await initAvatarSettingsStore(
      Deno.makeTempDirSync({ prefix: "psycheros-avatar-tool-test-" }),
      getDefaultAvatarSettings(),
    );
    Deno.removeSync(dataRoot, { recursive: true });
  }
});
