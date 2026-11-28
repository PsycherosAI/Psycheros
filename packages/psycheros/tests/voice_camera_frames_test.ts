/**
 * Live camera frames (single-frame video) — pipeline semantics.
 *
 * A stashed browser frame is consumed by exactly one user turn: the
 * resolver's visionImages ride the EntityTurn call (transient pixels) and
 * the marker prepends the user text (the persisted record). Frames are
 * TTL-guarded, never eaten by Pulse turns, and resolver failure never
 * kills the voice turn.
 */

import { assertEquals } from "@std/assert";
import type { EntityTurn } from "../src/entity/loop.ts";
import { normalizeVoiceProfile } from "../src/llm/voice-settings.ts";
import { WalkieTalkieSession } from "../src/voice/pipeline.ts";

interface RecordedCall {
  conversationId: string;
  userText: string;
  opts: { visionImages?: unknown[] };
}

/** Minimal EntityTurn stand-in: records process() args, yields a reply. */
function makeFakeTurn(): { turn: EntityTurn; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const turn = {
    process(
      conversationId: string,
      userText: string,
      opts: { visionImages?: unknown[] },
    ) {
      calls.push({ conversationId, userText, opts });
      return (async function* () {
        yield { type: "content", content: "Seen." };
      })();
    },
  } as unknown as EntityTurn;
  return { turn, calls };
}

function makeSession(
  fake: EntityTurn,
  events: Array<
    { type: string; role?: string; text?: string; displayText?: string }
  > = [],
): WalkieTalkieSession {
  const session = new WalkieTalkieSession({
    profile: normalizeVoiceProfile({ name: "test" }),
    entityTurn: fake,
    conversationId: "conv-1",
    systemPromptSuffix: "",
  });
  session.onEvent((e) => {
    if (e.type === "transcript") {
      events.push({
        type: e.type,
        role: e.role,
        text: e.text,
        displayText: e.displayText,
      });
    }
  });
  return session;
}

Deno.test({
  name: "stashed frame rides the next user turn once (pixels + marker)",
  async fn() {
    const { turn, calls } = makeFakeTurn();
    const events: Array<
      { type: string; role?: string; text?: string; displayText?: string }
    > = [];
    const session = makeSession(turn, events);
    session.visionResolver = async (_b64) => ({
      visionImages: [{
        type: "image_url" as const,
        image_url: { url: "data:image/jpeg;base64,QUJD" },
      }],
      marker: "[video call — single live frame]",
    });

    session.stashUserFrame("QUJD");
    await session.processTextTurn("look at this");
    assertEquals(calls.length, 1);
    assertEquals(
      calls[0].userText,
      "[video call — single live frame] look at this",
    );
    assertEquals(calls[0].opts.visionImages?.length, 1);

    // Display keeps the marker out of the UI; the entity's copy keeps it.
    const userEvent = events.find((e) => e.role === "user");
    assertEquals(
      userEvent?.text,
      "[video call — single live frame] look at this",
    );
    assertEquals(userEvent?.displayText, "look at this");

    // One-and-done: the next turn has no marker and no vision part.
    await session.processTextTurn("still there?");
    assertEquals(calls.length, 2);
    assertEquals(calls[1].userText, "still there?");
    assertEquals(calls[1].opts.visionImages, undefined);
  },
});

Deno.test({
  name: "no resolver configured — frame degrades to the bare marker",
  async fn() {
    const { turn, calls } = makeFakeTurn();
    const session = makeSession(turn);

    session.stashUserFrame("QUJD");
    await session.processTextTurn("hello");
    assertEquals(calls[0].userText, "[video call — single live frame] hello");
    assertEquals(calls[0].opts.visionImages, undefined);
  },
});

Deno.test({
  name: "resolver failure never kills the voice turn",
  async fn() {
    const { turn, calls } = makeFakeTurn();
    const session = makeSession(turn);
    session.visionResolver = async () => {
      throw new Error("captioning endpoint down");
    };

    session.stashUserFrame("QUJD");
    await session.processTextTurn("hello");
    // Turn still ran, with the unmodified text.
    assertEquals(calls[0].userText, "hello");
  },
});

Deno.test({
  name: "stale frame (TTL) is dropped, not attached",
  async fn() {
    const { turn, calls } = makeFakeTurn();
    const session = makeSession(turn);

    session.stashUserFrame("QUJD");
    // Age the stash past the TTL by rewriting its timestamp.
    (session as unknown as { pendingUserFrame: { at: number } })
      .pendingUserFrame.at = 0;
    await session.processTextTurn("hello");
    assertEquals(calls[0].userText, "hello");
  },
});

Deno.test({
  name: "Pulse turns never consume the user's stashed frame",
  async fn() {
    const { turn, calls } = makeFakeTurn();
    const session = makeSession(turn);
    session.visionResolver = async () => ({
      marker: "[video call — single live frame]",
    });

    session.stashUserFrame("QUJD");
    await session.processPulseTurn("pulse prompt", {
      pulseId: "p1",
      pulseName: "test pulse",
    });
    // The Pulse turn ran without marker or frame.
    assertEquals(calls[0].userText, "pulse prompt");

    // The frame survives for the user's own next turn.
    await session.processTextTurn("my turn");
    assertEquals(calls[1].userText, "[video call — single live frame] my turn");
  },
});
