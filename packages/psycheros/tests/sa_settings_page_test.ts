/**
 * Settings > Situational Awareness — the Data Streams section and its
 * switches. The switches once rendered as bare checkboxes inside a label
 * whose stylesheet hides checkboxes, so nothing showed at all.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { saveBLESettings } from "../src/llm/ble-settings.ts";
import { DBClient } from "../src/db/client.ts";
import {
  handleSASettingsFragment,
  handleSaveSASettings,
  type RouteContext,
} from "../src/server/routes.ts";

const WATCH = {
  devices: [{
    id: "watch-1",
    name: "Watch",
    type: "watch",
    enabled: true,
    streams: {
      sleep: {
        label: "Sleep State",
        xmlTag: "sleep_state",
        enabled: true,
      },
      hr: { label: "Heart Rate", xmlTag: "heart_rate", enabled: true },
    },
  }],
};

async function scratch(prefix: string, settings?: unknown) {
  const root = await Deno.makeTempDir({ prefix });
  const dir = join(root, ".psycheros");
  await Deno.mkdir(dir, { recursive: true });
  if (settings) {
    await Deno.writeTextFile(
      join(dir, "ble-settings.json"),
      JSON.stringify(settings),
    );
  }
  return root;
}

function ctxFor(root: string, db: DBClient): RouteContext {
  return {
    dataRoot: root,
    projectRoot: root,
    db,
    updateBLESettings: (next: unknown) => saveBLESettings(root, next as never),
  } as unknown as RouteContext;
}

/** Every stream switch on the page, in order, and whether it is on. */
function switches(html: string): Array<[string, boolean]> {
  return [...html.matchAll(
    /<input type="checkbox" data-sa-device="[^"]+" data-sa-stream="([^"]+)"( checked)? role="switch" aria-label="[^"]+">\s*<span class="toggle-slider"><\/span>/g,
  )].map((m) => [m[1], m[2] === " checked"]);
}

Deno.test("Situational Awareness settings: every stream has a drawn switch", async () => {
  const root = await scratch("psycheros-sa-page-", WATCH);
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  try {
    const html = await handleSASettingsFragment(ctxFor(root, db)).then((r) =>
      r.text()
    );
    assertEquals(switches(html), [["sleep", true], ["hr", true]]);
    // The old row: a bare checkbox, hidden by the label's stylesheet.
    assertEquals(html.includes("accent-color:var(--c-accent)"), false);
    assertEquals(html.includes("No wearable data sources configured"), false);
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Situational Awareness settings: a stream switched off saves with the stream, and the page shows it", async () => {
  const root = await scratch("psycheros-sa-save-", WATCH);
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  try {
    const saved = await handleSaveSASettings(
      ctxFor(root, db),
      new Request("http://localhost/api/sa-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: true,
          streamToggles: { "watch-1": { hr: { enabled: false } } },
        }),
      }),
    );
    assertEquals(saved.status, 200);
    const html = await handleSASettingsFragment(ctxFor(root, db)).then((r) =>
      r.text()
    );
    assertEquals(switches(html), [["sleep", true], ["hr", false]]);
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Situational Awareness settings: with no device that has streams, the page says so", async () => {
  const root = await scratch("psycheros-sa-empty-", {
    devices: [{ id: "d", name: "D", type: "watch", enabled: true }],
  });
  const db = new DBClient(join(root, ".psycheros", "psycheros.db"));
  try {
    const html = await handleSASettingsFragment(ctxFor(root, db)).then((r) =>
      r.text()
    );
    assertEquals(switches(html).length, 0);
    assertStringIncludes(html, "No wearable data sources configured");
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
    assert(true);
  }
});
