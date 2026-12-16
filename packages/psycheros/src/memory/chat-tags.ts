/**
 * Chat tags in a memory — `[chat:<id>]`, sometimes several ids in one tag.
 *
 * The daily writer is given each conversation's full id and asked to tag
 * every bullet with it. Models often keep only the leading characters of
 * an id — for a UUID, the eight before its first dash — and everything
 * downstream reads those tags: which conversations a day covered, and on
 * a reroll, which lines are this instance's to replace. So a tag that
 * begins exactly one of the ids the writer was shown is written out in
 * full before the memory is saved. Anything else stays as written: an
 * unknown or ambiguous tag is never guessed at.
 */

/** Shorter than this, a tag names nothing: too many ids could share it. */
export const MIN_TAG_PREFIX_CHARS = 8;

const TAG = /\[chat:([^\]]+)\]/gi;

/** Every id named by the content's chat tags, as written. */
export function chatTagsIn(content: string): string[] {
  const tags = new Set<string>();
  for (const match of content.matchAll(TAG)) {
    for (const id of match[1].split(",")) {
      const trimmed = id.trim();
      if (trimmed) tags.add(trimmed);
    }
  }
  return [...tags];
}

/** The ids a tag as written could name: itself, else every shown id it
 *  begins (only when it is long enough to be a leading piece of one). */
export function resolveChatTag(tag: string, shownIds: string[]): string[] {
  if (shownIds.includes(tag)) return [tag];
  if (tag.length < MIN_TAG_PREFIX_CHARS) return [];
  return shownIds.filter((id) => id.startsWith(tag));
}

/** `content` with every abbreviated chat tag written out in full. */
export function canonicalizeChatTags(
  content: string,
  shownIds: string[],
): string {
  return content.replace(TAG, (whole, ids: string) => {
    const written = ids.split(",").map((id) => id.trim());
    if (written.some((id) => !id)) return whole; // not a list of ids
    const full = written.map((id) => {
      const matches = resolveChatTag(id, shownIds);
      return matches.length === 1 ? matches[0] : id;
    });
    return `[chat:${full.join(", ")}]`;
  });
}
