/**
 * Migration tests: the pre-looks layout (flat default assets +
 * sets/<key>/ directories + a settings JSON with a sets map) converts
 * to looks/ directories on load, and the settings shrink to globals.
 */

import { assertEquals } from "@std/assert";
import {
  getDefaultAvatarSettings,
  loadAvatarSettings,
  migrateLegacyLooks,
  normalizeAvatarSettings,
  saveAvatarSettings,
} from "../src/avatar/mod.ts";
import { invalidateLookCache, scanLooks } from "../src/avatar/looks.ts";

function makeDataRoot(): { dataRoot: string; cleanup: () => void } {
  const dataRoot = Deno.makeTempDirSync({ prefix: "psycheros-looks-mig-" });
  return {
    dataRoot,
    cleanup: () => Deno.removeSync(dataRoot, { recursive: true }),
  };
}

function write(root: string, ...path: string[]): void {
  const file = `${root}/.psycheros/avatar/${path.join("/")}`;
  Deno.mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  Deno.writeTextFileSync(file, path[path.length - 1] + "-content");
}

Deno.test("legacy flat + sets layout migrates to looks/", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    // Flat default assets.
    write(dataRoot, "model.vrm");
    write(dataRoot, "stand-in.jpg");
    write(dataRoot, "sprite-neutral.png");
    write(dataRoot, "sprite-mood-joy.png");
    // Shared animations stay put.
    write(dataRoot, "animations", "idle.bvh");
    // A legacy set with its own files.
    write(dataRoot, "sets", "blue-outfit", "sprite-neutral.png");
    write(dataRoot, "sets", "blue-outfit", "sprite-speaking.png");
    // Legacy settings with a sets map, a worn set, and a tuned zoom.
    await saveAvatarSettings(dataRoot, {
      ...getDefaultAvatarSettings(),
      defaultLook: "default",
    });
    const legacySettingsPath = `${dataRoot}/.psycheros/avatar-settings.json`;
    await Deno.writeTextFile(
      legacySettingsPath,
      JSON.stringify({
        mode: "vn",
        side: "left",
        vnTextScale: 1,
        vnMessageSpacing: 1,
        sideColumnWidth: 60,
        emotesEnabled: true,
        activeSet: "blue-outfit",
        vrmZoom: 1.2,
        sets: {
          default: { name: "default", source: "vrm" },
          "blue-outfit": { name: "Blue Outfit", source: "sprites" },
        },
      }),
    );

    const loaded = await loadAvatarSettings(dataRoot);
    // Settings shrank to globals; activeSet carried through to
    // defaultLook; the pre-merge "vn" mode folded to on + locked.
    assertEquals(loaded.mode, "on");
    assertEquals(loaded.vnLock, true);
    assertEquals(loaded.defaultLook, "blue-outfit");
    assertEquals("sets" in loaded, false);
    assertEquals("vrmModelUrl" in loaded, false);

    // Files moved into looks/.
    invalidateLookCache();
    const looks = await scanLooks(dataRoot);
    assertEquals(looks.length, 2);
    const def = looks.find((l) => l.key === "default")!;
    assertEquals(def.name, "default");
    assertEquals(def.source, "vrm");
    // The legacy zoom seeded the manifests — tuning survives migration.
    assertEquals(def.vrmZoom, 1.2);
    assertEquals(def.modelUrl, "/avatar-assets/looks/default/model.vrm");
    assertEquals(
      def.sprites.neutral,
      "/avatar-assets/looks/default/sprite-neutral.png",
    );
    assertEquals(def.moodSprites.joy.length, 1);
    const blue = looks.find((l) => l.key === "blue-outfit")!;
    assertEquals(blue.name, "Blue Outfit");
    assertEquals(blue.source, "sprites");
    // The speaking/thinking slots are gone — only the base is
    // discovered (legacy speaking files become harmless orphans).
    assertEquals(blue.sprites.neutral !== null, true);

    // Shared animations untouched.
    assertEquals(
      Deno.readTextFileSync(
        `${dataRoot}/.psycheros/avatar/animations/idle.bvh`,
      ),
      "idle.bvh-content",
    );

    // Migration is idempotent — a second load does not re-move.
    await migrateLegacyLooks(dataRoot, {});
    const again = await scanLooks(dataRoot);
    assertEquals(again.length, 2);
  } finally {
    cleanup();
  }
});

Deno.test("normalize ignores visual fields — globals only", () => {
  const normalized = normalizeAvatarSettings(
    // deno-lint-ignore no-explicit-any
    { mode: "vn", vrmModelUrl: "/x.vrm", sprites: {} } as any,
  );
  assertEquals(normalized.mode, "on");
  assertEquals("vrmModelUrl" in normalized, false);
  assertEquals("sprites" in normalized, false);
});

Deno.test("a legacy sets/<key>/animations symlink is dropped (shared pool)", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    write(dataRoot, "sets", "costume", "model.vrm");
    write(dataRoot, "animations", "idle.bvh");
    // A legacy per-set animations symlink (shared-pool alias).
    Deno.mkdirSync(`${dataRoot}/.psycheros/avatar/sets/costume`, {
      recursive: true,
    });
    try {
      Deno.symlinkSync(
        "../../animations",
        `${dataRoot}/.psycheros/avatar/sets/costume/animations`,
        { type: "dir" },
      );
    } catch { /* platform without symlinks — skip */ }

    await migrateLegacyLooks(dataRoot, {
      sets: { costume: { name: "Costume", source: "vrm" } },
      activeSet: "costume",
    });
    const looks = await scanLooks(dataRoot);
    assertEquals(looks[0]?.hasOwnAnimations, false);
    assertEquals(looks[0]?.modelUrl, "/avatar-assets/looks/costume/model.vrm");
  } finally {
    cleanup();
  }
});

Deno.test("flat assets migrate even when a stray sets/default exists", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    // The deployed-machine trap (2026-11-11): the flat default model is
    // REAL, while sets/default holds nothing but the animations-symlink
    // wart. The flat files must still land in the default look.
    write(dataRoot, "model.vrm");
    write(dataRoot, "animations", "idle.bvh");
    write(dataRoot, "sets", "halloweenjoi", "model.vrm");
    Deno.mkdirSync(`${dataRoot}/.psycheros/avatar/sets/default`, {
      recursive: true,
    });
    try {
      Deno.symlinkSync(
        "../../animations",
        `${dataRoot}/.psycheros/avatar/sets/default/animations`,
        { type: "dir" },
      );
    } catch { /* platform without symlinks — skip */ }

    await migrateLegacyLooks(dataRoot, {
      sets: {
        default: { name: "default", source: "vrm" },
        halloweenjoi: { name: "HalloweenJoi", source: "vrm" },
      },
      activeSet: "default",
    });
    const looks = await scanLooks(dataRoot);
    assertEquals(looks.length, 2);
    const def = looks.find((l) => l.key === "default")!;
    assertEquals(def.modelUrl, "/avatar-assets/looks/default/model.vrm");
    assertEquals(def.hasOwnAnimations, false);
    // The flat file is GONE from the root — not stranded.
    let flatLeft = false;
    for await (const e of Deno.readDir(`${dataRoot}/.psycheros/avatar`)) {
      if (e.isFile && e.name === "model.vrm") flatLeft = true;
    }
    assertEquals(flatLeft, false);
  } finally {
    cleanup();
  }
});
