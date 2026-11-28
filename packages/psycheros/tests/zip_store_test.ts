/**
 * Store-only ZIP stream (src/utils/zip-store.ts).
 *
 * Read back by independent readers — Python's zipfile and Info-ZIP's unzip
 * when they are installed — because the writer's own idea of a valid
 * archive proves nothing. The ZIP64 paths run with a lowered limit so the
 * big-archive records are exercised by small files.
 */

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import JSZip from "jszip";
import {
  filesUnder,
  type ZipSource,
  zipStoreStream,
} from "../src/utils/zip-store.ts";

const CHUNK_BYTES = 1 << 20;

async function makeDir(prefix: string): Promise<string> {
  return await Deno.makeTempDir({ prefix });
}

async function write(path: string, bytes: Uint8Array | string) {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeFile(
    path,
    typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes,
  );
}

function patterned(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 7 + (i >> 8)) & 0xff;
  return bytes;
}

async function describe(
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${name}\t${bytes.length}\t${hex.slice(0, 16)}`;
}

/** Collect a stream and remember how it was delivered. */
async function collect(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return { bytes: all, chunks };
}

async function has(command: string, args = ["--version"]): Promise<boolean> {
  try {
    return (await new Deno.Command(command, { args }).output()).success;
  } catch {
    return false;
  }
}

/** `name<TAB>size<TAB>sha256-prefix` per entry, as an independent reader
 * sees them — after its own integrity test of every entry. */
async function pythonListing(zipPath: string): Promise<string[] | null> {
  if (!await has("python3")) return null;
  const script = [
    "import sys, zipfile, hashlib",
    "z = zipfile.ZipFile(sys.argv[1])",
    "bad = z.testzip()",
    'assert bad is None, "corrupt entry: %s" % bad',
    "for i in z.infolist():",
    '    print("%s\\t%d\\t%s" % (i.filename, i.file_size, hashlib.sha256(z.read(i)).hexdigest()[:16]))',
  ].join("\n");
  const out = await new Deno.Command("python3", {
    args: ["-c", script, zipPath],
    stdout: "piped",
    stderr: "piped",
  }).output();
  assert(
    out.success,
    `python could not read the archive:\n${
      new TextDecoder().decode(out.stderr)
    }`,
  );
  return new TextDecoder().decode(out.stdout).trim().split("\n").filter((
    line,
  ) => line.length > 0);
}

/** Info-ZIP's verdict: its exit status (`-qq` prints nothing on success).
 * `-v` is its working version flag; an empty archive is a warning there,
 * not a defect. */
async function unzipAccepts(zipPath: string): Promise<boolean | null> {
  if (!await has("unzip", ["-v"])) return null;
  const out = await new Deno.Command("unzip", {
    args: ["-tqq", zipPath],
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decode = new TextDecoder();
  const text = decode.decode(out.stdout) + decode.decode(out.stderr);
  return out.success || text.includes("zipfile is empty");
}

/** Write the archive to disk and hand it to the independent readers. */
async function assertReadersAgree(bytes: Uint8Array, expected: string[]) {
  const file = join(await makeDir("psycheros-zip-check-"), "archive.zip");
  try {
    await Deno.writeFile(file, bytes);
    const listing = await pythonListing(file);
    if (listing) assertEquals(listing, expected);
    else console.log("(python3 not installed: reader check skipped)");
    const unzipped = await unzipAccepts(file);
    if (unzipped === false) assert(false, "unzip reported errors");
    else if (unzipped === null) {
      console.log("(unzip not installed: check skipped)");
    }
  } finally {
    await Deno.remove(join(file, ".."), { recursive: true });
  }
}

async function libraryFixture(): Promise<{ dir: string; expected: string[] }> {
  const dir = await makeDir("psycheros-zip-library-");
  const files: Array<[string, Uint8Array<ArrayBuffer>]> = [
    // Archive order: folders in turn, names sorted within each folder.
    ["generated/a Full 圖.png", new TextEncoder().encode("hello")],
    ["generated/b-second.png", new Uint8Array([2, 20, 200])],
    ["generated/sub/c-third.webp", patterned(3_500_000)],
    ["uploads/leaf.jpg", patterned(4096)],
  ];
  for (const [name, bytes] of files) await write(join(dir, name), bytes);
  const expected: string[] = [];
  for (const [name, bytes] of files) expected.push(await describe(name, bytes));
  return { dir, expected };
}

Deno.test({
  name:
    "stores files in sorted order, uncompressed, and independent readers extract them byte for byte",
  async fn() {
    const { dir, expected } = await libraryFixture();
    try {
      const { bytes, chunks } = await collect(
        zipStoreStream(
          filesUnder([join(dir, "generated"), join(dir, "uploads")]),
        ),
      );
      assert(bytes.length > 3_500_000);
      await assertReadersAgree(bytes, expected);

      // JSZip reads it too: the central directory is intact.
      const zip = await JSZip.loadAsync(bytes);
      assertEquals(
        Object.keys(zip.files).sort(),
        expected.map((line) => line.split("\t")[0]).sort(),
      );
      assertEquals(
        new TextDecoder().decode(
          await zip.file("generated/a Full 圖.png")!.async("uint8array"),
        ),
        "hello",
      );

      // Streamed, not buffered: the big file arrives in 1 MiB pieces.
      assertEquals(
        chunks.filter((c) => c.byteLength === CHUNK_BYTES).length,
        3,
      );
      assert(chunks.every((c) => c.byteLength <= CHUNK_BYTES));
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "past the limit, ZIP64 records carry sizes and offsets and readers still extract",
  async fn() {
    const dir = await makeDir("psycheros-zip64-");
    const expected: string[] = [];
    const sources: ZipSource[] = [];
    // Small files first stay within the limit; later ones pass it by offset,
    // and the big ones by size.
    for (let i = 0; i < 12; i++) {
      const bytes = patterned(20 + i);
      await write(join(dir, `small-${i}.bin`), bytes);
      sources.push({
        name: `generated/small-${i}.bin`,
        path: join(dir, `small-${i}.bin`),
      });
      expected.push(await describe(`generated/small-${i}.bin`, bytes));
    }
    for (let i = 0; i < 4; i++) {
      const bytes = patterned(5000 + i);
      await write(join(dir, `big-${i}.bin`), bytes);
      sources.push({
        name: `generated/big-${i}.bin`,
        path: join(dir, `big-${i}.bin`),
      });
      expected.push(await describe(`generated/big-${i}.bin`, bytes));
    }
    try {
      const { bytes } = await collect(
        zipStoreStream(sources, { zip64After: 1000 }),
      );
      await assertReadersAgree(bytes, expected);

      // The ZIP64 end record, its locator and the classic end record close
      // the archive, in that order.
      const view = new DataView(bytes.buffer, bytes.byteLength - 98, 98);
      assertEquals(view.getUint32(0, true), 0x06064b50);
      assertEquals(view.getUint32(56, true), 0x07064b50);
      assertEquals(view.getUint32(76, true), 0x06054b50);
      // The count still fits the classic record, so it is written in full.
      assertEquals(view.getUint16(84, true), 16);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "no files makes a valid empty archive, and a missing folder adds nothing",
  async fn() {
    const { dir } = await libraryFixture();
    try {
      const { bytes } = await collect(
        zipStoreStream(filesUnder([join(dir, "generated", "missing")]), {}),
      );
      assertEquals(bytes.length, 22);
      await assertReadersAgree(bytes, []);

      const withMissing = await collect(
        zipStoreStream(filesUnder([join(dir, "absent"), join(dir, "uploads")])),
      );
      await assertReadersAgree(withMissing.bytes, [
        await describe("uploads/leaf.jpg", patterned(4096)),
      ]);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});
