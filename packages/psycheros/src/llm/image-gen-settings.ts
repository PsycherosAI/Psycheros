/**
 * Image Generation Settings Persistence
 *
 * Manages loading and saving image generator configuration settings to disk.
 * Settings are stored in `.psycheros/image-gen-settings.json`.
 */

import { join } from "@std/path";
import { maskApiKey } from "./settings.ts";
import { isMaskedApiKey } from "./voice-settings.ts";

// =============================================================================
// Types
// =============================================================================

export type ImageGenProvider =
  | "openrouter"
  | "gemini"
  | "venice"
  | "nanogpt"
  | "gateway"
  | "novelai"
  | "sdwebui"
  | "comfyui"
  | "native";

export interface OpenRouterImageSettings {
  apiKey: string;
  model: string;
  baseUrl: string;
}

export interface GeminiImageSettings {
  apiKey: string;
  model: string;
}

export interface VeniceImageSettings {
  apiKey: string;
  model: string;
  baseUrl?: string;
}

export interface NanoGPTImageSettings {
  apiKey: string;
  model: string;
  baseUrl?: string;
}

export interface GatewayImageSettings {
  baseUrl: string;
  apiKey: string;
  /** API route path appended to the base URL. Defaults to /v1/images/generations. */
  modelPath?: string;
  /** Optional model id. Omitted from the request body when unset — gateways may assume a default. */
  model?: string;
  /**
   * Transmit negative_prompt. Guidance-free deployments (CFG fixed at 1)
   * reject nonempty negative prompts, so the default is not to send the
   * field; enable only when the gateway actually weighs it (CFG > 1).
   */
  acceptsNegativePrompt?: boolean;
}

export interface ComfyUIImageSettings {
  baseUrl: string;
  /** Checkpoint filename as ComfyUI knows it (from its model list). */
  checkpoint: string;
  /** Optional custom workflow in ComfyUI API format with placeholders
   * ({{prompt}}, {{negative_prompt}}, {{width}}, {{height}}, {{steps}},
   * {{seed}}). Empty = the built-in vanilla workflow. */
  workflow?: string;
  /** ComfyUI itself has no auth; proxies may add a bearer. */
  apiKey?: string;
}

/** Legacy stub shape (pre-implementation) — tolerated on read so a saved
 * stub config doesn't crash; its serverUrl carries over as baseUrl. */
export interface ComfyUILegacySettings {
  serverUrl?: string;
  workflow?: string;
}

export interface NovelAIImageSettings {
  apiKey: string;
  /** e.g. nai-diffusion-4-5-full, nai-diffusion-5-full, nai-diffusion-3 */
  model: string;
  baseUrl?: string;
}

/** AUTOMATIC1111 / Forge / reForge local installs. */
export interface SDWebUIImageSettings {
  baseUrl: string;
  /** Optional — WebUI only when launched with --api-auth. */
  apiKey?: string;
  /** Optional checkpoint override (sd_model_checkpoint); empty = the
   * server's currently-selected model. */
  model?: string;
}

export interface NativeImageSettings {
  modelPath: string;
  backend: string;
}

export interface CommonImageGenParams {
  width: number;
  height: number;
  steps: number;
  negative_prompt: string;
  /** Aspect ratio for providers that support it (e.g. Gemini: "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9") */
  aspect_ratio?: string;
}

export interface ImageGenProviderSettings {
  openrouter?: OpenRouterImageSettings;
  gemini?: GeminiImageSettings;
  venice?: VeniceImageSettings;
  nanogpt?: NanoGPTImageSettings;
  gateway?: GatewayImageSettings;
  novelai?: NovelAIImageSettings;
  sdwebui?: SDWebUIImageSettings;
  comfyui?: ComfyUIImageSettings & Partial<ComfyUILegacySettings>;
  native?: NativeImageSettings;
  params: CommonImageGenParams;
}

export interface ImageGenConfig {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  nsfw: boolean;
  provider: ImageGenProvider;
  settings: ImageGenProviderSettings;
}

export interface ImageGenSettings {
  generators: ImageGenConfig[];
  /** Captioner profiles — one active at a time (the generators pattern). */
  captioners: CaptionerConfig[];
  activeCaptionerId: string | null;
  /** The auto-caption gate ("Auto-caption chat attachments"). Tool calls
   * (describe_image) work regardless; this gates the automatic pipeline. */
  captioningEnabled: boolean;
  /** @deprecated Legacy single config — migrated into `captioners` on
   * load. Never written after migration. */
  captioning?: CaptioningSettings;
}

// =============================================================================
// Captioning Types
// =============================================================================

export type CaptioningProvider = "gemini" | "openrouter" | "custom";

export interface CaptioningGeminiSettings {
  apiKey: string;
  model: string;
}

export interface CaptioningOpenRouterSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
}

/** Any OpenAI-compatible image-to-text endpoint — local llama.cpp / LM
 * Studio / vLLM / Ollama serving a vision model, or a hosted proxy. */
export interface CaptioningCustomSettings {
  baseUrl: string;
  model: string;
  /** Optional — most local servers run without auth. */
  apiKey?: string;
}

export interface CaptioningSettings {
  enabled: boolean;
  provider: CaptioningProvider;
  gemini?: CaptioningGeminiSettings;
  openrouter?: CaptioningOpenRouterSettings;
  custom?: CaptioningCustomSettings;
  /** The profile's own line, added to the captioning prompt on every
   * request this captioner handles. */
  instructions?: string;
}

/** One captioner profile. Same shape discipline as `ImageGenConfig`:
 * identity fields + a provider-typed settings bag. */
export interface CaptionerConfig {
  id: string;
  name: string;
  provider: CaptioningProvider;
  /** What the person wants this captioner to know on every request —
   * what to look for, what to name, how to write it. */
  instructions?: string;
  settings: {
    gemini?: CaptioningGeminiSettings;
    openrouter?: CaptioningOpenRouterSettings;
    custom?: CaptioningCustomSettings;
  };
}

// =============================================================================
// Defaults
// =============================================================================

export function getDefaultImageGenSettings(): ImageGenSettings {
  return {
    generators: [],
    captioners: [],
    activeCaptionerId: null,
    captioningEnabled: false,
  };
}

// =============================================================================
// Load / Save
// =============================================================================

export async function loadImageGenSettings(
  dataRoot: string,
): Promise<ImageGenSettings> {
  const defaults = getDefaultImageGenSettings();
  const settingsPath = join(
    dataRoot,
    ".psycheros",
    "image-gen-settings.json",
  );

  try {
    const text = await Deno.readTextFile(settingsPath);
    const saved = JSON.parse(text) as Partial<ImageGenSettings>;
    const merged: ImageGenSettings = { ...defaults, ...saved };
    // Migration: the legacy single `captioning` config becomes the first
    // captioner profile, active by default. Once migrated the legacy field
    // is dropped — `captioners` + `activeCaptionerId` are the truth.
    if (saved.captioning?.provider && !merged.captioners?.length) {
      const legacy = saved.captioning;
      const migrated: CaptionerConfig = {
        id: crypto.randomUUID(),
        name: "Default",
        provider: legacy.provider,
        settings: {
          gemini: legacy.gemini,
          openrouter: legacy.openrouter,
          custom: legacy.custom,
        },
      };
      merged.captioners = [migrated];
      merged.activeCaptionerId = migrated.id;
      merged.captioningEnabled = legacy.enabled ?? false;
      merged.captioning = undefined;
    }
    merged.captioners ??= [];
    return merged;
  } catch {
    return defaults;
  }
}

export async function saveImageGenSettings(
  dataRoot: string,
  settings: ImageGenSettings,
): Promise<void> {
  const settingsDir = join(dataRoot, ".psycheros");
  const settingsPath = join(settingsDir, "image-gen-settings.json");

  await Deno.mkdir(settingsDir, { recursive: true });
  await Deno.writeTextFile(
    settingsPath,
    JSON.stringify(settings, null, 2) + "\n",
  );
}

/**
 * Compose the ACTIVE captioner into the runtime `CaptioningSettings`
 * shape the captioner consumes. The active id wins; a stale id
 * (deleted profile) falls back to the first — the voice-profile
 * resolution rule, so captioning never silently dies. Undefined when no
 * captioner is configured.
 */
export function getActiveCaptioning(
  settings: ImageGenSettings,
): CaptioningSettings | undefined {
  const cfg =
    settings.captioners.find((c) => c.id === settings.activeCaptionerId) ??
      settings.captioners[0];
  if (!cfg) return undefined;
  return {
    enabled: settings.captioningEnabled,
    provider: cfg.provider,
    gemini: cfg.settings.gemini,
    openrouter: cfg.settings.openrouter,
    custom: cfg.settings.custom,
    instructions: cfg.instructions,
  };
}

/**
 * Captioning settings for a consumer that may name a SPECIFIC captioner
 * (e.g. live video-call frames): a named profile composes with
 * `enabled: true` — the explicit per-feature pick overrides the global
 * auto-caption gate — while null/omitted follows the active captioner
 * and its gate. Unknown id falls back to the active captioner.
 */
export function getCaptioningFor(
  settings: ImageGenSettings,
  captionerId?: string | null,
): CaptioningSettings | undefined {
  if (captionerId) {
    const cfg = settings.captioners.find((c) => c.id === captionerId);
    if (cfg) {
      return {
        enabled: true,
        provider: cfg.provider,
        gemini: cfg.settings.gemini,
        openrouter: cfg.settings.openrouter,
        custom: cfg.settings.custom,
        instructions: cfg.instructions,
      };
    }
  }
  return getActiveCaptioning(settings);
}

/** Replace masked API keys in incoming captioner profiles with the real
 * keys from existing profiles (matched by id) — the masked round-trip
 * pattern; the UI renders masked secrets, saves must not persist them. */
export function preserveCaptionerKeys(
  incoming: CaptionerConfig[],
  existing: CaptionerConfig[],
): CaptionerConfig[] {
  const byId = new Map(existing.map((c) => [c.id, c]));
  return incoming.map((cfg) => {
    const ex = byId.get(cfg.id);
    if (!ex) return cfg;
    const s = cfg.settings;
    const es = ex.settings;
    return {
      ...cfg,
      settings: {
        ...s,
        gemini: s.gemini && es.gemini
          ? {
            ...s.gemini,
            apiKey: isMaskedApiKey(s.gemini.apiKey)
              ? es.gemini.apiKey
              : s.gemini.apiKey,
          }
          : s.gemini,
        openrouter: s.openrouter && es.openrouter
          ? {
            ...s.openrouter,
            apiKey: isMaskedApiKey(s.openrouter.apiKey)
              ? es.openrouter.apiKey
              : s.openrouter.apiKey,
          }
          : s.openrouter,
        custom: s.custom && es.custom && s.custom.apiKey !== undefined
          ? {
            ...s.custom,
            apiKey: isMaskedApiKey(s.custom.apiKey)
              ? es.custom.apiKey
              : s.custom.apiKey,
          }
          : s.custom,
      },
    };
  });
}

/**
 * Get a masked version of image gen settings for safe display.
 */
export function maskImageGenSettings(
  settings: ImageGenSettings,
): ImageGenSettings {
  return {
    ...settings,
    generators: settings.generators.map((g) => ({
      ...g,
      settings: {
        ...g.settings,
        openrouter: g.settings.openrouter
          ? {
            ...g.settings.openrouter,
            apiKey: maskApiKey(g.settings.openrouter.apiKey || ""),
          }
          : undefined,
        gemini: g.settings.gemini
          ? {
            ...g.settings.gemini,
            apiKey: maskApiKey(g.settings.gemini.apiKey || ""),
          }
          : undefined,
        venice: g.settings.venice
          ? {
            ...g.settings.venice,
            apiKey: maskApiKey(g.settings.venice.apiKey || ""),
          }
          : undefined,
        nanogpt: g.settings.nanogpt
          ? {
            ...g.settings.nanogpt,
            apiKey: maskApiKey(g.settings.nanogpt.apiKey || ""),
          }
          : undefined,
        gateway: g.settings.gateway
          ? {
            ...g.settings.gateway,
            apiKey: maskApiKey(g.settings.gateway.apiKey || ""),
          }
          : undefined,
        novelai: g.settings.novelai
          ? {
            ...g.settings.novelai,
            apiKey: maskApiKey(g.settings.novelai.apiKey || ""),
          }
          : undefined,
        sdwebui: g.settings.sdwebui
          ? {
            ...g.settings.sdwebui,
            apiKey: g.settings.sdwebui.apiKey
              ? maskApiKey(g.settings.sdwebui.apiKey)
              : undefined,
          }
          : undefined,
        comfyui: g.settings.comfyui
          ? {
            ...g.settings.comfyui,
            apiKey: g.settings.comfyui.apiKey
              ? maskApiKey(g.settings.comfyui.apiKey)
              : undefined,
          }
          : undefined,
      },
    })),
    captioning: settings.captioning
      ? {
        ...settings.captioning,
        gemini: settings.captioning.gemini
          ? {
            ...settings.captioning.gemini,
            apiKey: maskApiKey(settings.captioning.gemini.apiKey || ""),
          }
          : undefined,
        openrouter: settings.captioning.openrouter
          ? {
            ...settings.captioning.openrouter,
            apiKey: maskApiKey(settings.captioning.openrouter.apiKey || ""),
          }
          : undefined,
        custom: settings.captioning.custom
          ? {
            ...settings.captioning.custom,
            apiKey: settings.captioning.custom.apiKey
              ? maskApiKey(settings.captioning.custom.apiKey)
              : undefined,
          }
          : undefined,
      }
      : undefined,
    captioners: settings.captioners.map((c) => ({
      ...c,
      settings: {
        ...c.settings,
        gemini: c.settings.gemini
          ? {
            ...c.settings.gemini,
            apiKey: maskApiKey(c.settings.gemini.apiKey || ""),
          }
          : undefined,
        openrouter: c.settings.openrouter
          ? {
            ...c.settings.openrouter,
            apiKey: maskApiKey(c.settings.openrouter.apiKey || ""),
          }
          : undefined,
        custom: c.settings.custom
          ? {
            ...c.settings.custom,
            apiKey: c.settings.custom.apiKey
              ? maskApiKey(c.settings.custom.apiKey)
              : undefined,
          }
          : undefined,
      },
    })),
  };
}
