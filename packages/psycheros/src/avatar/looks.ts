/**
 * Looks — the directory IS the look.
 *
 * `.psycheros/avatar/looks/<slug>/` holds everything a look is: a
 * `look.json` manifest (display name, source, optional vrmZoom) plus
 * its assets, DISCOVERED by filename convention rather than tracked in
 * settings:
 *
 *   look.json                     { name, source, vrmZoom? }
 *   <anything>.vrm                the look's model (original name kept —
 *                                 provenance; uploads replace other .vrm)
 *   stand-in.<ext>                the image source's picture
 *   sprite-neutral|speaking|thinking.<ext>
 *   sprite-mood-<term>(-N).<ext>  mood sprite variant takes
 *   animations/                   OPTIONAL per-look pool; absent = the
 *                                 shared .psycheros/avatar/animations/
 *
 * Settings hold no URLs — this module is the only thing that maps the
 * disk to what clients see.
 */

import { join } from "@std/path";
import { matchEmotionTerm, umbrellaFor } from "./mood.ts";
import type {
  AvatarSource,
  AvatarSprites,
  EmoteTrigger,
} from "./settings-types.ts";

export interface LookManifest {
  name: string;
  source: AvatarSource;
  /** One line about the look (owner-authored) — rendered in the Settings
   * looks list and carried in the entity's situational-awareness stanza. */
  description?: string;
  vrmZoom?: number;
  /** Sprite image scale per-look (1 = full figure; higher crops toward
   * the face, like the VRM's camera zoom). */
  spriteZoom?: number;
  vrmBrightness?: number;
  /** Emote profile overrides — undefined = inherit the global profile. */
  emoteTrigger?: EmoteTrigger;
  emoteWindowLoops?: number;
  emoteWindowSeconds?: number;
}

export interface Look {
  key: string;
  name: string;
  source: AvatarSource;
  description: string | null;
  /** Emote overrides (null = inherit the global profile). */
  emoteTrigger: EmoteTrigger | null;
  emoteWindowLoops: number | null;
  emoteWindowSeconds: number | null;
  vrmZoom: number;
  spriteZoom: number;
  /** VRM light-intensity multiplier (per-model — some models' palettes
   * render far darker than others under the same lights). */
  vrmBrightness: number;
  modelUrl: string | null;
  imageUrl: string | null;
  sprites: AvatarSprites;
  moodSprites: Record<string, string[]>;
  /** The look's SPECIAL emotes — freely named deliberate actions with
   * their own artwork (`sprite-special-<slug>.<ext>`, takes pooled like
   * mood sprites). Per-look by construction: one look's "sit" never
   * touches another's. Never classifier-fired — deliberate only. */
  specialEmotes: Record<string, string[]>;
  /** True when the look has its own animations/ directory. */
  hasOwnAnimations: boolean;
}

const LOOK_KEY_RE = /^[a-z0-9-]+$/;
const IMAGE_EXTS = ["jpg", "jpeg", "png", "webp"];
const SOURCE_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export function lookDir(dataRoot: string, key: string): string {
  return join(dataRoot, ".psycheros", "avatar", "looks", key);
}

export function looksRoot(dataRoot: string): string {
  return join(dataRoot, ".psycheros", "avatar", "looks");
}

export function sharedAnimationsDir(dataRoot: string): string {
  return join(dataRoot, ".psycheros", "avatar", "animations");
}

/** The look's OWN animation dir (its override layer) — no fallback:
 * callers merge it with the shared pool themselves (listMotionPool). */
export function lookAnimationsDir(dataRoot: string, key: string): string {
  return join(lookDir(dataRoot, key), "animations");
}

/** One motion clip in a pool manifest. */
export interface MotionPoolEntry {
  file: string;
  url: string;
  kind: "bvh" | "vrma";
  size: number;
  term: string | null;
  umbrella: string | null;
  /** Lives in the look's private dir (override layer). */
  own: boolean;
  /** The shared pool also carries this filename — the look's copy wins. */
  overrides: boolean;
}

/** The MERGED motion pool a look performs from: the shared library with
 * the look's own clips layered on top (same filename = override, new
 * filename = addition). `"shared"` pins the plain shared pool (the hub —
 * never routed through a look). URLs carry an mtime ?v= stamp so
 * replaced files bust the client's parsed-clip cache (the scene-assets
 * contract). */
export async function listMotionPool(
  dataRoot: string,
  lookKey: string | "shared",
): Promise<{ animations: MotionPoolEntry[]; ownCount: number }> {
  const readDirEntries = async (
    dir: string,
    own: boolean,
  ): Promise<MotionPoolEntry[]> => {
    const out: MotionPoolEntry[] = [];
    try {
      for await (const entry of Deno.readDir(dir)) {
        const kind = entry.name.toLowerCase().endsWith(".vrma")
          ? "vrma"
          : entry.name.toLowerCase().endsWith(".bvh")
          ? "bvh"
          : null;
        if (!entry.isFile || !kind) continue;
        const base = entry.name.replace(/\.(bvh|vrma)$/i, "");
        const matched = matchEmotionTerm(base);
        let version = 0;
        let size = 0;
        try {
          const stat = await Deno.stat(join(dir, entry.name));
          version = stat.mtime?.getTime() ?? 0;
          size = stat.size;
        } catch { /* raced deletion — serve unversioned */ }
        out.push({
          file: entry.name,
          url: own
            ? `/avatar-assets/looks/${lookKey}/animations/${entry.name}?v=${version}`
            : `/avatar-assets/animations/${entry.name}?v=${version}`,
          kind,
          size,
          term: matched?.term ?? null,
          umbrella: matched ? umbrellaFor(matched.term) : null,
          own,
          overrides: false, // set by the merge below
        });
      }
    } catch { /* directory absent — nothing from this layer */ }
    return out;
  };

  const shared = await readDirEntries(sharedAnimationsDir(dataRoot), false);
  if (lookKey === "shared") return { animations: shared, ownCount: 0 };

  const byFile = new Map(shared.map((e) => [e.file, e]));
  let ownCount = 0;
  for (
    const own of await readDirEntries(
      lookAnimationsDir(dataRoot, lookKey),
      true,
    )
  ) {
    own.overrides = byFile.has(own.file);
    byFile.set(own.file, own);
    ownCount++;
  }
  // Codepoint order (the `ls` convention) — locale collation reorders
  // underscore names unpredictably (neutral_idle floated above neutral).
  const animations = [...byFile.values()].sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : 0
  );
  return { animations, ownCount };
}

function normalizeManifest(raw: unknown, key: string): LookManifest {
  const defaults = { name: key, source: "image" as AvatarSource };
  if (typeof raw !== "object" || raw === null) return defaults;
  const r = raw as Record<string, unknown>;
  return {
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim() : key,
    // Any well-formed source id stands — built-ins or out-of-tree ids a
    // plugin declared (its browser renderer registers the same id).
    // Normalizing unknowns away made plugin looks silently unwearable.
    source: typeof r.source === "string" && SOURCE_ID_RE.test(r.source)
      ? (r.source as AvatarSource)
      : defaults.source,
    description: typeof r.description === "string" && r.description.trim()
      ? r.description.trim()
      : undefined,
    emoteTrigger:
      r.emoteTrigger === "speech" || r.emoteTrigger === "messages" ||
        r.emoteTrigger === "never"
        ? r.emoteTrigger
        : undefined,
    emoteWindowLoops:
      typeof r.emoteWindowLoops === "number" && isFinite(r.emoteWindowLoops)
        ? Math.min(Math.max(r.emoteWindowLoops, 1), 10)
        : undefined,
    emoteWindowSeconds: typeof r.emoteWindowSeconds === "number" &&
        isFinite(r.emoteWindowSeconds)
      ? Math.min(Math.max(r.emoteWindowSeconds, 1), 60)
      : undefined,
    vrmZoom: typeof r.vrmZoom === "number" && isFinite(r.vrmZoom)
      ? Math.min(Math.max(r.vrmZoom, 0.5), 3)
      : undefined,
    spriteZoom: typeof r.spriteZoom === "number" && isFinite(r.spriteZoom)
      ? Math.min(Math.max(r.spriteZoom, 0.5), 3)
      : undefined,
    vrmBrightness:
      typeof r.vrmBrightness === "number" && isFinite(r.vrmBrightness)
        ? Math.min(Math.max(r.vrmBrightness, 0.5), 3)
        : undefined,
  };
}

async function readManifest(dir: string, key: string): Promise<LookManifest> {
  try {
    const text = await Deno.readTextFile(join(dir, "look.json"));
    return normalizeManifest(JSON.parse(text), key);
  } catch {
    return normalizeManifest(null, key);
  }
}

function extOf(name: string): string {
  return (name.split(".").pop() ?? "").toLowerCase();
}

function urlFor(key: string, file: string): string {
  return `/avatar-assets/looks/${key}/${file}`;
}

async function scanOneLook(
  dataRoot: string,
  key: string,
): Promise<Look | null> {
  const dir = lookDir(dataRoot, key);
  const manifest = await readManifest(dir, key);
  const look: Look = {
    key,
    name: manifest.name,
    source: manifest.source,
    description: manifest.description ?? null,
    emoteTrigger: manifest.emoteTrigger ?? null,
    emoteWindowLoops: manifest.emoteWindowLoops ?? null,
    emoteWindowSeconds: manifest.emoteWindowSeconds ?? null,
    vrmZoom: manifest.vrmZoom ?? 1,
    spriteZoom: manifest.spriteZoom ?? 1,
    vrmBrightness: manifest.vrmBrightness ?? 1,
    modelUrl: null,
    imageUrl: null,
    sprites: { neutral: null },
    moodSprites: {},
    specialEmotes: {},
    hasOwnAnimations: false,
  };
  let vrmFiles: string[] = [];
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (!entry.isFile) {
        if (entry.isDirectory && entry.name === "animations") {
          look.hasOwnAnimations = true;
        }
        continue;
      }
      const name = entry.name;
      const ext = extOf(name);
      if (ext === "vrm") {
        vrmFiles.push(name);
        continue;
      }
      if (!IMAGE_EXTS.includes(ext)) continue;
      if (name.startsWith("stand-in.")) {
        look.imageUrl = urlFor(key, name);
      } else if (name.startsWith("sprite-neutral.")) {
        look.sprites.neutral = urlFor(key, name);
      } else if (name.startsWith("sprite-special-")) {
        const stem = name.slice(
          "sprite-special-".length,
          name.length - (ext.length + 1),
        );
        const term = stem.replace(/-\d+$/, "");
        if (term) {
          const list = look.specialEmotes[term] ?? [];
          list.push(urlFor(key, name));
          look.specialEmotes[term] = list;
        }
      } else if (name.startsWith("sprite-mood-")) {
        const stem = name.slice(
          "sprite-mood-".length,
          name.length -
            (ext.length + 1),
        );
        const term = stem.replace(/-\d+$/, "");
        if (term) {
          const list = look.moodSprites[term] ?? [];
          list.push(urlFor(key, name));
          look.moodSprites[term] = list;
        }
      }
    }
  } catch {
    return null; // directory vanished mid-scan
  }
  // MOTION SPECIALS — `specials/<term>(-N).<bvh|vrma>`: freely named
  // deliberate actions whose artwork is a motion clip (the sprite
  // special's twin; per-look, takes pooled by trailing -N). mtime ?v=
  // on the URL — the client caches parsed clips by URL.
  try {
    for await (const entry of Deno.readDir(join(dir, "specials"))) {
      const kind = entry.name.toLowerCase().endsWith(".vrma")
        ? "vrma"
        : entry.name.toLowerCase().endsWith(".bvh")
        ? "bvh"
        : null;
      if (!entry.isFile || !kind) continue;
      const stem = entry.name.slice(0, -(kind.length + 1));
      const term = stem.replace(/-\d+$/, "");
      if (!term) continue;
      let v = 0;
      try {
        v = Deno.statSync(join(dir, "specials", entry.name)).mtime
          ?.getTime() ?? 0;
      } catch { /* raced */ }
      const list = look.specialEmotes[term] ?? [];
      list.push(`/avatar-assets/looks/${key}/specials/${entry.name}?v=${v}`);
      look.specialEmotes[term] = list;
    }
  } catch { /* no specials dir */ }
  vrmFiles = vrmFiles.sort();
  if (vrmFiles.length > 0) look.modelUrl = urlFor(key, vrmFiles[0]);
  return look;
}

// Cache: scans hit every composed settings read (turns, tool
// description, routes) — those reads are SYNC, so the cache is the
// sync surface. Warmed at boot (scanLooks) and re-warmed by any route
// after a mutation; invalidateLookCache drops it. A mutation that
// forgets to invalidate leaves a stale avatar — the CLAUDE.md rule.
let cache: { dataRoot: string; looks: Look[] } | null = null;

/** The `anchor.<ext>` file in a look's directory, if one exists — the
 * snapshot reference (generate_image's snapshot mode): a stand-in for
 * looks whose art can't be sent to image generators (models), or an
 * override for flat-art looks. NOT a scan asset — rendering never reads
 * it, so uploads need no cache invalidation. */
export async function findLookAnchor(
  dataRoot: string,
  key: string,
): Promise<string | null> {
  try {
    for await (const entry of Deno.readDir(lookDir(dataRoot, key))) {
      if (entry.isFile && /^anchor\.(png|jpe?g|webp)$/i.test(entry.name)) {
        return entry.name;
      }
    }
  } catch { /* no look dir — no anchor */ }
  return null;
}

export function invalidateLookCache(): void {
  cache = null;
}

/** The warmed cache, synchronously — null when cold or stale for
 * another dataRoot. Hot paths compose from this. */
export function getCachedLooks(dataRoot: string): Look[] | null {
  return cache && cache.dataRoot === dataRoot ? cache.looks : null;
}

export async function scanLooks(dataRoot: string): Promise<Look[]> {
  if (cache && cache.dataRoot === dataRoot) return cache.looks;
  const looks: Look[] = [];
  try {
    const keys: string[] = [];
    for await (const entry of Deno.readDir(looksRoot(dataRoot))) {
      if (entry.isDirectory && LOOK_KEY_RE.test(entry.name)) {
        keys.push(entry.name);
      }
    }
    keys.sort();
    for (const key of keys) {
      const look = await scanOneLook(dataRoot, key);
      if (look) looks.push(look);
    }
  } catch { /* no looks/ yet — empty wardrobe */ }
  cache = { dataRoot, looks };
  return looks;
}

export async function getLook(
  dataRoot: string,
  key: string,
): Promise<Look | null> {
  return (await scanLooks(dataRoot)).find((l) => l.key === key) ?? null;
}

/** Create or update a look's manifest (atomic write + cache drop). */
export async function writeLookManifest(
  dataRoot: string,
  key: string,
  manifest: LookManifest,
): Promise<void> {
  const dir = lookDir(dataRoot, key);
  await Deno.mkdir(dir, { recursive: true });
  const normalized = normalizeManifest(manifest, key);
  const tmp = join(dir, "look.json.tmp");
  await Deno.writeTextFile(
    tmp,
    JSON.stringify(normalized, null, 2) + "\n",
  );
  await Deno.rename(tmp, join(dir, "look.json"));
  invalidateLookCache();
}

/** Delete a look's directory (files die with the look). */
export async function deleteLook(dataRoot: string, key: string): Promise<void> {
  await Deno.remove(lookDir(dataRoot, key), { recursive: true });
  invalidateLookCache();
}
