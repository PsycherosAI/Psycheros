/**
 * The graph viewer loads the vendored vis-network from this wizard.
 *
 * It used to fetch the library from a CDN at runtime — unpinned, so an
 * offline machine got an endless spinner and whatever that host served
 * as "latest" ran in the viewer. The bundle is a pinned copy now
 * (web/vendor/vis-network — the README beside the daemon's copy records
 * the version) and the wizard serves it at one exact path.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { loadVisNetwork, VIS_NETWORK_PATH } from "./server.ts";

const WEB_DIR = join(dirname(fromFileUrl(import.meta.url)), "..", "..", "web");

Deno.test("the vendored vis-network is in place, at the version it was pinned", async () => {
  const bundle = await loadVisNetwork();
  assert(bundle, "web/vendor/vis-network/vis-network.min.js exists");
  const banner = new TextDecoder().decode(bundle.slice(0, 400));
  assertStringIncludes(banner, "vis-network");
  // Move this with the vendored copy — a new version is a deliberate change.
  assertStringIncludes(banner, "@version 10.1.7");
});

Deno.test("the graph viewer asks this wizard for it, and nobody else", async () => {
  const graph = await Deno.readTextFile(join(WEB_DIR, "graph.html"));
  assertStringIncludes(graph, `script.src = "${VIS_NETWORK_PATH}"`);
  assertEquals(graph.includes("unpkg.com"), false, "no CDN address left");
});
