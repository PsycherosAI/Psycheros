/**
 * Entity-supplied image path resolution for Discord sends.
 *
 * image_path comes from an LLM tool call — treat it as untrusted input. A
 * crafted "../../" traversal must never escape the .psycheros/ data root
 * (it would upload arbitrary files to Discord). Both outbound Discord
 * image paths (DM + channel) resolve through here.
 */

import { isAbsolute, join, relative, resolve } from "@std/path";
import {
  generatedFullsDir,
  loadImageLibrarySettings,
  resolveImageFull,
  uploadsFullsDir,
} from "../image-library/mod.ts";

type DiscordImageMediaType =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif";

const DISCORD_IMAGE_EXTENSIONS = new Map<string, DiscordImageMediaType>([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
]);

export interface ResolvedDiscordImage {
  /** Absolute path, verified to live strictly under <dataRoot>/.psycheros/. */
  absolutePath: string;
  /** Bare filename (last path segment) for the multipart upload. */
  filename: string;
  mediaType: DiscordImageMediaType;
}

/**
 * Validate the extension set directly — never getMediaType(), which defaults
 * unknown extensions to image/png and would let "notes.txt" pass as a png.
 */
export function resolveDiscordImagePath(
  dataRoot: string,
  relativePath: string,
): ResolvedDiscordImage {
  const trimmed = relativePath.trim();
  if (!trimmed) throw new Error("image path is empty");

  if (isAbsolute(trimmed)) {
    throw new Error(
      `image path '${trimmed}' must be relative to .psycheros/, not absolute`,
    );
  }

  // Fast, friendly rejection of ".." in either separator spelling; the
  // resolve/relative gate below is the authoritative containment check.
  if (trimmed.split(/[\\/]/).includes("..")) {
    throw new Error(
      `image path '${trimmed}' must stay inside .psycheros/ (no ".." segments)`,
    );
  }

  const filename = trimmed.split(/[\\/]/).pop() ?? "";
  const ext = filename.includes(".")
    ? filename.split(".").pop()?.toLowerCase() ?? ""
    : "";
  const mediaType = DISCORD_IMAGE_EXTENSIONS.get(ext);
  if (!mediaType) {
    throw new Error(
      `unsupported image type for '${trimmed}' — supported: png, jpg, jpeg, webp, gif`,
    );
  }

  const root = resolve(dataRoot, ".psycheros");
  const absolutePath = resolve(root, trimmed);
  const rel = relative(root, absolutePath);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(
      `image path '${trimmed}' escapes the .psycheros/ directory`,
    );
  }

  return { absolutePath, filename, mediaType };
}

/**
 * The library-aware resolver: entity image URLs (`/generated-images/…`,
 * `/chat-attachments/…`) resolve through the decoupled image library
 * (exact `_full`-aware match, then a prefix scan for extensionless
 * references); every other path goes through the .psycheros containment
 * gate unchanged. THE sanctioned resolver for entity-supplied media paths
 * across tools.
 */
export async function resolveEntityImageMediaPath(
  dataRoot: string,
  relativePath: string,
): Promise<ResolvedDiscordImage> {
  const trimmed = relativePath.trim().replace(/^\/+/, "");
  const libMatch = trimmed.match(/^(generated-images|chat-attachments)\/(.+)$/);
  if (!libMatch) {
    return resolveDiscordImagePath(dataRoot, trimmed);
  }

  const settings = await loadImageLibrarySettings(dataRoot);
  // Extension gate first — the requested path's extension must be a
  // supported image type before any filesystem work (a "notes.txt" under
  // a library prefix is unsupported, not missing).
  {
    const reqFilename = trimmed.split("/").pop() ?? "";
    const reqExt = reqFilename.includes(".")
      ? reqFilename.split(".").pop()?.toLowerCase() ?? ""
      : "";
    // Extensionless references pass through to the loose scan; a present
    // but unsupported extension is refused before any filesystem work.
    if (reqExt && !DISCORD_IMAGE_EXTENSIONS.has(reqExt)) {
      throw new Error(
        `unsupported image type for '${relativePath}' — supported: png, jpg, jpeg, webp, gif`,
      );
    }
  }
  let absolutePath = await resolveImageFull("/" + trimmed, dataRoot, settings);
  if (!absolutePath) {
    // Extensionless / prefix reference (the historical sibling-scan
    // semantics, pointed at the library).
    const kind = libMatch[1] === "chat-attachments" ? "uploads" : "generated";
    const dir = kind === "uploads"
      ? uploadsFullsDir(dataRoot, settings)
      : generatedFullsDir(dataRoot, settings);
    const base = libMatch[2];
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (!entry.isFile) continue;
        if (
          entry.name.startsWith(base) ||
          (kind === "generated" && base.includes(".") === false &&
            entry.name.startsWith(base + "_full"))
        ) {
          const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";
          if (DISCORD_IMAGE_EXTENSIONS.has(ext)) {
            absolutePath = join(dir, entry.name);
            break;
          }
        }
      }
    } catch { /* dir absent */ }
  }
  if (!absolutePath) {
    throw new Error(
      `image '${relativePath}' not found in the image library`,
    );
  }
  const filename = absolutePath.split(/[\\/]/).pop() ?? "";
  const ext = filename.includes(".")
    ? filename.split(".").pop()?.toLowerCase() ?? ""
    : "";
  const mediaType = DISCORD_IMAGE_EXTENSIONS.get(ext);
  if (!mediaType) {
    throw new Error(
      `unsupported image type for '${relativePath}' — supported: png, jpg, jpeg, webp, gif`,
    );
  }
  return { absolutePath, filename, mediaType };
}
