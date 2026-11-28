/** Shared avatar type fragments (imported by settings + looks). */

/** Built-in sources plus out-of-tree ids (a plugin registers the browser
 * renderer and declares the id in its manifest — looks of that source
 * render through it). The `& {}` idiom keeps literal autocomplete while
 * widening to any string. */
// deno-lint-ignore ban-types
export type AvatarSource = "image" | "sprites" | "vrm" | (string & {});
export type { EmoteTrigger } from "./settings.ts";

/** The sprite look's ONE base image (the `sprite-neutral.*` slot) —
 * speaking/thinking slots are gone (VRM speaking is the mouth; beats
 * are the mood overlay). */
export interface AvatarSprites {
  neutral: string | null;
}
