/**
 * Sustained poses — the entity's pinned body state, per conversation.
 *
 * A pose the entity holds via `avatar {action:"pose", sustain:true}` pins
 * the body: mood beats stop displacing it (deliberate > passive) and the
 * situational-awareness stanza reports it until it changes. Only a pose
 * or a reset releases a pin — emotes stay face-only while pinned.
 *
 * In-memory by design (the frozen-time pattern): a daemon restart ends
 * dances on BOTH the stanza truth and the renderer, so they agree, and
 * the entity re-poses contextually. Transient (non-sustained) poses are
 * never recorded here — the tool-call history is their record.
 */

export interface SustainedPose {
  /** The move family the entity named ("dance", "sit", …). */
  family: string;
  /** The clip file the server chose — the late-join seed for renderers. */
  file: string;
  /** The clip's address, for a renderer that fetches it itself (a custom
   * pipeline); the 3D renderer resolves the file through its own manifest. */
  url?: string | null;
  at: number;
}

const poses = new Map<string, SustainedPose>();

/** Record a deliberate pose. `null` clears (reset word / dressing change). */
export function notePose(
  conversationId: string,
  pose: SustainedPose | null,
): void {
  if (pose === null) {
    poses.delete(conversationId);
  } else {
    poses.set(conversationId, pose);
  }
}

/** The conversation's sustained pose, or null (transient or none). */
export function getSustainedPose(conversationId: string): SustainedPose | null {
  return poses.get(conversationId) ?? null;
}

/** Drop every pose (the reset-the-world hook for tests). */
export function clearAllPoses(): void {
  poses.clear();
}
