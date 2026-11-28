/**
 * Reading a zip from a file, one entry at a time.
 *
 * The central directory at the end of an archive names every entry and where
 * its data starts. Entries are listed from there and read or extracted one at
 * a time, so a multi-gigabyte archive is never held in memory. Entries may be
 * stored or deflated, as every common tool writes them; anything else is
 * refused by name. Every entry is checked against its recorded size and
 * checksum before it counts as read.
 */

import { join, normalize } from "@std/path";
import { crc32 } from "./zip-store.ts";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END_ZIP64 = 0x06064b50;
const LOCATOR_ZIP64 = 0x07064b50;
const ENCRYPTED = 0x0001;
const STORED = 0;
const DEFLATE = 8;
const CHUNK_BYTES = 1 << 20;
const MAX_COMMENT = 0xffff;

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipFormatError";
  }
}

export interface ZipEntry {
  /** Path inside the archive, "/"-separated; directories are not listed. */
  name: string;
  /** Size once decompressed. */
  size: number;
  compressedSize: number;
  /** 0 stored, 8 deflated. */
  method: number;
  crc: number;
}

export interface ZipFile {
  readonly entries: ZipEntry[];
  /** One entry's whole content — for the small ones. */
  read(entry: ZipEntry): Promise<Uint8Array>;
  /** One entry written to `destination` in chunks — for the big ones. */
  extract(entry: ZipEntry, destination: string): Promise<void>;
  close(): void;
}

/** An entry as the directory describes it, with where its data lives. */
interface Located extends ZipEntry {
  localOffset: number;
  dataOffset: number;
}

async function readAt(
  file: Deno.FsFile,
  offset: number,
  length: number,
): Promise<Uint8Array> {
  await file.seek(offset, Deno.SeekMode.Start);
  const buffer = new Uint8Array(length);
  let filled = 0;
  while (filled < length) {
    const read = await file.read(buffer.subarray(filled));
    if (read === null) break;
    filled += read;
  }
  return buffer.subarray(0, filled);
}

function u16(view: DataView, at: number): number {
  return view.getUint16(at, true);
}
function u32(view: DataView, at: number): number {
  return view.getUint32(at, true);
}
function u64(view: DataView, at: number): number {
  return view.getUint32(at, true) + view.getUint32(at + 4, true) * 0x100000000;
}

/** Where the central directory is: the end record, through ZIP64 if used. */
async function locateDirectory(
  file: Deno.FsFile,
  fileSize: number,
): Promise<{ offset: number; size: number; count: number }> {
  const tailLength = Math.min(fileSize, 22 + MAX_COMMENT + 20 + 56);
  const tail = await readAt(file, fileSize - tailLength, tailLength);
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let at = tail.length - 22; at >= 0; at--) {
    if (u32(view, at) === END) {
      end = at;
      break;
    }
  }
  if (end < 0) {
    throw new ZipFormatError("not a zip: no end-of-central-directory record");
  }
  const count = u16(view, end + 10);
  const size = u32(view, end + 12);
  const offset = u32(view, end + 16);
  if (u16(view, end + 4) !== 0 || u16(view, end + 6) !== 0) {
    throw new ZipFormatError("multi-disk archives are not supported");
  }
  if (count !== 0xffff && size !== 0xffffffff && offset !== 0xffffffff) {
    return { offset, size, count };
  }
  // The 32-bit fields are at their limit: the ZIP64 end record holds the
  // real numbers, and the locator just before this record says where it is.
  const locator = end - 20;
  if (locator < 0 || u32(view, locator) !== LOCATOR_ZIP64) {
    throw new ZipFormatError("zip64 end record is missing");
  }
  if (u32(view, locator + 16) !== 0) {
    throw new ZipFormatError("multi-disk archives are not supported");
  }
  const record = await readAt(file, u64(view, locator + 8), 56);
  const recordView = new DataView(
    record.buffer,
    record.byteOffset,
    record.byteLength,
  );
  if (record.length < 56 || u32(recordView, 0) !== END_ZIP64) {
    throw new ZipFormatError("zip64 end record is unreadable");
  }
  return {
    count: u64(recordView, 24),
    size: u64(recordView, 40),
    offset: u64(recordView, 48),
  };
}

/** Every entry the directory names, in archive order. */
function parseDirectory(directory: Uint8Array): ZipEntry[] {
  const bytes = new Uint8Array(directory);
  const view = new DataView(bytes.buffer);
  const entries: ZipEntry[] = [];
  let at = 0;
  while (at + 46 <= bytes.length) {
    if (u32(view, at) !== CENTRAL) {
      throw new ZipFormatError("central directory is unreadable");
    }
    const flags = u16(view, at + 8);
    const method = u16(view, at + 10);
    const crc = u32(view, at + 16);
    let compressedSize = u32(view, at + 20);
    let size = u32(view, at + 24);
    const nameLength = u16(view, at + 28);
    const extraLength = u16(view, at + 30);
    const commentLength = u16(view, at + 32);
    let localOffset = u32(view, at + 42);
    // Tools have written UTF-8 names for years, flag or no flag.
    const name = new TextDecoder().decode(
      bytes.subarray(at + 46, at + 46 + nameLength),
    );
    // The zip64 extra field carries, in this order and only where the fixed
    // field sits at its limit: size, compressed size, offset, disk number.
    let field = at + 46 + nameLength;
    const extraEnd = field + extraLength;
    while (field + 4 <= extraEnd) {
      const id = u16(view, field);
      const length = u16(view, field + 2);
      if (id === 0x0001) {
        let used = field + 4;
        if (size === 0xffffffff) {
          size = u64(view, used);
          used += 8;
        }
        if (compressedSize === 0xffffffff) {
          compressedSize = u64(view, used);
          used += 8;
        }
        if (localOffset === 0xffffffff) {
          localOffset = u64(view, used);
          used += 8;
        }
      }
      field += 4 + length;
    }
    if (flags & ENCRYPTED) {
      throw new ZipFormatError(`"${name}" is encrypted`);
    }
    if (!name.endsWith("/")) {
      entries.push({
        name,
        size,
        compressedSize,
        method,
        crc,
        localOffset,
        dataOffset: -1,
      } as Located);
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function* dataChunks(
  file: Deno.FsFile,
  entry: Located,
): AsyncGenerator<Uint8Array> {
  if (entry.dataOffset < 0) {
    // The local header repeats the name and carries its own extra field;
    // the data starts after both.
    const header = await readAt(file, entry.localOffset, 30);
    const view = new DataView(header.buffer, header.byteOffset);
    if (header.length < 30 || u32(view, 0) !== LOCAL) {
      throw new ZipFormatError(`"${entry.name}" has no local header`);
    }
    entry.dataOffset = entry.localOffset + 30 + u16(view, 26) + u16(view, 28);
  }
  await file.seek(entry.dataOffset, Deno.SeekMode.Start);
  const buffer = new Uint8Array(Math.min(CHUNK_BYTES, entry.compressedSize));
  let remaining = entry.compressedSize;
  while (remaining > 0) {
    const read = await file.read(buffer.subarray(0, remaining));
    if (read === null) break;
    remaining -= read;
    yield buffer.subarray(0, read);
  }
}

/** The entry's content as written, checked against size and checksum. */
async function through(
  file: Deno.FsFile,
  entry: Located,
  sink: (chunk: Uint8Array) => Promise<void>,
): Promise<void> {
  const checksum = crc32();
  let written = 0;
  const consume = async (chunk: Uint8Array) => {
    checksum(chunk);
    written += chunk.length;
    await sink(chunk);
  };
  const chunks = dataChunks(file, entry);
  if (entry.method === STORED) {
    for await (const chunk of chunks) await consume(chunk);
  } else if (entry.method === DEFLATE) {
    const iterator = chunks[Symbol.asyncIterator]();
    const compressed = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await iterator.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value.slice());
      },
      async cancel() {
        await iterator.return?.(undefined);
      },
    });
    // Deno's lib types the stream's chunks more narrowly than the stream
    // it pipes from; at runtime both are bytes.
    const inflate = new DecompressionStream(
      "deflate-raw",
    ) as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
    const inflated = compressed.pipeThrough(inflate);
    for await (const chunk of inflated) await consume(chunk as Uint8Array);
  } else {
    throw new ZipFormatError(
      `"${entry.name}" uses compression method ${entry.method}, which cannot be read here`,
    );
  }
  if (written !== entry.size) {
    throw new ZipFormatError(
      `"${entry.name}" came out as ${written} bytes; the archive says ${entry.size}`,
    );
  }
  if (checksum(new Uint8Array(0)) !== entry.crc) {
    throw new ZipFormatError(`"${entry.name}" failed its checksum`);
  }
}

/**
 * Where an entry lands under `root`. A name that is absolute or climbs out
 * of the root is refused: an archive must not write outside its destination.
 */
export function zipDestination(root: string, name: string): string {
  const clean = name.replace(/\\/g, "/");
  if (
    clean.startsWith("/") || /^[a-zA-Z]:/.test(clean) || clean.includes("\0")
  ) {
    throw new ZipFormatError(`"${name}" is not a path inside the archive`);
  }
  const base = normalize(root);
  const target = normalize(join(base, clean));
  if (target !== base && !target.startsWith(base + "/")) {
    throw new ZipFormatError(`"${name}" would be written outside its folder`);
  }
  return target;
}

export async function openZipFile(path: string): Promise<ZipFile> {
  const file = await Deno.open(path, { read: true });
  let entries: ZipEntry[];
  try {
    const stat = await file.stat();
    const location = await locateDirectory(file, stat.size);
    entries = parseDirectory(
      await readAt(file, location.offset, location.size),
    );
  } catch (error) {
    file.close();
    throw error;
  }
  return {
    entries,
    async read(entry) {
      const out = new Uint8Array(entry.size);
      let at = 0;
      await through(file, entry as Located, (chunk) => {
        out.set(chunk, at);
        at += chunk.length;
        return Promise.resolve();
      });
      return out;
    },
    async extract(entry, destination) {
      await Deno.mkdir(join(destination, ".."), { recursive: true });
      const target = await Deno.open(destination, {
        write: true,
        create: true,
        truncate: true,
      });
      try {
        await through(file, entry as Located, async (chunk) => {
          let written = 0;
          while (written < chunk.length) {
            written += await target.write(chunk.subarray(written));
          }
        });
      } catch (error) {
        try {
          target.close();
        } catch { /* already closed */ }
        await Deno.remove(destination).catch(() => {});
        throw error;
      }
      target.close();
    },
    close() {
      file.close();
    },
  };
}
