/**
 * DST-aware cron scheduling tests.
 *
 * Backs the timezone-aware evaluator (`nextFireAtFromCron` with an IANA
 * zone): local wall-clock schedules must fire at the correct UTC instant
 * across spring-forward/fall-back transitions and in zones that never
 * observe DST. Fixed dates: US transitions 2026-03-08 / 2026-11-01;
 * Australia/Sydney springs forward 2026-10-04.
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { nextFireAtFromCron } from "../src/scheduler/cron.ts";
import { initSchedulerTables } from "../src/scheduler/tables.ts";
import { Scheduler } from "../src/scheduler/scheduler.ts";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import { PulseEngine } from "../src/pulse/engine.ts";

// =============================================================================
// Evaluator
// =============================================================================

Deno.test("nextFireAtFromCron: America/New_York across spring forward", () => {
  // DST begins 2026-03-08 02:00. 9:00 local on Mar 8 is EDT (UTC-4).
  const fire = nextFireAtFromCron(
    "0 9 * * *",
    new Date("2026-03-07T15:00:00Z"),
    "America/New_York",
  );
  assertEquals(fire, "2026-03-08T13:00:00.000Z");
});

Deno.test("nextFireAtFromCron: America/New_York before spring forward", () => {
  // The same-day fire on Mar 7 is still EST (UTC-5) → 14:00Z.
  const fire = nextFireAtFromCron(
    "0 9 * * *",
    new Date("2026-03-07T03:00:00Z"),
    "America/New_York",
  );
  assertEquals(fire, "2026-03-07T14:00:00.000Z");
});

Deno.test("nextFireAtFromCron: America/New_York across fall back", () => {
  // DST ends 2026-11-01 02:00. 9:00 local on Nov 1 is EST (UTC-5).
  const fire = nextFireAtFromCron(
    "0 9 * * *",
    new Date("2026-10-31T15:00:00Z"),
    "America/New_York",
  );
  assertEquals(fire, "2026-11-01T14:00:00.000Z");
});

Deno.test("nextFireAtFromCron: Australia/Brisbane never observes DST", () => {
  // UTC+10 year-round — winter and (Australian) summer identical.
  assertEquals(
    nextFireAtFromCron(
      "0 9 * * *",
      new Date("2026-06-01T00:00:00Z"),
      "Australia/Brisbane",
    ),
    "2026-06-01T23:00:00.000Z",
  );
  assertEquals(
    nextFireAtFromCron(
      "0 9 * * *",
      new Date("2026-12-01T00:00:00Z"),
      "Australia/Brisbane",
    ),
    "2026-12-01T23:00:00.000Z",
  );
});

Deno.test("nextFireAtFromCron: Australia/Sydney across October spring", () => {
  // DST begins 2026-10-04 02:00 AEST. From Oct 3 00:00Z, the next 9:00
  // local is Oct 4 in AEDT (UTC+11) → Oct 3 22:00Z.
  const fire = nextFireAtFromCron(
    "0 9 * * *",
    new Date("2026-10-03T00:00:00Z"),
    "Australia/Sydney",
  );
  assertEquals(fire, "2026-10-03T22:00:00.000Z");
});

Deno.test("nextFireAtFromCron: half-hour offset zone (Asia/Kolkata)", () => {
  // UTC+5:30 — 9:30 local = 04:00 UTC.
  const fire = nextFireAtFromCron(
    "30 9 * * *",
    new Date("2026-06-01T00:00:00Z"),
    "Asia/Kolkata",
  );
  assertEquals(fire, "2026-06-01T04:00:00.000Z");
});

Deno.test("nextFireAtFromCron: no timezone keeps UTC semantics", () => {
  const fire = nextFireAtFromCron(
    "0 9 * * *",
    new Date("2026-06-01T00:00:00Z"),
  );
  assertEquals(fire, "2026-06-01T09:00:00.000Z");
});

Deno.test("nextFireAtFromCron: weekly day in zone", () => {
  // Mondays at 9:00 New York. After Thu Mar 5 2026 → Mon Mar 9 (EDT).
  const fire = nextFireAtFromCron(
    "0 9 * * 1",
    new Date("2026-03-05T12:00:00Z"),
    "America/New_York",
  );
  assertEquals(fire, "2026-03-09T13:00:00.000Z");
});

// =============================================================================
// Scheduler + engine wiring
// =============================================================================

function makeDb(): { rawDb: Database; client: DBClient; cleanup: () => void } {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-dst-test-",
    suffix: ".db",
  });
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  const client = new DBClient(path);
  const cleanup = () => {
    client.close();
    try {
      Deno.removeSync(path);
    } catch { /* already gone */ }
  };
  return { rawDb: client.getRawDb(), client, cleanup };
}

Deno.test("scheduler persists timezone and recomputes when it changes", () => {
  const { rawDb, cleanup } = makeDb();
  const scheduler = new Scheduler({
    db: rawDb,
    workerId: "dst-test",
    tickIntervalMs: 3_600_000,
  });

  scheduler.defineSchedule({
    id: "dst-check",
    kind: "recurring",
    handler: "noop",
    cronExpr: "0 9 * * *",
    timezone: "Australia/Brisbane",
    catchupPolicy: "skip_missed",
  });
  const row = scheduler.getSchedule("dst-check")!;
  assertEquals(row.timezone, "Australia/Brisbane");
  assertEquals(row.nextFireAt!.endsWith("T23:00:00.000Z"), true);

  // Re-defining with a different timezone must recompute next_fire_at
  // (the timing-source comparison includes timezone).
  scheduler.defineSchedule({
    id: "dst-check",
    kind: "recurring",
    handler: "noop",
    cronExpr: "0 9 * * *",
    timezone: "Asia/Kolkata",
    catchupPolicy: "skip_missed",
  });
  const moved = scheduler.getSchedule("dst-check")!;
  assertEquals(moved.timezone, "Asia/Kolkata");
  assertEquals(moved.nextFireAt!.endsWith("T03:30:00.000Z"), true);

  cleanup();
});

Deno.test("engine threads pulse schedule_timezone into its schedule", () => {
  const { client, rawDb, cleanup } = makeDb();
  const scheduler = new Scheduler({
    db: rawDb,
    workerId: "dst-test",
    tickIntervalMs: 3_600_000,
  });
  const engine = new PulseEngine(
    client,
    scheduler,
    () => {
      throw new Error("LLM not reachable in DST tests");
    },
    () => {
      throw new Error("tools not reachable in DST tests");
    },
    { projectRoot: "/tmp", dataRoot: "/tmp" },
  );

  // Timezone-aware pulse: local cron evaluated in the zone.
  const aware = client.createPulse({
    name: "Aware",
    promptText: "p",
    enabled: true,
    triggerType: "cron",
    cronExpression: "0 9 * * *",
    scheduleTimezone: "Australia/Brisbane",
  });
  engine.registerTriggers(aware);
  const awareRow = scheduler.getSchedule(`pulse-${aware.id}`)!;
  assertEquals(awareRow.timezone, "Australia/Brisbane");
  assertEquals(awareRow.nextFireAt!.endsWith("T23:00:00.000Z"), true);

  // Legacy pulse (no zone): cron stays UTC semantics.
  const legacy = client.createPulse({
    name: "Legacy",
    promptText: "p",
    enabled: true,
    triggerType: "cron",
    cronExpression: "0 9 * * *",
  });
  engine.registerTriggers(legacy);
  const legacyRow = scheduler.getSchedule(`pulse-${legacy.id}`)!;
  assertEquals(legacyRow.timezone, null);
  assertEquals(legacyRow.nextFireAt!.endsWith("T09:00:00.000Z"), true);

  cleanup();
});

Deno.test("legacy schedules table gains timezone column on migration", () => {
  const path = Deno.makeTempFileSync({
    prefix: "psycheros-dst-mig-",
    suffix: ".db",
  });
  const raw = new Database(path);
  // A pre-timezone schedules table.
  raw.exec(`
    CREATE TABLE schedules (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      handler TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      cron_expr TEXT,
      interval_seconds INTEGER,
      random_min_seconds INTEGER,
      random_max_seconds INTEGER,
      run_at TEXT,
      catchup_policy TEXT NOT NULL DEFAULT 'fire_once_then_align',
      max_attempts INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      next_fire_at TEXT,
      last_fire_at TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  initSchedulerTables(raw);
  const has = raw
    .prepare(
      "SELECT 1 FROM pragma_table_info('schedules') WHERE name = 'timezone'",
    )
    .get();
  assertEquals(has !== undefined, true);
  raw.close();
  try {
    Deno.removeSync(path);
  } catch { /* already gone */ }
});
