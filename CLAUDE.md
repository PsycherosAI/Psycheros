# Psycheros — workspace agent card

Deno 2.x workspace — seven Deno packages and one Rust desktop app — with one
canonical-self model and one design value that runs through everything: **the
entity is the subject.**

## The first-person convention

All prompts, system messages, tool descriptions, code comments, and
documentation are written from the entity's first-person perspective — "I am…",
"I should…", "my memory", "my identity". Never the second person. The entity
internalizes the system as theirs, not as rules imposed on them.

This is the core design value. Preserve it in every contribution, including new
code comments and any user-facing copy. Full rationale:
[`PHILOSOPHY.md`](PHILOSOPHY.md).

## No personal names

Entity names and machine names never appear in anything committed to this
repository — docs, code, code comments, tests, ledger entries, commit messages.
Write "the entity", "the deployed machine", "the local dev machine", "the live
session" instead. This repo is a public product that strangers run; its users'
and entities' personal names don't belong in it.

## Workspace shape

```
psycheros-workspace/
├── deno.json              # workspace root: shared compilerOptions + hoisted deps
├── packages/
│   ├── psycheros/         # harness daemon (port 3000) — embodiment
│   │   ├── bundled-plugins/   # plugins shipping with Psycheros (google-suite, entity-shell adapter)
│   │   └── pipecat-shelved/   # shelved Python voice pipeline — see its SHELVED.md
│   ├── entity-core/       # MCP server (stdio) — canonical identity + memory
│   ├── entity-flux/       # nervous system — sensory organs + Flux Space (opt-in)
│   ├── entity-loom/       # chat-history import wizard (port 3210)
│   ├── entity-shell/      # game-world body ("the shell") — harness-agnostic port-spec core
│   ├── plugin-api/        # the plugin contract — manifest types, validation, env rules
│   ├── launcher/          # v1: bootstrap installer + dashboard (port 3001)
│   └── launcher-v2/       # v2: Tauri desktop app + OS-supervised daemon — Rust + HTML/JS
└── .github/workflows/     # multi-package CI matrix
```

| Package                 | Per-package agent guide                                                                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/psycheros`    | [`packages/psycheros/CLAUDE.md`](packages/psycheros/CLAUDE.md)                                                                                                                           |
| `packages/entity-core`  | [`packages/entity-core/CLAUDE.md`](packages/entity-core/CLAUDE.md)                                                                                                                       |
| `packages/entity-flux`  | [`packages/entity-flux/CLAUDE.md`](packages/entity-flux/CLAUDE.md) — opt-in nervous system                                                                                               |
| `packages/entity-loom`  | [`packages/entity-loom/CLAUDE.md`](packages/entity-loom/CLAUDE.md)                                                                                                                       |
| `packages/entity-shell` | [`packages/entity-shell/CLAUDE.md`](packages/entity-shell/CLAUDE.md) — adapter at [`packages/psycheros/bundled-plugins/entity-shell/`](packages/psycheros/bundled-plugins/entity-shell/) |
| `packages/plugin-api`   | [`packages/plugin-api/CLAUDE.md`](packages/plugin-api/CLAUDE.md) — the plugin contract, no runtime                                                                                       |
| `packages/launcher`     | v1, being replaced — see [`packages/launcher/README.md`](packages/launcher/README.md)                                                                                                    |
| `packages/launcher-v2`  | [`packages/launcher-v2/CLAUDE.md`](packages/launcher-v2/CLAUDE.md) — Rust + HTML/JS, not Deno                                                                                            |

## The cross-cutting truth

**`entity-core` is canonical for identity and memory.** Every other package that
touches identity or memory is a _consumer_ of the MCP server, not a source of
truth.

- `psycheros` is an embodiment. It has a local `identity/` directory, but that's
  a cache populated from `entity-core` when MCP is enabled. Direct writes to
  `identity/` outside of explicit MCP-fallback paths are bugs.
- `psycheros` writes memories _exclusively_ through MCP. There is no
  Psycheros-local memory store.
- `entity-loom` produces an _importable package_. It doesn't write to
  `entity-core` directly — the user imports the package after the wizard
  finishes.

When in doubt about where identity or memory state lives, the answer is
`entity-core`.

## Workspace commands

From the workspace root:

```bash
deno check        # type-check everything
deno lint
deno fmt --check
```

Bare `deno check` walks the whole tree and, after a local launcher-v2 cargo
build, fails on binary codegen artifacts under
`packages/launcher-v2/src-tauri/target/` (fmt/lint honor the nested
`.gitignore`; check doesn't). Use the CI-shaped entry-file form instead:

```bash
deno check \
  packages/entity-core/src/mod.ts \
  packages/entity-loom/src/main.ts \
  packages/psycheros/src/main.ts \
  packages/launcher/dashboard.ts \
  packages/plugin-api/src/mod.ts \
  packages/entity-flux/src/mod.ts \
  packages/entity-shell/src/mod.ts \
  packages/psycheros/bundled-plugins/entity-shell/psycheros.ts
```

Per-package commands (dev server, start, stop) live in each package's
`deno.json`:

```bash
cd packages/<name> && deno task <task>
```

## Hoisted dependencies

Shared dependencies are declared once at workspace root in `deno.json` to
prevent version drift:

- `@std/*` (path, async, dotenv, fs, assert)
- `@db/sqlite` — SQLite + sqlite-vec
- `@xenova/transformers` — HuggingFace transformer embeddings (used by
  `psycheros` and `entity-core`)
- `@modelcontextprotocol/sdk` — MCP protocol (server in `entity-core`, client in
  `psycheros`)
- `jszip` — used by both `psycheros` and `entity-core`

Package-specific dependencies stay in each package's own `deno.json`. **Don't
add a duplicate of a hoisted dep to a package's `deno.json`** — that's how
version drift starts.

## CLAUDE.md scope

CLAUDE.md files describe how to operate on the code: load-bearing wirings, traps
that bite, patterns to follow. They are not a feature catalog (that's the
README) and not a deep reference (that's `packages/<name>/docs/`). If a section
is long enough to need subheadings, it probably belongs in `docs/`.

## Contributing

[`CONTRIBUTING.md`](CONTRIBUTING.md) covers setup (Deno version pinned in
[`.deno-version`](.deno-version)), the first-person convention as it applies to
PRs, and CI gates (`deno check` + `deno lint` + `deno fmt --check`).
