/**
 * Mantra tests — the held thought reaches only the processes it's aimed
 * at, rides noticing/musing/reverie prompts (last, before the base
 * prompt) and never compaction, expires on its own, and restores
 * without resurrecting an expired one.
 */

import { assertEquals } from "@std/assert";
import { Mantra, MANTRA_MAX_CHARS, MANTRA_TARGETS } from "../src/mantra.ts";
import { createSmallLLMRunner } from "../src/small-llm-runner.ts";
import type { ChatFn } from "../src/runtime.ts";
import type { FluxObservation } from "../src/types.ts";

const T0 = 1_700_000_000_000;
const ALL = [...MANTRA_TARGETS];

Deno.test("mantra: only the aimed process sees it", () => {
  const m = new Mantra();
  assertEquals(m.for("musing", T0), null);
  m.hold("She's on a 24-hour shift.", 3_600_000, ["musing"], T0);
  assertEquals(m.for("musing", T0 + 1), "She's on a 24-hour shift.");
  assertEquals(m.for("noticing", T0 + 1), null);
  assertEquals(m.for("reverie", T0 + 1), null);
});

Deno.test("mantra: expires on its own", () => {
  const m = new Mantra();
  m.hold("held", 3_600_000, ALL, T0);
  assertEquals(m.for("reverie", T0 + 3_599_999), "held");
  assertEquals(m.for("reverie", T0 + 3_600_000), null);
  assertEquals(m.current(T0 + 3_600_000), null);
});

Deno.test("mantra: holding again replaces; release empties", () => {
  const m = new Mantra();
  m.hold("first", 3_600_000, ALL, T0);
  m.hold("second", 3_600_000, ["reverie"], T0 + 1_000);
  const held = m.current(T0 + 2_000);
  assertEquals(held?.text, "second");
  assertEquals(held?.targets, ["reverie"]);
  m.release();
  assertEquals(m.current(T0 + 2_000), null);
});

Deno.test("mantra: text clips to the cap, the ttl clamps to a minute minimum", () => {
  const m = new Mantra();
  m.hold("x".repeat(MANTRA_MAX_CHARS + 50), 1_000, ALL, T0);
  const held = m.current(T0);
  assertEquals(held?.text.length, MANTRA_MAX_CHARS);
  assertEquals(held?.expiresAt, T0 + 60_000);
});

Deno.test("mantra: a snapshot restores live and never resurrects an expired one", () => {
  const live = new Mantra();
  live.hold("still held", 3_600_000, ["noticing", "musing"], T0);
  const restored = new Mantra();
  restored.restoreSnapshot(live.exportSnapshot(T0), T0 + 60_000);
  assertEquals(restored.for("noticing", T0 + 60_000), "still held");
  assertEquals(restored.for("reverie", T0 + 60_000), null);

  const expired = new Mantra();
  expired.restoreSnapshot(live.exportSnapshot(T0), T0 + 3_700_000);
  assertEquals(expired.current(T0 + 3_700_000), null);

  // A snapshot with no usable targets restores aimed at everything.
  const unaimed = new Mantra();
  unaimed.restoreSnapshot(
    { text: "t", expiresAt: T0 + 3_600_000, targets: [] },
    T0,
  );
  assertEquals(unaimed.current(T0)?.targets, ALL);
});

// -----------------------------------------------------------------------------
// The prompt layer
// -----------------------------------------------------------------------------

const HEADER = "Something I'm holding in mind:";

function runnerSeeing(mantra: string | null) {
  const systems: string[] = [];
  const chat: ChatFn = (system) => {
    systems.push(system);
    return Promise.resolve("null");
  };
  const r = createSmallLLMRunner(chat, { getMantra: () => mantra });
  return { r, systems };
}

const PERCEPTION = {
  type: "motion_detected",
  description: "the room is empty",
  data: {},
  confidence: 0.9,
};

function obs(id: string): FluxObservation {
  return {
    id,
    timestamp: new Date().toISOString(),
    sourceOrganId: "test-organ",
    content: "the room is empty",
    salience: 0.4,
    tags: [],
    promoted: false,
  };
}

Deno.test("mantra: rides noticing, musing and reverie prompts", async () => {
  const { r, systems } = runnerSeeing("She's on a 24-hour shift.");
  await r.notice(PERCEPTION, "motion-vision");
  await r.muse([obs("a")], []);
  await r.reverie("a thread from today");
  assertEquals(systems.length, 3);
  for (const system of systems) {
    assertEquals(system.includes(`${HEADER}\nShe's on a 24-hour shift.`), true);
  }
});

Deno.test("mantra: rides last, right before the base prompt", async () => {
  const { r, systems } = runnerSeeing("held thought");
  await r.reverie("a thread");
  const system = systems[0];
  const headerAt = system.indexOf(HEADER);
  assertEquals(headerAt > system.indexOf("Current time:"), true);
  assertEquals(
    headerAt < system.indexOf("I am the interior of my own mind"),
    true,
  );
});

Deno.test("mantra: never rides compaction — a texture summarizes what happened", async () => {
  const { r, systems } = runnerSeeing("held thought");
  const mood = "My mood: I feel quiet inside.";
  await r.compact([obs("a"), obs("b"), obs("c")], mood);
  await r.compactLongform(
    [obs("a"), obs("b"), obs("c"), obs("d"), obs("e")],
    mood,
  );
  assertEquals(systems.length, 2);
  for (const system of systems) {
    assertEquals(system.includes("held thought"), false);
    assertEquals(system.includes(HEADER), false);
  }
});

Deno.test("mantra: nothing held, nothing rides", async () => {
  const { r, systems } = runnerSeeing(null);
  await r.muse([obs("a")], []);
  assertEquals(systems[0].includes(HEADER), false);
});

Deno.test("mantra: aimed at one process, only that process's prompt carries it", async () => {
  const systems: string[] = [];
  const chat: ChatFn = (system) => {
    systems.push(system);
    return Promise.resolve("null");
  };
  const r = createSmallLLMRunner(chat, {
    getMantra: (target) => target === "musing" ? "only for musing" : null,
  });
  await r.reverie("a thread");
  await r.muse([obs("a")], []);
  assertEquals(systems[0].includes(HEADER), false);
  assertEquals(systems[1].includes("only for musing"), true);
});
