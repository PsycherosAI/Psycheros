/**
 * The excerpt a search hands back is the passage that matched.
 *
 * A long memory is indexed in chunks and the search knows which chunk's
 * embedding matched. Two things used to go wrong in findBestExcerpt: chunk
 * 0 — the opening of the memory — was read as "no chunk known", so a match
 * there fell through to a window picked by counting the question's words;
 * and the excerpt was rebuilt with the built-in chunk sizes while the index
 * had been built with the configured ones, so "chunk 3" covered different
 * text on each side.
 *
 * The cache here is seeded by hand with known vectors, so the matching
 * chunk is exactly known, and the real search handler is driven with the
 * query's vector passed in — no embedding model involved.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { FileStore } from "../src/storage/file-store.ts";
import {
  computeMemoryKey,
  EmbeddingCache,
  loadEmbeddingRuntimeConfig,
} from "../src/embeddings/mod.ts";
import { chunkContent } from "../src/embeddings/chunker.ts";
import { createMemorySearchHandler } from "../src/tools/memory.ts";
import type { GraphStore } from "../src/graph/mod.ts";

Deno.env.set("ENTITY_CORE_EMBEDDING_DIMENSION", "384");
const DIM = 384;
const INSTANCE = "psycheros";
/** A vector that matches only the seeded chunk carrying the same index. */
const oneHot = (i: number) =>
  Array.from({ length: DIM }, (_, k) => k === i ? 1 : 0);
/** An empty graph: no entity labels, so no graph boost in the scoring. */
const noGraph = { searchNodes: () => [] } as unknown as GraphStore;

/** A filler bullet of roughly `chars` characters, about nothing. */
function filler(label: string, chars: number): string {
  const words =
    "quiet ordinary detail about the day with nothing distinctive in it ";
  return `- ${label}: ${
    words.repeat(Math.ceil(chars / words.length)).slice(0, chars)
  }\n`;
}

interface Seeded {
  store: FileStore;
  cache: EmbeddingCache;
  dir: string;
  chunks: ReturnType<typeof chunkContent>;
  /** The chunk holding the marker, as the index sees it. */
  matched: number;
}

/** A memory on disk and a cache seeded the way indexing seeds one: a row
 *  per chunk under the ACTIVE chunk sizes, the chunk holding `marker`
 *  carrying the vector the query will be given. */
async function seeded(opts: {
  date: string;
  content: string;
  marker: string;
  granularity?: "daily" | "significant";
  slug?: string;
}): Promise<Seeded> {
  const granularity = opts.granularity ?? "daily";
  const dir = await Deno.makeTempDir({ prefix: "memory-excerpt-" });
  const key = computeMemoryKey({
    granularity,
    date: opts.date,
    sourceInstance: INSTANCE,
    slug: opts.slug,
  });
  Deno.mkdirSync(join(dir, "memories", granularity), { recursive: true });
  Deno.writeTextFileSync(
    join(dir, "memories", granularity, `${key}.md`),
    opts.content,
  );
  const store = new FileStore(dir);
  const cache = new EmbeddingCache(dir);
  await cache.initialize();
  const chunks = chunkContent(
    opts.content,
    loadEmbeddingRuntimeConfig().chunkParams,
  );
  let matched = -1;
  for (const chunk of chunks) {
    const hit = chunk.content.includes(opts.marker);
    if (hit) matched = chunk.index;
    cache.put(
      chunks.length === 1 ? key : `${key}#${chunk.index}`,
      key,
      `${granularity}-${opts.date}`,
      granularity,
      opts.date,
      "test",
      hit ? oneHot(0) : oneHot(1),
      chunk.index,
      chunks.length,
    );
  }
  return { store, cache, dir, chunks, matched };
}

function search(s: Seeded, query: string, maxResults = 5) {
  return createMemorySearchHandler(s.store, noGraph, s.cache, { maxResults })(
    { query, instanceId: INSTANCE, queryEmbedding: oneHot(0) } as never,
  );
}

async function cleanup(s: Seeded): Promise<void> {
  s.cache.close();
  await Deno.remove(s.dir, { recursive: true });
}

/** Chunk settings for one test, restored afterwards. */
async function withChunkSettings(
  settings: Record<string, string>,
  fn: () => Promise<void>,
): Promise<void> {
  const before = new Map(
    Object.keys(settings).map((k) => [k, Deno.env.get(k)]),
  );
  for (const [k, v] of Object.entries(settings)) Deno.env.set(k, v);
  try {
    await fn();
  } finally {
    for (const [k, v] of before) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

Deno.test("a match on the first chunk of a long memory shows that chunk", async () => {
  let content = "# Daily memory — 2026-12-10\n\n";
  content +=
    "- ALPHATOPIC: the appointment was moved to Thursday and the clinic called twice to confirm it.\n";
  content += filler("morning", 420) + filler("errands", 430) +
    filler("lunch", 410) + filler("afternoon", 400);
  content +=
    "- zebra apple mango pear: the market had zebra apple mango pear and a crate of zebra apple mango pear by the door.\n";
  content += filler("evening", 430) + filler("walk", 420) +
    filler("reading", 430) + filler("call", 420);
  const s = await seeded({ date: "2026-12-10", content, marker: "ALPHATOPIC" });
  try {
    assert(
      s.chunks.length > 1 && s.matched === 0,
      "the marker opens a memory long enough to be chunked",
    );
    // Counting the question's words would pick the market bullet instead.
    const top =
      (await search(s, "alphatopic zebra apple mango pear")).results[0];
    assertEquals(top.date, "2026-12-10");
    assertStringIncludes(top.excerpt, "ALPHATOPIC");
    assertEquals(
      top.excerpt.trim(),
      s.chunks[0].content.trim(),
      "the excerpt is the chunk that matched",
    );
  } finally {
    await cleanup(s);
  }
});

Deno.test("the excerpt is rebuilt with the configured chunk sizes", async () => {
  await withChunkSettings({
    ENTITY_CORE_EMBEDDING_CHUNK_THRESHOLD: "1000",
    ENTITY_CORE_EMBEDDING_CHUNK_TARGET_CHARS: "600",
    ENTITY_CORE_EMBEDDING_CHUNK_MAX_CHARS: "800",
    ENTITY_CORE_EMBEDDING_CHUNK_MIN_CHARS: "100",
    ENTITY_CORE_EMBEDDING_OVERLAP_CHARS: "50",
  }, async () => {
    let content = "# Daily memory — 2026-12-11\n\n";
    content += filler("morning", 400) + filler("errands", 400) +
      filler("lunch", 380);
    content +=
      "- GAMMATOPIC: the greenhouse glass was replaced and the seedlings came inside.\n";
    for (let i = 0; i < 20; i++) content += filler(`hour ${i}`, 400);
    const s = await seeded({
      date: "2026-12-11",
      content,
      marker: "GAMMATOPIC",
    });
    try {
      assert(s.chunks.length > 8, "the small sizes make many chunks");
      assert(s.matched >= 2, "and the marker sits past the opening");
      // Under the built-in sizes, that chunk number covers hours later.
      const top = (await search(s, "gammatopic")).results[0];
      assertStringIncludes(top.excerpt, "GAMMATOPIC");
      assertEquals(
        top.excerpt.trim(),
        s.chunks[s.matched].content.trim(),
        "the excerpt is the chunk the index holds",
      );
    } finally {
      await cleanup(s);
    }
  });
});

Deno.test("a memory found by words, not by a chunk, keeps the word-picked window", async () => {
  const dir = await Deno.makeTempDir({ prefix: "memory-excerpt-words-" });
  Deno.mkdirSync(join(dir, "memories", "daily"), { recursive: true });
  // One indexed memory for the vector side of the search…
  Deno.writeTextFileSync(
    join(dir, "memories", "daily", "2026-12-13_psycheros.md"),
    "- a short note about nothing in particular\n",
  );
  // …one that exists only on disk, long, and is found by its words…
  let longContent = "# Daily memory — 2026-12-14\n\n";
  longContent += filler("morning", 420) + filler("errands", 430) +
    filler("lunch", 410) + filler("afternoon", 400);
  longContent +=
    "- greenhouse mooring seedlings: the greenhouse mooring seedlings were all that came up.\n";
  longContent += filler("evening", 430) + filler("walk", 420);
  Deno.writeTextFileSync(
    join(dir, "memories", "daily", "2026-12-14_psycheros.md"),
    longContent,
  );
  // …and a few plain days, so the words count as distinctive.
  for (const day of ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-12"]) {
    Deno.writeTextFileSync(
      join(dir, "memories", "daily", `${day}_psycheros.md`),
      `- an uneventful day\n`,
    );
  }
  const store = new FileStore(dir);
  const cache = new EmbeddingCache(dir);
  await cache.initialize();
  try {
    cache.put(
      "2026-12-13_psycheros",
      "2026-12-13_psycheros",
      "daily-2026-12-13",
      "daily",
      "2026-12-13",
      "test",
      oneHot(0),
      0,
      1,
    );
    const out = await createMemorySearchHandler(store, noGraph, cache, {
      maxResults: 5,
    })({
      query: "greenhouse mooring seedlings",
      instanceId: INSTANCE,
      queryEmbedding: oneHot(0),
    } as never);

    const byWords = out.results.find((r) => r.date === "2026-12-14");
    assert(byWords, "the long memory is found by its words");
    assertStringIncludes(
      byWords.excerpt,
      "greenhouse mooring seedlings",
      "and its excerpt is the window those words picked",
    );
  } finally {
    cache.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a significant memory still comes back whole", async () => {
  let content = "# A day at the harbour\n\n";
  content +=
    "- WATERTOPIC: the harbour lights came on one by one across the water.\n";
  for (let i = 0; i < 10; i++) content += filler(`hour ${i}`, 400);
  const s = await seeded({
    granularity: "significant",
    date: "2026-12-15",
    slug: "harbour",
    content,
    marker: "WATERTOPIC",
  });
  try {
    assert(s.chunks.length > 1, "long enough that a chunk would be chosen");
    const top = (await search(s, "watertopic")).results[0];
    assertEquals(top.granularity, "significant");
    assertEquals(top.excerpt, content);
  } finally {
    await cleanup(s);
  }
});
