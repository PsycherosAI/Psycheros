/**
 * Vault settings — the Obsidian integration toggle (design:
 * docs/design/vault-obsidian.md). Standalone JSON like notification
 * settings; off = the vault behaves exactly as it did before the mode
 * existed (no frontmatter, no reconciliation scans).
 */

import { join } from "@std/path";

export interface VaultSettings {
  /** Obsidian integration: self-describing files + reconcile-at-consumption. */
  obsidianEnabled: boolean;
}

const DEFAULTS: VaultSettings = { obsidianEnabled: false };

export async function loadVaultSettings(
  dataRoot: string,
): Promise<VaultSettings> {
  try {
    const text = await Deno.readTextFile(
      join(dataRoot, ".psycheros", "vault-settings.json"),
    );
    const parsed = JSON.parse(text) as Partial<VaultSettings>;
    return { obsidianEnabled: parsed.obsidianEnabled === true };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveVaultSettings(
  dataRoot: string,
  settings: VaultSettings,
): Promise<void> {
  const path = join(dataRoot, ".psycheros", "vault-settings.json");
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify(settings, null, 2) + "\n");
}
