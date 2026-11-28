/**
 * The startup integrity check clears a memory_summaries record only when
 * entity-core answers that the memory is gone.
 *
 * readMemory answers null for a call that could not be made at all (the
 * client is gone, the tool errored, the call timed out), and the check used
 * to clear on every null. A daemon replaced while the check was walking its
 * records left the loop running against a disconnected client, and it
 * cleared every record it had not reached yet.
 */

import { assert, assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import type { MCPClient } from "../src/mcp-client/mod.ts";
import { repairOrphanedSummaries } from "../src/memory/trigger.ts";

const DATES = [
  "2026-03-14",
  "2026-03-15",
  "2026-03-16",
  "2026-03-17",
  "2026-03-19",
  "2026-03-22",
];

function makeDb(): { db: DBClient; cleanup: () => void } {
  const path = Deno.makeTempFileSync({ suffix: ".db" });
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const db = new DBClient(path);
  for (const date of DATES) {
    db.createMemorySummary(date, "daily", `entity-core://${date}`, ["chat-1"]);
  }
  return {
    db,
    cleanup: () => {
      db.close();
      Deno.removeSync(path);
    },
  };
}

/**
 * A stand-in for the MCP client. entity-core answers from the dates it
 * holds; once `connectedAfter` reads have been answered the connection is
 * gone and every later call rejects. `readMemory` swallows that, as the real
 * client does.
 */
function standIn(holds: Set<string>, connectedReads = Infinity) {
  let reads = 0;
  const entry = (date: string) => ({
    id: `daily-${date}`,
    granularity: "daily",
    date,
    content: "# a day",
    chatIds: [],
    sourceInstance: "psycheros",
    version: 1,
    createdAt: "",
    updatedAt: "",
  });
  const readMemoryOrThrow = async (_granularity: string, date: string) => {
    reads++;
    if (reads > connectedReads) throw new Error("[MCP] Not connected");
    return holds.has(date) ? entry(date) : null;
  };
  const client = {
    readMemoryOrThrow,
    readMemory: async (granularity: string, date: string) => {
      try {
        return await readMemoryOrThrow(granularity, date);
      } catch {
        return null;
      }
    },
  };
  return {
    client: client as unknown as MCPClient,
    reads: () => reads,
  };
}

function remaining(db: DBClient): string[] {
  return db.getAllMemorySummaries().map((r) => r.date);
}

Deno.test("integrity check: a memory entity-core no longer holds is cleared", async () => {
  const { db, cleanup } = makeDb();
  try {
    const holds = new Set(DATES.filter((d) => d !== "2026-03-19"));
    const cleared = await repairOrphanedSummaries(db, standIn(holds).client);
    assertEquals(cleared, 1);
    assertEquals(remaining(db), DATES.filter((d) => d !== "2026-03-19"));
  } finally {
    cleanup();
  }
});

Deno.test("integrity check: nothing is cleared while every memory is still held", async () => {
  const { db, cleanup } = makeDb();
  try {
    const cleared = await repairOrphanedSummaries(
      db,
      standIn(new Set(DATES)).client,
    );
    assertEquals(cleared, 0);
    assertEquals(remaining(db), DATES);
  } finally {
    cleanup();
  }
});

Deno.test("integrity check: a connection lost mid-check stops it, and the records it had not reached stay", async () => {
  const { db, cleanup } = makeDb();
  try {
    const mcp = standIn(new Set(DATES), 4);
    const cleared = await repairOrphanedSummaries(db, mcp.client);
    assertEquals(
      cleared,
      0,
      "a read that could not be made is not a missing memory",
    );
    assertEquals(remaining(db), DATES);
    assertEquals(
      mcp.reads(),
      5,
      "the check stops at the first read entity-core could not answer",
    );
  } finally {
    cleanup();
  }
});

Deno.test("integrity check: a client that is not connected clears nothing", async () => {
  const { db, cleanup } = makeDb();
  try {
    const mcp = standIn(new Set(), 0);
    const cleared = await repairOrphanedSummaries(db, mcp.client);
    assertEquals(cleared, 0);
    assert(remaining(db).length === DATES.length);
    assertEquals(mcp.reads(), 1);
  } finally {
    cleanup();
  }
});

Deno.test("integrity check: a lost connection judges the records answered before it and leaves the rest", async () => {
  const { db, cleanup } = makeDb();
  try {
    // Four reads answer; the fifth finds the connection gone.
    const holds = new Set(DATES.filter((d) => d !== "2026-03-15"));
    const cleared = await repairOrphanedSummaries(
      db,
      standIn(holds, 3).client,
    );
    assertEquals(cleared, 1, "only the one answered as missing");
    assertEquals(remaining(db), DATES.filter((d) => d !== "2026-03-15"));
  } finally {
    cleanup();
  }
});
