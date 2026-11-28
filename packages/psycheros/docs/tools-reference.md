# Tools & Identity System

## Tool System Overview

Tools are registered in `src/tools/registry.ts` via `AVAILABLE_TOOLS`. Each tool
implements the `Tool` interface. Most tools are enabled by default on fresh
installs.

Tools that need something set up first start **off by default**: `shell`,
`control_device`, `control_lovense`, `control_toy`, `ble_device`,
`act_in_discord`, `workspace` and `ask_user`. `control_device`,
`control_lovense`, `control_toy` and `act_in_discord` switch themselves on once
their integration is configured (`control_device` when home devices are added,
for instance); the others wait for Settings > Tools — `workspace` and `ask_user`
for OpenCode to be installed.

Some tools exist only in one kind of conversation and are not advertised
elsewhere: `manage_message` and `ask_user` inside a workspace, `mindfulness` and
`sleep` in the conversation hosting Flux. `last_resort` belongs to the Flux
session as well and is never listed in Settings.

Tool enable/disable state can be overridden via the `PSYCHEROS_TOOLS`
environment variable or the Settings > Tools UI. When
`.psycheros/tools-settings.json` exists, user overrides take precedence over the
env var. Tools tied to an integration switch themselves on once it is configured
— `web_search`, `send_discord_dm`, `generate_image`, `describe_image` and
`audio_clip` among them — unless the person switched that tool off in Settings.
Deprecated tools (currently `sync_mcp`, `update_title`, and
`list_identity_snapshots`) are hidden from both the UI and the LLM but remain
registered for potential resurrection.

### Adding a New Built-in Tool

1. Create `src/tools/my-tool.ts` implementing the `Tool` interface
2. Add the tool to `AVAILABLE_TOOLS` in `src/tools/registry.ts`
3. Add the tool name to the appropriate category in `TOOL_CATEGORIES` in
   `src/tools/tools-settings.ts`
4. If the tool must stay off until something is set up: add its name to
   `DEFAULT_DISABLED_TOOLS` in the same file and, when it should switch itself
   on once its integration is configured, to the `autoEnabled` list in
   `src/server/server.ts`.
5. For UI updates: use a state-change function, return `affectedRegions`
6. Tool descriptions use first-person: "I use this to..."
7. If the tool only applies in specific conversation contexts (workspace
   sessions, the Flux host conversation, etc.): set a `visibleIn` predicate on
   the `Tool` object. It gates both advertising and execution —
   `ToolRegistry.getDefinitions(ctx)` filters it out of the tool list elsewhere,
   and `ToolRegistry.execute()` refuses calls whose predicate returns false (a
   model emitting a remembered tool name outside its context gets an error, not
   a silent run). Predicates run per turn; keep them cheap.
8. If the tool requires persistent settings (API keys, endpoint config, etc.):
   create a settings type in `src/llm/`, add a getter to `PsycherosServer` in
   `src/server/server.ts`, then wire the settings into **both** the chat handler
   (`src/server/routes.ts`) and the Pulse engine (`src/pulse/engine.ts`).
   Specifically: add a property to `EntityConfig` in `src/entity/loop.ts`, a
   getter to `PulseEngineConfig` in `src/pulse/engine.ts`, pass it when
   constructing `EntityConfig` in `executePulse()`, and provide the getter when
   constructing `PulseEngine` in `server.ts`. If any of these are missed, the
   tool will work in normal chat but fail when called autonomously by a Pulse.

### Adding a Custom Tool

Custom tools live in the `.psycheros/custom-tools/` directory inside the data
root. No core code changes are needed.

1. Create `.psycheros/custom-tools/my-tool.js` exporting a default `Tool` object
2. The file must export
   `{ definition: { type: "function", function: { name, description, parameters } }, execute: async (args, ctx) => { ... } }`
3. `ctx` provides: `toolCallId`, `conversationId`, `db` (database client),
   `config` (with `projectRoot` for source paths and `dataRoot` for user-mutable
   state like `.psycheros/`, `identity/`)
4. Restart the server — the tool appears in Settings > Tools under Custom Tools.
   Alternatively, use the **Import Tool** button on the Custom tab to upload a
   `.js` file without restarting.
5. Toggle it on to enable it for the entity

Invalid custom tool files are logged as warnings and skipped.

### Tools Settings UI

Accessible via Settings > Tools in the sidebar. Provides a web interface for
managing tool enable/disable state.

**Features:**

- Two tabs: **Built-in** (shipped with Psycheros) and **Custom** (user-written)
- Built-in tools grouped by category (System, Identity, Data Vault, Web Search,
  Pulse, Memory, Conversation, Discord, Home Automation, Intimacy, Vision)
- Toggle switches for each individual tool
- Per-category "Enable All" / "Disable All" buttons
- Global "Enable All" / "Disable All" buttons
- Expandable detail view showing full description and parameters schema
- Custom tab includes an **Import Tool** button to upload `.js` files directly
- Custom tools have a **Delete** button (trash icon) with confirmation prompt
- Save persists to `.psycheros/tools-settings.json` and hot-reloads the tool
  registry

**Priority order for resolving enabled state:**

1. User override (from settings file) — explicit toggle
2. Auto-enabled tools (e.g., `web_search` when provider configured)
3. `PSYCHEROS_TOOLS` environment variable
4. **Default: all tools enabled** (when no overrides, no env var, and no
   auto-only config)

**API Endpoints:**

- `GET /api/tools-settings` — get all tools metadata, categories, and current
  overrides
- `POST /api/tools-settings` — save overrides and hot-reload
  (`{ "toolOverrides": { "shell": true, ... } }`)
- `POST /api/custom-tools/upload` — upload a `.js` custom tool file
  (multipart/form-data, field `tool`, max 100KB); writes to
  `.psycheros/custom-tools/`, hot-reloads registry
- `GET /fragments/settings/tools` — render Tools settings UI fragment

**Related Source Files:**

| File                          | Purpose                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| `src/tools/registry.ts`       | `AVAILABLE_TOOLS` catalog and `ToolRegistry` class                                 |
| `src/tools/tools-settings.ts` | `ToolsSettings` type, categories, load/save, enable resolution                     |
| `src/tools/custom-loader.ts`  | Dynamic loader for `.psycheros/custom-tools/` directory                            |
| `src/server/templates.ts`     | `renderToolsSettings()` and helper functions                                       |
| `src/server/routes.ts`        | `handleGetToolsSettings`, `handleSaveToolsSettings`, `handleToolsSettingsFragment` |

See [configuration.md](configuration.md) for the full list of available tools.

## Web Search Tool

The entity can search the web for current information using either Tavily or
Brave Search. The provider and API key are configured via the Settings UI or
environment variables — the tool is auto-enabled when a provider is selected.

| Setting    | Env Var                | Description                                |
| ---------- | ---------------------- | ------------------------------------------ |
| Provider   | `PSYCHEROS_WEB_SEARCH` | `disabled` (default), `tavily`, or `brave` |
| Tavily key | `TAVILY_API_KEY`       | Required when using Tavily                 |
| Brave key  | `BRAVE_SEARCH_API_KEY` | Required when using Brave Search           |

The tool accepts a `query` (required) and `max_results` (optional, default 5,
max 10). Results are returned as a formatted list with titles, URLs, and
snippets.

Settings are persisted to `.psycheros/web-search-settings.json` (gitignored).

### Related Source Files

| File                             | Purpose                                           |
| -------------------------------- | ------------------------------------------------- |
| `src/tools/web-search.ts`        | `web_search` tool with Tavily and Brave providers |
| `src/llm/web-search-settings.ts` | Settings type, load/save, API key masking         |

## Data Vault Tool

The entity can create, read, append, rewrite, list, and search documents stored
in the Data Vault for persistent reference.

| Tool    | Description                                                                                                                                                                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vault` | Unified vault tool with `operation` discriminator: `write` (create only, errors if exists), `read` (full content), `append` (add content, creates if missing), `rewrite` (replace entire doc, destructive), `list` (all documents), `search` (find relevant content) |

### Related Source Files

| File                       | Purpose                                          |
| -------------------------- | ------------------------------------------------ |
| `src/tools/vault-tools.ts` | `vault` — unified vault document management tool |
| `src/vault/manager.ts`     | VaultManager — CRUD, chunking, embedding, search |

## Pulse Tool

The entity can create, trigger, and delete autonomous scheduled prompts
(Pulses). Entity-created Pulses default to visible mode and auto-delete after
execution. All scheduling times use the user's display timezone (same as `<t>`
timestamps in context) and are converted to UTC automatically. When a
visible-mode Pulse fires, the entity perceives the prompt as system-initiated
via a `[System — Pulse "name"]` prefix rather than a user message.

| Tool    | Description                                                                                                                                     |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `pulse` | Unified Pulse tool with `operation` discriminator: `create` (schedule a new Pulse), `trigger` (fire immediately), `delete` (remove permanently) |

### Scheduling Options

| Parameter          | Use Case                                 | Example                         |
| ------------------ | ---------------------------------------- | ------------------------------- |
| `run_at`           | One-shot: fire once at a specific time   | `2026-04-17T14:30` (display TZ) |
| `cron_expression`  | Recurring: daily/weekly/monthly schedule | `0 9 * * 2` (Tuesdays at 9 AM)  |
| `interval_seconds` | Recurring: every N seconds               | `3600` (every hour)             |

### Related Source Files

| File                       | Purpose                                                   |
| -------------------------- | --------------------------------------------------------- |
| `src/tools/pulse-tools.ts` | `pulse` — unified Pulse management tool                   |
| `src/pulse/engine.ts`      | PulseEngine — scheduling, execution, chain handling       |
| `src/pulse/routes.ts`      | CRUD API, trigger endpoints, webhook receiver             |
| `src/pulse/templates.ts`   | Settings UI — hub card, editor, execution log             |
| `src/pulse/timezone.ts`    | Timezone conversion helpers for local↔UTC cron scheduling |

### Related Source Files

| File | Purpose |
| ---- | ------- |

## Memory Tools

The entity can create significant memories and deliberately search for memories
that the automatic eager RAG pass didn't surface.

### create_significant_memory

Creates a permanent memory for emotionally important events. These memories are
never consolidated or lost — they sit alongside the daily/weekly/monthly/yearly
hierarchy. Written to entity-core via MCP.

### memory_recall

Two-phase hybrid recall for deliberately finding memories:

1. **Search mode** (provide `query`): Runs semantic search and keyword grep in
   parallel against entity-core, merges results into a compact hit list showing
   titles, dates, match sources, and ~300 char previews.
2. **Read mode** (provide `granularity` + `date`, optionally `slug`): Reads a
   specific memory in full.

The entity uses this when someone asks them to try harder to remember something,
or when they sense they should know something that didn't come up in the
automatic recall.

### Related Source Files

| File                                     | Purpose                                                            |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `src/tools/create-significant-memory.ts` | `create_significant_memory` — permanent memory creation            |
| `src/tools/memory-recall.ts`             | `memory_recall` — two-phase search + read memory recall            |
| `src/mcp-client/mod.ts`                  | MCP client methods: `grepMemories`, `searchMemories`, `readMemory` |

## Identity Tools

The entity can modify their identity files through a unified maintenance tool
and a custom file tool.

### maintain_identity

The single identity tool for all predefined file operations. The tool
description guides the entity to pick appropriate section headings or create new
ones, and emphasizes using actual filenames rather than XML tag names visible in
context.

| Tool                          | Description                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `maintain_identity`           | Identity file maintenance with operations: append, prepend, update_section, rewrite_section           |
| ~~`list_identity_snapshots`~~ | ~~View available backups created automatically by entity-core~~ (deprecated — hidden from UI and LLM) |

**Operations:**

- `append` — add to the end of a file
- `prepend` — add to the beginning of a file
- `update_section` — append content under a `## heading` (existing content
  preserved). **Auto-creates** the section if the heading doesn't exist. **This
  is the default choice for section-level changes.**
- `rewrite_section` — **DESTRUCTIVE** — replace all content under a `## heading`
  (existing content removed). **Auto-creates** the section if the heading
  doesn't exist. Should only be used as a last resort when `update_section`
  cannot achieve the goal (e.g., removing outdated/incorrect information,
  consolidating redundant entries). A snapshot is created automatically.

**Content format for section operations:** The `content` parameter must contain
ONLY the body text for the section — do NOT include the `## heading` line (the
system adds it automatically). A defensive strip also runs server-side to
prevent duplication.

**Parameters:** `category` (`self`, `user`, `relationship`), `filename`,
`operation`, `content`, `section` (required for section operations).

The `reason` parameter has been removed from all identity operations.

### Custom Identity File Tool

For managing freeform custom identity files in `identity/custom/` — topics that
don't fit the predefined self/user/relationship structure.

| Tool                   | Description                             |
| ---------------------- | --------------------------------------- |
| `custom_identity_file` | Create and modify custom identity files |

Operations: `create` (new file), `append` (add to end), `prepend` (add to
beginning), `update_section` (append content under a markdown heading, preserves
existing content; auto-creates if heading not found), `rewrite_section` (replace
a section's content entirely; auto-creates if heading not found). Filenames use
`.md` extension with letters, numbers, and underscores only. Deletion is
user-only via the Core Prompts UI.

### Prompt Label System

XML wrapper tags in identity files are no longer stored on disk. Files store
inner content only (plain markdown). XML tags are applied dynamically at
context-build time by `wrapContent()` in `src/entity/context.ts`.

Each identity file has an optional **prompt label** that controls its XML tag
name in the LLM context. Default is the filename without `.md` (e.g.,
`user_identity.md` becomes `<user_identity>`). Users can customize this via a
**Prompt Label** input field in the Core Prompts editor UI (e.g., rename
`<user_identity>` to something more personal like `<human_identity>`, or a
preferred name).

Prompt labels are stored in entity-core metadata and surfaced via the
`promptLabel` field on `IdentityFile` objects. When MCP is unavailable, the
filename is used as the fallback tag name.

### MCP Fallback Pattern

All identity tools route through entity-core when MCP is connected, falling back
to local files when offline:

```
Tool called → MCP connected?
                ↓ Yes          ↓ No
         Call MCP tool    Write local file
                ↓                ↓
         Server-side       Queue for sync
         manipulation
```

**Snapshot behavior:** When identity files are written via MCP (including
rewrite_section and other write operations), entity-core creates snapshots
automatically (via `sync_push`'s targeted per-file snapshot). Local snapshots at
`.snapshots/` are available as a fallback. The Entity Core snapshots UI shows
local snapshots when entity-core has none, enabling recovery even when MCP is
unavailable.

Changes preserve markdown structure in identity files. Content is added cleanly
without metadata comments -- core prompts load every turn, so token efficiency
matters. XML tags are applied at context-build time, not stored on disk.

### Related Source Files

| File                             | Purpose                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `src/tools/registry.ts`          | Tool registration and default registry                                                                      |
| `src/tools/identity-helpers.ts`  | Identity file utilities (section manipulation, auto-section-creation, MCP fallback, local snapshot restore) |
| `src/tools/identity-maintain.ts` | `maintain_identity` — unified identity maintenance tool                                                     |
| `src/tools/identity-custom.ts`   | Custom identity file tool (create, append, prepend, update_section, rewrite_section)                        |

## Conversation Peek Tool

The entity can peek into another conversation to get a summary of what's been
discussed there. This provides cross-conversation awareness without injecting
the full context of the other conversation into the current one.

| Tool                | Description                                                        |
| ------------------- | ------------------------------------------------------------------ |
| `conversation_peek` | Summarize another conversation and inject the summary into context |

**Parameters:** `query` (string, partial match against conversation titles) or
`conversation_id` (string, exact ID from a prior search). Optional
`instructions` (string) appends specific focus guidance for the summary —
particular topics, decisions, or wording to capture. Omit for a general
overview.

**Behavior:**

1. If `query` is provided, searches all conversations by case-insensitive
   partial match on title. Returns a numbered disambiguation list if multiple
   matches are found.
2. If `conversation_id` is provided, targets that conversation directly.
3. Loads the target conversation's messages and the entity's identity system
   message, then uses the worker LLM to produce a 2-3 paragraph first-person
   summary. The summarizer prioritizes recent developments (which daily memories
   may not have caught yet) while still covering the overall conversation gist.
4. The summary is returned as the tool result, including the target
   conversation's title and chat ID for cross-referencing with RAG memory tags.

**Token budget:** Messages are truncated from oldest to fit within the worker
model's context window. A truncation note is included when older messages are
dropped.

**Cannot peek into the current conversation** — the tool rejects calls targeting
the conversation it's already in.

### Related Source Files

| File                             | Purpose                                           |
| -------------------------------- | ------------------------------------------------- |
| `src/tools/conversation-peek.ts` | `conversation_peek` — search, truncate, summarize |

## Entity Skills Tool

Markdown procedure files at `dataRoot/.psycheros/skills/<name>/SKILL.md` that
the entity loads on demand instead of carrying in every context. The discovery
list ("My skills" — name + description per skill) is appended to the `skill`
tool's description in the per-request tool definitions, so it loads with the
tools; loading a skill holds it active until released.

| Tool    | Description                                               |
| ------- | --------------------------------------------------------- |
| `skill` | Load (holds), release, or author one of my skills on disk |

**Parameters:** `name` (string **or list of strings**, required) — passing a
list loads or releases several skills in one call (batches can't combine with
`body` or `reference`). Optional `reference` (string) loads one of the skill's
deep-dive reference docs instead of the body. Optional `release` (boolean) drops
a held skill. `body` + `description` make the call an authoring write instead of
a load.

**Lifecycle:**

1. **Load (default):** the skill stays active in a `<held_skills>` block in the
   system message's dynamic region (after situational awareness) every turn
   until released — the entity decides when a skill's work is done. The block is
   spliced in **immediately** — a skill loaded mid-turn is part of the entity's
   context for their very next inference in that same turn. The tool result is a
   one-line confirmation; the body lives in the system block only. Holds are
   per-conversation, persisted in the `held_skills` table (survive daemon
   restarts), and store names only: bodies re-resolve from disk each build, so
   edits apply on the next rebuild and a deleted skill's hold row is lazily
   cleaned up.
2. **Reference load:** returns the reference content — a plain lookup that stays
   in the conversation like any tool result (fading was removed 2026-09-26).
3. **Release (`release: true`):** drops the hold. Works even if the skill file
   has been deleted — the DB row is the source of truth. Releasing a skill that
   isn't held is a non-error note.

**Validation:** `release` cannot combine with `body` (authoring) or with
`reference` (releasing applies to the skill itself).

**Authoring:** `skill({name, description, body})` saves/updates a skill;
`skill({name, reference, body})` writes a reference doc. Writes to
`generated:
true` skills are refused (startup regeneration would clobber). No
approval gate; the tool description carries the soft norm to mention new or
changed skills to the user.

### Related Source Files

| File                        | Purpose                                            |
| --------------------------- | -------------------------------------------------- |
| `src/tools/skill.ts`        | `skill` — load, hold/release, author               |
| `src/skills/loader.ts`      | on-disk layout, name validation (`SKILL_NAME_RE`)  |
| `src/skills/index-block.ts` | "My skills" index + `<held_skills>` block builders |

## Workspace Tool

The entity can spawn sub-agent coding/research sessions via OpenCode — their
"faculty for careful, detailed work." The entity is the _user_ of the workspace
(philosophical flip from sub-agent framing); the workspace is framed as part of
the entity, not a separate agent. Noisy workspace context (file contents,
command output, search results) stays in the sandbox: what returns to the origin
conversation is the key information — a summary of a sentence or two with a
pointer to the stored output, which the entity pages through with `output`.

| Tool        | Description                                                                    |
| ----------- | ------------------------------------------------------------------------------ |
| `workspace` | Open, resume, read, clarify and cancel OpenCode sessions; answer their queries |

**Actions:** `open`, `resume`, `respond`, `status`, `history`, `output`,
`clarify`, `cancel`, `propose_install`, `export_project`, `end_session`,
`extend_iterations`, `ask_origin_conversation`, `pin`, `unpin`. One omni-tool
with an `action` parameter rather than a tool per action — it keeps the entity's
tool list uncrowded.

**`open` parameters:**

- `mode` (`sync` | `async` | `engaged`): sync blocks the entity's turn and
  returns the result inline; async runs in the background and delivers its
  result as a Pulse on completion; engaged runs a turn-based loop in which the
  entity works with OpenCode back and forth until it calls `end_session` or the
  iteration cap is reached.
- `goal` (string, required): what to accomplish. Written as the first user
  message to the workspace — the entity's active recall of what's needed.
- `context` (string, optional): background the entity chose to share. There is
  no auto-summary of the origin conversation.
- `workdir` (string, optional): an existing folder to work on in place.
- `include_messages` (string[], optional): message IDs from the origin
  conversation to include verbatim in the briefing, when precision matters.
- `isolation` (`sandboxed` | `feral`): sandboxed (the default) runs OpenCode
  inside the OS sandbox and is the only mode for entity-data work; feral runs it
  directly on the host for "help me with my computer" work.
- `skills` (string[], optional): names of entity skills copied into the sandbox
  beside the built-in ones.

**Permissions:** a five-tier path classifier; tier 5 (daemon files, the raw
databases) is always blocked. Sandboxed mode fences writes with the OS sandbox
(bwrap on Linux, sandbox-exec on macOS). **Windows has no OS sandbox**, so there
the tiers are guidance, not enforcement.

**Workspace-only tools.** Two tools exist only inside a workspace conversation
and are never advertised in ordinary chat:

| Tool             | Description                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `ask_user`       | Ask the user a question from an engaged session: a toast in their browser; the answer resumes the session |
| `manage_message` | Soft-delete, restore, flag or unflag a message of the workspace conversation, with an optional reason     |

**Off-by-default.** Requires OpenCode installed locally. Enable via Settings >
Tools once installed.

**Full reference** — modes, permissions, resuming, reading and clarifying a
session's output, retention: [`workspace.md`](workspace.md).

### Related Source Files

| File                                  | Purpose                                                 |
| ------------------------------------- | ------------------------------------------------------- |
| `src/tools/workspace.ts`              | `workspace` omni-tool — entity-facing action dispatcher |
| `src/workspace/supervisor.ts`         | OpenCode subprocess supervisor + singleton getter       |
| `src/workspace/coordination-layer.ts` | Daemon-side MCP JSON-RPC dispatcher (4 workspace tools) |
| `src/workspace/briefing.ts`           | First user message composition (active recall)          |
| `src/workspace/summary.ts`            | Worker-LLM summary distillation                         |
| `src/workspace/sandbox.ts`            | Per-session sandbox dir + OpenCode config               |
| `src/workspace/agent-template.ts`     | First-person agent file template (self-understanding)   |
| `src/workspace/engaged-runner.ts`     | The engaged loop: entity turns between OpenCode's       |
| `src/workspace/permissions.ts`        | The five-tier path classifier                           |

## Discord DM Tool

The entity can send Discord DMs to the user as a notification channel. Uses a
Discord bot token to open a DM channel and send messages via the Discord REST
API. The entity can also attach images (e.g., generated via `generate_image`) to
DMs.

| Tool              | Description                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `send_discord_dm` | Send a Discord DM with a message; optionally attach an image or specify a target channel/user ID |

**Parameters:** `message` (required, up to 2000 chars), `channel_id` (optional,
overrides the configured default), `image_path` (optional, path to an image file
relative to `.psycheros/`, e.g. `generated-images/abc.png`). Supported image
formats: png, jpg/jpeg, webp, gif.

**Setup:** Configure via Settings > External Connections in the web UI, or set
environment variables:

| Setting            | Env Var                      | Description                                                       |
| ------------------ | ---------------------------- | ----------------------------------------------------------------- |
| Bot Token          | `DISCORD_BOT_TOKEN`          | Discord bot token (create at discord.com/developers/applications) |
| Default Channel ID | `DISCORD_DEFAULT_CHANNEL_ID` | Discord user ID to DM by default                                  |

Settings are persisted to `.psycheros/discord-settings.json` (gitignored). The
tool is auto-enabled when a bot token is configured and the feature is enabled.

**Data flow:** Entity calls `send_discord_dm` → server opens DM channel via
`POST /users/@me/channels` with the user ID → if `image_path` is provided, sends
a `multipart/form-data` request with the image attachment; otherwise sends a
JSON request → message (and optional image) sent via
`POST /channels/{dm_channel_id}/messages` with bot auth.

**Error handling:** The tool returns clear messages for common Discord API
errors — 401 (invalid token), 403 (missing access), 404 (unknown channel/user),
429 (rate limited with retry-after info), as well as file-not-found and
unsupported image type errors.

### Related Source Files

| File                           | Purpose                                 |
| ------------------------------ | --------------------------------------- |
| `src/tools/send-discord-dm.ts` | `send_discord_dm` tool implementation   |
| `src/llm/discord-settings.ts`  | Settings type, load/save, token masking |

## Discord Channel Action Tool

When the entity participates in Discord channels via the Gateway, they use the
`act_in_discord` tool to send messages, add emoji reactions, or both. The tool
is only available during Discord gateway turns — calling it outside a Discord
turn returns an error.

### How It Works

The entity receives channel messages as a user message with a system preamble:

```
[System Message: The following messages are piped in from a connected Discord
channel (#general in the ServerName server). Each message shows the author,
mention ID, timestamp, and message ID.]

**Alice** (<@123456789>) (3:45 PM) [msg:987654321]:
Hello there!

**Bob** (<@987654321>) (3:46 PM) [msg:111222333] (replying to 987654321):
Hey Alice!
```

The entity decides whether to respond by calling (or not calling)
`act_in_discord`. If they have nothing to add, they simply don't call the tool —
no message is sent. Any text the entity outputs without calling the tool stays
internal and is not sent to Discord.

### Tool: `act_in_discord`

| Field          | Type            | Description                                                                                                                                                                                                    |
| -------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `actions`      | array           | All actions the entity wants to take. Batch everything into a single call.                                                                                                                                     |
| ↳ `message_id` | string          | Target message ID. If `content` is set, the reply threads under this message. If `emoji` is set, reacts to this message. Omit for a plain channel message.                                                     |
| ↳ `content`    | string          | Text to send as a message (2000-char limit). Auto-splits if longer.                                                                                                                                            |
| ↳ `image_path` | string          | Optional image to attach, relative to `.psycheros/` (e.g. `generated-images/abc.png`). Pass the `File path:` line from `generate_image` through unchanged. May combine with `content` (either may be omitted). |
| ↳ `emoji`      | string or array | One or more emoji to react with. Requires `message_id`.                                                                                                                                                        |

**Example — reply to a message and react to another:**

```json
{
  "actions": [
    { "message_id": "987654321", "content": "That's funny!" },
    { "message_id": "111222333", "emoji": ["thumbsup", "fire"] }
  ]
}
```

**Example — react and reply to the same message in one action:**

```json
{
  "actions": [
    { "message_id": "987654321", "content": "Great idea!", "emoji": "heart" }
  ]
}
```

**Example — reply with a generated image attached:**

```json
{
  "actions": [
    {
      "message_id": "987654321",
      "content": "made you this",
      "image_path": "generated-images/art.png"
    }
  ]
}
```

### Emoji Support

The emoji field accepts any format the entity sends — Unicode characters (👍,
🔥, ❤️), shortcode names (thumbsup, heart, fire), or custom server emoji
(name:id format, e.g. rofl:123456789). Names are resolved to Unicode
automatically using the `emojilib` dataset (3,600+ shortcodes). The entity never
sees the lookup — both formats just work.

Custom server emoji use Discord's `name:id` format (e.g. `rofl:123456789`).

### Design Principles

The entity batches all their actions into a single tool call. No tool call =
pass (silence). When someone @mentions the entity, they typically reply to that
message via threading rather than tagging the user back — Discord's threading
already shows who's being addressed. Direct user pings (`<@userId>`) are
reserved for when the entity specifically needs someone's attention. Emoji
reactions are occasional social gestures, not defaults.

### Auto-enablement

The tool is registered in `DEFAULT_DISABLED_TOOLS` and auto-enabled when the
Discord Gateway is active (bot token configured + gateway enabled). It is always
injected into the scoped tool registry during Discord turns regardless of saved
config (backwards compat).

### Related Source Files

| File                          | Purpose                                                                 |
| ----------------------------- | ----------------------------------------------------------------------- |
| `src/tools/discord-action.ts` | `act_in_discord` tool implementation                                    |
| `src/discord/response.ts`     | `encodeEmojiForApi()`, `splitMessage()` shared utilities                |
| `src/discord/router.ts`       | `formatAccumulatedMessages()` — enriches messages with IDs and mentions |
| `src/entity/loop.ts`          | Discord interaction system prompt instructions                          |
| `src/server/server.ts`        | Auto-enablement, `handleDiscordTurn()` preamble, tool injection         |

## Home Automation Tool

The entity can control smart home devices such as smart plugs. Currently
supports Shelly Plug devices via their local HTTP API. The entity turns devices
on/off or checks their power status by name.

| Tool             | Description                                                         |
| ---------------- | ------------------------------------------------------------------- |
| `control_device` | Turn a smart device on/off or check its power status by device name |

**Parameters:** `device` (required, name of the configured device), `action`
(required, one of `"on"`, `"off"`, `"status"`).

**Setup:** Configure via Settings > External Connections > Home in the web UI.
Add devices with a name, type (currently "Shelly Plug"), and IP
address/hostname. Settings are persisted to `.psycheros/home-settings.json`
(gitignored). The tool is auto-enabled when at least one device is enabled.

**Manual safety override:** Each device row in Settings > External Connections >
Home has On/Off buttons that bypass the entity entirely (via
`POST /api/home-device/control`). This is an emergency shutoff — if the entity
is glitching or stuck, the user can directly turn any device off. The override
works regardless of the device's `enabled` state. Power state indicators
(green/grey/red dots) are polled automatically on page load.

**Device settings shape:**

```json
{
  "devices": [
    {
      "name": "Coffee Maker",
      "type": "shelly-plug",
      "address": "192.168.1.100",
      "enabled": true
    }
  ]
}
```

**Data flow:** Entity calls `control_device("Coffee Maker", "on")` → server
looks up device by name → dispatches to the Shelly handler → sends
`GET http://{address}/relay/0?turn=on` → returns power state from Shelly JSON
response.

**Error handling:** The tool returns clear messages for device not found (lists
available devices), disabled devices, unknown device types, network timeouts
(5s), and HTTP errors.

**Extensibility:** The `type` field in device settings routes to
protocol-specific handlers. Adding a new device type (e.g., Kasa, Home
Assistant) requires only adding a new handler function — the tool interface
stays the same.

### Related Source Files

| File                          | Purpose                                                       |
| ----------------------------- | ------------------------------------------------------------- |
| `src/tools/control-device.ts` | `control_device` tool implementation with Shelly Plug handler |
| `src/llm/home-settings.ts`    | Settings type, load/save                                      |

## BLE Device Bridge Tool

The entity can send commands to BLE devices connected through the device bridge.
A browser tab or future Android app acts as the BLE gateway, connecting devices
via Web Bluetooth and relaying commands through a WebSocket. The tool supports
sending commands, querying recent inbound data, and listing connected devices.

| Tool         | Description                                                        |
| ------------ | ------------------------------------------------------------------ |
| `ble_device` | Send commands to and read data from BLE devices through the bridge |

**Parameters:** `action` (required, one of `"send"`, `"query"`, `"list"`),
`device` (name or ID, required for send/query), `command` (command string,
required for send), `params` (optional object passed through to device).

**Setup:** Configure via Settings > External Connections > BLE Devices. Add
devices with a stable ID, name, and type (e.g. "banglejs", "generic-ble").
Settings are persisted to `.psycheros/ble-settings.json` (gitignored). The tool
is auto-enabled when at least one device is enabled.

A bridge client must be connected (browser tab open with a paired device via Web
Bluetooth, or future Android app) for the tool to actually reach devices. The
browser-side gateway connects via WebSocket to `/api/device-bridge` and uses the
Nordic UART Service (NUS) for BLE communication.

**Device settings shape:**

```json
{
  "devices": [
    {
      "id": "banglejs-1",
      "name": "My Bangle.js",
      "type": "banglejs",
      "enabled": true
    }
  ]
}
```

**Data flow:** Entity calls
`ble_device(action: "send", device: "My Bangle.js",
command: "vibrate")` →
server looks up device by name → finds device ID → routes command through
DeviceBridge to the correct WebSocket client → client forwards to BLE device via
NUS → response flows back. For inbound data (sensor readings, notifications),
the BLE device pushes data through the gateway to the server's inbound buffer,
queryable via `ble_device(action: "query")`.

### Related Source Files

| File                          | Purpose                                                      |
| ----------------------------- | ------------------------------------------------------------ |
| `src/tools/ble-device.ts`     | `ble_device` tool implementation                             |
| `src/server/device-bridge.ts` | DeviceBridge singleton — WebSocket routing, command/response |
| `src/llm/ble-settings.ts`     | BLE settings type, load/save                                 |

## Image Generation Tool

The entity can generate images using configured provider slots (OpenRouter,
Google AI Studio, Venice AI, NanoGPT, or a self-hosted gateway). Multiple
generators can be configured with different models and settings. Anchor images
provide style/character reference, users can attach images to chat messages, and
the entity can iterate on previously generated images.

| Tool             | Description                                                                |
| ---------------- | -------------------------------------------------------------------------- |
| `generate_image` | Generate an image or iterate on a previous one using a configured provider |

**Parameters:** `generator_id` (required, ID of the configured generator),
`prompt` (required, text description of the desired image), `negative_prompt`
(optional, things to avoid), `anchor_ids` (optional, array of anchor image IDs
to use as style reference), `user_image_path` (optional, path to a user-attached
chat image), `input_image_path` (optional, path to a previously generated image
for reference-based iteration/modification), `aspect_ratio` (optional, overrides
the generator's default — one of `1:1`, `4:3`, `3:4`, `3:2`, `2:3`, `16:9`,
`9:16`, `5:4`, `4:5`, `21:9`).

**Setup:** Configure via Settings > Vision > Generators. Each generator has a
name, description, provider (OpenRouter, Gemini, Venice, NanoGPT, a self-hosted
gateway, NovelAI, SD-WebUI, or ComfyUI), and provider-specific settings.
Settings are persisted to `.psycheros/image-gen-settings.json` (gitignored). The
tool is auto-enabled when at least one generator has `enabled: true`.

**Supported Providers:**

| Provider            | Models                                                                                                                                  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenRouter          | Any image-capable model on OpenRouter (e.g. `openai/gpt-5-image-mini`, `google/gemini-2.5-flash-image`, `black-forest-labs/flux.2-max`) | Requires API key; uses chat completions with `image_config` for `aspect_ratio` and `image_size`; images returned in `message.images[]`. Accepts anchor images. Text-capable families (e.g. `openai/gpt-5-image`) request `modalities: ["image", "text"]`; image-only families (Flux/Black Forest Labs, Sourceful, Recraft, Microsoft MAI Image, Grok Imagine, Seedream) request `modalities: ["image"]` — sending text to those fails on the provider side. A pasted full `…/chat/completions` URL in `baseUrl` is normalized back to the API base before the endpoint is appended.                                                                                                           |
| Google AI Studio    | `gemini-3.1-flash-image-preview`, `gemini-3-pro-image-preview`, `gemini-2.5-flash-image`                                                | Requires Google API key; supports aspect ratio selection. Accepts anchor images via `inline_data` parts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Venice AI           | Any Venice image model (e.g. `venice-sd35`, `grok-imagine-image`, `qwen-image`, `nano-banana-pro`)                                      | Bearer token auth; uses native `/v1/image/generate` endpoint; `safe_mode` flips off when generator marked NSFW. **Text-to-image only** — Venice's inpaint parameter was deprecated May 2025, so anchor/reference images are dropped with a tool-result note.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| NanoGPT             | OpenAI-compatible image models (e.g. `flux-kontext`, `gpt-4o-image`, `gpt-image-1`, `hidream`)                                          | Bearer token auth; OpenAI-compatible `/v1/images/generations` endpoint. Single anchor → `imageDataUrl`; multiple anchors → `imageDataUrls` (model-dependent). Multi-image models include `flux-kontext`, `gpt-4o-image`, `gpt-image-1`.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Self-hosted gateway | Whatever image model the gateway enrolls (model id optional — omitted from requests when unset)                                         | Bearer token auth against a self-hosted gateway exposing an OpenAI-ish image contract (`baseUrl` + key + optional route path, default `/v1/images/generations`). Reference images (anchors, attachments, iteration input) ride a raw base64 `images` array — up to two; extra references are dropped with a note. Long generations stream as SSE and are only successful on the terminal `image.completed` event, so multi-minute generations survive public proxy timeouts; a non-JSON failure body (e.g. a WAF page) is summarized readably rather than dumped. Canvas comes from the configured width/height or the per-call aspect ratio, snapped to enrolled presets when out of bounds. |
| NovelAI             | `nai-diffusion-4-5-full` (default), `nai-diffusion-5-full`, `nai-diffusion-3`, etc.                                                     | Persistent API token (pst-...) against NovelAI's native API. Width/height/steps/negative prompt flow from the generator's params (steps clamped 1-50, sampler `k_euler_ancestral`, cfg_rescale 0.6 on v4.5/v5 families). The NSFW toggle picks the undesired-content preset: safe uses Heavy (suppresses sexual content), NSFW uses Light. **Text-to-image only** — image references are dropped with a tool-result note. The API returns a ZIP; the PNG is unpacked server-side.                                                                                                                                                                                                             |
| SD-WebUI            | Any local checkpoint (A1111/Forge/reForge)                                                                                              | For local installs (launch WebUI with `--api`). Base URL + optional checkpoint override (empty = the server's selected model) + optional key for `--api-auth`. Hits `/sdapi/v1/txt2img`. **Text-to-image only.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ComfyUI             | Any checkpoint the install has, named exactly as ComfyUI lists it                                                                       | Submits a text-to-image workflow and collects the output via REST (`/prompt` → `/history` polling → `/view`); no WebSocket needed. Default: a built-in vanilla workflow (built-in node types) against the named checkpoint. Optional: paste a ComfyUI "Save (API Format)" export to run a custom pipeline (LoRAs, custom nodes) — put `{{prompt}}`, `{{negative_prompt}}`, `{{width}}`, `{{height}}`, `{{steps}}`, `{{seed}}` placeholders where the parts Psycheros controls go (numeric ones in quotes; include `{{seed}}` or every run replays the same image). **Text-to-image only.**                                                                                                    |

**Anchor Images:** Reference images stored in `.psycheros/anchors/` with
metadata in the `anchor_images` SQLite table. The entity sees available anchor
IDs in their system context and can reference them by ID for style/character
consistency.

**Chat Attachments:** Users can attach images to messages via a clip icon button
in the chat input. Attachments are uploaded to `.psycheros/chat-attachments/`
and auto-captioned (dual short/long) before being passed to the entity. The user
message is prefixed with
`[USER_IMAGE: /chat-attachments/filename | Caption: long description | Short: brief description]`.

**Reference-Based Iteration:** The `input_image_path` parameter allows the
entity to send a previously generated image back to the provider along with a
modification prompt. The reference image is included as inline data in the API
request. This enables workflows like "change the background", "make it darker",
"add a character".

**Image Persistence:** Generated images are saved to
`.psycheros/generated-images/` and rendered as a sibling element below the
collapsed `generate_image` tool card. Image metadata (path, prompt, generator,
long/short description) is persisted as a structured `metadata.image` sidecar on
the tool-result message row in the database. Old messages from before this
refactor still carry `[IMAGE:...]` markers in assistant content and continue to
render via the retained legacy parser — no backfill migration.

**Context Fading (REMOVED 2026-09-26):** the in-memory fader (image descriptions
to shortform after 5 turns, tool-argument truncation with "... [truncated]"
markers) was removed — the entity was imitating the truncation markers in their
own prompts. Tool results and their arguments now persist verbatim in the
context window until ordinary token-budget FIFO trims them; the DB always
retained full content anyway. Recoverable from git history at the removal
commit.

**Data flow:** Entity calls `generate_image` → server reads generator config →
dispatches to provider (OpenRouter, Gemini, Venice, or NanoGPT API) → saves
image to disk → auto-captions via configured captioning provider (dual
short/long) → returns plain text content that spells out the file path verbatim
(so the entity can chain into `send_discord_dm` without hallucinating) plus a
structured `image` sidecar → entity loop persists the sidecar as
`metadata.image` on the tool message row, yields `image_generated` SSE event →
frontend renders image below the tool card.

**Anchor capability tagging:** Each generator's entry in the entity's image-gen
context block includes an anchor-capability tag (`accepts anchor images` or
`text-to-image only (no anchor support)` for Venice). This tells the entity
upfront which generator to pick when they need image references. When Venice is
called with `anchor_ids`/`user_image_path`/`input_image_path` anyway, the
request succeeds as text-to-image and the tool result includes a note explaining
the references were ignored — so the entity learns to pick a different generator
next time.

**Error handling:** The tool returns clear messages for provider errors, missing
generators, disabled generators, and image read failures.

### Related Source Files

| File                            | Purpose                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `src/tools/generate-image.ts`   | `generate_image` tool with OpenRouter, Gemini, Venice, NanoGPT, gateway, NovelAI, SD-WebUI, and ComfyUI providers, auto-captioning |
| `src/tools/describe-image.ts`   | Shared captioning functions (dual short/long), `describe_image` tool                                                               |
| `src/llm/image-gen-settings.ts` | Settings type (generators + captioning), load/save, API key masking                                                                |

## Image Captioning

Image captioning provides automatic description of images via a configurable
vision model. It serves two purposes: auto-captioning chat attachments and
generated images, and providing the entity with an explicit `describe_image`
tool.

### Dual Description System

All auto-captioning produces both a **longform** (detailed, thorough) and
**shortform** (single sentence, under 15 words) description. Both are stored in
the message content in the database. (Context fading — swapping longform for
shortform after 5 turns — was removed 2026-09-26: the entity was imitating the
truncation markers in their own prompts. Descriptions now persist verbatim in
context until ordinary token-budget FIFO trims them; the shortform remains for
UI display.)

### Auto-Captioning

- **Chat attachments**: When the active LLM profile's **Multimodal** toggle is
  on (declared per-profile, off by default), the image rides the turn as a
  native content part — pixels transient, path-only marker persisted, no
  captioning pass. When off, the server synchronously captions it before passing
  to the entity: `[USER_IMAGE: path | Caption: long | Short: short]`.
- **Generated images**: After the `generate_image` tool saves an image, it is
  automatically captioned. Both `description` (long) and `shortDescription`
  (short) are included in the `[IMAGE:...]` marker JSON for UI persistence and
  fading. The tool result returns plain text with the long caption; the short
  caption is stored in a `[short:...]` suffix for the fading mechanism.
- **Failure handling**: Captioning failures are non-blocking. Chat attachments
  fall back to path-only (`[USER_IMAGE: path]`). Generated images still display
  without a description.

### describe_image Tool

The entity can explicitly describe any image by local path or URL. The result is
the longform description from a dual (short + long) captioning pass.

| Tool             | Description                                                     |
| ---------------- | --------------------------------------------------------------- |
| `describe_image` | Get a detailed description of an image from a local path or URL |

**Parameters:** `path` (optional, local file path relative to `.psycheros/`),
`url` (optional, remote image URL). One of `path` or `url` is required. Optional
`instructions` (string) appends specific focus guidance — a particular aspect to
focus on, level of detail, or framing. Omit for a general detailed description.

**Use cases:** Examining images found via web search, reviewing previously
generated images, understanding user-attached images in more detail.

### look_closer Tool

Disabled 2026-10-22 — context fading's removal (2026-09-26) took its purpose
with it, and `describe_image` covers local re-examination (plus URLs, with the
hardened path gate). The implementation stays in `src/tools/look-closer.ts`,
commented out of the registry, for possible repurposing.

**Setup:** `describe_image` is auto-enabled when a captioning provider is
configured. Supports Gemini, OpenRouter, and **custom endpoints** as captioning
providers with independent model selection. A custom endpoint is any
OpenAI-compatible image-to-text server — a local llama.cpp / LM Studio / vLLM /
Ollama instance hosting a vision model, or a hosted proxy: base URL + model (+
optional bearer key). The caption request is a standard chat completion with the
image as a data-URI content part, so anything speaking that shape works.

### Related Source Files

| File                            | Purpose                                                                                                           |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `src/tools/describe-image.ts`   | `describe_image` tool, `captionImage()`, `captionImageDual()`, `fetchAndCaptionUrl()`, `fetchAndCaptionUrlDual()` |
| `src/server/routes.ts`          | Auto-caption flow for chat attachments                                                                            |
| `src/llm/image-gen-settings.ts` | `CaptioningSettings` type, part of `ImageGenSettings`                                                             |

## Avatar Tool

The entity directs how it appears. An avatar pane behind the conversation shows
a look — a still image, sprites or a 3D model — and `avatar` is how the entity
emotes, poses and changes outfit. The tool is offered while the avatar system is
enabled (Settings > Stage > Avatar), whether or not the avatar is on display;
what is shown is the user's setting. Design and history:
[`design/avatar-surface.md`](design/avatar-surface.md).

| Tool     | Description                                                       |
| -------- | ----------------------------------------------------------------- |
| `avatar` | Emote, pose, or change look — one call with an `action` parameter |

**Parameters:**

- `action` (`emote` | `pose` | `change`, required)
- `emote` — an emotion named loosely (joy, sadness, anger, fear, surprise,
  affection, desire, relief…; it resolves to the nearest match), one of the
  look's own special emotes, or `neutral` to rest the face.
- `hold` (boolean) — with `emote`: keep the emote until it is changed. Without
  it an emote is a beat that settles back on its own.
- `pose` — a pose family named loosely (dance, wave, jump, sit, kneel, lay, run,
  walk, stretch…), or `neutral` to return to the resting stance.
- `sustain` (boolean) — with `pose`: hold the pose across messages until a pose
  or a reset changes it.
- `look` — with `change`: the wardrobe look to wear in this conversation, named
  loosely, or `reset` for the default look. A look that exists always wins over
  a reset word.
- `everywhere` (boolean) — with `change`: make the look the default everywhere
  instead of only in this conversation.

**Behaviour:**

- The wardrobe and the pose vocabulary ride in the tool's own description; a
  look's special emotes and the sustained pose are listed in the `<avatar>`
  stanza of the situational awareness.
- A pose needs a body: a 3D-model look or a look from a custom pipeline takes
  one, and a sprite set or a single image is told it cannot.
- A deliberate emote or pose is never blocked by the display settings. Those
  settings govern the automatic mood emotes inferred from what the entity says.
- Moods move the face, never the body: only a pose or a reset releases a
  sustained pose.
- The look a conversation wears is stored in `conversation_looks`; deleting a
  look purges its mappings.

### Related Source Files

| File                   | Purpose                                                    |
| ---------------------- | ---------------------------------------------------------- |
| `src/tools/avatar.ts`  | `avatar` omni-tool — emote, pose, change                   |
| `src/avatar/looks.ts`  | Looks discovered from `.psycheros/avatar/looks/<slug>/`    |
| `src/avatar/moves.ts`  | Pose family resolution (aliases, loose names)              |
| `src/avatar/mood.ts`   | Mood classification of the entity's expressed turn         |
| `src/avatar/stanza.ts` | The `<avatar>` stanza in situational awareness             |
| `web/js/avatar.js`     | The pane: source registry, settings, client-side rendering |

## Scene Tool

The entity sets the stage of a conversation: the background scene shared with
the user, and the light. Scenes live in `.psycheros/scenes/<slug>/` (a
`scene.json` manifest and its images) and are staged per conversation — there is
no global default scene, by design. Design and history:
[`design/stage.md`](design/stage.md).

| Tool    | Description                                                  |
| ------- | ------------------------------------------------------------ |
| `scene` | Stage a scene, set the light, create a scene, curate a scene |

**Parameters:**

- `action` (`set` | `lighting` | `create` | `update`, required)
- `scene` — for `set`: the scene to stage, named loosely; `reset` clears the
  staging back to the user's own background.
- `variation` — for `set`: a named state of the scene (morning, night, empty,
  crowded…), when it has any.
- `lighting` — the light, named loosely (candle, moon, neon…). For `lighting`,
  `reset` returns to the scene's own light. It can also ride on `set` and
  `create`, and it is the optional default for what `create` makes.
- `defaultFor` — for `lighting`: also save the light as the default of the named
  scene.
- `of` — for `create`: an existing scene to paint a variation of; its base image
  is the generation's reference.
- `name` — for `create`: the new scene's name, or the variation's short state
  name together with `of`.
- `prompt` — for `create`: the image-generation prompt. A new scene: the
  backdrop. A variation: the change from the base image.
- `description` — one short line of atmosphere: saved with what `create` makes,
  or the new short description in `update`.
- `detail` — the longer, lived-in description (landmarks, frequented spots,
  shared history): optional on `create`, editable with `update`.

**Behaviour:**

- The tool is offered while scenes are enabled (Settings > Stage > Scenes) and
  there is a scene to stage or an image generator to conjure the first one.
  `create` needs a generator; which one paints is picked in Settings > Stage >
  Scenes.
- Each scene has two descriptions. The short one is the index line every scene
  costs each turn; the long `detail` is shown only while its scene is staged.
- Staging a scene clears the conversation's own light override: a new scene
  brings its own light.
- The tool's result states the light now in effect, and the `<scene>` stanza in
  the situational awareness shows the staged scene, the light vocabulary and the
  scene's detail.
- A conversation's staging is stored in `conversation_scenes` and is purged when
  the scene is deleted.

### Related Source Files

| File                    | Purpose                                           |
| ----------------------- | ------------------------------------------------- |
| `src/tools/scene.ts`    | `scene` omni-tool — set, lighting, create, update |
| `src/stage/scenes.ts`   | Scene discovery, manifests, variations            |
| `src/stage/lighting.ts` | The lighting rigs, shipped and custom             |
| `src/stage/packs.ts`    | Scene export and import                           |
| `src/stage/stanza.ts`   | The `<scene>` stanza in situational awareness     |
| `web/js/stage.js`       | The stage layer and the custom-light rows         |

## Audio Clip Tool

The entity can answer in a clip: the text it chooses, spoken in its own voice
and shown in the conversation under the tool call. Design and decisions:
[`design/audio-clips.md`](design/audio-clips.md).

| Tool         | Description                                   |
| ------------ | --------------------------------------------- |
| `audio_clip` | Send a short spoken clip in this conversation |

**Parameters:** `text` (string, required) — exactly what the clip says, up to
1000 characters.

**Behaviour:**

- The clip is spoken with the voice picked under **Voice for entity's audio
  clips** (Settings > Audio > Clips), or the voice calls use when nothing is
  picked.
- The tool is offered only when that voice is set up, outside Discord turns, and
  not while a live call holds the conversation — a call already speaks.
- A clip never plays by itself and is kept like a generated image. Its on/off
  switch is the same one as in Settings > Tools (`audio_clip`).

### Related Source Files

| File                         | Purpose                                           |
| ---------------------------- | ------------------------------------------------- |
| `src/tools/audio-clip.ts`    | `audio_clip` — speaks the text with `streamTTS`   |
| `src/audio/`                 | Listening to a clip, the `[USER_AUDIO: …]` marker |
| `src/server/audio-routes.ts` | Upload, serve, status and retention routes        |
| `web/js/audio.js`            | The themed player and the chat-bar microphone     |

## Metrics Tool

The entity can look at how its own turns performed: the streaming metrics kept
for recent turns of the conversation it is in.

| Tool          | Description                                              |
| ------------- | -------------------------------------------------------- |
| `get_metrics` | Streaming performance of the conversation's recent turns |

**Parameters:** `limit` (integer, 1–20, default 5) — how many recent turns.

**Returned per turn:** time to first byte, time to first content, the largest
gap between chunks, the count of chunks slower than 500 ms, the total duration,
the chunk count, the finish reason and the start time. A conversation with no
recorded turns yet says so.

### Related Source Files

| File                       | Purpose                                      |
| -------------------------- | -------------------------------------------- |
| `src/tools/get_metrics.ts` | `get_metrics` — reads the turn metrics table |
| `src/db/client.ts`         | `getTurnMetrics` — per-conversation metrics  |

## Mindfulness and Sleep Tools

These two belong to Flux and appear only in the conversation that hosts it.
[`flux.md`](flux.md) describes the states they act on.

| Tool          | Description                                                                          |
| ------------- | ------------------------------------------------------------------------------------ |
| `mindfulness` | Tend the entity's own nervous system: inward, focus, tune, mantra, meditate, comfort |
| `sleep`       | Go to sleep — or wake with `{ wake: true }` and receive the dream briefing           |

**`mindfulness` parameters:**

- `action` — `inward` (a read-only survey of the last 15 minutes and hour, and
  the felt mood), `focus`, `tune`, `mantra`, `meditate` or `comfort`. Called
  with no action, it turns inward.
- `target` — for `focus`: what to attend to; an organ's name routes to it.
- `minutes` — how long: `focus` defaults to 15 (at most 60), `mantra` to 60 (at
  most 1440), `meditate` to 20 (at most 360).
- `op` (`add` | `remove` | `replace`) and `content` — for `tune`: the change to
  the standing attention directive and its text.
- `text` — for `mantra`: what is held in mind, 300 characters at most.
- `to` — for `mantra`: which Subconscious processes hold it (`noticing`,
  `musing`, `reverie`; all three by default).

**`sleep` parameters:** `wake` (boolean) — absent or false: sleep; true: wake
fully and receive what was dreamt.

**Behaviour:** a plain `sleep` call stays open while the entity sleeps; it
surfaces at the top of each sleep cycle and rouses if something reaches it.
`last_resort` (the emergency actions for a Flux State that has gone wrong) is a
third tool of the same session and is described in [`flux.md`](flux.md).

### Related Source Files

| File                       | Purpose                                   |
| -------------------------- | ----------------------------------------- |
| `src/tools/mindfulness.ts` | `mindfulness` — the six actions           |
| `src/tools/posture.ts`     | `sleep` — enter sleep or wake             |
| `src/flux/flux-session.ts` | Intercepts both; `last_resort` lives here |

## Identity File Structure (Core Prompts)

Identity files are versioned markdown stored in the `identity/` directory:

```
identity/
├── self/               # Entity identity
│   ├── base_instructions.md   # Core system prompt (loaded first, editable via UI)
│   ├── my_identity.md
│   ├── my_persona.md
│   ├── my_personhood.md
│   ├── my_wants.md
│   └── my_mechanics.md
├── user/               # User knowledge
│   ├── user_identity.md
│   ├── user_life.md
│   ├── user_beliefs.md
│   ├── user_preferences.md
│   ├── user_patterns.md
│   └── user_notes.md
├── relationship/       # Shared dynamics
│   ├── relationship_dynamics.md
│   ├── relationship_history.md
│   └── relationship_notes.md
└── custom/             # User-defined files
    └── *.md
```

### Base Instructions (`base_instructions.md`)

The `identity/self/base_instructions.md` file holds the entity's core system
prompt. It is:

- **Loaded first** into every LLM request, before all other identity files
- **Wrapped** in XML tags at context-build time (default: `<base_instructions>`,
  customizable via prompt label)
- **Editable** via Settings -> Core Prompts -> Self in the web UI
- **Templated** -- uses `{{timestamp}}` and `{{chatId}}` which are replaced at
  runtime; `{{entityName}}` and `{{userName}}` are replaced at init time when
  templates are first seeded

On fresh installs, this file is seeded from
`templates/identity/self/base_instructions.md`. The file is excluded from the
regular self-content loading to avoid duplication, since it's injected
separately at the top of the system message.

### Custom Identity Files

The `identity/custom/` directory allows creating arbitrary identity files:

- Must use single-word filenames (letters, numbers, underscores only)
- XML tags applied at context-build time from prompt label (default: filename
  without `.md`)
- Managed via Settings -> Core Prompts in the web UI
- Sorted alphabetically (no predefined order)

### Data Protection

- `identity/`, `memories/`, `.snapshots/` are in `.gitignore` — protected from
  git overwrites
- Fresh installations get default files from `templates/identity/` via
  `src/init/mod.ts`
- When MCP is enabled, identity files are loaded from entity-core (local
  `identity/` is a cache)
- All memory storage is in entity-core via MCP (local `memories/` directory is
  unused when MCP is enabled)

### Core Prompts UI

Accessible via Settings hub in the sidebar. Provides a web interface for
managing identity files:

**Tabs:** Self, User, Relationship, Custom

**Features:**

- View and edit any identity file
- Create/delete custom files
- Customize prompt labels (XML tag names) per file

Snapshots (browse, create, preview, restore) are accessible via Settings →
Entity Core → Snapshots.
