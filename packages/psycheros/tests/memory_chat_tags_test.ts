/**
 * A chat tag names a conversation however the model wrote it.
 *
 * The daily writer is shown each conversation's full id and asked to tag
 * every bullet with it. Models keep only the leading characters — for a
 * UUID, the eight before its first dash. Two things read those tags: the
 * record of which conversations a day covered, and a reroll's decision
 * about which old lines are this instance's to replace. An exact-match
 * reading took every one of the instance's own lines for another
 * writer's, so each reroll appended the whole old entry after the new
 * one (14 old lines, then a 24-line regeneration saved as 38, then a
 * 27-line one as 64).
 */

import { assert, assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { DBClient } from "../src/db/client.ts";
import { initializeSchema } from "../src/db/schema.ts";
import type { MCPClient } from "../src/mcp-client/mod.ts";
import {
  bulletLines,
  bulletsFromElsewhere,
  canonicalizeChatTags,
  judgeChatTags,
  MIN_TAG_PREFIX_CHARS,
  pruneBackups,
  stampedBackupName,
  withBullets,
} from "../src/memory/mod.ts";
import { summarizeDay } from "../src/memory/summarizer.ts";

const DAY = "2026-12-13";
const SHOWN = [
  "77755cb9-e214-4bc3-b923-296b0ff9bdbf",
  "0badc0de-1234-4abc-9def-0123456789ab",
];

function makeDb(): { client: DBClient; dir: string } {
  const dir = Deno.makeTempDirSync({ prefix: "chat-tags-" });
  const path = `${dir}/psycheros.db`;
  const raw = new Database(path);
  initializeSchema(raw);
  raw.close();
  return { client: new DBClient(path), dir };
}

function rawConversation(client: DBClient, id: string, source = "web") {
  client.getRawDb().exec(
    `INSERT INTO conversations (id, title, created_at, updated_at, source_type)
     VALUES (?, 'a chat', '${DAY}T01:00:00.000Z', '${DAY}T01:00:00.000Z', ?)`,
    [id, source],
  );
}

/** What the reroll handler asks: a Discord tag is synthetic, anything
 *  else is looked up by what it begins. */
const handlerLookup = (client: DBClient) => (tag: string) =>
  tag.startsWith("Discord-") ? [tag] : client.findConversationIdsByPrefix(tag);

const memory = (bullets: string[]) =>
  `# Daily memory — ${DAY}\n\n${bullets.join("\n")}\n`;

Deno.test("canonicalizeChatTags: a tag that begins exactly one shown id is written in full", () => {
  const short = SHOWN[0].slice(0, 8);
  assertEquals(
    canonicalizeChatTags(
      `- the clinic moved [chat:${short}] [via:psycheros]`,
      SHOWN,
    ),
    `- the clinic moved [chat:${SHOWN[0]}] [via:psycheros]`,
  );
  // Exact stays; a list is written out id by id.
  assertEquals(
    canonicalizeChatTags(`- both [chat:${SHOWN[1]}, ${short}]`, SHOWN),
    `- both [chat:${SHOWN[1]}, ${SHOWN[0]}]`,
  );
  // A shortened synthetic id resolves the same way.
  assertEquals(
    canonicalizeChatTags(`- boat [chat:Discord-Srv]`, [
      "Discord-Srv-2026-12-13",
    ]),
    `- boat [chat:Discord-Srv-2026-12-13]`,
  );
});

Deno.test("canonicalizeChatTags: what cannot be told apart is left as written", () => {
  // Unknown.
  assertEquals(
    canonicalizeChatTags("- x [chat:deadbeef-aaaa]", SHOWN),
    "- x [chat:deadbeef-aaaa]",
  );
  // Shared by two shown ids.
  const twins = [
    "aaaaaaaa-1111-4abc-9def-000000000001",
    "aaaaaaaa-2222-4abc-9def-000000000002",
  ];
  assertEquals(
    canonicalizeChatTags("- x [chat:aaaaaaaa]", twins),
    "- x [chat:aaaaaaaa]",
  );
  // Too short to be a leading piece of an id, even when unique.
  assertEquals(
    canonicalizeChatTags("- x [chat:77755cb]", SHOWN),
    "- x [chat:77755cb]",
  );
  assertEquals(MIN_TAG_PREFIX_CHARS, 8);
  // Not a list of ids; other bracketed tags.
  assertEquals(
    canonicalizeChatTags("- x [chat:] [via:psycheros]", SHOWN),
    "- x [chat:] [via:psycheros]",
  );
});

Deno.test("the database answers a tag by what it begins, and nothing shorter than eight characters", () => {
  const { client, dir } = makeDb();
  try {
    rawConversation(client, SHOWN[0]);
    rawConversation(client, "aaaaaaaa-1111-4abc-9def-000000000001");
    rawConversation(client, "aaaaaaaa-2222-4abc-9def-000000000002");
    assertEquals(client.findConversationIdsByPrefix("77755cb9"), [SHOWN[0]]);
    assertEquals(client.findConversationIdsByPrefix(SHOWN[0]), [SHOWN[0]]);
    assertEquals(client.findConversationIdsByPrefix("77755cb"), []);
    assertEquals(client.findConversationIdsByPrefix("deadbeef-aaaa"), []);
    assertEquals(
      client.findConversationIdsByPrefix("aaaaaaaa").length,
      2,
      "two conversations share this leading piece",
    );
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("judgeChatTags: own, foreign, and the ones that cannot be told apart", () => {
  const { client, dir } = makeDb();
  try {
    rawConversation(client, SHOWN[0]);
    rawConversation(client, "aaaaaaaa-1111-4abc-9def-000000000001");
    rawConversation(client, "aaaaaaaa-2222-4abc-9def-000000000002");
    const previous = memory([
      `- mine, shortened [chat:77755cb9]`,
      `- mine, in full [chat:${SHOWN[0]}]`,
      `- the discord summary [chat:Discord-Srv-${DAY}]`,
      `- from an import [chat:0badc0de-1234-4abc-9def-0123456789ab]`,
      `- unclear [chat:aaaaaaaa]`,
    ]);
    const verdicts = judgeChatTags(previous, handlerLookup(client));
    assertEquals(verdicts.get("77755cb9"), "own");
    assertEquals(verdicts.get(SHOWN[0]), "own");
    assertEquals(verdicts.get(`Discord-Srv-${DAY}`), "own");
    assertEquals(
      verdicts.get("0badc0de-1234-4abc-9def-0123456789ab"),
      "foreign",
    );
    assertEquals(verdicts.get("aaaaaaaa"), "ambiguous");
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("the reported sequence: 24 lines, then 27 — never 38 or 64", async () => {
  const { client, dir } = makeDb();
  try {
    rawConversation(client, SHOWN[0]);
    const short = SHOWN[0].slice(0, 8);
    const own = (n: number) =>
      `- line ${n} of the day [chat:${short}] [via:psycheros]`;
    // The entry as the broken run left it: fourteen lines, the last ending
    // mid-sentence, plus the Discord summary's own line.
    const fourteen = Array.from({ length: 14 }, (_, i) => own(i));
    fourteen[13] = `- and then the boat cam [chat:${short}]`;
    fourteen.push(
      `- on Discord the harbour lights came on [chat:Discord-Srv-${DAY}]`,
    );

    const reroll = (previous: string, regenerated: string[]) => {
      const verdicts = judgeChatTags(previous, handlerLookup(client));
      const kept = bulletsFromElsewhere(
        previous,
        (tag) => verdicts.get(tag) === "own",
      );
      return {
        saved: bulletLines(withBullets(memory(regenerated), kept)).length,
        kept: kept.length,
      };
    };
    const twentyFour = Array.from({ length: 24 }, (_, i) => own(i));
    const first = reroll(memory(fourteen), twentyFour);
    assertEquals(first, { saved: 24, kept: 0 });
    const twentySeven = Array.from({ length: 27 }, (_, i) => own(i));
    const second = reroll(memory(twentyFour), twentySeven);
    assertEquals(second, { saved: 27, kept: 0 });

    // What the exact-match reading does with the same entries (the report's
    // second run carried 37 old lines and saved 64).
    const exact = (previous: string, regenerated: string[]) =>
      bulletLines(
        withBullets(
          memory(regenerated),
          bulletsFromElsewhere(
            previous,
            (tag) =>
              tag.startsWith("Discord-") ||
              client.getConversation(tag) !== null,
          ),
        ),
      ).length;
    assertEquals(exact(memory(fourteen), twentyFour), 38);
    assertEquals(exact(memory(twentyFour), twentySeven), 51);
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a line from elsewhere survives each reroll exactly once, and an unclear one is kept", () => {
  const { client, dir } = makeDb();
  try {
    rawConversation(client, SHOWN[0]);
    const short = SHOWN[0].slice(0, 8);
    const elsewhere = `- from an import [chat:${SHOWN[1]}]`;
    const run = (previous: string, n: number) => {
      const verdicts = judgeChatTags(previous, handlerLookup(client));
      const kept = bulletsFromElsewhere(
        previous,
        (tag) => verdicts.get(tag) === "own",
      );
      const saved = withBullets(
        memory(
          Array.from({ length: n }, (_, i) => `- line ${i} [chat:${short}]`),
        ),
        kept,
      );
      return { saved, verdicts };
    };
    const first = run(memory([elsewhere, `- mine [chat:${short}]`]), 5);
    assertEquals(
      first.saved.split(elsewhere).length - 1,
      1,
      "the imported line is carried once",
    );
    const second = run(first.saved, 6);
    assertEquals(second.saved.split(elsewhere).length - 1, 1);
    assertEquals(bulletLines(second.saved).length, 7);
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("backups: one per run, the newest ten kept, the latest-copy file untouched", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "memory-baks-" });
  try {
    const latest = `daily-${DAY}.md.bak`;
    await Deno.writeTextFile(`${dir}/${latest}`, "latest");
    for (let i = 0; i < 12; i++) {
      const stamp = `2026-12-${String(16).padStart(2, "0")}T10-${
        String(i).padStart(2, "0")
      }-00-000Z`;
      await Deno.writeTextFile(
        `${dir}/${stampedBackupName("daily", DAY, stamp)}`,
        `run ${i}`,
      );
    }
    // Another day's copies are not this memory's.
    await Deno.writeTextFile(
      `${dir}/${
        stampedBackupName("daily", "2026-12-12", "2026-12-16T10-00-00-000Z")
      }`,
      "other day",
    );
    await pruneBackups(dir, "daily", DAY, 10);
    const names = [...Deno.readDirSync(dir)].map((e) => e.name);
    const stamped = names.filter((n) => n.startsWith(`daily-${DAY}.`));
    assertEquals(stamped.length, 10);
    assert(!stamped.some((n) => n.includes("T10-00-")), "the oldest went");
    assert(stamped.some((n) => n.includes("T10-11-")), "the newest stayed");
    assertEquals(await Deno.readTextFile(`${dir}/${latest}`), "latest");
    assertEquals(
      names.filter((n) => n.startsWith("daily-2026-12-12.")).length,
      1,
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("the daily writer saves the model's shortened tags in full", async () => {
  const { client, dir } = makeDb();
  Deno.mkdirSync(`${dir}/.psycheros`);
  try {
    rawConversation(client, SHOWN[0]);
    client.getRawDb().exec(
      `INSERT INTO messages (id, conversation_id, role, content, created_at)
       VALUES ('m1', ?, 'user', 'we planned the greenhouse', '${DAY}T01:00:00.000Z'),
              ('m2', ?, 'assistant', 'the seedlings come inside', '${DAY}T01:00:05.000Z')`,
      [SHOWN[0], SHOWN[0]],
    );
    const capture: { content: string | null; chatIds: string[] } = {
      content: null,
      chatIds: [],
    };
    const mcp = {
      async createMemory(
        _g: string,
        _d: string,
        content: string,
        chatIds: string[],
      ) {
        capture.content = content;
        capture.chatIds = chatIds;
        return true;
      },
    } as unknown as MCPClient;
    const short = SHOWN[0].slice(0, 8);
    const llm = {
      async *chatStream() {
        yield {
          type: "content",
          content:
            `- the greenhouse, as the model writes it [chat:${short}] [via:psycheros]\n{start}[chat:${short}]{end}`,
        };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const memoryFile = await summarizeDay(
      new Date(`${DAY}T00:00:00Z`),
      client,
      mcp,
      dir,
      undefined,
      { llm: llm as never, mainLlm: llm as never },
    );
    assert(memoryFile !== null, "a memory was written");
    assert(capture.content !== null, "the memory reached entity-core");
    const saved: string = capture.content ?? "";
    assert(
      saved.includes(`[chat:${SHOWN[0]}]`),
      "the tag is saved with the full conversation id",
    );
    assertEquals(!saved.includes(`[chat:${short}]`), true);
    assertEquals(memoryFile.chatIds, [SHOWN[0]]);
    assertEquals(capture.chatIds, [SHOWN[0]]);
    assertEquals(client.isChatSummarized(SHOWN[0], DAY), true);
  } finally {
    client.close();
    Deno.removeSync(dir, { recursive: true });
  }
});
