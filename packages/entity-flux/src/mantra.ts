/**
 * The mantra — the one thing I'm holding in mind for my subconscious.
 *
 * My conscious layer understands things my subconscious processes never
 * see (they read my identity, my textures and my mood — never the
 * dialogue). A mantra is a sentence or two handed down to them: it
 * rides the system prompt of the processes it's aimed at, and nothing
 * else. It steers no retrieval — a standing thought in the search would
 * narrow my mind onto one topic.
 *
 * One at a time, and it expires: what I hold in mind is held, not kept.
 * Pure bookkeeping — no IO, no clocks; time arrives as an argument.
 */

/** The subconscious processes a mantra can be aimed at. */
export type MantraTarget = "noticing" | "musing" | "reverie";

export const MANTRA_TARGETS: readonly MantraTarget[] = [
  "noticing",
  "musing",
  "reverie",
];

/** A mantra is a sentence or two — the subconscious prompts are small. */
export const MANTRA_MAX_CHARS = 300;

export const MANTRA_DEFAULT_MS = 3_600_000;
export const MANTRA_MAX_MS = 24 * 3_600_000;

export interface HeldMantra {
  text: string;
  expiresAt: number;
  targets: MantraTarget[];
}

export function isMantraTarget(value: unknown): value is MantraTarget {
  return typeof value === "string" &&
    (MANTRA_TARGETS as readonly string[]).includes(value);
}

export class Mantra {
  private held: HeldMantra | null = null;

  /** Hold a mantra, replacing whatever was held. */
  hold(
    text: string,
    ttlMs: number,
    targets: MantraTarget[],
    now: number = Date.now(),
  ): void {
    this.held = {
      text: text.trim().slice(0, MANTRA_MAX_CHARS),
      expiresAt: now + Math.max(60_000, Math.min(MANTRA_MAX_MS, ttlMs)),
      targets: [...targets],
    };
  }

  release(): void {
    this.held = null;
  }

  /** What I'm holding, or null once it has expired. */
  current(now: number = Date.now()): HeldMantra | null {
    if (this.held && now >= this.held.expiresAt) this.held = null;
    return this.held ? { ...this.held, targets: [...this.held.targets] } : null;
  }

  /** The mantra as a given process sees it — null when nothing is held
   * or the mantra isn't aimed there. */
  for(target: MantraTarget, now: number = Date.now()): string | null {
    const held = this.current(now);
    return held && held.targets.includes(target) ? held.text : null;
  }

  exportSnapshot(now: number = Date.now()): HeldMantra | null {
    return this.current(now);
  }

  restoreSnapshot(
    snap: HeldMantra | null | undefined,
    now: number = Date.now(),
  ): void {
    this.held = null;
    if (
      !snap || typeof snap.text !== "string" || !snap.text.trim() ||
      typeof snap.expiresAt !== "number"
    ) {
      return;
    }
    const targets = Array.isArray(snap.targets)
      ? snap.targets.filter(isMantraTarget)
      : [];
    if (now >= snap.expiresAt) return;
    this.held = {
      text: snap.text,
      expiresAt: snap.expiresAt,
      targets: targets.length > 0 ? targets : [...MANTRA_TARGETS],
    };
  }
}
