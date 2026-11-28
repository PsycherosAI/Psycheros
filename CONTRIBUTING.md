# Contributing

Thanks for your interest in contributing to Psycheros.

## Project shape

This is a [Deno 2.x](https://deno.land) workspace containing seven packages:

| Package                 | Role                                                           |
| ----------------------- | -------------------------------------------------------------- |
| `packages/psycheros`    | The harness daemon (web UI, port 3000)                         |
| `packages/entity-core`  | MCP server holding the entity's identity and memory            |
| `packages/entity-loom`  | Web wizard for importing chat histories from other platforms   |
| `packages/entity-flux`  | Opt-in nervous system: Sensory Organs and Flux Space           |
| `packages/entity-shell` | Virtual body for game worlds; harness-agnostic                 |
| `packages/plugin-api`   | The plugin contract: manifest types, validation and env rules  |
| `packages/launcher`     | Bootstrap installer and control dashboard (v1, being replaced) |

`packages/launcher-v2`, the v2 desktop app, is Rust + HTML/JS and sits outside
the Deno workspace.

Architecture details live in [`CLAUDE.md`](CLAUDE.md) at the workspace root and
per-package `CLAUDE.md` files. Per-package deep docs live in
`packages/<name>/docs/`.

## Setup

```bash
# Install the Deno version in /.deno-version (currently 2.9.8):
# https://deno.land/install — this is the version CI uses; running a
# different patch can cause deno fmt drift on long CSS font-family lists.
git clone <repo-url> && cd <repo>
git config core.hooksPath .githooks   # one-time: run deno fmt --check pre-commit
# Entry files rather than a bare `deno check`, which trips over launcher-v2
# build artifacts once that app has been built locally.
deno check packages/entity-core/src/mod.ts \
  packages/entity-loom/src/main.ts \
  packages/psycheros/src/main.ts \
  packages/launcher/dashboard.ts \
  packages/plugin-api/src/mod.ts \
  packages/entity-flux/src/mod.ts \
  packages/entity-shell/src/mod.ts \
  packages/psycheros/bundled-plugins/entity-shell/psycheros.ts
deno lint
deno task fmt:check
```

## Conventions

### First-person voice

All prompts, system messages, tool descriptions, comments, and documentation are
written from the entity's first-person perspective ("I am…", "my identity",
never "the assistant"). This is a core design value. Maintain it in every
contribution — including new code comments and any user-facing copy.

If you're not sure how a phrase should read, check the existing files in
`packages/psycheros/src/entity/` or `packages/entity-core/src/tools/` for
examples.

### Style

- **Format check** with `deno fmt --check` before opening a PR. CI gates on it.
- **Lint clean** with `deno lint`. CI also gates on this.
- **Type-check clean** with `deno check` against each package's entry point.
- Add or update tests when fixing bugs in the (very limited) test coverage that
  exists today.
- Run the suite with `deno task test`: it clears `ZAI_API_KEY` for the run. With
  that variable exported in your shell, a bare `deno test` lets any test that
  reaches the worker LLM client make a real, billed API call.

### Module structure

Each `src/*/` directory has a `mod.ts` barrel. Import from `mod.ts`, not
internal files. Add new modules following the same pattern.

### Shared dependencies

Common dependencies (`@std/*`, `@db/sqlite`, `@xenova/transformers`,
`@modelcontextprotocol/sdk`, `jszip`) are hoisted to the workspace root
`deno.json`. Package-specific dependencies stay in each package's own
`deno.json`.

## Context changes compose the turn builder

Any PR that changes what the entity sees in context — a new section, a retrieval
source, a mode block — must go through the baseline turn builder
(`packages/psycheros/src/entity/turn-context.ts`) and slot in via the placement
rubric in
[`packages/psycheros/docs/context-assembly.md`](packages/psycheros/docs/context-assembly.md).
No parallel assembly paths; verify with the Context Inspector before and after.

## Pull requests

1. Open an issue first for non-trivial changes — happy to discuss approach
   before you invest the work.
2. Branch from `main`.
3. Keep commits focused. Squash later if needed; we don't enforce a particular
   commit-message style.
4. Make sure CI is green (`check.yml` runs lint / type-check / fmt).
5. Reference any related issue in the PR description.
6. The reviewer may ask for changes — expect that as normal collaboration rather
   than rejection.

## Issues

- **Bug reports**: include the package you're hitting it in, your Deno version,
  and reproduction steps.
- **Feature requests**: explain the use case before proposing the
  implementation. We default to "the smallest change that solves your problem."
- **Security issues**: do not file publicly. Open a private security advisory
  through GitHub's interface instead.

## Code of Conduct

This project follows the
[Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/)
(see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)). Be kind, be precise, be willing
to be wrong.

## License

By contributing, you agree your contributions will be licensed under the
[Mozilla Public License 2.0](LICENSE).
