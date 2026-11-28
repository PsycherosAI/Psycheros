/**
 * Image library — persistence rule.
 *
 * In a container only volumes survive a rebuild. When `.psycheros` is on a
 * kept mount and the wanted library location is not, the library lives
 * under `.psycheros` instead (docs/design/image-library.md, "Persistence
 * rule"). Nothing here is about deletion: the rule only chooses where
 * fulls are written and read.
 */

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import {
  decideLibraryLocation,
  generatedFullsDir,
  isKeptLocation,
  libraryLocation,
  loadImageLibrarySettings,
  type MountInfo,
  type MountTable,
  parseMountInfo,
  resolveImageFull,
  runImageLibraryMigration,
  setMountTableForTests,
  uploadsFullsDir,
} from "../src/image-library/mod.ts";
import {
  handleSaveImageLibrarySettings,
  type RouteContext,
} from "../src/server/routes.ts";
import { renderVisionGalleryTab } from "../src/server/templates.ts";

const DATA_ROOT = "/app/packages/psycheros";

function table(mounts: MountInfo[], inContainer = true): MountTable {
  return {
    mounts: [{ point: "/", fstype: "overlay" }, ...mounts],
    inContainer,
  };
}

/** The shipped container: `.psycheros` is a volume, nothing else is. */
function shippedContainer(): MountTable {
  return table([{ point: join(DATA_ROOT, ".psycheros"), fstype: "ext4" }]);
}

const defaults = { libraryPath: null, uploadPurgeDays: 0, migrated: true };

async function write(path: string) {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeFile(path, new Uint8Array([1, 2, 3]));
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

Deno.test({
  name: "parseMountInfo: mount points, escaped spaces, filesystem types",
  fn() {
    const text = [
      "25 1 0:22 / / rw,relatime shared:1 - overlay overlay rw",
      "180 25 0:41 /mnt/vol /app/packages/psycheros/.psycheros rw - ext4 /dev/vda1 rw",
      "181 25 0:42 /mnt/disk /mnt/my\\040disk rw - nfs4 server:/export rw",
      "not a mount line",
    ].join("\n");
    assertEquals(parseMountInfo(text), [
      { point: "/", fstype: "overlay" },
      { point: "/app/packages/psycheros/.psycheros", fstype: "ext4" },
      { point: "/mnt/my disk", fstype: "nfs4" },
    ]);
  },
});

Deno.test({
  name: "shipped container: the library moves under the kept .psycheros volume",
  fn() {
    assertEquals(decideLibraryLocation(DATA_ROOT, null, shippedContainer()), {
      root: join(DATA_ROOT, ".psycheros", "image-library"),
      reason: "default-not-kept",
    });
  },
});

Deno.test({
  name: "a volume mounted at the library path is used as-is",
  fn() {
    const t = table([
      { point: join(DATA_ROOT, ".psycheros"), fstype: "ext4" },
      { point: join(DATA_ROOT, "image-library"), fstype: "xfs" },
    ]);
    assertEquals(decideLibraryLocation(DATA_ROOT, null, t), {
      root: join(DATA_ROOT, "image-library"),
      reason: "kept",
    });
  },
});

Deno.test({
  name: "bare-metal install: nothing changes",
  fn() {
    const t: MountTable = {
      mounts: [{ point: "/", fstype: "ext4" }, {
        point: "/home",
        fstype: "btrfs",
      }],
      inContainer: false,
    };
    const root = "/home/me/psycheros";
    assertEquals(decideLibraryLocation(root, null, t), {
      root: join(root, "image-library"),
      reason: "kept",
    });
    assertEquals(decideLibraryLocation(root, "/home/me/art", t), {
      root: "/home/me/art",
      reason: "kept",
    });
  },
});

Deno.test({
  name: "container without volumes: nothing is kept, nothing changes",
  fn() {
    const t: MountTable = {
      mounts: [{ point: "/", fstype: "overlay" }],
      inContainer: true,
    };
    assertEquals(decideLibraryLocation(DATA_ROOT, null, t), {
      root: join(DATA_ROOT, "image-library"),
      reason: "kept",
    });
  },
});

Deno.test({
  name: "a container's root is not kept, whatever its filesystem type",
  fn() {
    const t = table([{
      point: join(DATA_ROOT, ".psycheros"),
      fstype: "btrfs",
    }]);
    t.mounts[0] = { point: "/", fstype: "btrfs" };
    assertEquals(
      decideLibraryLocation(DATA_ROOT, null, t).reason,
      "default-not-kept",
    );
  },
});

Deno.test({
  name: "tmpfs is not kept, and the top of stacked mounts decides",
  fn() {
    const state = join(DATA_ROOT, ".psycheros");
    const memory: MountTable = {
      mounts: [{ point: "/", fstype: "overlay" }, {
        point: state,
        fstype: "tmpfs",
      }],
      inContainer: true,
    };
    assertEquals(isKeptLocation(state, memory), false);
    assertEquals(
      decideLibraryLocation(DATA_ROOT, null, memory).reason,
      "kept",
    );
    const stacked = table([{ point: state, fstype: "ext4" }]);
    assertEquals(isKeptLocation(state, stacked), true);
    stacked.mounts.push({ point: state, fstype: "tmpfs" });
    assertEquals(isKeptLocation(state, stacked), false);
  },
});

Deno.test({
  name: "a configured path on a mounted drive is honoured",
  fn() {
    const t = table([
      { point: join(DATA_ROOT, ".psycheros"), fstype: "ext4" },
      { point: "/mnt/nas", fstype: "nfs4" },
    ]);
    assertEquals(decideLibraryLocation(DATA_ROOT, "/mnt/nas/gallery", t), {
      root: "/mnt/nas/gallery",
      reason: "kept",
    });
  },
});

Deno.test({
  name: "a configured path on the container layer is not used",
  fn() {
    assertEquals(
      decideLibraryLocation(
        DATA_ROOT,
        join(DATA_ROOT, "elsewhere", "art"),
        shippedContainer(),
      ),
      {
        root: join(DATA_ROOT, ".psycheros", "image-library"),
        reason: "configured-not-kept",
      },
    );
  },
});

Deno.test({
  name: "a relative configured path resolves against the data root",
  fn() {
    const t = table([
      { point: join(DATA_ROOT, ".psycheros"), fstype: "ext4" },
      { point: join(DATA_ROOT, "art"), fstype: "xfs" },
    ]);
    assertEquals(
      decideLibraryLocation(DATA_ROOT, "art", t).root,
      join(DATA_ROOT, "art"),
    );
  },
});

Deno.test({
  name: "an unreadable mount table leaves everything alone",
  fn() {
    assertEquals(decideLibraryLocation(DATA_ROOT, null, null), {
      root: join(DATA_ROOT, "image-library"),
      reason: "kept",
    });
  },
});

Deno.test({
  name:
    "every library path follows the decision: a migrated gallery lands on the kept volume",
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "psycheros-imglib-kept-" });
    setMountTableForTests(
      table([{ point: join(dir, ".psycheros"), fstype: "ext4" }]),
    );
    try {
      const settings = { ...defaults };
      // The pre-split layout: fulls inside .psycheros, on the volume.
      await write(join(dir, ".psycheros/generated-images/abc.png"));
      await write(join(dir, ".psycheros/chat-attachments/leaf.jpg"));
      await runImageLibraryMigration(dir, settings);

      const root = join(dir, ".psycheros", "image-library");
      assertEquals(generatedFullsDir(dir, settings), join(root, "generated"));
      assertEquals(uploadsFullsDir(dir, settings), join(root, "uploads"));
      assertEquals(libraryLocation(dir, settings), {
        root,
        reason: "default-not-kept",
      });
      assert(await exists(join(root, "generated", "abc_full.png")));
      assert(await exists(join(root, "uploads", "leaf.jpg")));
      assert(
        !await exists(join(dir, "image-library", "generated", "abc_full.png")),
      );
      assertEquals(
        await resolveImageFull("/generated-images/abc_full.png", dir, settings),
        join(root, "generated", "abc_full.png"),
      );
      // A configured path inside the kept volume is honoured as written.
      const inside = { ...settings, libraryPath: ".psycheros/art" };
      assertEquals(libraryLocation(dir, inside), {
        root: join(dir, ".psycheros", "art"),
        reason: "kept",
      });
    } finally {
      setMountTableForTests(undefined);
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "saving a library path the container would discard is refused",
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "psycheros-imglib-save-" });
    setMountTableForTests(
      table([
        { point: join(dir, ".psycheros"), fstype: "ext4" },
        { point: "/mnt/nas", fstype: "nfs4" },
      ]),
    );
    const ctx = { dataRoot: dir } as unknown as RouteContext;
    const save = (libraryPath: string) =>
      handleSaveImageLibrarySettings(
        ctx,
        new Request("http://localhost/api/image-library-settings", {
          method: "POST",
          body: JSON.stringify({ libraryPath }),
        }),
      );
    try {
      const refused = await save(join(dir, "elsewhere"));
      assertEquals(refused.status, 400);
      assert((await refused.json()).error.includes("not kept"));
      assertEquals((await loadImageLibrarySettings(dir)).libraryPath, null);

      const accepted = await save("/mnt/nas/gallery");
      assertEquals(accepted.status, 200);
      assertEquals(
        (await loadImageLibrarySettings(dir)).libraryPath,
        "/mnt/nas/gallery",
      );
    } finally {
      setMountTableForTests(undefined);
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "the gallery screen says where the library is when the rule moved it",
  fn() {
    const empty = { images: [], count: 0, usageBytes: 0 };
    const screen = {
      generated: empty,
      uploads: empty,
      libraryPath: "/x/.psycheros/image-library",
      libraryPathConfigured: null,
      libraryReason: "kept" as const,
    };
    assert(!renderVisionGalleryTab(screen).includes("would be discarded"));
    const moved = renderVisionGalleryTab({
      ...screen,
      libraryReason: "default-not-kept",
    });
    assert(moved.includes("The default library location would be discarded"));
    assert(moved.includes("stored at /x/.psycheros/image-library"));
    const refused = renderVisionGalleryTab({
      ...screen,
      libraryPathConfigured: "/x/elsewhere",
      libraryReason: "configured-not-kept",
    });
    assert(refused.includes("The configured library path would be discarded"));
  },
});
