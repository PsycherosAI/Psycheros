import { assertEquals } from "@std/assert";
import { evaluateLorebook } from "./evaluator.ts";
import { buildLorebookContext } from "./context-builder.ts";
import type { LorebookEntry, LorebookState } from "./types.ts";

/**
 * Regression tests for sticky-entry bookkeeping in the lorebook evaluator.
 *
 * Production bug pinned here: entries added from sticky state push to
 * `activeEntries` but never registered in `triggeredEntryIds`. The recursion
 * pass then scanned all active entry content — including that same sticky
 * entry's own full prompt — and matched its trigger word inside its own body,
 * re-adding it a second time. One entry with a self-referential trigger word
 * produced a duplicate block in context every turn; several facet entries
 * naming each other cascaded into all four loading simultaneously.
 */

function makeEntry(
  overrides: Partial<LorebookEntry> & { id: string; name: string },
): LorebookEntry {
  return {
    bookId: "book-1",
    content: `Content for ${overrides.name}.`,
    triggers: [overrides.name],
    triggerMode: "substring",
    caseSensitive: false,
    sticky: false,
    stickyDuration: 0,
    nonRecursable: false,
    preventRecursion: false,
    reTriggerResetsTimer: false,
    enabled: true,
    priority: 0,
    scanDepth: 1,
    maxTokens: 0,
    createdAt: "",
    updatedAt: "",
    ...overrides,
  } as LorebookEntry;
}

Deno.test("sticky entry is not re-added by the recursion pass (duplicate context bug)", () => {
  // Entry whose content contains its own trigger word ("fair" appears in its
  // own body) — exactly the shape that duplicated in production.
  const fest = makeEntry({
    id: "fest",
    name: "Harborfest",
    triggers: ["HF", "festival"],
    sticky: true,
    stickyDuration: 5,
    content: "Harborfest runs every summer; the festival grounds open at dawn.",
  });

  const state: LorebookState = {
    activeEntries: new Map([["fest", {
      entryId: "fest",
      turnsRemaining: 4,
      triggeredAtMessage: 1,
      triggeredAt: new Date().toISOString(),
    }]]),
    currentMessageIndex: 2,
    conversationId: "conv",
  };

  const result = evaluateLorebook(
    [fest],
    {
      userMessage: "hello",
      history: [{ role: "user", content: "hello" }],
      conversationId: "conv",
    },
    state,
  );

  assertEquals(
    result.entries.length,
    1,
    `expected 1 active entry, got ${result.entries.length}`,
  );
  const ctx = buildLorebookContext(result.entries);
  const headers = [...ctx.matchAll(/^\[([^\]]+)\]$/gm)].map((m) => m[1]);
  assertEquals(
    headers,
    ["Harborfest"],
    `duplicate headers in context: ${headers}`,
  );
});

Deno.test("facet entries: sticky entries do not trigger each other via their own prompt bodies", () => {
  // Several sticky entries whose full-prompt bodies mention each other by
  // name — the four-facet cascade shape. With none freshly triggered, all
  // should ride along from sticky exactly once and nothing new should fire.
  const mk = (id: string, name: string, body: string) =>
    makeEntry({
      id,
      name,
      triggers: [name],
      sticky: true,
      stickyDuration: 10,
      content: body,
    });

  const entries = [
    mk("onyx", "Onyx", "Onyx prompt mentioning Aster and Rune."),
    mk("aster", "Aster", "Aster prompt mentioning Pike."),
    mk("rune", "Rune", "Rune prompt mentioning Onyx."),
    mk("pike", "Pike", "Pike prompt mentioning Aster and Onyx."),
  ];

  const state: LorebookState = {
    activeEntries: new Map(entries.map((e) => [e.id, {
      entryId: e.id,
      turnsRemaining: 8,
      triggeredAtMessage: 1,
      triggeredAt: new Date().toISOString(),
    }])),
    currentMessageIndex: 2,
    conversationId: "conv",
  };

  const result = evaluateLorebook(
    entries,
    {
      userMessage: "hey",
      history: [{ role: "user", content: "hey" }],
      conversationId: "conv",
    },
    state,
  );

  assertEquals(
    result.entries.length,
    4,
    `expected exactly the 4 sticky entries, got ${result.entries.length}`,
  );
  for (const e of result.entries) {
    assertEquals(
      e.recursiveTrigger,
      false,
      `${e.entry.name} should not be recursion-derived`,
    );
  }
});

Deno.test("legitimate recursion still works: user mention pulls in a non-sticky companion entry", () => {
  const hero = makeEntry({
    id: "hero",
    name: "Hero",
    sticky: true,
    stickyDuration: 5,
    content: "The Hero of the story, sworn companion of the Sage.",
  });
  const sage = makeEntry({
    id: "sage",
    name: "Sage",
    content: "The Sage, keeper of lore.",
  });

  const result = evaluateLorebook(
    [hero, sage],
    {
      userMessage: "tell me about the Hero",
      history: [],
      conversationId: "conv",
    },
    undefined,
  );

  const names = result.entries.map((e) => e.entry.name).sort();
  assertEquals(
    names,
    ["Hero", "Sage"],
    "recursion should still pull companion entries via user-message text",
  );
});

// ---------------------------------------------------------------------------
// User-only trigger scanning.
//
// Production bug pinned here: the entity's own previous reply (e.g. a meme
// caption containing "my counselor") sat inside the scanDepth window and
// activated an entry the user never mentioned — then sticky + re-trigger
// reset kept it in context turn after turn. Triggers are the user's signal.
// ---------------------------------------------------------------------------

Deno.test("entity's own reply inside the scan window does not trigger an entry", () => {
  const vesper = makeEntry({
    id: "vesper",
    name: "Vesper",
    triggers: ["Vesper", "counselor"],
    sticky: true,
    stickyDuration: 10,
  });

  const result = evaluateLorebook(
    [vesper],
    {
      // Next user message says nothing relevant…
      userMessage: "just got to the dentist",
      // …but the entity's own last reply (the meme caption) does.
      history: [{
        role: "assistant",
        content: "me explaining to my counselor that the dream wasn't a dream",
      }],
      conversationId: "conv",
    },
    undefined,
  );

  assertEquals(
    result.entries.length,
    0,
    "entity-authored history must not trigger entries",
  );
  assertEquals(
    result.newState,
    undefined,
    "no sticky state should be seeded by an entity-authored trigger",
  );
});

Deno.test("entity reply containing the trigger word does not reset a sticky timer", () => {
  const vesper = makeEntry({
    id: "vesper",
    name: "Vesper",
    triggers: ["Vesper"],
    sticky: true,
    stickyDuration: 10,
    reTriggerResetsTimer: true,
  });

  const state: LorebookState = {
    activeEntries: new Map([["vesper", {
      entryId: "vesper",
      turnsRemaining: 5,
      triggeredAtMessage: 1,
      triggeredAt: new Date().toISOString(),
    }]]),
    currentMessageIndex: 2,
    conversationId: "conv",
  };

  const result = evaluateLorebook(
    [vesper],
    {
      userMessage: "headed home now",
      history: [{
        role: "assistant",
        content: "Vesper says hi. I was just chatting with Vesper about this.",
      }],
      conversationId: "conv",
    },
    state,
  );

  // Sticky still injects the entry (persistence is independent of who
  // authored the scan window) — but the timer decremented instead of
  // resetting, because no USER-authored text re-triggered it.
  assertEquals(result.entries.length, 1, "sticky entry still rides along");
  assertEquals(
    result.newState?.activeEntries.get("vesper")?.turnsRemaining,
    4,
    "entity-authored trigger word must not reset the sticky timer",
  );
});

Deno.test("user-authored history inside the scan window still triggers", () => {
  const vesper = makeEntry({
    id: "vesper",
    name: "Vesper",
    triggers: ["Vesper"],
    scanDepth: 3,
  });

  const result = evaluateLorebook(
    [vesper],
    {
      userMessage: "anyway how was your day",
      history: [
        { role: "assistant", content: "not much to report" },
        // Two turns back the user said the word — still inside scanDepth 3.
        { role: "user", content: "I dreamed about Vesper last night" },
        { role: "assistant", content: "tell me more about that" },
      ],
      conversationId: "conv",
    },
    undefined,
  );

  assertEquals(
    result.entries.length,
    1,
    "user-authored history within scanDepth must still trigger",
  );
});

Deno.test("pulse rows (role user, fromUser false) do not trigger", () => {
  const selfie = makeEntry({
    id: "selfie",
    name: "Selfie",
    triggers: ["selfie"],
  });

  const result = evaluateLorebook(
    [selfie],
    {
      userMessage: "morning",
      history: [{
        role: "user",
        content:
          "[System — Pulse] ...or you can send selfies from the gallery...",
        fromUser: false,
      }],
      conversationId: "conv",
    },
    undefined,
  );

  assertEquals(
    result.entries.length,
    0,
    "Pulse/system rows marked fromUser:false must not trigger",
  );
});

Deno.test("automated turn input (inputFromUser false) is not scanned", () => {
  const vesper = makeEntry({
    id: "vesper",
    name: "Vesper",
    triggers: ["counselor"],
    sticky: true,
    stickyDuration: 10,
  });

  // A Pulse prompt whose template text happens to contain the trigger word.
  const result = evaluateLorebook(
    [vesper],
    {
      userMessage: "[System — Pulse] check in with your counselor-visit notes",
      history: [{ role: "user", content: "good morning" }],
      conversationId: "conv",
      inputFromUser: false,
    },
    undefined,
  );

  assertEquals(
    result.entries.length,
    0,
    "automated turn input must not trigger entries",
  );
  assertEquals(
    result.newState,
    undefined,
    "automated turn input must not seed sticky state",
  );
});

Deno.test("automated turns still decrement sticky and keep it active", () => {
  const vesper = makeEntry({
    id: "vesper",
    name: "Vesper",
    sticky: true,
    stickyDuration: 10,
  });

  const state: LorebookState = {
    activeEntries: new Map([["vesper", {
      entryId: "vesper",
      turnsRemaining: 5,
      triggeredAtMessage: 1,
      triggeredAt: new Date().toISOString(),
    }]]),
    currentMessageIndex: 2,
    conversationId: "conv",
  };

  const result = evaluateLorebook(
    [vesper],
    {
      userMessage: "[System — Pulse] inactivity check",
      history: [{ role: "user", content: "brb" }],
      conversationId: "conv",
      inputFromUser: false,
      skipStickyDecrement: true,
    },
    state,
  );

  assertEquals(
    result.entries.length,
    1,
    "sticky entry stays active on automated turns",
  );
  assertEquals(
    result.newState?.activeEntries.get("vesper")?.turnsRemaining,
    5,
    "skipStickyDecrement preserves the counter",
  );
});
