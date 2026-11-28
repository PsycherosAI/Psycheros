/**
 * Captioner profiles — settings migration, active resolution, and masked
 * key preservation.
 *
 * Captioning moved from a single config to the generators pattern: a list
 * of profiles with one active. The legacy `captioning` object migrates
 * into `captioners[0]` on load; every captioning consumer reads the
 * composed active settings; saves un-mask API keys by profile id.
 */

import { assertEquals } from "@std/assert";
import {
  type CaptionerConfig,
  getActiveCaptioning,
  getCaptioningFor,
  getDefaultImageGenSettings,
  type ImageGenSettings,
  loadImageGenSettings,
  preserveCaptionerKeys,
} from "../src/llm/image-gen-settings.ts";

async function withSettingsFile(
  content: unknown,
): Promise<string> {
  const dir = await Deno.makeTempDir();
  await Deno.mkdir(`${dir}/.psycheros`, { recursive: true });
  await Deno.writeTextFile(
    `${dir}/.psycheros/image-gen-settings.json`,
    JSON.stringify(content),
  );
  return dir;
}

Deno.test({
  name: "legacy single captioning config migrates into captioners[0]",
  async fn() {
    const dir = await withSettingsFile({
      generators: [],
      captioning: {
        enabled: true,
        provider: "custom",
        custom: { baseUrl: "http://localhost:8000/v1", model: "qwen-vl" },
      },
    });
    try {
      const settings = await loadImageGenSettings(dir);
      assertEquals(settings.captioners.length, 1);
      assertEquals(settings.captioners[0].provider, "custom");
      assertEquals(
        settings.captioners[0].settings.custom?.baseUrl,
        "http://localhost:8000/v1",
      );
      assertEquals(settings.activeCaptionerId, settings.captioners[0].id);
      assertEquals(settings.captioningEnabled, true);
      // Legacy field dropped — captioners is the only truth.
      assertEquals(settings.captioning, undefined);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "no captioning config → empty captioners, disabled",
  async fn() {
    const dir = await withSettingsFile({ generators: [] });
    try {
      const settings = await loadImageGenSettings(dir);
      assertEquals(settings.captioners, []);
      assertEquals(settings.activeCaptionerId, null);
      assertEquals(settings.captioningEnabled, false);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "getActiveCaptioning: active id wins, stale id falls back to first",
  fn() {
    const settings: ImageGenSettings = {
      ...getDefaultImageGenSettings(),
      captioningEnabled: true,
      captioners: [
        {
          id: "a",
          name: "A",
          provider: "gemini",
          settings: { gemini: { apiKey: "k", model: "m" } },
        },
        {
          id: "b",
          name: "B",
          provider: "custom",
          settings: { custom: { baseUrl: "u", model: "m" } },
        },
      ],
      activeCaptionerId: "b",
    };

    const active = getActiveCaptioning(settings);
    assertEquals(active?.provider, "custom");
    assertEquals(active?.enabled, true);
    assertEquals(active?.custom?.baseUrl, "u");

    // Stale active id (deleted profile) → first profile, never dead air.
    const stale = getActiveCaptioning({
      ...settings,
      activeCaptionerId: "gone",
    });
    assertEquals(stale?.provider, "gemini");

    // No captioners at all → undefined.
    assertEquals(
      getActiveCaptioning({ ...settings, captioners: [] }),
      undefined,
    );
  },
});

Deno.test({
  name:
    "getCaptioningFor: named profile overrides the gate; null follows active",
  fn() {
    const settings: ImageGenSettings = {
      ...getDefaultImageGenSettings(),
      captioningEnabled: false, // global auto-caption OFF
      captioners: [
        {
          id: "a",
          name: "A",
          provider: "gemini",
          settings: { gemini: { apiKey: "k", model: "m" } },
        },
        {
          id: "b",
          name: "B",
          provider: "custom",
          settings: { custom: { baseUrl: "u", model: "m" } },
        },
      ],
      activeCaptionerId: "a",
    };

    // No named pick → active captioner, global gate applies (off).
    const follow = getCaptioningFor(settings, null);
    assertEquals(follow?.provider, "gemini");
    assertEquals(follow?.enabled, false);

    // Named pick → that profile, enabled regardless of the global gate
    // (the explicit per-feature choice opts in).
    const chosen = getCaptioningFor(settings, "b");
    assertEquals(chosen?.provider, "custom");
    assertEquals(chosen?.enabled, true);
    assertEquals(chosen?.custom?.baseUrl, "u");

    // Unknown id → falls back to the active captioner.
    const unknown = getCaptioningFor(settings, "gone");
    assertEquals(unknown?.provider, "gemini");
  },
});

Deno.test({
  name:
    "preserveCaptionerKeys: masked keys restored by id, new profiles pass through",
  fn() {
    const existing: CaptionerConfig[] = [{
      id: "a",
      name: "A",
      provider: "gemini",
      settings: { gemini: { apiKey: "real-key", model: "m" } },
    }];
    const incoming: CaptionerConfig[] = [
      {
        id: "a",
        name: "A renamed",
        provider: "gemini",
        settings: { gemini: { apiKey: "••••abcd", model: "m2" } },
      },
      {
        id: "new",
        name: "Brand new",
        provider: "custom",
        settings: { custom: { baseUrl: "u", model: "m" } },
      },
    ];

    const preserved = preserveCaptionerKeys(incoming, existing);
    // Same id: masked key → real key; edited fields (model, name) keep the
    // incoming values.
    assertEquals(preserved[0].settings.gemini?.apiKey, "real-key");
    assertEquals(preserved[0].settings.gemini?.model, "m2");
    assertEquals(preserved[0].name, "A renamed");
    // Unknown id passes through untouched.
    assertEquals(preserved[1].settings.custom?.baseUrl, "u");
  },
});
