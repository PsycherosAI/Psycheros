# plugin-api — agent card

The plugin contract: the manifest and status types, the validation, and the
environment rules that every plugin host shares. It has no runtime of its own —
Psycheros's plugin manager and installer and entity-core's plugin manager import
it, and plugins are written against it.

First-person convention applies — see [root CLAUDE.md](../../CLAUDE.md).

## Commands

```bash
cd packages/plugin-api && deno task test
# From the workspace root — the path is read from inside the package:
deno task --cwd packages/plugin-api validate ../psycheros/bundled-plugins/google-suite
```

From the workspace root: `deno check`, `deno lint`, `deno fmt --check`. The
tests need `-A`; this task and the root `deno task test` both pass it.

## Module structure

- `src/mod.ts` — the contract: `PluginManifest` and the capability types,
  `validatePluginManifest` / `validatePluginDirectory`, the id and path checks,
  the env rules (`isDeniedPluginEnvVar`, `applyPluginEnv`, the secrets path) and
  `isPluginSecretFilename`.
- `src/testing.ts` — `createPluginFixture`: a throwaway install with sibling
  `plugins/` and `plugin-secrets/` trees.
- `scripts/validate-plugin.ts` — what the `validate` task runs.
- `tests/` — the contract's rules, and the plugin surface of both hosts.

## Load-bearing wirings

- **Three hosts share one acceptance list.** Psycheros's manager, its installer
  and entity-core's manager all validate through `validatePluginManifest`, and
  `SUPPORTED_PLUGIN_API_VERSIONS` is the single switch for which `apiVersion` a
  manifest may carry (v1 manifests load unchanged; `discordMedia` needs 2). A
  rule added here binds all three hosts; one added in a host binds one.
- **The env denylist covers the env file only.** `isDeniedPluginEnvVar` blocks
  process-global names and the `PSYCHEROS_*` / `ENTITY_CORE_*` prefixes, and
  `applyPluginEnv` enforces it for `plugin-secrets/<id>.env`. Plugin code that
  calls `Deno.env.set` itself is not covered.
- **A manifest path starts with `./` and cannot leave the plugin directory**
  (`validatePluginRelativePath`), and `isSafePluginId` keeps a slash out of an
  id. Both run before anything a manifest names is imported.
- **`isPluginSecretFilename` keeps credential files out of my portable plugin
  archives** (`.env`, `*.env`, `secrets.json`): the installer's zip and git
  paths and the entity export all filter through it. The secrets themselves
  belong in `plugin-secrets/`, which no export carries.
- **The hosts' plugin-surface tests live here.**
  `tests/psycheros_manager_test.ts` and `tests/entity_core_manager_test.ts`
  drive Psycheros's and entity-core's managers through this package's fixtures —
  a change to the host side of plugins is verified in this package, not in the
  hosts' test directories.

Plugin authors read
[`../psycheros/docs/plugins.md`](../psycheros/docs/plugins.md); the host
implementation is Psycheros's `src/plugins/`.
