/**
 * Wrap-around cron range tests.
 *
 * Overnight windows are written the Vixie way — `0 22-6 * * *` fires at
 * minute 0 of hours 22, 23, 0, 1, 2, 3, 4, 5, 6. The parser must accept
 * a range whose start exceeds its end instead of rejecting the field,
 * and must keep rejecting genuinely out-of-range values.
 */

import { assertEquals, assertThrows } from "@std/assert";
import { nextFireAtFromCron, parseCron } from "../src/scheduler/cron.ts";

function hours(cron: ReturnType<typeof parseCron>): number[] {
  return [...cron.hour.values].sort((a, b) => a - b);
}

Deno.test("wrap-around hour range expands across midnight", () => {
  assertEquals(hours(parseCron("0 22-6 * * *")), [0, 1, 2, 3, 4, 5, 6, 22, 23]);
});

Deno.test("wrap-around hour range with a step", () => {
  assertEquals(hours(parseCron("0 22-6/2 * * *")), [0, 2, 4, 6, 22]);
});

Deno.test("wrap-around day-of-month range", () => {
  const cron = parseCron("0 0 30-2 * *");
  assertEquals([...cron.dayOfMonth.values].sort((a, b) => a - b), [
    1,
    2,
    30,
    31,
  ]);
});

Deno.test("next fire of an overnight window is the right instant", () => {
  // After 06:01 Pacific on Nov 27, the next 22-6 window minute is 22:00
  // Pacific the same day — 06:00 UTC on Nov 28 (PST, UTC-8).
  const fire = nextFireAtFromCron(
    "0 22-6 * * *",
    new Date("2026-11-27T14:01:00Z"),
    "America/Los_Angeles",
  );
  assertEquals(fire, "2026-11-28T06:00:00.000Z");
});

Deno.test("wrap-around range still rejects out-of-range endpoints", () => {
  assertThrows(() => parseCron("0 25-6 * * *"), Error, "Out-of-range");
  assertThrows(() => parseCron("0 22-30 * * *"), Error, "Out-of-range");
});

Deno.test("ordinary ranges are untouched", () => {
  assertEquals(hours(parseCron("0 9-17 * * *")), [
    9,
    10,
    11,
    12,
    13,
    14,
    15,
    16,
    17,
  ]);
});
