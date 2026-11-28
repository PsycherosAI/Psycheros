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
- **Gateway tools** (present when ≥1 server is enabled + connected):
  `mcp_resources` (list/read by URI) and `mcp_prompts` (list/run with args). One
  pair globally — not per server — to keep context cost flat.
- **Registration**: the manager registers/unregisters into the live
  `ToolRegistry` (the custom-tools path), so connect/toggle changes apply
  without restart; tool definitions carry the server's own schema and
  description verbatim.
- **Security framing**: an MCP server is trusted local/remote code the OPERATOR
  chose, same trust class as plugins. Stdio env vars are user-configured per
  server, passed with a minimal system env.

## Future (not v1)

Plugin manifests may ship/declare MCP servers (a village distributed as a plugin
with its server + browser assets) — rides on this manager.
