/**
 * Reading a zip one entry at a time (`src/utils/zip-read.ts`). Archives are
 * read back from three writers — our own streaming writer (store method,
 * ZIP64 included), Python's zipfile (deflate) and Info-ZIP's `zip` — the way
 * `tests/zip_store_test.ts` checks the writer with foreign readers.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import {
  openZipFile,
  zipDestination,
  ZipFormatError,
} from "../src/utils/zip-read.ts";
import { type ZipSource, zipStoreStream } from "../src/utils/zip-store.ts";

async function scratch(prefix: string) {
  return await Deno.makeTempDir({ prefix });
}

async function writeArchive(
  path: string,
  sources: ZipSource[],
  options?: { zip64After?: number },
) {
  const sink = await Deno.open(path, { write: true, create: true });
  // Piping to a file closes it when the stream ends.
  await zipStoreStream(sources, options).pipeTo(sink.writable);
}

/** Runs something that must fail, and returns the message it failed with. */
async function refusal(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected a refusal, got none");
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function ourArchive(dir: string, zip64After?: number) {
  // The entropy API caps a call at 64 KB; a picture is bigger than that.
  const big = new Uint8Array(2_500_000);
  for (let at = 0; at < big.length; at += 65_536) {
    crypto.getRandomValues(big.subarray(at, Math.min(at + 65_536, big.length)));
  }
  const source = join(dir, "a.png");
  await Deno.writeFile(source, big);
  await Deno.writeFile(join(dir, "empty.txt"), new Uint8Array(0));
  const path = join(dir, "ours.zip");
  await writeArchive(
    path,
    [
      { name: "manifest.json", bytes: new TextEncoder().encode('{"a":1}') },
      { name: "media/image-library/generated/a.png", path: source },
      { name: "psycheros/empty.txt", path: join(dir, "empty.txt") },
    ],
    { zip64After },
  );
  return { path, big };
}

Deno.test("an archive from our own writer reads back entry by entry", async () => {
  const dir = await scratch("psycheros-zipread-");
  try {
    for (const zip64After of [undefined, 0]) {
      const { path, big } = await ourArchive(dir, zip64After);
      const zip = await openZipFile(path);
      try {
        assertEquals(
          zip.entries.map((e) => [e.name, e.size]),
          [
            ["manifest.json", 7],
            ["media/image-library/generated/a.png", big.length],
            ["psycheros/empty.txt", 0],
          ],
        );
        assertEquals(
          text(await zip.read(zip.entries[0])),
          '{"a":1}',
        );
        const out = join(dir, `out-${zip64After}.png`);
        await zip.extract(zip.entries[1], out);
        assertEquals(await Deno.readFile(out), big);
        assertEquals((await zip.read(zip.entries[2])).length, 0);
      } finally {
        zip.close();
      }
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("archives from other tools read back: Python's zipfile and Info-ZIP", async () => {
  const dir = await scratch("psycheros-zipread-foreign-");
  try {
    const payload = "une archive écrite ailleurs\n".repeat(5000);
    const py = join(dir, "py.zip");
    // Too long for a command-line argument: Python reads it from a file.
    const payloadFile = join(dir, "payload.txt");
    await Deno.writeTextFile(payloadFile, payload);
    const command = await new Deno.Command("python3", {
      args: [
        "-c",
        `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("dossier/sous/été.txt", open(sys.argv[2], encoding="utf-8").read())
    z.writestr("vide.txt", "")
`,
        py,
        payloadFile,
      ],
    }).output();
    assertEquals(command.success, true, text(command.stderr));
    const zip = await openZipFile(py);
    try {
      assertEquals(zip.entries.map((e) => e.name), [
        "dossier/sous/été.txt",
        "vide.txt",
      ]);
      assertEquals(zip.entries[0].method, 8);
      assertEquals(text(await zip.read(zip.entries[0])), payload);
      assertEquals((await zip.read(zip.entries[1])).length, 0);
    } finally {
      zip.close();
    }

    await Deno.mkdir(join(dir, "tree", "inner"), { recursive: true });
    await Deno.writeFile(
      join(dir, "tree", "inner", "b.txt"),
      new TextEncoder().encode("zipped by Info-ZIP"),
    );
    const info = join(dir, "info.zip");
    const zipped = await new Deno.Command("zip", {
      args: ["-r", "-q", info, "tree"],
      cwd: dir,
    }).output();
    assertEquals(zipped.success, true, text(zipped.stderr));
    const infoZip = await openZipFile(info);
    try {
      assertEquals(infoZip.entries.map((e) => e.name), ["tree/inner/b.txt"]);
      assertEquals(
        text(await infoZip.read(infoZip.entries[0])),
        "zipped by Info-ZIP",
      );
    } finally {
      infoZip.close();
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a damaged, exotic or non-zip file is refused by name", async () => {
  const dir = await scratch("psycheros-zipread-bad-");
  try {
    const { path } = await ourArchive(dir);
    // Flip one byte inside the picture's data, well past the headers.
    const bytes = await Deno.readFile(path);
    bytes[60_000] ^= 0xff;
    await Deno.writeFile(path, bytes);
    const zip = await openZipFile(path);
    try {
      assertStringIncludes(
        await refusal(() => zip.extract(zip.entries[1], join(dir, "out.png"))),
        "checksum",
      );
      assertEquals(
        await Deno.stat(join(dir, "out.png")).then(() => true, () => false),
        false,
        "a failed entry leaves no partial file",
      );
    } finally {
      zip.close();
    }

    const bzip = join(dir, "bzip.zip");
    const command = await new Deno.Command("python3", {
      args: [
        "-c",
        `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_BZIP2) as z:
    z.writestr("a.txt", "compressed another way")
`,
        bzip,
      ],
    }).output();
    assertEquals(command.success, true);
    const other = await openZipFile(bzip);
    try {
      assertStringIncludes(
        await refusal(() => other.read(other.entries[0])),
        "compression method 12",
      );
    } finally {
      other.close();
    }

    const notZip = join(dir, "not.zip");
    await Deno.writeFile(
      notZip,
      new TextEncoder().encode("plain text, not an archive"),
    );
    assertStringIncludes(
      await refusal(() => openZipFile(notZip)),
      "no end-of-central-directory record",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("an entry may only land inside the folder it is extracted to", () => {
  const root = join(Deno.cwd(), "out");
  assertEquals(
    zipDestination(root, "media/avatar/looks/a.png"),
    join(root, "media/avatar/looks/a.png"),
  );
  assertEquals(
    zipDestination(root, "media\\avatar\\b.png"),
    join(root, "media/avatar/b.png"),
  );
  for (
    const name of [
      "../escape.png",
      "media/../../escape.png",
      "/etc/passwd",
      "C:/x.png",
      "a\0b",
    ]
  ) {
    let refused = false;
    try {
      zipDestination(root, name);
    } catch (error) {
      refused = error instanceof ZipFormatError;
    }
    assert(refused, `"${name}" should be refused`);
  }
});
