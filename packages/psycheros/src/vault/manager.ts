/**
 * Vault Manager
 *
 * High-level API for managing vault documents.
 * Handles CRUD operations, file storage, text extraction,
 * chunking, embedding, and vector search.
 */

import { isAbsolute, join } from "@std/path";
import type { Database } from "@db/sqlite";
import type { DBClient } from "../db/mod.ts";
import { archiveIfAvailable } from "../backup/mod.ts";
import type {
  VaultCreateOptions,
  VaultDocument,
  VaultFileType,
  VaultListOptions,
  VaultSearchOptions,
  VaultSearchResult,
  VaultSource,
} from "./types.ts";
import { VAULT_DEFAULT_MAX_CHUNKS, VAULT_DEFAULT_MAX_TOKENS } from "./types.ts";
import { extractText, resolveFileType } from "./processor.ts";
import { getChunker } from "../rag/chunker.ts";
import { getEmbedder } from "../rag/embedder.ts";
import { getVecVersion, serializeVector } from "../db/vector.ts";

/**
 * Row type for vault_documents table.
 */
interface VaultDocumentRow {
  id: string;
  title: string;
  filename: string;
  file_type: string;
  scope: string;
  conversation_id: string | null;
  file_path: string;
  file_size: number;
  content_hash: string;
  chunk_count: number;
  source: string;
  enabled: number;
  tags: string | null;
  created_at: string;
  updated_at: string;
}

/** Serialize/parse document tags (JSON array text column). */
function serializeTags(tags: string[] | undefined): string | null {
  if (!tags || tags.length === 0) return null;
  return JSON.stringify(tags);
}

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Row type for vector search join result.
 */
interface VaultVectorSearchRow {
  id: string;
  document_id: string;
  content: string;
  token_count: number;
  metadata: string | null;
  created_at: string;
  title: string;
  doc_created_at?: string;
  doc_updated_at?: string;
  distance: number;
}

/**
 * Generate a descriptive filename for a vault document.
 * Pattern: vault_{YYYY-MM-DD}_{slug}.{ext}
 * If a conflict exists, appends -N suffix.
 */
function generateVaultFilename(
  title: string,
  ext: string,
  vaultDir: string,
): string {
  const date = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

  // Slugify: lowercase, replace non-alphanumeric with dashes, collapse, trim, truncate
  let slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

  // Fallback if title produced no valid slug
  if (!slug) {
    slug = Math.random().toString(36).substring(2, 8);
  }

  const base = `vault_${date}_${slug}`;

  // Check for conflicts on disk
  try {
    const existing = [...Deno.readDirSync(vaultDir)]
      .map((e) => e.name);

    const filename = `${base}.${ext}`;
    if (!existing.includes(filename)) return filename;

    // Append numeric suffix until unique
    let n = 2;
    while (existing.includes(`${base}-${n}.${ext}`)) n++;
    return `${base}-${n}.${ext}`;
  } catch {
    // Directory may not exist yet or other IO error — just return base name
    return `${base}.${ext}`;
  }
}

/**
 * Hash content using SHA-256.
 */
async function hashContent(content: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(content);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ===========================================================================
// Obsidian mode: frontmatter bridge (docs/design/vault-obsidian.md)
// ===========================================================================

/** Parse a leading YAML frontmatter block. Unknown keys ride verbatim. */
export function parseFrontmatter(text: string): {
  title?: string;
  tags?: string[];
  /** Verbatim unknown-key lines, preserved through entity rewrites. */
  extraLines: string[];
  body: string;
} {
  if (!text.startsWith("---\n")) {
    return { extraLines: [], body: text };
  }
  const end = text.indexOf("\n---\n", 4);
  if (end === -1) return { extraLines: [], body: text };
  const block = text.slice(4, end);
  const body = text.slice(end + 5).replace(/^\n/, "");
  let title: string | undefined;
  let tags: string[] | undefined;
  const extraLines: string[] = [];
  for (const line of block.split("\n")) {
    const t = line.match(/^title:\s*(.*)$/);
    if (t) {
      title = t[1].replace(/^["']|["']$/g, "").trim() || undefined;
      continue;
    }
    const g = line.match(/^tags:\s*(.*)$/);
    if (g) {
      const raw = g[1].trim();
      if (raw.startsWith("[") && raw.endsWith("]")) {
        tags = raw.slice(1, -1).split(",").map((s) =>
          s.trim().replace(/^["']|["']$/g, "")
        )
          .filter(Boolean);
      } else if (raw) {
        tags = [raw.replace(/^["']|["']$/g, "")];
      }
      continue;
    }
    extraLines.push(line);
  }
  return { title, tags, extraLines, body };
}

/**
 * Emit a file with frontmatter. `extraLines` (user-added keys) ride through
 * between tags and the closing fence, order preserved.
 */
export function emitFrontmatter(
  title: string,
  tags: string[],
  body: string,
  extraLines: string[] = [],
): string {
  const lines = ["---", `title: ${title}`];
  if (tags.length > 0) lines.push(`tags: [${tags.join(", ")}]`);
  lines.push(...extraLines);
  lines.push("---", "");
  return lines.join("\n") + "\n" + body;
}

async function exists(p: string): Promise<boolean> {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Obsidian convention: the filename IS the title. */
function obsidianFilename(title: string, vaultDir: string): string {
  const base = title.replace(/[\\/:*?"<>|]/g, "-").trim().slice(0, 80) ||
    "untitled";
  try {
    const existing = new Set(
      [...Deno.readDirSync(vaultDir)].map((e) => e.name),
    );
    if (!existing.has(`${base}.md`)) return `${base}.md`;
    let n = 2;
    while (existing.has(`${base} ${n}.md`)) n++;
    return `${base} ${n}.md`;
  } catch {
    return `${base}.md`;
  }
}

/**
 * VaultManager provides CRUD operations and search for vault documents.
 */
export class VaultManager {
  private db: DBClient;
  private useVectorExt: boolean;
  /** Source root — for reading templates/vault/ seeds. */
  private projectRoot: string;
  /** Data root — for writing .psycheros/vault/documents/. */
  private dataRoot: string;
  /** Obsidian integration mode (docs/design/vault-obsidian.md). */
  private obsidianMode = false;
  private lastReconcileAt = 0;

  constructor(db: DBClient, projectRoot: string, dataRoot: string) {
    this.db = db;
    this.projectRoot = projectRoot;
    this.dataRoot = dataRoot;
    this.useVectorExt = getVecVersion(db.getRawDb()) !== null;
  }

  setObsidianMode(enabled: boolean): void {
    this.obsidianMode = enabled;
  }

  obsidianModeOn(): boolean {
    return this.obsidianMode;
  }

  /** The vault documents root (Obsidian opens this folder as its vault). */
  vaultDocumentsRoot(): string {
    return join(this.dataRoot, ".psycheros", "vault", "documents");
  }

  // ===========================================================================
  // Template Seeding
  // ===========================================================================

  /**
   * Seed vault documents from templates/vault/ into the global vault.
   * Each template .md file is read, registered with the vault manager
   * (creating a DB record, file on disk, and embeddings), and skipped
   * on subsequent startups if already indexed.
   * Called once during server startup.
   */
  async indexSeededTemplates(): Promise<void> {
    const templateDir = join(this.projectRoot, "templates", "vault");

    try {
      for await (const entry of Deno.readDir(templateDir)) {
        if (!entry.isFile) continue;
        if (!entry.name.endsWith(".md")) continue;

        // Derive a human-readable title from the filename
        const title = entry.name.replace(/\.[^.]+$/, "")
          .replace(/[-_]+/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase());

        // Check if a document with this title already exists in the vault
        const db = this.db.getRawDb();
        const stmt = db.prepare(
          "SELECT id FROM vault_documents WHERE title = ? AND scope = 'global'",
        );
        const existing = stmt.get<{ id: string }>(title);
        stmt.finalize();

        if (existing) continue;

        // Not yet indexed — read template and register it
        const content = await Deno.readTextFile(join(templateDir, entry.name));
        const doc = await this.createFromContent(title, content, {
          scope: "global",
        });
        console.log(`[Vault] Indexed seeded template: "${doc.title}"`);
      }
    } catch {
      // templates/vault/ directory doesn't exist — nothing to seed
    }
  }

  // ===========================================================================
  // Document CRUD
  // ===========================================================================

  /**
   * List vault documents with optional filtering.
   */
  listDocuments(opts: VaultListOptions = {}): VaultDocument[] {
    const db = this.db.getRawDb();
    const conditions: string[] = [];
    const values: (string | number)[] = [];

    if (opts.scope && opts.scope !== "all") {
      conditions.push("scope = ?");
      values.push(opts.scope);
    }

    if (opts.conversationId) {
      // Show global + matching per-chat
      conditions.push("(scope = 'global' OR conversation_id = ?)");
      values.push(opts.conversationId);
    }

    const where = conditions.length > 0
      ? `WHERE ${conditions.join(" AND ")}`
      : "";

    const stmt = db.prepare(
      `SELECT id, title, filename, file_type, scope, conversation_id, file_path,
              file_size, content_hash, chunk_count, source, enabled, tags, created_at, updated_at
       FROM vault_documents ${where}
       ORDER BY created_at DESC`,
    );

    const rows = stmt.all<VaultDocumentRow>(...values);
    stmt.finalize();

    return rows.map((row) => this.rowToDocument(row));
  }

  /**
   * Get a single vault document by ID.
   */
  getDocument(id: string): VaultDocument | null {
    const db = this.db.getRawDb();
    const stmt = db.prepare(
      `SELECT id, title, filename, file_type, scope, conversation_id, file_path,
              file_size, content_hash, chunk_count, source, enabled, tags, created_at, updated_at
       FROM vault_documents
       WHERE id = ?`,
    );

    const row = stmt.get<VaultDocumentRow>(id);
    stmt.finalize();

    return row ? this.rowToDocument(row) : null;
  }

  /**
   * Create a vault document from an uploaded file.
   */
  async createFromUpload(
    file: File,
    opts: VaultCreateOptions,
  ): Promise<VaultDocument> {
    const fileType = resolveFileType(file.name, file.type);
    if (!fileType) {
      throw new Error(`Unsupported file type: ${file.name}`);
    }

    const vaultDir = this.getVaultDir(opts);
    await Deno.mkdir(vaultDir, { recursive: true });

    const ext = file.name.split(".").pop()?.toLowerCase() || fileType;
    const title = (opts.title || file.name.replace(/\.[^.]+$/, "")).trim();
    const filename = generateVaultFilename(title, ext, vaultDir);
    const filePath = join(vaultDir, filename);

    // Write file to disk
    const arrayBuffer = await file.arrayBuffer();
    await Deno.writeFile(filePath, new Uint8Array(arrayBuffer));

    // Extract text and process
    const text = await extractText(filePath, fileType);
    return await this.processNewDocument({
      title,
      filename,
      fileType,
      filePath,
      fileSize: file.size,
      source: "upload" as const,
      scope: opts.scope,
      conversationId: opts.conversationId,
      tags: opts.tags,
      text,
    });
  }

  /**
   * Create a vault document from content (entity-created).
   */
  async createFromContent(
    title: string,
    content: string,
    opts: VaultCreateOptions,
  ): Promise<VaultDocument> {
    const vaultDir = this.getVaultDir(opts);
    await Deno.mkdir(vaultDir, { recursive: true });

    // Obsidian mode: filename is the title and the file carries its own
    // metadata; chunks embed the body only (frontmatter adds no semantics).
    const fileText = this.obsidianMode
      ? emitFrontmatter(title.trim(), opts.tags ?? [], content)
      : content;
    const filename = this.obsidianMode
      ? obsidianFilename(title, vaultDir)
      : generateVaultFilename(title.trim(), "md", vaultDir);
    const filePath = join(vaultDir, filename);

    await Deno.writeTextFile(filePath, fileText);

    return await this.processNewDocument({
      title,
      filename,
      fileType: "md",
      filePath,
      fileSize: new TextEncoder().encode(fileText).length,
      source: opts.source ?? ("entity" as const),
      scope: opts.scope,
      conversationId: opts.conversationId,
      tags: opts.tags,
      text: content,
    });
  }

  /**
   * Update a vault document's title, tags, or re-process if content changed.
   */
  async updateDocument(
    id: string,
    updates: { title?: string; content?: string; tags?: string[] },
  ): Promise<VaultDocument | null> {
    const doc = this.getDocument(id);
    if (!doc) return null;

    const db = this.db.getRawDb();
    const now = new Date().toISOString();

    // Resolve the effective title/tags up front — Obsidian-mode content
    // rewrites re-emit frontmatter carrying them.
    const nextTitle = updates.title ?? doc.title;
    const nextTags = updates.tags ?? doc.tags;

    if (updates.content !== undefined) {
      // Archive the pre-edit content via the unified backup service before
      // overwriting the file. Vault documents are user-authored content
      // (life stories, prose) — irreplaceable.
      try {
        const existingContent = await Deno.readTextFile(doc.filePath);
        await archiveIfAvailable(
          "vault_doc",
          id,
          existingContent,
          { reason: "vault document update" },
        );
      } catch {
        // File missing — nothing to archive. Continue with the write.
      }

      // Obsidian mode: preserve user-added frontmatter keys, refresh ours.
      let fileText = updates.content;
      if (this.obsidianMode) {
        let extraLines: string[] = [];
        try {
          extraLines = parseFrontmatter(
            await Deno.readTextFile(doc.filePath),
          ).extraLines;
        } catch { /* file gone — extra keys die with it */ }
        fileText = emitFrontmatter(
          nextTitle,
          nextTags,
          updates.content,
          extraLines,
        );
      }

      // Re-write the file
      await Deno.writeTextFile(doc.filePath, fileText);

      // Check if content actually changed
      const newHash = await hashContent(updates.content);
      if (newHash !== doc.contentHash) {
        // Remove old chunks and re-process
        this.removeChunks(id);
        const chunkCount = await this.indexContent(id, updates.content);

        // file_size must track the rewritten file — leaving the old value
        // makes metadata drift from disk by exactly the length delta (seen
        // live: a 10611 -> 10594 byte rewrite kept size 10611).
        const newSize = new TextEncoder().encode(fileText).length;
        db.exec(
          `UPDATE vault_documents
           SET content_hash = ?, chunk_count = ?, file_size = ?, updated_at = ?
           WHERE id = ?`,
          [newHash, chunkCount, newSize, now, id],
        );
      }
    }

    if (updates.title !== undefined) {
      // Obsidian mode: the filename IS the title — rename the file. A
      // failed rename must not desync row and disk, so rename first and
      // fall back to the old filename on failure.
      if (this.obsidianMode && doc.filePath.endsWith(".md")) {
        const dir = doc.filePath.slice(0, doc.filePath.lastIndexOf("/"));
        const newName = obsidianFilename(updates.title, dir);
        try {
          await Deno.rename(doc.filePath, join(dir, newName));
          // The file's frontmatter must agree with the new title.
          try {
            const old = parseFrontmatter(
              await Deno.readTextFile(join(dir, newName)),
            );
            await Deno.writeTextFile(
              join(dir, newName),
              emitFrontmatter(
                updates.title,
                nextTags,
                old.body,
                old.extraLines,
              ),
            );
          } catch { /* rewrite best-effort; rename already succeeded */ }
          db.exec(
            `UPDATE vault_documents SET title = ?, filename = ?, file_path = ?, updated_at = ? WHERE id = ?`,
            [updates.title, newName, join(dir, newName), now, id],
          );
        } catch {
          db.exec(
            `UPDATE vault_documents SET title = ?, updated_at = ? WHERE id = ?`,
            [updates.title, now, id],
          );
        }
      } else {
        db.exec(
          `UPDATE vault_documents SET title = ?, updated_at = ? WHERE id = ?`,
          [updates.title, now, id],
        );
      }
    }

    if (updates.tags !== undefined) {
      db.exec(
        `UPDATE vault_documents SET tags = ?, updated_at = ? WHERE id = ?`,
        [serializeTags(updates.tags), now, id],
      );
    }

    return this.getDocument(id);
  }

  /**
   * Delete a vault document and all associated data.
   */
  deleteDocument(id: string): boolean {
    const doc = this.getDocument(id);
    if (!doc) return false;

    const db = this.db.getRawDb();

    // Remove chunks (including vector table entries)
    this.removeChunks(id);

    // Remove document record
    const result = db.exec("DELETE FROM vault_documents WHERE id = ?", [id]);

    // Remove file from disk
    try {
      Deno.remove(doc.filePath);
    } catch {
      // File may already be gone
    }

    return result > 0;
  }

  /**
   * Search the vault for relevant content.
   * Always includes global documents, includes per-chat only when conversationId matches.
   */
  async search(
    query: string,
    opts: VaultSearchOptions = {},
  ): Promise<VaultSearchResult[]> {
    const maxChunks = opts.maxChunks ?? VAULT_DEFAULT_MAX_CHUNKS;
    const minScore = opts.minScore ?? 0.3;
    const maxTokens = VAULT_DEFAULT_MAX_TOKENS;

    const embedder = getEmbedder();
    await embedder.initialize();
    const queryEmbedding = await embedder.embed(query);

    const db = this.db.getRawDb();

    // Build scope filter
    const scopeConditions = ["(vd.scope = 'global' OR vd.enabled = 1)"];
    const values: (string | number)[] = [];

    if (opts.conversationId) {
      scopeConditions.push("(vd.scope = 'global' OR vd.conversation_id = ?)");
      values.push(opts.conversationId);
    } else {
      scopeConditions.push("vd.scope = 'global'");
    }

    const scopeWhere = scopeConditions.join(" AND ");

    let results: VaultSearchResult[];

    if (this.useVectorExt) {
      results = this.searchWithVectorExt(
        db,
        queryEmbedding,
        scopeWhere,
        values,
        maxChunks,
        minScore,
        maxTokens,
      );
    } else {
      results = this.searchInMemory(
        db,
        queryEmbedding,
        scopeWhere,
        values,
        maxChunks,
        minScore,
        maxTokens,
      );
    }

    console.log(
      `[Vault] Search found ${results.length} chunks${
        this.useVectorExt ? " [sqlite-vec]" : " [in-memory]"
      }`,
    );

    return results;
  }

  /**
   * Hybrid document search for the Vault UI: literal title/filename
   * matches first (most queries are exact), then semantic content matches
   * from the embedding index, deduped by document. An optional tag filter
   * narrows both; a tag with no query filters the whole vault. The
   * entity-facing chunk-level search (`search`) is untouched by this.
   */
  async searchDocuments(
    query: string,
    opts: { tag?: string; maxResults?: number } = {},
  ): Promise<VaultDocument[]> {
    const maxResults = opts.maxResults ?? 30;
    const all = this.listDocuments({ scope: "all" });

    const needle = query.trim().toLowerCase();
    let matches: VaultDocument[] = all;
    if (needle) {
      const titleMatches = all.filter((d) =>
        d.title.toLowerCase().includes(needle) ||
        d.filename.toLowerCase().includes(needle)
      );
      let semantic: VaultDocument[] = [];
      try {
        const chunkHits = await this.search(needle, {
          maxChunks: maxResults * 2,
        });
        const hitIds = new Set(chunkHits.map((r) => r.chunk.documentId));
        semantic = all.filter((d) =>
          hitIds.has(d.id) && !titleMatches.some((t) => t.id === d.id)
        );
      } catch {
        // Embedder unavailable — literal matches still serve.
      }
      matches = [...titleMatches, ...semantic];
    }

    if (opts.tag) {
      matches = matches.filter((d) => d.tags.includes(opts.tag!));
    }
    return matches.slice(0, maxResults);
  }

  // ===========================================================================
  // Private Methods
  // ===========================================================================

  /**
   * Get the vault storage directory for a given scope.
   */
  private getVaultDir(opts: VaultCreateOptions): string {
    // Store vault files inside .psycheros/ so they persist across Docker
    // container recreations (the .psycheros/ directory is a volume mount).
    const baseDir = join(this.dataRoot, ".psycheros", "vault", "documents");
    if (opts.scope === "chat" && opts.conversationId) {
      return join(baseDir, `chat-${opts.conversationId}`);
    }
    // Global scope lives at the root — the old global/ subdir was the dead
    // conversation-scoping feature's shape (owner ruling 2026-11-22).
    return baseDir;
  }

  /**
   * Re-index every document whose chunk rows went missing (a crash mid-
   * migration, a restored backup, an import). Search never silently misses
   * a document because of it. Returns how many were re-indexed.
   */
  async healMissingChunks(): Promise<number> {
    let healed = 0;
    try {
      const db = this.db.getRawDb();
      const rows = db.prepare(
        "SELECT id, file_path FROM vault_documents",
      ).all<{ id: string; file_path: string }>();
      for (const row of rows) {
        const live = db.prepare(
          "SELECT COUNT(*) AS n FROM vault_chunks WHERE document_id = ?",
        ).get<{ n: number }>(row.id);
        if ((live?.n ?? 0) > 0) continue;
        try {
          const text = await Deno.readTextFile(
            isAbsolute(row.file_path)
              ? row.file_path
              : join(this.dataRoot, row.file_path),
          );
          const body = parseFrontmatter(text).body;
          this.removeChunks(row.id);
          const chunkCount = await this.indexContent(row.id, body);
          db.exec(
            "UPDATE vault_documents SET chunk_count = ?, content_hash = ? WHERE id = ?",
            [chunkCount, await hashContent(body), row.id],
          );
          console.log(
            `[Vault] Re-indexed doc with missing chunks: ${row.id.slice(0, 8)}`,
          );
          healed++;
        } catch {
          // File unreadable — reconcile handles vanished files.
        }
      }
    } catch (error) {
      console.warn("[Vault] Chunk self-heal failed:", error);
    }
    return healed;
  }

  /**
   * One-time storage migration: move documents/global/* up to the
   * documents root (all installs, not just Obsidian mode) and drop the
   * empty subdir. Rows follow their files. Idempotent; never fatal.
   */
  async migrateFlattenGlobal(): Promise<void> {
    try {
      const db = this.db.getRawDb();
      const globalDir = join(this.vaultDocumentsRoot(), "global");
      for (const entry of Deno.readDirSync(globalDir)) {
        if (!entry.isFile) continue;
        const from = join(globalDir, entry.name);
        let to = join(this.vaultDocumentsRoot(), entry.name);
        if (await exists(to)) {
          const ext = entry.name.lastIndexOf(".");
          const stem = ext > 0 ? entry.name.slice(0, ext) : entry.name;
          const suffix = ext > 0 ? entry.name.slice(ext) : "";
          let n = 2;
          while (
            await exists(
              join(this.vaultDocumentsRoot(), `${stem} ${n}${suffix}`),
            )
          ) n++;
          to = join(this.vaultDocumentsRoot(), `${stem} ${n}${suffix}`);
        }
        await Deno.rename(from, to);
        for (
          const p of [
            from,
            join(".psycheros", "vault", "documents", "global", entry.name),
          ]
        ) {
          db.exec(
            "UPDATE vault_documents SET file_path = ?, filename = ? WHERE file_path = ?",
            [to, to.slice(to.lastIndexOf("/") + 1), p],
          );
        }
      }
      await Deno.remove(globalDir).catch(() => {});
      console.log("[Vault] Flattened legacy global/ into the documents root");
    } catch {
      // No global dir (already migrated / fresh install) — fall through to
      // the self-heal pass anyway.
    }
    await this.healMissingChunks();
  }

  /**
   * Process a new document: hash, chunk, embed, insert.
   */
  private async processNewDocument(params: {
    title: string;
    filename: string;
    fileType: VaultFileType;
    filePath: string;
    fileSize: number;
    source: VaultSource;
    scope: "global" | "chat";
    conversationId?: string;
    tags?: string[];
    text: string;
  }): Promise<VaultDocument> {
    const {
      title,
      filename,
      fileType,
      filePath,
      fileSize,
      source,
      scope,
      conversationId,
      tags,
      text,
    } = params;

    const contentHash = await hashContent(text);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    // Create document record first (chunk_count will be updated after indexing)
    const db = this.db.getRawDb();
    db.exec(
      `INSERT INTO vault_documents
       (id, title, filename, file_type, scope, conversation_id, file_path,
        file_size, content_hash, chunk_count, source, enabled, tags, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        title,
        filename,
        fileType,
        scope,
        conversationId ?? null,
        filePath,
        fileSize,
        contentHash,
        0, // chunk_count placeholder
        source,
        1, // enabled
        serializeTags(tags),
        now,
        now,
      ],
    );

    // Index the content into chunks
    const chunkCount = await this.indexContent(id, text);

    // Update chunk count
    db.exec(
      `UPDATE vault_documents SET chunk_count = ? WHERE id = ?`,
      [chunkCount, id],
    );

    console.log(
      `[Vault] Created document "${title}" (${chunkCount} chunks, ${source}, ${scope})`,
    );

    return this.getDocument(id)!;
  }

  /**
   * Chunk, embed, and store content for a document.
   */
  private async indexContent(
    documentId: string,
    text: string,
  ): Promise<number> {
    const embedder = getEmbedder();
    await embedder.initialize();
    const chunker = getChunker();

    let chunks = chunker.chunk(text, `vault-${documentId}`);

    // The memory chunker has a 100-char minimum and may return zero chunks
    // for very short content. Fall back to treating the whole text as one chunk.
    if (chunks.length === 0 && text.trim().length > 0) {
      chunks = [{
        id: crypto.randomUUID(),
        content: text.trim(),
        tokenCount: text.trim().length,
        sourceFile: `vault-${documentId}`,
        createdAt: new Date(),
      }];
    }

    const db = this.db.getRawDb();
    let count = 0;

    for (const chunk of chunks) {
      const embedding = await embedder.embed(chunk.content);
      const embeddingData = serializeVector(embedding);

      db.exec(
        `INSERT INTO vault_chunks (id, document_id, content, token_count, metadata, embedding, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          chunk.id,
          documentId,
          chunk.content,
          chunk.tokenCount,
          chunk.metadata ? JSON.stringify(chunk.metadata) : null,
          embeddingData,
          chunk.createdAt.toISOString(),
        ],
      );

      // Insert into vector table if available
      if (this.useVectorExt) {
        const rowidStmt = db.prepare(
          "SELECT rowid FROM vault_chunks WHERE id = ?",
        );
        const row = rowidStmt.get<{ rowid: number }>(chunk.id);
        rowidStmt.finalize();

        if (row) {
          db.exec(
            "INSERT INTO vec_vault_chunks(rowid, embedding) VALUES (?, ?)",
            [row.rowid, embeddingData],
          );
        }
      }

      count++;
    }

    return count;
  }

  /**
   * Remove all chunks for a document (from both tables).
   */
  private removeChunks(documentId: string): void {
    const db = this.db.getRawDb();

    if (this.useVectorExt) {
      const stmt = db.prepare(
        "SELECT rowid FROM vault_chunks WHERE document_id = ?",
      );
      const rows = stmt.all<{ rowid: number }>(documentId);
      stmt.finalize();

      for (const row of rows) {
        db.exec("DELETE FROM vec_vault_chunks WHERE rowid = ?", [row.rowid]);
      }
    }

    db.exec("DELETE FROM vault_chunks WHERE document_id = ?", [documentId]);
  }

  /**
   * Search using sqlite-vec extension.
   */
  private searchWithVectorExt(
    db: Database,
    queryEmbedding: number[],
    scopeWhere: string,
    values: (string | number)[],
    maxChunks: number,
    minScore: number,
    maxTokens: number,
  ): VaultSearchResult[] {
    const serialized = serializeVector(queryEmbedding);
    const limit = maxChunks * 2;

    const stmt = db.prepare(
      `SELECT vc.id, vc.document_id, vc.content, vc.token_count, vc.metadata, vc.created_at,
              vd.title, v.distance
       FROM (
         SELECT rowid, distance
         FROM vec_vault_chunks
         WHERE embedding MATCH ?
         ORDER BY distance
         LIMIT ?
       ) v
       JOIN vault_chunks vc ON vc.rowid = v.rowid
       JOIN vault_documents vd ON vd.id = vc.document_id
       WHERE vd.enabled = 1 AND ${scopeWhere}
       ORDER BY v.distance`,
    );

    const rows = stmt.all<VaultVectorSearchRow>(
      serialized,
      limit,
      ...values,
    ) as VaultVectorSearchRow[];
    stmt.finalize();

    return this.rankAndBudgetResults(rows, minScore, maxChunks, maxTokens);
  }

  /**
   * Search using in-memory cosine similarity (fallback).
   */
  private searchInMemory(
    db: Database,
    queryEmbedding: number[],
    scopeWhere: string,
    values: (string | number)[],
    maxChunks: number,
    minScore: number,
    maxTokens: number,
  ): VaultSearchResult[] {
    const stmt = db.prepare(
      `SELECT vc.id, vc.document_id, vc.content, vc.token_count, vc.metadata, vc.created_at, vd.title, vd.created_at AS doc_created_at, vd.updated_at AS doc_updated_at
       FROM vault_chunks vc
       JOIN vault_documents vd ON vd.id = vc.document_id
       WHERE vd.enabled = 1 AND ${scopeWhere}`,
    );

    type NoDistRow = Omit<VaultVectorSearchRow, "distance">;
    const rows = stmt.all(...values) as NoDistRow[];
    stmt.finalize();

    // Calculate cosine similarity for each
    const scored: VaultVectorSearchRow[] = [];
    for (const row of rows) {
      const embeddingStmt = db.prepare(
        "SELECT embedding FROM vault_chunks WHERE id = ?",
      );
      const embeddingRow = embeddingStmt.get<{ embedding: Uint8Array | null }>(
        row.id,
      ) as { embedding: Uint8Array | null } | undefined;
      embeddingStmt.finalize();

      if (embeddingRow?.embedding) {
        const vec = this.deserializeVector(embeddingRow.embedding);
        const similarity = this.cosineSimilarity(queryEmbedding, vec);
        scored.push({ ...row, distance: 1 - similarity });
      }
    }

    return this.rankAndBudgetResults(scored, minScore, maxChunks, maxTokens);
  }

  /**
   * Rank results by score and apply token budget.
   */
  private rankAndBudgetResults(
    rows: VaultVectorSearchRow[],
    minScore: number,
    maxChunks: number,
    maxTokens: number,
  ): VaultSearchResult[] {
    const results: VaultSearchResult[] = [];
    let totalTokens = 0;

    for (const row of rows) {
      const similarity = 1 - row.distance;
      if (similarity < minScore) continue;
      if (results.length >= maxChunks) break;
      if (totalTokens + row.token_count > maxTokens) continue;

      totalTokens += row.token_count;
      results.push({
        chunk: {
          id: row.id,
          documentId: row.document_id,
          content: row.content,
          tokenCount: row.token_count,
          metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
          createdAt: row.created_at,
        },
        documentTitle: row.title,
        documentCreatedAt: row.doc_created_at,
        documentUpdatedAt: row.doc_updated_at,
        score: similarity,
      });
    }

    return results;
  }

  /**
   * Deserialize a vector from Uint8Array.
   */
  private deserializeVector(data: Uint8Array): number[] {
    return Array.from(new Float32Array(data.buffer));
  }

  /**
   * Calculate cosine similarity between two vectors.
   */
  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    const denominator = Math.sqrt(normA) * Math.sqrt(normB);
    return denominator === 0 ? 0 : dotProduct / denominator;
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  // ===========================================================================
  // Obsidian reconciliation (docs/design/vault-obsidian.md)
  // ===========================================================================

  /**
   * Adopt external vault-folder changes into the DB catalog + RAG chunks.
   * Runs at consumption points (turn-context retrieval, vault tool calls),
   * throttled to one pass per 30s. Returns null when mode-off or throttled.
   * Never throws — reconciliation failure degrades to the stale catalog.
   */
  async reconcile(opts?: { force?: boolean }): Promise<
    {
      adopted: number;
      reindexed: number;
      renamed: number;
      pruned: number;
    } | null
  > {
    if (!this.obsidianMode) return null;
    const now = Date.now();
    if (!opts?.force && now - this.lastReconcileAt < 30_000) return null;
    this.lastReconcileAt = now;
    const counts = { adopted: 0, reindexed: 0, renamed: 0, pruned: 0 };
    try {
      const db = this.db.getRawDb();
      const root = this.vaultDocumentsRoot();

      // Catalog by absolute path.
      const stmt = db.prepare(
        "SELECT id, file_path, file_size, content_hash FROM vault_documents",
      );
      const rows = stmt.all<{
        id: string;
        file_path: string;
        file_size: number;
        content_hash: string;
      }>();
      stmt.finalize();
      const byPath = new Map(
        rows.map((r) => [
          isAbsolute(r.file_path)
            ? r.file_path
            : join(this.dataRoot, r.file_path),
          r,
        ]),
      );

      // Walk the folder recursively (.obsidian/ is Obsidian's own config,
      // never note content).
      const diskFiles: string[] = [];
      const walk = (dir: string) => {
        for (const entry of Deno.readDirSync(dir)) {
          if (entry.name === ".obsidian") continue;
          const full = join(dir, entry.name);
          if (entry.isDirectory) walk(full);
          else if (entry.isFile && entry.name.endsWith(".md")) {
            diskFiles.push(full);
          }
        }
      };
      walk(root);

      for (const filePath of diskFiles) {
        const row = byPath.get(filePath);
        const stat = Deno.statSync(filePath);
        if (!row) {
          await this.adoptFile(filePath, stat.size);
          counts.adopted++;
          continue;
        }
        if (stat.size === row.file_size) continue;
        // Drifted: re-read, re-hash; re-chunk only when content changed.
        const text = await Deno.readTextFile(filePath);
        const hash = await hashContent(text);
        if (hash === row.content_hash) {
          db.exec("UPDATE vault_documents SET file_size = ? WHERE id = ?", [
            stat.size,
            row.id,
          ]);
          continue;
        }
        const fm = parseFrontmatter(text);
        this.removeChunks(row.id);
        const chunkCount = await this.indexContent(row.id, fm.body);
        db.exec(
          `UPDATE vault_documents SET content_hash = ?, chunk_count = ?, file_size = ?,
           title = COALESCE(?, title), tags = COALESCE(?, tags), updated_at = ?
           WHERE id = ?`,
          [
            hash,
            chunkCount,
            stat.size,
            fm.title ?? null,
            fm.tags ? JSON.stringify(fm.tags) : null,
            new Date().toISOString(),
            row.id,
          ],
        );
        counts.reindexed++;
      }

      // Rows whose file vanished: same content elsewhere = rename, else prune.
      const diskSet = new Set(diskFiles);
      for (const [filePath, row] of byPath) {
        if (diskSet.has(filePath) || !filePath.startsWith(root)) continue;
        try {
          await Deno.stat(filePath);
          continue; // path outside root but exists (legacy absolute) — keep
        } catch { /* gone */ }
        // Same-content file exists elsewhere on disk = the note was renamed
        // in Obsidian and the adoption pass already registered the new path
        // — this row is the stale twin, drop it without touching chunks
        // (the twin owns them now). No twin = deleted: prune fully.
        const twin = await this.hasContentTwin(row.content_hash, row.id);
        if (twin) {
          counts.renamed++;
        } else {
          counts.pruned++;
        }
        // Either way the stale row goes; the twin's own chunks came with
        // its adoption, so this row's must not linger.
        this.removeChunks(row.id);
        db.exec("DELETE FROM vault_documents WHERE id = ?", [row.id]);
      }
      return counts;
    } catch (error) {
      console.warn(
        "[Vault] reconcile failed (continuing with stale catalog):",
        error instanceof Error ? error.message : String(error),
      );
      return counts;
    }
  }

  /**
   * Toggle-on normalization (Obsidian mode): legacy vault_… filenames
   * become Title.md and every file gains frontmatter from its row. The
   * body never changes — content_hash stays valid, nothing re-embeds.
   * Idempotent: already-conforming files are skipped.
   */
  async normalizeForObsidian(): Promise<
    { renamed: number; frontmatter: number }
  > {
    const counts = { renamed: 0, frontmatter: 0 };
    if (!this.obsidianMode) return counts;
    try {
      const db = this.db.getRawDb();
      for (const doc of this.listDocuments({ scope: "all" })) {
        if (!doc.filePath.endsWith(".md")) continue;
        if (!doc.filePath.startsWith(this.vaultDocumentsRoot())) continue;
        try {
          const raw = await Deno.readTextFile(doc.filePath);
          const fm = parseFrontmatter(raw);
          const dir = doc.filePath.slice(0, doc.filePath.lastIndexOf("/"));
          let path = doc.filePath;
          let filename = doc.filename;
          if (doc.filename !== `${doc.title}.md`) {
            filename = obsidianFilename(doc.title, dir);
            path = join(dir, filename);
            if (path !== doc.filePath) {
              await Deno.rename(doc.filePath, path);
              counts.renamed++;
            }
          }
          if (fm.title === undefined) {
            const body = raw; // no frontmatter yet — whole file is body
            await Deno.writeTextFile(
              path,
              emitFrontmatter(doc.title, doc.tags, body),
            );
            counts.frontmatter++;
          }
          const size = (await Deno.stat(path)).size;
          db.exec(
            "UPDATE vault_documents SET file_path = ?, filename = ?, file_size = ? WHERE id = ?",
            [path, filename, size, doc.id],
          );
        } catch {
          // File unreadable — skip; reconcile will prune if it's gone.
        }
      }
      console.log(
        `[Vault] Obsidian normalization: ${counts.renamed} renamed, ${counts.frontmatter} gained frontmatter`,
      );
      return counts;
    } catch (error) {
      console.warn("[Vault] Obsidian normalization failed:", error);
      return counts;
    }
  }

  private async hasContentTwin(
    hash: string,
    excludeId: string,
  ): Promise<boolean> {
    const db = this.db.getRawDb();
    const stmt = db.prepare(
      "SELECT file_path FROM vault_documents WHERE content_hash = ? AND id != ?",
    );
    const twins = stmt.all<{ file_path: string }>(hash, excludeId);
    stmt.finalize();
    for (const t of twins) {
      const p = isAbsolute(t.file_path)
        ? t.file_path
        : join(this.dataRoot, t.file_path);
      try {
        await Deno.stat(p);
        return true;
      } catch { /* twin itself gone — keep looking */ }
    }
    return false;
  }

  /** Adopt an externally-created note at its existing path (subfolders kept). */
  private async adoptFile(filePath: string, size: number): Promise<void> {
    const text = await Deno.readTextFile(filePath);
    const fm = parseFrontmatter(text);
    const fallbackTitle = filePath.slice(
      filePath.lastIndexOf("/") + 1,
      -3,
    ).replace(/[-_]+/g, " ").trim() || "Untitled";
    await this.processNewDocument({
      title: fm.title ?? fallbackTitle,
      filename: filePath.slice(filePath.lastIndexOf("/") + 1),
      fileType: "md",
      filePath,
      fileSize: size,
      source: "obsidian",
      scope: "global",
      tags: fm.tags,
      text: fm.body,
    });
  }

  private rowToDocument(row: VaultDocumentRow): VaultDocument {
    // file_path is stored either absolute (legacy: seed/upload code paths)
    // or relative-to-dataRoot (import code path). Resolve to absolute so
    // every consumer of VaultDocument.filePath gets a path it can pass
    // straight to Deno.readFile.
    const filePath = isAbsolute(row.file_path)
      ? row.file_path
      : join(this.dataRoot, row.file_path);
    return {
      id: row.id,
      title: row.title,
      filename: row.filename,
      fileType: row.file_type as VaultFileType,
      scope: row.scope as VaultDocument["scope"],
      conversationId: row.conversation_id ?? undefined,
      filePath,
      fileSize: row.file_size,
      contentHash: row.content_hash,
      chunkCount: row.chunk_count,
      source: row.source as VaultDocument["source"],
      enabled: row.enabled === 1,
      tags: parseTags(row.tags),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
