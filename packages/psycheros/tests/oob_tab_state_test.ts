/**
 * A settings tab's fragment may carry the tab bar's buttons as out-of-band
 * swaps, so the bar shows the open tab. htmx performs those swaps before the
 * main one and logs an error for a button whose id is nowhere in the page —
 * so each must name a tab its page draws, and a page's own first render must
 * carry none (the page is not in the DOM yet when htmx would look).
 */

import { assert, assertEquals } from "@std/assert";
import { getDefaultMemorySettings } from "../src/memory/memory-settings.ts";
import {
  renderCorePromptsSettings,
  renderFileList,
  renderInstructionsTab,
  renderMcpServersTab,
  renderMemoriesView,
  renderMemoryList,
  renderMemorySearchResults,
  renderPluginsSettings,
  renderPluginsTabPanel,
  renderSnapshotsView,
} from "../src/server/templates.ts";

/** Ids of the elements a fragment carries as out-of-band swaps. */
function oobIds(html: string): string[] {
  return [...html.matchAll(/<[a-z]+[^>]*?\bhx-swap-oob="[^"]*"[^>]*>/g)]
    .map((tag) => /\bid="([^"]+)"/.exec(tag[0])?.[1] ?? "(no id)");
}

function drawnIds(html: string): Set<string> {
  return new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
}

function assertSwapsLand(fragment: string, page: string, what: string) {
  const drawn = drawnIds(page);
  const swapped = oobIds(fragment);
  assert(swapped.length > 0, `${what} was expected to carry tab state`);
  for (const id of swapped) {
    assert(
      drawn.has(id),
      `${what} swaps #${id} out of band, and its page draws no such element`,
    );
  }
}

const PROMPT_DIRS = ["self", "user", "relationship", "custom"] as const;
type Granularity = Parameters<typeof renderMemoryList>[0];
const GRANULARITIES: Granularity[] = [
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "significant",
];

Deno.test("every tab button a tab fragment swaps into the page is one the page draws", () => {
  const prompts = renderCorePromptsSettings();
  for (const dir of PROMPT_DIRS) {
    const fragment = renderFileList(dir, []);
    assertEquals(
      oobIds(fragment),
      PROMPT_DIRS.map((d) => `tab-${d}`),
    );
    assertSwapsLand(fragment, prompts, `core prompts › ${dir}`);
  }

  const memories = renderMemoriesView();
  for (const g of GRANULARITIES) {
    assertSwapsLand(renderMemoryList(g, []), memories, `memories › ${g}`);
  }
  assertSwapsLand(
    renderMemorySearchResults("query", []),
    memories,
    "memory search",
  );
  assertSwapsLand(
    renderInstructionsTab(getDefaultMemorySettings()),
    memories,
    "memories › configuration",
  );

  const plugins = renderPluginsSettings([]);
  assertSwapsLand(
    renderPluginsTabPanel([], [], true),
    plugins,
    "plugins › list",
  );
  assertSwapsLand(
    renderMcpServersTab({ servers: [], states: [] }),
    plugins,
    "plugins › mcp servers",
  );
});

Deno.test("the snapshots view is reached by a button, not a tab, so it carries no tab state", () => {
  assertEquals(oobIds(renderSnapshotsView([])), []);
  assertEquals(
    oobIds(renderSnapshotsView([{
      id: "s1",
      category: "identity",
      filename: "2026-11-26_identity.md",
      timestamp: "2026-11-26T10:00:00Z",
      date: "2026-11-26",
      reason: "manual",
    }])),
    [],
  );
});

Deno.test("a page's first render carries no out-of-band swap", () => {
  const pages: [string, string][] = [
    ["core prompts", renderCorePromptsSettings()],
    ["core prompts, custom open", renderCorePromptsSettings("custom")],
    ["memories", renderMemoriesView()],
    ["plugins", renderPluginsSettings([])],
  ];
  for (const [what, page] of pages) {
    assertEquals(oobIds(page), [], `${what} page`);
  }
  // The plugins page inlines its first panel, so that panel is the page.
  assertEquals(oobIds(renderPluginsTabPanel([], [], false)), []);
});
