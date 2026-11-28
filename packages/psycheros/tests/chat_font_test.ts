/**
 * The conversation font (Settings > General > Theme): the table of fonts, the
 * uploaded font and how it is served, the first-load style, and what the
 * settings endpoints do with a font id.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  CHAT_FONTS,
  chatFontFirstPaintCss,
  cleanFontDisplayName,
  deleteUploadedFont,
  readUploadedFont,
  resolveChatFont,
  saveUploadedFont,
  sniffFontFormat,
  UPLOADED_FONT_FAMILY,
  uploadedFontPath,
} from "../src/server/chat-font.ts";
import {
  handleDeleteChatFont,
  handleGetGeneralSettings,
  handleSaveGeneralSettings,
  handleServeChatFont,
  handleUploadChatFont,
  type RouteContext,
} from "../src/server/routes.ts";
import { renderGeneralSettings } from "../src/server/templates.ts";

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const WOFF2 = new Uint8Array([...ascii("wOF2"), 0, 1, 2, 3, 4, 5, 6, 7]);
// A real .ttf opens with 00 01 00 00 (sfnt version 1): checked against an
// actual font file, after a first version read the signature's bytes in the
// wrong order and this constant repeated the mistake.
const TTF = new Uint8Array([0, 1, 0, 0, 0, 16, 0, 128, 0, 3, 0, 32]);

async function withDataRoot(fn: (dataRoot: string) => Promise<void>) {
  const dataRoot = await Deno.makeTempDir();
  try {
    await fn(dataRoot);
  } finally {
    await Deno.remove(dataRoot, { recursive: true });
  }
}

const context = (dataRoot: string) => ({ dataRoot }) as unknown as RouteContext;

const saveSettings = (dataRoot: string, body: unknown) =>
  handleSaveGeneralSettings(
    context(dataRoot),
    new Request("https://psycheros.test/api/general-settings", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

const savedSettings = async (dataRoot: string) =>
  await (await handleGetGeneralSettings(context(dataRoot))).json() as {
    chatFont?: string;
  };

const upload = (dataRoot: string, file: File | null) =>
  handleUploadChatFont(
    context(dataRoot),
    new Request("https://psycheros.test/api/general-settings/font", {
      method: "POST",
      body: (() => {
        const form = new FormData();
        if (file) form.append("font", file);
        return form;
      })(),
    }),
  );

const fontFile = (name: string, type: string, bytes = WOFF2) =>
  new File([bytes as BlobPart], name, { type });

Deno.test("conversation font table: every id once, Garamond and Comic Sans included", () => {
  const ids = CHAT_FONTS.map((font) => font.id);
  assertEquals(new Set(ids).size, ids.length);
  for (
    const id of [
      "garamond",
      "comic",
      "georgia",
      "palatino",
      "verdana",
    ] as const
  ) {
    assert(ids.includes(id), id);
  }
  assertEquals(CHAT_FONTS[0].id, "default");
  for (const font of CHAT_FONTS.slice(1)) {
    assert(font.stack.length > 0, font.id);
    assertEquals(/[;{}<>]/.test(font.stack), false, font.stack);
  }
  assertStringIncludes(resolveChatFont("garamond", false).stack, "EB Garamond");
  assertStringIncludes(resolveChatFont("comic", false).stack, "Comic Sans MS");
});

Deno.test("conversation font: an unknown id reads as the default, and the uploaded font needs its file", () => {
  assertEquals(resolveChatFont("nope", true).id, "default");
  assertEquals(resolveChatFont(undefined, true).id, "default");
  assertEquals(resolveChatFont("custom", false).id, "default");
  assertEquals(resolveChatFont("custom", true).id, "custom");
  assertEquals(resolveChatFont("georgia", false).id, "georgia");
});

Deno.test("uploaded font: known by its first bytes, anything else refused", () => {
  assertEquals(sniffFontFormat(WOFF2), "woff2");
  assertEquals(
    sniffFontFormat(new Uint8Array([...ascii("wOFF"), 0, 0, 0, 0])),
    "woff",
  );
  assertEquals(
    sniffFontFormat(new Uint8Array([...ascii("OTTO"), 0, 0, 0, 0])),
    "opentype",
  );
  assertEquals(sniffFontFormat(TTF), "truetype");
  assertEquals(
    sniffFontFormat(new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0])),
    null,
  );
  assertEquals(
    sniffFontFormat(new Uint8Array([...ascii("true"), 0, 0, 0, 0])),
    "truetype",
  );
  assertEquals(
    sniffFontFormat(new Uint8Array([...ascii("ttcf"), 0, 0, 0, 0])),
    null,
  );
  assertEquals(
    sniffFontFormat(new TextEncoder().encode("<html>not a font</html>")),
    null,
  );
  assertEquals(sniffFontFormat(new Uint8Array([0x77])), null);
});

Deno.test("uploaded font: the shown name loses its path and control characters", () => {
  assertEquals(cleanFontDisplayName("C:\\fonts\\Mine.ttf"), "C:fontsMine.ttf");
  assertEquals(
    cleanFontDisplayName("  a\u0000b\u001fc\u007f.ttf  "),
    "abc.ttf",
  );
  assertEquals(cleanFontDisplayName("   "), "font");
  assertEquals(cleanFontDisplayName("x".repeat(200)).length, 80);
});

Deno.test("uploaded font: saved, read back, replaced, and gone once its file is", async () => {
  await withDataRoot(async (dataRoot) => {
    assertEquals(await readUploadedFont(dataRoot), null);

    const first = await saveUploadedFont(
      dataRoot,
      WOFF2,
      "woff2",
      "Mine.woff2",
    );
    assertEquals(first.name, "Mine.woff2");
    assertEquals(first.bytes, WOFF2.length);
    assertEquals(first.format, "woff2");
    const read = await readUploadedFont(dataRoot);
    assertEquals(read, first);

    // Another format replaces it: one font, never two.
    const second = await saveUploadedFont(
      dataRoot,
      TTF,
      "truetype",
      "Next.ttf",
    );
    assertEquals(second.format, "truetype");
    assertEquals(await readUploadedFont(dataRoot), second);
    let oldFileGone = false;
    try {
      await Deno.stat(uploadedFontPath(dataRoot, "woff2"));
    } catch (error) {
      oldFileGone = error instanceof Deno.errors.NotFound;
    }
    assert(oldFileGone, "the replaced font's file should be removed");

    await Deno.remove(uploadedFontPath(dataRoot, "truetype"));
    assertEquals(await readUploadedFont(dataRoot), null, "no file, no font");

    await saveUploadedFont(dataRoot, WOFF2, "woff2", "Again.woff2");
    await deleteUploadedFont(dataRoot);
    assertEquals(await readUploadedFont(dataRoot), null);
    await deleteUploadedFont(dataRoot); // nothing there: not an error
  });
});

Deno.test("first-load style: nothing for the default, the stack otherwise, a font-face for an upload", async () => {
  await withDataRoot(async (dataRoot) => {
    const uploaded = await saveUploadedFont(
      dataRoot,
      WOFF2,
      "woff2",
      "Mine.woff2",
    );
    assertEquals(
      chatFontFirstPaintCss(resolveChatFont("default", true), uploaded),
      "",
    );
    assertEquals(
      chatFontFirstPaintCss(resolveChatFont("comic", false), null),
      `<style>:root{--chat-font-family:${
        resolveChatFont("comic", false).stack
      }}</style>`,
    );
    const custom = chatFontFirstPaintCss(
      resolveChatFont("custom", true),
      uploaded,
    );
    assertStringIncludes(
      custom,
      `@font-face{font-family:"${UPLOADED_FONT_FAMILY}";src:url(/api/general-settings/font/file?v=${uploaded.version}) format("woff2");font-display:swap;}`,
    );
    assertStringIncludes(
      custom,
      `--chat-font-family:"${UPLOADED_FONT_FAMILY}", var(--font-sans)`,
    );
  });
});

Deno.test("settings: a font id is kept, an unknown one is not, the uploaded one needs its file", async () => {
  await withDataRoot(async (dataRoot) => {
    assertEquals(
      (await saveSettings(dataRoot, { chatFont: "georgia" })).status,
      200,
    );
    assertEquals((await savedSettings(dataRoot)).chatFont, "georgia");

    // The Save button posts without a font: the choice stands.
    assertEquals(
      (await saveSettings(dataRoot, {
        entityName: "Assistant",
        userName: "You",
      })).status,
      200,
    );
    assertEquals((await savedSettings(dataRoot)).chatFont, "georgia");

    await saveSettings(dataRoot, { chatFont: `<style>x` });
    assertEquals((await savedSettings(dataRoot)).chatFont, "georgia");

    await saveSettings(dataRoot, { chatFont: "custom" });
    assertEquals((await savedSettings(dataRoot)).chatFont, "georgia");

    await saveUploadedFont(dataRoot, WOFF2, "woff2", "Mine.woff2");
    await saveSettings(dataRoot, { chatFont: "custom" });
    assertEquals((await savedSettings(dataRoot)).chatFont, "custom");
  });
});

Deno.test("upload endpoint: a font becomes the conversation font; anything else is refused", async () => {
  await withDataRoot(async (dataRoot) => {
    const notFont = await upload(
      dataRoot,
      fontFile("fake.ttf", "font/ttf", new TextEncoder().encode("hello")),
    );
    assertEquals(notFont.status, 400);
    assertStringIncludes(
      (await notFont.json() as { error: string }).error,
      "Not a font file",
    );
    assertEquals((await upload(dataRoot, null)).status, 400);
    assertEquals(
      await readUploadedFont(dataRoot),
      null,
      "a refused upload stores nothing",
    );

    const ok = await upload(dataRoot, fontFile("Mine.woff2", "font/woff2"));
    assertEquals(ok.status, 201);
    const html = await ok.text();
    assertStringIncludes(
      html,
      `value="custom" data-font="&quot;${UPLOADED_FONT_FAMILY}&quot;, var(--font-sans)" selected`,
    );
    assertStringIncludes(html, "Your font — Mine.woff2");
    assertEquals((await savedSettings(dataRoot)).chatFont, "custom");
  });
});

Deno.test("the uploaded font is served only ever as a font, and as nothing once removed", async () => {
  await withDataRoot(async (dataRoot) => {
    const missing = await handleServeChatFont(
      context(dataRoot),
      new URL("https://psycheros.test/api/general-settings/font/file"),
    );
    assertEquals(missing.status, 404);

    const uploaded = await saveUploadedFont(
      dataRoot,
      WOFF2,
      "woff2",
      "Mine.woff2",
    );
    const url = (version: string) =>
      new URL(
        `https://psycheros.test/api/general-settings/font/file?v=${version}`,
      );
    const current = await handleServeChatFont(
      context(dataRoot),
      url(String(uploaded.version)),
    );
    assertEquals(current.status, 200);
    assertEquals(current.headers.get("Content-Type"), "font/woff2");
    assertEquals(current.headers.get("X-Content-Type-Options"), "nosniff");
    assertEquals(
      current.headers.get("Cache-Control"),
      "public, max-age=31536000, immutable",
    );
    assertEquals(new Uint8Array(await current.arrayBuffer()), WOFF2);

    const stale = await handleServeChatFont(context(dataRoot), url("1"));
    assertEquals(stale.headers.get("Cache-Control"), "no-cache");

    const removed = await handleDeleteChatFont(context(dataRoot));
    assertEquals(removed.status, 200);
    assertEquals(
      (await handleServeChatFont(
        context(dataRoot),
        url(String(uploaded.version)),
      )).status,
      404,
    );
  });
});

Deno.test("removal: the conversation goes back to the default font", async () => {
  await withDataRoot(async (dataRoot) => {
    await upload(dataRoot, fontFile("Mine.woff2", "font/woff2"));
    assertEquals((await savedSettings(dataRoot)).chatFont, "custom");

    const html = await (await handleDeleteChatFont(context(dataRoot))).text();
    assertEquals(html.includes('value="custom"'), false);
    assertStringIncludes(html, 'value="default" data-font="" selected');
    assertEquals((await savedSettings(dataRoot)).chatFont, "default");

    // Removing was never the font in use: the choice stands.
    await upload(dataRoot, fontFile("Mine.woff2", "font/woff2"));
    await saveSettings(dataRoot, { chatFont: "palatino" });
    await handleDeleteChatFont(context(dataRoot));
    assertEquals((await savedSettings(dataRoot)).chatFont, "palatino");
  });
});

Deno.test("Theme tab: every font is listed, the uploaded one only once there is one", async () => {
  await withDataRoot(async (dataRoot) => {
    const plain = renderGeneralSettings({
      entityName: "Assistant",
      userName: "You",
      timezone: "",
      chatFont: "georgia",
    });
    const order = [...plain.matchAll(/<option value="([a-z]+)"/g)].map((m) =>
      m[1]
    );
    assertEquals(order, [
      "default",
      "verdana",
      "trebuchet",
      "arial",
      "georgia",
      "palatino",
      "garamond",
      "comic",
      "mono",
    ]);
    assertStringIncludes(plain, ">Comic Sans</option>");
    assertStringIncludes(plain, ">Garamond</option>");
    assertStringIncludes(
      plain,
      'value="georgia" data-font="Georgia, &quot;Times New Roman&quot;, &quot;Noto Serif&quot;, serif" selected',
    );
    assertStringIncludes(
      plain,
      'style="font-family:Georgia, &quot;Times New Roman&quot;, &quot;Noto Serif&quot;, serif"',
    );
    assertStringIncludes(plain, "Upload your own font");
    assertEquals(plain.includes(">Remove</button>"), false);
    assertEquals(plain.includes(">Replace</button>"), false);

    await saveUploadedFont(
      dataRoot,
      WOFF2,
      "woff2",
      "Evil <script>x</script>.woff2",
    );
    const withUpload = renderGeneralSettings(
      {
        entityName: "Assistant",
        userName: "You",
        timezone: "",
        chatFont: "custom",
      },
      await readUploadedFont(dataRoot),
    );
    // Shown escaped, and with the path separators the name loses on the way in.
    assertStringIncludes(withUpload, "Your font — Evil &lt;script&gt;");
    assertEquals(withUpload.includes("Evil <script>"), false);
    assertStringIncludes(withUpload, 'value="custom" data-font=');
    assertStringIncludes(withUpload, ">Replace</button>");
    assertStringIncludes(withUpload, ">Remove</button>");
  });
});
