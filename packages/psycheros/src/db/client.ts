/**
 * Psycheros Database Client
 *
 * Provides a clean interface for database operations including
 * conversation and message management.
 */

import { type BindValue, Database } from "@db/sqlite";
import { dirname } from "@std/path";
import { initializeSchema } from "./schema.ts";
import { getVecVersion } from "./vector.ts";
import { archiveIfAvailable } from "../backup/mod.ts";
import type {
  ContextSnapshotRecord,
  Conversation,
  CreatePulseInput,
  Message,
  PulseRow,
  PulseRunRow,
  PulseStats,
  ToolCall,
  TurnMetrics,
  UpdatePulseInput,
  WorkspaceBriefing,
  WorkspaceClarification,
  WorkspaceIsolation,
  WorkspaceMode,
  WorkspaceSession,
  WorkspaceStatus,
} from "../types.ts";

/**
 * Valid message roles that can be stored in the database.
 */
const VALID_ROLES = new Set(["system", "user", "assistant", "tool"]);

/**
 * Parse a memory_summaries.chat_ids cell. Psycheros writes JSON arrays;
 * entity-loom-era rows carried over by imports store bare comma-joined
 * ids. Read both shapes — a malformed legacy row must never take the
 * memory system down.
 */
/**
 * The synthetic memory_summaries row that import-coverage markers in
 * summarized_chats hang off of (foreign key — they need a parent).
 */
export const IMPORT_COVERAGE_SUMMARY_ID = "import-backfill";

/**
 * An ISO timestamp as SQLite stores them natively (`YYYY-MM-DD HH:MM:SS`,
 * UTC) — comparable against datetime() output. Unparseable input passes
 * through unchanged.
 */
export function normalizeSqliteDatetime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().slice(0, 19).replace("T", " ");
}

export function parseChatIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map((id) => String(id));
  } catch {
    // Bare comma-joined legacy shape falls through to the split below.
  }
  return raw.split(",").map((id) => id.trim()).filter((id) => id.length > 0);
}

/**
 * Row type for conversations as stored in SQLite.
 */
interface ConversationRow {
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

/**
 * Row type for messages as stored in SQLite.
 */
interface MessageRow {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  reasoning_content: string | null;
  tool_call_id: string | null;
  tool_calls: string | null;
  created_at: string;
  edited_at: string | null;
  pulse_id: string | null;
  pulse_name: string | null;
  is_voice: number | null;
  metadata: string | null;
  deleted_at: string | null;
  is_glitched: number | null;
}

/**
 * Row type for turn_metrics as stored in SQLite.
 */
interface TurnMetricsRow {
  id: string;
  conversation_id: string;
  message_id: string | null;
  request_started_at: string;
  ttfb: number | null;
  ttfc: number | null;
  max_chunk_gap: number | null;
  slow_chunk_count: number;
  total_duration: number | null;
  chunk_count: number;
  finish_reason: string | null;
  created_at: string;
}

/**
 * Row type for context_snapshots as stored in SQLite.
 */
interface ContextSnapshotRow {
  id: string;
  conversation_id: string;
  turn_index: number;
  iteration: number;
  timestamp: string;
  user_message: string;
  system_message: string;
  base_instructions_content: string | null;
  self_content: string | null;
  user_content: string | null;
  relationship_content: string | null;
  custom_content: string | null;
  memories_content: string | null;
  chat_history_content: string | null;
  lorebook_content: string | null;
  graph_content: string | null;
  vault_content: string | null;
  situational_awareness_content: string | null;
  held_skills_content: string | null;
  messages_json: string;
  tool_definitions_json: string;
  metrics_json: string;
  plugin_hooks_json: string | null;
  created_at: string;
}

/**
 * Input type for creating a new message (without auto-generated fields).
 */
type MessageInput = Omit<Message, "id" | "createdAt">;

/**
 * Database client for Psycheros persistence operations.
 */
export class DBClient {
  private db: Database;

  /**
   * Creates a new database client.
   *
   * @param dbPath - Path to the SQLite database file
   * @throws Error if database initialization fails
   */
  constructor(dbPath: string) {
    // Ensure parent directory exists
    this.ensureDirectory(dbPath);

    // Open or create the database
    this.db = new Database(dbPath);

    try {
      // Enable foreign key constraints (off by default in SQLite)
      this.db.exec("PRAGMA foreign_keys = ON");

      // Initialize schema (idempotent)
      // Derive dataRoot from dbPath (standard layout: <dataRoot>/.psycheros/psycheros.db)
      const dataRoot = dirname(dirname(dbPath));
      initializeSchema(this.db, dataRoot);
    } catch (error) {
      // Clean up on initialization failure
      this.db.close();
      throw error;
    }
  }

  /**
   * Ensures the parent directory for the database file exists.
   */
  private ensureDirectory(dbPath: string): void {
    const lastSlash = dbPath.lastIndexOf("/");
    if (lastSlash > 0) {
      const dir = dbPath.substring(0, lastSlash);
      try {
        Deno.mkdirSync(dir, { recursive: true });
      } catch (error) {
        // Directory might already exist, which is fine
        if (!(error instanceof Deno.errors.AlreadyExists)) {
          throw error;
        }
      }
    }
  }

  // ===========================================================================
  // Conversation Operations
  // ===========================================================================

  /**
   * Creates a new conversation.
   *
   * @param title - Optional title for the conversation
   * @param source - Optional source metadata (type, server, channel)
   * @returns The created conversation
   */
  createConversation(
    title?: string,
    source?: {
      sourceType?: string;
      sourceServerId?: string;
      sourceServerName?: string;
      sourceChannelId?: string;
      sourceChannelName?: string;
    },
  ): Conversation {
    const id = crypto.randomUUID();
    const now = new Date();
    const nowISO = now.toISOString();

    this.db.exec(
      `INSERT INTO conversations (id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        title ?? null,
        nowISO,
        nowISO,
        source?.sourceType ?? "web",
        source?.sourceServerId ?? null,
        source?.sourceServerName ?? null,
        source?.sourceChannelId ?? null,
        source?.sourceChannelName ?? null,
      ],
    );

    return {
      id,
      title: title ?? undefined,
      createdAt: now,
      updatedAt: now,
      sourceType: (source?.sourceType as Conversation["sourceType"]) ?? "web",
      sourceServerId: source?.sourceServerId,
      sourceServerName: source?.sourceServerName,
      sourceChannelId: source?.sourceChannelId,
      sourceChannelName: source?.sourceChannelName,
    };
  }

  /**
   * Retrieves a conversation by ID.
   *
   * @param id - The conversation ID
   * @returns The conversation or null if not found
   */
  getConversation(id: string): Conversation | null {
    const stmt = this.db.prepare(
      `SELECT id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name
       FROM conversations
       WHERE id = ?`,
    );

    const row = stmt.get<ConversationRow>(id);
    stmt.finalize();

    if (!row) {
      return null;
    }

    return this.rowToConversation(row);
  }

  /**
   * Conversations whose id begins with `prefix`. A memory's chat tag is
   * written by a model, which often keeps only the leading characters of
   * an id; this is how such a tag is read back. A tag shorter than
   * `minChars` names nothing — too many ids could share it.
   */
  findConversationIdsByPrefix(prefix: string, minChars = 8): string[] {
    if (prefix.length < minChars) return [];
    const stmt = this.db.prepare(
      `SELECT id FROM conversations WHERE substr(id, 1, ?) = ?`,
    );
    const rows = stmt.all<{ id: string }>(prefix.length, prefix);
    stmt.finalize();
    return rows.map((row) => row.id);
  }

  /**
   * Lists all conversations, ordered by most recently updated.
   *
   * @returns Array of conversations
   */
  listConversations(): Conversation[] {
    const stmt = this.db.prepare(
      `SELECT id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name
       FROM conversations
       ORDER BY updated_at DESC`,
    );

    const rows = stmt.all<ConversationRow>();
    stmt.finalize();

    return rows.map((row) => this.rowToConversation(row));
  }

  /**
   * Lists conversations shown in the main Psycheros sidebar — web/null plus
   * entity-loom imports. Discord conversations live in their own hub.
   */
  listSidebarConversations(): Conversation[] {
    const stmt = this.db.prepare(
      `SELECT id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name
       FROM conversations
       WHERE source_type IS NULL OR source_type IN ('web', 'import')
       ORDER BY updated_at DESC`,
    );

    const rows = stmt.all<ConversationRow>();
    stmt.finalize();

    return rows.map((row) => this.rowToConversation(row));
  }

  /**
   * Lists conversations filtered by source type.
   */
  listConversationsBySource(sourceType: string): Conversation[] {
    const stmt = this.db.prepare(
      `SELECT id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name
       FROM conversations
       WHERE source_type = ?
       ORDER BY updated_at DESC`,
    );

    const rows = stmt.all<ConversationRow>(sourceType);
    stmt.finalize();
    return rows.map((row) => this.rowToConversation(row));
  }

  /**
   * Finds a conversation by Discord channel ID.
   */
  getConversationByChannel(channelId: string): Conversation | null {
    const stmt = this.db.prepare(
      `SELECT id, title, created_at, updated_at, source_type, source_server_id, source_server_name, source_channel_id, source_channel_name
       FROM conversations
       WHERE source_channel_id = ? AND source_type = 'discord'`,
    );

    const row = stmt.get<ConversationRow>(channelId);
    stmt.finalize();
    return row ? this.rowToConversation(row) : null;
  }

  /**
   * Updates the title of a conversation.
   *
   * @param id - The conversation ID
   * @param title - The new title (or undefined to clear)
   * @returns The updated conversation or null if not found
   */
  updateConversationTitle(
    id: string,
    title: string | undefined,
  ): Conversation | null {
    const now = new Date();
    const nowISO = now.toISOString();

    // Check if conversation exists first
    const conversation = this.getConversation(id);
    if (!conversation) {
      return null;
    }

    this.db.exec(
      `UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?`,
      [title ?? null, nowISO, id],
    );

    return {
      ...conversation,
      title,
      updatedAt: now,
    };
  }

  /**
   * Deletes a conversation and all associated data.
   *
   * Manually deletes related records first to handle databases
   * created before CASCADE constraints were added.
   *
   * @param id - The conversation ID to delete
   * @returns true if a conversation was deleted, false if not found
   */
  deleteConversation(id: string): boolean {
    this.db.exec("BEGIN TRANSACTION");

    try {
      // Clean up vec_messages (vec0 virtual table has no CASCADE support)
      this.cleanupVecMessages(id);

      // Manually cascade: delete metrics first (references both conversations and messages)
      this.db.exec(
        `DELETE FROM turn_metrics WHERE conversation_id = ?`,
        [id],
      );

      // Delete message embeddings (before messages, to avoid FK issues)
      this.db.exec(
        `DELETE FROM message_embeddings WHERE conversation_id = ?`,
        [id],
      );

      // Delete messages
      this.db.exec(
        `DELETE FROM messages WHERE conversation_id = ?`,
        [id],
      );

      // Delete the conversation's avatar look mapping
      this.db.exec(
        `DELETE FROM conversation_looks WHERE conversation_id = ?`,
        [id],
      );

      // Delete the conversation's scene staging
      this.db.exec(
        `DELETE FROM conversation_scenes WHERE conversation_id = ?`,
        [id],
      );

      // Delete the conversation
      const result = this.db.exec(
        `DELETE FROM conversations WHERE id = ?`,
        [id],
      );

      this.db.exec("COMMIT");
      return result > 0;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Deletes multiple conversations and all associated data.
   *
   * Manually deletes related records first to handle databases
   * created before CASCADE constraints were added.
   *
   * @param ids - Array of conversation IDs to delete
   * @returns Number of conversations actually deleted
   */
  deleteConversations(ids: string[]): number {
    if (ids.length === 0) {
      return 0;
    }

    this.db.exec("BEGIN TRANSACTION");

    try {
      let deletedCount = 0;

      for (const id of ids) {
        // Clean up vec_messages (vec0 virtual table has no CASCADE support)
        this.cleanupVecMessages(id);

        // Manually cascade: delete metrics first
        this.db.exec(
          `DELETE FROM turn_metrics WHERE conversation_id = ?`,
          [id],
        );

        // Delete message embeddings (before messages, to avoid FK issues)
        this.db.exec(
          `DELETE FROM message_embeddings WHERE conversation_id = ?`,
          [id],
        );

        // Delete messages
        this.db.exec(
          `DELETE FROM messages WHERE conversation_id = ?`,
          [id],
        );

        // Delete the conversation's avatar look mapping
        this.db.exec(
          `DELETE FROM conversation_looks WHERE conversation_id = ?`,
          [id],
        );

        // Delete the conversation's scene staging
        this.db.exec(
          `DELETE FROM conversation_scenes WHERE conversation_id = ?`,
          [id],
        );

        // Delete the conversation
        const result = this.db.exec(
          `DELETE FROM conversations WHERE id = ?`,
          [id],
        );
        deletedCount += result;
      }

      this.db.exec("COMMIT");
      return deletedCount;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // ===========================================================================
  // Conversation look mappings (per-conversation avatar looks)
  // ============================================================================

  /** The look a conversation wears (null = none; compose uses the default). */
  getConversationLook(conversationId: string): string | null {
    const stmt = this.db.prepare(
      "SELECT look_key FROM conversation_looks WHERE conversation_id = ?",
    );
    const row = stmt.get<{ look_key: string }>(conversationId);
    stmt.finalize();
    return row?.look_key ?? null;
  }

  /** All conversation → look mappings (store warm at boot). */
  listConversationLooks(): Array<{ conversationId: string; lookKey: string }> {
    const stmt = this.db.prepare(
      "SELECT conversation_id, look_key FROM conversation_looks",
    );
    const rows = stmt.all<{ conversation_id: string; look_key: string }>();
    stmt.finalize();
    return rows.map((r) => ({
      conversationId: r.conversation_id,
      lookKey: r.look_key,
    }));
  }

  /** Set (upsert) a conversation's look. */
  setConversationLook(conversationId: string, lookKey: string): void {
    this.db.exec(
      `INSERT INTO conversation_looks (conversation_id, look_key, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET
         look_key = excluded.look_key, updated_at = excluded.updated_at`,
      [conversationId, lookKey, new Date().toISOString()],
    );
  }

  /** Clear a conversation's look (falls back to the default). */
  deleteConversationLook(conversationId: string): void {
    this.db.exec(
      `DELETE FROM conversation_looks WHERE conversation_id = ?`,
      [conversationId],
    );
  }

  /** Remove every mapping pointing at a look (a deleted look's rows). */
  purgeConversationLooksForLook(lookKey: string): void {
    this.db.exec(
      `DELETE FROM conversation_looks WHERE look_key = ?`,
      [lookKey],
    );
  }

  // ===========================================================================
  // Conversation scene mappings (per-conversation stage state)
  // ============================================================================

  /** The scene (and variation) a conversation is staged with (null = none;
   * an empty sceneKey = lighting-only). */
  getConversationScene(
    conversationId: string,
  ): {
    sceneKey: string;
    variation: string | null;
    lightingOverride: string | null;
  } | null {
    const stmt = this.db.prepare(
      "SELECT scene_key, variation, lighting_override FROM conversation_scenes WHERE conversation_id = ?",
    );
    const stmtRow = stmt.get<
      {
        scene_key: string;
        variation: string | null;
        lighting_override: string | null;
      }
    >(conversationId);
    stmt.finalize();
    return stmtRow
      ? {
        sceneKey: stmtRow.scene_key,
        variation: stmtRow.variation ?? null,
        lightingOverride: stmtRow.lighting_override ?? null,
      }
      : null;
  }

  /** All conversation → stage mappings (store warm at boot). */
  listConversationScenes(): Array<{
    conversationId: string;
    sceneKey: string;
    variation: string | null;
    lightingOverride: string | null;
  }> {
    const stmt = this.db.prepare(
      "SELECT conversation_id, scene_key, variation, lighting_override FROM conversation_scenes",
    );
    const rows = stmt.all<
      {
        conversation_id: string;
        scene_key: string;
        variation: string | null;
        lighting_override: string | null;
      }
    >();
    stmt.finalize();
    return rows.map((r) => ({
      conversationId: r.conversation_id,
      sceneKey: r.scene_key,
      variation: r.variation ?? null,
      lightingOverride: r.lighting_override ?? null,
    }));
  }

  /** Set (upsert) a conversation's staging (scene + variation + lighting
   * override; empty sceneKey = lighting-only). */
  setConversationScene(
    conversationId: string,
    sceneKey: string,
    variation: string | null,
    lightingOverride: string | null,
  ): void {
    this.db.exec(
      `INSERT INTO conversation_scenes (conversation_id, scene_key, variation, lighting_override, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET
         scene_key = excluded.scene_key, variation = excluded.variation,
         lighting_override = excluded.lighting_override,
         updated_at = excluded.updated_at`,
      [
        conversationId,
        sceneKey,
        variation,
        lightingOverride,
        new Date().toISOString(),
      ],
    );
  }

  /** Clear a conversation's staging (falls back to the default scene). */
  deleteConversationScene(conversationId: string): void {
    this.db.exec(
      `DELETE FROM conversation_scenes WHERE conversation_id = ?`,
      [conversationId],
    );
  }

  /** Remove every mapping pointing at a scene (a deleted scene's rows). */
  purgeConversationScenesForScene(sceneKey: string): void {
    this.db.exec(
      `DELETE FROM conversation_scenes WHERE scene_key = ?`,
      [sceneKey],
    );
  }

  /**
   * Remove vec_messages entries for a conversation's message_embeddings.
   * vec0 virtual tables don't support CASCADE, so this must be done manually.
   */
  private cleanupVecMessages(conversationId: string): void {
    // Only needed if sqlite-vec is loaded
    if (!getVecVersion(this.db)) return;

    const stmt = this.db.prepare(
      "SELECT rowid FROM message_embeddings WHERE conversation_id = ?",
    );
    const rows = stmt.all<{ rowid: number }>(conversationId);
    stmt.finalize();

    for (const row of rows) {
      this.db.exec("DELETE FROM vec_messages WHERE rowid = ?", [row.rowid]);
    }
  }

  /**
   * Converts a database row to a Conversation object.
   */
  private rowToConversation(row: ConversationRow): Conversation {
    return {
      id: row.id,
      title: row.title ?? undefined,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      sourceType: (row.source_type as Conversation["sourceType"]) ?? "web",
      sourceServerId: row.source_server_id ?? undefined,
      sourceServerName: row.source_server_name ?? undefined,
      sourceChannelId: row.source_channel_id ?? undefined,
      sourceChannelName: row.source_channel_name ?? undefined,
    };
  }

  // ===========================================================================
  // Message Operations
  // ===========================================================================

  /**
   * Adds a message to a conversation.
   *
   * Uses a transaction to ensure both the message insert and
   * conversation timestamp update succeed or fail together.
   *
   * @param conversationId - The conversation ID
   * @param message - The message data (without id and createdAt)
   * @param messageId - Optional pre-generated ID (useful for linking to metrics)
   * @returns The created message with generated fields
   * @throws Error if conversation doesn't exist or insert fails
   */
  addMessage(
    conversationId: string,
    message: MessageInput,
    messageId?: string,
  ): Message {
    // Defense-in-depth: validate role at runtime even though TypeScript
    // enforces it at compile time and the DB schema has a CHECK constraint.
    // This catches bugs from type assertions or corrupted data.
    if (!VALID_ROLES.has(message.role)) {
      throw new Error(`Invalid message role: ${message.role}`);
    }

    const id = messageId ?? crypto.randomUUID();
    const now = new Date();
    const nowISO = now.toISOString();

    // Serialize tool_calls to JSON if present
    const toolCallsJson = message.toolCalls
      ? JSON.stringify(message.toolCalls)
      : null;

    // Dangling-reference drop (see comment inside) — declared here so the
    // return below sees the sanitized value.
    let pulseId = message.pulseId ?? null;

    // Use transaction to ensure atomicity
    this.db.exec("BEGIN TRANSACTION");

    try {
      // Verify conversation exists
      const checkStmt = this.db.prepare(
        "SELECT 1 FROM conversations WHERE id = ?",
      );
      const exists = checkStmt.get(conversationId);
      checkStmt.finalize();

      if (!exists) {
        throw new Error(`Conversation not found: ${conversationId}`);
      }

      // A pulse_id whose pulse row is already gone fails the FK at INSERT
      // time — the schema's ON DELETE SET NULL only covers later parent
      // deletes, not dangling references on new rows. Hits when an
      // auto-delete one-shot routes into the Flux host: the queued session
      // turn persists its user row after the pulse engine already deleted
      // the pulse. Drop the reference here (pulse_name stays — it renders
      // in the timeline); the single write choke point can't race the
      // delete the way per-writer check-then-insert could.
      if (pulseId !== null) {
        const pulseStmt = this.db.prepare(
          "SELECT 1 FROM pulses WHERE id = ?",
        );
        const pulseExists = pulseStmt.get(pulseId);
        pulseStmt.finalize();
        if (!pulseExists) pulseId = null;
      }

      this.db.exec(
        `INSERT INTO messages
         (id, conversation_id, role, content, reasoning_content, tool_call_id, tool_calls, created_at, pulse_id, pulse_name, is_voice, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          conversationId,
          message.role,
          message.content,
          message.reasoningContent ?? null,
          message.toolCallId ?? null,
          toolCallsJson,
          nowISO,
          pulseId,
          message.pulseName ?? null,
          message.isVoice ? 1 : 0,
          message.metadata ? JSON.stringify(message.metadata) : null,
        ],
      );

      // Update conversation's updated_at timestamp
      this.db.exec(
        `UPDATE conversations SET updated_at = ? WHERE id = ?`,
        [nowISO, conversationId],
      );

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    return {
      id,
      role: message.role,
      content: message.content,
      reasoningContent: message.reasoningContent,
      toolCallId: message.toolCallId,
      toolCalls: message.toolCalls,
      createdAt: now,
      pulseId: pulseId ?? undefined,
      pulseName: message.pulseName,
      isVoice: !!message.isVoice,
      metadata: message.metadata,
    };
  }

  /**
   * Insert a system message (e.g. context divider) without triggering an entity turn.
   */
  insertSystemMessage(conversationId: string, content: string): Message {
    return this.addMessage(conversationId, { role: "system", content });
  }

  /**
   * Look up a single message by ID across all conversations. Used by the
   * workspace coordination layer's `read_entity_data({type:"message"})` so
   * OpenCode can find a specific message without scanning conversations.
   */
  getMessageById(id: string): Message | null {
    const stmt = this.db.prepare(
      `SELECT id, conversation_id, role, content, reasoning_content,
              tool_call_id, tool_calls, created_at, edited_at,
              pulse_id, pulse_name, is_voice, metadata, deleted_at, is_glitched
       FROM messages WHERE id = ?`,
    );
    const row = stmt.get<MessageRow>(id);
    stmt.finalize();
    return row ? this.rowToMessage(row) : null;
  }

  /**
   * Search messages by case-insensitive substring match on content. Returns
   * matches across all conversations, most recent first. Used by the workspace
   * when only a phrase is known (no message ID).
   */
  searchMessages(query: string, limit = 20): Message[] {
    const pattern = `%${query.replace(/[%_]/g, "\\$&")}%`;
    const stmt = this.db.prepare(
      `SELECT id, conversation_id, role, content, reasoning_content,
              tool_call_id, tool_calls, created_at, edited_at,
              pulse_id, pulse_name, is_voice, metadata, deleted_at, is_glitched
       FROM messages
       WHERE content LIKE ? ESCAPE '\\'
       ORDER BY created_at DESC
       LIMIT ?`,
    );
    const rows = stmt.all<MessageRow>(pattern, limit);
    stmt.finalize();
    return rows.map((row) => this.rowToMessage(row));
  }

  /**
   * Retrieves all messages for a conversation.
   *
   * @param conversationId - The conversation ID
   * @returns Array of messages ordered by creation time
   */
  getMessages(conversationId: string): Message[] {
    const stmt = this.db.prepare(
      `SELECT id, conversation_id, role, content, reasoning_content,
              tool_call_id, tool_calls, created_at, edited_at,
              pulse_id, pulse_name, is_voice, metadata, deleted_at, is_glitched
       FROM messages
       WHERE conversation_id = ?
       ORDER BY created_at ASC`,
    );

    const rows = stmt.all<MessageRow>(conversationId);
    stmt.finalize();

    return rows.map((row) => this.rowToMessage(row));
  }

  /**
   * Retrieves messages for a conversation with cursor-based pagination.
   * Uses created_at as the cursor. Fetches limit+1 rows to determine hasMore.
   *
   * @param conversationId - The conversation ID
   * @param options.before - If provided, fetch messages created BEFORE this timestamp (exclusive)
   * @param options.limit - Max messages to return (default 50)
   */
  getMessagesPaginated(
    conversationId: string,
    options?: { before?: string; beforeId?: string; limit?: number },
  ): { messages: Message[]; hasMore: boolean } {
    const limit = options?.limit ?? 50;

    let query: string;
    let params: (string | number)[];

    if (options?.before) {
      // Scroll-back load: fetch the N most recent messages strictly older than
      // the cursor (DESC), so the batch hugs the cursor instead of jumping to
      // the oldest end of the range. Reversed below for display order.
      // Uses id as a tiebreaker when messages share the same created_at.
      const hasTiebreaker = !!options.beforeId;
      query = `SELECT id, conversation_id, role, content, reasoning_content,
                      tool_call_id, tool_calls, created_at, edited_at,
                      pulse_id, pulse_name, is_voice, metadata, deleted_at, is_glitched
               FROM messages
               WHERE conversation_id = ?
                 AND (created_at < ?${
        hasTiebreaker ? " OR (created_at = ? AND id < ?)" : ""
      })
               ORDER BY created_at DESC
               LIMIT ?`;
      params = hasTiebreaker
        ? [
          conversationId,
          options.before,
          options.before,
          options.beforeId!,
          limit + 1,
        ]
        : [conversationId, options.before, limit + 1];
    } else {
      // Initial load: fetch the most recent messages (DESC). Reversed below.
      query = `SELECT id, conversation_id, role, content, reasoning_content,
                      tool_call_id, tool_calls, created_at, edited_at,
                      pulse_id, pulse_name, is_voice, metadata, deleted_at, is_glitched
               FROM messages
               WHERE conversation_id = ?
               ORDER BY created_at DESC
               LIMIT ?`;
      params = [conversationId, limit + 1];
    }

    const stmt = this.db.prepare(query);
    const rows = stmt.all<MessageRow>(...params);
    stmt.finalize();

    const hasMore = rows.length > limit;
    const limitedRows = hasMore ? rows.slice(0, limit) : rows;

    // Both branches query DESC (newest-first); reverse to ASC for display so
    // orderedRows[0] is the oldest in the batch — which the route uses as the
    // next `oldestCreatedAt` cursor for further scroll-back.
    const orderedRows = [...limitedRows].reverse();

    return {
      messages: orderedRows.map((row) => this.rowToMessage(row)),
      hasMore,
    };
  }

  /**
   * Converts a database row to a Message object.
   *
   * @throws Error if the row contains invalid data (corrupted role or tool_calls)
   */
  private rowToMessage(row: MessageRow): Message {
    // Validate role from database
    if (!VALID_ROLES.has(row.role)) {
      throw new Error(
        `Corrupted data: invalid role "${row.role}" for message ${row.id}`,
      );
    }

    // Parse tool_calls JSON if present
    let toolCalls: ToolCall[] | undefined;
    if (row.tool_calls) {
      try {
        toolCalls = JSON.parse(row.tool_calls) as ToolCall[];
      } catch (error) {
        throw new Error(
          `Corrupted data: invalid tool_calls JSON for message ${row.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    // Parse metadata JSON if present (tool-result sidecar data)
    let metadata: Message["metadata"] | undefined;
    if (row.metadata) {
      try {
        metadata = JSON.parse(row.metadata) as Message["metadata"];
      } catch (error) {
        throw new Error(
          `Corrupted data: invalid metadata JSON for message ${row.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return {
      id: row.id,
      role: row.role as Message["role"],
      content: row.content,
      reasoningContent: row.reasoning_content ?? undefined,
      toolCallId: row.tool_call_id ?? undefined,
      toolCalls,
      createdAt: new Date(row.created_at),
      editedAt: row.edited_at ? new Date(row.edited_at) : undefined,
      pulseId: row.pulse_id ?? undefined,
      pulseName: row.pulse_name ?? undefined,
      isVoice: !!row.is_voice,
      metadata,
      deletedAt: row.deleted_at ? new Date(row.deleted_at) : undefined,
      isGlitched: !!row.is_glitched,
    };
  }

  /**
   * Updates a message's content. Prior content is archived to
   * `metadata.priorVersions[]` for short-term recovery. Pruned to keep the
   * recent window useful: within 24h of the most recent edit, up to 5
   * versions are kept. After 24h quiet, collapses to just the most recent
   * version (one backup long-term, no unbounded growth).
   *
   * @param id - The message ID
   * @param content - The new content
   * @param options.reason - Optional one-line reason for the edit (audit trail)
   * @returns The updated message or null if not found
   */
  async updateMessage(
    id: string,
    content: string,
    options?: { reason?: string },
  ): Promise<Message | null> {
    const now = new Date();
    const nowISO = now.toISOString();

    this.db.exec("BEGIN TRANSACTION");

    try {
      // Check if message exists; capture current content + metadata for archive
      const checkStmt = this.db.prepare(
        "SELECT conversation_id, content, metadata FROM messages WHERE id = ?",
      );
      const existing = checkStmt.get<
        { conversation_id: string; content: string; metadata: string | null }
      >(id);
      checkStmt.finalize();

      if (!existing) {
        this.db.exec("ROLLBACK");
        return null;
      }

      // Archive the pre-edit content via the unified backup service before
      // the overwrite. Covers both user inline edits and entity-data tool
      // writes (the `reason` field distinguishes them in the audit trail).
      // Old `metadata.priorVersions` field on existing rows is left as
      // read-only legacy; new writes route through the unified service
      // (JSONL files on disk, outside psycheros.db).
      await archiveIfAvailable(
        "message",
        id,
        existing.content,
        options?.reason ? { reason: options.reason } : undefined,
      );

      // Update content (+ metadata stays untouched — priorVersions is no
      // longer written here, but we preserve existing metadata fields like
      // image/etc. on the row by only updating content + edited_at).
      this.db.exec(
        `UPDATE messages SET content = ?, edited_at = ? WHERE id = ?`,
        [content, nowISO, id],
      );

      // Update conversation's updated_at timestamp
      this.db.exec(
        `UPDATE conversations SET updated_at = ? WHERE id = ?`,
        [nowISO, existing.conversation_id],
      );

      this.db.exec("COMMIT");

      // Return the updated message by re-fetching it
      const getUpdatedStmt = this.db.prepare(
        `SELECT id, conversation_id, role, content, reasoning_content,
                tool_call_id, tool_calls, created_at, edited_at,
                pulse_id, pulse_name, is_voice, metadata, deleted_at, is_glitched
         FROM messages WHERE id = ?`,
      );
      const updatedRow = getUpdatedStmt.get<MessageRow>(id);
      getUpdatedStmt.finalize();

      if (!updatedRow) {
        // Should not happen, but handle gracefully
        return null;
      }

      return this.rowToMessage(updatedRow);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // ===========================================================================
  // Soft-delete (tombstone) + Glitched Operations
  // ===========================================================================
  //
  // Soft-delete keeps the row in place but replaces content with a tombstone
  // notice and stores the original in `metadata.tombstone` for recovery. The
  // `deleted_at` column is the authoritative flag — non-NULL means deleted.
  //
  // Glitched messages are flagged via `is_glitched=1`. The content stays as-is
  // (typically unreadable), and the UI renders a placeholder overlay. Entity
  // can repair via write_entity_data Phase 2.

  /**
   * Soft-delete a message. Replaces content with a tombstone notice, archives
   * original content + reason in metadata.tombstone for recovery, sets
   * deleted_at timestamp. Conversation flow is preserved — no gaps in the UI.
   *
   * ChatRAG and consolidation treat tombstoned messages as not-existing.
   *
   * Idempotent: a message that is already deleted comes back unchanged.
   */
  softDeleteMessage(
    id: string,
    options?: { deletedBy?: string; reason?: string },
  ): Message | null {
    const now = new Date().toISOString();
    const deletedBy = options?.deletedBy ?? "entity";

    this.db.exec("BEGIN TRANSACTION");
    try {
      const selectStmt = this.db.prepare(
        "SELECT content, metadata, deleted_at FROM messages WHERE id = ?",
      );
      const row = selectStmt.get<
        { content: string; metadata: string | null; deleted_at: string | null }
      >(id);
      selectStmt.finalize();

      if (!row) {
        this.db.exec("ROLLBACK");
        return null;
      }

      // Parse existing metadata so we don't clobber image fields.
      let metadata: Record<string, unknown> = {};
      if (row.metadata) {
        try {
          metadata = JSON.parse(row.metadata) as Record<string, unknown>;
        } catch {
          // corrupt metadata — start fresh
          metadata = {};
        }
      }

      // THE FIRST ARCHIVE WINS. Re-archiving an already-deleted message
      // would store the tombstone notice in place of the original — the
      // content lost for good, one layer deeper each time a delete is
      // re-applied (a retried, twice-approved write).
      if (row.deleted_at || metadata.tombstone) {
        this.db.exec("ROLLBACK");
        return this.getMessageById(id);
      }

      // Archive original content for recovery.
      metadata.tombstone = {
        originalContent: row.content,
        deletedBy,
        ...(options?.reason ? { reason: options.reason } : {}),
      };

      const tombstoneContent = `[message deleted by ${deletedBy} — ${now}${
        options?.reason ? ` — reason: ${options.reason}` : ""
      }]`;

      this.db.exec(
        `UPDATE messages
         SET content = ?, metadata = ?, deleted_at = ?
         WHERE id = ?`,
        [
          tombstoneContent,
          JSON.stringify(metadata),
          now,
          id,
        ],
      );

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    // Re-fetch via the standard path so the caller gets a full Message.
    const getStmt = this.db.prepare(
      `SELECT id, conversation_id, role, content, reasoning_content,
              tool_call_id, tool_calls, created_at, edited_at,
              pulse_id, pulse_name, is_voice, metadata, deleted_at, is_glitched
       FROM messages WHERE id = ?`,
    );
    const updated = getStmt.get<MessageRow>(id);
    getStmt.finalize();
    return updated ? this.rowToMessage(updated) : null;
  }

  /**
   * Restore a soft-deleted message. Moves the original content back from
   * metadata.tombstone into the content field, clears deleted_at, removes
   * the tombstone metadata entry.
   */
  restoreMessage(id: string): Message | null {
    this.db.exec("BEGIN TRANSACTION");
    try {
      const selectStmt = this.db.prepare(
        "SELECT metadata FROM messages WHERE id = ?",
      );
      const row = selectStmt.get<{ metadata: string | null }>(id);
      selectStmt.finalize();

      if (!row) {
        this.db.exec("ROLLBACK");
        return null;
      }

      let metadata: Record<string, unknown> = {};
      if (row.metadata) {
        try {
          metadata = JSON.parse(row.metadata) as Record<string, unknown>;
        } catch {
          metadata = {};
        }
      }

      const tombstone = metadata.tombstone as
        | { originalContent?: string }
        | undefined;

      if (!tombstone?.originalContent) {
        // Not deleted — nothing to restore.
        this.db.exec("ROLLBACK");
        return null;
      }

      const originalContent = tombstone.originalContent;
      delete metadata.tombstone;

      this.db.exec(
        `UPDATE messages
         SET content = ?, metadata = ?, deleted_at = NULL
         WHERE id = ?`,
        [
          originalContent,
          Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null,
          id,
        ],
      );

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    const getStmt = this.db.prepare(
      `SELECT id, conversation_id, role, content, reasoning_content,
              tool_call_id, tool_calls, created_at, edited_at,
              pulse_id, pulse_name, is_voice, metadata, deleted_at, is_glitched
       FROM messages WHERE id = ?`,
    );
    const updated = getStmt.get<MessageRow>(id);
    getStmt.finalize();
    return updated ? this.rowToMessage(updated) : null;
  }

  /**
   * Mark a message as glitched (corrupted/unreadable content). The content
   * stays in place; the UI overlays a `▒▒▒ MESSAGE CORRUPTED ▒▒▒` placeholder.
   * Useful when a bug is discovered after the fact.
   */
  markGlitched(id: string, _reason?: string): boolean {
    const result = this.db.exec(
      "UPDATE messages SET is_glitched = 1 WHERE id = ?",
      [id],
    );
    return result > 0;
  }

  /**
   * Replace a message's content without marking it edited or archiving the
   * old text — for content filled in after the fact (an audio clip whose
   * understanding was retried). Returns false when the message is gone.
   */
  rewriteMessageContent(id: string, content: string): boolean {
    const result = this.db.exec(
      "UPDATE messages SET content = ? WHERE id = ?",
      [content, id],
    );
    return result > 0;
  }

  /**
   * Clear the glitched flag. Used after a successful repair via
   * write_entity_data when the new content replaces the corrupted state.
   */
  clearGlitched(id: string): boolean {
    const result = this.db.exec(
      "UPDATE messages SET is_glitched = 0 WHERE id = ?",
      [id],
    );
    return result > 0;
  }

  // ===========================================================================
  // Metrics Operations
  // ===========================================================================

  /**
   * Adds turn metrics to the database.
   *
   * Non-fatal on error - logs warning and returns false.
   * Metrics are nice-to-have, not critical for operation.
   *
   * @param metrics - The metrics to persist
   * @returns true if successful, false on error
   */
  addTurnMetrics(metrics: TurnMetrics): boolean {
    try {
      this.db.exec(
        `INSERT INTO turn_metrics
         (id, conversation_id, message_id, request_started_at, ttfb, ttfc, max_chunk_gap,
          slow_chunk_count, total_duration, chunk_count, finish_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          metrics.id,
          metrics.conversationId,
          metrics.messageId ?? null,
          metrics.requestStartedAt,
          metrics.ttfb,
          metrics.ttfc,
          metrics.maxChunkGap,
          metrics.slowChunkCount,
          metrics.totalDuration,
          metrics.chunkCount,
          metrics.finishReason,
          metrics.createdAt,
        ],
      );
      return true;
    } catch (error) {
      console.warn(
        "Failed to persist turn metrics:",
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  }

  /**
   * Retrieves recent turn metrics for a conversation.
   *
   * @param conversationId - The conversation ID
   * @param limit - Maximum number of metrics to return (default 10)
   * @returns Array of metrics, newest first
   */
  getTurnMetrics(conversationId: string, limit = 10): TurnMetrics[] {
    const stmt = this.db.prepare(
      `SELECT id, conversation_id, message_id, request_started_at, ttfb, ttfc,
              max_chunk_gap, slow_chunk_count, total_duration, chunk_count,
              finish_reason, created_at
       FROM turn_metrics
       WHERE conversation_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    );

    const rows = stmt.all<TurnMetricsRow>(conversationId, limit);
    stmt.finalize();

    return rows.map((row) => this.rowToTurnMetrics(row));
  }

  /**
   * Retrieves metrics for a specific message.
   *
   * @param messageId - The message ID
   * @returns The metrics or null if none exist
   */
  getMetricsByMessageId(messageId: string): TurnMetrics | null {
    const stmt = this.db.prepare(
      `SELECT id, conversation_id, message_id, request_started_at, ttfb, ttfc,
              max_chunk_gap, slow_chunk_count, total_duration, chunk_count,
              finish_reason, created_at
       FROM turn_metrics
       WHERE message_id = ?`,
    );

    const row = stmt.get<TurnMetricsRow>(messageId);
    stmt.finalize();

    return row ? this.rowToTurnMetrics(row) : null;
  }

  /**
   * Retrieves the most recent turn metrics for a conversation.
   *
   * @param conversationId - The conversation ID
   * @returns The latest metrics or null if none exist
   */
  getLatestTurnMetrics(conversationId: string): TurnMetrics | null {
    const metrics = this.getTurnMetrics(conversationId, 1);
    return metrics.length > 0 ? metrics[0] : null;
  }

  /**
   * Converts a database row to a TurnMetrics object.
   */
  private rowToTurnMetrics(row: TurnMetricsRow): TurnMetrics {
    return {
      id: row.id,
      conversationId: row.conversation_id,
      messageId: row.message_id ?? undefined,
      requestStartedAt: row.request_started_at,
      ttfb: row.ttfb,
      ttfc: row.ttfc,
      maxChunkGap: row.max_chunk_gap,
      slowChunkCount: row.slow_chunk_count,
      totalDuration: row.total_duration,
      chunkCount: row.chunk_count,
      finishReason: row.finish_reason,
      createdAt: row.created_at,
    };
  }

  // ===========================================================================
  // Date-based Message Operations (for Memory Summarization)
  // ===========================================================================

  /**
   * Retrieves all messages for a specific date.
   *
   * @param date - The date to query (Date object or ISO date string YYYY-MM-DD)
   * @param modifier - Optional SQLite datetime() modifier string for timezone-aware
   *                   logical date grouping (e.g. '-13 hours' for PST with 5 AM cutoff).
   *                   When provided, uses date(datetime(created_at, modifier)) instead of date(created_at).
   * @returns Array of messages with conversation IDs, ordered by creation time
   */
  getMessagesByDate(
    date: Date | string,
    modifier?: string,
    sourceType?: string,
  ): Array<Message & { conversationId: string }> {
    // Normalize date to YYYY-MM-DD format
    let dateStr: string;
    if (typeof date === "string") {
      dateStr = date;
    } else {
      dateStr = date.toISOString().split("T")[0];
    }

    const dateExpr = modifier
      ? `date(datetime(m.created_at, ?))`
      : `date(m.created_at)`;

    const join = sourceType
      ? `FROM messages m JOIN conversations c ON c.id = m.conversation_id`
      : `FROM messages m`;
    const sourceFilter = sourceType ? ` AND c.source_type = ?` : "";

    const stmt = this.db.prepare(
      `SELECT m.id, m.conversation_id, m.role, m.content, m.reasoning_content,
              m.tool_call_id, m.tool_calls, m.created_at, m.edited_at,
              m.pulse_id, m.pulse_name, m.is_voice, m.deleted_at, m.is_glitched
       ${join}
       WHERE ${dateExpr} = ?${sourceFilter}
       ORDER BY m.created_at ASC`,
    );

    const rows = sourceType
      ? (modifier
        ? stmt.all<MessageRow>(modifier, dateStr, sourceType)
        : stmt.all<MessageRow>(dateStr, sourceType))
      : (modifier
        ? stmt.all<MessageRow>(modifier, dateStr)
        : stmt.all<MessageRow>(dateStr));
    stmt.finalize();

    return rows.map((row) => ({
      ...this.rowToMessage(row),
      conversationId: row.conversation_id,
    }));
  }

  /**
   * Gets the date of the most recent message across all conversations.
   * Used for day-change detection.
   *
   * @returns The date of the most recent message, or null if no messages exist
   */
  getLastMessageDate(): Date | null {
    const stmt = this.db.prepare(
      `SELECT created_at FROM messages ORDER BY created_at DESC LIMIT 1`,
    );

    const row = stmt.get<{ created_at: string }>();
    stmt.finalize();

    return row ? new Date(row.created_at) : null;
  }

  /**
   * Gets all unique conversation IDs that had messages on a specific date.
   *
   * @param date - The date to query (Date object or ISO date string YYYY-MM-DD)
   * @param modifier - Optional SQLite datetime() modifier for timezone-aware logical dates
   * @returns Array of conversation IDs
   */
  getConversationIdsByDate(
    date: Date | string,
    modifier?: string,
    sourceType?: string,
  ): string[] {
    // Normalize date to YYYY-MM-DD format
    let dateStr: string;
    if (typeof date === "string") {
      dateStr = date;
    } else {
      dateStr = date.toISOString().split("T")[0];
    }

    const dateExpr = modifier
      ? `date(datetime(m.created_at, ?))`
      : `date(m.created_at)`;

    const join = sourceType
      ? `FROM messages m JOIN conversations c ON c.id = m.conversation_id`
      : `FROM messages m`;
    const sourceFilter = sourceType ? ` AND c.source_type = ?` : "";

    const stmt = this.db.prepare(
      `SELECT DISTINCT m.conversation_id ${join} WHERE ${dateExpr} = ?${sourceFilter}`,
    );

    const rows = sourceType
      ? (modifier
        ? stmt.all<{ conversation_id: string }>(modifier, dateStr, sourceType)
        : stmt.all<{ conversation_id: string }>(dateStr, sourceType))
      : (modifier
        ? stmt.all<{ conversation_id: string }>(modifier, dateStr)
        : stmt.all<{ conversation_id: string }>(dateStr));
    stmt.finalize();

    return rows.map((row) => row.conversation_id);
  }

  /**
   * Gets all dates that have messages but no memory summary.
   * Used by the catch-up summarization to find missed days.
   *
   * @param modifier - Optional SQLite datetime() modifier for timezone-aware logical dates.
   *                   When provided, both the date extraction and the JOIN key use the modifier.
   * @returns Array of dates in YYYY-MM-DD format, oldest first
   */
  getUnsummarizedDates(modifier?: string): string[] {
    let stmt;
    let rows: Array<{ date: string }>;

    if (modifier) {
      stmt = this.db.prepare(
        `SELECT DISTINCT DATE(datetime(m.created_at, ?)) as date
         FROM messages m
         LEFT JOIN summarized_chats sc
           ON sc.chat_id = m.conversation_id
           AND sc.message_date = DATE(datetime(m.created_at, ?))
         WHERE sc.message_date IS NULL
         ORDER BY date ASC`,
      );
      rows = stmt.all<{ date: string }>(modifier, modifier);
    } else {
      stmt = this.db.prepare(
        `SELECT DISTINCT DATE(m.created_at) as date
         FROM messages m
         LEFT JOIN summarized_chats sc
           ON sc.chat_id = m.conversation_id
           AND sc.message_date = DATE(m.created_at)
         WHERE sc.message_date IS NULL
         ORDER BY date ASC`,
      );
      rows = stmt.all<{ date: string }>();
    }

    stmt.finalize();

    return rows.map((row) => row.date);
  }

  // ===========================================================================
  // Memory Summary Operations
  // ===========================================================================

  /**
   * Gets an existing memory summary record.
   *
   * @param date - The date being summarized
   * @param granularity - The granularity level
   * @returns The summary record or null if not found
   */
  getMemorySummary(
    date: string,
    granularity: "daily" | "weekly" | "monthly" | "yearly",
  ): { id: string; filePath: string; chatIds: string[] } | null {
    const stmt = this.db.prepare(
      `SELECT id, file_path, chat_ids FROM memory_summaries
       WHERE date = ? AND granularity = ?`,
    );
    const row = stmt.get<{ id: string; file_path: string; chat_ids: string }>(
      date,
      granularity,
    );
    stmt.finalize();
    if (!row) return null;
    return {
      id: row.id,
      filePath: row.file_path,
      chatIds: parseChatIds(row.chat_ids),
    };
  }

  /**
   * Creates a new memory summary record.
   *
   * @param date - The date being summarized
   * @param granularity - The granularity level
   * @param filePath - Path to the memory file
   * @param chatIds - Array of chat IDs included in the summary
   * @returns The summary ID
   */
  createMemorySummary(
    date: string,
    granularity: "daily" | "weekly" | "monthly" | "yearly",
    filePath: string,
    chatIds: string[],
  ): string {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db.exec(
      `INSERT INTO memory_summaries (id, date, granularity, file_path, chat_ids, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, date, granularity, filePath, JSON.stringify(chatIds), now],
    );

    return id;
  }

  /**
   * Creates a memory summary record or returns existing ID if one already exists.
   * Prevents duplicate records for the same (date, granularity) pair.
   *
   * @param date - The date being summarized
   * @param granularity - The granularity level
   * @param filePath - Path to the memory file
   * @param chatIds - Array of chat IDs included in the summary
   * @returns The summary ID (existing or newly created)
   */
  upsertMemorySummary(
    date: string,
    granularity: "daily" | "weekly" | "monthly" | "yearly",
    filePath: string,
    chatIds: string[],
  ): string {
    // Check for existing record first
    const existing = this.getMemorySummary(date, granularity);
    if (existing) {
      console.log(
        `[DB] Memory summary already exists for ${date} (${granularity}), reusing ID ${existing.id}`,
      );
      return existing.id;
    }
    // Insert new
    return this.createMemorySummary(date, granularity, filePath, chatIds);
  }

  /**
   * Records that a chat has been summarized.
   *
   * @param chatId - The chat ID
   * @param messageDate - The date of the messages
   * @param summaryId - The summary ID
   */
  markChatSummarized(
    chatId: string,
    messageDate: string,
    summaryId: string,
  ): void {
    const now = new Date().toISOString();
    this.db.exec(
      `INSERT OR REPLACE INTO summarized_chats (chat_id, message_date, summary_id, summarized_at)
       VALUES (?, ?, ?, ?)`,
      [chatId, messageDate, summaryId, now],
    );
  }

  /**
   * Clear all summarized-chat markers for one date — the reroll-daily
   * reset, so the summarizer's gate reopens and catch-up would retry if
   * a manual reroll run fails.
   */
  clearChatSummarizedForDate(messageDate: string): void {
    this.db.exec(
      `DELETE FROM summarized_chats WHERE message_date = ?`,
      [messageDate],
    );
  }

  /**
   * Checks if a chat has already been summarized for a specific date.
   *
   * @param chatId - The chat ID
   * @param messageDate - The date of the messages
   * @returns True if the chat has been summarized for this date
   */
  isChatSummarized(chatId: string, messageDate: string): boolean {
    const stmt = this.db.prepare(
      `SELECT 1 FROM summarized_chats WHERE chat_id = ? AND message_date = ?`,
    );
    const result = stmt.get(chatId, messageDate);
    stmt.finalize();
    return !!result;
  }

  /**
   * Marks every conversation that has messages on a given date as summarized.
   * Used by the catch-up skip path (entity-core already has the memory) to keep
   * summarized_chats consistent with memory_summaries so getUnsummarizedDates
   * stops re-listing the date on every restart.
   *
   * @param date - The logical date (YYYY-MM-DD) — must match what the modifier produces
   * @param summaryId - The memory_summaries.id to associate
   * @param modifier - Optional SQLite datetime() modifier, matching getUnsummarizedDates
   */
  markConversationsForDateSummarized(
    date: string,
    summaryId: string,
    modifier?: string,
  ): void {
    const now = new Date().toISOString();
    if (modifier) {
      this.db.exec(
        `INSERT OR IGNORE INTO summarized_chats (chat_id, message_date, summary_id, summarized_at)
         SELECT DISTINCT m.conversation_id, DATE(datetime(m.created_at, ?)), ?, ?
         FROM messages m
         WHERE DATE(datetime(m.created_at, ?)) = ?`,
        [modifier, summaryId, now, modifier, date],
      );
    } else {
      this.db.exec(
        `INSERT OR IGNORE INTO summarized_chats (chat_id, message_date, summary_id, summarized_at)
         SELECT DISTINCT m.conversation_id, DATE(m.created_at), ?, ?
         FROM messages m
         WHERE DATE(m.created_at) = ?`,
        [summaryId, now, date],
      );
    }
  }

  /**
   * Imported threads keep their history out of the nightly catch-up, but
   * their future messages are ordinary conversations. The ledger draws
   * that line: every date an import already carries is recorded as
   * consumed, so only messages the thread gains from now on are queued.
   * Uses the same modifier the unsummarized-date query uses — coverage
   * keys must match it exactly or the days re-list forever.
   */
  markImportConversationsCovered(
    modifier?: string,
    cutoffs?: Map<string, string>,
  ): void {
    this.ensureImportCoverageParent();
    const now = new Date().toISOString();
    // Per chat, so an import the ledger can date only consumes history up to
    // its landing moment; chats it cannot date stay conservative — everything
    // existing is consumed, as before.
    const chats = this.db.prepare(
      `SELECT DISTINCT m.conversation_id AS chat_id
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE c.source_type = 'import' AND m.created_at IS NOT NULL`,
    ).all<{ chat_id: string }>();
    const dateExpr = modifier
      ? "DATE(datetime(m.created_at, ?))"
      : "DATE(m.created_at)";
    const mark = this.db.prepare(
      `INSERT OR IGNORE INTO summarized_chats (chat_id, message_date, summary_id, summarized_at)
       SELECT DISTINCT m.conversation_id, ${dateExpr}, '${IMPORT_COVERAGE_SUMMARY_ID}', ?
       FROM messages m
       WHERE m.conversation_id = ? AND m.created_at IS NOT NULL
         ${
        cutoffs
          ? "AND datetime(m.created_at) <= COALESCE(?, datetime(m.created_at))"
          : ""
      }`,
    );
    for (const { chat_id } of chats) {
      const cutoff = cutoffs?.get(chat_id) ?? null;
      if (cutoffs) {
        if (modifier) mark.run(modifier, now, chat_id, cutoff);
        else mark.run(now, chat_id, cutoff);
      } else {
        if (modifier) mark.run(modifier, now, chat_id);
        else mark.run(now, chat_id);
      }
    }
  }

  /**
   * The coverage rows point into memory_summaries by foreign key, so
   * they share one synthetic parent. The startup integrity check must
   * not mistake that parent for a lost memory and cascade-delete the
   * coverage underneath it (see the exemption in trigger.ts).
   */
  ensureImportCoverageParent(): void {
    this.db.exec(
      `INSERT OR IGNORE INTO memory_summaries (id, date, granularity, file_path, chat_ids, created_at)
       VALUES ('${IMPORT_COVERAGE_SUMMARY_ID}', '1970-01-01', 'daily', 'import://backfill', '[]', ?)`,
      [new Date().toISOString()],
    );
  }

  /**
   * The moment each imported conversation landed here, when the ledger can
   * know it: importers that predate automatic coverage recorded per-date
   * summaries at import time (`loom-*` rows), and those rows' created_at is
   * the landing moment. Chats without one are absent from the map — coverage
   * for them stays conservative. Values are SQLite datetime strings (UTC).
   */
  importMomentsByChat(): Map<string, string> {
    const moments = new Map<string, string>();
    const rows = this.db.prepare(
      "SELECT chat_ids, created_at FROM memory_summaries WHERE id LIKE 'loom-%' AND created_at IS NOT NULL",
    ).all<{ chat_ids: string; created_at: string }>();
    for (const row of rows) {
      const moment = normalizeSqliteDatetime(row.created_at);
      for (const chatId of parseChatIds(row.chat_ids)) {
        const existing = moments.get(chatId);
        if (!existing || moment < existing) moments.set(chatId, moment);
      }
    }
    return moments;
  }

  /**
   * One-time repair for installs whose coverage backfill ran before the
   * ledger knew an import's landing moment: the backfill marked every date
   * the thread already carried, including the days it gained between the
   * import and the update that taught the ledger the difference. Those days
   * are real conversation, not history — release them back to the catch-up.
   * Dates on or before the landing moment stay consumed (the import day can
   * hold both eras; the ledger keeps it). Chats the ledger cannot date stay
   * conservative. Runs once; returns released row count.
   */
  repairImportCoverageForLateUpdaters(modifier?: string): number {
    const done = this.db.prepare(
      "SELECT value FROM app_metadata WHERE key = 'import_coverage_repair_v1'",
    ).get();
    if (done) return 0;
    const before = this.db.prepare(
      "SELECT COUNT(*) AS c FROM summarized_chats WHERE summary_id = ?",
    ).get<{ c: number }>(IMPORT_COVERAGE_SUMMARY_ID)!.c;
    const release = this.db.prepare(
      modifier
        ? `DELETE FROM summarized_chats
           WHERE chat_id = ? AND summary_id = '${IMPORT_COVERAGE_SUMMARY_ID}'
             AND message_date > DATE(datetime(?, ?))`
        : `DELETE FROM summarized_chats
           WHERE chat_id = ? AND summary_id = '${IMPORT_COVERAGE_SUMMARY_ID}'
             AND message_date > DATE(?)`,
    );
    for (const [chatId, moment] of this.importMomentsByChat()) {
      if (modifier) release.run(chatId, moment, modifier);
      else release.run(chatId, moment);
    }
    const after = this.db.prepare(
      "SELECT COUNT(*) AS c FROM summarized_chats WHERE summary_id = ?",
    ).get<{ c: number }>(IMPORT_COVERAGE_SUMMARY_ID)!.c;
    this.db.exec(
      "INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('import_coverage_repair_v1', ?)",
      [new Date().toISOString()],
    );
    return before - after;
  }

  /**
   * One-time backfill for installs whose imports predate coverage
   * marking. The app_metadata marker keeps it from ever re-firing — a
   * second sweep would swallow dates an imported thread gains AFTER the
   * backfill, which the nightly catch-up must still see. Returns true
   * when the sweep ran.
   */
  backfillImportChatCoverage(modifier?: string): boolean {
    const done = this.db.prepare(
      "SELECT value FROM app_metadata WHERE key = 'import_chat_coverage_backfilled'",
    ).get();
    if (done) return false;
    this.markImportConversationsCovered(modifier, this.importMomentsByChat());
    this.db.exec(
      "INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('import_chat_coverage_backfilled', ?)",
      [new Date().toISOString()],
    );
    return true;
  }

  /**
   * Gets the most recent memory summary for a granularity level.
   *
   * @param granularity - The granularity level
   * @returns The most recent summary date, or null if none exist
   */
  getLastSummaryDate(
    granularity: "daily" | "weekly" | "monthly" | "yearly",
  ): string | null {
    const stmt = this.db.prepare(
      `SELECT date FROM memory_summaries WHERE granularity = ? ORDER BY date DESC LIMIT 1`,
    );
    const row = stmt.get<{ date: string }>(granularity);
    stmt.finalize();
    return row?.date ?? null;
  }

  /**
   * Find memory summary records where the file no longer exists on disk.
   * Used by the startup integrity check to detect lost files.
   *
   * @param projectRoot - Root directory of the project
   * @returns Array of orphaned records
   */
  findOrphanedSummaries(
    projectRoot: string,
  ): Array<
    { id: string; date: string; granularity: string; filePath: string }
  > {
    const stmt = this.db.prepare(
      `SELECT id, date, granularity, file_path FROM memory_summaries ORDER BY date ASC`,
    );
    const rows = stmt.all<
      { id: string; date: string; granularity: string; file_path: string }
    >();
    stmt.finalize();

    const orphaned: Array<
      { id: string; date: string; granularity: string; filePath: string }
    > = [];
    for (const row of rows) {
      const fullPath = `${projectRoot}/${row.file_path}`;
      try {
        Deno.statSync(fullPath);
      } catch {
        orphaned.push({
          id: row.id,
          date: row.date,
          granularity: row.granularity,
          filePath: row.file_path,
        });
      }
    }

    return orphaned;
  }

  /**
   * Get all memory summary records.
   *
   * @returns Array of all summary records
   */
  getAllMemorySummaries(): Array<
    { id: string; date: string; granularity: string; filePath: string }
  > {
    const stmt = this.db.prepare(
      `SELECT id, date, granularity, file_path FROM memory_summaries ORDER BY date ASC`,
    );
    const rows = stmt.all<
      { id: string; date: string; granularity: string; file_path: string }
    >();
    stmt.finalize();
    return rows.map((r) => ({ ...r, filePath: r.file_path }));
  }

  /**
   * Delete a memory summary record and its associated summarized_chats entries.
   * Used by the integrity check to clear orphaned records for regeneration.
   *
   * @param summaryId - The summary record ID to delete
   */
  deleteMemorySummary(summaryId: string): void {
    // Delete associated summarized_chats first (FK constraint)
    this.db.exec(
      `DELETE FROM summarized_chats WHERE summary_id = ?`,
      [summaryId],
    );
    this.db.exec(
      `DELETE FROM memory_summaries WHERE id = ?`,
      [summaryId],
    );
  }

  // ===========================================================================
  // Situational Awareness Operations
  // ===========================================================================

  /**
   * Get the most recent non-Pulse user message across all conversations.
   * Used to build the Situational Awareness block for entity context.
   * Excludes Pulse-triggered messages (pulse_id IS NULL).
   */
  getLatestUserInteraction(): {
    createdAt: string;
    conversationId: string;
    title: string | null;
  } | null {
    const stmt = this.db.prepare(`
      SELECT m.created_at, m.conversation_id, c.title
      FROM messages m
      LEFT JOIN conversations c ON c.id = m.conversation_id
      WHERE m.role = 'user' AND m.pulse_id IS NULL AND (c.source_type IS NULL OR c.source_type IN ('web', 'import'))
      ORDER BY m.created_at DESC
      LIMIT 1
    `);
    const row = stmt.get() as {
      created_at: string;
      conversation_id: string;
      title: string | null;
    } | undefined;
    stmt.finalize();
    if (!row) return null;
    return {
      createdAt: row.created_at,
      conversationId: row.conversation_id,
      title: row.title,
    };
  }

  // ===========================================================================
  // Context Snapshot Operations
  // ===========================================================================

  /**
   * Persists a context snapshot to the database, replacing any previous
   * snapshot for the conversation. Only the latest turn's snapshot is kept —
   * it exists for the Context Inspector's current-turn view, not history.
   * Non-fatal — logs warnings on failure.
   *
   * @param snapshot - The snapshot record to persist
   * @returns True if the snapshot was persisted successfully
   */
  addContextSnapshot(
    snapshot: Omit<ContextSnapshotRecord, "id" | "createdAt">,
  ): boolean {
    try {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();

      this.db.exec(
        `DELETE FROM context_snapshots WHERE conversation_id = ?`,
        [snapshot.conversationId],
      );

      this.db.exec(
        `INSERT INTO context_snapshots
         (id, conversation_id, turn_index, iteration, timestamp, user_message,
          system_message, base_instructions_content, self_content, user_content,
          relationship_content, custom_content, memories_content,
          chat_history_content, lorebook_content, graph_content, vault_content,
          situational_awareness_content, held_skills_content,
          messages_json, tool_definitions_json, metrics_json, plugin_hooks_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          snapshot.conversationId,
          snapshot.turnIndex,
          snapshot.iteration,
          snapshot.timestamp,
          snapshot.userMessage,
          snapshot.systemMessage,
          snapshot.baseInstructionsContent ?? null,
          snapshot.selfContent ?? null,
          snapshot.userContent ?? null,
          snapshot.relationshipContent ?? null,
          snapshot.customContent ?? null,
          snapshot.memoriesContent ?? null,
          snapshot.chatHistoryContent ?? null,
          snapshot.lorebookContent ?? null,
          snapshot.graphContent ?? null,
          snapshot.vaultContent ?? null,
          snapshot.situationalAwarenessContent ?? null,
          snapshot.heldSkillsContent ?? null,
          snapshot.messagesJson,
          snapshot.toolDefinitionsJson,
          snapshot.metricsJson,
          snapshot.pluginHooksJson ?? null,
          now,
        ],
      );

      return true;
    } catch (error) {
      console.warn(
        "Failed to persist context snapshot:",
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  }

  /**
   * Retrieves the most recent context snapshot for a conversation.
   *
   * @param conversationId - The conversation ID
   * @returns The latest snapshot or null if none exist
   */
  getLatestContextSnapshot(
    conversationId: string,
  ): ContextSnapshotRecord | null {
    const stmt = this.db.prepare(
      `SELECT id, conversation_id, turn_index, iteration, timestamp, user_message,
              system_message, base_instructions_content, self_content, user_content,
              relationship_content, custom_content, memories_content,
              chat_history_content, lorebook_content, graph_content, vault_content,
              situational_awareness_content, held_skills_content,
              messages_json, tool_definitions_json, metrics_json, plugin_hooks_json, created_at
       FROM context_snapshots
       WHERE conversation_id = ?
       ORDER BY turn_index DESC, iteration DESC
       LIMIT 1`,
    );

    const row = stmt.get<ContextSnapshotRow>(conversationId);
    stmt.finalize();

    return row ? this.rowToContextSnapshot(row) : null;
  }

  /**
   * Converts a database row to a ContextSnapshotRecord.
   */
  private rowToContextSnapshot(row: ContextSnapshotRow): ContextSnapshotRecord {
    return {
      id: row.id,
      conversationId: row.conversation_id,
      turnIndex: row.turn_index,
      iteration: row.iteration,
      timestamp: row.timestamp,
      userMessage: row.user_message,
      systemMessage: row.system_message,
      baseInstructionsContent: row.base_instructions_content ?? undefined,
      selfContent: row.self_content ?? undefined,
      userContent: row.user_content ?? undefined,
      relationshipContent: row.relationship_content ?? undefined,
      customContent: row.custom_content ?? undefined,
      memoriesContent: row.memories_content ?? undefined,
      chatHistoryContent: row.chat_history_content ?? undefined,
      lorebookContent: row.lorebook_content ?? undefined,
      graphContent: row.graph_content ?? undefined,
      vaultContent: row.vault_content ?? undefined,
      situationalAwarenessContent: row.situational_awareness_content ??
        undefined,
      heldSkillsContent: row.held_skills_content ?? undefined,
      messagesJson: row.messages_json,
      toolDefinitionsJson: row.tool_definitions_json,
      metricsJson: row.metrics_json,
      pluginHooksJson: row.plugin_hooks_json ?? undefined,
      createdAt: row.created_at,
    };
  }

  // ===========================================================================
  // Pulse Operations
  // ===========================================================================

  /**
   * Row type for pulses as stored in SQLite. Run statistics are no longer
   * carried on this row — see {@link DBClient.getPulseStats}.
   */
  private static pulseRowToPulse(row: Record<string, unknown>): PulseRow {
    return {
      id: row.id as string,
      name: row.name as string,
      description: (row.description as string) ?? null,
      promptText: row.prompt_text as string,
      chatMode: row.chat_mode as "visible" | "silent",
      conversationId: (row.conversation_id as string) ?? null,
      enabled: (row.enabled as number) === 1,
      triggerType: row.trigger_type as
        | "cron"
        | "inactivity"
        | "webhook"
        | "filesystem",
      cronExpression: (row.cron_expression as string) ?? null,
      scheduleTimezone: (row.schedule_timezone as string) ?? null,
      intervalSeconds: (row.interval_seconds as number) ?? null,
      randomIntervalMin: (row.random_interval_min as number) ?? null,
      randomIntervalMax: (row.random_interval_max as number) ?? null,
      runAt: (row.run_at as string) ?? null,
      inactivityThresholdSeconds:
        (row.inactivity_threshold_seconds as number) ?? null,
      chainPulseIds: row.chain_pulse_ids
        ? JSON.parse(row.chain_pulse_ids as string) as string[]
        : [],
      maxChainDepth: row.max_chain_depth as number,
      source: row.source as "user" | "entity",
      autoDelete: (row.auto_delete as number) === 1,
      webhookToken: (row.webhook_token as string) ?? null,
      filesystemWatchPath: (row.filesystem_watch_path as string) ?? null,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  /**
   * List all pulses, optionally filtered.
   */
  listPulses(filter?: { enabled?: boolean }): PulseRow[] {
    if (filter?.enabled !== undefined) {
      const stmt = this.db.prepare(
        `SELECT * FROM pulses WHERE enabled = ? ORDER BY created_at DESC`,
      );
      const rows = stmt.all(filter.enabled ? 1 : 0) as Record<
        string,
        unknown
      >[];
      stmt.finalize();
      return rows.map((r) => DBClient.pulseRowToPulse(r));
    }

    const stmt = this.db.prepare(
      "SELECT * FROM pulses ORDER BY created_at DESC",
    );
    const rows = stmt.all() as Record<string, unknown>[];
    stmt.finalize();
    return rows.map((r) => DBClient.pulseRowToPulse(r));
  }

  /**
   * Get enabled pulses assigned to a specific conversation.
   */
  getActivePulsesForConversation(conversationId: string): PulseRow[] {
    const stmt = this.db.prepare(
      `SELECT * FROM pulses
       WHERE enabled = 1 AND conversation_id = ?
       ORDER BY created_at DESC`,
    );
    const rows = stmt.all(conversationId) as Record<string, unknown>[];
    stmt.finalize();
    return rows.map((r) => DBClient.pulseRowToPulse(r));
  }

  /**
   * Get a single pulse by ID.
   */
  getPulse(id: string): PulseRow | null {
    const stmt = this.db.prepare("SELECT * FROM pulses WHERE id = ?");
    const row = stmt.get(id) as Record<string, unknown> | undefined;
    stmt.finalize();
    return row ? DBClient.pulseRowToPulse(row) : null;
  }

  /**
   * Get a pulse by its webhook token.
   */
  getPulseByWebhookToken(token: string): PulseRow | null {
    const stmt = this.db.prepare(
      "SELECT * FROM pulses WHERE webhook_token = ?",
    );
    const row = stmt.get(token) as Record<string, unknown> | undefined;
    stmt.finalize();
    return row ? DBClient.pulseRowToPulse(row) : null;
  }

  /**
   * Create a new pulse.
   */
  createPulse(data: CreatePulseInput): PulseRow {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const webhookToken = data.webhookToken ??
      crypto.randomUUID().replace(/-/g, "");

    this.db.exec(
      `INSERT INTO pulses
       (id, name, description, prompt_text, chat_mode, conversation_id, enabled,
        trigger_type, cron_expression, schedule_timezone, interval_seconds, random_interval_min,
        random_interval_max, run_at, inactivity_threshold_seconds, chain_pulse_ids,
        max_chain_depth, source, auto_delete, webhook_token, filesystem_watch_path,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        data.name,
        data.description ?? null,
        data.promptText,
        data.chatMode ?? "visible",
        data.conversationId ?? null,
        data.enabled !== false ? 1 : 0,
        data.triggerType ?? "cron",
        data.cronExpression ?? null,
        data.scheduleTimezone ?? null,
        data.intervalSeconds ?? null,
        data.randomIntervalMin ?? null,
        data.randomIntervalMax ?? null,
        data.runAt ?? null,
        data.inactivityThresholdSeconds ?? null,
        JSON.stringify(data.chainPulseIds ?? []),
        data.maxChainDepth ?? 3,
        data.source ?? "user",
        data.autoDelete ? 1 : 0,
        webhookToken,
        data.filesystemWatchPath ?? null,
        now,
        now,
      ],
    );

    return this.getPulse(id)!;
  }

  /**
   * Update a pulse. Returns true if a row was updated.
   */
  async updatePulse(
    id: string,
    data: Partial<UpdatePulseInput>,
  ): Promise<boolean> {
    // Archive the pre-edit pulse state via the unified backup service.
    // Pulses are complex configs (~20 columns) and irreplaceable — losing
    // a hand-tuned trigger or chain setup is a real hit.
    const beforeUpdate = this.getPulse(id);
    if (beforeUpdate) {
      await archiveIfAvailable(
        "pulse",
        id,
        JSON.stringify(beforeUpdate),
        { reason: "pulse update" },
      );
    }

    const sets: string[] = [];
    const values: unknown[] = [];

    const fields: Array<[string, unknown]> = [
      ["name", data.name],
      ["description", data.description],
      ["prompt_text", data.promptText],
      ["chat_mode", data.chatMode],
      ["conversation_id", data.conversationId],
      [
        "enabled",
        data.enabled !== undefined ? (data.enabled ? 1 : 0) : undefined,
      ],
      ["trigger_type", data.triggerType],
      ["cron_expression", data.cronExpression],
      ["schedule_timezone", data.scheduleTimezone],
      ["interval_seconds", data.intervalSeconds],
      ["random_interval_min", data.randomIntervalMin],
      ["random_interval_max", data.randomIntervalMax],
      ["run_at", data.runAt],
      ["inactivity_threshold_seconds", data.inactivityThresholdSeconds],
      [
        "chain_pulse_ids",
        data.chainPulseIds !== undefined
          ? JSON.stringify(data.chainPulseIds)
          : undefined,
      ],
      ["max_chain_depth", data.maxChainDepth],
      [
        "auto_delete",
        data.autoDelete !== undefined ? (data.autoDelete ? 1 : 0) : undefined,
      ],
      ["filesystem_watch_path", data.filesystemWatchPath],
    ];

    for (const [col, val] of fields) {
      if (val !== undefined) {
        sets.push(`${col} = ?`);
        values.push(val);
      }
    }

    if (sets.length === 0) return false;

    sets.push("updated_at = ?");
    values.push(new Date().toISOString());
    values.push(id);

    this.db.exec(
      `UPDATE pulses SET ${sets.join(", ")} WHERE id = ?`,
      values as BindValue[],
    );
    return true;
  }

  /**
   * Delete a pulse. Run history in `job_runs` is left in place (the
   * foreign key sets schedule_id to NULL); deleting the pulse only
   * cleans up the definition.
   */
  deletePulse(id: string): boolean {
    const result = this.db.exec("DELETE FROM pulses WHERE id = ?", [id]);
    return result > 0;
  }

  /**
   * Re-point timezone-aware pulses (schedule_timezone set) at a new zone.
   * Their stored crons are local wall-clock and follow the household's
   * timezone setting; legacy UTC-cron pulses (NULL) stay untouched.
   */
  updatePulseScheduleTimezones(timezone: string): void {
    this.db.exec(
      "UPDATE pulses SET schedule_timezone = ? WHERE schedule_timezone IS NOT NULL",
      [timezone],
    );
  }

  // ===========================================================================
  // Pulse Run Projections (over job_runs)
  // ===========================================================================
  //
  // The scheduler's `job_runs` table is the source of truth for every pulse
  // execution. These helpers project rows into the UI-facing PulseRunRow /
  // PulseStats shapes so existing routes and templates keep working without
  // change.

  private static pulseRunFromJobRun(
    row: Record<string, unknown>,
  ): PulseRunRow {
    const payload = row.payload_json
      ? JSON.parse(row.payload_json as string) as Record<string, unknown>
      : {};
    return {
      id: row.id as string,
      pulseId: (payload.pulseId as string) ?? "",
      conversationId: (payload.conversationId as string) ?? null,
      triggerSource: (payload.triggerSource as string) ?? "cron",
      startedAt: (row.started_at as string) ?? (row.scheduled_for as string),
      completedAt: (row.completed_at as string) ?? null,
      durationMs: (row.duration_ms as number) ?? null,
      status: row.status as string,
      resultSummary: (row.result_summary as string) ?? null,
      errorMessage: (row.error_message as string) ?? null,
      toolCallsCount: (payload.toolCallsCount as number) ?? 0,
      outputContent: (payload.outputContent as string) ?? null,
      chainDepth: (payload.chainDepth as number) ?? 0,
      chainParentRunId: (payload.chainParentRunId as string) ?? null,
      createdAt: row.created_at as string,
    };
  }

  /**
   * Fetch a single pulse run by job_run id.
   */
  getPulseRun(id: string): PulseRunRow | null {
    const stmt = this.db.prepare(
      "SELECT * FROM job_runs WHERE id = ? AND handler = 'pulse.execute'",
    );
    const row = stmt.get(id) as Record<string, unknown> | undefined;
    stmt.finalize();
    return row ? DBClient.pulseRunFromJobRun(row) : null;
  }

  /**
   * List pulse runs with optional filtering. Projected from `job_runs`
   * where `handler = 'pulse.execute'`.
   */
  listPulseRuns(filter?: {
    pulseId?: string;
    status?: string;
    // Inclusion list of statuses. Takes precedence over `status` when set.
    // Used by the Pulse Logs UI to hide `skipped` ticks by default.
    statuses?: string[];
    limit?: number;
    offset?: number;
  }): { runs: PulseRunRow[]; total: number } {
    const limit = filter?.limit ?? 50;
    const offset = filter?.offset ?? 0;

    const where: string[] = ["handler = 'pulse.execute'"];
    const params: unknown[] = [];
    if (filter?.pulseId) {
      where.push("json_extract(payload_json, '$.pulseId') = ?");
      params.push(filter.pulseId);
    }
    if (filter?.statuses && filter.statuses.length > 0) {
      where.push(
        `status IN (${filter.statuses.map(() => "?").join(", ")})`,
      );
      params.push(...filter.statuses);
    } else if (filter?.statuses && filter.statuses.length === 0) {
      // Explicitly-empty inclusion list — user has cleared every filter
      // pill. Match nothing rather than falling through to "no status
      // filter" (which would return every run).
      where.push("1 = 0");
    } else if (filter?.status) {
      where.push("status = ?");
      params.push(filter.status);
    }
    const whereClause = `WHERE ${where.join(" AND ")}`;

    const countStmt = this.db.prepare(
      `SELECT COUNT(*) as count FROM job_runs ${whereClause}`,
    );
    const total =
      (countStmt.get(...(params as BindValue[])) as { count: number })?.count ??
        0;
    countStmt.finalize();

    const stmt = this.db.prepare(
      `SELECT * FROM job_runs ${whereClause}
       ORDER BY COALESCE(started_at, scheduled_for) DESC, id DESC
       LIMIT ? OFFSET ?`,
    );
    const rows = stmt.all(
      ...(params as BindValue[]),
      limit,
      offset,
    ) as Record<string, unknown>[];
    stmt.finalize();

    return { runs: rows.map(DBClient.pulseRunFromJobRun), total };
  }

  /**
   * Aggregate run statistics for a pulse, derived from `job_runs`.
   * Replaces the old denormalized columns on `pulses`. The `lastRunAt` /
   * `lastCompletedAt` fields reflect the most recent run regardless of
   * status, so the user-facing pulse UI surfaces failures and errors.
   * For the inactivity-pulse cooldown check (which must gate on success
   * only to avoid self-deadlocking on skipped ticks), call
   * {@link getLastSuccessfulPulseRunAt} instead.
   */
  getPulseStats(pulseId: string): PulseStats {
    const aggStmt = this.db.prepare(
      `SELECT
         SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS s,
         SUM(CASE WHEN status IN ('error', 'dead') THEN 1 ELSE 0 END) AS e
       FROM job_runs
       WHERE handler = 'pulse.execute'
         AND json_extract(payload_json, '$.pulseId') = ?`,
    );
    const agg = aggStmt.get(pulseId) as
      | { s: number | null; e: number | null }
      | undefined;
    aggStmt.finalize();

    const latestStmt = this.db.prepare(
      `SELECT started_at, completed_at, status, duration_ms,
              result_summary, error_message
       FROM job_runs
       WHERE handler = 'pulse.execute'
         AND json_extract(payload_json, '$.pulseId') = ?
         AND completed_at IS NOT NULL
       ORDER BY completed_at DESC LIMIT 1`,
    );
    const latest = latestStmt.get(pulseId) as
      | Record<string, unknown>
      | undefined;
    latestStmt.finalize();

    return {
      successCount: agg?.s ?? 0,
      errorCount: agg?.e ?? 0,
      lastRunAt: (latest?.started_at as string) ?? null,
      lastCompletedAt: (latest?.completed_at as string) ?? null,
      lastStatus: (latest?.status as string) ?? null,
      lastDurationMs: (latest?.duration_ms as number) ?? null,
      lastResult: (latest?.result_summary as string) ?? null,
      lastError: (latest?.error_message as string) ?? null,
    };
  }

  /**
   * Timestamp of the most recent successful run of a pulse, or null if
   * the pulse has never completed successfully. Scoped narrowly for the
   * inactivity-pulse cooldown check — the cooldown must not gate on
   * `skipped` ticks (the cooldown check itself produces skipped rows, so
   * gating on them would self-deadlock the pulse) or `error`/`dead`
   * runs (a failing pulse shouldn't be punished into permanent silence).
   */
  getLastSuccessfulPulseRunAt(pulseId: string): string | null {
    const stmt = this.db.prepare(
      `SELECT started_at
       FROM job_runs
       WHERE handler = 'pulse.execute'
         AND json_extract(payload_json, '$.pulseId') = ?
         AND status = 'success'
         AND completed_at IS NOT NULL
       ORDER BY completed_at DESC LIMIT 1`,
    );
    const row = stmt.get(pulseId) as { started_at: string } | undefined;
    stmt.finalize();
    return row?.started_at ?? null;
  }

  /**
   * Most recent terminal (success/error/dead) pulse run. Unlike
   * {@link getLastSuccessfulPulseRunAt}, includes failed runs — the
   * inactivity circuit breaker in the PulseEngine uses this to detect
   * back-to-back execution failures.
   */
  getLastPulseTerminalRun(
    pulseId: string,
  ): { status: string; completedAt: string } | null {
    const stmt = this.db.prepare(
      `SELECT status, completed_at
       FROM job_runs
       WHERE handler = 'pulse.execute'
         AND json_extract(payload_json, '$.pulseId') = ?
         AND status IN ('success', 'error', 'dead')
         AND completed_at IS NOT NULL
       ORDER BY completed_at DESC, created_at DESC
       LIMIT 1`,
    );
    const row = stmt.get(pulseId) as
      | { status: string; completed_at: string }
      | undefined;
    stmt.finalize();
    if (!row) return null;
    return { status: row.status, completedAt: row.completed_at };
  }

  /**
   * Count consecutive failed (error/dead) pulse fires, walking backwards
   * from the most recent run. A success, or a `skipped` row (guard
   * rejection — not an execution attempt; also the pruned-first row
   * class), stops the count. Bounded at 50 rows so a long outage can
   * never make this scan expensive.
   */
  getPulseFailureStreak(pulseId: string): number {
    const stmt = this.db.prepare(
      `SELECT status
       FROM job_runs
       WHERE handler = 'pulse.execute'
         AND json_extract(payload_json, '$.pulseId') = ?
         AND status IN ('success', 'error', 'dead', 'skipped')
       ORDER BY completed_at DESC, created_at DESC
       LIMIT 50`,
    );
    const rows = stmt.all(pulseId) as Array<{ status: string }>;
    stmt.finalize();
    let streak = 0;
    for (const row of rows) {
      if (row.status !== "error" && row.status !== "dead") break;
      streak++;
    }
    return streak;
  }

  /**
   * Get the timestamp of the most recent user message across all
   * conversations. Used by the inactivity trigger eligibility check.
   */
  getLastUserMessageTimestamp(): string | null {
    const stmt = this.db.prepare(
      `SELECT m.created_at FROM messages m
       LEFT JOIN conversations c ON c.id = m.conversation_id
       WHERE m.role = 'user' AND m.pulse_id IS NULL AND (c.source_type IS NULL OR c.source_type IN ('web', 'import'))
       ORDER BY m.created_at DESC LIMIT 1`,
    );
    const row = stmt.get<{ created_at: string }>();
    stmt.finalize();
    return row?.created_at ?? null;
  }

  /**
   * Detect if a chain would create a cycle by walking the parent run chain.
   * Parent run IDs are scheduler job_run ids.
   */
  detectPulseChainCycle(pulseId: string, parentRunId: string | null): boolean {
    if (!parentRunId) return false;

    const visited = new Set<string>();
    let currentRunId: string | null = parentRunId;

    while (currentRunId) {
      if (visited.has(currentRunId)) return true;
      visited.add(currentRunId);

      const run = this.getPulseRun(currentRunId);
      if (!run) break;
      if (run.pulseId === pulseId) return true;
      currentRunId = run.chainParentRunId;
    }

    return false;
  }

  // ===========================================================================
  // Cleanup
  // ===========================================================================

  /**
   * Closes the database connection.
   * Should be called when the client is no longer needed.
   */
  close(): void {
    this.db.close();
  }

  // ===========================================================================
  // Workspace Session Operations
  // ===========================================================================
  //
  // Workspace sessions are OpenCode-as-faculty: supervised subprocesses the
  // entity spawns via the `workspace` omni-tool. Each row links a
  // sourceType="workspace" conversation to its sandbox path, OpenCode session
  // ID, briefing, and final summary.

  /**
   * Create a new workspace session row. The conversation row and sandbox dir
   * must already exist; this just records the linkage and initial state.
   */
  createWorkspaceSession(input: {
    conversationId: string;
    originConversationId?: string;
    sandboxPath: string;
    mode: WorkspaceMode;
    briefing: WorkspaceBriefing;
    partyhard?: boolean;
    isolation?: WorkspaceIsolation;
  }): WorkspaceSession {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const isolation = input.isolation ?? "sandboxed";

    this.db.exec(
      `INSERT INTO workspace_sessions
       (id, conversation_id, origin_conversation_id, sandbox_path, status, mode,
        isolation, partyhard, briefing_json, token_usage, created_at, last_activity_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, 0, ?, ?)`,
      [
        id,
        input.conversationId,
        input.originConversationId ?? null,
        input.sandboxPath,
        input.mode,
        isolation,
        input.partyhard ? 1 : 0,
        JSON.stringify(input.briefing),
        now,
        now,
      ],
    );

    return this.getWorkspaceSession(id)!;
  }

  /**
   * Get a workspace session by its primary ID.
   */
  getWorkspaceSession(id: string): WorkspaceSession | null {
    const stmt = this.db.prepare(
      "SELECT * FROM workspace_sessions WHERE id = ?",
    );
    const row = stmt.get(id) as Record<string, unknown> | undefined;
    stmt.finalize();
    return row ? DBClient.workspaceSessionRowToSession(row) : null;
  }

  /**
   * Get the workspace session associated with a workspace-type conversation.
   */
  getWorkspaceSessionByConversation(
    conversationId: string,
  ): WorkspaceSession | null {
    const stmt = this.db.prepare(
      "SELECT * FROM workspace_sessions WHERE conversation_id = ?",
    );
    const row = stmt.get(conversationId) as Record<string, unknown> | undefined;
    stmt.finalize();
    return row ? DBClient.workspaceSessionRowToSession(row) : null;
  }

  /**
   * Look up a workspace session by OpenCode's session ID (ses_...).
   * Used when routing OpenCode callbacks back to the originating workspace.
   */
  getWorkspaceSessionByOpenCodeSession(
    opencodeSessionId: string,
  ): WorkspaceSession | null {
    const stmt = this.db.prepare(
      "SELECT * FROM workspace_sessions WHERE opencode_session_id = ?",
    );
    const row = stmt.get(opencodeSessionId) as
      | Record<string, unknown>
      | undefined;
    stmt.finalize();
    return row ? DBClient.workspaceSessionRowToSession(row) : null;
  }

  /**
   * List workspace sessions with optional filters. Ordered newest first.
   */
  listWorkspaceSessions(filter?: {
    status?: WorkspaceStatus | WorkspaceStatus[];
    originConversationId?: string;
  }): WorkspaceSession[] {
    const where: string[] = [];
    const params: unknown[] = [];

    if (filter?.status) {
      const statuses = Array.isArray(filter.status)
        ? filter.status
        : [filter.status];
      if (statuses.length > 0) {
        const placeholders = statuses.map(() => "?").join(", ");
        where.push(`status IN (${placeholders})`);
        params.push(...statuses);
      }
    }

    if (filter?.originConversationId) {
      where.push("origin_conversation_id = ?");
      params.push(filter.originConversationId);
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const stmt = this.db.prepare(
      `SELECT * FROM workspace_sessions ${whereClause} ORDER BY created_at DESC`,
    );
    const rows = stmt.all<Record<string, unknown>>(...(params as BindValue[]));
    stmt.finalize();
    return rows.map((row) => DBClient.workspaceSessionRowToSession(row));
  }

  /**
   * List sessions in non-terminal states — the "active sessions" set shown
   * in the workspace icon badge and used by the supervisor for reconnect.
   */
  listActiveWorkspaceSessions(): WorkspaceSession[] {
    return this.listWorkspaceSessions({
      status: ["pending", "running", "paused", "suspended"],
    });
  }

  /**
   * Set the retention-exemption (pin) flag on a workspace session.
   */
  setWorkspaceSessionPinned(id: string, pinned: boolean): boolean {
    this.db.exec(
      "UPDATE workspace_sessions SET pinned = ? WHERE id = ?",
      [pinned ? 1 : 0, id],
    );
    return this.db.changes > 0;
  }

  /**
   * Set the workdir (existing host folder bound rw for this session) after
   * the bind approval toast resolves.
   */
  setWorkspaceSessionWorkdir(id: string, workdir: string): boolean {
    this.db.exec(
      "UPDATE workspace_sessions SET workdir = ? WHERE id = ?",
      [workdir, id],
    );
    return this.db.changes > 0;
  }

  /**
   * List pinned workspace sessions (any status) — for the FAB dropdown's
   * pinned-projects section.
   */
  listPinnedWorkspaceSessions(): WorkspaceSession[] {
    const stmt = this.db.prepare(
      "SELECT * FROM workspace_sessions WHERE pinned = 1 ORDER BY last_activity_at DESC",
    );
    const rows = stmt.all<Record<string, unknown>>();
    stmt.finalize();
    return rows.map((r) => DBClient.workspaceSessionRowToSession(r));
  }

  /**
   * Update workspace session status. `extras` lets callers set associated
   * fields in the same write (e.g. error on failure, summary on completion).
   */
  updateWorkspaceSessionStatus(
    id: string,
    status: WorkspaceStatus,
    extras?: {
      error?: string;
      opencodeSessionId?: string;
      summary?: string;
    },
  ): boolean {
    const now = new Date().toISOString();
    const sets: string[] = ["status = ?", "last_activity_at = ?"];
    const values: unknown[] = [status, now];

    if (extras?.error !== undefined) {
      sets.push("error_text = ?");
      values.push(extras.error);
    }
    if (extras?.opencodeSessionId !== undefined) {
      sets.push("opencode_session_id = ?");
      values.push(extras.opencodeSessionId);
    }
    if (extras?.summary !== undefined) {
      sets.push("summary_text = ?");
      values.push(extras.summary);
    }
    if (
      status === "complete" ||
      status === "failed" ||
      status === "cancelled"
    ) {
      sets.push("ended_at = ?");
      values.push(now);
    }

    values.push(id);
    const result = this.db.exec(
      `UPDATE workspace_sessions SET ${sets.join(", ")} WHERE id = ?`,
      values as BindValue[],
    );
    return result > 0;
  }

  /**
   * Set the final summary text. Called once when the workspace completes.
   */
  setWorkspaceSessionSummary(id: string, summary: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.exec(
      "UPDATE workspace_sessions SET summary_text = ?, last_activity_at = ? WHERE id = ?",
      [summary, now, id],
    );
    return result > 0;
  }

  /**
   * Record a follow-up question asked of a finished session and its answer,
   * after any already recorded. The session's own output (`summary_text`) is
   * left as it is. Returns the number of stored clarifications, 0 if the
   * session doesn't exist.
   */
  appendWorkspaceClarification(
    id: string,
    entry: { question: string; answer: string },
  ): number {
    const row = this.db
      .prepare(
        "SELECT clarifications_json FROM workspace_sessions WHERE id = ?",
      )
      .get(id) as { clarifications_json: string | null } | undefined;
    if (!row) return 0;
    const stored = DBClient.parseClarifications(row.clarifications_json) ?? [];
    stored.push({ ...entry, createdAt: new Date().toISOString() });
    this.db.exec(
      "UPDATE workspace_sessions SET clarifications_json = ?, last_activity_at = ? WHERE id = ?",
      [JSON.stringify(stored), new Date().toISOString(), id],
    );
    return stored.length;
  }

  /**
   * Mark that the entity has signaled end-of-session via the workspace
   * end_session action. Engaged-runner polls `session.endRequested` after
   * each entity turn to decide whether to exit the loop (per plan §13a —
   * entity-driven termination, not tool-use heuristic).
   */
  markWorkspaceSessionEndRequested(id: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.exec(
      "UPDATE workspace_sessions SET end_requested = 1, last_activity_at = ? WHERE id = ?",
      [now, id],
    );
    return result > 0;
  }

  /**
   * Increment the token-usage counter by a delta. Used by the supervisor as
   * OpenCode reports token usage.
   */
  incrementWorkspaceSessionTokens(
    id: string,
    deltaTokens: number,
  ): boolean {
    if (deltaTokens <= 0) return true;
    const now = new Date().toISOString();
    const result = this.db.exec(
      "UPDATE workspace_sessions SET token_usage = token_usage + ?, last_activity_at = ? WHERE id = ?",
      [deltaTokens, now, id],
    );
    return result > 0;
  }

  /**
   * Update last_activity_at without changing status. Used as a heartbeat
   * from the supervisor while a session is running.
   */
  touchWorkspaceSession(id: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.exec(
      "UPDATE workspace_sessions SET last_activity_at = ? WHERE id = ?",
      [now, id],
    );
    return result > 0;
  }

  /**
   * Convert a workspace_sessions row into a WorkspaceSession object.
   * Parses the JSON briefing and translates SQLite integers to booleans
   * where applicable.
   */
  static workspaceSessionRowToSession(
    row: Record<string, unknown>,
  ): WorkspaceSession {
    let briefing: WorkspaceBriefing;
    try {
      briefing = JSON.parse(row.briefing_json as string) as WorkspaceBriefing;
    } catch {
      // Should never happen — briefing_json is always written via JSON.stringify
      briefing = { goal: "(briefing unreadable)" };
    }

    return {
      id: row.id as string,
      conversationId: row.conversation_id as string,
      originConversationId: (row.origin_conversation_id as string | null) ??
        undefined,
      sandboxPath: row.sandbox_path as string,
      status: row.status as WorkspaceStatus,
      mode: row.mode as WorkspaceMode,
      isolation: (row.isolation as WorkspaceIsolation | undefined) ??
        "sandboxed",
      partyhard: Boolean(row.partyhard),
      opencodeSessionId: (row.opencode_session_id as string | null) ??
        undefined,
      briefing,
      summary: (row.summary_text as string | null) ?? undefined,
      tokenUsage: row.token_usage as number,
      createdAt: row.created_at as string,
      endedAt: (row.ended_at as string | null) ?? undefined,
      lastActivityAt: row.last_activity_at as string,
      error: (row.error_text as string | null) ?? undefined,
      endRequested: Boolean(row.end_requested),
      pinned: Boolean(row.pinned),
      workdir: (row.workdir as string | null) ?? undefined,
      clarifications: DBClient.parseClarifications(row.clarifications_json),
    };
  }

  private static parseClarifications(
    value: unknown,
  ): WorkspaceClarification[] | undefined {
    if (typeof value !== "string" || !value) return undefined;
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed)
        ? parsed as WorkspaceClarification[]
        : undefined;
    } catch {
      return undefined;
    }
  }

  // ===========================================================================
  // Discord DM Whitelist Operations
  // ===========================================================================

  addDmWhitelistEntry(userId: string, username: string, notes: string): void {
    this.db.exec(
      `INSERT OR REPLACE INTO dm_whitelist (user_id, username, notes, added_at)
       VALUES (?, ?, ?, ?)`,
      [userId, username, notes, new Date().toISOString()],
    );
  }

  removeDmWhitelistEntry(userId: string): void {
    this.db.exec(`DELETE FROM dm_whitelist WHERE user_id = ?`, [userId]);
  }

  updateDmWhitelistEntry(
    userId: string,
    username: string,
    notes: string,
  ): void {
    this.db.exec(
      `UPDATE dm_whitelist SET username = ?, notes = ? WHERE user_id = ?`,
      [username, notes, userId],
    );
  }

  getDmWhitelist(): Array<
    { userId: string; username: string; notes: string; addedAt: string }
  > {
    const stmt = this.db.prepare(
      `SELECT user_id, username, notes, added_at FROM dm_whitelist ORDER BY username ASC`,
    );
    const rows = stmt.all() as Array<
      { user_id: string; username: string; notes: string; added_at: string }
    >;
    stmt.finalize();
    return rows.map((r) => ({
      userId: r.user_id,
      username: r.username,
      notes: r.notes,
      addedAt: r.added_at,
    }));
  }

  isDmUserAllowed(userId: string): boolean {
    const stmt = this.db.prepare(
      `SELECT 1 FROM dm_whitelist WHERE user_id = ?`,
    );
    const row = stmt.get(userId);
    stmt.finalize();
    return !!row;
  }

  // ===========================================================================
  // Held Skills
  // ===========================================================================

  /**
   * Hold a skill for a conversation. Idempotent — re-holding an already-held
   * skill is a no-op that keeps the original held_at ordering.
   */
  holdSkill(conversationId: string, skillName: string): void {
    this.db.exec(
      `INSERT OR IGNORE INTO held_skills (conversation_id, skill_name, held_at)
       VALUES (?, ?, ?)`,
      [conversationId, skillName, new Date().toISOString()],
    );
  }

  /**
   * Release a held skill. Returns true if a hold was actually removed.
   */
  releaseSkill(conversationId: string, skillName: string): boolean {
    this.db.exec(
      `DELETE FROM held_skills WHERE conversation_id = ? AND skill_name = ?`,
      [conversationId, skillName],
    );
    return this.db.changes > 0;
  }

  /**
   * List held skill names for a conversation, oldest hold first.
   */
  getHeldSkills(conversationId: string): string[] {
    const stmt = this.db.prepare(
      `SELECT skill_name FROM held_skills WHERE conversation_id = ?
       ORDER BY held_at ASC`,
    );
    const rows = stmt.all(conversationId) as Array<{ skill_name: string }>;
    stmt.finalize();
    return rows.map((r) => r.skill_name);
  }

  // ===========================================================================
  // Raw Database Access
  // ===========================================================================

  /**
   * Get the raw database connection for advanced operations.
   * Use with caution - bypasses the client's abstraction layer.
   *
   * @returns The raw SQLite database instance
   */
  getRawDb(): Database {
    return this.db;
  }
}
