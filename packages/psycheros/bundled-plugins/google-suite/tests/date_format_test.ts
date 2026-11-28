/**
 * Date-format helper tests — the no-relative-words rule for plugin output.
 *
 * Every label is weekday + calendar date in the DISPLAY timezone. The
 * cross-midnight case is the load-bearing one: the same instant must land
 * on different calendar days for different display zones, and date-only
 * strings must never shift a day in negative-offset zones.
 */

import { assertEquals } from "@std/assert";
import {
  dateOnlyLabel,
  formatDateLabel,
  formatDateTimeLabel,
} from "../src/date-format.ts";

Deno.test("formatDateLabel: same instant, different display zones", () => {
  const instant = new Date("2026-11-21T20:00:00Z"); // Sat Nov 21 20:00 UTC

  Deno.env.set("PSYCHEROS_DISPLAY_TZ", "America/Los_Angeles");
  assertEquals(formatDateLabel(instant), "Sat, Nov 21"); // 12:00 PST Sat

  Deno.env.set("PSYCHEROS_DISPLAY_TZ", "Australia/Brisbane");
  assertEquals(formatDateLabel(instant), "Sun, Nov 22"); // 06:00 AEST Sun

  Deno.env.delete("PSYCHEROS_DISPLAY_TZ");
});

Deno.test("formatDateTimeLabel: weekday + date + time in display zone", () => {
  const instant = new Date("2026-11-21T20:00:00Z");
  Deno.env.set("PSYCHEROS_DISPLAY_TZ", "America/Los_Angeles");
  const label = formatDateTimeLabel(instant);
  assertEquals(label.startsWith("Sat, Nov 21"), true);
  assertEquals(label.includes("12:00"), true);

  Deno.env.set("PSYCHEROS_DISPLAY_TZ", "Australia/Brisbane");
  assertEquals(formatDateTimeLabel(instant).startsWith("Sun, Nov 22"), true);

  Deno.env.delete("PSYCHEROS_DISPLAY_TZ");
});

Deno.test("dateOnlyLabel: never shifts a day across timezones", () => {
  // Date-only strings are UTC-midnight anchored by convention; the label
  // reads UTC components regardless of the display zone.
  Deno.env.set("PSYCHEROS_DISPLAY_TZ", "America/Los_Angeles");
  assertEquals(dateOnlyLabel("2026-11-21"), "Sat, Nov 21");

  Deno.env.set("PSYCHEROS_DISPLAY_TZ", "Australia/Brisbane");
  assertEquals(dateOnlyLabel("2026-11-21"), "Sat, Nov 21");

  // Malformed input passes through untouched.
  assertEquals(dateOnlyLabel("not-a-date"), "not-a-date");
  Deno.env.delete("PSYCHEROS_DISPLAY_TZ");
});
