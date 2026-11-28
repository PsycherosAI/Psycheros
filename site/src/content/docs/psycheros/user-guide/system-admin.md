---
title: System Admin
---

Most of the tabs here are advanced, but still helpful to become familiar with,
especially for troubleshooting.

### Diagnostics

An overview of the entity's system.

### Scheduled Jobs

This is where internal jobs can be monitored in the system.

### Logs

If something isn't working, this is the place to check for errors.

### Actions

These are scripts for quick-fixes, but they might be a little unstable and not
recommended.

### Entity Data

It is a good practice to periodically export the entity's data for safekeeping
in an external location.

**Export** builds one zip from the parts you pick, and the file name says what
is inside:

- **Entity** — identity, memories, conversations, lorebooks, the Data Vault,
  thumbnails, plugins and skills
- **Media** — the big files: full-size pictures, the avatar's looks, scenes, and
  sound clips
- **Settings** — every settings file (API keys and bot tokens included), plus
  the theme's backgrounds and font

**Import** brings back an archive made by Export. The entity part replaces what
is here now (entity-core takes a snapshot first). Media is added: a file with
the same name is replaced, nothing is deleted. Settings files are replaced too,
with the old ones kept under .psycheros/backups, and take effect after a
restart. An export zip from an earlier version restores as the entity part
alone. Restored plugins are executable local code, so only import archives you
trust.

**Restore Conversations** merges conversation history from a standalone
conversations.json file without touching anything else.

You can also migrate things extracted from Entity Loom: Daily Memories,
Significant Memories, Conversations, and Knowledge Graph nodes and edges. Entity
Loom will output a zip file that should be unzipped before importing files.
