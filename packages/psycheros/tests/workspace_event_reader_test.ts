/**
 * Workspace event reader — a stream read can end in the middle of a line.
 * An event split across two reads must still arrive whole, and a stream
 * that ends without a trailing newline must not lose its last line.
 */

import { assertEquals } from "@std/assert";
import {
  createLineBuffer,
  invokeOpenCode,
} from "../src/workspace/supervisor.ts";

Deno.test("line buffer: carries a partial line until its newline arrives", () => {
  const lines = createLineBuffer();
  assertEquals(lines.push('{"type":"te'), []);
  assertEquals(lines.push('xt"}\n{"ty'), ['{"type":"text"}']);
  assertEquals(lines.push('pe":"done"}\n'), ['{"type":"done"}']);
  assertEquals(lines.flush(), []);
});

Deno.test("line buffer: several lines in one read, and a tail at the end", () => {
  const lines = createLineBuffer();
  assertEquals(lines.push("a\nb\n\nc"), ["a", "b", ""]);
  assertEquals(lines.push(""), []);
  assertEquals(lines.flush(), ["c"]);
  assertEquals(lines.flush(), []);
});

/** A deno child that writes exactly what `body` says to stdout. */
function childWriting(body: string) {
  return invokeOpenCode(Deno.execPath(), ["eval", body], 30_000);
}

Deno.test("event reader: an event split across two reads arrives whole", async () => {
  // One JSON event far larger than a pipe read, emitted in two halves
  // with a pause between — the read boundary lands mid-line.
  const run = await childWriting(`
    const line = JSON.stringify({ type: "text", part: { text: "x".repeat(90000) } });
    const bytes = new TextEncoder().encode(line + "\\n");
    const half = Math.floor(bytes.length / 2);
    await Deno.stdout.write(bytes.subarray(0, half));
    await new Promise((r) => setTimeout(r, 100));
    await Deno.stdout.write(bytes.subarray(half));
  `);
  assertEquals(run.ok, true, run.error);
  assertEquals(run.rawEvents.length, 1);
  const first = run.rawEvents[0] as unknown as { part: { text: string } };
  assertEquals(first.part.text.length, 90_000);
  assertEquals(run.finalText?.length, 90_000);
});

Deno.test("event reader: a last line with no trailing newline is not lost", async () => {
  const run = await childWriting(`
    const enc = new TextEncoder();
    await Deno.stdout.write(enc.encode('{"type":"text","part":{"text":"first"}}\\n'));
    await Deno.stdout.write(enc.encode('{"type":"text","part":{"text":"tail"}}'));
  `);
  assertEquals(run.ok, true, run.error);
  assertEquals(run.rawEvents.length, 2);
  // finalText prefers the LONGEST text event, so read the tail off the
  // captured events rather than off finalText.
  const tail = run.rawEvents[1] as unknown as { part: { text: string } };
  assertEquals(tail.part.text, "tail");
});
