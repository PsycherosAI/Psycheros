/**
 * The entity export in parts (`src/server/entity-export.ts`): what each part
 * carries, how the archive is named, and that nothing is read from where the
 * install does not keep it.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { setMountTableForTests } from "../src/image-library/mod.ts";
import { handleAdminEntityDataExport } from "../src/server/admin-routes.ts";
import {
  bundleFilename,
  type ExportParts,
  measureParts,
  parseParts,
} from "../src/server/entity-export.ts";
import type { RouteContext } from "../src/server/routes.ts";
import { openZipFile } from "../src/utils/zip-read.ts";

async function write(path: string, text: string) {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, text);
}

const ALL: ExportParts = { entity: true, media: true, settings: true };
const ENTITY: ExportParts = { entity: true, media: false, settings: false };
const MEDIA: ExportParts = { entity: false, media: true, settings: false };

async function install() {
  const dir = await Deno.makeTempDir({ prefix: "psycheros-bundle-" });
  const db = new DBClient(join(dir, ".psycheros", "psycheros.db"));
  const raw = db.getRawDb();
  raw.exec(
    `INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'A chat', '2026-11-20T10:00:00.000Z', '2026-11-20T10:00:00.000Z')`,
  );
  raw.exec(
    `INSERT INTO messages (id, conversation_id, role, content, created_at, deleted_at) VALUES ('m1', 'c1', 'user', 'a message that is long enough', '2026-11-20T10:00:00.000Z', '2026-11-21T10:00:00.000Z')`,
  );
  try {
    raw.exec(
      `INSERT INTO conversation_looks (conversation_id, look_key, updated_at) VALUES ('c1', 'default', '2026-11-20T10:00:00.000Z')`,
    );
  } catch { /* an install from before looks */ }
  const p = ".psycheros";
  await write(join(dir, p, "image-thumbs/generated/abc_full.webp"), "webp");
  await write(join(dir, "image-library/generated/abc_full.png"), "png");
  await write(join(dir, p, "audio/clips/a.wav"), "wav");
  await write(join(dir, p, "audio/entity/e.wav"), "wav-e");
  await write(join(dir, p, "avatar/looks/blue/look.json"), "{}");
  await write(join(dir, p, "scenes/cafe/scene.json"), "{}");
  await write(join(dir, p, "llm-settings.json"), '{"profiles": []}');
  await write(join(dir, p, "backgrounds/dusk.jpg"), "jpg");
  await write(join(dir, p, "fonts/reader.ttf"), "ttf");
  await write(join(dir, p, "plugin-secrets/x.env"), "KEY=1");
  await write(join(dir, p, "whats-new-cache.json"), '{"cached": []}');
  await write(join(dir, p, "workspace-pending-queries.json"), "[]");
  await write(join(dir, p, "skills/my-skill/SKILL.md"), "# mine");
  await write(
    join(dir, p, "skills/psycheros-handbook/SKILL.md"),
    "# made at start",
  );
  await write(join(dir, p, "plugins/p/plugin.json"), "{}");
  await write(join(dir, p, "plugins/p/.env"), "SECRET=1");
  return { dir, db };
}

async function archive(dir: string, db: DBClient, parts: ExportParts) {
  const response = await handleAdminEntityDataExport(
    { dataRoot: dir, projectRoot: dir, db } as unknown as RouteContext,
    parts,
    true,
  );
  assertEquals(response.status, 200);
  assertEquals(response.headers.get("Content-Type"), "application/zip");
  const path = join(dir, "out.zip");
  const sink = await Deno.open(path, { write: true, create: true });
  await response.body!.pipeTo(sink.writable);
  const zip = await openZipFile(path);
  const names = zip.entries.map((e) => e.name);
  const text = async (name: string) =>
    new TextDecoder().decode(
      await zip.read(zip.entries.find((e) => e.name === name)!),
    );
  const manifest = async () => JSON.parse(await text("manifest.json"));
  return {
    names,
    text,
    manifest,
    filename: response.headers.get("Content-Disposition") ?? "",
    close: () => zip.close(),
  };
}

Deno.test("the entity part is the entity: history, skills and what it wears, never media or settings", async () => {
  const { dir, db } = await install();
  try {
    const zip = await archive(dir, db, ENTITY);
    try {
      for (
        const name of [
          "psycheros/conversations.json",
          "psycheros/conversation-staging.json",
          "psycheros/workspace-pending-queries.json",
          "psycheros/image-thumbs/generated/abc_full.webp",
          "psycheros/skills/my-skill/SKILL.md",
          "psycheros/plugins/p/plugin.json",
        ]
      ) {
        assert(
          zip.names.includes(name),
          `${name} missing:\n${zip.names.join("\n")}`,
        );
      }
      for (
        const name of [
          "psycheros/skills/psycheros-handbook/SKILL.md",
          "psycheros/plugins/p/.env",
          "psycheros/backgrounds/dusk.jpg",
        ]
      ) {
        assertEquals(
          zip.names.includes(name),
          false,
          `${name} should not be there`,
        );
      }
      assertEquals(
        zip.names.filter((n) =>
          n.startsWith("media/") || n.startsWith("settings/")
        ),
        [],
      );
      const conversations = JSON.parse(
        await zip.text("psycheros/conversations.json"),
      );
      assertEquals(
        conversations[0].messages[0].deleted_at,
        "2026-11-21T10:00:00.000Z",
      );
      const staging = JSON.parse(
        await zip.text("psycheros/conversation-staging.json"),
      );
      assertEquals(staging.looks[0].look_key, "default");
      const manifest = await zip.manifest();
      assertEquals(manifest.parts.media, false);
      assertEquals(manifest.parts.settings, false);
      assertEquals(manifest.parts.psycheros.skills, true);
      assertEquals(manifest.counts.conversations, 1);
      assert(
        // No MCP in this stand-in, so the name says entity-core is not inside.
        /^attachment; filename="entity-export-entity-without-entity-core-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.zip"$/
          .test(zip.filename),
        zip.filename,
      );
    } finally {
      zip.close();
    }
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("media and settings join the same archive, and the name says so", async () => {
  const { dir, db } = await install();
  try {
    const zip = await archive(dir, db, ALL);
    try {
      for (
        const name of [
          "media/image-library/generated/abc_full.png",
          "media/.psycheros/avatar/looks/blue/look.json",
          "media/.psycheros/scenes/cafe/scene.json",
          "media/.psycheros/audio/clips/a.wav",
          "media/.psycheros/audio/entity/e.wav",
          "settings/.psycheros/llm-settings.json",
          "settings/.psycheros/backgrounds/dusk.jpg",
          "settings/.psycheros/fonts/reader.ttf",
          "settings/.psycheros/plugin-secrets/x.env",
        ]
      ) {
        assert(
          zip.names.includes(name),
          `${name} missing:\n${zip.names.join("\n")}`,
        );
      }
      assertEquals(
        zip.names.includes("settings/.psycheros/whats-new-cache.json"),
        false,
      );
      const manifest = await zip.manifest();
      assertEquals(manifest.parts.media, true);
      assertEquals(manifest.parts.settings, true);
      assertEquals(manifest.counts.media_files, 5);
      assertEquals(manifest.counts.settings_files, 4);
      assertStringIncludes(zip.filename, "-export-entity+media+settings-");
    } finally {
      zip.close();
    }
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a part can travel alone", async () => {
  const { dir, db } = await install();
  try {
    const zip = await archive(dir, db, MEDIA);
    try {
      assertEquals(zip.names.filter((n) => n.startsWith("psycheros/")), []);
      assertEquals(zip.names.filter((n) => n.startsWith("settings/")), []);
      const manifest = await zip.manifest();
      assertEquals(manifest.parts.psycheros, false);
      assertEquals(manifest.parts.entity_core, false);
      assertStringIncludes(zip.filename, "-export-media-");
    } finally {
      zip.close();
    }
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("the media part reads the library from wherever the install is allowed to keep it", async () => {
  const dir = await Deno.makeTempDir({ prefix: "psycheros-bundle-lib-" });
  const db = new DBClient(join(dir, ".psycheros", "psycheros.db"));
  try {
    setMountTableForTests({
      // The shipped container: only .psycheros survives, so the library
      // lives there whatever the settings say.
      mounts: [
        { point: "/", fstype: "overlay" },
        { point: join(dir, ".psycheros"), fstype: "ext4" },
      ],
      inContainer: true,
    });
    await write(
      join(dir, ".psycheros/image-library/generated/a_full.png"),
      "kept",
    );
    await write(join(dir, "image-library/generated/stale.png"), "discarded");
    let zip = await archive(dir, db, MEDIA);
    try {
      assertEquals(
        zip.names.filter((n) => n.startsWith("media/image-library/")),
        ["media/image-library/generated/a_full.png"],
      );
    } finally {
      zip.close();
    }

    // A library on a mounted drive, named in the settings, is what is read.
    const drive = join(dir, "nas");
    setMountTableForTests({
      mounts: [
        { point: "/", fstype: "overlay" },
        { point: join(dir, ".psycheros"), fstype: "ext4" },
        { point: drive, fstype: "nfs4" },
      ],
      inContainer: true,
    });
    await write(
      join(dir, ".psycheros/image-library-settings.json"),
      JSON.stringify({
        libraryPath: drive,
        uploadPurgeDays: 0,
        migrated: true,
      }),
    );
    await write(join(drive, "uploads/c_full.webp"), "webp-c");
    zip = await archive(dir, db, MEDIA);
    try {
      assertEquals(
        zip.names.filter((n) => n.startsWith("media/image-library/")),
        ["media/image-library/uploads/c_full.webp"],
      );
    } finally {
      zip.close();
    }
  } finally {
    setMountTableForTests(undefined);
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a browser download that loses entity-core gets a page, not a zip of JSON", async () => {
  const { dir, db } = await install();
  try {
    // entity-core asked for and unreachable; a restart does not help.
    const ctx = {
      dataRoot: dir,
      projectRoot: dir,
      db,
      mcpClient: {
        isConnected: () => false,
        restart: () => Promise.resolve(false),
      },
    } as unknown as RouteContext;

    const page = await handleAdminEntityDataExport(ctx, ALL, false, "GET");
    assertEquals(page.status, 200);
    assertStringIncludes(page.headers.get("Content-Type") ?? "", "text/html");
    const html = await page.text();
    assertStringIncludes(html, "The export did not start");
    assertStringIncludes(
      html,
      'href="/api/admin/entity-data/export?parts=entity%2Cmedia%2Csettings&amp;partial=1"',
    );
    assertEquals(html.includes("<script"), false, "no script on the page");

    // The launcher's contract is unchanged: JSON, with the offer.
    const offer = await handleAdminEntityDataExport(ctx, ALL, false, "POST");
    assertEquals(offer.headers.get("Content-Type") ?? "", "application/json");
    assertEquals((await offer.json()).partial, true);

    // Asked without entity-core, either way: the archive.
    for (const method of ["GET", "POST"] as const) {
      const zip = await handleAdminEntityDataExport(ctx, ALL, true, method);
      assertEquals(zip.headers.get("Content-Type") ?? "", "application/zip");
      assertStringIncludes(
        zip.headers.get("Content-Disposition") ?? "",
        "-export-entity+media+settings-without-entity-core-",
      );
      await zip.body?.cancel();
    }
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("the page can learn what each part would hold, and parts are read from the request", async () => {
  const { dir, db } = await install();
  try {
    const sizes = await measureParts(
      { dataRoot: dir, projectRoot: dir, db } as unknown as RouteContext,
    );
    assertEquals(sizes.media.files, 5);
    assertEquals(sizes.settings.files, 4);
    assertEquals(sizes.entity.files > 0, true);

    assertEquals(parseParts("entity,media"), {
      entity: true,
      media: true,
      settings: false,
    });
    assertEquals(parseParts(null), ENTITY);
    assertEquals(parseParts("nonsense"), ENTITY);
    assertEquals(parseParts("settings"), {
      entity: false,
      media: false,
      settings: true,
    });

    const ctx = {
      dataRoot: dir,
      projectRoot: dir,
      db,
    } as unknown as RouteContext;
    assertStringIncludes(
      await bundleFilename(ctx, ALL, false),
      "-export-entity+media+settings-",
    );
    assertStringIncludes(
      await bundleFilename(ctx, ENTITY, true),
      "-export-entity-without-entity-core-",
    );
  } finally {
    db.close();
    await Deno.remove(dir, { recursive: true });
  }
});
