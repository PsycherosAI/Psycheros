/**
 * Store-only ZIP written as a stream, one file at a time.
 *
 * Full-size images are already compressed, so entries are stored as they
 * are. A file's checksum and size follow its data (a data descriptor), so
 * nothing is read twice or held whole. ZIP64 records take over past
 * `zip64After`, so the archive has no 4 GB ceiling.
 */

import { basename, join } from "@std/path";

export interface ZipSource {
  /** Path inside the archive, "/"-separated. */
  name: string;
  /** A file on disk, streamed in chunks. */
  path?: string;
  /** Content held in memory, written as it is. */
  bytes?: Uint8Array;
}

export interface ZipStoreOptions {
  /** Write ZIP64 records from this many bytes (or entries, for the count).
   * The default is the 32-bit limit; tests lower it. */
  zip64After?: number;
}

interface Entry {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  time: number;
  date: number;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const DESCRIPTOR = 0x08074b50;
const END = 0x06054b50;
const END_ZIP64 = 0x06064b50;
const LOCATOR_ZIP64 = 0x07064b50;
const UTF8_NAMES = 0x0800;
const HAS_DESCRIPTOR = 0x0008;
const VERSION = 20;
const VERSION_ZIP64 = 45;
const CHUNK_BYTES = 1 << 20;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** A running CRC-32: feed chunks, read the checksum at any point. */
export function crc32(): (bytes: Uint8Array) => number {
  let c = 0xffffffff;
  return (bytes) => {
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
}

function setUint64(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value % 0x100000000, true);
  view.setUint32(offset + 4, Math.floor(value / 0x100000000), true);
}

function dosDateTime(mtime: Date | null): { time: number; date: number } {
  const d = mtime ?? new Date();
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** A ZIP of `sources` as a stream: each file is opened, streamed in chunks
 * and closed before the next begins. A file that cannot be opened is
 * skipped, so one vanishing mid-export does not cut the archive off. */
export function zipStoreStream(
  sources: Iterable<ZipSource> | AsyncIterable<ZipSource>,
  options: ZipStoreOptions = {},
): ReadableStream<Uint8Array<ArrayBuffer>> {
  const limit = options.zip64After ?? 0xffffffff;
  const encoder = new TextEncoder();

  async function* run(): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    let offset = 0;
    const entries: Entry[] = [];

    /** One entry: header, the data, its descriptor. Returns the new offset. */
    async function* entry(
      name: Uint8Array,
      chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
      mtime: Date | null,
    ): AsyncGenerator<Uint8Array<ArrayBuffer>> {
      const zip64 = offset > limit;
      const { time, date } = dosDateTime(mtime);
      const record: Entry = { name, crc: 0, size: 0, offset, time, date };

      const header = new Uint8Array(30 + name.length);
      const view = new DataView(header.buffer);
      view.setUint32(0, LOCAL, true);
      view.setUint16(4, zip64 ? VERSION_ZIP64 : VERSION, true);
      view.setUint16(6, UTF8_NAMES | HAS_DESCRIPTOR, true);
      view.setUint16(10, time, true);
      view.setUint16(12, date, true);
      view.setUint16(26, name.length, true);
      header.set(name, 30);
      yield header;
      offset += header.length;

      const checksum = crc32();
      for await (const chunk of chunks) {
        checksum(chunk);
        // The file reader reuses its buffer, so the consumer needs its own.
        yield chunk.slice();
        offset += chunk.length;
        record.size += chunk.length;
      }
      record.crc = checksum(new Uint8Array(0));

      const pastLimit = record.size > limit;
      const descriptor = new Uint8Array(pastLimit || zip64 ? 24 : 16);
      const tail = new DataView(descriptor.buffer);
      tail.setUint32(0, DESCRIPTOR, true);
      tail.setUint32(4, record.crc, true);
      if (pastLimit || zip64) {
        setUint64(tail, 8, record.size);
        setUint64(tail, 16, record.size);
      } else {
        tail.setUint32(8, record.size, true);
        tail.setUint32(12, record.size, true);
      }
      yield descriptor;
      offset += descriptor.length;
      entries.push(record);
    }

    async function* fileChunks(file: Deno.FsFile) {
      const buffer = new Uint8Array(CHUNK_BYTES);
      while (true) {
        const read = await file.read(buffer);
        if (read === null) break;
        yield buffer.subarray(0, read);
      }
    }

    for await (const source of sources) {
      const name = encoder.encode(source.name);
      if (source.bytes) {
        yield* entry(name, [source.bytes], null);
        continue;
      }
      if (!source.path) continue;
      let file: Deno.FsFile;
      try {
        file = await Deno.open(source.path, { read: true });
      } catch {
        continue;
      }
      try {
        const stat = await file.stat();
        if (!stat.isFile) continue;
        yield* entry(name, fileChunks(file), stat.mtime);
      } finally {
        file.close();
      }
    }

    const directoryOffset = offset;
    const directory: Uint8Array<ArrayBuffer>[] = [];
    let directorySize = 0;
    let anyZip64 = false;
    for (const entry of entries) {
      const sizePastLimit = entry.size > limit;
      const offsetPastLimit = entry.offset > limit;
      const zip64 = sizePastLimit || offsetPastLimit;
      const extraLength = (sizePastLimit ? 16 : 0) + (offsetPastLimit ? 8 : 0);
      anyZip64 = anyZip64 || zip64;

      const record = new Uint8Array(
        46 + entry.name.length + (extraLength ? 4 + extraLength : 0),
      );
      const view = new DataView(record.buffer);
      view.setUint32(0, CENTRAL, true);
      view.setUint16(4, (3 << 8) | (zip64 ? VERSION_ZIP64 : VERSION), true);
      view.setUint16(6, zip64 ? VERSION_ZIP64 : VERSION, true);
      view.setUint16(8, UTF8_NAMES | HAS_DESCRIPTOR, true);
      view.setUint16(12, entry.time, true);
      view.setUint16(14, entry.date, true);
      view.setUint32(16, entry.crc, true);
      view.setUint32(20, sizePastLimit ? 0xffffffff : entry.size, true);
      view.setUint32(24, sizePastLimit ? 0xffffffff : entry.size, true);
      view.setUint16(28, entry.name.length, true);
      view.setUint16(30, extraLength ? 4 + extraLength : 0, true);
      view.setUint32(38, 0o100644 << 16, true);
      view.setUint32(42, offsetPastLimit ? 0xffffffff : entry.offset, true);
      record.set(entry.name, 46);
      let at = 46 + entry.name.length;
      if (extraLength) {
        view.setUint16(at, 0x0001, true);
        view.setUint16(at + 2, extraLength, true);
        at += 4;
        if (sizePastLimit) {
          setUint64(view, at, entry.size);
          setUint64(view, at + 8, entry.size);
          at += 16;
        }
        if (offsetPastLimit) setUint64(view, at, entry.offset);
      }
      directory.push(record);
      directorySize += record.length;
    }
    for (const record of directory) {
      yield record;
      offset += record.length;
    }

    const count = entries.length;
    if (
      anyZip64 || count > 0xffff || directorySize > limit ||
      directoryOffset > limit
    ) {
      const end = new Uint8Array(56);
      const view = new DataView(end.buffer);
      view.setUint32(0, END_ZIP64, true);
      setUint64(view, 4, 44);
      view.setUint16(12, (3 << 8) | VERSION_ZIP64, true);
      view.setUint16(14, VERSION_ZIP64, true);
      setUint64(view, 24, count);
      setUint64(view, 32, count);
      setUint64(view, 40, directorySize);
      setUint64(view, 48, directoryOffset);
      yield end;

      const locator = new Uint8Array(20);
      const locatorView = new DataView(locator.buffer);
      locatorView.setUint32(0, LOCATOR_ZIP64, true);
      setUint64(locatorView, 8, offset);
      locatorView.setUint32(16, 1, true);
      yield locator;
      offset += locator.length;
    }

    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, END, true);
    view.setUint16(8, Math.min(count, 0xffff), true);
    view.setUint16(10, Math.min(count, 0xffff), true);
    view.setUint32(12, Math.min(directorySize, 0xffffffff), true);
    view.setUint32(16, Math.min(directoryOffset, 0xffffffff), true);
    yield end;
  }

  return ReadableStream.from(run());
}

/**
 * Every regular file under each directory, archived under the directory's
 * own name (`generated/<file>`), nested folders keeping their relative path.
 * Names are sorted per folder so the archive is reproducible. A directory
 * that does not exist contributes nothing.
 */
export async function* filesUnder(
  dirs: Iterable<string>,
): AsyncGenerator<ZipSource> {
  const walk = async function* (
    dir: string,
    prefix: string,
  ): AsyncGenerator<ZipSource> {
    const entries: Deno.DirEntry[] = [];
    try {
      for await (const entry of Deno.readDir(dir)) entries.push(entry);
    } catch {
      return;
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const name = `${prefix}/${entry.name}`;
      if (entry.isFile) yield { name, path: join(dir, entry.name) };
      else if (entry.isDirectory) yield* walk(join(dir, entry.name), name);
    }
  };
  for (const dir of dirs) yield* walk(dir, basename(dir));
}
