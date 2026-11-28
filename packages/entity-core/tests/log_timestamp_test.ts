/**
 * Entity-core's log lines — every console method goes to stderr, stamped
 * and marked as this process's, because stdout is the MCP protocol channel.
 * No level tags: status lines go through console.error here too, so the
 * method isn't a verdict.
 */

import { assertEquals, assertMatch } from "@std/assert";
import {
  formatLogTimestamp,
  installLogTimestamps,
} from "../src/log-timestamp.ts";

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/;

/** The time at the front of a printed line (the first space-delimited token). */
const stampOf = (line: string) => line.split(" ")[0];

Deno.test("entity-core log stamp: local wall clock with its own UTC offset", () => {
  const local = new Date(2026, 10, 23, 14, 2, 11, 482);
  const offset = -local.getTimezoneOffset();
  const expected = `2026-11-23T14:02:11.482${offset < 0 ? "-" : "+"}${
    String(Math.abs(Math.trunc(offset / 60))).padStart(2, "0")
  }:${String(Math.abs(offset % 60)).padStart(2, "0")}`;
  assertEquals(formatLogTimestamp(local), expected);
});

Deno.test("entity-core log lines: every console method lands on stderr, stamped and marked", () => {
  const real = {
    log: console.log,
    info: console.info,
    debug: console.debug,
    warn: console.warn,
    error: console.error,
  };
  const stdout: unknown[][] = [];
  const stderr: unknown[][] = [];
  const out = (...args: unknown[]) => stdout.push(args);
  const err = (...args: unknown[]) => stderr.push(args);
  try {
    console.log = out;
    console.info = out;
    console.debug = out;
    console.warn = err;
    console.error = err;
    installLogTimestamps();

    console.error("Starting Entity Core with data directory: /tmp/x");
    console.log("[Snapshot] Created: self/core.md"); // was the protocol pipe
    console.info("[Graph] Extracted from m1: 3 nodes");
    console.debug("chatty library line");
    console.warn("[LLM] temperature stripped from request");
    console.error(new Error("locked"));
  } finally {
    Object.assign(console, real);
  }

  // Nothing at all reaches stdout.
  assertEquals(stdout, []);

  // One line per call, all through stderr.
  assertEquals(stderr.length, 6);
  for (const args of stderr) {
    assertMatch(stampOf(args[0] as string), STAMP);
    assertEquals((args[0] as string).split(" ")[1], "[entity-core]");
    // No level tags.
    assertEquals(/\s(WARN|ERR)\s/.test(args[0] as string), false);
  }

  const first = stderr[0];
  assertEquals(
    (first[0] as string).endsWith(
      " [entity-core] Starting Entity Core with data directory: /tmp/x",
    ),
    true,
  );
  assertEquals(first.length, 1);
  assertEquals(
    (stderr[1][0] as string).endsWith(
      "[entity-core] [Snapshot] Created: self/core.md",
    ),
    true,
  );

  // A line with no leading string keeps its own argument after the prefix.
  const last = stderr[5];
  assertEquals((last[0] as string).endsWith("[entity-core]"), true);
  assertEquals(last[1] instanceof Error, true);
});
