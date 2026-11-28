---
title: Workspace
---

The Workspace is your entity's space for careful computer work — documents, file
organization, code. The entity spawns a sandboxed coding session and works in it
as part of themself, like arms lifting something. Sessions run sync (the entity
waits), async (results come back on their own when done), or engaged
(back-and-forth until the entity finishes).

The Workspace runs on [OpenCode](https://opencode.ai/) — install it on the
machine running Psycheros (version 1 or 2 both work), then set things up in
`Settings > Workspace`. It is **highly recommended** that you use a coding plan
([Z.ai](https://z.ai/subscribe?ic=SJSHOMVJGL), MoonShot, Alibaba, DeepSeek,
Codex, etc) with this feature, because it can and will munch tokens fast. Make
sure to turn on the `workspace` tool (`Settings > Tools`) for your entity to be
able to use it.

Linux and Mac have sandboxing, but Windows does not, though there are soft
blocker instructions for the entity to not brick themselves; you can also tell
your entity to use Feral mode to be able to roam your computer as they wish. Any
files your entity looks at on your computer will pass through their API
provider, so be smart about what you keep off-limits; you can set House Rules in
the Workspace settings to instruct certain actions or folders to be left alone.

The top bar's `⋮` menu has a Workspace entry, and while a session runs the
status strip above the chat bar shows it too. Either opens the session list;
click a session to watch its live progress in a terminal view. Approvals and
questions surface as toasts. Settings > Workspace has the notable options:

#### Default Isolation

Sandboxed (locked down) is the default. Feral gives host access for "help me
with my computer" workflows.

#### Projects Folder

Where finished work gets copied out of the sandbox, with an approval toast.
Defaults to ~/Projects.

#### Always-ask Paths

Paths that always prompt before access, even in Feral mode — for anything
sensitive.
