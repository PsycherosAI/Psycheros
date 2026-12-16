# MCP Server Hookups

Design rulings (owner, 2026-11-20):

- **Lives in Plugins Settings** — a "MCP Servers" section beside installed
  plugins. Extension-flavored surfaces belong together.
- **Both transports** — local stdio servers (Claude-Desktop-style command
  config) and remote streamable-HTTP servers (URL + headers).
- **Per-tool opt-in** — a connected server's tools are OFF until toggled on;
  toggles live in the MCP section (the custom-tools pattern — dynamic tools are
  governed where they're listed, not in Tools settings overrides).
- **Resources and prompts included** — whatever the server is made of is
  reachable, via gateway tools (below), so no new context plumbing.
- **Canonical line** — external servers add CAPABILITIES only. Identity and
  memory stay entity-core's; no external server is ever wired as a second brain.
  Memory-shaped capabilities (a village notebook) are fine — they're tools the
  entity uses, not canonical stores.

## Shape

`src/mcp-servers/` — settings (`.psycheros/mcp-servers.json`), a manager
singleton (SDK `Client` over stdio/HTTP transports; connect, cache
tools/resources/prompts, call with timeout, status), and a tool bridge.

- **Tool namespacing**: `mcp_<server-id>_<tool-name>` — server ids are slugs;
  collisions with built-ins are structurally impossible and the entity sees
  which village a tool belongs to.
- **Gateway tools** (present once ≥1 enabled server has connected):
  `mcp_resources` (list/read by URI) and `mcp_prompts` (list/run with args). One
  pair globally — not per server — to keep context cost flat.
- **Registration**: the manager registers/unregisters into the live
  `ToolRegistry` (the custom-tools path), so connect/toggle changes apply
  without restart; tool definitions carry the server's own schema and
  description verbatim.
- **Security framing**: an MCP server is trusted local/remote code the OPERATOR
  chose, same trust class as plugins. Stdio env vars are user-configured per
  server, passed with a minimal system env.

## Connection lifecycle

A connection is not expected to last. Hosted servers forget their sessions
(streamable HTTP answers 404 once the id is stale), local processes die. Until
2026-12-15 the manager cached "connected" when it connected and never looked
again: every later request failed, the settings card still said connected, and
only toggling the server off and on brought it back. Rulings (owner, 2026-12-15;
a hosted server's report of losing a mailbox this way):

- **A session the server no longer knows is replaced, and the refused request is
  sent once more** with the saved config. It never ran, so the replay is safe,
  and the entity does not see it.
- **A rejected credential (HTTP 401) is never retried** — a fresh session cannot
  fix it. The session ends, the card says so, and the entity's call returns that
  sentence. Saving a new key reconnects.
- **Nothing that may have run is replayed.** A failure mid-request is returned
  as the error it is.
- **The last good lists are what the entity is offered**, for as long as the
  server is enabled — tools never appear or vanish mid-conversation over a
  dropped session. A server that declares tools and cannot list them has NOT
  connected ("connected, 0 tools" was the other half of the report).
- **No reconnect loops.** Nothing reconnects on its own. A session is opened by
  a request that needs one, by a save that finds the server absent, in error, or
  saved with a different transport, and by Refresh. A local process that dies is
  marked; the next request starts it again.
- **Refresh is a forced reconnect** (`POST /api/mcp-servers/reconnect`). It used
  to re-save the list, which only retried servers already in error.
- **What the page cannot hold comes from the stored config on every route that
  uses a server as the page sent it** — save and Connect & Browse both: the real
  value behind a masked secret, in a header or an environment variable (names
  matching `authorization|token|key|secret` are masked). The editor's
  **Environment variables** box arrived 2026-12-15; before it, env was set by
  hand in `mcp-servers.json` and a save from the editor erased it. A stdio
  transport with no env at all keeps the stored one; an env box the page sends
  is what counts.
- **No keepalive ping** (declined 2026-12-15): a request that needs a session
  opens one, and background traffic to third-party servers would only buy an
  earlier red dot.

`tests/mcp_servers_lifecycle_test.ts` pins all of it against
`tests/fixtures/mcp-http-standin.ts`, a hand-written stateful HTTP MCP endpoint
that can forget its sessions, rotate its key, or fail a listing.

## Future (not v1)

Plugin manifests may ship/declare MCP servers (a village distributed as a plugin
with its server + browser assets) — rides on this manager.
