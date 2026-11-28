/**
 * control_lovense function vocabulary — validation, combined-action
 * building, and the stroke range rules.
 *
 * Wire shapes verified live against Lovense Game Mode (2026-11-20):
 * comma-combined actions ("Vibrate:4,Oscillate:6"), Oscillate, the `o`
 * pattern letter, and multi-toy arrays all accepted by current firmware.
 */

import { assertEquals, assertThrows } from "@std/assert";
import {
  buildFunctionAction,
  describeSpeeds,
  validateSpeeds,
} from "../src/tools/control-lovense.ts";

Deno.test({
  name: "combined speeds build one comma-joined action",
  fn() {
    const entries = validateSpeeds({ vibrate: 8, oscillate: 5 });
    assertEquals(buildFunctionAction(entries), "Vibrate:8,Oscillate:5");
    assertEquals(describeSpeeds(entries), "vibrate 8/20 + oscillate 5/20");
  },
});

Deno.test({
  name: "channel functions map to numbered Vibrate actions",
  fn() {
    const entries = validateSpeeds({ vibrate2: 5 });
    assertEquals(buildFunctionAction(entries), "Vibrate2:5");
  },
});

Deno.test({
  name: "numeric strings are coerced, intensities rounded",
  fn() {
    const entries = validateSpeeds({ vibrate: "12" });
    assertEquals(buildFunctionAction(entries), "Vibrate:12");
  },
});

Deno.test({
  name: "out-of-range and unknown functions throw model-friendly errors",
  fn() {
    assertThrows(() => validateSpeeds({ vibrate: 25 }), Error, "0-20");
    assertThrows(
      () => validateSpeeds({ wobble: 5 }),
      Error,
      "Unknown function",
    );
  },
});

Deno.test({
  name: "stroke: range string, must ride with thrusting, spread >= 20",
  fn() {
    // Valid: range + thrusting co-command.
    const entries = validateSpeeds({ thrusting: 10, stroke: "0-40" });
    assertEquals(buildFunctionAction(entries), "Thrusting:10,Stroke:0-40");

    // Alone → refused (Lovense would silently ignore it).
    assertThrows(
      () => validateSpeeds({ stroke: "0-40" }),
      Error,
      "include thrusting",
    );
    // Spread under 20 → refused (docs: ignored otherwise).
    assertThrows(
      () => validateSpeeds({ thrusting: 10, stroke: "10-25" }),
      Error,
      "spread of at least 20",
    );
    // Malformed / inverted ranges.
    assertThrows(() => validateSpeeds({ thrusting: 10, stroke: 40 }));
    assertThrows(() => validateSpeeds({ thrusting: 10, stroke: "40-0" }));
  },
});
