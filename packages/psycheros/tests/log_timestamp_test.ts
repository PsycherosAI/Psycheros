/**
 * Logger console-stamp tests — every line the daemon prints starts with
 * a sortable local timestamp, warnings and errors carry their tag, the
 * ring buffer keeps the bare message, and the level floor still drops a
 * line before it prints.
 */

import { assert, assertEquals, assertMatch } from "@std/assert";
import {
  formatLogTimestamp,
  initLogCapture,
  queryLogs,
} from "../src/server/logger.ts";

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/;

/** The time at the front of a printed line (the first space-delimited token). */
const stampOf = (line: string) => line.split(" ")[0];

Deno.test("log stamp: local wall clock with its own UTC offset", () => {
  const local = new Date(2026, 10, 23, 14, 2, 11, 482);
  const offset = -local.getTimezoneOffset();
  const expected = `2026-11-23T14:02:11.482${offset < 0 ? "-" : "+"}${
    String(Math.abs(Math.trunc(offset / 60))).padStart(2, "0")
  }:${String(Math.abs(offset % 60)).padStart(2, "0")}`;
  assertEquals(formatLogTimestamp(local), expected);
});

Deno.test("log stamp: single-digit fields are padded", () => {
  const local = new Date(2026, 0, 3, 4, 5, 6, 7);
  assert(formatLogTimestamp(local).startsWith("2026-01-03T04:05:06.007"));
});

Deno.test("log stamp: console lines are stamped, the ring buffer is not", () => {
  const real = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  const printed: Array<{ level: string; args: unknown[] }> = [];
  const capture = (level: string) => (...args: unknown[]) => {
    printed.push({ level, args });
  };
  try {
    console.log = capture("info");
    console.info = capture("info");
    console.warn = capture("warn");
    console.error = capture("error");
    console.debug = capture("debug");
    initLogCapture();

    console.log("[Test] hello", { a: 1 });
    console.warn("[Test] careful");
    console.error("[Test] broke", new Error("x"));
    console.debug("[Test] noisy"); // below the default floor
    console.log(42);
  } finally {
    Object.assign(console, real);
  }

  // debug never reached the console: the floor drops it before printing.
  assertEquals(printed.map((p) => p.level), ["info", "warn", "error", "info"]);

  const first = printed[0].args;
  assertMatch(stampOf(first[0] as string), STAMP);
  assertEquals((first[0] as string).endsWith(" [Test] hello"), true);
  assertEquals(first.length, 2);
  assertEquals(first[1], { a: 1 });

  assertMatch(printed[1].args[0] as string, /\[Test\] careful$/);
  assertEquals(
    (printed[1].args[0] as string).includes(" WARN [Test] careful"),
    true,
  );

  const errorArgs = printed[2].args;
  assertEquals((errorArgs[0] as string).endsWith(" ERR [Test] broke"), true);
  assertEquals(errorArgs[1] instanceof Error, true);

  // A line with no leading string keeps its own argument after the stamp.
  assertEquals(printed[3].args.length, 2);
  assertMatch(stampOf(printed[3].args[0] as string), STAMP);
  assertEquals(printed[3].args[1], 42);

  // The admin log viewer's entries carry the bare message.
  const hello = queryLogs({ component: "Test" }).find((e) =>
    e.message === "hello { a: 1 }"
  );
  assert(hello);
  assertEquals(hello.level, "info");
  assertEquals(
    queryLogs({ component: "Test" }).some((e) => STAMP.test(e.message)),
    false,
  );
});
