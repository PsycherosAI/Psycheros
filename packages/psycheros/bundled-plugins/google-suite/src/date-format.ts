/**
 * Date formatting for plugin output — dates only, never relative words.
 *
 * Every schedule, task due, and event time the entity sees carries an
 * explicit weekday + calendar date in the display timezone. Relative
 * labels ("today", "tomorrow") are deliberately absent: past midnight a
 * bare relative word is ambiguous and the entity guesses wrong; a real
 * date never is. The situational-awareness `<t>` stanza already tells
 * the entity the current date, so anchoring is free.
 */

import { getDisplayTimezone } from "../../../src/pulse/timezone.ts";

export function displayTz(): string | undefined {
  return getDisplayTimezone();
}

/** "Fri Nov 21" — calendar-day label in the display timezone. */
export function formatDateLabel(d: Date): string {
  return d.toLocaleDateString("en-US", {
    ...(displayTz() ? { timeZone: displayTz() } : {}),
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** "Fri Nov 21, 3:00 PM" — date + time in the display timezone. */
export function formatDateTimeLabel(d: Date): string {
  return d.toLocaleString("en-US", {
    ...(displayTz() ? { timeZone: displayTz() } : {}),
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Time-only label in the display timezone (for sections that already
 * carry a date header). */
export function formatTimeLabel(d: Date): string {
  return d.toLocaleTimeString("en-US", {
    ...(displayTz() ? { timeZone: displayTz() } : {}),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Calendar-day label for a date-only string ("2026-11-21"). These parse
 * as UTC midnight; components are read in UTC so the label never shifts
 * a day in negative-offset timezones. */
export function dateOnlyLabel(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}
