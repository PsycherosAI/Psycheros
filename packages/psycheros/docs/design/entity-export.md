# Feature Design Doc: Entity export in parts

Status: implemented 2026-11-27

## Problem / Motivation

The User Guide told people to export their entity "for safekeeping", but the
export carried only part of an install. A restore brought back the mind —
identity, memories, conversations — and lost the rest: the avatar's looks (105
MB on one install), the scenes, the entity's own skills, and every setting, so a
restored install started from default settings with no API keys. Four further
defects made a restore differ from what was exported: a message the entity had
deleted came back live, a conversation lost its kind (a Discord channel lost its
binding, a workspace scratchpad became an ordinary chat), the chat-search index
was wiped and never rebuilt, and vault chunks were healed only at the next
start. The audit of 2026-11-27 found these after the owner's own anchor pictures
turned out missing — an export made before 2026-07-19 carried the anchor rows
and not the files.

## Goals & Non-goals

- Goals: one archive that can carry everything a person needs to move an
  install, in parts a person can reason about, with a name that says what is
  inside; no size ceiling on the heavy part; a restore that never deletes more
  than it says.
- Non-goals: scheduled or automatic backups; exporting from the launcher with
  more than the entity part; encrypting the archive (the settings part holds
  keys — the page says so, and the person keeps the file safe).

## Current-state audit

Before this change (`exportEntityData`, `importEntityData`): one zip built in
memory with JSZip, read back whole on import. Carried: conversations, messages,
lorebooks, pulses, memory bookkeeping, anchors, vault documents, thumbnails,
plugins (minus secrets), custom tools, backgrounds, pending workspace questions,
and entity-core's data through MCP. Not carried: avatar looks, scenes, skills,
all settings, audio, full-size images (the last two by ruling). A separate
button streamed the image library on its own.

## Design decisions

- **Three parts — `entity`, `media`, `settings` — any combination in one
  archive.** The owner asked for this split (2026-11-27) because re-setting-up
  is a pain and the heavy files should not be forced on a quick backup.
  Rejected: one toggle "include media and settings" (a settings-only or
  media-only restore is a real need); calling the first part "core" (collides
  with entity-core, which is one component of it).
- **The file name says what is inside:**
  `<entity>-export-<parts joined with +>[-without-entity-core]-<date>.zip`. A
  file called `echo-export-entity+media+settings-2026-11-27T14-30-00.zip` needs
  no manifest lookup to know what it holds.
- **`media`** — full-size images (wherever the library resolves), avatar looks
  with the shared animation pool, scenes, sound clips. The owner found "media"
  impersonal for avatars and scenes but kept it for want of a better word, on
  the condition that the description names them; every surface does. It restores
  as a **merge**: a file with the same name is replaced, nothing is deleted.
  Rejected: replace (a restore should never delete; the owner did not answer the
  merge-or-replace question and merge was decided as the safe reading).
- **`settings`** — every `*.json` at the top of `.psycheros/` except caches,
  plus `plugin-secrets/`, `plugin-state/`, the theme's backgrounds and the
  uploaded font (the owner: "the small theme assets should go in settings").
  Each replaced file is copied under `.psycheros/backups/settings-<stamp>/`
  first; the result says a restart is needed. The page says the archive holds
  API keys and bot tokens.
- **One export path.** The "Export Image Library" button and its route are gone;
  the fulls are the media part (the owner: "one path makes more sense").
- **The archive is written as a stream** (`src/utils/zip-store.ts`, which now
  takes in-memory entries beside files) and **read from a file entry by entry**
  (`src/utils/zip-read.ts`: central directory first, stored or deflated, size
  and checksum verified per entry, traversal names refused). Rejected: keeping
  JSZip for everything (a multi-gigabyte media archive in memory, twice).
- **Settings restore before media.** The image library's folder is a setting;
  media must land where the restored settings say.
- **The entity part goes through `importEntityData` unchanged**, from an archive
  of just those entries. Rejected: teaching `importEntityData` every part (one
  more thing to break in the importer that already worked).
- **Skills and what each conversation wears are entity data.** Skills minus the
  generated handbook; `conversation_looks` / `conversation_scenes` as
  `psycheros/conversation-staging.json`, restored only for conversations that
  came back, with the in-memory maps re-read.
- **A part that is missing on an install contributes nothing**, and a part the
  person did not tick is not in the archive at all — `parts.media: false` in the
  manifest says so as plainly as the name.

## Token / API surface changes

- `/api/admin/entity-data/export?parts=entity,media,settings[&partial=1]` — a
  streamed zip. `GET` is the browser's download (a link opened from the Export
  button); when entity-core cannot be reached it answers with an HTML page
  offering the archive without it. `POST` is the launcher's backup, which asks
  for no part and gets the entity alone, with a JSON offer when entity-core
  cannot be reached.
- `GET /api/admin/entity-data/export/sizes` —
  `{ parts: { entity, media,
  settings } }`, each `{ files, bytes }`.
- `POST /api/admin/entity-data/import` — the body is streamed to a file; NDJSON
  phases gain `settings` and `media`; the `done` event's `details` gain
  `settings`, `media`, `restart_required`.
- `GET /api/admin/image-library/export` — removed.
- Manifest: `parts.media`, `parts.settings`, `parts.psycheros.skills`,
  `parts.psycheros.conversation_staging`, `counts.skill_files`,
  `counts.media_files`, `counts.settings_files`; `schema_version` stays 1.
- New modules: `src/server/entity-export.ts` (the export; the export side left
  `entity-data.ts`), `src/utils/zip-read.ts`.

## Migration & backwards compat

An archive from an earlier version is the entity part alone and restores as it
did, `psycheros/backgrounds/` included. A new archive opened by an earlier
Psycheros restores its entity part; the other parts are ignored there. The
launcher's backup and restore are unaffected: it asks for no part and receives
the entity alone, and requires a zip that starts with a local file header, which
the streaming writer still writes first.

Found while building: the importer asked "does the archive hold this folder"
with `zip.file(regex)`, which answers with an empty array — truthy — so every
import emptied `.psycheros/backgrounds`, `.psycheros/anchors` and
`.psycheros/custom-tools` and refilled them from nothing. `hasEntriesUnder`
replaced it; an archive that does not mention a folder leaves it alone.

## Phasing

Shipped at once: the zip reader and writer sources; the export; the import; the
page. Not phased further because each is useless without the others.

## Test plan

- `tests/zip_read_test.ts` — archives from our writer (ZIP64 forced), Python's
  zipfile (deflate, non-ASCII name, empty entry) and Info-ZIP; a damaged entry
  and a bzip2 entry refused by name; traversal names refused.
- `tests/entity_export_test.ts` — what each part carries and never carries; the
  library read from wherever the install may keep it; sizes; names.
- `tests/entity_bundle_import_test.ts` — a full restore (settings with their
  backup, media merged, entity whole, search rebuild asked for); an older
  single-part archive; a folder-wrapped one; a foreign zip refused; a folder the
  archive does not mention left alone.
- `tests/entity_data_round_trip_test.ts` — deleted and flagged messages and
  conversation kinds survive; the search rebuilds are requested.
- By hand, on the page: the three sizes appear; the Export name lists the ticked
  parts; a picked archive is described before the confirmation; a phone-width
  visit shows the switches unwrapped.

## Risks / gotchas

- **Uploads through a proxy are capped** (Cloudflare: 100 MB on its common
  plans). A media archive larger than that cannot be imported through such a
  link; the page warns above 90 MB and says to import over a tailnet or LAN.
  Exports are downloads and unaffected.
- **The download is the browser's own, never script.** The Export button opens
  the archive as a link in a new tab (a GET), so every browser writes it to disk
  as it arrives; a download made through script would hold the whole archive in
  memory first (the owner, 2026-11-27: "This is not ok"), and the File System
  Access API that avoids that exists only in Chrome and Edge. The cost: a
  download cannot show JSON, so when entity-core cannot be reached the GET
  answers with a small page that offers the archive without it; the POST keeps
  the launcher's JSON offer.
- **A settings restore changes files the daemon has in memory**; nothing applies
  until a restart, and the result says so.
- **`zip-store.ts` writes a local header first**; the launcher checks for it.
  Keep `manifest.json` the first entry.
- The entity part is still assembled in memory (JSON plus the small folders as
  file paths, streamed) and re-zipped for `importEntityData`; thumbnails of a
  very large gallery are the one heavy piece there.

## Open questions

- Whether the launcher's backup should offer the other parts. It asks for no
  part today and gets the entity alone, as before.

## Future direction

Vision, not commitment: the same parts as a scheduled backup target; an
archive-level checksum in the manifest; splitting the entity part's thumbnails
into the stream as well.
