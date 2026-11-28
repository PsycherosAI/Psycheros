# Workspace Subsystem

Deep reference for `src/workspace/` — the entity's "faculty for careful,
detailed work": OpenCode sessions the entity spawns via the `workspace`
omni-tool. The entity is the _user_ of the workspace; the workspace is framed as
part of the entity, like arms lifting something — never a separate agent.

For lifecycle invariants and load-bearing wirings, see "Workspace subsystem" in
[`../CLAUDE.md`](../CLAUDE.md). API endpoints:
[`api-reference.md`](api-reference.md) ("Workspace").

## Modes

- **sync** — blocks the entity's turn; its tool result carries the key
  information (see "Reading a session's output").
- **async** — fire-and-forget; completion fires a transient Pulse back to the
  origin conversation carrying the same key information.
- **engaged** — turn-based loop in `engaged-runner.ts`: OpenCode responds →
  entity turn with full context → repeat until the entity calls `end_session` or
  the iteration cap hits. OpenCode never talks to the user directly —
  `ask_origin_conversation` / `ask_user` suspend the session and surface a
  toast; the answer resumes it.

## Permissions

5-tier path classifier in `permissions.ts`. Tier 5 (daemon files, raw DB, graph
DB) is always blocked, regardless of mode — symlink-resolved (realpath) BEFORE
classification. Sandboxed mode wraps OpenCode in bwrap (Linux) / sandbox-exec
(macOS) with `--die-with-parent`; Feral mode skips the OS sandbox entirely (user
opt-in for host access). **Windows has no OS sandbox** — soft enforcement only
(classifyPath + agent-file prose), equivalent to Feral. Partyhard is disabled
(code commented out, not deleted — OpenCode's `--auto` doesn't reliably gate
headless; see supervisor.ts for the one-line rationale).

OpenCode's own permission layer is configured in each sandbox's `opencode.json`
(`writeOpenCodeConfig`): every tool allowed, and `external_directory` allowed
too. OpenCode checks that one, as `<dir>/*`, before touching a path outside its
worktree — and inside the sandbox it fails to detect the git worktree now and
then, which makes the whole project "external". Anything left to "ask" is
rejected in a headless run. The block once listed `read`/`edit`/`write`/`bash`
where OpenCode expects directory patterns, so no rule matched: project reads
were rejected whenever the worktree went undetected, and `glob`/`grep`, which
had no rule at all, on every call. The OS sandbox is what fences writes; on a
platform without one, OpenCode's permissions are not an enforcement layer.
OpenCode 2 reads the same block, translating the 1 names (`bash` is `shell`
there, `write` is `edit`); every tool in it stays allowed.

### macOS Seatbelt profile (sandbox.ts)

Two Seatbelt semantics shape the profile and bite hard if violated:

- **Path filters match resolved paths.** `/tmp`, `/etc`, `/var` are symlinks
  (`/private/tmp`, `/private/etc`, `/private/var/...`), and `$TMPDIR` lives
  under `/private/var/folders/…/T` — rules on the symlink forms alone never
  fire. Every rule targets the realpath form.
- **Last matching rule wins.** The Tier 5 deny on `<dataRoot>/.psycheros` must
  precede the sandbox / workdir / shared-runtime allows (all inside that
  subtree), or it silently denies OpenCode its own work area — the v0.11.3
  all-sessions-die-at-birth bug.

Beyond paths, the profile grants the "birth rights" a modern runtime
(Bun/OpenCode, node, python) needs to start at all — process-fork, signal,
sysctl-read, posix shm/sem, `/dev/{null,zero,random,urandom}`, directory
metadata reads (realpath traversal), and a named mach-service list. The grant
set follows Claude Code's macOS sandbox (anthropic-experimental/
sandbox-runtime). `process-exec` is unfiltered; the read policy is the fence —
what can't be read can't be executed.

OpenCode's per-user folders are allowed the way the bwrap binds allow them: the
install read-only, config and data read-write, and — for OpenCode 2 — the
helper-binary cache `~/.cache/opencode` read-write. That last rule is the one
here that has not been run on a Mac.

Debugging a sandboxed failure: the deny-default is tagged `psycheros-sbx`, so
denied operations are greppable —
`log stream --predicate 'eventMessage CONTAINS "psycheros-sbx"'`. A failed
session's error field carries the profile path and a
`sandbox-exec -f <profile> <opencode> --version` repro one-liner; the profile
itself persists at `<sandbox>/.opencode/sandbox-profile.sb` for the session's
lifetime.

## Workdir sessions

`workdir` param on open binds an existing host folder rw into the sandbox
namespace (bwrap `--bind` after the projectRoot ro-bind; matching Seatbelt allow
on macOS) so the session works on real files in place — kernel-scoped, unlike
Feral. Tier 5 paths refused; every bind passes an approval toast; `/tmp`
workdirs refused on Linux (bwrap's tmpfs shadows binds there). Persisted on the
session row (`workdir` column) so resume rebuilds the same bind. The scratch
sandbox stays the OpenCode project dir — config, skills, and OpenCode's ~63MB
node_modules never land in the user's folder.

## Backup system

Filesystem JSONL at `<dataRoot>/.psycheros/backups/<surface>/<target_id>.jsonl`,
OUTSIDE psycheros.db. Every write to message content, pulse, lorebook entry,
vault document, or custom tool archives the pre-edit state first (24h window +
cap 5 + collapse-to-1 after 24h quiet). `write_entity_data` batch mode shares
one justification/approval/batch_id across items.

## Entity data

`read_entity_data` reads identity files, conversations and messages from the
local DB, and memories — read-only, through entity-core's own read tools
(`WorkspaceMemoryReader`; the sandbox never opens a memory file). Memory reads
are bounded (`MEMORY_LIMITS`): a search returns 10 hits by default (25 at most)
with clipped excerpts, a `date` reads one memory in full, and text over 20,000
characters is clipped. Nothing on that path writes.

`write_entity_data` applies to messages only, behind an approval. Any other type
is refused up front, before reflection or approval.

## Stall detection

The supervisor tracks `lastEventAt` per in-flight `invokeOpenCode` call; a
watchdog ticks every 15s and marks a session stalled after 90s of no events —
skipping sessions that are suspended or waiting on a query/approval
(blocked-on-user is not stalled). In engaged mode it rests while the entity
takes their turn — OpenCode isn't running then — and counts the turn as activity
when it ends. `workspace_stalled` / `workspace_resumed` SSE events put
`Workspace stalled` on the state sub-bar at once (the drawer row says
`· stalled` too); a request waiting on the user outranks it. Purely
informational; the hard timeout still does the killing (SIGTERM, then SIGKILL if
the run is still alive 5s later).

### Timeout hold

Each OpenCode run has a hard cap — engaged 5 minutes per iteration, sync and
async 30 minutes. Blocked-on-user is not hung here either: when the cap runs out
while the session has a write approval waiting on a decision, the clock is
**held** instead. It restarts in full once the approval is settled, and if the
run dies anyway the error says so ("Timed out after 300000ms (after 740000ms
waiting on a decision)"). A hold can't outlast an approval's own lifetime
(`APPROVAL_LIFETIME_MS`, 25 minutes) — past that the run is treated as hung.
Questions are not held: in sync and async they suspend through the query queue,
and in engaged mode OpenCode is never blocked on one.

### Cancelling

The session list's Cancel button and the entity's `cancel` action both end in
`supervisor.killSession`: SIGTERM to the session's registered process, the row
marked `cancelled`, pending questions and approvals dismissed. Every run
registers its process as it spawns (`onChildSpawn`) — an engaged session's never
did, so Cancel had nothing to stop. `finishRun` is the one place a run's outcome
is recorded (open, the sync tail, both resumes); a session cancelled while the
run was in flight stays `cancelled` instead of being overwritten as `failed`,
and its result carries `cancelled: true`: the entity is told the session "was
cancelled before it finished" (no summary is distilled), the sync and resume
tool results say the same, the engaged loop stops after the step or turn in
flight, and the sub-bar doesn't flash.

### Resuming

`resumeSession` continues a session with a new instruction — the entity's
`resume` action, or a pending question answered through `respond` or the UI. Its
completion callback (the Pulse in the origin conversation) is on by default and
has to stay on for the answer paths: nothing else tells the entity the outcome.
The entity's own `resume` action turns it off (`notify: false`), because its
tool result already carries the outcome. A Pulse on top of that queued behind
the entity's blocked turn — one entity resumed nine times to read a long output
and got ten delivery turns in one thread.

### Reading a session's output

OpenCode's final message is the deliverable, and it is stored whole on the
session row (`summary_text`) when a run finishes. The entity's context is for
their conversation with their user, though — not for a workspace's technical
output — so what reaches it is the key information, and the full output is read
on request. `resultForEntity` (`summary.ts`) is the one definition of what a
result says, shared by the tool results (sync open, resume) and the completion
Pulse:

- A final message of at most `SHORT_OUTPUT_CHARS` (500) is the result itself —
  shorter than the summary that would replace it.
- Longer: one or two sentences distilled by a worker model, then the line saying
  where the full output is stored and how to page it. The distiller is told what
  the entity needs in order to proceed — what came of the work, what they have
  to do next — and what to leave out: steps, tool calls, code, and the content
  of a longer text (a draft, a report: "done and stored", never a list of its
  topics). 500 tokens is its ceiling, not a target. It reads the run's
  transcript (assistant text and tool-call summaries), given as its start and
  its end when that is long.
- With no model to distil — none configured, or its call failed — the first
  `FALLBACK_HEAD_CHARS` (1,500) characters, labelled as the start of the output
  rather than its key points, then the same storage line.

The distiller is `supervisor.worker()`, the workspace's worker model: the active
LLM profile's, supplied by the server (`createWorker`), with the env-keyed
client as the fallback. That one alone exists only where the `ZAI_*` variables
are set, so an install that configured its model through the UI never distilled
anything. The write-reflection pass (`reflection.ts`) takes the same model
(`createWorker` on the request config).

`output` pages the stored text (`offset`, `limit` — 6,000 by default, 12,000 at
most) and says where the next page starts. `status` quotes only the first 1,500
characters and points here. Every mode stores its run's final message — a sync
open included — and only the latest one: a resume overwrites it, and starts new
work besides; reading is what `output` is for. A run's tokens are summed over
its steps.

### Clarifying

A result says what came of the work. When the entity — or their user — needs
more from a finished session, `clarify` puts a follow-up question to it. That is
one OpenCode run on the session's own history, whatever the session's mode: no
engaged loop, no completion Pulse (the tool result is the delivery), and the
session's stored output is left as it was (`resumeSession` with `oneShot`,
`keepOutput` and `notify: false`).

The answer comes back as it is — a reply to the entity's own question is itself
key information — whole up to `WHOLE_OUTPUT_CHARS` (12,000), then its first
page. Each answer is stored on the session row beside the output
(`clarifications_json`); `status` lists the questions, and `output` with
`clarification: N` pages an answer the way it pages the output.

A session that is still running or pending, or suspended (waiting for an answer
to a question of its own), is refused before any run; the refusal says which.

## Module layout

- `supervisor.ts` — `WorkspaceSupervisor` singleton + `invokeOpenCode`
  (subprocess spawn, event stream parse, timeout escalation), stall watchdog,
  resume dispatch, and the OpenCode version each run is spawned for
  (`openCodeMajorVersion`, `openCodeRunBase` — see "OpenCode 1 and 2"). Reached
  via `getWorkspaceSupervisor()`, not ToolContext.
- `engaged-runner.ts` — the turn-based entity↔OpenCode loop, suspend/resume.
- `coordination-layer.ts` — daemon-side JSON-RPC dispatcher exposing the 4 tools
  to OpenCode (`read_entity_data`, `write_entity_data` w/ approval flow,
  `read_codebase`, `ask_origin_conversation`). Hand-rolled, no MCP SDK
  transport.
- `sandbox.ts` — per-session sandbox dir at
  `<dataRoot>/.psycheros/workspace/<conversationId>/`, writes `opencode.json`
  (permission matrix — see "Permissions") and `AGENTS.md`; bwrap/sandbox-exec
  argv builders.
- `agent-template.ts` — the agent file (OpenCode's system prompt), neutral
  system voice (first-person is reserved for the entity).
- `skills.ts` — 4 bundled Skills + `references/` docs, written into each sandbox
  at spawn.
- `permissions.ts` — classifyPath / approvePath, always-ask paths, Tier 5.
- `approval-queue.ts` / `query-queue.ts` — pending writes / pending questions,
  SSE toast broadcast; queries persist to disk across restarts. A write retried
  while an identical one is pending joins that proposal (`findPendingTwin`) —
  one approval, applied once. In the browser every toast lives in one stack
  (`#workspace-toast-stack`), so requests arrive in order instead of on top of
  each other; an approval toast stays until the server settles the request (25
  minutes at most).
- `reflection.ts` — LLM sanity pass on Tier 2 write proposals, on the same
  worker model as the summaries.
- `briefing.ts` / `summary.ts` — first user message composition; what a
  session's result says to the entity (`resultForEntity`: the short output
  itself, a distilled summary, or the labelled start of the output) and how a
  stored text is paged (`pageOutput`).
- `transcript.ts` — SSE broadcast formatting (ephemeral; see the ephemeral
  principle in CLAUDE.md).
- `session.ts` — runtime types.

## Workspace conversations

`sourceType: "workspace"`, excluded from the sidebar. Session metadata lives in
`workspace_sessions` (briefing, summary, status incl. `suspended`, mode,
isolation). Rendered as a **terminal pane** (`renderWorkspaceTerminal` in
templates.ts — routed from `handleChatFragment`), NOT the chat view: header with
goal + status badge, live SSE events as terminal lines (tool calls dim, entity
turns accent-colored via `data-entity-name`), ended sessions show briefing +
persisted turns + summary. No input area — the user never types into a workspace
conversation.

## OpenCode runtime requirements

- `opencode` binary on PATH (fallback `~/.opencode/bin/opencode`; override via
  the `opencodeBinaryPath` setting).
- LLM profile forwarding defaults ON — Psycheros writes the selected profile
  into each sandbox's `opencode.json` and passes the API key via env var. Turn
  OFF in Settings > Workspace to use OpenCode's own auth instead.
- Entity name comes from `general-settings.json` (single source of truth, same
  name as everywhere else) via `readWorkspaceEntityName()`. The standing context
  block lives in `workspace-settings.json`.

### OpenCode 1 and 2

OpenCode 2.0 changed the command line a session is spawned with. The workspace
reads the installed binary's major version before each session
(`openCodeMajorVersion`, asked afresh on each use of the tool; otherwise
remembered per binary) and spawns accordingly (`openCodeRunBase`):

- **1** is told its directory with `--dir`. **2** has no such flag — the
  process's working directory is the project — so every spawn starts in the
  sandbox (`invokeOpenCode`'s `cwd`). A spawn site that inherits the daemon's
  directory does not fail on 2; the session just runs in the wrong folder.
- **2** hands `run` to a background service when one is running (the terminal
  interface, or `opencode service start`). That process is outside the OS
  sandbox and beyond the cancel signal, so 2 is always given `--standalone`: a
  private server that is a child of the client, inside the wrapper. 1 rejects
  the flag.
- A custom provider needs its package named on 2 — `npm` in `opencode.json`, the
  1 key, which 2 reads as its `package`. 1 fell back to it. Without it every run
  fails with "Unsupported package".
- 2 downloads its helper binaries (ripgrep) into `~/.cache/opencode` on first
  use. Both sandbox wrappers allow that directory; hidden, every session
  downloaded ripgrep again.
- `step_finish` carries no `total` on 2; a run's tokens are its parts added up.

The rest is the same on both: the `--format json` event stream, `--session`,
`--continue`, `--model`, `--agent`, the 1-shaped `opencode.json` (2 translates
it in memory — `bash` becomes `shell`, `write` becomes `edit`), and the agent
file's frontmatter.

`curl -fsSL https://opencode.ai/install | bash` installs 1 and refuses 2; 2's
installer is `https://opencode.ai/v2/install` (same `~/.opencode/bin`), or npm's
`@opencode/cli`. The two share their config and data locations, and 2 migrates
the session database — one per machine.

## UI

- The state sub-bar's segment and the action drawer's Workspace row
  (`renderStateSubBar` / `renderActionDrawerRows` in psycheros.js) are the entry
  points; both open the session list (`openWorkspaceList` in workspace.js). The
  segment reads `Workspace Active` / `Workspace (N)` while sessions run, and
  swaps in what the user most needs to know: `Workspace needs input` (warning
  colour) while a question or a write approval waits, `Workspace stalled`
  (warning, slow pulse) while a session has gone quiet, and — for a few seconds
  after a background session ends, even with nothing else active —
  `Workspace done` / `Workspace failed`. All of it rides
  `/api/workspace/status`; workspace.js dispatches `psycheros:workspace-changed`
  (and `psycheros:workspace-finished`) so the sub-bar doesn't wait for its poll.
  A suspended session still counts as active. Pinned projects keep nothing on
  screen — pin management lives in Settings > Workspace.
- The session list is the way back to a request whose toast is gone: pending
  questions, then pending approvals, then the sessions — a click brings the
  toast back. An approval toast whose event was missed (EventSource doesn't
  replay) is also restored by the poll.
- Settings > Workspace has two tabs (General / Sessions; switcher in
  workspace.js per the HTMX-survival rule). Sessions tab manages retention pins:
  pinned sessions (Unpin/Open) + recent finished sessions (Pin). The entity pins
  via the `pin`/`unpin` workspace actions; the `pinned` flag exempts a session's
  sandbox from retention.
- `export_project` copies finished artifacts out of sandboxes to the projects
  folder (`projectsPath` setting, default `~/Projects` per-OS). Approval-toast
  gated, copy-not-move, refuses to overwrite existing names,
  traversal-contained. Shares `findArtifactSource` with propose_install.
- Toasts render above the chat bar (mobile-first), never top-right.

## Shared OpenCode runtime

Sandbox dirs share ONE OpenCode runtime: `opencode-runtime.ts` keeps a single
node_modules at `<workspaceRoot>/.opencode-runtime/` (promoted from the newest
terminal sandbox at daemon start) and symlinks it into every sandbox — without
it, each sandbox bootstraps its own ~63MB copy. The runtime dir is rw-bound into
bwrap/seatbelt so OpenCode can still install plugin updates; it lives outside
session dirs so retention never follows the symlink. Running/suspended/pinned
sessions keep their real copies.

## Retention

Nightly retention (`workspace.sandbox-retention`, 04:17 via the durable
scheduler) deletes dirs for terminal sessions older than `sandboxRetentionDays`
(default 7, 0 disables; Settings > Workspace). Retention also deletes the
session's conversation (cascading the workspace_sessions row and the
engaged-turn messages — the scratchpad is ephemeral by design) and sweeps orphan
workspace conversations whose session row is already gone. The handler only
deletes inside the workspace root — a corrupted `sandbox_path` can never become
an arbitrary delete.
