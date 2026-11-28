/**
 * The conversation font — Settings > General > Theme.
 *
 * One table names every font a person can pick and the CSS stack each one
 * resolves to. A browser only ever sends an id back, and an id that is not in
 * the table reads as the default, so nothing from a request becomes CSS. An
 * uploaded font is one file under the data root, declared under a family name
 * of our own (whatever the file calls itself). The chosen stack is painted
 * onto :root at first load (getFirstPaintChatFontCss, routes.ts), so a page
 * never shows the default font first.
 *
 * @module
 */

export type ChatFontId =
  | "default"
  | "verdana"
  | "trebuchet"
  | "arial"
  | "georgia"
  | "palatino"
  | "garamond"
  | "comic"
  | "mono"
  | "custom";

/** `stack` is a CSS font-family value; empty means the interface font. */
export interface ChatFont {
  id: ChatFontId;
  label: string;
  stack: string;
}

/** The family an uploaded font is declared under, whatever its own name. */
export const UPLOADED_FONT_FAMILY = "Psycheros Uploaded Font";

const DEFAULT_CHAT_FONT: ChatFont = {
  id: "default",
  label: "Default",
  stack: "",
};

/** System fonts only, except Garamond, which ships (web/css/fonts.css). */
export const CHAT_FONTS: readonly ChatFont[] = [
  DEFAULT_CHAT_FONT,
  {
    id: "verdana",
    label: "Verdana",
    stack: 'Verdana, "DejaVu Sans", Geneva, sans-serif',
  },
  {
    id: "trebuchet",
    label: "Trebuchet MS",
    stack: '"Trebuchet MS", "Lucida Grande", "Lucida Sans Unicode", sans-serif',
  },
  {
    id: "arial",
    label: "Arial / Helvetica",
    stack: '"Helvetica Neue", Helvetica, Arial, sans-serif',
  },
  {
    id: "georgia",
    label: "Georgia",
    stack: 'Georgia, "Times New Roman", "Noto Serif", serif',
  },
  {
    id: "palatino",
    label: "Palatino",
    stack:
      '"Palatino Linotype", Palatino, "Book Antiqua", "URW Palladio L", serif',
  },
  {
    id: "garamond",
    label: "Garamond",
    stack: '"EB Garamond", Georgia, "Times New Roman", serif',
  },
  {
    id: "comic",
    label: "Comic Sans",
    stack:
      '"Comic Sans MS", "Comic Sans", "Chalkboard SE", "Comic Neue", cursive',
  },
  { id: "mono", label: "Monospace", stack: "var(--font-mono)" },
  {
    id: "custom",
    label: "Uploaded font",
    stack: `"${UPLOADED_FONT_FAMILY}", var(--font-sans)`,
  },
];

/** The font an id stands for. Unknown ids, and the uploaded font with no file
 * behind it, read as the default. */
export function resolveChatFont(id: unknown, hasUploaded: boolean): ChatFont {
  const font = CHAT_FONTS.find((f) => f.id === id);
  if (!font || (font.id === "custom" && !hasUploaded)) return DEFAULT_CHAT_FONT;
  return font;
}

export type UploadedFontFormat = "woff2" | "woff" | "opentype" | "truetype";

export interface UploadedFont {
  /** The file's own name as shown in Settings; escaped where it renders. */
  name: string;
  bytes: number;
  format: UploadedFontFormat;
  uploadedAt: string;
  /** The file's modification time in ms — the cache-buster in its URL. */
  version: number;
}

export const MAX_UPLOADED_FONT_BYTES = 10 * 1024 * 1024;

const FORMAT_EXT: Record<UploadedFontFormat, string> = {
  woff2: "woff2",
  woff: "woff",
  opentype: "otf",
  truetype: "ttf",
};

const FORMAT_TYPE: Record<UploadedFontFormat, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  opentype: "font/otf",
  truetype: "font/ttf",
};

function fontsDir(dataRoot: string): string {
  return `${dataRoot}/.psycheros/fonts`;
}

function fontFile(
  dataRoot: string,
  format: UploadedFontFormat,
  suffix = "",
): string {
  return `${fontsDir(dataRoot)}/uploaded.${FORMAT_EXT[format]}${suffix}`;
}

/** Where the uploaded font of a format lives (routes.ts serves it). */
export function uploadedFontPath(
  dataRoot: string,
  format: UploadedFontFormat,
): string {
  return fontFile(dataRoot, format);
}

function metaFile(dataRoot: string): string {
  return `${fontsDir(dataRoot)}/uploaded.json`;
}

async function removeQuietly(path: string): Promise<void> {
  try {
    await Deno.remove(path);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
}

/** The uploaded font, or null when there is none (or its file is gone). */
export async function readUploadedFont(
  dataRoot: string,
): Promise<UploadedFont | null> {
  try {
    const meta = JSON.parse(
      await Deno.readTextFile(metaFile(dataRoot)),
    ) as Partial<UploadedFont>;
    if (
      typeof meta.name !== "string" ||
      typeof meta.format !== "string" ||
      !(meta.format in FORMAT_EXT)
    ) {
      return null;
    }
    const format = meta.format as UploadedFontFormat;
    const stat = await Deno.stat(fontFile(dataRoot, format));
    if (!stat.isFile) return null;
    return {
      name: meta.name,
      bytes: meta.bytes ?? stat.size,
      format,
      uploadedAt: meta.uploadedAt ?? "",
      version: Math.trunc(stat.mtime?.getTime() ?? Date.now()),
    };
  } catch {
    return null;
  }
}

/** The file's first bytes say what it is; its name and declared type do not. */
export function sniffFontFormat(bytes: Uint8Array): UploadedFontFormat | null {
  if (bytes.length < 4) return null;
  const is = (magic: string) =>
    [...magic].every((c, i) => bytes[i] === c.charCodeAt(0));
  if (is("wOF2")) return "woff2";
  if (is("wOFF")) return "woff";
  if (is("OTTO")) return "opentype";
  // 0x00010000: sfnt version 1, TrueType (the Mac's old "true" follows).
  if (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0) {
    return "truetype";
  }
  if (is("true")) return "truetype";
  return null;
}

/** A file name for display: no path, no control characters, bounded. */
export function cleanFontDisplayName(name: string): string {
  const cleaned = [...name]
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 32;
      return code > 31 && code !== 127 && ch !== "/" && ch !== "\\";
    })
    .join("")
    .trim()
    .slice(0, 80);
  return cleaned || "font";
}

/** Store the font as the one uploaded font, replacing any earlier one. */
export async function saveUploadedFont(
  dataRoot: string,
  bytes: Uint8Array,
  format: UploadedFontFormat,
  displayName: string,
): Promise<UploadedFont> {
  await Deno.mkdir(fontsDir(dataRoot), { recursive: true });
  // Written beside its place and renamed in, so a reader never meets half a
  // font.
  const tmp = fontFile(dataRoot, format, ".tmp");
  await Deno.writeFile(tmp, bytes);
  await Deno.rename(tmp, fontFile(dataRoot, format));
  for (const other of Object.keys(FORMAT_EXT) as UploadedFontFormat[]) {
    if (other !== format) await removeQuietly(fontFile(dataRoot, other));
  }
  const meta = {
    name: cleanFontDisplayName(displayName),
    bytes: bytes.length,
    format,
    uploadedAt: new Date().toISOString(),
  };
  await Deno.writeTextFile(
    metaFile(dataRoot),
    JSON.stringify(meta, null, 2) + "\n",
  );
  const saved = await readUploadedFont(dataRoot);
  if (!saved) throw new Error("uploaded font missing after save");
  return saved;
}

export async function deleteUploadedFont(dataRoot: string): Promise<void> {
  for (const format of Object.keys(FORMAT_EXT) as UploadedFontFormat[]) {
    await removeQuietly(fontFile(dataRoot, format));
  }
  await removeQuietly(metaFile(dataRoot));
}

/** The font's URL. `v` is the file's modification time, so a replaced font
 * is a new URL and a cached one is never served for it. */
export function uploadedFontUrl(font: UploadedFont): string {
  return `/api/general-settings/font/file?v=${font.version}`;
}

export function uploadedFontContentType(format: UploadedFontFormat): string {
  return FORMAT_TYPE[format];
}

/** The first-load <style>: the font-face for an uploaded font, then the
 * chosen stack on :root. Nothing for the default font. */
export function chatFontFirstPaintCss(
  font: ChatFont,
  uploaded: UploadedFont | null,
): string {
  if (!font.stack) return "";
  const face = font.id === "custom" && uploaded
    ? `@font-face{font-family:"${UPLOADED_FONT_FAMILY}";src:url(${
      uploadedFontUrl(uploaded)
    }) format("${uploaded.format}");font-display:swap;}`
    : "";
  return `<style>${face}:root{--chat-font-family:${font.stack}}</style>`;
}
