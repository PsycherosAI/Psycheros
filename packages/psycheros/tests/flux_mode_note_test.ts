/**
 * The Flux block: a standard turn's (off in every conversation but the one
 * hosting Flux) and the Flux session's own (state paragraph, mood, the sensory
 * mode on the tag). The instructions written for Flux in Settings ride the on
 * blocks only. While Flux is disabled nothing is sent.
 */

import { assert, assertEquals } from "@std/assert";
import { normalizeFluxSettings } from "../../entity-flux/src/settings.ts";
import { setFluxHostConversationId } from "../src/flux/host-state.ts";
import {
  fluxInstructionsElement,
  fluxSessionBlock,
  fluxStateTag,
  standardFluxBlock,
} from "../src/flux/mode-note.ts";

const flux = (extra: Record<string, unknown>) =>
  normalizeFluxSettings({ enabled: true, ...extra });

const HOST = "host-conversation";
const ELSEWHERE = "some-other-conversation";
const INSTRUCTIONS = "<flux_instructions>\nWeigh it.\n</flux_instructions>";
const MOOD_LEAD =
  "This is what I'm feeling right now; it colors everything — everything I think and everything I say.";
const OFF_BLOCK =
  '<flux_state status="off">\nFlux is off in this conversation — I operate on standard turns; my subconscious surfaces only in the conversation hosting Flux.\n</flux_state>';
const HOSTED_LINE =
  "My Flux State is active — my subconscious layers (Noticing, Musing, Reverie) are running and surface to me in my Flux turns. This reply is a standard turn, so no thoughts arrive during it.";

/** Run with Flux hosted in HOST; nothing is hosted before and after. */
async function hosted(fn: () => Promise<void> | void): Promise<void> {
  setFluxHostConversationId(HOST);
  try {
    await fn();
  } finally {
    setFluxHostConversationId(null);
  }
}

/** The opening tag, and what follows it split on blank lines (the close stripped). */
function unwrap(block: string): [string, string[]] {
  const close = "\n</flux_state>";
  const openEnd = block.indexOf("\n");
  assert(openEnd > 0 && block.endsWith(close), block);
  return [
    block.slice(0, openEnd),
    block.slice(openEnd + 1, -close.length).split("\n\n"),
  ];
}

Deno.test("Flux block: while Flux is disabled a standard turn sends nothing", () => {
  for (const conversationId of [ELSEWHERE, undefined]) {
    assertEquals(
      standardFluxBlock(
        flux({ enabled: false, customInstructions: "Weigh it." }),
        conversationId,
      ),
      undefined,
    );
  }
});

Deno.test("Flux block: a standard turn is off in every conversation, instructions or not", () => {
  for (const conversationId of [ELSEWHERE, "another-one", undefined, null]) {
    for (
      const settings of [flux({}), flux({ customInstructions: "Weigh it." })]
    ) {
      assertEquals(standardFluxBlock(settings, conversationId), OFF_BLOCK);
    }
  }
});

Deno.test("Flux block: the conversation hosting Flux is the only one that reads on", async () => {
  await hosted(() => {
    assertEquals(
      standardFluxBlock(flux({ customInstructions: "Weigh it." }), HOST),
      `<flux_state status="on">\n${HOSTED_LINE}\n\n${INSTRUCTIONS}\n</flux_state>`,
    );
    assertEquals(
      standardFluxBlock(flux({}), HOST),
      `<flux_state status="on">\n${HOSTED_LINE}\n</flux_state>`,
    );
    for (const conversationId of [ELSEWHERE, undefined, null]) {
      assertEquals(
        standardFluxBlock(
          flux({ customInstructions: "Weigh it." }),
          conversationId,
        ),
        OFF_BLOCK,
      );
    }
  });
  assertEquals(
    standardFluxBlock(flux({ customInstructions: "Weigh it." }), HOST),
    OFF_BLOCK,
  );
});

Deno.test("Flux block: markup in the instructions is escaped", async () => {
  await hosted(() => {
    const block = standardFluxBlock(
      flux({ customInstructions: `Say <hi> & "bye"` }),
      HOST,
    ) ?? "";
    assert(block.includes("&lt;hi&gt; &amp; &quot;bye&quot;"), block);
    assertEquals(block.includes("<hi>"), false);
  });
});

Deno.test("Flux block: the element on its own is what the on blocks add", () => {
  assertEquals(
    fluxInstructionsElement(flux({ customInstructions: "  Weigh it.  " })),
    INSTRUCTIONS,
  );
  for (const blank of [undefined, "", "   "]) {
    assertEquals(
      fluxInstructionsElement(flux({ customInstructions: blank })),
      undefined,
    );
  }
});

Deno.test("Flux block: the tag carries the state, and the mode only when one is set", () => {
  assertEquals(fluxStateTag("off"), '<flux_state status="off">');
  assertEquals(fluxStateTag("on", null), '<flux_state status="on">');
  assertEquals(
    fluxStateTag("on", "sleep"),
    '<flux_state status="on" mode="sleep">',
  );
  assertEquals(
    fluxStateTag("on", 'a "b"'),
    '<flux_state status="on" mode="a &quot;b&quot;">',
  );
});

Deno.test("Flux session's block: state paragraph, mood and instructions inside one element", () => {
  const block = fluxSessionBlock({
    mood: "valence −0.4, arousal 0.2",
    mode: "normal",
    instructions: INSTRUCTIONS,
  });
  assertEquals((block.match(/<\/?flux_state\b/g) ?? []).length, 2, block);
  const [open, parts] = unwrap(block);
  assertEquals(open, '<flux_state status="on" mode="normal">');
  assert(parts[0].startsWith("My Flux State is currently ON"), parts[0]);
  assert(parts[1].startsWith("The `existing` toolcall"), parts[1]);
  assert(parts[2].startsWith("Replies generated in this session"), parts[2]);
  assertEquals(
    parts[3],
    `<mood>\n${MOOD_LEAD}\nvalence −0.4, arousal 0.2\n</mood>`,
  );
  assertEquals(parts[4], INSTRUCTIONS);
});

Deno.test("Flux session's block: no mood reading, no mode, no instructions — nothing added", () => {
  const bare = fluxSessionBlock({});
  const [open, parts] = unwrap(bare);
  assertEquals(open, '<flux_state status="on">');
  assertEquals(parts.length, 3, bare);
  for (const mood of [undefined, null, ""]) {
    assertEquals(
      fluxSessionBlock({ mood, instructions: INSTRUCTIONS }),
      bare.replace("\n</flux_state>", `\n\n${INSTRUCTIONS}\n</flux_state>`),
    );
  }
});
