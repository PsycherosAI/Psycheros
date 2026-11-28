/**
 * Image library — resolution, migration, purge, verify.
 *
 * The decoupled layout (docs/design/image-library.md): fulls in a
 * configurable library, thumbs on the light side, filename pairing with
 * `_full` suffixes, legacy-URL compatibility, degrade-not-break.
 */

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import {
  generatedFullsDir,
  getDefaultImageLibrarySettings,
  type ImageLibrarySettings,
  loadImageLibrarySettings,
  purgeAgedUploads,
  resolveImageFull,
  runImageLibraryMigration,
  saveImageLibrarySettings,
  thumbCandidates,
  thumbsDir,
  uploadsFullsDir,
  verifyLibrary,
} from "../src/image-library/mod.ts";
import { resolveEntityImageMediaPath } from "../src/tools/discord-image-path.ts";

async function makeDataRoot(): Promise<string> {
  return await Deno.makeTempDir({ prefix: "psycheros-imglib-" });
}

async function write(path: string, bytes = new Uint8Array([1, 2, 3])) {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeFile(path, bytes);
}

Deno.test({
  name: "settings round-trip; defaults when absent",
  async fn() {
    const dir = await makeDataRoot();
    try {
      await saveImageLibrarySettings(dir, {
        libraryPath: "/mnt/nas/gallery",
        uploadPurgeDays: 14,
        migrated: true,
      });
      const loaded = await loadImageLibrarySettings(dir);
      assertEquals(loaded.libraryPath, "/mnt/nas/gallery");
      assertEquals(loaded.uploadPurgeDays, 14);
      assertEquals(loaded.migrated, true);
      assertEquals((await getDefaultImageLibrarySettings()).libraryPath, null);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "resolveImageFull: _full exact, legacy upgrade, uploads, miss",
  async fn() {
    const dir = await makeDataRoot();
    const settings = getDefaultImageLibrarySettings();
    try {
      await write(join(generatedFullsDir(dir, settings), "aaa_full.png"));
      await write(join(uploadsFullsDir(dir, settings), "leaf.jpg"));

      // New URL form — exact hit.
      assertEquals(
        await resolveImageFull("/generated-images/aaa_full.png", dir, settings),
        join(generatedFullsDir(dir, settings), "aaa_full.png"),
      );
      // Legacy plain URL → upgraded _full name.
      assertEquals(
        await resolveImageFull("/generated-images/aaa.png", dir, settings),
        join(generatedFullsDir(dir, settings), "aaa_full.png"),
      );
      // Uploads keep names.
      assertEquals(
        await resolveImageFull("/chat-attachments/leaf.jpg", dir, settings),
        join(uploadsFullsDir(dir, settings), "leaf.jpg"),
      );
      // Absent full → null (thumb fallback is the caller's job).
      assertEquals(
        await resolveImageFull("/generated-images/gone.png", dir, settings),
        null,
      );
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "thumbCandidates covers canonical + legacy forms",
  fn() {
    const dir = "/dr";
    const gen = thumbCandidates("/generated-images/abc_full.png", dir)!;
    assertEquals(gen[0], join(thumbsDir(dir, "generated"), "abc_full.webp"));
    const legacy = thumbCandidates("/generated-images/abc.png", dir)!;
    assert(
      legacy.includes(join(thumbsDir(dir, "generated"), "abc_full.webp")),
    );
    assert(legacy.includes(join(thumbsDir(dir, "generated"), "abc.png.webp")));
    const up = thumbCandidates("/chat-attachments/leaf.jpg", dir)!;
    assertEquals(up, [join(thumbsDir(dir, "uploads"), "leaf.jpg.webp")]);
  },
});

Deno.test({
  name: "migration moves + renames the legacy tree; idempotent re-run",
  async fn() {
    const dir = await makeDataRoot();
    const settings = getDefaultImageLibrarySettings();
    try {
      // Legacy layout.
      await write(join(dir, ".psycheros/generated-images/old1.png"));
      await write(join(dir, ".psycheros/generated-images/already_full.jpg"));
      await write(
        join(dir, ".psycheros/generated-images/thumbs/old1.png.webp"),
      );
      await write(join(dir, ".psycheros/chat-attachments/up1.jpg"));
      await write(join(dir, ".psycheros/chat-attachments/thumbs/up1.jpg.webp"));

      const first = await runImageLibraryMigration(dir, settings);
      assertEquals(first.failed, 0);
      assertEquals(first.movedFulls, 3); // old1 + already_full + up1
      assertEquals(first.movedThumbs, 2);
      assertEquals(settings.migrated, true);

      // Generated fulls gained _full (already-suffixed passthrough).
      for (const name of ["old1_full.png", "already_full.jpg"]) {
        assert(
          await Deno.stat(join(generatedFullsDir(dir, settings), name)),
          name,
        );
      }
      // Generated thumbs renamed to extension-swapped _full form.
      assert(
        await Deno.stat(
          join(thumbsDir(dir, "generated"), "old1_full.webp"),
        ),
      );
      // Uploads keep names; thumbs appended form.
      assert(
        await Deno.stat(join(uploadsFullsDir(dir, settings), "up1.jpg")),
      );
      assert(
        await Deno.stat(join(thumbsDir(dir, "uploads"), "up1.jpg.webp")),
      );

      // Re-run: everything already in place → zero moves.
      settings.migrated = false;
      const second = await runImageLibraryMigration(dir, settings);
      assertEquals(second.movedFulls, 0);
      assertEquals(second.movedThumbs, 0);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "purgeAgedUploads removes only old fulls; verify pairs thumbs",
  async fn() {
    const dir = await makeDataRoot();
    const settings = getDefaultImageLibrarySettings();
    try {
      const oldFull = join(uploadsFullsDir(dir, settings), "old.jpg");
      const newFull = join(uploadsFullsDir(dir, settings), "new.jpg");
      await write(oldFull);
      await write(newFull);
      // Age the old one 30 days.
      const past = new Date(Date.now() - 30 * 86_400_000);
      await Deno.utime(oldFull, past, past);
      // Thumbs for both (one pairs, one orphaned).
      await write(join(thumbsDir(dir, "uploads"), "new.jpg.webp"));
      await write(join(thumbsDir(dir, "uploads"), "ghost.jpg.webp"));

      assertEquals(await purgeAagedHelper(dir, settings), 1);
      assert(await Deno.stat(newFull));
      assertEquals(
        await resolveImageFull("/chat-attachments/old.jpg", dir, settings),
        null,
      );

      const v = await verifyLibrary(dir, settings);
      assertEquals(v.totalThumbs, 2); // new + ghost
      assertEquals(v.fullsFound, 1); // new pairs; ghost missing
      assertEquals(v.fullsMissing, 1);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

async function purgeAagedHelper(
  dir: string,
  settings: ImageLibrarySettings,
): Promise<number> {
  return await purgeAgedUploads(dir, settings, 7);
}

Deno.test({
  name: "resolveEntityImageMediaPath: library, extensionless, gate, traversal",
  async fn() {
    const dir = await makeDataRoot();
    const settings = getDefaultImageLibrarySettings();
    try {
      await write(join(generatedFullsDir(dir, settings), "abc_full.png"));
      await write(join(dir, ".psycheros/anchors/keep.png"));

      // Library URL resolves with media type.
      const lib = await resolveEntityImageMediaPath(
        dir,
        "/generated-images/abc_full.png",
      );
      assertEquals(lib.filename, "abc_full.png");
      assertEquals(lib.mediaType, "image/png");

      // Extensionless reference → prefix scan finds _full.
      const loose = await resolveEntityImageMediaPath(
        dir,
        "generated-images/abc",
      );
      assertEquals(loose.filename, "abc_full.png");

      // Non-library path stays on the .psycheros gate.
      const anchor = await resolveEntityImageMediaPath(dir, "anchors/keep.png");
      assertEquals(anchor.filename, "keep.png");

      // Missing library image → clear error; traversal → rejected.
      let missed = false;
      try {
        await resolveEntityImageMediaPath(dir, "generated-images/nope.png");
      } catch {
        missed = true;
      }
      assert(missed);
      let traversed = false;
      try {
        await resolveEntityImageMediaPath(dir, "anchors/../../secrets.png");
      } catch {
        traversed = true;
      }
      assert(traversed);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});
