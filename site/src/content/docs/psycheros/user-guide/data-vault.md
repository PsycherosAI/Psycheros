---
title: Data Vault
---

Data Vault is a place to store text documents, especially information that is
not vital (like Core Prompts), like your life story or a piece of prose. The
entity can write vault documents via toolcall, or you can upload them in
Settings > Data Vault — plain text and markdown, plus PDF, Word, and Excel
files.

Documents can carry tags, appear in context via eager RAG (pulled up
automatically based on relevance), and the entity can read, search, and edit
them directly via toolcall.

With **Obsidian integration** on (Settings > Data Vault), the vault becomes a
two-way Obsidian vault: open the same folder in Obsidian and your edits, new
notes (subfolders included), renames, and deletions all reconcile into the
entity's retrieval automatically — a note written in Obsidian is available to
the entity by their next turn. Documents carry their title and tags as
frontmatter, the entity links related notes with `[[Note Name]]` wikilinks, and
notes you create yourself are marked as yours, so the entity can tell their own
writing from yours.
