/**
 * Settle tests — full while sitting, continuous at the sitting's end,
 * easing to the after-calm cap and then away on the half-life; the
 * dose's mark lasts exactly as long as the settle takes to wear off.
 */

import { assertEquals } from "@std/assert";
import {
  DOSE_HOLD_MS,
  DOSE_MARK_MS,
  DOSE_WORN_OFF_LEVEL,
  SETTLE_AFTER_CAP,
  SETTLE_EASE_MS,
  SETTLE_HALF_LIFE_MS,
  settleAt,
  settleWearsOffAfter,
} from "../src/settle.ts";

const MIN = 60_000;
const T0 = 1_700_000_000_000;

Deno.test("settle: none when nothing was ever started", () => {
  assertEquals(settleAt(0, T0), 0);
});

Deno.test("settle: full while sitting, right up to the end", () => {
  const until = T0 + 20 * MIN;
  assertEquals(settleAt(until, T0), 1);
  assertEquals(settleAt(until, until - 1), 1);
});

Deno.test("settle: continuous at the end, then eases to the cap", () => {
  const until = T0 + 20 * MIN;
  assertEquals(settleAt(until, until), 1);
  const halfway = settleAt(until, until + SETTLE_EASE_MS / 2);
  assertEquals(Math.abs(halfway - 0.75) < 1e-9, true);
  const cap = settleAt(until, until + SETTLE_EASE_MS);
  assertEquals(Math.abs(cap - SETTLE_AFTER_CAP) < 1e-9, true);
});

Deno.test("settle: the after-calm halves per half-life and never runs deep", () => {
  const until = T0;
  const at = (ms: number) => settleAt(until, until + ms);
  assertEquals(
    Math.abs(at(SETTLE_EASE_MS + SETTLE_HALF_LIFE_MS) - 0.25) < 1e-9,
    true,
  );
  assertEquals(
    Math.abs(at(SETTLE_EASE_MS + 2 * SETTLE_HALF_LIFE_MS) - 0.125) < 1e-9,
    true,
  );
  for (let m = 0; m <= 60; m++) {
    const v = at(m * 10 * MIN);
    assertEquals(v >= 0 && v <= 1, true);
  }
});

Deno.test("settle: a long-gone sitting is fully worn off", () => {
  assertEquals(settleAt(T0, T0 + 48 * 3_600_000) < 1e-5, true);
});

Deno.test("settle: the worn-off level and the dose's mark agree", () => {
  const wearOff = settleWearsOffAfter(DOSE_WORN_OFF_LEVEL);
  assertEquals(
    Math.abs(
      settleAt(T0, T0 + wearOff) - DOSE_WORN_OFF_LEVEL,
    ) < 1e-9,
    true,
  );
  assertEquals(DOSE_MARK_MS, DOSE_HOLD_MS + wearOff);
});
