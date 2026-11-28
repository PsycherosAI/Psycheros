/**
 * Spawning OpenCode across its 2.0 command-line change. A session on
 * OpenCode 2 died at spawn on `--dir`. Dropping the flag alone was worse in a
 * quieter way: the session then ran in the home directory, and its work could
 * move to a background service outside the sandbox and beyond a cancel. What
 * each version is spawned with, and what the sandbox is given for it.
 */

import { assertEquals } from "@std/assert";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import { buildBwrapArgv } from "../src/workspace/sandbox.ts";
import {
  buildOpenCodeRunArgs,
  invokeOpenCode,
  openCodeMajorVersion,
  openCodeRunBase,
  openCodeVersion,
} from "../src/workspace/supervisor.ts";

const runArgs = (opencodeMajor: number) =>
  buildOpenCodeRunArgs({
    agent: "psycheros-workspace",
    sandboxDir: "/sandbox",
    partyhard: false,
    message: "do the thing",
    model: "psycheros-forwarded/m",
    opencodeMajor,
  });

Deno.test("run args: OpenCode 1 is told the directory; OpenCode 2 keeps the run in this process tree and takes the working directory", () => {
  assertEquals(runArgs(1), [
    "run",
    "--format",
    "json",
    "--agent",
    "psycheros-workspace",
    "--dir",
    "/sandbox",
    "--model",
    "psycheros-forwarded/m",
    "do the thing",
  ]);
  assertEquals(runArgs(2), [
    "run",
    "--standalone",
    "--format",
    "json",
    "--agent",
    "psycheros-workspace",
    "--model",
    "psycheros-forwarded/m",
    "do the thing",
  ]);
  // Every run opens the same way, whatever follows it: a new session, a
  // --continue iteration, a resume.
  assertEquals(
    openCodeRunBase({ agent: "a", sandboxDir: "/s", opencodeMajor: 2 }),
    ["run", "--standalone", "--format", "json", "--agent", "a"],
  );
});

/** A stand-in OpenCode binary: prints `version` for --version, counts its runs. */
function fakeOpenCode(dir: string, version: string): string {
  const path = join(dir, `opencode-${crypto.randomUUID()}`);
  Deno.writeTextFileSync(
    path,
    `#!/bin/sh\necho 1 >> "${path}.runs"\necho "${version}"\n`,
  );
  Deno.chmodSync(path, 0o755);
  return path;
}

Deno.test("version: asked once per binary, and again only when the workspace tool asks fresh", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-oc-version-" });
  try {
    // The version as the binary prints it, for the status page.
    assertEquals(await openCodeVersion(fakeOpenCode(dir, "1.18.8")), "1.18.8");
    assertEquals(
      await openCodeVersion(fakeOpenCode(dir, "opencode v2.4.1")),
      "v2.4.1",
    );
    assertEquals(
      await openCodeVersion(fakeOpenCode(dir, "not a version")),
      undefined,
    );
    assertEquals(await openCodeVersion(join(dir, "missing")), undefined);

    assertEquals(await openCodeMajorVersion(fakeOpenCode(dir, "1.18.8")), 1);
    assertEquals(
      await openCodeMajorVersion(fakeOpenCode(dir, "opencode v2.4.1")),
      2,
    );
    assertEquals(
      await openCodeMajorVersion(fakeOpenCode(dir, "not a version")),
      undefined,
    );
    assertEquals(
      await openCodeMajorVersion(join(dir, "missing")),
      undefined,
    );

    // The status asks and asks again: run once.
    const counted = fakeOpenCode(dir, "v2.0.0");
    assertEquals(await openCodeMajorVersion(counted), 2);
    assertEquals(await openCodeMajorVersion(counted), 2);
    assertEquals(Deno.readTextFileSync(`${counted}.runs`).trim(), "1");

    // The status route's fetches arrive together on a burst of page swaps:
    // six at once still run the binary once.
    const burst = fakeOpenCode(dir, "opencode 1.18.8");
    assertEquals(
      await Promise.all(
        Array.from({ length: 6 }, () => openCodeVersion(burst)),
      ),
      Array.from({ length: 6 }, () => "1.18.8"),
    );
    assertEquals(Deno.readTextFileSync(`${burst}.runs`).trim(), "1");

    // A use of the workspace tool asks afresh (OpenCode may have changed
    // since); the status then reads that answer without asking again.
    assertEquals(await openCodeMajorVersion(counted, { fresh: true }), 2);
    const runs = () =>
      Deno.readTextFileSync(`${counted}.runs`).split("\n").filter(Boolean)
        .length;
    assertEquals(runs(), 2);
    assertEquals(await openCodeVersion(counted), "v2.0.0");
    assertEquals(runs(), 2);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

/** Every `[--bind|--ro-bind, source, destination]` in a bwrap argv. */
function binds(args: string[]): string[][] {
  return args.flatMap((arg, i) =>
    arg === "--bind" || arg === "--ro-bind"
      ? [[arg, args[i + 1], args[i + 2]]]
      : []
  );
}

Deno.test("sandbox: OpenCode 2's helper-binary cache is bound, and made first; nothing changes for OpenCode 1", () => {
  const home = Deno.makeTempDirSync({ prefix: "psycheros-oc-home-" });
  const previous = Deno.env.get("HOME");
  Deno.env.set("HOME", home);
  try {
    const input = {
      sandboxPath: join(home, "sbx"),
      projectRoot: join(home, "proj"),
      binary: "/bin/true",
      args: ["run"],
    };
    const cache = join(home, ".cache", "opencode");
    const v1 = buildBwrapArgv(input).args;
    assertEquals(existsSync(cache), false);
    assertEquals(binds(v1).some(([, src]) => src === cache), false);

    const v2 = buildBwrapArgv({ ...input, opencodeMajor: 2 }).args;
    assertEquals(existsSync(cache), true);
    assertEquals(
      binds(v2).some(([, src, dst]) => src === cache && dst === cache),
      true,
    );
    // That bind is the only difference.
    const at = v2.indexOf(cache);
    assertEquals(
      [...v2.slice(0, at - 1), ...v2.slice(at + 2)],
      v1,
    );
  } finally {
    if (previous === undefined) Deno.env.delete("HOME");
    else Deno.env.set("HOME", previous);
    Deno.removeSync(home, { recursive: true });
  }
});

Deno.test("spawn: the working directory is the one given, whatever the daemon's is", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-oc-cwd-" });
  try {
    const run = await invokeOpenCode(
      Deno.execPath(),
      [
        "eval",
        "--allow-read",
        `console.log(JSON.stringify({ type: "text", part: { text: Deno.cwd() } }))`,
      ],
      30_000,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      dir,
    );
    assertEquals(run.ok, true, run.error);
    assertEquals(run.finalText, dir);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
