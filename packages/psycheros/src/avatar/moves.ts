/**
 * Move family resolution — `move: "dance"` → the dance family, a random
 * take among matching clips. Moves are named by FAMILY, never by
 * specific file (the user's ruling); the entity names a verb loosely
 * and the pool resolves.
 */

/** Common verbs that don't appear literally in animation filenames. */
const FAMILY_ALIASES: Record<string, string> = {
  wave: "greeting",
  greet: "greeting",
  hello: "greeting",
  hi: "greeting",
  bye: "greeting",
  goodbye: "greeting",
  lie: "lay",
  lounge: "lay",
  sleep: "lay",
  nap: "lay",
  rest: "lay",
  exercise: "exercise",
  workout: "exercise",
  stretch: "stretch",
  game: "gaming",
  play: "gaming",
  crawl: "crawling",
  pat: "pat",
  pet: "pat",
  pick: "pickingup",
  grab: "pickingup",
  stand: "standup",
  rise: "standup",
  attention: "attention",
  seek: "attention",
  jog: "jog",
  joggin: "jog",
  crouch: "crouch",
  sneak: "crouch",
  kneel: "kneel",
  jump: "jump",
  hop: "jump",
  leap: "jump",
  run: "run",
  sprint: "run",
  walk: "walk",
  stroll: "walk",
  sit: "sit",
  seat: "sit",
  dance: "dance",
  boogie: "dance",
  groove: "dance",
};

function normalizeVerb(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z]/g, "");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length || !b.length) return Math.max(a.length, b.length);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length];
}

/** The filename's family tokens: `dance_gangnam_style` →
 * ["dance", "gangnam", "style"]. */
function fileTokens(file: string): string[] {
  return file.replace(/\.bvh$/i, "").split(/[^a-z0-9]+/i).filter(Boolean)
    .map((t) => t.toLowerCase());
}

/**
 * Every animation file matching the named move family: alias map first,
 * then token-contains, then near-miss fuzzy on any filename token.
 * Empty when nothing matches.
 */
export function resolveMoveFamily(
  verb: string,
  files: string[],
): string[] {
  const normalized = normalizeVerb(verb);
  if (!normalized) return [];
  // Alias lookup per WORD ("lie down" → lie → lay), then the collapsed
  // form ("standup"), then the verb as-is.
  const words = verb.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  let aliased = "";
  for (const w of words) {
    if (FAMILY_ALIASES[w]) {
      aliased = FAMILY_ALIASES[w];
      break;
    }
  }
  if (!aliased) aliased = FAMILY_ALIASES[normalized] ?? normalized;

  const contains = files.filter((f) =>
    f.replace(/\.bvh$/i, "").toLowerCase().includes(aliased)
  );
  if (contains.length > 0) return contains;

  const token = files.filter((f) =>
    fileTokens(f).some((t) =>
      t.includes(aliased) || aliased.includes(t) ||
      levenshtein(t, aliased) <= 2
    )
  );
  return token;
}
