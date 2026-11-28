/**
 * Image Library — decoupled full-size image storage.
 *
 * Heavy/light split (docs/design/image-library.md): fulls live under a
 * configurable library root (default `<dataRoot>/image-library/`, moved
 * under `.psycheros/` where a container would discard that location — see
 * persistence.ts) with generated/ + uploads/; 400px WebP thumbs always live
 * on the light side at `.psycheros/image-thumbs/{generated,uploads}/` so
 * they travel with entity exports and survive any library loss. Pairing is
 * filename identity — generated fulls carry a `_full` suffix, thumbs derive
 * by extension-swap; uploads keep their original names with appended-form
 * thumbs. No absolute paths anywhere except the single settings field.
 */

import { join } from "@std/path";
import type { ImageLibrarySettings } from "./settings.ts";
import { type LibraryLocation, resolveLibraryLocation } from "./persistence.ts";

export {
  decideLibraryLocation,
  isKeptLocation,
  type LibraryLocation,
  type LibraryLocationReason,
  type MountInfo,
  type MountTable,
  parseMountInfo,
  readMountTable,
  setMountTableForTests,
} from "./persistence.ts";
export {
  getDefaultImageLibrarySettings,
  type ImageLibrarySettings,
  loadImageLibrarySettings,
  saveImageLibrarySettings,
} from "./settings.ts";

// =============================================================================
// Paths
// =============================================================================

/**
 * Where the library lives and why — configured path (absolute, or relative
 * to dataRoot), the default `<dataRoot>/image-library`, or — where the
 * container would discard that location while keeping `.psycheros` —
 * `<dataRoot>/.psycheros/image-library` (persistence.ts).
 */
export function libraryLocation(
  dataRoot: string,
  settings: ImageLibrarySettings,
): LibraryLocation {
  return resolveLibraryLocation(dataRoot, settings.libraryPath);
}

export function libraryRoot(
  dataRoot: string,
  settings: ImageLibrarySettings,
): string {
  return libraryLocation(dataRoot, settings).root;
}

export function generatedFullsDir(
  dataRoot: string,
  settings: ImageLibrarySettings,
): string {
  return join(libraryRoot(dataRoot, settings), "generated");
}

export function uploadsFullsDir(
  dataRoot: string,
  settings: ImageLibrarySettings,
): string {
  return join(libraryRoot(dataRoot, settings), "uploads");
}

/** Light-side thumb directories (always under dataRoot). */
export function thumbsDir(dataRoot: string, kind: "generated" | "uploads") {
  return join(dataRoot, ".psycheros", "image-thumbs", kind);
}

export async function ensureImageDirs(
  dataRoot: string,
  settings: ImageLibrarySettings,
): Promise<void> {
  for (
    const dir of [
      generatedFullsDir(dataRoot, settings),
      uploadsFullsDir(dataRoot, settings),
      thumbsDir(dataRoot, "generated"),
      thumbsDir(dataRoot, "uploads"),
    ]
  ) {
    await Deno.mkdir(dir, { recursive: true });
  }
}

// =============================================================================
// Resolution — URL path → absolute full/thumb path
// =============================================================================

async function exists(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

/** Generated thumb name: extension-swapped (`abc_full.png` → `abc_full.webp`;
 * legacy `abc.png` → `abc_full.webp`). Upload thumb name: appended
 * (`leaf.jpg` → `leaf.jpg.webp`). */
export function generatedThumbName(fullFilename: string): string {
  const base = fullFilename.replace(/\.[^.]+$/, "");
  return (base.endsWith("_full") ? base : base + "_full") + ".webp";
}

export function uploadThumbName(fullFilename: string): string {
  return fullFilename + ".webp";
}

/**
 * Resolve an entity image URL (`/generated-images/<file>` or
 * `/chat-attachments/<file>`) to the absolute FULL path, trying the `_full`
 * naming plus the legacy plain form. Null when the full is absent
 * (purged/moved/never there) — callers fall back to the thumbnail.
 */
export async function resolveImageFull(
  urlPath: string,
  dataRoot: string,
  settings: ImageLibrarySettings,
): Promise<string | null> {
  const m = urlPath.match(
    /^\/?(generated-images|chat-attachments)\/([^/]+)$/,
  );
  if (!m) return null;
  const name = m[2];
  if (m[1] === "chat-attachments") {
    const p = join(uploadsFullsDir(dataRoot, settings), name);
    return await exists(p) ? p : null;
  }
  const dir = generatedFullsDir(dataRoot, settings);
  // Exact (new `_full` URLs), then the legacy plain form upgraded.
  const exact = join(dir, name);
  if (await exists(exact)) return exact;
  const upgraded = join(
    dir,
    name.replace(/\.[^.]+$/, "") + "_full" +
      (name.match(/\.[^.]+$/)?.[0] ?? ".png"),
  );
  return await exists(upgraded) ? upgraded : null;
}

/**
 * Candidate thumb paths for an entity image URL — the canonical name plus
 * the legacy append-form (old client URLs, pre-migration names). The first
 * that exists wins; serving may also lazily backfill from a resolvable full.
 */
export function thumbCandidates(
  urlPath: string,
  dataRoot: string,
): string[] | null {
  const m = urlPath.match(
    /^\/?(generated-images|chat-attachments)\/([^/]+)$/,
  );
  if (!m) return null;
  const name = m[2];
  if (m[1] === "chat-attachments") {
    return [join(thumbsDir(dataRoot, "uploads"), uploadThumbName(name))];
  }
  const dir = thumbsDir(dataRoot, "generated");
  const base = name.replace(/\.[^.]+$/, "");
  return [
    join(dir, generatedThumbName(name)), // new canonical
    join(dir, base + "_full.webp"), // legacy plain URL → _full thumb
    join(dir, name + ".webp"), // legacy append-form
  ];
}

/**
 * Resolve an entity-relative image path (the form transcripts and tool
 * params carry: "/generated-images/x.png", "/chat-attachments/y.jpg",
 * "/anchors/z.png", anything .psycheros-relative) to an absolute file.
 * The two library prefixes route through the decoupled layout; everything
 * else stays `.psycheros/`-relative exactly as before. Null when absent —
 * callers surface their own not-found handling.
 */
export async function resolveEntityImagePath(
  relPath: string,
  dataRoot: string,
  settings: ImageLibrarySettings,
): Promise<string | null> {
  const lib = await resolveImageFull(relPath, dataRoot, settings);
  if (lib) return lib;
  // Library prefixes with no resolvable full are ABSENT — never fall
  // through to .psycheros (post-migration that path is always stale).
  if (/^\/?(generated-images|chat-attachments)\//.test(relPath)) return null;
  const normalized = relPath.replace(/^\/+/, "");
  const p = join(dataRoot, ".psycheros", normalized);
  return await exists(p) ? p : null;
}

// =============================================================================
// Migration — legacy .psycheros layout → decoupled library
// =============================================================================

export interface MigrationResult {
  movedFulls: number;
  movedThumbs: number;
  failed: number;
}

async function moveFile(from: string, to: string): Promise<boolean> {
  try {
    try {
      // Cross-device stores can't rename — fall back to copy+delete.
      await Deno.rename(from, to);
    } catch {
      await Deno.copyFile(from, to);
      await Deno.remove(from);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * One-time boot migration: legacy `.psycheros/generated-images/` and
 * `.psycheros/chat-attachments/` trees move into the decoupled library;
 * thumbs move to the light side (generated thumbs gain the `_full` name).
 * Per-file skip-if-done makes partial failures retry on the next boot; the
 * `migrated` flag only sets on a clean pass.
 */
export async function runImageLibraryMigration(
  dataRoot: string,
  settings: ImageLibrarySettings,
): Promise<MigrationResult> {
  const result: MigrationResult = { movedFulls: 0, movedThumbs: 0, failed: 0 };
  const genLegacy = join(dataRoot, ".psycheros", "generated-images");
  const upLegacy = join(dataRoot, ".psycheros", "chat-attachments");
  const genDir = generatedFullsDir(dataRoot, settings);
  const upDir = uploadsFullsDir(dataRoot, settings);
  await Deno.mkdir(genDir, { recursive: true });
  await Deno.mkdir(upDir, { recursive: true });
  await Deno.mkdir(thumbsDir(dataRoot, "generated"), { recursive: true });
  await Deno.mkdir(thumbsDir(dataRoot, "uploads"), { recursive: true });

  const legacyThumbs = async (
    legacyDir: string,
    destDir: string,
    renameFn: (name: string) => string,
  ) => {
    try {
      for await (const entry of Deno.readDir(legacyDir)) {
        if (!entry.isFile || !entry.name.endsWith(".webp")) continue;
        const to = join(destDir, renameFn(entry.name));
        if (await exists(to)) continue;
        (await moveFile(join(legacyDir, entry.name), to))
          ? result.movedThumbs++
          : result.failed++;
      }
    } catch { /* dir absent */ }
  };

  // Generated thumbs: `<uuid>.<ext>.webp` → `<uuid>_full.webp`.
  await legacyThumbs(
    join(genLegacy, "thumbs"),
    thumbsDir(dataRoot, "generated"),
    (name) => name.replace(/\.[^.]+\.webp$/, "") + "_full.webp",
  );
  // Upload thumbs keep the appended form.
  await legacyThumbs(
    join(upLegacy, "thumbs"),
    thumbsDir(dataRoot, "uploads"),
    (name) => name,
  );

  const legacyFulls = async (
    legacyDir: string,
    destDir: string,
    renameFn: (name: string) => string,
  ) => {
    try {
      for await (const entry of Deno.readDir(legacyDir)) {
        if (!entry.isFile) continue;
        const to = join(destDir, renameFn(entry.name));
        if (await exists(to)) continue;
        (await moveFile(join(legacyDir, entry.name), to))
          ? result.movedFulls++
          : result.failed++;
      }
    } catch { /* dir absent */ }
  };

  // Generated fulls: `<uuid>.<ext>` → `<uuid>_full.<ext>` (already-`_full`
  // names pass through).
  await legacyFulls(genLegacy, genDir, (name) => {
    const m = name.match(/^(.+)(\.[^.]+)$/);
    if (!m || m[1].endsWith("_full")) return name;
    return `${m[1]}_full${m[2]}`;
  });
  // Upload fulls keep their names.
  await legacyFulls(upLegacy, upDir, (name) => name);

  if (result.failed === 0) {
    settings.migrated = true;
    try {
      // Clean up the now-empty legacy dirs (best effort).
      await Deno.remove(join(genLegacy, "thumbs")).catch(() => {});
      await Deno.remove(genLegacy).catch(() => {});
      await Deno.remove(join(upLegacy, "thumbs")).catch(() => {});
      await Deno.remove(upLegacy).catch(() => {});
    } catch { /* non-fatal */ }
  }
  console.log(
    `[ImageLibrary] migration: ${result.movedFulls} fulls, ${result.movedThumbs} thumbs moved${
      result.failed ? `, ${result.failed} FAILED (will retry next boot)` : ""
    }`,
  );
  return result;
}

// =============================================================================
// Upload purge + verify
// =============================================================================

/** Delete upload fulls older than `days`. Returns the count purged. */
export async function purgeAgedUploads(
  dataRoot: string,
  settings: ImageLibrarySettings,
  days: number,
): Promise<number> {
  if (days <= 0) return 0;
  const cutoff = Date.now() - days * 86_400_000;
  const dir = uploadsFullsDir(dataRoot, settings);
  let purged = 0;
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (!entry.isFile) continue;
      const p = join(dir, entry.name);
      try {
        const stat = await Deno.stat(p);
        if (stat.mtime && stat.mtime.getTime() < cutoff) {
          await Deno.remove(p);
          purged++;
        }
      } catch { /* raced */ }
    }
  } catch { /* dir absent */ }
  return purged;
}

export interface VerifyResult {
  totalThumbs: number;
  fullsFound: number;
  fullsMissing: number;
}

/** Pair every light-side thumb against a resolvable full — the re-couple
 * check after moving an entity ("N of M found; K thumbnail-only"). */
export async function verifyLibrary(
  dataRoot: string,
  settings: ImageLibrarySettings,
): Promise<VerifyResult> {
  const out: VerifyResult = { totalThumbs: 0, fullsFound: 0, fullsMissing: 0 };
  const fullsByName = async (
    dir: string,
  ): Promise<Set<string>> => {
    const names = new Set<string>();
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (entry.isFile) names.add(entry.name);
      }
    } catch { /* absent */ }
    return names;
  };
  const [genFulls, upFulls] = await Promise.all([
    fullsByName(generatedFullsDir(dataRoot, settings)),
    fullsByName(uploadsFullsDir(dataRoot, settings)),
  ]);
  const hasGeneratedFull = (thumbName: string) => {
    // Canonical: `x_full.webp` ↔ `x_full.<any-ext>`; legacy: `x.webp` ↔
    // `x_full.<any-ext>`.
    const base = thumbName.replace(/\.webp$/, "").replace(/_full$/, "");
    for (const f of genFulls) {
      const fb = f.replace(/\.[^.]+$/, "");
      if (fb === base || fb === base + "_full") return true;
    }
    return false;
  };
  const hasUploadFull = (thumbName: string) =>
    upFulls.has(thumbName.replace(/\.webp$/, ""));
  const count = async (
    dir: string,
    has: (n: string) => boolean,
  ) => {
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (!entry.isFile) continue;
        out.totalThumbs++;
        has(entry.name) ? out.fullsFound++ : out.fullsMissing++;
      }
    } catch { /* absent */ }
  };
  await count(thumbsDir(dataRoot, "generated"), hasGeneratedFull);
  await count(thumbsDir(dataRoot, "uploads"), hasUploadFull);
  return out;
}

/** Total bytes of a directory tree (best effort; 0 when absent). */
export async function dirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  try {
    for await (const entry of Deno.readDir(dir)) {
      const p = join(dir, entry.name);
      if (entry.isFile) {
        try {
          total += (await Deno.stat(p)).size;
        } catch { /* raced */ }
      } else if (entry.isDirectory) {
        total += await dirSizeBytes(p);
      }
    }
  } catch { /* absent */ }
  return total;
}
