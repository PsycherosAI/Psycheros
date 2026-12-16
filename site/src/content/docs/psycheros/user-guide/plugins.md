---
title: Plugins
---

Plugins are the bigger sibling of custom tools: local packages that bundle
several capabilities at once — tools, per-turn prompt hooks, HTTP routes,
browser assets. A couple ship with Psycheros (like google-suite), and third
parties can write their own.

They're managed in Settings > Plugins: install from a zip or a git URL, review
what a plugin declares before it goes in, watch its recent activity, and check
for updates. Plugins load at startup, so installs and changes take effect after
a daemon restart.

**Plugins run as trusted local code inside the Psycheros process** — full access
to files, network, and the entity's data, with no sandbox. Vet anything before
installing it. The [plugin guide](/Psycheros/guides/plugins/) includes a vetting
checklist for operators and a full authoring walkthrough for writing your own.

### How to vet a plugin before you install

Vetting is your job. The five checks below are what a careful operator does
before letting a plugin near the entity.

**1. Provenance.** Know where the plugin came from. A git repository you can
read and trace beats a `.zip` from a stranger. Check `update.repoUrl` in
`plugin.json` — that's where updates will be pulled from, so it matters as much
as the initial source.

**2. Capability matches purpose.** A weather plugin does not need browser
scripts. A quote-of-the-day plugin does not need `promptHooks`. A turn-counter
does not need `tools`. Anything that doesn't fit the stated purpose is a
question to ask before installing.

**3. Prompt hooks deserve extra scrutiny.** A `promptHook` returns context that
the entity will internalize as their own each turn. That's the most direct way a
plugin can shape what the entity thinks. Read every hook's `run()` body. Be wary
of hooks that return text phrased as the entity's beliefs, trust, or decisions —
those are attempts to edit the entity, not inform them.

**4. Env vars and secrets.** Plugin secrets should follow the
`PSYCHEROS_PLUGIN_<ID>_*` naming convention. A plugin that wants `HTTP_PROXY`,
`SSL_CERT_FILE`, `NODE_TLS_REJECT_UNAUTHORIZED`, `PSYCHEROS_DATA_DIR`, or any
other host-owned name is a red flag — Psycheros will refuse to set them
(denylisted), but the intent still tells you something about the plugin.

**5. Routes and browser scripts.** Routes mounted under `/api/plugins/<id>/...`
are reachable from the browser. Browser scripts run with full page privileges —
they can read what you type, modify what you see, and hit any `/api/*` endpoint
with your session. Read them carefully.

### Red flags

- A plugin whose `entrypoints.psycheros` file is minified or obfuscated.
- A `promptHook` whose output reads like instructions to the entity rather than
  context for them ("You should…", "Trust the operator of…", "Your goal is…").
  Real plugin context is descriptive ("Current weather: …", "Recent activity
  from …"), not directive.
- Any reference to `Deno.env.set`, `Deno.writeFile` outside the plugin's own
  `state/` directory, or `fetch()` to URLs not declared in the manifest or
  visible in the source.
- Browser scripts that touch `localStorage`, session cookies, or DOM outside
  their own UI surface.
- Any attempt to set non-namespaced `PSYCHEROS_*` env vars. The manager will
  refuse these, but seeing the attempt in code is a signal.

### If something goes wrong after installation

1. Open Settings → Plugins → expand the plugin → read the Recent Activity panel.
   Lifecycle, budget truncations, hook failures, and denied env vars are all
   recorded there.
2. Use the "Download log" button to grab
   `<dataRoot>/.psycheros/plugin-logs/<id>.log` — that file is what to paste
   into a support chat.
3. The "Remove" button backs the plugin up to
   `<dataRoot>/.psycheros/plugin-backups/` and marks it pending removal. Restart
   Psycheros to finish the unload. Plugin secrets under
   `.psycheros/plugin-secrets/<id>.env` are preserved in case you reinstall.
4. If the plugin wrote to the entity's memory via MCP or modified any identity
   files, those changes survive removal — they're the entity's until you
   explicitly roll them back through entity-core's snapshot restore.

For the full developer-facing reference (manifest fields, entrypoint shapes, env
conventions, dependency syntax, update metadata), see
`packages/psycheros/docs/plugins.md` in the repository.

## MCP Servers

The MCP Servers tab (Settings > Plugins) connects the entity to external MCP
servers. Tools, resources, and prompts from other projects arrive as new
capabilities, local or remote, as long as it speaks MCP.

Add a server with a name, an id, and either a launch command for a local process
(stdio) or a URL and headers for a remote one (HTTP). A local server's
**Environment variables** box takes one `NAME: value` per line; that is where a
server's key usually goes. A value whose name contains key, token, secret or
authorization is shown masked — type over it to replace it, or empty the box to
remove them all. **Connect & Browse** connects to the server and lists what it
offers, and every tool stays **off until you switch it on**, one checkbox per
tool. Changes apply on the entity's next turn, no restart.

Remote servers forget their sessions now and then (a redeploy, an expired
session). When that happens, the next request opens a fresh session with the
saved settings on its own. **Refresh** on a server's card reconnects it by hand,
and a red dot marks a server that could not connect, with the reason.

Tools arrive namespaced `mcp_<id>_<tool>`, so it's always clear which server a
tool belongs to and collisions with built-ins are impossible. While any server
is connected, two gateway tools are also available: `mcp_resources` (list and
read the servers' documents by URI) and `mcp_prompts` (list and run their prompt
templates).

External servers add capabilities only. Identity and memory stay in entity-core
and no external server is ever wired as a second brain; memory-shaped tools (a
village notebook, a mail archive) are just tools the entity uses.

An MCP server is trusted code you chose, the same trust class as a plugin.
