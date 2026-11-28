/**
 * Avatar Display Settings Persistence (globals + active look).
 *
 * Settings hold ONLY the globals and which look is worn — every visual
 * field (source, model, sprites) is composed at read time from the
 * active look's directory (see looks.ts + settings-store.ts). The old
 * write-through mirror is gone: settings no longer store URLs, so no
 * stamp of any kind can cross-stamp a look.
 *
 * Stored in `.psycheros/avatar-settings.json`.
 */

import { join } from "@std/path";
import type { AvatarSource, AvatarSprites } from "./settings-types.ts";

export type AvatarMode = "off" | "on";
export type AvatarSide = "left" | "right";
/** When classifier beats fire. Deliberate beats (the avatar tool) are
 * NEVER gated by the trigger — that gates the classifier only. */
export type EmoteTrigger = "speech" | "messages" | "never";

export interface AvatarSettings {
  /** Master switch for the whole avatar system: gates the avatar tool,
   * the SA stanza, and the pane. Distinct from `mode` (display). */
  enabled: boolean;
  /** "off" hides the surface; "on" shows it — the client computes the
   * geometry (stacked vs side-by-side column) from vnLock + viewport */
  mode: AvatarMode;
  /** Visual novel lock: stack the conversation below the avatar at EVERY
   * size (unlocked = side-by-side column on widescreen, stacked below
   * the breakpoint) */
  vnLock: boolean;
  /** Voice-call presentation: "avatar" collapses to the stacked look
   * (entity centered, docked bar — the mobile presentation, on desktop
   * too); "chat" keeps the conversation column beside the entity. */
  voiceFocus: "avatar" | "chat";
  /** Which side the avatar pane occupies in the side-by-side geometry (desktop only) */
  side: AvatarSide;
  /** Stacked-view message text scale (1 = default size) */
  vnTextScale: number;
  /** Stacked-view message spacing multiplier (1 = default gap) */
  vnMessageSpacing: number;
  /** Side-by-side conversation column width in percent of the chat area */
  sideColumnWidth: number;
  /** The effective emote profile for this view (look override ?? global) */
  emote: EmoteProfile;
  /** Which looks/<key> directory is worn everywhere unstaged (conversations
   * without their own look mapping compose from this) */
  defaultLook: string;
  // ---- Composed at read time (NOT persisted; the worn look's truth):
  /** What renders inside the avatar pane */
  source: AvatarSource;
  /** Path under /avatar-assets/ for the current stand-in image, or null */
  imageUrl: string | null;
  /** Sprite-set image URLs per state (missing entries fall back to neutral client-side) */
  sprites: AvatarSprites;
  /** Path under /avatar-assets/ for the VRM model, or null */
  vrmModelUrl: string | null;
  /** VRM camera zoom multiplier (per-look manifest; 1 = default) */
  vrmZoom: number;
  /** VRM light-intensity multiplier (per-look manifest; 1 = default) */
  vrmBrightness: number;
  /** Sprite image scale (per-look manifest; 1 = full figure) */
  spriteZoom: number;
  /** Mood sprite VARIANTS per catalogue term (random take per beat) */
  moodSprites: Record<string, string[]>;
  /** The worn look's special emotes — freely named deliberate actions
   * (sprite artwork), term → take URLs. Deliberate-only, per-look. */
  specialEmotes: Record<string, string[]>;
  /** The conversation's sustained pose (late-join seed), or null. `url` is
   * the motion clip's address, for a renderer that fetches it itself. */
  pose: { file: string; url: string | null; sustained: boolean } | null;
  /** The worn look's directory name — WHICH look of `source` is on. A
   * custom source with several looks finds its files by this key; null
   * when the wardrobe is empty. */
  lookKey: string | null;
}

/** A resolved emote profile (trigger + the two window units). */
export interface EmoteProfile {
  trigger: EmoteTrigger;
  /** VRM beats with a matched clip: the beat lives N clip-loops. */
  windowLoops: number;
  /** Sprites + clipless beats: the beat lives N watched seconds. */
  windowSeconds: number;
  /** VRM looks: the fraction of a beat's expression that lingers on the
   * face after its window ends (global-only — no per-look override). */
  residual: number;
}

/** The persisted (globals-only) shape on disk. */
export interface AvatarSettingsGlobals {
  /** Master switch: the avatar system exists (tool + SA stanza + pane).
   * Display is `mode`. Disabling erases nothing — looks, mappings, and
   * settings all persist. */
  enabled: boolean;
  mode: AvatarMode;
  vnLock: boolean;
  /** Voice-call presentation: "avatar" collapses to the stacked look
   * (entity centered, docked bar — the mobile presentation, on desktop
   * too); "chat" keeps the conversation column beside the entity. */
  voiceFocus: "avatar" | "chat";
  side: AvatarSide;
  vnTextScale: number;
  vnMessageSpacing: number;
  sideColumnWidth: number;
  /** The GLOBAL emote profile; looks may override per-manifest. */
  emoteTrigger: EmoteTrigger;
  emoteWindowLoops: number;
  emoteWindowSeconds: number;
  /** Fraction of a VRM beat's expression that lingers on the face after
   * the beat's window ends (0 = rest; VRM looks only, face only). */
  emoteResidual: number;
  /** Worn everywhere unstaged; conversations may override via their look mapping */
  defaultLook: string;
}

export function getDefaultAvatarSettings(): AvatarSettingsGlobals {
  return {
    enabled: false,
    mode: "off",
    vnLock: false,
    voiceFocus: "avatar",
    side: "left",
    vnTextScale: 1,
    vnMessageSpacing: 1,
    sideColumnWidth: 60,
    emoteTrigger: "speech",
    emoteWindowLoops: 1,
    emoteWindowSeconds: 5,
    emoteResidual: 0.4,
    defaultLook: "default",
  };
}

const MODES: readonly AvatarMode[] = ["off", "on"];
const SIDES: readonly AvatarSide[] = ["left", "right"];
const TRIGGERS: readonly EmoteTrigger[] = ["speech", "messages", "never"];

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== "number" || !isFinite(value)) return fallback;
  return Math.min(Math.max(value, min), max);
}

/**
 * Globals-only normalization. Visual fields are IGNORED here — they are
 * composed from the active look at read time and never persisted.
 * Invalid enums/clamps fall back to `fallback` (the POST overlay rule).
 *
 * The pre-merge mode values fold in here: "vn" and "side" both become
 * "on", carrying their geometry intent into vnLock ("vn" was stacked at
 * every size = locked; "side" was responsive = unlocked) — an install's
 * layout never changes meaning across the merge.
 */
export function normalizeAvatarSettings(
  partial:
    | (Partial<AvatarSettingsGlobals> & { activeLook?: string })
    | null
    | undefined,
  fallback: AvatarSettingsGlobals = getDefaultAvatarSettings(),
): AvatarSettingsGlobals {
  if (!partial) return fallback;
  // The pre-merge values arrive as strings from disk/old clients —
  // read mode through a string view so the legacy comparison type-checks.
  const rawMode = (partial as { mode?: string }).mode;
  const legacyMode = rawMode === "vn" || rawMode === "side" ? rawMode : null;
  const mode: AvatarMode | undefined = legacyMode ? "on" : partial.mode;
  return {
    // enabled: absent in a loaded (pre-switch) file means the system was
    // set up — loadAvatarSettings injects true via the legacy view; a
    // fresh install's defaults carry false.
    enabled: typeof partial.enabled === "boolean"
      ? partial.enabled
      : fallback.enabled,
    mode: MODES.includes(mode as AvatarMode)
      ? (mode as AvatarMode)
      : fallback.mode,
    vnLock: typeof partial.vnLock === "boolean"
      ? partial.vnLock
      : legacyMode !== null
      ? legacyMode === "vn"
      : fallback.vnLock,
    side: SIDES.includes(partial.side as AvatarSide)
      ? (partial.side as AvatarSide)
      : fallback.side,
    voiceFocus: partial.voiceFocus === "chat" || partial.voiceFocus === "avatar"
      ? partial.voiceFocus
      : fallback.voiceFocus,
    vnTextScale: clampNumber(
      partial.vnTextScale,
      0.75,
      1.3,
      fallback.vnTextScale,
    ),
    vnMessageSpacing: clampNumber(
      partial.vnMessageSpacing,
      0.5,
      2,
      fallback.vnMessageSpacing,
    ),
    sideColumnWidth: clampNumber(
      partial.sideColumnWidth,
      40,
      80,
      fallback.sideColumnWidth,
    ),
    emoteTrigger: (() => {
      if (TRIGGERS.includes(partial.emoteTrigger as EmoteTrigger)) {
        return partial.emoteTrigger as EmoteTrigger;
      }
      // The pre-lifecycle boolean maps: on = the old fire-on-every-reply
      // behavior; off = never. Absent in a loaded (pre-switch) file is
      // handled by loadAvatarSettings' legacy shim.
      if (partial.emoteTrigger === undefined) {
        const legacy = (partial as { emotesEnabled?: boolean }).emotesEnabled;
        if (typeof legacy === "boolean") {
          return legacy ? "messages" : "never";
        }
      }
      return fallback.emoteTrigger;
    })(),
    emoteWindowLoops: clampNumber(
      (partial as { emoteWindowLoops?: number }).emoteWindowLoops,
      1,
      10,
      fallback.emoteWindowLoops,
    ),
    emoteWindowSeconds: clampNumber(
      (partial as { emoteWindowSeconds?: number }).emoteWindowSeconds,
      1,
      60,
      fallback.emoteWindowSeconds,
    ),
    emoteResidual: clampNumber(
      (partial as { emoteResidual?: number }).emoteResidual,
      0,
      1,
      fallback.emoteResidual,
    ),
    // defaultLook accepts the pre-rename activeLook value (and, at load
    // time, the pre-looks activeSet) — the worn-by-default look's identity
    // survives every rename.
    defaultLook: defaultLookOf(partial, fallback),
  };
}

function defaultLookOf(
  partial: Partial<AvatarSettingsGlobals> & { activeLook?: string },
  fallback: AvatarSettingsGlobals,
): string {
  if (typeof partial.defaultLook === "string" && partial.defaultLook) {
    return partial.defaultLook;
  }
  if (typeof partial.activeLook === "string" && partial.activeLook) {
    return partial.activeLook;
  }
  return fallback.defaultLook;
}

// =============================================================================
// Migration: the pre-looks layout (flat default files + sets/<key>/)
// converts to looks/<key>/ directories on first load. Settings URLs and
// the sets map are dropped — discovery replaces them.
// =============================================================================

interface LegacySetConfig {
  name?: string;
  source?: string;
  vrmZoom?: number;
}

const LEGACY_ASSET_RE =
  /^(model\.vrm|model-[^/]*\.vrm|stand-in\.(jpg|png|webp)|sprite-.+\.(jpg|png|webp))$/i;

async function moveAll(srcDir: string, destDir: string): Promise<void> {
  try {
    for await (const entry of Deno.readDir(srcDir)) {
      if (!entry.isFile) continue;
      // Per-file: one unreadable file (foreign owner, locked) must not
      // silently strand every file after it — the blanket catch used to
      // swallow exactly that.
      try {
        await Deno.rename(
          join(srcDir, entry.name),
          join(destDir, entry.name),
        );
      } catch (err) {
        console.warn(
          `[Avatar] migration could not move ${srcDir}/${entry.name}:`,
          err,
        );
      }
    }
  } catch { /* absent source dir */ }
}

async function dirExists(path: string): Promise<boolean> {
  try {
    const stat = await Deno.stat(path);
    return stat.isDirectory;
  } catch {
    return false;
  }
}

/**
 * Convert the legacy layout to looks/, in place. Runs when looks/ is
 * absent but legacy assets exist. The shared animations/ pool is left
 * where it is; a legacy sets/<key>/animations SYMLINK is dropped
 * (absent own dir = shared pool — identical behavior).
 */
export async function migrateLegacyLooks(
  dataRoot: string,
  legacy: {
    sets?: Record<string, LegacySetConfig>;
    activeSet?: string;
    vrmZoom?: number;
  },
): Promise<void> {
  const avatarRoot = join(dataRoot, ".psycheros", "avatar");
  const looksRoot = join(avatarRoot, "looks");
  if (await dirExists(looksRoot)) return;

  const moves: Array<{ key: string; src: string }> = [];

  // Legacy sets/<key>/ → looks/<key>/
  const legacySetsRoot = join(avatarRoot, "sets");
  try {
    for await (const entry of Deno.readDir(legacySetsRoot)) {
      if (entry.isDirectory && /^[a-z0-9-]+$/.test(entry.name)) {
        moves.push({ key: entry.name, src: join(legacySetsRoot, entry.name) });
      }
    }
  } catch { /* no sets/ */ }

  // Flat assets = the "default" look — only if there are flat assets.
  let flatHasAssets = false;
  try {
    for await (const entry of Deno.readDir(avatarRoot)) {
      if (entry.isFile && LEGACY_ASSET_RE.test(entry.name)) {
        flatHasAssets = true;
        break;
      }
    }
  } catch { /* no avatar root */ }
  // A legacy sets/default may ALSO exist (commonly holding nothing but
  // the old per-set animations symlink wart). Both are the default look:
  // the set dir's files land first, then the FLAT assets — flat was the
  // default's canonical upload location, so it wins name collisions.
  // Skipping the flat move when a sets/default exists stranded real
  // models on at least one deployed install (found 2026-11-11).
  const setsDefault = moves.find((m) => m.key === "default") ?? null;
  const otherMoves = moves.filter((m) => m.key !== "default");
  const hadDefault = flatHasAssets || (legacy.sets?.default !== undefined) ||
    legacy.activeSet === "default" ||
    moves.length === 0;
  const defaultMoves: Array<{ key: string; src: string }> = [];
  if (setsDefault) defaultMoves.push(setsDefault);
  if (flatHasAssets || !setsDefault) {
    defaultMoves.push({ key: "default", src: avatarRoot });
  }
  const ordered = hadDefault ? [...defaultMoves, ...otherMoves] : otherMoves;

  await Deno.mkdir(looksRoot, { recursive: true });
  for (const { key, src } of ordered) {
    const dest = join(looksRoot, key);
    await Deno.mkdir(dest, { recursive: true });
    if (src === avatarRoot) {
      // Move only the flat ASSET files, not the dirs. Per-file: one
      // unreadable file must not strand the rest behind a swallowed
      // error.
      try {
        for await (const entry of Deno.readDir(avatarRoot)) {
          if (entry.isFile && LEGACY_ASSET_RE.test(entry.name)) {
            try {
              await Deno.rename(
                join(avatarRoot, entry.name),
                join(dest, entry.name),
              );
            } catch (err) {
              console.warn(
                `[Avatar] migration could not move ${entry.name}:`,
                err,
              );
            }
          }
        }
      } catch { /* root vanished */ }
    } else {
      await moveAll(src, dest);
    }
    const legacyCfg = legacy.sets?.[key];
    await writeManifestFor(dest, {
      name: legacyCfg?.name?.trim() || key,
      source: legacyCfg?.source === "sprites" || legacyCfg?.source === "vrm" ||
          legacyCfg?.source === "image"
        ? legacyCfg.source
        : guessSource(dest),
      // The legacy globals carried ONE zoom for whatever model was worn —
      // it seeds every migrated manifest (per-look zooms diverge from
      // there). An operator's tuning must not reset to 1 on migration.
      vrmZoom: typeof legacy.vrmZoom === "number" && isFinite(legacy.vrmZoom)
        ? Math.min(Math.max(legacy.vrmZoom, 0.5), 3)
        : undefined,
    });
  }

  // Remove the now-empty legacy dirs (files all moved).
  try {
    await Deno.remove(legacySetsRoot, { recursive: true });
  } catch (err) {
    // Absent, not empty (per-look animations stayed), or a foreign-owned
    // entry refuses — the looks work either way; say why it stayed.
    console.warn(`[Avatar] migration left ${legacySetsRoot} in place:`, err);
  }
}

function guessSource(lookDir: string): string {
  // Legacy sets carried their source; a flat default is guessed from
  // its files at migration time only.
  try {
    for (const entry of Deno.readDirSync(lookDir)) {
      if (entry.isFile) {
        if (entry.name.toLowerCase().endsWith(".vrm")) return "vrm";
        if (entry.name.startsWith("sprite-")) return "sprites";
        if (entry.name.startsWith("stand-in.")) return "image";
      }
    }
  } catch { /* empty */ }
  return "image";
}

async function writeManifestFor(dir: string, manifest: {
  name: string;
  source: string;
  vrmZoom?: number;
}): Promise<void> {
  await Deno.writeTextFile(
    join(dir, "look.json"),
    JSON.stringify(
      manifest.vrmZoom === undefined
        ? { name: manifest.name, source: manifest.source }
        : {
          name: manifest.name,
          source: manifest.source,
          vrmZoom: manifest.vrmZoom,
        },
      null,
      2,
    ) + "\n",
  );
}

// Written via looks.ts's manifest shape after import to avoid duplication
// (migrate runs before the store initializes; direct write is fine here).

export async function loadAvatarSettings(
  dataRoot: string,
): Promise<AvatarSettingsGlobals> {
  const file = join(dataRoot, ".psycheros", "avatar-settings.json");
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(await Deno.readTextFile(file));
  } catch {
    parsed = null;
  }
  const legacy = parsed as {
    sets?: Record<string, LegacySetConfig>;
    activeSet?: string;
    activeLook?: string;
    vrmZoom?: number;
    vrmModelUrl?: string;
    imageUrl?: string;
    sprites?: unknown;
    moodSprites?: unknown;
    source?: string;
    mode?: string;
    enabled?: boolean;
    emotesEnabled?: boolean;
  } | null;
  await migrateLegacyLooks(dataRoot, legacy ?? {});
  // The worn-look field chains activeSet → activeLook → defaultLook, so a
  // JSON from any era converges (legacy globals like vrmZoom are ignored
  // here — migration seeded them into the manifests).
  const partial = parsed as
    | Partial<AvatarSettingsGlobals>
      & { activeLook?: string }
    | null;
  if (
    partial && !partial.defaultLook && !partial.activeLook &&
    legacy?.activeSet
  ) {
    partial.defaultLook = legacy.activeSet;
  }
  // A settings file predating the enabled switch was a configured system:
  // load it enabled. Fresh installs (no file) keep the false default.
  let enabledInjected = false;
  if (partial && partial.enabled === undefined) {
    partial.enabled = true;
    enabledInjected = true;
  }
  const normalized = normalizeAvatarSettings(partial);
  // A file that still carries legacy visual fields (or pre-rename field
  // names) shrinks on load — disk converges to the persisted shape
  // without waiting for a mutation.
  if (
    legacy && (enabledInjected || legacy.emotesEnabled !== undefined ||
      legacy.sets !== undefined ||
      legacy.activeSet !== undefined ||
      legacy.activeLook !== undefined ||
      legacy.vrmModelUrl !== undefined || legacy.imageUrl !== undefined ||
      legacy.sprites !== undefined || legacy.moodSprites !== undefined ||
      legacy.source !== undefined || legacy.mode === "vn" ||
      legacy.mode === "side")
  ) {
    await saveAvatarSettings(dataRoot, normalized);
  }
  return normalized;
}

export async function saveAvatarSettings(
  dataRoot: string,
  settings: AvatarSettingsGlobals,
): Promise<void> {
  const settingsDir = join(dataRoot, ".psycheros");
  await Deno.mkdir(settingsDir, { recursive: true });
  await Deno.writeTextFile(
    join(settingsDir, "avatar-settings.json"),
    JSON.stringify(settings, null, 2) + "\n",
  );
}
