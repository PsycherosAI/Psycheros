/**
 * Image Library Settings
 *
 * Where full-size images live (`.psycheros/image-thumbs/` always holds the
 * light-side thumbnails; this setting places the HEAVY half — generated
 * fulls + upload originals). Default: `<dataRoot>/image-library/`.
 * design: docs/design/image-library.md
 */

import { join } from "@std/path";

export interface ImageLibrarySettings {
  /**
   * Absolute path (or a path relative to dataRoot) of the full-image
   * library. Null/empty = the default `<dataRoot>/image-library`.
   * The ONLY machine-local datum — nothing in entity records stores
   * filesystem paths.
   */
  libraryPath: string | null;
  /**
   * Purge upload fulls older than N days (scheduler, daily). 0 = off.
   * Generated images never age out.
   */
  uploadPurgeDays: number;
  /** Boot migration to the decoupled layout completed. */
  migrated: boolean;
}

export function getDefaultImageLibrarySettings(): ImageLibrarySettings {
  return { libraryPath: null, uploadPurgeDays: 0, migrated: false };
}

export async function loadImageLibrarySettings(
  dataRoot: string,
): Promise<ImageLibrarySettings> {
  try {
    const text = await Deno.readTextFile(
      join(dataRoot, ".psycheros", "image-library-settings.json"),
    );
    const saved = JSON.parse(text) as Partial<ImageLibrarySettings>;
    return {
      libraryPath:
        typeof saved.libraryPath === "string" && saved.libraryPath.trim()
          ? saved.libraryPath.trim()
          : null,
      uploadPurgeDays:
        typeof saved.uploadPurgeDays === "number" && saved.uploadPurgeDays >= 0
          ? Math.floor(saved.uploadPurgeDays)
          : 0,
      migrated: saved.migrated === true,
    };
  } catch {
    return getDefaultImageLibrarySettings();
  }
}

export async function saveImageLibrarySettings(
  dataRoot: string,
  settings: ImageLibrarySettings,
): Promise<void> {
  const dir = join(dataRoot, ".psycheros");
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(
    join(dir, "image-library-settings.json"),
    JSON.stringify(settings, null, 2) + "\n",
  );
}
