/**
 * Every handler the markup calls exists.
 *
 * Inline `onclick` attributes and template strings name the page's
 * handlers, so nothing type-checks them: a one-letter typo in the MCP
 * editor's Cancel button (`Psychros.mcpCloseEditor()`) shipped a button
 * that threw and did nothing. Two guards — a `Psy…` global called from
 * markup is one the scripts really declare, and a `Psycheros.x()` call
 * names a member the export object really has.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

const PACKAGE = fromFileUrl(new URL("../", import.meta.url));
const PAGE_SCRIPT = join(PACKAGE, "web/js/psycheros.js");

const DECLARED_GLOBAL = /\b(?:globalThis|window)\.(Psy[A-Za-z]*)\s*=/g;
const ATTACHED_MEMBER =
  /\b(?:globalThis|window)\.Psycheros\.([A-Za-z_$][\w$]*)\s*=/g;
const CALLED = /\b(Psy[A-Za-z]*)\.([A-Za-z_$][\w$]*)\s*\(/g;
const EXPORTED_MEMBER = /^ {2}([A-Za-z_$][\w$]*)\s*(?::|,)/;

type Source = { file: string; text: string };

async function sourcesIn(dir: string, ext: string): Promise<Source[]> {
  const found: Source[] = [];
  for await (const entry of Deno.readDir(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory) found.push(...await sourcesIn(path, ext));
    else if (entry.name.endsWith(ext)) {
      found.push({
        file: path.slice(PACKAGE.length),
        text: await Deno.readTextFile(path),
      });
    }
  }
  return found;
}

/** The page's handlers: the names in `globalThis.Psycheros = { … }`
 *  (shorthand or keyed) plus the ones another script attaches at load
 *  (`window.Psycheros.name = …`). */
async function exportedMembers(scripts: Source[]): Promise<Set<string>> {
  const source = await Deno.readTextFile(PAGE_SCRIPT);
  const opening = source.indexOf("globalThis.Psycheros = {");
  assert(opening >= 0, "the page's export object exists");
  const closing = source.indexOf("\n};", opening);
  assert(closing > opening, "the export object closes");
  const names = new Set<string>();
  for (const line of source.slice(opening, closing).split("\n")) {
    const member = line.match(EXPORTED_MEMBER);
    if (member) names.add(member[1]);
  }
  for (const { text } of scripts) {
    for (
      let m = ATTACHED_MEMBER.exec(text);
      m;
      m = ATTACHED_MEMBER.exec(text)
    ) {
      names.add(m[1]);
    }
  }
  return names;
}

Deno.test("every handler the markup calls exists", async () => {
  const scripts = await sourcesIn(join(PACKAGE, "web/js"), ".js");
  const sources = [
    ...(await sourcesIn(join(PACKAGE, "src"), ".ts")),
    ...scripts,
  ];
  const declared = new Set<string>();
  const calls: Array<{ where: string; global: string; member: string }> = [];
  for (const { file, text } of sources) {
    for (
      let m = DECLARED_GLOBAL.exec(text);
      m;
      m = DECLARED_GLOBAL.exec(text)
    ) {
      declared.add(m[1]);
    }
    for (let m = CALLED.exec(text); m; m = CALLED.exec(text)) {
      calls.push({
        where: `${file}:${text.slice(0, m.index).split("\n").length}`,
        global: m[1],
        member: m[2],
      });
    }
  }
  const exported = await exportedMembers(scripts);

  // The scan reads real markup, not nothing.
  assert(calls.length > 50, `found ${calls.length} handler calls`);
  assert(exported.size > 50, `found ${exported.size} exported handlers`);

  const describe = (c: { where: string; global: string; member: string }) =>
    `${c.where} calls ${c.global}.${c.member}()`;

  assertEquals(
    calls.filter((c) => !declared.has(c.global)).map(describe),
    [],
    "a Psy… global is called that no script declares",
  );
  assertEquals(
    calls.filter((c) => c.global === "Psycheros" && !exported.has(c.member))
      .map(describe),
    [],
    "a member of the page's export object is called that is not exported",
  );
});
