/**
 * Looks discovery tests: filename conventions (model, slots, mood
 * variant takes), manifests, animation dir resolution, create/delete.
 */

import { assertEquals } from "@std/assert";
import {
  deleteLook,
  getLook,
  invalidateLookCache,
  listMotionPool,
  scanLooks,
  writeLookManifest,
} from "../src/avatar/looks.ts";
import {
  deleteLookWithPromotion,
  getAvatarSettings,
  getAvatarSettingsGlobals,
  getDefaultAvatarSettings,
  initAvatarSettingsStore,
} from "../src/avatar/mod.ts";

function makeDataRoot(): { dataRoot: string; cleanup: () => void } {
  const dataRoot = Deno.makeTempDirSync({ prefix: "psycheros-looks-test-" });
  return {
    dataRoot,
    cleanup: () => Deno.removeSync(dataRoot, { recursive: true }),
  };
}

function write(root: string, ...path: string[]): void {
  const file = `${root}/.psycheros/avatar/${path.join("/")}`;
  Deno.mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  Deno.writeTextFileSync(file, "x");
}

Deno.test("scanLooks discovers every convention from filenames", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    await writeLookManifest(dataRoot, "default", {
      name: "Default",
      source: "vrm",
      vrmZoom: 1.4,
    });
    write(dataRoot, "looks/default/echo-lite-mobile.vrm");
    write(dataRoot, "looks/default/stand-in.jpg");
    write(dataRoot, "looks/default/sprite-neutral.png");
    write(dataRoot, "looks/default/sprite-speaking.png");
    write(dataRoot, "looks/default/sprite-mood-joy.png");
    write(dataRoot, "looks/default/sprite-mood-joy-2.png");
    write(dataRoot, "looks/default/sprite-mood-desire.png");
    write(dataRoot, "looks/default/specials/flourish.bvh");
    write(dataRoot, "looks/default/specials/flourish-2.vrma");

    const looks = await scanLooks(dataRoot);
    assertEquals(looks.length, 1);
    const look = looks[0];
    assertEquals(look.name, "Default");
    assertEquals(look.source, "vrm");
    assertEquals(look.vrmZoom, 1.4);
    assertEquals(
      look.modelUrl,
      "/avatar-assets/looks/default/echo-lite-mobile.vrm",
    );
    assertEquals(look.imageUrl, "/avatar-assets/looks/default/stand-in.jpg");
    assertEquals(
      look.sprites.neutral,
      "/avatar-assets/looks/default/sprite-neutral.png",
    );
    assertEquals(look.moodSprites.joy.length, 2);
    assertEquals(look.moodSprites.desire.length, 1);
    assertEquals(look.hasOwnAnimations, false);
    // Motion specials: takes pooled per term, mtime-versioned URLs.
    assertEquals(look.specialEmotes.flourish.length, 2);
    assertEquals(
      look.specialEmotes.flourish[0].startsWith(
        "/avatar-assets/looks/default/specials/flourish",
      ),
      true,
    );
  } finally {
    cleanup();
  }
});

Deno.test("a look's own animations override shared by name; new names add", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    await writeLookManifest(dataRoot, "spicy", {
      name: "Spicy",
      source: "vrm",
    });
    write(dataRoot, "looks/spicy/model.vrm");
    write(dataRoot, "looks/spicy/animations/tango.bvh");
    write(dataRoot, "animations/idle.bvh");

    const looks = await scanLooks(dataRoot);
    assertEquals(looks[0].hasOwnAnimations, true);
    // Merged: shared idle + own tango (an addition, not an override).
    const spicy = await listMotionPool(dataRoot, "spicy");
    assertEquals(spicy.ownCount, 1);
    const tango = spicy.animations.find((a) => a.file === "tango.bvh");
    assertEquals(tango?.own, true);
    assertEquals(tango?.overrides, false);
    assertEquals(spicy.animations.some((a) => a.file === "idle.bvh"), true);
    // No own dir → the plain shared pool.
    await writeLookManifest(dataRoot, "plain", {
      name: "Plain",
      source: "vrm",
    });
    write(dataRoot, "looks/plain/model.vrm");
    const plain = await listMotionPool(dataRoot, "plain");
    assertEquals(plain.ownCount, 0);
    assertEquals(plain.animations.length, 1);
    // Same filename in both layers: the look's copy wins, no duplicate.
    write(dataRoot, "looks/spicy/animations/idle.bvh");
    const spicy2 = await listMotionPool(dataRoot, "spicy");
    assertEquals(spicy2.animations.length, 2);
    // Codepoint order (ls-style), not locale collation.
    assertEquals(
      spicy2.animations.map((a) => a.file),
      ["idle.bvh", "tango.bvh"],
    );
    const idle = spicy2.animations.find((a) => a.file === "idle.bvh");
    assertEquals(idle?.own, true);
    assertEquals(idle?.overrides, true);
    // The "shared" pin never routes through a look's layer.
    const shared = await listMotionPool(dataRoot, "shared");
    assertEquals(shared.animations.length, 1);
    assertEquals(shared.animations[0].own, false);
    assertEquals((await getLook(dataRoot, "plain"))?.name, "Plain");
    assertEquals(await getLook(dataRoot, "nope"), null);
  } finally {
    cleanup();
  }
});

Deno.test("manifests normalize garbage; delete removes the directory", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    await writeLookManifest(dataRoot, "test", {
      // deno-lint-ignore no-explicit-any
      name: 42 as any,
      // deno-lint-ignore no-explicit-any
      source: "hologram" as any,
      vrmZoom: 99,
      vrmBrightness: 9,
    });
    const look = await getLook(dataRoot, "test");
    assertEquals(look?.name, "test"); // fell back to key
    // Out-of-tree source ids are PRESERVED (a plugin declared the id and
    // registers its renderer); only malformed ids fall back to image.
    assertEquals(look?.source, "hologram");
    assertEquals(look?.vrmZoom, 3); // clamped
    assertEquals(look?.vrmBrightness, 3); // clamped

    write(dataRoot, "looks/test/model.vrm");
    await deleteLook(dataRoot, "test");
    assertEquals(await scanLooks(dataRoot), []);
  } finally {
    cleanup();
  }
});

Deno.test("a look without vrmBrightness composes as 1", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    await writeLookManifest(dataRoot, "plain", {
      name: "Plain",
      source: "vrm",
    });
    const look = await getLook(dataRoot, "plain");
    assertEquals(look?.vrmBrightness, 1);
  } finally {
    cleanup();
  }
});

Deno.test("empty wardrobe: no looks/ dir scans to zero looks", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    assertEquals(await scanLooks(dataRoot), []);
  } finally {
    cleanup();
  }
});

Deno.test("deleting the default look promotes a survivor; deleting all empties the wardrobe", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    await writeLookManifest(dataRoot, "alpha", {
      name: "Alpha",
      source: "vrm",
    });
    await writeLookManifest(dataRoot, "beta", {
      name: "Beta",
      source: "sprites",
    });
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: true,
      defaultLook: "alpha",
    });

    // Deleting the DEFAULT promotes the first remaining look.
    assertEquals(await deleteLookWithPromotion(dataRoot, "alpha"), true);
    const globals1 = getAvatarSettingsGlobals();
    assertEquals(globals1.defaultLook, "beta");
    assertEquals((await scanLooks(dataRoot)).length, 1);

    // Deleting the last look empties the wardrobe — a supported state.
    assertEquals(await deleteLookWithPromotion(dataRoot, "beta"), true);
    assertEquals(await deleteLookWithPromotion(dataRoot, "nope"), false);
    assertEquals(await scanLooks(dataRoot), []);
    const composed = getAvatarSettings();
    assertEquals(composed.source, "image");
    assertEquals(composed.vrmModelUrl, null);
  } finally {
    cleanup();
    await initAvatarSettingsStore(
      Deno.makeTempDirSync({ prefix: "psycheros-avatar-tool-test-" }),
      getDefaultAvatarSettings(),
    );
  }
});
