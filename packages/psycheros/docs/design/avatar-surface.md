# Feature Design Doc: Avatar Surface

Status: implemented Date: 2026-10-28

## Problem / Motivation

The chat UI had no place to show a companion avatar. Users want to see their
entity — a sprite today, richer sources (an external VRM viewer, native VRM,
Live2D) tomorrow — and voice calls took over the whole screen, leaving nothing
to look at while talking.

## Goals & Non-goals

- Goals: a dedicated avatar region in the chat shell with an on/off display and
  responsive geometry (stacked below the breakpoint or under the visual novel
  lock, side-by-side column above it), per-install settings, an action-drawer
  quick toggle, a docked voice-call layout, and a minimal image renderer
  ("stand-in") so something is visible now.
- Non-goals (phase 2, deliberately deferred): any avatar source beyond the image
  — external-viewer iframe, native VRM, Live2D, mood-swapped sprite sets — and
  live state broadcasting (speaking/mood) into the source. The seams for both
  are defined here.

## Current-state audit

Before this change: `.main` (grid) held `.chat#chat` directly (templates.ts app
shell); the chat pane was full-window width; the voice call was a fullscreen
fixed overlay (`voice.css` `.voice-overlay`, mounted to `document.body` from
`openVoiceChat`); no avatar data existed anywhere (no appearance field in
identity, no avatar assets). No three.js/Live2D in the repo.

## Design decisions

- **The pane lives outside `#chat`, in a new `.chat-wrap`** — conversation views
  and settings fragments swap the contents of `#chat` (HTMX); an app-shell
  element survives those swaps (same rule as the state sub-bar and action
  drawer).
- **Layout driven by body attributes, not pane classes** —
  `body.avatar-on[data-avatar-mode="on"][data-avatar-side]` plus
  `body[data-avatar-geometry="stacked"|"column"]`. One source of truth in
  `avatar.js`: it computes the GEOMETRY attribute from vnLock + the 900px
  matchMedia — CSS and the VRM framing never watch the viewport. Readable by any
  CSS (voice docking keys off the same attributes) and by future sources.
- **The pane is a full-bleed underlay, not a section** (2026-10-28 revision
  after first hands-on): the avatar renders above the app background and below
  the chat content, filling the whole chat area. In visual-novel mode the
  head/torso read in the open space and the rest of the body continues down
  behind the message list; in side-by-side mode the conversation becomes a
  floating glass column and out-of-bounds avatar movement slides beneath it.
  Rejected: a bordered pane section beside/above the chat — it read as an
  embedded iframe, not an avatar in the space. `pointer-events: none` on the
  pane keeps clicks reaching the conversation; future hitbox regions re-enable
  pointer events on their own sub-areas.
- **Conversation-view gating** — the pane shows only when `#messages` exists
  (the conversation-view gate voice.js also keys on): never over settings views
  or the empty state. `htmx:afterSwap` re-checks. The side-mode conversation
  column is gated the same way (`body.avatar-in-conversation`) — settings span
  the window.
- **One panel concept, mode = geometry** (third hands-on revision): the
  conversation is a floating glass panel (`.chat`, `--glass-bg` + blur) over the
  underlay in BOTH modes — visual novel docks it at the bottom as a fixed-height
  (34% — two-thirds avatar above) EDGE-TO-EDGE sheet (no margins, no radius —
  mobile real estate; 2026-10-29), side mode pins it to one screen edge as a
  full-height column (≥900px, width from the sideColumnWidth setting, capped at
  960px, radius on its outer corners only, transparent since the same-day
  revision). Rejected: per-mode message styling (a fade-to-solid scrim in VN vs
  glass in side) — two parallel treatments for the same job drift apart; the
  shared panel keeps one visual language and future sources stay mode-agnostic.
- **One mode + a visual novel lock** (2026-11-10 merge — vn/side were the same
  design at different widths): `mode` is `off | on`; unlocked "on" is responsive
  (column on ≥900px, stacked below — the default), `vnLock` pins the stacked
  presentation at every size for the classic visual-novel look. The pre-merge
  values fold in normalize: `"vn"` → on + locked, `"side"` → on + unlocked. The
  stacked typography knobs apply whenever the stacked presentation is showing —
  including a collapsed column viewport, which previously missed them.
- **Voice-call focus (2026-11-16)**: `voiceFocus` picks the call's presentation
  — `"avatar"` (default) collapses to the stacked look for the call's duration
  (entity centered full-bleed, docked bar; identical to the mobile presentation,
  now on desktop too; a no-op where stacked already rules — vnLock or narrow
  screens), `"chat"` keeps the conversation column beside the entity with the
  bar across the bottom — VIEW-ONLY: the composer hides for the call (yin-yang
  mode's text entry is its own UI inside the voice tools, not the chat
  composer). The collapse rides the existing geometry attribute (avatar.js
  forces stacked while voice-active; voice.js pokes `relayout()` on call
  start/end), and the hide-messages-during-calls rule is scoped to the STACKED
  geometry so the beside mode keeps the chat. One knob, no parallel layout
  machinery.
- **Settings persist per-install server-side**
  (`.psycheros/
  avatar-settings.json`, the flux-settings shape) — a display
  preference of the environment, not per-conversation state and not
  device-local. Defaults `mode: "off"` so existing installs see zero change.
- **POST overlays, never replaces** — the settings-fragment save rule (the flux
  panel bug class); `normalizeAvatarSettings` enum-validates.
- **Voice docking = mount-target branch + CSS variant, not a second overlay** —
  with `avatar-on`, the same fragment mounts into `#chat-wrap` with a
  `voice-docked` class and `body.voice-active`;
  `body.avatar-on.voice-active #chat { display: none }` yields avatar + docked
  bar. The docked form is a COMPACT BAR (2026-10-30 revision — the first docked
  layout reused the overlay's big column and ate the screen): one row (small
  status + single-line ellipsized transcript ticker + 36px controls;
  mobile-first — status and transcript shrink to zero so the controls never
  wrap), glass + top border edge-to-edge; the hold-to-talk pill is a thumb-sized
  row below (min(33vw, 200px) × 52px) when PTT is on; the Test TTS button is
  docked-hidden. Without the avatar, the mount path is byte-identical to before.
- **`.avatar-frame` is the theme-pack slot** — future maximalist chrome
  (borders, ornaments) decorates the frame without touching layout.

- **Avatar State — the entity's awareness of their own representation
  (2026-11-12)**: an `<avatar>` stanza inside situational awareness, built when
  the system is ENABLED (a Settings master switch distinct from display;
  enabling shows the avatar immediately, disabling erases nothing). The stanza
  matches SA's XML house style:

      <avatar display="on" expression="automatic">
        <look name="Study Outfit">Cardigan, glasses, book in hand.</look>
        <pose sustained="true">dance</pose>
      </avatar>

  `display="off"` collapses to `<avatar display="off" />` (the tool stays
  available — state persists behind the curtain). The look is the CONVERSATION's
  worn look, name + optional owner-authored description (look manifests carry
  `description`; the Settings looks list edits it). `expression="automatic"` is
  the mechanism note — the system passively expresses the entity's messages; NO
  per-beat mirror element (chosen expressions are in tool-call history;
  classified ones would invite wrong assumptions mid-generation). `<pose>`
  appears ONLY while a sustained pose is pinned. Strict pin:
  `avatar {action:"pose",
  sustain:true}` pins the body across beats — mood
  beats move the face only (deliberate outranks passive), only a pose or reset
  releases, and the in-memory poses map (frozen-time; a restart ends dances on
  both the stanza and renderer, in agreement) feeds the stanza AND the late-join
  seed (the composed settings carry `pose` so a tab opened mid-dance dances).
  Tool vocabulary unified on POSE (action, SA element, SSE event `avatar_pose`);
  emote/pose/change is the surface.
- **Emote lifecycle — beats as bounded, watched performances (2026-11-13)**:
  expressions are GESTURES, not states. Each beat fires, lives a window,
  resolves to rest. The window ticks only while the page is VISIBLE (Page
  Visibility): an unobserved beat holds until attended — never missed, never
  indefinite (the frozen-time ruling superseded). Per-look emote profiles
  (global default, manifest override): `emoteTrigger` speech | messages | never;
  `emoteWindowLoops` (VRM beats with a matched clip — the beat lives N
  clip-loops, face eases out as the body settles); `emoteWindowSeconds` (sprites
  and clipless beats — N watched seconds). The `emotesEnabled` boolean folds:
  true → messages (old behavior), false → never. Speech trigger: the reply's
  sentences become a TIMELINE (buildBeatTimeline — every sentence classified,
  quiet ones skipped as rest beats, char-fraction weights); the voice pipeline
  reports speechProgress and the client walks beats against playback —
  sentence-by-sentence faces, no more stuck-on-joy. Timeline beats replace each
  other; a beat never outlives its window. Deliberate beats (the tool) are
  exempt — always fire, hold until changed (staging). VRM looks add a LINGERING
  expression: at window end the face eases to `emoteResidual` (global, default
  20%, Avatar tab — not per-look) of the beat's intensity and holds until the
  next beat or reset; face only, sprites rest fully. The speaking/thinking
  sprite slots are GONE: sprites are base + mood overlay; VRM speaking is the
  mouth.
- **Settings — per-look edit views (2026-11-14)**: the settings surface is
  LOOK-CENTRIC (LLM-profile-hub pattern). The Avatar settings page keeps the
  globals (enabled, layout, stacked/side-by-side knobs, the Emotes DEFAULTS
  looks inherit) plus a hub of look cards; each card opens a full-page edit
  sub-view (`/fragments/settings/avatar/looks/:key`, create mode at
  `/looks/new`) holding everything the look IS: identity (name + description),
  the emote profile override, and its source-conditional assets — image
  (stand-in), sprites (base + mood-sprite picker + specific-moods browser), vrm
  (model, zoom, brightness, and an animations note: the look's own pool when it
  has an animations dir, else the shared library). Back returns to the Avatar
  settings page. The upload-target picker is GONE — uploads happen inside a look
  and target it by construction. Creating a look does NOT change the everyday
  default (that's an explicit action in the view). vrmZoom/vrmBrightness are
  per-look knobs on the look's PATCH route (the settings-POST routing to the
  active look remains for back-compat). The mood-sprite delete route takes
  `?look=`. The hub renders even while the avatar system is disabled — managing
  the wardrobe with the curtain closed is legitimate.
- **Sprite positioning and zoom (2026-11-14)**: in column geometry the sprite
  centers in the AVATAR AREA (the pane minus the chat column), not at the screen
  edge. The frame itself stays full-width and centered — the VRM canvas sizes
  off the frame's clientWidth and runs its own column-shift framing, so
  shrinking or padding the frame would double-offset the 3D view; instead a
  full-column inline MARGIN on the img shifts the flex-centered sprite by half
  the column (pane center → area center; margin percentages resolve against the
  parent, transforms against the img). Per-look `spriteZoom` (manifest, 0.5–3,
  default 1) scales both frame imgs from the TOP via a CSS var — zoom crops
  toward the face (bust framing), 1 = full figure; the crossfade overlay rides
  the same var so fades stay aligned mid-zoom. The look PATCH route broadcasts
  `avatar_settings_changed` (the store always did; manifest edits used to reach
  only the editing tab).
- **Custom sources as looks — the plugin seam (2026-11-14)**: a look's `source`
  may be ANY lowercase slug, not just the built-ins. Out-of-tree renderers
  register via `window.PsycherosAvatar.registerSource(id, impl)` (the seam that
  always existed) and their plugin DECLARES the ids (`avatarSources` manifest
  field), which (a) lists them in the create-look form and (b) hands the look
  view's ASSETS section to the plugin's `lookFragment(look, ctx)` export — every
  avatar, built-in or custom, is managed in exactly one place: its look. One
  look = one source = one renderer. A disabled plugin's looks show a quiet note;
  an id nothing declares renders nothing (one console.warn). Core knows nothing
  about any specific pipeline — the same seam serves any external avatar
  technology whose licensing or privacy keeps it out of this repository. Voice:
  a source may declare `takesOverVoicePlayback` (voice.js then skips raw TTS
  frames — the source's performed takes carry the audio), and the voice pipeline
  emits the completed turn's utterance to in-process subscribers
  (`onReplyAudio`, PCM16 WAV) — the generic seams an ambient performed pipeline
  needs, with zero pipeline knowledge in core.
- **A pipeline can be written from outside this repository (2026-11-27):** two
  things a renderer needs were reachable only by importing host source. The
  composed settings now carry `lookKey` (which look is worn — two looks can
  share one source, and the settings named no look before), and the plugin
  services carry `dataRoot` (a look's files live in
  `<dataRoot>/.psycheros/avatar/looks/<key>/`). The author's guide is
  [`docs/avatar-pipelines.md`](../avatar-pipelines.md) — a complete template
  plugin whose code blocks a test installs and drives. The create-look form
  keeps plugin sources in their own group, "Custom pipelines (from plugins)",
  named for the plugin; until then they sat among the built-ins as
  `<plugin name> (<source id>)`, which said nothing about what they were, and a
  look's card and chip showed the bare id. The entity's `pose` action reaches a
  pipeline's look as it does a 3D model's — the tool refuses only sprite sets
  and single images — and the pose payload (the `avatar_pose` event, the
  sustained pose, the composed settings) carries the clip's `url`, since a
  pipeline's renderer has no manifest to resolve a file name through. A named
  action needs no such opening — the scan is not gated by source — but a
  pipeline's look page has no upload box for one, so the plugin places the file
  and calls `POST /api/avatar/look/:key/rescan`. Rejected: declaring per-plugin
  pose vocabularies (a pose is already one thing — a clip of the animation
  library; a pipeline with named actions of its own has the look's special
  emotes). Rejected: leaving the id as the label with a hint beside it (the card
  and chip have room for no hint).
- **Speaking mouth (2026-11-12)**: driven by real visemes from the live TTS
  audio — wawa-lipsync (vendored, MIT) classifies a parallel analyser tap on the
  playback gain into the 15-viseme Oculus set. Vowels map to VRM's standard
  mouth shapes (consonants to nearest; PP = closed); volume opens the jaw UNDER
  the shape (shape-only driving reads as a barely-moving mouth); mouth
  expressions ease 3x faster than mood faces (moods glide, speech articulates);
  the lipsync analyser's smoothing runs at 0.5 (below the Web Audio default) for
  syllable-speed response. Tuning telemetry rides the voice debug log (`mouth`
  category, POSTs to /api/voice/log, gated by voiceChatDebug). The old sine jaw
  survives only as the no-viseme-data fallback.

## Token / API surface changes

- Endpoints: `GET/POST /api/avatar/settings` (globals overlay-merge;
  `vrmZoom`/`vrmBrightness` posts route to the active look's manifest),
  `POST /api/avatar/image` (multipart, ≤8 MB, jpg/png/webp; `type` field picks
  the stand-in or a sprite slot), `POST /api/avatar/model` (.vrm, ≤64 MB,
  original filename kept), `POST/PATCH/DELETE /api/avatar/look…` (wardrobe),
  `GET /fragments/settings/avatar`, static `/avatar-assets/*` →
  `<dataRoot>/.psycheros/avatar/`.
- Browser API: `window.PsycherosAvatar` (`refresh`, `setMode`, `cycleMode`,
  `saveFromUI`, `uploadFromUI`, `uploadSpriteFromUI`, `uploadModelFromUI`,
  `setVrmZoomFromUI`, `saveSliderFromUI`, `setState`, `getState`,
  `registerSource`) in `web/js/avatar.js`; event `psycheros:avatar-changed` on
  settings changes.
- Settings shape (persisted globals only):
  `AvatarSettingsGlobals { mode: off|on, vnLock, side, vnTextScale,
  vnMessageSpacing, sideColumnWidth, emotesEnabled, defaultLook }`
  — every visual field on the client-facing `AvatarSettings` (source, imageUrl,
  sprites, vrmModelUrl, vrmZoom, moodSprites) is COMPOSED at read time from the
  active look's discovered directory, with `lookKey` naming that look.
- CSS vars set on body by avatar.js: `--avatar-text-scale`,
  `--avatar-msg-spacing`, `--avatar-col-frac`.
- No new `--c-*` tokens (existing bg/border/glass tokens only).

## Migration & backwards compat

None needed — new settings file; missing file = defaults (`mode: "off"`,
identical pre-feature behavior). The `.chat-wrap` wrapper preserves the old flex
chain (`layout.css`) so avatar-off is visually unchanged.

## Phasing

1. This doc's surface (shipped): settings module + routes + fragment +
   shell/CSS/JS + drawer row + voice docking + image stand-in.
2. Sources (partially shipped 2026-10-28): **image**, **sprites**
   (neutral/speaking/thinking, client-signal driven), and **vrm** (three.js +
   three-vrm, display + blink + breathing + look-at, no animation files or
   lip-sync yet) — see "Source registry" below. Still future: external-viewer
   iframe (postMessage bridge on the viewer side; waits on separate
   Animates-side work), mood-keyed sprites, Live2D (out-of-tree plugin: MIT
   wrapper only, operator supplies the proprietary Cubism Core themselves —
   revenue-tiered Live2D terms must stay between each operator and Live2D, not
   distributed by this repo).
3. Live state: thinking (chat stream) + speaking (voice playback) flow
   client-side through `PsycherosAvatar.setState`. **Mood emotes v1 shipped
   2026-10-29, hardened 2026-10-30** (`src/avatar/mood.ts`): per entity turn,
   the entity's expressed output is scored by the shared vad-bert classifier,
   stored per-conversation (last-wins, no decay, no Lately, no
   cross-conversation bleed — "time freezes between messages"; in-memory,
   cleared by restart), and pushed as `avatar_mood` SSE (globally —
   conversation-targeted events miss HTMX-navigated clients). Inference reads
   the PEAK SENTENCE of each half (thinking and content both, more expressive
   wins — long narrative replies dilute whole-text word-affect); a quiet floor
   (raw intensity < 0.25) displays neutral so the face rests; a display gain
   (×2.5, naming only) keeps expressive turns namable; strong peaks in naming
   gaps fall back to the unguarded nearest term. Display resolution is a
   two-tier vocabulary: the score is named via the emotion catalogue; an
   exact-term sprite/animation wins, else its UMBRELLA (joy / sadness / anger /
   fear / surprise / affection — every term auto-assigned by catalogue geometry,
   a derived feelings-wheel, with wheel overrides where geometry clashes: the
   interpersonal-warmth family + thrill → surprise). Precedence: speaking >
   thinking > mood > neutral. **Variant takes**: sprites AND animations pool
   numbered files per term (`anger.png` + `anger2.png`, or `anger2.bvh` —
   trailing number is a take, not a name); a beat rolls a random take,
   re-rolling on each new beat. **Hold-state**: a named beat plays its clip ON
   LOOP and holds until the next beat (frozen time applies to the body); quiet
   beats return to the calm idle pool (standing neutral clips ONLY — random
   dances/actions were rejected as masquerading emotes). User-message mirroring
   was REJECTED for display (a steely reply to yelling must not emote as
   yelling) — user-message ingest returns in v2 as state perturbation. The model
   is provisioned via Settings > Flux (Flux itself does not need to be enabled);
   the avatar settings surface the model status. Hooks: EntityTurn
   generation-persist (loop.ts) + Flux recordEgoMessage (flux/mod.ts). **VRM
   expressions ship on the same beat** (umbrella → preset map with per-model
   fallbacks, exact custom-expression names win, eased weights, gentle 'aa'
   mouth while speaking). **Dynamic reframing**: the camera re-measures the LIVE
   animated pose periodically and eases to track it (kneels/crouches stay in
   frame); structural changes (mode/zoom/resize) snap; hysteresis damps loop
   noise. **Framing**: side placement shifts the projected frame
   (setViewOffset), never the camera — a lateral camera views the model off-axis
   (a 3/4 angle); the camera stays dead-center with gaze tracking on.
   External-engine ingestion consumes the same `avatar_mood` payload /
   `setState({mood})`.

## Source registry (phase 2)

`web/js/avatar.js` hosts a registry of sources implementing
`{ id, mount(frame, settings), settingsChanged?(settings), setState(state),
unmount() }`,
selected by the `source` settings field.
`window.PsycherosAvatar.registerSource(id, impl)` is the out-of-tree seam — a
plugin (Live2D) or external-viewer bridge registers a source and becomes
selectable by posting `{ source: id }`.

- **image / sprites** are zero-dependency (share `#avatar-image`; never mounted
  simultaneously). Sprites fall back: speaking → thinking → neutral → empty.
- **vrm** dynamic-imports `avatar-vrm.js` only on mount — sessions using other
  sources never download the 3D libraries. Async mounts are guarded by a token;
  a stale mount unmounts itself.

### Vendored 3D libraries

Pinned copies under `web/vendor/` (three@0.180.0: three.core.js,
three.module.js, loaders/GLTFLoader.js, utils/BufferGeometryUtils.js;
@pixiv/three-vrm@3.5.5: three-vrm.module.min.js — all MIT; see
`web/vendor/README.md`). The bare `"three"` specifier resolves via ONE import
map in the templates.ts `<head>` — **it must precede every
`<script type="module">`** or it silently fails. `web/vendor/` is excluded from
deno lint/fmt (upstream builds, not our code).

### State hooks

- thinking: `psycheros.js` where `isStreaming` is set/cleared (sendMessage
  - retryMessage paths; the clear sites cover error and stop).
- speaking: `voice.js` where `playbackPlaying` becomes true
  (drainPlaybackBuffer), false (source.onended utterance-end branch), and in
  endVoiceCall cleanup.

## Test plan

- Automated: `tests/avatar_settings_test.ts` (defaults, enum rejection,
  round-trip).
- Manual matrix: mode × {off, vn, side} × {<900px, ≥900px} × {side left, right};
  voice call × {avatar on, off}; settings round-trip across daemon restart;
  upload jpg/png/webp; avatar-off pixel-comparison with pre-change screenshots.

## Risks / gotchas

- `.avatar-pane[hidden] { display: none }` must stay — the pane's
  `display: flex` defeats the `hidden` attribute without it.
- The `.chat` flex chain now depends on `.chat-wrap` (layout.css); removing the
  wrapper's flex rules unpins the input area from the bottom. `.chat-wrap` also
  anchors the absolutely-positioned pane (`position: relative`).
- `refreshActionState` reads the LAST fetch slot for avatar settings — new
  fetches must be appended after it, not spliced in.
- Voice docking keys off `body.avatar-on` at call start; a mode change mid-call
  doesn't re-dock (acceptable — calls are short).
- The underlay image is height-filled (`height: 100%; width: auto`) — a narrow
  viewport crops the image's sides, never its height. Framing control
  (zoom/anchor) belongs to future sources, not the surface.

## Open questions

- None open. (The VN readability question closed with the unified glass panel —
  a scrim variant over very busy avatars remains an option if the blur ever
  proves insufficient.)

## The avatar omnitool + sets (2026-10-30)

**`src/tools/avatar.ts`** — the entity's embodiment agency, one tool, three
actions (first-person description; the per-install wardrobe line is appended
per-request via the skills-index clone pattern in loop.ts):

- **emote** — a deliberate beat: fuzzy-matched catalogue term, axes from the
  term's own coordinates (÷2 organ scale, no classifier — works without the mood
  model), pushed through the SAME beat pipeline (face/body/sprites/future
  sources all react). Suppression: the deliberate choice overrides that turn's
  inference for the WHOLE turn — tool-loop turns persist generations before AND
  after the tool runs, so a one-shot flag gets consumed by the wrong one
  (timestamp-pair guard: `deliberateAt > lastInferenceAt` skips inference; the
  guard clears naturally next turn).
- **move** — a movement FAMILY (`dance`, `wave`, `jump`, `sit`, `kneel`, `lay`,
  …): alias map → token-contains → fuzzy against the animation filenames, random
  take server-side, broadcast as `avatar_move` (renderer plays it held like a
  beat; the face is untouched). Never named specific files — families only
  (owner's ruling), and NO `list` action (impractical — the wardrobe rides in
  the description instead, it's small). RESET: a reset word (`neutral`, `idle`,
  `stop`, `rest`, `relax`, `standing`, `still`, …) broadcasts a null-file move —
  the renderer returns to the calm idle cycle (the entity's way out of a held
  dance). The same words as an EMOTE (`emotion: "neutral"`) rest the face with a
  quiet deliberate beat.
- **change** — wardrobe switching: exact then fuzzy match against the discovered
  looks on disk (`scanLooks`), via `switchActiveLook`; every mutation broadcasts
  `avatar_settings_changed` (the multi-tab settings sync).

**Looks — the wardrobe is directories** (2026-11-10 redesign; replaces the
settings-driven sets): **the directory IS the look.** Disk is the truth;
settings shrink to globals + which look is worn. This kills the whole class of
"multiple looks not working" bugs at the root — the old write-through mirror
meant settings stored URLs that could cross-stamp between looks under concurrent
mutations, and API-created looks were born pointing at their own nonexistent
animations folder.

```
.psycheros/avatar/
├── animations/              # SHARED pool; a look without its own dir uses this
└── looks/<slug>/
    ├── look.json            # { name, source, vrmZoom?, vrmBrightness? } — the only per-look state
    ├── <anything>.vrm       # the model, ORIGINAL filename kept (provenance;
    │                        #   an upload removes other .vrm — one model per look)
    ├── stand-in.<ext>       # the image source's picture
    ├── sprite-neutral|speaking|thinking.<ext>
    ├── sprite-mood-<term>(-N).<ext>   # variant takes
    └── animations/          # OPTIONAL own pool; absent = shared
```

- **Discovery** (`looks.ts`): `scanLooks` walks `looks/*/`, reads manifests, and
  derives every visual field from filename conventions. The result is cached
  (`getCachedLooks` — the SYNC surface; composed settings reads, the tool
  description, and the fragment all hit it). **Every file/manifest mutation MUST
  `invalidateLookCache()` + re-scan** — a mutation that forgets leaves a stale
  avatar.
- **Read-time composition** (`settings-store.ts`): `getAvatarSettings()` returns
  the same `AvatarSettings` shape clients always read, with visual fields
  composed from the ACTIVE look's discovery. No write-through, no mirror, no
  cross-stamp — settings hold no URLs.
- **Manifest writes**: uploads land files AND re-point the look's `source`
  (stand-in → image, sprite → sprites, model → vrm); `vrmZoom`/`vrmBrightness`
  saves route to the active look's manifest (both are per-model). Uploads into a
  look with no directory yet CREATE it — first-run "just upload" keeps working.
- **Wardrobe routes**: `POST /api/avatar/look {name, source}` creates +
  switches; `{name}` alone switches; `PATCH …/:key {name}` renames (display name
  — the folder slug is immutable); `DELETE …/:key` removes the directory (files
  die with the look; never the active or only one).
- **Animations**: `resolveLookAnimationsDir` picks the look's own `animations/`
  when present, else the shared pool — a look is never born without animations.
  The animations endpoint returns per-file `url`s (own-pool files serve from
  `/avatar-assets/looks/<key>/animations/`).
- **Migration** (`migrateLegacyLooks`, runs at load): flat assets →
  `looks/default/`, `sets/<key>/` → `looks/<key>/`, manifest written from the
  old set config, settings JSON shrinks to globals, the shared `animations/`
  untouched, a legacy `sets/<key>/animations` symlink is DROPPED (absent own dir
  = shared pool — identical behavior).
- **Per-conversation dressing (2026-11-12)**: "default" is a ROLE any look holds
  (`defaultLook` in globals — `looks/default/` is just an ordinary look), worn
  everywhere unstaged. The entity's `avatar` tool `change` dresses THE
  CONVERSATION it's spoken in — the mapping persists (`conversation_looks`
  table, mirrored in-memory for sync composition) until the entity changes again
  or resets (`look:"default"` clears it); `everywhere: true` re-tags the
  default. NO user-facing per-conversation picker (owner's ruling — the mapping
  is the entity's stagecraft). Composition takes an optional conversationId
  (`getAvatarSettings(convId)`, `getWornLookKey(convId)`); a mapping to a
  deleted look falls back to the default, and deleting a look purges its
  mappings. The `avatar_settings_changed` SSE payload is `{conversationId}` only
  — each tab refetches `/api/avatar/settings?conversationId=<open>` and applies
  its own truth (the mood-precedent client-filter pattern; a tab viewing a
  dressed conversation can never get default-composed visuals).
  Animations/mood-sprites endpoints take the same param; uploads and per-model
  knobs configure the DEFAULT look.
- NO nsfw gating (owner's ruling 2026-10-30: gating is rejected on principle;
  content an operator doesn't want is content they don't install). Settings UI:
  a "Looks" section (switch = set default, create, rename, delete) rendered from
  the scan; upload sections configure the default look implicitly.

## Future direction

Hitbox regions on the underlay (re-enable pointer events per region); scene-type
sources that claim the background layer itself (replacing the app background
when the source is a whole scene — avatar layer vs scene layer); theme-pack
frame chrome on `.avatar-frame` (early-2000s maximalist customization); per-mode
avatar framing (VN close-up vs side full-body); mood-reactive sprite swaps once
Flux mood state is wired to `setState`; **an `emote` tool** the entity calls to
deliberately play a named expression on their own avatar (next-phase item,
2026-10-30 ruling — the entity gets agency over their face, riding the same
`setMood`/sprite-resolution pipeline); mood→animation mapping (the BVH test
pack's emotion-named clips — anger.bvh, caring.bvh — are a ready hook); VRM
expression blending; the Expression subsystem (decoupled organ, per-conversation
state + general mood layering).
