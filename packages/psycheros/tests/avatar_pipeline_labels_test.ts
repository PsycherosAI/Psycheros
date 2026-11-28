/**
 * What a plugin's avatar source is called on the look pages. The create
 * form's Medium list keeps it apart from the three built-ins and says where
 * it comes from; a look of that source is named for its plugin — the bare
 * id told nobody what it was.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  getAvatarSettings,
  getDefaultAvatarSettings,
  initAvatarSettingsStore,
  scanLooks,
  writeLookManifest,
} from "../src/avatar/mod.ts";
import {
  renderAvatarSettings,
  renderLookEditView,
} from "../src/server/templates.ts";
import type { PluginAvatarSource } from "../src/server/templates.ts";

const PUPPET: PluginAvatarSource = {
  source: "canvas-puppet",
  pluginName: "Canvas Puppet",
  enabled: true,
};
const GUIDE =
  "https://github.com/PsycherosAI/Psycheros/blob/main/packages/psycheros/docs/avatar-pipelines.md";

const options = (html: string, group: string) =>
  html.match(
    new RegExp(`<optgroup label="${group}">([\\s\\S]*?)</optgroup>`),
  )?.[1].match(/<option value="[^"]+">[^<]+<\/option>/g) ?? [];

Deno.test("the create form groups the pipelines apart and says where they come from", () => {
  const html = renderLookEditView(null, false, "", [PUPPET]);
  assertEquals(options(html, "Built in"), [
    `<option value="sprites">Sprite set</option>`,
    `<option value="vrm">3D model (VRM)</option>`,
    `<option value="image">Single image</option>`,
  ]);
  assertEquals(options(html, "Custom pipelines \\(from plugins\\)"), [
    `<option value="canvas-puppet">Canvas Puppet</option>`,
  ]);
  assertStringIncludes(
    html,
    "Anything else — Live2D, a PNGTuber app, another renderer — is a custom pipeline: a plugin adds it to this list",
  );
  assertStringIncludes(html, `href="${GUIDE}"`);
});

Deno.test("with no pipeline installed the list still says how one arrives", () => {
  const html = renderLookEditView(null, false, "", []);
  assertEquals(html.match(/<optgroup/g)?.length, 1);
  assertStringIncludes(
    html,
    "is a custom pipeline: a plugin adds it to this list",
  );
  assertStringIncludes(html, GUIDE);
});

Deno.test("a disabled plugin's pipelines leave the list", () => {
  const html = renderLookEditView(null, false, "", [{
    ...PUPPET,
    enabled: false,
  }]);
  assertEquals(html.match(/<optgroup/g)?.length, 1);
  assertEquals(html.includes(`value="${PUPPET.source}"`), false);
});

Deno.test("a plugin that brings several pipelines tells them apart by id", () => {
  const html = renderLookEditView(null, false, "", [
    { source: "puppet-a", pluginName: "Canvas Puppet", enabled: true },
    { source: "puppet-b", pluginName: "Canvas Puppet", enabled: true },
    { source: "other", pluginName: "Other Stage", enabled: true },
  ]);
  assertEquals(options(html, "Custom pipelines \\(from plugins\\)"), [
    `<option value="puppet-a">Canvas Puppet (puppet-a)</option>`,
    `<option value="puppet-b">Canvas Puppet (puppet-b)</option>`,
    `<option value="other">Other Stage</option>`,
  ]);
});

Deno.test("a look of a pipeline is named for its plugin, on its page and on the hub", async () => {
  const dataRoot = Deno.makeTempDirSync({
    prefix: "psycheros-pipeline-label-",
  });
  try {
    await writeLookManifest(dataRoot, "paper", {
      name: "Paper",
      source: PUPPET.source,
    });
    await writeLookManifest(dataRoot, "orphan", {
      name: "Orphan",
      source: "gone-stage",
    });
    await initAvatarSettingsStore(dataRoot, {
      ...getDefaultAvatarSettings(),
      enabled: true,
      mode: "on",
    });
    const looks = await scanLooks(dataRoot);
    const paper = looks.find((l) => l.key === "paper");
    const orphan = looks.find((l) => l.key === "orphan");
    assert(paper && orphan);

    const page = renderLookEditView(paper, true, "", [PUPPET]);
    assertStringIncludes(page, ">Custom pipeline · Canvas Puppet<");
    assertEquals(page.includes(">canvas-puppet<"), false);

    // No plugin declares the source any more: the id is all that is left.
    const left = renderLookEditView(orphan, false, "", [PUPPET]);
    assertStringIncludes(left, ">Custom pipeline (gone-stage)<");

    const hub = renderAvatarSettings(
      getAvatarSettings(),
      looks,
      true,
      null,
      // Every declared source, so a disabled plugin's looks keep their name.
      [{ ...PUPPET, enabled: false }],
    );
    assertStringIncludes(hub, "Custom pipeline · Canvas Puppet");
    assertStringIncludes(hub, "Custom pipeline (gone-stage)");
  } finally {
    Deno.removeSync(dataRoot, { recursive: true });
  }
});
