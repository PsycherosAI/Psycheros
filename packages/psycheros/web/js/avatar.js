/**
 * Avatar surface client logic.
 *
 * Owns the avatar pane (#avatar-pane in the app shell — an HTMX-swap
 * survivor; conversation views swap the contents of #chat). Layout is
 * driven by body attributes this module sets:
 *
 *   body.avatar-on[data-avatar-mode="on"][data-avatar-side="left"|"right"]
 *   body[data-avatar-geometry="stacked"|"column"]
 *
 * GEOMETRY has one source of truth: this module. vnLock or a narrow
 * viewport → "stacked" (conversation docked below the avatar); unlocked
 * on ≥900px → "column" (side-by-side). avatar.css and avatar-vrm.js's
 * framing read the attribute — nothing else watches the breakpoint.
 *
 * WHAT RENDERS inside the pane is a pluggable SOURCE. The contract:
 *
 *   mount(frame, settings)      — build the source's DOM inside
 *                                 #avatar-frame (a full-bleed container)
 *   settingsChanged(settings)   — settings updated while mounted
 *   setState(state)             — { speaking, thinking, mood }
 *   unmount()                   — tear down before a source switch
 *
 * Built-ins: "image" (single stand-in image), "sprites" (state-swapped
 * image set), "vrm" (three.js + three-vrm, lazy-loaded — sessions that
 * don't use it never download the 3D libraries). Out-of-tree sources
 * (a Live2D plugin, an external viewer iframe) register via
 * window.PsycherosAvatar.registerSource(id, impl) and become a look's
 * medium through the create-look form. The author's guide, with a template
 * plugin: docs/avatar-pipelines.md.
 */

let currentSettings = null;

// =============================================================================
// Source registry
// =============================================================================

const sources = new Map();
let activeSource = null; // { id, impl }
let mountToken = 0; // guards the vrm dynamic-import mount race
const warnedSources = new Set(); // one warn per unknown source id

function registerSource(id, impl) {
  sources.set(id, impl);
  // Plugin sources register AFTER the initial activation ran (their head
  // modules load before this file but defer registration until the DOM
  // settles) — re-activate so the registered renderer takes over.
  if (currentSettings) activate(currentSettings);
}

/** Forward the current mood (if any) to the active source — used by
 * setMood and replayed after a source mounts, so a fresh VRM gets the
 * mood that arrived while it was loading. */
function forwardMood() {
  if (!activeSource || !activeSource.impl.setState || !currentMood) return;
  try {
    activeSource.impl.setState({
      mood: currentMood,
      moodDeliberate: !!currentMood?.deliberate,
      moodUmbrella: currentMood?.name
        ? (umbrellaMap[currentMood.name] ?? null)
        : null,
    });
  } catch { /* source handles its own errors */ }
}

/** The sustained pose rides the composed settings — a tab joining
 * mid-dance dances (fire-and-forget SSE would leave it idle). */
function forwardPose() {
  if (!activeSource || !activeSource.impl.setState) return;
  const pose = currentSettings?.pose ?? null;
  if (!pose) return;
  try {
    activeSource.impl.setState({ pose });
  } catch { /* source handles its own errors */ }
}

/** The look's active SPECIAL emote (any source kind): sprites render it
 * via applySprite; VRM performs the clip. Null clears it. */
function forwardSpecial() {
  if (!activeSource || !activeSource.impl.setState) return;
  try {
    activeSource.impl.setState({
      special: specialEmote
        ? {
          term: specialEmote.term,
          url: specialEmote.url,
          hold: specialEmote.hold,
        }
        : null,
    });
  } catch { /* source handles its own errors */ }
}

// =============================================================================
// Stage lighting — the scene tool's light, worn by the body
// =============================================================================

/** The currently worn stage lighting ({ id, rig } | null), from stage.js.
 * VRM consumes it as real lights; flat art (image/sprites) consumes the
 * rig's sprite blend recipe via masked overlay layers on #avatar-image. */
let currentStageLighting = null;

/** Overlay PAIRS, ping-ponged. While one pair lights the live sprite,
 * the other pre-rasterizes the INCOMING sprite's mask at opacity 0
 * during the crossfade (an opacity-0 layer still rasterizes); the flip
 * when the fade lands is instant and already-rasterized. Switching a
 * mask URL on the VISIBLE layer instead costs a re-raster frame — the
 * lighting blip. */
let overlayLive = 0;

function stageLightPairs() {
  // Lazy-created shell elements (app-shell survivors by construction —
  // children of #avatar-frame, which itself survives HTMX swaps).
  const frame = document.getElementById("avatar-frame");
  if (!frame) return null;
  const ensure = (id) => {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement("div");
      el.id = id;
      el.className = "avatar-stage-light";
      frame.appendChild(el);
    }
    return el;
  };
  return [
    { key: ensure("avatar-stage-key"), shadow: ensure("avatar-stage-shadow") },
    {
      key: ensure("avatar-stage-key-b"),
      shadow: ensure("avatar-stage-shadow-b"),
    },
  ];
}

/** Which pair lights the sprite (live) and which stands by. The standby
 * sits at 0.001, NOT 0 — exactly-zero opacity lets the compositor skip
 * rasterizing the layer, and the flip then paints a frame UNMASKED (the
 * raw gradient rectangle). 0.001 is imperceptible but forces the
 * raster. */
function applyOverlayRoles(pairs) {
  pairs.forEach((pair, i) => {
    const op = i === overlayLive ? "" : "0.001";
    pair.key.style.opacity = op;
    pair.shadow.style.opacity = op;
  });
}

/** Position the light overlays exactly on the live sprite/image box —
 * the same measured-offset discipline as the crossfade img (#avatar-image
 * anchors by geometry; a static CSS position only matches one anchor).
 * The sprite zoom rides via the shared --avatar-sprite-zoom var, so the
 * overlays scale in lockstep with the img. */
function syncStageOverlay() {
  const pairs = stageLightPairs();
  const img = document.getElementById("avatar-image");
  if (!pairs || !img || !currentStageLighting || !flatSourceActive()) return;
  const host = img.offsetParent;
  if (!host) return;
  const src = img.getAttribute("src") || "";
  pairs.forEach((pair, i) => {
    // While a crossfade is actually IN FLIGHT (the fade timer runs),
    // the LIVE pair keeps its mask (the outgoing sprite still dominates
    // the fade); the standby pair takes the incoming URL (set at swap
    // start — also the pre-raster warm-up). Gating on the TIMER, not a
    // separate "pending" flag: a swap that never ran a fade (mount-time
    // swaps have no outgoing image; a hidden tab stalls the rAFs) must
    // not freeze the live mask — the next sync self-heals it.
    const keepMask = spriteFadeTimer !== null && i === overlayLive;
    for (const el of [pair.key, pair.shadow]) {
      el.style.left = img.offsetLeft + "px";
      el.style.top = img.offsetTop + "px";
      el.style.width = img.offsetWidth + "px";
      el.style.height = img.offsetHeight + "px";
      if (!keepMask) {
        // The mask clips the blend to the sprite's own alpha —
        // transparent PNG stays transparent, so the blend never touches
        // the backdrop.
        const mask = `url("${src}")`;
        el.style.maskImage = mask;
        el.style.webkitMaskImage = mask;
        el.style.maskSize = "100% 100%";
        el.style.webkitMaskSize = "100% 100%";
      }
    }
  });
}

/** A sprite swap started: the standby pair masks to the INCOMING sprite
 * now, so its rasterization happens during the crossfade, off-eyes. */
function prewarmStageOverlayMask(url) {
  if (!currentStageLighting || !url) return;
  const pairs = stageLightPairs();
  if (!pairs) return;
  const standby = pairs[1 - overlayLive];
  const mask = `url("${url}")`;
  for (const el of [standby.key, standby.shadow]) {
    el.style.maskImage = mask;
    el.style.webkitMaskImage = mask;
    el.style.maskSize = "100% 100%";
    el.style.webkitMaskSize = "100% 100%";
  }
}

/** The crossfade landed: the pre-rasterized pair becomes the live one —
 * instant, no rasterization frame. */
function flipStageOverlayPair() {
  const pairs = stageLightPairs();
  if (!pairs) return;
  overlayLive = 1 - overlayLive;
  applyOverlayRoles(pairs);
}

/** Only the flat-art sources consume the sprite overlays — a switched-in
 * VRM (or plugin source) must NOT keep a sprite-masked ghost rendering
 * behind it, so overlays hide whenever a non-flat source is active. */
function flatSourceActive() {
  return activeSource &&
    (activeSource.id === "image" || activeSource.id === "sprites");
}

/** The stage light arrived (stage.js — scene/variation/override
 * resolved server-side). Applies the sprite blend recipe as gradient
 * overlays (flat sources only), and forwards the rig to the active
 * source (VRM lights). Re-applied on every source switch (activate) —
 * the stage's light outlives any one look. */
function setStageLighting(lighting) {
  currentStageLighting = lighting && lighting.rig ? lighting : null;
  const pairs = stageLightPairs();
  const sprite = currentStageLighting?.rig?.sprite ?? null;
  const flat = flatSourceActive();
  if (pairs) {
    const top = sprite?.topLight || null;
    const bottom = sprite?.bottomShadow || null;
    // Held stops, not plain ramps — a plain two-stop gradient reads as a
    // wash. The key holds bright through the head/shoulders then falls
    // out by mid-body; the shadow holds solid through the bottom half
    // and fades out by ~65% of the body (owner's spec).
    const keyBg = top
      ? `linear-gradient(to bottom, ${top} 0%, ${top} 14%, transparent 48%)`
      : "none";
    const shadowBg = bottom
      ? `linear-gradient(to top, ${bottom} 0%, ${bottom} 50%, transparent 65%)`
      : "none";
    // The KEY overlay's blend is per-light (2D sprites only — the light
    // itself covers both renderers); the shadow is always multiply.
    // Photoshop-flavored names; invalid values fall back via CSS.
    const blend = sprite?.blend || "soft-light";
    for (const pair of pairs) {
      pair.key.style.background = keyBg;
      pair.shadow.style.background = shadowBg;
      pair.key.style.mixBlendMode = blend;
      // "block", never "" — the stylesheet default is display:none, and
      // an empty inline value just falls back to it (the overlays were
      // invisible for a whole phase because of exactly that). Hidden
      // entirely under non-flat sources: a sprite-masked overlay behind
      // a VRM reads as a lit ghost of the previous look.
      pair.key.style.display = top && flat ? "block" : "none";
      pair.shadow.style.display = bottom && flat ? "block" : "none";
    }
    applyOverlayRoles(pairs);
  }
  syncStageOverlay();
  forwardStageLighting();
}

/** Forward the worn rig to the active source — like the pose, replayed
 * after a mount so a fresh VRM gets the light that arrived earlier. */
function forwardStageLighting() {
  if (!activeSource || !activeSource.impl.setState) return;
  try {
    activeSource.impl.setState({ stageLighting: currentStageLighting });
  } catch { /* source handles its own errors */ }
}

// Sprites re-anchor on swaps and resizes; the light follows. The load
// listener matters most: a swapped sprite measures 0 (or stale) until
// the new image decodes — sync on load, not just on swap-start.
window.addEventListener("resize", syncStageOverlay);
document
  .getElementById("avatar-image")
  ?.addEventListener("load", syncStageOverlay);

function activate(settings) {
  const id = isOn(settings) ? settings.source : null;
  const target = id && sources.has(id) ? id : null;
  if (id && !target && !warnedSources.has(id)) {
    warnedSources.add(id);
    console.warn(
      `[Avatar] source "${id}" has no registered renderer — is its plugin enabled?`,
    );
  }

  if (activeSource && activeSource.id !== target) {
    try {
      activeSource.impl.unmount && activeSource.impl.unmount();
    } catch (err) {
      console.warn("[Avatar] source unmount failed:", err);
    }
    activeSource = null;
    // Hide flat-art overlays the moment their source leaves — an async
    // VRM import takes a beat, and a sprite-masked overlay left showing
    // through it reads as a lit ghost of the previous look.
    setStageLighting(currentStageLighting);
  }

  if (target && !activeSource) {
    const impl = sources.get(target);
    const token = ++mountToken;
    let mounted = true;
    try {
      const result = impl.mount(
        document.getElementById("avatar-frame"),
        settings,
      );
      // Async mounts (vrm's dynamic import): if another activate ran
      // while awaiting, this mount is stale — unmount immediately.
      if (result && typeof result.then === "function") {
        activeSource = { id: target, impl };
        result.then(() => {
          if (token !== mountToken || !activeSource ||
            activeSource.id !== target) {
            try {
              impl.unmount && impl.unmount();
            } catch { /* already gone */ }
            if (activeSource && activeSource.id === target) {
              activeSource = null;
            }
          } else {
            forwardMood();
            forwardPose();
            forwardSpecial();
            forwardStageLighting();
          }
        }).catch((err) => {
          console.warn("[Avatar] async source mount failed:", err);
          if (activeSource && activeSource.id === target) {
            activeSource = null;
          }
        });
        return;
      }
    } catch (err) {
      console.warn("[Avatar] source mount failed:", err);
      mounted = false;
    }
    if (mounted) {
      activeSource = { id: target, impl };
      forwardMood();
      forwardPose();
      forwardSpecial();
      forwardStageLighting();
    }
  }

  // The stage's light outlives look switches — re-apply for whatever
  // source is now active (shows/hides the sprite overlays, re-syncs
  // geometry; the VRM forward is replayed again after an async mount).
  setStageLighting(currentStageLighting);

  if (activeSource && activeSource.impl.settingsChanged) {
    activeSource.impl.settingsChanged(settings);
  }
}

// =============================================================================
// Built-in source: image (single stand-in)
// =============================================================================

registerSource("image", {
  mount() {},
  settingsChanged(settings) {
    const img = document.getElementById("avatar-image");
    if (!img) return;
    const src = settings.imageUrl || "";
    if (img.getAttribute("src") !== src) img.setAttribute("src", src);
  },
  setState() {},
  unmount() {
    const img = document.getElementById("avatar-image");
    if (img) img.setAttribute("src", "");
  },
});

// =============================================================================
// Built-in source: sprites (state-swapped image set)
// =============================================================================

// Mood emote state (per the conversation currently open).
let currentMood = null; // MoodSample-shaped {valence,arousal,dominance,name,at}
let specialEmote = null; // {term,url,hold} — the worn look's named action
let moodSprites = {}; // catalogue term → url[] (variant takes)
let umbrellaMap = {}; // catalogue term → umbrella term
let pickedMoodTerm = null; // settings-browser pick
let moodTake = null; // the random variant URL chosen for the current beat

function currentConversationIdFromUrl() {
  const m = location.pathname.match(/^\/c\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Random take from a variant list. */
function pickTake(urls) {
  return urls[Math.floor(Math.random() * urls.length)];
}

/** Two-tier resolution: exact-term sprite take → its umbrella's take →
 * none. The take is chosen when the BEAT lands (so it doesn't reshuffle
 * on unrelated state changes) and re-rolls when a mood re-fires. */
function refreshMoodTake() {
  const term = currentMood?.name;
  if (!term) {
    moodTake = null;
    return;
  }
  const exact = moodSprites[term];
  if (exact?.length) {
    moodTake = pickTake(exact);
    return;
  }
  const umbrella = umbrellaMap[term];
  const family = umbrella ? moodSprites[umbrella] : null;
  moodTake = family?.length ? pickTake(family) : null;
}

function moodSpriteUrl() {
  // The trigger gates the classifier's beats; deliberate beats show.
  const trigger = currentSettings?.emote?.trigger;
  if (trigger === "never" && !currentMood?.deliberate) return null;
  return currentMood?.name ? moodTake : null;
}

/** Static images crossfade in TWO LAYERS (see avatar.css): the incoming
 * image preloads, swaps UNDERNEATH while the old one still shows, and
 * the #avatar-image-fade overlay holds the outgoing image and fades
 * away OVER it — the old way (fade to blank, swap, fade in) blinked
 * the avatar out of existence between beats. */
let spriteFadeTimer = null;

function swapSpriteSrc(img, url) {
  if (img.getAttribute("src") === url) return;
  const fade = document.getElementById("avatar-image-fade");
  const doSwap = () => {
    const outgoing = img.getAttribute("src");
    img.setAttribute("src", url);
    if (!fade || !outgoing) return;
    // The standby overlay pair masks to the incoming sprite NOW — its
    // rasterization rides the crossfade, off-eyes (see prewarm). After
    // the no-fade guard: a swap with no fade must not arm mask-holding
    // machinery it can never land.
    prewarmStageOverlayMask(url);
    // A swap landing mid-fade must not disturb the fade in flight: the
    // old hide timer would cut the new fade dead, and resetting opacity
    // to full would flash the outgoing sprite back bright (the
    // interrupted-crossfade bounce). Cancel the timer; a fade already
    // running keeps its current opacity, fresh fades start opaque.
    if (spriteFadeTimer) {
      clearTimeout(spriteFadeTimer);
      spriteFadeTimer = null;
    }
    // The mid-flight opacity must be read BEFORE any style mutation:
    // a computed read between display:"" and opacity:"1" flushes a
    // rendered 0, and the reveal then phantom-transitions 0→1 — the
    // crossfade degrades to a near-hard cut with a ghost.
    const current = parseFloat(getComputedStyle(fade).opacity);
    fade.setAttribute("src", outgoing);
    fade.style.display = "";
    if (!(current > 0 && current < 1)) fade.style.opacity = "1";
    // The fade must sit exactly on the base image — in LAYOUT
    // coordinates (offsetLeft, the overlays' discipline): a
    // getBoundingClientRect measurement is POST-zoom, and the fade's own
    // box then re-applies the sprite-zoom transform, double-shifting it
    // (with a 1.95 zoom the ghost painted ~157px left of the avatar).
    fade.style.left = img.offsetLeft + "px";
    // Two frames so the transition runs from the held opacity.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        fade.style.opacity = "0";
        spriteFadeTimer = window.setTimeout(() => {
          fade.style.display = "none";
          fade.removeAttribute("src");
          spriteFadeTimer = null;
          // The crossfade is over — the pre-rasterized pair flips live,
          // instant, no rasterization frame.
          flipStageOverlayPair();
        }, 200);
      });
    });
  };
  const pre = new Image();
  pre.onload = doSwap;
  pre.onerror = doSwap; // a broken URL still swaps (better than a stuck fade)
  pre.src = url;
}

function applySprite(settings) {
  // Only the image/sprites sources own #avatar-image — with the VRM
  // source active the mood routes through setState, and painting the
  // sprite here would ghost it behind the 3D canvas. Priority: the
  // active special emote → the live mood beat → the base image (beats
  // window out → rest). The base is the look's neutral sprite, else its
  // stand-in picture: an image look has no sprite set, and this runs
  // after every settings apply — an empty fallback here crossfaded the
  // stand-in out moments after the pane came on.
  if (activeSource && activeSource.id === "vrm") return;
  const img = document.getElementById("avatar-image");
  if (!img) return;
  const sp = settings.sprites || {};
  swapSpriteSrc(
    img,
    specialEmote?.url || moodSpriteUrl(settings) || sp.neutral ||
      settings.imageUrl || "",
  );
  syncStageOverlay();
}

// =============================================================================
// Beat lifecycle — windows tick only while the page is WATCHED
// =============================================================================

/** The sprite beat's watched-seconds window. The VRM renderer owns its
 * own window (clip loops) — this runs only for image/sprite looks. */
let beatWindowTimer = null;
let beatWatchedMs = 0;

function armBeatWindow() {
  if (beatWindowTimer) {
    clearInterval(beatWindowTimer);
    beatWindowTimer = null;
  }
  // Held states hold until changed — deliberate beats that asked to
  // hold, and held special emotes.
  if (currentMood?.deliberate && currentMood?.hold) return;
  if (specialEmote?.hold && !currentMood) return;
  const seconds = currentSettings?.emote?.windowSeconds ?? 5;
  beatWatchedMs = 0;
  beatWindowTimer = setInterval(() => {
    if (document.visibilityState !== "visible") return; // held, unwatched
    beatWatchedMs += 250;
    if (beatWatchedMs >= seconds * 1000) {
      clearInterval(beatWindowTimer);
      beatWindowTimer = null;
      currentMood = null;
      specialEmote = null;
      refreshMoodTake();
      if (currentSettings) applySprite(currentSettings);
    }
  }, 250);
}

// =============================================================================
// Speech timeline — sentence beats walked against playback progress
// =============================================================================

let pendingTimeline = null;
let timelineIdx = -1;

/** A speech-progress report from the voice pipeline (fraction 0..1 of
 * the utterance). Walks the parked sentence timeline: each crossing
 * fires that beat locally (same path as SSE beats — take re-rolls,
 * forwarding, windowing). */
function walkSpeechTimeline(progress) {
  if (!pendingTimeline || !pendingTimeline.length) return;
  let idx = -1;
  for (let i = 0; i < pendingTimeline.length; i++) {
    if (pendingTimeline[i].charFraction <= progress) idx = i;
    else break;
  }
  if (idx === timelineIdx || idx === -1) return;
  timelineIdx = idx;
  setMood(pendingTimeline[idx], null, true);
}

/**
 * A mood beat arrived (SSE push or conversation-open fetch). Ignored
 * when it belongs to a different conversation than the one open —
 * moods never bleed across conversations. A payload carrying a
 * `timeline` (speech trigger) parks it instead of displaying — beats
 * only show while the entity's voice actually plays; speech-trigger
 * beats arriving WITHOUT a timeline (the on-open fetch) don't show at
 * all (speech isn't playing on page open).
 *
 * A payload with `special` is a SPECIAL emote — the worn look's freely
 * named deliberate action (sprite artwork). It replaces any mood; a
 * held one stays until the next beat or reset, a plain one lives its
 * window like any beat.
 */
function setMood(sample, conversationId, fromTimeline) {
  if (conversationId) {
    const cur = currentConversationIdFromUrl();
    if (cur && cur !== conversationId) return;
  }
  if (sample?.timeline) {
    pendingTimeline = sample.timeline;
    timelineIdx = -1;
    return;
  }
  // An INFERRED beat never displaces a live special — the entity's
  // deliberate performance owns the pane until its window ends (or,
  // held, until they change it). Deliberate beats and other specials
  // still replace it. Without this, the classifier scoring the rest of
  // the same turn (or the turn-end standing-mood refetch) killed the
  // performance the instant the tool call finished.
  if (specialEmote && sample && !sample.special && sample.deliberate !== true) {
    return;
  }
  const trigger = currentSettings?.emote?.trigger;
  if (
    !fromTimeline && !sample?.deliberate &&
    (trigger === "speech" || trigger === "never")
  ) {
    return;
  }
  // Any plain beat ends an active special.
  if (!sample?.special) specialEmote = null;
  currentMood = sample && typeof sample === "object" &&
      sample.name !== undefined
    ? sample
    : null;
  if (sample?.special) {
    const takes = currentSettings?.specialEmotes?.[sample.special] ?? [];
    specialEmote = takes.length
      ? {
        term: sample.special,
        url: takes[Math.floor(Math.random() * takes.length)],
        hold: sample.hold === true,
      }
      : null;
  }
  refreshMoodTake();
  if (currentSettings) applySprite(currentSettings);
  forwardMood();
  forwardPose();
  forwardSpecial();
  const windowable = specialEmote && !specialEmote.hold
    ? true
    : !!(currentMood && !(currentMood.deliberate && currentMood.hold));
  if (windowable && activeSource && activeSource.id !== "vrm") {
    armBeatWindow();
  } else if (beatWindowTimer) {
    clearInterval(beatWindowTimer);
    beatWindowTimer = null;
  }
}

registerSource("sprites", {
  mount(frame, settings) {
    applySprite(settings);
  },
  settingsChanged(settings) {
    applySprite(settings);
  },
  setState() {},
  unmount() {
    const img = document.getElementById("avatar-image");
    if (img) img.setAttribute("src", "");
  },
});

// =============================================================================
// Built-in source: vrm (three.js + three-vrm, lazy)
// =============================================================================

registerSource("vrm", {
  impl: null,
  async mount(frame, settings) {
    if (!frame || !settings.vrmModelUrl) return;
    // The canvas owns the pane — clear any sprite left over from the
    // image/sprites source.
    const img = document.getElementById("avatar-image");
    if (img) img.setAttribute("src", "");
    const { createVrmRenderer } = await import("/js/avatar-vrm.js");
    this.impl = createVrmRenderer(frame, settings);
  },
  settingsChanged(settings) {
    if (this.impl) this.impl.reload(settings);
  },
  setState(state) {
    if (this.impl) this.impl.setState(state);
  },
  async unmount() {
    if (this.impl) {
      await this.impl.dispose();
      this.impl = null;
    }
  },
});

// =============================================================================
// Shell wiring (unchanged behavior from phase 1 + activate)
// =============================================================================

/**
 * The pane is a conversation-view companion: it shows only when a
 * conversation is open (#messages is the conversation-view gate — the
 * same marker voice.js keys on), never over settings views or the
 * empty state, even with the mode on.
 */
function inConversationView() {
  return document.getElementById("messages") !== null;
}

function isOn(settings) {
  return settings.enabled !== false && settings.mode !== "off";
}

function updateForView(on) {
  const inConv = inConversationView();
  const pane = document.getElementById("avatar-pane");
  if (pane) pane.hidden = !on || !inConv;
  // Side-mode layout (the floating conversation column) is
  // conversation-only too — settings and the empty state span the
  // window even with the mode on.
  document.body.classList.toggle("avatar-in-conversation", on && inConv);
}

/** The view can change under the pane with no htmx:afterSwap — a direct
 * /c/:id load and a brand-new conversation both write #chat's content with
 * innerHTML. The settings fetch usually resolves first, so updateForView
 * saw no #messages and nothing re-asked: the pane stayed hidden after a
 * reload with the mode on. The gate re-reads on every rebuild of #chat's
 * children (childList alone — streamed bubbles land deeper, under
 * #messages, and never touch it). */
let viewObserver = null;

function watchConversationView() {
  if (viewObserver) return;
  const chat = document.getElementById("chat");
  if (!chat) return;
  viewObserver = new MutationObserver(() => {
    if (currentSettings) updateForView(isOn(currentSettings));
  });
  viewObserver.observe(chat, { childList: true });
}

// The layout breakpoint — the ONLY matchMedia for avatar geometry. CSS
// and the VRM framing read the body attribute; only this module watches
// the query (and only when the avatar is on).
const columnLayout = window.matchMedia("(min-width: 900px)");
columnLayout.addEventListener("change", () => {
  if (currentSettings) applyGeometry();
});

/** Stacked below the breakpoint or whenever the visual novel lock is on;
 * column (side-by-side) on widescreen when unlocked. Voice calls
 * collapse to the stacked presentation when voiceFocus says the avatar
 * is the call (the entity centers; the docked bar owns the bottom —
 * exactly the mobile presentation, now on desktop too). */
function applyGeometry() {
  const locked = currentSettings?.vnLock === true;
  const voiceCollapse = currentSettings?.voiceFocus !== "chat" &&
    document.body.classList.contains("voice-active");
  document.body.dataset.avatarGeometry =
    locked || voiceCollapse || !columnLayout.matches ? "stacked" : "column";
}

function apply(settings) {
  currentSettings = settings;
  const on = isOn(settings);
  document.body.classList.toggle("avatar-on", on);
  document.body.dataset.avatarMode = on ? "on" : "off";
  document.body.dataset.avatarSide = settings.side;
  applyGeometry();

  // Per-mode knobs consumed by avatar.css (and avatar-vrm.js's column
  // math for --avatar-col-frac's twin).
  document.body.style.setProperty(
    "--avatar-text-scale",
    String(settings.vnTextScale ?? 1),
  );
  document.body.style.setProperty(
    "--avatar-msg-spacing",
    String(settings.vnMessageSpacing ?? 1),
  );
  document.body.style.setProperty(
    "--avatar-col-frac",
    (settings.sideColumnWidth ?? 60) + "%",
  );

  // Per-look sprite scale (avatar.css transforms the frame's imgs with
  // it; the fade overlay rides the same var so crossfades stay aligned).
  document.getElementById("avatar-frame")?.style.setProperty(
    "--avatar-sprite-zoom",
    String(settings.spriteZoom ?? 1),
  );

  watchConversationView();
  updateForView(on);
  activate(settings);
  loadMoodSprites();
  fetchMoodForCurrentConversation();

  window.dispatchEvent(
    new CustomEvent("psycheros:avatar-changed", { detail: settings }),
  );
}

/** Refresh the mood-sprite resolution table from the server — composed
 * for the OPEN conversation (it wears its own look when dressed). */
async function loadMoodSprites() {
  try {
    const conversationId = currentConversationIdFromUrl();
    const qs = conversationId ? `?conversationId=${conversationId}` : "";
    const res = await fetch(`/api/avatar/mood-sprites${qs}`);
    if (!res.ok) return;
    const body = await res.json();
    moodSprites = {};
    umbrellaMap = {};
    for (const s of body.sprites || []) {
      moodSprites[s.term] = Array.isArray(s.urls) ? s.urls : [];
    }
    // The umbrella for EVERY catalogue term comes from the vocabulary
    // grouping — uploaded sprites alone only cover their own terms, and
    // the named mood usually has no exact sprite (that's the umbrella
    // tier's whole job: thrill → surprise without a thrill.png).
    for (const [umbrella, terms] of Object.entries(body.vocabulary || {})) {
      umbrellaMap[umbrella] = umbrella;
      for (const term of terms) {
        if (!(term in umbrellaMap)) umbrellaMap[term] = umbrella;
      }
    }
    refreshMoodTake();
    if (currentSettings) applySprite(currentSettings);
  } catch { /* keep the previous table */ }
}

/** Per-conversation mood restore: on load, settings changes, and every
 * conversation swap — the mood belongs to the conversation shown. */
async function fetchMoodForCurrentConversation() {
  const convId = currentConversationIdFromUrl();
  if (!convId) {
    currentMood = null;
    return;
  }
  try {
    const res = await fetch(
      "/api/avatar/mood?conversationId=" + encodeURIComponent(convId),
    );
    if (!res.ok) return;
    const body = await res.json();
    // A held special replays on open; a windowed one belongs to its
    // moment (an expired window can't be reconstructed anyway).
    if (body.special?.hold && body.special.term) {
      setMood({
        deliberate: true,
        special: body.special.term,
        hold: true,
      }, convId);
    } else {
      setMood(body.mood, convId);
    }
  } catch { /* neutral until the next beat */ }
}

// Conversation views and settings pages swap #chat via HTMX — re-check
// the gate after every swap, and refetch the new conversation's mood AND
// settings (both are per-conversation: moods last-wins, the worn look
// however the entity dressed this scene).
document.body.addEventListener("htmx:afterSwap", () => {
  if (currentSettings && currentSettings.mode !== "off") {
    updateForView(true);
    fetchMoodForCurrentConversation();
    window.PsycherosAvatar?.refresh();
  }
});

// =============================================================================
// Settings/API plumbing
// =============================================================================

/** Composed for the OPEN conversation — it wears its own look when the
 * entity dressed the scene; every other view wears the default. */
async function fetchSettings() {
  const conversationId = currentConversationIdFromUrl();
  const qs = conversationId ? `?conversationId=${conversationId}` : "";
  const res = await fetch(`/api/avatar/settings${qs}`);
  if (!res.ok) throw new Error(`avatar settings fetch failed: ${res.status}`);
  return await res.json();
}

async function saveSettings(partial) {
  const res = await fetch("/api/avatar/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(partial),
  });
  if (!res.ok) throw new Error(`avatar settings save failed: ${res.status}`);
  const body = await res.json();
  apply(body.settings);
  return body.settings;
}

/** The look whose edit sub-view is open (null on the main settings page
 * or outside settings). */
function currentLookKey() {
  const el = document.getElementById("look-key");
  return el && el.value ? el.value : null;
}

/** Refresh whichever settings surface is open: a look's edit sub-view
 * re-renders itself (its URL rides on data-edit-url); the main avatar
 * page refetches the fragment. Inline scripts never execute in swapped
 * fragments, so re-rendering is the safe refresh. */
function refreshSettingsSurface() {
  const chat = document.getElementById("chat");
  if (!chat) return;
  const editUrl =
    document.getElementById("settings-content")?.dataset?.editUrl;
  if (editUrl && currentLookKey()) {
    window.htmx?.ajax("GET", editUrl, { target: "#chat" });
    return;
  }
  if (document.getElementById("avatar-config-sections")) {
    fetch("/fragments/settings/avatar")
      .then((r) => (r.ok ? r.text() : null))
      .then((html) => {
        if (html) chat.innerHTML = html;
      })
      .catch(() => { /* keep current fragment */ });
  }
}

/** Live visibility for the layout fragment's geometry controls: the
 * lock only exists while the avatar is on; the side-by-side controls
 * (side + column width) only while on AND unlocked. The mode no longer
 * has a select on the page (the action drawer's show/hide owns it) —
 * read it from the applied settings. */
function updateLayoutVisibility() {
  const on = (currentSettings?.mode ?? "off") === "on";
  const locked = document.getElementById("avatar-vnlock")?.checked ?? false;
  const show = (id, visible) => {
    const el = document.getElementById(id);
    if (el) el.style.display = visible ? "" : "none";
  };
  show("avatar-vnlock-group", on);
  show("avatar-side-group", on && !locked);
  show("avatar-voice-focus-group", on && !locked);
  show("avatar-side-col-width-group", on && !locked);
}

async function upload(endpoint, file, statusEl, extraFields) {
  const formData = new FormData();
  formData.append("file", file);
  if (extraFields) {
    for (const [k, v] of Object.entries(extraFields)) {
      formData.append(k, v);
    }
  }
  const res = await fetch(endpoint, { method: "POST", body: formData });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (statusEl) statusEl.textContent = body.error || "Upload failed.";
    return null;
  }
  apply(body.settings);
  refreshSettingsSurface();
  return body.settings;
}

window.PsycherosAvatar = {
  /** Register an out-of-tree avatar source (plugin seam). */
  registerSource,

  /** Diagnostic (console): the live avatar state — active source,
   * special/mood, the settings the page holds. Support probe. */
  debugState() {
    return {
      activeSource: activeSource?.id ?? null,
      specialEmote,
      currentMood,
      trigger: currentSettings?.emote?.trigger ?? null,
      settingsSource: currentSettings?.source ?? null,
      settingsLookKey: currentSettings?.lookKey ?? null,
      settingsSpecials: Object.keys(currentSettings?.specialEmotes ?? {}),
      img: document.getElementById("avatar-image")?.src?.split("/").pop() ??
        null,
    };
  },

  /** The stage light arrived (stage.js): apply sprite overlays + forward
   * the rig to the active source. */
  setStageLighting,

  /** Load settings from the server and apply them to the shell. */
  async refresh() {
    try {
      apply(await fetchSettings());
    } catch (err) {
      console.warn("[Avatar] refresh failed:", err);
    }
  },

  /** Change the display mode (off | on; pre-merge "vn"/"side" fold to
   * "on" server-side), applied live. */
  async setMode(mode) {
    return await saveSettings({ mode: mode === "vn" || mode === "side" ? "on" : mode });
  },

  /** Toggle off ↔ on (action-drawer row). */
  async cycleMode() {
    const next = (currentSettings?.mode ?? "off") === "off" ? "on" : "off";
    return await saveSettings({ mode: next });
  },

  /** Save the fragment's selects in one overlay: side and the emote
   * trigger. (Mode has no select anymore — the action drawer's
   * show/hide row owns display.) */
  async saveFromUI() {
    const sideEl = document.getElementById("avatar-side");
    const triggerEl = document.getElementById("avatar-emote-trigger");
    updateLayoutVisibility();
    const partial = {};
    const showSide = (currentSettings?.mode ?? "off") === "on" &&
      !(document.getElementById("avatar-vnlock")?.checked);
    if (sideEl && showSide) partial.side = sideEl.value;
    if (triggerEl) partial.emoteTrigger = triggerEl.value;
    return await saveSettings(partial);
  },

  /** Save the emote window entries + the lingering-expression percent
   * (UI percent → settings fraction). */
  async saveEmoteWindowsFromUI() {
    const loopsEl = document.getElementById("avatar-emote-loops");
    const secondsEl = document.getElementById("avatar-emote-seconds");
    const residualEl = document.getElementById("avatar-emote-residual");
    const partial = {};
    if (loopsEl) partial.emoteWindowLoops = parseInt(loopsEl.value, 10);
    if (secondsEl) partial.emoteWindowSeconds = parseInt(secondsEl.value, 10);
    if (residualEl && residualEl.value !== "") {
      partial.emoteResidual =
        Math.min(100, Math.max(0, parseInt(residualEl.value, 10))) / 100;
    }
    return await saveSettings(partial);
  },

  /** The keep-chat-during-calls toggle: centering the avatar is the
   * default; checked is the exception — the conversation stays beside
   * it. */
  async saveVoiceFocusFromUI() {
    const el = document.getElementById("avatar-voice-focus");
    if (!el) return;
    return await saveSettings({ voiceFocus: el.checked ? "chat" : "avatar" });
  },

  /** Save the visual-novel lock toggle; the side controls follow it. */
  async saveVnLockFromUI() {
    const saved = await this.saveToggleFromUI("vnLock", "avatar-vnlock");
    updateLayoutVisibility();
    return saved;
  },

  /** Master switch: enabling shows the avatar immediately (the server
   * flips display on) — refresh so the config sections match the new
   * reality. */
  async saveEnabledFromUI() {
    const el = document.getElementById("avatar-enabled");
    if (!el) return;
    const saved = await this.saveToggleFromUI("enabled", "avatar-enabled");
    refreshSettingsSurface();
    return saved;
  },

  /** Upload the stand-in image into the open look's view. */
  async uploadFromUI() {
    const fileEl = document.getElementById("look-image-file");
    const statusEl = document.getElementById("look-image-status");
    if (!fileEl || !fileEl.files || fileEl.files.length === 0) {
      if (statusEl) statusEl.textContent = "Choose an image file first.";
      return;
    }
    await upload("/api/avatar/image", fileEl.files[0], statusEl, {
      type: "standin",
      look: currentLookKey(),
    });
  },

  /** Upload the sprite look's base image. */
  async uploadSpriteFromUI() {
    const fileEl = document.getElementById("look-sprite-neutral-file");
    const statusEl = document.getElementById("look-sprite-status");
    if (!fileEl || !fileEl.files || fileEl.files.length === 0) {
      if (statusEl) statusEl.textContent = "Choose an image file first.";
      return;
    }
    await upload("/api/avatar/image", fileEl.files[0], statusEl, {
      type: "sprite-neutral",
      look: currentLookKey(),
    });
  },

  /** The view's mood pick — the next upload targets this term. */
  pickMoodTerm(term) {
    pickedMoodTerm = term;
    const label = document.getElementById("look-mood-picked");
    if (label) label.textContent = `Uploading for: ${term}`;
  },

  /** Upload a mood sprite for the picked term (or the filename's term). */
  async uploadMoodSpriteFromUI() {
    const fileEl = document.getElementById("look-mood-file");
    const statusEl = document.getElementById("look-mood-status");
    if (!fileEl || !fileEl.files || fileEl.files.length === 0) {
      if (statusEl) statusEl.textContent = "Choose an image file first.";
      return;
    }
    const fields = { type: "mood", look: currentLookKey() };
    if (pickedMoodTerm) fields.term = pickedMoodTerm;
    await upload("/api/avatar/image", fileEl.files[0], statusEl, fields);
  },

  /** Remove a mood sprite (term + variants) from the open look. */
  async deleteMoodSprite(term) {
    const look = currentLookKey();
    const qs = look ? "?look=" + encodeURIComponent(look) : "";
    const res = await fetch(
      "/api/avatar/mood-sprite/" + encodeURIComponent(term) + qs,
      { method: "DELETE" },
    );
    if (!res.ok) return;
    apply((await res.json()).settings);
    refreshSettingsSurface();
  },

  /** Upload a special emote (free name + artwork) into the open look. */
  async uploadSpecialFromUI() {
    const nameEl = document.getElementById("look-special-name");
    const fileEl = document.getElementById("look-special-file");
    const statusEl = document.getElementById("look-special-status");
    if (!fileEl || !fileEl.files || fileEl.files.length === 0) {
      if (statusEl) statusEl.textContent = "Choose an image first.";
      return;
    }
    if (!nameEl || !nameEl.value.trim()) {
      if (statusEl) statusEl.textContent = "Name the emote first.";
      return;
    }
    const result = await upload("/api/avatar/image", fileEl.files[0], statusEl, {
      look: currentLookKey(),
      type: "special",
      term: nameEl.value.trim(),
    });
    if (result) {
      if (nameEl) nameEl.value = "";
      refreshSettingsSurface();
      // The refresh replaces the view's DOM — write the confirmation
      // onto the NEW status element once the swap lands.
      setTimeout(() => {
        const el = document.getElementById("look-special-status");
        if (el) el.textContent = "Uploaded.";
      }, 600);
    }
  },

  /** Remove a special emote (term + takes) from the open look. */
  async deleteSpecialEmote(term) {
    const look = currentLookKey();
    const qs = look ? "?look=" + encodeURIComponent(look) : "";
    const res = await fetch(
      "/api/avatar/special-emote/" + encodeURIComponent(term) + qs,
      { method: "DELETE" },
    );
    if (!res.ok) return;
    apply((await res.json()).settings);
    refreshSettingsSurface();
  },

  /** Generic checkbox toggle save (e.g. the emotes switch). */
  async saveToggleFromUI(field, elId) {
    const el = document.getElementById(elId);
    if (!el) return;
    return await saveSettings({ [field]: el.checked });
  },

  /** Set the GLOBAL DEFAULT look (server validates, persists, broadcasts). */
  async makeDefaultLook(key) {
    const res = await fetch("/api/avatar/look", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: key }),
    });
    if (!res.ok) return;
    apply((await res.json()).settings);
    refreshSettingsSurface();
  },

  /** The Avatar settings page's default-look select. */
  async makeDefaultLookFromUI() {
    const el = document.getElementById("avatar-default-look");
    if (!el || !el.value) return;
    return await this.makeDefaultLook(el.value);
  },

  /** Create a look from the create view, then land in its edit view —
   * creation does NOT change the everyday default (that's an explicit
   * action in the view). */
  async createLookFromUI() {
    const nameEl = document.getElementById("look-name");
    const sourceEl = document.getElementById("look-source");
    const statusEl = document.getElementById("look-create-status");
    if (!nameEl || !nameEl.value.trim()) {
      if (statusEl) statusEl.textContent = "Give the look a name first.";
      return;
    }
    const res = await fetch("/api/avatar/look", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: nameEl.value.trim(),
        source: sourceEl ? sourceEl.value : "sprites",
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (statusEl) statusEl.textContent = body.error || "Could not create.";
      return;
    }
    apply(body.settings);
    if (body.key) {
      window.htmx?.ajax(
        "GET",
        "/fragments/settings/avatar/looks/" + encodeURIComponent(body.key),
        { target: "#chat" },
      );
    }
  },

  /** The look view's autosave (each control's onchange): name,
   * description, and the emotion override. Only the look's
   * medium-relevant window field is shown; the hidden one is CLEARED so
   * the visible fields are the whole truth. Blank fields inherit the
   * global defaults. */
  async saveLookView() {
    const key = currentLookKey();
    if (!key) return;
    const nameEl = document.getElementById("look-name");
    const descEl = document.getElementById("look-desc");
    const statusEl = document.getElementById("look-status");
    if (!nameEl || !nameEl.value.trim()) {
      if (statusEl) statusEl.textContent = "A name is required.";
      return;
    }
    const emoteEl = document.getElementById("look-emote-trigger");
    const loopsEl = document.getElementById("look-emote-loops");
    const secondsEl = document.getElementById("look-emote-seconds");
    const res = await fetch("/api/avatar/look/" + encodeURIComponent(key), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: nameEl.value.trim(),
        description: descEl ? descEl.value.trim() : "",
        emoteTrigger: emoteEl ? (emoteEl.value || null) : undefined,
        emoteWindowLoops: loopsEl
          ? (loopsEl.value !== "" ? parseInt(loopsEl.value, 10) : null)
          : null,
        emoteWindowSeconds: secondsEl
          ? (secondsEl.value !== "" ? parseInt(secondsEl.value, 10) : null)
          : null,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (statusEl) statusEl.textContent = body.error || "Could not save.";
      return;
    }
    apply(body.settings ?? await fetchSettings());
    // Re-render so the header + hub card carry the new name.
    refreshSettingsSurface();
  },

  /** Delete a look — two-click confirm (the profile pattern), then back
   * to the avatar settings page (its directory dies with it). */
  async deleteLook(key, btn) {
    if (btn && btn.dataset.confirming !== "true") {
      btn.dataset.confirming = "true";
      btn.textContent = "Really delete? Tap again";
      setTimeout(() => {
        btn.dataset.confirming = "";
        btn.textContent = "Delete look";
      }, 3000);
      return;
    }
    const res = await fetch(
      "/api/avatar/look/" + encodeURIComponent(key),
      { method: "DELETE" },
    );
    if (!res.ok) return;
    apply((await res.json()).settings ?? await fetchSettings());
    window.htmx?.ajax("GET", "/fragments/settings/avatar", {
      target: "#chat",
    });
  },

  /** Mood beat entry point (SSE + conversation-open fetch). */
  setMood,

  /** Refetch the open conversation's mood (belt-and-braces for a missed
   * SSE beat — called when a chat turn finishes). */
  async refreshMood() {
    await fetchMoodForCurrentConversation();
  },

  /** Upload the VRM model into the open look's view. */
  async uploadModelFromUI() {
    const fileEl = document.getElementById("look-model-file");
    const statusEl = document.getElementById("look-model-status");
    if (!fileEl || !fileEl.files || fileEl.files.length === 0) {
      if (statusEl) statusEl.textContent = "Choose a .vrm file first.";
      return;
    }
    await upload("/api/avatar/model", fileEl.files[0], statusEl, {
      look: currentLookKey(),
    });
  },

  /** Batch motion-clip upload (.bvh/.vrma). Target comes from the
   * section: the hub's shared library or a look's private one. */
  async uploadAnimationsFromUI() {
    const section = document.getElementById("anim-section");
    const pool = section?.dataset.pool === "own" ? "own" : "shared";
    const look = section?.dataset.look;
    const fileEl = document.getElementById("anim-file");
    const statusEl = document.getElementById("anim-status");
    if (!fileEl || !fileEl.files || fileEl.files.length === 0) {
      if (statusEl) statusEl.textContent = "Choose files first.";
      return;
    }
    const form = new FormData();
    for (const f of fileEl.files) form.append("files", f);
    form.append("pool", pool);
    if (look) form.append("look", look);
    if (statusEl) statusEl.textContent = "Uploading…";
    try {
      const res = await fetch("/api/avatar/animations", {
        method: "POST",
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.error) {
        if (statusEl) statusEl.textContent = body.error || "Upload failed.";
        return;
      }
      const bits = [`${body.saved.length} uploaded`];
      if (body.skipped?.length) bits.push(`${body.skipped.length} skipped`);
      if (statusEl) statusEl.textContent = bits.join(", ") + ".";
      refreshSettingsSurface();
    } catch {
      if (statusEl) statusEl.textContent = "Upload failed.";
    }
  },

  async deleteAnimationFromUI(file) {
    const section = document.getElementById("anim-section");
    const pool = section?.dataset.pool === "own" ? "own" : "shared";
    const look = section?.dataset.look;
    if (!file) return;
    const qs =
      `?pool=${pool}` + (look ? `&look=${encodeURIComponent(look)}` : "");
    const res = await fetch(
      "/api/avatar/animations/" + encodeURIComponent(file) + qs,
      { method: "DELETE" },
    );
    if (res.ok) refreshSettingsSurface();
  },

  /** Remove ALL of the look's own animation files (its override layer) —
   * the shared library is untouched. */
  async removeAllLookAnimations() {
    const key = currentLookKey();
    if (!key) return;
    const res = await fetch(
      "/api/avatar/look/" + encodeURIComponent(key) + "/anim-pool",
      { method: "DELETE" },
    );
    if (res.ok) refreshSettingsSurface();
  },

  /** The look's snapshot reference (anchor.<ext>) — what generate_image's
   * snapshot mode sends for this look. */
  async uploadAnchorFromUI() {
    const key = currentLookKey();
    const fileEl = document.getElementById("look-anchor-file");
    const statusEl = document.getElementById("look-anchor-status");
    if (!key) return;
    if (!fileEl || !fileEl.files || fileEl.files.length === 0) {
      if (statusEl) statusEl.textContent = "Choose an image first.";
      return;
    }
    const form = new FormData();
    form.append("file", fileEl.files[0]);
    const res = await fetch(
      "/api/avatar/look/" + encodeURIComponent(key) + "/anchor",
      { method: "POST", body: form },
    );
    if (res.ok) {
      refreshSettingsSurface();
    } else {
      const body = await res.json().catch(() => ({}));
      if (statusEl) statusEl.textContent = body.error || "Upload failed.";
    }
  },

  async removeAnchorFromUI() {
    const key = currentLookKey();
    if (!key) return;
    const res = await fetch(
      "/api/avatar/look/" + encodeURIComponent(key) + "/anchor",
      { method: "DELETE" },
    );
    if (res.ok) refreshSettingsSurface();
  },

  /** The view's sprite zoom slider — PATCHes the look's manifest, the
   * scale var re-applies live. */
  async setSpriteZoomFromUI() {
    const zoomEl = document.getElementById("look-sprite-zoom");
    const key = currentLookKey();
    if (!zoomEl || !key) return;
    const res = await fetch("/api/avatar/look/" + encodeURIComponent(key), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spriteZoom: parseFloat(zoomEl.value) }),
    });
    if (res.ok) apply((await res.json()).settings);
  },

  /** The view's zoom slider — PATCHes the look's manifest (per-model
   * knob), applies live, no re-render needed. */
  async setVrmZoomFromUI() {
    const zoomEl = document.getElementById("look-vrm-zoom");
    const key = currentLookKey();
    if (!zoomEl || !key) return;
    const res = await fetch("/api/avatar/look/" + encodeURIComponent(key), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vrmZoom: parseFloat(zoomEl.value) }),
    });
    if (res.ok) apply((await res.json()).settings);
  },

  /** The view's brightness slider (per-model light multiplier). */
  async setVrmBrightnessFromUI() {
    const el = document.getElementById("look-vrm-brightness");
    const key = currentLookKey();
    if (!el || !key) return;
    const res = await fetch("/api/avatar/look/" + encodeURIComponent(key), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vrmBrightness: parseFloat(el.value) }),
    });
    if (res.ok) apply((await res.json()).settings);
  },

  /**
   * Generic settings-slider save: reads a range input's value and
   * posts it as the named numeric setting. Applies live.
   */
  async saveSliderFromUI(field, elId) {
    const el = document.getElementById(elId);
    if (!el) return;
    const value = parseFloat(el.value);
    if (!isFinite(value)) return;
    return await saveSettings({ [field]: value });
  },

  /**
   * Avatar state — called by the chat stream (thinking) and the voice
   * pipeline (speaking). Sets data-state attributes on the frame (CSS
   * hooks) and forwards to the active source.
   */
  setState(state) {
    const frame = document.getElementById("avatar-frame");
    if (frame) {
      if (state.speaking !== undefined) {
        frame.dataset.speaking = state.speaking ? "true" : "false";
      }
      if (state.thinking !== undefined) {
        frame.dataset.thinking = state.thinking ? "true" : "false";
      }
      if (state.mood !== undefined) frame.dataset.mood = String(state.mood);
    }
    if (state.speechProgress !== undefined) {
      walkSpeechTimeline(state.speechProgress);
    }
    // Speech over: the final beat windows out on its own, but the
    // timeline itself is spent.
    if (state.speaking === false) {
      pendingTimeline = null;
      timelineIdx = -1;
    }
    if (activeSource && activeSource.impl.setState) {
      try {
        activeSource.impl.setState(state);
      } catch (err) {
        console.warn("[Avatar] source setState failed:", err);
      }
    }
  },

  /** Re-run layout (voice.js calls this when a call starts/ends — the
   * voice-active class flips the geometry when voiceFocus collapses). */
  relayout() {
    if (!currentSettings) return;
    applyGeometry();
    updateForView(
      currentSettings.enabled !== false && currentSettings.mode !== "off",
    );
  },

  /** True when the active avatar source declares that IT owns voice
   * playback (a performed pipeline: the take's baked audio replaces raw
   * TTS). voice.js consults this before queueing audio frames. */
  ownsVoicePlayback() {
    return activeSource?.impl?.takesOverVoicePlayback === true;
  },

  /** Diagnostic: dump the VRM's MToon materials (base vs shade color) to
   * the console table — the flat-lighting investigation. Empty unless a
   * VRM look is active. */
  debugVrmMaterials() {
    if (activeSource?.id !== "vrm" || !activeSource.impl.impl?.dumpMaterials) {
      console.warn(
        "[Avatar] debugVrmMaterials needs the VRM look active and mounted.",
      );
      return [];
    }
    const rows = activeSource.impl.impl.dumpMaterials();
    console.table(rows);
    const flat = rows.filter((r) => r.shadeSameAsBase).length;
    console.log(
      `[Avatar] ${flat}/${rows.length} materials have shade == base (no shading terminator).`,
    );
    return rows;
  },

  getState() {
    return currentSettings ? { ...currentSettings } : null;
  },
};

window.PsycherosAvatar.refresh();
