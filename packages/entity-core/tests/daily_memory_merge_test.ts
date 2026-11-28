/**
 * Merging into an existing daily memory. A day's file is written once, then
 * merged into by every later summarization of that date — another session,
 * another platform's import. One summarization's bullets all name the same
 * chat, and the merge used to keep only the first of them: it registered the
 * chat ids of the batch it was walking, so a chat's first bullet marked its
 * own siblings as already in the file. A day with one session never hit it;
 * the file is written as-is the first time.
 */

import { assert, assertEquals } from "@std/assert";
import type { MemoryEntry } from "../src/types.ts";
import { FileStore } from "../src/storage/file-store.ts";

const DATE = "2026-11-20";

async function storeWith(firstRun: string) {
  const dir = await Deno.makeTempDir({ prefix: "daily-merge-" });
  const store = new FileStore(dir);
  await store.initialize();
  await store.createOrMergeDailyMemory(entry(firstRun));
  return {
    store,
    /** Merge one more summarization into the day's file; returns the file. */
    merge: (content: string) => store.createOrMergeDailyMemory(entry(content)),
    read: () => store.readMemory("daily", DATE, "psycheros"),
    cleanup: () => Deno.remove(dir, { recursive: true }),
  };
}

function entry(content: string, chatIds: string[] = []): MemoryEntry {
  const now = new Date().toISOString();
  return {
    id: `daily-${DATE}`,
    granularity: "daily",
    date: DATE,
    content,
    chatIds,
    sourceInstance: "psycheros",
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

const bullets = (file: string) =>
  file.split("\n").filter((line) => line.trimStart().startsWith("- "));

const SESSION = (chat: string, notes: string[]) =>
  `# ${DATE}\n\n${
    notes.map((note) => `- ${note} [chat:${chat}]`).join("\n")
  }\n`;

Deno.test("daily merge: a session merged into an existing day lands every one of its bullets", async () => {
  const day = await storeWith(SESSION("chat-morning", ["made coffee"]));
  try {
    const file = await day.merge(
      SESSION("chat-evening", ["first thing", "second thing", "third thing"]),
    );
    assertEquals(bullets(file), [
      "- made coffee [chat:chat-morning]",
      "- first thing [chat:chat-evening]",
      "- second thing [chat:chat-evening]",
      "- third thing [chat:chat-evening]",
    ]);
    // And that is what is on disk.
    assertEquals((await day.read())?.content, file);
  } finally {
    await day.cleanup();
  }
});

Deno.test("daily merge: three sessions on one date, each kept whole and in order", async () => {
  const day = await storeWith(SESSION("one", ["from one"]));
  try {
    await day.merge(SESSION("two", ["from two, a", "from two, b"]));
    const file = await day.merge(
      SESSION("three", ["from three, a", "from three, b", "from three, c"]),
    );
    assertEquals(bullets(file).length, 6);
    assertEquals(bullets(file).at(-1), "- from three, c [chat:three]");
  } finally {
    await day.cleanup();
  }
});

Deno.test("daily merge: a chat already in the day is skipped on a re-merge, however its bullets are reworded", async () => {
  const day = await storeWith(SESSION("chat", ["the original wording"]));
  try {
    const file = await day.merge(
      SESSION("chat", ["the original wording", "rewritten by a rerun"]),
    );
    assertEquals(bullets(file), ["- the original wording [chat:chat]"]);
  } finally {
    await day.cleanup();
  }
});

Deno.test("daily merge: bullets without a chat id are always appended, and the day keeps its title", async () => {
  const day = await storeWith(`# ${DATE}\n\n- an earlier note [chat:aaa]\n`);
  try {
    const file = await day.merge(
      `# A different title\n\n- added by hand\n- another one\n`,
    );
    assertEquals(file.split("\n")[0], `# ${DATE}`);
    assertEquals(bullets(file), [
      "- an earlier note [chat:aaa]",
      "- added by hand",
      "- another one",
    ]);
  } finally {
    await day.cleanup();
  }
});

Deno.test("daily merge: a fresh day is written as it came", async () => {
  const dir = await Deno.makeTempDir({ prefix: "daily-fresh-" });
  const store = new FileStore(dir);
  try {
    await store.initialize();
    const content = SESSION("chat", ["one", "two", "three"]);
    assertEquals(await store.createOrMergeDailyMemory(entry(content)), content);
    assert((await store.readMemory("daily", DATE, "psycheros")) !== null);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
