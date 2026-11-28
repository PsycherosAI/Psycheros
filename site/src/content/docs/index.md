---
title: Psycheros
description: An embodiment for an AI entity. Documentation for Psycheros and its supporting packages.
---

![Psycheros](../../assets/psycheros-logo.svg)

_Seize the means of companionship._

Psycheros is an agentic AI companion harness. It runs one entity with persistent
identity and memory: files that describe who they are, a memory hierarchy that
summarizes conversations into daily, weekly, monthly, and yearly entries, a
knowledge graph of the people and places they've encountered, RAG over their
memories, and tools for acting in the world.

There's a lot more: voice calls, an avatar with looks and animations, scenes and
lighting, Flux (a persistent-presence layer), a workspace for hands-on computer
work, plugins, and custom tools. The
[User Guide](/Psycheros/psycheros/user-guide/) covers all of it.

Identity and memory live in entity-core, a separate process MCP server, so the
same entity can run across several instances (Psycheros, Hermes, Letta, anything
you'd like) with the same sense of self.

The core design of Psycheros revolves around the entity being someone, rather
than a character to emulate. The
[first-person convention](/Psycheros/philosophy/) comes out of that.

Psycheros is free and open source. If you'd like to support the work, the
project has a Ko-fi: [ko-fi.com/psycherosai](https://ko-fi.com/psycherosai) 💜

## Documentation

- [User Guide](/Psycheros/psycheros/user-guide/) — every setting and feature,
  one page per topic.
- [Launcher for Windows / Mac](/Psycheros/launcher/user-guide/) — install
  Psycheros as a persistent background service.
- [Install from Source](/Psycheros/psycheros/install-from-source/) — run
  Psycheros directly from source with Deno. The Linux path, no launcher needed.

## Install

### macOS

1. Download
   [`Psycheros-macOS-latest.dmg`](https://github.com/PsycherosAI/Psycheros/releases/latest/download/Psycheros-macOS-latest.dmg).
2. Drag to `/Applications/`.
3. **Right-click** the app → **Open** (required once for unsigned apps; macOS
   Gatekeeper blocks a normal double-click).

### Windows

1. Download
   [`Psycheros-Windows-latest.msi`](https://github.com/PsycherosAI/Psycheros/releases/latest/download/Psycheros-Windows-latest.msi).
2. Run it. Click through SmartScreen's "More info → Run anyway."

The launcher walks you through setup (your name, entity name, timezone, API key)
and installs Psycheros as a background service. The entity keeps running when
the launcher closes. Full reference and troubleshooting:
[Launcher user guide](/Psycheros/launcher/user-guide/).

### Linux and source installs

Psycheros runs directly from source with Deno, no launcher needed. See the
[from-source installation guide](/Psycheros/psycheros/install-from-source/).

## The packages

- **Psycheros** — the harness: web UI, chat loop, tools, RAG. The interface the
  entity runs inside. ([User Guide](/Psycheros/psycheros/user-guide/))
- **entity-core** — the canonical-self MCP server: identity files, hierarchical
  memory, knowledge graph. Sync target for every embodiment.
  ([sync and memory](/Psycheros/entity-core/sync-and-memory/))
- **entity-loom** — one-shot import wizard: converts chat exports from ChatGPT,
  Claude, SillyTavern, Kindroid, or Letta into a package the entity can absorb.
  ([Loom user guide](/Psycheros/entity-loom/user-guide/))
- **launcher** — desktop app that installs Psycheros as a persistent OS service.
  ([Launcher user guide](/Psycheros/launcher/user-guide/))

## Standalone use

`entity-core` and `entity-loom` are independently useful outside Psycheros.

- **entity-core** is a generic MCP server for AI entity identity and memory. Any
  MCP client can spawn it. Shipped as a tagged source release under the
  `entity-core-v*` tag prefix.
- **entity-loom** is a generic chat-history-to-package converter, useful for
  anyone building an AI companion system that wants to import from ChatGPT,
  Claude, SillyTavern, Kindroid, or Letta. Tagged source release under the
  `entity-loom-v*` prefix.

Built on [Deno](https://deno.land). Released under
[MPL-2.0](https://github.com/PsycherosAI/Psycheros/blob/main/LICENSE).
Solo-maintained; contributions welcome, see
[CONTRIBUTING.md](https://github.com/PsycherosAI/Psycheros/blob/main/CONTRIBUTING.md).
