/**
 * The `<avatar>` situational-awareness stanza — the entity's awareness of
 * its own representation (owner's design, 2026-11-12):
 *
 *   <avatar display="on" expression="automatic">
 *     <look name="Study Outfit">Cardigan, glasses, book in hand.</look>
 *     <pose sustained="true">dance</pose>
 *   </avatar>
 *
 * Undefined when the avatar system is disabled. `display="off"` collapses
 * to the single self-closed element (state persists; the entity knows it
 * isn't being rendered). The look is the CONVERSATION's worn look
 * (per-conversation dressing); the pose line appears ONLY while a
 * sustained pose is pinned (transient poses live in the tool-call
 * history); `expression="automatic"` is the mechanism note — the system
 * passively expresses the entity's messages, no per-beat mirror (chosen
 * expressions are in the history, classified ones would invite wrong
 * assumptions mid-generation).
 */

import { getSustainedPose } from "./poses.ts";
import {
  getAvatarSettingsGlobals,
  getEmoteProfile,
  getLooks,
  getWornLookKey,
} from "./settings-store.ts";

function escapeXml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The avatar stanza for a conversation, or undefined (system disabled).
 * Indented to slot directly into the situational-awareness block. */
export function buildAvatarStanza(conversationId?: string): string | undefined {
  let globals;
  try {
    globals = getAvatarSettingsGlobals();
  } catch {
    return undefined; // store not up (early boot) — no stanza
  }
  if (!globals.enabled) return undefined;

  const display = globals.mode === "on" ? "on" : "off";
  if (display === "off") return `  <avatar display="off" />`;

  // The expression attribute states the mechanism truthfully from the
  // WORN look's effective trigger: classifier active ("automatic") or
  // only the entity's own tool calls move the face ("manual only" —
  // deliberate beats are never gated).
  const attrs = getEmoteProfile(conversationId).trigger === "never"
    ? ` display="on" expression="manual only"`
    : ` display="on" expression="automatic"`;
  const lines: string[] = [`  <avatar${attrs}>`];

  const look = getLooks().find((l) => l.key === getWornLookKey(conversationId));
  if (look) {
    const name = escapeXml(look.name);
    // The MEDIUM tells the entity what its body here can do — poses are
    // meaningless to a 2D sprite (the tool also refuses them). Unknown
    // future sources (custom pipelines) omit the attribute.
    const MEDIUMS: Record<string, string> = {
      vrm: "3d model",
      sprites: "2d sprite",
      image: "image",
    };
    const medium = MEDIUMS[look.source];
    // Special emotes — the look's freely named deliberate actions. The
    // entity discovers affordances here (the look's artwork defines
    // what its body can do), never by guessing.
    // Codepoint order keeps the stanza byte-stable across machines and
    // rescans — directory read order is filesystem-dependent.
    const specials = Object.keys(look.specialEmotes ?? {}).sort();
    const parts = [medium ? `medium="${medium}"` : null].filter(Boolean);
    if (specials.length) parts.push(`specials="${specials.join(", ")}"`);
    const attrs = ` name="${name}"${parts.length ? ` ${parts.join(" ")}` : ""}`;
    lines.push(
      look.description
        ? `    <look${attrs}>${escapeXml(look.description)}</look>`
        : `    <look${attrs} />`,
    );
  }
  const pose = conversationId ? getSustainedPose(conversationId) : null;
  if (pose) {
    lines.push(`    <pose sustained="true">${escapeXml(pose.family)}</pose>`);
  }
  lines.push("  </avatar>");
  return lines.join("\n");
}
