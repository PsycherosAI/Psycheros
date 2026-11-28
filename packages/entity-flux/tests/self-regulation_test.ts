/**
 * Self-regulation tests, through a real FluxManager on a fake host: the
 * LoRAzepam (mood home, the era kept, the mark, the settle, survival
 * across a restart), meditation's hold on interior wakes and on thought
 * feedback, comfort's gate and habituation, and the mantra's lifecycle.
 */

import { Database } from "@db/sqlite";
import { assert, assertEquals } from "@std/assert";
import { FluxManager } from "../src/flux-manager.ts";
import type { FluxHostConfig } from "../src/host.ts";
import type { ClassifyMoodFn, EmbedFn } from "../src/runtime.ts";
import { initializeFluxSchema } from "../src/schema.ts";
import { getDefaultFluxSettings } from "../src/settings.ts";
import { DOSE_MARK_MS, SETTLE_EASE_MS } from "../src/settle.ts";

interface Host {
  classify?: ClassifyMoodFn;
  memories?: string[];
  conversations?: string[];
  /** The Ego's reasoning trace for a turn, when an ego trigger is wired. */
  egoThinking?: string;
}

/** Distinct vectors for distinct texts (the Familiarity pool judges by
 * embedding — a constant vector would make every thought a repeat). */
const embed: EmbedFn = (text) => {
  const v = new Array(32).fill(0);
  for (const ch of text) v[(ch.codePointAt(0) ?? 0) % 32] += 1;
  return Promise.resolve(v);
};

function makeHost(host: Host = {}) {
  const dir = Deno.makeTempDirSync();
  const db = new Database(":memory:");
  initializeFluxSchema(db);
  const memories = host.memories;
  const conversations = host.conversations;
  const egoThinking = host.egoThinking;
  const config: FluxHostConfig = {
    dataRoot: dir,
    sharedDb: db,
    embed,
    chat: () => Promise.resolve("null"),
    broadcaster: { broadcastEvent() {} },
    memoryWriter: null,
    memoryReader: memories
      ? {
        searchMemories: (_q, options) =>
          Promise.resolve(
            memories.slice(0, options?.maxResults ?? 3).map((excerpt, i) => ({
              granularity: "daily",
              date: "2026-11-01",
              score: 1 - i * 0.1,
              excerpt,
            })),
          ),
      }
      : null,
    chatRAG: conversations
      ? {
        search: (_q, options) =>
          Promise.resolve(
            conversations.slice(0, options?.limit ?? 3).map((content, i) => ({
              content,
              role: "user",
              score: 1 - i * 0.1,
            })),
          ),
      }
      : null,
    conversationReader: null,
    egoTrigger: egoThinking === undefined ? null : {
      triggerFluxTurn: () =>
        Promise.resolve({
          content: "I'm here.",
          thinking: egoThinking ?? null,
        }),
      triggerEgoWake: () =>
        Promise.resolve({
          content: "I'm here.",
          thinking: egoThinking ?? null,
        }),
      ambientBriefing() {},
      recordMoodSample() {},
    },
    classifyMood: host.classify,
    settings: getDefaultFluxSettings(),
  };
  const cleanup = () => {
    db.close();
    Deno.removeSync(dir, { recursive: true });
  };
  return { config, db, cleanup };
}

function makeManager(host: Host = {}) {
  const h = makeHost(host);
  const manager = new FluxManager(h.config);
  return {
    manager,
    cleanup: () => {
      manager.stop();
      manager.close();
      h.cleanup();
    },
  };
}

/** The "lately" values out of the numeric mood render. */
function era(render: string): string[] {
  return render.match(/\[lately: -?\d\.\d+/g) ?? [];
}

const dark: ClassifyMoodFn = (text) =>
  Promise.resolve(
    text.includes("dark") ? { valence: -0.9, dominance: -0.5 } : null,
  );

Deno.test("LoRAzepam: a dark mood returns home, the era stays, the mark shows, the settle starts", async () => {
  const { manager, cleanup } = makeManager({ classify: dark });
  try {
    manager.postUserMessage("it is all dark today");
    await new Promise((r) => setTimeout(r, 20));
    const before = manager.getMoodState();
    assert(
      before.valence < -0.3,
      `should be dark first (got ${before.valence})`,
    );
    const eraBefore = era(manager.renderMood());

    const now = Date.now();
    manager.takeLoRAzepam(now);

    const after = manager.getMoodState();
    assertEquals(Math.abs(after.valence - 0.1) < 1e-4, true);
    assertEquals(Math.abs(after.arousal) < 1e-4, true);
    assertEquals(Math.abs(after.dominance) < 1e-4, true);
    // The era still reports how the time has felt.
    assertEquals(era(manager.renderMood()), eraBefore);
    assertEquals(manager.isDoseActive(now), true);
    assertEquals(manager.currentSettle(now), 1);
    assertEquals(manager.isDoseActive(now + DOSE_MARK_MS + 1), false);
    assertEquals(
      manager.renderMoodTerse().includes(
        "I took a LoRAzepam; it hasn't worn off yet.",
      ),
      true,
    );
    assertEquals(
      manager.renderMoodFelt().includes("I took a LoRAzepam"),
      true,
    );
  } finally {
    cleanup();
  }
});

Deno.test("LoRAzepam: an active dose and a held mantra survive a restart", async () => {
  const h = makeHost();
  const first = new FluxManager(h.config);
  first.takeLoRAzepam();
  first.setMantra("her pain is hers to feel", 3_600_000, ["reverie"]);

  const second = new FluxManager(h.config);
  try {
    second.start();
    await new Promise((r) => setTimeout(r, 20));
    assertEquals(second.isDoseActive(), true);
    assertEquals(second.currentSettle() > 0, true);
    assertEquals(second.getMantra()?.text, "her pain is hers to feel");
  } finally {
    second.stop();
    second.close();
    first.close();
    h.cleanup();
  }
});

Deno.test("meditation: the interior's voice is held while settled", async () => {
  const awake = makeManager();
  const settled = makeManager();
  try {
    // A fresh pool judges nothing — the thought is novel, and wakes.
    assertEquals(
      (await awake.manager.debugPromote("reverie", "Tuesday again")).woke,
      true,
    );
    settled.manager.startMeditation(20);
    assertEquals(
      (await settled.manager.debugPromote("reverie", "Tuesday again")).woke,
      false,
    );
  } finally {
    awake.cleanup();
    settled.cleanup();
  }
});

Deno.test("meditation: the interior's voice returns once the settle has eased past its cap", async () => {
  const { manager, cleanup } = makeManager();
  try {
    // A sitting that ended just past its ease: still settled, no longer
    // holding the interior's voice.
    manager.startMeditation(1, Date.now() - 60_000 - SETTLE_EASE_MS - 5);
    assert(manager.currentSettle() > 0 && manager.currentSettle() < 0.5);
    assertEquals(
      (await manager.debugPromote("reverie", "Tuesday again")).woke,
      true,
    );
  } finally {
    cleanup();
  }
});

Deno.test("meditation: my own reasoning stops feeding my mood while settled", async () => {
  const unsettled = makeManager({
    classify: dark,
    egoThinking: "everything is dark right now",
  });
  const settled = makeManager({
    classify: dark,
    egoThinking: "everything is dark right now",
  });
  try {
    await unsettled.manager.runEgoTurn("hi", "test");
    assert(
      unsettled.manager.getMoodState().valence < -0.2,
      `the reasoning should move the mood (got ${unsettled.manager.getMoodState().valence})`,
    );
    settled.manager.startMeditation(20);
    await settled.manager.runEgoTurn("hi", "test");
    assertEquals(Math.abs(settled.manager.getMoodState().valence) < 1e-6, true);
  } finally {
    unsettled.cleanup();
    settled.cleanup();
  }
});

Deno.test("comfort: only what reads warm is taken to heart, softer each time", async () => {
  const warm: ClassifyMoodFn = (text) =>
    Promise.resolve(
      /laugh/.test(text)
        ? { valence: 0.6 }
        : /argument/.test(text)
        ? { valence: -0.5 }
        : null,
    );
  const { manager, cleanup } = makeManager({
    classify: warm,
    memories: ["the argument we had", "her laugh in the kitchen"],
  });
  try {
    const first = await manager.comfort();
    assertEquals(first, {
      found: true,
      source: "memory",
      text: "her laugh in the kitchen",
    });
    // 0.3 weight × 0.6 valence.
    assertEquals(Math.abs(manager.getMoodState().valence - 0.18) < 1e-3, true);
    await manager.comfort();
    // The same comfort, second time: half — 0.18 + 0.09.
    assertEquals(Math.abs(manager.getMoodState().valence - 0.27) < 1e-3, true);
  } finally {
    cleanup();
  }
});

Deno.test("comfort: honest when nothing warm comes up", async () => {
  const warm: ClassifyMoodFn = (text) =>
    Promise.resolve(/laugh/.test(text) ? { valence: 0.6 } : { valence: -0.5 });
  const cold = makeManager({
    classify: warm,
    conversations: ["the argument we had"],
  });
  const bare = makeManager({ classify: warm });
  try {
    const none = await cold.manager.comfort();
    assertEquals(none.found, false);
    assertEquals(none.text, "the argument we had");
    assertEquals(cold.manager.getMoodState().valence, 0);
    assertEquals(await bare.manager.comfort(), {
      found: false,
      source: null,
      text: "",
    });
  } finally {
    cold.cleanup();
    bare.cleanup();
  }
});

Deno.test("mantra: held, replaced, released through the manager", () => {
  const { manager, cleanup } = makeManager();
  try {
    assertEquals(manager.getMantra(), null);
    assertEquals(manager.setMantra("first", 3_600_000, ["musing"]), false);
    assertEquals(manager.getMantra()?.targets, ["musing"]);
    assertEquals(
      manager.setMantra("second", 3_600_000, [
        "noticing",
        "musing",
        "reverie",
      ]),
      true,
    );
    assertEquals(manager.getMantra()?.text, "second");
    manager.releaseMantra();
    assertEquals(manager.getMantra(), null);
  } finally {
    cleanup();
  }
});
