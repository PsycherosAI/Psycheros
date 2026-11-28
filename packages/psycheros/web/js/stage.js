/**
 * The stage — the scene backdrop of a conversation (the avatar-pane
 * discipline).
 *
 * The layer is an app-shell element (HTMX-swap survivor) gated on the
 * conversation view (#messages — the same gate as the avatar pane and the
 * voice overlay): never over settings or the empty state. State comes
 * from /api/stage/state (composed per conversation); the scene_changed
 * SSE (fired by the entity's scene tool and by library mutations) asks
 * this module to refetch — payload truth stays server-side, the client
 * never applies visuals from the event itself.
 *
 * Scene changes crossfade: the incoming image preloads on the hidden
 * layer, then the layers swap opacity — never a blank frame.
 */

/** @type {string | null} */
let liveUrl = null;
/** The drift flag of the live scene (to catch flag flips on an
 * unchanged image). */
let liveDrift = false;
/** @type {'a' | 'b'} */
let liveLayer = "a";
/** Frosted-conversation dials (server truth, refetched with state —
 * applied only while a scene shows). Blur in px, tint in %, 0 = off. */
let chatGlassBlur = 3;
let chatGlassTint = 30;
let refreshTimer = null;

function currentConversationIdFromUrl() {
  const m = location.pathname.match(/^\/c\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

function inConversationView() {
  return !!document.getElementById("messages");
}

function layerEl(which) {
  return document.getElementById("stage-bg-" + which);
}

function applyUrl(url, drift) {
  const layer = document.getElementById("stage-layer");
  if (!layer) return;
  // Glass rides EVERY apply — a dial change with an unchanged scene still
  // updates (the frost applies only while a scene shows; either dial above
  // 0 keeps it on).
  document.body.style.setProperty("--stage-glass-blur", chatGlassBlur + "px");
  document.body.style.setProperty("--stage-glass-tint", chatGlassTint + "%");
  document.body.classList.toggle(
    "stage-glass",
    (chatGlassBlur > 0 || chatGlassTint > 0) && !!url,
  );
  if (url === liveUrl) {
    // Same picture, maybe-new drift flag (the toggle was flipped in the
    // scene's settings while it shows) — the class must update even
    // though the image didn't. Re-adding the class replays the arrival
    // settle once; acceptable confirmation, not a bug.
    if (drift !== liveDrift) {
      liveDrift = drift;
      layerEl(liveLayer)?.classList.toggle("stage-bg--drift", !!drift);
    }
    return;
  }
  liveUrl = url;
  liveDrift = drift;
  if (!url) {
    layer.hidden = true;
    document.body.classList.remove("stage-on");
    return;
  }
  // Preload, then swap — the incoming image is fully decoded before it
  // takes the stage, so the crossfade never shows a blank or half-loaded
  // frame.
  const img = new Image();
  img.onload = () => {
    if (liveUrl !== url || !layer) return; // superseded mid-load
    const incoming = liveLayer === "a" ? "b" : "a";
    const inEl = layerEl(incoming);
    const outEl = layerEl(liveLayer);
    if (!inEl || !outEl) return;
    inEl.style.backgroundImage = `url("${url}")`;
    layer.hidden = false;
    document.body.classList.add("stage-on");
    inEl.classList.add("stage-bg--live");
    outEl.classList.remove("stage-bg--live");
    // Continuous drift is the per-scene opt-in (default off) — the
    // arrival settle is unconditional CSS keyed off --live, and the
    // drift chain starts the moment the settle lands.
    inEl.classList.toggle("stage-bg--drift", !!drift);
    outEl.classList.remove("stage-bg--drift");
    liveLayer = incoming;
  };
  img.src = url;
}

async function refresh() {
  const layer = document.getElementById("stage-layer");
  if (!layer) return;
  if (!inConversationView()) {
    applyUrl(null, false);
    return;
  }
  const conversationId = currentConversationIdFromUrl();
  const qs = conversationId
    ? `?conversationId=${encodeURIComponent(conversationId)}`
    : "";
  try {
    const res = await fetch("/api/stage/state" + qs);
    if (!res.ok) return;
    const body = await res.json();
    chatGlassBlur = typeof body.chatGlassBlur === "number"
      ? body.chatGlassBlur
      : 3;
    chatGlassTint = typeof body.chatGlassTint === "number"
      ? body.chatGlassTint
      : 30;
    const state = body.state ?? {};
    const url = state.variation?.imageUrl || state.scene?.imageUrl || null;
    applyUrl(url, !!state.scene?.drift);
    // The light reaches the avatar (real VRM lights, sprite blend
    // overlays) — avatar.js owns the rendering, the stage only hands
    // over the resolved rig.
    window.PsycherosAvatar?.setStageLighting?.(state.lighting ?? null);
  } catch { /* transient — the next event retries */ }
}

function scheduleRefresh() {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh();
  }, 50);
}

// HTMX swaps #chat on navigation; the gate re-checks after each swap
// (the avatar-pane rule). popstate covers non-HTMX back/forward. The
// custom-light rows wire whenever a fragment carrying them lands.
document.body.addEventListener("htmx:afterSwap", () => {
  scheduleRefresh();
  if (document.querySelector(".stage-light-row")) wireLightRows();
});
window.addEventListener("popstate", scheduleRefresh);
if (document.querySelector(".stage-light-row")) wireLightRows();
refresh();

// =============================================================================
// Settings UI (the Avatar settings helpers' discipline: referenced from
// inline handlers in HTMX-swapped fragments, exported on globalThis).
// =============================================================================

function status(elId, text, ok) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("success", !!text && ok !== false);
  el.classList.toggle("error", !!text && ok === false);
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, body };
}

async function uploadImage(url, fileInputId, statusElId) {
  const input = document.getElementById(fileInputId);
  if (!input || !input.files || !input.files[0]) {
    status(statusElId, "Choose an image first.", false);
    return null;
  }
  const form = new FormData();
  form.append("file", input.files[0]);
  const res = await fetch(url, { method: "POST", body: form });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    status(statusElId, body.error || "Upload failed.", false);
    return null;
  }
  status(statusElId, "Uploaded.", true);
  return body;
}

function navigateToStageScenes() {
  window.htmx?.ajax(
    "GET",
    "/fragments/settings/stage/scenes",
    { target: "#chat" },
  );
}

// =============================================================================
// Custom lights — inline rows + live sphere preview (three.js, dynamic)
// =============================================================================

/** Direction → world vector — mirrors src/stage/lighting.ts's
 * DIRECTION_VECTORS (the source of truth; keep in sync). */
const DIR_VECTORS = {
  "front": [0, 0.6, 1],
  "front-left": [0.7, 0.5, 0.7],
  "side-left": [1, 0.3, 0.1],
  "back-left": [-0.5, 0.5, -1],
  "back": [0, 0.7, -1],
  "back-right": [0.5, 0.5, -1],
  "side-right": [-1, 0.3, 0.1],
  "front-right": [-0.7, 0.5, 0.7],
  "overhead": [0.1, 1.6, 0.2],
};

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "");
}

function clampN(v, min, max, fallback) {
  const n = parseFloat(v);
  return isNaN(n) ? fallback : Math.min(Math.max(n, min), max);
}

function rowValues(i) {
  const p = `stage-light-${i}`;
  const q = (cls) => document.querySelector(`.${p}-${cls}`);
  const name = q("name")?.value.trim() || `Light ${i + 1}`;
  const second = q("second-color");
  const secondOff = second?.dataset.off === "1" || !second?.value;
  return {
    id: (document.querySelectorAll(".stage-light-row")[i]?.dataset.id) ||
      slugify(name) || `light-${i + 1}`,
    name,
    keyColor: q("key-color")?.value ?? "#ffffff",
    keyIntensity: clampN(q("key-int")?.value, 0.1, 3, 1.4),
    keyDirection: q("key-dir")?.value ?? "side-left",
    ...(!secondOff ? {
      secondColor: second.value,
      secondIntensity: clampN(q("second-int")?.value, 0.1, 3, 1.2),
      secondDirection: q("second-dir")?.value ?? "side-right",
    } : {}),
    ambientColor: q("ambient-color")?.value ?? "#ffffff",
    ambientIntensity: clampN(q("ambient-int")?.value, 0, 3, 0.45),
    shadeDepth: clampN(q("shade")?.value, 0.15, 1, 1),
    spriteBlend: q("sprite-blend")?.value ?? "soft-light",
  };
}

/** The sprite overlay recipe is DERIVED from the keys (customToRig in
 * src/stage/lighting.ts) and previewed live on the 2D canvas — the row
 * doesn't spell it out. */

let threeModule = null;
async function ensureThree() {
  if (!threeModule) threeModule = await import("three");
  return threeModule;
}

/** Render the preview sphere for one row — a toon-shaded sphere under
 * the row's ACTUAL lights (two directionals + ambient), static frame. */
async function renderLightPreview(canvas, v) {
  try {
    const THREE = await ensureThree();
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
    });
    renderer.setSize(canvas.width, canvas.height, false);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      30,
      canvas.width / canvas.height,
      0.1,
      50,
    );
    camera.position.set(0, 0.9, 3.4);
    camera.lookAt(0, 0, 0);
    // Toon material approximates MToon's lit/shade split; shadeDepth
    // scales how dark the shade side lands (approximation — the real
    // crush is MToon-specific on the avatar).
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 32),
      new THREE.MeshToonMaterial({ color: 0xe7e7e7 }),
    );
    scene.add(sphere);
    const place = (light, dirName) => {
      const d = DIR_VECTORS[dirName] ?? DIR_VECTORS["side-left"];
      light.position.set(d[0], d[1], d[2]).multiplyScalar(4);
    };
    const key = new THREE.DirectionalLight(v.keyColor, v.keyIntensity);
    place(key, v.keyDirection);
    scene.add(key);
    if (v.secondColor) {
      const rim = new THREE.DirectionalLight(
        v.secondColor,
        v.secondIntensity ?? 1.2,
      );
      place(rim, v.secondDirection ?? "side-right");
      scene.add(rim);
    }
    scene.add(
      new THREE.AmbientLight(v.ambientColor, v.ambientIntensity),
    );
    // Approximate shadeDepth: dim the ambient side by deepening the
    // material's shade response.
    sphere.material.color.setScalar
      ? sphere.material.color.setScalar(0.55 + 0.45 * v.shadeDepth)
      : null;
    renderer.render(scene, camera);
    renderer.dispose();
  } catch { /* three unavailable — the row still works, preview blank */ }
}

function refreshRowPreviews() {
  // Only OPEN rows render previews (collapsed rows are one-line
  // listings).
  document.querySelectorAll(".stage-light-row").forEach((row, i) => {
    if (!row.open) return;
    const v = rowValues(i);
    const c3 = row.querySelector(".stage-light-preview-3d");
    if (c3) renderLightPreview(c3, v);
    const c2 = row.querySelector(".stage-light-preview-2d");
    if (c2) renderLightPreview2D(c2, v);
  });
}

function wireLightRows() {
  document.querySelectorAll(".stage-light-row").forEach((row, i) => {
    if (row.dataset.wired) return;
    row.dataset.wired = "1";
    const renderBoth = () => {
      const v = rowValues(i);
      const c3 = row.querySelector(".stage-light-preview-3d");
      if (c3) renderLightPreview(c3, v);
      const c2 = row.querySelector(".stage-light-preview-2d");
      if (c2) renderLightPreview2D(c2, v);
    };
    // Rows are collapsed <details> — previews only render when the row
    // is opened for editing (no eager WebGL for a closed list).
    row.addEventListener("toggle", () => {
      if (row.open) renderBoth();
    });
    row.querySelectorAll("input,select").forEach((el) => {
      el.addEventListener("input", () => {
        // A second-key color picked fresh un-offs it.
        if (el.dataset.off) delete el.dataset.off;
        if (row.open) renderBoth();
      });
      // Committed change → autosave the library (no re-render).
      el.addEventListener("change", scheduleLightsSave);
    });
  });
}

async function postLights(list, opts) {
  const refresh = opts?.refresh !== false;
  const res = await fetch("/api/stage/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ customLights: list }),
  });
  if (res.ok) {
    // Structural changes (add/delete) re-render the tab; inline EDITS do
    // NOT — a refresh would collapse the open row and yank focus mid-
    // edit. Edits autosave silently.
    if (refresh) {
      window.htmx?.ajax(
        "GET",
        "/fragments/settings/stage/scenes",
        { target: "#chat" },
      );
    }
    status("stage-lights-status", "Saved.", true);
  } else {
    status("stage-lights-status", "Could not save.", false);
  }
}

/** Autosave — any committed change (change event, not per-keystroke) in
 * any row posts the whole library WITHOUT re-rendering. */
let lightsSaveTimer = null;
function scheduleLightsSave() {
  if (lightsSaveTimer) clearTimeout(lightsSaveTimer);
  lightsSaveTimer = setTimeout(async () => {
    lightsSaveTimer = null;
    const list = [];
    document.querySelectorAll(".stage-light-row").forEach((_, i) =>
      list.push(rowValues(i))
    );
    await postLights(list, { refresh: false });
  }, 500);
}

/** The derived sprite colors, mirroring customToRig (the source of
 * truth — keep in sync). */
function derivedSpriteColors(v) {
  const hexN = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec((hex || "").trim());
    return m ? parseInt(m[1], 16) : 0xffffff;
  };
  const rgba = (n, a) =>
    `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  const topN = v.keyColor ? hexN(v.keyColor) : hexN(v.secondColor);
  const bottomN = hexN(v.secondColor ?? v.ambientColor);
  const shadowAlpha = Math.min(0.25 + (1 - v.shadeDepth) * 0.45, 0.65);
  return {
    top: rgba(topN, 0.5),
    bottom: rgba(
      (((bottomN >> 16) & 255) * 0.25 | 0) << 16 |
        ((((bottomN >> 8) & 255) * 0.25 | 0) << 8) |
        ((bottomN & 255) * 0.25 | 0),
      shadowAlpha,
    ),
    blend: v.spriteBlend || "soft-light",
  };
}

/** 2D sprite preview: a fixed SAMPLE sprite (web/img/, chosen by the
   owner as the feature's reference art — independent of whatever look
   is active) under the DERIVED gradient overlays, composited with the
   row's actual blend mode (canvas 2D composite ops use the Photoshop
   names) — the same multiply-shadow + blended-key recipe the real
   overlays use. */
let sampleSpritePromise = null;

function sampleSprite() {
  if (!sampleSpritePromise) {
    sampleSpritePromise = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = "/img/stage-light-sample.png";
    });
  }
  return sampleSpritePromise;
}

async function renderLightPreview2D(canvas, v) {
  try {
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const img = await sampleSprite();
    if (!img) return;
    // Height-fill like the production frame (sprites fill the pane's
    // height, width auto) — the sample is tall art, so it fits the
    // canvas the same way.
    const scale = h / img.height;
    const dw = img.width * scale;
    if (dw > w * 1.6) {
      // Very wide art would crop past the canvas — contain-fit instead.
      const s2 = Math.min(w / img.width, h / img.height);
      ctx.drawImage(
        img,
        (w - img.width * s2) / 2,
        (h - img.height * s2) / 2,
        img.width * s2,
        img.height * s2,
      );
    } else {
      ctx.drawImage(img, (w - dw) / 2, 0, dw, h);
    }
    // One overlay pass: gradient painted on an offscreen, clipped to
    // the subject's alpha (destination-in with the subject itself),
    // then composited with the given blend.
    const overlay = (gradient, blend) => {
      const tmp = document.createElement("canvas");
      tmp.width = w;
      tmp.height = h;
      const t = tmp.getContext("2d");
      t.fillStyle = gradient;
      t.fillRect(0, 0, w, h);
      t.globalCompositeOperation = "destination-in";
      t.drawImage(canvas, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = blend;
      ctx.drawImage(tmp, 0, 0);
      ctx.restore();
    };
    const sprite = derivedSpriteColors(v);
    // Key from the top (holds through the head/shoulders, out by
    // mid-body — the production stops).
    const keyGrad = ctx.createLinearGradient(0, 0, 0, h);
    keyGrad.addColorStop(0, sprite.top);
    keyGrad.addColorStop(0.48, "rgba(0,0,0,0)");
    overlay(keyGrad, sprite.blend);
    // Shadow floor from the bottom, always multiply — holds solid through
    // the bottom half, fades out by ~65% (the production stops).
    const shadowGrad = ctx.createLinearGradient(0, h, 0, 0);
    shadowGrad.addColorStop(0, sprite.bottom);
    shadowGrad.addColorStop(0.5, sprite.bottom);
    shadowGrad.addColorStop(0.65, "rgba(0,0,0,0)");
    overlay(shadowGrad, "multiply");
  } catch { /* preview only — never block the row */ }
}

window.PsycherosStage = {
  refresh,

  /** The frosted-conversation dials (the Scenes tab). The server
   * broadcast lands in every tab's refresh; this one just persists the
   * moved dial ('blur' | 'tint') — the other keeps its value
   * server-side. */
  async saveChatGlassFromUI(which) {
    const id = which === "tint"
      ? "stage-chat-glass-tint"
      : "stage-chat-glass-blur";
    const el = document.getElementById(id);
    if (!el) return;
    const payload = which === "tint"
      ? { chatGlassTint: parseInt(el.value, 10) }
      : { chatGlassBlur: parseInt(el.value, 10) };
    await fetch("/api/stage/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  },

  /** The scene image generator select (the Scenes tab). Empty = first
   * configured. */
  async saveImageGeneratorFromUI() {
    const el = document.getElementById("stage-image-generator");
    if (!el) return;
    await fetch("/api/stage/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageGeneratorId: el.value || null }),
    });
  },

  /** The scenes master switch (the Scenes tab) — gates the tool and the
   * SA stanza together. */
  async saveScenesEnabledFromUI() {
    const el = document.getElementById("stage-scenes-enabled");
    if (!el) return;
    await fetch("/api/stage/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenesEnabled: el.checked }),
    });
    // Staging state may now be invisible — re-check the stage.
    refresh();
  },

  /** The standing scene-generation instructions (the Scenes tab) —
   * appended to every backdrop prompt server-side. */
  async saveImageGenInstructionsFromUI() {
    const el = document.getElementById("stage-image-gen-instructions");
    if (!el) return;
    await fetch("/api/stage/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageGenInstructions: el.value }),
    });
  },

  /** Custom lights — whole-library save from the inline rows (also the
   * autosave target; no re-render, so an open row stays open). */
  async saveCustomLights() {
    const rows = document.querySelectorAll(".stage-light-row");
    const list = [];
    rows.forEach((_, i) => list.push(rowValues(i)));
    await postLights(list, { refresh: false });
  },

  /** Append a fresh default row (saved immediately, then the tab
   * re-renders with it). */
  async addCustomLight() {
    const rows = document.querySelectorAll(".stage-light-row");
    if (rows.length >= 12) {
      status("stage-lights-status", "Twelve lights is the cap.", false);
      return;
    }
    const list = [];
    rows.forEach((_, i) => list.push(rowValues(i)));
    list.push({
      id: "",
      name: `Light ${list.length + 1}`,
      keyColor: "#ffb267",
      keyIntensity: 1.4,
      keyDirection: "side-left",
      ambientColor: "#ffffff",
      ambientIntensity: 0.45,
      shadeDepth: 0.5,
    });
    await postLights(list);
  },

  async deleteCustomLight(index) {
    if (!confirm("Delete this light? Scenes using it fall back to unlit.")) {
      return;
    }
    const list = [];
    document.querySelectorAll(".stage-light-row").forEach((_, i) => {
      if (i !== index) list.push(rowValues(i));
    });
    await postLights(list);
  },

  /** Create a scene from the create view, then land in its edit view. */
  async createSceneFromUI() {
    const nameEl = document.getElementById("scene-name");
    const statusEl = "scene-create-status";
    if (!nameEl || !nameEl.value.trim()) {
      status(statusEl, "Give the scene a name first.", false);
      return;
    }
    const { ok, body } = await postJson("/api/stage/scenes", {
      name: nameEl.value.trim(),
    });
    if (!ok) {
      status(statusEl, body.error || "Could not create.", false);
      return;
    }
    if (body.key) {
      window.htmx?.ajax(
        "GET",
        "/fragments/settings/stage/scenes/" +
          encodeURIComponent(body.key),
        { target: "#chat" },
      );
    }
  },

  /** The scene view's autosave (each control's onchange): name,
   * description, detail, the scene's lighting default, and the drift
   * toggle. defaultVariation has no UI — the base image is the default;
   * existing manifest values persist untouched (PATCH overlay). */
  async saveSceneView(key) {
    const name = document.getElementById("scene-name")?.value.trim() ?? "";
    const description =
      document.getElementById("scene-description")?.value.trim() ?? "";
    const detail =
      document.getElementById("scene-detail")?.value.trim() ?? "";
    const lighting = document.getElementById("scene-lighting")?.value ?? "";
    const driftEl = document.getElementById("scene-drift");
    const res = await fetch(`/api/stage/scenes/${key}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name || undefined,
        description: description || null,
        detail: detail || null,
        lighting: lighting || null,
        drift: driftEl ? driftEl.checked : undefined,
      }),
    });
    if (res.ok) {
      status("scene-save-status", "Saved.", true);
    } else {
      status("scene-save-status", "Could not save.", false);
    }
  },

  /** A variation card's autosave: description + detail. */
  async saveVariationFields(key, vKey) {
    const description = document.getElementById(
      `scene-variation-desc-${vKey}`,
    )?.value.trim() ?? "";
    const detail = document.getElementById(
      `scene-variation-detail-${vKey}`,
    )?.value.trim() ?? "";
    const res = await fetch(`/api/stage/scenes/${key}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        variations: {
          [vKey]: { description: description || null, detail: detail || null },
        },
      }),
    });
    if (res.ok) {
      status(`scene-variation-status-${vKey}`, "Saved.", true);
    } else {
      status(`scene-variation-status-${vKey}`, "Could not save.", false);
    }
  },

  /** A variation's lighting select (the scene view). */
  async saveVariationLighting(key, vKey) {
    const el = document.getElementById(
      "scene-variation-lighting-" + vKey,
    );
    if (!el) return;
    const res = await fetch(`/api/stage/scenes/${key}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        variations: { [vKey]: { lighting: el.value || null } },
      }),
    });
    if (res.ok) {
      status("scene-variation-status-" + vKey, "Saved.", true);
    } else {
      status("scene-variation-status-" + vKey, "Could not save.", false);
    }
  },

  async uploadBaseImage(key) {
    const body = await uploadImage(
      `/api/stage/scenes/${key}/image`,
      "scene-base-file",
      "scene-base-status",
    );
    if (body) {
      window.htmx?.ajax(
        "GET",
        "/fragments/settings/stage/scenes/" + encodeURIComponent(key),
        { target: "#chat" },
      );
    }
  },

  /** Add a variation: the key names it, an image uploads it (the
   * variation is born on upload). */
  async addVariation(key) {
    const keyEl = document.getElementById("scene-variation-key");
    const vKey = (keyEl?.value ?? "").trim().toLowerCase().replace(
      /[^a-z0-9-]/g,
      "-",
    ).replace(/^-+|-+$/g, "");
    if (!vKey) {
      status("scene-variation-status", "Name the variation first.", false);
      return;
    }
    const description =
      document.getElementById("scene-variation-desc")?.value.trim() ?? "";
    // The manifest entry exists before the image lands so the description
    // rides with it.
    await fetch(`/api/stage/scenes/${key}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        variations: { [vKey]: { description: description || null } },
      }),
    });
    const body = await uploadImage(
      `/api/stage/scenes/${key}/variations/${vKey}/image`,
      "scene-variation-file",
      "scene-variation-status",
    );
    if (body) {
      window.htmx?.ajax(
        "GET",
        "/fragments/settings/stage/scenes/" + encodeURIComponent(key),
        { target: "#chat" },
      );
    }
  },

  async removeVariation(key, vKey) {
    await fetch(
      `/api/stage/scenes/${key}/variations/${vKey}`,
      { method: "DELETE" },
    );
    window.htmx?.ajax(
      "GET",
      "/fragments/settings/stage/scenes/" + encodeURIComponent(key),
      { target: "#chat" },
    );
  },

  async uploadVariationImage(key, vKey) {
    const body = await uploadImage(
      `/api/stage/scenes/${key}/variations/${vKey}/image`,
      "scene-variation-file-" + vKey,
      "scene-variation-status-" + vKey,
    );
    if (body) {
      window.htmx?.ajax(
        "GET",
        "/fragments/settings/stage/scenes/" + encodeURIComponent(key),
        { target: "#chat" },
      );
    }
  },

  /** Import a scene pack: POST the zip, refresh the tab (the new card is
   * the confirmation), then report the extras — a collision rename,
   * skipped files, lights this install doesn't have. */
  async importSceneFromUI() {
    const input = document.getElementById("scene-import-file");
    if (!input || !input.files || !input.files[0]) {
      status("scene-import-status", "Choose a scene pack zip first.", false);
      return;
    }
    const form = new FormData();
    form.append("file", input.files[0]);
    const res = await fetch("/api/stage/scenes/import", {
      method: "POST",
      body: form,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) {
      status("scene-import-status", body.error || "Import failed.", false);
      return;
    }
    const bits = [`Imported as "${body.name}"`];
    if (body.renamed) bits.push(`(dir key ${body.key} — the name was taken)`);
    if (body.skippedFiles?.length) {
      bits.push(`${body.skippedFiles.length} file(s) skipped`);
    }
    if (body.unknownLighting?.length) {
      bits.push(
        `lights not on this install: ${body.unknownLighting.join(", ")}`,
      );
    }
    // htmx.ajax resolves after the swap — the status span below is the
    // fresh one.
    await window.htmx?.ajax(
      "GET",
      "/fragments/settings/stage/scenes",
      { target: "#chat" },
    );
    status("scene-import-status", bits.join(" — ") + ".", true);
  },

  /** Delete a scene (double-tap confirm pattern is the chat Stop's; here a
   * plain confirm matches the look-delete precedent). */
  async deleteSceneFromUI(key) {
    if (!confirm("Delete this scene and its images?")) return;
    const res = await fetch(`/api/stage/scenes/${key}`, {
      method: "DELETE",
    });
    if (res.ok) navigateToStageScenes();
  },
};

globalThis.PsycherosStage = window.PsycherosStage;
