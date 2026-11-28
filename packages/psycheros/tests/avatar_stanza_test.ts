/**
 * Avatar State tests: the enabled master switch, sustained poses, and
 * the situational-awareness `<avatar>` stanza shapes.
 */

import { assertEquals } from "@std/assert";
import {
  buildAvatarStanza,
  clearAllPoses,
  getAvatarSettings,
  getDefaultAvatarSettings,
  getSustainedPose,
  initAvatarSettingsStore,
  loadAvatarSettings,
  mutateAvatarSettings,
  notePose,
  scanLooks,
  setConversationLook,
  writeLookManifest,
} from "../src/avatar/mod.ts";
import { invalidateLookCache } from "../src/avatar/looks.ts";
import { join } from "@std/path";

function makeDataRoot(): { dataRoot: string; cleanup: () => void } {
  const dataRoot = Deno.makeTempDirSync({ prefix: "psycheros-avatar-stanza-" });
  return {
    dataRoot,
    cleanup: () => Deno.removeSync(dataRoot, { recursive: true }),
  };
}

async function initScene(
  dataRoot: string,
  opts: { enabled?: boolean; emoteTrigger?: "speech" | "messages" | "never" } =
    {},
) {
  await writeLookManifest(dataRoot, "default", {
    name: "default",
    source: "vrm",
  });
  await writeLookManifest(dataRoot, "study-outfit", {
    name: "Study Outfit",
    source: "sprites",
    description: "Cardigan, glasses, book in hand.",
  });
  await initAvatarSettingsStore(dataRoot, {
    ...getDefaultAvatarSettings(),
    enabled: opts.enabled ?? true,
    mode: "on",
    emoteTrigger: opts.emoteTrigger ?? "speech",
  });
}

Deno.test("disabled avatar system omits the stanza entirely", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  clearAllPoses();
  try {
    await initScene(dataRoot, { enabled: false });
    assertEquals(buildAvatarStanza("conv"), undefined);
    assertEquals(buildAvatarStanza(undefined), undefined);
  } finally {
    cleanup();
  }
});

Deno.test("the stanza carries look, expression mode, and sustained pose", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  clearAllPoses();
  try {
    await initScene(dataRoot);
    notePose("conv", { family: "dance", file: "dance_1.bvh", at: 1 });

    assertEquals(
      buildAvatarStanza("conv"),
      `  <avatar display="on" expression="automatic">
    <look name="default" medium="3d model" />
    <pose sustained="true">dance</pose>
  </avatar>`,
    );

    // The conversation's OWN look (dressed) wears the stanza; a
    // description renders as the look element's content.
    await setConversationLook("conv", "study-outfit");
    assertEquals(
      buildAvatarStanza("conv"),
      `  <avatar display="on" expression="automatic">
    <look name="Study Outfit" medium="2d sprite">Cardigan, glasses, book in hand.</look>
    <pose sustained="true">dance</pose>
  </avatar>`,
    );

    // A transient (non-sustained) pose leaves no stanza line.
    notePose("conv", null);
    assertEquals(
      buildAvatarStanza("conv"),
      `  <avatar display="on" expression="automatic">
    <look name="Study Outfit" medium="2d sprite">Cardigan, glasses, book in hand.</look>
  </avatar>`,
    );

    // Trigger never: the classifier is off but deliberate emotes still
    // work — the attribute says so instead of going silent.
    await mutateAvatarSettings((s) => ({ ...s, emoteTrigger: "never" }));
    assertEquals(
      buildAvatarStanza("conv"),
      `  <avatar display="on" expression="manual only">
    <look name="Study Outfit" medium="2d sprite">Cardigan, glasses, book in hand.</look>
  </avatar>`,
    );

    // Display hidden: collapse to the single element.
    await mutateAvatarSettings((s) => ({
      ...s,
      emoteTrigger: "speech",
      mode: "off",
    }));
    assertEquals(buildAvatarStanza("conv"), `  <avatar display="off" />`);
  } finally {
    cleanup();
  }
});

Deno.test("poses: sustained recorded, transient not, reset clears", () => {
  clearAllPoses();
  notePose("a", { family: "dance", file: "dance_1.bvh", at: 1 });
  assertEquals(getSustainedPose("a")?.family, "dance");
  assertEquals(getSustainedPose("b"), null);
  notePose("a", null);
  assertEquals(getSustainedPose("a"), null);
  clearAllPoses();
});

Deno.test("enabled: fresh default off, pre-switch file loads on", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  try {
    assertEquals(getDefaultAvatarSettings().enabled, false);

    // A pre-existing settings file (no `enabled` key) was a configured
    // system — it loads enabled, and disk converges.
    const file = `${dataRoot}/.psycheros/avatar-settings.json`;
    await Deno.mkdir(`${dataRoot}/.psycheros`, { recursive: true });
    await Deno.writeTextFile(
      file,
      JSON.stringify({
        mode: "on",
        vnLock: true,
        side: "left",
        vnTextScale: 1,
        vnMessageSpacing: 1,
        sideColumnWidth: 60,
        emotesEnabled: true,
        emoteWindowLoops: 2,
        emoteWindowSeconds: 5,
        defaultLook: "default",
      }),
    );
    const loaded = await loadAvatarSettings(dataRoot);
    assertEquals(loaded.enabled, true);
    const onDisk = JSON.parse(await Deno.readTextFile(file));
    assertEquals(onDisk.enabled, true);

    // An explicit false stays false.
    await Deno.writeTextFile(
      file,
      JSON.stringify({ ...onDisk, enabled: false }),
    );
    assertEquals((await loadAvatarSettings(dataRoot)).enabled, false);
  } finally {
    cleanup();
  }
});

Deno.test("the worn look's line lists its special emotes", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    await initScene(dataRoot);
    // Sprites look gains specials; the conversation wears it.
    const lookPath = join(
      dataRoot,
      ".psycheros",
      "avatar",
      "looks",
      "study-outfit",
    );
    Deno.mkdirSync(lookPath, { recursive: true });
    const px = new Uint8Array([1]);
    Deno.writeFileSync(join(lookPath, "sprite-special-tip-hat.png"), px);
    Deno.writeFileSync(join(lookPath, "sprite-special-sit.png"), px);
    invalidateLookCache();
    await scanLooks(dataRoot);
    await setConversationLook("conv", "study-outfit");
    const stanza = buildAvatarStanza("conv");
    if (!stanza) throw new Error("no stanza");
    assertEquals(
      stanza.includes(`specials="sit, tip-hat"`),
      true,
    );
  } finally {
    cleanup();
  }
});

Deno.test("the composed settings name the look that is worn", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    await initScene(dataRoot);
    // A custom-source look, the way the create form makes one.
    await writeLookManifest(dataRoot, "paper", {
      name: "Paper",
      source: "canvas-puppet",
    });
    await scanLooks(dataRoot);
    assertEquals(getAvatarSettings().lookKey, "default");
    assertEquals(getAvatarSettings("unstaged").lookKey, "default");
    // The conversation's own look, for whichever renderer draws it.
    await setConversationLook("conv", "paper");
    assertEquals(getAvatarSettings("conv").lookKey, "paper");
    assertEquals(getAvatarSettings("conv").source, "canvas-puppet");
    assertEquals(getAvatarSettings("other").lookKey, "default");
  } finally {
    cleanup();
  }
});

Deno.test("with no wardrobe the composed settings name no look", async () => {
  const { dataRoot, cleanup } = makeDataRoot();
  invalidateLookCache();
  try {
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: true,
      mode: "on",
    });
    const settings = getAvatarSettings("conv");
    assertEquals(settings.lookKey, null);
    assertEquals(settings.source, "image");
  } finally {
    cleanup();
  }
});
