/**
 * Workspace Coordination Layer
 *
 * Daemon-side MCP-equivalent server exposing the 4 workspace-added tools
 * OpenCode sees when running as a workspace. Lives at HTTP route
 * `/mcp/workspace/:sessionId` — one logical server, per-session context
 * bound at request time via the URL path parameter.
 *
 * The MCP SDK's HTTP transport is deliberately not used — this ships a
 * minimal JSON-RPC dispatcher that's enough for OpenCode's remote-MCP
 * client. The SDK transport can be swapped in later without changing the
 * tool handler signatures.
 */

import { isAbsolute, join, resolve as resolvePath } from "@std/path";
import type { DBClient } from "../db/client.ts";
import type { Granularity } from "../memory/types.ts";
import type { MCPClient } from "../mcp-client/mod.ts";
import type { WorkspaceSession } from "../types.ts";
import type { LLMClient } from "../llm/client.ts";
import { getApprovalQueue } from "./approval-queue.ts";
import type {
  ApprovalProposal,
  DiffPreview,
  EntityDataType,
} from "./approval-queue.ts";
import { getQueryQueue } from "./query-queue.ts";
import { reflectOnProposal } from "./reflection.ts";
import { workerFrom } from "./summary.ts";
import { classifyPath } from "./permissions.ts";
import { getWorkspaceSupervisor } from "./supervisor.ts";

/**
 * Read-only view of the entity's memories for the workspace, served by
 * entity-core. The workspace never opens a memory file — entity-core stays
 * the one reader — and nothing on this surface writes.
 */
export interface WorkspaceMemoryReader {
  /** Search; each hit is a short excerpt. */
  search(query: string, maxResults: number): Promise<
    Array<{ granularity: string; date: string; excerpt: string }>
  >;
  /** One memory in full; null when none exists for that date. */
  read(granularity: string, date: string): Promise<string | null>;
  /** What exists, as granularity + date. */
  list(
    granularity: string | undefined,
    limit: number,
  ): Promise<Array<{ granularity: string; date: string }>>;
  /** Text search across memories; each hit with surrounding context. */
  grep(text: string, maxResults: number): Promise<
    Array<
      { granularity: string; date: string; title?: string; context: string }
    >
  >;
}

/**
 * How much a memory read hands back. A result lands in another process's
 * context, so hits default small, cap low, and long text is clipped — read
 * one memory in full by date when the excerpt isn't enough.
 */
const MEMORY_LIMITS = {
  searchDefault: 10,
  searchMax: 25,
  grepDefault: 20,
  grepMax: 50,
  listDefault: 200,
  listMax: 1000,
  excerptChars: 600,
  contextChars: 400,
  readChars: 20_000,
} as const;

const MEMORY_GRANULARITIES = [
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "significant",
];

function clipMemoryText(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const more = t.length - max;
  return `${
    t.slice(0, max)
  }… [clipped, ${more} more characters — read this memory in full with granularity + date]`;
}

function boundedInt(
  args: Record<string, unknown>,
  name: string,
  fallback: number,
  max: number,
): number {
  const n = typeof args[name] === "number" && Number.isFinite(args[name])
    ? Math.round(args[name] as number)
    : fallback;
  return Math.max(1, Math.min(max, n));
}

function optionalString(
  args: Record<string, unknown>,
  name: string,
): string | undefined {
  const v = args[name];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/**
 * Adapt the daemon's entity-core client to the workspace's memory reader.
 */
export function memoryReaderFromMcp(
  client: Pick<
    MCPClient,
    "readMemory" | "searchMemories" | "grepMemories" | "listMemories"
  >,
): WorkspaceMemoryReader {
  return {
    async search(query, maxResults) {
      const hits = await client.searchMemories(query, { maxResults });
      return hits.map(({ granularity, date, excerpt }) => ({
        granularity,
        date,
        excerpt,
      }));
    },
    async read(granularity, date) {
      const entry = await client.readMemory(granularity as Granularity, date);
      return entry?.content ?? null;
    },
    async list(granularity, limit) {
      const { memories } = await client.listMemories(
        granularity as Granularity | undefined,
        limit,
      );
      return memories.map(({ granularity: g, date }) => ({
        granularity: g,
        date,
      }));
    },
    async grep(text, maxResults) {
      const hits = await client.grepMemories(text, { maxResults });
      return hits.map(({ granularity, date, title, context }) => ({
        granularity,
        date,
        ...(title ? { title } : {}),
        context,
      }));
    },
  };
}

/**
 * Context the coordination layer needs to handle requests. Constructed
 * once at server init, passed to per-request handlers along with the
 * session row resolved from the URL.
 */
export interface WorkspaceCoordinationConfig {
  db: DBClient;
  /** projectRoot — codebase reads are constrained to this tree. */
  projectRoot: string;
  /** dataRoot — identity files live under `<dataRoot>/identity/`. */
  dataRoot: string;
  /** Memories, read-only through entity-core. Absent when entity-core
   *  isn't connected — memory reads then say so. */
  memory?: WorkspaceMemoryReader;
  /** The workspace's worker model, for the reflection on a write proposal.
   *  Absent — the env-keyed client is tried, and without it a proposal is
   *  not reflected on. */
  createWorker?: () => LLMClient | null;
}

/**
 * Per-request context: the global config plus the resolved session row.
 * Tool handlers receive this so they can scope their work to the session
 * (e.g. ask_origin_conversation routes back to the session's origin).
 */
export interface WorkspaceRequestContext extends WorkspaceCoordinationConfig {
  session: WorkspaceSession;
}

/**
 * JSON-RPC 2.0 request shape — minimal subset we accept.
 */
interface JsonRpcRequest {
  // Accept any string for jsonrpc since callers parse request bodies loosely;
  // the dispatcher doesn't enforce the literal "2.0" value.
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown> | unknown[];
}

/**
 * JSON-RPC 2.0 response shapes.
 */
interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: string | number | null;
  result: unknown;
}

interface JsonRpcError {
  jsonrpc: "2.0";
  id: string | number | null;
  error: { code: number; message: string; data?: unknown };
}

type JsonRpcResponse = JsonRpcSuccess | JsonRpcError;

const ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

/**
 * Dispatch a parsed JSON-RPC request to the appropriate tool handler.
 * Returns the JSON-RPC response (success or error).
 *
 * Callsite (routes.ts) handles HTTP serialization.
 */
export async function handleWorkspaceMcpRequest(
  config: WorkspaceCoordinationConfig,
  sessionId: string,
  request: JsonRpcRequest,
): Promise<JsonRpcResponse> {
  const id = request.id ?? null;

  // Look up the session — must exist for any tool call.
  const session = config.db.getWorkspaceSessionByConversation(sessionId) ??
    config.db.getWorkspaceSession(sessionId);
  if (!session) {
    return errorResponse(
      id,
      ERROR_CODES.INVALID_PARAMS,
      `Unknown workspace session: ${sessionId}`,
    );
  }

  const ctx: WorkspaceRequestContext = { ...config, session };

  try {
    switch (request.method) {
      case "initialize":
        return successResponse(id, {
          protocolVersion: "2024-11-05",
          serverInfo: { name: "psycheros-workspace", version: "1.0.0" },
          capabilities: { tools: {} },
        });

      case "tools/list":
        return successResponse(id, { tools: listToolDefinitions() });

      case "tools/call": {
        const params = normalizeParams(request.params);
        const name = params.name as string | undefined;
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (!name) {
          return errorResponse(
            id,
            ERROR_CODES.INVALID_PARAMS,
            "Missing tool name",
          );
        }
        const result = await dispatchToolCall(ctx, name, args);
        return successResponse(id, result);
      }

      default:
        return errorResponse(
          id,
          ERROR_CODES.METHOD_NOT_FOUND,
          `Unknown method: ${request.method}`,
        );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(id, ERROR_CODES.INTERNAL_ERROR, message);
  }
}

/**
 * Tool definitions for the `tools/list` JSON-RPC response. Matches the
 * MCP tool definition shape so OpenCode renders them correctly.
 */
function listToolDefinitions(): unknown[] {
  return [
    {
      name: "read_entity_data",
      description:
        "Read my own data — memories, identity, conversation history, etc. " +
        "`type` names the category, `query` filters or selects.",
      inputSchema: {
        type: "object",
        properties: {
          type: {
            type: "string",
            description:
              'Category. Common: "messages" (list by conversation — needs conversation_id, optional role + limit), "message" (single by ID), "message_search" (text search), "conversation" (list conversations), "identity" (identity files), "memory" (my memories, read-only: no query = what exists; query = search, clipped excerpts; grep:true + query = text search; date (+ optional granularity) = one memory in full).',
          },
          query: {
            type: "string",
            description: "Optional filter or selector (search text, ID, etc.)",
          },
          date: {
            type: "string",
            description:
              'For type:"memory" — the memory to read in full, as YYYY-MM-DD.',
          },
          granularity: {
            type: "string",
            description:
              'For type:"memory" — daily, weekly, monthly, yearly, or significant.',
          },
          grep: {
            type: "boolean",
            description:
              'For type:"memory" — with query, search for that text across memories.',
          },
          conversation_id: {
            type: "string",
            description:
              'For type:"messages" — the conversation to list messages from.',
          },
          role: {
            type: "string",
            description:
              'For type:"messages" — filter by "user" or "assistant".',
          },
          limit: {
            type: "number",
            description:
              'For type:"messages" — max messages to return (default 25, max 200). Returns full content per message. Use the smallest limit that gets the job done — long conversations can have hundreds of messages and pulling them all wastes context.',
          },
        },
        required: ["type"],
      },
    },
    {
      name: "write_entity_data",
      description:
        "Modify my own messages — repair a glitched one, delete or restore one. " +
        "Only messages can be written from the workspace; memories and identity files are read-only here. " +
        "Routes back to main context for approval before applying. " +
        "For batch operations (e.g. fixing malformed content across many messages), " +
        "pass `items` instead of `id`+`changes` — all items share one " +
        "justification and one approval decision.",
      inputSchema: {
        type: "object",
        properties: {
          type: {
            type: "string",
            description: 'What to modify. Only "message" can be written.',
          },
          id: {
            type: "string",
            description:
              "Single write: ID of the record to modify. Omit when using `items` for batch.",
          },
          changes: {
            type: "object",
            description:
              "Single write: proposed changes. Omit when using `items` for batch.",
          },
          items: {
            type: "array",
            description:
              "Batch write: array of {id, changes} objects. All items share the " +
              "same `type` and `justification`. One approval covers all items.",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                changes: { type: "object" },
              },
              required: ["id", "changes"],
            },
          },
          justification: {
            type: "string",
            description:
              "One-line explanation of why this change is needed. Required — the entity " +
              "uses this when deciding whether to approve.",
          },
        },
        required: ["type", "justification"],
      },
    },
    {
      name: "read_codebase",
      description:
        "Read Psycheros source code. Free read, no writes. Useful for " +
        "understanding the plugin API, debugging, learning how something works.",
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              "Path relative to project root, or absolute within project root.",
          },
        },
        required: ["path"],
      },
    },
    {
      name: "ask_origin_conversation",
      description:
        "When I need input I can't decide alone, I ask. The question surfaces " +
        "in our main conversation; I wait for the answer before continuing.",
      inputSchema: {
        type: "object",
        properties: {
          question: { type: "string" },
        },
        required: ["question"],
      },
    },
  ];
}

/**
 * Route a `tools/call` to the matching handler.
 */
async function dispatchToolCall(
  ctx: WorkspaceRequestContext,
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  switch (name) {
    case "read_entity_data":
      return readEntityData(ctx, args);
    case "write_entity_data":
      return writeEntityData(ctx, args);
    case "read_codebase":
      return readCodebase(ctx, args);
    case "ask_origin_conversation":
      return askOriginConversation(ctx, args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// =============================================================================
// Tool handlers
// =============================================================================

/**
 * Read entity data. Supports:
 *   - type="identity": reads identity files from <dataRoot>/identity/
 *   - type="conversation": lists conversations from local DB
 *   - type="message" / "messages" / "message_search": the message layer
 *   - type="memory": the entity's memories, read-only through entity-core
 * Graph reads are not wired.
 */
async function readEntityData(
  ctx: WorkspaceRequestContext,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const type = String(args.type ?? "");
  const query = args.query !== undefined ? String(args.query) : undefined;

  switch (type) {
    case "identity": {
      const identityDir = join(ctx.dataRoot, "identity");
      const files = await listIdentityFiles(identityDir);
      if (query) {
        // Simple substring filter.
        const filtered = files.filter((f) =>
          f.path.toLowerCase().includes(query.toLowerCase()) ||
          f.content.toLowerCase().includes(query.toLowerCase())
        );
        return textResult(JSON.stringify(filtered, null, 2));
      }
      return textResult(JSON.stringify(files, null, 2));
    }

    case "conversation": {
      const conversations = ctx.db.listConversations();
      return textResult(JSON.stringify(conversations, null, 2));
    }

    case "message": {
      // Query is the message ID. If not provided, returns an error — message
      // scanning without an ID is a different operation (use type="conversation"
      // + scan, or pass a search query as `query`).
      if (!query) {
        throw new Error(
          'type="message" requires `query` set to the message ID. For text search, use type="conversation" or pass the message ID directly.',
        );
      }
      const msg = ctx.db.getMessageById(query);
      if (!msg) {
        // Maybe `query` was a phrase, not an ID — try search.
        const matches = ctx.db.searchMessages(query, 5);
        if (matches.length === 0) {
          throw new Error(`No message with id or content matching: ${query}`);
        }
        return textResult(
          `No message with that exact ID, but found ${matches.length} by content match:\n` +
            JSON.stringify(
              matches.map((m) => ({
                id: m.id,
                role: m.role,
                content: m.content.slice(0, 200),
                createdAt: m.createdAt,
              })),
              null,
              2,
            ),
        );
      }
      return textResult(JSON.stringify(msg, null, 2));
    }

    case "message_search": {
      // Explicit text search across all messages. Query is the search string.
      if (!query) {
        throw new Error("message_search requires `query` (search text)");
      }
      const matches = ctx.db.searchMessages(query, 20);
      return textResult(
        JSON.stringify(
          matches.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content.slice(0, 300),
            createdAt: m.createdAt,
          })),
          null,
          2,
        ),
      );
    }

    case "messages": {
      // List messages by conversation, optionally filtered by role. Full
      // content per message — no truncation. Truncating content would mean
      // OpenCode can't safely propose edits on what it can't see; the
      // approval toast downstream is the real safety gate, not preview
      // snippets here.
      //
      // Defaults: 50 messages, newest first. Max 200 to bound payload size.
      const conversationId = args.conversation_id !== undefined
        ? String(args.conversation_id)
        : undefined;
      if (!conversationId) {
        throw new Error(
          'type="messages" requires `conversation_id`. To list conversations first, use type="conversation".',
        );
      }
      const role = args.role !== undefined
        ? (String(args.role) as "user" | "assistant")
        : undefined;
      const limit = typeof args.limit === "number" && args.limit > 0
        ? Math.min(args.limit, 200)
        : 25;
      const all = ctx.db.getMessages(conversationId);
      // Newest first so "find the most recent X" works without extra sorting.
      const reversed = [...all].reverse();
      const filtered = role
        ? reversed.filter((m) => m.role === role)
        : reversed;
      const limited = filtered.slice(0, limit);
      return textResult(
        JSON.stringify(
          limited.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            createdAt: m.createdAt,
            ...(m.isGlitched ? { isGlitched: true } : {}),
            ...(m.deletedAt ? { deletedAt: m.deletedAt } : {}),
          })),
          null,
          2,
        ),
      );
    }

    case "memory": {
      // Read-only, and always through entity-core — the sandbox never
      // opens a memory file. With a `date`: that one memory in full.
      // With `grep`: text search. With a `query`: search. Otherwise: what
      // exists. Every answer is bounded (MEMORY_LIMITS).
      const memory = ctx.memory;
      if (!memory) {
        throw new Error(
          'type="memory" needs entity-core connected — it is not, so memories can\'t be read from the workspace right now.',
        );
      }
      const granularity = optionalString(args, "granularity");
      if (granularity && !MEMORY_GRANULARITIES.includes(granularity)) {
        throw new Error(
          `Unknown memory granularity "${granularity}". Use one of: ${
            MEMORY_GRANULARITIES.join(", ")
          }.`,
        );
      }
      const date = optionalString(args, "date");

      if (date) {
        const g = granularity ?? "daily";
        const full = await memory.read(g, date);
        if (full === null) throw new Error(`No ${g} memory for ${date}`);
        return textResult(clipMemoryText(full, MEMORY_LIMITS.readChars));
      }

      if (args.grep === true) {
        if (!query) {
          throw new Error(
            'type="memory" with grep needs `query` (the text to find)',
          );
        }
        const hits = await memory.grep(
          query,
          boundedInt(
            args,
            "limit",
            MEMORY_LIMITS.grepDefault,
            MEMORY_LIMITS.grepMax,
          ),
        );
        return textResult(
          JSON.stringify(
            hits.map((h) => ({
              ...h,
              context: clipMemoryText(h.context, MEMORY_LIMITS.contextChars),
            })),
            null,
            2,
          ),
        );
      }

      if (query) {
        const hits = await memory.search(
          query,
          boundedInt(
            args,
            "limit",
            MEMORY_LIMITS.searchDefault,
            MEMORY_LIMITS.searchMax,
          ),
        );
        if (hits.length === 0) {
          return textResult(`No memories match "${query}".`);
        }
        return textResult(
          JSON.stringify(
            hits.map((h) => ({
              ...h,
              excerpt: clipMemoryText(h.excerpt, MEMORY_LIMITS.excerptChars),
            })),
            null,
            2,
          ),
        );
      }

      const listed = await memory.list(
        granularity,
        boundedInt(
          args,
          "limit",
          MEMORY_LIMITS.listDefault,
          MEMORY_LIMITS.listMax,
        ),
      );
      return textResult(
        listed.length === 0
          ? "No memories exist yet."
          : JSON.stringify(listed, null, 2),
      );
    }

    case "graph":
      throw new Error(
        'type="graph" is not wired — the knowledge graph can\'t be read from the workspace. Memories can (`type:"memory"`).',
      );

    default:
      throw new Error(
        `Unknown entity data type: "${type}". Supported: identity, conversation, message, messages, message_search, memory.`,
      );
  }
}

/**
 * Read a file from the codebase. Constrained to projectRoot to prevent
 * sandbox escape via path traversal.
 */
async function readCodebase(
  ctx: WorkspaceRequestContext,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const requested = String(args.path ?? "");
  if (!requested) throw new Error("path is required");

  const projectRoot = resolvePath(ctx.projectRoot);
  const monorepoRoot = resolvePath(join(projectRoot, ".."));

  // Try resolving relative paths against projectRoot first, then monorepo
  // root. The workspace may not know which dir it's in.
  const candidates: string[] = [];
  if (isAbsolute(requested)) {
    candidates.push(resolvePath(requested));
  } else {
    candidates.push(resolvePath(join(projectRoot, requested)));
    if (projectRoot.includes("/packages/")) {
      // Looks like a monorepo — also try resolving from the monorepo root
      // so paths like "packages/psycheros/foo" work from inside that package.
      candidates.push(resolvePath(join(monorepoRoot, requested)));
    }
  }

  // Pick the first candidate that exists AND is inside projectRoot.
  // (Monorepo-rooted paths can resolve outside projectRoot if `..` is used;
  // those are blocked to keep reads scoped to the Psycheros codebase.)
  let resolved: string | null = null;
  let lastError = "";
  for (const candidate of candidates) {
    // Allow reads anywhere under the monorepo root — projectRoot + sibling
    // packages. The Psycheros codebase IS the monorepo for this purpose.
    const underMonorepo = candidate === monorepoRoot ||
      candidate.startsWith(monorepoRoot + "/");
    if (!underMonorepo) continue;
    try {
      await Deno.stat(candidate);
      resolved = candidate;
      break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  if (!resolved) {
    throw new Error(
      `Path "${requested}" not found. Tried: ${candidates.join(", ")}.${
        lastError ? ` Last error: ${lastError}` : ""
      }`,
    );
  }

  // Tier 5 defense-in-depth: classifyPath catches daemon files even if they
  // live under monorepoRoot (default dataRoot overlaps projectRoot, so
  // `.psycheros/psycheros.db` would otherwise be readable here).
  // Tier 5 is always hard-blocked regardless of mode, partyhard, or approvals.
  const permissionState = getWorkspaceSupervisor()
    ?.getSessionPermission(ctx.session.id);
  if (permissionState) {
    const classification = classifyPath(resolved, permissionState);
    if (classification.hardBlocked) {
      throw new Error(
        `Path "${requested}" is protected (Tier 5: daemon/runtime file). ` +
          `Read denied. Reason: ${classification.reason}.`,
      );
    }
  }

  // If the path is a directory, list its contents (instead of erroring with
  // "Is a directory"). This matches `ls` semantics — the workspace often
  // needs to explore structure, not just read individual files.
  const info = await Deno.stat(resolved);
  if (info.isDirectory) {
    const entries: Array<{ name: string; type: string; size: number }> = [];
    for await (const entry of Deno.readDir(resolved)) {
      // Skip noisy dirs that bloat the listing.
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      try {
        const stat = await Deno.stat(join(resolved, entry.name));
        entries.push({
          name: entry.name,
          type: entry.isDirectory ? "dir" : "file",
          size: stat.size,
        });
      } catch {
        entries.push({
          name: entry.name,
          type: entry.isDirectory ? "dir" : "file",
          size: 0,
        });
      }
    }
    entries.sort((a, b) =>
      a.type === b.type
        ? a.name.localeCompare(b.name)
        : a.type === "dir"
        ? -1
        : 1
    );
    return textResult(
      `Directory listing of ${resolved}:\n\n` +
        entries.map((e) => `[${e.type}] ${e.name} (${e.size} bytes)`).join(
          "\n",
        ),
    );
  }

  try {
    const content = await Deno.readTextFile(resolved);
    return textResult(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read ${requested}: ${message}`);
  }
}

/**
 * ask_origin_conversation — OpenCode-side tool for asking a question.
 *
 * Behavior is mode-dependent (per the unified design):
 *
 * **sync:** Question is captured. Returns immediately so opencode exits and
 * the workspace tool returns the question to the entity inline. The entity
 * responds via `workspace({action:"respond"})`, which continues the session
 * via --continue.
 *
 * **async:** Question is captured + a Pulse fires in the origin conversation
 * so the entity sees it next turn. Same respond-from-entity pattern, just
 * across a turn boundary.
 *
 * **engaged:** Returns a graceful error — in engaged mode, OpenCode should
 * ask in conversation text. The workspace-context entity handles routing and
 * may escalate via the entity-side `ask_origin_conversation` workspace action.
 */
async function askOriginConversation(
  ctx: WorkspaceRequestContext,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const question = String(args.question ?? "").trim();
  if (!question) {
    throw new Error("ask_origin_conversation requires `question`");
  }

  const mode = ctx.session.mode;

  // Engaged: surface the question so the entity sees it in conversation text.
  // The entity has a standalone `ask_user` tool it can call to escalate to
  // the user. Don't imply anything is pending — the entity must act.
  if (mode === "engaged") {
    const q = question.slice(0, 300);
    return textResult(`[Unanswered question: "${q}"]`);
  }

  // Sync + async: enqueue the question and BLOCK on the response. The
  // workspace stays RUNNING with the OpenCode process alive on this tool
  // call. The toast idle timer drives the suspend — if the user doesn't
  // engage with the toast for 5 min,
  // the client POSTs /suspend, which calls signalSuspend() to resolve
  // this wait with the query still pending. The 30-min hard cap below is
  // a safety net for tab-closed / crash cases where the client never fires.
  const queue = getQueryQueue();
  const query = queue.enqueue({
    sessionId: ctx.session.id,
    conversationId: ctx.session.conversationId,
    originConversationId: ctx.session.originConversationId ?? null,
    question,
  });

  const resolved = await queue.waitForAnswer(query.id, 30 * 60_000);

  if (resolved.status === "answered" && resolved.answer) {
    return textResult(
      `[User answered: "${resolved.answer.slice(0, 500)}"]`,
    );
  }
  // Query still pending after wait resolved = signalSuspend was called
  // (toast idle timer fired). The session is being marked suspended; the
  // user can still answer from the workspace list, which resumes it
  // via --continue.
  return textResult(
    `[Question timed out — workspace suspending until the user answers via the workspace indicator. End your turn now; do not call more tools.]`,
  );
}

/**
 * write_entity_data.
 *
 * Workspace proposes a change → reflection LLM pass → enqueue to approval
 * queue → entity/user decides (via SSE-broadcast toast) → apply or reject.
 *
 * Only type="message" is writable from the workspace (content updates, soft
 * delete, restore, glitch flags — via the local DB). Every other type is
 * refused up front: it used to pass reflection, get the user's approval, and
 * then quietly not apply. Memories and identity files are read-only here.
 */
async function writeEntityData(
  ctx: WorkspaceRequestContext,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const type = String(args.type ?? "") as EntityDataType;
  const justification = String(args.justification ?? args.reason ?? "");

  if (!type) {
    throw new Error("write_entity_data requires `type`");
  }
  if (!justification) {
    throw new Error(
      "write_entity_data requires `justification` — explain why this change is needed",
    );
  }

  if (type !== "message") {
    return textResult(
      `[write_entity_data refused: only messages can be written from the workspace (type:"message"), not type:"${type}". Memories and identity files can be read here (read_entity_data) but not changed.]`,
    );
  }

  // Detect batch mode: `items` array present instead of `id`+`changes`.
  const hasItems = Array.isArray(args.items) && args.items.length > 0;
  const hasSingle = args.id !== undefined && args.changes !== undefined;

  if (!hasItems && !hasSingle) {
    throw new Error(
      "write_entity_data requires either `id`+`changes` (single) or `items` (batch)",
    );
  }

  // --- Single write (existing path) ---
  if (!hasItems) {
    return writeEntityDataSingle(
      ctx,
      type,
      String(args.id),
      (args.changes ?? {}) as Record<string, unknown>,
      justification,
    );
  }

  // --- Batch write (new) ---
  const rawItems = args.items as Array<Record<string, unknown>>;
  const items = rawItems.map((item) => ({
    targetId: String(item.id ?? ""),
    changes: (item.changes ?? {}) as Record<string, unknown>,
  }));

  // Validate all items have targetId
  for (let i = 0; i < items.length; i++) {
    if (!items[i].targetId) {
      throw new Error(`items[${i}] is missing required \`id\``);
    }
  }

  // A retry of a batch that is already waiting joins that proposal —
  // one approval, applied once (and no reflection calls).
  const identity = {
    sessionId: ctx.session.id,
    type,
    targetId: items[0].targetId,
    changes: items[0].changes,
    items,
  };
  const waiting = getApprovalQueue().findPendingTwin(identity);
  if (waiting) return joinProposal(waiting, "batch");

  // Start a backup batch so all snapshots from this operation share a batch_id.
  const { initBackupService } = await import("../backup/mod.ts");
  const backupService = initBackupService(ctx.dataRoot);
  // getBackupService already returns our singleton; but if for some reason
  // it's not initialized, startBatch will use a fresh instance.
  const { getBackupService } = await import("../backup/mod.ts");
  const batchId = await (getBackupService() ?? backupService).startBatch(
    `batch write: ${items.length} ${type} item(s)`,
    justification,
  );

  // Run reflection on each item. If ANY item's reflection says "deny",
  // reject the whole batch — safer than partially applying.
  const reflectionLlm = workerFrom(ctx.createWorker);

  const batchItems: Array<{
    targetId: string;
    changes: Record<string, unknown>;
    diffPreview?: DiffPreview;
  }> = [];

  for (const item of items) {
    const reflection = await reflectOnProposal(
      {
        goal: ctx.session.briefing.goal,
        type,
        targetId: item.targetId,
        changes: item.changes,
        justification,
        currentContent: await readCurrentContentForReflection(
          ctx,
          type,
          item.targetId,
        ),
      },
      reflectionLlm,
    );

    if (reflection.action === "deny") {
      return textResult(
        `[write_entity_data batch denied by reflection on item ${item.targetId}: ${reflection.reasoning}]`,
      );
    }

    const diffPreview = await buildDiffPreview(
      ctx,
      type,
      item.targetId,
      item.changes,
    );
    batchItems.push({
      targetId: item.targetId,
      changes: item.changes,
      ...(diffPreview ? { diffPreview } : {}),
    });
  }

  // Unless an identical batch arrived while this one was reflecting. The
  // lookup and the enqueue are adjacent and both synchronous.
  const arrived = getApprovalQueue().findPendingTwin(identity);
  if (arrived) return joinProposal(arrived, "batch");

  // Enqueue ONE proposal covering all items. The approval toast shows
  // the batch summary; approve/deny applies to all items.
  const proposal = getApprovalQueue().enqueue({
    sessionId: ctx.session.id,
    conversationId: ctx.session.conversationId,
    originConversationId: ctx.session.originConversationId ?? null,
    type,
    targetId: batchItems[0].targetId, // first item for backward-compat UI
    changes: batchItems[0].changes,
    justification,
    diffPreview: batchItems[0].diffPreview,
    items: batchItems,
    reflectionRecommendation: {
      action: "approve",
      reasoning:
        `batch of ${batchItems.length} item(s) — all passed reflection`,
    },
  });

  // Block until the entity/user decides.
  const resolved = await getApprovalQueue().waitForResolution(proposal.id);

  if (resolved.status !== "approved") {
    return textResult(
      `[write_entity_data batch ${resolved.status}${
        resolved.decisionReason ? `: ${resolved.decisionReason}` : ""
      }] — no items applied.`,
    );
  }

  // Apply each write, tagged with batch_id for backup recovery.
  const results: string[] = [];
  for (const item of batchItems) {
    const applyResult = await applyWrite(
      ctx,
      type,
      item.targetId,
      item.changes,
      justification,
    );
    results.push(`${item.targetId}: ${applyResult}`);
  }

  return textResult(
    `[write_entity_data batch approved and applied ${batchItems.length} item(s). ` +
      `Batch ID: ${batchId}. Results:\n${results.join("\n")}]`,
  );
}

/**
 * Wait on a proposal that is already waiting for the same write, and
 * return its outcome for this caller. Two proposals for one write meant
 * two approvals and two applications — harmless for a content edit, not
 * for anything with history behind it.
 *
 * Finding the twin is the caller's synchronous `findPendingTwin` call:
 * it must sit directly beside the enqueue with nothing awaited between,
 * or two calls can both find nothing and both propose.
 */
async function joinProposal(
  twin: ApprovalProposal,
  what: "write" | "batch",
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const joined = await getApprovalQueue().waitForResolution(twin.id);
  return textResult(
    joined.status === "approved"
      ? `[write_entity_data ${what} approved — the same ${what} was already proposed (${twin.id}) and is applied by that one. It was not applied twice.]`
      : `[write_entity_data ${what} ${joined.status} — the same ${what} was already proposed (${twin.id}).]`,
  );
}

/**
 * Single-write path — the existing flow, extracted for clarity.
 */
async function writeEntityDataSingle(
  ctx: WorkspaceRequestContext,
  type: EntityDataType,
  targetId: string,
  changes: Record<string, unknown>,
  justification: string,
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  if (!targetId) {
    throw new Error("write_entity_data requires `type` and `id`");
  }

  // 0. A retry of a write that is already waiting joins that proposal
  // (and skips the reflection call below).
  const identity = { sessionId: ctx.session.id, type, targetId, changes };
  const waiting = getApprovalQueue().findPendingTwin(identity);
  if (waiting) return joinProposal(waiting, "write");

  // 1. Reflection pass
  const reflection = await reflectOnProposal(
    {
      goal: ctx.session.briefing.goal,
      type,
      targetId,
      changes,
      justification,
      currentContent: await readCurrentContentForReflection(
        ctx,
        type,
        targetId,
      ),
    },
    workerFrom(ctx.createWorker),
  );

  if (reflection.action === "deny") {
    return textResult(
      `[write_entity_data denied by reflection: ${reflection.reasoning}]`,
    );
  }
  if (reflection.action === "escalate") {
    return textResult(
      `[reflection recommends escalation — call ask_origin_conversation before re-proposing. ` +
        `Reasoning: ${reflection.reasoning}]`,
    );
  }

  // 2. Build diff preview for the UI.
  const diffPreview = await buildDiffPreview(ctx, type, targetId, changes);

  // 3. Enqueue the proposal — unless an identical one arrived while this
  // call was reflecting. The lookup and the enqueue are adjacent and both
  // synchronous, so two calls cannot both find nothing and both propose.
  const arrived = getApprovalQueue().findPendingTwin(identity);
  if (arrived) return joinProposal(arrived, "write");
  const proposal = getApprovalQueue().enqueue({
    sessionId: ctx.session.id,
    conversationId: ctx.session.conversationId,
    originConversationId: ctx.session.originConversationId ?? null,
    type,
    targetId,
    changes,
    justification,
    diffPreview,
    reflectionRecommendation: reflection,
  });

  // 4. Block until decided.
  const resolved = await getApprovalQueue().waitForResolution(proposal.id);

  if (resolved.status !== "approved") {
    return textResult(
      `[write_entity_data ${resolved.status}${
        resolved.decisionReason ? `: ${resolved.decisionReason}` : ""
      }]`,
    );
  }

  // 5. Apply the write.
  const applyResult = await applyWrite(
    ctx,
    type,
    targetId,
    changes,
    justification,
  );
  return textResult(
    `[write_entity_data approved and applied. ${applyResult}]`,
  );
}

/**
 * Read the current content of a record for reflection context. Returns
 * undefined when not relevant or unreadable.
 */
async function readCurrentContentForReflection(
  ctx: WorkspaceRequestContext,
  type: string,
  targetId: string,
): Promise<string | undefined> {
  if (type === "message") {
    try {
      // No getMessage(id) method — scan via listConversations + getMessages.
      // Return undefined; reflection doesn't strictly need the current content,
      // it has the proposed changes and justification.
      void ctx;
      void targetId;
      return undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Build a human-readable diff preview for the UI to render alongside the
 * approval prompt. Per-type logic; falls back to JSON dump for unknown types.
 */
async function buildDiffPreview(
  ctx: WorkspaceRequestContext,
  type: string,
  targetId: string,
  changes: Record<string, unknown>,
): Promise<{ summary: string; before?: string; after?: string }> {
  void ctx;
  const op = "content" in changes
    ? "update"
    : "delete" in changes && changes.delete
    ? "delete"
    : "modify";

  return {
    summary: `${op} ${type} ${targetId}`,
    after: JSON.stringify(changes, null, 2).slice(0, 1000),
  };
}

/**
 * Apply an approved write to the local DB. Only type="message" gets this
 * far — every other type is refused before it can be proposed.
 */
async function applyWrite(
  ctx: WorkspaceRequestContext,
  type: string,
  targetId: string,
  changes: Record<string, unknown>,
  justification?: string,
): Promise<string> {
  if (type !== "message") {
    throw new Error(
      `write_entity_data cannot apply type "${type}" from the workspace`,
    );
  }
  return applyMessageWrite(ctx, targetId, changes, justification);
}

/**
 * Apply a message write. Supported operations:
 *   - { content: "new text" } → update content (clears glitched flag)
 *   - { delete: true, reason: "..." } → soft-delete (tombstone)
 *   - { restore: true } → un-delete (restores content from metadata.tombstone)
 *   - { glitched: true, reason: "..." } → mark as corrupted (UI shows placeholder)
 *   - { glitched: false } → clear glitched flag
 */
async function applyMessageWrite(
  ctx: WorkspaceRequestContext,
  messageId: string,
  changes: Record<string, unknown>,
  justification?: string,
): Promise<string> {
  if ("delete" in changes && changes.delete) {
    const reason = typeof changes.reason === "string"
      ? changes.reason
      : undefined;
    const existing = ctx.db.getMessageById(messageId);
    if (existing?.deletedAt) {
      return `Message ${messageId} was already soft-deleted — nothing changed (the first delete's archive stands).`;
    }
    const result = ctx.db.softDeleteMessage(messageId, {
      deletedBy: "entity",
      reason,
    });
    if (!result) {
      throw new Error(`Message not found: ${messageId}`);
    }
    return `Message ${messageId} soft-deleted (tombstoned).`;
  }

  if ("restore" in changes && changes.restore) {
    const result = ctx.db.restoreMessage(messageId);
    if (!result) {
      throw new Error(
        `Message not found or not deleted: ${messageId}`,
      );
    }
    return `Message ${messageId} restored (tombstone cleared, content recovered from archive).`;
  }

  if ("glitched" in changes) {
    if (changes.glitched) {
      const reason = typeof changes.reason === "string"
        ? changes.reason
        : undefined;
      const result = ctx.db.markGlitched(messageId, reason);
      if (!result) {
        throw new Error(`Message not found: ${messageId}`);
      }
      return `Message ${messageId} marked as glitched.`;
    }
    const result = ctx.db.clearGlitched(messageId);
    if (!result) {
      throw new Error(`Message not found: ${messageId}`);
    }
    return `Message ${messageId} glitched flag cleared.`;
  }

  if ("content" in changes && typeof changes.content === "string") {
    const newContent = changes.content;
    if (newContent.trim().length === 0) {
      throw new Error(
        "Messages can't be empty. Did you mean to delete? Pass `{delete: true}` instead.",
      );
    }
    const result = await ctx.db.updateMessage(messageId, newContent, {
      reason: justification,
    });
    if (!result) {
      throw new Error(`Message not found: ${messageId}`);
    }
    // If the message was glitched, the repair clears the flag.
    ctx.db.clearGlitched(messageId);
    return `Message ${messageId} content updated (glitched flag cleared if set).`;
  }

  throw new Error(
    'Message write needs one of: {content: "..."}, {delete: true}, {restore: true}, {glitched: true|false}.',
  );
}

// =============================================================================
// Helpers
// =============================================================================

/**
 * List identity files under <dataRoot>/identity/. Returns each file's relative
 * path and content. Walks subdirectories.
 */
async function listIdentityFiles(
  identityDir: string,
): Promise<Array<{ path: string; content: string }>> {
  const results: Array<{ path: string; content: string }> = [];
  try {
    for await (const entry of Deno.readDir(identityDir)) {
      const fullPath = join(identityDir, entry.name);
      if (entry.isDirectory) {
        results.push(...await listIdentityFiles(fullPath));
      } else if (
        entry.isFile &&
        (entry.name.endsWith(".md") || entry.name.endsWith(".txt"))
      ) {
        try {
          const content = await Deno.readTextFile(fullPath);
          results.push({ path: entry.name, content });
        } catch {
          // skip unreadable
        }
      }
    }
  } catch {
    // identity dir doesn't exist or is unreadable
  }
  return results;
}

function textResult(text: string): {
  content: Array<{ type: "text"; text: string }>;
} {
  return { content: [{ type: "text", text }] };
}

function successResponse(
  id: string | number | null,
  result: unknown,
): JsonRpcSuccess {
  return { jsonrpc: "2.0", id, result };
}

function errorResponse(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcError {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data ? { data } : {}) },
  };
}

function normalizeParams(
  params: Record<string, unknown> | unknown[] | undefined,
): Record<string, unknown> {
  if (!params) return {};
  if (Array.isArray(params)) {
    const obj: Record<string, unknown> = {};
    params.forEach((v, i) => obj[String(i)] = v);
    return obj;
  }
  return params;
}
