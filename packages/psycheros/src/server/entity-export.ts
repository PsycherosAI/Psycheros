/**
 * The entity export: one archive, in parts.
 *
 * `entity` is the entity — identity, memories and knowledge graph from
 * entity-core, then conversations, lorebooks, pulses, the Data Vault,
 * thumbnails, anchor images, plugins, custom tools, skills and what each
 * conversation wears. `media` is the heavy half that makes a restored install
 * look and sound the same: full-size images, avatar looks, scenes, sound
 * clips. `settings` is the install's own configuration, with the theme's
 * files. Any combination goes into one archive, written as a stream, and the
 * file's name says which parts are inside. Decisions and history:
 * docs/design/entity-export.md.
 */

import { isAbsolute, join } from "@std/path";
import JSZip from "jszip";
import { isPluginSecretFilename } from "../../../plugin-api/src/mod.ts";
import { libraryRoot, loadImageLibrarySettings } from "../image-library/mod.ts";
import { HANDBOOK_SKILL_NAME } from "../skills/handbook.ts";
import { type ZipSource, zipStoreStream } from "../utils/zip-store.ts";
import { callMcpTool, queryAll } from "./entity-data.ts";
import type { RouteContext } from "./routes.ts";

export const EXPORT_PARTS = ["entity", "media", "settings"] as const;
export type ExportPart = typeof EXPORT_PARTS[number];
export type ExportParts = Record<ExportPart, boolean>;

export function parseParts(value: string | null): ExportParts {
  const wanted = new Set((value ?? "entity").split(",").map((p) => p.trim()));
  const parts: ExportParts = { entity: false, media: false, settings: false };
  for (const part of EXPORT_PARTS) parts[part] = wanted.has(part);
  if (!EXPORT_PARTS.some((part) => parts[part])) parts.entity = true;
  return parts;
}

/** The parts as the file's name says them: `entity+media+settings`. */
export function partsSlug(parts: ExportParts): string {
  return EXPORT_PARTS.filter((part) => parts[part]).join("+");
}

/** What a part would hold, for the page to show before the download. */
export interface PartMeasure {
  files: number;
  bytes: number;
}

/** A JSON file held in memory. */
function jsonFile(name: string, data: unknown): ZipSource {
  return {
    name,
    bytes: new TextEncoder().encode(JSON.stringify(data, null, 2)),
  };
}

/**
 * Every regular file under a directory, archived under `prefix` with its
 * relative path. A directory that does not exist contributes nothing.
 */
async function sourcesUnder(
  dir: string,
  prefix: string,
  include: (archivePath: string) => boolean = () => true,
): Promise<ZipSource[]> {
  const out: ZipSource[] = [];
  const walk = async (at: string, under: string): Promise<void> => {
    let entries: Deno.DirEntry[];
    try {
      entries = [];
      for await (const entry of Deno.readDir(at)) entries.push(entry);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return;
      throw error;
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const archivePath = `${under}/${entry.name}`;
      if (entry.isDirectory) {
        await walk(join(at, entry.name), archivePath);
      } else if (entry.isFile && include(archivePath)) {
        out.push({ name: archivePath, path: join(at, entry.name) });
      }
    }
  };
  await walk(dir, prefix);
  return out;
}

async function measure(sources: ZipSource[]): Promise<PartMeasure> {
  let bytes = 0;
  for (const source of sources) {
    if (source.bytes) bytes += source.bytes.length;
    else if (source.path) {
      try {
        bytes += (await Deno.stat(source.path)).size;
      } catch { /* gone before it was read: skipped at export too */ }
    }
  }
  return { files: sources.length, bytes };
}

// =============================================================================
// Settings
// =============================================================================

/** Sub-folders of `.psycheros/` that are configuration, not data or cache. */
const SETTINGS_FOLDERS = [
  "plugin-secrets",
  "plugin-state",
  "backgrounds",
  "fonts",
];
/** Files at the top of `.psycheros/` that are not settings. */
const NOT_SETTINGS = new Set([
  "whats-new-cache.json",
  "workspace-pending-queries.json",
]);

async function settingsSources(ctx: RouteContext): Promise<ZipSource[]> {
  const dir = join(ctx.dataRoot, ".psycheros");
  const out: ZipSource[] = [];
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (
        entry.isFile && entry.name.endsWith(".json") &&
        !NOT_SETTINGS.has(entry.name)
      ) {
        out.push({
          name: `settings/.psycheros/${entry.name}`,
          path: join(dir, entry.name),
        });
      }
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  for (const folder of SETTINGS_FOLDERS) {
    out.push(
      ...await sourcesUnder(join(dir, folder), `settings/.psycheros/${folder}`),
    );
  }
  return out;
}

// =============================================================================
// Media
// =============================================================================

const MEDIA_LIBRARY = "media/image-library";
const MEDIA_FOLDERS = ["avatar", "scenes", "audio"];

async function mediaSources(ctx: RouteContext): Promise<ZipSource[]> {
  const out: ZipSource[] = [];
  // The library may live outside the data root, so it is archived under a
  // name of its own and restored wherever the target keeps its library.
  const root = libraryRoot(
    ctx.dataRoot,
    await loadImageLibrarySettings(ctx.dataRoot),
  );
  for (const sub of ["generated", "uploads"]) {
    out.push(...await sourcesUnder(join(root, sub), `${MEDIA_LIBRARY}/${sub}`));
  }
  for (const folder of MEDIA_FOLDERS) {
    out.push(
      ...await sourcesUnder(
        join(ctx.dataRoot, ".psycheros", folder),
        `media/.psycheros/${folder}`,
      ),
    );
  }
  return out;
}

// =============================================================================
// Entity
// =============================================================================

interface EntityBuild {
  sources: ZipSource[];
  counts: Record<string, number | string>;
  psycherosParts: Record<string, boolean>;
  entityCoreManifest?: Record<string, unknown>;
  entityCoreError?: string;
}

/** The entity's own part, built in memory except for its folders on disk. */
async function buildEntityPart(
  ctx: RouteContext,
  options: { skipEntityCore?: boolean },
): Promise<EntityBuild> {
  const sources: ZipSource[] = [];
  const counts: Record<string, number | string> = {};
  const psycherosParts: Record<string, boolean> = {};
  let entityCoreManifest: Record<string, unknown> | undefined;
  let entityCoreError: string | undefined;

  if (!options.skipEntityCore) {
    const core = await collectEntityCoreData(ctx);
    entityCoreManifest = core.manifest;
    entityCoreError = core.error;
    sources.push(...core.sources);
    if (entityCoreError) {
      console.error("[EntityData] entity-core export failed:", entityCoreError);
    }
  }

  // Conversations + messages
  const conversations = queryAll<
    {
      id: string;
      title: string | null;
      created_at: string;
      updated_at: string;
      source_type: string | null;
      source_server_id: string | null;
      source_server_name: string | null;
      source_channel_id: string | null;
      source_channel_name: string | null;
    }
  >(
    ctx,
    "SELECT id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name FROM conversations ORDER BY created_at",
  );
  const convMap = new Map<string, Array<Record<string, unknown>>>();
  for (const conv of conversations) convMap.set(conv.id, []);

  const messages = queryAll<Record<string, unknown>>(
    ctx,
    "SELECT id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, is_voice, edited_at, pulse_id, pulse_name, metadata, deleted_at, is_glitched FROM messages ORDER BY conversation_id, created_at",
  );
  for (const msg of messages) {
    const list = convMap.get(String(msg.conversation_id));
    if (list) {
      delete msg.conversation_id;
      list.push(msg);
    }
  }

  // A conversation keeps its kind (web, import, workspace, a Discord channel):
  // daily memory and chat search exclude workspace conversations, and the
  // gateway finds a channel's conversation by its server and channel ids.
  // A message keeps its deleted or glitch-flagged state.
  const conversationsJson = conversations.map((conv) => ({
    ...conv,
    messages: convMap.get(conv.id) || [],
  }));
  counts.conversations = conversations.length;
  counts.messages = messages.length;
  sources.push(jsonFile("psycheros/conversations.json", conversationsJson));

  // Lorebooks
  const lorebooks = queryAll<Record<string, unknown>>(
    ctx,
    "SELECT id, name, description, enabled, created_at, updated_at FROM lorebooks ORDER BY created_at",
  );
  const lorebookEntries = queryAll<Record<string, unknown>>(
    ctx,
    "SELECT * FROM lorebook_entries ORDER BY created_at",
  );
  sources.push(
    jsonFile(
      "psycheros/lorebooks.json",
      lorebooks.map((book) => ({
        ...book,
        entries: lorebookEntries.filter((entry) => entry.book_id === book.id),
      })),
    ),
  );
  counts.lorebooks = lorebooks.length;
  counts.lorebook_entries = lorebookEntries.length;

  // SELECT *, so the dump survives a column being added.
  const pulses = queryAll<Record<string, unknown>>(
    ctx,
    "SELECT * FROM pulses ORDER BY created_at",
  );
  sources.push(jsonFile("psycheros/pulses.json", pulses));
  counts.pulses = pulses.length;

  // Memory bookkeeping — the summary index and the ledger of which chats a
  // summary already covers. Without the ledger, the next boot's catch-up
  // re-summarizes every imported conversation and duplicates memories.
  const memorySummaries = queryAll<Record<string, unknown>>(
    ctx,
    "SELECT * FROM memory_summaries ORDER BY date",
  );
  sources.push(jsonFile("psycheros/memory-summaries.json", memorySummaries));
  const summarizedChats = queryAll<Record<string, unknown>>(
    ctx,
    "SELECT * FROM summarized_chats ORDER BY message_date",
  );
  sources.push(jsonFile("psycheros/summarized-chats.json", summarizedChats));

  // Anchor images: the rows, and the pictures further down.
  const anchorImages = queryAll<Record<string, unknown>>(
    ctx,
    "SELECT * FROM anchor_images ORDER BY created_at",
  );
  sources.push(jsonFile("psycheros/anchor-images.json", anchorImages));

  // Data Vault documents (all scopes)
  const vaultDocs = queryAll<
    {
      id: string;
      title: string;
      filename: string;
      file_path: string;
      scope: string | null;
    }
  >(ctx, "SELECT * FROM vault_documents ORDER BY created_at");
  const sanitizedDocs = [];
  for (const doc of vaultDocs) {
    // file_path may be absolute (seed/upload) or dataRoot-relative
    // (import). Legacy rows may hold a path from another machine or a
    // container (/app/...); those are remapped into this data root.
    const anchor = join(".psycheros", "vault", "documents", "");
    const idx = doc.file_path.indexOf(anchor);
    const fullPath = idx >= 0
      ? join(ctx.dataRoot, anchor, doc.file_path.slice(idx + anchor.length))
      : isAbsolute(doc.file_path)
      ? doc.file_path
      : join(ctx.dataRoot, doc.file_path);
    try {
      await Deno.stat(fullPath);
      sources.push({ name: `psycheros/vault/${doc.filename}`, path: fullPath });
    } catch {
      console.error(
        `[entity-data] Vault file missing during export, skipping: ${fullPath}`,
      );
    }
    // The stored path would leak a home directory and mean nothing on
    // another machine; emit the relative path the importer rebuilds.
    sanitizedDocs.push({
      ...doc,
      file_path: join(
        ".psycheros",
        "vault",
        "documents",
        doc.scope ?? "global",
        doc.filename,
      ),
    });
  }
  if (sanitizedDocs.length > 0) {
    sources.push(jsonFile("psycheros/vault-metadata.json", sanitizedDocs));
  }
  counts.vault_documents = vaultDocs.length;

  // Thumbnails: the light side of the image library. The fulls travel in
  // the media part, or stay with whatever library the operator keeps.
  const thumbs = await sourcesUnder(
    join(ctx.dataRoot, ".psycheros", "image-thumbs"),
    "psycheros/image-thumbs",
  );
  sources.push(...thumbs);
  counts.image_thumbs = thumbs.length;

  const plugins = await sourcesUnder(
    join(ctx.dataRoot, ".psycheros", "plugins"),
    "psycheros/plugins",
    (path) => !isPluginSecretFilename(path),
  );
  sources.push(...plugins);
  counts.plugin_files = plugins.length;

  // Skills: the entity's own procedures. The handbook is generated at every
  // start, so it would only add weight.
  const skills = await sourcesUnder(
    join(ctx.dataRoot, ".psycheros", "skills"),
    "psycheros/skills",
    (path) => !path.startsWith(`psycheros/skills/${HANDBOOK_SKILL_NAME}/`),
  );
  sources.push(...skills);
  counts.skill_files = skills.length;

  const anchors = await sourcesUnder(
    join(ctx.dataRoot, ".psycheros", "anchors"),
    "psycheros/anchors",
  );
  sources.push(...anchors);
  counts.anchor_files = anchors.length;

  const customTools = await sourcesUnder(
    join(ctx.dataRoot, ".psycheros", "custom-tools"),
    "psycheros/custom-tools",
  );
  sources.push(...customTools);
  counts.custom_tool_files = customTools.length;

  // What each conversation wears and where it is staged.
  let staging = false;
  try {
    const looks = queryAll<Record<string, unknown>>(
      ctx,
      "SELECT * FROM conversation_looks",
    );
    const scenes = queryAll<Record<string, unknown>>(
      ctx,
      "SELECT * FROM conversation_scenes",
    );
    sources.push(
      jsonFile("psycheros/conversation-staging.json", { looks, scenes }),
    );
    staging = true;
  } catch {
    // Tables missing on an older install — nothing to carry.
  }

  // A workspace question waiting on the person, so a restore does not drop it.
  let pendingQueries = false;
  try {
    const path = join(
      ctx.dataRoot,
      ".psycheros",
      "workspace-pending-queries.json",
    );
    await Deno.stat(path);
    sources.push({ name: "psycheros/workspace-pending-queries.json", path });
    pendingQueries = true;
  } catch { /* none ever enqueued */ }

  Object.assign(psycherosParts, {
    conversations: true,
    lorebooks: true,
    pulses: true,
    vault: true,
    images: true,
    plugins: true,
    anchors: true,
    chat_attachments: true,
    custom_tools: true,
    skills: true,
    conversation_staging: staging,
    workspace_pending_queries: pendingQueries,
  });

  return {
    sources,
    counts,
    psycherosParts,
    entityCoreManifest,
    entityCoreError,
  };
}

/**
 * entity-core's export through MCP, with one retry after a restart if the
 * first attempt fails. Its files become sources; its manifest is read and
 * not carried (this archive has its own).
 */
async function collectEntityCoreData(
  ctx: RouteContext,
): Promise<
  { sources: ZipSource[]; manifest?: Record<string, unknown>; error?: string }
> {
  const mcp = ctx.mcpClient;
  if (!mcp) {
    return {
      sources: [],
      error:
        "MCP is not enabled. Enable MCP to include entity-core data in exports.",
    };
  }
  const attempt = async (): Promise<
    { sources: ZipSource[]; manifest?: Record<string, unknown>; error?: string }
  > => {
    if (!mcp.isConnected()) {
      return { sources: [], error: "MCP is not connected" };
    }
    try {
      const result = await callMcpTool(mcp, "entity_export", {});
      if (!result) {
        return { sources: [], error: "entity_export returned no usable data" };
      }
      const parsed = JSON.parse(result);
      if (!parsed.success || !parsed.data) {
        return { sources: [], error: "entity_export returned no usable data" };
      }
      const coreZip = await JSZip.loadAsync(
        Uint8Array.from(atob(parsed.data), (c) => c.charCodeAt(0)),
      );
      const sources: ZipSource[] = [];
      let manifest: Record<string, unknown> | undefined;
      for (const [path, file] of Object.entries(coreZip.files)) {
        if (file.dir) continue;
        const bytes = await file.async("uint8array");
        if (path === "manifest.json") {
          manifest = JSON.parse(new TextDecoder().decode(bytes));
        } else sources.push({ name: path, bytes });
      }
      return { sources, manifest };
    } catch (err) {
      return {
        sources: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const first = await attempt();
  if (!first.error) return first;
  console.warn(
    "[EntityData] entity-core export failed, restarting MCP for retry:",
    first.error,
  );
  try {
    if (!await mcp.restart()) {
      return {
        sources: [],
        error:
          `entity-core unavailable: MCP restart failed (original error: ${first.error})`,
      };
    }
    const second = await attempt();
    if (!second.error) return second;
    return {
      sources: [],
      error: `entity-core unavailable after retry: ${second.error}`,
    };
  } catch (restartErr) {
    const msg = restartErr instanceof Error
      ? restartErr.message
      : String(restartErr);
    return {
      sources: [],
      error:
        `entity-core unavailable: MCP restart threw (${msg}; original error: ${first.error})`,
    };
  }
}

// =============================================================================
// The archive
// =============================================================================

export interface BundleExport {
  stream: ReadableStream<Uint8Array>;
  /** The entity-core error, when its data could not be collected. */
  entityCoreError?: string;
}

/** `name-export-entity+media+settings[-without-entity-core]-<stamp>.zip` */
export async function bundleFilename(
  ctx: RouteContext,
  parts: ExportParts,
  withoutEntityCore: boolean,
): Promise<string> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  let entityName = "entity";
  try {
    const raw = await Deno.readTextFile(
      join(ctx.dataRoot, ".psycheros/general-settings.json"),
    );
    const saved = JSON.parse(raw) as { entityName?: string };
    if (saved.entityName) {
      entityName = saved.entityName.toLowerCase().replace(/\s+/g, "-");
    }
  } catch { /* no name yet */ }
  const slug = partsSlug(parts) +
    (withoutEntityCore ? "-without-entity-core" : "");
  return `${entityName}-export-${slug}-${timestamp}.zip`;
}

/**
 * The archive as a stream. The entity part is built first — its counts go in
 * the manifest, which is the first entry — then every file is streamed.
 */
export async function exportBundle(
  ctx: RouteContext,
  parts: ExportParts,
  options: { skipEntityCore?: boolean } = {},
): Promise<BundleExport> {
  const sources: ZipSource[] = [];
  const counts: Record<string, number | string> = {};
  let entityCore: unknown = false;
  let entityCoreError: string | undefined;
  const psycheros: Record<string, boolean> = {};

  if (parts.entity) {
    const entity = await buildEntityPart(ctx, options);
    sources.push(...entity.sources);
    Object.assign(counts, entity.counts);
    Object.assign(psycheros, entity.psycherosParts);
    if (entity.entityCoreManifest) {
      entityCore = (entity.entityCoreManifest.parts as Record<string, unknown>)
        ?.entity_core ?? true;
    }
    entityCoreError = entity.entityCoreError;
  }

  if (parts.settings) {
    const settings = await settingsSources(ctx);
    sources.push(...settings);
    counts.settings_files = settings.length;
  }
  if (parts.media) {
    const media = await mediaSources(ctx);
    sources.push(...media);
    counts.media_files = media.length;
  }

  const manifest: Record<string, unknown> = {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    parts: {
      ...(parts.entity
        ? {
          entity_core: entityCore,
          ...(options.skipEntityCore ? { entity_core_skipped: true } : {}),
          psycheros,
        }
        : { psycheros: false, entity_core: false }),
      media: parts.media,
      settings: parts.settings,
    },
    counts,
  };
  if (entityCoreError && !options.skipEntityCore) {
    manifest.entity_core_error = entityCoreError;
  }

  return {
    stream: zipStoreStream([jsonFile("manifest.json", manifest), ...sources]),
    entityCoreError,
  };
}

/** What each part would hold right now. */
export async function measureParts(
  ctx: RouteContext,
): Promise<Record<ExportPart, PartMeasure>> {
  const [entity, media, settings] = await Promise.all([
    buildEntityPart(ctx, { skipEntityCore: true }).then((built) =>
      measure(built.sources)
    ),
    mediaSources(ctx).then(measure),
    settingsSources(ctx).then(measure),
  ]);
  return { entity, media, settings };
}
