/**
 * The avatar-pipeline template in psycheros/docs/avatar-pipelines.md is the
 * code a plugin author copies. This reads its three files out of the page,
 * installs them as a plugin, and drives what the host gives a custom avatar
 * source: the declared source, the look's section, and the routes — so the
 * page cannot drift from what the host accepts. The browser half is run
 * against a stand-in page, and the whole template goes through the checks
 * an author runs on it.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import type { LLMClient } from "../../psycheros/src/llm/mod.ts";
import {
  getLook,
  scanLooks,
  writeLookManifest,
} from "../../psycheros/src/avatar/mod.ts";
import { PluginManager } from "../../psycheros/src/plugins/mod.ts";
import { invalidateLookCache } from "../../psycheros/src/avatar/looks.ts";

const DOC = fromFileUrl(
  new URL("../../psycheros/docs/avatar-pipelines.md", import.meta.url),
);
const WORKSPACE_CONFIG = fromFileUrl(
  new URL("../../../deno.json", import.meta.url),
);
const ID = "canvas-puppet";
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

/** The page's code blocks that name a file: ```lang path ```
 * The file is the block's own text, verbatim. */
function templateFiles(markdown: string): Map<string, string> {
  const files = new Map<string, string>();
  const block = /^```(\w+) (\S+)\n([\s\S]*?)^```$/gm;
  for (const match of markdown.matchAll(block)) {
    files.set(match[2], match[3]);
  }
  return files;
}

const URL_BASE = `http://psycheros.test/api/plugins/${ID}`;

/** A request to one of the plugin's routes. The host matches a route on
 * its path alone and leaves the query to the handler. */
function call(
  manager: PluginManager,
  path: string,
  init?: RequestInit,
) {
  return manager.handleApiRoute(
    ID,
    path.split("?")[0],
    new Request(URL_BASE + path, init),
  );
}

/** Where the template keeps a look's pictures. */
const pipelineFolder = (dataRoot: string) =>
  join(dataRoot, ".psycheros", "avatar", "looks", "paper", "pipeline");

Deno.test("the avatar-pipeline template installs, declares its source, and serves a look", async () => {
  const files = templateFiles(await Deno.readTextFile(DOC));
  const dataRoot = await Deno.makeTempDir({ prefix: "psycheros-pipeline-" });
  try {
    for (const [path, text] of files) {
      const target = join(dataRoot, ".psycheros", "plugins", ID, path);
      await Deno.mkdir(join(target, ".."), { recursive: true });
      await Deno.writeTextFile(target, text);
    }
    assertEquals(
      [...files.keys()].sort(),
      ["main.ts", "plugin.json", "web/puppet.js"],
    );

    const manager = new PluginManager(
      join(dataRoot, ".psycheros", "plugins"),
      () => ({}) as unknown as LLMClient,
      undefined,
      dataRoot,
    );
    await manager.load();
    try {
      // The declared source, and where a look's files live.
      assertEquals(manager.declaredAvatarSources(), [{
        source: ID,
        pluginId: ID,
        pluginName: "Canvas Puppet",
        enabled: true,
        hasLookFragment: true,
      }]);
      assertEquals(
        manager.getServices(ID)?.dataRoot,
        dataRoot,
        "the services name the data root",
      );
      // The browser half is what the page loads in <head>.
      assertStringIncludes(
        manager.getBrowserHeadHtml(),
        `src="/plugins/${ID}/web/puppet.js"`,
      );

      // A look of the source, created the way the create form does.
      await writeLookManifest(dataRoot, "paper", {
        name: "Paper",
        source: ID,
      });
      const look = await getLook(dataRoot, "paper");
      assert(look);

      const section = await manager.renderLookFragment(ID, look, {
        statePath: "",
        env: { get: () => undefined, has: () => false, require: () => "" },
        targetElementId: "look-paper-plugin",
      });
      assert(section);
      assertStringIncludes(section, "Puppet pictures");
      assertEquals(section.match(/Not uploaded yet\./g)?.length, 2);

      // The look is in the wardrobe scan with its custom source.
      assertEquals((await scanLooks(dataRoot)).map((l) => l.source), [ID]);

      // Refusals before anything is written.
      let res = await call(manager, "/upload?look=paper&slot=grin", {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: PNG,
      });
      assertEquals(res.status, 400);
      res = await call(manager, "/upload?look=paper&slot=open", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "not a picture",
      });
      assertEquals(res.status, 400);
      res = await call(
        manager,
        "/upload?look=..%2F..%2Felsewhere&slot=open",
        { method: "POST", headers: { "content-type": "image/png" }, body: PNG },
      );
      assertEquals(res.status, 400);
      res = await call(manager, "/picture?look=..%2F..%2Felsewhere&slot=open");
      assertEquals(res.status, 404);
      assertEquals(
        await Deno.stat(pipelineFolder(dataRoot)).then(() => true, () => false),
        false,
        "a refused upload writes nothing",
      );

      // Nothing uploaded: the addresses say so.
      assertEquals(await (await call(manager, "/look?look=paper")).json(), {
        look: "paper",
        pictures: { closed: null, open: null },
        specials: {},
      });
      assertEquals(
        (await call(manager, "/picture?look=paper&slot=open")).status,
        404,
      );

      // An upload lands in the look's folder and is served back.
      res = await call(manager, "/upload?look=paper&slot=open", {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: PNG,
      });
      assertEquals(res.status, 200);
      assertEquals(
        await Deno.readFile(
          join(
            dataRoot,
            ".psycheros",
            "avatar",
            "looks",
            "paper",
            "pipeline",
            "open.png",
          ),
        ),
        PNG,
      );
      const { pictures } = await (await call(manager, "/look?look=paper"))
        .json();
      assertEquals(pictures.closed, null);
      assertStringIncludes(
        pictures.open,
        `/api/plugins/${ID}/picture?look=paper&slot=open&v=`,
      );
      res = await call(manager, "/picture?look=paper&slot=open");
      assertEquals(res.status, 200);
      assertEquals(res.headers.get("Content-Type"), "image/png");
      assertEquals(new Uint8Array(await res.arrayBuffer()), PNG);

      // One picture per slot: a replacement removes the last one.
      res = await call(manager, "/upload?look=paper&slot=open", {
        method: "POST",
        headers: { "content-type": "image/jpeg" },
        body: PNG,
      });
      assertEquals(res.status, 200);
      assertEquals(
        [...Deno.readDirSync(pipelineFolder(dataRoot))].map((e) => e.name),
        ["open.jpg"],
      );

      // The section shows what is set.
      const again = await manager.renderLookFragment(ID, look, {
        statePath: "",
        env: { get: () => undefined, has: () => false, require: () => "" },
        targetElementId: "look-paper-plugin",
      });
      assertEquals(again?.match(/Not uploaded yet\./g)?.length, 1);
      assertEquals(again?.match(/>Set\.</g)?.length, 1);

      // A named action: the plugin places the file itself, beside the
      // manifest under the name the host scans for — the one thing a
      // pipeline writes that the host scans.
      const png = {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: PNG,
      };
      assertEquals(
        (await call(manager, "/upload?look=paper&slot=special", png)).status,
        400,
        "a named action needs a name",
      );
      assertEquals(
        (await call(
          manager,
          "/upload?look=paper&slot=special&term=Neutral",
          png,
        )).status,
        400,
        "a rest word is refused",
      );
      res = await call(
        manager,
        "/upload?look=paper&slot=special&term=Big%20Wave!",
        png,
      );
      assertEquals(res.status, 200);
      assertEquals(
        await Deno.readFile(
          join(
            dataRoot,
            ".psycheros",
            "avatar",
            "looks",
            "paper",
            "sprite-special-big-wave.png",
          ),
        ),
        PNG,
        "beside the manifest, not in the pipeline's folder",
      );
      const withAction = await (await call(manager, "/look?look=paper"))
        .json();
      assertEquals(Object.keys(withAction.specials), ["big-wave"]);
      assertStringIncludes(
        withAction.specials["big-wave"],
        "/avatar-assets/looks/paper/sprite-special-big-wave.png?v=",
      );

      // What the host's rescan then finds: the entity can play it by name.
      invalidateLookCache();
      const scanned = (await scanLooks(dataRoot)).find((l) =>
        l.key === "paper"
      );
      assertEquals(Object.keys(scanned?.specialEmotes ?? {}), ["big-wave"]);
      const listed = await manager.renderLookFragment(ID, look, {
        statePath: "",
        env: { get: () => undefined, has: () => false, require: () => "" },
        targetElementId: "look-paper-plugin",
      });
      assertStringIncludes(listed ?? "", "Set: big-wave.");
    } finally {
      await manager.stop();
    }
  } finally {
    await Deno.remove(dataRoot, { recursive: true });
  }
});

/** The page's files, written as an installed plugin under `root`. */
async function install(files: Map<string, string>, root: string) {
  const paths: string[] = [];
  for (const [path, text] of files) {
    const target = join(root, ".psycheros", "plugins", ID, path);
    await Deno.mkdir(join(target, ".."), { recursive: true });
    await Deno.writeTextFile(target, text);
    paths.push(target);
  }
  return paths;
}

Deno.test("the template's browser half parses and registers its source", async () => {
  const script = templateFiles(await Deno.readTextFile(DOC)).get(
    "web/puppet.js",
  );
  assert(script);
  // The page's real sequence for a plugin script in <head>: it runs before
  // /js/avatar.js, with the document already "interactive" (a module script
  // never runs while the document is still loading) and no host API yet;
  // the API appears before DOMContentLoaded.
  const globe = globalThis as unknown as Record<string, unknown>;
  const names = ["window", "document", "PsycherosAvatar", "CanvasPuppet"];
  const saved = new Map(
    names.map((n) => [n, Object.getOwnPropertyDescriptor(globe, n)]),
  );
  type Registered = { id: string; impl: Record<string, unknown> };
  const captured: { value: Registered | null } = { value: null };
  const registered = () => captured.value;
  const onReady: Array<() => void> = [];
  globe.window = globe;
  globe.document = {
    readyState: "interactive",
    addEventListener: (_event: string, fire: () => void) => onReady.push(fire),
    getElementById: () => null,
  };
  try {
    // A syntax error throws here; a registration that is too early throws
    // here too (the host's API is not there yet).
    new Function(script)();
    assertEquals(registered(), null, "it waits for the host's API");
    // /js/avatar.js runs.
    globe.PsycherosAvatar = {
      registerSource: (id: string, impl: Record<string, unknown>) => {
        captured.value = { id, impl };
      },
    };
    for (const fire of onReady) fire();
    assertEquals(registered()?.id, ID);
    for (const name of ["mount", "settingsChanged", "setState", "unmount"]) {
      assertEquals(typeof registered()?.impl[name], "function", name);
    }
    const exposed = globe.CanvasPuppet as { upload?: unknown } | undefined;
    assertEquals(typeof exposed?.upload, "function");

    // A late load — the API already there — registers at once.
    captured.value = null;
    new Function(script)();
    assertEquals(
      registered()?.id,
      ID,
      "it registers at once when the host's API is already there",
    );
  } finally {
    for (const name of names) {
      const was = saved.get(name);
      if (was) Object.defineProperty(globe, name, was);
      else delete globe[name];
    }
  }
});

Deno.test("the template passes the checks a plugin author runs on it", async () => {
  const root = await Deno.makeTempDir({ prefix: "psycheros-pipeline-check-" });
  try {
    const paths = await install(
      templateFiles(await Deno.readTextFile(DOC)),
      root,
    );
    const run = (args: string[]) =>
      new Deno.Command("deno", { args, stdout: "piped", stderr: "piped" })
        .output();
    // Deno's own format, with none of this repository's settings: what an
    // author anywhere gets.
    const fmt = await run(["fmt", "--no-config", "--check", ...paths]);
    assertEquals(fmt.success, true, new TextDecoder().decode(fmt.stderr));
    // The daemon half, typed against the workspace's imports.
    const check = await run([
      "check",
      "--config",
      WORKSPACE_CONFIG,
      join(root, ".psycheros", "plugins", ID, "main.ts"),
    ]);
    const output = new TextDecoder().decode(check.stdout) +
      new TextDecoder().decode(check.stderr);
    assertEquals(check.success, true, output);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
