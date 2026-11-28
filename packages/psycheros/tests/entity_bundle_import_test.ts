/**
 * Restoring an archive from the parts export (`importBundle`): settings land
 * with a copy of what they replace, media merges into where the install
 * keeps it, and the entity part comes back whole. Older single-part archives
 * and a folder-wrapped one still restore.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import JSZip from "jszip";
import { DBClient } from "../src/db/client.ts";
import { importBundle } from "../src/server/entity-data.ts";
import { exportBundle } from "../src/server/entity-export.ts";
import type { RouteContext } from "../src/server/routes.ts";
import { openZipFile } from "../src/utils/zip-read.ts";

const NOW = "2026-11-20T10:00:00.000Z";

async function write(path: string, text: string) {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, text);
}

function ctxFor(
  dir: string,
  db: DBClient,
  extra: Record<string, unknown> = {},
) {
  return {
    dataRoot: dir,
    projectRoot: dir,
    db,
    ...extra,
  } as unknown as RouteContext;
}

async function archiveOf(dir: string, db: DBClient, name: string) {
  const bundle = await exportBundle(ctxFor(dir, db), {
    entity: true,
    media: true,
    settings: true,
  }, { skipEntityCore: true });
  const path = join(dir, name);
  const sink = await Deno.open(path, { write: true, create: true });
  await bundle.stream.pipeTo(sink.writable);
  return path;
}

async function source() {
  const dir = await Deno.makeTempDir({ prefix: "psycheros-bundle-from-" });
  const db = new DBClient(join(dir, ".psycheros", "psycheros.db"));
  db.getRawDb().exec(
    `INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'A chat', '${NOW}', '${NOW}')`,
  );
  db.getRawDb().exec(
    `INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m1', 'c1', 'user', 'a message that is long enough', '${NOW}')`,
  );
  db.getRawDb().exec(
    `INSERT INTO conversation_looks (conversation_id, look_key, updated_at) VALUES ('c1', 'blue', '${NOW}')`,
  );
  const p = ".psycheros";
  await write(join(dir, p, "image-thumbs/generated/abc_full.webp"), "webp");
  await write(join(dir, "image-library/generated/abc_full.png"), "the picture");
  await write(
    join(dir, p, "avatar/looks/blue/look.json"),
    '{"source":"image"}',
  );
  await write(join(dir, p, "scenes/cafe/scene.json"), '{"name":"Cafe"}');
  await write(join(dir, p, "audio/entity/e.wav"), "wav");
  await write(join(dir, p, "llm-settings.json"), '{"from": "source"}');
  await write(join(dir, p, "backgrounds/dusk.jpg"), "jpg");
  await write(join(dir, p, "plugin-secrets/x.env"), "KEY=1");
  await write(join(dir, p, "skills/my-skill/SKILL.md"), "# mine");
  return { dir, db };
}

const read = (path: string) => Deno.readTextFile(path);
const exists = (path: string) => Deno.stat(path).then(() => true, () => false);

Deno.test("a restore puts each part where the install keeps it, and keeps what the archive does not have", async () => {
  const from = await source();
  const into = await Deno.makeTempDir({ prefix: "psycheros-bundle-into-" });
  const target = new DBClient(join(into, ".psycheros", "psycheros.db"));
  try {
    const asked = { chatSearch: 0 };
    const path = await archiveOf(from.dir, from.db, "all.zip");
    // What is already here: replaced where the archive has the same file,
    // kept where it does not.
    await write(
      join(into, ".psycheros/llm-settings.json"),
      '{"from": "target"}',
    );
    await write(join(into, "image-library/generated/mine.png"), "made here");
    await write(join(into, ".psycheros/avatar/looks/old/look.json"), "{}");

    const result = await importBundle(
      ctxFor(into, target, {
        chatRAG: {
          indexMissing: () => {
            asked.chatSearch++;
            return Promise.resolve({ indexed: 1, failed: 0 });
          },
        },
      }),
      path,
    );
    assert(result.success, result.error);

    // Settings: replaced, with the old ones copied aside.
    assertEquals(
      await read(join(into, ".psycheros/llm-settings.json")),
      '{"from": "source"}',
      "settings files are copied as they are",
    );
    assertEquals(
      await read(join(into, ".psycheros/backgrounds/dusk.jpg")),
      "jpg",
    );
    assertEquals(
      await read(join(into, ".psycheros/plugin-secrets/x.env")),
      "KEY=1",
    );
    const backupDir = result.details?.settings?.backup_dir ?? "";
    assertStringIncludes(backupDir, "settings-");
    assertEquals(
      await read(join(backupDir, ".psycheros/llm-settings.json")),
      '{"from": "target"}',
    );
    assertEquals(
      await exists(join(backupDir, ".psycheros/backgrounds/dusk.jpg")),
      false,
      "only replaced files are copied aside",
    );

    // Media: merged.
    assertEquals(
      await read(join(into, "image-library/generated/abc_full.png")),
      "the picture",
    );
    assertEquals(
      await read(join(into, "image-library/generated/mine.png")),
      "made here",
    );
    assertEquals(
      await read(join(into, ".psycheros/avatar/looks/blue/look.json")),
      '{"source":"image"}',
    );
    assertEquals(
      await exists(join(into, ".psycheros/avatar/looks/old/look.json")),
      true,
    );
    assertEquals(
      await read(join(into, ".psycheros/scenes/cafe/scene.json")),
      '{"name":"Cafe"}',
    );
    assertEquals(
      await read(join(into, ".psycheros/audio/entity/e.wav")),
      "wav",
    );

    // The entity: conversation, its look, a skill, and the search rebuild.
    const row = target.getRawDb().prepare(
      "SELECT look_key FROM conversation_looks WHERE conversation_id = 'c1'",
    ).get();
    assertEquals(row, { look_key: "blue" });
    assertEquals(
      await read(join(into, ".psycheros/skills/my-skill/SKILL.md")),
      "# mine",
    );
    assertEquals(asked.chatSearch, 1);
    assertEquals(result.details?.psycheros.skill_files_restored, 1);
    assertEquals(result.details?.media, { files: 4, skipped: 0 });
    assertEquals(result.details?.settings?.files, 3);
    assertEquals(result.details?.restart_required, true);
  } finally {
    from.db.close();
    target.close();
    await Deno.remove(from.dir, { recursive: true });
    await Deno.remove(into, { recursive: true });
  }
});

Deno.test("an older single-part archive still restores as the entity part", async () => {
  const into = await Deno.makeTempDir({ prefix: "psycheros-bundle-old-" });
  const target = new DBClient(join(into, ".psycheros", "psycheros.db"));
  try {
    const zip = new JSZip();
    zip.file(
      "manifest.json",
      JSON.stringify({
        schema_version: 1,
        parts: { psycheros: { conversations: true, backgrounds: true } },
      }),
    );
    zip.file(
      "psycheros/conversations.json",
      JSON.stringify([{
        id: "c-old",
        title: "Old chat",
        created_at: NOW,
        updated_at: NOW,
        messages: [{
          id: "m-old",
          role: "user",
          content: "a message from an older export",
          created_at: NOW,
        }],
      }]),
    );
    zip.file("psycheros/backgrounds/old.jpg", "jpg");
    const path = join(into, "old.zip");
    await Deno.writeFile(
      path,
      await zip.generateAsync({ type: "uint8array" }),
    );

    const result = await importBundle(ctxFor(into, target), path);
    assert(result.success, result.error);
    assertEquals(result.details?.psycheros.conversations_restored, 1);
    assertEquals(
      await read(join(into, ".psycheros/backgrounds/old.jpg")),
      "jpg",
    );
    assertEquals(result.details?.media, undefined);
    assertEquals(result.details?.restart_required, undefined);
  } finally {
    target.close();
    await Deno.remove(into, { recursive: true });
  }
});

Deno.test("an archive without a folder leaves what the install already has there", async () => {
  const into = await Deno.makeTempDir({ prefix: "psycheros-bundle-keep-" });
  const target = new DBClient(join(into, ".psycheros", "psycheros.db"));
  try {
    await write(join(into, ".psycheros/backgrounds/keep.jpg"), "mine");
    const zip = new JSZip();
    zip.file(
      "manifest.json",
      JSON.stringify({
        schema_version: 1,
        parts: { psycheros: { conversations: true } },
      }),
    );
    zip.file("psycheros/conversations.json", "[]");
    const path = join(into, "history-only.zip");
    await Deno.writeFile(path, await zip.generateAsync({ type: "uint8array" }));

    const result = await importBundle(ctxFor(into, target), path);
    assert(result.success, result.error);
    assertEquals(
      await read(join(into, ".psycheros/backgrounds/keep.jpg")),
      "mine",
      "the importer used to empty every folder the archive did not mention",
    );
  } finally {
    target.close();
    await Deno.remove(into, { recursive: true });
  }
});

Deno.test("an archive wrapped in one folder restores, and a foreign zip is refused", async () => {
  const from = await source();
  const into = await Deno.makeTempDir({ prefix: "psycheros-bundle-wrapped-" });
  const target = new DBClient(join(into, ".psycheros", "psycheros.db"));
  try {
    const path = await archiveOf(from.dir, from.db, "all.zip");
    // Everything under one top-level folder, as a right-click "compress"
    // or a cloud sync may leave it.
    const wrapped = new JSZip();
    const zip = await openZipFile(path);
    try {
      for (const entry of zip.entries) {
        wrapped.file(`export-folder/${entry.name}`, await zip.read(entry));
      }
    } finally {
      zip.close();
    }
    const wrappedPath = join(from.dir, "wrapped.zip");
    await Deno.writeFile(
      wrappedPath,
      await wrapped.generateAsync({ type: "uint8array" }),
    );
    const result = await importBundle(ctxFor(into, target), wrappedPath);
    assert(result.success, result.error);
    assertEquals(result.details?.psycheros.conversations_restored, 1);

    const foreign = join(into, "foreign.zip");
    const other = new JSZip();
    other.file("readme.txt", "not an export");
    await Deno.writeFile(
      foreign,
      await other.generateAsync({ type: "uint8array" }),
    );
    let message = "";
    try {
      await importBundle(ctxFor(into, target), foreign);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    assertStringIncludes(message, "not an entity export");
  } finally {
    from.db.close();
    target.close();
    await Deno.remove(from.dir, { recursive: true });
    await Deno.remove(into, { recursive: true });
  }
});
