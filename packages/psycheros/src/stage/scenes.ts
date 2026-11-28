/**
 * Scenes — the directory IS the scene (the looks discipline).
 *
 * `.psycheros/scenes/<slug>/` holds everything a scene is: a `scene.json`
 * manifest plus its images, referenced BY the manifest (unlike looks, where
 * assets are discovered by filename convention — a scene's variation
 * images are semantic, so they live in the manifest):
 *
 *   scene.json              { name, description?, image?, defaultVariation?,
 *                            lighting?, generated?, variations? }
 *   base.<ext>              the base background image
 *   var-<variation>.<ext>   a variation's image
 *
 * Manifest-referenced images only resolve when the file exists on disk —
 * a dangling reference composes to no image, never an error. Settings hold
 * no URLs; this module is the only thing that maps disk to what clients
 * see. `lighting` (preset id or custom rig) is persisted here from day one
 * but consumed by the lighting phase.
 */

import { join } from "@std/path";

export interface SceneVariationManifest {
  description?: string;
  /** The long, lived-in description — the SA stanza's body while this
   * variation is staged (the short description is the index line). */
  detail?: string;
  /** The variation's image filename inside the scene dir (var-<key>.<ext>). */
  image?: string;
  /** Lighting default for the variation — consumed by the lighting phase. */
  lighting?: string;
}

export interface SceneManifest {
  name: string;
  description?: string;
  /** The long, lived-in description — the SA stanza's body while the
   * scene is staged. Where a place's story lives (the short description
   * stays the token-efficient index line). */
  detail?: string;
  /** The base image filename inside the scene dir (base.<ext>). */
  image?: string;
  defaultVariation?: string;
  lighting?: string;
  /** True when the entity authored this scene (image generation). */
  generated?: boolean;
  /** User toggle: a short camera-settle drift when this scene appears
   * (motion-sensitive by default OFF — the owner's ruling after the
   * infinite drift read as dizzying). */
  drift?: boolean;
  variations?: Record<string, SceneVariationManifest>;
}

export interface SceneVariation {
  key: string;
  description: string | null;
  detail: string | null;
  imageUrl: string | null;
  lighting: string | null;
}

export interface Scene {
  key: string;
  name: string;
  description: string | null;
  detail: string | null;
  imageUrl: string | null;
  defaultVariation: string | null;
  lighting: string | null;
  generated: boolean;
  /** The user's per-scene drift toggle (one-shot camera settle on
   * appearance; default off). */
  drift: boolean;
  variations: SceneVariation[];
}

const SCENE_KEY_RE = /^[a-z0-9-]+$/;
const VARIATION_KEY_RE = /^[a-z0-9-]+$/;

/** The extension set that counts as a scene image — the packs module
 * shares this (the one registry). */
export const IMAGE_EXTS = ["jpg", "jpeg", "png", "webp"];

export function sceneDir(dataRoot: string, key: string): string {
  return join(dataRoot, ".psycheros", "scenes", key);
}

export function scenesRoot(dataRoot: string): string {
  return join(dataRoot, ".psycheros", "scenes");
}

/** Slugify a display name into a scene key (the look-create rule). */
export function sceneKeyFor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(
    /^-+|-+$/g,
    "",
  );
}

function isValidVariationKey(key: string): boolean {
  return VARIATION_KEY_RE.test(key);
}

function normalizeVariation(
  raw: unknown,
): SceneVariationManifest | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const v: SceneVariationManifest = {};
  if (typeof r.description === "string" && r.description.trim()) {
    v.description = r.description.trim();
  }
  if (typeof r.detail === "string" && r.detail.trim()) {
    v.detail = r.detail.trim();
  }
  if (typeof r.image === "string" && r.image.trim()) v.image = r.image.trim();
  // Lighting references are SLUGS — builtin preset ids OR custom light
  // ids. Resolution happens at compose (unknown ids → unlit), so the
  // manifest never strips a reference to a custom that's currently
  // missing (deleted → graceful unlit, re-added → works again).
  if (
    typeof r.lighting === "string" && /^[a-z0-9-]+$/.test(r.lighting.trim())
  ) {
    v.lighting = r.lighting.trim();
  }
  return Object.keys(v).length ? v : {};
}

/** Normalize a raw manifest value — exported for the packs module (an
 * imported manifest goes through the exact on-disk normalization). */
export function normalizeManifest(raw: unknown, key: string): SceneManifest {
  const defaults = { name: key };
  if (typeof raw !== "object" || raw === null) return defaults;
  const r = raw as Record<string, unknown>;
  const manifest: SceneManifest = {
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim() : key,
  };
  if (typeof r.description === "string" && r.description.trim()) {
    manifest.description = r.description.trim();
  }
  if (typeof r.detail === "string" && r.detail.trim()) {
    manifest.detail = r.detail.trim();
  }
  if (typeof r.image === "string" && r.image.trim()) {
    manifest.image = r.image.trim();
  }
  if (
    typeof r.defaultVariation === "string" && r.defaultVariation.trim() &&
    isValidVariationKey(r.defaultVariation)
  ) {
    manifest.defaultVariation = r.defaultVariation;
  }
  // Lighting references are SLUGS — builtin preset ids OR custom light
  // ids; unknown ids compose to unlit at read time (a deleted custom
  // degrades gracefully and works again if re-created).
  if (
    typeof r.lighting === "string" && /^[a-z0-9-]+$/.test(r.lighting.trim())
  ) {
    manifest.lighting = r.lighting.trim();
  }
  if (r.generated === true) manifest.generated = true;
  if (r.drift === true) manifest.drift = true;
  if (typeof r.variations === "object" && r.variations !== null) {
    const variations: Record<string, SceneVariationManifest> = {};
    for (const [vKey, vRaw] of Object.entries(r.variations)) {
      if (!isValidVariationKey(vKey)) continue;
      const v = normalizeVariation(vRaw);
      if (v) variations[vKey] = v;
    }
    if (Object.keys(variations).length) manifest.variations = variations;
  }
  return manifest;
}

async function readManifest(dir: string, key: string): Promise<SceneManifest> {
  try {
    const text = await Deno.readTextFile(join(dir, "scene.json"));
    return normalizeManifest(JSON.parse(text), key);
  } catch {
    return normalizeManifest(null, key);
  }
}

export function extOf(name: string): string {
  return (name.split(".").pop() ?? "").toLowerCase();
}

function urlFor(key: string, file: string, mtimeMs: number): string {
  // The mtime version busts the immutable year-long cache when an upload
  // replaces an image under the same canonical filename.
  return `/stage-assets/scenes/${key}/${file}?v=${Math.floor(mtimeMs / 1000)}`;
}

async function scanOneScene(
  dataRoot: string,
  key: string,
): Promise<Scene | null> {
  const dir = sceneDir(dataRoot, key);
  const manifest = await readManifest(dir, key);
  const mtimes = new Map<string, number>();
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (entry.isFile && IMAGE_EXTS.includes(extOf(entry.name))) {
        try {
          const stat = await Deno.stat(join(dir, entry.name));
          mtimes.set(entry.name, stat.mtime?.getTime() ?? 0);
        } catch { /* vanished mid-scan — resolve drops it */ }
      }
    }
  } catch {
    return null; // directory vanished mid-scan
  }
  // A manifest reference only resolves when the file exists — dangling
  // references compose to no image.
  const resolve = (file: string | undefined): string | null => {
    if (!file || !mtimes.has(file)) return null;
    return urlFor(key, file, mtimes.get(file)!);
  };
  // The base image is manifest-referenced when the reference is good;
  // otherwise DISCOVERY — a hand-dropped base.<ext> is the base (the
  // looks discipline; variations stay manifest-driven, their names are
  // semantic).
  const baseFile = manifest.image && mtimes.has(manifest.image)
    ? manifest.image
    : [...mtimes.keys()]
      .filter((f) => /^base\.(jpe?g|png|webp)$/i.test(f))
      .sort()[0];

  const variations: SceneVariation[] = [];
  for (const [vKey, v] of Object.entries(manifest.variations ?? {})) {
    // Same discovery rule as the base: the manifest's reference when
    // good, else a hand-dropped var-<key>.<ext>.
    const vFile = v.image && mtimes.has(v.image) ? v.image : [...mtimes.keys()]
      .filter((f) =>
        new RegExp(`^var-${vKey}\\.(jpe?g|png|webp)$`, "i").test(f)
      )
      .sort()[0];
    variations.push({
      key: vKey,
      description: v.description ?? null,
      detail: v.detail ?? null,
      imageUrl: resolve(vFile),
      lighting: v.lighting ?? null,
    });
  }
  variations.sort((a, b) => a.key.localeCompare(b.key));

  return {
    key,
    name: manifest.name,
    description: manifest.description ?? null,
    detail: manifest.detail ?? null,
    imageUrl: resolve(baseFile),
    defaultVariation: manifest.variations && manifest.defaultVariation &&
        manifest.variations[manifest.defaultVariation]
      ? manifest.defaultVariation
      : null,
    lighting: manifest.lighting ?? null,
    generated: manifest.generated === true,
    drift: manifest.drift === true,
    variations,
  };
}

// Cache: the sync surface for composed reads, the tool index, and the SA
// stanza — warmed at boot (scanScenes) and re-warmed by any route after a
// mutation; invalidateSceneCache drops it. A mutation that forgets to
// invalidate leaves a stale stage — the looks rule applies verbatim.
let cache: { dataRoot: string; scenes: Scene[] } | null = null;

export function invalidateSceneCache(): void {
  cache = null;
}

/** The warmed cache, synchronously — null when cold or stale for another
 * dataRoot. */
export function getCachedScenes(dataRoot: string): Scene[] | null {
  return cache && cache.dataRoot === dataRoot ? cache.scenes : null;
}

export async function scanScenes(dataRoot: string): Promise<Scene[]> {
  if (cache && cache.dataRoot === dataRoot) return cache.scenes;
  const scenes: Scene[] = [];
  try {
    const keys: string[] = [];
    for await (const entry of Deno.readDir(scenesRoot(dataRoot))) {
      if (entry.isDirectory && SCENE_KEY_RE.test(entry.name)) {
        keys.push(entry.name);
      }
    }
    keys.sort();
    for (const key of keys) {
      const scene = await scanOneScene(dataRoot, key);
      if (scene) scenes.push(scene);
    }
  } catch { /* no scenes/ yet — an empty stage */ }
  cache = { dataRoot, scenes };
  return scenes;
}

export async function getScene(
  dataRoot: string,
  key: string,
): Promise<Scene | null> {
  return (await scanScenes(dataRoot)).find((s) => s.key === key) ?? null;
}

/** The scene's current manifest (normalized). */
export async function readSceneManifest(
  dataRoot: string,
  key: string,
): Promise<SceneManifest | null> {
  try {
    const text = await Deno.readTextFile(
      join(sceneDir(dataRoot, key), "scene.json"),
    );
    return normalizeManifest(JSON.parse(text), key);
  } catch {
    return null;
  }
}

/** Create or update a scene's manifest (atomic write + cache drop). */
export async function writeSceneManifest(
  dataRoot: string,
  key: string,
  manifest: SceneManifest,
): Promise<void> {
  const dir = sceneDir(dataRoot, key);
  await Deno.mkdir(dir, { recursive: true });
  const normalized = normalizeManifest(manifest, key);
  const tmp = join(dir, "scene.json.tmp");
  await Deno.writeTextFile(
    tmp,
    JSON.stringify(normalized, null, 2) + "\n",
  );
  await Deno.rename(tmp, join(dir, "scene.json"));
  invalidateSceneCache();
}

/** Delete a scene's directory (files die with the scene). */
export async function deleteSceneDir(
  dataRoot: string,
  key: string,
): Promise<void> {
  await Deno.remove(sceneDir(dataRoot, key), { recursive: true });
  invalidateSceneCache();
}

/** The canonical filename for a scene's base image (one base per scene —
 * an upload replaces the previous base's file). */
export function baseImageName(ext: string): string {
  return `base.${ext}`;
}

/** The canonical filename for a variation's image. */
export function variationImageName(vKey: string, ext: string): string {
  return `var-${vKey}.${ext}`;
}
