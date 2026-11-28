/**
 * Columns added to workspace_sessions, and the order those migrations run in.
 * The migration that widened the status CHECK rebuilds the whole table; the
 * one that adds `workdir` used to run before it, so a database old enough to
 * need the rebuild came out of an upgrade without the column.
 */

import { Database } from "@db/sqlite";
import { assert, assertEquals } from "@std/assert";
import { initializeSchema } from "../src/db/schema.ts";

function columnsOf(db: Database, table: string): string[] {
  return db.prepare(`SELECT name FROM pragma_table_info('${table}')`)
    .all<{ name: string }>().map((r) => r.name);
}

function createStatementOf(db: Database, table: string): string {
  return db
    .prepare("SELECT sql FROM sqlite_master WHERE name = ?")
    .get<{ sql: string }>(table)!.sql;
}

function insertSession(db: Database, id: string): void {
  db.exec(
    `INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', '2026-01-01', '2026-01-01')`,
  );
  db.exec(
    `INSERT INTO workspace_sessions
       (id, conversation_id, sandbox_path, status, mode, briefing_json, created_at, last_activity_at)
     VALUES ('${id}', 'c1', '/sandbox/${id}', 'complete', 'sync', '{"goal":"g"}', '2026-01-01', '2026-01-01')`,
  );
}

/** Put a current database back to before the rebuild and the two columns. */
function rewind(db: Database): void {
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("ALTER TABLE workspace_sessions DROP COLUMN clarifications_json");
  db.exec("ALTER TABLE workspace_sessions DROP COLUMN workdir");
  // The narrow status CHECK, rebuilt the way that migration does it.
  const current = createStatementOf(db, "workspace_sessions");
  const old = current.replace(", 'suspended'", "");
  assert(old !== current, "the current CHECK lists 'suspended'");
  db.exec(
    "ALTER TABLE workspace_sessions RENAME TO workspace_sessions_rewound",
  );
  db.exec(old);
  db.exec(
    "INSERT INTO workspace_sessions SELECT * FROM workspace_sessions_rewound",
  );
  db.exec("DROP TABLE workspace_sessions_rewound");
  db.exec("PRAGMA foreign_keys = ON");
}

Deno.test("workspace_sessions: a database from before the status rebuild comes out with workdir and clarifications_json", () => {
  const db = new Database(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    initializeSchema(db);
    insertSession(db, "s-before");

    rewind(db);
    assertEquals(
      columnsOf(db, "workspace_sessions").includes("workdir"),
      false,
    );
    assertEquals(
      createStatementOf(db, "workspace_sessions").includes("'suspended'"),
      false,
    );

    initializeSchema(db);

    assertEquals(
      createStatementOf(db, "workspace_sessions").includes("'suspended'"),
      true,
    );
    const columns = columnsOf(db, "workspace_sessions");
    assertEquals(columns.includes("workdir"), true, columns.join(","));
    assertEquals(
      columns.includes("clarifications_json"),
      true,
      columns.join(","),
    );
    // The row survived the rebuild.
    assertEquals(
      db.prepare("SELECT status FROM workspace_sessions WHERE id = 's-before'")
        .get(),
      { status: "complete" },
    );
    // And both columns are usable.
    db.exec(
      "UPDATE workspace_sessions SET workdir = '/home/me/project', clarifications_json = '[]' WHERE id = 's-before'",
    );
    // Running again changes nothing.
    const after = createStatementOf(db, "workspace_sessions");
    initializeSchema(db);
    assertEquals(createStatementOf(db, "workspace_sessions"), after);
  } finally {
    db.close();
  }
});
