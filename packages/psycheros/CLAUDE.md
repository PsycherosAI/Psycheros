# psycheros — agent card

The harness daemon. Web UI on port 3000, streaming LLM, tool execution, RAG,
lorebook, data vault. Psycheros is an **embodiment** of the entity — the
entity's canonical identity and memory live in the sibling
[`entity-core`](../entity-core/) MCP server, and Psycheros syncs with it when
`PSYCHEROS_MCP_ENABLED=true`.

First-person convention applies — see [root CLAUDE.md](../../CLAUDE.md).

## Commands

```bash
deno task dev          # development with hot reload
deno task start        # production
deno task stop         # graceful shutdown
deno check src/main.ts
deno lint
```

LLM connections are configured through the web UI (Settings > LLM Settings), not
via env vars beyond a first-run default. The `ZAI_*` vars seed a default profile
on first run if present.

## Module structure

Each `src/*/` directory has a `mod.ts` barrel. Import from `mod.ts`, not from
internal files. Add new modules following the same pattern.

The agentic loop is in `src/entity/loop.ts` — LLM call, tool execution, context
capture. **Context assembly has ONE source of truth: the baseline turn builder
(`src/entity/turn-context.ts` +
[`docs/context-assembly.md`](docs/context-assembly.md)).** Every turn type
composes it — classic, voice, Discord, and the Flux session (stable prefix +
dynamic late block). No new turn type gets built that doesn't; new context
sections slot in via that doc's placement rubric, never a parallel assembly.
Cache-friendly placement is a per-profile toggle (`contextStyle`). The chat HTTP
route in `src/server/routes.ts` calls into it and streams SSE back to the
browser.

## Logging

Every `console.*` line goes through `server/logger.ts` — `initLogCapture()` is
the first call in `main.ts`, before anything prints. It stamps each printed line
with a local timestamp (+ offset; `WARN`/`ERR` on warn/error), feeds the admin
log viewer's ring buffer (bare message, its own UTC timestamp), and drops lines
below the level floor from BOTH. No call site formats its own time.
entity-core's lines reach the same log through inherited stderr, stamped with
the same formatter and marked `[entity-core]` (`log-timestamp.ts`; keep the two
identical), with no level tags — it prints status through `console.error` too,
so there the method isn't a verdict. A test that imports the logger replaces the
console methods for the whole test process — restore them in a `finally`.

## Database migrations

`src/db/schema.ts` runs on every `DBClient` construction, with
`PRAGMA foreign_keys = ON` already set. Two SQLite behaviours bite when a
migration rebuilds a table that another table's foreign key references:

- `ALTER TABLE … RENAME` rewrites the `REFERENCES` clauses of other tables to
  follow the renamed table — renaming a parent away leaves the child pointing at
  whatever name gets dropped.
- With foreign keys on, `DROP TABLE` runs an implicit `DELETE FROM` first, so a
  child key with `ON DELETE CASCADE` takes the child's rows with it.

So a rebuild of a referenced parent runs with `PRAGMA foreign_keys = OFF` (set
outside the transaction — inside one it is a no-op — and restored to its
previous value), and the child's key is re-pointed afterwards; a key cannot be
edited in place, so the child is rebuilt too. The vault learned this the hard
way: its `source`-CHECK rebuild left `vault_chunks` pointing at a dropped table
and deleted every chunk row. `tests/vault_chunks_migration_test.ts` reproduces
both — copy its shape for any migration that touches a referenced table.

A third, quieter trap: a migration that rebuilds a table recreates it from its
own `CREATE` statement, so an `ADD COLUMN` migration that ran before it is
undone. Add columns after the last rebuild of their table. The
`workspace_sessions` `workdir` migration sat before the status-CHECK rebuild,
and a database old enough to need that rebuild came out of its upgrade without
the column (`tests/workspace_session_columns_migration_test.ts`).

## Embedding model configuration

`src/embeddings/` is the configuration surface for the user-selectable embedding
model. Settings persist to `.psycheros/embedding-settings.json` and propagate to
entity-core via `ENTITY_CORE_EMBEDDING_*` env vars at MCP spawn (same pattern as
LLM settings). Deep reference — presets, re-embed orchestrator, dynamic vec0
dimension, rebuild notification flow, settings UI:
[`docs/embeddings.md`](docs/embeddings.md).

- **Xenova cache gotcha (load-bearing):** `@huggingface/transformers` defaults
  to `env.useBrowserCache = true`. In Deno the Web Cache API is available, so
  Xenova writes there and skips the filesystem entirely — leaving models in
  Deno's opaque `~/.cache/deno/...` and breaking any on-disk check. Both
  embedders (`src/rag/embedder.ts` for psycheros, entity-core's
  `src/embeddings/mod.ts`) force `env.useBrowserCache = false` so models persist
  at `${dataRoot}/.psycheros/model-cache/`. Don't remove this.
- **MCP ping pause invariant:** any long-running maintenance task that spikes
  CPU (the re-embed orchestrator, rebuilds) must call `mcpClient.pausePings()` /
  `resumePings()` — loading a model falsely trips the ping watchdog and storms
  reconnect attempts that race the explicit restart. `MCPClient` sets a
  `fallbackNotificationHandler` **before** `client.connect()` and auto-pauses
  pings on `notifications/embedding-rebuild` `started`/`progress`, resuming on
  `done`/`failed`, so a boot-time rebuild in entity-core can no longer starve
  pings into the watchdog-kill loop.
- **Settings/index drift detection:** the save endpoint persists a new model to
  the settings file _before_ the user confirms the re-embed, so a switch that
  was never re-indexed (missed confirmation, failed run) leaves settings and
  vec0 tables at different dimensions — every retrieval path then fails per-call
  while chat keeps working. `Server.init()` logs the mismatch at boot and
  `checkEmbeddingSync()` (`web/js/psycheros.js`, on page load) shows the
  re-index banner. Keep at least one durable surfacing: the
  `model_change_detected` SSE event is one-shot (entity-core boot) and stops
  firing entirely once entity-core's fingerprint happens to match the settings
  again even if its tables don't.

## Flux subsystem (conversation-hosted consciousness)

Flux hosts its Ego in a conversation: started from any conversation via the flux
FAB (Voice-Chat overlay pattern) or `POST /api/flux/start
{conversationId}`;
dialogue posts live into the host. Deep reference:
[`../entity-flux/CLAUDE.md`](../entity-flux/CLAUDE.md) +
[`docs/flux-integration-plan.md`](docs/flux-integration-plan.md).

- **The record hooks hold the per-conversation write lock** — hosted mode puts
  chat turns, Pulses, and the Ego on ONE conversation; `withConversationLock`
  around write+broadcast is the anti-corruption invariant (never held across
  generate). They also ChatRAG-index and push a conversation-scoped `dom_update`
  so open views render live.
- **One generation, one rendering owner (2026-10-23)** — a live-streamed
  (routed) turn's thinking/content fragments go ONLY to its posting client's
  per-request stream; the session skips the `flux_ego_thinking/stream` broadcast
  hooks when a live sink owns the turn. Before this, both channels delivered the
  same generation to the posting tab and the Ego-wake temp bubble (its
  `isStreaming` guard only blocks bubble CREATION — late fragments on the
  persistent SSE grew ghost bubbles from the reply's tail). Other surfaces see
  the generating indicator, then converge on the finished row via `flux_entry`
  - `flux_turn_done`. Consequence: the Flux overlay does not live-stream routed
    turns' words — a turn-id protocol on the events is the richer path if
    multi-surface live rendering is ever wanted. The overlay's live bubble grows
    only from real fragments, never pre-created on the indicator.
- **`restartFlux` re-passes the host binding** — settings-save auto-restarts
  would silently revert a hosted run to Flux Space without it. Daemon reboot =
  legacy mode (by design; hosting is per-run).
- **Tool predicates read `flux/host-state.ts`** — a leaf module
  (`getFluxHostConversationId()`), cheap per-request, null when stopped/paused.
  The Flux-only tools (`mindfulness`, `sleep`) compare `ctx.conversationId`
  against it.
- **Only the conversation hosting Flux reads `<flux_state status="on">`** —
  `flux/mode-note.ts` builds every block. The Flux session's
  (`fluxSessionBlock`: the state paragraph, `<mood>`, the sensory mode as
  `mode="…"` on the tag) covers each turn there, however it starts — chat box,
  Flux overlay, a hosted voice call, a Pulse routed in. Every other turn on
  every surface carries the same `status="off"` block
  (`standardFluxBlock(settings, conversationId)` — it reads the host itself, so
  pass the conversation id, never a precomputed answer); a paused Flux hosts
  nothing and reads off. The standard turns that can land IN the hosting
  conversation (a retried reply, a Pulse read aloud during a hosted call) read
  on, with a line saying the turn is a standard one. `loop.ts` pushes the note
  as it comes — it arrives wrapped. The `flux_mode` left in the code is the SSE
  event behind the Flux page's mode badge, not a context tag.
- **Custom instructions ride the `on` blocks only** — as `<flux_instructions>`
  (`fluxInstructionsElement`): after the state line on a hosted standard turn,
  LAST in the session's block, escaped, and not at all when none are written. An
  `off` block never carries them.
- **A new turn surface must wire `fluxModeNote`** (`EntityConfig`) or its turns
  carry no word of Flux: voice calls outside the hosting conversation and
  Discord turns went without one until 2026-11-25. Chat, retry and voice in
  `routes.ts` call `standardFluxBlock` directly; workspace, Discord and the
  Pulse engine ask `PsycherosServer.fluxModeNote(conversationId)`.
- **`last_resort` is session-owned, like `sleep`** (`flux-session.ts`):
  advertised by `tools()` ahead of the registry and never registered, so
  Settings can't switch it off. It holds emergency actions only (`LoRAzepam`,
  `end_flux_state`). No default action — a call naming none is refused, never
  read as "end"; the pre-rename bare `end_flux_state` call still ends the Flux
  State (old session histories carry it). A dose resolves through the
  `onLoRAzepam` hook and records like any entity act (tool entries, record row).
  `RETIRED_TOOLS` in `tools/registry.ts` answers the folded names
  (`pay_attention`, `tune_attention`) with directions, and
  `carryFoldedToolOverrides` keeps an install's opt-out of a folded tool an
  opt-out of `mindfulness`.
- **Overlay logic lives in `web/js/flux.js`** — the fragment carries markup +
  JSON config tags only (inline scripts never execute in innerHTML mounts; same
  rule as voice). Stop is double-tap-confirm. Entry (2026-09-28): the action
  drawer's Flux row — off starts Flux hosted in the open conversation, on opens
  the Flux view; user-facing power is binary (pause is internal machinery, never
  UI).
- **`getHostDialogueRows`** (flux/mod.ts) is the ONE dialogue reader — the
  session API and the session window both project from it; don't write a second
  merge/dedup.
- **Sensory Organ plugins** (`flux/sensory-organ-plugins.ts`): out-of-tree
  senses load from `<dataRoot>/.psycheros/sensory-organs/` (one module per
  sense, exporting `createSensoryOrgan(sink, context)`), discovered at
  composition time and registered when their id is in Flux settings'
  `enabledOrgans`. Local files only — no remote/URL modules (owner's ruling
  2026-09-19). Non-literal dynamic imports: never type-checked by
  `deno
  check`, validated by shape at load instead (malformed = loud skip, not
  a crash); built-in ids can't be shadowed. Authoring guide:
  `entity-flux/docs/sensory-organ-template.md` "Shipping out-of-tree".
  Terminology applies doubly here: "Sensory Organ" always.
- **Shipped senses ride the SAME surface (2026-10-10)**: motion-vision and
  system-state are plugin Sensory Organs that happen to ship with flux —
  `createMotionVisionSensoryOrgan` / `createSystemStateSensoryOrgan`
  (entity-flux, `sensory-organ-surface.ts` per organ) take the identical
  `(sink, {dataRoot, settings})` contract, their values ride the
  `sensoryOrganSettings` bag (legacy root fields migrate in
  `normalizeFluxSettings`), and their declared descriptors
  (`motionVisionSettingsFields` / `systemStateSettingsFields`) register into the
  same list the Settings UI renders plugins from. Health probes are
  self-declared on `OrganConfig.healthProbeUrl` — registration code knows no
  organ ids. The perception sidecar lives under the motion-vision organ
  (`perception-sidecar/`), available-never-default; its runtime data stays at
  `<dataRoot>/.psycheros/perception/`. **The settings POST overlays onto current
  settings** (bag merged per organ) — a fragment save must never wipe values the
  fragment didn't render; it silently did for a long time.

## Voice chat subsystem

`src/voice/` manages voice chat using a **walkie-talkie model**: one user
utterance → one STT call → one LLM call → one TTS response. The entire pipeline
runs in-process in the Deno daemon — no Python sidecar, no real-time turn
aggregator. An earlier Pipecat-based real-time pipeline is shelved; see
`pipecat-shelved/SHELVED.md` for what was preserved and revival conditions. Full
reference — architecture, design decisions, module layout, protocol, browser
quirks: [`docs/VOICE_CHAT_UX.md`](docs/VOICE_CHAT_UX.md). API endpoints:
[`docs/api-reference.md`](docs/api-reference.md) ("Voice Chat").

Traps:

- **Voice calls start from the action drawer** (2026-09-28 redesign —
  `docs/design/action-drawer.md`): the drawer's Voice row calls
  `startVoiceCall()`. The old `#voice-call-btn` FAB is gone. The function and
  the afterSwap re-eval pattern (`refreshActionState` in `web/js/psycheros.js`)
  are the load-bearing parts — the affordance moved; don't reintroduce a
  chat-fragment trigger. The `#messages` id remains the conversation-view gate.
- **Mid-response audio gate** (`pipeline.ts` `pushAudio` + `session-manager.ts`
  `user_speech_start` handler) — TTS audio leaking back into the mic triggers
  the browser VAD during speaking. `pushAudio` drops frames while
  `processing`/`speaking`; the `user_speech_start` handler still sets
  `userSpeaking` (Pulse draining needs it) but must NOT call
  `setState("recording")`. Otherwise the next `user_silence` runs
  `processAudioTurn` on top of the in-flight turn — firing the "sent" tone
  mid-speaking and letting the entity respond to their own echo.
- **Server-side audio gate must literal-compare `session.pttMode`** — the field
  is typed `"ptt" | "vanilla"`, both strings are truthy, so a bare
  `if (session.pttMode)` silently drops all audio in vanilla mode. Same trap
  applies to any union-of-string-literals field used as a flag.
- **`is_voice` column is authoritative for voice attribution** — the
  `[Voice Chat]` prefix in message content is derived (regenerated from the
  column at read time), not stored; the LLM can't mark itself as voice. Persist
  paths strip parroted prefixes (and `<t>` tags) from LLM _output_ only. **Never
  strip the prefix from the LLM's input** — that breaks the entity's voice
  attribution awareness (same pattern as `<t>` tags).
- **Chrome Android browser-STT quirks** — skip `getUserMedia` entirely in
  browser STT mode (an active stream silently blocks `SpeechRecognition` from
  the mic). Before touching `web/js/voice.js` STT or PTT handling, read
  `docs/VOICE_CHAT_UX.md` "Browser STT on Chrome Android" and "Subtle PTT
  behaviors" — four load-bearing PTT subtleties (silence-detector re-check,
  `onend` restart while holding, phrase-buffer mid-hold guard, `endPTT` defers
  to `onend`) live there.
- **One camera, one owner — browser eyes yield to the call camera.** Phones
  allow a single camera consumer. Flux's browser-sourced motion-vision holds the
  camera continuously (`startFluxEyes` in psycheros.js, frames over
  `/api/flux/eyes`); the voice call's camera button claims the device by calling
  `window.PsycherosFluxEyes.yield()` BEFORE `getUserMedia`, with a synchronous
  `cameraActive` claim first (the same acquisition-race lesson as eyes), and
  `updateFluxEyes` refuses to restart eyes while
  `globalThis.isVoiceCameraActive()` is true. Eyes reconcile back on via the 5s
  poll once the call camera goes dark. Edit either side without the other and
  the two features ping-pong over the phone's camera.
- Voice turns are real `EntityTurn`s with the same context as text chat and hold
  the per-conversation write lock from user-message persist through final
  response. Tools are enabled during voice calls; pass `disableTools: true` to
  suppress them for a specific turn.
- **One mouth — Flux-hosted calls (2026-10-10).** Deep reference:
  [`docs/VOICE_CHAT_UX.md`](docs/VOICE_CHAT_UX.md) "Flux-hosted calls". The
  Ego's spoken voice is their only output channel during a hosted call:
  `requestWake` holds mid-exchange wakes as ambient briefings (the
  `voiceCallState` host seam), quiet wakes speak via `pipeline.speakSpontaneous`
  (no LLM call, no persistence — the session's record hooks already wrote the
  rows), PTT defers while they speak, and Flux-routed calls force
  `idleTimeoutSeconds: 0`. Traps: `FluxSession.generate` is mutex-serialized —
  never add a parallel generation entry point; and `session.userSpeaking` has
  TWO clear sites (`transcript` for browser-STT, `user_silence` for server-STT)
  — a latched-true flag reads as perpetual user-speaking and the wake door never
  opens in listening mode.
- **`vadThreshold` feeds the client detector (2026-10-10).** The slider maps to
  an RMS gate in voice.js (`mapVadThreshold`, 0–1 → 0.005–0.1 RMS) via the
  `#voice-status-cfg` tag. Before this it was a dead dial behind a hardcoded
  0.02 gate — below many rooms' ambient noise, so faint household sound kept
  cycling record → STT → empty. Don't hardcode the threshold again.
- **The daemon keepalives active voice sockets (2026-11-17).** Every hop between
  browser and daemon (Cloudflare ~100s, nginx variants) reaps silent sockets;
  the browser's 25s ping dies with a frozen main thread — a frozen tab lost the
  call to a proxy timeout, then hit the "Conversation already in a voice
  session" zombie window while `conversationLocks` still held.
  `setupBrowserListeners` pushes `{type:"keepalive"}` every 20s (cleared in
  `endSession`/`closeAll` — a new session field must clear alongside
  `idleTimer`), and the routes.ts `createSession` rejection is journaled
  (conversation + holding session id). With `voiceChatDebug` on, `voiceDebug()`
  lines also POST to `/api/voice/log` — crash breadcrumbs that survive the tab.
  **The keepalive is BIDIRECTIONAL (2026-11-18): the client answers each push
  with `{type:"pong"}`, ANY inbound refreshes `session.lastClientAckAt`, and the
  pusher reaps at >60s unacknowledged (journaled "keepalive unacknowledged —
  half-open socket"). The one-directional version kept silently-dead clients
  alive forever on the server's own pings while `conversationLocks` held — an
  immortal zombie lock (the 40-minute lockout).** TTS synthesis fetches carry a
  HEADER-PHASE `AbortController` timeout (10s, `fetchWithHeaderTimeout` in
  tts.ts — connect+headers only, streamed bodies run long): a hung provider
  fetch previously wedged the whole call with zero error output (flushSentence
  awaits it with no other deadline). Audit note: the live-voice-rows series
  cannot starve the pipeline drain (`emit` is synchronous, handler promises
  float); a wedged turn with zero TTS lines is the hung-fetch shape. The
  wearable bridge socket has its own push (see "Wearable data pipeline").

## Workspace subsystem

`src/workspace/` is the entity's "faculty for careful, detailed work" — OpenCode
sessions the entity spawns via the `workspace` omni-tool. The entity is the
_user_ of the workspace; the workspace is framed as part of the entity, like
arms lifting something — never a separate agent. **Off-by-default:** `workspace`
and `ask_user` are in `DEFAULT_DISABLED_TOOLS`; enable via Settings > Tools once
OpenCode is installed. Deep reference — modes, permissions, backups, module
layout, UI, retention: [`docs/workspace.md`](docs/workspace.md). API endpoints:
[`docs/api-reference.md`](docs/api-reference.md) ("Workspace").

Modes: **sync** (blocks the turn, the result inline), **async**
(fire-and-forget; completion fires a transient Pulse carrying the result back to
the origin conversation), **engaged** (turn-based entity↔OpenCode loop in
`engaged-runner.ts`; OpenCode never talks to the user directly —
`ask_origin_conversation` / `ask_user` suspend the session behind a toast, and
the answer resumes it).

**Ephemeral principle (load-bearing):** the workspace conversation is a
scratchpad. The full transcript exists only in the live SSE stream — it is never
persisted, embedded, or summarized directly:

- Only engaged-mode entity turns persist (loop continuity + terminal view).
  ChatRAG indexing and cross-conversation retrieval exclude workspace
  conversations (both index sites in `loop.ts`, both search paths in
  `rag/conversation.ts`); daily memory summarization excludes
  `sourceType: "workspace"` (`summarizer.ts`); Context Inspector snapshots are
  skipped for workspace turns.
- The completion summary → Pulse → the entity's own reflection in the origin
  conversation is the ONLY channel workspace content reaches entity memory.
  Don't add another. The session's final output is not transcript, though: it is
  stored whole on the row (`summary_text`) by every mode, and the `output`
  action pages it. What enters the entity's context is the key information,
  never the output whole — the full text filled a companion's context with
  technical detail, and a bare ≤500-token summary with no way to the text made
  an entity resume a session nine times to read a long draft.

Lifecycle invariants and wirings:

- `getWorkspaceSupervisor()` returns null before `Server.init()` finishes and
  after `Server.stop()`. The `workspace` tool checks for null and returns a
  graceful "not available" message — don't add new callsites that assume it's
  always set. The omni-tool uses the supervisor directly, not ToolContext — it's
  a process-wide singleton; don't add it to EntityConfig / PulseEngineConfig.
- `WorkspaceSupervisor.config_` is exposed read-only for the server's MCP route
  handler. Don't mutate.
- The MCP endpoint at `/api/workspace/mcp/:sessionId` takes the workspace
  **conversation ID** — the handler looks up by either ID form. OpenCode's
  sandbox config points at this URL.
- Engaged-runner's entity turns are real `EntityTurn`s — full identity/RAG/
  memories context. The heartbeat entry exists for the whole engaged run, so the
  runner brackets each entity turn with `workspaceEntityTurnStarted` /
  `workspaceEntityTurnEnded` and the stall watchdog rests in between — without
  that, a turn over 90s reads as a stall (OpenCode isn't even running).
  `tests/workspace_stall_watchdog_test.ts` pins it. OpenCode's session ID is
  captured from the first JSON event with a `sessionID` field; if OpenCode
  changes its event schema, `invokeOpenCode`'s parse loop +
  `streamEventToTerminalLine` are the places to update.
- Sandbox dirs share ONE OpenCode runtime (`opencode-runtime.ts`): a single
  node_modules at `<workspaceRoot>/.opencode-runtime/` symlinked into every
  sandbox, outside session dirs so retention never follows the symlink.
- The workspace's entry points are the state sub-bar's segment and the action
  drawer's Workspace row (`renderStateSubBar` / `renderActionDrawerRows` in
  psycheros.js) — both open the list (`openWorkspaceList` in workspace.js). The
  `>_` FAB went with the FAB column (2026-09-29) and its remains are gone;
  nothing may reference `#workspace-btn` again. Segment states, most urgent
  first: `needs input`, `done` / `failed` (six seconds, from
  `psycheros:workspace-finished` — kept across refreshes, cleared by its own
  timer), `stalled`, then plain `Active` / `(N)`. `needs input` reads
  `pendingQuestions` / `pendingApprovals` off `/api/workspace/status` — not
  session status, which still says "running" at the moment the request's SSE
  event fires — and workspace.js dispatches `psycheros:workspace-changed` so the
  sub-bar doesn't wait for its 5s poll.
- Sandbox retention and the workspace-scoped backup system only ever delete
  inside the workspace root / back up before writes — a corrupted `sandbox_path`
  can never become an arbitrary delete.
- **A retried write joins its pending twin** (`findPendingTwin`,
  coordination-layer): the lookup must sit directly beside
  `getApprovalQueue().enqueue(...)` with nothing awaited between them — both are
  synchronous. Wrapping the lookup in an `async` helper opened exactly that gap
  (two concurrent calls both found nothing and both proposed); the dedup tests
  reproduce it. Toasts render into one stack (`toastStack()` in workspace.js
  owns `#workspace-toast-stack`; the CSS positions the stack, not the toast) —
  never append a `.workspace-toast` straight to `body`.
- **Memories are read-only in the workspace** (`read_entity_data`
  `type:"memory"`): served through `WorkspaceMemoryReader`, wired by the server
  as `memoryReaderFromMcp(this.mcpClient)` — entity-core stays the one reader,
  the sandbox never opens a memory file, and every answer is bounded
  (`MEMORY_LIMITS`). No memory writes from the workspace, by ruling; the bundled
  `psycheros-modify-entity-data` skill says so. `write_entity_data` refuses
  every other type before reflection or approval.
- **A run waiting on a write approval is not timed out** (`approvalHold`, the
  last argument of `invokeOpenCode`): when the cap runs out with a pending
  approval, the clock is held until it settles, then starts over — engaged's
  5-minute per-iteration cap no longer kills a step that was waiting on the
  user. The hold's ceiling is `APPROVAL_LIFETIME_MS` (approval-queue) — the same
  number that expires an approval; move them together. Questions are not held
  (they have their own suspend path). Every `invokeOpenCode` call site passes
  the hold; a new one must too.

- **Cancel is one path, and a cancelled run stays cancelled.** The list's Cancel
  button and the entity's `cancel` action both call `supervisor.killSession`;
  nothing else may mark a row `cancelled` on its own. Every run registers its
  process as it spawns (`onChildSpawn` — the engaged runner's was never
  registered, so there was nothing to signal). `finishRun` records each run's
  outcome for all four end-of-run sites; a session cancelled mid-run keeps that
  status and its result carries `cancelled: true`, so the entity hears
  "cancelled", not a failure to retry.
- **A resume fires the completion Pulse only when nothing else delivers the
  result.** `resumeSession(…, { notify })` is on by default and must stay on for
  the answer paths (`/respond`, the `respond` action). The entity's own `resume`
  action passes `notify: false`: its tool result already carries the outcome,
  and a Pulse on top of it queued behind the entity's blocked turn (nine resumes
  arrived as ten delivery turns).
- **One function decides what a result says** (`resultForEntity`,
  `workspace/summary.ts`): the sync and resume tool results and the completion
  Pulse all render through it — don't hand-roll either elsewhere. Output up to
  `SHORT_OUTPUT_CHARS` is the result itself; longer, a worker model distils one
  or two sentences and the pointer to the stored output follows (500 tokens is
  the ceiling, not a target). **The examples in the distiller's prompt are
  load-bearing** — they set its length and register, and an example that
  mentions the storage line makes the model write its own. The model is
  `supervisor.worker()` (the active profile's worker client through
  `createWorker`; the env-keyed one is only the fallback) — never a bare
  `createWorkerClient()`, which exists only where the `ZAI_*` vars are set: an
  install that configured its model through the UI never distilled anything. The
  write-reflection pass is fed the same way (`createWorker` on
  `WorkspaceCoordinationConfig`); a new worker call in the workspace takes it
  too.
- **`clarify` is a one-shot resume**: `resumeSession` with `oneShot`,
  `keepOutput` and `notify: false` — one OpenCode run on the session's history
  whatever its mode, no engaged loop, no Pulse (the tool result is the
  delivery), and the answer does not overwrite the stored output. It is kept
  beside it (`clarifications_json`) and paged by `output` with
  `clarification: N`. Running, pending and suspended sessions are refused before
  any run.
- **The OpenCode command line depends on its major version, and one function
  decides it** (`openCodeRunBase`; the version is asked at start and once per
  use of the workspace tool — `openCodeVersion` with `fresh` — and otherwise
  remembered per binary; the status route's poll only reads it, asking again
  solely when the binary appears or moves, and callers that arrive during a
  probe share it). No timer: the owner's rule (2026-11-27). 2.0 removed `--dir`
  — the working directory is the project — and its `run` hands the work to a
  background service unless `--standalone` keeps a private server inside the
  sandbox wrapper, where the cancel signal reaches it. 1 rejects `--standalone`.
  So every `invokeOpenCode` call passes the session's sandbox as `cwd` — a spawn
  site that inherits the daemon's directory does not fail on 2, the session just
  runs in the wrong folder — and `opencode run` arguments are built nowhere
  else. 2 also needs the forwarded provider's package named (`npm` in
  `writeOpenCodeConfig`) and its helper-binary cache (`~/.cache/opencode`)
  allowed by both sandbox wrappers. `tests/workspace_spawn_test.ts` opens a
  session against a stand-in binary on both versions and reads back the
  directory, the arguments, the stored output and the tokens. The macOS rule for
  that cache has not been run on a Mac.

**Per-turn tool visibility:** workspace-only tools are gated by `visibleIn`
predicates on the `Tool` interface (tools/types.ts): `ask_user` appears only in
engaged workspace conversations, `manage_message` only in workspace
conversations (any mode). The `workspace` omni-tool has no predicate — always
visible. The predicate gates **both** advertising and execution:
`ToolRegistry.getDefinitions(ctx)` filters the tool list (`EntityTurn` passes
the conversation context), and `ToolRegistry.execute()` refuses calls whose
predicate returns false — a model emitting a remembered tool name outside its
context gets an error, not a silent run.

## Entity skills

`src/skills/` + the `skill` tool: markdown procedure files at
`dataRoot/.psycheros/skills/<name>/SKILL.md` (frontmatter `name` +
`description`, optional `references/*.md`) that the entity loads on demand
instead of carrying in every context.

**Load holds (no fade for skills):** `skill({name})` holds the skill active —
there is no plain-load-then-fade path for skill bodies; the entity decides
duration, not a turn count. The tool result is a one-line confirmation; the body
lives only in the system message. **Holds are live mid-turn**: the loop watches
for `affectedRegions: ["held-skills"]` on tool results (`heldSkillsDirty` in
`EntityTurn.process()`), and on a hold/release immediately rebuilds the block
(`buildHeldSkillsContent()`), splices the new system message into `messages[0]`
via the `composeSystemMessage` closure, and re-persists the context snapshot
(`persistSnapshot`). The entity has the skill in the SAME turn they reached for
it. Cost: one intra-turn prefix invalidation per hold/release event (rare;
cross-turn caching is already defeated by the SA block). **References stay
transient**: `skill({name, reference})` returns the reference content with a
plain tool result that stays in the conversation (fading removed 2026-09-26).

**Release:** `release: true` drops the hold when the entity decides the skill's
work is done. Holds are per-conversation, stored in the `held_skills` table **as
names only**: bodies re-resolve from disk inside the `EntityTurn.process()`
skill gate each turn (so edits apply next turn), and a hold whose skill file is
gone is lazily released there. The held bodies render in a `<held_skills>` block
built by `buildHeldSkillsBlock` (`src/skills/index-block.ts`), passed to the
turn builder's dynamic block as the held slot — the working-set region after
Live State (see `docs/context-assembly.md`). Load/release tool results return
`affectedRegions: ["held-skills"]` (the server region emits no DOM update — held
skills render client-side in the **state sub-bar**, the catch-all "this is
happening" chip space; `refreshActionState` in psycheros.js reconciles on its 5s
poll). Release works off the DB row even if the skill file was deleted;
`release` can't combine with `body` or `reference`.

**Authoring:** the same tool writes — `skill({name, description, body})`
saves/updates a skill; `skill({name, reference, body})` writes a reference doc
(body required before references). No approval gate (matches Hermes' default);
the soft norm "mention new or changed skills to the user when practical" lives
in the tool description. Writes to `generated: true` skills are refused —
regeneration would clobber them. `name` accepts a single string **or a list** —
batches load/release several skills in one call (partial success reports held
vs. missing; all-missing is an error; batches refuse `body`/`reference`).

**Starter templates:** `templates/skills/` seeds `repair-malformed-timestamps`
(self-maintenance exemplar) and `my-skills` (a deliberately loose primer on the
craft — mechanics that are true today + soft guidance + an explicit "this file
is mine to rewrite" clause; do not tighten it into a rulebook).

**Context index:** "My skills" (name + description per line) rides with the
tools — `EntityTurn.process()` appends `buildSkillsIndexBlock()` output (a bare
`My skills:` list, no preamble — the description carries the semantics) to the
`skill` tool's **description** in the per-request tool definitions. The
definition is CLONED before appending — mutating the registry's canonical
definition would pollute the Settings UI and accumulate across turns. Gated on
the `skill` tool actually being enabled and re-scanned per request, so Settings
edits apply next turn with no restart. In the Context Inspector it's visible
inside the `skill` tool's definition in the Tools tab (`tool_definitions_json`)
— there is no separate Skills Index section or snapshot field. The turn
builder's inputs are object-shaped (`turn-context.ts`) — but placement mistakes
(a section in the wrong slot) still type-check; verify via Context Inspector,
not just `deno check`.

**psycheros-handbook:** a generated knowledge-base skill — a lean SKILL.md index
over reference files — rebuilt at every daemon start (`generateHandbookSkill` in
`src/skills/handbook.ts`, called from `main.ts`), so it always matches the
running version. Three groups, each read from its own place (`PAGE_SOURCES`):
the technical docs in this package's `docs/`; the guides the person reads, from
the documentation site's sources at `site/src/content/docs/` — the User Guide is
a folder of one page per topic (`psycheros/user-guide/`, its intro page beside
it), read whole and listed in the site sidebar's order, which is kept by hand in
`HANDBOOK_GROUPS` from `site/astro.config.mjs`; a page not in that list still
follows alphabetically, so a new one is never left out — so the entity can
answer "how do I…" as the guide does (frontmatter stripped, callouts made plain,
site links made absolute); and Entity Core's docs from the sibling package. A
page an install lacks is left out of the index, and a reference the version no
longer carries is deleted. **A source outside this package needs the Dockerfile
too**: the image copies `packages/*` plus `site/src/content/docs` and nothing
else. The handbook covers whatever the User Guide covers by carrying it whole; a
technical doc is listed by hand. Frontmatter `generated: true` drives the
"auto-generated" badge in Settings and the authoring block. Overwrites itself by
design — user edits don't survive restart. The starter template skill seeds from
`templates/skills/` via `copyTemplateSkillDirs` (`src/init/mod.ts`), which never
overwrites an installed skill.

**Workspace bundling:** the `workspace` tool's `skills: ["name"]` param on
`open` copies entity skills into the sandbox alongside the built-ins
(`bundleSkills(skillsDir, extraSkills)` in `src/workspace/skills.ts`).
Validation happens in `handleOpen` BEFORE spawn — unknown names and
built-in-name collisions return errors with no orphaned session row.
`WorkspaceBriefing.bundledSkills` persists on the session row; the briefing
mentions bundled skills at BOTH the supervisor's inline briefing composition
(`supervisor.ts`, the real spawn path) and `composeBriefing` (kept in sync but
not on the spawn path).

**Settings:** third "Skills" tab in Settings > Tools. `/api/skills/list` and
`/api/skills/held` must be route-matched before `/api/skills/:name` (prefix
pattern ordering — both are also excluded from the `:name` slice guards). Skill
names are validated against `SKILL_NAME_RE` (`src/skills/loader.ts`) at every
name→path boundary — that regex is the path-traversal defense.
`GET /api/skills/held?conversationId=` feeds the state sub-bar's held-skill
segments (fetched inside `refreshActionState`, psycheros.js — same
reconciliation pattern as the BLE status badges).

## Wearable data pipeline

`src/wearable/` handles sensor data from entity-plexus (an Android bridge app)
on behalf of the devices it reports for — separate from the DeviceBridge (which
serves web BLE gateway clients with a different protocol). Two singletons:
`WearableConnectionManager` (WebSocket connections, command push, stream
discovery into device profiles) and `WearableDataCache` (latest reading per type
per device, synchronous SA reads). The `ble_device` tool and
`/api/device/command` try DeviceBridge first, then fall back to the wearable
manager. Event rules turn sensor conditions into Pulses. Full reference:
[`docs/wearables.md`](docs/wearables.md); endpoints:
[`docs/api-reference.md`](docs/api-reference.md) ("Wearable Data Streaming").

- **The bridge socket is kept alive from this end.** Every 30 s the manager
  sends `{"type":"ping"}` per client — Deno's `WebSocket` has no protocol-level
  ping to send. The timer lives on the client and is cleared in `removeClient`
  and `closeAll` (a new client field that holds a timer clears alongside it),
  and the push's body never throws (the Discord watchdog rule). An inbound
  `ping` or `pong` is taken quietly; no client is dropped for silence.
- **Profile writes go through ONE chain** (`updateProfile`). Two messages on one
  socket otherwise race, and the later save erases the earlier one. A device
  with no profile is added from its capabilities message (`name`, `kind`); a
  profile that exists keeps its name and type.
- **A message that is neither a reading nor a capability belongs to a listener**
  (`onMessage`), never to this manager: a plugin's own protocol with its bridge
  goes through `sendMessage` / `onMessage`, and nothing of it is read here.
  Warned about only when nobody listens.
- **Any stream is a stream** (2026-12-19). A reading is anything with a `type`
  and a `timestamp`; `cache.ts` keeps the newest per type in
  `DeviceSensorState.readings` — no fixed list of types anywhere. `reading.ts`
  is the boundary: `isStreamId` accepts a short plain word and never a name
  every object already has (`__proto__` above all — the type becomes a key),
  `isReading` drops the rest of a batch, and nothing that is not a reading makes
  a device "seen". The six known types have renderers in `sa-formatters.ts`,
  keyed by stream id with casts (a `GenericReading` member in the union defeats
  narrowing); any other reads through `valueFields` — one plain value alone,
  otherwise `name=value`. Rules compare `singleValue`. A new stream's label
  comes from the capabilities message, else `humanizeStreamId`; its tag from
  `tagForStreamId` (`co2 level` → `co2_level`).
- The block's group is `<bridge_devices>` (the roster still rides `bleDevices`);
  the `ble_device` name, file names and JSON keys are unchanged. `ble_device`'s
  `list` merges both bridges — the browser gateway's alone used to answer "none
  connected" while an app's devices were.

## LLM client and model capabilities

`src/llm/client.ts` is the OpenAI-compatible LLM client (streaming and
non-streaming chat completion, provider-specific headers, model parameter
filtering). `src/llm/model-capabilities.ts` detects which sampling parameters a
model supports from its name string (ordered rules, first match wins; unknown
models get a permissive default) and gates vision via `supportsVision()` —
extend those tables for new model families; don't add ad-hoc model-name checks
elsewhere. Deep reference — capability rules, reasoning parameters and scopes,
token-budget two-pass trim, provider headers:
[`docs/llm-client.md`](docs/llm-client.md).

Traps:

- **Some models refuse function tools with reasoning on chat completions**
  (OpenAI's gpt-5.6 family — and there the default reasoning counts, so a
  request with no effort setting fails too; every entity turn carries tools).
  `makeRequest` resends once with `reasoning_effort: "none"` on that exact 400
  and remembers the endpoint and model (`reasoningOffWithTools`, client.ts).
  Message-driven, not by model name: the next model that does this needs no
  rule. Tool requests only; `tests/llm_tools_reasoning_test.ts` pins the rest.
- **Provider misroute recovery** in `EntityTurn.process()` (loop.ts, after the
  retry loop) catches responses routed entirely through the reasoning field with
  `content` empty (seen with GLM on OpenRouter; Z.ai direct does not exhibit
  it). Without recovery the reply hides inside the thinking section and the edit
  fallback reads the rendered thinking section's text. The recovery splits at
  the last boundary marker
  (`</thinking>`/`</thought>`/`</reasoning>`/`</antml:thinking>`) or promotes
  the reasoning to content on `finish_reason=stop`; a `thinking_corrected` SSE
  event tells the live UI to reset thinking and render the recovered reply.
- **Reasoning response parsing** checks four SSE delta fields in priority order
  (`reasoning_content` Z.ai, `reasoning` OpenRouter/DeepSeek, `thinking` Claude
  via OpenRouter, `reasoning_details` OpenRouter structured) — a new provider
  returning reasoning in a different field means extending the chain in
  `processChunk()`.
- **OpenRouter requires `HTTP-Referer` + `X-Title` headers**, or requests fail
  with "Missing Authentication header".
- **Intra-turn persistent reasoning is required on tool-call turns for
  DeepSeek** — without threading `reasoning_content` back between agent-loop
  iterations, the next call 400s. `"auto"` resolves via preset support; voice
  and worker clients force it off.
- **Worker clients send no sampling and no thinking settings.**
  `createClientFromProfile(…, { useWorker: true })` gives a worker only
  `maxTokens`, capped at `WORKER_MAX_TOKENS` (8,192) — the worker is a different
  model behind the same connection, and the family filter alone did not protect
  one whose name it does not know (it sends everything). A worker job that needs
  more than the cap, or a setting of its own, is a new decision; don't pass
  sampling through per call.
- **A worker that fails hands its job to the main model** (`WorkerClient`,
  returned by `createClientFromProfile` for a worker with a main model behind
  it): an error before the first chunk — wrong name, refused request, server
  down after the client's retries — is retried once with
  `createClientFromProfile(profile)`, and logged. Not on 401/403 (same key), not
  after text has begun, not for an EMPTY answer (that is the model's reply, not
  a failure), and not when the worker IS the main model. `chatStream` requests
  before it yields, which is what makes the handover clean — keep that order.

## HTMX inline scripts

An inline classic script in an htmx-swapped fragment runs again on every render
of that fragment; a fragment assigned with `innerHTML = html` never runs its
scripts. Functions called from `onclick` handlers in HTMX-swapped fragments must
live in `web/js/psycheros.js` (loaded once, persists across swaps). That file is
loaded as `type="module"`, so top-level function declarations are module-scoped
— any function referenced from inline `onclick` must be explicitly exported via
`globalThis.functionName = functionName`.

Server data that fragment JS needs (e.g., provider presets) should be embedded
using `<script type="application/json" id="...">` tags or
`<input type="hidden">` fields in the HTML fragment, not inline `<script>`
assignments.

- **A top-level `const`, `let` or `class` in an inline fragment script is a
  page-global binding.** The second visit to that page throws "already
  declared", and nothing else in that script runs on that visit (the Discord
  tab's whitelist stopped loading — its own Reset button re-rendered the page
  into that state). State an inline script still keeps is `var`, re-read on
  every render, or a `window` property when it must survive the re-render (the
  Discord hub's picker abort). `tests/inline_scripts_test.ts` fails on one.
- **`htmx:afterSwap` fires once per element a response touched** — the main
  target and every out-of-band one, each carrying the main target in
  `detail.target`. A listener keyed on `detail.target.id` runs once per
  out-of-band element as well (seven times per tab click). The listener in
  `psycheros.js` that rebuilds a swapped view acts on the main swap alone
  (`e.target === e.detail.target`); the others are not guarded, so whatever they
  start must be safe to repeat. A script a fragment loads on demand is
  single-flight for the same reason (`graphViewLoading`).
- **Out-of-band swaps happen before the main one, and an out-of-band element
  with no target in the page is a `console.error`.** A page's first render
  carries none (the page is not in the DOM yet), and a tab fragment names only
  the tabs its page draws (`tests/oob_tab_state_test.ts`).

## Adding a built-in tool

A tool isn't fully wired until **all seven** of these are in place. The Pulse
path is the silent failure — a tool that works in chat but errors when an
autonomous Pulse calls it almost always means step 7 is missing.

1. Create `src/tools/my-tool.ts` implementing the `Tool` interface.
2. Register it in `AVAILABLE_TOOLS` in `src/tools/registry.ts`.
3. Add the tool name to the appropriate category in `TOOL_CATEGORIES` in
   `src/tools/tools-settings.ts`.
4. For off-by-default tools: add to `DEFAULT_DISABLED_TOOLS` in the same file.
5. For auto-enablement when its settings are configured: add to the
   `autoEnabled` array in `src/server/server.ts`.
6. If the tool changes UI state: use a state-change function and return
   `affectedRegions` (see below).
7. **If the tool needs persistent settings** (API keys, config): add a settings
   type in `src/llm/`, a getter on `PsycherosServer`, and wire it into **both**
   `EntityConfig` (`src/entity/loop.ts`) and `PulseEngineConfig`
   (`src/pulse/engine.ts`). The Pulse engine must pass the settings through or
   the tool will fail when called autonomously.

## Adding a custom tool (no core changes)

Custom tools don't need any of the registry wiring above.

1. Create `.psycheros/custom-tools/my-tool.js` exporting a default `Tool`
   object.
2. Or use the **Import Tool** button on Settings > Tools > Custom.
3. Toggle it on.

The custom-tool loader is in `src/tools/custom-loader.ts`.

## Trusted local plugins

`src/plugins/` is the trusted-plugin harness — a multi-capability extension
surface (tools, prompt hooks, HTTP routes, browser assets, entity-core MCP
decorators) for code that's more than a single tool. Plugin authors write a
manifest + entrypoints; the manager loads them at daemon startup. The canonical
authoring guide is [`docs/plugins.md`](docs/plugins.md); the operator-facing
vetting guide lives in the User Guide at
`site/src/content/docs/psycheros/user-guide.md`.

**Module layout:**

- `plugin-manager.ts` — `PluginManager` singleton: discover → resolve → load
  lifecycle, prompt-hook execution with per-hook + aggregate budget caps, route
  dispatch, asset serving, status reporting. Holds the event log registry.
- `installer.ts` — `PluginInstaller`: zip + git inspection, draft staging,
  atomic install-with-backup, removal. The auto-updater chains `inspectGit` →
  `installDraft` rather than duplicating the replace path.
- `event-log.ts` — `PluginEventLog` (per-plugin in-memory ring buffer +
  plain-text file at `.psycheros/plugin-logs/<id>.log` with 5 MB rotation) +
  `PluginEventLogRegistry` (per-plugin lookup, global enable/disable). One-line
  text format optimized for support-chat paste.
- `dependency-resolver.ts` — pure function: topological sort with `@std/semver`
  range checks, cycle detection, alphabetical tie-breaking.
- `updater.ts` — GitHub tag-API checker + apply-via-installer.
- `mod.ts` — barrel.

**Three load-bearing invariants:**

1. **Aggregate prompt-hook budget.** `buildPromptContent()` accepts
   `{ maxTotalChars }` from the host. The entity loop computes it as
   `(contextLength - maxTokens) * 0.15` clamped to `[4_000, 60_000]`. Hooks run
   in priority order (lower number = preserved under pressure); over- budget
   hooks are truncated (with marker) or skipped, both setting `degraded`.
   Without this, N plugins × 12k chars each could blow the context window — the
   system message is never trimmed.
2. **Env-var denylist.** `isDeniedPluginEnvVar()` in
   `packages/plugin-api/src/mod.ts` blocks ~26 process-global names (proxy, TLS,
   native injection, identity, runtime) plus `PSYCHEROS_*` and `ENTITY_CORE_*`
   prefix blocks. `applyPluginEnv` enforces it; the manager surfaces refused
   vars in `PluginStatus.warnings`. Note: this only covers the env-file path. A
   plugin calling `Deno.env.set(...)` from its own code bypasses the denylist —
   closing that needs Workers isolation (v1.1+).
3. **Load order = dependency order.** `load()` is split into discover → resolve
   → load phases specifically so resolution can topologically sort before any
   `start()` runs. A plugin whose dep failed resolution never imports — its
   `start()` cannot run before the dep it needs.

Plugin-owned credentials live under
`dataRoot/.psycheros/plugin-secrets/<id>.env`, outside portable exports. Use
`PSYCHEROS_PLUGIN_<ID>_*` names because trusted plugins share the process
environment.

**Surfacing:** Plugins Settings page at `/fragments/settings/plugins` (safety
banner, health card with last-turn budget meter via `getLastBudgetReport()`,
install form + install-review modal, per-plugin Recent Activity + log download +
update checks); Context Inspector Metrics tab (`pluginBudgetUsed` /
`pluginBudgetMax` on `LLMContextSnapshot.metrics`) and Plugins tab (per-hook
detail from `LLMContextSnapshot.pluginHooks`, persisted in the
`plugin_hooks_json` column); API endpoints under `/api/plugin-manager/*`
(health, events, log download, check-update, apply-update, inspect/install /
remove).

**Discord media hooks (API v2):** `PLUGIN_API_VERSION` is 2, but validation
accepts 1 or 2 — v1 manifests (google-suite) load unchanged, and
`capabilities.discordMedia` on a v1 manifest fails validation. All three hosts
(psycheros manager, installer, entity-core manager) share
`validatePluginManifest`, so the acceptance list is the single switch. Inbound:
`planTurnAttachments` records native-declined attachments as `pluginCandidates`;
the router flush offers them to `deps.enrichAttachmentMarkers` (bound to
`PluginManager.enrichAttachmentMarkers`) which replaces fallback markers with
plugin text. Plugins never intercept the native vision path, and plugin markers
never take `[image N]` numbers — the marker-N == `turnImages[N-1]` invariant
only ever covered vision attachments. Enriched marker text persists in the
transcript and is char-capped (4k per attachment, 16k per flush) and collapsed
to one line — markers are single-line by construction. Outbound:
`services.discord.sendAttachments` (`discord-send.ts`) posts multipart with the
host's bot token, read lazily via the manager's 5th ctor arg — plugins capture
services once in `start()`, before Discord settings load, so the token must not
be gated at injection time. The token never reaches plugin code;
`act_in_discord`'s raw-token pattern is host-only.

## Reactive UI: state-changes

UI updates flow through state-change functions in `src/server/state-changes.ts`.
A state-change function returns `{ success, data, affectedRegions }`, and
`affectedRegions` tells the frontend which DOM regions to re-render.

- **Synchronous** (during a chat turn): return the state-change result from the
  tool — it flows through the chat stream.
- **Background** (Pulse, gateway, scheduler handler): call
  `getBroadcaster().broadcastUpdates()` on the persistent SSE channel
  (`GET /api/events`).

Two SSE channels exist. `POST /api/chat` is the per-request stream (message_id,
context, thinking, thinking_corrected, content, tool_call, metrics, done) and
its retry sibling `POST /api/chat/retry`. `GET /api/events` is the persistent
channel for background updates and Pulse streaming.

Background toasts render above the chat bar (mobile-first, bottom-sheet
pattern), never top-right.

## Avatar surface

The chat-UI avatar display (`src/avatar/`, `web/js/avatar.js`,
`web/css/avatar.css`, settings under `.psycheros/avatar-settings.json`). Full
design history:
[`docs/design/avatar-surface.md`](docs/design/avatar-surface.md). Traps:

- **The import map in templates.ts `<head>` must precede every
  `<script type="module">`** — it resolves the bare `"three"` specifier for the
  vendored 3D libs (`web/vendor/`, pinned — see its README; excluded from
  lint/fmt). A module script loaded before the map fails with an unresolved
  specifier, silently.
- **Sources are a registry** (`mount/settingsChanged/setState/unmount`, selected
  by the `source` settings field; out-of-tree sources register via
  `window.PsycherosAvatar.registerSource`). The VRM source dynamic-imports
  `avatar-vrm.js` — never import it statically or non-VRM sessions download 1.5
  MB of three.js.
- **State hooks are one-liners at specific choke points**: thinking at
  `isStreaming` set/clear in psycheros.js (both send and retry paths), speaking
  at `playbackPlaying` transitions in voice.js. Keep them optional-chained
  (`window.PsycherosAvatar?.setState`).
- **Speaking mouth = real visemes** (2026-11-12): wawa-lipsync (vendored at
  `web/vendor/wawa-lipsync/`, MIT) classifies a parallel analyser tap on
  voice.js's playback gain into the 15-viseme Oculus set; vowels map to VRM's
  standard mouth shapes. Three measured traps live in the vendored file and
  avatar-vrm.js: (1) AnalyserNode byte data is **dB-compressed** — inaudible
  codec noise above the speech band reads as ~half-scale energy and dragged the
  spectral centroid past every vowel gate (89% false silence on real TTS; the
  centroid is capped at 8kHz now, and intensity maps the compressed volume's
  useful band, not raw); (2) the classifier's history must record **silence
  frames** — upstream skipped them, freezing the rolling average at pre-pause
  values so the mouth kept moving through pauses and misclassified on resume;
  (3) mouth expressions ease **3× faster** than mood faces (moods glide, speech
  articulates — a shared rate gave the slow-glide mouth). Volume opens the jaw
  (`aa`) UNDER the classified shape; the sine jaw is only the no-viseme
  fallback. Tuning telemetry: `mouth` category in the voice debug log (gated by
  voiceChatDebug, POSTs to /api/voice/log — readable from the daemon journal;
  the Audio settings panel repopulates on render, it missed events logged while
  it wasn't mounted for years).
- **The pane is a conversation-view companion** (gated on `#messages` existing,
  like the voice overlay) and a full-bleed underlay (`pointer-events: none`, no
  chrome) behind the ONE glass conversation panel — geometry only changes the
  panel's shape. Don't fork per-geometry panel styling. **The gate re-reads on
  every rebuild of `#chat`'s children** (`watchConversationView`, childList
  alone): a direct `/c/:id` load and a brand-new conversation write the view
  with `innerHTML` — no `htmx:afterSwap` — and the settings fetch usually lands
  first, so the pane used to stay hidden after a reload with the mode on.
- **One mode, one geometry source** (2026-11-10 merge): `mode` is `off | on`
  (pre-merge `"vn"`/`"side"` fold to `"on"` in normalize, carrying into `vnLock`
  — "vn" was stacked-at-every-size). avatar.js computes
  `body[data-avatar-geometry="stacked"|"column"]` from `vnLock` + the single
  900px matchMedia — avatar.css AND avatar-vrm.js's framing read that attribute;
  nothing else watches the breakpoint. Voice calls may force it:
  `voiceFocus: "avatar"` (default) collapses to stacked while `voice-active`
  (voice.js pokes `PsycherosAvatar.relayout()` on call start/end) — the entity
  centers, the docked bar owns the bottom, mobile unchanged; `"chat"` keeps the
  column beside the entity, and the hide-chat-during-calls CSS rule keys on the
  GEOMETRY attribute, not voice-active. Stacked = conversation docked below (the
  typography knobs apply); column = side-by-side on widescreen.
- **`.psycheros/avatar/` files (stand-in image, sprites, models) are user assets
  — never committed.**
- **Layout knobs** (vnTextScale, vnMessageSpacing — stacked view;
  sideColumnWidth — column view; vrmZoom/vrmBrightness — per-look manifests)
  flow settings → body CSS vars (`--avatar-text-scale`, `--avatar-msg-spacing`,
  `--avatar-col-frac`) consumed by avatar.css — and `sideColumnWidth` is ALSO
  read by avatar-vrm.js's framing math AND the sprite's area-centering margin.
  The column formula lives in THREE places — .chat's width, the sprite img's
  inline margin, avatar-vrm's framing — change all three together.
- **Emote lifecycle — beats are bounded, watched performances (2026-11-13)**:
  emote profiles are PER-LOOK (`emoteTrigger` speech | messages | never,
  `emoteWindowLoops`, `emoteWindowSeconds` — global defaults in settings,
  overridden in a look's manifest; `getEmoteProfile(conversationId?)` resolves
  worn-look ?? global). `emotesEnabled` is retired — migration folds true →
  "messages", false → "never"; new installs default to "speech". The trigger
  gates the CLASSIFIER only — deliberate beats (`noteDeliberateMood`, the avatar
  tool's emote action) are NEVER gated (owner's ruling: a display setting
  doesn't override the entity's deliberate agency; MoodSample carries
  `deliberate`, the avatar_mood payload and renderers honor it). The SA stanza's
  expression attribute states the mode truthfully: `automatic` (speech|messages)
  vs `manual only` (never). Beats are gestures, not states: a beat fires, lives
  its window (VRM beat with a matched BVH clip → N clip-loops; sprites +
  clipless → N watched seconds), then resolves to rest — and the window clocks
  tick ONLY while the page is watched (Page Visibility; an unobserved beat holds
  until attended). Deliberate beats are exempt — always fire, hold until changed
  (staging). VRM looks carry a LINGERING expression: when a beat's window ends,
  its face holds at `emoteResidual` (global fraction, default 0.4, Avatar tab)
  until the next beat, a deliberate emote, or a reset — face only, never the
  body.
- **Mood emotes** (`src/avatar/mood.ts`): the entity's expressed turn is scored
  at TWO hook points — the generation-persist case in EntityTurn (loop.ts) and
  Flux's `recordEgoMessage` (flux/mod.ts); new turn surfaces must reach one of
  them. Trigger branches: `messages` → PEAK SENTENCE of each half (whole-text
  reads dilute in long narrative replies), more expressive half wins; `speech` →
  `buildBeatTimeline` classifies EVERY sentence (>8-char filter, 30-cap,
  char-fraction weights, quiet floor skips) and broadcasts a timeline — the
  client parks it and walks beats against voice playback progress (voice.js
  reports `speechProgress` from the lipsync pump); speech beats on a text-only
  reply never display (by design — the face performs with the voice). Display
  gain + quiet floor constants live in mood.ts — tune there only.
  Per-conversation, in-memory, last-wins (no decay, no Lately, no
  cross-conversation bleed) — a daemon restart clears moods. Beats broadcast
  GLOBALLY (conversation-targeted SSE misses HTMX-navigated clients). The
  classifier returns null when the vad-bert model isn't downloaded → emotes
  silently no-op; the model is provisioned in Settings > Flux (works with Flux
  off). **The classifier's lazy load is in-flight-memoized — concurrent first
  classifications (the speech timeline fires N in parallel) must await ONE load;
  racing loads each park an ONNX session that never comes back (that leak once
  OOM-killed the daemon at 13 GiB). A REJECTED load clears the slot so the next
  call retries — a parked rejection silently killed emotes until a restart.**
  **Trigger resolution is per-conversation** — `noteEntityMood` must thread the
  conversation id into `getEmoteProfile`; resolving without it reads the DEFAULT
  look's profile and a conversation wearing a different trigger takes the wrong
  branch (a messages look under a speech global built timelines nothing
  displayed on text). Sprite/animation resolution: exact catalogue term → its
  umbrella (big six, geometry-derived via `umbrellaFor` with wheel overrides) →
  neutral; the umbrella formula lives in mood.ts only. Variant takes: trailing
  filename numbers pool per term (anger2 = take 2 of anger), for sprites AND
  animations. The speaking/thinking sprite slots are GONE — sprites are base +
  mood sprites; the VRM mouth is visemes. The idle pool draws only from standing
  neutral clips; the camera EASES to follow the live pose (dynamic reframing —
  measure after `vrm.update`).
- **The VRM animation pool is LAZY (2026-11-17)** — the manifest
  (`/api/avatar/animations`, URLs `?v=`-mtime-stamped because the client caches
  parsed clips by URL) is the catalog. `loadAnimations` parses only idle-pool
  clips (≤8) up front, prewarms one per umbrella in the background, and
  beats/poses lazy-load misses (`ensureDriver`). Resolution: loaded exact →
  manifest exact (the exact clip outranks a warm family stand-in — disgust plays
  disgust, not anger) → loaded family → manifest family → idle. Parsed clips
  live in a module-level LRU (24 entries; bound drivers trimmed past cap+8)
  surviving look switches and remounts — a model swap REBINDS cached clips
  (`rebindFromCache`), never refetches. The pre-lazy code parsed the WHOLE
  library synchronously at page load AND per look switch: on phones the
  main-thread freeze + heap killed the tab mid-voice-call (the 2026-11-17 crash
  handoff — journal fingerprint: client silence → proxy reap 100–170s later).
- **Motion pools MERGE (2026-11-17)** — a look performs the SHARED library with
  its own clips layered on top: same filename = override (the look's copy wins),
  new filename = addition (`listMotionPool` in looks.ts — the ONE merge; the
  manifest route, the look view, and the avatar tool's pose vocabulary all
  consume it). The hub (Stage → Avatar) manages the shared library; a vrm look's
  view manages its own override layer (uploads create the dir on demand;
  `DELETE /api/avatar/look/:key/anim-pool` removes the whole layer — "remove
  all", no start route). Uploads: `POST /api/avatar/animations` with
  `pool=shared` or the look's layer (`pool=own`/default + `look`); filenames
  sanitized but PRESERVED (they're the vocabulary); the mtime `?v=` stamp busts
  client clip caches. Manifest entries carry `own`/`overrides` flags. An
  override layer coming into existence is a LOOK-scan mutation —
  `invalidateLookCache()` then `scanLooks` (a bare re-`scanLooks` returns the
  warm cache — no-op). A settings-change SSE refetches the manifest (`reload()`
  → `loadAnimations`, cheap post-lazy) so uploads appear live.
- **VRMA is the second motion format (2026-11-17)** — vendored
  `three-vrm-animation` 3.5.5 (version-locked to three-vrm; see
  web/vendor/README.md). Client pipeline: fetch → `GLTFLoader.parse`
  (callback-based — wrap it) with `VRMAnimationLoaderPlugin` →
  `gltf.userData.vrmAnimations[0]` (PLURAL — array) → cache →
  `createVRMAnimationClip(vrmAnimation, vrm)` per model → AnimationMixer on
  `vrm.scene`, sampled via `mixer.setTime(t)` (the same driver contract as BVH:
  duration/nodes()/update). Traps: a `VRMLookAtQuaternionProxy` named exactly
  that must live INSIDE `vrm.scene` (the mixer's root) or every clip creation
  warns and auto-creates its own; the pixiv tracks target the NORMALIZED rig by
  name (`Normalized_*`), so `vrm.update` propagates them — the BVH "mixer can't
  bind the normalized rig" lore is about raw hand-built tracks, not this
  factory. VRMA carries FACE curves: while a `faceOwned` clip is current,
  updateExpressions/updateBlink yield (the speech mouth stays ours), and LEAVING
  such a clip zeroes the expression manager once (the mixer never resets its
  last values). VRMA drivers hold a mixer — `dispose()` on every driver-drop
  site.
- **Sprite crossfades (`swapSpriteSrc`) — four load-bearing rules** (each one
  shipped as a visible bug first): (1) the fade layer holds the OUTGOING sprite
  over the incoming one — an interrupting swap must cancel the prior hide timer
  and keep the in-flight opacity (resetting to full bounced the nearly-gone
  sprite bright; the stale timer cut the new fade dead); (2) any computed-style
  read happens BEFORE the reveal mutations — a `getComputedStyle` between
  `display:""` and `opacity:"1"` flushes a rendered 0 and the reveal
  phantom-transitions instead of appearing; (3) the fade positions in LAYOUT
  coords (`img.offsetLeft`, the overlays' discipline) — a
  `getBoundingClientRect` measurement is post-zoom and the fade's own transform
  re-applies the zoom (the ghost painted 157px left at zoom 1.95); (4) JS edits
  to these browser files get a `node --check` before shipping — a parse error
  kills the whole module and the pane silently falls back to classic chat.
- **The base picture is the look's neutral sprite, else its stand-in**
  (`applySprite`). It runs after every settings apply and on every beat, and an
  image look has no sprite set — the chain used to end at an empty URL, which
  crossfaded the stand-in out about 300 ms after the avatar was switched on (the
  single-picture look never worked with the pane on, 2026-10-29 → 2026-12-19).
- **The avatar omnitool** (`src/tools/avatar.ts`): the entity's embodiment
  agency — emote (deliberate beat; suppresses that turn's inference for the
  WHOLE turn — a timestamp-pair guard in mood.ts, because tool-loop turns
  persist generations before AND after the tool), pose (family resolution in
  `src/avatar/moves.ts` — alias map → token-contains → fuzzy; NEVER named files,
  and NO list action: the wardrobe rides in the tool description via
  `buildWardrobeIndex` + the loop.ts clone pattern), change (wardrobe switch).
  change resolves the WARDROBE FIRST — a look that answers to the name always
  beats reset words (the seeded first look on every install is keyed "default";
  the reset word shadowing it made that look unwearable by name — reset is
  taught as `look:"reset"`). RESET words (neutral/idle/stop/rest/…) work for
  BOTH emote (quiet beat — face at rest) and pose (null file — renderer returns
  to the idle cycle; the entity's way out of a held pose). NO nsfw gating —
  owner's ruling; content an operator doesn't want is content they don't
  install.
- **Special emotes (2026-11-17)**: looks carry freely named deliberate actions —
  sprite looks as `sprite-special-<slug>.<ext>` images in the look dir, 3D looks
  as `specials/<term>(-N).<bvh|vrma>` motion clips (takes pooled like mood
  sprites, `wink2` = take 2). Both scan into `Look.specialEmotes` (mtime `?v=`
  URLs for motion) and compose into settings — the server-side resolution, SA
  `specials="…"` listing, and replay are source-agnostic. The artwork IS the
  vocabulary (owner's ruling — not freeform entity naming); per-look by
  construction, one look's "sit" never touches another's. Upload
  (`type:"special"` + free-text `term`; extension dispatches image vs motion)
  REFUSES reset words (`RESET_WORDS`, shared from the tool) and
  emotion-catalogue terms — the entity's exits and moods can never be shadowed.
  Deliberate-only (the classifier speaks emotions, never specials); the emote
  action resolves specials (loose-normalized exact) BEFORE the emotion
  vocabulary. Client: `forwardSpecial()` delivers `{term,url,hold}` to the
  active source on every setMood AND post-mount (replay); the VRM renderer
  lazy-loads the clip (`ensureDriver` — same cache/LRU) and performs it as a
  deliberate beat that SUPERSEDES a sustained pose (an explicit performance
  releases the pin). TRAP: `/avatar-assets/looks/<key>/specials/` must be
  whitelisted in handleServeImageFile's look branch — the subpath guard 403s
  unknown prefixes (the bug that silently killed the first motion special).
- **`hold` on emote (2026-11-17)**: mirrors pose's `sustain` — `hold:true`
  sustains the emote until changed; WITHOUT it, deliberate beats now WINDOW like
  inferred ones (previously deliberate always held — behavior change 2026-11-17,
  owner's ruling: "one rule, both mediums"). Sprites: the beat window clears the
  special/mood; VRM: expression windowing + the beat driver's expiry (Infinity
  only when held). Held specials replay via `/api/avatar/mood`'s `special`
  payload on conversation open.
- **Avatar State (2026-11-12)**: `enabled` (Settings master switch) gates the
  tool, the SA `<avatar>` stanza, and the pane — display is `mode` (the
  action-drawer row; enabling flips display on; disabling erases nothing; a
  pre-switch settings file loads enabled). The stanza (buildAvatarStanza,
  avatar/stanza.ts) shows the conversation's worn look (name + manifest
  `description`), `expression="automatic"` when emotes are on, and
  `<pose sustained>` ONLY while a sustained pose is pinned; display off
  collapses it to one element. It threads through
  SituationalAwarenessDeps.avatarStanza — BOTH SA call sites build it (loop.ts
  via EntityConfig.buildAvatarStanza; flux reads the store singleton directly)
  and the EntityTurn sites in routes.ts (chat, retry, voice) + server.ts
  (workspace, discord) each wire the callback — a new turn surface must too.
  Sustained poses: `avatar
  {action:"pose", sustain:true}` — poses.ts is the
  per-conversation in-memory record (frozen-time; restart ends dances); STRICT
  PIN (mood beats never displace the body; only pose/reset releases); the
  renderer (avatar-vrm performPose/posePinned) enforces the pin client-side and
  the composed settings carry `pose` as the late-join seed. Tool vocabulary is
  POSE everywhere (action, SA element, SSE `avatar_pose`).
- **Per-conversation dressing (2026-11-12)**: `defaultLook` in globals is a ROLE
  any look holds (worn everywhere unstaged); the entity's avatar tool `change`
  dresses the CONVERSATION it's spoken in — mappings persist in the
  `conversation_looks` table (explicitly deleted in
  `DBClient.deleteConversation`/batch; purged when a look dies; compose falls
  back to the default on a stale mapping) and mirror into an in-memory Map
  warmed at `initAvatarSettingsStore` (composition is SYNC).
  `getAvatarSettings(conversationId?)` / `getWornLookKey(conversationId?)`
  compose per conversation; the animations + mood-sprites routes take
  `?conversationId=`. The `avatar_settings_changed` SSE payload is
  `{conversationId}` ONLY — clients refetch their own conversation's settings
  (`avatar.js fetchSettings()`), never apply payload visuals. NO user-facing
  per-conversation picker (owner's ruling). The tool's `change` resolves the
  wardrobe before reset words (a look named "default" is wearable by name);
  `everywhere: true` re-tags the default. User surface: each look opens its own
  edit sub-view (LLM-profile pattern, `/fragments/settings/avatar/looks/:key`) —
  identity, emote override, and its assets (uploads target the open look; the
  upload-target picker is gone). Creating a look does NOT steal the default;
  `vrmZoom`/`vrmBrightness`/`spriteZoom` (the sprite scale, top-origin so zoom
  crops toward the face) ride the look's PATCH route — which broadcasts
  `avatar_settings_changed` like the store does.
- **Custom sources are plugin-declared (2026-11-14)**: looks accept ARBITRARY
  source ids (any lowercase slug survives the scan; only built-ins get built-in
  asset sections). A plugin declares `avatarSources: [ids]` in its manifest and
  exports `lookFragment(look, ctx)` — the declaring plugin's id joins the
  create-look options and its fragment renders the look view's ASSETS section.
  Its browser script registers the renderer via
  `window.PsycherosAvatar.registerSource` (deferred — plugin head scripts run
  before avatar.js). One look = one source = one renderer; a source with no
  registered renderer warns once client-side and renders nothing. Wearing a
  custom-source look is what activates the pipeline's behavior (e.g. ambient
  performed speech) — nothing pipeline-specific lives in core. The voice seams:
  `takesOverVoicePlayback: true` on a source impl makes voice.js skip raw TTS
  audio (the source's takes carry it), and the voice pipeline accumulates each
  turn's PCM → `emitReplyAudio` at turn end (`voice/events.ts`, `onReplyAudio`
  export) — the generic tap performed pipelines subscribe to.
- **A pipeline is written against the guide, not against host source
  (2026-11-27)** — [`docs/avatar-pipelines.md`](docs/avatar-pipelines.md) is the
  author's template, and
  `packages/plugin-api/tests/avatar_pipeline_template_test.ts` installs the
  page's own code blocks and drives them: change what a plugin can reach and
  that test fails until the page is corrected too. The two seams a renderer
  needs and cannot import: the composed settings carry `lookKey` (the worn
  look's folder name — two looks can share a source) and the plugin services
  carry `dataRoot` (a pipeline's per-look files live in
  `<dataRoot>/.psycheros/avatar/looks/<key>/`, under a name of the plugin's own
  — the host serves only the reserved built-in names from a look's folder, and a
  plugin's files are not scan assets, so writing one invalidates nothing). In
  the look pages a custom source is never the bare id: `sourceLabel`
  (templates.ts) names it for its plugin, and the create form keeps plugin
  sources in their own optgroup, the enabled ones only. The entity's `pose`
  action reaches a pipeline's look as it does a 3D model's — the tool refuses
  only `image` and `sprites` — and the pose payload (`avatar_pose`,
  `SustainedPose`, the composed `pose`) carries the motion clip's `url`, since a
  pipeline's renderer has no manifest to resolve a file name through. A named
  action is the one file a pipeline writes under a host-scanned name
  (`sprite-special-<term>.<ext>` / `specials/<term>.<bvh|vrma>` — found for any
  source): the plugin places it itself and calls
  `POST /api/avatar/look/:key/rescan`, because the look page's own upload box
  shows only for sprite and 3D looks.
- **Looks — the directory IS the look** (`looks.ts` + `settings-store.ts`):
  `.psycheros/avatar/looks/<slug>/` holds everything a look is (`look.json`
  manifest + assets DISCOVERED by filename convention); the shared `animations/`
  pool serves looks without their own dir. Settings persist ONLY globals +
  `activeLook` — every visual field on the client-facing `AvatarSettings` is
  COMPOSED at read time from the active look's discovery
  (`getAvatarSettings()`); there is no mirror and settings hold no URLs, so
  cross-stamping is structurally impossible. **Every file/manifest mutation MUST
  `invalidateLookCache()` (or go through `writeLookManifest`/`deleteLook`, which
  invalidate) and re-`scanLooks`** — a mutation that forgets leaves a stale
  avatar. The look cache is the SYNC surface (composed reads, tool description,
  fragment) and is warmed at boot. Uploads land files in `looks/<key>/` and
  re-point the manifest's `source`; the model upload keeps the ORIGINAL filename
  and removes other `.vrm` (one model per look). `vrmZoom`/`vrmBrightness` are
  per-model — settings POSTs route them to the active look's manifest (light
  intensity is the ONLY brightness lever that works: MToon ignores renderer tone
  mapping and post-load albedo mutation). Wardrobe routes:
  `POST /api/avatar/look` (create `{name, source}` / switch `{name}`),
  `PATCH`/`DELETE /api/avatar/look/:key`. Legacy flat + `sets/` layouts migrate
  to looks/ on load (`migrateLegacyLooks` — symlinked per-set animations are
  dropped, absent own dir = shared pool). The ONE non-scan asset: `anchor.<ext>`
  (`findLookAnchor`, routes `POST/DELETE
  /api/avatar/look/:key/anchor`) is
  generate_image's snapshot reference — rendering never reads it, so its uploads
  need NO cache invalidation; don't "fix" that.

## External MCP servers

`src/mcp-servers/` — the entity as a CLIENT of external MCP servers (villages,
mail systems, anything speaking MCP). Settings > Plugins > MCP Servers; config
at `.psycheros/mcp-servers.json`. Design + owner rulings:
[`docs/design/mcp-servers.md`](docs/design/mcp-servers.md).

- **Canonical line**: external servers add CAPABILITIES only — identity and
  memory stay entity-core's. Never wire one as a second brain.
- **Per-tool opt-in** lives in the server config (`tools` map), not Tools
  settings overrides; the bridge (`tools.ts`) registers opted-in tools into the
  LIVE registry as `mcp_<server-id>_<tool>` plus the global
  `mcp_resources`/`mcp_prompts` gateway tools (present while any server is
  connected). Connect/toggle changes apply next turn — no restart.
- `syncMcpTools` re-syncs by unregistering any `mcp_`-prefixed tool no longer
  warranted; new dynamic tools must keep that prefix or they leak.
- Stdio spawns get a MINIMAL env (PATH/HOME/TMPDIR + user-configured vars) —
  never the daemon's whole environment.
- **What the page cannot hold comes from the stored config on every route that
  uses a server as the page sent it** (`restoreFromStored` — save AND Connect &
  Browse): the real value behind a masked secret, in a header or an environment
  variable (`MCP_SENSITIVE_NAME_RE` decides what is masked in API responses). A
  route that skips it sends the mask to the server (the SDK's `Headers` rejects
  it: `Failed to construct 'Headers': … ByteString`) or saves the mask away. A
  stdio transport that arrives with NO env at all keeps the stored one (an older
  page, an API client); an env box the page sends is what counts, emptied or
  not.
- **Sessions are disposable; the cached lists are what the entity is offered.**
  `McpServerManager.request()` is the ONE path for tools, resources and prompts:
  a 404/410 (the server forgot the session) opens a fresh session with the saved
  config and sends the request once more; a 401 ends the session and is never
  retried; anything that may have run is never replayed; `client.onclose` marks
  the state and keeps the lists. Connects are single-flight, `applySettings`
  reconnects only absent / errored / changed-transport servers, Refresh is a
  forced reconnect (`POST /api/mcp-servers/reconnect`). Don't reintroduce a
  `status === "connected"` gate in `buildMcpTools` — a dead session then made
  the entity's tools vanish mid-conversation — and don't swallow a failed
  `tools/list` for a server that declares tools (`discoverTools`): "connected, 0
  tools" reads as a server that offers nothing.

## Audio settings, audio clips and files

`src/audio/` — audio clips recorded in the chat bar and audio files sent to a
conversation. Each is listened to ONCE, at send time, by ONE service, and
whatever that service answers is stored word for word inside the
`[USER_AUDIO: …]` marker. Settings > Audio is three tabs (Profiles, Calls,
Clips) over the split voice settings in `src/llm/voice-settings.ts`. Decisions
and history: [`docs/design/audio-clips.md`](docs/design/audio-clips.md).
Endpoints: [`docs/api-reference.md`](docs/api-reference.md) ("Audio Clips and
Files", "Voice Chat").

Traps:

- **A live call still receives one `VoiceProfile`** — composed at read time by
  `composeCallProfile` from the Calls tab's voice, a call-capable listening
  profile and the call settings. The pipeline, the session manager, `streamTTS`,
  `transcribe` and the call view never see the split; a new consumer takes
  `callVoice(settings)` / `ttsOnly(voice)` / `callListening(settings)`, never
  the old `settings.profiles`.
- **Every service that turns sound into words is a listening profile**
  (`SttProfile`): the browser's recognition, Deepgram, OpenAI-compatible,
  ElevenLabs, Gemini, Inworld, Speechmatics, AssemblyAI, Gladia. What a provider
  can do is `LISTENING_PROVIDERS` — one table; don't restate it. `transcribe()`
  knows only the call-capable ones; the rest are dispatched on the profile
  (`listenWith`). The browser's recognition hears the live microphone only — it
  can never be handed a clip.
- **A Custom listening address is the full endpoint, called exactly as saved.**
  Nothing is appended to it (it used to get `/audio/transcriptions`, which ruled
  out every service with a path of its own; the request is still OpenAI-shaped).
  A profile saved before 2026-12-16 holds the base URL under `baseUrl`;
  `normalizeListening` converts it on every load, so an old file keeps working
  and the next save writes `endpoint`. A service that speaks another shape is an
  option of its own, never a Custom address — ElevenLabs is one
  (`/v1/speech-to-text`, `model_id`, `xi-api-key`).
- **Saving is an overlay or one profile — never the whole object.**
  `POST /api/voice/settings` carries the switches, `calls` and `clipVoiceId`;
  voices and listening go through `/api/voice/voice` and `/api/voice/listening`.
  A whole-object post (the browser used to GET, merge and POST it mid-call)
  races the keep-alive job's write and whatever else was saved meanwhile. A
  masked API key means "the saved one", restored by id with one recursive walk
  (`restoreProfileKeys`); a new profile cannot arrive with a mask.
- **The answer is never split into fields and never annotated by the host.** An
  unheard clip is a marker with no answer plus a note that CLOSES the message —
  a failure text may hold brackets, so `parseAudioMarker` reads the note's end
  from the end of the content. In the thread the answer is always in the open
  under the player, never behind a disclosure (owner: a glance must be enough).
- **One listening call per send.** `resolveChatAttachment` runs once in
  `handleChat`, before the Flux-host routing; the session path and the classic
  stream both read that result (`tests/audio_test.ts` "listens to it once").
- **Two sample rates.** A person's clips are 16 kHz WAV (`pcm16ToWav16k`); the
  entity's clips come out of `streamTTS` at `TARGET_SAMPLE_RATE` (24 kHz) and
  are wrapped by `pcm16ToWavAt` with that rate. `wavDurationMs` reads the
  header.
- **Files saved before the split are migrated at load**
  (`src/llm/voice-migration.ts`, pure): one bundled profile → a voice + a
  listening profile `<id>-listening`; identical hearing merges; the old files
  stay as `*.v1.bak`. Ids are deterministic so a re-run gives the same result;
  audio first, then voice — the voice file's `format` is what marks it done.
- **The message box is one copy.** `composerMarkup()` (templates.ts) renders on
  first load and rides the shell as `<template id="composer-template">`;
  page-script rebuilds read it through `composerHtml()`. Which of microphone /
  Send shows is decided by `audio.css` from state the page already has — no
  script toggles it, and the Stop button's logic is untouched. **Send is never a
  microphone by default — it becomes one only while it is held** (owner,
  2026-11-26: "It should NEVER default to being a microphone button"; a cut that
  swapped Send for a mic in an empty box was rejected). There is no mic button
  in the markup: `audio.js` turns `#send-btn` into the microphone on a press
  (`is-hold-mic` — at once over an empty box, only once the hold counts when
  there is text, since a tap then sends) and records once the press lasts 220
  ms, only while `body.mic-available` — `AudioSettings.enabled` (the Clips tab's
  _Enable audio clips_ switch, off until the person turns it on) AND something
  that can hear a clip, which `GET /api/audio/status` answers — and nothing is
  streaming or waiting. The release that ends a recording reaches Send as a
  click and is swallowed there (`swallowClick`). **A kept clip is attached,
  never sent**: `onClipReady` sets the pending attachment and leaves typed text
  alone; the person presses Send (owner: "what if you wanna add text to the text
  box too") — don't reintroduce send-on-release. Handlers named by markup must
  exist as globals: the record bar's buttons and the tabs' selects call bare
  names (`cancelRecording()`, `setClipListener(this.value)`,
  `toggleAudioClips()`).
- **The clip player is ours, not the browser's.** The native audio control
  cannot be recoloured, so `audio.js` dresses every
  `<audio class="audio-clip-player">` and `.attachment-audio-player` as it lands
  (a body-wide `MutationObserver`, so swapped and streamed bubbles are covered):
  the class moves to the new capsule, the `<audio>` loses `controls` and its
  class, and sits hidden inside as the source. New audio markup carries one of
  those two classes and nothing else; a selector for the audio element itself
  must not rely on its class (`#messages .entity-clip audio`, not
  `audio.audio-clip-player`). Without script the native control remains. Its
  clock is `round(duration) − round(current)` on purpose: the browser's
  `formatDuration` floors (right for the recording clock), the server's rounds
  (the label), and one clip must not read 0:02 under the player and 0:01 in it.
- **The home view has no `#messages`** (that id turns on the avatar pane and the
  stage). `sendMessage` gives a brand-new conversation its view
  (`showNewConversationView`) before its first bubble.
- **Audio lives under `.psycheros/audio/{clips,uploads,entity}`** — the folder a
  container keeps, outside the entity export. Only retention (the `audio.purge`
  schedule) and the Purge button delete a person's audio, never a conversation's
  deletion; `entity/` never ages out.
- **Over a custom background every piece of text needs a panel**: sections are
  `theme-section`s, and under `body.has-bg-image` the settings heading and the
  tab row get a bar.
- **`audio_clip` reaches its settings through `EntityConfig.voiceSettings` and
  `PulseEngineConfig.voiceSettings`** — a new turn surface passes them or the
  tool is invisible there. Its `visibleIn` refuses Discord turns and
  conversations held by a live call. It speaks with `clipVoice(settings)` — the
  Clips tab's pick, else the voice calls use — and is offered only when that
  voice is set up. Its on/off switch lives on the Clips tab as well as Settings
  > Tools (one stored switch, `toolOverrides.audio_clip`), and the tool is **off
  > until the person turns it on** — it sits in `DEFAULT_DISABLED_TOOLS` and is
  > never auto-enabled, a set-up voice included (owner, 2026-11-28);
  > `POST /api/tools-settings/toggle` changes one tool — don't re-post the whole
  > map to flip one.

## Image library (decoupled fulls)

`src/image-library/` — heavy/light split (design:
[`docs/design/image-library.md`](docs/design/image-library.md)): fulls live
under a configurable library root (`image-library/{generated,uploads}/`, default
`<dataRoot>/image-library`, overridable to NAS/external); 400px WebP thumbs
always live light-side at `.psycheros/image-thumbs/` and travel with entity
exports. Generated fulls carry `_full` suffixes; uploads keep their names.
Entity exports carry THUMBS ONLY.

- **`resolveEntityImageMediaPath`** (tools/discord-image-path.ts) is THE
  sanctioned resolver for entity-supplied image paths everywhere — library
  prefixes route through the library (with extensionless loose matching),
  everything else through the .psycheros containment gate. Don't join
  `.psycheros` manually for generated-images/chat-attachments paths.
- **Serving chain** (handleServeImageFile): full → thumbnail fallback — missing
  fulls degrade, never 404, when a thumb exists; thumb requests lazy-backfill
  from a resolvable full.
- **The gallery index is the UNION of thumbs + fulls** — legacy images mostly
  have no thumb (they were lazy); listing thumbs alone would hide them.
  Thumbless entries backfill on first browser request.
- **Boot migration** (flag-guarded in image-library-settings.json) is idempotent
  and retry-on-failure; the flag only sets on a clean pass.
- **A container keeps only its volumes, so the library never lives on the
  container's own layer** (`src/image-library/persistence.ts`): when
  `.psycheros` sits on a kept mount and the wanted library location does not,
  every library path resolves to `.psycheros/image-library/` instead; a
  configured path that would be discarded is refused at save and ignored at
  resolve. Read from `/proc/self/mountinfo` alone (no runtime flag) and decided
  once per process — `setMountTableForTests` is how tests pin it. The rule only
  picks the location: nothing in it deletes. A new user-written media folder
  lands under `.psycheros` or extends this rule; the entity export bundles named
  folders only, so a heavy folder inside `.psycheros` still stays out of it.
- **The fulls travel in the `media` part of the entity export**
  ([`docs/design/entity-export.md`](docs/design/entity-export.md)): archived
  under `media/image-library/` from wherever `libraryRoot` resolves, written by
  the streaming `src/utils/zip-store.ts` (data descriptors, ZIP64 records past
  the limit), restored as a merge into the target's library. The separate
  library export button is gone (one export path). `tests/zip_store_test.ts` and
  `tests/zip_read_test.ts` read archives back with Python's zipfile and
  Info-ZIP's zip both ways: a single tool's idea of a valid archive proves
  nothing.

## Entity data export and import

One archive, three parts — `entity`, `media`, `settings` — any combination,
named for what is inside. `src/server/entity-export.ts` builds it as a stream
through `src/utils/zip-store.ts`; `importBundle` in `src/server/entity-data.ts`
restores it from a file through `src/utils/zip-read.ts`, and hands the entity
part to `importEntityData` unchanged. Decisions:
[`docs/design/entity-export.md`](docs/design/entity-export.md). Surfaces:
[`docs/ui-features.md`](docs/ui-features.md) "Entity Data Export & Import".
Traps:

- **Settings restore before media.** The image library's folder is a setting;
  media lands wherever the restored settings say. Media is a merge and never
  deletes; settings files are backed up under
  `.psycheros/backups/settings-<stamp>/` and need a restart (the result's
  `restart_required` says so).
- **The launcher's backup posts to the export with no `parts` and needs the
  entity part alone, a body that starts with a local file header, and the JSON
  `partial` offer when entity-core is unreachable.** `manifest.json` stays the
  first entry; `parseParts(null)` is entity-only; the offer's shape is
  untouched.
- **The page downloads through the browser, never through script.** The Export
  button opens a GET link in a new tab (`target=_blank`, created inside the
  click so no pop-up blocker refuses it); every browser then streams the archive
  to disk. A GET that loses entity-core answers with
  `entityCoreUnavailablePage`, a page with no script whose retry link encodes
  the parts as `%2C` — a `+` in a query value reads as a space. The POST keeps
  the JSON offer. No `fetch().blob()` and no `showSaveFilePicker`: the first
  holds a multi-gigabyte archive in memory, the second exists only in Chrome and
  Edge.
- **`zip.file(regex)` answers with an empty array, which is truthy.** The
  importer once wiped `.psycheros/backgrounds`, `anchors` and `custom-tools` on
  every import of an archive that did not carry them. `hasEntriesUnder` is the
  check; a folder the archive does not mention is left alone.

- **The import wipes `message_embeddings` with the old data, and nothing else
  indexes stored messages** — the chat loop indexes only what it persists.
  `ConversationRAG.indexMissing()` is the rebuild: the import starts it in the
  background, the server starts it again 20 s after boot for anything still
  un-indexed, and a call while it runs joins it. It takes only what the chat
  loop would have indexed (user and assistant messages of web or import
  conversations, not deleted ones).
- **Vault documents come back without their chunk rows.**
  `VaultManager.healMissingChunks()` re-indexes them — awaited by the import,
  run again by the start-up migration.
- **An export is only as faithful as its columns.** A message's `deleted_at` /
  `is_glitched` and a conversation's `source_*` were dropped until 2026-11-27: a
  deleted message came back live, a workspace scratchpad or a Discord channel
  became an ordinary chat. A column that must survive a restore goes in three
  places — the export's SELECT and row, the import's INSERT — and takes its
  default on an older zip. `tests/entity_data_round_trip_test.ts` is the
  pattern.

## Desktop notifications

`src/notifications/` — OS notification when an entity turn lands and the user
isn't looking at Psycheros. Settings > General > Notifications tab; toggles at
`.psycheros/notification-settings.json` (`enabled`, `showPreview` — preview off
= "New message" only, the lock-screen privacy setting).

- **The delivery split is mutual-exclusive by construction**: `notifyEntityTurn`
  broadcasts the `entity_message` SSE event when `broadcaster.clientCount > 0`,
  else sends Web Push (`src/push/`, VAPID keys auto-generated) — never both. The
  client listener displays only when its window is unfocused
  (`document.hasFocus()`), gated by browser permission; the server gates by the
  toggle and builds the preview (the client is deliberately dumb).
- **Hook sites mirror the mood hooks** — the entity's expressed-turn persist
  sites: the generation-persist case in `EntityTurn` (loop.ts) and Flux's
  `recordEgoMessage`. A new turn surface that should notify wires
  `notifyEntityTurn` at its persist site. Voice, Discord, and workspace turns
  NEVER notify (occupied surface / not addressed to the web user).
- **The `send_notification` entity tool stays CUT** (owner ruling 2026-11-21):
  notifications are automatic-only; re-enabling it is a decision, not a refactor
  — the implementation lives in `src/tools/send-notification.ts`.

## Stage — scenes (the shared setting)

`src/stage/` + the `scene` tool + the Scenes tab of Settings > Stage (the
settings-hub card is "Stage"; the Avatar tab is the avatar hub above — the
legacy `/fragments/settings/avatar` path renders it, look sub-view paths
unchanged). Entity-directed, per-conversation scene backdrops. Design + phasing
(lighting, generated scenes are later phases):
[`docs/design/stage.md`](docs/design/stage.md). Traps:

- **Dirs are scenes** (`.psycheros/scenes/<slug>/scene.json` + images; the looks
  discipline): every mutation must invalidate the scan cache (or go through
  `writeSceneManifest`/`deleteSceneDir`) and re-`scanScenes`. Manifest image
  references only resolve when the file exists; a hand-dropped `base.<ext>` /
  `var-<key>.<ext>` is DISCOVERED as fallback (variations need their manifest
  entry — their names are semantic). URLs carry an mtime `?v=` because uploads
  replace files under canonical names behind an immutable year-long asset cache.
- **`deleteSceneWithFallback` re-warms the scan before returning** — compose
  reads the warmed cache synchronously; a delete that leaves it cold composes to
  NO scene everywhere until some later scan (a bug the stage tests catch).
- **Per-conversation staging mirrors `conversation_looks`**: the
  `conversation_scenes` table (scene + variation) is mirrored into the stage
  store for SYNC compose (`getStageState`); stale mappings compose to no scene,
  never an error. **There is NO global default scene** — unstaged everywhere is
  the user's theme background (owner's ruling 2026-11-15; an `everywhere:true`
  tool param shipped for a day and was removed — don't reintroduce it). The
  **The scenes master switch (`scenesEnabled`, default false — the avatar
  `enabled` pattern; on only when the Stage switch is turned on, owner
  2026-11-28) gates the scene tool AND the SA stanza AND the client stage
  layer** (state endpoint returns empty when off); disabling erases nothing.
  **`POST /api/stage/settings` is `handleSaveStageSettings` (`routes.ts`)** — a
  new stage global joins that handler's mapping and the POST test in
  `tests/stage_test.ts`; the store accepting a field is not the route forwarding
  it (the switch's own save went nowhere that way). The store's globals are
  DISPLAY settings only (`.psycheros/stage-settings.json`: the
  frosted-conversation dials + the scene image generator pick) — a display
  toggle is not a scene default; a global default SCENE is still forbidden.
  Mappings purged in `DBClient.deleteConversation`/batch AND on scene delete.
  The `scene_changed {conversationId}` SSE broadcasts GLOBALLY; clients refetch
  their own conversation's state (`stage.js`), never apply payload visuals.
- **The `scene` tool is NOT gated on the avatar master switch** — the scene
  exists when the body doesn't. `visibleIn` = scenes installed OR image
  generators configured (a scene-less install can conjure its first one — needs
  `config` threaded into `getDefinitions`, which loop.ts does); the scene index
  rides the tool description via `buildSceneIndex` (the wardrobe clone pattern
  in loop.ts). Library names always beat reset words (the looks shadowing
  lesson).
- **Generated scenes (phase 3)** — the tool's `create` action ({name,
  description, prompt, lighting?}) runs image generation via `runImageGenerator`
  (the provider dispatch EXTRACTED from generate-image's execute — prompt-only,
  CLONED config because the tool-side aspect override mutates the SHARED
  settings object), installs a real scene (`generated: true`), and wears it in
  the calling conversation. Backdrops generate at 16:9. Which generator paints:
  the stage global `imageGeneratorId` (Settings > Scenes dropdown; null = first
  ENABLED generator) — `resolveSceneGenerator` in scene.ts. Fallback wording is
  the owner's: "Image generation is not configured for this." The user's
  standing style steer (`imageGenInstructions`, a Settings > Scenes text box
  near the generator dropdown) is appended to every backdrop prompt at
  generation time via `composeScenePrompt` — silent, like a system-prompt
  addendum; the entity's prompt is untouched. An explicit `lighting` on create
  sets the conversation OVERRIDE too (an earlier override would otherwise beat
  the fresh default).
- **Scene packs (`src/stage/packs.ts`) are the sharing path** — a pack is a zip
  whose root is a scene dir (`scene.json` + canonical-named images); export
  serves it verbatim (`GET /api/stage/scenes/:key/export`), import
  (`POST /api/stage/scenes/import`) ALWAYS installs a NEW scene — a name
  collision suffixes the key (-2, -3), never overwrites (a pack must not clobber
  a customized scene; delete-first is the update path). The entry allowlist
  (canonical lowercase names only) IS the traversal defense — nested/dirty
  entries are skipped and reported, and declared uncompressed sizes are checked
  before inflation (zip-bomb guard). A singleton wrapper folder unwraps
  (file-manager zips); image refs the pack didn't carry are stripped (scan
  discovery still rescues a canonical base); unknown lighting slugs are KEPT and
  reported (the deleted-custom revival contract). Import re-warms the scan
  cache.
- **The `<scene>` SA stanza rides regardless of avatar state** — wired through
  `SituationalAwarenessDeps.sceneStanza` at EVERY `buildAvatarStanza` call site
  (loop.ts config, routes.ts chat/retry/ voice, server.ts workspace/discord,
  flux reads the store directly). A new turn surface must wire both callbacks.
  Scenes enabled + nothing staged renders `<scene staged="false" … />` (the
  avatar `display="off"` pattern — never silent); the `lights=` vocabulary still
  rides (lighting works without a scene).
- **Scenes have TWO descriptions** (owner's ruling 2026-11-17): `description` is
  the token-efficient one-liner (the tool-index line every scene pays for each
  turn); `detail` is the long, lived-in text — landmarks, frequented spots,
  shared history — and is the SA stanza's BODY while its scene is staged
  (`variation.detail ?? scene.detail ?? the short description`; only the staged
  scene ever pays for it). Variations carry both fields too; `create` takes an
  optional `detail`, the scene edit view edits both.
- **generate_image snapshots (`src/tools/snapshot.ts`)** — `snapshot: true`
  photographs this moment: the staged scene's displayed image + the worn look's
  reference ride as the FIRST references (the gateway's two-image cap: the scene
  and the self ARE the pair). The option is grafted onto the definition per
  request (`withSnapshotOption` in loop's clone site — the scene-index pattern)
  only while the avatar or scenes system is on. **The gap matrix (owner's ruling
  — a stranger or a strange room is jarring)**: absent element = truthfully
  omitted; present-but-unreferenceable = a GAP (staged scene with no image; no
  self-reference); ONE gap → no generation, the result teaches the substitution
  (anchor_ids / description); TWO gaps → hard error. The look reference: an
  `anchor.<ext>` in the look dir overrides (route
  `POST/DELETE /api/avatar/look/:key/anchor`), else the look's own flat art
  (sprite base / stand-in) — model looks have none and NEED the upload.
- **`/stage-assets/` serves from `handleRequest`, NOT `handleAPIRoute`** — it
  isn't an `/api/` path; the `/api/` dispatcher returns before inline routes
  run, so an asset route placed there never executes.
- **Scene PATCH is a manifest OVERLAY** — absent fields keep their values (the
  flux fragment-save lesson); variation entries merge per-key, and images are
  upload-route-owned (the DELETE variation route removes manifest entry AND
  files together).
- **Lighting (phase 2 + customs)** — `src/stage/lighting.ts` is the ONE
  registry: six shipped rigs AND the user's custom light library (`customLights`
  in stage-settings.json, capped 12 — Settings > Scenes inline rows with a live
  three.js sphere preview in stage.js). Customs expose two optional keys (the
  second rides the rig's `rim` slot — two-tone like neon), compass directions
  (never raw vectors; DIRECTION_VECTORS is mirrored in stage.js), ambient,
  shadeDepth; the SPRITE recipe is DERIVED from the keys (`customToRig` — top =
  key color @ .5, floor = quarter-bright second/ambient with alpha tied to
  shadeDepth) and shown in the row. Manifest `lighting` fields are SLUGS
  (builtin or custom id); resolution at compose — a deleted custom composes its
  scenes to unlit and REVIVES if re-added (never an error). The entity's light
  vocabulary spans both libraries (`resolveAnyLight` loose-name,
  `allLightNames`/`allLightIds` in the index and stanza). **Tuning law (the
  flat-wash lesson)**: rig COLOR lives in the KEY light and each preset angles
  it (`keyDir`) — MToon's ambient is directionless and tints the whole model
  uniformly, so a colored ambient plus the default camera-riding headlight read
  as a flat wash, not lighting; ambient stays near-neutral dim fill.
  **shadeDepth is the drama knob models can't give themselves**: measured via
  `PsycherosAvatar.debugVrmMaterials()` (the console probe — dumps every MToon
  material's base vs shade color), the dev model's shade is only ~19% darker
  than base (#bebebe vs #e7e7e7), capping any angle at "room lighting"; a rig's
  `shadeDepth < 1` multiplies the shade side darker in place (unlike
  brightness/albedo, `shadeColorFactor` drives the shader and is settable), and
  unlit restores originals (`applyStageShade`, also re-run after each model
  load). Resolution: the conversation's explicit override
  (`conversation_scenes.lighting_override`, set by the tool's `lighting` action)
  > variation default > scene default > UNLIT — there is no global default rig
  > (an uninvited light on every install). **Staging a scene CLEARS the
  > override** — a scene change always brings the scene's own light (owner's
  > ruling, 2026-11-15); the override survives RESET only (an empty `scene_key`
  > row = lighting-only staging) and is the entity's live adjustment (lighting
  > action, set's ride-along, create). The stanza renders when scene OR lighting
  > exists, and always carries the `lights=` vocabulary. Client: stage.js hands
  > the resolved rig to `PsycherosAvatar.setStageLighting` — VRM maps it to the
  > directional/ambient lights (composed with the per-look `vrmBrightness` via
  > `applyLights`; `applyBrightness` is gone; a rig's `keyDir` is a WORLD-SPACE
  > direction at 1.5× camera distance — an absolute offset against a distant
  > camera dilutes back toward frontal), image/sprites get mask-clipped gradient
  > overlays positioned on the live sprite box (`syncStageOverlay` — re-run on
  > sprite swaps, image LOAD, and resize; a swapped sprite measures stale until
  > it decodes). The overlays are stylesheet-hidden; JS must set
  > `display: "block"` — `""` falls back to the hidden rule (that bug kept them
  > invisible through phase 2's first pass). **The overlays are PAIRS,
  > ping-ponged with the sprite crossfade** (`swapSpriteSrc` owns the clocks):
  > at swap start the standby pair masks to the INCOMING sprite (its
  > rasterization rides the crossfade off-eyes) and the fade-land flip is
  > instant — switching a mask URL on the visible layer costs a re-raster frame
  > (the lighting blip). The standby sits at opacity 0.001, never 0 — exactly
  > zero lets the compositor skip rasterizing and the flip paints unmasked. The
  > mask-hold gates on the FADE TIMER being non-null, not a separate flag — a
  > stuck "pending" froze the live mask onto a stale sprite outline. **The stage
  > light OUTLIVES look switches** — `activate()` re-applies it on every source
  > change, hiding the overlays the moment a flat source unmounts (a
  > sprite-masked overlay left showing behind a mounted VRM reads as a lit ghost
  > of the previous look) and re-forwarding to a newly mounted source
  > (`forwardStageLighting` runs in BOTH mount paths — the async VRM `.then` was
  > the missed one, leaving fresh VRMs unlit-flat). The mask is the sprite's own
  > URL so blends never touch the backdrop; `.avatar-frame` is
  > `isolation: isolate` for the same reason. **The `set`/`create` tool results
  > state the COMPOSED light** ("…, neon lighting") — the SA stanza is built at
  > turn start, so the result is the entity's only post-staging view of the
  > light; without it the entity narrates the stale one.
- **Z-order: theme bg → `#stage-layer` → avatar pane → conversation panel** —
  the layer sits before the pane inside `.chat-wrap` (equal z-index, DOM order
  decides), `body.stage-on` z-indexes `.chat` (the `body.avatar-on` mirror), and
  stage.js gates on `#messages` (the conversation-view gate). Scene changes
  crossfade via two preloaded `.stage-bg` layers. **Readability is the frosted
  panel, not a blurred backdrop**: two DIAL globals (Stage > Scenes sliders) —
  `chatGlassBlur` (px, default 3; the theme's 12px read as too heavy) and
  `chatGlassTint` (%, default 30) — make stage.js set `--stage-glass-blur` /
  `--stage-glass-tint` + `body.stage-glass` while a scene shows. The tint mixes
  the theme's own `--c-bg` via `color-mix` (dark themes tint dark, light themes
  light) — never the theme's `--glass-bg` (an ~85% opaque wash, a wall over a
  scene; the tinted glass mode stays the theme's own). The `#chat` id
  out-specifies the avatar column's deliberate transparency. A `--bg-blur`
  backdrop inheritance shipped for a day and was replaced (blurring the scene
  read as distance, not depth).

## Design system (frontend styling)

- Never hardcode hex colors in `web/css/**`, `templates.ts` inline styles, or JS
  DOM styling — use the `--c-*` tokens from `web/css/tokens.css`. No
  `var(--c-x, #fallback)` fallbacks either (drift seeds). Full token table,
  derivation rules, and the short exemption whitelist:
  [`docs/design/design-system.md`](docs/design/design-system.md) — consult it
  before any frontend change that touches color.
- Themes are 7 picked slots (bg/fg/accent/highlight/success/warning/error);
  every other color derives at apply time in `web/js/color.js`. `--c-*` token
  names are load-bearing: `packages/launcher-v2/frontend/styles/tokens.css`
  mirrors them — add tokens additively and sync its static defaults; never
  rename.
- Semantic colors are success/warning/error; never reuse accent for error
  states. The stop button's double-tap confirm stays warning-linked (safety
  color).
- New frontend features get a design doc from
  [`docs/design/TEMPLATE.md`](docs/design/TEMPLATE.md) before implementation.
- **No third-party code at runtime.** Browser libraries are pinned copies under
  `web/vendor/` (its README is the record — add a row when adding one).
  `tests/no_remote_code_test.ts` reads every browser surface in the repo and
  fails on a remote script, module, stylesheet, font or fetch, or on an outside
  address written as a string in browser script; the addresses the page opens
  FOR the person are listed in that test, one line each. The last three CDN
  loads were the token counter (js-tiktoken from esm.sh, its table from
  tiktoken.pages.dev, both on every page load) and the network graph view
  (vis-network from unpkg, unpinned).
- **The content column never widens past the screen** — `.main`'s track is
  `minmax(0, 1fr)`, so a view cannot grow to fit one wide element; anything
  wider than the screen has to handle that itself. Dropdowns shrink
  (`select.input-field`, `select.settings-input`), tab rows scroll sideways (one
  rule in `settings.css` names `.settings-tabs`, `.connections-nav`,
  `.tools-nav`, `.admin-nav` — a new tab row joins it), a wide table needs its
  own scroll box like `.pulse-log`, and rows of buttons wrap on phones. With a
  bare `1fr` track eleven settings views came out wider than a phone, their
  right side cut off with no way to scroll to it.
- **The conversation font is one server table** (`server/chat-font.ts`). An id
  from `CHAT_FONTS` resolves to a CSS stack there and is painted on `:root` as
  `--chat-font-family` at first load (the fourth block `renderAppShell` takes) —
  never by script on load, so nothing flashes. `.msg-content` and
  `#message-input` read it; nothing else does. A browser only ever sends an id,
  and one that is not in the table reads as the default. An uploaded font is ONE
  file under `.psycheros/fonts/`, known by its first bytes (`sniffFontFormat` —
  a real font file caught a byte order a synthetic test constant had repeated),
  declared under a family name of our own and served only ever as a font
  (`font/*`, `nosniff`, its mtime in the URL).

## Concurrency: three locks to know about

- **Tool execution mutex** — `ToolRegistry.executeAll()` serializes tool
  execution across concurrent turns. Without this, two turns racing on the
  knowledge graph or identity files would corrupt state.
- **Per-conversation write lock** — `src/utils/conversation-lock.ts` is a
  promise-chain mutex keyed by conversation ID. Entity turns hold it from
  user-message persist through final response. **`send_discord_dm` also acquires
  it** before writing synthetic role-alternation messages to the DM
  conversation. Any new code that writes to chat persistence for a specific
  conversation must take this lock — otherwise role alternation corrupts when a
  Pulse and a chat turn touch the same DM thread.
- **MCP restart mutex** — `MCPClient.restart()` is promise-guarded. The
  scheduled-reconnect timer (set by `scheduleReconnect` when a health ping
  fails) and any direct caller (e.g. `entity-data.ts` export retry) share a
  single in-flight restart. Without this, two `StdioClientTransport` children
  spawn concurrently and race for entity-core's `graph.db` — the root cause of
  the Windows "database is locked" crash. Any new "restart MCP because X" path
  must call `mcp.restart()`, not spawn its own transport.

## Discord Gateway reconnect invariants

Three load-bearing wirings in `src/discord/gateway.ts`. Break any of them and
the entity silently goes dark a few hours after startup with no log lines and no
recovery path short of a daemon restart.

- **`skipNextClose` only inside `if (this.ws)` blocks** — the flag suppresses
  the outgoing WS's asynchronous close event so it doesn't double-schedule a
  reconnect. Setting it unconditionally at the top of `connectWs()` (the prior
  bug) leaks a stale flag: on initial connect there's no old WS to fire a close
  event, the flag never gets consumed, and the next real disconnect gets
  silently swallowed. Always pair the set with the actual `ws.close()` call.
- **`scheduleReconnect()` must never refuse** — no hard attempt cap. The 60s
  watchdog (next bullet) relies on this. A permanent give-up leaves no recovery
  path for transient outages, token fixes, or DNS hiccups. Backoff is already
  bounded at 30s (5-minute ceiling after 5+ consecutive identical close codes,
  reset on READY/RESUMED), so infinite retries are affordable. If a cap is ever
  reintroduced, the watchdog must be updated to reset the counter on a cooldown
  or it becomes a dead safety net.
- **`reconnectTimer` is tracked, not anonymous** — the watchdog checks it to
  detect "reconnect already pending" before scheduling another. `disconnect()`
  clears it. Don't go back to an untracked `setTimeout` — the watchdog will
  stack reconnects.

The watchdog also runs `try/catch` around its check body, matching the router's
prune-timer pattern — an uncaught throw inside `setInterval` kills the Deno
process.

## Discord image attachments

Image attachments from Discord messages flow through `src/discord/images.ts`:
the router plans markers + selected images at flush (`planTurnAttachments`), and
the server resolves them in `handleDiscordTurn` — vision pixels (transient) →
captions (Settings > Vision captioning) → markers only. Three load-bearing
wirings:

- **Marker number N == index N-1 of the turn's vision/caption array.** The
  numbered `[image N attached: ...]` markers in the persisted transcript
  correlate with the images attached to that turn. Both walks in
  `planTurnAttachments` must traverse messages/attachments in the same order —
  reordering either breaks the correlation.
- **Pixels are transient, captions persist.** Never persist image data or the
  signed CDN URLs (they expire ~24h); the markers + caption text are the
  transcript's permanent record of what was shared.
- **The vision gate is `supportsVision()` in `src/llm/model-capabilities.ts`.**
  Extend that table for new model families — don't add ad-hoc model-name checks
  elsewhere. Unknown models default to vision-capable (permissive, same
  philosophy as sampling params).

**Outbound image sends (act_in_discord `image_path`, send_discord_dm
`image_path`, describe_image `path`):** every entity-supplied media path
resolves through `resolveDiscordImagePath` (`src/tools/discord-image-path.ts`) —
the ONLY sanctioned gate. It contains the path strictly under
`<dataRoot>/.psycheros/` and validates the extension set directly. Never
reintroduce `getMediaType()` for path validation: it defaults unknown extensions
to `image/png`, so "notes.txt" would pass a media-type allowlist (the bug this
helper closed — LLM-controlled paths could exfiltrate arbitrary files to Discord
or into the conversation). Sends carry AbortSignal timeouts (a hung fetch stalls
the global tool mutex) and `enforce_nonce` idempotency keyed on
`toolCallId:actionIndex` via `sendDiscordAttachments`' `idempotencyKey` —
retried tool calls must not double-post.

## User data and runtime state

All user-mutable state resolves under **`dataRoot`** — defaulting to
`Deno.cwd()` so today's `deno task start` behaviour is unchanged, overridable
via `PSYCHEROS_DATA_DIR` for launcher-managed deployments that put source and
data in separate directories. Source-relative reads (templates, web assets, vec0
extension) still resolve under **`projectRoot`**. Configs that need both fields
are `ServerConfig`, `EntityConfig`, `PulseEngineConfig`, and `RouteContext`.

The data tree (rooted at `dataRoot`):

- `identity/` and `.snapshots/` — **runtime-only**, gitignored, never committed.
  User-specific entity data. Never `git add` files from them. `identity/` is a
  cache: the 5-minute MCP pull syncs it **diff-first** (`syncIdentityToLocal`
  writes a file only when its local copy is missing or differs — mtime-proof
  regression test in `tests/mcp_identity_sync_test.ts`). Don't revert to
  unconditional writes: the pull almost always returns identical content, and
  rewriting it all churned mtimes, watchers, and the snapshot system for nothing
  while burying real diagnostics.
- `.psycheros/` — DB (`psycheros.db`), settings JSON files, vault documents
  (`.psycheros/vault/documents/`), generated images, chat attachments,
  background images, anchor images, custom tool JS files
  (`.psycheros/custom-tools/`), the one uploaded conversation font
  (`.psycheros/fonts/`), audio clips and uploaded audio (`.psycheros/audio/` —
  never in an entity export).
- `memories/` — daily/weekly/monthly/yearly memory summaries.

Docker users currently bind-mount `.psycheros/` only; setting
`PSYCHEROS_DATA_DIR=/data` and bind-mounting `/data` is the cleaner way to
persist the entire data tree uniformly.

To change identity _defaults_, edit `templates/identity/` (committed,
source-root). `src/init/mod.ts` seeds `dataRoot/identity/` from
`projectRoot/templates/identity/` on first run when empty. `templates/vault/` is
seeded into the global Data Vault on first startup.

**Memories are stored exclusively in `entity-core` via MCP.** There is no
Psycheros-local memory store. Daily summarization in `src/memory/mod.ts` writes
through the MCP client.

**Daily memories are filed per instance** (`<date>_<instance>.md` in
entity-core; every install is `psycheros` unless `PSYCHEROS_MCP_INSTANCE` says
otherwise), so a read or delete by date alone misses them: `memory_read` and
`memory_delete` take the instance for exactly that. The reroll
(`handleRerollMemory`, routes.ts) replaces this instance's own file and nothing
else: it puts back bullets naming chats this instance never held
(`bulletsFromElsewhere`), refuses a day another instance wrote, and restores the
previous memory when generation fails. Until 2026-11-24 its delete carried no
instance, so nothing was replaced and the regeneration merged into the old text.

**A chat tag is read by what it begins, never by exact match alone.** The writer
shows the model each conversation's full id, and the model keeps the leading
characters (a UUID's first eight). `canonicalizeChatTags` writes such a tag out
in full before a daily memory is saved; the reroll judges old tags through
`judgeChatTags` + `DBClient.findConversationIdsByPrefix` (eight characters or
more): one conversation is own, none is another writer's (kept), several cannot
be told apart (kept, `ambiguousChatTags` in the result). An exact-match reading
took every one of the instance's own lines for another writer's, and each reroll
appended the whole old entry after the new one. Each reroll also writes a
per-run copy of the previous text beside the latest (`stampedBackupName`, ten
kept) — the latest-copy file alone was overwritten by every run. Don't
reintroduce either.

**The Discord pre-summary never drops a message.** A busy day is walked in time
order and cut into batches that each fit one request (`splitIntoBatches`), an
oversized message arrives in numbered parts, and the batch summaries are
combined. A failed, empty or cut-off batch fails the stage (`failed: true`,
`conversationIds: []`), and `summarizeDay` then writes nothing for the day and
marks nothing — the next catch-up tries again. The old overflow rule discarded
from the front of a conversation-grouped list (whole channels vanished, the
newest message went first) and still marked every conversation summarized.

**"Not found" and "could not ask" are different answers.** `readMemory` returns
null for both. The startup integrity check (`repairOrphanedSummaries`,
trigger.ts) deletes a summary record on "not found", so it reads through
`readMemoryOrThrow`, which rejects when entity-core could not answer, and stops
at the first rejection. That check is fire-and-forget at boot and outlives the
Server that started it: a daemon replaced mid-walk (watch mode, a restart, an
MCP reconnect) left it clearing every record it had not reached, and the
catch-up rebuilt those without their chat ids. A new caller that deletes or
regenerates on a missing memory reads the same way.

## Token budget

`contextLength` from the active LLM profile controls FIFO truncation of oldest
conversation history. The system message (identity, RAG, lorebook, vault, graph,
situational awareness, image-gen anchors) is **never** truncated. The current
user message is always preserved. Budget =
`contextLength - maxTokens - 5% safety margin`. Trimming and sanitization in
`src/entity/token-budget.ts`, applied in `EntityTurn.buildMessages()`.

## Scheduled work

Every scheduled or event-triggered task — daily memory summarization, identity
snapshots, MCP identity-change pushes, every flavour of Pulse trigger — routes
through the durable scheduler at [`src/scheduler/`](src/scheduler/). One
process-local instance lives on `PsycherosServer.scheduler`. Schedules and run
history live in `schedules` and `job_runs` in the main SQLite database. See
[`docs/scheduler.md`](docs/scheduler.md) for catch-up policies, registered
handlers, and operational details.

## Deep references

| Topic                             | Doc                                                          |
| --------------------------------- | ------------------------------------------------------------ |
| First-person philosophy           | [../../PHILOSOPHY.md](../../PHILOSOPHY.md)                   |
| Env vars, config, migrations      | [docs/configuration.md](docs/configuration.md)               |
| Tool system, identity tiers       | [docs/tools-reference.md](docs/tools-reference.md)           |
| Memory + RAG (chat, vault, graph) | [docs/memory-and-rag.md](docs/memory-and-rag.md)             |
| Embedding model configuration     | [docs/embeddings.md](docs/embeddings.md)                     |
| Voice chat                        | [docs/VOICE_CHAT_UX.md](docs/VOICE_CHAT_UX.md)               |
| Audio settings, clips and files   | [docs/design/audio-clips.md](docs/design/audio-clips.md)     |
| Workspace subsystem               | [docs/workspace.md](docs/workspace.md)                       |
| Wearable data pipeline            | [docs/wearables.md](docs/wearables.md)                       |
| LLM client, model capabilities    | [docs/llm-client.md](docs/llm-client.md)                     |
| UI features                       | [docs/ui-features.md](docs/ui-features.md)                   |
| API endpoints, SSE architecture   | [docs/api-reference.md](docs/api-reference.md)               |
| Durable scheduler                 | [docs/scheduler.md](docs/scheduler.md)                       |
| Design system, theming            | [docs/design/design-system.md](docs/design/design-system.md) |
| Security audit                    | [docs/security-audit.md](docs/security-audit.md)             |
| Trusted plugins (authoring)       | [docs/plugins.md](docs/plugins.md)                           |
| Custom avatar pipelines           | [docs/avatar-pipelines.md](docs/avatar-pipelines.md)         |

External Connections (Discord, web search, home, intimacy), Vision (image gen,
captioning, gallery), Situational Awareness, and Pulse all have their feature
surfaces documented in the relevant `docs/` files — as do the subsystem sections
above. Don't reproduce feature surfaces here; CLAUDE.md carries the map and the
traps.

## Companion packages

This package lives in the [Psycheros monorepo](../../README.md). The canonical
identity and memory store is the sibling [`entity-core`](../entity-core/); the
chat-history importer is the sibling [`entity-loom`](../entity-loom/).
