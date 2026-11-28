/**
 * An inline script in a swapped fragment runs again every time its page is
 * rendered. A top-level `const`, `let` or `class` in one is a global binding:
 * the second visit to that page throws "already declared", and nothing else
 * in the script runs on that visit.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

const SRC_DIR = fromFileUrl(new URL("../src/", import.meta.url));
const DECLARATION = /^(?:const|let|class)\s/;

type Script = { file: string; line: number; body: string };

async function typescriptFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory) files.push(...await typescriptFiles(path));
    else if (entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

/** Every inline classic script in the sources, with the line it opens on. */
async function inlineScripts(): Promise<Script[]> {
  const found: Script[] = [];
  for (const file of await typescriptFiles(SRC_DIR)) {
    const source = await Deno.readTextFile(file);
    const opening = /<script(\s[^>]*)?>/g;
    for (let m = opening.exec(source); m; m = opening.exec(source)) {
      // External files, JSON data and modules are not re-run this way.
      if (/\b(?:src|type)=/.test(m[1] ?? "")) continue;
      const end = source.indexOf("</script>", m.index);
      if (end < 0) continue;
      found.push({
        file: file.slice(SRC_DIR.length),
        line: source.slice(0, m.index).split("\n").length,
        body: source.slice(m.index + m[0].length, end),
      });
    }
  }
  return found;
}

/** Lines of the script body that declare at the script's own top level. */
function topLevelDeclarations(body: string): number[] {
  const lines = body.split("\n");
  const first = lines.find((l) => l.trim() !== "") ?? "";
  const indent = first.match(/^\s*/)![0].length;
  return lines.flatMap((line, i) =>
    DECLARATION.test(line.slice(indent)) ? [i + 1] : []
  );
}

Deno.test("no inline script in a fragment declares a top-level const, let or class", async () => {
  const scripts = await inlineScripts();
  // The scan reads the fragment scripts, not nothing.
  const templates = scripts.filter((s) => s.file.endsWith("templates.ts"));
  assert(templates.some((s) => s.body.includes("TOOL_PARAMS")));
  assert(templates.some((s) => s.body.includes("homeDevices")));

  const offenders = scripts.flatMap((s) =>
    topLevelDeclarations(s.body).map((at) => `${s.file}:${s.line + at}`)
  );
  assertEquals(offenders, []);
});
