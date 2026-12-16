/**
 * Nothing the page runs comes from another host.
 *
 * The token counter used to import js-tiktoken from esm.sh and fetch its
 * ranks from tiktoken.pages.dev the moment the app opened, and the graph
 * view loaded vis-network from unpkg — unpinned, so whatever that host
 * served as "latest" ran inside the app. Every install told three outside
 * companies it existed on every page load, an offline machine got rough
 * token estimates and an endless spinner, and a CDN outage or a bad
 * release there changed the app without anyone here shipping anything.
 *
 * Browser libraries are pinned copies under `web/vendor/` (its README is
 * the record). This reads the page's own code — the daemon's, the import
 * wizard's and the launchers' — and fails on the first step back: a
 * script, module, stylesheet or font asked of another host, a fetch of
 * one, or an outside address written as a string in browser script. Three
 * surfaces, three sets of rules:
 *
 * - browser script (`.js` files, and the script inside `.html` pages):
 *   no load of another host and no outside address written as a string —
 *   that string is the first step, and it is where the ranks fetch began;
 * - styles: no stylesheet, font or image from another host;
 * - markup the servers build: no script tag, stylesheet or module from
 *   another host — an anchor to the documentation is a link, not a load,
 *   and a server's own requests are not the page's.
 *
 * Addresses the page hands to the person's browser are listed below, each
 * one a link, never a load. The vendored and `web/lib/` copies are
 * third-party code and are not read.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

const REPO = fromFileUrl(new URL("../../../", import.meta.url));

type Source = { file: string; text: string };

async function sourcesIn(dir: string, exts: string[]): Promise<Source[]> {
  const found: Source[] = [];
  let entries;
  try {
    entries = await Deno.readDir(dir);
  } catch {
    return found; // a surface this checkout does not carry
  }
  for await (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory) found.push(...await sourcesIn(path, exts));
    else if (exts.some((e) => entry.name.endsWith(e))) {
      found.push({
        file: path.slice(REPO.length),
        text: await Deno.readTextFile(path),
      });
    }
  }
  return found;
}

/** Addresses that are nobody's: reserved for documentation and tests. */
const RESERVED_HOST =
  /^(?:localhost|127\.0\.0\.1|\[::1\]|(?:[a-z0-9-]+\.)*(?:example|test|invalid)|(?:[a-z0-9-]+\.)*example\.com)$/i;

/**
 * Addresses the page hands to the person's browser — opened for them to
 * read, never loaded by the page. `file|address`; adding one is a
 * deliberate act, which is the point.
 */
const LINKS_OPENED_FOR_THE_PERSON = new Set([
  // The desktop launcher's first run: where to get Git, when it is missing.
  "packages/launcher-v2/frontend/js/first-run.js|https://git-scm.com/download/win",
  "packages/launcher-v2/frontend/js/first-run.js|https://git-scm.com/download/linux",
]);

const asHost = (address: string) => {
  const m = address.match(/^[a-z]+:\/\/([^/?#]+)/i);
  return m ? m[1] : address;
};

/** A script or module asked of another host. */
const SCRIPT_FROM_ANOTHER_HOST: Array<[RegExp, string]> = [
  [/\bimport\s*\(\s*["'`]https?:\/\//, "a module imported from another host"],
  [
    /\bimport\s+[^;\n]*?\bfrom\s+["'`]https?:\/\//,
    "a module imported from another host",
  ],
  [/\bimport\s+["'`]https?:\/\//, "a module imported from another host"],
  [
    /<script\b[^>]*\bsrc\s*=\s*["'`]https?:\/\//,
    "a script tag loading from another host",
  ],
  [
    /\bsrc\s*=\s*["'`]https?:\/\/[^"'`]+\.js["'`]/,
    "a script element pointed at another host",
  ],
  [
    /\.src\s*=\s*["'`]https?:\/\//,
    "a script element pointed at another host",
  ],
  [/\bfetch\(\s*["'`]https?:\/\//, "a fetch of another host"],
  [/https?:\/\/\$\{/, "an address assembled from another host's name"],
];

/** A stylesheet, a font or an image from another host. */
const STYLE_FROM_ANOTHER_HOST: Array<[RegExp, string]> = [
  [
    /<link\b[^>]*\bhref\s*=\s*["'`]https?:\/\//,
    "a stylesheet or font loaded from another host",
  ],
  [
    /@import\s+(?:url\(\s*)?["'`]?https?:\/\//,
    "a stylesheet imported from another host",
  ],
  [/\burl\(\s*["'`]?https?:\/\//, "a stylesheet resource from another host"],
];

/** An outside address written as a string in browser script. */
const QUOTED_ADDRESS = /["'`](https?:\/\/[A-Za-z0-9][^"'`\s]*)["'`]/g;

const line = (text: string, at: number) => text.slice(0, at).split("\n").length;
const excerpt = (text: string, at: number, length: number) =>
  text.slice(Math.max(0, at - 20), at + length + 20).replace(/\s+/g, " ")
    .trim();

/** The script inside a page: a `.js` file whole, a `.html` page's blocks. */
function scriptOf({ file, text }: Source): Source {
  if (!file.endsWith(".html")) return { file, text };
  const blocks = [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1]);
  return { file, text: blocks.join("\n;\n") };
}

async function browserPages(): Promise<Source[]> {
  return [
    ...(await sourcesIn(join(REPO, "packages/psycheros/web/js"), [".js"])),
    ...(await sourcesIn(join(REPO, "packages/psycheros/web"), [".html"])),
    ...(await sourcesIn(join(REPO, "packages/entity-loom/web"), [".html"])),
    ...(await sourcesIn(join(REPO, "packages/launcher-v2/frontend"), [
      ".html",
      ".js",
    ])),
  ];
}

async function browserStyles(): Promise<Source[]> {
  return [
    ...(await sourcesIn(join(REPO, "packages/psycheros/web/css"), [".css"])),
    ...(await sourcesIn(join(REPO, "packages/launcher-v2/frontend"), [".css"])),
  ];
}

/** Markup the servers build. */
async function serverMarkup(): Promise<Source[]> {
  const files = [
    "packages/psycheros/src/server/templates.ts",
    "packages/launcher/dashboard.ts",
  ];
  const found: Source[] = [];
  for (const file of files) {
    try {
      found.push({ file, text: await Deno.readTextFile(join(REPO, file)) });
    } catch { /* not in this checkout */ }
  }
  return found;
}

function loadsFrom(
  source: Source,
  rules: Array<[RegExp, string]>,
): string[] {
  const hits: string[] = [];
  for (const [re, what] of rules) {
    // A global clone per pass: the table's patterns stay stateless for
    // the self-check's `.test()` calls.
    for (
      const m of source.text.matchAll(new RegExp(re.source, re.flags + "g"))
    ) {
      hits.push(
        `${source.file}:${line(source.text, m.index)} — ${what}: ${
          excerpt(source.text, m.index, m[0].length)
        }`,
      );
    }
  }
  return hits;
}

function addressesIn(source: Source): string[] {
  const hits: string[] = [];
  for (const m of source.text.matchAll(QUOTED_ADDRESS)) {
    if (RESERVED_HOST.test(asHost(m[1]))) continue;
    if (LINKS_OPENED_FOR_THE_PERSON.has(`${source.file}|${m[1]}`)) continue;
    hits.push(
      `${source.file}:${
        line(source.text, m.index)
      } — an outside address in browser script: ${
        excerpt(source.text, m.index, m[1].length)
      }`,
    );
  }
  return hits;
}

Deno.test("the guards recognise what they guard against", () => {
  const script = (text: string) => scriptOf({ file: "x.js", text });
  const caughtBy = (rules: Array<[RegExp, string]>) => (text: string) =>
    loadsFrom(script(text), rules).length > 0;
  const names = (text: string) => addressesIn(script(text)).length > 0;
  const asScript = caughtBy(SCRIPT_FROM_ANOTHER_HOST);
  const asStyle = caughtBy(STYLE_FROM_ANOTHER_HOST);
  const asMarkup = caughtBy([
    ...SCRIPT_FROM_ANOTHER_HOST.slice(0, 6),
    ...STYLE_FROM_ANOTHER_HOST,
  ]);

  for (
    const snippet of [
      `import('https://esm.sh/js-tiktoken@1.0.21/lite')`,
      `import x from "https://esm.sh/x@1"`,
      `script.src = 'https://unpkg.com/vis-network/standalone/umd/vis-network.min.js';`,
      `'<script src="https://example.org/lib.js"></script>'`,
      `fetch("https://example.org/api")`,
      "`https://${host}/x.js`",
    ]
  ) {
    assert(asScript(snippet), `not recognised as script: ${snippet}`);
  }
  for (
    const snippet of [
      `'<link rel="stylesheet" href="https://example.org/a.css">'`,
      `@import url('https://example.org/a.css');`,
      `.bg { background: url(https://example.org/a.png) }`,
    ]
  ) {
    assert(asStyle(snippet), `not recognised as style: ${snippet}`);
  }
  assert(
    asMarkup(`'<script src="https://example.org/lib.js"></script>'`),
    "a script tag in server markup is recognised",
  );
  assert(
    names(`const RANKS = 'https://tiktoken.pages.dev/js/cl100k_base.json';`),
    "an outside address as a string in script is recognised",
  );
  // What stays allowed: a link in markup, a reserved placeholder, a link
  // the page opens for the person, a same-origin path, an address in a
  // page's markup rather than its script, a pattern that only recognises
  // addresses, and a server's own request.
  assertEquals(asMarkup(`<a href="https://example.org/docs">docs</a>`), false);
  assertEquals(names(`placeholder="https://village.example.com/mcp"`), false);
  assertEquals(names(`value="https://openrouter.ai/api/v1"`), true); // in script it counts
  assertEquals(
    scriptOf({
      file: "page.html",
      text:
        `<input value="https://openrouter.ai/api/v1"><script>var a = 1;</script>`,
    }).text.includes("openrouter"),
    false,
    "a page's markup is not its script",
  );
  assertEquals(asScript(`import('/vendor/js-tiktoken/lite.js')`), false);
  assertEquals(
    asScript(`script.src = '/vendor/vis-network/vis-network.min.js';`),
    false,
  );
  assertEquals(names(`const LINK = /https?:\\/\\/[^\\s]+/g;`), false);
  assertEquals(
    asStyle(
      `.x { mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'") }`,
    ),
    false,
  );
});

Deno.test("the page loads nothing from another host", async () => {
  const pages = await browserPages();
  const styles = await browserStyles();
  // The scan reads the real surfaces, not nothing.
  assert(
    pages.some((p) => p.file.endsWith("psycheros.js")),
    "the daemon's page script is read",
  );
  assert(
    pages.some((p) => p.file.endsWith("graph.html")),
    "the import wizard's graph viewer is read",
  );
  assert(styles.length > 0, "the daemon's styles are read");

  const hits = [
    ...pages.flatMap((p) => [
      ...loadsFrom(scriptOf(p), SCRIPT_FROM_ANOTHER_HOST),
      ...loadsFrom(p, STYLE_FROM_ANOTHER_HOST),
      ...addressesIn(scriptOf(p)),
    ]),
    ...styles.flatMap((s) => loadsFrom(s, STYLE_FROM_ANOTHER_HOST)),
    ...(await serverMarkup()).flatMap((m) => [
      ...loadsFrom(m, SCRIPT_FROM_ANOTHER_HOST.slice(0, 6)),
      ...loadsFrom(m, STYLE_FROM_ANOTHER_HOST),
    ]),
  ];
  assertEquals(hits, []);
});
