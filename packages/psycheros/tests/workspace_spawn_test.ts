/**
 * A session opened end to end against a stand-in OpenCode: what it is given
 * on 1 and on 2, and what the session keeps afterwards. OpenCode 2 changed the
 * command line — no `--dir`, the working directory is the project — and a
 * spawn site that still inherited the daemon's directory went unnoticed until
 * a real session ran in the wrong folder.
 */

import { Database } from "@db/sqlite";
import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import { WorkspaceSupervisor } from "../src/workspace/mod.ts";

/** What each version's step_finish carries. 2.0 has no `total`. */
const V1_STEP = {
  total: 900,
  input: 150,
  output: 20,
  reasoning: 30,
  cache: { read: 700, write: 0 },
};
const V2_STEP = {
  input: 150,
  output: 20,
  reasoning: 30,
  cache: { read: 700, write: 0 },
};

/** One event, as a single-quoted shell word: no escapes to get wrong. */
function event(type: string, part: Record<string, unknown>): string {
  return `'${JSON.stringify({ type, sessionID: "ses_standin", part })}'`;
}

/**
 * A stand-in for the OpenCode binary. `--version` answers `version`; anything
 * else is a run — it records its working directory and its arguments, then
 * prints the events of a two-step session.
 */
function standIn(
  version: string,
  step: Record<string, unknown>,
  record: string,
): string {
  const answer = event("text", { type: "text", text: "said done" });
  const toolStep = event("step_finish", {
    type: "step-finish",
    reason: "tool-calls",
    tokens: step,
  });
  const lastStep = event("step_finish", {
    type: "step-finish",
    reason: "stop",
    tokens: { total: 100, input: 100 },
  });
  return `#!/bin/sh
[ "$1" = "--version" ] && { echo "${version}"; exit 0; }
pwd > "${record}/cwd"
printf '%s\\n' "$@" > "${record}/args"
echo ${answer}
echo ${toolStep}
echo ${lastStep}
`;
}

const lines = (path: string) =>
  Deno.readTextFileSync(path).split("\n").filter((l) => l !== "");

/** A supervisor whose OpenCode is the stand-in, on an empty install. */
function standInEnv(version: string, step: Record<string, unknown>) {
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-ws-spawn-" });
  const dbPath = join(dir, "test.db");
  const raw = new Database(dbPath);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(dbPath);
  const record = join(dir, "record");
  Deno.mkdirSync(record);
  const binary = join(dir, "opencode");
  Deno.writeTextFileSync(binary, standIn(version, step, record));
  Deno.chmodSync(binary, 0o755);
  const supervisor = new WorkspaceSupervisor({
    workspaceRoot: join(dir, "workspace"),
    selfOrigin: "http://127.0.0.1:3000",
    db: client,
    projectRoot: dir,
    dataRoot: dir,
    entityName: "the entity",
    contextBlock: "",
    opencodePathOverride: binary,
  });
  return {
    client,
    record,
    open: () =>
      supervisor.openSession({
        mode: "sync",
        isolation: "feral",
        briefing: { goal: "say done" },
      }),
    cleanup: () => {
      supervisor.dispose();
      client.close();
      Deno.removeSync(dir, { recursive: true });
    },
  };
}

Deno.test("spawn on OpenCode 1: told its directory with --dir, and started in it", async () => {
  const env = standInEnv("1.18.8", V1_STEP);
  try {
    const { session, run } = await env.open();
    assertEquals(run.ok, true, run.error);
    const args = lines(join(env.record, "args"));
    assertEquals(args[0], "run");
    assertEquals(args.includes("--standalone"), false);
    assertEquals(args[args.indexOf("--dir") + 1], session.sandboxPath);
    assertEquals(lines(join(env.record, "cwd")), [session.sandboxPath]);
  } finally {
    env.cleanup();
  }
});

Deno.test("spawn on OpenCode 2: --standalone, no --dir, started in the sandbox", async () => {
  const env = standInEnv("opencode v2.4.1", V2_STEP);
  try {
    const { session, run } = await env.open();
    assertEquals(run.ok, true, run.error);
    const args = lines(join(env.record, "args"));
    assertEquals(args.includes("--standalone"), true, args.join(" "));
    assertEquals(args.includes("--dir"), false, args.join(" "));
    assertEquals(lines(join(env.record, "cwd")), [session.sandboxPath]);
    assertEquals(run.finalText, "said done");
  } finally {
    env.cleanup();
  }
});

Deno.test("after a sync session: the output is stored and every step's tokens count, on either version", async () => {
  const versions: Array<[string, Record<string, unknown>]> = [
    ["1.18.8", V1_STEP],
    ["opencode v2.4.1", V2_STEP],
  ];
  for (const [version, step] of versions) {
    const env = standInEnv(version, step);
    try {
      const { session, run } = await env.open();
      assertEquals(run.ok, true, run.error);
      // 900 — the total, or the parts added up — and 100.
      assertEquals(run.tokensUsed, 1000, version);
      const stored = env.client.getWorkspaceSession(session.id)!;
      assertEquals(stored.status, "complete", version);
      assertEquals(stored.summary, run.finalText, version);
      assertEquals(stored.tokenUsage, 1000, version);
    } finally {
      env.cleanup();
    }
  }
});
