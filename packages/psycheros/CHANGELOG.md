# Changelog

All notable changes to the Psycheros harness daemon are documented here. The
format follows [Keep a Changelog](https://keepachangelog.com/), and this package
follows [Semantic Versioning](https://semver.org/).

## [1.2.0] - 2026-12-29

**A bridge device is a device, whatever its bridge is, and a stream is a stream,
whatever it measures.** A device a bridge app reports for no longer has to be
typed into a form before the entity can see it, a stream with no name of its own
here is kept and shown all the same, the words around these devices stop saying
Bluetooth, and the bridge socket is kept alive from the daemon's side.

### Added

- Added Nano Banana 3 (`gemini-nano-banana-3`) to the Google AI Studio image
  generator model list.
- Bridge devices can send any data stream; unnamed streams are kept and shown.
- Bridge devices are added automatically when their bridge announces them.
- Added keep-alive pings so idle bridge connections stay open.
- GPS readings may carry a label and accuracy.
- Bridge apps can send and receive arbitrary JSON messages.

### Fixed

- Fixed connection failures with OpenAI's gpt-6 models (gpt-6.2-sol,
  gpt-6.1-terra).
- Fixed the knowledge graph type filter resetting to All after a save.
- Fixed the audio recording button getting stuck on mobile.
- Fixed silent camera failures: the page now says when access was denied.
- Fixed audio files greyed out in the file picker on iOS.
- Fixed editing your own messages in imported chats.
- Fixed connection failures on endpoints that don't allow turning reasoning off
  (OpenRouter's reasoning-mandatory models).
- Fixed gpt-5.6+ tool calls failing through proxies that wrap provider errors
  (OpenRouter).
- Fixed two bridge messages overwriting each other's device-profile save.
- Fixed empty readings batches counting as having seen the device.
- Fixed `ble_device`'s list missing devices an app reports for.
- Fixed malformed readings reaching the store or the device profile.

### Changed

- Renamed the device group to "Bridge devices" (was BLE); tool name and JSON
  keys unchanged.

## [1.1.6] - 2026-12-17

**The import ledger now knows when an import landed.** If old history was
imported and the update came later, the days a continued conversation gained in
between were filed as already remembered — and quietly never written. The
ledger's line is now the import's landing moment instead of the update's, and a
one-time repair hands the swallowed days back to the nightly catch-up on the
next start.

### Added

- A captioner's own custom instructions, and one description per caption.

### Fixed

- Continued imported threads keep every day after the import landed, even on
  installs that updated long after importing.
- Installs already bitten get their swallowed days back automatically on the
  next start — no database surgery needed.

---

## [1.1.5] - 2026-12-16

**Three more ways a day could go wrong, fixed.** Busy Discord days were quietly
losing their first hours; rerolls were stacking duplicate copies of a day; and
listening profiles couldn't reach servers that don't speak the OpenAI shape.

### Fixed

- A busy Discord day is summarized whole. The daily memory's Discord stage used
  to squeeze the day into one request and discard the overflow from the front of
  the list — whole channels vanished while every conversation was still marked
  as processed, so the lost hours never came back. One reported day lost 170 of
  231 messages this way.
- A reroll replaces the memory's own lines however the model wrote their tags.
  The reroll used to match tags so literally that it mistook every one of the
  entity's own lines for another writer's: the old entry stayed beneath the new
  one, and each reroll added another copy.
- A Custom listening address is the full transcription endpoint, called exactly
  as written. It used to append an OpenAI path to whatever was saved, so a
  server with a path of its own was unreachable at any address. Saved profiles
  carry over automatically.

### Added

- ElevenLabs in the listening dropdown.

---

## [1.1.4] - 2026-12-15

**Daily memories heal.** A leftover of the import era could stop new daily
memories from ever being written again — one unreadable old index, hit once a
night, silently starved every day after it. Installs hit by this find the whole
gap regenerates from history on first boot. Imported threads are remembered too:
their past stays as it was, and what's said in them now lands in daily memories
like any other conversation.

### Fixed

- **Daily memories no longer stop permanently.** A single unreadable old index
  no longer starves every day queued behind it, and days lost while it was
  broken regenerate from message history.
- Imported threads join daily memories. Inactivity pulses and the entity's sense
  of your last message count them too.
- A summary that runs out of room mid-sentence is never filed as a memory — the
  day retries on the main model, and if it still can't finish it waits instead
  of lying.
- Helper models that think by default are told to stop before writing small
  jobs: GLM 4.5+ and DeepSeek hybrids get an explicit off-switch, Qwen3+ helpers
  on Model Studio get theirs, and anything through OpenRouter gets the unified
  switch. Summaries carry their own output budget instead of inheriting a
  chat-sized one.
- Local MCP servers gain an environment variables box. Editing a server keeps
  its saved environment, Cancel closes the editor, stale external MCP sessions
  heal, and Connect & Browse tests a server with its saved key.
- The daemon's pages can no longer load content from another host.

---

## [1.1.3] - 2026-12-02

**Critical fix for entity backups.** On 1.1.2 and earlier, an export saved
significant memories in a form a later import would erase — backups included.
Make a fresh export on this build to replace older backups. Already imported a
backup on 1.1.2 and lost significant memories? Importing that same saved backup
on this build recovers them.

### Fixed

- **Entity export/import no longer erases significant memories** (see above).
- Voice replies hold through slow text-to-speech responses instead of cutting
  off mid-reply.
- Captioner profiles accept any Google AI Studio model — type the model name;
  the common suggestions still offer themselves.
- The image debug SSH server generates and offers ed25519 host keys only.

---

### 1.1.2 Changed

- Scene and audio-clip tools start switched off — turn them on when you want the
  entity using them.

### 1.1.2 Fixed

- **OpenRouter image generation** — requests now go through the provider's
  Images endpoint, and the image size always rides along.
- Workspace sessions start on Linux machines whose layout has no `/lib64` (musl
  distros, some Debian/Arch installs), and find an OpenCode installed via npm
  under your home folder.

---

### 1.1 Big New Features

- **User-made avatars.** 2D sprite sets, 3D VRM models, or fully custom
  pipelines via plugin. Moods show on their face and in how they move, idle
  animations keep them alive, lipsync follows their voice, special emotes are
  things they perform on purpose, and each conversation can wear its own look
  from the wardrobe.
- **Scenes & staging.** Places with their own lighting — rigs, presets, and a
  custom light library; scenes the entity can paint themselves; import/export
  packs; slow camera drift so staged shots feel alive.
- **Live camera frames in voice calls.** A live camera view joins the call.
- **Audio clips.** The entity can send audio clips and files.
- **MCP client.** The entity can use external MCP servers as tools.

### 1.1 Changed

- Worker model failover — a failing worker model hands the job back to the main
  model.
- Secure remote access toggle — put an HTTPS front (Tailscale) on your instance
  with one switch.
- New image providers — NovelAI, SD-WebUI, and ComfyUI (custom ComfyUI workflows
  included), plus multiple captioner profiles with test buttons and custom
  captioning endpoints.
- A standalone image library, with its own export.
- Data Vault — search, tags, document dates in RAG, and optional Obsidian
  integration.
- Entity export — exports in parts, so big entities stay manageable.
- Workspace — runs on OpenCode 2, with follow-up questions to finished sessions
  and read-only memory access.
- Flux — your custom instructions ride along with Flux turns, plus new organ
  tools and chip toggles.
- Conversation fonts — pick one, or upload your own.
- Interface text size and line height, applied live.
- Settings cards ordered by how often you reach them, with profile duplicate and
  set-active buttons.
- Action drawer LLM quick-switch, and honest row names (Voice Call, Connection).
- Settings and the Knowledge Graph fit a phone screen.
- Frosted-conversation blur and tint dials; VN spacing knobs drive line height
  too.
- Chat read-aloud, with vocal emotes.
- Desktop notifications, opt-in, with a test button.
- DST-aware scheduling and a better timezone picker.
- Lorebook triggers only fire on your words.
- Per-profile reasoning effort, and a "use the model's default sampling"
  connection switch.
- Bluetooth devices show in the awareness block; wrap-around cron ranges parse
  again; every vault document is taggable from its page.

### 1.1 Fixed

- Docker image builds again (1.1.1): onnxruntime-node's postinstall tries to
  side-load a CUDA tarball whose URL is dead, which broke `docker build` — the
  image build now skips it. CPU inference is unaffected.

- **Voice & calls** — calls no longer drop on web installs; a crashed call
  doesn't block redial; call layout stops squishing; quiet audio isn't
  misdetected as MP3.
- **Workspace** — waiting-on-approval steps aren't killed as hung; cancel stops
  and says so; session states tell the truth.
- **Memory & entity data** — imports keep every memory bullet; rerolls stop
  clobbering neighboring writers; restored exports keep what the entity sees;
  the graph editor can save the Self node.
- **Data Vault** — vault chunks survive the migration and store again.
- **Avatars & mood** — VRM mount crashes fixed; crossfades don't ghost or
  bounce; mood emotes actually fire and stop latching; lipsync and TTS audio
  quality fixed.
- **Flux** — saving settings no longer multiplies the corroboration window by
  60,000; a deleted pulse can't take the daemon down; organ timers can't leak
  into ghost probing.
- **LLM & providers** — models that refuse tools-with-reasoning get reasoning
  off; Test Connection sends exactly what you configured; Gemini image
  generation retries transient failures.
- **Settings & UI** — no more console errors on settings pages; the export
  downloads in every browser; the gallery view is restored; Discord times use
  your timezone; anchors mark missing pictures.

## [1.1.1] - 2026-11-28

### Fixed

- Docker image builds again: onnxruntime-node's postinstall tries to side-load a
  CUDA tarball whose URL is dead, which broke `docker build`. The image build
  now skips it — CPU inference is unaffected.

## [1.1.0] - 2026-11-28

### Added

- **User-made avatars.** 2D sprite sets, 3D VRM models, or fully custom
  pipelines via plugin. Moods show on their face and in how they move, idle
  animations keep them alive, lipsync follows their voice, special emotes are
  things they perform on purpose, and each conversation can wear its own look
  from the wardrobe.
- **Scenes & staging.** Places with their own lighting — rigs, presets, and a
  custom light library; scenes the entity can paint themselves; import/export
  packs; slow camera drift so staged shots feel alive.
- **Live camera frames in voice calls.** A live camera view joins the call.
- **Audio clips.** The entity can send audio clips and files.
- **MCP client.** The entity can use external MCP servers as tools.

### Changed

- Worker model failover — a failing worker model hands the job back to the main
  model.
- Secure remote access toggle — put an HTTPS front (Tailscale) on your instance
  with one switch.
- New image providers — NovelAI, SD-WebUI, and ComfyUI (custom ComfyUI workflows
  included), plus multiple captioner profiles with test buttons and custom
  captioning endpoints.
- A standalone image library, with its own export.
- Data Vault — search, tags, document dates in RAG, and optional Obsidian
  integration.
- Entity export — exports in parts, so big entities stay manageable.
- Workspace — runs on OpenCode 2, with follow-up questions to finished sessions
  and read-only memory access.
- Flux — your custom instructions ride along with Flux turns, plus new organ
  tools and chip toggles.
- Conversation fonts — pick one, or upload your own.
- Interface text size and line height, applied live.
- Settings cards ordered by how often you reach them, with profile duplicate and
  set-active buttons.
- Action drawer LLM quick-switch, and honest row names (Voice Call, Connection).
- Settings and the Knowledge Graph fit a phone screen.
- Frosted-conversation blur and tint dials; VN spacing knobs drive line height
  too.
- Chat read-aloud, with vocal emotes.
- Desktop notifications, opt-in, with a test button.
- DST-aware scheduling and a better timezone picker.
- Lorebook triggers only fire on your words.
- Per-profile reasoning effort, and a "use the model's default sampling"
  connection switch.
- Bluetooth devices show in the awareness block; wrap-around cron ranges parse
  again; every vault document is taggable from its page.

### Fixed

- **Voice & calls** — calls no longer drop on web installs; a crashed call
  doesn't block redial; call layout stops squishing; quiet audio isn't
  misdetected as MP3.
- **Workspace** — waiting-on-approval steps aren't killed as hung; cancel stops
  and says so; session states tell the truth.
- **Memory & entity data** — imports keep every memory bullet; rerolls stop
  clobbering neighboring writers; restored exports keep what the entity sees;
  the graph editor can save the Self node.
- **Data Vault** — vault chunks survive the migration and store again.
- **Avatars & mood** — VRM mount crashes fixed; crossfades don't ghost or
  bounce; mood emotes actually fire and stop latching; lipsync and TTS audio
  quality fixed.
- **Flux** — saving settings no longer multiplies the corroboration window by
  60,000; a deleted pulse can't take the daemon down; organ timers can't leak
  into ghost probing.
- **LLM & providers** — models that refuse tools-with-reasoning get reasoning
  off; Test Connection sends exactly what you configured; Gemini image
  generation retries transient failures.
- **Settings & UI** — no more console errors on settings pages; the export
  downloads in every browser; the gallery view is restored; Discord times use
  your timezone; anchors mark missing pictures.

## [1.0.2] - 2026-10-26

> **⚠ SECURITY — a global internet security issue affects older Deno versions.
> If you're running from source (not the launcher), UPDATE YOUR DENO VERSION.**
> Compromised eMudhra certificate authorities (CVE-2026-111943) ride in the
> trust stores of Deno releases before 2.9.8 — anyone on an older binary should
> upgrade no matter what they run. The launcher ships its own updated runtime,
> so app users are covered by updating the app. Running from source: pull this
> release and run `deno upgrade` (2.9.8 or newer; the repo pin is
> `.deno-version`, and the boot-time version guard now announces drift).

### Added

- The entity now sees Discord **server nicknames** — message authors are shown
  by the name that server knows them by (nickname first, then account display
  name, then raw username), so addressing matches the server you're actually in.

### Fixed

- Admin imports (vault, images, entity data) report progress as they run and
  survive dropped progress streams — closing the browser tab mid-import no
  longer breaks the run, and the summarization ledger round-trips correctly.

---

### 1.0 Big New Features

Alright, first off, we are officially celebrating this being version **Psycheros
1.0**.

That's right, it's complete!

> _and by complete I mean I just emotionally needed it to be 1.0 so I feel like
> I built a whole-ass thing and not just infinite beta. we both know I am never
> satisfied — must continue building like some kind of roided up termite._

### Much-requested upgrades

- **Native multimodal support!** Right now it's just images. There's a check box
  in each LLM connection profile.
- **Psycheros is caching-friendly now!** Toggle in each LLM connection profile
  to flip it on. Your endpoint may not support a system role after the user
  role, so just be warned. But if it does — enjoy those lower costs and prefill
  times!
- **Workspace outputs stop truncating!**
- **Image gen toolcalls stop truncating also!**
- Other fun and sexy bug fixes.

### Entity Flux!

It's here! What the fuck is it, you ask? _Great question!_

> _god this made so much more sense in my head_

Flux is a persistent presence nervous system, an additional layer that can be
flipped on to give more depth to the entity. It focuses on near-real-time
interaction, small local processing, a continuous subconscious process,
spontaneous thoughts and messages, and the ability to attach senses. You can
essentially hang out with the entity less like two people writing letters back
and forth, and more like just being in the same room.

Flux is not a simulation-shaped process, but rather an organic-shaped dynamic
system designed for emergence. There is a LOT going on under the hood — please
feel free to poke around in the code.

I tried to make it resource conscious for both cloud API and local inference
users, and some features may push your computer a bit.

More info in the user guide.

### Added

- **Entity Flux** — shipped as the new `entity-flux` package (v0.1.0) with full
  harness integration: the Voice-Chat pattern overlay, dreams v1, scoped
  routed-turn streaming, and the ego-speech self-seed.
- **Self-hosted gateway image generation.** A generator slot can now point at a
  gateway exposing an OpenAI-ish image contract (`baseUrl` + bearer key +
  optional route path, default `/v1/images/generations`; model id optional and
  omitted from requests when unset): reference images ride a raw base64 `images`
  array (max two — anchors, chat attachments, and iteration input are sent in
  that priority order with a tool-result note on overflow), and long generations
  stream as SSE with success decided only by the terminal `image.completed`
  event, validated for size and PNG signature before save. Canvas requests are
  snapped to enrolled presets when the configured shape would be rejected
  (bounds, 32-pixel alignment, pixel cap, 3:1 ratio); step counts of 40 or more
  map to the quality tier, which is text-only. Non-JSON gateway failures
  (proxies, WAF pages) are summarized readably instead of surfacing raw HTML.
- **Boot-time Deno version guard.** The daemon checks the running Deno against
  the repo's `.deno-version` pin at startup and prints fix instructions on
  mismatch, so runtime drift announces itself instead of surfacing as confusing
  breakage.
- entity-core 0.7.0 ships alongside: an instance registry with embedding sweep,
  and embedding rebuild notifications with watchdog grace and a visible
  re-index.

### Changed

- `generate_image` tool guidance now covers gateway generators: prompts are
  written as natural-language prose (subject-first sentences, literal in-image
  text quoted with its placement named) rather than tag lists, and
  `negative_prompt` sent to a guidance-free gateway is not transmitted (the
  contract rejects it); the tool result says so and the entity is directed to
  fold quality wants into the prompt prose as positive phrasing. Gateways
  running with guidance can opt in via a per-generator "Accepts negative
  prompts" toggle, which transmits the field for real.
- `update_title` and `list_identity_snapshots` tools retired.
- entity-loom and launcher-v2 web UIs refreshed onto the shared palette and
  design-token system.

### Fixed

- **Inactivity pulses no longer re-fire in an accelerating loop while the user
  stays away.** The cooldown's evidence — the pulse's last successful run —
  lives in `job_runs` beside the every-minute skipped eligibility ticks, and
  retention pruning capped ALL terminal rows at 200 per cohort, so ~200 newer
  tick rows evicted the success row, the cooldown query found nothing, and the
  gate re-armed while the user was still inactive (observed on a sleep-wake
  host: chimes at 18h → 87m → 17m shrinking intervals, stopping only when the
  user returned). The most-recent 20 non-skipped runs per cohort now always
  survive the cap — they are rare and are the durable evidence the cooldown and
  the circuit breaker read.
- **Missed-fire catch-up (`skip_missed` / `fire_once_then_align`) realigns
  `next_fire_at` past `now`** after honoring one missed fire, instead of
  advancing a single slot past the fired one. A schedule that fell behind
  (laptop sleep, downtime) used to replay its backlog at one stale slot per
  5-second tick — ~12 job rows per minute — which flooded the run log and was
  the accelerant that turned the cooldown-eviction loop above into ~17-minute
  re-fires.
- **Stopping generation during a tool call no longer wedges the conversation
  into a re-issue loop.** The assistant's tool_calls were persisted before
  execution, but results were yielded to the UI before being persisted — so a
  user Stop (or a dead stream) during a long tool call landed between the two
  and left the call dangling, and every later turn showed the model a call that
  never answered. Tool results now persist before they yield, and each turn
  start caps any still-orphaned call with a synthetic result positioned right
  after it, telling the model the call was interrupted and not to retry it
  automatically.
- **macOS Seatbelt sandbox no longer dies at birth** — birth rights, resolved
  paths, and Tier 5 carve-out order fixed.
- **Mood provisioning hardened** — an empty repo heals itself; the LLM fallback
  is gone.

---

### How to install

The canonical artifact for the harness is the container image:

```bash
docker pull ghcr.io/psycherosai/psycheros:<version>
# or `:latest` for the most recent release
```

See the [README's Docker block](https://github.com/PsycherosAI/Psycheros#docker)
for the recommended `docker run` invocation, env-var reference, and volume
layout.

## [1.0.1] - 2026-10-25

> **⚠ SECURITY — a global internet security issue affects older Deno versions.
> If you're running from source (not the launcher), UPDATE YOUR DENO VERSION.**
> Compromised eMudhra certificate authorities (CVE-2026-111943) ride in the
> trust stores of Deno releases before 2.9.8 — anyone on an older binary should
> upgrade no matter what they run. The launcher ships its own updated runtime,
> so app users are covered by updating the app. Running from source: pull this
> release and run `deno upgrade` (2.9.8 or newer; the repo pin is
> `.deno-version`, and the boot-time version guard now announces drift).

### Added

- Knowledge Graph: the 500-node load cap is now user-configurable — a "Max"
  input in the graph toolbar sets how many nodes load, persists per browser, and
  the header shows "showing N" whenever the graph is truncated.
- `control_lovense` supports thrusting toys (e.g. Spinel) and other functions
  beyond vibration: a `function` parameter selects vibrate, thrusting, rotate,
  pump, fingering, suction, or depth for `set_speed`/`set_pattern`. Each
  connected toy's supported functions now ride the situational-awareness
  connected-devices block (and `discover`, the header status endpoint, and the
  settings Test panel) — no discover call needed to know what a toy can do.

### Changed

- **Deno 2.7.14 → 2.9.8** — picks up the global CA-compromise fix
  (CVE-2026-111943). See the security note above.
- Identity local-sync is diff-first: only changed identity files are written
  back on sync, not the whole set.
- `GET /api/graph` accepts a `limit` query parameter (default 500, previously
  hardcoded).
- Web assets aligned with the 2.9.8 formatter.

### Fixed

- `generate_image`'s gateway stream watchdog satisfies TS 6.0 timer typing.

---

### 1.0 Big New Features

Alright, first off, we are officially celebrating this being version **Psycheros
1.0**.

That's right, it's complete!

> _and by complete I mean I just emotionally needed it to be 1.0 so I feel like
> I built a whole-ass thing and not just infinite beta. we both know I am never
> satisfied — must continue building like some kind of roided up termite._

### Much-requested upgrades

- **Native multimodal support!** Right now it's just images. There's a check box
  in each LLM connection profile.
- **Psycheros is caching-friendly now!** Toggle in each LLM connection profile
  to flip it on. Your endpoint may not support a system role after the user
  role, so just be warned. But if it does — enjoy those lower costs and prefill
  times!
- **Workspace outputs stop truncating!**
- **Image gen toolcalls stop truncating also!**
- Other fun and sexy bug fixes.

### Entity Flux!

It's here! What the fuck is it, you ask? _Great question!_

> _god this made so much more sense in my head_

Flux is a persistent presence nervous system, an additional layer that can be
flipped on to give more depth to the entity. It focuses on near-real-time
interaction, small local processing, a continuous subconscious process,
spontaneous thoughts and messages, and the ability to attach senses. You can
essentially hang out with the entity less like two people writing letters back
and forth, and more like just being in the same room.

Flux is not a simulation-shaped process, but rather an organic-shaped dynamic
system designed for emergence. There is a LOT going on under the hood — please
feel free to poke around in the code.

I tried to make it resource conscious for both cloud API and local inference
users, and some features may push your computer a bit.

More info in the user guide.

### Added

- **Entity Flux** — shipped as the new `entity-flux` package (v0.1.0) with full
  harness integration: the Voice-Chat pattern overlay, dreams v1, scoped
  routed-turn streaming, and the ego-speech self-seed.
- **Self-hosted gateway image generation.** A generator slot can now point at a
  gateway exposing an OpenAI-ish image contract (`baseUrl` + bearer key +
  optional route path, default `/v1/images/generations`; model id optional and
  omitted from requests when unset): reference images ride a raw base64 `images`
  array (max two — anchors, chat attachments, and iteration input are sent in
  that priority order with a tool-result note on overflow), and long generations
  stream as SSE with success decided only by the terminal `image.completed`
  event, validated for size and PNG signature before save. Canvas requests are
  snapped to enrolled presets when the configured shape would be rejected
  (bounds, 32-pixel alignment, pixel cap, 3:1 ratio); step counts of 40 or more
  map to the quality tier, which is text-only. Non-JSON gateway failures
  (proxies, WAF pages) are summarized readably instead of surfacing raw HTML.
- **Boot-time Deno version guard.** The daemon checks the running Deno against
  the repo's `.deno-version` pin at startup and prints fix instructions on
  mismatch, so runtime drift announces itself instead of surfacing as confusing
  breakage.
- entity-core 0.7.0 ships alongside: an instance registry with embedding sweep,
  and embedding rebuild notifications with watchdog grace and a visible
  re-index.

### Changed

- `generate_image` tool guidance now covers gateway generators: prompts are
  written as natural-language prose (subject-first sentences, literal in-image
  text quoted with its placement named) rather than tag lists, and
  `negative_prompt` sent to a guidance-free gateway is not transmitted (the
  contract rejects it); the tool result says so and the entity is directed to
  fold quality wants into the prompt prose as positive phrasing. Gateways
  running with guidance can opt in via a per-generator "Accepts negative
  prompts" toggle, which transmits the field for real.
- `update_title` and `list_identity_snapshots` tools retired.
- entity-loom and launcher-v2 web UIs refreshed onto the shared palette and
  design-token system.

### Fixed

- **Inactivity pulses no longer re-fire in an accelerating loop while the user
  stays away.** The cooldown's evidence — the pulse's last successful run —
  lives in `job_runs` beside the every-minute skipped eligibility ticks, and
  retention pruning capped ALL terminal rows at 200 per cohort, so ~200 newer
  tick rows evicted the success row, the cooldown query found nothing, and the
  gate re-armed while the user was still inactive (observed on a sleep-wake
  host: chimes at 18h → 87m → 17m shrinking intervals, stopping only when the
  user returned). The most-recent 20 non-skipped runs per cohort now always
  survive the cap — they are rare and are the durable evidence the cooldown and
  the circuit breaker read.
- **Missed-fire catch-up (`skip_missed` / `fire_once_then_align`) realigns
  `next_fire_at` past `now`** after honoring one missed fire, instead of
  advancing a single slot past the fired one. A schedule that fell behind
  (laptop sleep, downtime) used to replay its backlog at one stale slot per
  5-second tick — ~12 job rows per minute — which flooded the run log and was
  the accelerant that turned the cooldown-eviction loop above into ~17-minute
  re-fires.
- **Stopping generation during a tool call no longer wedges the conversation
  into a re-issue loop.** The assistant's tool_calls were persisted before
  execution, but results were yielded to the UI before being persisted — so a
  user Stop (or a dead stream) during a long tool call landed between the two
  and left the call dangling, and every later turn showed the model a call that
  never answered. Tool results now persist before they yield, and each turn
  start caps any still-orphaned call with a synthetic result positioned right
  after it, telling the model the call was interrupted and not to retry it
  automatically.
- **macOS Seatbelt sandbox no longer dies at birth** — birth rights, resolved
  paths, and Tier 5 carve-out order fixed.
- **Mood provisioning hardened** — an empty repo heals itself; the LLM fallback
  is gone.

---

### How to install

The canonical artifact for the harness is the container image:

```bash
docker pull ghcr.io/psycherosai/psycheros:<version>
# or `:latest` for the most recent release
```

See the [README's Docker block](https://github.com/PsycherosAI/Psycheros#docker)
for the recommended `docker run` invocation, env-var reference, and volume
layout.

## [1.0.0] - 2026-10-23

Alright, first off, we are officially celebrating this being version **Psycheros
1.0**.

That's right, it's complete!

> _and by complete I mean I just emotionally needed it to be 1.0 so I feel like
> I built a whole-ass thing and not just infinite beta. we both know I am never
> satisfied — must continue building like some kind of roided up termite._

### Much-requested upgrades

- **Native multimodal support!** Right now it's just images. There's a check box
  in each LLM connection profile.
- **Psycheros is caching-friendly now!** Toggle in each LLM connection profile
  to flip it on. Your endpoint may not support a system role after the user
  role, so just be warned. But if it does — enjoy those lower costs and prefill
  times!
- **Workspace outputs stop truncating!**
- **Image gen toolcalls stop truncating also!**
- Other fun and sexy bug fixes.

### Entity Flux!

It's here! What the fuck is it, you ask? _Great question!_

> _god this made so much more sense in my head_

Flux is a persistent presence nervous system, an additional layer that can be
flipped on to give more depth to the entity. It focuses on near-real-time
interaction, small local processing, a continuous subconscious process,
spontaneous thoughts and messages, and the ability to attach senses. You can
essentially hang out with the entity less like two people writing letters back
and forth, and more like just being in the same room.

Flux is not a simulation-shaped process, but rather an organic-shaped dynamic
system designed for emergence. There is a LOT going on under the hood — please
feel free to poke around in the code.

I tried to make it resource conscious for both cloud API and local inference
users, and some features may push your computer a bit.

More info in the user guide.

### Added

- **Entity Flux** — shipped as the new `entity-flux` package (v0.1.0) with full
  harness integration: the Voice-Chat pattern overlay, dreams v1, scoped
  routed-turn streaming, and the ego-speech self-seed.
- **Self-hosted gateway image generation.** A generator slot can now point at a
  gateway exposing an OpenAI-ish image contract (`baseUrl` + bearer key +
  optional route path, default `/v1/images/generations`; model id optional and
  omitted from requests when unset): reference images ride a raw base64 `images`
  array (max two — anchors, chat attachments, and iteration input are sent in
  that priority order with a tool-result note on overflow), and long generations
  stream as SSE with success decided only by the terminal `image.completed`
  event, validated for size and PNG signature before save. Canvas requests are
  snapped to enrolled presets when the configured shape would be rejected
  (bounds, 32-pixel alignment, pixel cap, 3:1 ratio); step counts of 40 or more
  map to the quality tier, which is text-only. Non-JSON gateway failures
  (proxies, WAF pages) are summarized readably instead of surfacing raw HTML.
- **Boot-time Deno version guard.** The daemon checks the running Deno against
  the repo's `.deno-version` pin at startup and prints fix instructions on
  mismatch, so runtime drift announces itself instead of surfacing as confusing
  breakage.
- entity-core 0.7.0 ships alongside: an instance registry with embedding sweep,
  and embedding rebuild notifications with watchdog grace and a visible
  re-index.

### Changed

- `generate_image` tool guidance now covers gateway generators: prompts are
  written as natural-language prose (subject-first sentences, literal in-image
  text quoted with its placement named) rather than tag lists, and
  `negative_prompt` sent to a guidance-free gateway is not transmitted (the
  contract rejects it); the tool result says so and the entity is directed to
  fold quality wants into the prompt prose as positive phrasing. Gateways
  running with guidance can opt in via a per-generator "Accepts negative
  prompts" toggle, which transmits the field for real.
- `update_title` and `list_identity_snapshots` tools retired.
- entity-loom and launcher-v2 web UIs refreshed onto the shared palette and
  design-token system.

### Fixed

- **Inactivity pulses no longer re-fire in an accelerating loop while the user
  stays away.** The cooldown's evidence — the pulse's last successful run —
  lives in `job_runs` beside the every-minute skipped eligibility ticks, and
  retention pruning capped ALL terminal rows at 200 per cohort, so ~200 newer
  tick rows evicted the success row, the cooldown query found nothing, and the
  gate re-armed while the user was still inactive (observed on a sleep-wake
  host: chimes at 18h → 87m → 17m shrinking intervals, stopping only when the
  user returned). The most-recent 20 non-skipped runs per cohort now always
  survive the cap — they are rare and are the durable evidence the cooldown and
  the circuit breaker read.
- **Missed-fire catch-up (`skip_missed` / `fire_once_then_align`) realigns
  `next_fire_at` past `now`** after honoring one missed fire, instead of
  advancing a single slot past the fired one. A schedule that fell behind
  (laptop sleep, downtime) used to replay its backlog at one stale slot per
  5-second tick — ~12 job rows per minute — which flooded the run log and was
  the accelerant that turned the cooldown-eviction loop above into ~17-minute
  re-fires.
- **Stopping generation during a tool call no longer wedges the conversation
  into a re-issue loop.** The assistant's tool_calls were persisted before
  execution, but results were yielded to the UI before being persisted — so a
  user Stop (or a dead stream) during a long tool call landed between the two
  and left the call dangling, and every later turn showed the model a call that
  never answered. Tool results now persist before they yield, and each turn
  start caps any still-orphaned call with a synthetic result positioned right
  after it, telling the model the call was interrupted and not to retry it
  automatically.
- **macOS Seatbelt sandbox no longer dies at birth** — birth rights, resolved
  paths, and Tier 5 carve-out order fixed.
- **Mood provisioning hardened** — an empty repo heals itself; the LLM fallback
  is gone.

## [0.11.3] - 2026-09-18

### Fixed

- Vault documents can no longer be forked by title churn. `vault write` with a
  title that differs from an existing document only by trailing version noise
  ("(started 4/3/2026)" vs "(updated 4/5)") is now refused with a pointer to
  `append`/`rewrite`; `append` and `rewrite` resolve such near-duplicate titles
  onto the existing document instead of missing it (exact-match lookup) and
  forking. Matching normalizes case/diacritics/punctuation and strips a trailing
  run of version-noise tokens (dates, "updated", "final", "part N"); mid-title
  words still count as identity.
- Editing a vault document no longer leaves `file_size` stale. `updateDocument`
  rewrote the file and re-indexed chunks but never updated the recorded size, so
  metadata drifted from disk by exactly the edit's length delta.
- Workspace sessions on Linux no longer fail at startup when OpenCode's per-user
  folders don't exist. The sandbox bind-mounted `~/.opencode`,
  `~/.config/opencode`, and `~/.local/share/opencode` unconditionally, and
  bubblewrap hard-fails on missing bind sources — so a system-wide OpenCode
  install (package manager, `/usr/local/bin`) left every session dying instantly
  with `bwrap: Can't find source path`. Each mount is now added only when its
  folder exists; a system-wide binary reaches the sandbox through the existing
  `/usr` mount.
- Workspace sessions no longer die at startup when OpenCode treats its per-user
  config directory as writable. OpenCode writes bookkeeping (a `.gitignore`,
  cached state) into `~/.config/opencode` at startup; the Linux sandbox mounted
  that directory read-only, killing every session with
  `Unknown: FileSystem.writeFile` the moment the folder existed. Config and
  session-data mounts are now read-write (install assets stay read-only). The
  macOS sandbox-exec profile gains the same per-user directory rules, which it
  had been missing entirely.

## [0.11.2] - 2026-08-17

### Fixed

- Database migrations for Workspace sessions and held Skills now run on every
  install. They had been accidentally placed inside the optional sqlite-vec
  vector-table init path, so environments without the sqlite-vec extension
  (including CI and native installs) never got the `workspace_sessions` and
  `held_skills` tables — breaking Workspace and held-skill features at runtime
  there.

## [0.11.1] - 2026-08-17

### Fixed

- Held-skill chips now reconcile by polling, so the UI stays in sync with the
  entity's loaded skills without a manual refresh.
- Message rows can no longer force horizontal scrolling on phones.

## [0.11.0] - 2026-08-16

### Added

- **Workspace:** the entity's faculty for careful computer work — sandboxed
  OpenCode sessions (sync, async, or engaged), workdir binding for real host
  folders, approval toasts, export to the projects folder, and a terminal view
  with live progress.
- **Skills:** on-demand procedural knowledge the entity loads with the `skill`
  tool; loaded skills hold per-conversation until released, and the entity can
  author their own. Managed in Settings > Tools > Skills.
- **Theme Studio:** full-palette theming — presets, a generator from a seed
  color with harmony rules, custom slot editing, contrast chips with one-tap
  fixes, and JSON export/import.
- **Decor:** optional Lace and Stamp edges for message bubbles that recolor with
  the theme.
- **Discord image vision:** images posted in server channels and DMs reach the
  entity — vision models see them directly, text-only models get captions; every
  attachment leaves a textual marker.
- **Entity image sending in Discord channels:** `act_in_discord` gains
  image_path with idempotent, timeout-hardened sends.
- **Per-gateway LLM profile for Discord server channels:** chatter can run on an
  economical profile while DMs keep the active one.

### Fixed

- Embedding settings / index dimension drift is now surfaced durably instead of
  failing silently.
- Voice call overlay follows the theme.

## [0.10.0] - 2026-07-24

### Added

- **Bundled Google Suite plugin:** Calendar, Contacts, Drive, Fit, Gmail, and
  Tasks tools with full OAuth PKCE flow. Ships as a first-party bundled plugin —
  enabled per-entity in the Plugins settings tab.
- **Context Inspector Plugins tab:** view loaded plugins and their prompt-hook
  detail directly in the inspector.
- **Per-conversation composer draft persistence:** unsent text in the composer
  is now saved per-conversation and restored on switch.
- **Configurable embedding model and chunk sizes:** users can now choose the
  embedding model and tune RAG chunk parameters from the Memory & RAG settings
  page. Changing the model triggers a full re-embed.
- **Configurable eager-RAG chunk limit:** controls how many chunks are eagerly
  injected into context per turn.
- **Optional instructions field for synthesis tools:** synthesis tool
  definitions can now carry custom instructions for the LLM.
- **Per-component log-level filtering:** set log verbosity per component
  (gateway, RAG, entity loop, etc.) instead of a single global level.

### Fixed

- **Discord gateway silently drops and never reconnects:** the gateway's
  `skipNextClose` flag was set unconditionally at the top of `connectWs()` but
  was only consumed by the asynchronous close event of an outgoing WebSocket. On
  initial connect (and any reconnect where the old WS was already null), no
  close event ever fired, so the flag sat stale indefinitely. When Discord
  rotated the connection a few hours later, the close handler saw the stale
  flag, cleared it, and returned without scheduling a reconnect — leaving the
  entity dark with no log lines and no recovery path short of a daemon restart.
  The flag is now set only inside the `if (this.ws)` block in both `connectWs()`
  and `closeAndReconnect()`, so it's always paired with an actual close that
  will consume it. Two related changes shipped together: (1) a 60-second health
  watchdog now schedules a reconnect if the WebSocket is not open and no
  reconnect is already pending — defence-in-depth on top of the heartbeat's
  missed-ACK check, which only fires while the WS is OPEN; (2) the hard
  10-attempt cap on reconnects is removed. Backoff stays bounded at 30s, so
  transient outages are affordable to retry indefinitely; a permanent give-up
  left no recovery path for token fixes, network changes, or DNS hiccups that
  outlasted the old ~3-minute window.
- **Embedding config not applied on boot:** saved embedding model/chunk settings
  were loaded from DB but not propagated to the embedder singleton at startup.

## [0.9.2] - 2026-07-19

### Changed

- **Generated image rendering moved into tool-call surface:** image metadata is
  now persisted as a structured `metadata.image` sidecar on the tool-result
  message row instead of a `[IMAGE:{...}]` marker embedded in assistant content.
  The tool card stays collapsed by default; the image renders as a sibling
  element below the card with an optional "Show caption" disclosure.
  `generate_image`'s LLM-visible content is now plain text that spells out the
  file path verbatim — fixes a regression where the entity hallucinated a path
  when chaining into `send_discord_dm` (the marker was stripped before reaching
  the LLM, so the model never saw the actual filename). Old messages with
  `[IMAGE:...]` markers in assistant content continue to render via the retained
  legacy parser. Context fading now operates on `metadata.image` for new
  messages (long → short description after 5 turns, in-memory only); the legacy
  prefix-based fade path remains for `describe_image` / `look_closer`.
- **describe_image / look_closer migrated to metadata.fade sidecar:** the
  `[describe_image]` / `[look_closer]` text prefixes and `[short:...]` suffix
  are gone from new tool results — content is plain prose, and the faded version
  lives in `metadata.fade.replacementContent`. Removes a minor hallucination
  trigger (entities occasionally mimicked the prefix pattern). Legacy
  prefix-based fading remains for old DB rows.
- **Entity Data export/import round-trips the full messages row:** previously
  dropped `metadata`, `edited_at`, `pulse_id`, and `pulse_name` columns are now
  included in both the export SELECT and the import INSERT. Old exports without
  these fields continue to import cleanly (default to null).
- **Entity Data export now includes pulses + missing binary dirs:** the `pulses`
  table is exported as `psycheros/pulses.json` and restored on import
  (column-intersected against the destination schema so old/new exports both
  import cleanly). Four previously-dropped binary directories are now included:
  `.psycheros/anchors/`, `.psycheros/chat-attachments/`,
  `.psycheros/custom-tools/`, `.psycheros/backgrounds/`. Old exports without
  these entries still import — the destination dirs are left empty.

### Fixed

- **Gallery tab performance (thumbnails + scan caching):** the Settings → Vision
  → Gallery tab was slow to load for three reasons: (1) the grid served
  full-size originals (~800 KB avg, some 2 MB+) as 150px thumbnails; (2)
  `scanGalleryImages` ran a leading-wildcard `LIKE '%<filename>%'` query per
  image — a full `messages` table scan per file; (3) nothing was cached, so
  every tab click re-walked the filesystem and re-ran the SQL. Fixed by
  generating 400px WebP thumbnails via sharp at image-write time
  (`src/utils/thumbnail.ts`) with lazy backfill on miss, replacing the per-file
  SQL with two batch queries feeding an in-memory metadata map, and memoizing
  the scan at module level with directory-mtime + 60s TTL invalidation.
  Bandwidth on first page load drops ~25×; repeated tab clicks skip the
  filesystem and SQL entirely.
- **MCP tool-call timeout not propagated to SDK:** `callToolWithTimeout` wrapped
  `client.callTool` in `Promise.race` with a longer timeout (e.g. 10 minutes for
  `memory_embedding_rebuild`) but never told the SDK — so the SDK's hardcoded
  60s default rejected first with `McpError -32001`. The wrapper now passes
  `{ timeout: ms }` as the SDK options arg.

## [0.9.1] - 2026-07-18

### Fixed

- **Daemon crash on stale Discord gateway config:** a config file saved by an
  older Psycheros version (predating the `activeModeTiers` field-shape overhaul)
  could crash the daemon every 5 minutes via an uncaught `TypeError` in the
  Discord message router's stale-timestamp prune timer. For launchd-supervised
  installs this presented as an endless restart loop; for Manual-mode users it
  looked like the daemon hung on startup. Fixed with a deep-merge config loader
  (nested defaults survive even when the saved file predates them), a defensive
  null-guard in the prune routine, and a `try/catch` around the timer callback
  so no background-timer error can take down the daemon.

## [0.9.0] - 2026-07-16

### Added

_**Note:** The plugin surface is a work in progress. The manifest format,
capability APIs, and security model may change between releases before 1.0.
Plugin authors should expect breaking changes._

- **Trusted plugin surface** (`packages/plugin-api/` + `src/plugins/`): a
  multi-capability extension system for code that's more than a single tool.
  Plugins declare a manifest and entrypoints; the manager loads them at daemon
  startup. Capabilities include tools, prompt hooks, HTTP routes, browser
  assets, and entity-core MCP result decorators.
- **Aggregate prompt-hook budget accounting**: bounded total plugin context per
  turn to `(contextLength - maxTokens) * 0.15` clamped to `[4_000, 60_000]`
  chars. Per-hook truncation and skip both set `degraded` and surface in
  `PluginStatus.warnings`. Without this cap, N plugins × per-hook max could
  destabilize the entity loop.
- **Env-var denylist** (`isDeniedPluginEnvVar` in `packages/plugin-api`):
  refuses ~26 process-global names (proxy redirection, TLS trust, native
  injection, process identity, runtime behavior) plus `PSYCHEROS_*` and
  `ENTITY_CORE_*` prefix blocks. Soft enforcement — refused vars mark the plugin
  degraded, don't brick it.
- **Plugin event log** (`src/plugins/event-log.ts`): per-plugin in-memory ring
  buffer (200 events) plus plain-text file at `.psycheros/plugin-logs/<id>.log`
  with 5 MB rotation. Greppable one-line-per-event format designed for
  support-chat paste.
- **Inter-plugin dependency resolution** (`src/plugins/dependency-resolver.ts`):
  topological sort with `@std/semver` range checks and cycle detection. Failed
  resolution marks plugins degraded with the reason in `lastError` and the event
  log.
- **Auto-updater** (`src/plugins/updater.ts`): per-plugin check against GitHub's
  tag API filtered by `tagPrefix`, apply chains the existing installer's
  `inspectGit` → `installDraft` so backup/atomic-replace come for free. UI
  button per plugin; no scheduler integration yet.
- **Plugins Settings card page** at `/fragments/settings/plugins`: safety banner
  linking to the User Guide vetting walkthrough, aggregate health card with
  last-turn budget meter, per-plugin Recent Activity panel with level filter and
  Copy and Download log buttons, per-plugin check-update and apply-update UI.
- **Install-review redesign**: capability-salience layout translating
  capabilities to operational language ("shape what the entity thinks each turn"
  vs "1 prompt hook"), reassuring "will not" lines for absent high-stakes
  capabilities, and a manifest-field diff (version arrow, browser-asset deltas,
  dependency adds/removes) when replacing an existing install.
- **Context Inspector integration**: `LLMContextSnapshot.metrics` gained
  `pluginBudgetUsed` and `pluginBudgetMax`; Metrics tab renders a meter when
  present and Plugin Context is now in the per-section breakdown. Both persist
  per-turn via the snapshots DB.
- **New API endpoints** under `/api/plugin-manager/*`: `GET /health`,
  `GET /plugins/<id>/events`, `GET /plugins/<id>/log`,
  `POST /plugins/<id>/check-update`, `POST /plugins/<id>/update`.
- **Plugins section in User Guide** at
  `site/src/content/docs/psycheros/user-guide.md` covering the trust model, the
  five vetting checks, red flags, and post-install recovery.
- **Plugin authoring reference** at `docs/plugins.md` covering manifest fields,
  entrypoint shapes, env conventions, dependency syntax, and update metadata.

### Added

- **Persistent LLM reasoning** (intra-turn + inter-turn): the entity loop now
  preserves reasoning/thinking traces across turns so the model can reference
  prior reasoning context. Token-budget-aware — reasoning text is included in
  the context budget calculation and trimmed when it would overflow.
- **Provider inference from baseUrl**: custom LLM endpoints no longer require an
  explicit provider selection — the client infers the provider from the baseUrl
  pattern (e.g. `api.openai.com` → OpenAI, `openrouter.ai` → OpenRouter). Falls
  back to the configured default when no pattern matches.

### Changed

- **PluginManager.load()** refactored into discover → resolve → load phases so
  dependency resolution can topologically sort before any `start()` runs.
  Plugins that fail resolution never import.

### Fixed

- Pronoun consistency: the entity is never referred to as "it" in user-facing UI
  copy. They/them or rephrasing throughout.

### Security

- Plugins are trusted local code with full access to the entity's identity,
  memories, vault, and network. There is no sandbox between a loaded plugin and
  the entity. The trust model is documented in the User Guide; vetting is the
  operator's responsibility.

## [0.8.25] - 2026-07-16

### Fixed

- Lovense toy status coercion now handles numeric API responses (was treating
  all responses as strings)

### Added

- Audio/Voice Chat section in user guide

## [0.8.24] - 2026-07-15

### Fixed

- WebSocket idleTimeout raised to 3600s for long-lived streams
- Pulse engine now passes bleSettings to EntityConfig
- Skipped Pulse ticks no longer log by default

## [0.8.23] - 2026-07-02

### Changed

- Vault tool: scope selection removed from the entity-facing schema and
  hardcoded to `global`. The `scope` parameter is commented out in
  `src/tools/vault-tools.ts` for revival; the vault manager's data layer still
  supports per-chat documents for backward compatibility. Stops the entity from
  attempting to write chat-scoped docs that the rest of the system no longer
  surfaces.
- Lovense Test Connection now surfaces the raw GetToys API payload (`apiCode`,
  unparsed toys JSON, parsed object) in a collapsible panel under the toy cards.
  Aids diagnosing cross-platform `status`-field quirks where `status === "1"`
  doesn't hold.

## [0.8.22] - 2026-06-30

### Fixed

- LLM: recover responses misrouted entirely into the reasoning field (empty
  `content`, non-empty `reasoning`). Most commonly seen with GLM on OpenRouter,
  where the provider occasionally routes both thinking and reply through the
  `reasoning` delta. Without recovery the response was hidden inside the
  thinking section and the edit fallback showed literal "▼ Thinking" UI labels
  in the textarea. The loop now detects the misroute after the stream, splits at
  the last boundary marker
  (`</thinking>`/`</thought>`/`</reasoning>`/`</antml:thinking>`) if present, or
  promotes reasoning to content when finish_reason=stop. A new
  `thinking_corrected` SSE event resets the live UI; the edit fallback also
  strips `.thinking`/`.tool` subtrees as defense-in-depth.

## [0.8.21] - 2026-06-29

### Fixed

- Voice: stop the "sent" cue tone firing mid-speaking in vanilla mode. TTS audio
  leaking back into the mic triggered the browser VAD during the entity's turn,
  which forced the pipeline state to `recording` mid-response and let the next
  `user_silence` run a new turn on top of the in-flight one. `pushAudio` now
  drops frames while the entity is `processing`/`speaking`, and the
  `user_speech_start` handler keeps the `userSpeaking` flag (Pulse draining) but
  no longer transitions state out of a mid-response turn.
- Voice (playback): TTS chunk scheduling moved off the JS event loop. Each chunk
  now starts at a tracked `nextStartTime` (sample-accurate via
  `source.start(nextStartTime)`) instead of waiting for the previous source's
  `onended`, which fires 1–5ms late and produced a click at every chunk boundary
  — audible as "crackling fire" on Bluetooth headsets and small-chunk providers
  like ElevenLabs.

## [0.8.20] - 2026-06-27

### Fixed

- Sidebar conversation list now uses a single shared query across all render
  paths (HTMX fragments, JSON API, and state-change renders). Previously,
  imported chats flickered in the sidebar and Discord conversations leaked into
  the main UI because the HTMX/JSON paths used `listWebConversations` (web/null
  only) while state-change renders used `listConversations` (everything). Both
  paths now share `listSidebarConversations` (web/null + imported, Discord
  excluded).

## [0.8.19] - 2026-06-27

### Fixed

- MCP: concurrent `restart()` calls no longer spawn two entity-core
  subprocesses. A scheduled-reconnect timer and a direct caller (e.g. export
  retry) racing on restart was the root cause of the Windows "database is
  locked" crash — each spawned a fresh `StdioClientTransport` that opened
  `graph.db` at the same time. `restart()` is now mutex-guarded; subsequent
  callers await the in-flight restart.
- MCP: orphan-PID detection now works on Windows (PowerShell CIM provider) in
  addition to POSIX (`ps`). Previously, orphaned entity-core processes were
  never reaped on Windows and could hold SQLite locks indefinitely.
- Voice: VAD diagnostic logs (silence-detector heartbeat, threshold crossings)
  are now gated behind `voiceChatDebug` instead of always-on, reducing log noise
  for end users.

## [0.8.18] - 2026-06-26

### Fixed

- Voice WebSocket: 25s ping heartbeat prevents Deno from killing the connection
  during long thinking periods (tool calls, LLM round-trips).
- Vanilla (continuous) voice mode: `pttMode` is now compared as `"ptt"` instead
  of truthy, so non-PTT mode no longer blocks audio frame sending at call start.
- Tauri 2.x desktop: native mic capture delivers frames as `ArrayBuffer`, not
  `Array`. Both shapes are now handled in the voice WebSocket send path and the
  mic test diagnostic.

## [0.8.17] - 2026-06-26

### Fixed

- PTT mode: gate audio frame sending and server-side audio on pttHolding to
  prevent spurious RECORDING state
- PTT mode: remove global pttEnabled, make PTT per-call only
- PTT mode: add session.pttMode to track PTT vs vanilla mode
- UI state: always show 'Listening' for idle state regardless of PTT mode
- UI state: show 'Listening' not 'Recording' in vanilla mode
- STT provider: fix module-level sttProvider in fallback path
- VAD: reset nativePeakRms in browser VAD
- VAD: send user_speech_start when VAD detects speech (server STT)

## [0.8.16] - 2026-06-25

### Fixed

- Silence detector check loop no longer dies when `analyserNode` isn't ready
  yet. An early `return` cancelled rescheduling, leaving VAD dead for the entire
  call — same bug class as the WS-connect race fixed in 0.8.15, now also fixed
  for the browser-STT audio-analysis path.

### Changed

- Added VAD state-transition diagnostic logging: speech detected (with RMS +
  capture source), silence-after-speech (with timer duration), and
  `user_silence` sent. Visible in the voice debug panel and `/api/voice/log`.

## [0.8.15] - 2026-06-25

### Fixed

- Voice-chat config `<script>` tags (sttProvider, pttEnabled, etc.) were
  orphaned during fragment mounting — only the overlay `<div>` reached the DOM.
  On mobile (Chrome Android) this silently fell back to browser STT instead of
  the configured Deepgram provider, producing garbled transcriptions and sending
  zero audio frames to the server. Desktop (Tauri) was unaffected. All fragment
  children now mount correctly.
- Silence detector (VAD) now starts when push-to-talk is toggled off mid-call
  for server-side STT. Previously it only ran at call init when PTT was globally
  off — so toggling PTT off after call start left the call stuck on RECORDING
  indefinitely.
- Silence detector check loop no longer dies when the voice WebSocket isn't open
  yet. An early return cancelled rescheduling, leaving VAD dead for the entire
  call until a full restart.

## [0.8.12] - 2026-06-24

### Fixed

- Fixed a memory loading bug in the editor where GET handler for
  `/fragments/settings/memories/:granularity/:date` stripped the slug before
  calling `readMemory`, so entity-core fell into `findMemoryByDate` and returned
  the first file matching the date prefix. On dates with multiple significant
  memories, the editor loaded the wrong memory's body while showing the correct
  title.

### Changed

- Added comprehensive voice pipeline diagnostic logging to trace audio flow from
  mic capture through to STT output. Five new logging points: JS
  `handleVoiceMessage` (daemon message types), JS `channel.onmessage` (frame
  send counts), daemon binary frame reception (WS handler), daemon STT
  lifecycle, and Rust tap block RMS audio level (detects silent capture). With
  `voiceChatDebug` on, a single voice call shows exactly where audio dies in the
  pipeline.
- Added frame-send logging to `voice.js` to track dropped frames when `voiceWs`
  isn't open yet and the first successful frame transmission to the WebSocket.
  Logging is throttled to avoid drowning the console.
- Restored the macOS mic permission check (authorizationStatus) before calling
  `requestAccess` to skip redundant permission prompts on subsequent voice
  calls.

## [0.8.24] - 2026-07-15

### Fixed

- WebSocket idleTimeout raised to 3600s for long-lived streams
- Pulse engine now passes bleSettings to EntityConfig
- Skipped Pulse ticks no longer log by default

## [Unreleased]

## [0.8.14] - 2026-06-25

### Fixed

- Voice WebSocket now connects before mic capture starts, preventing race
  conditions where audio frames arrive before the WebSocket is ready.
- Added JS-side Voice Activity Detection (VAD) for the native capture path,
  improving silence detection and audio cutoff behavior.
- VAD now uses peak RMS from the audio frame window instead of the last-frame
  value, reducing false positives on brief silence drops during speech.

### Changed

- Trimmed verbose comments in voice.js for improved readability.

## [0.8.13] - 2026-06-24

### Fixed

- Fixed silent config fetch failure in voice chat by falling back to
  `/api/voice/status` when the HTML config peek returns 'browser'. This recovers
  the correct STT provider and activates native mic capture.
- Simplified context inspector label to just the turn number instead of the
  unreadable "Turn X / Y of Z" on conversations longer than 50 turns.

### Changed

- Added comprehensive diagnostics for voice calls: `POST /api/voice/log`
  endpoint, unconditional diagnostic logs at config resolution, native capture
  success/failure, and config peek recovery.
- Added STT/TTS provider info to `/api/voice/status` response and voice chat
  logs.
- Added live-session capture event logging to prove frames route through the
  live voice session (not the test probe).

## [0.8.11] - 2026-06-21

### Fixed

- Voice-chat JS invoke paths updated from `plugin:mic-capture|...` to
  `plugin:psycheros-mic-capture|...` to match the launcher plugin's registered
  name. The old name caused every native mic-capture call to be rejected by
  Tauri 2's ACL ("Command not allowed by ACL") even though the capability
  granted the right permission — Tauri resolves the invoke prefix against the
  Builder registration name, not the package-derived namespace. Native mic
  capture now reaches the plugin.

## [0.8.10] - 2026-06-20

### Fixed

- Native mic capture on macOS desktop (the 0.8.9 voice path) was silently dead.
  The Tauri `Channel` constructor was looked up at
  `window.__TAURI__.ipc.Channel`, but under `withGlobalTauri:true` in Tauri 2 it
  actually lives at `window.__TAURI__.core.Channel` (same module as `invoke`).
  With the wrong path always `undefined`, both the diagnostic probe and the live
  voice path fell through to the `getUserMedia` fallback that doesn't work on
  macOS Tahoe (26). Native mic capture now actually runs.

## [0.8.9] - 2026-06-20

### Changed

- Voice chat on macOS desktop (Tauri/WKWebView) now captures audio via the
  launcher's native mic-capture plugin instead of the broken
  `navigator.mediaDevices` path. WKWebView on macOS Tahoe (26) does not expose
  the mediaDevices API surface at all, so the previous permission-shim
  workaround had no effect. Audio frames are now streamed as Int16 PCM over a
  Tauri IPC channel directly to the voice WebSocket. Browser mode and non-macOS
  desktops are unchanged.

## [0.8.8] - 2026-06-20

### Fixed

- Voice chat mic-permission call now targets the launcher's plugin-namespaced
  command (`plugin:mic|request_mic_permission`), matching the launcher-v2 0.2.20
  mic plugin. The old bare command name was silently rejected by Tauri 2's ACL
  from the localhost origin.

### Changed

- Voice-chat diagnostic panel now distinguishes "mediaDevices surface missing
  entirely" from "surface present but getUserMedia gated," and enumerates
  navigator media/audio prototype keys — narrows the next troubleshooting step.

## [0.8.7] - 2026-06-20

### Fixed

- **Deepgram STT no longer censors profanity.** Deepgram's `profanity_filter`
  defaults to `true` when `smart_format` is on, silently rewriting the user's
  actual words as asterisks in the transcript the LLM sees. Now hardcoded to
  `false` in `transcribeDeepgram()` (`src/voice/stt.ts`). Not exposed as a
  setting — the filter is off unconditionally.

## [0.8.6] - 2026-06-20

### Added

- Voice chat debug panel in Audio settings with copy/paste log capture, plus a
  mic-permission diagnostic toggle that surfaces browser permission state via
  on-screen toasts. Helps troubleshoot voice chat without opening devtools.

### Fixed

- Voice status probe used wrong URL scheme, causing the status indicator to
  report voice chat as offline even when the server was reachable.
- Audio settings layout on short viewports: Enable Voice Chat toggle, Hold to
  Talk control, and Debug section moved into scrolling content so they stay
  reachable.

## [0.8.5] - 2026-06-19

### Fixed

- **Push-to-talk browser-STT no longer drops the trailing phrase.** Chrome's
  SpeechRecognition emits a final result between `stop()` and `onend`; the old
  `setTimeout(0)` flush in `endPTT` split that phrase into its own transcript,
  which the server's `isEntityMidResponse` guard then dropped. `endPTT` now
  defers the flush to the next `recognition.onend` (500 ms fallback). The
  silence detector also bails when PTT is enabled (previously it could fire
  `user_silence` mid-hold), recognition auto-restarts during hold, and
  `flushSttPhraseBuffer` is suppressed while holding so a long pause can't
  pre-empt the hold.

- **Message edit button is now always visible and user-message edit textarea
  uses full width.** The edit button was hover-gated, making it hard to discover
  (especially on mobile). User-message bubbles now stretch to full content width
  during editing via a transient `.msg--editing` class, matching the
  assistant-message edit experience.

## [0.8.4] - 2026-06-18

### Fixed

- **OpenRouter image-only generators no longer request text output.**
  `generateViaOpenRouter()` always sent `modalities: ["image", "text"]`, which
  is correct for text-capable image models like `openai/gpt-5-image` but fails
  provider-side for image-only families (Flux/Black Forest Labs, Sourceful,
  Recraft, Microsoft MAI Image, Grok Imagine, Seedream — observed locally as a
  404). New `isOpenRouterImageOnlyModel()` helper substring-matches those
  families and sends `modalities: ["image"]` for them; text-capable models keep
  the existing shape. Also normalized a pasted full `…/chat/completions` URL in
  `baseUrl` back to the API base so the path doesn't double. Fixes
  [#11](https://github.com/PsycherosAI/Psycheros/issues/11).

- **Interval timer handles type-check cleanly under Node ambient types.**
  `setInterval` returns `number` in Deno but `NodeJS.Timeout` once Node's
  ambient type definitions are in scope. Windows contributors whose editors or
  transitive deps pulled in `@types/node` hit
  `TS2322: Type 'Timeout' is not assignable to type 'number'` on three interval
  handles: `pingTimer` in `mcp-client/mod.ts`, `tickTimer` in
  `scheduler/scheduler.ts`, and `keepaliveInterval` in `server/server.ts`. All
  three now use `ReturnType<typeof setInterval> | null` so the type resolves
  correctly in either environment. Runtime behavior is unchanged — types are
  erased at compile time. Fixes
  [#18](https://github.com/PsycherosAI/Psycheros/issues/18).

- **Daily memory catch-up no longer re-processes already-summarized dates on
  every restart.** The catch-up skip path (entity-core already owns the memory)
  wrote only `memory_summaries` but `getUnsummarizedDates` LEFT JOINs
  `summarized_chats`, so skipped dates re-appeared on every boot — re-querying
  entity-core and logging ~80 skip lines per restart. New
  `markConversationsForDateSummarized` batch-inserts the missing
  `summarized_chats` rows so both tables stay consistent.

- **Voice call button no longer appears on non-chat screens.** The floating
  voice call button was showing in the top-right of every view (including
  settings) whenever voice chat was enabled. Visibility now also requires a
  conversation to be open (`#messages` in the DOM), and re-evaluates on every
  HTMX view swap so navigating to/from settings toggles it correctly.

## [0.8.3] - 2026-06-18

### Added

- **Custom OpenAI-compatible TTS servers now auto-decode MP3 and WAV
  responses.** Many third-party servers (PocketTTS, Kokoro, and others) ignore
  the `response_format: "pcm"` parameter and return MP3 by default, which
  previously played as raw-PCM static. `streamOpenAICompatible` in
  `voice/tts.ts` now sniffs the first chunk's magic bytes (and Content-Type as
  fallback) and switches paths: WAV is parsed inline (44-byte header walk, no
  new dep), MP3 is decoded via the `mpg123-decoder` WASM package (~77 KB,
  libmpg123 reference decoder, one-time ~50ms compile). Raw PCM stays on the
  low-latency streaming path. Eliminates the need for users to write a
  translation adapter between their TTS server and Psycheros.

### Fixed

- **Streaming TTS chunks are byte-aligned before Int16 playback.** HTTP framing
  can split a 2-byte Int16 sample across two chunks; if the client treats each
  chunk independently, `new Int16Array(oddByteLengthBuffer)` throws RangeError
  and every subsequent sample plays as static ("TV losing signal" — reported as
  "TEST TTS works but live voice is glitchy"). The OpenAI path had this fixed
  inline; ElevenLabs and MiniMax didn't. New shared `alignChunks()` helper in
  `voice/tts.ts` covers all three. The browser side (`queueAudioFrame` in
  `web/js/voice.js`) also carries odd bytes across WebSocket frames via
  `pendingBytes` as defense-in-depth, reset on cleanup and on
  idle-when-playback-empty.

- **Mic permission errors now self-diagnose.** Browsers silently refuse
  `getUserMedia` on insecure origins (`http://<lan-ip>:port`) with no prompt —
  Mac users hitting Psycheros from another machine saw "mic not asking for
  permission" and no clue why. `setupAudioCapture` in `web/js/voice.js` now
  detects `!window.isSecureContext` and shows an actionable toast pointing at
  localhost/HTTPS/Tauri. Also distinguishes `NotAllowedError` vs
  `NotFoundError`.

- **TTS HTTP errors now include enough context to self-diagnose.** ElevenLabs
  404 (almost always a `voice_id` that doesn't exist on the calling account,
  e.g. after switching providers) and custom OpenAI-compatible 404 (wrong
  `baseUrl` / route shape) now append the voiceId suffix + model and the URL
  tried respectively, instead of bare "HTTP 404".

## [0.8.2] - 2026-06-18

### Added

- Voice transcript blurb: the "You: …" / "Entity: …" text under the voice call
  overlay is back as its own element (it disappeared when the waveform canvas
  was removed). Shows the latest exchange during the call; full history still
  persists to chat when the call ends.

### Fixed

- Client disconnect during tool execution no longer orphans tool calls. The chat
  (`POST /api/chat`), retry (`POST /api/chat/retry`), and voice pipeline
  (`voice/pipeline.ts`) consumers previously `break`-ed out of the generator on
  any abort, which skipped the `db.addMessage` scheduled after the tool-result
  yield — leaving an assistant row with `tool_calls` but no matching
  `role='tool'` row. The next user message would then see the orphaned tool_call
  and re-issue it indefinitely. Network disconnects now drain the generator to
  completion, skipping only the consumer-side forward (SSE enqueue or TTS
  flush). Regression test in `tests/disconnect_orphan_test.ts`.

- Stop button is preserved as a hard stop. The client POSTs to a new
  `/api/chat/stop` endpoint before aborting; the chat handler's `cancel()`
  consumes that flag and aborts with `reason.name === "StopRequested"`. The
  for-await then `break`s (instead of draining), halting further persistence and
  tool execution. Required to limit cost during glitched generations and to
  interrupt tool misuse (e.g., entity running wild with `shell`).
  Double-tap-to-confirm UX unchanged.

- Entity import no longer fails silently on wrapped export zips. When Windows
  "Send to → Compressed folder" or a cloud-sync tool nests the export one level
  deep, the importer detects and flattens the wrapper before processing.

### Changed

- Voice mode no longer implies `disableTools`. The `voiceMode` gate that
  suppressed tool definitions was removed in `caf23a8` (June 2026) when voice
  tool support landed, but stale docstrings in `src/entity/loop.ts` and
  `CLAUDE.md` still claimed `disableTools: true` was the default. Both updated
  to reflect current behavior.

- Export normalizes `file_path` in `vault-metadata.json` to the canonical
  relative path instead of leaking the exporter's absolute home directory path.

## [0.8.1] - 2026-06-17

### Fixed

- ElevenLabs TTS now authenticates with the `xi-api-key` header as its API
  requires. The streaming pipeline (`voice/tts.ts`) and the test / keep-alive
  path (`server/routes.ts`) previously sent `Authorization: Bearer`, which
  ElevenLabs rejected with "Provided authorization header was invalid" — so even
  valid keys failed at TTS fetch time. MiniMax and OpenAI TTS still use Bearer
  (correctly).

## [0.8.0] - 2026-06-17

### Added

- **Voice chat subsystem.** Real-time voice conversations with the entity via a
  Deno-native walkie-talkie pipeline supporting custom TTS/STT providers,
  push-to-talk (configurable keybinds, hold-to-talk, global hotkey), screen wake
  lock during calls, voice effects, and a "Yin Yang" mode that lets you type
  instead of speaking mid-call. Includes a voice FAB in the chat panel, audio
  cues, interruption guard, and Pulses routed through the voice pipeline when a
  call is active.
- Venice AI and NanoGPT image generation providers. Both surface in Settings >
  Vision > Generators alongside the existing OpenRouter and Google AI Studio
  options. Venice uses the native `/v1/image/generate` endpoint and is
  text-to-image only (its inpaint parameter was deprecated May 2025); when the
  entity passes `anchor_ids`/`user_image_path`/`input_image_path` to a Venice
  generator, the request proceeds as text-to-image and the tool result includes
  a note explaining the references were ignored. NanoGPT uses the
  OpenAI-compatible `/v1/images/generations` endpoint and supports image input
  via `imageDataUrl` (single) or `imageDataUrls` (plural, model-dependent).
- Each image generator's entry in the entity's image-gen context block now
  includes an anchor-capability tag (`accepts anchor images` or
  `text-to-image only (no anchor support)` for Venice) so the entity can pick
  the right generator when they need image references.
- `is_voice` column on messages for authoritative voice attribution — messages
  spoken via voice chat are tagged at write time.

### Fixed

- Browser STT rapid-cycling on Chrome Android (cumulative-result snowballing);
  utterances now batch into full phrases with configurable debounce.
- Silent-audio CPU spin on desktop that caused browser-wide freezes.
- Post-TTS cooldown prevents echo transcription triggers.
- Voice display state now waits for audio playback to drain before advancing.
- Timezone handling and parroted `[Voice Chat]` prefix stripping in voice
  transcripts.
- Profanity restorations expanded for intimate use cases.

## [0.7.2] - 2026-06-10

### Fixed

- Pulse-spawned conversations now appear in the sidebar immediately. Previously
  the sidebar only updated if a tool run during the pulse happened to return
  `affectedRegions: ["conv-list"]`, making it hit-or-miss.
- The "Once at a specific time" datetime picker in the Pulse editor is now
  seeded with a default value when first shown. Desktop browsers (Chrome,
  Firefox) often fail to open the `datetime-local` picker when the field is
  empty, making the field appear unresponsive.

## [0.7.1] - 2026-06-10

### Fixed

- Custom tools are now stored under `.psycheros/custom-tools/` instead of a
  top-level `custom-tools/` directory. The old location was not covered by
  Docker volume mounts, so custom tools were lost on container rebuilds. On
  startup, any files in the legacy `custom-tools/` directory are automatically
  migrated to the new location.
- Tool registry is now reloaded after uploading or deleting a custom tool, so
  new tools appear immediately without a server restart.

## [0.7.0] - 2026-06-09

### Added

- `memory_recall` tool with two-phase design: search mode runs semantic and grep
  matching in parallel to return a compact hit list with titles and previews;
  read mode fetches specific memories in full. The entity only pulls full
  content for memories they actually need.

## [0.6.2] - 2026-06-09

### Fixed

- Reverted persist-before-yield tool result ordering. Tool results are now
  yielded to the SSE client before DB persistence, restoring the original
  stream-first behavior.

## [0.6.1] - 2026-06-09

### Changed

- Code formatting normalized across wearable modules and documentation.

## [0.6.0] - 2026-06-09

### Added

- Wearable data pipeline for entity-plexus sensor ingestion with live connection
  management and data caching.
- BLE device management UI with live status polling, XML validation, and device
  command interface.
- Event rules engine with webhook UI — define event-triggered actions in SA
  settings.
- `/api/ingest` routes for reverse-proxy-gated wearable data access.
- Configurable wearable stream injection into SA context.
- Restore Conversations feature in Entity Data tab for browsing and recovering
  archived conversations.

### Fixed

- Tool results now persist to the database before SSE yield, preventing orphaned
  tool calls when the connection drops mid-stream.
- GPT-5.x models (including 5.5) now correctly strip all sampling parameters
  (temperature, top_p, frequency/presence penalty) before sending requests.
- Custom tool import/delete UI now correctly persists state across page loads.
- Inline wearable scripts moved to `psycheros.js` for proper caching and
  maintainability.

## [0.5.4] - 2026-06-04

### Added

- `POST /api/device/command` endpoint for sending commands to connected BLE
  devices through the Device Bridge. Generic endpoint for external callers
  (Android apps, scripts, custom tools) to route commands by device ID. Returns
  `{ success, data?, error? }` with appropriate HTTP status codes (503 if device
  disconnected, 400 for invalid input, 502 for bridge errors).

## [0.5.3] - 2026-06-03

### Fixed

- Sampling-parameter filter now silently skips zero-value defaults (`topK=0`,
  `frequencyPenalty=0`, `presencePenalty=0`) instead of logging spurious
  "stripped" warnings. Non-zero unsupported values still warn as before.

## [0.5.2] - 2026-06-03

### Added

- BLE Device Bridge: bidirectional WebSocket endpoint and built-in `ble_device`
  tool for communicating with BLE peripherals (smartwatches, sensors, etc.)
  through a browser or future Android app gateway. Supports multi-device
  routing, command/response correlation, and an inbound data buffer. Configured
  via External Connections > BLE Devices.

### Fixed

- Reverted Deno 2.8.0→2.7.14 to fix sqlite-vec breakage on Windows.

## [0.5.1] - 2026-06-02

### Fixed

- sqlite-vec extension now tracked per-connection instead of globally,
  preventing crashes when the extension loads late or fails.
- vec0 virtual table creation guarded on extension availability — graceful
  fallback instead of fatal error.
- Conversation import tagging no longer fails on a SQL quoting bug.
- Knowledge graph RAG context capped to 50 nodes to prevent token overflow.

### Changed

- Upgraded Deno runtime to 2.7.14 (stable).

## [0.5.0] - 2026-06-01

### Added

- Model-family detection and parameter filtering: unsupported sampling
  parameters (e.g. `temperature` on o-series models) are automatically stripped
  per-provider, with OpenRouter-specific headers injected.
- Export zip filename now includes the entity name for easier identification.

### Fixed

- Provider-aware reasoning parameters: reasoning effort and response parsing now
  adapt per-model-family instead of assuming OpenAI-shaped responses.
- MCP transport connects before embedding rebuild, preventing 60-second
  handshake timeouts on startup.
- Replaced jsdom with sanitize-html for markdown rendering, fixing V8 CodeRange
  OOM crashes on macOS Tahoe.

## [0.4.12] - 2026-05-29

### Changed

- Identity templates now auto-substitute `{{userName}}` from general settings at
  init time, alongside the existing `{{entityName}}`. User-facing template prose
  references the configured user name instead of generic "the user".
- Self-identity templates restructured with section headings for better
  organization (Identity, Appearance, Tone, Mannerisms, Humor, Wants, Goals,
  Personhood).
- `my_mechanics.md` streamlined — removes redundant technical detail, reframes
  the entity's stateless-LLM explanation as one organ in a distributed system.
- `base_instructions.md` simplified by removing `{{timestamp}}` and `{{chatId}}`
  (these are provided elsewhere in the system prompt).

## [0.4.11] - 2026-05-28

### Fixed

- **Inbound Discord DMs are now processed correctly.** The router's
  `flushBuffer` had a safety gate that skipped channels not found in the server
  config (to avoid processing channels removed between timer ticks). DM channels
  are never in the server config, so every inbound DM was silently dropped.
  Fixed by tracking DM channels in a dedicated set and exempting them from the
  config-removal check in `flushBuffer`, `onPeriodicFlush`, and `updateConfig`.
- **Adding a second LLM profile no longer replaces the first.** The profile ID
  was stored in a global variable (`window.__profileId`) set by a `<script>` tag
  in HTMX-swapped content. When HTMX didn't re-execute the script, the stale ID
  from a previous edit caused the server to update the existing profile instead
  of creating a new one. The ID is now stored in a hidden `<input>` field, which
  is always set correctly by the server-rendered HTML.
- **Discord gateway reconnect cascade on auth failure.** The gateway client
  retried on every close code including fatal ones (4004 auth failed, 4013/4014
  invalid intents). Each reconnect immediately failed and triggered another,
  creating a rapid reconnect loop. Non-retryable close codes are now tracked
  explicitly; `onerror` no longer schedules reconnects (the subsequent `onclose`
  handles the decision with the proper close code).
- **LLM no longer parrots `[IMAGE:]` markers or image metadata.** The entity
  loop now strips `[IMAGE:{...}]` markers and `[short:...]` metadata from
  assistant messages and tool results before persisting to the DB and feeding
  them back to the LLM. Previously these UI-only markers leaked into the
  conversation context, causing the LLM to echo them in its responses.

### Changed

- **Memory Consolidation removed from Entity Core > Maintenance UI.** Memory
  consolidation now runs automatically on startup, so the manual trigger has
  been removed from the maintenance tab. The code is commented out (not deleted)
  in case manual triggering is needed in the future.
- **Default sampling parameters for new profiles:** temperature changed from 0.7
  to 1, top-p changed from 1 to 0.95. These better match typical defaults for
  GLM models via OpenRouter.
- **Default model name for new profiles** changed from `glm-4.7` to
  `z-ai/glm-4.7` to match the OpenRouter model path format.
- **Natural pass guidance for DM conversations.** In direct-message contexts,
  the entity loop now injects guidance that DMs have natural rhythms — if the
  exchange has reached a natural endpoint, the entity can simply not call
  `act_in_discord` rather than forcing a response. Documented in the
  configuration reference.
- **Image description and generation tool results now fade over time.**
  `describe_image` and `generate_image` tool results are faded after the same
  threshold as inline image descriptions, keeping context lean in long
  conversations.

## [0.4.10] - 2026-05-27

### Fixed

- **Corrupted sqlite-vec virtual tables are now repaired automatically on
  startup.** If `vec_memory_chunks`, `vec_messages`, or `vec_vault_chunks` are
  corrupted (e.g. from a crash during write), the vector sync check now catches
  the error, drops and recreates the virtual table, and rebuilds from the
  backing regular tables. Previously the error was logged and vector search fell
  back to in-memory permanently until the user manually deleted the database.

## [0.4.9] - 2026-05-27

### Fixed

- **Health pings no longer kill entity-core during tool calls.** Entity-core is
  single-threaded over stdio JSON-RPC — while processing `sync_pull` (which
  reads hundreds of memory files on slow Windows machines), it can't respond to
  health pings. The ping timeout would fire, Psycheros would kill and restart
  entity-core, and the crash loop repeated before `sync_pull` ever finished. The
  MCP client now tracks active tool calls and suppresses the reconnect trigger
  while any call is pending. The tool call's own timeout still handles genuine
  hangs.

## [0.4.8] - 2026-05-27

### Fixed

- **MCP client timeouts no longer crash-loop entity-core on slow machines.** The
  default `toolCallTimeoutMs` was 30 s, too short for `sync_pull` on Windows
  machines with many memory files. Default raised to 60 s, with `sync_pull`
  using an explicit 300 s timeout.
- **Daily memory catch-up no longer creates duplicates after entity-loom
  imports.** `catchUpSummarization()` now queries entity-core for existing daily
  memories but only skips dates where the memory's `sourceInstance` matches
  Psycheros or `entity-loom` — memories from other embodiments (SillyTavern)
  don't block Psycheros from creating its own summary for the same date. Matched
  dates are recorded locally so re-checks don't repeat on every startup.

## [0.4.7] - 2026-05-27

### Added

- **Embedding maintenance tools.** Two new entity-core MCP tools
  (`memory_embedding_purge` and `memory_embedding_rebuild`) for managing the
  memory embedding cache. Purge removes orphaned entries left behind after
  manually deleting memory files; rebuild clears and re-embeds all memory files
  from scratch. Both are accessible from Settings > Entity Core > Maintenance in
  the web UI.

## [0.8.24] - 2026-07-15

### Fixed

- WebSocket idleTimeout raised to 3600s for long-lived streams
- Pulse engine now passes bleSettings to EntityConfig
- Skipped Pulse ticks no longer log by default

## [Unreleased]

## [0.4.6] - 2026-05-26

### Fixed

- Oversized single conversations in daily summarization (common in
  companion-style threads) are now recursively split by messages until each
  piece fits within the context budget, instead of being sent as a single
  oversized chunk.
- Entity-loom imported conversations are now excluded from daily summarization
  (entity-loom already handles memory extraction during its pipeline). A
  one-time DB migration retroactively tags existing imports by their
  `[platform]` title prefix, and the chat import endpoint sets the tag for new
  imports.

## [0.4.5] - 2026-05-26

### Fixed

- Daily memory summarizer now splits conversation-heavy days into multiple
  chunks that fit within the worker model's context window, instead of sending
  all content in a single request that exceeds the limit and crash-loops
  entity-core on startup catch-up.

## [0.4.4] - 2026-05-26

### Added

- "Upload File" button in Core Prompts UI for all categories (Self, User,
  Relationship, Custom). Lets users restore missing identity files without
  reinstalling. Writes through MCP so entity-core stays canonical.
  (`POST /api/settings/identity/upload`)

### Fixed

- **Entity Data Import no longer causes launcher port-conflict errors.** The
  import's heavy synchronous SQLite operations blocked the Deno event loop,
  making the `/health` endpoint unresponsive. The launcher detected this as a
  crash, kicked the user out, and showed a "Port 3000 is held" error. The import
  now yields to the event loop between phases so the server stays responsive
  throughout. The import also reports streaming progress via NDJSON so the user
  sees a progress bar with phase labels instead of a frozen "Importing..."
  message.

- **Knowledge Graph Import no longer crashes entity-core on Windows.** The
  import stops entity-core, writes directly to `graph.db`, then restarts it. The
  restart was calling `pull()` immediately, which raced with entity-core startup
  on Windows (slow file-handle cleanup) and caused a "Connection closed" error.
  The restart now skips the unnecessary identity pull and retries up to 3 times
  with backoff. The post-disconnect pause before writing to the database was
  also increased from 500 ms to 1.5 s for more reliable Windows file-handle
  release.

- **Memory "Load More" items now open correctly.** The load-more function used
  `insertAdjacentHTML` without telling HTMX about the new elements, so their
  `hx-get` click handlers were inert. Now calls `htmx.process()` on the appended
  items.
- **Core prompt files no longer disappear after editing one.** The identity sync
  (`syncIdentityToLocal`) previously deleted all local `.md` files before
  writing back what entity-core returned. On non-Docker installs, templates were
  seeded locally but never pushed to entity-core — so the first periodic sync
  after editing even one file would wipe every other prompt. The sync now only
  writes/updates files from the cache, leaving untouched files alone.
- **Significant memory delete now works.** The slug suffix was not being passed
  to entity-core's `memory_delete` tool, so the actual `{date}_{slug}.md` file
  was never found and the delete silently failed. The delete button also used
  HTMX's `hx-delete` with a JSON response that HTMX didn't reliably process; it
  now uses a plain JS `fetch()` call with list refresh, matching the working
  custom-file delete pattern.
- **Significant memory save no longer creates orphan files.** The
  `memory_update` handler now preserves the slug from the existing entry (or
  accepts it as an explicit argument), preventing it from writing to a bare
  `{date}.md` file that shadows the real `{date}_{slug}.md` on subsequent reads.
- **Significant memory list now shows unique entries.** Each significant memory
  uses `date_slug` as its list key, so multiple memories on the same date each
  get their own editor URL instead of all linking to the same one.

## [0.4.3] - 2026-05-24

### Fixed

- Core prompt files now populate correctly in Docker images. The `.dockerignore`
  pattern `**/identity` was too broad — it excluded `templates/identity/` from
  the build context, so neither `src/init/mod.ts` nor `entrypoint.sh` could find
  template files to seed. The same issue affected `templates/custom-tools/`.
  Both directories are now re-included with negation rules.

## [0.4.2] - 2026-05-23

### Fixed

- Chat history and knowledge graph data imports no longer fail on larger files
  due to the 1 MB request-body cap. The chat and graph migration endpoints are
  now whitelisted as upload routes alongside memories and entity data.

## [0.4.1] - 2026-05-23

### Fixed

- Z.ai default base URL updated to the correct public endpoint, fixing
  connection errors for new installs that rely on the seeded default profile.
- Base instructions template simplified to a concise identity + framework
  statement, giving entities a cleaner starting prompt.

## [0.4.0] - 2026-05-22

### Added

- **conversation_peek tool**: entities can now peek at messages in other active
  conversations for cross-conversation awareness, with configurable access
  controls.
- **Custom daily memory instructions**: new memory settings let the entity
  define recurring daily instructions that the memory summarizer incorporates
  during its nightly digest.
- **Custom instructions for intimacy device connections**: per-connection
  instruction templates for intimate hardware integrations, configurable from
  the External Connections settings.
- **Manual safety override for home automation devices**: a confirmation-gated
  override for device commands flagged by the safety filter, giving the entity
  controlled access when the user explicitly authorizes it.

### Fixed

- Lazy message loading now loads all older messages correctly. The cursor
  previously used only `created_at` with strict `<`, which could skip messages
  sharing the same timestamp. The cursor now also carries the message `id` as a
  tiebreaker (`beforeId` query param).
- Vault delete returns proper HTML for HTMX requests instead of raw JSON.
- Vault write no longer silently overwrites existing documents.
- OpenAI o-series and gpt-5.x models now use `max_completion_tokens` instead of
  the rejected `max_tokens` parameter, fixing connection tests and all LLM
  requests on newer models.
- Vault scope UI removed from settings; context book labels cleaned up.
- Multi-line blockquotes preserve line breaks instead of collapsing into a
  single line. Both server-side and client-side `marked` now use `breaks: true`.

## [0.3.3] - 2026-05-19

### Added

- **`act_in_discord` built-in tool.** Replaces the previous text-directive
  system (`[DISCORD_SEND_MESSAGE]`, `[DISCORD_ADD_REACTION]`, etc.) with a
  dedicated, fully-typed tool. Supports sending messages, adding and removing
  reactions (with Unicode emoji and shortcodes), typing indicators, and channel
  management — all through the standard tool interface instead of string
  parsing.

### Fixed

- Discord channel state now tears down cleanly when a channel toggle is turned
  off, instead of leaving stale listeners.
- Discord reactions accept any Unicode emoji, not just a hardcoded ASCII subset.
- Context inspector works correctly for Discord channel conversations (was
  showing stale or empty context).
- Channel auto-scroll restored after clearing Discord context.
- Entity-core MCP subprocess argv is built as a proper array instead of a
  space-joined string (fixes paths with spaces on Windows).
- Entity now knows their own Discord user ID and mention tag in channel context,
  so they can recognize when they've been pinged.
- Discord Hub channel picker no longer gets stuck on "Loading servers…" after
  navigating back from a channel view.
- Discord Hub channel picker shows a retry link after 10 seconds if servers
  haven't loaded.
- **Discord Hub sidebar toggle.** New "Show Discord Hub in Sidebar" toggle in
  Settings > External Connections > Discord (Connection section). Controls
  whether the Discord Hub entry appears in the Conversations sidebar. Defaults
  to on for existing installs. Changes take effect immediately on save.

### Changed

- Discord debounce default changed from 1s to 5s.
- **Active mode tier overhaul.** Fast tier now uses per-message debounce with a
  buffer-size limit (`fastBufferFlushSize`, default 10) instead of a periodic
  digest timer — the entity participates more naturally in rapid-fire channels.
  Medium tier retains its periodic digest for measured check-ins.
  `fastDigestIntervalMs` removed from tier config.
- Documentation refreshed for the new tool system, Discord features, and
  configuration options.

## [0.3.2] - 2026-05-14

### Changed

- **`@psycheros/scheduler` dissolved into psycheros's source tree.** The shared
  workspace package is gone. The scheduler now lives at `src/scheduler/` as
  internal source — no public API change for psycheros consumers, no schema
  change, no behavior change. The dissolve removes a workspace-level coupling
  that had grown vestigial: entity-core only used ~15% of the scheduler's
  surface (three hardcoded recurring fires) and has been migrated to a local
  `ConsolidationRunner` of its own. See entity-core's `[0.2.2]` entry.

## [0.3.1] - 2026-05-14

### Fixed

- **Inactivity-pulse cooldown deadlock.** The inactivity cooldown used
  `getPulseStats().lastRunAt`, which returned the last completed run of any
  status (including `skipped`) — so the cooldown always saw a run from ~1 minute
  ago and blocked every real fire. The cooldown check now calls a dedicated
  `getLastSuccessfulPulseRunAt()` method that filters to successful runs only,
  while `getPulseStats()` continues to surface the most recent run regardless of
  status so the user-facing pulse UI shows real failures.

- **Entity import upload blocked by body-size cap.** The entity-data import
  endpoint wasn't whitelisted as an upload route, so it hit the 1 MB
  `MAX_REQUEST_BODY_SIZE` instead of the larger upload limit. Export zips for
  real companion entities (months/years of data) easily exceed that. The upload
  body-size limit is now `Infinity` — Psycheros is self-hosted software, so an
  artificial cap on user uploads doesn't protect against anything meaningful and
  just breaks large imports.

- **Entity import wrote all files to every identity/memory category.** JSZip's
  `folder().files` returns ALL entries in the zip, not just the subfolder's
  entries. The entity-core import handler relied on `folder.files` to scope
  identity files and memories to their correct category/granularity, so every
  file ended up in every directory. Fixed by iterating `zip.files` directly with
  a prefix check. Also fixed `syncIdentityToLocal` to clear stale files before
  writing so leftovers from a broken import don't persist.

- **Entity import crashed entity-core (stale DB handle).** The import handler
  replaced `graph.db` on disk with `Deno.writeFile`, which truncates the file
  in-place — any SQLite connection with the file open (entity-core's scheduler)
  saw a corrupted/empty DB. Now uses an atomic temp-file + rename. Also fixed
  `GraphStore.close()` to reset the `initialized` flag so `initialize()`
  actually re-runs, added `Scheduler.replaceDatabase()` for updating the handle,
  and made `Scheduler.tick()` catch synchronous errors instead of crashing the
  process. Post-import, Psycheros restarts the MCP subprocess so entity-core
  gets a fully clean state.

- **Vault export → import round-trip silently destroyed every vault document.**
  Three layered bugs: (1) the export query filtered to `scope = 'global'`,
  missing per-conversation docs; (2) the export reader built file paths from
  `projectRoot` instead of `dataRoot`, and `join(projectRoot, absolutePath)`
  concatenates rather than resolves — so the actual `.md` files were dropped
  from every export, with a silent `catch` hiding the `ENOENT`s; (3) the
  importer wrote restored files under `projectRoot/.psycheros/vault/` instead of
  `dataRoot/.psycheros/vault/`, putting them in the wrong location whenever
  `PSYCHEROS_DATA_DIR` differed from the source root. Because the importer wipes
  the destination vault before restoring, a round-trip on a populated vault
  produced an empty vault. All three are fixed: the exporter now iterates every
  scope and bundles file content via `dataRoot`, with a tolerant `isAbsolute()`
  branch that handles both legacy absolute paths (stored by the seeder and
  upload code) and the relative paths the importer writes. Full DB metadata is
  preserved in `vault-metadata.json` so scope and conversation association
  round-trip too. The importer now writes to `dataRoot`.
  `VaultManager.rowToDocument` resolves `file_path` to absolute on read so every
  consumer of `VaultDocument.filePath` sees a path it can pass straight to
  `Deno.readFile`. Generated-image export/import paths had the same
  `projectRoot` mistake and are corrected in the same pass.

## [0.3.0] - 2026-05-14

### Added

- **`PSYCHEROS_DATA_DIR` env var.** Lets a launcher or container point runtime
  state at a stable location independent of where the source bundle lives. When
  set, `.psycheros/`, `identity/`, `.snapshots/`, `memories/`, `custom-tools/`,
  and `backgrounds/` all resolve relative to this path instead of `Deno.cwd()`.
  Non-breaking: when unset, paths resolve exactly as before. Templates and other
  source-relative reads still resolve against the source root. The companion
  `PSYCHEROS_ENTITY_CORE_DATA_DIR` is unchanged. See
  [`docs/configuration.md`](docs/configuration.md) for details. This unblocks
  the desktop launcher v2 work (Tauri app + persistent daemon) — see
  `packages/launcher-v2/`.

### Changed

- **Internal: `projectRoot` split into `projectRoot` + `dataRoot`** in
  `ServerConfig`, `EntityConfig`, `PulseEngineConfig`, and `RouteContext`.
  Source-relative reads (templates, `web/` static, `lib/` extensions) stay on
  `projectRoot`; user-mutable state reads/writes go through `dataRoot`. No
  public surface area changed — env var defaults preserve byte-identical
  behaviour when `PSYCHEROS_DATA_DIR` is unset.

- **Durable scheduler replaces `Deno.cron` everywhere.** Every scheduled or
  event-triggered task — daily memory summarization, identity snapshots, MCP
  identity-change pushes, every flavour of Pulse trigger — now routes through a
  shared `@psycheros/scheduler` workspace package backed by two SQLite tables
  (`schedules` + `job_runs`). Cron fires missed while the daemon was down are
  caught up on next boot per each schedule's catch-up policy; in-flight runs at
  crash are reclaimed instead of orphaned; identity-write pushes survive process
  death via a durable queue; long-running handlers (LLM streams, multi-step
  summarization) keep their leases auto-renewed.
- **Pulse run statistics are derived from `job_runs`, not stored on `pulses`.**
  The `pulses` table no longer carries `success_count`, `error_count`,
  `last_run_at`, or `last_status` — these are computed on demand via
  `DBClient.getPulseStats()`. Existing data is preserved through a one-time
  migration on first boot.
- **`Deno.cron` flag retired.** The `--unstable-cron` flag is no longer required
  in `deno.json` tasks, the Dockerfile, the `.env.example`, or the
  `PSYCHEROS_MCP_ARGS` default. Existing overrides that still pass it are
  harmless but unused.

### Removed

- `src/server/cron-tracker.ts` and the legacy `cron_job_runs` / `pulse_runs`
  tables. The first-boot schema migration folds every legacy row into `job_runs`
  and drops both tables.

### Migration

This release performs a one-shot SQLite migration on first boot:

- `cron_job_runs` rows fold into `job_runs` as their respective handlers
  (`memory.summarize-daily`, `identity.snapshot`), then the table is dropped.
- `pulse_runs` rows fold into `job_runs` as `pulse.execute`, with pulse context
  preserved in `payload`. Any row left in `running` state from a previous
  process is marked `dead` with a reclaim explanation. The legacy table is
  dropped.
- The `pulses` table is rebuilt in place to remove the four denormalized
  run-stat columns; every other column and every row is preserved.

Migration is idempotent — safe to run on a DB that's already been migrated.

## [0.2.0] - 2026-05-13

### Added

- Version chip in the chat header (lower-right). Clicks through to the GitHub
  release page for the running version; staging builds render the chip
  non-interactive with a `· staging` flavor and the full sha in the tooltip.
- `/health` now returns identity + version JSON (`name`, `version`,
  `version_base`, `version_suffix`, `is_staging`, `entity_core_version`,
  `started_at`). Container `HEALTHCHECK` still only reads `r.ok`.
- Admin "Versions" section in the diagnostics dashboard, showing psycheros,
  entity-core, and sqlite-vec versions side by side. Copy-as-markdown export
  includes the same block.
- Service worker cache key now stamps the running version
  (`psycheros-offline-<safe-version>`), evicting stale offline assets on every
  upgrade instead of forever pinning the v2 cache.
- Container image carries `org.opencontainers.image.version` LABEL matching the
  running version (visible in `docker inspect` and the GHCR sidebar).

### Fixed

- Startup banner version no longer shows hardcoded `0.1.0` regardless of the
  actual release. `src/version.ts` is now the source of truth for the running
  version, sourced from `deno.json` via a JSON import.

## [0.1.2] - 2026-05-13

### Fixed

- `getMessagesPaginated`: scroll-back no longer jumps to the oldest message when
  loading earlier history.

## [0.1.1] - 2026-05-13

### Fixed

- First-run setup for `ZAI_API_KEY`-only deployments. The seeded default LLM
  profile previously pointed at OpenRouter under a "Custom Endpoint" label, so
  the Z.ai key failed auth on first message. The seeded profile now resolves
  correctly to Z.ai (provider `zai`, base URL
  `https://api.z.ai/api/paas/v4/chat/completions`, model `glm-4.7`). No data
  migration; existing volumes (`psycheros-data`, `entity-core-data`) and saved
  LLM profiles carry over unchanged.

### Changed

- `README.md` Essential environment table: `PSYCHEROS_MCP_ENABLED` documented
  default corrected to `true` (matches `.env.example` and runtime).

## [0.1.0] - 2026-05-13

### Added

- Initial public release.
- Persistent AI entity served through a web chat UI on port 3000.
- Streaming LLM, tool execution, RAG.
- Hierarchical memory (daily → weekly → monthly → yearly summaries).
- Knowledge graph (people, places, relationships) backed by SQLite + sqlite-vec.
- Lorebook, data vault, autonomous Pulse triggers.
- Discord gateway, image generation, image captioning.
- Entity identity and memory served by the sibling `entity-core` MCP server,
  spawned as a subprocess when `PSYCHEROS_MCP_ENABLED=true`.

[1.0.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v1.0.0
[0.11.3]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.11.3
[0.11.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.11.2
[0.11.1]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.11.1
[0.11.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.11.0
[0.10.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.10.0
[0.9.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.9.2
[0.9.1]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.9.1
[0.9.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.9.0
[0.8.24]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.24
[0.8.23]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.23
[0.8.22]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.22
[0.8.21]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.21
[0.8.20]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.20
[0.8.19]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.19
[0.8.18]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.18
[0.8.17]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.17
[0.8.16]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.16
[0.8.15]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.15
[0.4.1]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.1
[0.4.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.0
[0.3.3]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.3.3
[0.3.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.3.2
[0.1.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.1.2
[0.1.1]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.1.1
[0.1.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.1.0
[0.8.11]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.11
[0.8.10]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.10
[0.8.9]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.9
[0.8.8]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.8
[0.8.7]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.7
[0.8.6]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.6
[0.8.5]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.5
[0.8.4]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.4
[0.8.3]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.3
[0.8.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.2
[0.8.1]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.1
[0.8.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.8.0
[0.7.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.7.2
[0.7.1]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.7.1
[0.7.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.7.0
[0.6.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.6.2
[0.6.1]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.6.1
[0.6.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.6.0
[0.5.4]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.5.4
[0.5.3]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.5.3
[0.5.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.5.2
[0.5.1]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.5.1
[0.5.0]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.5.0
[0.4.12]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.12
[0.4.11]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.11
[0.4.10]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.10
[0.4.9]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.9
[0.4.8]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.8
[0.4.7]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.7
[0.4.6]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.6
[0.4.5]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.5
[0.4.4]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.4
[0.4.3]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.3
[0.4.2]: https://github.com/PsycherosAI/Psycheros/releases/tag/psycheros-v0.4.2
