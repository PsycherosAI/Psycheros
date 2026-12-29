/**
 * Stage tests: scene scan resolution, per-conversation compose, the SA
 * stanza shape, and the scene tool's staging grammar.
 */

import { assertEquals } from "@std/assert";
import {
  baseImageName,
  buildSceneStanza,
  customToRig,
  deleteSceneWithFallback,
  exportScenePack,
  getStageGlobals,
  getStageState,
  importScenePack,
  initStageStore,
  invalidateSceneCache,
  LIGHTING_PRESETS,
  loadStageSettings,
  resolveLightingRig,
  scanScenes,
  sceneDir,
  setConversationLighting,
  setConversationScene,
  setStageDials,
  variationImageName,
  writeSceneManifest,
} from "../src/stage/mod.ts";
import type { CustomLight } from "../src/stage/mod.ts";
import {
  buildSceneIndex,
  composeScenePrompt,
  resolveSceneGenerator,
  sceneTool,
  variationShortName,
} from "../src/tools/scene.ts";
import { handleSaveStageSettings } from "../src/server/routes.ts";
import { ToolRegistry } from "../src/tools/registry.ts";
import { join } from "@std/path";
import JSZip from "jszip";
import type { ImageGenSettings } from "../src/llm/image-gen-settings.ts";

function fakeGenerators(...ids: string[]): ImageGenSettings {
  return {
    captioners: [],
    activeCaptionerId: null,
    captioningEnabled: false,
    generators: ids.map((id) => ({
      id,
      name: `Gen ${id}`,
      description: "",
      enabled: true,
      nsfw: false,
      provider: "gateway",
      settings: { params: {} } as never,
    })),
  };
}

function makeDataRoot(): { dataRoot: string; cleanup: () => void } {
  const dataRoot = Deno.makeTempDirSync({ prefix: "psycheros-stage-" });
  return {
    dataRoot,
    cleanup: () => Deno.removeSync(dataRoot, { recursive: true }),
  };
}

/** Scenes are off until the Stage switch is turned on — the staging tests
 * run on an install that turned it on. */
async function scenesOn(root: string) {
  return { ...await loadStageSettings(root), scenesEnabled: true };
}

/** A 1×1 PNG — the smallest file that satisfies the image-extension scan. */
const PX_PNG = new Uint8Array([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0x00,
  0x00,
  0x00,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52,
  0x00,
  0x00,
  0x00,
  0x01,
  0x00,
  0x00,
  0x00,
  0x01,
  0x08,
  0x06,
  0x00,
  0x00,
  0x00,
  0x1f,
  0x15,
  0xc4,
  0x89,
  0x00,
  0x00,
  0x00,
  0x0a,
  0x49,
  0x44,
  0x41,
  0x54,
  0x78,
  0x9c,
  0x63,
  0x00,
  0x01,
  0x00,
  0x00,
  0x05,
  0x00,
  0x01,
  0x0d,
  0x0a,
  0x2d,
  0xb4,
  0x00,
  0x00,
  0x00,
  0x00,
  0x49,
  0x45,
  0x4e,
  0x44,
  0xae,
  0x42,
  0x60,
  0x82,
]);

async function writeImage(
  dataRoot: string,
  key: string,
  file: string,
): Promise<void> {
  await Deno.mkdir(sceneDir(dataRoot, key), { recursive: true });
  await Deno.writeFile(join(sceneDir(dataRoot, key), file), PX_PNG);
}

async function initStage(
  dataRoot: string,
): Promise<void> {
  await writeSceneManifest(dataRoot, "market", {
    name: "Rainy Market",
    description: "A covered market street in warm rain.",
    defaultVariation: "empty",
    lighting: "golden-hour",
    variations: {
      empty: { description: "Morning setup" },
      crowded: { description: "Midday bustle", lighting: "moonlight" },
    },
  });
  await writeImage(dataRoot, "market", baseImageName("png"));
  await writeImage(dataRoot, "market", variationImageName("crowded", "png"));
  // The empty variation has no image of its own — it inherits the base.
  await writeSceneManifest(dataRoot, "rooftop", {
    name: "Rooftop",
    description: "Night sky over the city.",
  });
  await writeImage(dataRoot, "rooftop", baseImageName("png"));
  await initStageStore(dataRoot, await scenesOn(dataRoot));
}

const LIGHTS_ATTR =
  `lights="daylight, golden-hour, overcast, candlelight, moonlight, neon"`;

function nightclubLight(): CustomLight {
  return {
    id: "nightclub",
    name: "Nightclub",
    keyColor: "#ff4fbe",
    keyIntensity: 1.8,
    keyDirection: "back-left",
    secondColor: "#37f2e6",
    secondIntensity: 1.2,
    secondDirection: "side-right",
    ambientColor: "#ffd9f2",
    ambientIntensity: 0.2,
    shadeDepth: 0.2,
  };
}

Deno.test("custom lights: derivation, resolution, deletion fallback", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    // Two keys ride the rig's key + rim slots; the sprite recipe derives
    // from the keys (top = key color, floor = quarter-bright, alpha tied
    // to shadeDepth) and carries the per-light 2D blend (default
    // soft-light; the shadow overlay is fixed multiply).
    const rig = customToRig(nightclubLight());
    assertEquals(rig.key.color, "#ff4fbe");
    assertEquals(rig.rim?.color, "#37f2e6");
    assertEquals(rig.sprite?.topLight, "rgba(255,79,190,0.5)");
    assertEquals(rig.sprite?.blend, "soft-light");
    assertEquals(
      rig.sprite?.bottomShadow?.startsWith("rgba(13,") ?? false,
      true,
    );
    assertEquals(
      customToRig({ ...nightclubLight(), spriteBlend: "screen" }).sprite
        ?.blend,
      "screen",
    );

    // One-key customs have no rim.
    const single = customToRig({
      ...nightclubLight(),
      secondColor: undefined,
    });
    assertEquals(single.rim, undefined);

    // The library persists through the store, is capped at 12, and
    // resolution covers builtin + custom + unknown (deleted → null).
    await initStageStore(dataRoot, {
      ...(await loadStageSettings(dataRoot)),
      customLights: [nightclubLight()],
    });
    assertEquals(resolveLightingRig("candlelight")?.key.color, "#ff9d45");
    assertEquals(resolveLightingRig("nightclub")?.rim?.color, "#37f2e6");
    assertEquals(resolveLightingRig("deleted-thing"), null);

    // A scene referencing a custom wears it; deleting the custom
    // composes the scene to unlit (no error), re-adding revives it.
    await writeSceneManifest(dataRoot, "club", {
      name: "Club",
      lighting: "nightclub",
    });
    await scanScenes(dataRoot);
    await setConversationScene("conv", "club", null);
    assertEquals(getStageState("conv").lighting?.id, "nightclub");
    await setStageDials({ customLights: [] });
    await scanScenes(dataRoot);
    assertEquals(getStageState("conv").lighting, null);
    await setStageDials({ customLights: [nightclubLight()] });
    await scanScenes(dataRoot);
    assertEquals(getStageState("conv").lighting?.id, "nightclub");

    // The cap: 15 submitted → 12 kept.
    const many = Array.from({ length: 15 }, (_, i) => ({
      ...nightclubLight(),
      id: `light-${i}`,
      name: `Light ${i}`,
    }));
    await setStageDials({ customLights: many });
    assertEquals(getStageGlobals().customLights.length, 12);
  } finally {
    cleanup();
  }
});

Deno.test("globals: frosted conversation dials — defaults, persist, clamp, overlay, legacy", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  try {
    // No settings file → a whisper of blur, a clearly-there tint (the
    // theme's 12px/85% glass read as too heavy over scenes).
    let loaded = await loadStageSettings(dataRoot);
    assertEquals(loaded.chatGlassBlur, 3);
    assertEquals(loaded.chatGlassTint, 30);
    assertEquals(loaded.imageGenInstructions, "");
    await initStageStore(dataRoot, loaded);

    // The dials persist and clamp server-side; a patch is an OVERLAY (the
    // untouched dial keeps its value). The standing generation
    // instructions ride the same overlay and are trimmed.
    await setStageDials({ chatGlassBlur: 0 });
    assertEquals(getStageGlobals().chatGlassBlur, 0);
    assertEquals(getStageGlobals().chatGlassTint, 30);
    await setStageDials({
      chatGlassTint: 99,
      imageGenInstructions: "  soft painterly, no people  ",
    });
    assertEquals(getStageGlobals().chatGlassTint, 50);
    assertEquals(getStageGlobals().chatGlassBlur, 0);
    assertEquals(
      getStageGlobals().imageGenInstructions,
      "soft painterly, no people",
    );
    assertEquals(
      composeScenePrompt("a rainy market", "soft painterly"),
      "a rainy market\n\nsoft painterly",
    );
    assertEquals(composeScenePrompt("a rainy market", ""), "a rainy market");
    assertEquals(
      composeScenePrompt("a rainy market", undefined),
      "a rainy market",
    );
    loaded = await loadStageSettings(dataRoot);
    assertEquals(loaded.chatGlassBlur, 0);
    assertEquals(loaded.chatGlassTint, 50);

    // The legacy boolean toggle migrates: false → both off, true →
    // defaults.
    await Deno.mkdir(join(dataRoot, ".psycheros"), { recursive: true });
    await Deno.writeTextFile(
      join(dataRoot, ".psycheros", "stage-settings.json"),
      JSON.stringify({ chatGlass: false }),
    );
    loaded = await loadStageSettings(dataRoot);
    assertEquals(loaded.chatGlassBlur, 0);
    assertEquals(loaded.chatGlassTint, 0);
    await Deno.writeTextFile(
      join(dataRoot, ".psycheros", "stage-settings.json"),
      JSON.stringify({ chatGlass: true }),
    );
    loaded = await loadStageSettings(dataRoot);
    assertEquals(loaded.chatGlassBlur, 3);
    assertEquals(loaded.chatGlassTint, 30);
  } finally {
    cleanup();
  }
});

Deno.test("scan: variation images resolve versioned, imageless ones inherit nothing", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    const scenes = await scanScenes(dataRoot);
    const market = scenes.find((s) => s.key === "market")!;
    assertEquals(market.name, "Rainy Market");
    assertEquals(
      market.imageUrl?.startsWith("/stage-assets/scenes/market/base.png?v="),
      true,
    );
    const crowded = market.variations.find((v) => v.key === "crowded")!;
    assertEquals(
      crowded.imageUrl?.startsWith(
        "/stage-assets/scenes/market/var-crowded.png?v=",
      ),
      true,
    );
    // The empty variation has no image — the CLIENT falls back to the
    // scene's base at render; the scan keeps the distinction.
    const empty = market.variations.find((v) => v.key === "empty")!;
    assertEquals(empty.imageUrl, null);
    // Drift is opt-in per scene (absent = false).
    assertEquals(market.drift, false);
    await writeSceneManifest(dataRoot, "drifty", {
      name: "Drifty",
      drift: true,
    });
    const scenes2 = await scanScenes(dataRoot);
    assertEquals(scenes2.find((s) => s.key === "drifty")?.drift, true);
  } finally {
    cleanup();
  }
});

Deno.test("scan: a dangling image reference composes to none", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await writeSceneManifest(dataRoot, "ghost", {
      name: "Ghost",
      image: "base.png", // never written
    });
    const scenes = await scanScenes(dataRoot);
    assertEquals(scenes.find((s) => s.key === "ghost")?.imageUrl, null);
  } finally {
    cleanup();
  }
});

Deno.test("compose: per-conversation staging only — no global default scene", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    // Unstaged shows nothing — the user's theme background is the global
    // state; there is no default scene (owner's ruling).
    assertEquals(getStageState("conv"), {
      scene: null,
      variation: null,
      lighting: null,
    });
    assertEquals(getStageState(undefined), {
      scene: null,
      variation: null,
      lighting: null,
    });

    // A staged conversation wears its scene + variation.
    const staged = await setConversationScene("conv", "market", "crowded");
    assertEquals(staged.ok, true);
    const state = getStageState("conv");
    assertEquals(state.scene?.key, "market");
    assertEquals(state.variation?.key, "crowded");

    // An unknown variation is refused — the entity learns the vocabulary.
    const refused = await setConversationScene("conv", "market", "sunset");
    assertEquals(refused.ok, false);

    // Clearing the staging returns to the user's background.
    await setConversationScene("conv", null, null);
    assertEquals(getStageState("conv").scene, null);

    // Deleting a staged scene purges its mappings — those conversations
    // return to the user's background, never an error.
    await setConversationScene("conv", "market", null);
    assertEquals(getStageState("conv").scene?.key, "market");
    const deleted = await deleteSceneWithFallback("market");
    assertEquals(deleted, true);
    assertEquals(getStageState("conv").scene, null);
  } finally {
    cleanup();
  }
});

Deno.test("lighting: resolution — override > variation > scene > unlit", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);

    // A variation's default beats the scene's (crowded → moonlight, not
    // the scene's golden-hour).
    await setConversationScene("conv", "market", "crowded");
    assertEquals(getStageState("conv").lighting?.id, "moonlight");

    // The scene's default rides an unlit variation (empty → golden-hour).
    await setConversationScene("conv", "market", null);
    assertEquals(getStageState("conv").lighting?.id, "golden-hour");

    // An explicit override beats the defaults while the scene is
    // unchanged — but STAGING a scene always clears it: the scene's own
    // light takes over (owner's ruling, 2026-11-15).
    await setConversationLighting("conv", "candlelight");
    assertEquals(getStageState("conv").lighting?.id, "candlelight");
    await setConversationScene("conv", "rooftop", null);
    assertEquals(getStageState("conv").lighting, null); // rooftop is unlit
    await setConversationLighting("conv", "candlelight");
    await setConversationScene("conv", "market", "crowded");
    assertEquals(getStageState("conv").lighting?.id, "moonlight"); // variation
    // Reset KEEPS the light — lighting-only staging with no scene.
    await setConversationLighting("conv", "candlelight");
    await setConversationScene("conv", null, null);
    assertEquals(getStageState("conv").scene, null);
    assertEquals(getStageState("conv").lighting?.id, "candlelight");

    // Clearing the override falls back down the chain (nothing staged →
    // unlit; a staged unlit scene → unlit).
    await setConversationLighting("conv", null);
    assertEquals(getStageState("conv").lighting, null);
    await setConversationScene("conv", "rooftop", null);
    assertEquals(getStageState("conv").lighting, null);

    // Unknown preset ids are refused at the setter and compose to unlit
    // from a manifest (removed presets degrade, never error).
    const refused = await setConversationLighting("conv", "disco");
    assertEquals(refused.ok, false);
  } finally {
    cleanup();
  }
});

Deno.test("stanza: unstaged says so; staged carries name, variation, and vocabulary", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    // Scenes on, nothing staged — the stanza says so (the avatar
    // display="off" pattern), it doesn't go silent. The lights
    // vocabulary still rides: lighting works without a scene.
    assertEquals(
      buildSceneStanza("conv"),
      `  <scene staged="false" ${LIGHTS_ATTR} />`,
    );

    await setConversationScene("conv", "market", "crowded");
    assertEquals(
      buildSceneStanza("conv"),
      `  <scene name="Rainy Market" variation="crowded" variations="crowded, empty" lighting="moonlight" ${LIGHTS_ATTR}>\n    Midday bustle\n  </scene>`,
    );

    // Clearing the variation falls back to the scene's DEFAULT variation
    // — its description carries it.
    await setConversationScene("conv", "market", null);
    assertEquals(
      buildSceneStanza("conv"),
      `  <scene name="Rainy Market" variation="empty" variations="crowded, empty" lighting="golden-hour" ${LIGHTS_ATTR}>\n    Morning setup\n  </scene>`,
    );

    // A scene with no variations carries its own description, no
    // variation attribute.
    await setConversationScene("conv", "rooftop", null);
    assertEquals(
      buildSceneStanza("conv"),
      `  <scene name="Rooftop" ${LIGHTS_ATTR}>\n    Night sky over the city.\n  </scene>`,
    );

    // Lighting alone still renders (no scene staged) — the entity knows
    // its light, its options, AND that no scene is staged.
    await setConversationScene("conv", null, null);
    await setConversationLighting("conv", "candlelight");
    assertEquals(
      buildSceneStanza("conv"),
      `  <scene staged="false" lighting="candlelight" ${LIGHTS_ATTR} />`,
    );
  } finally {
    cleanup();
  }
});

Deno.test("scenes are off until the Stage switch is turned on", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    // A fresh install, and one whose settings file never recorded the
    // switch, start off; only an explicit true is on.
    const file = join(dataRoot, ".psycheros", "stage-settings.json");
    assertEquals((await loadStageSettings(dataRoot)).scenesEnabled, false);
    await Deno.mkdir(join(dataRoot, ".psycheros"), { recursive: true });
    await Deno.writeTextFile(file, JSON.stringify({ chatGlassTint: 10 }));
    assertEquals(
      (await loadStageSettings(dataRoot)).scenesEnabled,
      false,
      "a file that never recorded the switch",
    );
    await Deno.writeTextFile(file, JSON.stringify({ scenesEnabled: true }));
    assertEquals((await loadStageSettings(dataRoot)).scenesEnabled, true);
    await Deno.writeTextFile(file, JSON.stringify({ scenesEnabled: false }));
    assertEquals((await loadStageSettings(dataRoot)).scenesEnabled, false);

    // Scenes installed and a generator configured, switch off: no tool,
    // no stanza — the switch outranks both.
    await writeSceneManifest(dataRoot, "rooftop", {
      name: "Rooftop",
      description: "Night sky over the city.",
    });
    await writeImage(dataRoot, "rooftop", baseImageName("png"));
    await initStageStore(dataRoot, await loadStageSettings(dataRoot));
    await scanScenes(dataRoot);
    const view = () =>
      sceneTool.visibleIn?.({
        conversationId: "conv",
        db: {} as never,
        config: { imageGenSettings: fakeGenerators("a1") } as never,
      });
    await setConversationScene("conv", "rooftop", null);
    assertEquals(view(), false, "the tool is not offered while off");
    assertEquals(buildSceneStanza("conv"), undefined);

    // Turned on: the tool is offered, and the staging was waiting all along.
    await setStageDials({ scenesEnabled: true });
    assertEquals(view(), true);
    assertEquals(
      buildSceneStanza("conv"),
      `  <scene name="Rooftop" ${LIGHTS_ATTR}>\n    Night sky over the city.\n  </scene>`,
    );
    assertEquals(
      JSON.parse(await Deno.readTextFile(file)).scenesEnabled,
      true,
    );
  } finally {
    invalidateSceneCache();
    cleanup();
  }
});

Deno.test("the Scenes tab's switch saves through the settings POST", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStageStore(dataRoot, await loadStageSettings(dataRoot));
    const file = join(dataRoot, ".psycheros", "stage-settings.json");
    const post = (body: unknown) =>
      handleSaveStageSettings(
        new Request("http://localhost/api/stage/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    const saved = async () =>
      JSON.parse(await Deno.readTextFile(file)).scenesEnabled;

    // What the tab posts when the switch is turned on.
    const on = await post({ scenesEnabled: true });
    assertEquals(on.status, 200);
    assertEquals((await on.json()).settings.scenesEnabled, true);
    assertEquals(getStageGlobals().scenesEnabled, true);
    assertEquals(await saved(), true);

    // A dial saved beside it is an overlay — the switch keeps its value.
    const dial = await post({ chatGlassBlur: 8 });
    const dialSettings = (await dial.json()).settings;
    assertEquals(dialSettings.chatGlassBlur, 8);
    assertEquals(dialSettings.scenesEnabled, true);

    // Off lands too, and the dials stay as they were.
    await post({ scenesEnabled: false });
    assertEquals(getStageGlobals().scenesEnabled, false);
    assertEquals(await saved(), false);
    assertEquals(getStageGlobals().chatGlassBlur, 8);

    // Only a boolean is taken — anything else leaves the switch alone.
    await post({ scenesEnabled: "true" });
    assertEquals(getStageGlobals().scenesEnabled, false);
  } finally {
    invalidateSceneCache();
    cleanup();
  }
});

Deno.test("create: generator resolution, fallback wording, visibility gate", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    // Bare store — NO scenes: the visibility gate's generator arm is the
    // thing under test.
    await initStageStore(dataRoot, await scenesOn(dataRoot));

    // No generators configured → the entity's answer is the plain
    // capability fact (the owner's wording), not an error.
    const ctx = {
      toolCallId: "test",
      conversationId: "conv",
      config: { dataRoot, imageGenSettings: fakeGenerators() },
    } as Parameters<typeof sceneTool.execute>[1];
    const fallback = await sceneTool.execute(
      { action: "create", name: "Nowhere", prompt: "a place" },
      ctx,
    );
    assertEquals(
      fallback.content,
      "Image generation is not configured for this.",
    );

    // Resolution: first configured by default; the user's pick wins; an
    // unknown pick falls back to first; disabled generators are skipped.
    assertEquals(resolveSceneGenerator(fakeGenerators("a1", "b2"))?.id, "a1");
    await setStageDials({ imageGeneratorId: "b2" });
    assertEquals(resolveSceneGenerator(fakeGenerators("a1", "b2"))?.id, "b2");
    assertEquals(resolveSceneGenerator(fakeGenerators("a1"))?.id, "a1");
    assertEquals(resolveSceneGenerator(undefined), null);

    // The tool is visible with NO scenes when generators are configured
    // (a scene-less install can conjure its first one).
    assertEquals(
      sceneTool.visibleIn?.({
        conversationId: "conv",
        db: {} as never,
        config: { imageGenSettings: fakeGenerators("a1") } as never,
      }),
      true,
    );
    assertEquals(
      sceneTool.visibleIn?.({
        conversationId: "conv",
        db: {} as never,
        config: { imageGenSettings: fakeGenerators() } as never,
      }),
      false,
    );
  } finally {
    cleanup();
  }
});

Deno.test("create-of: variation validation paths", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    const ctx = {
      toolCallId: "test",
      conversationId: "conv",
      config: { dataRoot, imageGenSettings: fakeGenerators("a1") },
    } as Parameters<typeof sceneTool.execute>[1];

    // Unknown parent scene → the library named back.
    const unknown = await sceneTool.execute(
      { action: "create", of: "nowhere", name: "dusk", prompt: "later" },
      ctx,
    );
    assertEquals(
      unknown.content,
      "I don't have that scene — my scenes: Rainy Market, Rooftop.",
    );

    // A parent with no image has nothing to paint from.
    await writeSceneManifest(dataRoot, "bare", { name: "Bare" });
    await scanScenes(dataRoot); // re-warm (the write dropped the cache)
    const bare = await sceneTool.execute(
      { action: "create", of: "bare", name: "dusk", prompt: "later" },
      ctx,
    );
    assertEquals(
      bare.content,
      "Bare has no image yet to paint a variation from.",
    );
  } finally {
    cleanup();
  }
});

Deno.test("the scene tool: loose names wear, resets clear", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    const ctx = {
      toolCallId: "test",
      conversationId: "conv",
      config: { dataRoot },
    } as Parameters<typeof sceneTool.execute>[1];

    // A loose name wears the scene; the variation resolves by description.
    // The result states the COMPOSED light (the crowded variation carries
    // moonlight) — the entity's only post-tool view of it.
    const worn = await sceneTool.execute(
      { action: "set", scene: "rainy", variation: "bustle" },
      ctx,
    );
    assertEquals(getStageState("conv").scene?.key, "market");
    assertEquals(getStageState("conv").variation?.key, "crowded");
    assertEquals(
      worn.content.includes("moonlight lighting"),
      true,
    );

    // An unknown variation is named back, staging untouched.
    await sceneTool.execute(
      { action: "set", scene: "market", variation: "sunset" },
      ctx,
    );
    assertEquals(getStageState("conv").variation?.key, "crowded");

    // Reset clears the staging — back to the user's own background (there
    // is no default scene to fall to).
    await sceneTool.execute({ action: "set", scene: "reset" }, ctx);
    assertEquals(getStageState("conv").scene, null);

    // The lighting action: a loose name wears, an unknown name lists the
    // options, a reset word clears.
    await sceneTool.execute({ action: "lighting", lighting: "candle" }, ctx);
    assertEquals(getStageState("conv").lighting?.id, "candlelight");
    await sceneTool.execute({ action: "lighting", lighting: "disco" }, ctx);
    assertEquals(getStageState("conv").lighting?.id, "candlelight");
    await sceneTool.execute({ action: "lighting", lighting: "natural" }, ctx);
    assertEquals(getStageState("conv").lighting, null);

    // One call, scene + light: set carries the light and it's worn
    // immediately (even when the staging itself was already in place).
    await sceneTool.execute(
      { action: "set", scene: "rooftop", lighting: "neon" },
      ctx,
    );
    assertEquals(getStageState("conv").scene?.key, "rooftop");
    assertEquals(getStageState("conv").lighting?.id, "neon");
    await sceneTool.execute(
      { action: "set", scene: "rooftop", lighting: "reset" },
      ctx,
    );
    assertEquals(getStageState("conv").lighting, null);

    // defaultFor saves the choice as the scene's default — worn now AND
    // composed fresh later; reset + defaultFor clears it.
    await sceneTool.execute(
      { action: "lighting", lighting: "moon", defaultFor: "Rooftop" },
      ctx,
    );
    assertEquals(getStageState("conv").lighting?.id, "moonlight");
    await setConversationScene("conv", "market", null);
    await setConversationScene("conv", "rooftop", null);
    assertEquals(getStageState("conv").lighting?.id, "moonlight");
    await sceneTool.execute(
      { action: "lighting", lighting: "reset", defaultFor: "rooftop" },
      ctx,
    );
    await setConversationScene("conv", "rooftop", null);
    assertEquals(getStageState("conv").lighting, null);

    // The index names the scenes and their variations. The vocabulary is
    // "scene" everywhere — one word, no synonyms (owner's ruling).
    const index = buildSceneIndex();
    assertEquals(index?.startsWith("My scenes:"), true);
    assertEquals(index?.includes("Rainy Market"), true);
    assertEquals(index?.includes("variations: crowded, empty"), true);
    assertEquals(index?.includes("default"), false);
    assertEquals(index?.includes("My lights:"), true);
    assertEquals(LIGHTING_PRESETS.length, 6);
  } finally {
    cleanup();
  }
});

Deno.test("packs: export carries the manifest and every image", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    const pack = await exportScenePack(dataRoot, "market");
    if (!pack) throw new Error("export returned null");
    assertEquals(pack.filename, "market.psycheros-scene.zip");
    const zip = await JSZip.loadAsync(pack.bytes);
    const names = Object.keys(zip.files).sort();
    assertEquals(names, ["base.png", "scene.json", "var-crowded.png"]);
    const manifest = JSON.parse(await zip.file("scene.json")!.async("string"));
    assertEquals(manifest.name, "Rainy Market");
    assertEquals(
      await zip.file("base.png")!.async("uint8array"),
      PX_PNG,
    );
    // A missing scene exports to null, never an empty pack.
    assertEquals(await exportScenePack(dataRoot, "nope"), null);
  } finally {
    cleanup();
  }
});

Deno.test("packs: import installs a new scene, reports the extras", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    const zip = new JSZip();
    zip.file(
      "scene.json",
      JSON.stringify({
        name: "Harbor",
        description: "Crane lights on black water.",
        lighting: "harbor-glow",
        variations: {
          dusk: { image: "var-dusk.png", description: "Last light" },
        },
      }),
    );
    zip.file("base.png", PX_PNG);
    zip.file("var-dusk.png", PX_PNG);
    zip.file("notes.txt", "not a scene image");
    const bytes = await zip.generateAsync({ type: "uint8array" });

    const result = await importScenePack(dataRoot, bytes, {
      existingKeys: new Set(["market", "rooftop"]),
      knownLightIds: new Set(["daylight", "golden-hour"]),
    });
    if ("error" in result) throw new Error(result.error);
    assertEquals(result.key, "harbor");
    assertEquals(result.renamed, false);
    assertEquals(result.variationCount, 1);
    assertEquals(result.skippedFiles, ["notes.txt"]);
    assertEquals(result.unknownLighting, ["harbor-glow"]);

    const harbor = (await scanScenes(dataRoot)).find((s) => s.key === "harbor");
    if (!harbor) throw new Error("harbor not scanned");
    assertEquals(harbor.name, "Harbor");
    assertEquals(harbor.lighting, "harbor-glow"); // kept — revival contract
    assertEquals(
      harbor.imageUrl?.startsWith("/stage-assets/scenes/harbor/base.png"),
      true,
    );
    assertEquals(harbor.variations[0].imageUrl?.includes("var-dusk.png"), true);
  } finally {
    cleanup();
  }
});

Deno.test("packs: import never overwrites — a collision suffixes the key", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    const zip = new JSZip();
    zip.file("scene.json", JSON.stringify({ name: "Harbor" }));
    zip.file("base.png", PX_PNG);
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const opts = {
      existingKeys: new Set<string>(),
      knownLightIds: new Set(["daylight"]),
    };

    const first = await importScenePack(dataRoot, bytes, opts);
    if ("error" in first) throw new Error(first.error);
    assertEquals(first.key, "harbor");
    assertEquals(first.renamed, false);

    const second = await importScenePack(dataRoot, bytes, {
      existingKeys: new Set((await scanScenes(dataRoot)).map((s) => s.key)),
      knownLightIds: new Set(["daylight"]),
    });
    if ("error" in second) throw new Error(second.error);
    assertEquals(second.key, "harbor-2");
    assertEquals(second.renamed, true);
  } finally {
    cleanup();
  }
});

Deno.test("packs: hostile entries stay out — traversal, nesting, dirty refs", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    const zip = new JSZip();
    zip.file(
      "scene.json",
      JSON.stringify({
        name: "Bad",
        image: "../evil.png",
        variations: { v: { image: "var-v.png" } },
      }),
    );
    zip.file("../evil.png", PX_PNG);
    zip.file("nested/dir/base.png", PX_PNG);
    zip.file("base.png", PX_PNG);
    zip.file("var-v.png", PX_PNG);
    const bytes = await zip.generateAsync({ type: "uint8array" });

    const result = await importScenePack(dataRoot, bytes, {
      existingKeys: new Set(),
      knownLightIds: new Set(),
    });
    if ("error" in result) throw new Error(result.error);
    // JSZip itself normalizes "../evil.png" to "evil.png" when building
    // the archive — the allowlist rejects it either way (it isn't a
    // canonical name), and the nested path is skipped as-is.
    assertEquals(result.skippedFiles.sort(), [
      "evil.png",
      "nested/dir/base.png",
    ]);

    // Only the canonical names landed in the scene dir; nothing escaped it.
    const onDisk = [...Deno.readDirSync(sceneDir(dataRoot, "bad"))]
      .map((e) => e.name)
      .sort();
    assertEquals(onDisk, ["base.png", "scene.json", "var-v.png"]);
    // The dirty base ref was stripped — the scan's discovery rule still
    // resolves the hand-named base.png.
    const bad = (await scanScenes(dataRoot)).find((s) => s.key === "bad");
    if (!bad) throw new Error("bad not scanned");
    assertEquals(bad.imageUrl?.includes("base.png"), true);
  } finally {
    cleanup();
  }
});

Deno.test("packs: singleton-folder zips unwrap; garbage is refused", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    // A folder zipped from a file manager wraps one level deep.
    const wrapped = new JSZip();
    wrapped.file("Harbor/scene.json", JSON.stringify({ name: "Harbor" }));
    wrapped.file("Harbor/base.png", PX_PNG);
    const ok = await importScenePack(
      dataRoot,
      await wrapped.generateAsync({ type: "uint8array" }),
      { existingKeys: new Set(), knownLightIds: new Set() },
    );
    if ("error" in ok) throw new Error(ok.error);
    assertEquals(ok.key, "harbor");

    // Not a zip at all.
    const notZip = await importScenePack(
      dataRoot,
      new TextEncoder().encode("definitely not a zip"),
      { existingKeys: new Set(), knownLightIds: new Set() },
    );
    assertEquals("error" in notZip, true);

    // A zip with no scene.json anywhere.
    const noManifest = new JSZip();
    noManifest.file("base.png", PX_PNG);
    const noScene = await importScenePack(
      dataRoot,
      await noManifest.generateAsync({ type: "uint8array" }),
      { existingKeys: new Set(), knownLightIds: new Set() },
    );
    assertEquals("error" in noScene, true);

    // A manifest without a name has nothing to key the scene from.
    const nameless = new JSZip();
    nameless.file("scene.json", JSON.stringify({ description: "no name" }));
    const noName = await importScenePack(
      dataRoot,
      await nameless.generateAsync({ type: "uint8array" }),
      { existingKeys: new Set(), knownLightIds: new Set() },
    );
    assertEquals("error" in noName, true);
  } finally {
    cleanup();
  }
});

Deno.test("the scene tool runs on generator-configured, scene-less installs", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStageStore(dataRoot, await scenesOn(dataRoot));
    // No scenes on disk; the visibility predicate's generator fallback is
    // what offers the tool — the EXECUTION gate must evaluate the same
    // world (the executor context, config included). A rebuilt no-config
    // context read "no generators" and refused the call the definitions
    // path had just advertised.
    assertEquals((await scanScenes(dataRoot)).length, 0);
    const registry = new ToolRegistry();
    registry.register(sceneTool);
    const result = await registry.execute({
      id: "call_1",
      type: "function",
      function: {
        name: "scene",
        arguments: JSON.stringify({ action: "reset" }),
      },
    } as never, {
      conversationId: "conv",
      config: {
        dataRoot,
        imageGenSettings: fakeGenerators("g1"),
      },
    } as never);
    assertEquals(String(result.content).includes("not available"), false);
  } finally {
    cleanup();
  }
});

Deno.test("variation names: the parent's name is forgiven away", () => {
  // The classic stumble — prefix and suffix, any separators/case.
  assertEquals(
    variationShortName(
      "Cathedral Bedchamber",
      "Cathedral Bedchamber -- Morning",
    ),
    "morning",
  );
  assertEquals(
    variationShortName(
      "Cathedral Bedchamber",
      "morning - cathedral bedchamber",
    ),
    "morning",
  );
  assertEquals(
    variationShortName("The Watchtower", "watchtower at dawn"),
    "at-dawn",
  );
  // A plain short name passes through untouched (null = not embedded).
  assertEquals(variationShortName("Rainy Market", "morning"), null);
  // The parent's name alone says nothing — the caller asks for a state.
  assertEquals(variationShortName("Rainy Market", "rainy market"), null);
  assertEquals(variationShortName("Rainy Market", "Rainy  Market!"), null);
});

Deno.test("variation create: the short name is required and taught", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    const ctx = {
      toolCallId: "test",
      conversationId: "conv",
      config: { dataRoot, imageGenSettings: fakeGenerators("g1") },
    } as Parameters<typeof sceneTool.execute>[1];
    // No name at all with of: — the message teaches the short state.
    const r = await sceneTool.execute(
      { action: "create", of: "market", prompt: "dusk falling" },
      ctx,
    );
    assertEquals(String(r.content).includes("short name"), true);
    // The parent's own name as the variation name — refused with the rule.
    const r2 = await sceneTool.execute(
      { action: "create", of: "market", name: "Rainy Market", prompt: "x" },
      ctx,
    );
    assertEquals(String(r2.content).includes("short name"), true);
  } finally {
    cleanup();
  }
});

Deno.test("scene detail: the stanza shows the lived-in text when staged", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await writeSceneManifest(dataRoot, "lake", {
      name: "Raft Market",
      description: "A bustling market floating on rafts in an enchanted lake.",
      detail:
        "Docks connect into a lively market of mystical objects; we frequent the potion stall. A wrought iron bench at the center is where we eat on afternoons.",
      variations: {
        night: {
          description: "Lanterns lit, stalls closing.",
          detail:
            "The lake glows under lantern light; the bench is ours alone.",
        },
      },
    });
    await writeImage(dataRoot, "lake", baseImageName("png"));
    await initStageStore(dataRoot, await scenesOn(dataRoot));
    await scanScenes(dataRoot);

    // Base staged: the scene's detail is the body (the index line is the
    // tool description's job).
    await setConversationScene("conv", "lake", null);
    assertEquals(
      buildSceneStanza("conv")?.includes("wrought iron bench"),
      true,
    );
    // Variation with its own detail wins; the scene's detail backs the
    // variation-less states.
    await setConversationScene("conv", "lake", "night");
    assertEquals(
      buildSceneStanza("conv")?.includes("bench is ours alone"),
      true,
    );
    // No detail anywhere: the short description stands (the old shape).
    await writeSceneManifest(dataRoot, "plain", {
      name: "Plain",
      description: "Short only.",
    });
    await writeImage(dataRoot, "plain", baseImageName("png"));
    await scanScenes(dataRoot);
    await setConversationScene("conv", "plain", null);
    assertEquals(
      buildSceneStanza("conv")?.includes("Short only."),
      true,
    );
  } finally {
    cleanup();
  }
});

Deno.test("update: the entity curates its places (no delete, no rename)", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  try {
    await initStage(dataRoot);
    const ctx = {
      toolCallId: "test",
      conversationId: "conv",
      config: { dataRoot },
    } as Parameters<typeof sceneTool.execute>[1];

    // Scene-level edits: detail written, description untouched (absent
    // fields keep their values — the overlay rule).
    await sceneTool.execute(
      {
        action: "update",
        scene: "market",
        detail: "The potion stall we frequent; the bench where we eat.",
      },
      ctx,
    );
    let market = (await scanScenes(dataRoot)).find((s) => s.key === "market")!;
    assertEquals(market.detail?.includes("potion stall"), true);
    assertEquals(market.description, "A covered market street in warm rain.");

    // Variation-level edits + a lighting default.
    const r2 = await sceneTool.execute(
      {
        action: "update",
        scene: "market",
        variation: "crowded",
        detail: "Every stall open; we can barely move.",
        lighting: "candle",
      },
      ctx,
    );
    assertEquals(String(r2.content).includes("Updated"), true);
    market = (await scanScenes(dataRoot)).find((s) => s.key === "market")!;
    const crowded = market.variations.find((v) => v.key === "crowded")!;
    assertEquals(crowded.detail?.includes("barely move"), true);
    assertEquals(crowded.lighting, "candlelight");

    // Nothing to update → taught, not errored hard.
    const r3 = await sceneTool.execute(
      { action: "update", scene: "market" },
      ctx,
    );
    assertEquals(String(r3.content).includes("Nothing to update"), true);

    // Unknown variation → named back.
    const r4 = await sceneTool.execute(
      { action: "update", scene: "market", variation: "sunset", detail: "x" },
      ctx,
    );
    assertEquals(String(r4.content).includes("sunset"), true);

    // Reset words don't fit update (no clearing a scene's light).
    const r5 = await sceneTool.execute(
      { action: "update", scene: "market", lighting: "reset" },
      ctx,
    );
    assertEquals(String(r5.content).includes("doesn't fit"), true);
  } finally {
    cleanup();
  }
});
