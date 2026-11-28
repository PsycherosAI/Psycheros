/**
 * Zombie-lock redial — a crashed call leaves the conversation lock held by
 * a half-open socket. The user's redial must be ADMITTED once the holder
 * goes silent past REDIAL_REAP_STALE_MS (zombie reaped, new session owns
 * the lock), and still REFUSED while the holder is demonstrably live.
 */

import { assert } from "@std/assert";
import { assertEquals } from "@std/assert";
import type { EntityTurn } from "../src/entity/loop.ts";
import { normalizeVoiceProfile } from "../src/llm/voice-settings.ts";
import {
  type VoiceSession,
  VoiceSessionManager,
} from "../src/voice/session-manager.ts";

function fakeSocket(): WebSocket {
  return {
    send: () => {},
    close: () => {},
    onmessage: null,
    onclose: null,
    onerror: null,
  } as unknown as WebSocket;
}

function fakeTurn(): EntityTurn {
  return {
    process() {
      return (async function* () {
        yield { type: "content", content: "ok" };
      })();
    },
  } as unknown as EntityTurn;
}

function freshProfile() {
  return normalizeVoiceProfile({ name: "test" });
}

Deno.test("redial reaps a zombie lock holder and admits the new session", async () => {
  const mgr = VoiceSessionManager.getInstance();
  try {
    const first = await mgr.createSession(
      "conv-zombie",
      "p1",
      fakeSocket(),
      freshProfile(),
      fakeTurn(),
      "",
      false,
    );
    assert("session" in first);
    // Simulate the crashed client: dead socket, no inbound traffic since.
    (first.session as VoiceSession).lastClientAckAt = Date.now() - 40_000;

    const redial = await mgr.createSession(
      "conv-zombie",
      "p1",
      fakeSocket(),
      freshProfile(),
      fakeTurn(),
      "",
      false,
    );
    assert("session" in redial);
    assertEquals(
      mgr.getSessionByConversation("conv-zombie")?.id,
      redial.session.id,
    );
  } finally {
    mgr.closeAll();
  }
});

Deno.test("redial is still refused while the lock holder is live", async () => {
  const mgr = VoiceSessionManager.getInstance();
  try {
    const first = await mgr.createSession(
      "conv-live",
      "p1",
      fakeSocket(),
      freshProfile(),
      fakeTurn(),
      "",
      false,
    );
    assert("session" in first);
    first.session.lastClientAckAt = Date.now(); // fresh ack — live call

    const redial = await mgr.createSession(
      "conv-live",
      "p1",
      fakeSocket(),
      freshProfile(),
      fakeTurn(),
      "",
      false,
    );
    assert("error" in redial);
    assertEquals(redial.error, "Conversation already in a voice session");
    assertEquals(
      mgr.getSessionByConversation("conv-live")?.id,
      first.session.id,
    );
  } finally {
    mgr.closeAll();
  }
});
