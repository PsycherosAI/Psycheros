# Feature Design Doc: Vault Obsidian mode

Status: approved Date: 2026-11-22

## Problem / Motivation

Users asked for Obsidian integration. Obsidian vaults are plain markdown
folders, and Psycheros's Data Vault already IS a markdown folder
(`.psycheros/vault/documents/global/`) — but only the entity's own tool writes
are reflected in the DB catalog and RAG chunks. Pointing Obsidian at the folder
today silently rots: user edits go un-indexed, user-created notes are invisible,
tags live only in SQLite where Obsidian can't display them. Meanwhile every
install without Obsidian must pay nothing.

## Goals & Non-goals

- Goals: an opt-in "Obsidian integration" mode making the entity's own vault a
  two-way Obsidian vault — self-describing files (frontmatter), external edits
  adopted into RAG, subfolders and renames reconciled, one-call multi-action
  updates on the `vault` tool.
- Non-goals: reading/writing the USER's separate vault (phase 2, "shared vaults"
  — separate tool, configurable external path); file watchers; RAG-indexing
  anything beyond the vault's own folder; an Obsidian plugin; `obsidian://` deep
  links; per-note entity-write permission flags.

## Current-state audit

- Files: `.psycheros/vault/documents/global/` (+ dormant `chat-<id>/` scope
  dirs, manager.ts `getVaultDir`). Entity writes via `createFromContent`
  (manager.ts:298) — filename pattern `vault_{YYYY-MM-DD}_{slug}.md`, raw
  content, no frontmatter.
- Catalog + chunks: `vault_documents` row + `indexContent` embeddings written
  ONLY at write time (`processNewDocument`); `updateDocument` (manager.ts:328)
  already accepts title+content+tags together but the tool never exposes a
  combined op; `content_hash` exists (SHA-256) — unused for drift detection
  today.
- Tool: `vault` — write/read/append/rewrite/list/search, one op per call
  (tools/vault-tools.ts). `read` returns raw file text. `list` renders title
  - tags from DB.
- Retrieval: `search()` → chunks; called from turn context (vault RAG block) and
  the tool. No reconciliation anywhere; no file watching.
- Tags: `serializeTags`/`parseTags` — JSON array in a TEXT column, never in the
  file.

## Design decisions

**Opt-in mode, stored standalone** — `.psycheros/vault-settings.json`
(`obsidianEnabled: boolean`), loaded/saved like notification-settings. Off =
byte-identical behavior to today (no frontmatter, no scans). The toggle lives in
Settings > Tools, Data Vault section, with the vault path shown when on.

**Frontmatter is the bridge** — mode-on writes emit
`---\ntitle: …\ntags: […]\n---` at the top of the file; adoption parses it back
(title from frontmatter, else filename minus `.md`; tags likewise). Unknown
user-added frontmatter keys are preserved through entity rewrites — the file is
the user's document too. `read` strips frontmatter from what the entity sees
(metadata already rides the DB row; no YAML noise in context). Rejected: storing
tags only in DB (invisible to Obsidian, the status quo problem) or only in files
(breaks non-mode installs).

**Filename = title in mode** — entity writes name the file `Title.md` (conflict
→ `-2`), matching Obsidian's filename-is-title convention. Non-mode keeps the
dated `vault_…` pattern. Rename (via `update`) renames the file on disk.

**Reconcile at consumption, no watcher** — when mode is on, a stat-pass
(mtime+size vs DB rows) runs before turn-context retrieval and before every
vault tool call, throttled to once per 30s per manager. Drifted mtime/size →
re-read, re-hash, re-chunk; DB hash match on an unknown file → adopt;
content-hash match on a missing file → treat as rename; vanished with no hash
twin → prune row + chunks. Recursive walk skips `.obsidian/`. Rejected:
`Deno.watchFs` (silent watcher death, debounce juggling Obsidian's
temp-then-rename saves, flaky inotify across Docker bind mounts and
Syncthing/NAS — the exact setups Obsidian users run) — a scheduled sweep via the
durable scheduler is the backstop if a gap ever shows, a watcher the last
resort. Freshness at retrieval time is the freshness that matters: a note
written in Obsidian is in RAG by the entity's next turn.

**Adopted docs are user-sourced** — `source: "obsidian"` on adopted rows so the
entity can distinguish user-written notes from their own (`list` already renders
source).

**Subfolders: read-side only** — adoption records the relative path and `list`
shows it; the entity's writes always land in `global/`. Folder-first authoring
is a later phase (a folder dimension on writes).

**`update` op on the tool** — one call may rename (`new_title`), set/add/ remove
tags, and append or replace content; maps directly onto the existing
`updateDocument(id, {title, content, tags})`. Saves tool round trips (owner
ruling 2026-11-22: multi-action per call). Same destructive discipline as today:
full-content replace inside `update` keeps `rewrite`'s "last resort" wording.

**Wikilinks by convention only** — the tool description teaches `[[Note Name]]`
linking (Hermes' approach); links are plain text, no machinery. Always
documented (works in plain markdown too), zero plumbing — no per-turn
conditional description needed.

## Token / API surface changes

- Settings: `loadVaultSettings`/`saveVaultSettings`
  (`.psycheros/vault-settings.json`), `GET/POST /api/vault-settings`.
- Tool: `vault` gains `update` operation
  (`title, new_title?, content? | append_content?, add_tags?, remove_tags?`),
  `list` output gains path for adopted docs.
- Manager: `setObsidianMode(enabled)`, `reconcile(opts?)` →
  `{adopted, reindexed, renamed, pruned} | null` (null = mode off/throttled).
- `source` gains the value `"obsidian"` (TEXT column — additive).

## Migration & backwards compat

Non-mode installs: unchanged files, unchanged behavior. Turning the mode on does
NOT retro-frontmatter existing files (they're adopted/normalized organically as
they're touched — rehashing the whole vault on toggle would re-embed everything
for zero user benefit). Old `vault_…` filenames keep working; renames reconcile
correctly from either side.

## Phasing

1. This doc + mode plumbing (settings, toggle UI) — shippable no-op.
2. Manager: frontmatter emit/parse, `Title.md` naming, rename-on-update,
   `reconcile()` with TTL.
3. Tool: `update` op, path in `list`, wikilink line in description; reconcile at
   tool entry; reconcile at turn-context retrieval.
4. Phase 2 (separate effort): shared vaults — external path + `notes` tool.

## Test plan

Unit (deno test): frontmatter round-trip incl. unknown-key preservation;
adoption of new/subfolder notes; `.obsidian/` skipped; drift re-index; rename
detection (hash twin); prune of vanished files; `update` multi-action in one
call; TTL throttle (second immediate call is a no-op); mode-off = no file
changes. Manual: toggle on → edit a note in Obsidian → next turn's vault RAG
returns the edited text; create note in subfolder → `list` shows path; rename in
Obsidian → identity retained.

## Risks / gotchas

- Reconcile runs inside the per-conversation turn path — it must never throw
  into retrieval (all IO wrapped; failures log and continue with whatever the DB
  already has).
- Embedding spikes: a user dragging 200 notes in re-embeds 200 docs on the next
  reconcile — same cost a watcher would pay, but it lands in one turn; the
  embedder is already loaded (no model-load pause needed for small batches; the
  ping-pause invariant applies to model loads, not per-note embeds).
- `updateDocument` title change must now rename the FILE — a failure to rename
  must not desync row and disk (rename first, then row update; on rename failure
  keep the old filename and report it).
- Two writers (entity tool vs Obsidian) — last-write-wins on content,
  `archiveIfAvailable` already guards entity-side destructive rewrites.

## Open questions

(None — owner rulings: opt-in toggle in vault settings; multi-action update op;
no watcher, reconcile at consumption.)

## Future direction

Shared vaults (user's own vault, read-only default, opt-in writes — the `notes`
tool proposal); folder-first authoring; wikilink-aware search (matching link
targets); RAG indexing knobs for huge vaults.
