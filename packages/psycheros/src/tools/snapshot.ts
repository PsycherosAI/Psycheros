/**
 * Scene snapshots — generate_image's "photograph this moment" support.
 * Resolves the two references a snapshot rides on: the conversation's
 * staged scene (its currently displayed image) and the worn look's
 * reference image.
 *
 * The matrix (owner's ruling 2026-11-15 — a stranger or a strange room
 * in the output is jarring for companion users):
 *
 *   absent element  → truthfully omitted (no scene staged = no scene in
 *                     the picture; that's fine)
 *   present-but-unreferenceable element → a GAP
 *   one gap  → no generation; the entity is told how to substitute
 *              (anchor_ids / description)
 *   two gaps → hard error (setup is broken; the user must fix it)
 */

import { join } from "@std/path";
import { getStageGlobals, getStageState, sceneDir } from "../stage/mod.ts";
import {
  findLookAnchor,
  getAvatarSettings,
  getAvatarSettingsGlobals,
  getWornLookKey,
  lookDir,
} from "../avatar/mod.ts";
import { getMediaType, uint8ToBase64 } from "./generate-image.ts";

export interface SnapshotRef {
  data: string;
  mediaType: string;
  /** What this reference is, for notes ("the scene Rainy Market"). */
  label: string;
}

export interface SnapshotResolution {
  sceneRef: SnapshotRef | null;
  avatarRef: SnapshotRef | null;
  /** A scene is staged but shows no image (no base, staged variation
   * imageless). */
  sceneGap: boolean;
  /** No self-reference: avatars off, nothing worn, or the worn look has
   * no reference image. The entity is always the subject — this is a
   * gap even when the avatar system is disabled. */
  avatarGap: boolean;
}

async function fileRef(
  path: string,
  label: string,
): Promise<SnapshotRef | null> {
  try {
    const bytes = await Deno.readFile(path);
    return {
      data: uint8ToBase64(bytes),
      mediaType: getMediaType(path),
      label,
    };
  } catch {
    return null;
  }
}

function sceneFileFor(url: string): string | null {
  const m = url.split("?")[0].match(
    /^\/stage-assets\/scenes\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)$/,
  );
  return m ? m[2] : null;
}

function avatarFileFor(url: string): string | null {
  const m = url.split("?")[0].match(
    /^\/avatar-assets\/looks\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)$/,
  );
  return m ? m[2] : null;
}

export async function resolveSnapshot(
  dataRoot: string,
  conversationId?: string,
): Promise<SnapshotResolution> {
  // Scene side — the DISPLAYED image: the staged variation's own image,
  // else the scene's base. A staged scene with neither is a gap.
  let sceneRef: SnapshotRef | null = null;
  let sceneGap = false;
  try {
    if (getStageGlobals().scenesEnabled) {
      const { scene, variation } = getStageState(conversationId);
      if (scene) {
        const url = variation?.imageUrl ?? scene.imageUrl;
        const file = url ? sceneFileFor(url) : null;
        sceneRef = file
          ? await fileRef(
            join(sceneDir(dataRoot, scene.key), file),
            `the scene ${scene.name}`,
          )
          : null;
        sceneGap = sceneRef === null;
      }
    }
  } catch { /* store not up — no scene side */ }

  // Avatar side — an uploaded anchor.<ext> overrides everything; else
  // the look's own flat art (the sprite base / the stand-in image).
  // Model and plugin sources have no sendable art of their own.
  let avatarRef: SnapshotRef | null = null;
  let avatarGap = true;
  try {
    const globals = getAvatarSettingsGlobals();
    if (globals.enabled) {
      const lookKey = getWornLookKey(conversationId);
      const anchor = await findLookAnchor(dataRoot, lookKey);
      if (anchor) {
        avatarRef = await fileRef(
          join(lookDir(dataRoot, lookKey), anchor),
          `my look's reference image`,
        );
      } else {
        const settings = getAvatarSettings(conversationId);
        const url = settings.source === "sprites"
          ? settings.sprites.neutral
          : settings.source === "image"
          ? settings.imageUrl
          : null;
        const file = url ? avatarFileFor(url) : null;
        if (file) {
          avatarRef = await fileRef(
            join(lookDir(dataRoot, lookKey), file),
            `my worn look's art`,
          );
        }
      }
      avatarGap = avatarRef === null;
    }
  } catch { /* store not up — the avatar side gaps */ }

  return { sceneRef, avatarRef, sceneGap, avatarGap };
}

/** Whether the generate_image snapshot option is advertised this turn —
 * either system being on makes snapshots meaningful. */
export function snapshotAdvertised(): boolean {
  try {
    return getAvatarSettingsGlobals().enabled ||
      getStageGlobals().scenesEnabled;
  } catch {
    return false;
  }
}
