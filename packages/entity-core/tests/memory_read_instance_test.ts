/**
 * Reading one instance's own daily memory. Daily memories are filed per
 * instance (`<date>_<instance>.md`), so a date can hold several — a harness's
 * own summary beside another platform's import. Reading by date alone returns
 * whichever file the search meets first; a caller that must have its own
 * (a reroll about to replace it) asks for it by instance.
 */

import { assert, assertEquals } from "@std/assert";
import type { MemoryEntry } from "../src/types.ts";
import { FileStore } from "../src/storage/file-store.ts";
import { createMemoryReadHandler } from "../src/tools/memory.ts";

const DATE = "2026-11-20";

async function twoInstances() {
  const dir = await Deno.makeTempDir({ prefix: "memory-read-" });
  const store = new FileStore(dir);
  await store.initialize();
  const now = new Date().toISOString();
  const entry = (instance: string, note: string): MemoryEntry => ({
    id: `daily-${DATE}-${instance}`,
    granularity: "daily",
    date: DATE,
    content: `# ${DATE}\n\n- ${note}\n`,
    chatIds: [],
    sourceInstance: instance,
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  await store.writeMemory(entry("psycheros", "written by psycheros"));
  await store.writeMemory(entry("entity-loom", "imported from elsewhere"));
  return {
    read: createMemoryReadHandler(store),
    cleanup: () => Deno.remove(dir, { recursive: true }),
  };
}

Deno.test("memory read: an instance id reads that instance's own file", async () => {
  const day = await twoInstances();
  try {
    const mine = await day.read({
      granularity: "daily",
      date: DATE,
      instanceId: "psycheros",
    });
    assertEquals(mine.success, true);
    assertEquals(mine.memory?.content, `# ${DATE}\n\n- written by psycheros\n`);
    assertEquals(mine.memory?.sourceInstance, "psycheros");

    const theirs = await day.read({
      granularity: "daily",
      date: DATE,
      instanceId: "entity-loom",
    });
    assertEquals(
      theirs.memory?.content,
      `# ${DATE}\n\n- imported from elsewhere\n`,
    );
  } finally {
    await day.cleanup();
  }
});

Deno.test("memory read: an instance with no file for the date is told so, not handed another's", async () => {
  const day = await twoInstances();
  try {
    const none = await day.read({
      granularity: "daily",
      date: DATE,
      instanceId: "someone-else",
    });
    assertEquals(none.success, false);
    assert(!("memory" in none && none.memory));
  } finally {
    await day.cleanup();
  }
});

Deno.test("memory read: by date alone still finds a memory for the day", async () => {
  const day = await twoInstances();
  try {
    const found = await day.read({ granularity: "daily", date: DATE });
    assertEquals(found.success, true);
    assert(
      found.success &&
        ["psycheros", "entity-loom"].includes(
          found.memory?.sourceInstance ?? "",
        ),
    );
  } finally {
    await day.cleanup();
  }
});
