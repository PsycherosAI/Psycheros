/**
 * Secure remote access — the mobile camera/mic problem, solved once in the
 * daemon (design conversation 2026-11-22). Phone browsers only allow
 * getUserMedia on secure contexts (HTTPS or localhost — verified against
 * MDN; enforced by Chrome since 47, Firefox since 68, Safari likewise).
 * Raw `http://<ip>:3000` can never qualify, so instead of teaching users
 * about certificates we front the daemon with `tailscale serve`, which
 * puts an automatically-provisioned Let's Encrypt cert on this machine's
 * tailnet name. Everything here is additive: nothing changes for existing
 * doors (internet domains, LAN IPs, localhost) until the user flips the
 * toggle, and flipping it off is `tailscale serve reset`.
 */

import { join } from "@std/path";

export interface RemoteAccessSettings {
  /** User intent — reconciled against live serve state on read. */
  enabled: boolean;
}

export interface RemoteAccessState {
  tailscaleInstalled: boolean;
  /** This machine's tailnet DNS name (no trailing dot), or null. */
  dnsName: string | null;
  /** Whether `tailscale serve` is currently fronting the daemon. */
  serving: boolean;
  /** The secure URL when it can be derived (serving or not). */
  url: string | null;
  /** Last enable/disable failure, verbatim from tailscale, if any. */
  lastError: string | null;
}

const SETTINGS_PATH = ["remote-access-settings.json"];

export async function loadRemoteAccessSettings(
  dataRoot: string,
): Promise<RemoteAccessSettings> {
  try {
    const text = await Deno.readTextFile(
      join(dataRoot, ".psycheros", ...SETTINGS_PATH),
    );
    return {
      enabled: (JSON.parse(text) as RemoteAccessSettings).enabled === true,
    };
  } catch {
    return { enabled: false };
  }
}

export async function saveRemoteAccessSettings(
  dataRoot: string,
  settings: RemoteAccessSettings,
): Promise<void> {
  const path = join(dataRoot, ".psycheros", ...SETTINGS_PATH);
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify(settings, null, 2) + "\n");
}

/** Run tailscale, capture combined output, never hang (10s kill). */
async function runTailscale(
  args: string[],
): Promise<{ ok: boolean; output: string }> {
  const cmd = new Deno.Command("tailscale", {
    args,
    stdout: "piped",
    stderr: "piped",
  });
  try {
    const child = cmd.spawn();
    const timer = setTimeout(() => child.kill(), 10_000);
    const [stdout, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    clearTimeout(timer);
    const status = await child.status;
    const output = (stdout + " " + stderr).trim();
    return { ok: status.success, output };
  } catch {
    // Binary missing or not executable.
    return { ok: false, output: "" };
  }
}

interface TailscaleStatus {
  Self?: { DNSName?: string };
  BackendState?: string;
}

export async function getRemoteAccessState(
  daemonPort: number,
): Promise<RemoteAccessState> {
  const status = await runTailscale(["status", "--json"]);
  let dnsName: string | null = null;
  const installed = status.ok;
  if (status.ok) {
    try {
      const parsed = JSON.parse(status.output) as TailscaleStatus;
      // DNSName carries a trailing dot ("machine.tailnet-name.ts.net.").
      const raw = parsed.Self?.DNSName?.replace(/\.$/, "") ?? null;
      // Needs both a name and an logged-in backend for serve to work.
      if (raw && parsed.BackendState === "Running") dnsName = raw;
    } catch {
      // Malformed status output — treat as no usable tailnet.
    }
  }
  const serve = await runTailscale(["serve", "status"]);
  const serving = serve.ok &&
    !serve.output.includes("No serve config") &&
    serve.output.includes(String(daemonPort));
  return {
    tailscaleInstalled: installed,
    dnsName,
    serving,
    url: dnsName ? `https://${dnsName}` : null,
    lastError: null,
  };
}

/**
 * Enable or disable `tailscale serve` fronting the daemon. Returns the
 * fresh state; failures land in lastError verbatim (not logged in,
 * MagicDNS/HTTPS disabled in the admin console, cert rate limit) — the
 * UI shows them as-is instead of guessing.
 */
export async function setRemoteAccessEnabled(
  dataRoot: string,
  daemonPort: number,
  enabled: boolean,
): Promise<RemoteAccessState> {
  let lastError: string | null = null;
  if (enabled) {
    const res = await runTailscale(["serve", "--bg", String(daemonPort)]);
    if (!res.ok) lastError = res.output || "tailscale serve failed";
  } else {
    const res = await runTailscale(["serve", "reset"]);
    if (!res.ok) lastError = res.output || "tailscale serve reset failed";
  }
  await saveRemoteAccessSettings(dataRoot, { enabled: enabled && !lastError });
  const state = await getRemoteAccessState(daemonPort);
  return { ...state, lastError };
}
