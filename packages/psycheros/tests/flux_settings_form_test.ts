/**
 * The Flux settings form shows the corroboration window in minutes, and the
 * browser script saves it as minutes. It once showed milliseconds while saving
 * as minutes, so every save from the form multiplied the window by 60,000 —
 * five minutes became two hundred days.
 */

import { assert, assertEquals } from "@std/assert";
import { getDefaultFluxSettings } from "../../entity-flux/src/settings.ts";
import { renderFluxSettings } from "../src/server/templates.ts";

/** The HTML of the one control with this id. */
function field(html: string, id: string): string {
  const at = html.indexOf(`id="${id}"`);
  assert(at >= 0, `no field ${id}`);
  return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

Deno.test("Flux settings form: the corroboration window is shown in minutes", () => {
  const html = renderFluxSettings(getDefaultFluxSettings(), false);
  // The default is 300,000 ms.
  const input = field(html, "flux-th-window");
  assert(input.includes('value="5"'), input);
  const labelAt = html.indexOf('for="flux-th-window"');
  assert(labelAt >= 0, "no label for the corroboration window");
  const label = html.slice(labelAt, html.indexOf("</label>", labelAt));
  assert(label.includes("(minutes)"), label);
});

Deno.test("Flux settings form: a saved window comes back in the unit it is saved in", () => {
  const settings = getDefaultFluxSettings();
  settings.promotionThresholds.corroborationWindowMs = 120_000;
  const input = field(renderFluxSettings(settings, false), "flux-th-window");
  assert(input.includes('value="2"'), input);
});

Deno.test("Flux settings form: the custom instructions are shown as written, escaped", () => {
  const html = renderFluxSettings({
    ...getDefaultFluxSettings(),
    enabled: true,
    customInstructions: "Weigh <what surfaces> & nothing more.",
  }, false);
  const at = html.indexOf('id="flux-custom-instructions"');
  assert(at >= 0, "no custom instructions field");
  const textarea = html.slice(at, html.indexOf("</textarea>", at));
  assert(
    textarea.includes("Weigh &lt;what surfaces&gt; &amp; nothing more."),
    textarea,
  );
  assertEquals(
    textarea.includes("<what surfaces>"),
    false,
    "raw markup would have been able to break out of the textarea",
  );
});
