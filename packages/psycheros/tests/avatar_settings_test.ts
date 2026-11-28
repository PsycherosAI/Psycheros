/**
 * Avatar settings tests: globals defaults, normalization (enum
 * rejection + clamps, visual fields ignored), and the save/load
 * round-trip. Visual-field composition is tested in
 * avatar_looks_test.ts; migration in avatar_migration_test.ts.
 */

import { assertEquals } from "@std/assert";
import {
  type AvatarSettingsGlobals,
  getDefaultAvatarSettings,
  loadAvatarSettings,
  normalizeAvatarSettings,
  saveAvatarSettings,
} from "../src/avatar/mod.ts";

function makeDataRoot(): { dataRoot: string; cleanup: () => void } {
  const dataRoot = Deno.makeTempDirSync({
    prefix: "psycheros-avatar-settings-test-",
  });
  return {
    dataRoot,
    cleanup: () => Deno.removeSync(dataRoot, { recursive: true }),
  };
}

Deno.test("avatar settings default to off", () => {
  const defaults = getDefaultAvatarSettings();
  assertEquals(defaults.mode, "off");
  assertEquals(defaults.vnLock, false);
  assertEquals(defaults.voiceFocus, "avatar");
  assertEquals(
    // deno-lint-ignore no-explicit-any
    normalizeAvatarSettings({ voiceFocus: "banana" } as any).voiceFocus,
    "avatar",
  );
  assertEquals(defaults.side, "left");
  assertEquals(defaults.defaultLook, "default");
  assertEquals(defaults.emoteTrigger, "speech");
  assertEquals(defaults.emoteWindowLoops, 1);
  assertEquals(defaults.emoteResidual, 0.4);
  assertEquals(defaults.emoteWindowSeconds, 5);
  assertEquals(defaults.vnTextScale, 1);
  assertEquals(defaults.vnMessageSpacing, 1);
  assertEquals(defaults.sideColumnWidth, 60);
});

Deno.test("pre-merge mode values fold into on + vnLock", () => {
  const vn = normalizeAvatarSettings(
    // deno-lint-ignore no-explicit-any
    { mode: "vn" as any },
  );
  assertEquals(vn.mode, "on");
  assertEquals(vn.vnLock, true);
  const side = normalizeAvatarSettings(
    // deno-lint-ignore no-explicit-any
    { mode: "side" as any },
  );
  assertEquals(side.mode, "on");
  assertEquals(side.vnLock, false);
  // An explicit vnLock wins over the legacy-implied value; a plain "on"
  // with no vnLock keeps the current one (the overlay rule).
  assertEquals(
    normalizeAvatarSettings({ mode: "on", vnLock: true }).vnLock,
    true,
  );
  const current = { ...getDefaultAvatarSettings(), vnLock: true };
  assertEquals(normalizeAvatarSettings({ mode: "on" }, current).vnLock, true);
});

Deno.test("the pre-rename activeLook value carries to defaultLook", () => {
  const normalized = normalizeAvatarSettings(
    // deno-lint-ignore no-explicit-any
    { activeLook: "costume" } as any,
  );
  assertEquals(normalized.defaultLook, "costume");
});

Deno.test("normalizeAvatarSettings rejects invalid enums", () => {
  const normalized = normalizeAvatarSettings({
    // deno-lint-ignore no-explicit-any
    mode: "hologram" as any,
    // deno-lint-ignore no-explicit-any
    side: "up" as any,
  });
  assertEquals(normalized.mode, "off");
  assertEquals(normalized.side, "left");
});

Deno.test("normalizeAvatarSettings falls back to current, not defaults", () => {
  const current: AvatarSettingsGlobals = {
    ...getDefaultAvatarSettings(),
    mode: "on",
    vnLock: true,
    side: "right",
    defaultLook: "costume",
  };
  const normalized = normalizeAvatarSettings(
    // deno-lint-ignore no-explicit-any
    { mode: "banana" as any, side: "up" as any },
    current,
  );
  assertEquals(normalized.mode, "on");
  // Garbage input didn't reset the lock either — fallback, not defaults.
  assertEquals(normalized.vnLock, true);
  assertEquals(normalized.side, "right");
  assertEquals(normalized.defaultLook, "costume");
});

Deno.test("the pre-lifecycle emotesEnabled maps into the trigger", () => {
  assertEquals(
    // deno-lint-ignore no-explicit-any
    normalizeAvatarSettings({ emotesEnabled: true } as any).emoteTrigger,
    "messages",
  );
  assertEquals(
    // deno-lint-ignore no-explicit-any
    normalizeAvatarSettings({ emotesEnabled: false } as any).emoteTrigger,
    "never",
  );
  assertEquals(
    normalizeAvatarSettings({ emoteTrigger: "speech" as never }).emoteTrigger,
    "speech",
  );
  assertEquals(
    // deno-lint-ignore no-explicit-any
    normalizeAvatarSettings({ defaultLook: 42 as any }).defaultLook,
    "default",
  );
  assertEquals(
    // deno-lint-ignore no-explicit-any
    normalizeAvatarSettings({ vnLock: "yes" as any }).vnLock,
    false,
  );
});

Deno.test("per-mode layout knobs clamp and fall back on garbage", () => {
  assertEquals(normalizeAvatarSettings({ vnTextScale: 0.1 }).vnTextScale, 0.75);
  assertEquals(normalizeAvatarSettings({ vnTextScale: 2 }).vnTextScale, 1.3);
  assertEquals(
    normalizeAvatarSettings({ vnMessageSpacing: 9 }).vnMessageSpacing,
    2,
  );
  assertEquals(
    normalizeAvatarSettings({ sideColumnWidth: 5 }).sideColumnWidth,
    40,
  );
  assertEquals(
    normalizeAvatarSettings({ sideColumnWidth: 500 }).sideColumnWidth,
    80,
  );
  assertEquals(
    // deno-lint-ignore no-explicit-any
    normalizeAvatarSettings({ vnTextScale: "big" as any }).vnTextScale,
    1,
  );
  assertEquals(
    normalizeAvatarSettings({ sideColumnWidth: 66 }).sideColumnWidth,
    66,
  );
});

Deno.test("avatar settings save/load round-trip (globals only)", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  try {
    assertEquals(
      await loadAvatarSettings(dataRoot),
      getDefaultAvatarSettings(),
    );

    const saved: AvatarSettingsGlobals = {
      ...getDefaultAvatarSettings(),
      mode: "on",
      vnLock: true,
      side: "right",
      defaultLook: "blue-outfit",
      vnTextScale: 0.9,
      sideColumnWidth: 55,
      emoteTrigger: "never",
    };
    await saveAvatarSettings(dataRoot, saved);
    assertEquals(await loadAvatarSettings(dataRoot), saved);
  } finally {
    cleanup();
  }
});
