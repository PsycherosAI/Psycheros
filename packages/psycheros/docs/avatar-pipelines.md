# Connecting a custom avatar pipeline

A look can be a sprite set, a 3D model, or a single image — those three are
drawn by Psycheros itself. Anything else the entity can wear is a **custom
avatar pipeline**: Live2D, a PNGTuber app, another renderer, a program on the
same machine. A pipeline is a plugin. It puts one more entry in the create-look
form's Medium list, and it draws the entity whenever a look of its kind is worn.

Psycheros ships no pipeline and knows none by name. The seam is the same for
every technology: a plugin **declares** a source id, a browser script
**registers** a renderer for it, and each look of that source is drawn by that
renderer. One look, one source, one renderer.

This page is the author's guide. It carries a complete template that runs as it
is, then says what to change for a real engine.

## How it fits together

| Piece               | Where                                  | What it does                                                                                                                      |
| ------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `avatarSources`     | `plugin.json`                          | Declares the source ids the plugin owns. Each becomes an entry under **Custom pipelines (from plugins)** in the create-look form. |
| The renderer        | a browser script in `web/`             | Calls `window.PsycherosAvatar.registerSource(id, …)` with `mount`, `setState`, `unmount`. Draws the entity in the avatar area.    |
| `lookFragment`      | the daemon entrypoint                  | Renders the look's page section — where the person uploads what this look needs.                                                  |
| `services.dataRoot` | passed to `start()` and to every route | Locates the look's folder, where a look's own files live.                                                                         |

The person's side: install the plugin and restart, then Settings > Stage >
Avatar > **New look**, pick the pipeline, upload its files on the look's page,
and wear it (set it as the everyday default, or the entity changes into it with
their `avatar` tool).

## The template

A puppet with two pictures — mouth closed, mouth open — whose mouth follows the
entity's voice, plus a named action the entity can play by name. It has no
engine behind it, so it runs anywhere, and every part of the seam is in it.

```text
<dataRoot>/.psycheros/plugins/canvas-puppet/
├── plugin.json
├── main.ts          the daemon half: the look's pictures
└── web/
    └── puppet.js    the browser half: the renderer
```

The folder's name is the plugin's `id`.

```json plugin.json
{
  "id": "canvas-puppet",
  "name": "Canvas Puppet",
  "version": "0.1.0",
  "apiVersion": 2,
  "enabled": true,
  "entrypoints": { "psycheros": "./main.ts" },
  "browser": { "scripts": ["./web/puppet.js"] },
  "avatarSources": ["canvas-puppet"]
}
```

```ts main.ts
/**
 * Canvas Puppet — the avatar-pipeline template, daemon half.
 *
 * The browser half (web/puppet.js) registers the avatar source
 * "canvas-puppet"; this half keeps each look's two pictures. They live with
 * the look, so they leave with it and travel in an export's media part:
 *
 *   <dataRoot>/.psycheros/avatar/looks/<key>/pipeline/closed.<ext>
 *   <dataRoot>/.psycheros/avatar/looks/<key>/pipeline/open.<ext>
 *
 * Psycheros serves a look's built-in files itself and nothing else, so the
 * pictures are served from here. The look's NAMED ACTIONS are the exception:
 * their pictures sit beside the manifest under the name the host scans for,
 * because that is how the entity's emote action finds them.
 */

import { join } from "@std/path";

const BASE = "/api/plugins/canvas-puppet";
const SLOTS = ["closed", "open"] as const;
type Slot = (typeof SLOTS)[number];
const PICTURES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};
const LOOK_KEY = /^[a-z0-9-]+$/;
/** A named action's picture: `sprite-special-<name>.<ext>` beside the
 * manifest — the name the host scans for. Rest words are refused, as the
 * host's own upload refuses them (they are how the entity says "back to
 * rest"). */
const SPECIAL_PREFIX = "sprite-special-";
const TERM = /^[a-z0-9-]+$/;
const REST_WORDS = new Set([
  "neutral",
  "idle",
  "stop",
  "rest",
  "relax",
  "normal",
  "calm",
  "reset",
  "standing",
  "still",
]);

/** The parts of the plugin services this template uses. The host's types
 * are not importable from an installed plugin — declare what you use. */
type Services = { dataRoot: string };
type PuppetLook = { key: string; name: string };

const isSlot = (value: string): value is Slot =>
  (SLOTS as readonly string[]).includes(value);

/** The pipeline's own files: a folder of their own inside the look. */
const folder = (dataRoot: string, key: string) =>
  join(dataRoot, ".psycheros", "avatar", "looks", key, "pipeline");

/** The look's folder itself — where the host's scan looks. */
const lookFolder = (dataRoot: string, key: string) =>
  join(dataRoot, ".psycheros", "avatar", "looks", key);

/** The picture files in `dir` whose name is `<stem>.<ext>`. */
async function findPictures(dir: string, stem: string) {
  const found: { path: string; type: string; modified: number }[] = [];
  try {
    for await (const entry of Deno.readDir(dir)) {
      const dot = entry.name.lastIndexOf(".");
      const type = dot < 1
        ? undefined
        : PICTURES[entry.name.slice(dot).toLowerCase()];
      if (!entry.isFile || !type || entry.name.slice(0, dot) !== stem) continue;
      const path = join(dir, entry.name);
      const modified = (await Deno.stat(path)).mtime?.getTime() ?? 0;
      found.push({ path, type, modified });
    }
  } catch { /* no such folder yet */ }
  return found;
}

/** The picture a slot holds, or null when the look has none there. */
async function findPicture(dataRoot: string, key: string, slot: Slot) {
  return (await findPictures(folder(dataRoot, key), slot))[0] ?? null;
}

/** The look's named actions: name → the picture's address. The host scans
 * these same files; the address is the host's own route for a look's files. */
async function findSpecials(
  dataRoot: string,
  key: string,
): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const dir = lookFolder(dataRoot, key);
  try {
    for await (const entry of Deno.readDir(dir)) {
      const dot = entry.name.lastIndexOf(".");
      if (!entry.isFile || dot < 1 || !entry.name.startsWith(SPECIAL_PREFIX)) {
        continue;
      }
      // `wave-2` is a second take of `wave`.
      const term = entry.name.slice(SPECIAL_PREFIX.length, dot).replace(
        /-\d+$/,
        "",
      );
      if (!TERM.test(term)) continue;
      const modified =
        (await Deno.stat(join(dir, entry.name))).mtime?.getTime() ?? 0;
      found[term] = `/avatar-assets/looks/${key}/${entry.name}?v=${modified}`;
    }
  } catch { /* the look has no named actions yet */ }
  return found;
}

// `start()` is where the plugin is handed its services; keep them for the
// callbacks that are not given any (lookFragment).
let home: Services | null = null;

export default {
  start(services: Services) {
    home = services;
  },

  /** The look's page section — what the person uploads for this look. The
   * host places the returned HTML at the end of the look's page as it is,
   * so it is a whole section. */
  async lookFragment(look: PuppetLook) {
    // A const copy: the check has to hold inside the closure below.
    const services = home;
    if (!services) return null;
    const actions = Object.keys(
      await findSpecials(services.dataRoot, look.key),
    );
    const row = async (slot: Slot, label: string) => {
      const set = await findPicture(services.dataRoot, look.key, slot) !==
        null;
      return `
      <div class="llm-field-group">
        <label class="llm-label">${label}</label>
        <p class="theme-section-desc">${set ? "Set." : "Not uploaded yet."}</p>
        <input type="file" id="puppet-${slot}-file" class="settings-file-input" accept=".png,.jpg,.jpeg,.webp">
        <button class="btn" onclick="CanvasPuppet.upload('${slot}', '${look.key}')">Upload</button>
        <span id="puppet-${slot}-status" class="settings-status"></span>
      </div>`;
    };
    return `
    <section class="theme-section">
      <div class="theme-section-title">Puppet pictures</div>
      <p class="theme-section-desc">Two pictures of the same size: the mouth closed (at rest) and open (while the entity's voice sounds). A png, jpg, or webp each.</p>
      ${await row("closed", "Mouth closed")}
      ${await row("open", "Mouth open")}
      <div class="llm-field-group">
        <label class="llm-label">Named action</label>
        <p class="theme-section-desc">${
      actions.length ? `Set: ${actions.join(", ")}.` : "None yet."
    } The entity plays one by name with their avatar tool.</p>
        <input type="text" id="puppet-special-term" class="input-field llm-input" placeholder="A name, like wave" style="max-width:12rem;">
        <input type="file" id="puppet-special-file" class="settings-file-input" accept=".png,.jpg,.jpeg,.webp">
        <button class="btn" onclick="CanvasPuppet.upload('special', '${look.key}')">Upload</button>
        <span id="puppet-special-status" class="settings-status"></span>
      </div>
    </section>`;
  },

  // Plugin routes are mounted at /api/plugins/<id><path> and matched on the
  // path alone — anything that varies goes in the query string.
  routes: [
    {
      path: "/look",
      async handler(request: Request, services: Services) {
        const key = new URL(request.url).searchParams.get("look") ?? "";
        if (!LOOK_KEY.test(key)) {
          return Response.json({ error: "Unknown look." }, { status: 400 });
        }
        const pictures: Record<Slot, string | null> = {
          closed: null,
          open: null,
        };
        for (const slot of SLOTS) {
          const found = await findPicture(services.dataRoot, key, slot);
          // The modified time in the address: a replaced picture is never
          // the cached old one.
          pictures[slot] = found
            ? `${BASE}/picture?look=${key}&slot=${slot}&v=${found.modified}`
            : null;
        }
        return Response.json({
          look: key,
          pictures,
          specials: await findSpecials(services.dataRoot, key),
        });
      },
    },
    {
      path: "/picture",
      async handler(request: Request, services: Services) {
        const params = new URL(request.url).searchParams;
        const key = params.get("look") ?? "";
        const slot = params.get("slot") ?? "";
        if (!LOOK_KEY.test(key) || !isSlot(slot)) {
          return new Response("Not Found", { status: 404 });
        }
        const found = await findPicture(services.dataRoot, key, slot);
        return found
          ? new Response(await Deno.readFile(found.path), {
            headers: {
              "Content-Type": found.type,
              "Cache-Control": "max-age=31536000, immutable",
            },
          })
          : new Response("Not Found", { status: 404 });
      },
    },
    {
      method: "POST",
      path: "/upload",
      async handler(request: Request, services: Services) {
        const params = new URL(request.url).searchParams;
        const key = params.get("look") ?? "";
        const slot = params.get("slot") ?? "";
        const refuse = (message: string) =>
          Response.json({ error: message }, { status: 400 });
        if (!LOOK_KEY.test(key) || (slot !== "special" && !isSlot(slot))) {
          return refuse("Unknown look or picture.");
        }
        // A named action is named by the person: letters, digits and dashes,
        // and never a rest word.
        const term = (params.get("term") ?? "").toLowerCase().trim()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
        if (slot === "special" && (!term || REST_WORDS.has(term))) {
          return refuse(
            "A named action needs a name — and not one that means back to rest.",
          );
        }
        // The browser sends the file as the body, so its type names the
        // format.
        const type = request.headers.get("content-type")?.split(";")[0];
        const extension = Object.entries(PICTURES).find(([, t]) => t === type)
          ?.[0];
        if (!extension) {
          return refuse("The picture has to be a png, jpg, or webp.");
        }
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (bytes.byteLength > 8 * 1024 * 1024) {
          return refuse("The picture is over 8 MB.");
        }
        // One picture per slot: this slot's other files go first. A named
        // action's picture goes beside the manifest, under the host's name.
        const named = slot === "special";
        const dir = named
          ? lookFolder(services.dataRoot, key)
          : folder(services.dataRoot, key);
        const stem = named ? SPECIAL_PREFIX + term : slot;
        for (const old of await findPictures(dir, stem)) {
          await Deno.remove(old.path);
        }
        await Deno.mkdir(dir, { recursive: true });
        await Deno.writeFile(join(dir, stem + extension), bytes);
        return Response.json({ ok: true });
      },
    },
  ],
};
```

```js web/puppet.js
/**
 * Canvas Puppet — the avatar-pipeline template, browser half.
 *
 * This file loads in <head> as a module, BEFORE /js/avatar.js defines
 * window.PsycherosAvatar, so the registration waits for the page. It holds
 * the avatar source "canvas-puppet" and, on window.CanvasPuppet, the
 * function the look page's buttons call by name (a module's top-level
 * functions are not global).
 */

const BASE = "/api/plugins/canvas-puppet";
const SOURCE = "canvas-puppet";

let puppet = null; // the mounted puppet, while this source is the active one

/** The look's pictures ({ closed, open }: address or null) and its named
 * actions ({ wave: address }). */
async function fetchLook(key) {
  const empty = { pictures: { closed: null, open: null }, specials: {} };
  if (!key) return empty;
  const res = await fetch(`${BASE}/look?look=${encodeURIComponent(key)}`);
  return res.ok ? await res.json() : empty;
}

window.CanvasPuppet = {
  /** A look page's Upload button: CanvasPuppet.upload("open", "<look key>"),
   * or upload("special", "<look key>") for a named action. */
  async upload(slot, key) {
    const named = slot === "special";
    const status = document.getElementById(`puppet-${slot}-status`);
    const file = document.getElementById(`puppet-${slot}-file`)?.files?.[0];
    const term = document.getElementById("puppet-special-term")?.value.trim() ??
      "";
    if (!file || (named && !term)) {
      if (status) {
        status.textContent = named && !term
          ? "Give the action a name first."
          : "Choose a picture first.";
      }
      return;
    }
    const res = await fetch(
      `${BASE}/upload?look=${encodeURIComponent(key)}&slot=${slot}${
        named ? `&term=${encodeURIComponent(term)}` : ""
      }`,
      { method: "POST", body: file },
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (status) status.textContent = body.error || "The upload failed.";
      return;
    }
    if (named) {
      // The host scans a look once. A file it scans for — a named action —
      // needs it to look again before the entity can play it by name.
      const rescan = await fetch(
        `/api/avatar/look/${encodeURIComponent(key)}/rescan`,
        { method: "POST" },
      );
      if (!rescan.ok) {
        if (status) {
          status.textContent =
            "Uploaded — but the host could not be told to look again.";
        }
        return;
      }
    }
    await puppet?.reload(); // nothing to do unless this look is being worn
    // The look's page again, so it shows what was uploaded as set.
    window.htmx?.ajax(
      "GET",
      `/fragments/settings/avatar/looks/${encodeURIComponent(key)}`,
      { target: "#chat", swap: "innerHTML" },
    );
  },
};

function register() {
  window.PsycherosAvatar.registerSource(SOURCE, {
    /** A look of this source is worn in the open conversation. `frame` is
     * #avatar-frame — build the renderer's DOM inside it and return a
     * promise if loading takes time. `settings.lookKey` says WHICH look. */
    mount(frame, settings) {
      const root = document.createElement("div");
      root.className = "canvas-puppet";
      root.style.cssText =
        "position:absolute;inset:0;display:grid;place-items:end center;pointer-events:none;";
      // closed and open stack; `action` sits over both while a named
      // action plays.
      root.innerHTML = '<img alt="" draggable="false">' +
        '<img alt="" draggable="false"><img alt="" draggable="false"><span></span>';
      const [closed, open, action, label] = root.children;
      for (const img of [closed, open, action]) {
        img.style.cssText =
          "grid-area:1/1;height:100%;width:auto;object-fit:contain;";
      }
      label.style.cssText =
        "position:absolute;left:0;right:0;top:5%;text-align:center;font-size:14px;opacity:.8;";

      puppet = {
        root,
        closed,
        open,
        action,
        label,
        key: settings.lookKey,
        pictures: { closed: null, open: null },
        specials: {},
        state: { speaking: false, thinking: false, viseme: null },
        beat: null,
        pose: settings.pose ?? null,
        special: null,
        async reload() {
          // One picture is enough to show something: each stands in for
          // the other while it is missing.
          const { pictures, specials } = await fetchLook(this.key);
          this.pictures = pictures;
          this.specials = specials;
          this.closed.src = this.pictures.closed ?? this.pictures.open ?? "";
          this.open.src = this.pictures.open ?? this.pictures.closed ?? "";
          this.showAction();
          this.draw();
        },
        /** A named action shows its picture while it is on; null is rest. */
        showAction() {
          this.action.style.visibility = this.special ? "visible" : "hidden";
          if (this.special?.url) this.action.src = this.special.url;
        },
        draw() {
          // The mouth follows the voice: the fresh visemes when they come
          // (the same ones the 3D model's mouth reads), else "speaking".
          const vis = this.state.viseme;
          const fresh = vis && Date.now() - vis.at < 200;
          const sounding = this.state.speaking &&
            (fresh
              ? vis.v !== "sil" && vis.v !== "PP" && vis.volume > 0.45
              : true);
          const any = this.pictures.closed || this.pictures.open;
          this.closed.style.visibility = any ? "visible" : "hidden";
          this.open.style.visibility =
            sounding && this.pictures.open && !this.special
              ? "visible"
              : "hidden";
          // A stand-in for whatever the engine does with each payload: the
          // line names what has arrived.
          const words = [];
          if (!any) {
            words.push(
              "No pictures yet — open this look's page to upload them.",
            );
          }
          if (this.state.thinking) words.push("thinking…");
          if (this.beat?.mood) {
            words.push(this.beat.moodUmbrella ?? this.beat.mood.name);
          }
          if (this.special) words.push(this.special.term);
          if (this.pose) words.push(this.pose.file);
          this.label.textContent = words.join(" · ");
        },
      };
      frame.appendChild(root);
      return puppet.reload();
    },

    /** Settings changed while mounted — the worn look may be another one. */
    settingsChanged(settings) {
      if (!puppet) return;
      puppet.pose = settings.pose ?? null;
      if (puppet.key !== settings.lookKey) {
        puppet.key = settings.lookKey;
        return puppet.reload();
      }
      puppet.draw();
    },

    /** One payload per call — keep the last of each kind. */
    setState(state) {
      if (!puppet) return;
      if ("speaking" in state) puppet.state.speaking = state.speaking;
      if ("thinking" in state) puppet.state.thinking = state.thinking;
      if ("viseme" in state) puppet.state.viseme = state.viseme;
      if ("mood" in state) puppet.beat = state;
      if ("special" in state) {
        puppet.special = state.special;
        puppet.showAction();
      }
      // { file, url, sustained } — url is the motion clip's address.
      if ("pose" in state) puppet.pose = state.pose;
      // state.stageLighting is { id, rig } or null: the scene's light. A
      // renderer with lights reads rig.key and rig.ambient.
      puppet.draw();
    },

    /** Another source takes over, or the display goes off — leave nothing. */
    unmount() {
      puppet?.root.remove();
      puppet = null;
    },
  });
}

// This script runs before /js/avatar.js — and a module script never runs
// while the document is still "loading", so the usual readyState shortcut
// would fire too early. The host's API is the test: already here (a late
// load) → register now; else the page's DOMContentLoaded, by which time
// avatar.js has run.
if (window.PsycherosAvatar) {
  register();
} else {
  document.addEventListener("DOMContentLoaded", register);
}
```

Install it, restart, and it is in the list. The look's page has the section;
worn in a conversation, the puppet shows the label; a voice call opens the
mouth.

## What the renderer is told

`mount(frame, settings)` runs when a look of the source is worn and the display
is on. `settings` is the composed avatar settings for the open conversation; the
fields a renderer reads:

- `lookKey` — the worn look's folder name. Two looks can share a source; this
  says which one is on. Null when there is no wardrobe.
- `source` — the renderer's own id.
- `pose` — `{ file, url, sustained }` while the entity holds a pose, else null.
- `emote.trigger` — `speech`, `messages`, or `never`: when the entity's moods
  are expressed. The host applies this rule before any mood is sent; a renderer
  only receives what passed.
- `specialEmotes` — the look's named actions, term to file addresses, when the
  look carries any.
- `defaultLook`, `mode`, `side`, `vnLock` — the person's display choices.

`settingsChanged(settings)` runs after every settings change. The same source
can stay mounted while the worn look changes — compare `lookKey`.

`setState(state)` brings one payload per call:

| Payload                                         | When                                                                                                                                                                                                                                   |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ speaking: true \| false }`                   | The entity's voice starts and stops playing.                                                                                                                                                                                           |
| `{ thinking: true \| false }`                   | A reply is being written.                                                                                                                                                                                                              |
| `{ viseme: { v, volume, at }, speechProgress }` | Many times a second while the voice sounds. `v` is one of the Oculus visemes or `sil`; `volume` is loudness on a compressed scale (speech reads about 0.55–0.75); `at` is when it was measured. `viseme` is null when the voice stops. |
| `{ mood, moodDeliberate, moodUmbrella }`        | An expressed mood: `mood` is `{ name, valence, arousal, dominance, at }` or null; `moodDeliberate` is true when the entity chose it with their `avatar` tool; `moodUmbrella` is one of joy, sadness, anger, fear, surprise, affection. |
| `{ special: { term, url, hold } \| null }`      | One of the look's named actions; `url` is its picture's or clip's address, `hold` keeps it until the next change (see Named actions).                                                                                                  |
| `{ pose: { file, url, sustained } }`            | The entity took a pose — a motion clip from the animation library; `url` is its address. `file` is null for a return to rest. When a sustained pose ends, only `settingsChanged` says so.                                              |
| `{ stageLighting: { id, rig } \| null }`        | The scene's light — see [the stage design](design/stage.md) for the rig.                                                                                                                                                               |

`unmount()` runs before another source takes over, and when the display is
switched off. The renderer stays mounted while the person is in Settings — the
avatar area is only hidden.

Two more things to know about the area: it is shown only in a conversation, and
it takes no clicks — clicks pass through to the conversation panel. On narrow
screens the conversation panel docks over its lower part; a renderer that should
not sit behind it sizes itself to what stays open.

## Named actions

A look can carry freely named actions — a wave, a bow — that the entity plays by
name with their `avatar` tool (`{action:"emote", emote:"wave"}`). The renderer
then receives `{ special: { term, url, hold } }`, and `{ special: null }` when
the action ends.

A named action is a file in the look's folder under a name the host scans for:
`sprite-special-<name>.<ext>` for a picture, or `specials/<name>.<bvh|vrma>` for
a motion clip (a trailing `-2` is a second take of the same name). The scan does
not care what the look's source is, so a pipeline's look carries them like any
other — **but the plugin places those files itself.** The look page's own upload
box appears only for sprite and 3D looks, so a pipeline's section takes the
upload, writes the file beside the look's manifest, and then tells the host to
look again: `POST /api/avatar/look/<key>/rescan`. That call is the one exception
to "nothing to refresh after a write" below — these names are the one thing a
pipeline writes that the host scans. The template's section does all of it.

Two kinds of name are refused for an action, by the host's own upload and by the
template: the entity's rest words (`neutral`, `idle`, `stop`…) and the names of
the entity's moods (`joy`, `anger`…). An action must never shadow the way they
say "back to rest", or what they are feeling — give it a word that is an action.

## Rules that keep a pipeline working

- **The id is one word everywhere.** The slug in `avatarSources`, the id given
  to `registerSource`, and the look's `source` are the same string: lowercase
  letters, digits, dashes. `image`, `sprites`, and `vrm` are Psycheros's own.
- **Registration waits for the host.** Plugin browser scripts load before
  `avatar.js` exists. Register on `DOMContentLoaded` — or at once, when
  `window.PsycherosAvatar` is already there (a late load). Do not test
  `document.readyState`: a module script never runs while the document is still
  loading, so that shortcut fires before `avatar.js` has run. A late
  registration still takes over.
- **A button's function is a global.** A page section's `onclick` cannot reach a
  module's top-level function — put it on `window`, as the template does with
  `window.CanvasPuppet`.
- **A look's files are the plugin's to serve.** Psycheros serves a look's
  built-in files by their reserved names (`stand-in.*`, `sprite-*`, the model,
  `animations/`, `specials/`) and nothing else under the look. Keep a pipeline's
  files in a folder of their own inside the look (`pipeline/` here), under none
  of those names, and serve them from a plugin route. A named action's file is
  the exception — see [Named actions](#named-actions).
- **Nothing to refresh after a write.** The reserved names are the ones the host
  scans for; a pipeline's files are invisible to it, so uploading one needs no
  cache refresh — unless it carries one of those names (a named action): then
  `POST /api/avatar/look/<key>/rescan`. The look's name and description go
  through Psycheros's own look routes — they are what the entity reads.
- **A look's folder is its life.** The files leave when the look is deleted, and
  travel in the `media` part of an entity export.
- **A disabled plugin is out of the picture.** Its entry leaves the create form,
  and its looks show a note instead of their section. A source with no
  registered renderer draws nothing and warns once in the console.
- **Plugins load at startup.** Installing, editing, or re-enabling one needs a
  restart.

Write the look's description for the entity. Their view of a custom look is its
name and description — the notes that say "3D model" or "2D sprite" for the
built-ins are not there — so the description is where they learn what this body
is and what it can do.

## Swapping in a real engine

The template's `mount`, `setState`, and `unmount` are the whole wiring. What
changes is what `draw()` does with it.

**Live2D.** Load the Cubism runtime in your own page — either in the renderer
script or in an `<iframe>` pointed at a page in your plugin's `web/` folder
(served at `/plugins/<id>/web/…`), talked to with `postMessage`. A model's files
are that look's files: upload them through a route like `/upload` and hand the
runtime their addresses from `/look`. `viseme.volume` opens the mouth
(`ParamMouthOpenY`); `moodUmbrella` picks an expression. Cubism Core is Live2D's
proprietary runtime under its own licence: the plugin loads the copy the person
supplies and does not bundle it — whether their use is covered is between them
and Live2D.

**A program on the same machine** — a PNGTuber app, a game, another window. The
renderer may draw nothing at all: on `mount` it opens a WebSocket to the program
and `setState` forwards each payload as JSON.

```js
// inside the source: state goes out, the program draws it
mount(_frame, settings) {
  socket = new WebSocket("ws://127.0.0.1:8765");
  socket.addEventListener("open", () => socket.send(JSON.stringify({ look: settings.lookKey })));
},
setState(state) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(state));
},
unmount() {
  socket?.close();
  socket = null;
},
```

If the browser refuses that connection — a page opened over https may not reach
an insecure local socket — relay it through a route in the daemon half instead.

**Voice.** The entity's voice plays in the tab as usual, and `speaking` and the
visemes arrive while it does. A pipeline that carries its own audio instead — a
performance generated from the reply — sets `takesOverVoicePlayback: true` on
its source: the tab then skips the voice's own audio whenever the source is
worn. The daemon half of such a pipeline subscribes to `onReplyAudio`
(`src/voice/mod.ts`) for each voice reply as a WAV. That export has no stable
import path from an installed plugin yet; it is reachable only from inside a
source checkout.

**Poses.** The entity's `pose` action reaches a look from a custom pipeline the
same way it reaches a 3D model: the tool refuses only sprite sets and single
images. A pose is a motion clip (`.bvh` or `.vrma`) from the animation library
on Stage > Avatar, with the look's own clips layered on top. The renderer
receives `{ pose: { file, url, sustained } }` with the clip's address, and
`{ pose: { file: null, … } }` for a return to rest. A pipeline that can play
those clips performs them; one that cannot should say so in each look's
description, which is what the entity reads.

## A settings page for the pipeline

A pipeline usually has a setting that belongs to the plugin rather than to a
look — an address, a model, a sensitivity. Declare it in the manifest with
`"capabilities": { "settings": true }` and add `settingsFragment` to the default
export of `main.ts`. Settings pages are reachable while the plugin is disabled,
so `start()` may never have run: take the state folder from the context the
fragment is given.

```ts
async settingsFragment({ statePath }) {
  // readSetting is a helper of the plugin's own: <statePath>/settings.json
  const { sensitivity } = await readSetting(statePath);
  return `<section class="theme-section">
    <div class="theme-section-title">Canvas Puppet</div>
    <div class="llm-field-group">
      <label class="llm-label" for="puppet-sensitivity">Sound level that opens the mouth (0 to 1)</label>
      <input type="number" id="puppet-sensitivity" class="input-field llm-input" min="0" max="1" step="0.05" value="${sensitivity}">
      <button class="btn" onclick="CanvasPuppet.saveSetting()">Save</button>
      <span id="puppet-setting-status" class="settings-status"></span>
    </div>
  </section>`;
},
```

The page's Save button calls a function on `window`, like the template's
`upload`, and that function posts to a route of the plugin's which writes the
file. The renderer reads the setting back through a route, the way the template
reads its pictures.

## Testing it

From a source checkout, the manifest and every file it names are checked by:

```sh
deno task --cwd packages/plugin-api validate <dataRoot>/.psycheros/plugins/canvas-puppet
```

In the browser's console, with the pipeline's look worn:

```js
PsycherosAvatar.debugState(); // the active source, and the look the page holds
```

The template on this page is run by a test —
`packages/plugin-api/tests/avatar_pipeline_template_test.ts` reads these code
blocks, installs them, and drives the routes and the look section — so it cannot
drift from what the host accepts.
