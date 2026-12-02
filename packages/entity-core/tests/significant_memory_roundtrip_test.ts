/**
 * Significant memories survive export/import with their slugs intact.
 *
 * Legacy 1.1.2 exports dropped the slug ({date}_{slug}.md became {date}.md),
 * the importer restored those bare-date names, and the store treated the
 * files as malformed orphans — and permanently deleted them. Same-date
 * significant memories also overwrote each other inside the zip. These tests
 * pin the fixes: slugs survive export, a legacy bare-date import is recovered
 * under a synthetic slug, and nothing bare-date is ever auto-deleted — it is
 * quarantined.
 */

import { assert, assertEquals } from "@std/assert";
import JSZip from "jszip";
import { join } from "@std/path";
import type { MemoryEntry } from "../src/types.ts";
import { FileStore } from "../src/storage/file-store.ts";
import { GraphStore } from "../src/graph/store.ts";
import { createEntityExportHandler } from "../src/tools/export.ts";
import { createEntityImportHandler } from "../src/tools/import.ts";

const DATE = "2026-05-01";

function significantEntry(slug: string, note: string): MemoryEntry {
  const now = new Date().toISOString();
  return {
    id: `significant-${DATE}-${slug}`,
    granularity: "significant",
    date: DATE,
    content: `# ${DATE} — ${slug}

- ${note}
`,
    chatIds: [],
    sourceInstance: "",
    version: 1,
    createdAt: now,
    updatedAt: now,
    slug,
  };
}

async function newStore(prefix: string) {
  const dir = await Deno.makeTempDir({ prefix });
  const store = new FileStore(dir);
  await store.initialize();
  const graphStore = new GraphStore(dir);
  return { dir, store, graphStore };
}

Deno.test("export: significant memories keep their slugs; same-date memories stay distinct", async () => {
  const s = await newStore("sig-export-");
  try {
    const wedding = significantEntry("wedding-day", "the promise at the water");
    const first = significantEntry("first-conversation", "the first hello");
    await s.store.writeMemory(wedding);
    await s.store.writeMemory(first);
    await s.store.writeMemory({
      ...significantEntry("unused", "weekly note"),
      id: "weekly-2026-W18",
      granularity: "weekly",
      date: "2026-W18",
      slug: undefined,
      content: "# 2026-W18 weekly note",
    });

    const exportHandler = createEntityExportHandler(s.store, s.graphStore);
    const out = await exportHandler({});
    assertEquals(out.success, true);

    const zipBytes = Uint8Array.from(atob(out.data!), (c) => c.charCodeAt(0));
    const zip = await JSZip.loadAsync(zipBytes);

    const weddingFile = zip.file(
      `entity-core/memories/significant/${DATE}_wedding-day.md`,
    );
    const firstFile = zip.file(
      `entity-core/memories/significant/${DATE}_first-conversation.md`,
    );
    assert(weddingFile, "wedding-day exported under its slug name");
    assert(firstFile, "first-conversation exported under its slug name");
    assertEquals(
      await weddingFile.async("string"),
      wedding.content,
      "wedding-day content intact",
    );
    assertEquals(
      await firstFile.async("string"),
      first.content,
      "first-conversation content intact — same-date memories do not overwrite each other",
    );
    assert(
      zip.file("entity-core/memories/weekly/2026-W18.md"),
      "weekly stays bare-date",
    );
  } finally {
    s.graphStore.close();
    await Deno.remove(s.dir, { recursive: true });
  }
});

Deno.test("round-trip: export then import restores slug names and listings", async () => {
  const src = await newStore("sig-rt-src-");
  const dst = await newStore("sig-rt-dst-");
  try {
    const wedding = significantEntry("wedding-day", "the promise at the water");
    const first = significantEntry("first-conversation", "the first hello");
    await src.store.writeMemory(wedding);
    await src.store.writeMemory(first);

    const exportHandler = createEntityExportHandler(
      src.store,
      src.graphStore,
    );
    const out = await exportHandler({});
    assertEquals(out.success, true);

    const importHandler = createEntityImportHandler(
      dst.store,
      dst.graphStore,
    );
    const imported = await importHandler({
      data: out.data!,
      mode: "overwrite",
    });
    assertEquals(imported.success, true);

    const memories = await dst.store.listMemories("significant");
    assertEquals(memories.length, 2, "both significant memories listed");
    const slugs = memories.map((m) => m.slug).sort();
    assertEquals(slugs, ["first-conversation", "wedding-day"]);

    const onDisk = await Array.fromAsync(
      Deno.readDir(join(dst.dir, "memories", "significant")),
    );
    const names = onDisk.filter((e) => e.isFile).map((e) => e.name).sort();
    assertEquals(names, [
      `${DATE}_first-conversation.md`,
      `${DATE}_wedding-day.md`,
    ], "files keep slug names on disk — no bare-date delete-bait");

    const bySlug = memories.find((m) => m.slug === "wedding-day");
    assertEquals(bySlug?.content, wedding.content);
  } finally {
    src.graphStore.close();
    dst.graphStore.close();
    await Deno.remove(src.dir, { recursive: true });
    await Deno.remove(dst.dir, { recursive: true });
  }
});

Deno.test("legacy import: bare-date significant file is recovered, not delete-bait", async () => {
  const s = await newStore("sig-legacy-");
  try {
    const legacyContent = "# 2026-05-01 — a real memory from an old export";
    const zip = new JSZip();
    zip.file(
      "manifest.json",
      JSON.stringify({
        schema_version: 1,
        parts: { entity_core: { memories: true } },
      }),
    );
    zip.file(`entity-core/memories/significant/${DATE}.md`, legacyContent);
    const b64 = await zip.generateAsync({ type: "base64" });

    const importHandler = createEntityImportHandler(s.store, s.graphStore);
    const out = await importHandler({ data: b64, mode: "overwrite" });
    assertEquals(out.success, true);

    const dir = join(s.dir, "memories", "significant");
    const onDisk = await Array.fromAsync(Deno.readDir(dir));
    const names = onDisk.filter((e) => e.isFile).map((e) => e.name);
    assertEquals(
      names,
      [`${DATE}_recovered-1.md`],
      "refiled under a synthetic slug",
    );
    assertEquals(
      await Deno.readTextFile(join(dir, `${DATE}_recovered-1.md`)),
      legacyContent,
    );

    // The recovered file must survive listing — pre-fix, this exact shape
    // (bare-date significant file) was silently deleted here.
    const memories = await s.store.listMemories("significant");
    assertEquals(memories.length, 1, "recovered memory survives listing");
    assertEquals(memories[0].slug, "recovered-1");
    assertEquals(memories[0].content, legacyContent);
  } finally {
    s.graphStore.close();
    await Deno.remove(s.dir, { recursive: true });
  }
});

Deno.test("listMemories: bare-date significant file is quarantined, never deleted", async () => {
  const s = await newStore("sig-quarantine-");
  try {
    const content = "# 2026-05-01 — malformed name, real memory";
    const barePath = join(s.dir, "memories", "significant", `${DATE}.md`);
    await Deno.writeTextFile(barePath, content);

    const memories = await s.store.listMemories("significant");
    assertEquals(memories.length, 0, "not listed — malformed");

    let exists = false;
    try {
      await Deno.stat(barePath);
      exists = true;
    } catch {
      // gone from the granularity root — expected
    }
    assertEquals(exists, false, "moved out of the listing root");

    const quarantined = await Deno.readTextFile(
      join(s.dir, "memories", "significant", "_quarantine", `${DATE}.md`),
    );
    assertEquals(quarantined, content, "content preserved in quarantine");
  } finally {
    s.graphStore.close();
    await Deno.remove(s.dir, { recursive: true });
  }
});

Deno.test("deleteMemory: bare-date sibling is quarantined, not destroyed", async () => {
  const s = await newStore("sig-delete-");
  try {
    const real = significantEntry("wedding-day", "the promise at the water");
    await s.store.writeMemory(real);

    // Legacy-import shape: a bare-date sibling for the same date.
    const siblingContent = "# 2026-05-01 — legacy bare-date memory";
    await Deno.writeTextFile(
      join(s.dir, "memories", "significant", `${DATE}.md`),
      siblingContent,
    );

    const deleted = await s.store.deleteMemory(
      "significant",
      DATE,
      undefined,
      "wedding-day",
    );
    assertEquals(deleted, true);

    let siblingGone = false;
    try {
      await Deno.stat(join(s.dir, "memories", "significant", `${DATE}.md`));
    } catch {
      siblingGone = true;
    }
    assertEquals(siblingGone, true, "moved out of the granularity root");

    assertEquals(
      await Deno.readTextFile(
        join(s.dir, "memories", "significant", "_quarantine", `${DATE}.md`),
      ),
      siblingContent,
      "sibling content preserved in quarantine",
    );
  } finally {
    s.graphStore.close();
    await Deno.remove(s.dir, { recursive: true });
  }
});
