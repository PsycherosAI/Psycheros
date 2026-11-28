# Feature Design Doc: Stage — scenes, lighting, and the shared setting

Status: draft Date: 2026-11-15

## Problem / Motivation

Conversations happen nowhere. The chat sits on the user's global theme
background (one image, user-picked, every conversation, Themes tab), while the
entity has no way to shape the space a conversation happens in — they can dress
themselves (the avatar tool's wardrobe) but not the room. Users want scenes: a
cafe at dusk, a bedroom in morning light, a neon market. And the entity should
be the director — picking the scene, the time of day, the lighting — the way
they already pick their own look.

## Goals & Non-goals

- Goals: a **Stage** settings card (Avatar + Scenes tabs); a scene library
  (dirs-are-scenes, mirroring looks); a `scene` tool giving the entity
  per-conversation direction — set scene, wear variation, set lighting, reset;
  **variations** as named stage states (empty/crowded, morning/night); a
  **lighting rig** contract with six shipped presets plus custom rigs (hex color
  lights), rendered per-medium (VRM real lights, sprite CSS blend overlays);
  entity-**generated scenes** saved as real scenes; scene awareness in the SA
  stanza; crossfade and Ken Burns drift on the backdrop.
- Non-goals: touching the user's theme (palette slots, chrome) — scenes are
  stage content, the theme is the user's house; momentary/beat scene effects
  (variants are persistent states, not timed gestures); approval gates or caps
  on generated scenes; Discord or other no-background surfaces; Live2D /
  normal-map lighting (vision, see Future direction).

## Current-state audit

- Theme backgrounds exist: upload/list/delete at `/api/backgrounds`
  (server.ts:5760-5774), served from `/backgrounds/:filename`, applied as global
  CSS vars by theme.js (`--bg-image`, `--bg-blur`, `--bg-overlay-opacity`,
  glass, decor — theme.js:423-444). Per-browser persistence (localStorage +
  `/api/appearance-settings`). No per-conversation background anywhere.
- The avatar system is the structural template: looks at
  `.psycheros/avatar/looks/<slug>/` (manifest + discovered assets), the
  `conversation_looks` table + in-memory Map warmed at boot
  (`avatar/settings-store.ts`), compose-at-read `getAvatarSettings()`, the
  `avatar_settings_changed {conversationId}` SSE with client-side refetch, the
  wardrobe index in the tool description (tools/avatar.ts:71), the SA stanza
  (avatar/stanza.ts:39), the settings hub + per-look edit sub-views at
  `/fragments/settings/avatar/looks/:key` (templates.ts:12178+).
- Lighting levers today: `vrmBrightness` per-look manifest (light intensity —
  the only brightness lever that works on MToon; tone mapping is ignored). No
  colored lights, no sprite lighting, no scene concept anywhere.
- Closest prior art: SillyTavern has per-chat sprite/outfit overrides but
  per-chat backgrounds are still an open feature request; companion apps
  (Character.AI, Replika) offer only user-picked global backgrounds. Nothing
  does entity-directed scenes.

## Design decisions

- **Card: "Stage", tabs "Avatar" and "Scenes"** — it names the whole stack
  (house/theme → set/scene → lights → performer/avatar). Rejected:
  "Visualizations" and "Vision" (collides with the Vision settings surface),
  "Appearance" (taken by the theme system's persistence API), "Diorama" /
  "Stagecraft" (charm, but opaque or long for mobile nav). Existing avatar
  fragment paths stay; only nav grouping changes.
- **Vocabulary: "scene" everywhere** — one word for the concept in tool prose
  ("my scenes"), the SA stanza, settings copy, and docs. A split ("scene"
  structural / "place" entity-facing) shipped briefly and was rejected on sight
  — silent vocabulary seams in the entity's voice are not a call to make
  mid-build (owner's ruling, 2026-11-15).
- **A separate `scene` tool, not an avatar action** — the avatar omnitool's
  contract is agency over the entity's own embodiment; the room is not the body.
  Scenes also grow in directions (lighting, generation) that don't belong under
  "avatar". Gated `visibleIn` on "any scene installed OR image generation
  configured" — costs nothing on bare installs. NOT gated on the avatar master
  switch: a no-avatar install can still stage conversations.
- **Scenes don't touch the theme** — theme = user chrome (7 palette slots,
  per-browser persistence); scene = conversation state (server-side). A scene
  may treat its own backdrop (tint, overlay, dim) but never the user's palette.
  Rejected: scene-carried theme-slot overrides (entity redecorating the user's
  app; contrast risk; two persistence models fighting).
- **Dirs are scenes** — `.psycheros/scenes/<slug>/`: `scene.json` manifest +
  images. Same discipline as looks: every mutation invalidates a scan cache;
  scene images are user assets, never committed.
- **Variations are named stage states** — not just time-of-day: a Market scene's
  `empty` / `crowded` are variations the same as `morning` / `night`. A
  variation carries an image (or inherits the scene's base) and optionally its
  own lighting default. The entity wears one at a time, like a look.
- **Lighting is one rig contract, many renderers** (phase 2, as built) —
  `{ key: {color, intensity, keyDir?}, ambient: {color, intensity}, sprite?:
  {topLight?, bottomShadow?} }`.
  **Tuning law (the flat-wash lesson, 2026-11-15): rig color lives in the KEY
  light, and each preset ANGLES it (`keyDir`, camera-relative)** — the first
  pass baked color into both lights and kept the default camera-riding
  headlight; MToon's directionless ambient tinted the whole model uniformly and
  the result read as a flat wash, not lighting. Ambient is near-neutral dim
  fill. The sketch's `backdrop` is dropped (readability is the frosted panel,
  settled in phase 1). Six shipped presets: Daylight, Golden Hour, Overcast,
  Candlelight, Moonlight, Neon — PLUS the user's **custom light library**
  (landed 2026-11-15: inline rows in Settings > Scenes, two optional keys with
  compass directions, ambient, shadeDepth, a live sphere preview; the sprite
  recipe derives from the keys and is shown per row; capped 12; referenced by
  scenes like presets — manifest `lighting` fields are slugs, a deleted custom
  composes to unlit and revives if re-created). Lighting is wearable
  independently (`scene {action:"lighting", …}` lights the avatar on whatever
  backdrop exists — an empty-scene staging row). Resolution order: the
  conversation's explicit override > variation default > scene default > UNLIT —
  no global default rig (the doc's "global default (Daylight)" was dropped: an
  uninvited light on every install is nobody's default). **Staging a scene
  always CLEARS the override** — a scene change brings the scene's own light
  (owner's ruling, 2026-11-15; the override originally survived scene changes
  and silently beat every scene's default). The override survives RESET only
  (lighting-only staging) and is the entity's live adjustment (lighting action,
  ride-along, create). Renderers: VRM maps the rig to the three.js
  directional/ambient lights (composed with the per-look `vrmBrightness`);
  image/sprites get the mask-clipped CSS overlays below.
- **Sprite lighting = blend-mode gradient overlays, zero artist work** — overlay
  layer clipped to the sprite silhouette with `mask-image:
  url(sprite)` (masks
  read alpha, so the clip is exact and free), stacked gradients: cool `multiply`
  rising from the bottom (shadow), warm `screen`/`soft-light` from the top
  (key). Rig → CSS vars (`--stage-key-color` etc.) so a variant switch just
  changes variables. Skip color burn — harsh; multiply/screen/soft-light are the
  forgiving ones. Every existing sprite look gets candlelight and neon for free.
  **The overlays are PAIRS ping-ponged with the sprite crossfade** (2026-11-16):
  a mask-URL switch on the visible layer costs a re-raster frame (the lighting
  blip), so at swap start the standby pair masks to the incoming sprite —
  rasterizing during the crossfade at opacity 0.001 (never 0: exactly-zero
  opacity lets the compositor skip the raster, and the flip then paints
  unmasked) — and the fade-land flip is instant. The mask-hold gates on the fade
  timer being non-null; anything orphaned self-heals on the next sync. The
  `set`/`create` tool results state the composed light — the stanza is built at
  turn start, so the result is the entity's only post-staging view of it.
- **Generated scenes are real scenes** — the `create` action runs the image
  pipeline server-side, installs a scene dir with `generated: true`, and wears
  it in the calling conversation immediately (a generated stage you don't step
  onto is pointless). No approval gate, no cap — entities won't spam their own
  scenes, users can delete, revisiting a scene is the point (owner's ruling).
  Badge in the card, plain fallback message when image generation isn't
  configured.
- **The scene index rides the tool description** — the wardrobe-index clone
  pattern: one line per scene, name — description — variations, rebuilt per
  request. Descriptions are the entity's picker; the Scenes tab coaches short
  vibe descriptions.
- **SA stanza carries the scene** — alongside the avatar stanza: scene name,
  description, current variation, and the available modifiers (variations +
  lighting presets) — the entity discovers affordances through SA, not guesses.
- **Per-conversation stickiness mirrors `conversation_looks`** — a
  `conversation_scenes` table (scene, variation), in-memory Map warmed at boot,
  sync compose-at-read, `scene_changed {conversationId}` SSE broadcast globally
  (HTMX-navigated clients — the mood-beat lesson), clients refetch their own
  conversation's state. `reset` clears to no scene = the user's theme background
  shows. **There is no global default scene** — the user's theme background is
  the global state and scenes stage conversations only (owner's ruling,
  2026-11-15; an `everywhere: true` tool param shipped for a day and was
  removed).
- **Rendering: crossfade + slow drift** — an app-shell `#stage-layer` (survives
  HTMX swaps, like the avatar pane; conversation-view gated on `#messages`;
  full-bleed, `pointer-events: none`; z-order: theme background → stage layer →
  avatar pane → conversation panel). Scene changes crossfade (two stacked
  layers, opacity). **Readability is the frosted panel, not a blurred
  backdrop**: two Stage-level display dials (Stage > Scenes sliders) frost the
  conversation panel while a scene shows — `chatGlassBlur` (px, 0 = off, default
  3; the theme's 12px read as too heavy) and `chatGlassTint` (%, 0 = off,
  default 30), the tint mixing the theme's own `--c-bg` via `color-mix` so it
  follows light/dark themes. Never the theme's `--glass-bg` (an opaque wash is a
  wall over a scene). Rejected: inheriting the theme's `--bg-blur` onto the
  backdrop itself, which shipped for a day and read as distance, not depth
  (owner's call, 2026-11-15). **Every scene ARRIVAL settles — the genie-snap**:
  the incoming layer zooms out to rest over ~6s, default-ON (owner: "when the
  genie snaps his fingers and puts them in a scenario — that's the vibe").
  **Continuous drift is the per-scene opt-in** (manifest `drift`, default OFF —
  the always-on infinite drift read as dizzying/motion-sickness risk); a
  comma-chained animation starts the drift the moment the settle lands. Off
  under `prefers-reduced-motion`.

Manifest sketch:

```json
{
  "name": "Rainy Market",
  "description": "A covered market street in warm rain — awnings, stalls, puddles.",
  "image": "market.jpg",
  "defaultVariation": "empty",
  "lighting": "golden-hour",
  "variations": {
    "empty": {
      "image": "market-empty.jpg",
      "description": "Morning setup, stalls half-stocked"
    },
    "crowded": {
      "image": "market-crowded.jpg",
      "description": "Midday bustle",
      "lighting": "daylight"
    }
  }
}
```

Tool grammar (description in the entity's first person, like the avatar tool):

```
scene {action:"set", scene:"Rainy Market", variation:"crowded", lighting:"neon"}
scene {action:"set", scene:"reset"}                      // clear the stage
scene {action:"lighting", lighting:"candlelight"}        // lights only, no scene
scene {action:"create", name:"Our rooftop", prompt:"…"}  // generate + install + wear
```

SA stanza sketch:

```
<scene>Rainy Market — a covered market street in warm rain. Current: crowded
(midday bustle). Variations: empty, crowded. Lighting: daylight (presets:
daylight, golden hour, overcast, candlelight, moonlight, neon).</scene>
```

## Token / API surface changes

- New module `src/stage/` (scenes.ts — scan/manifest/cache; lighting.ts — rig
  schema + presets; settings-store.ts — conversation map; mod.ts).
- New tool `src/tools/scene.ts`; registered in AVAILABLE_TOOLS + TOOL_CATEGORIES
  (category alongside avatar).
- DB: `conversation_scenes` table; explicit purge in
  `DBClient.deleteConversation`/batch (mirror `conversation_looks`); purged when
  a scene is deleted.
- SSE: `scene_changed {conversationId}`.
- Routes: `/api/stage/scenes` (list/create), `/api/stage/scenes/:key`
  (PATCH/DELETE), scene image upload, `/api/stage/state?conversationId=` (client
  compose read). Fragments: `/fragments/settings/stage` (card + tabs),
  `/fragments/settings/stage/scenes/:key` (edit sub-view, LLM-profile pattern).
  No settings file — the stage store is mappings only (a lighting-phase global
  default would get its own home then).
- CSS vars: `--stage-key-color`, `--stage-key-intensity`,
  `--stage-shadow-color`, `--stage-shadow-intensity`, `--stage-tint`,
  `--stage-overlay-opacity` (+ Ken Burns animation in stage.css). No new `--c-*`
  tokens; colors come from rigs at runtime, not hardcoded hexes in stylesheets.

## Migration & backwards compat

Nothing existing breaks. Theme backgrounds stay exactly as they are (the
no-scene state shows the theme background); the Avatar settings hub keeps its
fragment paths, only the nav label moves under Stage. The new table is additive.
`deno check` entry-file list in the root CLAUDE.md gains nothing (stage code is
reached from existing entrypoints).

## Phasing

Each phase leaves the app working.

1. **Scenes core** — `src/stage/` scan/store, `conversation_scenes`, Stage
   card + Scenes tab (list/create/edit/delete), `#stage-layer` with crossfade,
   `scene` tool `{set, reset}` + variation param + scene index, SA stanza,
   `scene_changed` SSE. Variations render as image swaps from day one (grammar
   lands complete so the tool isn't re-taught).
2. **Lighting** — rig schema, six presets, per-scene/variation defaults,
   `lighting` param + `lighting` action, VRM rig wiring + the MToon
   colored-light spike (early), sprite/image CSS overlay renderers, custom-rig
   editor in the scene sub-view.
3. **Generated scenes (LANDED 2026-11-15)** — the `create` action ({name,
   description, prompt, lighting?}) runs the existing image pipeline (a
   prompt-only runner extracted from the generate-image tool), installs a real
   scene (`generated: true`, the entity's description + optional lighting
   default ride along), and wears it in the calling conversation. Backdrops
   generate at 16:9. **`of:"<scene>"` paints a VARIATION** — the parent's base
   image rides back to the generator as the reference (image-to-image; the
   prompt describes the CHANGE), landing as a named variation with its own
   description and lighting default, staged immediately. Which generator paints:
   the stage global `imageGeneratorId` — a Settings > Scenes dropdown (null =
   the first enabled configured generator; generation previously had NO default
   — the entity picked per call via generate_image). Fallback: "Image generation
   is not configured for this." (owner's wording). The tool's visibility widens:
   scenes installed OR generators configured.
4. **Candy (individually shippable, not commitments)** — Ken Burns drift
   (LANDED: 3s settle on arrival, default on; continuous drift is the per-scene
   toggle, default off), normal-map opt-in (PARKED), particles (PARKED), ambient
   audio (MAYBE), scene packs (LANDED — below).

## Scene packs (export/import) — landed 2026-11-15

The sharing path (`src/stage/packs.ts`): users share places with each other
directly; this supersedes the plugin `scenes:` seam idea.

- **A pack is a zip of a scene directory** — `scene.json` at the root plus the
  scene's images under their canonical names (`base.<ext>`, `var-<key>.<ext>`).
  A zipped scene dir IS a pack (the transparency rule: unzip it and hand-edit).
  Export serves the manifest verbatim under `GET /api/stage/scenes/:key/export`
  as `<key>.psycheros-scene.zip`; a singleton wrapper folder (a file-manager
  zip) unwraps on import.
- **Import is install-only** (`POST /api/stage/scenes/import`, multipart): a
  name collision suffixes the key (`-2`, `-3`) — import NEVER overwrites; a pack
  must not clobber a scene the user has customized, delete-first is the update
  path.
- **The entry allowlist is the traversal defense**: only canonical
  lowercase-normalized names are extracted; nested paths and anything else are
  skipped and reported. Declared uncompressed sizes are checked BEFORE inflation
  (zip-bomb guard: 64 entries, 16 MB/entry, 64 MB total).
- **Manifests pass through the normal normalization**; image refs the pack
  didn't carry are stripped (the scan's discovery still rescues a canonical
  `base.<ext>`); unknown lighting slugs are KEPT and reported in the result —
  the deleted-custom revival contract (composes unlit until the light is
  re-added). Import re-warms the scan cache (the delete lesson).

CLAUDE.md (avatar section pointer + this doc) updates ride with the phase that
lands them.

## Test plan

- Gates: `deno check` (CI entry-file form), `deno lint`, `deno fmt --check`.
- Manual matrix: looks (VRM / sprites / flat image) × lighting presets; scene
  with/without variations; theme background present vs absent (reset shows
  theme); avatar system off entirely (scenes still work); mobile and desktop
  viewports; crossfade on scene AND variation change; reduced-motion disables
  drift; conversation switching keeps sticky scenes; scene deletion purges
  mappings and falls back gracefully; tool exercised from chat AND from a Pulse
  (the classic step-7 trap); image-gen-unconfigured `create` message.
- Pixel-wise screenshot verification before trusting any vision-model check of
  the overlay lighting (leading prompts confabulate).

## Risks / gotchas

- **MToon + colored directional light is unverified** — intensity is the proven
  lever; color should work but spike it at the top of phase 2 before building
  the whole preset catalog on it.
- **Scene index bloat** — one line per scene in the tool description; a large
  generated library grows the description every request. Discipline: short
  descriptions, and a cap with "…and K more" if it ever matters (see Open
  questions).
- **`mask-image` on the sprite overlay** — modern evergreen browsers are fine
  unprefixed; keep the vendored-libs support level in mind, not IE-era prefixes.
- **Broadcast globally, compose locally** — `scene_changed` goes out on the
  global channel (HTMX-navigated clients), payloads carry `conversationId` only;
  clients refetch their own state. Same contract as `avatar_settings_changed`.
- **Settings POST overlays onto current settings** (the Flux fragment-save
  lesson) — a scene sub-view save must never wipe manifest fields the form
  didn't render.
- **Purge paths** — `conversation_scenes` rows die with the conversation AND
  with the scene; a stale mapping composes to no scene, never an error.
- **Ken Burns cost** — transform-only animation, paused when the tab is hidden,
  off under reduced-motion; cheap on low-power mobile or not at all.
- **Z-order is load-bearing** — theme bg → stage layer → avatar pane → glass
  panel; the glass blur must read over both backdrop layers.

## Open questions

- **Time-of-day auto-sync** — v1 is manual: the entity knows the time and wears
  the variation. Auto-follow (per-scene variation→timeband map, browser-local
  resolution, live "evening falls" while the tab is open) is a real mechanic
  with real churn; deferred until the manual path proves out.
- **Tool index cap** — how many scenes before the description truncates with
  "…and K more"?
- **Raw hex in the `lighting` param** — v1 resolves preset names and variation
  names only; entity-chosen raw colors are a later call.
- **img2img variant regeneration** ("night version of this") — only if/where the
  configured image backend supports it.

## Future direction (vision, not commitment)

Opt-in normal maps (`normal.png` by filename convention, generated with Laigter)
for true directional sprite lighting — PARKED 2026-11-15; weather particles
(rain, snow, petals) — PARKED 2026-11-15; ambient audio loops per scene (with
voice-ducking) — MAYBE, needs a design pass; parallax on mobile gyroscope; the
shell (entity-shell) consuming the same scene library as its world backdrops;
postcard composites of avatar + scene. Scene sharing via export/import LANDED
2026-11-15 (see "Scene packs" above).

**Setting snapshots for image generation (LANDED 2026-11-15):** `generate_image`
gains `snapshot: true` — photograph this moment. The staged scene's displayed
image (the variation's own, else the base) and the worn look's reference image
ride as the FIRST reference images (the gateway keeps two — the scene and the
self ARE the pair; explicit `anchor_ids` follow). The look reference: an
`anchor.<ext>` file in the look's directory overrides everything (upload in the
look's settings, "Snapshot reference" — model looks need it, their model can't
be sent); else the look's own flat art (the sprite base / the stand-in). The
option is advertised only while the avatar or scenes system is on (the
per-request clone pattern in loop.ts).

**The gap matrix (owner's ruling — a stranger or a strange room in the output is
jarring for companion users):** an ABSENT element is truthfully omitted (no
scene staged = no scene in the picture); a PRESENT-but-unreferenceable element
is a GAP (a staged scene with no image; no self-reference — avatars off, nothing
worn, or a referenceless look). One gap → no generation; the result tells the
entity exactly what's missing and how to substitute (`anchor_ids`, or
description). Two gaps → hard error (setup is broken; the user fixes it). The SA
stanza now also says when scenes are on but nothing is staged
(`<scene staged="false" … />` — the avatar `display="off"` pattern; the lights
vocabulary still rides, lighting works without a scene).

**Polish queue (owner's notes, 2026-11-15 — end-phase):**

1. DONE (2026-11-15) — `set` carries a `lighting` param: scene + light in one
   call (reset words clear the override; a ride-along light applies even when
   the staging itself was unchanged).
2. DONE (2026-11-15) — `lighting` gains `defaultFor:"<scene>"`: worn now AND
   saved as that scene's default (reset + defaultFor clears it).
3. Custom lighting profiles in Settings > Scenes — SIMPLE inline entries (a name
   and the dial values, not full edit sub-view cards), choosable as the user's
   global light or as a scene's default. (This revives the deferred custom-rig
   idea as user-authored presets; "chosen globally" here is an explicit user
   choice, distinct from the no-uninvited-global-default ruling.)

Also landed from the candy list (2026-11-15): the Ken Burns drift — later
REWORKED same-day into the per-scene one-shot settle above (the infinite version
read as dizzying).

**Candy rulings (owner, 2026-11-15):**

- **Custom lighting profiles — DONE (2026-11-15)**: a shared library in Settings
  > Scenes (NOT a global default — any scene may reference one like a builtin
  > preset). Two optional keys with compass directions, ambient, shadeDepth,
  > live sphere preview, derived-and-displayed sprite recipe, cap 12, deletion
  > degrades to unlit.
- **Scene packs are NOT plugins** — sharing happens via **export/import in
  Settings > Scenes** (a scene or a bundle out to a file, back in from a file).
  The plugin `scenes:` seam idea is retired; users share places with each other
  directly.
- **Particles** — PARKED. Loved personally, but suspected low real usage.
- **Ambient audio loops** — MAYBE, later. Genuinely appealing, genuinely hairy
  to do right (voice ducking, autoplay, backgrounding).
- **Normal maps** — PARKED (the gradient overlays + shadeDepth carry the sprite
  lighting story; authoring burden outweighs the gain).
- **Setting snapshots** — YES, and it EXTENDS THE `generate_image` TOOL (not the
  scene tool): when the conversation has a stage, the scene image + the avatar's
  image ride along as anchors and the worn lighting names itself in the prompt.
  Open design question: behavior with NO scene and NO avatar — lean is graceful
  degradation to plain anchorless generation rather than an error (erroring
  removes a capability the tool already has), pending the owner's call.
