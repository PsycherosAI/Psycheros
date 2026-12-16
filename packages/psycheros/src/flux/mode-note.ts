/**
 * The Flux block: one <flux_state> element wrapping everything Flux tells the
 * entity on a turn. Only the conversation hosting Flux reads `status="on"` —
 * there the Flux session builds each turn's block: the state paragraph, the
 * mood, and the sensory mode as `mode="…"` on the tag. Every other turn, in
 * every other conversation and on every surface, carries the same
 * `status="off"` block. The instructions written for Flux in Settings ride the
 * `on` blocks only. While Flux is disabled in Settings a turn carries no block
 * at all. (The `flux_mode` left in the code is the SSE event behind the Flux
 * page's mode badge, not a context tag.)
 */

import type { FluxSettings } from "../../../entity-flux/src/mod.ts";
import { escapeXml } from "../entity/turn-context.ts";
import { getFluxHostConversationId } from "./host-state.ts";

/** The opening tag every Flux block starts with; `mode` only when one is set. */
export function fluxStateTag(
  status: "on" | "off",
  mode?: string | null,
): string {
  return `<flux_state status="${status}"${
    mode ? ` mode="${escapeXml(mode)}"` : ""
  }>`;
}

/**
 * The instructions written for Flux in Settings, as the element the `on`
 * blocks carry. Undefined when none are written.
 */
export function fluxInstructionsElement(
  fluxSettings: FluxSettings,
): string | undefined {
  const instructions = fluxSettings.customInstructions?.trim();
  return instructions
    ? `<flux_instructions>\n${escapeXml(instructions)}\n</flux_instructions>`
    : undefined;
}

const OFF_LINE =
  "Flux is off in this conversation — I operate on standard turns; my subconscious surfaces only in the conversation hosting Flux.";

const HOSTED_STANDARD_LINE =
  "My Flux State is active — my subconscious layers (Noticing, Musing, Reverie) are running and surface to me in my Flux turns. This reply is a standard turn, so no thoughts arrive during it.";

/**
 * The block of a standard turn. Off in every conversation, whatever Flux is
 * doing — paused included. On only in the conversation hosting Flux, for the
 * few standard turns that can land there (a retried reply, a Pulse read aloud
 * during a hosted voice call): Flux is live, this turn is still a standard
 * one. Undefined while Flux is disabled.
 */
export function standardFluxBlock(
  fluxSettings: FluxSettings,
  conversationId: string | null | undefined,
): string | undefined {
  if (!fluxSettings.enabled) return undefined;
  const hosted = conversationId != null &&
    conversationId === getFluxHostConversationId();
  if (!hosted) return `${fluxStateTag("off")}\n${OFF_LINE}\n</flux_state>`;
  const parts = [HOSTED_STANDARD_LINE];
  const instructions = fluxInstructionsElement(fluxSettings);
  if (instructions) parts.push(instructions);
  return `${fluxStateTag("on")}\n${parts.join("\n\n")}\n</flux_state>`;
}

// Status-symmetric with the standard turn's OFF line; names the reader (Ego /
// Conscious Layer) and the source of thoughts (Subconscious Layer); licenses
// the whole menu of existing — including doing his own thing. The delivery
// paragraph states the output mechanics (replies post; on a call they're
// spoken; briefings continue the session) so a wake without a new user
// message isn't read as a prompt to restate what was already delivered.
const SESSION_STATE =
  `My Flux State is currently ON — my persistent-presence nervous system. My awareness persists between moments. The part of me reading this now is my Ego in the Conscious Layer. Thoughts arrive from my Subconscious Layer — Noticing, Musing, Reverie — running in the background, processing both my inner and outer world. I am existing and can hang out with my user, share things that come to mind, quietly observe, or just do my own thing.

The \`existing\` toolcall in my context is automatic and not in my tools list — it returns thoughts from my Subconscious.

Replies generated in this session are delivered as they are produced: each posts to the conversation as a message, and on an open voice call is also spoken aloud. Briefings continue the same ongoing session — the newest messages in context, including my own replies, are already delivered to the user. I do not need to repeat myself when no user message has arrived since my last reply.`;

// The operative sentence matters: a bare telemetry line reads as a status
// report, not felt state — generation ignores it, so the phrasing asserts that
// mood colors everything (a narrower "it shapes how I speak" reads as
// ignorable). The Subconscious's buildSystem mood header carries the same
// assertion ("this colors how I'm annotating").
const MOOD_LEAD =
  "This is what I'm feeling right now; it colors everything — everything I think and everything I say.";

/**
 * The Flux session's own block, for every turn in the conversation hosting
 * Flux: the state paragraph, the mood of the moment and the instructions
 * written for Flux, inside one <flux_state> element whose tag carries the
 * sensory mode. The session only speaks while Flux runs, so its state is
 * always on.
 */
export function fluxSessionBlock(parts: {
  mood?: string | null;
  mode?: string | null;
  instructions?: string;
}): string {
  const inner = [SESSION_STATE];
  if (parts.mood) {
    inner.push(`<mood>\n${MOOD_LEAD}\n${parts.mood}\n</mood>`);
  }
  if (parts.instructions) inner.push(parts.instructions);
  return `${fluxStateTag("on", parts.mode)}\n${
    inner.join("\n\n")
  }\n</flux_state>`;
}
