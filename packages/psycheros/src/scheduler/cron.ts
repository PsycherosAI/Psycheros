/**
 * Cron Expression Evaluation
 *
 * Computes the next fire time for a standard 5-field cron expression
 * (minute, hour, day-of-month, month, day-of-week) in UTC — or, when a
 * timezone is given, in that timezone's local wall-clock. Local
 * evaluation asks the timezone database "what instant is 9:00 local
 * tomorrow?", so daylight-saving transitions (and zones that never
 * observe them) are handled by construction — the model every cron
 * daemon and calendar system uses. Schedules without a timezone keep
 * the legacy UTC semantics.
 *
 * I support: wildcards (`*`), numbers (`5`), ranges (`1-5`),
 * wrap-around ranges (`22-6` runs 10pm through 6am), step values
 * (`* /5`, `0-30/5`), and lists (`1,3,5`).
 *
 * Day-of-month and day-of-week combine with OR semantics when neither is `*`,
 * matching Vixie cron behaviour.
 *
 * @module
 */

interface ParsedField {
  values: Set<number>;
}

interface ParsedCron {
  minute: ParsedField;
  hour: ParsedField;
  dayOfMonth: ParsedField;
  month: ParsedField;
  dayOfWeek: ParsedField;
  /** True when both DoM and DoW are constrained — fire if EITHER matches. */
  domDowOr: boolean;
}

const FIELD_RANGES: Array<[number, number]> = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day-of-month
  [1, 12], // month
  [0, 6], // day-of-week (0 = Sunday; we also accept 7 as Sunday)
];

function parseField(spec: string, min: number, max: number): ParsedField {
  const values = new Set<number>();
  for (const part of spec.split(",")) {
    let range = part;
    let step = 1;
    const slashIdx = part.indexOf("/");
    if (slashIdx >= 0) {
      range = part.slice(0, slashIdx);
      step = parseInt(part.slice(slashIdx + 1), 10);
      if (!Number.isFinite(step) || step <= 0) {
        throw new Error(`Invalid step in cron field: ${part}`);
      }
    }
    let lo: number;
    let hi: number;
    if (range === "*" || range === "") {
      lo = min;
      hi = max;
    } else if (range.includes("-")) {
      const [a, b] = range.split("-").map((s) => parseInt(s, 10));
      if (!Number.isFinite(a) || !Number.isFinite(b)) {
        throw new Error(`Invalid range in cron field: ${part}`);
      }
      lo = a;
      hi = b;
    } else {
      const n = parseInt(range, 10);
      if (!Number.isFinite(n)) {
        throw new Error(`Invalid value in cron field: ${part}`);
      }
      lo = n;
      hi = n;
    }
    // Day-of-week field accepts 7 as Sunday — normalize to 0.
    if (max === 6) {
      if (lo === 7) lo = 0;
      if (hi === 7) hi = 0;
    }
    // A range that wraps (start > end) is validated in the wrap direction:
    // 25-6 wraps from a nonexistent hour, so it still throws.
    const outOfRange = lo > hi ? lo > max || hi < min : lo < min || hi > max;
    if (outOfRange) {
      throw new Error(
        `Out-of-range value in cron field: ${part} (allowed ${min}-${max})`,
      );
    }
    if (lo > hi) {
      // Wrap-around range (Vixie-style): 22-6 in the hour field means
      // 22..max and then min..6, so overnight windows like "0 22-6 * * *"
      // stay expressible in one field.
      for (let v = lo; v <= max; v += step) values.add(v);
      for (let v = min; v <= hi; v += step) values.add(v);
    } else {
      for (let v = lo; v <= hi; v += step) values.add(v);
    }
  }
  return { values };
}

/**
 * Parse a 5-field cron expression. Throws on malformed input.
 */
export function parseCron(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      `Cron expression must have 5 fields (got ${fields.length}): ${expr}`,
    );
  }
  const parsed = fields.map((f, i) =>
    parseField(f, FIELD_RANGES[i][0], FIELD_RANGES[i][1])
  );
  return {
    minute: parsed[0],
    hour: parsed[1],
    dayOfMonth: parsed[2],
    month: parsed[3],
    dayOfWeek: parsed[4],
    // Vixie-cron rule: if EITHER DoM or DoW is restricted (not `*`), the
    // restricted one is OR-combined with the other. If both are `*`, neither
    // restricts. We detect "restricted" by comparing to the full range.
    domDowOr: parsed[2].values.size < 31 && parsed[4].values.size < 7,
  };
}

/**
 * Compute the next fire time strictly after `after`.
 * Returns an ISO 8601 timestamp.
 *
 * Without `timezone`, the expression is UTC (legacy semantics). With an
 * IANA timezone, the expression is that zone's local wall-clock and the
 * returned instant is the correct UTC moment for that wall-clock time —
 * the offset is looked up at the candidate instant, so DST transitions
 * are correct by construction.
 *
 * Searches forward up to four years; throws if no match (which only
 * happens for nonsensical expressions like `0 0 31 2 *`).
 */
export function nextFireAtFromCron(
  expr: string,
  after: Date,
  timezone?: string,
): string {
  const cron = parseCron(expr);
  return timezone
    ? nextLocalFire(cron, expr, after, timezone)
    : nextUtcFire(cron, expr, after);
}

function nextUtcFire(
  cron: ParsedCron,
  expr: string,
  after: Date,
): string {
  // Start at the next whole minute after `after`. Cron only resolves to
  // minute granularity, so we floor and add one minute.
  const start = new Date(
    Date.UTC(
      after.getUTCFullYear(),
      after.getUTCMonth(),
      after.getUTCDate(),
      after.getUTCHours(),
      after.getUTCMinutes() + 1,
      0,
      0,
    ),
  );

  // Bound the search to four years. Cron expressions like `0 0 29 2 *`
  // (Feb 29) need up to ~4 years to find a leap day; nothing legitimate
  // needs more.
  const limit = new Date(start.getTime() + 4 * 366 * 86400_000);

  const candidate = new Date(start.getTime());
  while (candidate.getTime() <= limit.getTime()) {
    const minute = candidate.getUTCMinutes();
    const hour = candidate.getUTCHours();
    const dom = candidate.getUTCDate();
    const month = candidate.getUTCMonth() + 1;
    const dow = candidate.getUTCDay();

    const monthOk = cron.month.values.has(month);
    if (!monthOk) {
      // Skip to the 1st of next month at 00:00.
      candidate.setUTCMonth(candidate.getUTCMonth() + 1, 1);
      candidate.setUTCHours(0, 0, 0, 0);
      continue;
    }

    let dateOk: boolean;
    if (cron.domDowOr) {
      dateOk = cron.dayOfMonth.values.has(dom) ||
        cron.dayOfWeek.values.has(dow);
    } else {
      dateOk = cron.dayOfMonth.values.has(dom) &&
        cron.dayOfWeek.values.has(dow);
    }
    if (!dateOk) {
      candidate.setUTCDate(candidate.getUTCDate() + 1);
      candidate.setUTCHours(0, 0, 0, 0);
      continue;
    }

    if (!cron.hour.values.has(hour)) {
      candidate.setUTCHours(candidate.getUTCHours() + 1, 0, 0, 0);
      continue;
    }

    if (!cron.minute.values.has(minute)) {
      candidate.setUTCMinutes(candidate.getUTCMinutes() + 1, 0, 0);
      continue;
    }

    return candidate.toISOString();
  }

  throw new Error(
    `Cron expression "${expr}" has no fire time in the next four years`,
  );
}

// ---------------------------------------------------------------------------
// Timezone-aware evaluation
// ---------------------------------------------------------------------------

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** `UTC − local` offset in minutes for `timezone` at `date` (positive →
 * local is behind UTC). Mirrors the helper in pulse/timezone.ts; kept
 * local so the scheduler never imports from pulse. */
function tzOffsetMinutes(timezone: string, date: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    timeZoneName: "shortOffset",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(date);
  const tzValue = parts.find((p) => p.type === "timeZoneName")?.value;
  if (!tzValue || tzValue === "GMT" || tzValue === "UTC") return 0;
  const match = tzValue.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!match) return 0;
  // Invert: "GMT-7" means local is 7h behind UTC → UTC−local = +420.
  const sign = match[1] === "+" ? -1 : 1;
  const hours = parseInt(match[2], 10);
  const minutes = match[3] ? parseInt(match[3], 10) : 0;
  return sign * (hours * 60 + minutes);
}

/** The UTC instant of a local wall-clock time in `timezone`. Two-pass
 * refinement so a candidate sitting on a transition boundary resolves
 * with the post-transition offset. */
function localToInstant(
  timezone: string,
  year: number,
  month: number, // 1-12
  day: number,
  hour: number,
  minute: number,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const pass1 = guess + tzOffsetMinutes(timezone, new Date(guess)) * 60_000;
  const pass2 = guess + tzOffsetMinutes(timezone, new Date(pass1)) * 60_000;
  return new Date(pass2);
}

/**
 * Timezone-aware walk. Day-shaped hops between candidate local days;
 * minute-scan within a matching local day. A local day is scanned from
 * its start to the next local midnight (up to 26h during fall-back), so
 * every existing wall-clock minute in it is considered exactly once.
 */
function nextLocalFire(
  cron: ParsedCron,
  expr: string,
  after: Date,
  timezone: string,
): string {
  const dateFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });
  const timeFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  const localDate = (t: Date) => {
    const parts = dateFmt.formatToParts(t);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? "";
    return {
      year: parseInt(get("year"), 10),
      month: parseInt(get("month"), 10),
      day: parseInt(get("day"), 10),
      dow: WEEKDAYS[get("weekday")] ?? 0,
    };
  };
  const localTime = (t: Date) => {
    const parts = timeFmt.formatToParts(t);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? "";
    return {
      hour: parseInt(get("hour"), 10),
      minute: parseInt(get("minute"), 10),
    };
  };

  // Start at the next whole minute after `after`.
  let t = new Date(
    Math.floor((after.getTime() + 60_000) / 60_000) * 60_000,
  );
  const limit = t.getTime() + 4 * 366 * 86400_000;

  // Worst case ~4 years of day-hops plus ~26h of minute-scan per hop.
  for (let dayIter = 0; dayIter < 1500 && t.getTime() <= limit; dayIter++) {
    const prev = t.getTime();
    const d = localDate(t);
    if (!cron.month.values.has(d.month)) {
      t = localToInstant(timezone, d.year, d.month + 1, 1, 0, 0);
      if (t.getTime() <= prev) t = new Date(prev + 86400_000);
      continue;
    }
    let dateOk: boolean;
    if (cron.domDowOr) {
      dateOk = cron.dayOfMonth.values.has(d.day) ||
        cron.dayOfWeek.values.has(d.dow);
    } else {
      dateOk = cron.dayOfMonth.values.has(d.day) &&
        cron.dayOfWeek.values.has(d.dow);
    }
    let nextMidnight = localToInstant(
      timezone,
      d.year,
      d.month,
      d.day + 1,
      0,
      0,
    );
    if (nextMidnight.getTime() <= prev) {
      nextMidnight = new Date(prev + 86400_000);
    }
    if (!dateOk) {
      t = new Date(nextMidnight);
      continue;
    }

    // Matching local day: scan every minute from t (or the day's start)
    // to the next local midnight. 27h bound covers a 25h fall-back day.
    const dayStart = localToInstant(timezone, d.year, d.month, d.day, 0, 0);
    if (t.getTime() < dayStart.getTime()) t = new Date(dayStart);
    for (let m = 0; m < 27 * 60 && t.getTime() < nextMidnight.getTime(); m++) {
      const lt = localTime(t);
      if (cron.hour.values.has(lt.hour) && cron.minute.values.has(lt.minute)) {
        return t.toISOString();
      }
      t = new Date(t.getTime() + 60_000);
    }
    t = new Date(nextMidnight);
  }

  throw new Error(
    `Cron expression "${expr}" has no fire time in the next four years`,
  );
}

/**
 * Validate that an expression parses. Returns null on success, an error
 * message on failure.
 */
export function validateCron(expr: string): string | null {
  try {
    parseCron(expr);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
