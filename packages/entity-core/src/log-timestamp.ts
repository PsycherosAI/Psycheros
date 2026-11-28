/**
 * Log lines — stamped and marked, and never on stdout.
 *
 * stdout is the MCP protocol channel. In the server process every console
 * method is redirected to stderr: a line logged by my own code or by a
 * library would otherwise be read by my harness as a malformed message,
 * and never seen by anyone.
 *
 * Each line carries the time and a marker naming this process. My stderr is
 * inherited into my harness's log, so that is what keeps the two processes
 * readable in order and apart. No level tags: I print status through
 * console.error too, so the method a line used is not a verdict.
 *
 * The harness's `server/logger.ts` carries the same timestamp formatter —
 * keep the two identical.
 */

/** Names this process on every line, inside my harness's log. */
const PROCESS_TAG = "[entity-core]";

/**
 * A local wall-clock ISO 8601 stamp with its UTC offset
 * (`2026-11-23T14:02:11.482-08:00`). Time first and fixed-width, so lines
 * sort chronologically as plain text; the offset converts to the UTC the
 * database stores.
 */
export function formatLogTimestamp(date: Date = new Date()): string {
  const pad = (n: number, width = 2) =>
    String(Math.abs(n)).padStart(width, "0");
  const offset = -date.getTimezoneOffset();
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${
    pad(date.getDate())
  }T${pad(date.getHours())}:${pad(date.getMinutes())}:${
    pad(date.getSeconds())
  }.${pad(date.getMilliseconds(), 3)}${offset < 0 ? "-" : "+"}${
    pad(Math.trunc(Math.abs(offset) / 60))
  }:${pad(Math.abs(offset) % 60)}`;
}

/**
 * What a line prints with: the stamp and the marker ahead of the message.
 * The prefix merges into a leading string so the message prints exactly as
 * it did; anything else keeps its own argument.
 */
function stamped(args: unknown[]): unknown[] {
  const prefix = `${formatLogTimestamp()} ${PROCESS_TAG}`;
  const [first, ...rest] = args;
  return typeof first === "string"
    ? [`${prefix} ${first}`, ...rest]
    : [prefix, ...args];
}

/** Send every console method to stderr, stamped and marked. */
export function installLogTimestamps(): void {
  const toStderr = console.error;
  const write = (...args: unknown[]) => toStderr.apply(console, stamped(args));
  console.log = write;
  console.info = write;
  console.debug = write;
  console.warn = write;
  console.error = write;
}
