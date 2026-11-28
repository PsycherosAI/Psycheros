/**
 * Avatar settings store — globals + READ-TIME COMPOSITION.
 *
 * The persisted settings hold only the globals (mode, layout knobs,
 * emotes switch, defaultLook). Every visual field on the AvatarSettings
 * shape clients consume (source, model, sprites, mood sprites, zoom,
 * brightness) is composed here from the WORN look's discovered directory.
 *
 * The worn look resolves per conversation: a conversation the entity has
 * dressed (the avatar tool's change action) wears its mapped look;
 * everything else wears the default. Mappings persist through an
 * injected adapter (the DB's conversation_looks table in the server;
 * in-memory fakes in tests) and mirror into a Map for SYNC composition —
 * getAvatarSettings is the sync surface.
 *
 * Mutations are serialized (promise-chain mutex) and every mutation
 * broadcasts avatar_settings_changed (global send, conversationId in the
 * payload — tabs refetch their own conversation's truth, the mood
 * precedent).
 */

import { getBroadcaster } from "../server/broadcaster.ts";
import {
  type AvatarSettings,
  type AvatarSettingsGlobals,
  type EmoteProfile,
  type EmoteTrigger,
  saveAvatarSettings,
} from "./settings.ts";
import { deleteLook, getCachedLooks, scanLooks } from "./looks.ts";
import { getSustainedPose } from "./poses.ts";
import type { Look } from "./looks.ts";

/** Persistence for conversation → look mappings (DB-backed in the server). */
export interface ConversationLookAdapter {
  list(): Array<{ conversationId: string; lookKey: string }>;
  set(conversationId: string, lookKey: string): void;
  clear(conversationId: string): void;
  purgeLook(lookKey: string): void;
}

let globals: AvatarSettingsGlobals | null = null;
let dataRoot = "";
let mutationChain: Promise<unknown> = Promise.resolve();
let lookAdapter: ConversationLookAdapter | null = null;
/** conversationId → look key (sync mirror of the adapter's truth). */
const conversationLooks = new Map<string, string>();

/** Initialize the store, warm the look cache, and load the conversation
 * → look mappings (adapter null = no per-conversation dressing). */
export async function initAvatarSettingsStore(
  root: string,
  initial: AvatarSettingsGlobals,
  adapter?: ConversationLookAdapter | null,
): Promise<void> {
  dataRoot = root;
  globals = initial;
  lookAdapter = adapter ?? null;
  await scanLooks(root);
  conversationLooks.clear();
  if (lookAdapter) {
    for (const { conversationId, lookKey } of lookAdapter.list()) {
      conversationLooks.set(conversationId, lookKey);
    }
  }
}

/** Re-read the mappings from the adapter — after rows came back from an
 * export, so a restored conversation wears its look without a restart. */
export function reloadConversationLooks(): void {
  conversationLooks.clear();
  if (lookAdapter) {
    for (const { conversationId, lookKey } of lookAdapter.list()) {
      conversationLooks.set(conversationId, lookKey);
    }
  }
}

export function getAvatarSettingsGlobals(): AvatarSettingsGlobals {
  if (!globals) throw new Error("avatar settings store not initialized");
  return globals;
}

function wornLook(conversationId?: string): Look | undefined {
  const looks = getCachedLooks(dataRoot);
  if (!looks) return undefined;
  if (conversationId) {
    const mapped = conversationLooks.get(conversationId);
    if (mapped) {
      const found = looks.find((l) => l.key === mapped);
      // A mapping to a deleted look falls back to the default (the
      // DELETE route purges rows, but compose never trusts them).
      if (found) return found;
    }
  }
  return looks.find((l) => l.key === globals?.defaultLook);
}

/** The key of the look a conversation wears right now — its mapping when
 * the look exists, else the default. */
export function getWornLookKey(conversationId?: string): string {
  return wornLook(conversationId)?.key ?? globals?.defaultLook ?? "default";
}

/** The composed settings: globals + the worn look's discovered visual
 * fields, in the exact shape clients read. A conversation wears its
 * mapped look; absent mapping (or an unknown key) wears the default. A
 * missing/empty default composes an empty image-source look. */
export function getAvatarSettings(conversationId?: string): AvatarSettings {
  const g = getAvatarSettingsGlobals();
  const look = wornLook(conversationId);
  return {
    ...g,
    source: look?.source ?? "image",
    imageUrl: look?.imageUrl ?? null,
    sprites: look?.sprites ?? { neutral: null },
    vrmModelUrl: look?.modelUrl ?? null,
    vrmZoom: look?.vrmZoom ?? 1,
    spriteZoom: look?.spriteZoom ?? 1,
    vrmBrightness: look?.vrmBrightness ?? 1,
    moodSprites: look?.moodSprites ?? {},
    specialEmotes: look?.specialEmotes ?? {},
    emote: {
      trigger: (look?.emoteTrigger ?? g.emoteTrigger) as EmoteTrigger,
      windowLoops: look?.emoteWindowLoops ?? g.emoteWindowLoops,
      windowSeconds: look?.emoteWindowSeconds ?? g.emoteWindowSeconds,
      residual: g.emoteResidual,
    },
    pose: conversationId
      ? (() => {
        const p = getSustainedPose(conversationId);
        return p ? { file: p.file, url: p.url ?? null, sustained: true } : null;
      })()
      : null,
    lookKey: look?.key ?? null,
  };
}

/** The effective emote profile for a conversation's WORN look — the
 * look's manifest overrides where set, else the globals. Deliberate
 * beats never consult this (the trigger gates the classifier only). */
export function getEmoteProfile(conversationId?: string): EmoteProfile {
  const g = getAvatarSettingsGlobals();
  const look = wornLook(conversationId);
  const t = (look?.emoteTrigger ?? g.emoteTrigger) as EmoteTrigger;
  return {
    trigger: t,
    windowLoops: look?.emoteWindowLoops ?? g.emoteWindowLoops,
    windowSeconds: look?.emoteWindowSeconds ?? g.emoteWindowSeconds,
    residual: g.emoteResidual,
  };
}

/** The look key a conversation wears right now (null = the default). */
export function getConversationLookKey(
  conversationId: string,
): string | null {
  return conversationLooks.get(conversationId) ?? null;
}

/** Apply a globals mutation, persist, sync clients. Serialized. */
export function mutateAvatarSettings(
  fn: (s: AvatarSettingsGlobals) => AvatarSettingsGlobals | void,
): Promise<AvatarSettingsGlobals> {
  const run = mutationChain.then(async () => {
    const before = getAvatarSettingsGlobals();
    const result = fn(before) ?? before;
    globals = result;
    await saveAvatarSettings(dataRoot, result);
    getBroadcaster().broadcastEvent(
      "avatar_settings_changed",
      { conversationId: null },
      null,
    );
    return result;
  });
  mutationChain = run.catch(() => {});
  return run;
}

/** Set which look a conversation wears — the entity dressing for the
 * scene. `key: null` undresses (back to the default). Validates the look
 * against a fresh scan; returns null for unknown keys. Serialized. */
export function setConversationLook(
  conversationId: string,
  key: string | null,
): Promise<boolean> {
  const run = mutationChain.then(async () => {
    if (key === null) {
      conversationLooks.delete(conversationId);
      lookAdapter?.clear(conversationId);
    } else {
      const looks = await scanLooks(dataRoot);
      if (!looks.some((l) => l.key === key)) return false;
      conversationLooks.set(conversationId, key);
      lookAdapter?.set(conversationId, key);
    }
    getBroadcaster().broadcastEvent(
      "avatar_settings_changed",
      { conversationId },
      null,
    );
    return true;
  });
  mutationChain = run.catch(() => {});
  return run;
}

/** Change the DEFAULT look — worn everywhere unstaged. Validates against
 * a fresh disk scan; persists + broadcasts. Returns null for unknown keys. */
export async function setDefaultLook(
  key: string,
): Promise<AvatarSettingsGlobals | null> {
  const looks = await scanLooks(dataRoot);
  if (!looks.some((l) => l.key === key)) return null;
  return await mutateAvatarSettings((current) => ({
    ...current,
    defaultLook: key,
  }));
}

/** Delete a look: the directory dies with it, conversations wearing it
 * fall back (mappings purged), and deleting the DEFAULT promotes the
 * first survivor — deleting the last look empties the wardrobe (a
 * supported state; compose falls back to an empty image look). */
export async function deleteLookWithPromotion(
  dataRoot: string,
  key: string,
): Promise<boolean> {
  const looks = await scanLooks(dataRoot);
  if (!looks.some((l) => l.key === key)) return false;
  await deleteLook(dataRoot, key);
  purgeConversationLookMappings(key);
  const remaining = (await scanLooks(dataRoot)).filter((l) => l.key !== key);
  if (key === globals?.defaultLook && remaining.length) {
    await setDefaultLook(remaining[0].key);
  }
  return true;
}

/** Drop every mapping pointing at a look being deleted — those
 * conversations fall back to the default at compose time. */
export function purgeConversationLookMappings(lookKey: string): void {
  for (const [conv, key] of conversationLooks) {
    if (key === lookKey) conversationLooks.delete(conv);
  }
  lookAdapter?.purgeLook(lookKey);
}

/** The warmed look list, synchronously — empty before init. The wardrobe
 * index (tool description) composes from this. */
export function getLooks(): Look[] {
  return getCachedLooks(dataRoot) ?? [];
}
