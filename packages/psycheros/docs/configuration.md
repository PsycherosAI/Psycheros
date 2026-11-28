# Configuration

All Psycheros configuration is via environment variables. Copy `.env.example` to
`.env` and set values as needed.

## Core Settings

| Variable                            | Required | Default       | Description                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------- | -------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ZAI_API_KEY`                       | No\*     | —             | API key for default LLM profile                                                                                                                                                                                                                                                                                                                                                           |
| `ZAI_BASE_URL`                      | No\*     | Z.ai endpoint | API endpoint URL for default profile                                                                                                                                                                                                                                                                                                                                                      |
| `ZAI_MODEL`                         | No\*     | `glm-4.7`     | Main model for chat (default profile)                                                                                                                                                                                                                                                                                                                                                     |
| `ZAI_WORKER_MODEL`                  | No\*     | `GLM-4.5-Air` | Lightweight model for background tasks (auto-titling, daily memory summarization)                                                                                                                                                                                                                                                                                                         |
| `PSYCHEROS_PORT`                    | No       | `3000`        | Server port                                                                                                                                                                                                                                                                                                                                                                               |
| `PSYCHEROS_HOST`                    | No       | `0.0.0.0`     | Server hostname                                                                                                                                                                                                                                                                                                                                                                           |
| `PSYCHEROS_LOG_LEVEL`               | No       | `info`        | Global log level floor (`debug`/`info`/`warn`/`error`). Entries below this level are dropped from stdout and the admin log ring buffer. See [Log Levels](#log-levels) for per-component overrides.                                                                                                                                                                                        |
| `PSYCHEROS_DATA_DIR`                | No       | `cwd`         | Where runtime state lives — `.psycheros/` (including `custom-tools/`, `backgrounds/`, `vault/`), `identity/`, `.snapshots/`, `memories/`. Defaults to the cwd, matching the historic `deno task start` behaviour. Set this when running under a launcher that puts source and data in different places (e.g. the desktop app puts data under `~/Library/Application Support/Psycheros/`). |
| `PSYCHEROS_ACCENT_COLOR`            | No       | `#a855f7`     | Accent override (hex) applied to the first-paint stylesheet. A theme saved in Settings > General > Theme takes over once the page loads.                                                                                                                                                                                                                                                  |
| `PSYCHEROS_TOOLS`                   | No       | (all)         | Comma-separated list of enabled tools. Default: all tools enabled. Use `none` to disable all non-auto tools, or list specific tools to limit access.                                                                                                                                                                                                                                      |
| `PSYCHEROS_MEMORY_HOUR`             | No       | `4`           | Fallback UTC hour for daily summarization (0-23). Only used when `PSYCHEROS_DISPLAY_TZ` is not set.                                                                                                                                                                                                                                                                                       |
| `PSYCHEROS_SNAPSHOT_HOUR`           | No       | `3`           | Hour to run daily identity snapshots (0-23)                                                                                                                                                                                                                                                                                                                                               |
| `PSYCHEROS_SNAPSHOT_RETENTION_DAYS` | No       | `30`          | Days to retain snapshots before cleanup                                                                                                                                                                                                                                                                                                                                                   |
| `PSYCHEROS_WEB_SEARCH`              | No       | `disabled`    | Web search provider: `disabled`, `tavily`, or `brave`                                                                                                                                                                                                                                                                                                                                     |
| `TAVILY_API_KEY`                    | No       | —             | API key for Tavily search (when `PSYCHEROS_WEB_SEARCH=tavily`)                                                                                                                                                                                                                                                                                                                            |
| `BRAVE_SEARCH_API_KEY`              | No       | —             | API key for Brave search (when `PSYCHEROS_WEB_SEARCH=brave`)                                                                                                                                                                                                                                                                                                                              |
| `DISCORD_BOT_TOKEN`                 | No       | —             | Discord bot token for sending DMs                                                                                                                                                                                                                                                                                                                                                         |
| `DISCORD_DEFAULT_CHANNEL_ID`        | No       | —             | Discord user ID to DM by default                                                                                                                                                                                                                                                                                                                                                          |

\* `ZAI_*` variables are only used to create a default profile on first run. LLM
connections are configured via **Settings > LLM Connections** in the web UI.
Multiple named profiles can be created for different providers (OpenRouter,
OpenAI, Alibaba/Qwen, NanoGPT, custom). Once profiles are saved to
`.psycheros/llm-settings.json`, the UI settings take precedence over env vars.

## Log Levels

Psycheros captures all `console.*` output through a ring buffer that powers the
admin log viewer. A configurable level floor controls which entries are kept:

- **`info`** (default) — events worth knowing about: connections established or
  dropped, errors, configuration changes, startup messages.
- **`debug`** — routine operation: every sensor reading batch, RAG search
  details, SSE client lifecycle. Suppressed by default to keep logs readable.
  Enable with `PSYCHEROS_LOG_LEVEL=debug` when investigating an issue.

Errors and warnings always pass regardless of the floor.

### Log line format

Every line the daemon prints starts with a local timestamp and its UTC offset,
so lines sort chronologically as plain text and convert to the UTC the database
stores:

```
2026-11-23T14:02:11.482-08:00 [Flux] wake held (settled): musing proposal — timeline only
2026-11-23T14:02:12.104-08:00 ERR [MCP] Connection failed: ...
```

`WARN` and `ERR` mark warnings and errors, which share stderr with everything
else once the two streams are merged into one file. Entity-core's own lines
carry the same stamp and an `[entity-core]` marker, but no level tag: it prints
status through `console.error` too. A search anchored to the start of a line
(`^\[Flux\]`) must drop the anchor; unanchored searches are unaffected. Under
systemd the journal prints its own time in front of each line as well.

### Per-component overrides

For finer control, create `.psycheros/log-settings.json`:

```json
{
  "defaultLevel": "info",
  "components": {
    "Wearable": "warn",
    "MCP": "debug"
  }
}
```

This silences a specific noisy component (e.g. a high-frequency data source like
entity-plexus) or brings a single component to debug without flooding the rest
of the log. Component names match the `[Bracket]` tags parsed from log messages
(e.g. `[Wearable]`, `[MCP]`, `[Server]`).

## Timezone

| Variable               | Required | Default | Description                                                                                                                                                                                                                                        |
| ---------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PSYCHEROS_DISPLAY_TZ` | No       | —       | IANA timezone for display and Pulse scheduling (e.g. `America/New_York`). Falls back to `TZ`, then the system timezone. Set from Main Settings.                                                                                                    |
| `TZ`                   | No       | system  | Timezone for message timestamps (e.g., `America/Los_Angeles`). In Docker, set this explicitly — a container without `TZ` (or timezone files) usually resolves to UTC or a built-in US default, which System Default in Main Settings then follows. |

## In-Container SSH

Optional. When enabled, an sshd inside the container exposes a shell for
operator access. Disabled by default. When enabling, you must also map the port
at `docker run -p <host>:<port>`.

| Variable                        | Required | Default | Description                                                                                                                                                                                               |
| ------------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PSYCHEROS_SSH_ENABLED`         | No       | `false` | Enable the in-container sshd                                                                                                                                                                              |
| `PSYCHEROS_SSH_PORT`            | No       | `47291` | Port sshd listens on inside the container                                                                                                                                                                 |
| `PSYCHEROS_SSH_AUTHORIZED_KEYS` | No       | —       | Authorized public keys, separated by **commas** (not newlines — UnRAID and many container UIs strip newlines). Alternatively, mount a file at `/root/.ssh/authorized_keys`; the env var takes precedence. |

## Discord Gateway Settings

Discord Gateway is configured via **Settings > External Connections > Channels >
Discord** in the web UI, not via env vars. Settings persist to
`.psycheros/discord-gateway.json`.

The "Show Discord Hub in Sidebar" toggle in the Connection section controls
whether the Discord Hub entry appears in the Conversations sidebar. Defaults to
on. Toggling it off and saving hides the Hub immediately without a page refresh.

| Field                    | Type    | Default | Description                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `includeInDailyMemories` | boolean | `true`  | Include Discord activity in daily memory summarization via pre-summarizer                                                                                                                                                                                                                                                                           |
| `memoryInstructions`     | string  | `""`    | Instructions for the pre-summarizer and daily memory writer (e.g., handle mappings like "superdog420 is James"). Written in first-person from the entity's perspective.                                                                                                                                                                             |
| `debounceWindowMs`       | number  | `5000`  | Wait time (ms) after the last message before flushing the accumulation buffer to the entity. Resets on each new message.                                                                                                                                                                                                                            |
| `llmProfileId`           | string  | `""`    | LLM connection profile used for **server-channel turns** (e.g. an economical model for chatter). Empty = the globally active profile. DMs always use the active profile. Selected via Settings > External Connections > Discord. Resolved per turn — profile edits apply without a restart, and a deleted profile falls back to the active profile. |

### Active Mode Tiers

Active-mode channels are classified into tiers based on message rate. Each tier
has a distinct engagement personality:

| Tier   | Trigger     | Behavior                                                                                                 |
| ------ | ----------- | -------------------------------------------------------------------------------------------------------- |
| Slow   | < 2 msgs/hr | Per-message debounce — entity responds after every natural pause                                         |
| Medium | 2–5 msgs/hr | Periodic digest — entity checks in at a measured pace, like someone glancing at the channel periodically |
| Fast   | ≥ 6 msgs/hr | Debounce + buffer-size limit — entity catches pauses and also chimes in after enough messages accumulate |

The buffer-size limit for fast tier (`fastBufferFlushSize`, default 10) ensures
the entity can participate in rapid-fire conversations even when there's never a
pause long enough for debounce to fire.

Channels can be toggled on/off at runtime via the Discord Hub. Removing a
channel immediately tears down its accumulation buffer, debounce timer, and
periodic digest timer — no gateway restart needed.

### Direct Messages

DMs are always-on (no mode/tier system) and bypass the accumulation buffer —
each incoming DM triggers an entity turn immediately. Only whitelisted users
(configured in the Discord Hub) can DM the entity.

The entity receives pass guidance in DMs: they're instructed that silence is a
natural end to a conversation, not an error. They can choose not to respond by
simply not calling `act_in_discord`, the same as they do in active-mode
channels. This lets conversations wind down naturally — for example, two
entities DMing each other will reach a natural stopping point rather than
looping indefinitely.

### Image attachments

Images posted in configured channels or whitelisted DMs reach the entity. Each
turn resolves them in this order:

1. **Pixels** — if the turn's model is vision-capable (detected via the model
   capability table in `src/llm/model-capabilities.ts`), up to 4 images are
   downloaded from Discord's signed CDN at turn time and attached as transient
   vision content — the same mechanism as web chat image uploads. Pixel data is
   never persisted.
2. **Captions** — if the model is text-only and captioning is configured
   (**Settings > Vision**), the images are captioned by the configured provider
   (Gemini or OpenRouter) and the caption block is appended to the turn's
   message. Captions persist in the transcript.
3. **Markers** — with neither, images are still recorded as textual markers.

Every attachment always leaves a marker in the persisted transcript, numbered in
the order the images were attached to the turn:

| Marker                                              | Meaning                                     |
| --------------------------------------------------- | ------------------------------------------- |
| `[image 2 attached: photo.png]`                     | Image the entity saw that turn              |
| `[image attached: anim.gif (format not supported)]` | gif, avif, heic, and other non-vision types |
| `[image attached: huge.png (10.4 MB, too large)]`   | over the 8 MB per-image cap                 |
| `[image attached: extra.png (image limit reached)]` | over the 4-image cap — most recent kept     |
| `[file attached: clip.mp4 (2.3 MB)]`                | non-image attachment                        |

Caps: 4 images per turn, 8 MB per image, 15 s download timeout. A failed
download skips that image — never the turn — and its marker stays in the
transcript.

Implementation: `src/discord/images.ts` (attachment planning, download,
captioning), `src/server/server.ts` (`handleDiscordTurn` resolution).

### Connection reliability

The gateway maintains a persistent WebSocket to Discord's gateway servers. If
the connection drops (Discord rotates connections, network blip, DNS hiccup),
the gateway reconnects automatically with exponential backoff capped at 30
seconds. Reconnects continue indefinitely — there is no permanent give-up — so a
transient outage or a later token/config fix is recovered without a daemon
restart. A 60-second health watchdog runs alongside the heartbeat as a safety
net: if the WebSocket is not open and no reconnect is already scheduled, the
watchdog schedules one.

Live status is surfaced under **Settings > External Connections > Discord** (the
`connected` indicator reflects the live WebSocket state). The
`POST /api/discord/gateway/restart` endpoint triggers a manual restart — useful
after rotating the bot token or changing intents.

## Available Tools

All tools are enabled by default on a fresh install. No configuration is needed.
Tools can be disabled via the `PSYCHEROS_TOOLS` environment variable or the
Settings > Tools UI. When the Tools settings file
(`.psycheros/tools-settings.json`) exists, user overrides take precedence over
the env var. The env var serves as a fallback when no settings file exists.

Tools can also be toggled on/off at runtime via Settings > Tools in the web UI.
Changes hot-reload the tool registry without a restart.

| Tool                          | Description                                                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `shell`                       | Execute shell commands (off by default)                                                                           |
| ~~`update_title`~~            | ~~Update conversation titles~~ (deprecated — hidden from UI and LLM; titles auto-generate from the first message) |
| `get_metrics`                 | Retrieve streaming performance metrics                                                                            |
| `create_significant_memory`   | Create permanent memory (stored in entity-core via MCP)                                                           |
| ~~`sync_mcp`~~                | ~~Sync with entity-core~~ (deprecated — hidden from UI and LLM)                                                   |
| `maintain_identity`           | Full identity file maintenance (append, prepend, update_section, rewrite_section)                                 |
| ~~`list_identity_snapshots`~~ | ~~View available backups~~ (deprecated — hidden from UI and LLM)                                                  |
| `custom_identity_file`        | Create and modify custom identity files (create, append, prepend, update_section, rewrite_section)                |
| `vault`                       | Manage vault documents (write, read, append, rewrite, list, search)                                               |
| `web_search`                  | Search the web via Tavily or Brave (auto-enabled when web search provider is set)                                 |
| `pulse`                       | Manage Pulses (create, trigger, delete)                                                                           |
| `send_discord_dm`             | Send a Discord DM to the user (auto-enabled when bot token is configured)                                         |
| `act_in_discord`              | Send messages and reactions in Discord channels (auto-enabled when gateway is active)                             |
| `control_device`              | Control a smart home device — on/off/status (off by default; auto-enabled when devices are configured)            |
| `control_lovense`             | Control Lovense devices (off by default; auto-enabled when Lovense is configured)                                 |
| `control_toy`                 | Control devices via universal protocol (off by default; auto-enabled when Buttplug is configured)                 |
| `ble_device`                  | Send commands to BLE devices via device bridge (off by default; auto-enabled when BLE devices are configured)     |
| `generate_image`              | Generate an image or iterate on a previous one (auto-enabled when a generator is configured)                      |
| `describe_image`              | Describe an image by local path or URL (auto-enabled when captioning provider is configured)                      |
| ~~`look_closer`~~             | ~~Re-examine an image for detailed description~~ (disabled — hidden from UI and LLM; kept for possible repurpose) |

**Example configurations:**

```bash
# Identity tools only (safe for everyday use)
PSYCHEROS_TOOLS=maintain_identity,custom_identity_file

# All tools except shell
PSYCHEROS_TOOLS=get_metrics,create_significant_memory,maintain_identity,vault,web_search,pulse
```

## RAG Settings

These settings control Chat RAG and Vault RAG (local to Psycheros). Memory RAG
is handled by entity-core via MCP.

| Variable                   | Default | Description                       |
| -------------------------- | ------- | --------------------------------- |
| `PSYCHEROS_RAG_ENABLED`    | `true`  | Enable Chat and Vault RAG         |
| `PSYCHEROS_RAG_MAX_CHUNKS` | `8`     | Max chat/vault chunks to retrieve |
| `PSYCHEROS_RAG_MAX_TOKENS` | `2000`  | Max tokens in retrieved context   |
| `PSYCHEROS_RAG_MIN_SCORE`  | `0.3`   | Minimum similarity score          |

## Embedding Model

The embedding model I (and entity-core) use to vectorize memories, chat history,
vault documents, and graph nodes is configurable via **Settings > Model Settings

> Embeddings** in the web UI. Default is
> `sentence-transformers/all-MiniLM-L6-v2` (384-dim, ~80MB) — chosen for the
> same low-resource reasons SillyTavern ships it as a fallback. The dropdown
> also includes longer-context options like `Cohee/jina-embeddings-v2-base-en`
> (SillyTavern's default, 8192-token context) and
> `nomic-ai/nomic-embed-text-v1.5`.

Models are downloaded on first use to
`${PSYCHEROS_DATA_DIR}/.psycheros/model-cache/` via `@xenova/transformers`. To
pre-fetch before switching (recommended for Docker deployments), use the
**Download Selected Model** button.

Settings persist to:

| File                                             | Purpose                                        |
| ------------------------------------------------ | ---------------------------------------------- |
| `.psycheros/embedding-settings.json`             | Active model + chunk params (Psycheros side)   |
| `.psycheros/entity-core-embedding-settings.json` | Per-field overrides for entity-core (optional) |

Switching model or changing chunk size triggers a full re-embed across messages,
memory chunks, vault chunks, and graph nodes. A blocking modal shows progress;
the chat endpoint returns 503 until the run completes.

### Env vars pushed to entity-core

Psycheros spawns entity-core with these env vars (and pushes them again on MCP
restart when settings change):

| Variable                                   | Description                                          |
| ------------------------------------------ | ---------------------------------------------------- |
| `ENTITY_CORE_EMBEDDING_MODEL`              | HuggingFace repo ID                                  |
| `ENTITY_CORE_EMBEDDING_DIMENSION`          | Output vector dimension                              |
| `ENTITY_CORE_EMBEDDING_CHUNK_THRESHOLD`    | Content length above which chunking kicks in (chars) |
| `ENTITY_CORE_EMBEDDING_CHUNK_TARGET_CHARS` | Target chunk size (chars)                            |
| `ENTITY_CORE_EMBEDDING_CHUNK_MIN_CHARS`    | Minimum chunk size (chars)                           |
| `ENTITY_CORE_EMBEDDING_CHUNK_MAX_CHARS`    | Hard max chunk size (chars)                          |
| `ENTITY_CORE_EMBEDDING_OVERLAP_CHARS`      | Overlap between consecutive chunks (chars)           |

The dimension **must match** between Psycheros and entity-core — diverging
dimensions breaks cross-package graph search. The Entity Core > Embeddings
override UI refuses mismatches with a 400.

### HTTP API

| Method | Path                                              | Purpose                                           |
| ------ | ------------------------------------------------- | ------------------------------------------------- |
| GET    | `/api/embedding-settings`                         | Return settings + presets + download status       |
| POST   | `/api/embedding-settings`                         | Save settings; returns `reembedRequired`          |
| POST   | `/api/embedding-settings/confirm-reembed`         | Kick off orchestrator                             |
| GET    | `/api/embedding-settings/reembed-status`          | SSE: orchestrator progress                        |
| POST   | `/api/embedding-settings/download`                | Start model download                              |
| GET    | `/api/embedding-settings/download-status?repoId=` | SSE: download progress                            |
| POST   | `/api/embedding-settings/probe-dimension`         | Fetch custom model's `config.json` dim            |
| GET    | `/api/entity-core/embedding-settings`             | Get entity-core overrides + resolved values       |
| POST   | `/api/entity-core/embedding-settings`             | Save overrides; restart MCP (400 on dim mismatch) |

## MCP Integration (entity-core)

| Variable                      | Default                                | Description                                                                                                                     |
| ----------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `PSYCHEROS_MCP_ENABLED`       | `true`                                 | Enable connection to entity-core (set to `false` to disable)                                                                    |
| `PSYCHEROS_MCP_COMMAND`       | `deno`                                 | Command to spawn entity-core                                                                                                    |
| `PSYCHEROS_MCP_ARGS`          | `run -A <path>/entity-core/src/mod.ts` | Arguments for entity-core                                                                                                       |
| `PSYCHEROS_MCP_INSTANCE`      | `psycheros`                            | Instance ID for this embodiment                                                                                                 |
| `ENTITY_CORE_LLM_API_KEY`     | —                                      | Override API key for entity-core's LLM (memory-to-graph extraction). Falls back to active profile's API key, then `ZAI_API_KEY` |
| `ENTITY_CORE_LLM_BASE_URL`    | —                                      | Override LLM endpoint for entity-core. Falls back to active profile's base URL, then `ZAI_BASE_URL`                             |
| `ENTITY_CORE_LLM_MODEL`       | —                                      | Override model for entity-core extraction. Falls back to active profile's model, then `ZAI_MODEL`                               |
| `ENTITY_CORE_LLM_TEMPERATURE` | —                                      | Override temperature for entity-core extraction. Falls back to `0.3`                                                            |
| `ENTITY_CORE_LLM_MAX_TOKENS`  | —                                      | Override max tokens for entity-core extraction. Falls back to `8000`                                                            |

Psycheros automatically forwards the **active LLM profile's** credentials to
entity-core so that knowledge graph extraction works out of the box. When the
active profile changes, entity-core is dynamically restarted with the new
credentials. Set the `ENTITY_CORE_LLM_*` variants if entity-core needs different
LLM settings than Psycheros (e.g., a cheaper model for extraction).

Entity-core's model, temperature, and max tokens can also be configured via
**Settings > Entity Core > LLM** in the web UI. These overrides persist to
`.psycheros/entity-core-llm-settings.json` and take priority over the active
profile defaults when set.

When MCP is enabled, Psycheros:

- Spawns entity-core as a subprocess on startup
- Forwards the active LLM profile's credentials (`apiKey`, `baseUrl`, `model`)
  to entity-core
- Dynamically restarts entity-core when the active profile changes
- Entity-core-specific `ENTITY_CORE_LLM_*` vars take priority if set
- Pulls identity files (self, user, relationship, custom) from entity-core
- Queues identity changes and syncs back periodically (every 5 minutes,
  diff-first — a file is rewritten only when its local copy is missing or
  differs from canonical, so an unchanged cycle costs reads, not writes)
- All memory operations (read, write, search, delete) go through entity-core via
  MCP
- Falls back to local identity files if MCP is unavailable (memory operations
  require MCP)

### Crash resilience

All MCP tool calls have a 30-second timeout (health pings use 5 seconds). If
entity-core hangs or becomes unresponsive, calls fail fast instead of blocking
indefinitely.

A health ping runs every 30 seconds. When entity-core stops responding:

1. The ping detects the failure and marks entity-core as dead
2. A toast notification appears in the UI: "Entity-core disconnected —
   attempting automatic reconnect..."
3. An automatic reconnect is scheduled with exponential backoff (5s, 10s, 20s,
   40s, 80s — up to 5 attempts)
4. Each attempt shows a toast with progress: "Reconnecting to entity-core
   (attempt 2/5)..."
5. If reconnect succeeds, a "Entity-core reconnected" toast confirms recovery
6. If all 5 attempts fail, a final toast warns that manual intervention is
   needed

Manual restarts (e.g., from Settings > Entity Core or admin actions) always
reset the attempt counter. The Diagnostics Dashboard shows live reconnect
status.

## Migration to entity-core

To migrate existing local identity files and memories to entity-core:

```bash
deno run -A scripts/migrate-to-entity-core.ts --dry-run  # Preview
deno run -A scripts/migrate-to-entity-core.ts            # Run migration
```

## Indexing Existing Messages for ChatRAG

```bash
deno run -A scripts/index-messages.ts           # Index all existing messages
deno run -A scripts/index-messages.ts --dry-run  # Preview without indexing
deno run -A scripts/index-messages.ts --force    # Re-index all messages
```
