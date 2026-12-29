# API Reference

## Dual SSE Architecture

Two SSE channels serve different purposes:

### Per-Request Stream (`POST /api/chat`)

Opened per chat request, closes when the response is complete. Disconnect
handling depends on **why** the stream was cancelled:

- **Network drop / tab close / conversation switch** — the server keeps draining
  the generator to completion, just stops forwarding chunks to the gone client.
  This guarantees post-yield persistence (notably tool results) still runs,
  preventing orphaned tool_calls that historically caused infinite re-issuing
  loops on the next turn.
- **Explicit Stop button (double-tap)** — the client POSTs to `/api/chat/stop`
  first, then aborts. The chat handler's `cancel()` consumes that flag and
  aborts with `reason: { name: "StopRequested" }`, which the for-await branches
  on to `break` instead of draining. The turn halts: further persistence and
  tool execution are skipped. This is required to limit cost during glitched
  generations and to interrupt tool misuse (e.g., the entity running wild with
  `shell`).

Event flow:
`message_id (user) → context → thinking → content → tool_call → tool_result → image_generated → metrics → done → message_id (assistant)`

Also emits `dom_update` events for UI changes triggered by tool execution, and
`status` events for retry notifications and errors. The `message_id` event
assigns database IDs to streaming-created DOM elements, enabling edit buttons
without a page refresh. For a message that carries audio, the user `message_id`
event also carries `html` — the message rendered server-side, with what the
source heard — because the bubble the page drew while sending held only the
player. A `thinking_corrected` event fires when the loop recovers a response
that was misrouted entirely into the reasoning field (empty `content`, non-empty
`reasoning`) — the frontend resets the thinking section and renders the
recovered reply as assistant-text.

### Retry Stream (`POST /api/chat/retry`)

Same SSE format and stop/disconnect semantics as `POST /api/chat`. Re-attempts
the last user message without re-persisting it. Used by the Retry button shown
when a turn fails with no assistant content. The server retrieves the last user
message from the database and passes `{ retry: true }` to the entity loop, which
skips user message insertion and avoids double-appending the message to the LLM
context.

### Stop Endpoint (`POST /api/chat/stop`)

Body: `{ conversationId: string }`. Marks the conversation's in-flight turn as
user-stopped. The next `cancel()` on the per-request stream consumes the flag
and aborts with `reason.name === "StopRequested"` so the for-await breaks
instead of draining. The flag is consumed on next turn start if it wasn't (e.g.,
the POST arrived after the turn completed), so stale flags don't affect future
turns.

### Persistent Channel (`GET /api/events`)

Opened on page load, stays open indefinitely. Server can push events at any
time.

Used for: auto-title updates, background operations, and any UI changes that
happen outside of a chat request.

Notable event types: `mcp_status` (entity-core connection state),
`workspace_stalled` / `workspace_resumed` (session watchdog), `entity_message`
(desktop notifications — payload `{conversationId, entityName, body}`; sent only
while notifications are enabled AND at least one client is connected; the page
displays it when its window isn't focused), and `embedding_reindex` (embedding
re-index progress — payload
`{phase: started|progress|done|failed|model_change_detected, scope?,
done?, total?, message?}`;
emitted for both entity-core-driven rebuilds and the Settings re-embed
orchestrator; drives the re-index banner).

Managed by `EventBroadcaster` singleton in `src/server/broadcaster.ts`.

## API Endpoints

### App

| Method | Path           | Description             |
| ------ | -------------- | ----------------------- |
| `GET`  | `/`            | App shell HTML          |
| `GET`  | `/c/:id`       | Conversation page       |
| `GET`  | `/health`      | Health check endpoint   |
| `GET`  | `/api/events`  | Persistent SSE channel  |
| `GET`  | `/fragments/*` | HTML fragments for HTMX |

### Chat

| Method | Path              | Description                                                |
| ------ | ----------------- | ---------------------------------------------------------- |
| `POST` | `/api/chat`       | Send message, stream response (SSE)                        |
| `POST` | `/api/chat/retry` | Retry failed turn without re-persisting user message (SSE) |

Chat request body:
`{ "conversationId": string, "message": string, "attachmentId"?: string, "deviceType"?: "desktop"|"mobile" }`.
The `deviceType` field is used by the Situational Awareness system.

### Conversations

| Method   | Path                                        | Description                                                   |
| -------- | ------------------------------------------- | ------------------------------------------------------------- |
| `GET`    | `/api/conversations`                        | List conversations                                            |
| `POST`   | `/api/conversations`                        | Create conversation                                           |
| `GET`    | `/api/conversations/:id/messages`           | Get messages                                                  |
| `GET`    | `/api/conversations/:id/messages/paginated` | Get paginated messages (query: `before`, `beforeId`, `limit`) |
| `GET`    | `/api/conversations/:id/context`            | Get current context snapshot (latest-only; 204 if none)       |
| `PATCH`  | `/api/conversations/:id/title`              | Update title (auto-deduplicates with numeric suffix)          |
| `DELETE` | `/api/conversations/:id`                    | Delete conversation                                           |
| `DELETE` | `/api/conversations`                        | Batch delete conversations                                    |

### Messages

| Method | Path                | Description            |
| ------ | ------------------- | ---------------------- |
| `PUT`  | `/api/messages/:id` | Update message content |

### Memory

| Method   | Path                                      | Description                                                                                                                                                                                                                                                                             |
| -------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/api/memory/consolidate/:granularity`    | Trigger memory consolidation                                                                                                                                                                                                                                                            |
| `POST`   | `/api/memories/consolidation/run`         | Run catch-up consolidation for all missed periods                                                                                                                                                                                                                                       |
| `POST`   | `/api/memories/:granularity/:date`        | Save edited memory (writes local file, pushes MCP update, reindexes RAG)                                                                                                                                                                                                                |
| `POST`   | `/api/memories/:granularity/:date/reroll` | Regenerate a memory from its sources. Daily re-summarizes this instance's conversations and replaces its own file, keeping bullets another writer left in it (`keptFromElsewhere`); weekly and up re-consolidate in entity-core. Previous text archived under `.psycheros/memory-baks/` |
| `POST`   | `/api/memories/significant/create`        | Create new significant memory                                                                                                                                                                                                                                                           |
| `DELETE` | `/api/memories/significant/:filename`     | Delete a significant memory (removes file, clears RAG index)                                                                                                                                                                                                                            |

### Identity / Core Prompts

| Method   | Path                                | Description                                 |
| -------- | ----------------------------------- | ------------------------------------------- |
| `POST`   | `/api/settings/file/:dir/:filename` | Save core prompt file                       |
| `POST`   | `/api/settings/custom`              | Create custom identity file                 |
| `POST`   | `/api/settings/identity/upload`     | Upload/restore identity file (any category) |
| `DELETE` | `/api/settings/custom/:filename`    | Delete custom identity file                 |

### Entity Core

| Method | Path                                      | Description                                       |
| ------ | ----------------------------------------- | ------------------------------------------------- |
| `POST` | `/api/entity-core/sync`                   | Manually trigger identity pull then push sync     |
| `POST` | `/api/entity-core/actions/embed-memories` | Run embed-existing-memories script in entity-core |

### Snapshots

| Method | Path                         | Description                   |
| ------ | ---------------------------- | ----------------------------- |
| `GET`  | `/api/snapshots`             | List snapshots (requires MCP) |
| `POST` | `/api/snapshots/create`      | Create manual snapshot        |
| `POST` | `/api/snapshots/:id/restore` | Restore from snapshot         |

### Lorebooks

| Method   | Path                                   | Description               |
| -------- | -------------------------------------- | ------------------------- |
| `GET`    | `/api/lorebooks`                       | List all lorebooks        |
| `POST`   | `/api/lorebooks`                       | Create new lorebook       |
| `GET`    | `/api/lorebooks/:id`                   | Get specific lorebook     |
| `PUT`    | `/api/lorebooks/:id`                   | Update lorebook           |
| `DELETE` | `/api/lorebooks/:id`                   | Delete lorebook           |
| `GET`    | `/api/lorebooks/:id/entries`           | List lorebook entries     |
| `POST`   | `/api/lorebooks/:id/entries`           | Create lorebook entry     |
| `PUT`    | `/api/lorebooks/:id/entries/:entryId`  | Update lorebook entry     |
| `DELETE` | `/api/lorebooks/:id/entries/:entryId`  | Delete lorebook entry     |
| `DELETE` | `/api/lorebooks/state/:conversationId` | Reset lorebook state      |
| `POST`   | `/api/lorebooks/import-sillytavern`    | Import lorebook JSON file |

### Knowledge Graph

| Method   | Path                   | Description                                                                      |
| -------- | ---------------------- | -------------------------------------------------------------------------------- |
| `GET`    | `/api/graph`           | Get knowledge graph (query: `limit`, nodes cap — default 500, uncapped above it) |
| `POST`   | `/api/graph/nodes`     | Create graph node (auto-generates embedding)                                     |
| `POST`   | `/api/graph/edges`     | Create graph edge                                                                |
| `PUT`    | `/api/graph/nodes/:id` | Update graph node (re-generates embedding)                                       |
| `PUT`    | `/api/graph/edges/:id` | Update graph edge                                                                |
| `DELETE` | `/api/graph/nodes/:id` | Delete graph node (cascades to edges)                                            |
| `DELETE` | `/api/graph/edges/:id` | Delete graph edge                                                                |

### Backgrounds

| Method   | Path                         | Description                 |
| -------- | ---------------------------- | --------------------------- |
| `GET`    | `/api/backgrounds`           | List uploaded backgrounds   |
| `POST`   | `/api/backgrounds`           | Upload background image     |
| `DELETE` | `/api/backgrounds/:filename` | Delete background image     |
| `GET`    | `/backgrounds/:filename`     | Serve background image file |

### Appearance Settings

| Method | Path                       | Description                     |
| ------ | -------------------------- | ------------------------------- |
| `GET`  | `/api/appearance-settings` | Get current appearance settings |
| `POST` | `/api/appearance-settings` | Save appearance settings        |

Settings stored in `.psycheros/appearance-settings.json`. Shape (v2):
`{ "version": 2, "source": "preset"|"generated"|"manual", "presetId": string|null, "slots": { "bg", "fg", "accent", "highlight", "success", "warning", "error" } (7 hexes), "generator": { "seed", "rule", "mode", "tintNeutrals" }|null, "computed": { "tokens": Record<string, string>, "isDark": boolean }|null, "bgImage": string|null, "bgBlur": number, "bgOverlayOpacity": number, "glassEnabled": boolean }`.

`computed` is the derived-token snapshot echoed into the first-paint `<style>` —
POST validation restricts token names/values strictly (the CSS-injection guard).
Legacy v1 files (`preset` + `customAccent`) are normalized on read and upgraded
client-side on first load. Defaults to the violet preset with no background.

### Data Vault

| Method   | Path                | Description                                                                                       |
| -------- | ------------------- | ------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/vault`        | List vault documents                                                                              |
| `POST`   | `/api/vault`        | Upload vault document (multipart: document, title, scope)                                         |
| `GET`    | `/api/vault/:id`    | Get vault document metadata                                                                       |
| `PUT`    | `/api/vault/:id`    | Update vault document title/content/tags (tags: string array JSON, or comma-separated form field) |
| `DELETE` | `/api/vault/:id`    | Delete vault document                                                                             |
| `POST`   | `/api/vault/search` | Search vault by query                                                                             |

Documents carry `tags` (string array, DB-side — document files stay verbatim).
The entity's `vault` tool accepts `tags` on write/rewrite (replaces) and append
(merges). The Settings > Data Vault view has a hybrid search box (literal
title/filename matches first, then semantic content matches from the embedding
index) plus clickable tag chips; `GET /fragments/settings/vault/list?q=&tag=`
returns just the filtered list region those controls swap.

### General Settings

| Method   | Path                              | Description                                   |
| -------- | --------------------------------- | --------------------------------------------- |
| `GET`    | `/api/general-settings`           | Get general settings (entity name, user name) |
| `POST`   | `/api/general-settings`           | Save general settings                         |
| `POST`   | `/api/general-settings/font`      | Upload the conversation font (multipart)      |
| `DELETE` | `/api/general-settings/font`      | Remove the uploaded font                      |
| `GET`    | `/api/general-settings/font/file` | The uploaded font file                        |

Settings stored in `.psycheros/general-settings.json`. Defaults:
`{ "entityName": "Assistant", "userName": "You" }`. `chatFont` names the
conversation font (Settings > General > Theme); the upload is one file, replaced
by each new one and refused unless its first bytes are a font's.

### Desktop Notifications

| Method | Path                          | Description                                    |
| ------ | ----------------------------- | ---------------------------------------------- |
| `GET`  | `/api/notifications/settings` | Get `{enabled, showPreview}`                   |
| `POST` | `/api/notifications/settings` | Save toggles (partial body merges)             |
| `POST` | `/api/notifications/test`     | Push a test through the full Web Push chain    |
| `GET`  | `/api/push/vapid-key`         | VAPID public key for `pushManager.subscribe()` |
| `POST` | `/api/push/subscribe`         | Store a push subscription                      |
| `POST` | `/api/push/unsubscribe`       | Remove a push subscription                     |

Settings stored in `.psycheros/notification-settings.json`. Delivery: with a tab
open, an `entity_message` SSE event; with all tabs closed, Web Push via VAPID
(`src/push/`, keys auto-generated at `.psycheros/push-vapid-keys.json`). UI:
Settings > General > Notifications.

### Situational Awareness Settings

| Method | Path               | Description             |
| ------ | ------------------ | ----------------------- |
| `GET`  | `/api/sa-settings` | Get current SA settings |
| `POST` | `/api/sa-settings` | Save SA settings        |

Settings stored in `.psycheros/sa-settings.json`. Shape:
`{ "enabled": boolean }`. Defaults to `{ "enabled": true }`. When enabled, the
entity receives a `<situational_awareness>` XML block in their system message
each turn containing the current conversation, last user message
(cross-conversation, excluding Pulses), user device type, connected devices
(Lovense, Intiface, home), and wearable sensor data.

The SA settings page also shows a "Wearable Data" section with per-device stream
toggles for all configured devices. When saved, the `streamToggles` field is
applied to the corresponding device stream configs:
`{ "enabled": boolean, "streamToggles": { "deviceId": { "streamId": { "enabled": boolean } } } }`.

**Wearable data in SA:** The `<wearable_data>` block appears inside
`<situational_awareness>` when at least one device is connected with fresh
sensor readings and has streams enabled. Each stream renders using its
configured `xmlTag`. The six known stream types are rendered as human-readable
values (e.g. accel → activity level: resting/light/moderate/active). A stream of
any other type is shown as what it sent: one plain value as the value alone,
several as `name=value` pairs. A `gps` reading's `label`, when it has one, is
shown ahead of its coordinates. Readings older than 5 minutes are considered
stale and excluded.

### LLM Settings (Multi-Provider Profiles)

| Method | Path                           | Description                                                                  |
| ------ | ------------------------------ | ---------------------------------------------------------------------------- |
| `GET`  | `/api/llm-settings`            | Get all profiles and active ID (API keys masked)                             |
| `POST` | `/api/llm-settings`            | Bulk save (used by delete operations)                                        |
| `POST` | `/api/llm-settings/profile`    | Add or update a single profile (server-side merge)                           |
| `POST` | `/api/llm-settings/duplicate`  | Clone a profile server-side (fresh id, " (copy)" name, never auto-activated) |
| `POST` | `/api/llm-settings/set-active` | Set active profile by ID (triggers entity-core restart if connected)         |
| `POST` | `/api/llm-settings/reset`      | Reset to environment variable defaults                                       |
| `POST` | `/api/llm-settings/test`       | Test connection as configured, no tools; accepts partial                     |
| `GET`  | `/fragments/settings/llm`      | Model Settings shell with LLM Profiles tab active                            |
| `GET`  | `/fragments/settings/llm/new`  | New profile edit form                                                        |
| `GET`  | `/fragments/settings/llm/:id`  | Edit existing profile form                                                   |

### Embedding Settings (Model Settings > Embeddings tab)

| Method | Path                                                 | Description                                                                 |
| ------ | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET`  | `/api/embedding-settings`                            | Return active settings + presets + downloaded repo IDs + resolved dimension |
| `POST` | `/api/embedding-settings`                            | Save model/chunk params; returns `reembedRequired` flag                     |
| `POST` | `/api/embedding-settings/confirm-reembed`            | Kick off the re-embed orchestrator (drops/recreates vec tables + reindexes) |
| `GET`  | `/api/embedding-settings/reembed-status`             | SSE stream of orchestrator progress (`phase`, `progress`, `message`)        |
| `POST` | `/api/embedding-settings/download`                   | Pre-fetch a model into the filesystem cache (body: `{ repoId }`)            |
| `GET`  | `/api/embedding-settings/download-status?repoId=...` | SSE stream of download progress                                             |
| `POST` | `/api/embedding-settings/probe-dimension`            | Fetch a custom model's `config.json` (body: `{ repoId }`)                   |
| `GET`  | `/api/entity-core/embedding-settings`                | Get entity-core overrides + resolved values                                 |
| `POST` | `/api/entity-core/embedding-settings`                | Save overrides + restart MCP; 400 on dimension mismatch                     |
| `GET`  | `/fragments/settings/llm/embeddings`                 | Model Settings shell with Embeddings tab active                             |

The re-embed orchestrator **pauses MCP health pings** for its duration to avoid
false-alarm reconnect storms while psycheros is CPU-bound loading the new model.
After entity-core restart, the orchestrator polls `isConnected() + ping()` with
backoff (up to 60s) before calling `embedding_rebuild_all`. See
`src/embeddings/re-embed.ts` and `src/server/server.ts:waitForEntityCoreStable`.

### Web Search Settings

| Method | Path                             | Description                                       |
| ------ | -------------------------------- | ------------------------------------------------- |
| `GET`  | `/api/web-search-settings`       | Get current web search settings (API keys masked) |
| `POST` | `/api/web-search-settings`       | Save web search settings                          |
| `POST` | `/api/web-search-settings/reset` | Reset to environment variable defaults            |

### Discord Settings

| Method | Path                          | Description                                     |
| ------ | ----------------------------- | ----------------------------------------------- |
| `GET`  | `/api/discord-settings`       | Get current Discord settings (bot token masked) |
| `POST` | `/api/discord-settings`       | Save Discord settings                           |
| `POST` | `/api/discord-settings/reset` | Reset to environment variable defaults          |

Settings stored in `.psycheros/discord-settings.json`. Shape:
`{ "enabled": boolean, "botToken": string, "defaultChannelId": string }`.

### Home Settings

| Method | Path                       | Description                                            |
| ------ | -------------------------- | ------------------------------------------------------ |
| `GET`  | `/api/home-settings`       | Get current home device settings                       |
| `POST` | `/api/home-settings`       | Save home device settings and hot-reload tool registry |
| `POST` | `/api/home-device/control` | Direct device control — manual safety override         |

Settings stored in `.psycheros/home-settings.json`. Shape:
`{ "devices": Array<{ name: string, type: string, address: string, enabled: boolean }> }`.
The `control_device` tool is auto-enabled when any device has `enabled: true`.

### BLE Device Bridge Settings

| Method | Path                | Description                                             |
| ------ | ------------------- | ------------------------------------------------------- |
| `GET`  | `/api/ble-settings` | Get the device bridge settings (the configured devices) |
| `POST` | `/api/ble-settings` | Save them and hot-reload the tool registry              |

Settings stored in `.psycheros/ble-settings.json`. Shape:
`{ "devices": Array<{ id: string, name: string, type: string, enabled: boolean, streams?: Record<string, { label: string, xmlTag: string, enabled: boolean }> }> }`.
The `ble_device` tool is auto-enabled when any device has `enabled: true`.

The External Connections → Bridge devices tab provides a UI for managing the
devices array: add/remove devices with id, display name, type, and enabled
toggle. A device its bridge app announces before it has a profile is added here
on its own (see "Wearable Data Streaming"). Each device with discovered data
streams shows a collapsible "Data Streams" section where the user can edit XML
tag names and toggle per-stream SA inclusion. Device connection status
(Connected/Disconnected) is shown via live badges. Saves via
`POST /api/ble-settings`.

**WebSocket endpoint:**

| Method | Path                 | Description                                     |
| ------ | -------------------- | ----------------------------------------------- |
| `GET`  | `/api/device-bridge` | WebSocket upgrade for BLE device bridge gateway |

The WebSocket uses a JSON message protocol. The gateway client (browser or
Android app) registers connected BLE devices, relays commands from the server to
the devices, and sends responses and inbound data back. Messages:

- Client → Server: `{ type: "register", devices: [{ id, name, type }] }`
- Client → Server: `{ type: "response", requestId, success, data?, error? }`
- Client → Server: `{ type: "device_data", deviceId, dataType, data }`
- Server → Client: `{ type: "command", requestId, deviceId, command, params? }`

**Device command endpoint:**

| Method | Path                  | Description                                       |
| ------ | --------------------- | ------------------------------------------------- |
| `POST` | `/api/device/command` | Send a command to a connected device via a bridge |

Generic endpoint for custom tools and external callers (Android apps, scripts)
to send commands to devices. Looks up the device by ID, tries DeviceBridge
first, then falls back to the wearable connection manager. Request body:

```json
{ "device_id": "banglejs-1", "command": "B:200,100,200", "params": {} }
```

Response: `{ success: boolean, data?: unknown, error?: string }`. Returns 503 if
the device is not connected through any path, 400 for invalid input, 502 for
bridge errors.

### Wearable Data Streaming

A bridge app (entity-plexus on Android) sends sensor readings on behalf of the
devices it reports for — a watch it holds over Bluetooth, or the phone itself —
and receives commands over these endpoints. One client is one WebSocket, and it
may report for several devices. Two transports, same JSON protocol.

**Localhost / dev paths** (no auth proxy):

| Method | Path                 | Description                                          |
| ------ | -------------------- | ---------------------------------------------------- |
| `GET`  | `/api/device/stream` | WebSocket upgrade for real-time bidirectional stream |
| `POST` | `/api/device/data`   | HTTP fallback for sensor data ingestion              |

**Production paths** (gated by reverse-proxy `client_credentials` bearer auth):

| Method | Path                 | Description                                          |
| ------ | -------------------- | ---------------------------------------------------- |
| `GET`  | `/api/ingest/stream` | WebSocket upgrade for real-time bidirectional stream |
| `POST` | `/api/ingest`        | HTTP fallback for sensor data ingestion              |

Both path sets delegate to the same handlers. Use `/api/ingest/*` when behind an
auth proxy (the access-control rule only allows bearer-authenticated requests on
those paths). Use `/api/device/*` for localhost/dev without the proxy.

**Auth:** In production, the auth proxy validates the bearer token before the
request reaches Psycheros — no server-side JWT handling needed. In localhost/dev
mode, no auth header is required.

**Inbound (app → server):**

Sensor readings:

```json
{
  "device_id": "banglejs-1",
  "readings": [
    { "type": "sleep", "state": "deep", "timestamp": 1749300000000 },
    { "type": "hr", "bpm": 72, "movement": 0.35, "timestamp": 1749300000000 },
    {
      "type": "accel",
      "x": 0.12,
      "y": -0.03,
      "z": 9.81,
      "timestamp": 1749300000000
    },
    { "type": "battery", "percent": 85, "timestamp": 1749300000000 }
  ]
}
```

A location may carry the place in words, and how exact the fix is:

```json
{
  "device_id": "phone",
  "readings": [
    {
      "type": "gps",
      "lat": 47.6062,
      "lng": -122.3321,
      "accuracy": 12,
      "label": "Whole Foods Market, 1234 Main St, Seattle",
      "timestamp": 1749300000000
    }
  ]
}
```

An empty `readings` array is accepted as a keepalive; it does not count as
seeing the device.

Capabilities declaration (WebSocket only, optional):

```json
{
  "type": "capabilities",
  "device_id": "banglejs-1",
  "name": "Bangle",
  "kind": "watch",
  "streams": [
    { "id": "sleep", "label": "Sleep State" },
    { "id": "hr", "label": "Heart Rate", "unit": "bpm" }
  ]
}
```

`name` and `kind` are optional. A device with no profile yet is added from this
message: `id` from `device_id`, name from `name` (else the id), type from `kind`
(else `"unknown"`), enabled, with the announced streams. A profile that already
exists keeps its name and type and only gains streams it lacks.

Heartbeat: `{ "type": "ping" }` is accepted on its own, with no `device_id` or
`readings`.

Reading types: `sleep` (state: deep/light/awake), `hr` (bpm, movement?), `accel`
(x, y, z), `battery` (percent), `gps` (lat, lng, label?, accuracy?), `screen`
(on) have renderers of their own. A stream of any other type is kept and shown
as it is. A reading is anything with a `type` and a `timestamp` (epoch
milliseconds); `type` is a short plain word — letters, digits, `_ . : -`, at
most 64 characters — and anything else in a batch is dropped.

**Stream discovery:** When a capabilities message or sensor readings arrive with
stream types not yet configured on the device, Psycheros auto-registers them in
the device profile. A new stream takes the `label` its capabilities message
declared (else its id, made readable) and an XML tag made from its id. Both
WebSocket and HTTP paths trigger discovery. Config persists across device
disconnects, and an entry that exists is never changed by discovery.

**Outbound (server → app, WebSocket only):**

```json
{ "type": "command", "device_id": "banglejs-1", "command": "V(200)" }
{ "type": "ping" }
```

Commands are fire-and-forget — no response round-trip. The ping is the
keepalive: the server sends one every 30 seconds so that nothing between the
bridge and Psycheros reaps a quiet connection. A client should ignore message
types it does not know; answering `{ "type": "pong" }` is optional, and no
client is dropped for staying silent.

Any other message a client sends — one that is not a reading, a capability, a
ping or a pong — is delivered to the listeners registered on the connection
manager (`onMessage`, `src/wearable/connection-manager.ts`) and logged only when
nobody listens; `sendMessage(deviceId, payload)` sends arbitrary JSON the other
way. What those messages mean is the listener's and the bridge's business
([`wearables.md`](wearables.md), "Bridge socket"). Handled by
`WearableConnectionManager` in `src/wearable/connection-manager.ts`. Sensor
readings are cached in `WearableDataCache` (`src/wearable/cache.ts`) for
synchronous SA access.

**Manual override (`POST /api/home-device/control`):** Bypasses the entity/LLM
loop entirely. Request body:
`{ name: string, action: "on" | "off" | "status" }`. Works on any configured
device regardless of its `enabled` state — this is an emergency shutoff for
cases where the entity is malfunctioning. Returns
`{ success, message, powerState? }`.

### Lovense Settings

| Method | Path                         | Description                                                                        |
| ------ | ---------------------------- | ---------------------------------------------------------------------------------- |
| `GET`  | `/api/lovense-settings`      | Get current Lovense connection settings                                            |
| `POST` | `/api/lovense-settings`      | Save Lovense settings and hot-reload tool registry                                 |
| `POST` | `/api/lovense-settings/test` | Test connection to Lovense Connect bridge, returns connected toys                  |
| `GET`  | `/api/lovense-status`        | Quick connection check for header icon (3s timeout), returns `{ connected, toy? }` |

Settings stored in `.psycheros/lovense-settings.json`. Shape:
`{ "enabled": boolean, "connection": { "domain": string, "port": number, "secure": boolean }, "customInstructions": string }`.
Supports two modes: LAN Mode (port 20010, HTTP) and Game Mode (port 34568 mobile
/ 30010 PC, HTTPS). Domain format: `192-168-X-X.lovense.club` (dashes, not
dots). The `control_lovense` tool is auto-enabled when `enabled: true` and
domain is set. Toys in the `/test` and `/api/lovense-status` responses carry a
`functions` array (the function keys the toy supports, e.g.
`["vibrate", "thrusting"]`), reported when the Lovense Connect app includes
function names in its payload. The `control_lovense` tool speaks the full
Lovense function vocabulary — vibrate (+ per-motor `vibrate1`-`vibrate3`
channels), thrusting, oscillate, rotate, pump, fingering, suction, depth, and
stroke ranges — accepts several functions in ONE `set_speed` call via the
`speeds` object (comma-combined wire action, both motors of a two-function toy
at once), and takes a `toy` ID or array of IDs (several toys answer a single
call). Lovense also publishes a Toy Events API (WebSocket, toy-side state) —
parked as a future Flux Sensory Organ, not part of control. `customInstructions`
is injected into the entity's context as a `<lovense_preferences>` block inside
situational awareness, but only when a Lovense device is actually connected.
Settings page auto-reloads after save. The `/test` response includes a `raw`
field (alongside `toys`) carrying the unparsed Lovense Connect payload —
`apiCode`, the raw toys JSON string, and the parsed object — surfaced in a
collapsible panel under the toy cards. For diagnosing cross-platform
status-field quirks where `status === "1"` doesn't hold.

### Buttplug (Universal) Settings

| Method | Path                          | Description                                                                                          |
| ------ | ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/buttplug-settings`      | Get current Buttplug/WebSocket settings                                                              |
| `POST` | `/api/buttplug-settings`      | Save Buttplug settings and hot-reload tool registry                                                  |
| `POST` | `/api/buttplug-settings/test` | Test connection to Intiface Central, returns discovered devices                                      |
| `GET`  | `/api/buttplug-status`        | Quick connection check for header icon (2s timeout), returns `{ connected, deviceCount?, devices? }` |

Settings stored in `.psycheros/buttplug-settings.json`. Shape:
`{ "enabled": boolean, "websocketUrl": string, "customInstructions": string }`.
Connects to Intiface Central over WebSocket (default `ws://127.0.0.1:12345`).
The `control_toy` tool is auto-enabled when `enabled: true`.
`customInstructions` is injected into the entity's context as a
`<toy_preferences>` block inside situational awareness, but only when an
Intiface device is actually connected. Both Lovense and Buttplug status are
polled for the intimacy heart icon in the header.

### Image Gen Settings

| Method | Path                                      | Description                                                                                                                                                  |
| ------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`  | `/api/image-gen-settings`                 | Get current image generator settings (API keys masked)                                                                                                       |
| `POST` | `/api/image-gen-settings`                 | Save image generator settings and hot-reload tool registry                                                                                                   |
| `POST` | `/api/image-gen-settings/slot`            | Save one generator slot (preserves masked API keys)                                                                                                          |
| `POST` | `/api/image-gen-settings/duplicate`       | Clone a generator server-side (fresh id, " (copy)" name)                                                                                                     |
| `POST` | `/api/image-gen-settings/test`            | Generate a test image through one generator                                                                                                                  |
| `POST` | `/api/image-gen-settings/captioning-test` | Caption a tiny test image through the captioning config (unsaved values OK; returns `{success, latency, short, long}` or `{success: false, error, latency}`) |
| `POST` | `/api/image-gen-settings/reset`           | Reset to defaults (empty generators list)                                                                                                                    |

The test endpoint accepts unsaved form values: send `{generator}` and the masked
API keys are resolved from the saved config (same merge as the slot save). It
returns `{success: true, latency, imageDataUrl}` with a small data-URL preview,
or `{success: false, error, latency}` — always HTTP 200.

Settings stored in `.psycheros/image-gen-settings.json`. Shape:
`{ "generators": Array<ImageGenConfig>, "captioning": CaptioningSettings }`
where each generator config has id, name, description, enabled, nsfw, provider
(openrouter/gemini), and provider-specific settings (API keys, model, etc.).
Captioning settings have `enabled`, `provider` (gemini/openrouter), and
provider-specific settings (API key, model). The `generate_image` tool is
auto-enabled when any generator has `enabled: true`. The `describe_image` tool
is auto-enabled when captioning has a provider configured.

The `POST` handler supports partial updates: if the body contains only a
`captioning` field (no `generators`), only the captioning settings are merged
into existing settings. This prevents the common pattern of fetching masked
settings and writing them back from corrupting API keys.

### Anchor Images

| Method   | Path                     | Description                                                               |
| -------- | ------------------------ | ------------------------------------------------------------------------- |
| `GET`    | `/api/anchor-images`     | List all anchor images (metadata from DB)                                 |
| `POST`   | `/api/anchor-images`     | Upload anchor image (multipart: image file, label, description; max 10MB) |
| `PATCH`  | `/api/anchor-images/:id` | Update anchor image label/description                                     |
| `DELETE` | `/api/anchor-images/:id` | Delete anchor image (file + DB row)                                       |

Anchor images are stored in `.psycheros/anchors/` with metadata in the
`anchor_images` SQLite table. Used as style/character references by the
`generate_image` tool.

### Gallery Images

| Method | Path                  | Description                                                               |
| ------ | --------------------- | ------------------------------------------------------------------------- |
| `GET`  | `/api/gallery/images` | List all gallery images with pagination (`?offset=N&limit=N`, default 24) |

Scans `.psycheros/generated-images/` and `.psycheros/chat-attachments/`
directories, cross-references with the `messages` table for metadata (prompt,
generator, description for generated images; upload date for all). Returns JSON
with `{ totalSize, generatedCount, userCount, total, hasMore, images[] }`.
Anchor images are excluded (managed in their own tab). View-only — no delete
endpoint.

### Chat Attachments

| Method | Path                          | Description                                                             |
| ------ | ----------------------------- | ----------------------------------------------------------------------- |
| `POST` | `/api/chat-attachments`       | Upload image attachment for chat (multipart: attachment file; max 10MB) |
| `GET`  | `/chat-attachments/:filename` | Serve chat attachment image file                                        |

Attachments are stored in `.psycheros/chat-attachments/`. The chat request body
includes an optional `attachmentId` field and an optional `attachmentKind`
(`"image"`, the default, or `"audio"` — see "Audio Clips and Files"). Routing
depends on the active LLM profile's **Multimodal** toggle (declared per-profile,
off by default — never assumed from the model string; currently images only):

- **Toggle on**: the stored image is read server-side and rides the turn as a
  native `image_url` content part — the model sees the pixels. The persisted
  transcript keeps the path-only marker
  (`[USER_IMAGE: /chat-attachments/filename]`); pixels are transient, never
  stored in the transcript.
- **Toggle off** (default): if captioning is configured, the attachment is
  auto-captioned via the configured vision model and prefixed to the user
  message as `[USER_IMAGE: /chat-attachments/filename | Caption: description]`.
  If captioning fails or is not configured, falls back to
  `[USER_IMAGE: /chat-attachments/filename]`.

The same rule governs Discord image attachments (the profile toggle is
authoritative there too — the old unknown-model-string vision guess is gone).
Upload limit: 16MB (image/jpeg, png, gif, webp).

### Audio Clips and Files

Audio clips recorded in the chat bar and audio files sent to a conversation
(design: [`design/audio-clips.md`](design/audio-clips.md)). Files live under
`.psycheros/audio/{clips,uploads,entity}/` — the folder a container keeps, and
one the entity export never bundles.

| Method | Path                                    | Purpose                                                                                                          |
| ------ | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/audio/clips`                      | Store a clip or an audio file (multipart)                                                                        |
| `GET`  | `/audio/<kind>/<filename>`              | Serve one, with byte ranges (`<audio>` asks for them)                                                            |
| `GET`  | `/api/audio/status`                     | `{ micAvailable }` — whether holding Send can record a clip (audio clips enabled AND something can hear one)     |
| `POST` | `/api/audio/settings`                   | Overlay: `enabled` (the audio-clips switch), `listener` (a listening profile's id, `"none"`) and `retentionDays` |
| `POST` | `/api/audio/purge`                      | Delete every clip and audio file now (`{ purged }`)                                                              |
| `POST` | `/api/messages/:id/retry-understanding` | Listen again to an unheard clip; rewrites the message                                                            |

`POST /api/audio/clips` takes `kind` (`clip` or `upload`) and `wav` — a 16 kHz
mono WAV, which the browser writes (the server never decodes). An upload also
carries `file` (the original bytes, for playback) and `name`. It answers
`{ id, url, audioKind, name, durationMs, duration }`, which the chat send uses
as `attachmentId` with `attachmentKind: "audio"`.

The listening runs once, right before the turn: the active model itself when its
"Accepts audio" toggle is on, otherwise the listening profile the Clips tab
names. Whatever the service answers is stored word for word inside the marker:

```
[USER_AUDIO: /audio/clips/<id>.wav | audio clip, 0:41 | <answer>]
[USER_AUDIO: /audio/uploads/<id>.mp3 | audio file, song.mp3, 3:12 | <answer>]
[USER_AUDIO: /audio/clips/<id>.wav | audio clip, 0:41] <typed text> (not understood yet: <why>)
```

The entity's own clips come from the `audio_clip` tool: a 24 kHz WAV under
`audio/entity/`, attached to the tool-result message as `metadata.audio`
(`path`, `filePath`, `text`, `durationMs`) — the same sidecar pattern as a
generated image. They are spoken in the voice calls use, never age out and never
play by themselves.

### Generated Images

| Method | Path                          | Description                  |
| ------ | ----------------------------- | ---------------------------- |
| `GET`  | `/generated-images/:filename` | Serve a generated image file |
| `GET`  | `/anchors/:filename`          | Serve an anchor image file   |

### Tools Settings

| Method   | Path                         | Description                                                                                                                                   |
| -------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/tools-settings`        | Get all tools metadata, categories, current overrides, and custom tool names                                                                  |
| `POST`   | `/api/tools-settings`        | Save tool overrides and hot-reload registry (`{ "toolOverrides": { "shell": true, ... } }`)                                                   |
| `POST`   | `/api/tools-settings/toggle` | Switch one built-in tool on or off (`{ name, enabled }`) — an overlay                                                                         |
| `POST`   | `/api/custom-tools/upload`   | Upload a custom tool `.js` file (multipart/form-data, field `tool`, max 100KB); writes to `.psycheros/custom-tools/` and hot-reloads registry |
| `DELETE` | `/api/custom-tools/:name`    | Delete a custom tool by name; removes file from `.psycheros/custom-tools/` and hot-reloads registry                                           |

Settings stored in `.psycheros/tools-settings.json`. Shape:
`{ "toolOverrides": Record<string, boolean> }`. When this file exists, overrides
take precedence over `PSYCHEROS_TOOLS` env var.

The custom tools upload endpoint accepts a `multipart/form-data` request with a
`tool` field containing the `.js` file. On success, the file is written to
`custom-tools/<filename>` inside `.psycheros/` and the custom tool registry is
reloaded. Returns `{ "success": true, "toolName": "..." }` or
`{ "success": false, "error": "..." }`.

### MCP

| Method | Path            | Description               |
| ------ | --------------- | ------------------------- |
| `POST` | `/api/mcp/sync` | Manually trigger MCP sync |

### System Admin

| Method       | Path                                                        | Description                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`        | `/fragments/admin`                                          | Admin hub with tab navigation                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET`        | `/fragments/admin/diagnostics`                              | Diagnostics dashboard HTML fragment                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`        | `/fragments/admin/logs`                                     | Log viewer HTML fragment                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET`        | `/fragments/admin/jobs`                                     | Scheduled jobs dashboard HTML fragment                                                                                                                                                                                                                                                                                                                                                                               |
| `GET`        | `/fragments/admin/actions`                                  | Actions panel HTML fragment                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET`        | `/fragments/settings/connections`                           | External connections hub (Channels, Home, Web Search tabs)                                                                                                                                                                                                                                                                                                                                                           |
| `GET`        | `/fragments/settings/connections/discord`                   | Discord connection settings fragment                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`        | `/fragments/settings/connections/home`                      | Home automation settings fragment                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`        | `/fragments/settings/vision`                                | Vision settings hub (Generators, Anchors, Gallery tabs)                                                                                                                                                                                                                                                                                                                                                              |
| `GET`        | `/fragments/settings/vision/generators`                     | Generators tab content (HTMX fragment)                                                                                                                                                                                                                                                                                                                                                                               |
| `GET`        | `/fragments/settings/vision/captioning`                     | Captioning editor page (HTMX fragment)                                                                                                                                                                                                                                                                                                                                                                               |
| `GET`        | `/fragments/settings/vision/anchors`                        | Anchors tab content (HTMX fragment)                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`        | `/fragments/settings/vision/gallery`                        | Gallery tab content (HTMX fragment, server-rendered)                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`        | `/fragments/settings/vision/image-gen/new`                  | New image generator config fragment                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`        | `/fragments/settings/vision/image-gen/:id`                  | Edit image generator config fragment                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`        | `/fragments/settings/tools`                                 | Tools settings UI fragment                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET`        | `/fragments/settings/sa`                                    | Situational Awareness settings fragment                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`        | `/fragments/settings/vault`                                 | Data Vault management fragment                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET`        | `/fragments/settings/vault/:id`                             | Vault document detail/edit fragment                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`        | `/fragments/settings/entity-core`                           | Entity Core hub with tab navigation                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`        | `/fragments/settings/entity-core/overview`                  | Entity Core overview tab (ping-based connection status, graph stats, extraction pipeline health, sync)                                                                                                                                                                                                                                                                                                               |
| `GET`        | `/fragments/settings/entity-core/llm`                       | Entity Core LLM settings tab                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET`        | `/fragments/settings/entity-core/graph`                     | Knowledge Graph visualization tab                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`        | `/fragments/settings/entity-core/maintenance`               | Entity Core maintenance tab (batch populate, embed)                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`        | `/fragments/settings/entity-core/snapshots`                 | Snapshot browser tab                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`        | `/fragments/entity-core/snapshots/:id`                      | Snapshot preview fragment                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET`        | `/fragments/settings/memories`                              | Memories tabbed view fragment                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET`        | `/fragments/settings/memories/search?q=`                    | Search memories across all granularities (uses entity-core `memory_search`)                                                                                                                                                                                                                                                                                                                                          |
| `GET`        | `/fragments/settings/memories/:granularity`                 | Memory file list fragment (daily/weekly/monthly/yearly/significant). Query params: `offset` (pagination), `before`, `after` (date range, YYYY-MM-DD)                                                                                                                                                                                                                                                                 |
| `GET`        | `/fragments/settings/memories/:granularity/:date`           | Memory editor fragment                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET`        | `/api/admin/diagnostics`                                    | JSON diagnostics snapshot (all subsystems)                                                                                                                                                                                                                                                                                                                                                                           |
| `GET`        | `/api/admin/logs`                                           | JSON log entries with filtering (`?level=`, `?component=`, `?limit=`, `?since=`). Entries below the configured floor (default `info`) are dropped before reaching the buffer — see [Log Levels](configuration.md#log-levels).                                                                                                                                                                                        |
| `GET`        | `/api/admin/logs/entries`                                   | HTML partial of log entries (same query params as above)                                                                                                                                                                                                                                                                                                                                                             |
| `GET`        | `/api/admin/jobs`                                           | JSON scheduled jobs status                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET`        | `/api/admin/jobs/rows`                                      | HTML partial of job table rows                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST`       | `/api/admin/jobs/:id/trigger`                               | Manually trigger a scheduled job                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST`       | `/api/admin/actions/batch-populate`                         | Run batch-populate-graph script (`{ days, granularity, dryRun, verbose }`)                                                                                                                                                                                                                                                                                                                                           |
| `POST`       | `/api/admin/actions/add-instance-suffix`                    | Add instance suffix to old memory files (`{ instanceId, apply, scopes }`)                                                                                                                                                                                                                                                                                                                                            |
| `GET`        | `/fragments/admin/entity-data`                              | Entity Data tab (export/import UI)                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET`        | `/api/admin/entity-data/export/sizes`                       | What each export part would hold: `{ parts: { entity, media, settings } }`, each `{ files, bytes }`                                                                                                                                                                                                                                                                                                                  |
| `GET`/`POST` | `/api/admin/entity-data/export?parts=entity,media,settings` | One archive with the asked-for parts, streamed (no size ceiling). Without `parts`, the entity part alone. Named `<entity>-export-<parts joined with +>[-without-entity-core]-<date>.zip`. `GET` is the browser's own download: a zip, or an HTML page offering the archive without entity-core when it could not be reached. `POST` (the launcher) gets a zip or JSON `{ partial: true, error, message }`            |
| `POST`       | `/api/admin/entity-data/export?partial=1`                   | The same archive without entity-core's data (identity, memories, graph)                                                                                                                                                                                                                                                                                                                                              |
| `POST`       | `/api/admin/entity-data/import`                             | Restore an export archive (body = the zip, streamed to a file first). Streaming NDJSON response with phases: `settings` → `media` → `validate` → `conversations` → `lorebooks` → `pulses` → `messages` → `vault` → `images` → `anchors` → `entity-core` → `sync` → `cleanup` → `done`; `done` carries `details` incl. `settings`, `media`, `restart_required`. Older single-part archives restore as the entity part |
| `POST`       | `/api/admin/entity-data/restore-conversations`              | Additive merge of conversations from a Psycheros `conversations.json` file (multipart form: `file`, `embed`). Streaming NDJSON response with phases: `db` → `embed` → `done`                                                                                                                                                                                                                                         |
| `POST`       | `/api/admin/data-migration/graph`                           | Import knowledge graph from entity-loom `.db` file (multipart form: `file`, `embed`). Streaming NDJSON response with phases: `restart` → `db` → `embed` → `done`                                                                                                                                                                                                                                                     |

### Pulse

| Method   | Path                                  | Description                                                        |
| -------- | ------------------------------------- | ------------------------------------------------------------------ |
| `GET`    | `/api/pulses`                         | List all pulses                                                    |
| `POST`   | `/api/pulses`                         | Create a new pulse (JSON body)                                     |
| `GET`    | `/api/pulses/:id`                     | Get single pulse                                                   |
| `PUT`    | `/api/pulses/:id`                     | Update a pulse                                                     |
| `DELETE` | `/api/pulses/:id`                     | Delete a pulse                                                     |
| `POST`   | `/api/pulses/:id/trigger`             | Manual trigger                                                     |
| `POST`   | `/api/pulses/:id/stop`                | Abort a running Pulse                                              |
| `GET`    | `/api/pulses/running/:conversationId` | Get pulse ID running for a conversation                            |
| `POST`   | `/api/webhook/pulse/:id`              | Webhook trigger (Bearer token auth)                                |
| `GET`    | `/api/pulses/runs`                    | List pulse runs (paginated, filterable by `?pulseId=`, `?status=`) |
| `GET`    | `/api/pulses/:id/runs`                | Runs for a specific pulse                                          |
| `GET`    | `/api/pulses/runs/:runId`             | Single run details                                                 |
| `GET`    | `/fragments/settings/pulse`           | Main tabbed Pulse view (Prompts + Execution Log)                   |
| `GET`    | `/fragments/settings/pulse/new`       | New Pulse editor                                                   |
| `GET`    | `/fragments/settings/pulse/:id/edit`  | Edit Pulse editor                                                  |
| `GET`    | `/fragments/settings/pulse/list`      | Prompt list partial (for HTMX reload)                              |
| `GET`    | `/fragments/settings/pulse/log`       | Execution log partial (paginated)                                  |

### Flux (Nervous System)

Conversation-hosted consciousness (2026-09-14): Flux starts FROM a conversation
— that conversation hosts the Ego for the run (dialogue posts live into it); the
Subconscious/Sensory layers stay a global conversation-agnostic undercurrent.
One instance; off unless started.

| Method | Path                              | Purpose                                                                                                                                                                                                                          |
| ------ | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/flux/status`                | State (running/paused/stopped), host conversation + title, mood, familiarity pool, Sensory Organ health                                                                                                                          |
| `GET`  | `/api/flux/settings`              | Flux settings                                                                                                                                                                                                                    |
| `POST` | `/api/flux/settings`              | Save settings (auto-restarts; the host binding is preserved)                                                                                                                                                                     |
| `POST` | `/api/flux/start`                 | Start Flux. Body `{ "conversationId": "…" }` binds the Ego to that conversation (absent body → legacy Flux Space). **Refuses** (`ok:false`, clear message) when already active on a different conversation; a bare start resumes |
| `POST` | `/api/flux/pause`                 | Pause ticking (state preserved; the session log stays readable)                                                                                                                                                                  |
| `POST` | `/api/flux/stop`                  | Full stop                                                                                                                                                                                                                        |
| `POST` | `/api/flux/restart`               | Stop + start (host binding preserved)                                                                                                                                                                                            |
| `GET`  | `/api/flux/entries?since=&limit=` | Durable ambient timeline                                                                                                                                                                                                         |
| `POST` | `/api/flux/message`               | User message into the hosted Ego session (`{ content }`)                                                                                                                                                                         |
| `GET`  | `/api/flux/session`               | The Ego session log (dialogue rows from the host conversation's messages + session entries)                                                                                                                                      |
| `POST` | `/api/flux/session/edit`          | Edit one session entry's content (pause-edit-resume flow)                                                                                                                                                                        |
| `POST` | `/api/flux/clear`                 | Clear observations/timeline/textures (dialogue + mood preserved)                                                                                                                                                                 |
| `GET`  | `/fragments/flux/:conversationId` | The Flux overlay fragment (markup + JSON config; logic lives in `web/js/flux.js`)                                                                                                                                                |
| `GET`  | `/flux`                           | The standalone legacy page (kept during transition)                                                                                                                                                                              |

SSE events (persistent channel): `flux_entry` (dialogue + ambient rows),
`flux_generating`, `flux_ego_thinking` (streamed fragments), `flux_tool_call`,
`flux_organ_health`. Dialogue writes also push conversation-scoped `dom_update`
events so an open conversation view renders hosted dialogue live.

### Avatar Display

| Method   | Path                                    | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`    | `/api/avatar/settings`                  | Avatar display settings — globals composed with the WORN look's discovered visual fields; optional `?conversationId=` composes that conversation's look (the entity dresses scenes via the avatar tool), absent = the default; `lookKey` is the worn look's folder name — how a custom avatar source knows which look is on                                                                                                    |
| `POST`   | `/api/avatar/settings`                  | Save global settings (overlay-merge; invalid fields fall back to current, not default; a `vrmZoom`/`vrmBrightness` post routes to the active look's manifest; posting `enabled: true` without a mode flips display on)                                                                                                                                                                                                         |
| `POST`   | `/api/avatar/image`                     | Upload the stand-in image or a sprite slot into a look's directory (multipart: `file`, `type` = `standin` \| `sprite-neutral` \| `mood`; optional `term` picks the mood when browsing, optional `look` targets a non-active look; a trailing number in the filename is a variant take — `anger2.png` = take 2 of anger; a first upload into a missing look creates it)                                                         |
| `POST`   | `/api/avatar/model`                     | Upload a VRM model (multipart `file`, `.vrm`, ≤64 MB; the original filename is kept and replaces other `.vrm` in the look — one model per look; optional `look` field)                                                                                                                                                                                                                                                         |
| `GET`    | `/api/avatar/animations`                | The MERGED motion-pool manifest (shared + the look's overrides; each entry: URL with mtime `?v=`, `kind` bvh\|vrma, size, emotion term + umbrella, `own`/`overrides` flags). Default: the worn look's merged pool; `?look=` pins a look; `?pool=shared` pins the plain shared library (the hub)                                                                                                                                |
| `POST`   | `/api/avatar/animations`                | Batch-upload motion clips (multipart `files`, multiple; `.bvh`/`.vrma`, ≤24 MB each, ≤40 per batch; filenames sanitized but preserved — they're the vocabulary; `pool=shared` targets the shared library, else the look's own override layer where same-named files override and new names add; replacing a file is allowed, the `?v=` stamp busts client caches; response carries the refreshed manifest)                     |
| `DELETE` | `/api/avatar/animations/:file`          | Remove a clip — `pool=shared` from the shared library, else from the look's own layer                                                                                                                                                                                                                                                                                                                                          |
| `DELETE` | `/api/avatar/look/:key/anim-pool`       | Remove ALL of the look's own animation files (its override layer); the shared library stands                                                                                                                                                                                                                                                                                                                                   |
| `GET`    | `/api/avatar/mood?conversationId=`      | The conversation's current mood sample (last entity turn; null until the first)                                                                                                                                                                                                                                                                                                                                                |
| `GET`    | `/api/avatar/mood-sprites`              | The worn look's mood sprites (variant URL lists per term) + umbrella assignment + the grouped emotion vocabulary; optional `?conversationId=`                                                                                                                                                                                                                                                                                  |
| `DELETE` | `/api/avatar/mood-sprite/:term`         | Remove a mood term's variant files from the active look's directory                                                                                                                                                                                                                                                                                                                                                            |
| `POST`   | `/api/avatar/look`                      | Create a wardrobe look (`{name, source}` — source is a built-in (image, sprites, vrm) or any plugin-declared source id; creation does NOT change the everyday default); `{name}` alone sets the existing look as default                                                                                                                                                                                                       |
| `PATCH`  | `/api/avatar/look/:key`                 | Edit a look (`{name}` required, optional `{description}` — one line, shown to the entity with the look — per-look emote profile overrides `emoteTrigger` speech\|messages\|never, `emoteWindowLoops`, `emoteWindowSeconds` (null/empty = inherit the global), and the per-look visual knobs `vrmZoom`/`vrmBrightness`/`spriteZoom` (0.5–3, clamped; name optional — the current name stands); the directory slug is immutable) |
| `POST`   | `/api/avatar/look/:key/rescan`          | A plugin placed a file the host scans for under a custom-source look (a named action's `sprite-special-<term>.<ext>` picture or `specials/<term>.<bvh\|vrma>` clip): scan the look again, tell live surfaces, answer `{ specials }`                                                                                                                                                                                            |
| `DELETE` | `/api/avatar/look/:key`                 | Remove a look — its directory dies with it (never the active or only one)                                                                                                                                                                                                                                                                                                                                                      |
| `GET`    | `/fragments/settings/avatar`            | Avatar settings fragment (globals + the looks hub)                                                                                                                                                                                                                                                                                                                                                                             |
| `GET`    | `/fragments/settings/avatar/looks/:key` | A look's edit sub-view (`new` = create mode; a custom-source look renders its plugin's assets section)                                                                                                                                                                                                                                                                                                                         |

Static: `/avatar-assets/*` serves `<dataRoot>/.psycheros/avatar/` (the shared
`animations/` pool); `/avatar-assets/looks/<key>/…` serves a wardrobe look's
directory (one extra level, or two for a look's own `animations/` — user assets,
never committed). Browser API: `window.PsycherosAvatar` (mode/source control,
uploads, mood picks, `setMood`, look management,
`setState({speaking, thinking, mood, pose})`, `registerSource` for out-of-tree
avatar sources — the author's guide, with a template plugin, is
[`avatar-pipelines.md`](avatar-pipelines.md)). SSE on the persistent channel:
`avatar_mood` (each conversation's mood beat), `avatar_pose` (the entity took a
pose — `{conversationId, file, url, sustained}`; `file` is null for a return to
rest, and `url` is the motion clip's address, for a renderer that fetches it
itself), `avatar_settings_changed` (any avatar settings mutation — multi-tab
sync). The entity's `avatar` omnitool (emote/pose/change) drives all three.
Design: [`design/avatar-surface.md`](design/avatar-surface.md).

### Voice Chat

Settings > Audio is three tabs — Profiles (voices and listening services),
Calls, Clips — over one saved shape: `voices[]`, `listening[]`, `calls` (the two
picks and the call behaviour) and the top-level switches, in
`.psycheros/voice-settings.json` (`format: 2`). A live call still receives one
composed `VoiceProfile` (`composeCallProfile`); the old bundled profiles are
split at load, with the old files kept as `*.v1.bak`.

| Method | Path                            | Purpose                                                                                  |
| ------ | ------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET`  | `/api/voice/status`             | `{ enabled, ready, voiceId, voiceName, listeningId, listeningName, … }`                  |
| `GET`  | `/api/voice/settings`           | The settings, every API key masked                                                       |
| `POST` | `/api/voice/settings`           | Overlay: `enabled`, `pttKeys`, `cameraFrames*`, `voiceChatDebug`, `calls`, `clipVoiceId` |
| `POST` | `/api/voice/voice`              | Add or replace one voice (`{ voice }`; a masked key keeps the saved one)                 |
| `POST` | `/api/voice/voice/delete`       | Remove one voice (`{ id }`)                                                              |
| `POST` | `/api/voice/listening`          | Add or replace one listening service (`{ listening }`)                                   |
| `POST` | `/api/voice/listening/delete`   | Remove one listening service (`{ id }`)                                                  |
| `POST` | `/api/voice/settings/duplicate` | Copy a voice or a listening service (`{ kind, id }`)                                     |
| `POST` | `/api/voice/test-tts`           | Speak a line with the voice in the form (returns audio bytes)                            |
| `POST` | `/api/voice/test-listening`     | One real request with the listening service in the form                                  |
| `POST` | `/api/voice/read-aloud`         | Speak a stored message in the call's voice                                               |
| `GET`  | `/api/voice/ws?conversationId=` | Voice session WebSocket                                                                  |

A save is always an overlay or a single profile: nothing posts the whole
settings object (a whole-object post from mid-call used to race the keep-alive
job's write). The WebSocket carries JSON control messages plus binary Int16 PCM
mono audio frames in both directions — 16kHz frames from the browser (mic audio
for server-side STT), 24kHz frames from the daemon (TTS playback). The daemon
pushes a `{type: "keepalive"}` JSON message every 20s while a session is active
— proxy-chain idle-timer insurance (clients ignore the type). Protocol and
architecture: [`VOICE_CHAT_UX.md`](VOICE_CHAT_UX.md).

### External MCP Servers

The entity as a client of external MCP servers (`src/mcp-servers/`, design at
`docs/design/mcp-servers.md`). Config: `.psycheros/mcp-servers.json`. Sensitive
header values (`authorization`/`token`/`key`/`secret` keys) are masked in
responses; saves restore them from the stored config.

| Method | Path                    | Purpose                                                                      |
| ------ | ----------------------- | ---------------------------------------------------------------------------- |
| `GET`  | `/api/mcp-servers`      | Masked server list + live connection states (tools/resources/prompts counts) |
| `POST` | `/api/mcp-servers`      | Save the server list; connects/disconnects and re-syncs registered tools     |
| `POST` | `/api/mcp-servers/test` | One-off connect + discovery for one config (no live-connection side effects) |

Opted-in tools register live as `mcp_<server-id>_<tool-name>`; the
`mcp_resources` and `mcp_prompts` gateway tools appear whenever any server is
connected. The Plugins settings fragment (`/fragments/settings/plugins`) renders
the MCP Servers section.

### Workspace

| Method | Path                                     | Purpose                                               |
| ------ | ---------------------------------------- | ----------------------------------------------------- |
| `GET`  | `/api/workspace/status`                  | Capabilities, active sessions, what waits on the user |
| `GET`  | `/api/workspace/sessions`                | Active sessions                                       |
| `GET`  | `/api/workspace/sessions/:id`            | Single session detail                                 |
| `POST` | `/api/workspace/sessions/:id/respond`    | Answer a pending query → resume                       |
| `POST` | `/api/workspace/sessions/:id/cancel`     | User killswitch                                       |
| `POST` | `/api/workspace/sessions/:id/pin`        | Toggle retention exemption (`{pinned: bool}`)         |
| `GET`  | `/api/workspace/queries`                 | Pending questions                                     |
| `POST` | `/api/workspace/queries/:id/suspend`     | Toast idle timer → resolve blocked tool call          |
| `GET`  | `/api/workspace/approvals`               | Pending write proposals                               |
| `POST` | `/api/workspace/approvals/:id/:decision` | Approve/deny a write proposal                         |
| `POST` | `/api/workspace/settings`                | Save workspace settings                               |
| `POST` | `/api/workspace/mcp/:conversationId`     | MCP JSON-RPC endpoint for OpenCode                    |

The `:sessionId` path params and the MCP endpoint's `:conversationId` accept
either ID form — the handlers look up by workspace session ID or conversation
ID. Subsystem deep reference: [`workspace.md`](workspace.md).

## Related Source Files

| File                                 | Purpose                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `src/server/routes.ts`               | All API endpoint handlers                                                                                   |
| `src/server/admin-routes.ts`         | Admin panel route handlers                                                                                  |
| `src/server/admin-templates.ts`      | Admin panel HTML rendering                                                                                  |
| `src/server/diagnostics.ts`          | Diagnostics snapshot aggregation                                                                            |
| `src/server/logger.ts`               | Log capture ring buffer                                                                                     |
| `src/server/sse.ts`                  | SSE encoding utilities                                                                                      |
| `src/server/broadcaster.ts`          | Persistent SSE channel (EventBroadcaster)                                                                   |
| `src/server/state-changes.ts`        | Unified state mutations                                                                                     |
| `src/server/ui-updates.ts`           | Reactive DOM updates                                                                                        |
| `src/server/templates.ts`            | HTML rendering for fragments                                                                                |
| `src/tools/tools-settings.ts`        | Tool settings types, categories, persistence                                                                |
| `src/tools/custom-loader.ts`         | Dynamic custom tool loader                                                                                  |
| `src/pulse/engine.ts`                | Pulse scheduling and execution engine                                                                       |
| `src/pulse/routes.ts`                | Pulse CRUD and trigger API handlers                                                                         |
| `src/pulse/templates.ts`             | Pulse settings UI rendering                                                                                 |
| `src/llm/discord-settings.ts`        | Discord settings type, persistence, token masking                                                           |
| `src/llm/home-settings.ts`           | Home automation settings type, persistence                                                                  |
| `src/tools/control-device.ts`        | Home automation tool (Shelly Plug local HTTP API)                                                           |
| `src/llm/ble-settings.ts`            | Device bridge settings type, persistence                                                                    |
| `src/server/device-bridge.ts`        | DeviceBridge singleton — WebSocket routing, command/response, inbound buffer                                |
| `src/wearable/connection-manager.ts` | WearableConnectionManager singleton — entity-plexus WebSocket connections, fire-and-forget commands         |
| `src/wearable/cache.ts`              | WearableDataCache singleton — latest sensor readings per device, synchronous SA snapshot                    |
| `src/wearable/types.ts`              | Sensor reading types (sleep, hr, accel, battery, gps, screen), wire protocol types                          |
| `src/tools/ble-device.ts`            | Bridge device tool (`ble_device` — send, query, list); tries the browser gateway, then the wearable manager |
| `src/llm/lovense-settings.ts`        | Lovense settings type, persistence, LAN/Game Mode config                                                    |
| `src/llm/buttplug-settings.ts`       | Universal toy control settings type, persistence, WebSocket URL config                                      |
| `src/tools/control-lovense.ts`       | Lovense device control tool (state-based patterns, speed, presets)                                          |
| `src/tools/control-buttplug.ts`      | Universal toy control tool (`control_toy`, vibration/rotation/position/oscillate/constrict, pattern engine) |
| `src/llm/image-gen-settings.ts`      | Image generator + captioning config type, persistence, API key masking                                      |
| `src/tools/generate-image.ts`        | Image generation tool (OpenRouter, Gemini), auto-captioning                                                 |
| `src/tools/describe-image.ts`        | Image captioning tool (Gemini, OpenRouter), shared caption logic                                            |
| `src/voice/session-manager.ts`       | VoiceSessionManager singleton — session lifecycle, multi-device lock, idle timeout                          |
| `src/voice/pipeline.ts`              | WalkieTalkieSession — per-session walkie-talkie state machine                                               |
| `src/workspace/supervisor.ts`        | WorkspaceSupervisor singleton — OpenCode spawn, event stream, stall watchdog                                |
| `src/workspace/engaged-runner.ts`    | Turn-based entity↔OpenCode loop, suspend/resume                                                             |
