/**
 * Entity Data Export & Import
 *
 * Orchestrates full export and import of entity data across both
 * entity-core (identity, memories, knowledge graph) and Psycheros
 * (conversations, lorebooks, vault, images).
 *
 * @module
 */

import JSZip from "jszip";
import { join } from "@std/path";
import { ensureDir } from "@std/fs";
import type { RouteContext } from "./routes.ts";
import type { MCPClient } from "../mcp-client/mod.ts";
import {
  generatedFullsDir,
  libraryRoot,
  loadImageLibrarySettings,
  uploadsFullsDir,
} from "../image-library/mod.ts";
import { invalidateLookCache, scanLooks } from "../avatar/looks.ts";
import { reloadConversationLooks } from "../avatar/settings-store.ts";
import { invalidateSceneCache, scanScenes } from "../stage/scenes.ts";
import { reloadConversationScenes } from "../stage/settings-store.ts";
import { openZipFile, zipDestination } from "../utils/zip-read.ts";
import { parseChatIds } from "../db/client.ts";

/**
 * Convert a Uint8Array to base64 without blowing the call stack.
 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Progress event emitted during entity data import.
 * Passed via the `onProgress` callback to `importEntityData()`.
 */
export interface ImportProgressEvent {
  phase: string;
  status: string;
  current?: number;
  total?: number;
}

export interface ImportResult {
  success: boolean;
  error?: string;
  details?: {
    psycheros: {
      conversations_restored?: number;
      messages_restored?: number;
      lorebooks_restored?: number;
      lorebook_entries_restored?: number;
      pulses_restored?: number;
      vault_documents_restored?: number;
      images_restored?: number;
      anchor_images_restored?: number;
      anchor_files_restored?: number;
      chat_attachment_files_restored?: number;
      image_thumbs_restored?: number;
      custom_tool_files_restored?: number;
      background_files_restored?: number;
      plugins_restored?: number;
      plugin_restart_required?: boolean;
      workspace_pending_queries_restored?: boolean;
      memory_summaries_restored?: number;
      summarized_chats_restored?: number;
      vault_search_reindexed?: number;
      chat_search_rebuild?: string;
      skill_files_restored?: number;
    };
    settings?: { files: number; backed_up: number; backup_dir: string };
    media?: { files: number; skipped: number };
    /** Settings were written: they are read at start, so a restart applies them. */
    restart_required?: boolean;
    entity_core?: {
      success: boolean;
      error?: string;
    };
    sync_pull?: boolean;
  };
}

/**
 * Helper: run a SELECT and return all rows.
 */
export function queryAll<T extends Record<string, unknown>>(
  ctx: RouteContext,
  sql: string,
): T[] {
  const db = ctx.db.getRawDb();
  const stmt = db.prepare(sql);
  const rows = stmt.all<T>();
  stmt.finalize();
  return rows;
}

/**
 * Helper: run a parameterized write statement.
 */
export function execSql(
  ctx: RouteContext,
  sql: string,
  params: (string | number | null | Uint8Array)[] = [],
): void {
  if (params.length === 0) {
    ctx.db.getRawDb().exec(sql);
  } else {
    ctx.db.getRawDb().exec(sql, params);
  }
}

function isSafeArchivePath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return normalized.length > 0 &&
    !normalized.startsWith("/") &&
    !normalized.split("/").some((part) => part === ".." || part === "");
}

/** Whether the archive holds a file under `prefix/`. (`zip.file(regex)`
 * answers with an empty array when nothing matches, which reads as "yes".) */
function hasEntriesUnder(zip: JSZip, prefix: string): boolean {
  return Object.keys(zip.files).some((name) => name.startsWith(`${prefix}/`));
}

/**
 * Detect a single top-level wrapper folder around the expected export
 * structure. Some Windows workflows (right-click → "Send to → Compressed
 * folder" on an extracted folder) and certain cloud-sync tools wrap exports
 * one level deep — `manifest.json` ends up at `<wrapper>/manifest.json`
 * instead of `/manifest.json`, and the importer's root-manifest lookup fails.
 * Detect and strip.
 *
 * Returns the wrapper prefix (e.g. `"export-folder/"`) when there is exactly
 * one top-level folder containing `manifest.json`, otherwise null.
 */
function detectWrapperPrefix(zip: JSZip): string | null {
  const entries = Object.entries(zip.files);
  // Any file at the root means the layout isn't wrapper-only.
  if (entries.some(([path, file]) => !file.dir && !path.includes("/"))) {
    return null;
  }
  const topLevel = new Set<string>();
  for (const [path, file] of entries) {
    if (file.dir) continue;
    const idx = path.indexOf("/");
    if (idx === -1) continue;
    topLevel.add(path.slice(0, idx + 1));
  }
  if (topLevel.size !== 1) return null;
  const prefix = [...topLevel][0];
  if (!zip.file(`${prefix}manifest.json`)) return null;
  return prefix;
}

/**
 * Strip a wrapper folder if one is detected, otherwise return the original
 * zip. Re-builds without the prefix so the rest of the importer can use
 * root-relative paths unchanged.
 */
async function unwrapSingletonFolder(zip: JSZip): Promise<JSZip> {
  const prefix = detectWrapperPrefix(zip);
  if (!prefix) return zip;
  console.log(
    `[entity-data] Wrapper folder "${prefix}" detected — stripping.`,
  );
  const cleaned = new JSZip();
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir || !path.startsWith(prefix)) continue;
    const content = await file.async("uint8array");
    cleaned.file(path.slice(prefix.length), content);
  }
  return cleaned;
}

/**
 * Import entity data from a zip file.
 *
 * Imports Psycheros data directly, and sends entity-core data
 * via MCP entity_import tool.
 */
export async function importEntityData(
  ctx: RouteContext,
  zipData: Uint8Array,
  onProgress?: (event: ImportProgressEvent) => Promise<void>,
): Promise<ImportResult> {
  const importStart = Date.now();

  // Helper to emit progress and yield to the event loop.
  const progress = async (event: ImportProgressEvent) => {
    if (onProgress) await onProgress(event);
  };
  // Yield to the event loop so /health and other endpoints stay responsive
  // during heavy synchronous SQLite operations.
  const yieldLoop = () => new Promise<void>((r) => setTimeout(r, 0));

  console.log(
    "[entity-data] Starting import, zip size:",
    (zipData.length / 1024 / 1024).toFixed(2),
    "MB",
  );
  try {
    const rawZip = await JSZip.loadAsync(zipData);
    const zip = await unwrapSingletonFolder(rawZip);
    console.log(
      "[entity-data] Zip parsed, file count:",
      Object.keys(zip.files).length,
    );

    // Validate manifest
    const manifestFile = zip.file("manifest.json");
    if (!manifestFile) {
      return {
        success: false,
        error: "Invalid export package: missing manifest.json",
      };
    }
    const manifest = JSON.parse(await manifestFile.async("string"));
    if (manifest.schema_version !== 1) {
      return {
        success: false,
        error: `Unsupported schema version: ${manifest.schema_version}`,
      };
    }

    await progress({ phase: "validate", status: "Package validated." });

    const details: ImportResult["details"] = {
      psycheros: {},
    };

    const psycherosParts = manifest.parts?.psycheros ?? {};
    const entityCoreParts = manifest.parts?.entity_core ?? {};

    // --- Import Psycheros data ---

    // Conversation rows first, messages after the pulses phase below.
    // messages.pulse_id carries an FK to pulses(id) (added by migration,
    // schema.ts), so pulse rows must land before any message that
    // references one — importing messages first failed every pulse-tagged
    // message with FOREIGN KEY constraint failed unless the destination DB
    // already happened to contain the zip's pulses.
    let conversations:
      | Array<{
        id: string;
        title: string | null;
        created_at: string;
        updated_at: string;
        source_type?: string | null;
        source_server_id?: string | null;
        source_server_name?: string | null;
        source_channel_id?: string | null;
        source_channel_name?: string | null;
        messages: Array<Record<string, unknown>>;
      }>
      | null = null;
    // Ids that will exist in conversations when this import finishes —
    // later phases (pulses, vault) FK-reference conversations(id) and use
    // this to null unresolvable refs instead of failing the insert.
    const convIds = new Set<string>();

    if (psycherosParts.conversations) {
      const convFile = zip.file("psycheros/conversations.json");
      if (convFile) {
        conversations = JSON.parse(
          await convFile.async("string"),
        ) as Array<{
          id: string;
          title: string | null;
          created_at: string;
          updated_at: string;
          source_type?: string | null;
          source_server_id?: string | null;
          source_server_name?: string | null;
          source_channel_id?: string | null;
          source_channel_name?: string | null;
          messages: Array<Record<string, unknown>>;
        }>;

        await progress({
          phase: "conversations",
          status: "Clearing existing conversations...",
          total: conversations.length,
        });
        await yieldLoop();

        // Clear existing (messages cascade via FK). memory_summaries first —
        // its delete cascades summarized_chats, both are restored together
        // from the export after the messages phase.
        execSql(ctx, "DELETE FROM lorebook_state");
        execSql(ctx, "DELETE FROM context_snapshots");
        execSql(ctx, "DELETE FROM turn_metrics");
        execSql(ctx, "DELETE FROM memory_summaries");
        execSql(ctx, "DELETE FROM summarized_chats");
        execSql(ctx, "DELETE FROM messages");
        execSql(ctx, "DELETE FROM conversations");

        for (const conv of conversations) {
          execSql(
            ctx,
            "INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
              conv.id,
              conv.title,
              conv.created_at,
              conv.updated_at,
              conv.source_type != null ? String(conv.source_type) : null,
              conv.source_server_id != null
                ? String(conv.source_server_id)
                : null,
              conv.source_server_name != null
                ? String(conv.source_server_name)
                : null,
              conv.source_channel_id != null
                ? String(conv.source_channel_id)
                : null,
              conv.source_channel_name != null
                ? String(conv.source_channel_name)
                : null,
            ],
          );
          convIds.add(conv.id);
        }

        details.psycheros.conversations_restored = conversations.length;
      }
    }

    // Zip without a conversations part (or without the file): resolve FK
    // guards against the destination's existing conversations instead.
    if (!conversations) {
      for (
        const r of queryAll<{ id: string }>(ctx, "SELECT id FROM conversations")
      ) {
        convIds.add(r.id);
      }
    }

    // Lorebooks
    if (psycherosParts.lorebooks) {
      const lorebooksFile = zip.file("psycheros/lorebooks.json");
      if (lorebooksFile) {
        const lorebooks = JSON.parse(
          await lorebooksFile.async("string"),
        ) as Array<
          Record<string, unknown> & { entries?: Array<Record<string, unknown>> }
        >;

        await progress({
          phase: "lorebooks",
          status: "Clearing existing lorebooks...",
          total: lorebooks.length,
        });
        await yieldLoop();

        execSql(ctx, "DELETE FROM lorebook_state");
        execSql(ctx, "DELETE FROM lorebook_entries");
        execSql(ctx, "DELETE FROM lorebooks");

        let entryTotal = 0;
        for (const lb of lorebooks) {
          const entries = lb.entries || [];
          // Remove entries from the lorebook object before insert
          const { entries: _entries, ...lbData } = lb;
          const d = lbData as Record<string, unknown>;

          execSql(
            ctx,
            "INSERT OR IGNORE INTO lorebooks (id, name, description, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            [
              String(d.id),
              String(d.name),
              d.description != null ? String(d.description) : null,
              Number(d.enabled ?? 1),
              String(d.created_at),
              String(d.updated_at),
            ],
          );

          for (const entry of entries) {
            const e = entry as Record<string, unknown>;
            execSql(
              ctx,
              `INSERT OR IGNORE INTO lorebook_entries
                (id, book_id, name, content, triggers, trigger_mode, case_sensitive,
                 sticky, sticky_duration, non_recursable, prevent_recursion,
                 re_trigger_resets_timer, enabled, priority, scan_depth, max_tokens,
                 created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                String(e.id),
                String(e.book_id),
                String(e.name),
                String(e.content),
                String(e.triggers),
                String(e.trigger_mode ?? "substring"),
                Number(e.case_sensitive ?? 0),
                Number(e.sticky ?? 0),
                Number(e.sticky_duration ?? 0),
                Number(e.non_recursable ?? 0),
                Number(e.prevent_recursion ?? 0),
                Number(e.re_trigger_resets_timer ?? 1),
                Number(e.enabled ?? 1),
                Number(e.priority ?? 0),
                Number(e.scan_depth ?? 5),
                Number(e.max_tokens ?? 0),
                String(e.created_at),
                String(e.updated_at),
              ],
            );
            entryTotal++;
          }
        }

        await progress({
          phase: "lorebooks",
          status: "Lorebooks imported.",
          current: lorebooks.length,
          total: lorebooks.length,
        });

        details.psycheros.lorebooks_restored = lorebooks.length;
        details.psycheros.lorebook_entries_restored = entryTotal;
      }
    }

    // Pulses — restore from psycheros/pulses.json. Column intersection
    // against the destination schema so old exports (missing newly-added
    // columns) and new exports (with columns the destination doesn't know)
    // both import cleanly. Missing columns fall back to schema defaults.
    //
    // Runs BEFORE the messages phase: messages.pulse_id carries an FK to
    // pulses(id), so pulse rows must exist before any pulse-tagged message.
    if (psycherosParts.pulses) {
      const pulsesFile = zip.file("psycheros/pulses.json");
      if (pulsesFile) {
        await progress({
          phase: "pulses",
          status: "Restoring pulses...",
        });
        const pulses = JSON.parse(await pulsesFile.async("string")) as Array<
          Record<string, unknown>
        >;

        // Overwrite semantics: clear destination pulses so removed pulses
        // don't linger. messages.pulse_id is ON DELETE SET NULL (and
        // messages are cleared anyway), so nothing can FK-fail here.
        execSql(ctx, "DELETE FROM pulses");

        if (pulses.length > 0) {
          // Intersect JSON keys with destination table columns so the
          // INSERT is robust to schema drift in either direction.
          const destCols = queryAll<{ name: string }>(
            ctx,
            "PRAGMA table_info(pulses)",
          ).map((r) => r.name);
          const jsonCols = Object.keys(pulses[0]);
          const commonCols = jsonCols.filter((c) => destCols.includes(c));

          if (commonCols.length > 0) {
            const placeholders = commonCols.map(() => "?").join(", ");
            const sql = `INSERT OR REPLACE INTO pulses (${
              commonCols.join(", ")
            }) VALUES (${placeholders})`;
            for (const p of pulses) {
              // pulses.conversation_id references conversations(id); a
              // zip whose pulse names a conversation missing from the
              // destination would FK-fail. Null unresolvable refs.
              if (
                p.conversation_id != null &&
                !convIds.has(String(p.conversation_id))
              ) {
                p.conversation_id = null;
              }
              execSql(
                ctx,
                sql,
                commonCols.map((c): string | number | null => {
                  const v = p[c];
                  if (v === null || v === undefined) return null;
                  if (typeof v === "number") return v;
                  if (typeof v === "string") return v;
                  // Arrays / objects must be stringified — pulses columns
                  // like chain_pulse_ids are TEXT in the schema.
                  return JSON.stringify(v);
                }),
              );
            }
          }
        }

        // Drop stale pulse schedules. The pulse engine registers every
        // pulse as schedule `pulse-<id>`; without this, schedules for
        // pulses that existed only in the destination linger and tick as
        // skipped no-ops forever. The `pulse-` prefix belongs exclusively
        // to the pulse engine — daemon-owned schedule ids never match.
        execSql(
          ctx,
          "DELETE FROM schedules WHERE id LIKE 'pulse-%'",
        );

        await progress({
          phase: "pulses",
          status: "Pulses imported.",
          current: pulses.length,
          total: pulses.length,
        });

        details.psycheros.pulses_restored = pulses.length;
      }
    }

    // Messages — after pulses (messages.pulse_id FKs pulses(id)) and after
    // conversation rows (messages.conversation_id FKs conversations(id)).
    // pulse_id values that don't resolve after the pulses phase are nulled
    // — pulse_name preserves the human-readable trace of which pulse it was.
    if (conversations) {
      await progress({
        phase: "messages",
        status: "Importing messages...",
        total: conversations.reduce((n, c) => n + c.messages.length, 0),
      });
      await yieldLoop();

      // Ids of pulses the destination DB now holds — used to null
      // pulse_id refs that point at pulses the zip didn't include.
      const pulseIds = new Set(
        queryAll<{ id: string }>(ctx, "SELECT id FROM pulses").map((r) => r.id),
      );

      let messageTotal = 0;
      for (let ci = 0; ci < conversations.length; ci++) {
        const conv = conversations[ci];

        for (const msg of conv.messages) {
          const m = msg as Record<string, unknown>;
          // Resolve is_voice: modern backups include the field; old
          // backups detect via [Voice Chat] prefix in content.
          const hasIsVoiceField = typeof m.is_voice === "number";
          const detectedVoice = hasIsVoiceField
            ? (m.is_voice as number)
            : (typeof m.content === "string" &&
                m.content.startsWith("[Voice Chat] ")
              ? 1
              : 0);
          const cleanContent = hasIsVoiceField
            ? String(m.content)
            : (detectedVoice === 1 && typeof m.content === "string"
              ? m.content.slice("[Voice Chat] ".length)
              : String(m.content));
          // Newer columns default to null on old exports — preserves
          // round-trip fidelity for fresh backups while keeping legacy
          // imports working without forcing a re-export.
          const pulseId = m.pulse_id != null && pulseIds.has(String(m.pulse_id))
            ? String(m.pulse_id)
            : null;
          execSql(
            ctx,
            `INSERT OR IGNORE INTO messages
              (id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, is_voice, edited_at, pulse_id, pulse_name, metadata, deleted_at, is_glitched)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              String(m.id),
              conv.id,
              String(m.role),
              cleanContent,
              m.reasoning_content != null ? String(m.reasoning_content) : null,
              m.tool_call_id != null ? String(m.tool_call_id) : null,
              m.tool_calls != null ? String(m.tool_calls) : null,
              String(m.created_at),
              detectedVoice,
              m.edited_at != null ? String(m.edited_at) : null,
              pulseId,
              m.pulse_name != null ? String(m.pulse_name) : null,
              m.metadata != null ? String(m.metadata) : null,
              m.deleted_at != null ? String(m.deleted_at) : null,
              m.is_glitched ? 1 : 0,
            ],
          );
          messageTotal++;
        }

        // Yield every 50 conversations to keep /health responsive
        if (ci > 0 && ci % 50 === 0) {
          await progress({
            phase: "messages",
            status: "Importing messages...",
            current: messageTotal,
            total: conversations.reduce((n, c) => n + c.messages.length, 0),
          });
          await yieldLoop();
        }
      }

      details.psycheros.messages_restored = messageTotal;
    }

    // What each conversation wears and where it is staged. Only rows whose
    // conversation came back are written (the tables key on it); a look or
    // scene that is not on this install yet composes to the default.
    {
      const stagingFile = zip.file("psycheros/conversation-staging.json");
      if (stagingFile) {
        try {
          const staging = JSON.parse(await stagingFile.async("string")) as {
            looks?: Array<Record<string, unknown>>;
            scenes?: Array<Record<string, unknown>>;
          };
          execSql(ctx, "DELETE FROM conversation_looks");
          execSql(ctx, "DELETE FROM conversation_scenes");
          for (const row of staging.looks ?? []) {
            if (!convIds.has(String(row.conversation_id))) continue;
            execSql(
              ctx,
              "INSERT OR REPLACE INTO conversation_looks (conversation_id, look_key, updated_at) VALUES (?, ?, ?)",
              [
                String(row.conversation_id),
                String(row.look_key),
                String(row.updated_at),
              ],
            );
          }
          for (const row of staging.scenes ?? []) {
            if (!convIds.has(String(row.conversation_id))) continue;
            execSql(
              ctx,
              "INSERT OR REPLACE INTO conversation_scenes (conversation_id, scene_key, variation, lighting_override, updated_at) VALUES (?, ?, ?, ?, ?)",
              [
                String(row.conversation_id),
                String(row.scene_key),
                row.variation != null ? String(row.variation) : null,
                row.lighting_override != null
                  ? String(row.lighting_override)
                  : null,
                String(row.updated_at),
              ],
            );
          }
          reloadConversationLooks();
          reloadConversationScenes();
        } catch (error) {
          console.warn(
            "[entity-data] conversation staging not restored:",
            error,
          );
        }
      }
    }

    // Memory bookkeeping — restore the summary index and the
    // already-summarized ledger as a pair (summarized_chats.summary_id FKs
    // memory_summaries, and foreign keys are enforced). The wipe above
    // cleared both; without this restore, boot-time catch-up sees every
    // imported conversation as unsummarized. Older exports don't carry
    // these files — skip cleanly so they still import.
    {
      const summariesFile = zip.file("psycheros/memory-summaries.json");
      const ledgerFile = zip.file("psycheros/summarized-chats.json");
      if (summariesFile && ledgerFile) {
        const summaries = JSON.parse(
          await summariesFile.async("string"),
        ) as Array<Record<string, unknown>>;
        for (const s of summaries) {
          execSql(
            ctx,
            `INSERT OR IGNORE INTO memory_summaries (id, date, granularity, file_path, chat_ids, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
              String(s.id),
              String(s.date),
              String(s.granularity),
              String(s.file_path ?? ""),
              JSON.stringify(parseChatIds(String(s.chat_ids ?? "[]"))),
              String(s.created_at ?? new Date().toISOString()),
            ],
          );
        }

        const ledger = JSON.parse(
          await ledgerFile.async("string"),
        ) as Array<Record<string, unknown>>;
        for (const row of ledger) {
          execSql(
            ctx,
            `INSERT OR IGNORE INTO summarized_chats (chat_id, message_date, summary_id, summarized_at)
             VALUES (?, ?, ?, ?)`,
            [
              String(row.chat_id),
              String(row.message_date),
              String(row.summary_id),
              String(row.summarized_at ?? new Date().toISOString()),
            ],
          );
        }

        details.psycheros.memory_summaries_restored = summaries.length;
        details.psycheros.summarized_chats_restored = ledger.length;
      }
    }

    // Vault documents (all scopes)
    if (psycherosParts.vault) {
      const vaultPrefix = "psycheros/vault/";

      await progress({
        phase: "vault",
        status: "Clearing existing vault documents...",
      });
      await yieldLoop();

      // Clear existing vault chunks and documents
      execSql(ctx, "DELETE FROM vault_chunks");
      execSql(ctx, "DELETE FROM vault_documents");

      // Read metadata if available (preserves scope, conversation_id, etc.)
      const metadataFile = zip.file("psycheros/vault-metadata.json");
      const metadata = metadataFile
        ? JSON.parse(await metadataFile.async("string")) as Array<
          Record<string, unknown>
        >
        : null;
      const metadataMap = metadata
        ? new Map(metadata.map((d) => [String(d.filename), d]))
        : null;

      // Ensure scope subdirectories exist
      const scopeDirs = new Set<string>();
      if (metadataMap) {
        for (const doc of metadataMap.values()) {
          scopeDirs.add(String(doc.scope ?? "global"));
        }
      } else {
        scopeDirs.add("global");
      }
      for (const scope of scopeDirs) {
        await ensureDir(
          join(ctx.dataRoot, ".psycheros", "vault", "documents", scope),
        );
      }

      // Pre-count the files the restore loop matches, so in-loop progress
      // events carry a real total — vault restores can run for minutes.
      let docTotal = 0;
      for (const [filename, file] of Object.entries(zip.files)) {
        if (file.dir || !filename.startsWith(vaultPrefix)) continue;
        const basename = filename.slice(vaultPrefix.length);
        if (!basename || basename.includes("/")) continue;
        // Skip metadata file
        if (basename === "vault-metadata.json") continue;
        docTotal++;
      }

      let docCount = 0;
      for (const [filename, file] of Object.entries(zip.files)) {
        if (file.dir || !filename.startsWith(vaultPrefix)) continue;
        const basename = filename.slice(vaultPrefix.length);
        if (!basename || basename.includes("/")) continue;
        // Skip metadata file
        if (basename === "vault-metadata.json") continue;

        const meta = metadataMap?.get(basename);
        const scope = meta ? String(meta.scope ?? "global") : "global";
        const scopeDir = join(
          ctx.dataRoot,
          ".psycheros",
          "vault",
          "documents",
          scope,
        );
        await ensureDir(scopeDir);

        const bytes = await file.async("uint8array");
        await Deno.writeFile(join(scopeDir, basename), bytes);

        if (meta) {
          // Restore with original metadata
          execSql(
            ctx,
            `INSERT INTO vault_documents
                (id, title, filename, file_type, scope, conversation_id, file_path, file_size, content_hash, chunk_count, source, enabled, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              String(meta.id ?? `vault-import-${docCount}`),
              String(meta.title ?? basename),
              String(meta.filename ?? basename),
              String(meta.file_type ?? "unknown"),
              scope,
              // vault_documents.conversation_id FKs conversations(id) —
              // null refs that won't resolve (e.g. chat-scoped doc whose
              // conversation didn't come along in this zip).
              meta.conversation_id && convIds.has(String(meta.conversation_id))
                ? String(meta.conversation_id)
                : null,
              join(".psycheros", "vault", "documents", scope, basename),
              bytes.length,
              String(meta.content_hash ?? ""),
              Number(meta.chunk_count ?? 0),
              String(meta.source ?? "upload"),
              Number(meta.enabled ?? 1),
              String(meta.created_at ?? new Date().toISOString()),
              String(meta.updated_at ?? new Date().toISOString()),
            ],
          );
        } else {
          // No metadata — insert with defaults
          const ext = basename.split(".").pop()?.toLowerCase() || "unknown";
          const id = `vault-import-${docCount}`;
          const title = basename.replace(/\.[^.]+$/, "").replace(
            /^vault_\d{4}-\d{2}-\d{2}_/,
            "",
          );
          const now = new Date().toISOString();

          execSql(
            ctx,
            `INSERT INTO vault_documents
                (id, title, filename, file_type, scope, file_path, file_size, content_hash, chunk_count, source, enabled, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, '', 0, 'upload', 1, ?, ?)`,
            [
              id,
              title,
              basename,
              ext,
              scope,
              join(".psycheros", "vault", "documents", scope, basename),
              bytes.length,
              now,
              now,
            ],
          );
        }

        docCount++;
        if (docCount % 50 === 0) {
          await progress({
            phase: "vault",
            status: "Restoring vault documents...",
            current: docCount,
            total: docTotal,
          });
          await yieldLoop();
        }
      }

      await progress({
        phase: "vault",
        status: "Vault documents restored.",
        current: docCount,
        total: docCount,
      });
      details.psycheros.vault_documents_restored = docCount;
    }

    // Images — legacy export layout (psycheros/images carried generated
    // FULLS). Fulls now live in the decoupled image library; restore them
    // there, renaming to the `_full` convention.
    if (psycherosParts.images) {
      const imagesPrefix = "psycheros/images/";
      const libSettings = await loadImageLibrarySettings(ctx.dataRoot);
      const generatedDir = generatedFullsDir(ctx.dataRoot, libSettings);
      await ensureDir(generatedDir);

      await progress({ phase: "images", status: "Restoring images..." });
      await yieldLoop();

      // Pre-count the matching files so in-loop progress carries a real total.
      let imgTotal = 0;
      for (const [filename, file] of Object.entries(zip.files)) {
        if (file.dir || !filename.startsWith(imagesPrefix)) continue;
        const basename = filename.slice(imagesPrefix.length);
        if (!basename || basename.includes("/")) continue;
        imgTotal++;
      }

      let imgCount = 0;
      for (const [filename, file] of Object.entries(zip.files)) {
        if (file.dir || !filename.startsWith(imagesPrefix)) continue;
        const basename = filename.slice(imagesPrefix.length);
        if (!basename || basename.includes("/")) continue;

        const bytes = await file.async("uint8array");
        const m = basename.match(/^(.+)(\.[^.]+)$/);
        const destName = m && !m[1].endsWith("_full")
          ? `${m[1]}_full${m[2]}`
          : basename;
        await Deno.writeFile(join(generatedDir, destName), bytes);
        imgCount++;
        if (imgCount % 50 === 0) {
          await progress({
            phase: "images",
            status: "Restoring images...",
            current: imgCount,
            total: imgTotal,
          });
          await yieldLoop();
        }
      }

      await progress({
        phase: "images",
        status: "Images restored.",
        current: imgCount,
        total: imgCount,
      });
      details.psycheros.images_restored = imgCount;
    }

    // Anchor images
    {
      const anchorFile = zip.file("psycheros/anchor-images.json");
      if (anchorFile) {
        await progress({
          phase: "anchors",
          status: "Restoring anchor images...",
        });
        const anchors = JSON.parse(await anchorFile.async("string")) as Array<
          Record<string, unknown>
        >;

        execSql(ctx, "DELETE FROM anchor_images");

        for (const anchor of anchors) {
          const a = anchor as Record<string, unknown>;
          execSql(
            ctx,
            "INSERT OR IGNORE INTO anchor_images (id, label, description, filename, file_size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            [
              String(a.id),
              String(a.label),
              String(a.description ?? ""),
              String(a.filename),
              Number(a.file_size),
              String(a.created_at),
            ],
          );
        }

        details.psycheros.anchor_images_restored = anchors.length;
      }
    }

    if (psycherosParts.plugins) {
      const pluginsPrefix = "psycheros/plugins/";
      const pluginsDir = join(ctx.dataRoot, ".psycheros", "plugins");
      await progress({
        phase: "plugins",
        status: "Restoring trusted local plugins...",
      });
      await Deno.remove(pluginsDir, { recursive: true }).catch((error) => {
        if (!(error instanceof Deno.errors.NotFound)) throw error;
      });
      await ensureDir(pluginsDir);

      let pluginFileCount = 0;
      for (const [filename, file] of Object.entries(zip.files)) {
        if (file.dir || !filename.startsWith(pluginsPrefix)) continue;
        const relative = filename.slice(pluginsPrefix.length);
        if (!isSafeArchivePath(relative)) {
          return {
            success: false,
            error: `Invalid plugin archive path: ${filename}`,
          };
        }
        const destination = join(pluginsDir, ...relative.split("/"));
        await ensureDir(join(destination, ".."));
        await Deno.writeFile(destination, await file.async("uint8array"));
        pluginFileCount++;
      }
      details.psycheros.plugins_restored = pluginFileCount;
      details.psycheros.plugin_restart_required = pluginFileCount > 0;
    }

    // Restore binary directories that previously weren't included in the
    // export. Each is optional in the zip — old exports without these
    // entries import cleanly, the destination dir is just left empty.
    const restoreBinaryDirRaw = async (
      zipPrefix: string,
      destSubpath: string[],
      detailKey: "image_thumbs_restored",
    ): Promise<void> => {
      if (!hasEntriesUnder(zip, zipPrefix)) return;
      const destDir = join(ctx.dataRoot, ".psycheros", ...destSubpath);
      await ensureDir(destDir);
      let count = 0;
      for (const [filename, file] of Object.entries(zip.files)) {
        if (file.dir || !filename.startsWith(zipPrefix + "/")) continue;
        const relative = filename.slice(zipPrefix.length + 1);
        if (!relative || !isSafeArchivePath(relative)) continue;
        const destination = join(destDir, ...relative.split("/"));
        await ensureDir(join(destination, ".."));
        await Deno.writeFile(destination, await file.async("uint8array"));
        count++;
      }
      details.psycheros[detailKey] = count;
    };
    const restoreBinaryDir = async (
      zipPrefix: string,
      destSubpath: string[],
      detailKey:
        | "anchor_files_restored"
        | "custom_tool_files_restored"
        | "background_files_restored",
    ): Promise<void> => {
      if (!hasEntriesUnder(zip, zipPrefix)) return;
      const destDir = join(ctx.dataRoot, ".psycheros", ...destSubpath);
      await Deno.remove(destDir, { recursive: true }).catch((error) => {
        if (!(error instanceof Deno.errors.NotFound)) throw error;
      });
      await ensureDir(destDir);

      let count = 0;
      for (const [filename, file] of Object.entries(zip.files)) {
        if (file.dir || !filename.startsWith(zipPrefix + "/")) continue;
        const relative = filename.slice(zipPrefix.length + 1);
        if (!relative || !isSafeArchivePath(relative)) continue;
        const destination = join(destDir, ...relative.split("/"));
        await ensureDir(join(destination, ".."));
        await Deno.writeFile(destination, await file.async("uint8array"));
        count++;
      }
      details.psycheros[detailKey] = count;
    };

    await restoreBinaryDir(
      "psycheros/anchors",
      ["anchors"],
      "anchor_files_restored",
    );
    // Legacy chat-attachment fulls → the library's uploads dir. (New
    // exports carry no attachment fulls — thumbs pair by filename against
    // whatever library the operator kept.)
    {
      const prefix = "psycheros/chat-attachments";
      if (hasEntriesUnder(zip, prefix)) {
        const libSettings = await loadImageLibrarySettings(ctx.dataRoot);
        const destDir = uploadsFullsDir(ctx.dataRoot, libSettings);
        await ensureDir(destDir);
        let count = 0;
        for (const [filename, file] of Object.entries(zip.files)) {
          if (file.dir || !filename.startsWith(prefix + "/")) continue;
          const relative = filename.slice(prefix.length + 1);
          if (!relative || !isSafeArchivePath(relative)) continue;
          const destination = join(destDir, ...relative.split("/"));
          await ensureDir(join(destination, ".."));
          await Deno.writeFile(destination, await file.async("uint8array"));
          count++;
        }
        details.psycheros.chat_attachment_files_restored = count;
      }
    }
    // Skills — the entity's own procedures. The handbook is written fresh at
    // every start and is not in the archive; a skill that is comes back whole.
    {
      const prefix = "psycheros/skills/";
      let restored = 0;
      for (const [name, file] of Object.entries(zip.files)) {
        if (file.dir || !name.startsWith(prefix)) continue;
        const relative = name.slice(prefix.length);
        if (!relative || !isSafeArchivePath(relative)) continue;
        const destination = join(
          ctx.dataRoot,
          ".psycheros",
          "skills",
          relative,
        );
        await ensureDir(join(destination, ".."));
        await Deno.writeFile(destination, await file.async("uint8array"));
        restored++;
      }
      if (restored > 0) details.psycheros.skill_files_restored = restored;
    }
    // New-export thumbnails — the light side, always under .psycheros.
    await restoreBinaryDirRaw("psycheros/image-thumbs", [
      "image-thumbs",
    ], "image_thumbs_restored");
    await restoreBinaryDir(
      "psycheros/custom-tools",
      ["custom-tools"],
      "custom_tool_files_restored",
    );
    await restoreBinaryDir(
      "psycheros/backgrounds",
      ["backgrounds"],
      "background_files_restored",
    );

    // Restore workspace-pending-queries.json (single file, not a directory).
    // Per plan §14: persists in-flight ask_origin_conversation / ask_user
    // questions across backup/restore. Without this, restoring from backup
    // silently drops any pending query, and the FAB `!` recovery path
    // surfaces nothing.
    const pendingQueriesFile = zip.file(
      "psycheros/workspace-pending-queries.json",
    );
    if (pendingQueriesFile) {
      try {
        const bytes = await pendingQueriesFile.async("uint8array");
        const destPath = join(
          ctx.dataRoot,
          ".psycheros",
          "workspace-pending-queries.json",
        );
        await ensureDir(join(destPath, ".."));
        await Deno.writeFile(destPath, bytes);
        details.psycheros.workspace_pending_queries_restored = true;
      } catch (err) {
        console.error(
          "[entity-data] failed to restore workspace-pending-queries.json:",
          err instanceof Error ? err.message : err,
        );
        details.psycheros.workspace_pending_queries_restored = false;
      }
    } else {
      details.psycheros.workspace_pending_queries_restored = false;
    }

    // --- Import entity-core data via MCP ---
    if (entityCoreParts && ctx.mcpClient?.isConnected()) {
      await progress({
        phase: "entity-core",
        status: "Importing entity-core data (identity, memories, graph)...",
      });
      await yieldLoop();
      console.log("[entity-data] Importing entity-core data via MCP…");
      try {
        // Re-zip only the entity-core portion
        const coreZip = new JSZip();
        for (const [path, file] of Object.entries(zip.files)) {
          if (file.dir || !path.startsWith("entity-core/")) continue;
          const content = await file.async("uint8array");
          coreZip.file(path, content);
        }

        // Re-add manifest with only entity-core parts
        const coreManifest = {
          schema_version: 1,
          exported_at: manifest.exported_at,
          parts: { entity_core: entityCoreParts },
          counts: (() => {
            const counts: Record<string, unknown> = {};
            if (manifest.counts) {
              for (const [key, val] of Object.entries(manifest.counts)) {
                if (
                  [
                    "identity_files",
                    "memory_entries",
                    "graph_nodes",
                    "graph_edges",
                  ].includes(key)
                ) {
                  counts[key] = val;
                }
              }
            }
            return counts;
          })(),
        };
        coreZip.file("manifest.json", JSON.stringify(coreManifest, null, 2));

        const coreZipBytes = await coreZip.generateAsync({
          type: "uint8array",
        });
        const base64 = uint8ArrayToBase64(coreZipBytes);
        console.log(
          "[entity-data] Entity-core zip prepared,",
          (coreZipBytes.length / 1024).toFixed(0),
          "KB — calling entity_import…",
        );

        const result = await callMcpTool(ctx.mcpClient, "entity_import", {
          data: base64,
          mode: "overwrite",
        });

        console.log(
          "[entity-data] entity_import returned:",
          result ? "ok" : "null",
        );

        if (result) {
          const parsed = JSON.parse(result);
          details.entity_core = {
            success: parsed.success !== false,
            error: parsed.error,
          };
        } else {
          details.entity_core = {
            success: false,
            error: "No response from entity_import",
          };
        }
      } catch (error) {
        console.error("[entity-data] entity_import failed:", error);
        details.entity_core = {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    } else if (entityCoreParts && !ctx.mcpClient?.isConnected()) {
      details.entity_core = {
        success: false,
        error:
          "MCP not connected — import entity-core data separately while MCP is active",
      };
    }

    // --- Post-import: sync pull to update local identity files ---
    // The entity_import handler already closes/reopens DB connections, so the
    // entity-core process is in a consistent state. Try a pull first (no restart).
    // Only restart as a fallback if the pull fails.
    if (details.entity_core?.success && ctx.mcpClient?.isConnected()) {
      let pullSucceeded = false;

      await progress({
        phase: "sync",
        status: "Syncing identity data...",
      });
      console.log("[entity-data] Running post-import sync pull…");
      try {
        await ctx.mcpClient.pull();
        pullSucceeded = true;
        details.sync_pull = true;
      } catch (error) {
        console.error("[entity-data] Post-import pull failed:", error);
      }

      // Pull failed — restart MCP and retry
      if (!pullSucceeded && ctx.mcpClient) {
        await progress({
          phase: "restart",
          status: "Restarting entity-core before retrying sync...",
        });
        await yieldLoop();
        console.log(
          "[entity-data] Pull failed, restarting MCP for clean state…",
        );
        try {
          await ctx.mcpClient.restart();
        } catch (error) {
          console.error("[entity-data] MCP restart failed:", error);
        }

        if (ctx.mcpClient.isConnected()) {
          await progress({
            phase: "sync",
            status: "Syncing identity data (retry)...",
          });
          console.log("[entity-data] Retrying sync pull after restart…");
          try {
            await ctx.mcpClient.pull();
            details.sync_pull = true;
          } catch {
            details.sync_pull = false;
          }
        }
      }
    }

    // Clear the search indexes that described the previous data. The two
    // passes below rebuild them for what was restored.
    await progress({
      phase: "cleanup",
      status: "Clearing stale search indexes...",
    });
    await yieldLoop();
    try {
      execSql(ctx, "DELETE FROM memory_chunks");
      execSql(ctx, "DELETE FROM message_embeddings");
    } catch {
      // Tables may not exist in older installs
    }

    // Clear vector virtual tables
    try {
      execSql(ctx, "DELETE FROM vec_memory_chunks");
      execSql(ctx, "DELETE FROM vec_messages");
    } catch {
      // Virtual tables may not be loaded
    }

    // Vault documents come back without their chunk rows. The pass that
    // re-indexes any document missing them runs here, so the vault is
    // searchable the moment the import ends rather than at the next start.
    if (ctx.vaultManager) {
      await progress({
        phase: "cleanup",
        status: "Re-indexing vault documents for search...",
      });
      await yieldLoop();
      details.psycheros.vault_search_reindexed = await ctx.vaultManager
        .healMissingChunks();
    }
    // Chat search is rebuilt in the background — this request has run long
    // enough — by the pass that indexes every message with no embedding.
    if (ctx.chatRAG) {
      details.psycheros.chat_search_rebuild = "running in the background";
      ctx.chatRAG.indexMissing().then((result) => {
        console.log(
          `[entity-data] chat search after the import: ${result.indexed} messages indexed, ${result.failed} failed`,
        );
      }).catch(() => {});
    }

    console.log(
      "[entity-data] Import complete in",
      (Date.now() - importStart) / 1000,
      "s",
    );
    return { success: true, details };
  } catch (error) {
    console.error("[entity-data] Import failed:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** The one folder a Windows "Send to → compressed folder" wraps an export in. */
function archivePrefix(names: string[]): string {
  if (names.includes("manifest.json")) return "";
  const firsts = new Set(names.map((name) => name.split("/", 1)[0]));
  if (firsts.size === 1 && names.includes(`${[...firsts][0]}/manifest.json`)) {
    return `${[...firsts][0]}/`;
  }
  return "";
}

/**
 * Restore an archive made by the parts export — or an older single-part one,
 * which is the entity part alone. `src/server/entity-export.ts` writes them.
 *
 * Settings go first: they say where the media belongs (the image library's
 * folder is a setting), and each file they replace is copied aside under
 * `.psycheros/backups/settings-<stamp>/` first. Media streams straight from
 * the archive to where the install keeps it, as a merge: a file with the same
 * name is replaced, anything else stays. The entity part is handed to
 * `importEntityData` from an archive of just those entries.
 */
export async function importBundle(
  ctx: RouteContext,
  zipPath: string,
  onProgress?: (event: ImportProgressEvent) => Promise<void>,
): Promise<ImportResult> {
  const progress = async (event: ImportProgressEvent) => {
    if (onProgress) await onProgress(event);
  };
  const zip = await openZipFile(zipPath);
  try {
    const prefix = archivePrefix(zip.entries.map((entry) => entry.name));
    const manifestEntry = zip.entries.find((entry) =>
      entry.name === `${prefix}manifest.json`
    );
    if (!manifestEntry) {
      throw new Error("missing manifest.json — this is not an entity export");
    }
    const manifest = JSON.parse(
      new TextDecoder().decode(await zip.read(manifestEntry)),
    ) as { schema_version?: number };
    if (manifest.schema_version !== 1) {
      throw new Error(`Unsupported schema version: ${manifest.schema_version}`);
    }
    const under = (part: string) =>
      zip.entries.filter((entry) => entry.name.startsWith(`${prefix}${part}/`));
    const settingsEntries = under("settings");
    const mediaEntries = under("media");
    const entityEntries = zip.entries.filter((entry) =>
      entry.name.startsWith(`${prefix}psycheros/`) ||
      entry.name.startsWith(`${prefix}entity-core/`)
    );

    let settings: NonNullable<ImportResult["details"]>["settings"] | undefined;
    if (settingsEntries.length > 0) {
      await progress({
        phase: "settings",
        status: "Restoring settings...",
        total: settingsEntries.length,
      });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupRoot = join(
        ctx.dataRoot,
        ".psycheros",
        "backups",
        `settings-${stamp}`,
      );
      let files = 0;
      let backedUp = 0;
      for (const entry of settingsEntries) {
        const relative = entry.name.slice(prefix.length + "settings/".length);
        if (
          !relative.startsWith(".psycheros/") || !isSafeArchivePath(relative)
        ) {
          continue;
        }
        const destination = zipDestination(ctx.dataRoot, relative);
        try {
          await Deno.stat(destination);
          const backup = join(backupRoot, relative);
          await ensureDir(join(backup, ".."));
          await Deno.copyFile(destination, backup);
          backedUp++;
        } catch (error) {
          if (!(error instanceof Deno.errors.NotFound)) throw error;
        }
        await zip.extract(entry, destination);
        files++;
        await progress({
          phase: "settings",
          status: "Restoring settings...",
          current: files,
          total: settingsEntries.length,
        });
      }
      settings = { files, backed_up: backedUp, backup_dir: backupRoot };
    }

    let media: NonNullable<ImportResult["details"]>["media"] | undefined;
    if (mediaEntries.length > 0) {
      await progress({
        phase: "media",
        status: "Restoring pictures, looks, scenes and clips...",
        total: mediaEntries.length,
      });
      // Where this install keeps its library right now, after the settings.
      const library = libraryRoot(
        ctx.dataRoot,
        await loadImageLibrarySettings(ctx.dataRoot),
      );
      let files = 0;
      let skipped = 0;
      for (const entry of mediaEntries) {
        const relative = entry.name.slice(prefix.length + "media/".length);
        let destination: string;
        if (relative.startsWith("image-library/")) {
          destination = zipDestination(
            library,
            relative.slice("image-library/".length),
          );
        } else if (relative.startsWith(".psycheros/")) {
          destination = zipDestination(ctx.dataRoot, relative);
        } else {
          skipped++;
          continue;
        }
        await zip.extract(entry, destination);
        files++;
        if (files % 50 === 0 || files === mediaEntries.length) {
          await progress({
            phase: "media",
            status: "Restoring pictures, looks, scenes and clips...",
            current: files,
            total: mediaEntries.length,
          });
        }
      }
      // The avatar and stage keep what is on disk in a cache; it was just
      // changed underneath them.
      invalidateLookCache();
      await scanLooks(ctx.dataRoot);
      invalidateSceneCache();
      await scanScenes(ctx.dataRoot);
      media = { files, skipped };
    }

    if (entityEntries.length === 0) {
      return {
        success: true,
        details: {
          psycheros: {},
          settings,
          media,
          ...(settings ? { restart_required: true } : {}),
        },
      };
    }

    // The entity part goes through the entity import, from an archive of
    // just those entries with the manifest it was written with.
    const entityZip = new JSZip();
    entityZip.file("manifest.json", await zip.read(manifestEntry));
    for (const entry of entityEntries) {
      entityZip.file(entry.name.slice(prefix.length), await zip.read(entry));
    }
    const entityBytes = await entityZip.generateAsync({
      type: "uint8array",
      compression: "STORE",
    });
    const result = await importEntityData(ctx, entityBytes, onProgress);
    if (result.details) {
      result.details.settings = settings;
      result.details.media = media;
      if (settings) result.details.restart_required = true;
    }
    return result;
  } finally {
    zip.close();
  }
}

/**
 * Call an MCP tool and return the text content of the first result block.
 */
export async function callMcpTool(
  client: MCPClient,
  name: string,
  args: Record<string, unknown>,
): Promise<string | null> {
  const internalClient = (client as unknown as {
    client: {
      callTool: (
        opts: { name: string; arguments: Record<string, unknown> },
      ) => Promise<unknown>;
    };
  }).client;
  if (!internalClient) return null;

  const result = await internalClient.callTool({ name, arguments: args });
  if (!result || typeof result !== "object") return null;

  const r = result as Record<string, unknown>;
  if (!r.content || !Array.isArray(r.content)) return null;

  const firstBlock = r.content[0] as Record<string, unknown> | undefined;
  if (firstBlock?.type === "text" && typeof firstBlock.text === "string") {
    return firstBlock.text;
  }

  return null;
}
