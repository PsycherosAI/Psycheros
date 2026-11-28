/**
 * vault_chunks' foreign key, and its rows. The migration that widened
 * vault_documents' source CHECK renamed the parent table away, and SQLite
 * rewrites other tables' REFERENCES clauses to follow a rename — so
 * vault_chunks came out of it pointing at a table that was then dropped.
 * Two consequences, both seen on a live install: with foreign keys on, the
 * DROP at the end of the rebuild cascaded through that key and deleted every
 * chunk row; and every chunk insert afterwards failed ("no such table:
 * main.vault_documents_old") — the document row and its file were stored,
 * the chunks never were.
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import { Database } from "@db/sqlite";
import { initializeSchema } from "../src/db/schema.ts";

function foreignKeyOf(db: Database): string {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE name = 'vault_chunks'")
    .get<{ sql: string }>()!;
  const at = row.sql.indexOf("REFERENCES");
  return row.sql.slice(at, row.sql.indexOf(")", at) + 1);
}

function createStatementOf(db: Database, table: string): string {
  return db
    .prepare("SELECT sql FROM sqlite_master WHERE name = ?")
    .get<{ sql: string }>(table)!.sql;
}

function insertDocument(db: Database, id: string): void {
  db.exec(
    `INSERT INTO vault_documents
       (id, title, filename, file_type, file_path, file_size, content_hash, created_at, updated_at)
     VALUES ('${id}', 'A note', '${id}.md', 'md', '/vault/${id}.md', 4, 'hash-${id}', '2026-01-01', '2026-01-01')`,
  );
}

function insertChunk(db: Database, id: string, document: string): void {
  db.exec(
    `INSERT INTO vault_chunks (id, document_id, content, token_count, created_at)
     VALUES ('${id}', '${document}', 'text', 1, '2026-01-01')`,
  );
}

function chunkIds(db: Database): string[] {
  return db.prepare("SELECT id FROM vault_chunks ORDER BY id")
    .all<{ id: string }>().map((r) => r.id);
}

/** Rows that predate the damage, including one whose document is gone. */
function seedChunksFromBefore(db: Database): void {
  insertDocument(db, "doc-1");
  insertDocument(db, "doc-gone");
  db.exec("PRAGMA foreign_keys = OFF");
  insertChunk(db, "chunk-1", "doc-1");
  insertChunk(db, "orphan", "doc-gone");
  db.exec("DELETE FROM vault_documents WHERE id = 'doc-gone'");
  db.exec("PRAGMA foreign_keys = ON");
}

function assertRepaired(db: Database): void {
  assertEquals(foreignKeyOf(db).includes("vault_documents_old"), false);
  assert(
    foreignKeyOf(db).includes("REFERENCES vault_documents(id)"),
    foreignKeyOf(db),
  );
  // The symptom: a chunk insert used to throw.
  insertChunk(db, "chunk-2", "doc-1");
  assertEquals(chunkIds(db), ["chunk-1", "chunk-2"]);
  assertEquals(
    db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_vault_chunks_document'",
    ).get<{ name: string }>()?.name,
    "idx_vault_chunks_document",
  );
  // And the cascade the key is there for.
  db.exec("DELETE FROM vault_documents WHERE id = 'doc-1'");
  assertEquals(chunkIds(db), []);
}

Deno.test("vault_chunks: a database left pointing at vault_documents_old is rebuilt", () => {
  const db = new Database(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    initializeSchema(db);

    // Reproduce the damage: the parent renamed away and replaced, exactly
    // as the widening migration did it.
    const documents = createStatementOf(db, "vault_documents");
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("ALTER TABLE vault_documents RENAME TO vault_documents_old");
    db.exec(documents);
    db.exec("INSERT INTO vault_documents SELECT * FROM vault_documents_old");
    db.exec("DROP TABLE vault_documents_old");
    db.exec("PRAGMA foreign_keys = ON");
    assert(foreignKeyOf(db).includes("vault_documents_old"), foreignKeyOf(db));

    seedChunksFromBefore(db);
    assertThrows(
      () => insertChunk(db, "chunk-2", "doc-1"),
      Error,
      "vault_documents_old",
    );

    initializeSchema(db);

    assertRepaired(db);
  } finally {
    db.close();
  }
});

Deno.test("vault_chunks: meeting the widening migration for the first time ends with the key intact", () => {
  const db = new Database(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    initializeSchema(db);

    // Back to the pre-migration parent: the narrow source CHECK.
    const documents = createStatementOf(db, "vault_documents");
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("ALTER TABLE vault_documents RENAME TO vault_documents_old");
    db.exec(
      documents.replace(
        "CHECK(source IN ('upload','entity','obsidian'))",
        "CHECK(source IN ('upload','entity'))",
      ),
    );
    db.exec("INSERT INTO vault_documents SELECT * FROM vault_documents_old");
    db.exec("DROP TABLE vault_documents_old");
    db.exec("PRAGMA foreign_keys = ON");

    seedChunksFromBefore(db);

    // The rename inside the migration rewrites the key; the repair that
    // follows must put it back in the same pass.
    initializeSchema(db);

    assertRepaired(db);
  } finally {
    db.close();
  }
});
