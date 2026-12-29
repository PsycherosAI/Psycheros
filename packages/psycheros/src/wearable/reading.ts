/**
 * One reading, whatever stream it came from.
 *
 * Six stream types have shapes known by name (see types.ts); any other
 * arrives as it is. These helpers treat both alike: what counts as a reading,
 * what its value is, and what a stream may be called.
 */

import type { StreamReading } from "./types.ts";

/** Where the value of a reading is not: the two fields every reading carries. */
const BOOKKEEPING = new Set(["type", "timestamp"]);

/**
 * A stream type becomes a key in the cache, a name on a device profile and —
 * until a person names it otherwise — an XML tag. So it has to be a short
 * plain word, and never a name every object already has.
 */
export function isStreamId(type: unknown): type is string {
  return typeof type === "string" &&
    /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/.test(type) &&
    !(type in {});
}

/** Whether something off the wire is a reading at all. */
export function isReading(value: unknown): value is StreamReading {
  if (typeof value !== "object" || value === null) return false;
  const reading = value as Record<string, unknown>;
  return isStreamId(reading.type) && typeof reading.timestamp === "number";
}

/** What a reading says, minus the two fields every reading carries. */
export function valueFields(
  reading: StreamReading,
): Array<[string, unknown]> {
  return Object.entries(reading).filter(([field, value]) =>
    !BOOKKEEPING.has(field) && value !== undefined
  );
}

/**
 * The one value a reading carries, when it carries exactly one and it is a
 * number or a word — what a rule can compare. Undefined otherwise.
 */
export function singleValue(
  reading: StreamReading,
): number | string | undefined {
  const fields = valueFields(reading);
  if (fields.length !== 1) return undefined;
  const value = fields[0][1];
  return typeof value === "number" || typeof value === "string"
    ? value
    : undefined;
}

/** A value as it reads on one line. */
export function showValue(value: unknown): string {
  return typeof value === "object" && value !== null
    ? JSON.stringify(value)
    : String(value);
}

/** One line, control characters gone, no longer than `maxChars`. */
export function oneLine(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars)
    .trimEnd();
}

/** A stream id as a person would read it: "heart_rate" → "Heart rate". */
export function humanizeStreamId(streamId: string): string {
  const words = streamId.replace(/[_\s-]+/g, " ").trim();
  const name = words.charAt(0).toUpperCase() + words.slice(1);
  return name || streamId;
}

/**
 * The XML tag a stream gets until a person names it otherwise: its id,
 * lowered, with anything a tag name cannot hold replaced.
 */
export function tagForStreamId(streamId: string): string {
  const tag = streamId.toLowerCase().replace(/[^a-z0-9_.-]/g, "_");
  return /^[a-z_]/.test(tag) ? tag : `_${tag}`;
}
