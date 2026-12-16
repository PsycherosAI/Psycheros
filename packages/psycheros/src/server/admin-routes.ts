/**
 * Admin Panel Routes
 *
 * Route handlers for the admin/debug panel.
 * Fragment routes return HTML partials for HTMX; API routes return JSON.
 *
 * @module
 */

import { join } from "@std/path";
import { Database } from "@db/sqlite";
import type { RouteContext } from "./routes.ts";
import {
  DEFAULT_CUTOFF_HOUR,
  getTimezoneModifier,
} from "../memory/date-utils.ts";
import { getDisplayTimezone } from "../pulse/timezone.ts";
import {
  getLogComponents,
  getLogLevelCounts,
  type LogLevel,
  queryLogs,
} from "./logger.ts";
import { collectDiagnostics } from "./diagnostics.ts";
import type { Scheduler } from "../scheduler/mod.ts";
import {
  buildAdminJobsViewModel,
  renderAdminActions,
  renderAdminDiagnostics,
  renderAdminEntityData,
  renderAdminHub,
  renderAdminJobRows,
  renderAdminJobs,
  renderAdminLogs,
  renderLogEntries,
} from "./admin-templates.ts";
import { getActiveProfile } from "../llm/settings.ts";
import { importBundle, type ImportProgressEvent } from "./entity-data.ts";
import {
  bundleFilename,
  EXPORT_PARTS,
  exportBundle,
  type ExportParts,
  measureParts,
} from "./entity-export.ts";
import { getEmbedder } from "../rag/embedder.ts";
import { serializeVector } from "../db/vector.ts";

const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8" };
const JSON_HEADERS = { "Content-Type": "application/json" };
const VALID_LEVELS = new Set<LogLevel>(["debug", "info", "warn", "error"]);

/** `<entity>-<kind>-<timestamp>.zip` — the entity's name when one is set. */
/**
 * GET /fragments/admin — Admin hub with sub-navigation.
 */
export function handleAdminFragment(_ctx: RouteContext): Response {
  return new Response(renderAdminHub(), { headers: HTML_HEADERS });
}

/**
 * GET /fragments/admin/logs — Log viewer fragment.
 * Renders the shell with filter controls and initial log data.
 */
export function handleAdminLogsFragment(_ctx: RouteContext): Response {
  const entries = queryLogs({ limit: 100 });
  const components = getLogComponents();
  return new Response(renderAdminLogs(entries, components), {
    headers: HTML_HEADERS,
  });
}

/**
 * GET /fragments/admin/diagnostics — Diagnostics dashboard fragment.
 */
export async function handleAdminDiagnosticsFragment(
  ctx: RouteContext,
): Promise<Response> {
  const snapshot = await collectDiagnostics(ctx);
  return new Response(renderAdminDiagnostics(snapshot), {
    headers: HTML_HEADERS,
  });
}

/**
 * GET /api/admin/logs — JSON log entries with optional filtering.
 * Query params: level, component, limit, since
 */
export function handleAdminLogsAPI(_ctx: RouteContext, url: URL): Response {
  const rawLevel = url.searchParams.get("level");
  const level: LogLevel | undefined =
    rawLevel && VALID_LEVELS.has(rawLevel as LogLevel)
      ? rawLevel as LogLevel
      : undefined;
  const component = url.searchParams.get("component");
  const limit = parseInt(url.searchParams.get("limit") || "100");
  const since = url.searchParams.get("since");

  const entries = queryLogs({
    level,
    component: component || undefined,
    limit: isNaN(limit) ? 100 : limit,
    since: since || undefined,
  });

  return new Response(
    JSON.stringify({ entries, counts: getLogLevelCounts() }),
    {
      headers: JSON_HEADERS,
    },
  );
}

/**
 * GET /api/admin/logs/entries — HTML partial of log entries only.
 * Used by HTMX to refresh just the log list without the filter controls.
 * Query params: level, component, limit, since
 */
export function handleAdminLogEntriesAPI(
  _ctx: RouteContext,
  url: URL,
): Response {
  const rawLevel = url.searchParams.get("level");
  const level: LogLevel | undefined =
    rawLevel && VALID_LEVELS.has(rawLevel as LogLevel)
      ? rawLevel as LogLevel
      : undefined;
  const component = url.searchParams.get("component");
  const limit = parseInt(url.searchParams.get("limit") || "100");
  const since = url.searchParams.get("since");

  const entries = queryLogs({
    level,
    component: component || undefined,
    limit: isNaN(limit) ? 100 : limit,
    since: since || undefined,
  });

  return new Response(renderLogEntries(entries), { headers: HTML_HEADERS });
}

/**
 * GET /api/admin/diagnostics — JSON diagnostics snapshot.
 */
export async function handleAdminDiagnosticsAPI(
  ctx: RouteContext,
): Promise<Response> {
  const snapshot = await collectDiagnostics(ctx);
  return new Response(JSON.stringify(snapshot), { headers: JSON_HEADERS });
}

/**
 * GET /fragments/admin/jobs — Scheduled jobs dashboard fragment.
 * Reads from the durable scheduler — schedules + derived run stats.
 */
export function handleAdminJobsFragment(ctx: RouteContext): Response {
  const jobs = ctx.scheduler ? buildAdminJobsViewModel(ctx.scheduler) : [];
  return new Response(renderAdminJobs(jobs), { headers: HTML_HEADERS });
}

/**
 * GET /api/admin/jobs/rows — HTML partial of job table rows only.
 */
export function handleAdminJobRowsFragment(ctx: RouteContext): Response {
  const jobs = ctx.scheduler ? buildAdminJobsViewModel(ctx.scheduler) : [];
  return new Response(renderAdminJobRows(jobs), { headers: HTML_HEADERS });
}

/**
 * GET /api/admin/jobs — JSON scheduled jobs status.
 */
export function handleAdminJobsAPI(ctx: RouteContext): Response {
  const jobs = ctx.scheduler ? buildAdminJobsViewModel(ctx.scheduler) : [];
  return new Response(JSON.stringify({ jobs }), { headers: JSON_HEADERS });
}

/**
 * POST /api/admin/jobs/:id/trigger — Manually fire a scheduled job by
 * enqueuing a one-shot job_run for the schedule's handler. The scheduler
 * picks it up on the next tick (within ~5 seconds).
 */
export function handleAdminJobTriggerAPI(
  ctx: RouteContext,
  scheduleId: string,
): Response {
  const scheduler: Scheduler | undefined = ctx.scheduler;
  if (!scheduler) {
    return new Response(renderAdminJobRows([]), { headers: HTML_HEADERS });
  }
  const schedule = scheduler.getSchedule(scheduleId);
  if (schedule) {
    scheduler.enqueue({
      handler: schedule.handler,
      payload: schedule.payload,
      maxAttempts: 1,
    });
    scheduler.nudge();
  }
  const jobs = buildAdminJobsViewModel(scheduler);
  return new Response(renderAdminJobRows(jobs), { headers: HTML_HEADERS });
}

/**
 * GET /fragments/admin/actions — Actions panel fragment.
 */
export function handleAdminActionsFragment(_ctx: RouteContext): Response {
  return new Response(renderAdminActions(), { headers: HTML_HEADERS });
}

/**
 * POST /api/admin/actions/batch-populate — Run the batch-populate-graph script.
 * Accepts JSON body with { days, granularity, dryRun, verbose }.
 * Spawns the entity-core script as a subprocess and streams output.
 */
export async function handleAdminBatchPopulate(
  _ctx: RouteContext,
  body: Record<string, unknown>,
): Promise<Response> {
  const days = typeof body.days === "number" ? body.days : 30;
  const granularity = typeof body.granularity === "string"
    ? body.granularity
    : "daily";
  const dryRun = body.dryRun === true;
  const verbose = body.verbose === true;

  const entityCoreRoot = Deno.env.get("PSYCHEROS_ENTITY_CORE_PATH") ||
    join(_ctx.projectRoot, "..", "entity-core");

  const profileSettings = _ctx.getLLMProfileSettings();
  const activeProfile = getActiveProfile(profileSettings);

  const args = [
    "run",
    "-A",
    `${entityCoreRoot}/scripts/batch-populate-graph.ts`,
    `--days`,
    String(days),
    `--granularity`,
    granularity,
  ];
  if (dryRun) args.push("--dry-run");
  if (verbose) args.push("--verbose");

  try {
    const cmd = new Deno.Command("deno", {
      args,
      env: {
        ...Deno.env.toObject(),
        ENTITY_CORE_DATA_DIR: Deno.env.get("PSYCHEROS_ENTITY_CORE_DATA_DIR") ||
          `${entityCoreRoot}/data`,
        ENTITY_CORE_LLM_API_KEY: Deno.env.get("ENTITY_CORE_LLM_API_KEY") ||
          activeProfile?.apiKey || Deno.env.get("ZAI_API_KEY") || "",
        ENTITY_CORE_LLM_BASE_URL: Deno.env.get("ENTITY_CORE_LLM_BASE_URL") ||
          activeProfile?.baseUrl || Deno.env.get("ZAI_BASE_URL") || "",
        ENTITY_CORE_LLM_MODEL: Deno.env.get("ENTITY_CORE_LLM_MODEL") ||
          activeProfile?.model || Deno.env.get("ZAI_MODEL") || "",
        ZAI_API_KEY: Deno.env.get("ZAI_API_KEY") || "",
        ZAI_BASE_URL: Deno.env.get("ZAI_BASE_URL") || "",
        ZAI_MODEL: Deno.env.get("ZAI_MODEL") || "",
      },
      stdout: "piped",
      stderr: "piped",
    });

    const process = cmd.spawn();
    const [stdout, stderr] = await Promise.all([
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ]);
    const status = await process.status;

    const output = stdout + (stderr ? `\n--- stderr ---\n${stderr}` : "");
    const success = status.success;

    return new Response(
      JSON.stringify({ success, exitCode: status.code, output }),
      {
        headers: JSON_HEADERS,
      },
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        exitCode: -1,
        output: `Failed to spawn script: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
      { headers: JSON_HEADERS },
    );
  }
}

// ===== Instance Suffix Migration =====

const DAILY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface RenameCandidate {
  oldName: string;
  newName: string;
  dir: string;
  scope: string;
}

/**
 * POST /api/admin/actions/add-instance-suffix — Add instance suffix to old memory files.
 * Accepts JSON body with { instanceId, apply, scopes }.
 * - instanceId: suffix to append (defaults to PSYCHEROS_MCP_INSTANCE or "psycheros")
 * - apply: boolean, actually rename files (default false = dry run)
 * - scopes: "psycheros" | "entity-core" | "both" (default "both")
 */
export async function handleAdminAddInstanceSuffix(
  ctx: RouteContext,
  body: Record<string, unknown>,
): Promise<Response> {
  const instanceId =
    typeof body.instanceId === "string" && body.instanceId.trim()
      ? body.instanceId.trim()
      : Deno.env.get("PSYCHEROS_MCP_INSTANCE") || "psycheros";
  const apply = body.apply === true;
  const scopes = typeof body.scopes === "string" ? body.scopes : "both";

  const lines: string[] = [];
  lines.push(`Instance suffix: ${instanceId}`);
  lines.push(`Mode: ${apply ? "APPLY" : "DRY RUN"}`);
  lines.push(`Scopes: ${scopes}`);
  lines.push("");

  const candidates: RenameCandidate[] = [];
  const errors: string[] = [];

  const psycherosMemories = join(ctx.dataRoot, "memories");

  // Scan Psycheros memories
  if (scopes === "psycheros" || scopes === "both") {
    lines.push("[Psycheros memories]");
    for (const granularity of ["daily", "significant"] as const) {
      await collectUnsuffixed(
        join(psycherosMemories, granularity),
        granularity,
        instanceId,
        "psycheros",
        candidates,
        errors,
      );
    }
  }

  // Scan entity-core memories
  if (scopes === "entity-core" || scopes === "both") {
    const entityCoreDataDir = Deno.env.get("PSYCHEROS_ENTITY_CORE_DATA_DIR");
    if (entityCoreDataDir) {
      lines.push("[entity-core memories]");
      for (const granularity of ["daily", "significant"] as const) {
        await collectUnsuffixed(
          join(entityCoreDataDir, "memories", granularity),
          granularity,
          instanceId,
          "entity-core",
          candidates,
          errors,
        );
      }
    } else {
      lines.push(
        "[entity-core memories] skipped — PSYCHEROS_ENTITY_CORE_DATA_DIR not set",
      );
    }
  }

  lines.push("");
  lines.push(
    `Found ${candidates.length} file${
      candidates.length === 1 ? "" : "s"
    } to rename.`,
  );

  if (candidates.length === 0 && errors.length === 0) {
    lines.push("All memory files already have instance suffixes.");
  }

  // Apply renames if requested
  let renamed = 0;
  if (apply && candidates.length > 0) {
    lines.push("");
    lines.push("Renaming...");
    for (const c of candidates) {
      try {
        await Deno.rename(join(c.dir, c.oldName), join(c.dir, c.newName));
        lines.push(`  [OK] ${c.scope}: ${c.oldName} → ${c.newName}`);
        renamed++;
      } catch (error) {
        lines.push(
          `  [FAIL] ${c.scope}: ${c.oldName} — ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        errors.push(
          `${c.scope}/${c.oldName}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    lines.push(`Renamed ${renamed} of ${candidates.length} files.`);
  } else if (candidates.length > 0) {
    // Show preview
    for (const c of candidates) {
      lines.push(`  ${c.scope}: ${c.oldName} → ${c.newName}`);
    }
    lines.push("");
    lines.push("Run with Apply checked to rename these files.");
  }

  if (errors.length > 0) {
    lines.push("");
    lines.push(`Errors: ${errors.length}`);
    for (const err of errors) {
      lines.push(`  ${err}`);
    }
  }

  const success = errors.length === 0;

  return new Response(
    JSON.stringify({
      success,
      output: lines.join("\n"),
      total: candidates.length,
      renamed,
      errors: errors.length,
    }),
    { headers: JSON_HEADERS },
  );
}

/**
 * Scan a directory for memory files missing an instance suffix.
 */
async function collectUnsuffixed(
  dir: string,
  granularity: "daily" | "significant",
  instanceId: string,
  scope: string,
  candidates: RenameCandidate[],
  errors: string[],
): Promise<void> {
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (!entry.isFile || !entry.name.endsWith(".md")) continue;

      const stem = entry.name.replace(/\.md$/, "");

      // Skip if already has an instance suffix
      if (hasSuffix(stem, granularity)) continue;

      const newName = `${stem}_${instanceId}.md`;
      candidates.push({ oldName: entry.name, newName, dir, scope });
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) {
      errors.push(
        `${scope}/${granularity}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

/**
 * Check if a filename stem already carries an instance suffix.
 *
 * Daily:    "2026-04-01"        → no suffix (plain date)
 *           "2026-04-01_foo"    → has suffix
 *           "2026-04-01_bar"    → has suffix (even if old id like "psycheros-harness")
 *
 * Significant: "my-memory"     → no suffix
 *              "my-memory_foo" → has suffix
 */
function hasSuffix(
  stem: string,
  granularity: "daily" | "significant",
): boolean {
  if (granularity === "daily") {
    if (DAILY_DATE_RE.test(stem)) return false; // bare date
    if (/^\d{4}-\d{2}-\d{2}_/.test(stem)) return true; // date_instance
    return true; // doesn't look like a daily file at all
  }
  // Significant: any underscore means it already has a suffix
  return stem.includes("_");
}

/**
 * Resolve `is_voice` for an imported message. Modern backups include the
 * field directly; old backups (pre-column) are detected via the legacy
 * `[Voice Chat] ` content prefix, which is stripped on import.
 */
function resolveIsVoiceForImport(
  msg: { is_voice?: number | null; content?: string | null },
): [number, string | null] {
  const content = msg.content ?? null;
  if (typeof msg.is_voice === "number") {
    return [msg.is_voice, content];
  }
  if (typeof content === "string" && content.startsWith("[Voice Chat] ")) {
    return [1, content.slice("[Voice Chat] ".length)];
  }
  return [0, content];
}

// ===== Entity Data Export & Import =====

/**
 * GET /fragments/admin/entity-data — Entity Data tab fragment.
 */
export function handleAdminEntityDataFragment(_ctx: RouteContext): Response {
  return new Response(renderAdminEntityData(), { headers: HTML_HEADERS });
}

/** The page a browser download gets when entity-core could not be reached:
 * a download cannot show JSON, so it shows this and offers the rest. */
function entityCoreUnavailablePage(url: string, error: string): Response {
  const safe = (text: string) =>
    text.replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!),
    );
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Export not started — Psycheros</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #111; color: #eee;
    font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 24px; box-sizing: border-box; }
  main { max-width: 34rem; }
  h1 { font-size: 1.25rem; margin: 0 0 12px; }
  p { margin: 0 0 12px; color: #bbb; }
  code { font-size: 13px; color: #999; word-break: break-word; }
  .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 20px; }
  a.button { display: inline-block; padding: 10px 16px; border-radius: 8px; background: #8b5cf6; color: #fff;
    text-decoration: none; font-weight: 600; }
  a.secondary { background: #2a2a2a; color: #ddd; }
  @media (prefers-color-scheme: light) { body { background: #fafafa; color: #111; } p { color: #444; } code { color: #666; } a.secondary { background: #eee; color: #222; } }
</style></head>
<body><main>
  <h1>The export did not start</h1>
  <p>entity-core could not be reached, so identity, memories and the knowledge graph would be missing from the archive.</p>
  <p><code>${safe(error)}</code></p>
  <p>You can fix the connection and try again from Psycheros, or download the rest now. The archive's name will say it was made without entity-core.</p>
  <div class="actions">
    <a class="button" href="${
    safe(url)
  }&amp;partial=1" download>Download without entity-core</a>
    <a class="button secondary" href="javascript:window.close()">Close this tab</a>
  </div>
</main></body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * /api/admin/entity-data/export?parts=entity,media,settings[&partial=1]
 *
 * One archive holding the asked-for parts, written as a stream. Without
 * `parts` it is the entity part alone, which is what the launcher's backup
 * asks for. When entity-core's data cannot be collected, POST answers with a
 * JSON offer instead of a zip (the launcher's contract) and GET — a browser
 * download, which cannot show JSON — with a small page that offers the
 * archive without entity-core. `partial=1` takes it without that data.
 */
export async function handleAdminEntityDataExport(
  ctx: RouteContext,
  parts: ExportParts,
  skipEntityCore = false,
  method: "POST" | "GET" = "POST",
): Promise<Response> {
  try {
    const bundle = await exportBundle(ctx, parts, { skipEntityCore });

    if (bundle.entityCoreError && !skipEntityCore) {
      if (method === "GET") {
        // Commas, encoded: a "+" in a query value reads as a space.
        const asked = encodeURIComponent(
          EXPORT_PARTS.filter((part) => parts[part]).join(","),
        );
        return entityCoreUnavailablePage(
          `/api/admin/entity-data/export?parts=${asked}`,
          bundle.entityCoreError,
        );
      }
      return new Response(
        JSON.stringify({
          success: false,
          partial: true,
          error: bundle.entityCoreError,
          message:
            "Entity-core data could not be collected. Identity, memories, and knowledge graph will NOT be included. You can export Psycheros-only data, or cancel to fix the issue.",
        }),
        { headers: JSON_HEADERS },
      );
    }

    const filename = await bundleFilename(ctx, parts, skipEntityCore);
    return new Response(bundle.stream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }),
      { headers: JSON_HEADERS },
    );
  }
}

/** GET /api/admin/entity-data/export/sizes — what each part would hold. */
export async function handleAdminEntityDataExportSizes(
  ctx: RouteContext,
): Promise<Response> {
  try {
    return new Response(
      JSON.stringify({ success: true, parts: await measureParts(ctx) }),
      {
        headers: JSON_HEADERS,
      },
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }),
      { headers: JSON_HEADERS },
    );
  }
}

/**
 * POST /api/admin/entity-data/import — Import entity data from an uploaded zip.
 *
 * Returns a streaming NDJSON response with progress events so the frontend
 * can show a progress bar during long imports. Each line is a JSON object
 * with a `phase` field describing the current import step and optional
 * `current`/`total` counts.
 */
export function handleAdminEntityDataImport(
  ctx: RouteContext,
  request: Request,
): Response {
  const stream = new ReadableStream({
    start(controller) {
      // Progress callback passed to importBundle().
      // Also yields to the event loop so /health stays responsive.
      const onProgress = async (event: ImportProgressEvent) => {
        emit(controller, event);
        await new Promise<void>((r) => setTimeout(r, 0));
      };

      (async () => {
        // The upload lands in a file first: an archive with the media part
        // runs to gigabytes and is read one entry at a time.
        const dir = await Deno.makeTempDir({ prefix: "psycheros-import-" });
        try {
          if (!request.body) throw new Error("No file was uploaded.");
          const path = join(dir, "upload.zip");
          const sink = await Deno.open(path, { write: true, create: true });
          await request.body.pipeTo(sink.writable);
          const result = await importBundle(ctx, path, onProgress);
          emit(controller, { phase: "done", ...result });
        } catch (error) {
          emit(controller, {
            phase: "error",
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          await Deno.remove(dir, { recursive: true }).catch(() => {});
          closeQuietly(controller);
        }
      })();
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

/**
 * POST /api/admin/entity-data/restore-conversations — Restore conversations from
 * a Psycheros conversations.json file. Additive merge: existing conversations
 * are preserved, new ones are added, fork detection merges divergent histories.
 * Returns streaming NDJSON with real-time progress.
 */
export async function handleAdminEntityDataRestoreConversations(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const doEmbed = formData.get("embed") !== "false";

    if (!file) {
      return new Response(JSON.stringify({ error: "No file provided" }), {
        status: 400,
        headers: JSON_HEADERS,
      });
    }

    if (!file.name.endsWith(".json")) {
      return new Response(
        JSON.stringify({ error: "File must be a .json file" }),
        {
          status: 400,
          headers: JSON_HEADERS,
        },
      );
    }

    // Parse conversations.json
    const rawText = await file.text();
    let conversations: Array<{
      id: string;
      title: string | null;
      created_at: string;
      updated_at: string;
      messages: Array<{
        id: string;
        role: string;
        content: string;
        reasoning_content: string | null;
        tool_call_id: string | null;
        tool_calls: string | null;
        created_at: string;
      }>;
    }>;

    try {
      const parsed = JSON.parse(rawText);
      if (!Array.isArray(parsed)) {
        return new Response(
          JSON.stringify({
            error:
              "Invalid conversations.json: expected a JSON array at the top level",
          }),
          { status: 400, headers: JSON_HEADERS },
        );
      }
      conversations = parsed;
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid JSON file" }),
        { status: 400, headers: JSON_HEADERS },
      );
    }

    const psychDb = ctx.db.getRawDb();

    const stream = new ReadableStream({
      async start(controller) {
        const overallStart = Date.now();
        const stats: ImportStats = {
          conversations_created: 0,
          conversations_forked: 0,
          conversations_up_to_date: 0,
          messages_imported: 0,
          messages_skipped: 0,
          messages_embedded: 0,
          messages_embed_skipped: 0,
        };

        try {
          // === Phase 1: DB Import ===
          const totalConvs = conversations.length;
          emit(controller, {
            phase: "db",
            status: "Importing conversations...",
            conversations_processed: 0,
            total: totalConvs,
          });

          for (let ci = 0; ci < conversations.length; ci++) {
            const conv = conversations[ci];

            if (!conv.id || !conv.created_at) {
              continue; // skip malformed entries
            }

            // Check if conversation already exists in Psycheros
            const existing = psychDb.prepare(
              "SELECT updated_at FROM conversations WHERE id = ?",
            ).get<{ updated_at: string }>(conv.id);

            if (!existing) {
              // New conversation — insert it and all its messages
              psychDb.exec("BEGIN TRANSACTION");
              try {
                psychDb.exec(
                  "INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at, source_type) VALUES (?, ?, ?, ?, 'web')",
                  [
                    conv.id,
                    conv.title ?? null,
                    conv.created_at,
                    conv.updated_at ?? conv.created_at,
                  ],
                );

                const messages = conv.messages || [];
                for (const msg of messages) {
                  const [isVoiceVal, cleanContent] = resolveIsVoiceForImport(
                    msg,
                  );
                  psychDb.exec(
                    "INSERT OR IGNORE INTO messages (id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, is_voice) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    [
                      msg.id,
                      conv.id,
                      msg.role,
                      cleanContent,
                      msg.reasoning_content ?? null,
                      msg.tool_call_id ?? null,
                      msg.tool_calls ?? null,
                      msg.created_at,
                      isVoiceVal,
                    ],
                  );
                }

                psychDb.exec("COMMIT");
                stats.conversations_created++;
                stats.messages_imported += messages.length;
              } catch {
                psychDb.exec("ROLLBACK");
              }
            } else {
              // Existing conversation — run fork detection
              const latestRow = psychDb.prepare(
                "SELECT created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1",
              ).get<{ created_at: string }>(conv.id);

              const messages = conv.messages || [];

              // Find messages newer than Psycheros' latest
              const postForkMessages = latestRow
                ? messages.filter((m) => m.created_at > latestRow.created_at)
                : messages;

              if (postForkMessages.length === 0) {
                stats.conversations_up_to_date++;
              } else {
                // Check if Psycheros has messages newer than the file's latest
                const psychNewest = latestRow?.created_at ?? "";
                const fileNewest = conv.updated_at ?? "";
                const hasFork = psychNewest > fileNewest;

                if (hasFork) {
                  // Fork detected — create a new conversation for the post-fork messages
                  const forkId = crypto.randomUUID();
                  const forkTitle = `${conv.title || "Untitled"} (continued)`;
                  const firstMsgTs = postForkMessages[0].created_at;
                  const lastMsgTs =
                    postForkMessages[postForkMessages.length - 1].created_at;

                  psychDb.exec("BEGIN TRANSACTION");
                  try {
                    psychDb.exec(
                      "INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at, source_type) VALUES (?, ?, ?, ?, 'web')",
                      [forkId, forkTitle, firstMsgTs, lastMsgTs],
                    );

                    for (const msg of postForkMessages) {
                      const [isVoiceVal, cleanContent] =
                        resolveIsVoiceForImport(msg);
                      psychDb.exec(
                        "INSERT OR IGNORE INTO messages (id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, is_voice) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                          msg.id,
                          forkId,
                          msg.role,
                          cleanContent,
                          msg.reasoning_content ?? null,
                          msg.tool_call_id ?? null,
                          msg.tool_calls ?? null,
                          msg.created_at,
                          isVoiceVal,
                        ],
                      );
                    }

                    psychDb.exec("COMMIT");
                    stats.conversations_forked++;
                    stats.messages_imported += postForkMessages.length;
                    emit(controller, {
                      phase: "db",
                      status:
                        "Fork detected: conversation continued on both sides",
                      conversation_title: conv.title,
                    });
                  } catch {
                    psychDb.exec("ROLLBACK");
                  }
                } else {
                  // No fork — just merge new messages into existing conversation
                  psychDb.exec("BEGIN TRANSACTION");
                  try {
                    psychDb.exec(
                      "UPDATE conversations SET source_type = 'web' WHERE id = ? AND (source_type IS NULL OR source_type = 'web')",
                      [conv.id],
                    );
                    let newCount = 0;
                    for (const msg of postForkMessages) {
                      const [isVoiceVal, cleanContent] =
                        resolveIsVoiceForImport(msg);
                      psychDb.exec(
                        "INSERT OR IGNORE INTO messages (id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, is_voice) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                          msg.id,
                          conv.id,
                          msg.role,
                          cleanContent,
                          msg.reasoning_content ?? null,
                          msg.tool_call_id ?? null,
                          msg.tool_calls ?? null,
                          msg.created_at,
                          isVoiceVal,
                        ],
                      );
                      newCount++;
                    }

                    if (newCount > 0) {
                      const lastTs =
                        postForkMessages[postForkMessages.length - 1]
                          .created_at;
                      psychDb.exec(
                        "UPDATE conversations SET updated_at = ? WHERE id = ? AND updated_at < ?",
                        [lastTs, conv.id, lastTs],
                      );
                    }

                    psychDb.exec("COMMIT");
                    stats.messages_imported += newCount;
                    stats.messages_skipped += messages.length -
                      postForkMessages.length;
                  } catch {
                    psychDb.exec("ROLLBACK");
                  }
                }
              }
            }

            // Emit progress every 50 conversations or at the end
            if ((ci + 1) % 50 === 0 || ci === conversations.length - 1) {
              emit(controller, {
                phase: "db",
                status: "Importing conversations...",
                conversations_processed: ci + 1,
                total: totalConvs,
              });
            }
          }

          // Phase 1 done
          emit(controller, {
            phase: "db",
            done: true,
            conversations_created: stats.conversations_created,
            conversations_forked: stats.conversations_forked,
            conversations_up_to_date: stats.conversations_up_to_date,
            messages_imported: stats.messages_imported,
            messages_skipped: stats.messages_skipped,
          });

          // === Phase 2: Embedding ===
          if (doEmbed && ctx.chatRAG) {
            const countRow = psychDb.prepare(
              `SELECT COUNT(*) as c FROM messages
               LEFT JOIN message_embeddings e ON messages.id = e.message_id
               WHERE e.message_id IS NULL
               AND messages.role != 'tool'
               AND length(messages.content) >= 10`,
            ).get<{ c: number }>();

            const totalToEmbed = countRow?.c ?? 0;

            if (totalToEmbed === 0) {
              emit(controller, {
                phase: "embed",
                status: "All messages already embedded.",
                current: 0,
                total: 0,
                elapsed: "0s",
              });
            } else {
              emit(controller, {
                phase: "embed",
                status: "Embedding messages for RAG...",
                current: 0,
                total: totalToEmbed,
                elapsed: "0s",
              });

              const embedStart = Date.now();
              const BATCH_SIZE = 100;
              let embedded = 0;
              let skipped = 0;

              let offset = 0;
              while (offset < totalToEmbed) {
                const batch = psychDb.prepare(
                  `SELECT m.id, m.conversation_id, m.role, m.content FROM messages m
                   LEFT JOIN message_embeddings e ON m.id = e.message_id
                   WHERE e.message_id IS NULL
                   AND m.role != 'tool'
                   AND length(m.content) >= 10
                   ORDER BY m.created_at
                   LIMIT ? OFFSET ?`,
                ).all<
                  {
                    id: string;
                    conversation_id: string;
                    role: string;
                    content: string;
                  }
                >(BATCH_SIZE, offset);

                if (batch.length === 0) break;

                for (const msg of batch) {
                  try {
                    const result = await ctx.chatRAG!.indexMessage(
                      msg.id,
                      msg.conversation_id,
                      msg.role as "user" | "assistant" | "system" | "tool",
                      msg.content,
                    );
                    if (result) {
                      stats.messages_embedded++;
                    } else {
                      skipped++;
                    }
                  } catch {
                    skipped++;
                  }
                }

                embedded += batch.length;
                offset += batch.length;

                emit(controller, {
                  phase: "embed",
                  status: "Embedding messages for RAG...",
                  current: embedded,
                  total: totalToEmbed,
                  elapsed: formatElapsed(Date.now() - embedStart),
                });
              }

              stats.messages_embed_skipped = skipped;
            }
          } else if (doEmbed && !ctx.chatRAG) {
            emit(controller, {
              phase: "embed",
              status: "RAG not available — skipping embedding.",
            });
          }

          // === Done ===
          const duration = formatElapsed(Date.now() - overallStart);
          emit(controller, {
            phase: "done",
            conversations_created: stats.conversations_created,
            conversations_forked: stats.conversations_forked,
            conversations_up_to_date: stats.conversations_up_to_date,
            messages_imported: stats.messages_imported,
            messages_skipped: stats.messages_skipped,
            messages_embedded: stats.messages_embedded,
            messages_embed_skipped: stats.messages_embed_skipped,
            duration,
          });
        } catch (error) {
          emit(controller, {
            phase: "error",
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          closeQuietly(controller);
        }
      },
    });

    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
      { status: 500, headers: JSON_HEADERS },
    );
  }
}

/**
 * Merge incoming daily memory content with existing content.
 * Deduplicates by [chat:id] tag — a bullet naming a chat the file already
 * holds is skipped. The file on disk is the whole of that state: an upload's
 * bullets all name their own session, and registering them against each
 * other kept only a session's first.
 * Bullets without a chat ID are always appended (cannot deduplicate).
 * Preserves the existing title line.
 */
function mergeDailyMemoryContent(existing: string, incoming: string): string {
  const titleMatch = existing.match(/^#.+/) ?? incoming.match(/^#.+/);
  const title = titleMatch ? titleMatch[0] : "";

  const existingBullets = existing.split("\n").filter((l) =>
    l.trimStart().startsWith("- ")
  );

  const seenChatIds = new Set<string>();
  for (const bullet of existingBullets) {
    for (const m of bullet.matchAll(/\[chat:([^\]]+)\]/g)) {
      seenChatIds.add(m[1]);
    }
  }

  const incomingBullets = incoming.split("\n").filter((l) =>
    l.trimStart().startsWith("- ")
  );
  for (const bullet of incomingBullets) {
    const chatIds = [...bullet.matchAll(/\[chat:([^\]]+)\]/g)].map((m) => m[1]);
    if (chatIds.length === 0 || !chatIds.some((id) => seenChatIds.has(id))) {
      existingBullets.push(bullet);
    }
  }

  const parts: string[] = [];
  if (title) parts.push(title);
  parts.push("", ...existingBullets);
  return parts.join("\n");
}

/**
 * POST /api/admin/data-migration/memories — Import memory .md files.
 * Accepts FormData with 'files' field (multiple .md) and 'granularity' field.
 * For daily memories, merges with existing content by deduplicating bullets
 * via [chat:id] tag. For significant memories, copies directly (skips if exists).
 */
export async function handleAdminDataMigrationMemories(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const result = {
    success: true,
    imported: 0,
    merged: 0,
    errors: [] as Array<{ filename: string; error: string }>,
    error: "",
  };

  try {
    const entityCoreRoot = Deno.env.get("PSYCHEROS_ENTITY_CORE_PATH") ||
      join(ctx.projectRoot, "..", "entity-core");
    const entityCoreDataDir = Deno.env.get("PSYCHEROS_ENTITY_CORE_DATA_DIR") ||
      `${entityCoreRoot}/data`;

    const formData = await request.formData();
    const files = formData.getAll("files") as File[];
    const granularity = (formData.get("granularity") as string) || "daily";

    if (!["daily", "significant"].includes(granularity)) {
      return new Response(
        JSON.stringify({
          ...result,
          success: false,
          error:
            `Invalid granularity: ${granularity}. Must be "daily" or "significant".`,
        }),
        { headers: JSON_HEADERS },
      );
    }

    if (files.length === 0) {
      return new Response(
        JSON.stringify({
          ...result,
          success: false,
          error: "No files provided",
        }),
        { headers: JSON_HEADERS },
      );
    }

    const targetDir = join(entityCoreDataDir, "memories", granularity);

    // Ensure target directory exists
    await Deno.mkdir(targetDir, { recursive: true });

    for (const file of files) {
      const filename = file.name;

      if (!filename.endsWith(".md")) {
        result.errors.push({ filename, error: "Not a .md file" });
        continue;
      }

      const targetPath = join(targetDir, filename);
      const incomingContent = await file.text();

      try {
        if (granularity === "daily") {
          // For daily memories, merge with existing content if file exists
          try {
            const existingContent = await Deno.readTextFile(targetPath);
            const mergedContent = mergeDailyMemoryContent(
              existingContent,
              incomingContent,
            );
            await Deno.writeTextFile(targetPath, mergedContent);
            result.merged++;
          } catch {
            // File doesn't exist, write fresh
            await Deno.writeTextFile(targetPath, incomingContent);
            result.imported++;
          }
        } else {
          // For significant memories, skip if file already exists
          try {
            await Deno.stat(targetPath);
            result.errors.push({
              filename,
              error: "File already exists — skipping to prevent overwrite",
            });
            continue;
          } catch {
            // File doesn't exist, proceed
          }
          await Deno.writeTextFile(targetPath, incomingContent);
          result.imported++;
        }
      } catch (err) {
        result.errors.push({
          filename,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    result.success = result.errors.length === 0;
    return new Response(JSON.stringify(result), { headers: JSON_HEADERS });
  } catch (error) {
    return new Response(
      JSON.stringify({
        ...result,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }),
      { headers: JSON_HEADERS },
    );
  }
}

// ===== Chat DB Import (entity-loom) =====

interface LoomConversation {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

interface LoomMessage {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  reasoning_content: string | null;
  tool_call_id: string | null;
  tool_calls: string | null;
  created_at: string;
}

interface ImportStats {
  conversations_created: number;
  conversations_forked: number;
  conversations_up_to_date: number;
  messages_imported: number;
  messages_skipped: number;
  messages_embedded: number;
  messages_embed_skipped: number;
}

// A client that disconnects mid-import (closed tab, refresh, dropped
// connection) makes every later enqueue/close on the stream throw — never let
// that abort the import or kill the daemon. The import finishes writing its
// data; nobody is watching anymore, that's all. Dead controllers are
// remembered so the disconnect warns once, not per progress event.
const deadStreams = new WeakSet<ReadableStreamDefaultController>();

function emit(
  controller: ReadableStreamDefaultController,
  data: Record<string, unknown> | ImportProgressEvent,
) {
  if (deadStreams.has(controller)) return;
  try {
    controller.enqueue(new TextEncoder().encode(JSON.stringify(data) + "\n"));
  } catch {
    deadStreams.add(controller);
    console.warn(
      "[admin] Progress stream client disconnected; import continues.",
    );
  }
}

/** Close a progress stream, tolerating one already closed by the client. */
function closeQuietly(controller: ReadableStreamDefaultController) {
  try {
    controller.close();
  } catch {
    // Already closed or cancelled — nothing to do.
  }
}

function formatElapsed(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/**
 * POST /api/admin/data-migration/chats — Import conversations from entity-loom chats.db.
 * Accepts multipart/form-data with 'file' (chats.db) and optional 'embed' (boolean).
 * Returns streaming NDJSON with real-time progress.
 */
export async function handleAdminDataMigrationChats(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const doEmbed = formData.get("embed") !== "false";

    if (!file) {
      return new Response(JSON.stringify({ error: "No file provided" }), {
        status: 400,
        headers: JSON_HEADERS,
      });
    }

    if (!file.name.endsWith(".db")) {
      return new Response(
        JSON.stringify({ error: "File must be a .db file" }),
        {
          status: 400,
          headers: JSON_HEADERS,
        },
      );
    }

    // Write uploaded file to temp location
    const tmpDir = join(ctx.dataRoot, ".psycheros", "tmp");
    await Deno.mkdir(tmpDir, { recursive: true });
    const tempPath = join(tmpDir, `chat-import-${Date.now()}.db`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    await Deno.writeFile(tempPath, bytes);

    // Validate the uploaded DB has the expected tables
    let loomDb: Database;
    try {
      loomDb = new Database(tempPath);
    } catch (e) {
      await Deno.remove(tempPath).catch(() => {});
      return new Response(
        JSON.stringify({
          error: `Invalid SQLite file: ${
            e instanceof Error ? e.message : String(e)
          }`,
        }),
        {
          status: 400,
          headers: JSON_HEADERS,
        },
      );
    }

    const tables = loomDb.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('conversations', 'messages')",
    ).all<{ name: string }>();
    loomDb.close();
    const tableNames = new Set(tables.map((t) => t.name));
    if (!tableNames.has("conversations") || !tableNames.has("messages")) {
      await Deno.remove(tempPath).catch(() => {});
      return new Response(
        JSON.stringify({
          error:
            "Invalid chats.db: missing 'conversations' or 'messages' table",
        }),
        { status: 400, headers: JSON_HEADERS },
      );
    }

    // Re-open for reading (we closed to validate, re-open)
    loomDb = new Database(tempPath);

    const psychDb = ctx.db.getRawDb();

    // Imported history is pre-consumed — coverage uses the same
    // modifier the nightly unsummarized-date query uses.
    const tz = getDisplayTimezone();
    const modifier = tz
      ? getTimezoneModifier(tz, DEFAULT_CUTOFF_HOUR)
      : undefined;

    const stream = new ReadableStream({
      async start(controller) {
        const overallStart = Date.now();
        const stats: ImportStats = {
          conversations_created: 0,
          conversations_forked: 0,
          conversations_up_to_date: 0,
          messages_imported: 0,
          messages_skipped: 0,
          messages_embedded: 0,
          messages_embed_skipped: 0,
        };

        try {
          // === Phase 1: DB Import ===

          // Query all conversations from loom DB
          const loomConversations = loomDb.prepare(
            "SELECT id, title, created_at, updated_at FROM conversations ORDER BY created_at",
          ).all<LoomConversation>();

          const totalConvs = loomConversations.length;
          emit(controller, {
            phase: "db",
            status: "Importing conversations...",
            conversations_processed: 0,
            total: totalConvs,
          });

          for (let ci = 0; ci < loomConversations.length; ci++) {
            const conv = loomConversations[ci];

            // Check if conversation already exists in Psycheros
            const existing = psychDb.prepare(
              "SELECT updated_at FROM conversations WHERE id = ?",
            ).get<{ updated_at: string }>(conv.id);

            if (!existing) {
              // New conversation — insert it and all its messages
              psychDb.exec("BEGIN TRANSACTION");
              try {
                psychDb.exec(
                  "INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at, source_type) VALUES (?, ?, ?, ?, 'import')",
                  [conv.id, conv.title, conv.created_at, conv.updated_at],
                );

                const messages = loomDb.prepare(
                  "SELECT id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at",
                ).all<LoomMessage>(conv.id);

                for (const msg of messages) {
                  const [isVoiceVal, cleanContent] = resolveIsVoiceForImport(
                    msg,
                  );
                  psychDb.exec(
                    "INSERT OR IGNORE INTO messages (id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, is_voice) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    [
                      msg.id,
                      msg.conversation_id,
                      msg.role,
                      cleanContent,
                      msg.reasoning_content,
                      msg.tool_call_id,
                      msg.tool_calls,
                      msg.created_at,
                      isVoiceVal,
                    ],
                  );
                }

                psychDb.exec("COMMIT");
                stats.conversations_created++;
                stats.messages_imported += messages.length;
              } catch {
                psychDb.exec("ROLLBACK");
              }
            } else {
              // Existing conversation — run fork detection
              // Get the latest message timestamp in Psycheros for this conversation
              const latestRow = psychDb.prepare(
                "SELECT created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1",
              ).get<{ created_at: string }>(conv.id);

              // Get messages from loom that are newer than Psycheros' latest
              const postForkMessages = latestRow
                ? loomDb.prepare(
                  "SELECT id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at FROM messages WHERE conversation_id = ? AND created_at > ? ORDER BY created_at",
                ).all<LoomMessage>(conv.id, latestRow.created_at)
                : loomDb.prepare(
                  "SELECT id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at",
                ).all<LoomMessage>(conv.id);

              // Check if any of those post-fork messages already exist in Psycheros
              // (they shouldn't, since they're newer — but check to be safe)
              if (postForkMessages.length === 0) {
                stats.conversations_up_to_date++;
              } else {
                // Check if Psycheros has messages newer than the loom DB's latest
                // (indicating conversation was continued in both places)
                const psychNewest = latestRow?.created_at ?? "";
                const loomNewest = conv.updated_at;
                const hasFork = psychNewest > loomNewest;

                if (hasFork) {
                  // Fork detected — create a new conversation for the post-fork messages
                  const forkId = crypto.randomUUID();
                  const forkTitle = `${conv.title || "Untitled"} (continued)`;
                  const firstMsgTs = postForkMessages[0].created_at;
                  const lastMsgTs =
                    postForkMessages[postForkMessages.length - 1].created_at;

                  psychDb.exec("BEGIN TRANSACTION");
                  try {
                    psychDb.exec(
                      "INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at, source_type) VALUES (?, ?, ?, ?, 'import')",
                      [forkId, forkTitle, firstMsgTs, lastMsgTs],
                    );

                    for (const msg of postForkMessages) {
                      const [isVoiceVal, cleanContent] =
                        resolveIsVoiceForImport(msg);
                      psychDb.exec(
                        "INSERT OR IGNORE INTO messages (id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, is_voice) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                          msg.id,
                          forkId,
                          msg.role,
                          cleanContent,
                          msg.reasoning_content,
                          msg.tool_call_id,
                          msg.tool_calls,
                          msg.created_at,
                          isVoiceVal,
                        ],
                      );
                    }

                    psychDb.exec("COMMIT");
                    stats.conversations_forked++;
                    stats.messages_imported += postForkMessages.length;
                    emit(controller, {
                      phase: "db",
                      status:
                        "Fork detected: conversation continued on both sides",
                      conversation_title: conv.title,
                    });
                  } catch {
                    psychDb.exec("ROLLBACK");
                  }
                } else {
                  // No fork — just merge new messages into existing conversation
                  psychDb.exec("BEGIN TRANSACTION");
                  try {
                    // Tag as import if not already
                    psychDb.exec(
                      "UPDATE conversations SET source_type = 'import' WHERE id = ? AND (source_type IS NULL OR source_type = 'web')",
                      [conv.id],
                    );
                    let newCount = 0;
                    for (const msg of postForkMessages) {
                      const [isVoiceVal, cleanContent] =
                        resolveIsVoiceForImport(msg);
                      psychDb.exec(
                        "INSERT OR IGNORE INTO messages (id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, is_voice) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                          msg.id,
                          msg.conversation_id,
                          msg.role,
                          cleanContent,
                          msg.reasoning_content,
                          msg.tool_call_id,
                          msg.tool_calls,
                          msg.created_at,
                          isVoiceVal,
                        ],
                      );
                      newCount++;
                    }

                    // Update conversation's updated_at if new messages were added
                    if (newCount > 0) {
                      const lastTs =
                        postForkMessages[postForkMessages.length - 1]
                          .created_at;
                      psychDb.exec(
                        "UPDATE conversations SET updated_at = ? WHERE id = ? AND updated_at < ?",
                        [lastTs, conv.id, lastTs],
                      );
                    }

                    psychDb.exec("COMMIT");
                    stats.messages_imported += newCount;
                    if (latestRow) {
                      stats.messages_skipped += loomDb.prepare(
                        "SELECT COUNT(*) as c FROM messages WHERE conversation_id = ? AND created_at <= ?",
                      ).get<{ c: number }>(conv.id, latestRow.created_at)?.c ??
                        0;
                    }
                  } catch {
                    psychDb.exec("ROLLBACK");
                  }
                }
              }
            }

            // Emit progress every 100 conversations or at the end
            if ((ci + 1) % 100 === 0 || ci === loomConversations.length - 1) {
              emit(controller, {
                phase: "db",
                status: "Importing conversations...",
                conversations_processed: ci + 1,
                total: totalConvs,
              });
            }
          }

          // Imported history is pre-consumed: mark every date these
          // threads carry so only their future messages reach catch-up.
          ctx.db.markImportConversationsCovered(modifier);

          // Phase 1 done
          emit(controller, {
            phase: "db",
            done: true,
            conversations_created: stats.conversations_created,
            conversations_forked: stats.conversations_forked,
            conversations_up_to_date: stats.conversations_up_to_date,
            messages_imported: stats.messages_imported,
            messages_skipped: stats.messages_skipped,
          });

          // === Phase 2: Embedding ===
          if (doEmbed && ctx.chatRAG) {
            // Count messages needing embedding
            const countRow = psychDb.prepare(
              `SELECT COUNT(*) as c FROM messages
               LEFT JOIN message_embeddings e ON messages.id = e.message_id
               WHERE e.message_id IS NULL
               AND messages.role != 'tool'
               AND length(messages.content) >= 10`,
            ).get<{ c: number }>();

            const totalToEmbed = countRow?.c ?? 0;

            if (totalToEmbed === 0) {
              emit(controller, {
                phase: "embed",
                status: "All messages already embedded.",
                current: 0,
                total: 0,
                elapsed: "0s",
              });
            } else {
              emit(controller, {
                phase: "embed",
                status: "Embedding messages for RAG...",
                current: 0,
                total: totalToEmbed,
                elapsed: "0s",
              });

              const embedStart = Date.now();
              const BATCH_SIZE = 100;
              let embedded = 0;
              let skipped = 0;

              // Fetch messages in batches
              let offset = 0;
              while (offset < totalToEmbed) {
                const batch = psychDb.prepare(
                  `SELECT m.id, m.conversation_id, m.role, m.content FROM messages m
                   LEFT JOIN message_embeddings e ON m.id = e.message_id
                   WHERE e.message_id IS NULL
                   AND m.role != 'tool'
                   AND length(m.content) >= 10
                   ORDER BY m.created_at
                   LIMIT ? OFFSET ?`,
                ).all<
                  {
                    id: string;
                    conversation_id: string;
                    role: string;
                    content: string;
                  }
                >(BATCH_SIZE, offset);

                if (batch.length === 0) break;

                for (const msg of batch) {
                  try {
                    const result = await ctx.chatRAG!.indexMessage(
                      msg.id,
                      msg.conversation_id,
                      msg.role as "user" | "assistant" | "system" | "tool",
                      msg.content,
                    );
                    if (result) {
                      stats.messages_embedded++;
                    } else {
                      skipped++;
                    }
                  } catch {
                    skipped++;
                  }
                }

                embedded += batch.length;
                offset += batch.length;

                emit(controller, {
                  phase: "embed",
                  status: "Embedding messages for RAG...",
                  current: embedded,
                  total: totalToEmbed,
                  elapsed: formatElapsed(Date.now() - embedStart),
                });
              }

              stats.messages_embed_skipped = skipped;
            }
          } else if (doEmbed && !ctx.chatRAG) {
            emit(controller, {
              phase: "embed",
              status: "RAG not available — skipping embedding.",
            });
          }

          // === Done ===
          const duration = formatElapsed(Date.now() - overallStart);
          emit(controller, {
            phase: "done",
            conversations_created: stats.conversations_created,
            conversations_forked: stats.conversations_forked,
            conversations_up_to_date: stats.conversations_up_to_date,
            messages_imported: stats.messages_imported,
            messages_skipped: stats.messages_skipped,
            messages_embedded: stats.messages_embedded,
            messages_embed_skipped: stats.messages_embed_skipped,
            duration,
          });
        } finally {
          loomDb.close();
          await Deno.remove(tempPath).catch(() => {});
          closeQuietly(controller);
        }
      },
    });

    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
      { status: 500, headers: JSON_HEADERS },
    );
  }
}

// ===== Knowledge Graph DB Import (entity-loom) =====

interface GraphNode {
  id: string;
  type: string;
  label: string;
  description: string | null;
  properties: string | null;
  source_instance: string | null;
  confidence: number | null;
  source_memory_id: string | null;
  created_at: string;
  updated_at: string;
  first_learned_at: string | null;
  last_confirmed_at: string | null;
  version: number | null;
  deleted: number | null;
}

interface GraphEdge {
  id: string;
  from_id: string;
  to_id: string;
  type: string;
  properties: string | null;
  weight: number | null;
  evidence: string | null;
  created_at: string;
  updated_at: string;
  occurred_at: string | null;
  valid_until: string | null;
  last_confirmed_at: string | null;
  version: number | null;
  deleted: number | null;
}

/**
 * POST /api/admin/data-migration/graph — Import knowledge graph from entity-loom graph.db.
 * Accepts multipart/form-data with 'file' (graph.db) and optional 'embed' (boolean).
 * Stops entity-core, writes directly to graph.db, embeds missing vectors, restarts entity-core.
 * Returns streaming NDJSON with real-time progress.
 */
export async function handleAdminDataMigrationGraph(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const doEmbed = formData.get("embed") !== "false";

    if (!file) {
      return new Response(JSON.stringify({ error: "No file provided" }), {
        status: 400,
        headers: JSON_HEADERS,
      });
    }

    if (!file.name.endsWith(".db")) {
      return new Response(
        JSON.stringify({ error: "File must be a .db file" }),
        {
          status: 400,
          headers: JSON_HEADERS,
        },
      );
    }

    // Write uploaded file to temp location
    const tmpDir = join(ctx.dataRoot, ".psycheros", "tmp");
    await Deno.mkdir(tmpDir, { recursive: true });
    const tempPath = join(tmpDir, `graph-import-${Date.now()}.db`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    await Deno.writeFile(tempPath, bytes);

    // Validate the uploaded DB has the expected tables
    let loomDb: Database;
    try {
      loomDb = new Database(tempPath);
    } catch (e) {
      await Deno.remove(tempPath).catch(() => {});
      return new Response(
        JSON.stringify({
          error: `Invalid SQLite file: ${
            e instanceof Error ? e.message : String(e)
          }`,
        }),
        {
          status: 400,
          headers: JSON_HEADERS,
        },
      );
    }

    const tables = loomDb.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('graph_nodes', 'graph_edges')",
    ).all<{ name: string }>();
    loomDb.close();
    const tableNames = new Set(tables.map((t) => t.name));
    if (!tableNames.has("graph_nodes") || !tableNames.has("graph_edges")) {
      await Deno.remove(tempPath).catch(() => {});
      return new Response(
        JSON.stringify({
          error:
            "Invalid graph.db: missing 'graph_nodes' or 'graph_edges' table",
        }),
        { status: 400, headers: JSON_HEADERS },
      );
    }

    // Re-open loom DB for reading
    loomDb = new Database(tempPath);

    // Resolve entity-core graph.db path
    const entityCoreRoot = Deno.env.get("PSYCHEROS_ENTITY_CORE_PATH") ||
      join(ctx.projectRoot, "..", "entity-core");
    const entityCoreDataDir = Deno.env.get("PSYCHEROS_ENTITY_CORE_DATA_DIR") ||
      `${entityCoreRoot}/data`;
    const graphDbPath = join(entityCoreDataDir, "graph.db");

    const overallStart = Date.now();
    const mcpClient = ctx.mcpClient;

    const stream = new ReadableStream({
      async start(controller) {
        const stats = {
          nodes_imported: 0,
          nodes_skipped: 0,
          edges_imported: 0,
          edges_skipped: 0,
          nodes_embedded: 0,
          nodes_embed_skipped: 0,
          entity_core_restarted: false,
        };

        try {
          // === Phase 0: Stop entity-core ===
          if (mcpClient) {
            emit(controller, {
              phase: "restart",
              status: "Stopping entity-core for safe database access...",
            });
            try {
              await mcpClient.disconnect();
              emit(controller, {
                phase: "restart",
                status: "Entity-core stopped. Importing graph data...",
              });
              // Pause to ensure the process has fully released the DB lock.
              // 1.5 s is conservative — Windows file-handle cleanup can be slow.
              await new Promise((resolve) => setTimeout(resolve, 1500));
            } catch {
              emit(controller, {
                phase: "restart",
                status:
                  "Entity-core was not running. Proceeding with import...",
              });
            }
          } else {
            emit(controller, {
              phase: "restart",
              status: "Entity-core not configured. Proceeding with import...",
            });
          }

          // === Phase 1: DB Import ===
          const graphDb = new Database(graphDbPath);

          // Load sqlite-vec extension for vec_graph_nodes virtual table access.
          // Must load per-connection — SQLite extensions are scoped to the
          // connection that loads them, not global.
          let vectorAvailable = false;
          try {
            graphDb.enableLoadExtension = true;
            const extFile = Deno.build.os === "windows"
              ? "vec0.dll"
              : Deno.build.os === "darwin"
              ? "vec0.dylib"
              : "vec0.so";
            const extPath = join(ctx.projectRoot, "lib", extFile);
            graphDb.exec(`SELECT load_extension('${extPath}')`);
            graphDb.enableLoadExtension = false;
            vectorAvailable = true;
          } catch {
            try {
              graphDb.enableLoadExtension = false;
            } catch {
              // ignore — extension loading already disabled or unavailable
            }
            console.warn(
              "[Graph Import] sqlite-vec extension not available for entity-core DB — embedding phase will be skipped.",
            );
          }

          // Count pre-existing rows for accurate reporting
          const preNodeCount =
            graphDb.prepare("SELECT COUNT(*) as c FROM graph_nodes").get<
              { c: number }
            >()?.c ?? 0;
          const preEdgeCount =
            graphDb.prepare("SELECT COUNT(*) as c FROM graph_edges").get<
              { c: number }
            >()?.c ?? 0;

          // Import nodes
          const loomNodes = loomDb.prepare(
            "SELECT id, type, label, description, properties, source_instance, confidence, source_memory_id, created_at, updated_at, first_learned_at, last_confirmed_at, version, deleted FROM graph_nodes",
          ).all<GraphNode>();

          const totalNodes = loomNodes.length;
          emit(controller, {
            phase: "db",
            status: "Importing nodes...",
            nodes_processed: 0,
            total: totalNodes,
          });

          const insertNode = graphDb.prepare(
            `INSERT OR IGNORE INTO graph_nodes (id, type, label, description, properties, source_instance, confidence, source_memory_id, created_at, updated_at, first_learned_at, last_confirmed_at, version, deleted)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );

          graphDb.exec("BEGIN TRANSACTION");
          try {
            for (let i = 0; i < loomNodes.length; i++) {
              const n = loomNodes[i];
              insertNode.run(
                n.id,
                n.type,
                n.label,
                n.description ?? "",
                n.properties ?? "{}",
                n.source_instance ?? "entity-loom",
                n.confidence ?? 0.5,
                n.source_memory_id,
                n.created_at,
                n.updated_at,
                n.first_learned_at,
                n.last_confirmed_at,
                n.version ?? 1,
                n.deleted ?? 0,
              );
              if ((i + 1) % 100 === 0 || i === loomNodes.length - 1) {
                emit(controller, {
                  phase: "db",
                  status: "Importing nodes...",
                  nodes_processed: i + 1,
                  total: totalNodes,
                });
              }
            }
            graphDb.exec("COMMIT");
          } catch {
            graphDb.exec("ROLLBACK");
          }

          const postNodeCount =
            graphDb.prepare("SELECT COUNT(*) as c FROM graph_nodes").get<
              { c: number }
            >()?.c ?? 0;
          stats.nodes_imported = postNodeCount - preNodeCount;
          stats.nodes_skipped = totalNodes - stats.nodes_imported;

          // Import edges
          const loomEdges = loomDb.prepare(
            "SELECT id, from_id, to_id, type, properties, weight, evidence, created_at, updated_at, occurred_at, valid_until, last_confirmed_at, version, deleted FROM graph_edges",
          ).all<GraphEdge>();

          const totalEdges = loomEdges.length;
          emit(controller, {
            phase: "db",
            status: "Importing edges...",
            edges_processed: 0,
            total: totalEdges,
          });

          const insertEdge = graphDb.prepare(
            `INSERT OR IGNORE INTO graph_edges (id, from_id, to_id, type, properties, weight, evidence, created_at, updated_at, occurred_at, valid_until, last_confirmed_at, version, deleted)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );

          graphDb.exec("BEGIN TRANSACTION");
          try {
            for (let i = 0; i < loomEdges.length; i++) {
              const e = loomEdges[i];
              insertEdge.run(
                e.id,
                e.from_id,
                e.to_id,
                e.type,
                e.properties ?? "{}",
                e.weight ?? 0.5,
                e.evidence,
                e.created_at,
                e.updated_at,
                e.occurred_at,
                e.valid_until,
                e.last_confirmed_at,
                e.version ?? 1,
                e.deleted ?? 0,
              );
              if ((i + 1) % 100 === 0 || i === loomEdges.length - 1) {
                emit(controller, {
                  phase: "db",
                  status: "Importing edges...",
                  edges_processed: i + 1,
                  total: totalEdges,
                });
              }
            }
            graphDb.exec("COMMIT");
          } catch {
            graphDb.exec("ROLLBACK");
          }

          const postEdgeCount =
            graphDb.prepare("SELECT COUNT(*) as c FROM graph_edges").get<
              { c: number }
            >()?.c ?? 0;
          stats.edges_imported = postEdgeCount - preEdgeCount;
          stats.edges_skipped = totalEdges - stats.edges_imported;

          emit(controller, {
            phase: "db",
            done: true,
            nodes_imported: stats.nodes_imported,
            nodes_skipped: stats.nodes_skipped,
            edges_imported: stats.edges_imported,
            edges_skipped: stats.edges_skipped,
          });

          // === Phase 2: Embedding ===
          if (doEmbed && vectorAvailable) {
            const unembeddedNodes = graphDb.prepare(
              `SELECT gn.rowid, gn.id, gn.label, gn.description
               FROM graph_nodes gn
               LEFT JOIN vec_graph_nodes vgn ON gn.rowid = vgn.rowid
               WHERE vgn.rowid IS NULL
               AND gn.deleted = 0`,
            ).all<
              { rowid: number; id: string; label: string; description: string }
            >();

            const totalToEmbed = unembeddedNodes.length;

            if (totalToEmbed === 0) {
              emit(controller, {
                phase: "embed",
                status: "All nodes already have vector embeddings.",
                current: 0,
                total: 0,
                elapsed: "0s",
              });
            } else {
              emit(controller, {
                phase: "embed",
                status: "Embedding nodes for vector search...",
                current: 0,
                total: totalToEmbed,
                elapsed: "0s",
              });

              const embedStart = Date.now();
              const embedder = getEmbedder();
              await embedder.initialize();

              for (let i = 0; i < unembeddedNodes.length; i++) {
                const node = unembeddedNodes[i];
                try {
                  const text = node.description
                    ? `${node.label} ${node.description}`
                    : node.label;
                  const embedding = await embedder.embed(text);
                  if (embedding) {
                    const serialized = serializeVector(embedding);
                    graphDb.prepare(
                      "INSERT OR IGNORE INTO vec_graph_nodes (rowid, embedding) VALUES (?, ?)",
                    ).run(node.rowid, serialized);
                    stats.nodes_embedded++;
                  } else {
                    stats.nodes_embed_skipped++;
                  }
                } catch {
                  stats.nodes_embed_skipped++;
                }

                if ((i + 1) % 10 === 0 || i === unembeddedNodes.length - 1) {
                  emit(controller, {
                    phase: "embed",
                    status: "Embedding nodes for vector search...",
                    current: i + 1,
                    total: totalToEmbed,
                    elapsed: formatElapsed(Date.now() - embedStart),
                  });
                }
              }
            }
          }

          graphDb.close();

          // === Done ===
          const duration = formatElapsed(Date.now() - overallStart);
          emit(controller, {
            phase: "done",
            nodes_imported: stats.nodes_imported,
            nodes_skipped: stats.nodes_skipped,
            edges_imported: stats.edges_imported,
            edges_skipped: stats.edges_skipped,
            nodes_embedded: stats.nodes_embedded,
            nodes_embed_skipped: stats.nodes_embed_skipped,
            entity_core_restarted: false,
            duration,
          });
        } catch (error) {
          emit(controller, {
            phase: "error",
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          loomDb.close();
          await Deno.remove(tempPath).catch(() => {});

          // Always restart entity-core (with retries)
          if (mcpClient) {
            const MAX_RESTART_ATTEMPTS = 3;
            const RESTART_DELAYS = [2000, 4000, 8000];

            for (let attempt = 0; attempt < MAX_RESTART_ATTEMPTS; attempt++) {
              try {
                if (attempt > 0) {
                  emit(controller, {
                    phase: "restart",
                    status: `Retrying entity-core restart (${
                      attempt + 1
                    }/${MAX_RESTART_ATTEMPTS})...`,
                  });
                  await new Promise((resolve) =>
                    setTimeout(resolve, RESTART_DELAYS[attempt - 1])
                  );
                } else {
                  emit(controller, {
                    phase: "restart",
                    status: "Restarting entity-core...",
                  });
                }

                // Skip the initial identity pull — we just wrote to
                // entity-core's DB directly and don't need to pull
                // the (unchanged) identity back. This also avoids a
                // race where entity-core is still initialising when
                // the pull fires, causing "Connection closed" errors
                // on Windows.
                const connected = await mcpClient.connect({
                  skipSync: true,
                });
                if (connected) {
                  stats.entity_core_restarted = true;
                  emit(controller, {
                    phase: "restart",
                    status: "Entity-core restarted successfully.",
                  });
                  break;
                }
              } catch {
                // connect() threw — will retry if attempts remain
              }
            }

            if (!stats.entity_core_restarted) {
              emit(controller, {
                phase: "restart",
                status:
                  `WARNING: Failed to restart entity-core after ${MAX_RESTART_ATTEMPTS} attempts. ` +
                  "Please restart Psycheros to restore entity-core.",
              });
            }
          }

          // Emit a final done event so the frontend picks up the
          // correct entity_core_restarted status after the restart
          // attempt. The frontend takes the last "done" event.
          emit(controller, {
            phase: "done",
            nodes_imported: stats.nodes_imported,
            nodes_skipped: stats.nodes_skipped,
            edges_imported: stats.edges_imported,
            edges_skipped: stats.edges_skipped,
            nodes_embedded: stats.nodes_embedded,
            nodes_embed_skipped: stats.nodes_embed_skipped,
            entity_core_restarted: stats.entity_core_restarted,
            duration: formatElapsed(Date.now() - overallStart),
          });

          closeQuietly(controller);
        }
      },
    });

    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
      { status: 500, headers: JSON_HEADERS },
    );
  }
}
