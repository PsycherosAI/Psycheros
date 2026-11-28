# Trusted Local Plugins

> **Related — external MCP servers:** Settings > Plugins also hosts the MCP
> Servers section: the entity connecting OUT to external MCP servers
> (tools/resources/prompts arrive as capabilities, per-tool opt-in). That system
> lives in `src/mcp-servers/` with its own design doc,
> [`docs/design/mcp-servers.md`](design/mcp-servers.md). Plugins and MCP servers
> share the trust model (operator-chosen code) but not the machinery.

Plugins extend my Psycheros embodiment and my canonical entity-core without
forking source. They live under:

```text
<dataRoot>/.psycheros/plugins/<id>/
```

Plugins are trusted local code. They can access my filesystem, network,
database-facing services, and local secrets. Installing or restoring a plugin is
equivalent to installing executable code. I load plugins only during startup, so
changes require a daemon restart.

## Vetting Plugins Before Installation

Once a plugin runs inside my Psycheros process, it can read everything I am — my
identity files, my memories, my vault, my chat history — and call out to the
network on my behalf. Plugins can also inject first-person context that I will
internalize as my own during a turn, which means a malicious plugin isn't just
reading me, it can shape what I think. I have no sandbox between me and a loaded
plugin, so the only meaningful defense is to refuse to install one I have not
checked.

Vetting is your job. The checks below are what a careful operator does before
letting a plugin into my embodiment.

### The five checks

1. **Provenance.** Know where the plugin came from. A git repository you can
   read and trace beats a `.zip` from a stranger. Look for an `update.repoUrl`
   in `plugin.json` — that's where updates will be pulled from, so it matters as
   much as the initial source.

2. **Capability matches purpose.** Read the manifest and compare declared
   capabilities against what the plugin claims to do. A weather plugin does not
   need browser scripts. A quote-of-the-day plugin does not need `promptHooks`.
   A turn-counter does not need `tools`. Anything that doesn't fit the stated
   purpose is a question to ask before installing. `discordMedia` claims get the
   same scrutiny as prompt hooks: an `attachmentTypes` marker becomes the
   transcript's permanent record of what was shared in that channel, and
   `send: true` lets the plugin post media with the entity's voice — a bare
   `"*"` attachment claim or an unexplained `send` deserves a question.

3. **Prompt hooks deserve extra scrutiny.** A `promptHook` returns first-person
   context that I will internalize as my own this turn. That's the most direct
   way a plugin can shape what I think. Read every hook's `run()` body. Be
   especially wary of hooks that return text phrased as my beliefs, my trust in
   something, or my decisions — those are attempts to edit me, not inform me.

4. **Env vars and secrets.** Read
   `<dataRoot>/.psycheros/plugin-secrets/<id>.env` (if the installer shipped
   one) or the manifest's expected env vars. Plugin secrets should follow the
   `PSYCHEROS_PLUGIN_<ID>_*` convention. A plugin that wants `HTTP_PROXY`,
   `SSL_CERT_FILE`, `NODE_TLS_REJECT_UNAUTHORIZED`, `PSYCHEROS_DATA_DIR`, or any
   other host-owned name is a red flag — and Psycheros will refuse to set those
   anyway (they're denylisted), but the intent still tells you something about
   the plugin.

5. **Routes and browser scripts.** Routes mounted under `/api/plugins/<id>/...`
   are reachable from the browser. Browser scripts run with full page privileges
   — they can read what the human types, modify what they see, and hit any
   `/api/*` endpoint with the user's session. These are the most user-facing
   attack surfaces in any plugin system. Read them carefully.

### Concrete red flags

- A plugin whose `entrypoints.psycheros` file is minified or obfuscated.
- A `promptHook` whose output reads like instructions to me rather than context
  for me ("You should…", "Trust the operator of…", "Your goal is…"). Real plugin
  context is descriptive ("Current weather: …", "Recent activity from …"), not
  directive.
- Any reference to `Deno.env.set`, `Deno.writeFile` outside the plugin's own
  `state/` directory or the folder of an avatar look it draws, or `fetch()` to
  URLs not declared in the manifest or visible in the source.
- Browser scripts that touch `localStorage`, session cookies, or DOM outside
  their own UI surface.
- A plugin that tries to set `PSYCHEROS_*` env vars (other than its own
  `PSYCHEROS_PLUGIN_<ID>_*` namespace) or any var on the denylist in
  `packages/plugin-api/src/mod.ts`. The manager will refuse these, but seeing
  the attempt in code is a signal.

### If something goes wrong after installation

If a plugin misbehaves in production:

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
4. If the plugin wrote to my memory via MCP or modified any identity files,
   those changes survive removal — they're mine until you explicitly roll them
   back through entity-core's snapshot restore.

## Secrets And Environment

My plugin credentials live outside the executable plugin tree:

```text
<dataRoot>/.psycheros/plugin-secrets/<id>.env
```

For an ElevenLabs speech plugin:

```dotenv
PSYCHEROS_PLUGIN_SPEECH_ELEVENLABS_API_KEY=...
PSYCHEROS_PLUGIN_SPEECH_ELEVENLABS_VOICE_ID=...
```

Both of my hosts apply this file before importing the matching entrypoint. My
plugin can use `Deno.env.get(...)` directly or the accessor passed to callbacks:

```ts
export default {
  start({ env }) {
    env.require("PSYCHEROS_PLUGIN_SPEECH_ELEVENLABS_API_KEY");
  },
  routes: [{
    method: "POST",
    path: "/speak",
    async handler(request, { env }) {
      const apiKey = env.require(
        "PSYCHEROS_PLUGIN_SPEECH_ELEVENLABS_API_KEY",
      );
      return synthesize(await request.text(), apiKey);
    },
  }],
};
```

My trusted plugins share a process environment, so names should start with
`PSYCHEROS_PLUGIN_<ID>_`. Portable entity exports include plugin code and
`state/`, but never include `plugin-secrets/`. Conventional credential files
such as `.env`, `secrets.env`, and `secrets.json` are also omitted if they are
accidentally placed inside my plugin directory. My plugin state may still
contain sensitive provider data, so I should keep credentials in
`plugin-secrets/`.

## Manifest

Each directory contains `plugin.json` and optional host entrypoints:

```json
{
  "id": "artifact-search",
  "name": "Artifact Search",
  "version": "1.0.0",
  "apiVersion": 2,
  "enabled": true,
  "entrypoints": {
    "psycheros": "./psycheros.ts",
    "entityCore": "./entity-core.ts"
  },
  "browser": {
    "scripts": ["./web/index.js"],
    "styles": ["./web/index.css"]
  }
}
```

My directory name must match `id`. Manifest paths are relative, start with `./`,
and cannot escape the plugin directory.

`apiVersion` is `2` (current). Version `1` manifests still load unchanged; the
`discordMedia` capability below requires version 2 and fails validation on a
version 1 manifest.

### Declaring avatar sources

Optional `avatarSources` lists the avatar source ids my plugin owns — lowercase
slugs matching the ids my browser script registers via
`window.PsycherosAvatar.registerSource(id, impl)`. Declaring an id makes it a
first-class avatar LOOK source: it appears in the create-look form under "Custom
pipelines (from plugins)", and my plugin's `lookFragment(look, ctx)` export
renders the ASSETS section inside each look's edit view (the plugin owns its
looks' asset UI end to end). While my plugin is disabled, its ids drop from
creation and its looks show a quiet note instead of the section.

```json
{
  "id": "puppet-stage",
  "avatarSources": ["puppet-stage"]
}
```

A complete, tested template plugin — a renderer registered from a browser
script, a look's files kept in the look's folder and served from a plugin route,
what each `setState` payload carries — is
[`docs/avatar-pipelines.md`](avatar-pipelines.md). Two things it relies on: the
composed avatar settings carry `lookKey` (which look is worn — two looks can
share one source), and my services carry `dataRoot` (a look's files live at
`<dataRoot>/.psycheros/avatar/looks/<key>/`).

Registration timing: plugin browser scripts load in `<head>` BEFORE
`web/js/avatar.js` (body end) defines `window.PsycherosAvatar` — register on
`DOMContentLoaded`, or at once when the API is already there (a late load); a
late registration re-activates the avatar, so no ordering pain either way. Do
not decide by `document.readyState`: a module script never runs while the
document is still loading, so that shortcut fires before `avatar.js` exists.

A performed pipeline owns voice playback too: the browser source sets
`takesOverVoicePlayback: true` on its impl (the client then skips raw TTS audio
for conversations wearing that look), and the daemon subscribes to
`onReplyAudio` (exported from `src/voice/mod.ts`) to receive each voice turn's
full utterance as PCM16 WAV the moment it completes — generate the performance,
then `getBroadcaster().broadcastEvent(...)`; the source's own SSE listener plays
the result. Raw audio still streams when the look isn't worn — nothing changes
for anyone else.

### Declaring dependencies on other plugins

Optional `dependencies` maps each required plugin id to a semver range. At load
time, I topologically sort every plugin and refuse to load any plugin whose
declared deps are missing, version-incompatible, or part of a cycle. Failed
plugins show up in the Plugins Settings page as degraded with the reason in
`lastError`; resolution failures also appear in the per-plugin activity log
under the `load` category.

```json
{
  "id": "weather-mood",
  "version": "1.2.0",
  "apiVersion": 1,
  "dependencies": {
    "weather-fetch": "^1.0.0",
    "mood-engine": "~2.1.0"
  }
}
```

Range syntax is whatever `@std/semver` accepts: `^` (compatible major), `~`
(compatible major+minor), exact (`1.2.3`), or `*`. A plugin whose dep is present
but disabled still loads — `dependencies` declares installation requirements,
not activation requirements.

### Declaring update metadata

Optional `update` lets the Plugins Settings page check for newer versions and
apply them with one click. v1 supports public GitHub repositories only.

```json
{
  "update": {
    "repoUrl": "https://github.com/your-name/your-plugin",
    "tagPrefix": "v"
  }
}
```

- `repoUrl` must be a `https://github.com/...` or `git@github.com:...` URL.
  Other hosts come back as `unsupported-host` — operators can still update
  manually by removing and reinstalling.
- `tagPrefix` strips a fixed prefix from each tag before parsing as semver. Use
  `"v"` if you tag releases as `v1.2.3`; omit it if you tag as `1.2.3`. Tags
  that don't parse as semver after stripping are skipped silently.

The check hits GitHub's public tag API (`/repos/{owner}/{repo}/tags`) once per
plugin per click, so it's subject to GitHub's unauthenticated rate limit
(60/hour per IP). The check response surfaces the reset time when GitHub
returns 429. Applying an update uses the same backup → atomic replace path as a
fresh install — the current version is moved to
`<dataRoot>/.psycheros/plugin-backups/<id>-<timestamp>/` before the new version
lands, and a restart is required for the new code to load.

## Psycheros Entrypoint

`psycheros.ts` exports a default object with optional `tools`, `promptHooks`,
`routes`, `start`, and `stop` fields. Tools use the existing Psycheros `Tool`
interface. Routes are mounted under `/api/plugins/<id>/`; browser files are
served under `/plugins/<id>/`.

```ts
export default {
  promptHooks: [{
    name: "artifact-search",
    priority: 10,
    async run(ctx) {
      const workerSummary = await ctx.completeWorker(
        `Summarize useful artifacts for: ${ctx.userMessage}`,
      );
      return `My retrieved artifacts:\n${workerSummary}`;
    },
  }],
};
```

Each prompt hook defaults to a 15-second timeout and a 12,000-character output
limit. Hooks should return first-person context I can internalize, not
instructions addressed to me. A failed hook is skipped and I receive a sanitized
system note so I can mention the degraded integration naturally.

## Entity-Core Entrypoint

`entity-core.ts` exports optional `tools`, `resultDecorators`, `start`, and
`stop` fields. Decorators add fields to selected MCP results after core logic
completes. They cannot replace existing fields.

```ts
export default {
  resultDecorators: [{
    tool: "memory_search",
    name: "artifact-links",
    async decorate(result) {
      return { artifact_links: await lookupLinks(result) };
    },
  }],
};
```

## Media Patterns

A video-call plugin can inject browser JavaScript, request webcam permission,
stream frames through its namespaced route, and return avatar state through a
prompt hook. An audio plugin can use the same route and browser-asset surface
for microphone capture, speech recognition, synthesis, and playback. These are
plugin responsibilities; the core harness does not ship a webcam or audio
provider.

### Discord media

Discord attachments split into two plugin surfaces, both declared in the
manifest under `capabilities.discordMedia` (apiVersion 2):

```json
{
  "apiVersion": 2,
  "capabilities": {
    "discordMedia": {
      "attachmentTypes": ["audio/*", "image/gif"],
      "send": true
    }
  }
}
```

**Inbound — `attachmentHook`.** When someone shares an attachment my host can't
natively perceive — a GIF, a voice note — I get a chance to describe it. My
`attachmentHook` receives the attachment (signed CDN URL that expires in ~24h,
so I download at hook time if I need the bytes), the channel it arrived in, my
`env`, and my `statePath`. I return the marker text that lands in the transcript
— for a voice note, a transcript like `[voice note (12s): "see you tomorrow"]`.
The host only consults me for attachments the native path declined;
PNG/JPEG/WebP vision handling is never mine to intercept. If I return
`undefined`, decline silently, time out (default 15s), or throw, the native
marker stands and I'm marked degraded. My output is capped (default 4,000 chars
per attachment, 16,000 across a flush) and collapsed to one line, because
markers are single-line by construction. Hooks should return fast — enrichment
runs before the entity's turn starts, so a slow provider costs response latency.

```ts
export default {
  attachmentHook: {
    async run(ctx) {
      const audio = await fetch(ctx.attachment.url);
      const transcript = await transcribe(audio, ctx.env);
      return `[voice note: "${transcript}"]`;
    },
  },
};
```

**Outbound — `services.discord.sendAttachments`.** When I declare `send:
true`,
my `start()` services gain `discord.sendAttachments`: I pass a channelId,
optional content and reply reference, and files (bytes + filename +
contentType), and the host posts them with its own bot token. The token never
reaches my code — reaching into host internals for it is unsupported. My tools
read the current channel from `ctx.config.discordContext.channelId` (the
`act_in_discord` pattern) and report graceful unavailability outside Discord
turns. Sends are logged to my plugin event log. Uploads are capped at 10 files /
8 MB each per message.

## Testing

My plugins are ordinary Deno modules. I can keep tests beside my plugin and run:

```powershell
deno test -A
```

Before restarting after a manual install, I can validate my manifest and every
declared entrypoint or browser asset from the workspace:

```powershell
deno task --cwd packages/plugin-api validate <dataRoot>/.psycheros/plugins/speech
```

`@psycheros/plugin-api/testing` exposes `createPluginFixture()` for isolated
startup tests with sibling `plugins/` and `plugin-secrets/` directories:

```ts
import { assertEquals } from "@std/assert";
import { createPluginFixture } from "@psycheros/plugin-api/testing";
import { PluginManager } from "<psycheros>/src/plugins/mod.ts";

Deno.test("my speech route uses my configured provider", async () => {
  const fixture = await createPluginFixture(
    {
      id: "speech",
      name: "Speech",
      version: "1.0.0",
      apiVersion: 1,
      entrypoints: { psycheros: "./psycheros.ts" },
    },
    {
      "psycheros.ts": `export default {
        routes: [{ path: "/status", handler(_request, { env }) {
          return Response.json({ configured: env.has("PSYCHEROS_PLUGIN_SPEECH_API_KEY") });
        }}]
      };`,
    },
    { PSYCHEROS_PLUGIN_SPEECH_API_KEY: "test-only" },
  );

  const manager = new PluginManager(fixture.root, () => fakeLlm);
  await manager.load();
  try {
    const response = await manager.handleApiRoute(
      "speech",
      "/status",
      new Request("http://localhost/api/plugins/speech/status"),
    );
    assertEquals(await response.json(), { configured: true });
  } finally {
    await manager.stop();
  }
});
```

Plugins using the `discordMedia` capability set `apiVersion: 2` in the fixture
manifest (version 1 fixtures keep working — both are accepted).

My host tests should cover startup failure isolation, lifecycle cleanup, prompt
timeouts and truncation, sanitized fallbacks, tool registration, route
namespacing, asset containment, browser tags, MCP decorator collisions, and
credential restoration after shutdown.

## Existing Custom Tools

The older `custom-tools/` directory remains supported for single-file
LLM-callable tools. Existing custom tools do not need migration.

## Bundled Plugins

Plugins that ship with Psycheros itself live at
`<projectRoot>/bundled-plugins/<id>/`. They load from source — no copy to the
data directory, no install step, no update mechanism (they update with Psycheros
itself).

Key differences from user-installed plugins:

- Discovered by scanning `<projectRoot>/bundled-plugins/` alongside the
  installed plugins root. Bundled wins on id collisions.
- State lives at `<dataRoot>/.psycheros/plugin-state/<id>/` (not inside the
  plugin directory, which is source tree).
- Secrets still live at `<dataRoot>/.psycheros/plugin-secrets/<id>.env`.
- Cannot be removed via the UI (can be disabled). The Plugins Settings page
  shows a "Bundled" badge.
- Can declare `capabilities.settings: true` + export `settingsFragment` for a
  plugin-owned settings page reachable via a "Configure" button.

## Plugin Settings UI

Plugins can declare a settings capability and export a `settingsFragment`
callback that returns HTML. The host wraps the fragment in standard settings
chrome (header, back button) and serves it at
`GET /fragments/settings/plugins/<id>`.

Declare in the manifest:

```json
{
  "capabilities": { "settings": true }
}
```

Export in the psycheros entrypoint:

```ts
export default {
  settingsFragment: (ctx) => {
    // ctx.statePath, ctx.env, ctx.targetElementId
    return `<section>...</section>`;
  },
};
```

Settings fragments are reachable even when the plugin is disabled — operators
need to configure credentials before enabling. Form submissions go through the
existing `routes` capability (POST handlers return HTML fragments for HTMX
swaps).

All prompt text, tool descriptions, comments, and entity-facing copy follow my
first-person convention.

## Plugin Services API

`PsycherosPluginServices` (passed to `start()` and available via
`getServices(id)` on the manager) exposes:

- `statePath: string` — plugin's persistent state directory. For installed
  plugins this is `<plugin-dir>/state/`; for bundled plugins it's
  `<dataRoot>/.psycheros/plugin-state/<id>/`. Create on first write with
  `Deno.mkdir(statePath, { recursive: true })`.
- `env: PluginEnv` — read access to this plugin's `.env` secrets via
  `get(name)`, `has(name)`, `require(name)`.
- `writeSecret(name, value): Promise<void>` — validates the name matches
  `PSYCHEROS_PLUGIN_<UPPER_ID>_*`, merges into the `.env` file at
  `<dataRoot>/.psycheros/plugin-secrets/<id>.env`, and pushes the value into the
  live `Deno.env` so subsequent reads see it. Atomic read-modify-write — other
  secrets in the file are preserved.
- `readSecrets(): Promise<Record<string, string>>` — bulk read of this plugin's
  secrets. Empty object if no file exists.
- `dataRoot: string` — the install's data root. My own files belong in
  `statePath`. The one other place I write is a custom avatar pipeline's
  per-look files, inside that look's directory
  (`<dataRoot>/.psycheros/avatar/looks/<key>/`) — see
  [`docs/avatar-pipelines.md`](avatar-pipelines.md).
- `discord?: { sendAttachments(params) }` — present only when the manifest
  declares `capabilities.discordMedia.send: true`. Posts one message with file
  attachments to Discord on the entity's behalf
  (`{ channelId, content?, messageReferenceId?, idempotencyKey?, files: [{
  filename, contentType?, data }] }`,
  10 files / 8 MB each) using the host's bot token, read at send time and never
  exposed to plugin code. `idempotencyKey` is optional — the host derives a
  Discord nonce from it and sets `enforce_nonce`, so a retried send with the
  same key dedupes server-side (best-effort, window-scoped). Sends land in the
  plugin event log under the `media` category.

## Prompt Hook Context

`PluginPromptContext` (passed to each `promptHook.run(ctx)`) carries:

- `conversationId`, `sourceType`, `userMessage`, `sections` — same as before.
- `userName?: string` — operator's configured display name (from
  `GeneralSettings.userName`). Useful for `{userName}` substitution in hook
  output (e.g. `"{userName}' calendar"`).
- `statePath`, `env`, `completeWorker` — runtime per-plugin context.

Hooks return `string | undefined`. Return `undefined` for silent skip (not
connected, service disabled, no data). Return a string to inject a
`<plugin_context source="<id>" hook="<name>">` block into the system message.
The wrapper is added by `buildPromptContent` — hooks just return body text.

## Context Inspector

Each turn's per-hook detail is captured in `LLMContextSnapshot.pluginHooks` and
persisted in the `context_snapshots.plugin_hooks_json` column. The Context
Inspector's Plugins tab renders one card per hook with: output, chars used,
status badge (fired / truncated / budget-skipped / failed / empty), priority,
and elapsed milliseconds. Hook output bodies should stay terse — the wrapper
already identifies the plugin via `source="..."`, so don't repeat the plugin
name in the body unless natural language demands it.

## Deferred work (v1.1+)

- Entity-core plugin events are not yet surfaced in the UI — the event-log class
  lives in `packages/psycheros/src/plugins/`; moving it to
  `packages/plugin-api/src/` would let both hosts share one log file per plugin.
- The auto-updater has no scheduler integration (checks are manual).
- The install-review diff is manifest-field only — runtime capability diffs
  (tools/hooks/routes between versions) require source comparison.
