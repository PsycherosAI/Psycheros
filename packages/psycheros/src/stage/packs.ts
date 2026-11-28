/**
 * Scene packs — the sharing path. A pack is a zip whose root holds
 * exactly what a scene directory holds: `scene.json` plus the scene's
 * images under their canonical names (a zip of a scene dir IS a pack,
 * which is the transparency rule — users can unzip and hand-edit).
 *
 * Import is install-only: it always creates a NEW scene and never
 * overwrites an existing one (a collision suffixes the key) — an import
 * must not clobber a scene the user has customized; delete-first is the
 * update path.
 */

import { join } from "@std/path";
import JSZip from "jszip";
import {
  extOf,
  IMAGE_EXTS,
  normalizeManifest,
  scanScenes,
  sceneDir,
  sceneKeyFor,
  writeSceneManifest,
} from "./scenes.ts";
import type { SceneManifest } from "./scenes.ts";

/** Canonical image names only — `base.<ext>` or `var-<key>.<ext>`. The
 * allowlist IS the traversal defense: no nested paths, no `..`, nothing
 * but the shapes the scan would discover anyway. */
const SAFE_IMAGE_RE = /^(base|var-[a-z0-9-]+)\.(jpg|jpeg|png|webp)$/;

const MAX_PACK_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 64;

export async function exportScenePack(
  dataRoot: string,
  key: string,
): Promise<{ bytes: Uint8Array; filename: string } | null> {
  const dir = sceneDir(dataRoot, key);
  let manifestText: string;
  try {
    manifestText = await Deno.readTextFile(join(dir, "scene.json"));
  } catch {
    return null;
  }
  const zip = new JSZip();
  // The manifest ships verbatim — what's on disk is what's in the pack.
  zip.file("scene.json", manifestText);
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (entry.isFile && IMAGE_EXTS.includes(extOf(entry.name))) {
        zip.file(
          entry.name.toLowerCase(),
          await Deno.readFile(join(dir, entry.name)),
        );
      }
    }
  } catch { /* manifest alone still exports */ }
  // Images are already-compressed formats — STORE, don't deflate them
  // again for nothing.
  const bytes = await zip.generateAsync({
    type: "uint8array",
    compression: "STORE",
  });
  return { bytes, filename: `${key}.psycheros-scene.zip` };
}

export interface ScenePackImportOptions {
  existingKeys: ReadonlySet<string>;
  knownLightIds: ReadonlySet<string>;
}

export type ScenePackImportResult =
  | { error: string }
  | {
    key: string;
    name: string;
    renamed: boolean;
    variationCount: number;
    skippedFiles: string[];
    unknownLighting: string[];
  };

export async function importScenePack(
  dataRoot: string,
  bytes: Uint8Array,
  opts: ScenePackImportOptions,
): Promise<ScenePackImportResult> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return { error: "That file is not a readable zip." };
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (entries.length > MAX_ENTRIES) {
    return { error: "The pack has too many files." };
  }

  // A folder zipped from a file manager wraps everything — unwrap a
  // single top-level directory holding scene.json.
  let prefix = "";
  if (!zip.file("scene.json")) {
    const tops = new Set(
      entries.map((e) => e.name.split("/")[0]).filter((t) => t !== ""),
    );
    if (tops.size === 1) {
      const candidate = `${[...tops][0]}/`;
      if (zip.file(`${candidate}scene.json`)) prefix = candidate;
    }
  }
  const manifestEntry = zip.file(`${prefix}scene.json`);
  if (!manifestEntry) {
    return {
      error:
        "No scene.json in the pack — a scene pack is a zip of a scene directory (scene.json plus its images).",
    };
  }

  const skippedFiles: string[] = [];
  const images = new Map<string, Uint8Array>();
  let totalBytes = 0;
  for (const entry of entries) {
    if (!entry.name.startsWith(prefix)) {
      skippedFiles.push(entry.name);
      continue;
    }
    const name = entry.name.slice(prefix.length);
    if (name === "scene.json") continue;
    const lower = name.toLowerCase();
    if (name.includes("/") || !SAFE_IMAGE_RE.test(lower)) {
      skippedFiles.push(entry.name);
      continue;
    }
    // The declared uncompressed size guards the zip bomb BEFORE the
    // entry is inflated.
    const declared =
      (entry as unknown as { _data?: { uncompressedSize?: number } })._data
        ?.uncompressedSize ?? 0;
    if (declared > MAX_ENTRY_BYTES) {
      skippedFiles.push(entry.name);
      continue;
    }
    const data = await entry.async("uint8array");
    totalBytes += data.byteLength;
    if (totalBytes > MAX_PACK_BYTES) {
      return { error: "The pack holds more than 64 MB of images." };
    }
    images.set(lower, data);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(await manifestEntry.async("string"));
  } catch {
    return { error: "The pack's scene.json is not valid JSON." };
  }
  const rawName = typeof (raw as { name?: unknown })?.name === "string"
    ? ((raw as { name?: unknown }).name as string).trim()
    : "";
  if (!rawName) return { error: "The pack's scene has no name." };

  const base = sceneKeyFor(rawName);
  if (!base) return { error: "The scene name can't become a directory name." };
  // Never overwrite: a collision suffixes the key (-2, -3, …).
  let key = base;
  let n = 2;
  while (opts.existingKeys.has(key) && n < 52) key = `${base}-${n++}`;
  if (opts.existingKeys.has(key)) {
    return { error: "A scene with that name already exists." };
  }

  // The exact on-disk normalization — an imported manifest becomes what
  // a local one would be.
  const manifest: SceneManifest = normalizeManifest(raw, key);
  // Image refs must point at files the pack actually carried (and under
  // their lowercase names); a ref that doesn't resolves to nothing —
  // same dangling-ref rule the scan applies.
  const carried = (ref?: string): string | undefined =>
    ref
      ? (images.has(ref.toLowerCase()) ? ref.toLowerCase() : undefined)
      : undefined;
  manifest.image = carried(manifest.image);
  for (const v of Object.values(manifest.variations ?? {})) {
    v.image = carried(v.image);
  }
  // Lighting slugs compose to unlit when this install doesn't have the
  // light (deleted-custom behavior — re-adding revives); report them so
  // the importer knows, but keep the references.
  const unknown = new Set<string>();
  const check = (slug?: string) => {
    if (slug && !opts.knownLightIds.has(slug)) unknown.add(slug);
  };
  check(manifest.lighting);
  for (const v of Object.values(manifest.variations ?? {})) check(v.lighting);

  const dir = sceneDir(dataRoot, key);
  await Deno.mkdir(dir, { recursive: true });
  for (const [name, data] of images) {
    await Deno.writeFile(join(dir, name), data);
  }
  await writeSceneManifest(dataRoot, key, manifest);
  await scanScenes(dataRoot); // leave the cache warm (the delete lesson)

  return {
    key,
    name: manifest.name,
    renamed: key !== base,
    variationCount: Object.keys(manifest.variations ?? {}).length,
    skippedFiles,
    unknownLighting: [...unknown],
  };
}
