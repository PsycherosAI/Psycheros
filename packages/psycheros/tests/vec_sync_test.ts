/**
 * Vector table sync-verify tests.
 *
 * A metadata table rebuilt under a live vec0 table (a migration's
 * drop-and-recreate) draws fresh rowids while the vec side keeps the
 * old ones. Counts can land exactly equal while every rowid points
 * somewhere else: the next write then collides with a stale slot
 * ("UNIQUE constraint failed on vec_vault_chunks primary key") and
 * search joins answer with the wrong chunks. The boot verify must
 * compare rowid sets, not just counts, and rebuild the vec side when
 * they diverge.
 *
 * Needs the sqlite-vec extension (lib/vec0) — the module the daemon
 * auto-downloads at first boot.
 */

import { assert, assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { initializeSchema } from "../src/db/schema.ts";
import { loadVectorExtension, serializeVector } from "../src/db/vector.ts";
import { DEFAULT_EMBEDDING_DIMENSION } from "../src/db/schema.ts";

// The vec0 module is gitignored — the daemon boot downloads it. On a fresh
// checkout (CI) it isn't there yet: skip these rather than fail them.
const vecAvailable = (() => {
  try {
    return loadVectorExtension(new Database(":memory:"));
  } catch {
    return false;
  }
})();
const vecSkipNote =
  "(skipped: no lib/vec0 module yet — the daemon boot downloads it)";

const DIM = DEFAULT_EMBEDDING_DIMENSION;

function vecRowIds(db: Database, table: string): number[] {
  return db.prepare(`SELECT rowid FROM ${table}`)
    .all<{ rowid: number }>()
    .map((r) => r.rowid)
    .sort((a, b) => a - b);
}

function insertDoc(db: Database, id: string): void {
  db.exec(
    `INSERT INTO vault_documents
       (id, title, filename, file_type, scope, file_path, file_size,
          content_hash, created_at, updated_at)
     VALUES (?, ?, ?, 'md', 'global', ?, 11, 'hash', '2026-01-01T00:00:00.000Z',
       '2026-01-01T00:00:00.000Z')`,
    [id, id, `${id}.md`, `vault/${id}.md`],
  );
}

/** One chunk + its vec mirror, exactly as the write path lays them down. */
function insertChunk(db: Database, docId: string): number {
  const id = crypto.randomUUID();
  const embedding = serializeVector(Array.from({ length: DIM }, () => 0.1));
  db.exec(
    `INSERT INTO vault_chunks
       (id, document_id, content, token_count, metadata, embedding, created_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?)`,
    [id, docId, "chunk body", 3, embedding, "2026-01-01T00:00:00.000Z"],
  );
  const row = db.prepare("SELECT rowid FROM vault_chunks WHERE id = ?")
    .get<{ rowid: number }>(id);
  db.exec(
    "INSERT INTO vec_vault_chunks(rowid, embedding) VALUES (?, ?)",
    [row!.rowid, embedding],
  );
  return row!.rowid;
}

/** The re-point migration's effect on the metadata side: fresh rowids
 * for the survivors, vec untouched. */
function rebuildVaultChunks(db: Database): void {
  db.exec(`CREATE TABLE vault_chunks_rebuilt (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    content TEXT NOT NULL,
    token_count INTEGER NOT NULL,
    metadata TEXT,
    embedding BLOB,
    created_at TEXT NOT NULL
  )`);
  db.exec(`INSERT INTO vault_chunks_rebuilt
    (id, document_id, content, token_count, metadata, embedding, created_at)
    SELECT id, document_id, content, token_count, metadata, embedding, created_at
    FROM vault_chunks`);
  db.exec("DROP TABLE vault_chunks");
  db.exec("ALTER TABLE vault_chunks_rebuilt RENAME TO vault_chunks");
}

Deno.test(
  "equal counts with diverged vec rowids: verify rebuilds and unblocks writes",
  () => {
    if (!vecAvailable) {
      console.log(vecSkipNote);
      return;
    }
    const db = new Database(":memory:");
    assert(loadVectorExtension(db), "sqlite-vec must load for this test");
    initializeSchema(db);

    insertDoc(db, "doc-a");
    for (let i = 0; i < 10; i++) insertChunk(db, "doc-a");
    assertEquals(vecRowIds(db, "vault_chunks"), [
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
    ]);
    assertEquals(vecRowIds(db, "vec_vault_chunks"), [
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
    ]);

    // A runtime-synced rewrite drops chunks 2 and 3 on both sides.
    db.exec("DELETE FROM vec_vault_chunks WHERE rowid IN (2, 3)");
    db.exec("DELETE FROM vault_chunks WHERE rowid IN (2, 3)");

    // The migration's drop-and-recreate: survivors renumber to 1..8,
    // the vec side keeps {1, 4, 5, ..., 10}.
    rebuildVaultChunks(db);

    // Counts land equal — invisible to a count-only check.
    const metaCount = db.prepare("SELECT COUNT(*) AS c FROM vault_chunks")
      .get<{ c: number }>()!.c;
    const vecCount = db.prepare("SELECT COUNT(*) AS c FROM vec_vault_chunks")
      .get<{ c: number }>()!.c;
    assertEquals(metaCount, vecCount);

    // The next write takes rowid 9 — a stale vec slot. The crash.
    let collided = false;
    try {
      insertChunk(db, "doc-a");
    } catch {
      collided = true;
    }
    assert(collided, "expected a UNIQUE collision on the stale vec slot");

    // Boot verify: the rowid-set comparison catches the divergence and
    // rebuilds the vec side from the metadata table.
    initializeSchema(db);
    assertEquals(
      vecRowIds(db, "vec_vault_chunks"),
      vecRowIds(db, "vault_chunks"),
    );

    // And the same write sails through.
    insertChunk(db, "doc-a");
    assertEquals(
      vecRowIds(db, "vec_vault_chunks"),
      vecRowIds(db, "vault_chunks"),
    );
  },
);

Deno.test("unequal counts still trigger the rebuild", () => {
  if (!vecAvailable) {
    console.log(vecSkipNote);
    return;
  }
  const db = new Database(":memory:");
  assert(loadVectorExtension(db), "sqlite-vec must load for this test");
  initializeSchema(db);

  insertDoc(db, "doc-b");
  for (let i = 0; i < 3; i++) insertChunk(db, "doc-b");

  // Out-of-band relational loss; the vec side never hears about it.
  db.exec("DELETE FROM vault_chunks WHERE rowid = 3");

  initializeSchema(db);
  assertEquals(
    vecRowIds(db, "vec_vault_chunks"),
    vecRowIds(db, "vault_chunks"),
  );
});

Deno.test("aligned tables are left alone by the boot verify", () => {
  if (!vecAvailable) {
    console.log(vecSkipNote);
    return;
  }
  const db = new Database(":memory:");
  assert(loadVectorExtension(db), "sqlite-vec must load for this test");
  initializeSchema(db);

  insertDoc(db, "doc-c");
  for (let i = 0; i < 3; i++) insertChunk(db, "doc-c");

  // A second init on an already-aligned database must not touch the
  // vec rows (no rebuild-every-boot churn).
  initializeSchema(db);
  assertEquals(vecRowIds(db, "vec_vault_chunks"), [1, 2, 3]);
  assertEquals(vecRowIds(db, "vault_chunks"), [1, 2, 3]);
});
