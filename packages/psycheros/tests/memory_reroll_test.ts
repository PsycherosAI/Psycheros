/**
 * Memory reroll — downstream-period resolution, the daily gate reset, and
 * what a daily reroll puts back.
 *
 * Reroll semantics live in handleRerollMemory (routes.ts): daily reruns
 * the summarizer once its already-done gates clear, weekly+ re-consolidate
 * inside entity-core. These tests cover the pure pieces that decide
 * correctness: which consolidation consumes a period (the cascade
 * warning), that clearing a date's chat markers reopens the gate without
 * touching other dates, and which bullets of the old text the regenerated
 * one is not allowed to replace.
 */

import { assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import {
  bulletLines,
  bulletsFromElsewhere,
  getDownstreamPeriod,
  withBullets,
} from "../src/memory/mod.ts";

Deno.test({
  name: "getDownstreamPeriod: daily → its ISO week",
  fn() {
    // Jan 1 2026 is a Thursday — ISO week 1 of 2026.
    assertEquals(getDownstreamPeriod("daily", "2026-01-01"), {
      granularity: "weekly",
      date: "2026-W01",
    });
    // Nov 19 2026 falls in ISO week 47.
    assertEquals(getDownstreamPeriod("daily", "2026-11-19"), {
      granularity: "weekly",
      date: "2026-W47",
    });
  },
});

Deno.test({
  name: "getDownstreamPeriod: weekly → the Monday's month (year-crossing)",
  fn() {
    // Week 2026-W01 starts Monday Dec 29 2025 — the month is 2025-12.
    assertEquals(getDownstreamPeriod("weekly", "2026-W01"), {
      granularity: "monthly",
      date: "2025-12",
    });
    assertEquals(getDownstreamPeriod("weekly", "2026-W47"), {
      granularity: "monthly",
      date: "2026-11",
    });
  },
});

Deno.test({
  name: "getDownstreamPeriod: monthly → year; yearly/significant → none",
  fn() {
    assertEquals(getDownstreamPeriod("monthly", "2025-12"), {
      granularity: "yearly",
      date: "2025",
    });
    assertEquals(getDownstreamPeriod("yearly", "2025"), null);
    assertEquals(getDownstreamPeriod("significant", "2026-01-01"), null);
  },
});

Deno.test({
  name: "clearChatSummarizedForDate reopens the gate for one date only",
  fn() {
    const path = Deno.makeTempFileSync({ suffix: ".db" });
    const raw = new Database(path);
    initializeSchema(raw);
    raw.close();
    const client = new DBClient(path);
    try {
      const sum1 = client.createMemorySummary(
        "2026-11-19",
        "daily",
        "entity-core://2026-11-19",
        [],
      );
      const sum2 = client.createMemorySummary(
        "2026-11-20",
        "daily",
        "entity-core://2026-11-20",
        [],
      );
      client.markChatSummarized("chat-a", "2026-11-19", sum1);
      client.markChatSummarized("chat-b", "2026-11-19", sum1);
      client.markChatSummarized("chat-a", "2026-11-20", sum2);

      client.clearChatSummarizedForDate("2026-11-19");

      assertEquals(client.isChatSummarized("chat-a", "2026-11-19"), false);
      assertEquals(client.isChatSummarized("chat-b", "2026-11-19"), false);
      // Other dates untouched.
      assertEquals(client.isChatSummarized("chat-a", "2026-11-20"), true);

      // The handler's exact daily-reset sequence: deleting the summary
      // row cascades its markers away, and the record gate reopens.
      client.markChatSummarized("chat-c", "2026-11-21", sum2);
      const summary = client.getMemorySummary("2026-11-19", "daily");
      assertEquals(summary === null, false);
      client.deleteMemorySummary(summary!.id);
      assertEquals(client.getMemorySummary("2026-11-19", "daily"), null);
    } finally {
      client.close();
      Deno.removeSync(path);
    }
  },
});

const PREVIOUS = `# 2026-11-20

- mine, from a chat this instance held [chat:mine-a]
- mine too [chat:mine-b] [via:psycheros]
- written by the laptop [chat:laptop-a]
- the laptop again [chat:laptop-a]
- Discord recap [chat:Discord-my-server-2026-11-20]
- added by hand, no chat id
  - a sub-bullet of the line above [chat:laptop-b]
- names both [chat:mine-a] [chat:laptop-a]
`;

const own = (chatId: string) =>
  chatId.startsWith("Discord-") || chatId.startsWith("mine-");

Deno.test({
  name:
    "bulletsFromElsewhere: the bullets put back name only chats this instance never held",
  fn() {
    // Not this instance's own, however they are tagged; not the Discord
    // recap, whose synthetic id is its own; not a line with no chat id; not
    // a line naming one of its own chats beside another's.
    assertEquals(bulletsFromElsewhere(PREVIOUS, own), [
      "- written by the laptop [chat:laptop-a]",
      "- the laptop again [chat:laptop-a]",
      "  - a sub-bullet of the line above [chat:laptop-b]",
    ]);
  },
});

Deno.test({
  name: "bulletsFromElsewhere: nothing from elsewhere, nothing put back",
  fn() {
    assertEquals(
      bulletsFromElsewhere(
        "# day\n\n- one [chat:mine-a]\n- two [chat:mine-a]\n- untagged\n",
        own,
      ),
      [],
    );
    assertEquals(bulletsFromElsewhere("", own), []);
  },
});

Deno.test({
  name: "withBullets: kept bullets follow the regenerated text",
  fn() {
    assertEquals(
      withBullets("# day\n\n- fresh [chat:mine-a]\n", ["- kept [chat:x]"]),
      "# day\n\n- fresh [chat:mine-a]\n- kept [chat:x]\n",
    );
    assertEquals(withBullets("# day\n\n- fresh\n", []), "# day\n\n- fresh\n");
    assertEquals(bulletLines("# title\n\n- a\nprose\n  - b\n- c"), [
      "- a",
      "  - b",
      "- c",
    ]);
  },
});
