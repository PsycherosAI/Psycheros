/**
 * Audio settings — what listens to audio clips and uploaded files, and how
 * long those recordings are kept (docs/design/audio-clips.md). Persisted at
 * `.psycheros/audio-settings.json`. The listening services themselves are
 * voice settings (Settings > Audio > Profiles > Listening).
 */

import { join } from "@std/path";
import {
  audioSettingsPath,
  isLegacyAudioSettings,
} from "../llm/voice-migration.ts";
import { migrateAudioSettings } from "../llm/voice-settings.ts";

export { audioSettingsPath } from "../llm/voice-migration.ts";

/** The Clips tab's pick: one listening profile, or nothing yet. */
export type AudioListener =
  | { kind: "listening"; id: string }
  | { kind: "none" };

export interface AudioSettings {
  /** Whether the chat bar offers the microphone. Off until the person
   * turns it on: the Send button is never a microphone by default. */
  enabled: boolean;
  listener: AudioListener;
  /** Days a person's clips and uploads are kept; 0 = never. */
  retentionDays: number;
}

export const DEFAULT_AUDIO_RETENTION_DAYS = 7;

export function getDefaultAudioSettings(): AudioSettings {
  return {
    enabled: false,
    listener: { kind: "none" },
    retentionDays: DEFAULT_AUDIO_RETENTION_DAYS,
  };
}

function normalizeListener(raw: unknown): AudioListener {
  if (
    raw && typeof raw === "object" &&
    (raw as { kind?: unknown }).kind === "listening" &&
    typeof (raw as { id?: unknown }).id === "string" &&
    (raw as { id: string }).id
  ) {
    return { kind: "listening", id: (raw as { id: string }).id };
  }
  return { kind: "none" };
}

function retentionOr(raw: unknown): number {
  return typeof raw === "number" && raw >= 0 && Number.isFinite(raw)
    ? Math.floor(raw)
    : DEFAULT_AUDIO_RETENTION_DAYS;
}

/** A save over the current settings: a field that is present replaces its
 * value, one that is absent keeps it. */
export function applyAudioSettingsPatch(
  current: AudioSettings,
  patch: {
    enabled?: unknown;
    listener?: unknown;
    retentionDays?: unknown;
  },
): AudioSettings {
  return {
    enabled: patch.enabled === undefined
      ? current.enabled
      : patch.enabled === true,
    listener: patch.listener === undefined
      ? current.listener
      : normalizeListener(patch.listener),
    retentionDays: patch.retentionDays === undefined
      ? current.retentionDays
      : retentionOr(patch.retentionDays),
  };
}

export async function loadAudioSettings(
  dataRoot: string,
): Promise<AudioSettings> {
  try {
    const text = await Deno.readTextFile(audioSettingsPath(dataRoot));
    const saved: unknown = JSON.parse(text);
    if (
      saved && typeof saved === "object" &&
      isLegacyAudioSettings(saved as Record<string, unknown>)
    ) {
      // Saved before the split: converted in place, once.
      const split = await migrateAudioSettings(dataRoot);
      return split
        ? { ...getDefaultAudioSettings(), ...split }
        : getDefaultAudioSettings();
    }
    const raw = (saved ?? {}) as Record<string, unknown>;
    return {
      enabled: raw.enabled === true,
      listener: normalizeListener(raw.listener),
      retentionDays: retentionOr(raw.retentionDays),
    };
  } catch {
    return getDefaultAudioSettings();
  }
}

export async function saveAudioSettings(
  dataRoot: string,
  settings: AudioSettings,
): Promise<void> {
  await Deno.mkdir(join(dataRoot, ".psycheros"), { recursive: true });
  await Deno.writeTextFile(
    audioSettingsPath(dataRoot),
    JSON.stringify(
      {
        enabled: settings.enabled,
        listener: settings.listener,
        retentionDays: settings.retentionDays,
      },
      null,
      2,
    ) + "\n",
  );
}
