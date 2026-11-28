/**
 * Settings > Vision > Anchors: an entry whose picture file is gone from the
 * anchors folder says so on the page, instead of asking the browser for an
 * image that answers 404.
 */

import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import {
  handleVisionAnchorsFragment,
  type RouteContext,
} from "../src/server/routes.ts";

async function scratch() {
  const root = await Deno.makeTempDir({ prefix: "psycheros-anchors-page-" });
  const dir = join(root, ".psycheros");
  await Deno.mkdir(join(dir, "anchors"), { recursive: true });
  const db = new DBClient(join(dir, "psycheros.db"));
  const insert = db.getRawDb().prepare(
    "INSERT INTO anchor_images (id, label, description, filename, file_size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  insert.run(
    "kept",
    "Kept",
    "a kept picture",
    "kept.jpg",
    2048,
    "2026-11-26T00:00:00Z",
  );
  insert.run(
    "lost",
    "Lost",
    "a lost picture",
    "lost.jpg",
    4096,
    "2026-11-25T00:00:00Z",
  );
  await Deno.writeFile(
    join(dir, "anchors", "kept.jpg"),
    new Uint8Array([2, 3]),
  );
  return { root, db };
}

Deno.test("an anchor whose file is gone is marked missing, and no image is requested for it", async () => {
  const { root, db } = await scratch();
  try {
    const html = await handleVisionAnchorsFragment(
      { dataRoot: root, db } as unknown as RouteContext,
    ).text();

    assertStringIncludes(html, `src="/anchors/kept.jpg"`);
    assertEquals(html.includes("/anchors/lost.jpg"), false);
    assertStringIncludes(html, "file missing");
    assertStringIncludes(
      html,
      "The file for this picture is missing from this install",
    );
    // The entry itself stays: its label, and the way to remove it.
    assertStringIncludes(html, `value="Lost"`);
    assertStringIncludes(html, `deleteAnchor('lost')`);
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});
