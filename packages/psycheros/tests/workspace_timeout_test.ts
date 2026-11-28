/**
 * invokeOpenCode's timeout — the cap, the hold, the kill. The cap exists for
 * work that stops; it must not kill a step that spent its whole clock waiting
 * on a decision, and it must still kill everything else.
 */

import { assertEquals } from "@std/assert";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import {
  APPROVAL_LIFETIME_MS,
  getApprovalQueue,
} from "../src/workspace/approval-queue.ts";
import {
  approvalHold,
  invokeOpenCode,
  type OpenCodeRunHold,
} from "../src/workspace/supervisor.ts";

/** Long enough to outrun a spawn, short enough to keep the tests quick. */
const CAP_MS = 500;

const SAYS_DONE =
  `console.log(JSON.stringify({ type: "text", part: { text: "done" } }));`;

const NEVER_FINISHES = `await new Promise((r) => setTimeout(r, 120_000));`;

/** Ignores SIGTERM, as a hung runtime sometimes does — only SIGKILL ends it. */
const IGNORES_SIGTERM =
  `Deno.addSignalListener("SIGTERM", () => {});\n${NEVER_FINISHES}`;

/** The wait, as the timeout error names it. */
const AFTER_A_DECISION =
  /^Timed out after 500ms \(after \d+ms waiting on a decision\)$/;

/** An OpenCode stand-in. */
function run(body: string, hold?: OpenCodeRunHold) {
  return invokeOpenCode(
    Deno.execPath(),
    ["eval", "--allow-read", body],
    CAP_MS,
    undefined,
    undefined,
    undefined,
    undefined,
    hold,
  );
}

/** Waits for `path` to exist, then runs `then`. */
function waitsFor(path: string, then: string) {
  return `
    for (;;) {
      try { Deno.statSync("${path}"); break; } catch {
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    ${then}
  `;
}

/**
 * A user's decision and the clock starting over, as files the child can see:
 * the decision lands from the test, the restart from the hold's release.
 */
function stage() {
  const dir = Deno.makeTempDirSync({ prefix: "psycheros-ws-timeout-" });
  const decide = join(dir, "decide");
  const go = join(dir, "go");
  let releases = 0;
  const hold: OpenCodeRunHold = {
    isWaiting: () => !existsSync(decide),
    maxHoldMs: 60_000,
    onReleased: () => {
      releases++;
      Deno.writeTextFileSync(go, "");
    },
  };
  return {
    hold,
    go,
    /** Lands after the cap has run out, before the hold's first re-check. */
    decideLater: () =>
      setTimeout(() => Deno.writeTextFileSync(decide, ""), 1_000),
    releases: () => releases,
    cleanup: () => Deno.removeSync(dir, { recursive: true }),
  };
}

Deno.test("timeout hold: a run blocked on the user outlives its cap and finishes", async () => {
  const s = stage();
  try {
    const decideLater = s.decideLater();
    const result = await run(waitsFor(s.go, SAYS_DONE), s.hold);
    clearTimeout(decideLater);

    assertEquals(result.ok, true, result.error);
    assertEquals(result.finalText, "done");
    assertEquals(
      s.releases(),
      1,
      "the clock starts over once the block clears",
    );
  } finally {
    s.cleanup();
  }
});

Deno.test("timeout hold: a run that hangs after its block clears is killed by the fresh clock", async () => {
  const s = stage();
  try {
    const decideLater = s.decideLater();
    const started = Date.now();
    const result = await run(waitsFor(s.go, NEVER_FINISHES), s.hold);
    clearTimeout(decideLater);
    const elapsed = Date.now() - started;

    assertEquals(result.ok, false);
    assertEquals(AFTER_A_DECISION.test(result.error ?? ""), true, result.error);
    // The cap, then about a second held, then the WHOLE cap again.
    assertEquals(elapsed >= 2_000, true, `killed after ${elapsed}ms`);
    assertEquals(s.releases(), 1);
  } finally {
    s.cleanup();
  }
});

Deno.test("timeout hold: a run that exits while held returns its own result", async () => {
  let releases = 0;
  const hold: OpenCodeRunHold = {
    isWaiting: () => true,
    maxHoldMs: 60_000,
    onReleased: () => {
      releases++;
    },
  };
  const result = await run(
    `await new Promise((r) => setTimeout(r, 750));\n${SAYS_DONE}`,
    hold,
  );

  assertEquals(result.ok, true, result.error);
  assertEquals(result.finalText, "done");
  assertEquals(releases, 0, "the block never cleared");
});

Deno.test("timeout hold: a hold that outlasts its ceiling is a hang", async () => {
  const hold: OpenCodeRunHold = { isWaiting: () => true, maxHoldMs: 1_200 };
  const started = Date.now();
  const result = await run(NEVER_FINISHES, hold);
  const elapsed = Date.now() - started;

  assertEquals(result.ok, false);
  assertEquals(AFTER_A_DECISION.test(result.error ?? ""), true, result.error);
  // Held through a first re-check at ~1000ms, killed by the second.
  assertEquals(elapsed >= 2_500, true, `killed after ${elapsed}ms`);
});

Deno.test("the cap: a run that was never blocked is killed, and reported at once", async () => {
  let releases = 0;
  const hold: OpenCodeRunHold = {
    isWaiting: () => false,
    maxHoldMs: 60_000,
    onReleased: () => {
      releases++;
    },
  };
  const started = Date.now();
  const result = await run(NEVER_FINISHES, hold);
  const elapsed = Date.now() - started;

  assertEquals(result.ok, false);
  assertEquals(
    result.error?.startsWith("Timed out after 500ms"),
    true,
    result.error,
  );
  // The child died on SIGTERM: no fixed grace on top of the cap.
  assertEquals(elapsed < 4_000, true, `reported after ${elapsed}ms`);
  assertEquals(releases, 0);
});

Deno.test("the cap: a run that ignores SIGTERM is killed anyway", {
  // On Windows a child cannot catch SIGTERM — there is nothing to ignore.
  ignore: Deno.build.os === "windows",
}, async () => {
  const started = Date.now();
  const result = await run(IGNORES_SIGTERM);
  const elapsed = Date.now() - started;

  assertEquals(result.ok, false);
  assertEquals(
    result.error?.startsWith("Timed out after 500ms"),
    true,
    result.error,
  );
  assertEquals(elapsed >= 5_000, true, `SIGTERM given ${elapsed}ms`);
  assertEquals(elapsed < 15_000, true, `SIGKILLed after ${elapsed}ms`);
});

Deno.test("approval hold: waits on the session's pending approvals, for no longer than an approval lives", () => {
  const sessionId = `hold-${crypto.randomUUID()}`;
  const hold = approvalHold(sessionId);
  assertEquals(hold.isWaiting(), false);
  assertEquals(hold.maxHoldMs, APPROVAL_LIFETIME_MS);

  const queue = getApprovalQueue();
  const proposal = queue.enqueue({
    sessionId,
    conversationId: "c",
    originConversationId: null,
    type: "message",
    targetId: "m1",
    justification: "test",
    changes: { delete: true },
  });
  assertEquals(hold.isWaiting(), true);

  queue.deny(proposal.id, "user");
  assertEquals(hold.isWaiting(), false);
  // No supervisor is running here — the release hook is a no-op, not a throw.
  hold.onReleased?.();
});
