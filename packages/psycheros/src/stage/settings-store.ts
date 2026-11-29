/**
 * Stage store — per-conversation scene staging + the one display global
 * (the avatar settings-store discipline).
 *
 * There is NO global default scene by design — the user's theme background
 * is the global state, and scenes stage conversations only (owner's
 * ruling, 2026-11-15). The store's single global is a DISPLAY dial:
 * `chatGlassBlur` frosts the conversation panel while a scene shows
 * (px of blur; 0 = off; readability over busy backdrops).
 *
 * Which scene (and variation) a CONVERSATION shows lives in the DB's
 * conversation_scenes table (injected adapter; in-memory fakes in tests),
 * mirrored into a Map for SYNC composition — getStageState is the sync
 * surface. An unstaged conversation shows no scene.
 *
 * Mutations are serialized (promise-chain mutex) and every state-affecting
 * mutation broadcasts scene_changed (global send, conversationId in the
 * payload — tabs refetch their own conversation's truth, the avatar
 * precedent).
 */

import { join } from "@std/path";
import { getBroadcaster } from "../server/broadcaster.ts";
import { deleteSceneDir, getCachedScenes, scanScenes } from "./scenes.ts";
import {
  normalizeCustomLight,
  resolveLightingRig,
  setCustomLights,
} from "./lighting.ts";
import type { CustomLight, LightingRig } from "./lighting.ts";
import type { Scene, SceneVariation } from "./scenes.ts";

export interface StageGlobals {
  /** The scenes master switch (the avatar `enabled` pattern): off hides
   * the scene tool and the SA stanza — display AND entity agency, gone
   * together. Pre-existing installs were configured: absent = true. */
  scenesEnabled: boolean;
  /** Frosted-conversation blur in px while a scene shows — 0 = off. */
  chatGlassBlur: number;
  /** Frosted-conversation tint in % while a scene shows — 0 = off. The
   * color follows the applied theme (the CSS leans on --c-bg). */
  chatGlassTint: number;
  /** Which configured image generator makes scene backdrops (null = the
   * first configured one). */
  imageGeneratorId: string | null;
  /** The user's standing style steer, appended to every scene backdrop
   * prompt (Settings > Scenes). Empty = none. */
  imageGenInstructions: string;
  /** The user-authored custom light library (referenced by scenes like
   * the builtin presets). */
  customLights: CustomLight[];
}

export const MAX_CUSTOM_LIGHTS = 12;

function clampLights(raw: unknown): CustomLight[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_CUSTOM_LIGHTS)
    .map((entry, i) => normalizeCustomLight(entry, i))
    .filter((l): l is CustomLight => l !== null);
}

/** The out-of-the-box frost (owner's tuning, 2026-11-15): a whisper of
 * blur, a clearly-there tint. The theme's 12px --glass-blur read as too
 * heavy over scenes. */
export const DEFAULT_CHAT_GLASS_BLUR = 3;
export const DEFAULT_CHAT_GLASS_TINT = 30;
const MAX_CHAT_GLASS_BLUR = 24;
const MAX_CHAT_GLASS_TINT = 50;

function clampDial(
  value: unknown,
  max: number,
  fallback: number,
): number {
  return typeof value === "number" && isFinite(value)
    ? Math.min(Math.max(Math.round(value), 0), max)
    : fallback;
}

/** Persistence for conversation → stage mappings (DB-backed in the
 * server). An empty sceneKey = lighting-only staging (no scene, lights
 * on). */
export interface ConversationSceneAdapter {
  list(): Array<{
    conversationId: string;
    sceneKey: string;
    variation: string | null;
    lightingOverride: string | null;
  }>;
  set(
    conversationId: string,
    sceneKey: string,
    variation: string | null,
    lightingOverride: string | null,
  ): void;
  clear(conversationId: string): void;
  purgeScene(sceneKey: string): void;
}

/** The resolved lighting for a conversation: the preset it wears and the
 * rig the renderers consume. */
export interface StageLighting {
  id: string;
  rig: LightingRig;
}

/** A conversation's composed stage: the scene it shows, the variation
 * within it, and the lighting it's under. `scene: null` = unstaged (the
 * theme background shows); `lighting: null` = unlit (the avatar's
 * natural state). */
export interface StageState {
  scene: Scene | null;
  variation: SceneVariation | null;
  lighting: StageLighting | null;
}

let dataRoot = "";
let mutationChain: Promise<unknown> = Promise.resolve();
let sceneAdapter: ConversationSceneAdapter | null = null;
let globals: StageGlobals | null = null;
/** conversationId → staged state (sync mirror of the adapter). */
const conversationScenes = new Map<
  string,
  {
    sceneKey: string;
    variation: string | null;
    lightingOverride: string | null;
  }
>();

// =============================================================================
// Globals load / save (the display toggle)
// =============================================================================

/** Frosted-conversation defaults: a whisper of blur, a clearly-there
 * tint — readability out of the box; a scene over raw text is the
 * exception, not the rule. A legacy boolean toggle (`chatGlass`)
 * migrates: false → both dials 0, true → the defaults. */
const MAX_INSTRUCTIONS_CHARS = 500;

function clampInstructions(value: unknown): string {
  return typeof value === "string"
    ? value.trim().slice(0, MAX_INSTRUCTIONS_CHARS)
    : "";
}

export async function loadStageSettings(root: string): Promise<StageGlobals> {
  const defaults: StageGlobals = {
    // Opt-in (the avatar `enabled` pattern): on only when the Stage switch
    // was turned on.
    scenesEnabled: false,
    chatGlassBlur: DEFAULT_CHAT_GLASS_BLUR,
    chatGlassTint: DEFAULT_CHAT_GLASS_TINT,
    imageGeneratorId: null,
    imageGenInstructions: "",
    customLights: [],
  };
  try {
    const parsed = JSON.parse(
      await Deno.readTextFile(join(root, ".psycheros", "stage-settings.json")),
    ) as Partial<StageGlobals> & { chatGlass?: boolean };
    if (
      typeof parsed.chatGlassBlur === "number" ||
      typeof parsed.chatGlassTint === "number" ||
      typeof parsed.imageGeneratorId === "string" ||
      typeof parsed.imageGenInstructions === "string" ||
      Array.isArray(parsed.customLights) ||
      typeof parsed.scenesEnabled === "boolean"
    ) {
      return {
        scenesEnabled: parsed.scenesEnabled === true,
        chatGlassBlur: clampDial(
          parsed.chatGlassBlur,
          MAX_CHAT_GLASS_BLUR,
          DEFAULT_CHAT_GLASS_BLUR,
        ),
        chatGlassTint: clampDial(
          parsed.chatGlassTint,
          MAX_CHAT_GLASS_TINT,
          DEFAULT_CHAT_GLASS_TINT,
        ),
        imageGeneratorId: typeof parsed.imageGeneratorId === "string"
          ? parsed.imageGeneratorId
          : null,
        imageGenInstructions: clampInstructions(parsed.imageGenInstructions),
        customLights: clampLights(parsed.customLights),
      };
    }
    if (parsed.chatGlass === false) {
      return { ...defaults, chatGlassBlur: 0, chatGlassTint: 0 };
    }
    return defaults;
  } catch {
    return defaults;
  }
}

async function saveStageSettings(
  root: string,
  settings: StageGlobals,
): Promise<void> {
  const dir = join(root, ".psycheros");
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(
    join(dir, "stage-settings.json"),
    JSON.stringify(settings, null, 2) + "\n",
  );
}

export function getStageGlobals(): StageGlobals {
  if (!globals) throw new Error("stage store not initialized");
  return globals;
}

/** Initialize the store, warm the scene cache, load the conversation →
 * scene mappings (adapter null = no per-conversation staging). */
export async function initStageStore(
  root: string,
  initial: StageGlobals,
  adapter?: ConversationSceneAdapter | null,
): Promise<void> {
  dataRoot = root;
  globals = initial;
  sceneAdapter = adapter ?? null;
  // The lighting registry reads the custom library — keep it current on
  // load AND on every mutation (setStageDials).
  setCustomLights(initial.customLights);
  await scanScenes(root);
  conversationScenes.clear();
  if (sceneAdapter) {
    for (const row of sceneAdapter.list()) {
      conversationScenes.set(row.conversationId, {
        sceneKey: row.sceneKey,
        variation: row.variation,
        lightingOverride: row.lightingOverride,
      });
    }
  }
}

/** Re-read the mappings from the adapter — after rows came back from an
 * export, so a restored conversation shows its scene without a restart. */
export function reloadConversationScenes(): void {
  conversationScenes.clear();
  if (sceneAdapter) {
    for (const row of sceneAdapter.list()) {
      conversationScenes.set(row.conversationId, {
        sceneKey: row.sceneKey,
        variation: row.variation,
        lightingOverride: row.lightingOverride,
      });
    }
  }
}

function stagedScene(
  conversationId?: string,
): { scene: Scene | null; variationKey: string | null } {
  const scenes = getCachedScenes(dataRoot) ?? [];
  const staged = conversationId
    ? conversationScenes.get(conversationId)
    : undefined;
  if (staged) {
    // A mapping to a deleted scene is invisible here (the DELETE route
    // purges rows, but compose never trusts them). An empty sceneKey is
    // lighting-only staging — no scene by design, not a fallback.
    if (staged.sceneKey) {
      const scene = scenes.find((s) => s.key === staged.sceneKey);
      if (scene) {
        return { scene, variationKey: staged.variation };
      }
    }
  }
  return { scene: null, variationKey: null };
}

/** The composed stage for a conversation — the sync surface. A staged
 * conversation shows its mapped scene + variation (variation null = the
 * scene's default variation); unstaged shows no scene at all (the user's
 * theme background — there is no global default). Lighting resolves
 * explicit override > variation default > scene default > unlit. */
export function getStageState(conversationId?: string): StageState {
  const { scene, variationKey } = stagedScene(conversationId);
  const staged = conversationId
    ? conversationScenes.get(conversationId)
    : undefined;
  if (!scene) {
    return {
      scene: null,
      variation: null,
      lighting: resolveLighting(staged?.lightingOverride ?? null, null, null),
    };
  }
  const vKey = variationKey ?? scene.defaultVariation;
  const variation = vKey
    ? scene.variations.find((v) => v.key === vKey) ?? null
    : null;
  return {
    scene,
    variation,
    lighting: resolveLighting(
      staged?.lightingOverride ?? null,
      variation?.lighting ?? null,
      scene.lighting,
    ),
  };
}

function resolveLighting(
  override: string | null,
  variationDefault: string | null,
  sceneDefault: string | null,
): StageLighting | null {
  const id = override ?? variationDefault ?? sceneDefault;
  if (!id) return null;
  // Builtin presets AND the custom library — an unknown id (a deleted
  // custom) composes to unlit, never an error.
  const rig = resolveLightingRig(id);
  return rig ? { id, rig } : null;
}

function broadcast(conversationId: string | null): void {
  getBroadcaster().broadcastEvent(
    "scene_changed",
    { conversationId },
    null,
  );
}

/** Set the stage display settings (frosted-conversation dials, scene
 * image generator + its standing instructions), persist, sync clients.
 * OVERLAY — only the provided fields change. Serialized. */
export function setStageDials(
  patch: {
    scenesEnabled?: boolean;
    chatGlassBlur?: number;
    chatGlassTint?: number;
    imageGeneratorId?: string | null;
    imageGenInstructions?: string;
    /** Whole-list replace — the UI edits rows locally and saves the
     * library in one piece. */
    customLights?: unknown;
  },
): Promise<StageGlobals> {
  const run = mutationChain.then(async () => {
    const before = getStageGlobals();
    const result: StageGlobals = {
      scenesEnabled: patch.scenesEnabled === undefined
        ? before.scenesEnabled
        : patch.scenesEnabled,
      chatGlassBlur: patch.chatGlassBlur === undefined
        ? before.chatGlassBlur
        : clampDial(
          patch.chatGlassBlur,
          MAX_CHAT_GLASS_BLUR,
          before.chatGlassBlur,
        ),
      chatGlassTint: patch.chatGlassTint === undefined
        ? before.chatGlassTint
        : clampDial(
          patch.chatGlassTint,
          MAX_CHAT_GLASS_TINT,
          before.chatGlassTint,
        ),
      imageGeneratorId: patch.imageGeneratorId === undefined
        ? before.imageGeneratorId
        : patch.imageGeneratorId,
      imageGenInstructions: patch.imageGenInstructions === undefined
        ? before.imageGenInstructions
        : clampInstructions(patch.imageGenInstructions),
      customLights: patch.customLights === undefined
        ? before.customLights
        : clampLights(patch.customLights),
    };
    globals = result;
    setCustomLights(result.customLights);
    await saveStageSettings(dataRoot, result);
    broadcast(null);
    return result;
  });
  mutationChain = run.catch(() => {});
  return run;
}

/** Stage a scene (and optionally a variation) for one conversation — the
 * scene tool's set action. `key: null` clears the staging (back to the
 * user's theme background; an explicit light SURVIVES a clear — lighting-
 * only staging with no scene is a feature). STAGING a scene always clears
 * the explicit lighting override — a scene change brings the scene's own
 * light (variation default > scene default > unlit); the override is the
 * entity's live adjustment (lighting action / ride-along / create), not a
 * sticky cross-scene choice (owner's ruling, 2026-11-15 — it used to
 * survive, and beat every scene's default). Serialized. */
export function setConversationScene(
  conversationId: string,
  key: string | null,
  variation: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const run = mutationChain.then(async () => {
    const prev = conversationScenes.get(conversationId);
    const lightingOverride = prev?.lightingOverride ?? null;
    if (key === null) {
      if (lightingOverride) {
        // Lights stay on — clearing the scene is not clearing the lights.
        conversationScenes.set(conversationId, {
          sceneKey: "",
          variation: null,
          lightingOverride,
        });
        sceneAdapter?.set(
          conversationId,
          "",
          null,
          lightingOverride,
        );
      } else {
        conversationScenes.delete(conversationId);
        sceneAdapter?.clear(conversationId);
      }
      broadcast(conversationId);
      return { ok: true as const };
    }
    const scenes = await scanScenes(dataRoot);
    const scene = scenes.find((s) => s.key === key);
    if (!scene) return { ok: false as const, error: "unknown scene" };
    if (variation && !scene.variations.some((v) => v.key === variation)) {
      return {
        ok: false as const,
        error: "unknown variation",
      };
    }
    conversationScenes.set(conversationId, {
      sceneKey: key,
      variation,
      lightingOverride: null,
    });
    sceneAdapter?.set(conversationId, key, variation, null);
    broadcast(conversationId);
    return { ok: true as const };
  });
  mutationChain = run.catch(() => ({ ok: false as const }));
  return run;
}

/** Set the conversation's explicit lighting override — the scene tool's
 * lighting action. `presetId: null` clears it (lighting falls back to the
 * scene/variation defaults). Unknown ids are refused. Serialized. */
export function setConversationLighting(
  conversationId: string,
  presetId: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const run = mutationChain.then(async () => {
    // Builtin presets AND custom light ids are both wearable — unknown
    // ids are refused (the loose-name resolution lives in the tool).
    if (presetId !== null && !resolveLightingRig(presetId)) {
      return { ok: false as const, error: "unknown lighting" };
    }
    if (presetId === null) {
      const prev = conversationScenes.get(conversationId);
      if (!prev?.sceneKey) {
        // Nothing staged and no lights — the row dies entirely.
        conversationScenes.delete(conversationId);
        sceneAdapter?.clear(conversationId);
      } else {
        conversationScenes.set(conversationId, {
          sceneKey: prev.sceneKey,
          variation: prev.variation,
          lightingOverride: null,
        });
        sceneAdapter?.set(
          conversationId,
          prev.sceneKey,
          prev.variation,
          null,
        );
      }
      broadcast(conversationId);
      return { ok: true as const };
    }
    const prev = conversationScenes.get(conversationId);
    conversationScenes.set(conversationId, {
      sceneKey: prev?.sceneKey ?? "",
      variation: prev?.sceneKey ? prev.variation : null,
      lightingOverride: presetId,
    });
    sceneAdapter?.set(
      conversationId,
      prev?.sceneKey ?? "",
      prev?.sceneKey ? prev.variation : null,
      presetId,
    );
    broadcast(conversationId);
    return { ok: true as const };
  });
  mutationChain = run.catch(() => ({ ok: false as const }));
  return run;
}

/** Delete a scene: the directory dies with it, staged conversations clear
 * (mappings purged), and the scan re-warms before returning — compose
 * must never see a cold cache after a delete. */
export async function deleteSceneWithFallback(key: string): Promise<boolean> {
  const scenes = await scanScenes(dataRoot);
  if (!scenes.some((s) => s.key === key)) return false;
  await deleteSceneDir(dataRoot, key);
  await scanScenes(dataRoot);
  purgeConversationSceneMappings(key);
  return true;
}

/** Drop every mapping pointing at a scene being deleted — those
 * conversations return to the theme background at compose time. */
export function purgeConversationSceneMappings(sceneKey: string): void {
  for (const [conv, staged] of conversationScenes) {
    if (staged.sceneKey === sceneKey) conversationScenes.delete(conv);
  }
  sceneAdapter?.purgeScene(sceneKey);
}

/** The warmed scene list, synchronously — empty before init. The scene
 * index (tool description) and SA stanza compose from this. */
export function getScenes(): Scene[] {
  return getCachedScenes(dataRoot) ?? [];
}
