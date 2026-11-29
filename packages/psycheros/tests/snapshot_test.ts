/**
 * Snapshot tests: the reference resolver (staged scene + worn look), the
 * gap matrix on generate_image, and the look anchor convention.
 */

import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import {
  baseImageName,
  initStageStore,
  invalidateSceneCache,
  loadStageSettings,
  scanScenes,
  sceneDir,
  setConversationScene,
  variationImageName,
  writeSceneManifest,
} from "../src/stage/mod.ts";
import {
  getDefaultAvatarSettings,
  initAvatarSettingsStore,
  invalidateLookCache,
  lookDir,
  scanLooks,
  writeLookManifest,
} from "../src/avatar/mod.ts";
import { resolveSnapshot } from "../src/tools/snapshot.ts";
import { generateImageTool } from "../src/tools/generate-image.ts";
import type { ToolContext } from "../src/tools/types.ts";
import type { ImageGenSettings } from "../src/llm/image-gen-settings.ts";

function makeDataRoot(): { dataRoot: string; cleanup: () => void } {
  const dataRoot = Deno.makeTempDirSync({ prefix: "psycheros-snapshot-" });
  return {
    dataRoot,
    cleanup: () => Deno.removeSync(dataRoot, { recursive: true }),
  };
}

/** A 1×1 PNG — the smallest file that satisfies the image-extension scans. */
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

function writeLookAsset(
  dataRoot: string,
  key: string,
  file: string,
): void {
  Deno.mkdirSync(lookDir(dataRoot, key), { recursive: true });
  Deno.writeFileSync(join(lookDir(dataRoot, key), file), PX_PNG);
}

async function writeSceneAsset(
  dataRoot: string,
  key: string,
  file: string,
): Promise<void> {
  await Deno.mkdir(sceneDir(dataRoot, key), { recursive: true });
  await Deno.writeFile(join(sceneDir(dataRoot, key), file), PX_PNG);
}

/** Both stores up: a market scene (base + an imaged variation + an
 * imageless one) and a default sprites look with base art. */
async function seed(
  dataRoot: string,
  opts: { lookSource?: "sprites" | "vrm"; avatarsEnabled?: boolean } = {},
): Promise<void> {
  await writeSceneManifest(dataRoot, "market", {
    name: "Rainy Market",
    defaultVariation: "empty",
    variations: {
      empty: { description: "Morning setup" },
      crowded: { description: "Midday bustle" },
    },
  });
  await writeSceneAsset(dataRoot, "market", baseImageName("png"));
  await writeSceneAsset(
    dataRoot,
    "market",
    variationImageName("crowded", "png"),
  );

  const source = opts.lookSource ?? "sprites";
  await writeLookManifest(dataRoot, "default", {
    name: "Everyday",
    source,
  });
  if (source === "sprites") {
    writeLookAsset(dataRoot, "default", "sprite-neutral.png");
  } else {
    writeLookAsset(dataRoot, "default", "model.vrm");
  }

  await initAvatarSettingsStore(dataRoot, {
    ...getDefaultAvatarSettings(),
    enabled: opts.avatarsEnabled ?? true,
    defaultLook: "default",
  });
  await scanLooks(dataRoot);
  // Scenes are off until the Stage switch is turned on; these tests stage.
  await initStageStore(dataRoot, {
    ...await loadStageSettings(dataRoot),
    scenesEnabled: true,
  });
  await scanScenes(dataRoot);
}

/** The stores are singletons — every test leaves them on a throwaway
 * root so nothing bleeds into sibling test files. */
async function resetStores(): Promise<void> {
  invalidateLookCache();
  invalidateSceneCache();
  const scratch = Deno.makeTempDirSync({ prefix: "psycheros-reset-" });
  await initAvatarSettingsStore(scratch, getDefaultAvatarSettings());
  await initStageStore(scratch, await loadStageSettings(scratch));
  Deno.removeSync(scratch, { recursive: true });
}

function fakeGenSettings(): ImageGenSettings {
  return {
    captioners: [],
    activeCaptionerId: null,
    captioningEnabled: false,
    generators: [{
      id: "g1",
      name: "Gen",
      description: "",
      enabled: true,
      nsfw: false,
      provider: "gateway",
      settings: { params: {} } as never,
    }],
  };
}

function fakeCtx(dataRoot: string, conversationId?: string): ToolContext {
  return {
    toolCallId: "t1",
    conversationId,
    config: {
      dataRoot,
      imageGenSettings: fakeGenSettings(),
    },
  } as unknown as ToolContext;
}

Deno.test("snapshot resolver: the staged scene's displayed image, per state", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  invalidateLookCache();
  try {
    await seed(dataRoot);

    // Base display (an imageless variation inherits the base).
    await setConversationScene("c1", "market", null);
    let snap = await resolveSnapshot(dataRoot, "c1");
    assertEquals(snap.sceneRef?.label, "the scene Rainy Market");
    assertEquals(snap.sceneGap, false);
    assertEquals(snap.avatarGap, false);
    assertEquals(snap.avatarRef?.label, "my worn look's art");

    // A staged variation with its own image is what displays.
    await setConversationScene("c1", "market", "crowded");
    snap = await resolveSnapshot(dataRoot, "c1");
    assertEquals(snap.sceneRef != null, true);

    // Unstaged — the scene side is ABSENT (not a gap): a snapshot of
    // just me is truthful.
    await setConversationScene("c1", null, null);
    snap = await resolveSnapshot(dataRoot, "c1");
    assertEquals(snap.sceneRef, null);
    assertEquals(snap.sceneGap, false);

    // A scene with no base and no variation image is a GAP.
    await writeSceneManifest(dataRoot, "bare", { name: "Bare" });
    await scanScenes(dataRoot);
    await setConversationScene("c1", "bare", null);
    snap = await resolveSnapshot(dataRoot, "c1");
    assertEquals(snap.sceneGap, true);
    assertEquals(snap.sceneRef, null);
  } finally {
    cleanup();
    await resetStores();
  }
});

Deno.test("snapshot resolver: look reference chain and the anchor override", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  invalidateLookCache();
  try {
    await seed(dataRoot); // sprites look with base art

    // An uploaded anchor overrides the look's own art.
    writeLookAsset(dataRoot, "default", "anchor.png");
    const snap = await resolveSnapshot(dataRoot, "c1");
    assertEquals(snap.avatarRef?.label, "my look's reference image");

    // A model look with no anchor gaps (its model can't be sent).
    Deno.removeSync(join(lookDir(dataRoot, "default"), "anchor.png"));
    await writeLookManifest(dataRoot, "default", {
      name: "Everyday",
      source: "vrm",
    });
    writeLookAsset(dataRoot, "default", "model.vrm");
    Deno.removeSync(join(lookDir(dataRoot, "default"), "sprite-neutral.png"));
    await scanLooks(dataRoot);
    let vrm = await resolveSnapshot(dataRoot, "c1");
    assertEquals(vrm.avatarGap, true);
    assertEquals(vrm.avatarRef, null);

    // ...and the anchor un-gaps it.
    writeLookAsset(dataRoot, "default", "anchor.jpg");
    vrm = await resolveSnapshot(dataRoot, "c1");
    assertEquals(vrm.avatarGap, false);

    // Avatars disabled: the entity is still the subject — a gap.
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: false,
      defaultLook: "default",
    });
    const off = await resolveSnapshot(dataRoot, "c1");
    assertEquals(off.avatarGap, true);
  } finally {
    cleanup();
    await resetStores();
  }
});

Deno.test("generate_image snapshot: the gap matrix — never a stranger", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateSceneCache();
  invalidateLookCache();
  try {
    // Scene gap + avatar gap (a model look with no anchor, a scene with
    // no image) → the hard error: setup is broken.
    await seed(dataRoot, { lookSource: "vrm" });
    await writeSceneManifest(dataRoot, "bare", { name: "Bare" });
    await scanScenes(dataRoot);
    await setConversationScene("c1", "bare", null);
    const both = await generateImageTool.execute(
      { generator_id: "g1", prompt: "us here", snapshot: true },
      fakeCtx(dataRoot, "c1"),
    );
    assertEquals(both.isError, true);
    assertEquals(both.content.includes("no snapshot"), true);
    assertEquals(both.content.includes("reference image"), true);

    // Avatar gap alone (avatars off, a GOOD scene staged) → guidance to
    // substitute, not an image with a stranger in it.
    await setConversationScene("c1", "market", null);
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: false,
      defaultLook: "default",
    });
    const noSelf = await generateImageTool.execute(
      { generator_id: "g1", prompt: "us here", snapshot: true },
      fakeCtx(dataRoot, "c1"),
    );
    assertEquals(noSelf.isError, true);
    assertEquals(noSelf.content.includes("anchor_ids"), true);

    // Scene gap alone (scene staged imageless, avatar fine) → guidance
    // to describe the place.
    await seed(dataRoot); // re-seeds avatars on with sprite art
    await setConversationScene("c1", "bare", null);
    const noScene = await generateImageTool.execute(
      { generator_id: "g1", prompt: "us here", snapshot: true },
      fakeCtx(dataRoot, "c1"),
    );
    assertEquals(noScene.isError, true);
    assertEquals(noScene.content.includes("describe"), true);
  } finally {
    cleanup();
    await resetStores();
  }
});
