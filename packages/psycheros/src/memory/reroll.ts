/**
 * What a daily reroll replaces, and what it puts back. The reroll
 * regenerates this instance's summary of a day from its own conversations;
 * lines another writer left in the same file are kept. Only a chat id
 * tells the two apart, so a line without one is replaced with the rest —
 * the archived previous text is what covers that case.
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

/** `content` with `bullets` appended after its last line. */
export function withBullets(content: string, bullets: string[]): string {
  if (bullets.length === 0) return content;
  return `${content.trimEnd()}\n${bullets.join("\n")}\n`;
}
