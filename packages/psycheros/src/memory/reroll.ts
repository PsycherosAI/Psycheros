/**
 * What a daily reroll replaces, and what it puts back. The reroll
 * regenerates this instance's summary of a day from its own conversations;
 * lines another writer left in the same file are kept. Only a chat id
 * tells the two apart, so a line without one is replaced with the rest —
 * the archived previous text is what covers that case.
 *
 * The id is read as the model wrote it. The writer is shown each
 * conversation's full id, but models often keep only its leading
 * characters, and an exact-match reading took every one of this
 * instance's own lines for another writer's — each reroll then appended
 * the whole old entry after the new one. A tag that begins exactly one of
 * this instance's conversations is this instance's own.
 */

/** Every bullet line of a memory, sub-bullets included — the lines entity-core's merge treats as bullets. */
export function bulletLines(content: string): string[] {
  return content.split("\n").filter((line) =>
    line.trimStart().startsWith("- ")
  );
}

const chatIdsOf = (bullet: string) =>
  [...bullet.matchAll(/\[chat:([^\]]+)\]/g)].map((m) => m[1]);

/**
 * The bullets of a previous daily memory that were not this instance's to
 * write: each names at least one chat, and none of them is one this
 * instance knows (`isOwnChat`).
 */
export function bulletsFromElsewhere(
  previous: string,
  isOwnChat: (chatId: string) => boolean,
): string[] {
  return bulletLines(previous).filter((bullet) => {
    const chatIds = chatIdsOf(bullet);
    return chatIds.length > 0 && !chatIds.some(isOwnChat);
  });
}

export type TagVerdict = "own" | "foreign" | "ambiguous";

/**
 * For every chat tag in a previous memory, whether it names a conversation
 * of this instance. `lookup` answers with the conversations a tag names —
 * exactly, or by the leading characters a model kept of an id. One is own;
 * none is foreign; more than one cannot be told apart, so it reads as
 * foreign (the line is kept) and is reported for review.
 */
export function judgeChatTags(
  previous: string,
  lookup: (tag: string) => string[],
): Map<string, TagVerdict> {
  const verdicts = new Map<string, TagVerdict>();
  for (const bullet of bulletLines(previous)) {
    for (const tag of chatIdsOf(bullet)) {
      if (verdicts.has(tag)) continue;
      const matches = lookup(tag);
      verdicts.set(
        tag,
        matches.length === 1
          ? "own"
          : matches.length === 0
          ? "foreign"
          : "ambiguous",
      );
    }
  }
  return verdicts;
}

/** `content` with `bullets` appended after its last line. */
export function withBullets(content: string, bullets: string[]): string {
  if (bullets.length === 0) return content;
  return `${content.trimEnd()}\n${bullets.join("\n")}\n`;
}

/** The per-run copy of one memory's previous text: never overwritten, so
 *  repeated rerolls cannot leave only the text of the run before the last.
 *  `stamp` is an ISO time with `:` and `.` replaced, so names sort in
 *  order. */
export function stampedBackupName(
  gran: string,
  date: string,
  stamp: string,
): string {
  return `${gran}-${date}.${stamp}.md.bak`;
}

/** Remove all but the newest `keep` per-run copies of one memory. The
 *  latest-copy file (`<gran>-<date>.md.bak`) is never one of them. */
export async function pruneBackups(
  bakDir: string,
  gran: string,
  date: string,
  keep: number,
): Promise<void> {
  const prefix = `${gran}-${date}.`;
  const names: string[] = [];
  for await (const entry of Deno.readDir(bakDir)) {
    if (
      entry.isFile && entry.name.startsWith(prefix) &&
      entry.name.endsWith(".md.bak")
    ) {
      names.push(entry.name);
    }
  }
  names.sort().reverse();
  for (const name of names.slice(keep)) {
    await Deno.remove(`${bakDir}/${name}`).catch(() => {/* already gone */});
  }
}
