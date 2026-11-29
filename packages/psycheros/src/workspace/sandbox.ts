/**
 * Workspace Sandbox
 *
 * Per-session sandbox directory at `dataRoot/.psycheros/workspace/<sessionId>/`.
 * Holds the OpenCode agent file, opencode.json config, and any files the
 * workspace produces.
 *
 * The blessed-tool discipline in coordination-layer.ts enforces Tier 5
 * protected paths; the OS sandbox wrap (bwrap/sandbox-exec) is applied by
 * the supervisor at spawn time.
 */

import { dirname, join } from "@std/path";
import { ensureDir } from "@std/fs";
import type { SkillFile } from "./skills.ts";
import { resolveOpencodeRuntimeDir } from "./opencode-runtime.ts";

/**
 * Layout inside a sandbox dir:
 *   <sandbox>/
 *     .opencode/
 *       agents/
 *         psycheros-workspace.md   — the agent file (first-person self-understanding)
 *     opencode.json                — MCP server config (points at our daemon)
 *     AGENTS.md                    — per-project notes (entity or user may write)
 *     (any files the workspace produces)
 */
export interface SandboxPaths {
  root: string;
  opencodeDir: string;
  agentsDir: string;
  agentFile: string;
  opencodeConfig: string;
  agentsMd: string;
}

/**
 * Resolve the paths for a session's sandbox. Doesn't create anything —
 * call `ensureSandbox` to materialize.
 */
export function resolveSandboxPaths(
  sandboxRoot: string,
  sessionId: string,
): SandboxPaths {
  const root = join(sandboxRoot, sessionId);
  const opencodeDir = join(root, ".opencode");
  const agentsDir = join(opencodeDir, "agents");
  return {
    root,
    opencodeDir,
    agentsDir,
    agentFile: join(agentsDir, "psycheros-workspace.md"),
    opencodeConfig: join(root, "opencode.json"),
    agentsMd: join(root, "AGENTS.md"),
  };
}

/**
 * Create the sandbox dir tree and return resolved paths.
 */
export async function ensureSandbox(
  sandboxRoot: string,
  sessionId: string,
  extraSkills?: SkillFile[],
): Promise<SandboxPaths> {
  const paths = resolveSandboxPaths(sandboxRoot, sessionId);
  await ensureDir(paths.agentsDir);

  // Share one OpenCode node_modules across all sandboxes (see
  // opencode-runtime.ts). No-op until the shared runtime exists.
  const { ensureSandboxRuntimeLink } = await import("./opencode-runtime.ts");
  await ensureSandboxRuntimeLink(sandboxRoot, paths.opencodeDir);

  // Bundle Psycheros workspace skills so OpenCode discovers them via its
  // native skill system. Skills guide procedures like modify-entity-data
  // (use write_entity_data, never direct DB) and author-plugin (scaffold +
  // propose_install). Entity skills requested on open ride along.
  const { bundleSkills } = await import("./skills.ts");
  const skillsDir = join(paths.opencodeDir, "skills");
  await Deno.mkdir(skillsDir, { recursive: true }).catch(() => {});
  await bundleSkills(skillsDir, extraSkills);

  return paths;
}

/**
 * Write the per-session OpenCode config file. Configures:
 * - Default agent: psycheros-workspace
 * - MCP server: remote HTTP endpoint on psycheros daemon (per-session URL)
 * - Provider: forwarded from the user's selected Psycheros LLM profile
 * - Permission: edit/bash/read allowed within sandbox (Tier 5 enforced
 *   via permissions.ts + agent-file discipline)
 *
 * The MCP URL routes per-session via path: /mcp/workspace/<sessionId>.
 *
 * The provider config injects the user's chosen LLM profile (baseUrl, model)
 * so OpenCode doesn't need separate `opencode auth` setup. The API key is
 * NOT written to disk — it's passed via the `PSYCHEROS_OPENCODE_KEY` env
 * var to the OpenCode subprocess at spawn time.
 */
export async function writeOpenCodeConfig(
  paths: SandboxPaths,
  input: {
    mcpHttpOrigin: string;
    sessionId: string;
    partyhard: boolean;
    llmProfile?: {
      baseUrl: string;
      model: string;
    };
  },
): Promise<void> {
  const mcpUrl = `${input.mcpHttpOrigin}/api/workspace/mcp/${input.sessionId}`;

  const config: Record<string, unknown> = {
    $schema: "https://opencode.ai/config.json",
    default_agent: "psycheros-workspace",
    mcp: {
      "psycheros-workspace": {
        type: "remote" as const,
        url: mcpUrl,
        enabled: true,
      },
    },
    // Action-type permission matrix. OpenCode reads each key here as one
    // permission; an object value maps a RESOURCE pattern to an action.
    //
    // Within the working directory (sandbox) everything is allowed — the
    // sandbox IS the work area. Outside it, reads and searches are allowed
    // too: the project is bound read-only, and a workdir read-write, and
    // the OS sandbox is what fences writes (classifyPath() gates the MCP
    // tools; the agent file carries the prose). Anything left to "ask" is
    // rejected in headless mode.
    permission: {
      "edit": "allow",
      "write": "allow",
      "bash": "allow",
      "read": "allow",
      // The search tools are permissions of their own. Unset, they ask — and
      // were rejected on every call, leaving bash as the only way to look
      // for a file.
      "glob": "allow",
      "grep": "allow",
      "list": "allow",
      // `external_directory` is checked, as `<dir>/*`, before a tool touches
      // a path outside OpenCode's worktree. This block used to list
      // "read"/"edit"/"write"/"bash" where OpenCode expects directory
      // patterns, so no rule ever matched and every such access asked. That
      // is any project path when OpenCode fails to detect the git worktree
      // (it does, intermittently, inside the sandbox), and every path of a
      // workdir session.
      "external_directory": { "*": "allow" },
    },
  };

  // Forward the user's LLM profile as a custom provider. OpenCode picks it
  // up via `--model psycheros-forwarded/<model>` at spawn time. API key is
  // referenced via env var so it never lands in the config file on disk.
  if (input.llmProfile) {
    config.provider = {
      "psycheros-forwarded": {
        // OpenCode 1 fell back to this package for a provider without one;
        // 2.0 does not — there every run failed "Unsupported package for
        // psycheros-forwarded/<model>".
        npm: "@ai-sdk/openai-compatible",
        options: {
          baseURL: input.llmProfile.baseUrl,
          apiKey: "{env:PSYCHEROS_OPENCODE_KEY}",
        },
        models: {
          [input.llmProfile.model]: { name: input.llmProfile.model },
        },
      },
    };
  }

  await Deno.writeTextFile(
    paths.opencodeConfig,
    JSON.stringify(config, null, 2),
  );
}

/**
 * Write a minimal AGENTS.md. Per-project context that the entity or user may
 * extend later. Intentionally generic — the briefing goal is already passed
 * as the first user message, so duplicating it here as the H1 just pollutes
 * the workspace's persistent context with per-task text.
 */
export async function writeAgentsMd(
  paths: SandboxPaths,
): Promise<void> {
  const content = `# Workspace Session

This workspace was spawned for a specific task. Notes about the project can go here.
`;
  await Deno.writeTextFile(paths.agentsMd, content);
}

/**
 * Build a bubblewrap (bwrap) argv that sandboxes the OpenCode process on Linux.
 *
 * Layout:
 *   --unshare-all (isolate everything by default)
 *   --share-net (re-enable network for LLM provider + MCP HTTP)
 *   --bind <sandbox> <sandbox> (workspace dir, read-write)
 *   --ro-bind <projectRoot> <projectRoot> (codebase, read-only)
 *   --dev /dev, --proc /proc (system devices/processes)
 *   --tmpfs /tmp (ephemeral tmp)
 *   -- die (rest of args are the actual command)
 *
 * NOT included: dataRoot (which contains .psycheros/db.sqlite — Tier 5).
 * The workspace reaches entity data via the MCP HTTP endpoint instead.
 *
 * Returns the binary to invoke (bwrap) and the full argv (bwrap flags + the
 * original OpenCode command). Callers pass these directly to Deno.Command.
 */
export function buildBwrapArgv(input: {
  sandboxPath: string;
  projectRoot: string;
  /** Existing host folder to work on in place — bound rw at its real path. */
  workdir?: string;
  binary: string;
  args: string[];
  /** The installed OpenCode's major version — 2 uses one more per-user dir. */
  opencodeMajor?: number;
}): { binary: string; args: string[] } {
  // OpenCode per-user install paths under $HOME (official installer layout:
  // ~/.opencode holds the binary + bundled node_modules, the other two hold
  // user config and OpenCode's own session bookkeeping). Each is bound only
  // when it actually exists — bwrap hard-fails on missing bind sources, and
  // none of these is guaranteed: a system-wide OpenCode install (package
  // manager, /usr/local/bin) leaves ~/.opencode absent, and a fresh user may
  // have none of the three yet. With a system-wide binary, OpenCode itself
  // comes in through the /usr ro-bind below.
  const home = Deno.env.get("HOME") ?? "/root";
  const opencodeInstall = `${home}/.opencode`;
  const opencodeConfig = `${home}/.config/opencode`;
  const opencodeData = `${home}/.local/share/opencode`;
  const opencodeCache = `${home}/.cache/opencode`;
  // Install dir is read-only (binary + bundled node_modules — pure assets).
  // Config and data dirs are read-WRITE: OpenCode treats both as its own
  // bookkeeping and writes to them at startup (config dir: a .gitignore and
  // cached state; data dir: sessions DB + logs). A read-only mount here
  // kills every session with `Unknown: FileSystem.writeFile`.
  const opencodeHomeArgs = [
    ...(dirExistsSync(opencodeInstall)
      ? ["--ro-bind", opencodeInstall, opencodeInstall]
      : []),
    ...(dirExistsSync(opencodeConfig)
      ? ["--bind", opencodeConfig, opencodeConfig]
      : []),
    ...(dirExistsSync(opencodeData)
      ? ["--bind", opencodeData, opencodeData]
      : []),
  ];

  // OpenCode 2 downloads its helper binaries (ripgrep, a pty helper) into
  // its cache on first use. Hidden, the sandbox hands every session an empty
  // one and each downloads ripgrep again — from GitHub, on every session.
  // Created here so the bind always has a source: OpenCode would create it
  // itself on its first start anywhere else.
  const opencodeCacheArgs: string[] = [];
  if ((input.opencodeMajor ?? 1) >= 2) {
    Deno.mkdirSync(opencodeCache, { recursive: true });
    opencodeCacheArgs.push("--bind", opencodeCache, opencodeCache);
  }

  // Shared OpenCode runtime (node_modules symlink target). Bound rw so
  // OpenCode can install plugin updates into the one shared copy. Only
  // bound when it actually exists — bwrap fails on missing bind sources.
  const runtimeDir = resolveOpencodeRuntimeDir(dirname(input.sandboxPath));
  const runtimeArgs = dirExistsSync(join(runtimeDir, "node_modules"))
    ? ["--bind", runtimeDir, runtimeDir]
    : [];

  // Where the resolved OpenCode binary lives, narrowed to its first path
  // segment under $HOME (the bind-site comment below has the reasoning).
  // Undefined for system-wide installs, and skipped for the curl install,
  // which has its own bind.
  const binaryDir = dirname(input.binary);
  const binaryHomeRoot = binaryDir.startsWith(`${home}/`)
    ? `${home}/${binaryDir.slice(home.length + 1).split("/")[0]}`
    : undefined;
  const binaryHomeRootArgs =
    binaryHomeRoot && binaryHomeRoot !== opencodeInstall &&
      dirExistsSync(binaryHomeRoot)
      ? ["--ro-bind", binaryHomeRoot, binaryHomeRoot]
      : [];

  return {
    binary: "bwrap",
    args: [
      "--unshare-all",
      "--share-net",
      // Die with parent — if the supervisor kills bwrap (e.g. on timeout),
      // propagate the signal to opencode inside. Without this, SIGTERM to
      // bwrap left opencode running as an orphan.
      "--die-with-parent",
      // Codebase + sandbox bindings. Order matters! bwrap layers later binds
      // over earlier ones for overlapping paths. The sandbox typically lives
      // under projectRoot (e.g. <projectRoot>/.psycheros/workspace/<id>/), so
      // we must bind projectRoot FIRST (ro) and the sandbox AFTER (rw) —
      // otherwise the ro bind shadows the sandbox subdir and writes fail.
      "--ro-bind",
      input.projectRoot,
      input.projectRoot,
      "--bind",
      input.sandboxPath,
      input.sandboxPath,
      ...runtimeArgs,
      // Workdir bind — an existing host folder the session works on in
      // place. Bound rw at its real path, AFTER the projectRoot ro-bind so
      // rw wins for that subtree. Everything else on the host stays
      // invisible; this is the kernel-scoped alternative to Feral for
      // "work on my real files" tasks.
      // EDGE: a workdir under /tmp is shadowed by the --tmpfs /tmp below —
      // the bind silently vanishes (found by live test). The supervisor
      // refuses /tmp workdirs rather than binding into oblivion.
      ...(input.workdir ? ["--bind", input.workdir, input.workdir] : []),
      // System paths needed for OpenCode to actually run — without these,
      // the sandbox is so minimal that even spawning bash/node fails.
      // Read-only: the workspace can read system binaries but can't modify
      // them. Each is bound only when it exists: bwrap hard-fails on a
      // missing bind source, and layouts differ — musl distros and some
      // Debian/Arch installs carry no /lib64 (or /sbin) at all.
      ...[
        "/usr",
        "/lib",
        "/lib64",
        "/bin",
        "/sbin",
        "/etc",
        // /var and /run — needed for TLS certs, system sockets, runtime
        // state. Without these, opencode hangs at startup (no error, just
        // stuck).
        "/var",
        "/run",
      ].flatMap((p) => (dirExistsSync(p) ? ["--ro-bind", p, p] : [])),
      // The resolved OpenCode binary must itself be visible inside the
      // namespace — exec fails with a bare "No such file or directory"
      // otherwise. The curl install (~/.opencode/bin) arrives through the
      // install-dir bind below and system-wide installs through /usr; an
      // npm per-user prefix (e.g. ~/.local/bin, an nvm bin dir) arrives
      // through neither. Bind the binary's first path segment under $HOME
      // — wide enough for npm's bin shim and its package tree, which share
      // it — and only then: overlaps double-bind, and per-user dirs belong
      // to the dedicated binds below. It sits BEFORE those so their later
      // rw binds keep winning over this ro one (bwrap layers later binds
      // over earlier overlapping ones).
      ...binaryHomeRootArgs,
      // OpenCode per-user install paths under $HOME — bound when present
      // (see opencodeHomeArgs above).
      ...opencodeHomeArgs,
      ...opencodeCacheArgs,
      // Devices + proc + tmp.
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/tmp",
      "--",
      input.binary,
      ...input.args,
    ],
  };
}

/**
 * Build a sandbox-exec argv + Seatbelt profile that sandboxes the OpenCode
 * process on macOS. sandbox-exec is "deprecated" since macOS Sierra (2016)
 * but practically still the standard in 2026 — Apple has not provided a
 * replacement, current AI tools (Goose, etc.) still use it.
 *
 * Two Seatbelt semantics are load-bearing here:
 *
 * - Path filters match RESOLVED paths. /tmp is really /private/tmp, /etc is
 *   /private/etc, $TMPDIR is under /private/var/folders. Rules on the symlink
 *   forms are dead letters — every filter below uses the realpath form.
 * - Within an operation class, the LAST matching rule wins. The Tier 5 deny
 *   on <dataRoot>/.psycheros must therefore come BEFORE the sandbox/workdir/
 *   shared-runtime allows (all of which live under that subtree), or it
 *   silently denies OpenCode its own work area.
 *
 * The profile:
 *   - Denies everything by default, tagged "psycheros-sbx" so denials are
 *     greppable in the unified log (see docs/workspace.md)
 *   - Grants the birth rights a modern runtime (Bun, node, python) needs:
 *     fork, signal, sysctl-read, posix shm/sem, named mach services,
 *     /dev/{null,zero,random,urandom}, directory metadata for realpath()
 *   - Allows network (LLM provider + MCP HTTP)
 *   - Allows reads from system paths + projectRoot (codebase, read-only)
 *   - Allows writes to sandboxPath + $TMPDIR + /tmp + /var/tmp
 *   - Explicitly denies reads/writes under <dataRoot>/.psycheros (Tier 5)
 *     except the workspace carve-outs that follow it
 *
 * The birth-right grant set is cribbed from Claude Code's macOS sandbox
 * (anthropic-experimental/sandbox-runtime, macos-sandbox-utils.ts) — a
 * production-verified profile for the same use case.
 *
 * Profile is written to a temp file and passed via -f. Returns the binary
 * (sandbox-exec) and argv to invoke.
 */
export async function buildSandboxExecArgv(input: {
  sandboxPath: string;
  projectRoot: string;
  dataRoot: string;
  /** Existing host folder to work on in place — rw-allowed at its real path. */
  workdir?: string;
  /** Shared OpenCode runtime dir (node_modules symlink target), if present. */
  sharedRuntimeDir?: string;
  binary: string;
  args: string[];
  /** The installed OpenCode's major version — 2 uses two more per-user dirs. */
  opencodeMajor?: number;
}): Promise<{ binary: string; args: string[] }> {
  // Resolve symlinks for clean path matching inside the profile. Seatbelt
  // path filters match RESOLVED paths — every rule below must target the
  // realpath form or it never fires.
  const sandbox = await realpathOrFallback(input.sandboxPath);
  const project = await realpathOrFallback(input.projectRoot);
  const data = await realpathOrFallback(input.dataRoot);
  const workdir = input.workdir
    ? await realpathOrFallback(input.workdir)
    : undefined;
  const sharedRuntime = input.sharedRuntimeDir
    ? await realpathOrFallback(input.sharedRuntimeDir)
    : undefined;

  // OpenCode per-user dirs under $HOME (mirror of the Linux bind set).
  const home = Deno.env.get("HOME") ?? "/root";
  const opencodeInstall = `${home}/.opencode`;
  const opencodeConfig = `${home}/.config/opencode`;
  const opencodeData = `${home}/.local/share/opencode`;
  const opencodeCache = `${home}/.cache/opencode`;
  const opencodeState = `${home}/.local/state/opencode`;
  // Seatbelt cannot create a path whose parent is denied, so OpenCode 2's two
  // extra dirs are made here rather than left to it — as the bwrap bind
  // needs its source on Linux.
  if ((input.opencodeMajor ?? 1) >= 2) {
    Deno.mkdirSync(opencodeCache, { recursive: true });
    Deno.mkdirSync(opencodeState, { recursive: true });
  }

  // Per-user temp tree ($TMPDIR → /private/var/folders/…/T). Runtimes write
  // here at birth; without this grant OpenCode dies before its first event.
  // Fall back to the whole /private/var/folders tree when TMPDIR is unset.
  const tmpDir = await realpathOrFallback(
    Deno.env.get("TMPDIR")?.trim() || "/var/folders",
  );

  // Seatbelt profile — deny-by-default sandbox that still grants a modern
  // runtime its birth rights. Generated fresh per session. Rule order is
  // load-bearing: last matching rule wins, so the Tier 5 deny precedes the
  // workspace carve-outs (see the function docstring).
  const profile = `
(version 1)
(deny default (with message "psycheros-sbx"))

;; --- Birth rights (grant set from Claude Code's sandbox-runtime profile) ---
;; Without these, modern runtimes (Bun/OpenCode, node, python) die at spawn:
;; no fork, no signals, no sysctl, no shared memory, no bootstrap services.
;; process-exec is unfiltered by design — the read policy below is the
;; fence: what can't be read can't be executed either.
(allow process-exec)
(allow process-fork)
(allow process-info* (target same-sandbox))
(allow signal (target same-sandbox))
(allow mach-priv-task-port (target same-sandbox))
(allow user-preference-read)
(allow ipc-posix-shm)
(allow ipc-posix-sem)
(allow iokit-get-properties)
(allow distributed-notification-post)
(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))
(allow sysctl-read)
(allow sysctl-write (sysctl-name "kern.tcsm_enable"))

;; --- Mach bootstrap services (named only — no wildcards) ---
(allow mach-lookup
  (global-name "com.apple.audio.systemsoundserver")
  (global-name "com.apple.distributed_notifications@Uv3")
  (global-name "com.apple.FontObjectsServer")
  (global-name "com.apple.fonts")
  (global-name "com.apple.logd")
  (global-name "com.apple.lsd.mapdb")
  (global-name "com.apple.PowerManagement.control")
  (global-name "com.apple.system.logger")
  (global-name "com.apple.system.notification_center")
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.bsd.dirhelper")
  (global-name "com.apple.securityd.xpc")
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.trustd.agent")
  (global-name "com.apple.coreservices.launchservicesd")
)

;; --- Device files ---
(allow file-ioctl (literal "/dev/null"))
(allow file-ioctl (literal "/dev/zero"))
(allow file-ioctl (literal "/dev/random"))
(allow file-ioctl (literal "/dev/urandom"))
(allow file-ioctl (literal "/dev/dtracehelper"))
(allow file-ioctl (literal "/dev/tty"))
(allow file-ioctl file-read-data file-write-data
  (require-all (literal "/dev/null") (vnode-type CHARACTER-DEVICE)))
(allow file-read-data (literal "/dev/zero"))
(allow file-read-data (literal "/dev/random"))
(allow file-read-data (literal "/dev/urandom"))

;; --- Network (LLM provider + MCP HTTP) ---
(allow network*)

;; --- System reads ---
;; /private/* forms are the real paths — /tmp, /etc and /var are symlinks
;; and Seatbelt matches resolved paths, so rules on the symlink forms alone
;; never fire. Both forms kept; the /private one is the one that works.
(allow file-read* (subpath "/usr"))
(allow file-read* (subpath "/System"))
(allow file-read* (subpath "/Library"))
(allow file-read* (subpath "/bin"))
(allow file-read* (subpath "/sbin"))
(allow file-read* (subpath "/opt/homebrew"))
(allow file-read* (subpath "/private/etc"))
(allow file-read* (subpath "/private/var/db"))
(allow file-read* (subpath "/tmp"))
(allow file-read* (subpath "/var/tmp"))
(allow file-read* (subpath "/private/tmp"))
(allow file-read* (subpath "/private/var/tmp"))
;; realpath()/path resolution must lstat every ancestor directory — e.g.
;; /Users/<name> for a ~/.opencode install. Metadata only: no readdir,
;; no file contents.
(allow file-read-metadata (vnode-type DIRECTORY))

;; Codebase (read-only)
(allow file-read* (subpath "${project}"))

;; OpenCode per-user dirs — same treatment as the bwrap binds on Linux:
;; install assets read-only, config + session data read-write (OpenCode
;; writes bookkeeping like a .gitignore and its sessions DB at startup).
;; Rules on nonexistent paths are harmless no-ops under Seatbelt.
(allow file-read* (subpath "${opencodeInstall}"))
(allow file-read* (subpath "${opencodeConfig}"))
(allow file-write* (subpath "${opencodeConfig}"))
(allow file-read* (subpath "${opencodeData}"))
(allow file-write* (subpath "${opencodeData}"))
;; OpenCode 2: its helper-binary cache (ripgrep is downloaded here on first
;; use) and its per-process state. Unused by OpenCode 1.
(allow file-read* (subpath "${opencodeCache}"))
(allow file-write* (subpath "${opencodeCache}"))
(allow file-read* (subpath "${opencodeState}"))
(allow file-write* (subpath "${opencodeState}"))

;; Tier 5 hard block — daemon files, always denied regardless of mode.
;; Belt-and-suspenders with classifyPath() gating in coordination-layer.ts.
;; MUST precede the workspace carve-outs below: Seatbelt is last-match-wins
;; and the sandbox lives inside this subtree
;; (<dataRoot>/.psycheros/workspace/<id>). When this deny came after the
;; sandbox allow it overrode it — OpenCode could not read or write its own
;; sandbox and every macOS session died at birth (v0.11.3 bug).
(deny file-read* (subpath "${data}/.psycheros"))
(deny file-write* (subpath "${data}/.psycheros"))

;; Sandbox (read-write — the entity's work area; carves out of Tier 5)
(allow file-write* (subpath "${sandbox}"))
(allow file-read* (subpath "${sandbox}"))
${
    workdir
      ? `
;; Workdir — an existing host folder the session works on in place (rw).
;; Placed after the Tier 5 deny so a workdir under dataRoot still works.
(allow file-write* (subpath "${workdir}"))
(allow file-read* (subpath "${workdir}"))
`
      : ""
  }${
    sharedRuntime
      ? `
;; Shared OpenCode runtime (node_modules symlink target) — rw, so OpenCode
;; can install plugin updates into the one shared copy. Lives under the
;; Tier 5 subtree, hence after the deny (last-match-wins).
(allow file-read* (subpath "${sharedRuntime}"))
(allow file-write* (subpath "${sharedRuntime}"))
`
      : ""
  }

;; --- Temp (read-write) ---
;; $TMPDIR resolves into /private/var/folders/…/T — the real per-user temp
;; tree. This is where runtimes actually write temp files.
(allow file-read* (subpath "${tmpDir}"))
(allow file-write* (subpath "${tmpDir}"))
(allow file-write* (subpath "/tmp"))
(allow file-write* (subpath "/var/tmp"))
(allow file-write* (subpath "/private/tmp"))
(allow file-write* (subpath "/private/var/tmp"))
`;

  // Write profile to a temp file. sandbox-exec reads via -f.
  const profilePath = `${sandbox}/.opencode/sandbox-profile.sb`;
  await Deno.writeTextFile(profilePath, profile);

  return {
    binary: "sandbox-exec",
    args: [
      "-f",
      profilePath,
      input.binary,
      ...input.args,
    ],
  };
}

/**
 * Resolve symlinks for a path, falling back to the input if resolution fails
 * (path doesn't exist yet, permission denied, etc.).
 */
async function realpathOrFallback(path: string): Promise<string> {
  try {
    return await Deno.realPath(path);
  } catch {
    return path;
  }
}

/**
 * Pick the right OS sandbox for the current platform. Returns null if no
 * sandbox is available on this platform (Windows, or sandbox binary missing).
 *
 * When this returns null, the supervisor falls back to running OpenCode
 * directly — Tier 5 still enforced via classifyPath() + OpenCode permission
 * config (the soft layers).
 *
 * @param sandboxBinary optional explicit path (e.g., from capabilities
 *        detection). If unset, looks up via $PATH.
 */
export async function buildSandboxArgv(input: {
  sandboxPath: string;
  projectRoot: string;
  dataRoot: string;
  workdir?: string;
  binary: string;
  args: string[];
  sandboxBinary?: string;
  opencodeMajor?: number;
}): Promise<{ binary: string; args: string[] } | null> {
  const platform = Deno.build.os;
  const sharedRuntimeDir = await resolveSharedRuntimeDir(input.sandboxPath);

  if (platform === "linux") {
    // bwrap required — if not available, no OS sandbox.
    const bwrapPath = input.sandboxBinary ?? await findBinary("bwrap");
    if (!bwrapPath) return null;
    return buildBwrapArgv({
      sandboxPath: input.sandboxPath,
      projectRoot: input.projectRoot,
      ...(input.workdir ? { workdir: input.workdir } : {}),
      ...(input.opencodeMajor ? { opencodeMajor: input.opencodeMajor } : {}),
      binary: input.binary,
      args: input.args,
    });
  }

  if (platform === "darwin") {
    // sandbox-exec required — if not available, no OS sandbox.
    const sandboxExecPath = input.sandboxBinary ??
      await findBinary("sandbox-exec");
    if (!sandboxExecPath) return null;
    return await buildSandboxExecArgv({
      sandboxPath: input.sandboxPath,
      projectRoot: input.projectRoot,
      dataRoot: input.dataRoot,
      ...(input.workdir ? { workdir: input.workdir } : {}),
      ...(sharedRuntimeDir ? { sharedRuntimeDir } : {}),
      ...(input.opencodeMajor ? { opencodeMajor: input.opencodeMajor } : {}),
      binary: input.binary,
      args: input.args,
    });
  }

  // Windows + others: no OS sandbox available. Falls back to soft mode.
  return null;
}

/**
 * The shared OpenCode runtime dir for a sandbox — a sibling of the sandbox
 * dir inside the workspace root, or null when it doesn't exist.
 */
async function resolveSharedRuntimeDir(
  sandboxPath: string,
): Promise<string | null> {
  const runtimeDir = resolveOpencodeRuntimeDir(dirname(sandboxPath));
  try {
    const stat = await Deno.stat(join(runtimeDir, "node_modules"));
    return stat.isDirectory ? runtimeDir : null;
  } catch {
    return null;
  }
}

function dirExistsSync(path: string): boolean {
  try {
    return Deno.statSync(path).isDirectory;
  } catch {
    return false;
  }
}

/**
 * Look up a binary on $PATH. Returns undefined if not found.
 */
async function findBinary(name: string): Promise<string | undefined> {
  try {
    const command = new Deno.Command("which", {
      args: [name],
      stdout: "piped",
      stderr: "piped",
    });
    const { stdout, success } = await command.output();
    if (!success) return undefined;
    const path = new TextDecoder().decode(stdout).trim().split("\n")[0];
    return path || undefined;
  } catch {
    return undefined;
  }
}
