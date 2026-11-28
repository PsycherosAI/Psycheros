/**
 * Vault tags + hybrid search tests.
 *
 * Backs the DB-side tag column (round-trip through the entity tool and
 * the manager), the tag-filter path of searchDocuments, and the tags
 * schema migration for pre-existing installs. The semantic half of
 * hybrid search rides the embedder (covered by the RAG suites); these
 * tests pin the literal/filter behavior that must hold regardless.
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { initializeSchema } from "../src/db/schema.ts";
import { DBClient } from "../src/db/client.ts";
import { VaultManager } from "../src/vault/manager.ts";
import { vaultTool } from "../src/tools/vault-tools.ts";
import type { ToolContext } from "../src/tools/types.ts";

function makeFixture(): {
  manager: VaultManager;
  ctx: ToolContext;
  cleanup: () => void;
} {
  const dbPath = Deno.makeTempFileSync({
    prefix: "psycheros-vault-tags-test-",
    suffix: ".db",
  });
  const raw = new Database(dbPath);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(dbPath);
  const dataRoot = Deno.makeTempDirSync({
    prefix: "psycheros-vault-tags-data-",
  });
  const manager = new VaultManager(client, dataRoot, dataRoot);
  const ctx = {
    toolCallId: "test-call",
    conversationId: "conv-1",
    config: { vaultManager: manager },
  } as unknown as ToolContext;
  const cleanup = () => {
    client.close();
    try {
      Deno.removeSync(dbPath);
    } catch { /* gone */ }
    try {
      Deno.removeSync(dataRoot, { recursive: true });
    } catch { /* gone */ }
  };
  return { manager, ctx, cleanup };
}

function run(ctx: ToolContext, args: Record<string, unknown>) {
  return vaultTool.execute!(args, ctx);
}

Deno.test("vault tool write stores tags; list shows them", async () => {
  const { manager, ctx, cleanup } = makeFixture();
  await run(ctx, {
    operation: "write",
    title: "Trip to the coast",
    content: "We drove out on Friday and stayed until Sunday.",
    tags: ["journal", "travel"],
  });
  const doc = manager.listDocuments().find((d) =>
    d.title === "Trip to the coast"
  )!;
  assertEquals(doc.tags, ["journal", "travel"]);

  const list = await run(ctx, { operation: "list" });
  assertStringIncludesSafe(list.content, "tags: journal, travel");
  cleanup();
});

Deno.test("vault tool rewrite replaces tags; append merges them", async () => {
  const { manager, ctx, cleanup } = makeFixture();
  await run(ctx, {
    operation: "write",
    title: "Recipes",
    content: "Pancakes.",
    tags: ["food"],
  });
  await run(ctx, {
    operation: "append",
    title: "Recipes",
    content: "Waffles.",
    tags: ["breakfast"],
  });
  let doc = manager.listDocuments().find((d) => d.title === "Recipes")!;
  assertEquals(doc.tags, ["food", "breakfast"]);

  await run(ctx, {
    operation: "rewrite",
    title: "Recipes",
    content: "Just pancakes.",
    tags: ["food"],
  });
  doc = manager.listDocuments().find((d) => d.title === "Recipes")!;
  assertEquals(doc.tags, ["food"]);
  cleanup();
});

Deno.test("manager updateDocument sets and clears tags", async () => {
  const { manager, cleanup } = makeFixture();
  const doc = await manager.createFromContent("Notes", "body", {
    scope: "global",
    tags: ["a", "b"],
  });
  assertEquals(doc.tags, ["a", "b"]);

  await manager.updateDocument(doc.id, { tags: ["c"] });
  assertEquals(manager.getDocument(doc.id)!.tags, ["c"]);

  await manager.updateDocument(doc.id, { tags: [] });
  assertEquals(manager.getDocument(doc.id)!.tags, []);
  cleanup();
});

Deno.test("searchDocuments: tag filter with no query narrows the vault", async () => {
  const { manager, cleanup } = makeFixture();
  await manager.createFromContent("Tagged doc", "body", {
    scope: "global",
    tags: ["journal"],
  });
  await manager.createFromContent("Untagged doc", "body", { scope: "global" });

  const taggedOnly = await manager.searchDocuments("", { tag: "journal" });
  assertEquals(taggedOnly.map((d) => d.title), ["Tagged doc"]);

  const all = await manager.searchDocuments("");
  assertEquals(all.length, 2);
  cleanup();
});

Deno.test("searchDocuments: literal title match ranks first", async () => {
  const { manager, cleanup } = makeFixture();
  await manager.createFromContent("Trip to the coast", "body", {
    scope: "global",
  });
  await manager.createFromContent("Grocery list", "body", { scope: "global" });

  const results = await manager.searchDocuments("coast");
  assertEquals(results.length > 0, true);
  assertEquals(results[0].title, "Trip to the coast");
  cleanup();
});

Deno.test("vault_documents gains tags column on migration", () => {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-vault-tags-mig-",
    suffix: ".db",
  });
  const raw = new Database(path);
  // A pre-tags vault table.
  raw.exec(`
    CREATE TABLE vault_documents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      filename TEXT NOT NULL,
      file_type TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'global',
      conversation_id TEXT,
      file_path TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'upload',
      enabled INTEGER DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  initializeSchema(raw);
  const has = raw
    .prepare(
      "SELECT 1 FROM pragma_table_info('vault_documents') WHERE name = 'tags'",
    )
    .get();
  assertEquals(has !== undefined, true);
  raw.close();
  try {
    Deno.removeSync(path);
  } catch { /* gone */ }
});

/** assertStringIncludes without importing the extra symbol at every site. */
function assertStringIncludesSafe(haystack: unknown, needle: string) {
  if (typeof haystack !== "string" || !haystack.includes(needle)) {
    throw new Error(`Expected to include "${needle}": ${String(haystack)}`);
  }
}
