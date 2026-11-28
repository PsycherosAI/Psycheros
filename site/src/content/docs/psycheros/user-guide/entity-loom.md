---
title: Entity Loom
---

Entity Loom is the import wizard for bringing an existing companion over: it
extracts memories and chat logs from other platforms and produces a package you
import via System Admin > Entity Data. Months of chat history can take a long
time to process — letting it run overnight is recommended.

Loom natively covers some platforms, but not all (and format changes can break a
native parser). For anything else there's a standard import format: hand the
[Loom Standard Import Format](/Psycheros/guides/loom-standard-format/) doc to a
coding agent along with your platform's raw export, and it can produce a single
JSON file that Entity Loom ingests directly.
