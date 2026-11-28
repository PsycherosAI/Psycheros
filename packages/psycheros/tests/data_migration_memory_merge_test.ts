/**
 * The admin data-migration import merges an uploaded daily memory into the
 * file of that date, skipping bullets the file already holds. It used to
 * register the uploaded batch against itself too, so once a session's first
 * bullet had named its chat, every later bullet of that session read as a
 * duplicate and was dropped.
 */

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { handleAdminDataMigrationMemories } from "../src/server/admin-routes.ts";
import type { RouteContext } from "../src/server/routes.ts";

const DAY = "2026-03-22";

async function importDaily(
  dataDir: string,
  existing: string | null,
  incoming: string,
): Promise<{ result: Record<string, unknown>; file: string }> {
  const dir = join(dataDir, "memories", "daily");
  await Deno.mkdir(dir, { recursive: true });
  const path = join(dir, `${DAY}.md`);
  if (existing !== null) await Deno.writeTextFile(path, existing);

  const form = new FormData();
  form.append("granularity", "daily");
  form.append(
    "files",
    new File([incoming], `${DAY}.md`, { type: "text/markdown" }),
  );

  const variable = "PSYCHEROS_ENTITY_CORE_DATA_DIR";
  const before = Deno.env.get(variable);
  Deno.env.set(variable, dataDir);
  try {
    const response = await handleAdminDataMigrationMemories(
      { projectRoot: dataDir } as unknown as RouteContext,
      new Request("http://localhost/api/admin/data-migration/memories", {
        method: "POST",
        body: form,
      }),
    );
    return {
      result: await response.json(),
      file: await Deno.readTextFile(path),
    };
  } finally {
    if (before === undefined) Deno.env.delete(variable);
    else Deno.env.set(variable, before);
  }
}

const bullets = (content: string) =>
  content.split("\n").filter((l) => l.trimStart().startsWith("- "));

async function withDataDir(fn: (dataDir: string) => Promise<void>) {
  const dataDir = Deno.makeTempDirSync({ prefix: "migration-merge-" });
  try {
    await fn(dataDir);
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
}

Deno.test("data-migration import: every bullet of an uploaded session lands", async () => {
  await withDataDir(async (dataDir) => {
    const existing = `# ${DAY}\n\n- [chat:aaa] a line the file already holds\n`;
    const incoming = [
      `# ${DAY}`,
      "",
      "- [chat:aaa] the same line, uploaded again",
      "- [chat:bbb] first memory of the session",
      "- [chat:bbb] second memory of the session",
      "- [chat:bbb] third memory of the session",
      "- a line with no chat tag",
      "",
    ].join("\n");
    const { result, file } = await importDaily(dataDir, existing, incoming);
    assertEquals(result.merged, 1);
    assertEquals(bullets(file), [
      "- [chat:aaa] a line the file already holds",
      "- [chat:bbb] first memory of the session",
      "- [chat:bbb] second memory of the session",
      "- [chat:bbb] third memory of the session",
      "- a line with no chat tag",
    ]);
    assert(file.startsWith(`# ${DAY}\n`), "the title line is kept");
  });
});

Deno.test("data-migration import: a bullet the file already holds is not added twice", async () => {
  await withDataDir(async (dataDir) => {
    const existing = `# ${DAY}\n\n- [chat:aaa] a line the file already holds\n`;
    const incoming = [
      `# ${DAY}`,
      "",
      "- [chat:aaa] a line the file already holds",
      "- [chat:ccc] a line from another chat",
      "",
    ].join("\n");
    const { file } = await importDaily(dataDir, existing, incoming);
    assertEquals(bullets(file), [
      "- [chat:aaa] a line the file already holds",
      "- [chat:ccc] a line from another chat",
    ]);
  });
});

Deno.test("data-migration import: a date with no file yet is written as uploaded", async () => {
  await withDataDir(async (dataDir) => {
    const incoming = [
      `# ${DAY}`,
      "",
      "- [chat:bbb] first memory of the session",
      "- [chat:bbb] second memory of the session",
      "",
    ].join("\n");
    const { result, file } = await importDaily(dataDir, null, incoming);
    assertEquals(result.imported, 1);
    assertEquals(file, incoming);
  });
});
