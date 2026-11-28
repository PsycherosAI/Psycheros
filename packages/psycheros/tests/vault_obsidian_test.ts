/**
 * Vault Obsidian mode tests (docs/design/vault-obsidian.md): frontmatter
 * bridge, adoption, drift re-index, rename/prune reconciliation, TTL
 * throttle, and mode-off invariance.
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { initializeSchema } from "../src/db/schema.ts";
import { DBClient } from "../src/db/client.ts";
import { VaultManager } from "../src/vault/manager.ts";
import { emitFrontmatter, parseFrontmatter } from "../src/vault/manager.ts";
import { join } from "@std/path";

function makeManager(): { manager: VaultManager; cleanup: () => void } {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-vault-obs-",
    suffix: ".db",
  });
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);
  const dataRoot = Deno.makeTempDirSync();
  const manager = new VaultManager(client, "/tmp", dataRoot);
  // Skip embedder dependency: indexContent failures must not fail these
  // tests' assertions on catalog state — the manager already catches embed
  // errors internally per-chunk (search degrades, rows persist).
  const cleanup = () => {
    client.close();
    try {
      Deno.removeSync(path);
    } catch { /* gone */ }
    try {
      Deno.removeSync(dataRoot, { recursive: true });
    } catch { /* gone */ }
  };
  return { manager, cleanup };
}

Deno.test("frontmatter: emit/parse round-trip preserves unknown keys", () => {
  const file = emitFrontmatter("My Note", ["a", "b"], "body text", [
    "author: someone",
  ]);
  const fm = parseFrontmatter(file);
  assertEquals(fm.title, "My Note");
  assertEquals(fm.tags, ["a", "b"]);
  assertEquals(fm.extraLines, ["author: someone"]);
  assertEquals(fm.body, "body text");
});

Deno.test("frontmatter: no block = body passthrough", () => {
  const fm = parseFrontmatter("just text");
  assertEquals(fm.body, "just text");
  assertEquals(fm.title, undefined);
});

Deno.test("mode off: no frontmatter, legacy filename pattern", async () => {
  const { manager, cleanup } = makeManager();
  const doc = await manager.createFromContent("Legacy Title", "content", {
    scope: "global",
  });
  assertEquals(doc.filename.startsWith("vault_"), true);
  const text = await Deno.readTextFile(doc.filePath);
  assertEquals(text, "content");
  assertEquals(await manager.reconcile(), null);
  cleanup();
});

Deno.test("mode on: Title.md filename, frontmatter in file, body-only doc", async () => {
  const { manager, cleanup } = makeManager();
  manager.setObsidianMode(true);
  const doc = await manager.createFromContent("My Obsidian Note", "the body", {
    scope: "global",
    tags: ["journal"],
  });
  assertEquals(doc.filename, "My Obsidian Note.md");
  const fm = parseFrontmatter(await Deno.readTextFile(doc.filePath));
  assertEquals(fm.title, "My Obsidian Note");
  assertEquals(fm.tags, ["journal"]);
  cleanup();
});

Deno.test("reconcile: adopts new note, skips .obsidian, subfolders kept", async () => {
  const { manager, cleanup } = makeManager();
  manager.setObsidianMode(true);
  const root = manager.vaultDocumentsRoot();
  await Deno.mkdir(join(root, "recipes"), { recursive: true });
  await Deno.mkdir(join(root, ".obsidian"), { recursive: true });
  await Deno.writeTextFile(
    join(root, "recipes", "Sourdough.md"),
    "---\ntitle: Sourdough\ntags: [bread]\n---\nStarter steps.",
  );
  await Deno.writeTextFile(join(root, ".obsidian", "app.json"), "{}");
  const counts = await manager.reconcile({ force: true });
  assertEquals(counts?.adopted, 1);
  const adopted = manager.listDocuments({ scope: "all" }).find((d) =>
    d.title === "Sourdough"
  );
  assertEquals(adopted?.source, "obsidian");
  assertEquals(adopted?.tags, ["bread"]);
  assertEquals(
    adopted?.filePath.endsWith(join("recipes", "Sourdough.md")),
    true,
  );
  cleanup();
});

Deno.test("reconcile: TTL throttle — immediate second call is a no-op", async () => {
  const { manager, cleanup } = makeManager();
  manager.setObsidianMode(true);
  await manager.reconcile({ force: true });
  assertEquals(await manager.reconcile(), null);
  cleanup();
});

Deno.test("reconcile: prune deletes vanished file's row", async () => {
  const { manager, cleanup } = makeManager();
  const doc = await manager.createFromContent("Doomed", "text", {
    scope: "global",
  });
  manager.setObsidianMode(true);
  await Deno.remove(doc.filePath);
  const counts = await manager.reconcile({ force: true });
  assertEquals(counts?.pruned, 1);
  assertEquals(
    manager.listDocuments({ scope: "all" }).some((d) => d.id === doc.id),
    false,
  );
  cleanup();
});

Deno.test("updateDocument: rename renames the file on disk (mode on)", async () => {
  const { manager, cleanup } = makeManager();
  manager.setObsidianMode(true);
  const doc = await manager.createFromContent("Old Name", "body", {
    scope: "global",
  });
  const updated = await manager.updateDocument(doc.id, { title: "New Name" });
  assertEquals(updated?.title, "New Name");
  if (!updated) throw new Error("updateDocument returned null");
  assertEquals(updated.filename, "New Name.md");
  assertEquals(
    parseFrontmatter(await Deno.readTextFile(updated.filePath)).title,
    "New Name",
  );
  cleanup();
});

Deno.test("flatten: migrateFlattenGlobal moves files + rows to root", async () => {
  const { manager, cleanup } = makeManager();
  const doc = await manager.createFromContent("Flat Me", "body", {
    scope: "global",
  });
  // Simulate the legacy layout: file tucked into global/, row pointing at it.
  const globalDir = join(manager.vaultDocumentsRoot(), "global");
  await Deno.mkdir(globalDir, { recursive: true });
  const legacyPath = join(globalDir, doc.filename);
  await Deno.rename(doc.filePath, legacyPath);
  const raw = (manager as unknown as { db: { getRawDb: () => Database } }).db
    .getRawDb();
  raw.exec("UPDATE vault_documents SET file_path = ? WHERE id = ?", [
    legacyPath,
    doc.id,
  ]);
  await manager.migrateFlattenGlobal();
  const after = manager.listDocuments({ scope: "all" }).find((d) =>
    d.id === doc.id
  );
  assertEquals(after?.filePath.includes("/global/"), false);
  assertEquals(await existsFile(after?.filePath ?? ""), true);
  // idempotent second run
  await manager.migrateFlattenGlobal();
  cleanup();
});

Deno.test("normalize: rename + frontmatter on toggle, idempotent", async () => {
  const { manager, cleanup } = makeManager();
  const doc = await manager.createFromContent("Old Style Title", "content", {
    scope: "global",
    tags: ["x"],
  });
  manager.setObsidianMode(true);
  const first = await manager.normalizeForObsidian();
  assertEquals(first.renamed, 1);
  assertEquals(first.frontmatter, 1);
  const after = manager.listDocuments({ scope: "all" }).find((d) =>
    d.id === doc.id
  );
  assertEquals(after?.filename, "Old Style Title.md");
  const fm = parseFrontmatter(await Deno.readTextFile(after!.filePath));
  assertEquals(fm.title, "Old Style Title");
  assertEquals(fm.body, "content"); // body untouched — no re-embed needed
  const second = await manager.normalizeForObsidian();
  assertEquals(second.renamed, 0);
  assertEquals(second.frontmatter, 0);
  cleanup();
});

async function existsFile(p: string): Promise<boolean> {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
}
