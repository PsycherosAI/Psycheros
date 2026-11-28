/**
 * The `<scene>` situational-awareness stanza — the entity's awareness of
 * the scene (the avatar-stanza discipline):
 *
 *   <scene name="Rainy Market" variation="crowded"
 *          variations="crowded, empty" lighting="golden hour"
 *          lights="daylight, golden hour, overcast, candlelight, moonlight, neon">
 *     A covered market street in warm rain.
 *   </scene>
 *
 * When scenes are enabled but nothing is staged, the stanza says so
 * (the avatar stanza's display="off" pattern): <scene staged="false" />.
 * The stanza carries the scene's name, its description, the current
 * variation, the light currently worn, and the available modifiers —
 * variations and light presets — the entity discovers affordances here,
 * not by guessing. It rides regardless of the avatar system's state: the
 * scene exists even when the body isn't rendered.
 */

import { getStageGlobals, getStageState } from "./settings-store.ts";
import { allLightIds } from "./lighting.ts";

function escapeXml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The scene stanza for a conversation, or undefined (nothing staged and
 * no light set). */
export function buildSceneStanza(conversationId?: string): string | undefined {
  let state;
  try {
    // The scenes master switch gates the stanza like the avatar switch
    // gates the avatar stanza — disabled = nothing shown, nothing said.
    if (!getStageGlobals().scenesEnabled) return undefined;
    state = getStageState(conversationId);
  } catch {
    return undefined; // store not up (early boot) — no stanza
  }
  const { scene, variation, lighting } = state;

  const attrs: string[] = [];
  if (!scene) attrs.push(`staged="false"`);
  if (scene) attrs.push(`name="${escapeXml(scene.name)}"`);
  if (variation) attrs.push(`variation="${escapeXml(variation.key)}"`);
  if (scene?.variations.length) {
    attrs.push(
      `variations="${
        scene.variations.map((v) => escapeXml(v.key)).join(", ")
      }"`,
    );
  }
  if (lighting) attrs.push(`lighting="${escapeXml(lighting.id)}"`);
  attrs.push(
    `lights="${allLightIds().map((id) => escapeXml(id)).join(", ")}"`,
  );

  // The body is the INHABITING text — the long, lived-in detail when the
  // place has one (variation's own, else the scene's), else the short
  // index line. The short description stays what the tool index shows
  // for every scene; only the staged one pays for the long text.
  const body = scene
    ? variation?.detail ?? scene.detail ?? variation?.description ??
      scene.description
    : null;
  if (!body) return `  <scene ${attrs.join(" ")} />`;
  return `  <scene ${attrs.join(" ")}>\n    ${escapeXml(body)}\n  </scene>`;
}
