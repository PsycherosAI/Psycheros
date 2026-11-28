/**
 * VRM avatar renderer — dynamically imported by avatar.js ONLY when the
 * vrm source is active, so sessions using other sources never download
 * the vendored 3D libraries (web/vendor/, see its README).
 *
 * Model display with camera framing, random blink, subtle idle
 * breathing, look-at-camera — plus BVH idle animations from
 * .psycheros/avatar/animations/ (random cycle with crossfade; see
 * avatar-motion.js for the retarget). No lip-sync or mood reactions
 * yet — setState stores state for later passes.
 */

import * as THREE from "three";
import { GLTFLoader } from "/vendor/three/loaders/GLTFLoader.js";
import { BVHLoader } from "/vendor/three/loaders/BVHLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "/vendor/three-vrm/three-vrm.module.min.js";
import { VRMAnimationLoaderPlugin, createVRMAnimationClip, VRMLookAtQuaternionProxy } from "/vendor/three-vrm-animation/three-vrm-animation.module.min.js";
import { createBvhDriver } from "/js/avatar-motion.js";

const BLINK_MIN_MS = 2000;
const BLINK_MAX_MS = 6000;
const BLINK_DURATION_MS = 150;

// Parsed-BVH cache, module level — survives look switches and source
// remounts. Parsing is the cost (a big library parsed up front froze
// phone tabs outright, 2026-11-17); binding a parsed clip to a model is
// cheap, so parse once per URL and rebind per model. LRU order = Map
// insertion order; a library of any size holds at most this many parsed
// clips in the JS heap.
const CLIP_CACHE_MAX = 24;
const clipCache = new Map(); // url -> parsed clip (BVH result | VRMAnimation)
function cacheClip(url, bvh) {
  clipCache.delete(url);
  clipCache.set(url, bvh);
  while (clipCache.size > CLIP_CACHE_MAX) {
    clipCache.delete(clipCache.keys().next().value);
  }
}

/** VRMA driver: the pixiv clip factory retargets the parsed VRMAnimation
 * to this model; an AnimationMixer on vrm.scene performs it (bone tracks
 * + expression curves + lookAt in one clip). Same contract as the BVH
 * driver — duration, nodes() for pose snapshots, update(time) sampling —
 * plus `faceOwned`: VRMA can carry face curves, and while it does, the
 * expression loop yields (two writers on one face fight). */
function createVrmaDriver(vrmAnimation, vrm) {
  let clip;
  try {
    clip = createVRMAnimationClip(vrmAnimation, vrm);
  } catch {
    return null;
  }
  if (!clip) return null;
  const mixer = new THREE.AnimationMixer(vrm.scene);
  const action = mixer.clipAction(clip);
  action.play();
  const duration = clip.duration || vrmAnimation.duration || 1;
  const rigNodes = [];
  const bones = vrm.humanoid?.normalizedHumanBones;
  if (bones) for (const b of Object.values(bones)) rigNodes.push(b.node);
  const faceOwned =
    ((vrmAnimation.expressionTracks?.preset?.size ?? 0) +
      (vrmAnimation.expressionTracks?.custom?.size ?? 0)) > 0;
  return {
    duration,
    kind: "vrma",
    faceOwned,
    nodes() {
      return rigNodes;
    },
    update(time) {
      const t = duration > 0 ? ((time % duration) + duration) % duration : 0;
      mixer.setTime(t);
    },
    dispose() {
      try {
        mixer.stopAllAction();
        mixer.uncacheClip(clip);
      } catch { /* model already gone */ }
    },
  };
}

export function createVrmRenderer(frame, settings) {
  // Declared FIRST: applyLights' initial call reaches applyStageShade,
  // which reads `vrm` — a `let` below the lights block would still be in
  // its temporal dead zone there and throw, killing the mount (the bug
  // that made the VRM vanish on hard refresh).
  let vrm = null;
  // The VRMA lookAt track's target (named object the clip factory
  // expects in the scene); created with the model, dies with it.
  let lookAtProxy = null;
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.domElement.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;";
  frame.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  // Per-model brightness (the look manifest's vrmBrightness): scales both
  // lights. Dark-toned models render near-silhouette at default
  // intensity, and MToon ignores renderer tone mapping and post-load
  // albedo mutation — light intensity is the one lever that works.
  const ambientLight = new THREE.AmbientLight(0xffffff, 1.6);
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
  // The rig's optional accent light (the neon two-tone) — intensity 0 =
  // off when no rig wears one.
  const rimLight = new THREE.DirectionalLight(0xffffff, 0);
  scene.add(ambientLight);
  scene.add(keyLight);
  scene.add(rimLight);
  // The key light is a HEADLIGHT by default: it rides with the camera
  // (updated in the render loop), so the side of the model being looked
  // at is always the lit side — a fixed world direction let the visible
  // half fall into MToon's shade color, which read as "too dark". The
  // small offset keeps a hint of shading so the model doesn't go flat.
  // A stage rig overrides this with a WORLD-SPACE direction at 1.5× the
  // camera distance — hard, framing-independent angles (an absolute
  // offset against a distant camera dilutes the angle back toward
  // frontal, which read as "still flat").
  const keyLightOffset = new THREE.Vector3(0.5, 0.8, 0);
  let keyLightWorldDir = null;
  let rimWorldDir = null;
  function updateKeyLight() {
    const d = camera.position.length() || 1;
    if (keyLightWorldDir) {
      keyLight.position.copy(keyLightWorldDir).multiplyScalar(d * 1.5);
    } else {
      keyLight.position.copy(camera.position).add(keyLightOffset);
    }
    if (rimWorldDir) rimLight.position.copy(rimWorldDir).multiplyScalar(d * 1.5);
  }

  // The stage light (scene tool — { id, rig } | null, replayed after
  // mount by avatar.js). When worn, the rig's color + intensity ARE the
  // lights (scaled by the per-look brightness) and the rig may ANGLE the
  // key (keyDir) so shading reads — the default unlit pose keeps its
  // near-headlight. MToon's ambient is directionless (a colored ambient
  // washes flat), so rigs carry their color in the key and keep ambient
  // near-neutral — see src/stage/lighting.ts's tuning law.
  let stageLighting = null;
  function applyLights() {
    const b = (typeof brightness === "number") ? brightness : 1;
    const rig = stageLighting?.rig ?? null;
    if (rig) {
      ambientLight.color.set(rig.ambient.color);
      ambientLight.intensity = rig.ambient.intensity * b;
      keyLight.color.set(rig.key.color);
      keyLight.intensity = rig.key.intensity * b;
      keyLightWorldDir = Array.isArray(rig.keyDir)
        ? new THREE.Vector3(
          rig.keyDir[0],
          rig.keyDir[1],
          rig.keyDir[2],
        ).normalize()
        : null;
      const rim = rig.rim ?? null;
      if (rim) {
        rimLight.color.set(rim.color);
        rimLight.intensity = rim.intensity * b;
        rimWorldDir = Array.isArray(rim.keyDir)
          ? new THREE.Vector3(
            rim.keyDir[0],
            rim.keyDir[1],
            rim.keyDir[2],
          ).normalize()
          : null;
      } else {
        rimLight.intensity = 0;
        rimWorldDir = null;
      }
    } else {
      ambientLight.color.set(0xffffff);
      ambientLight.intensity = 1.6 * b;
      keyLight.color.set(0xffffff);
      keyLight.intensity = 1.0 * b;
      keyLightOffset.set(0.5, 0.8, 0);
      keyLightWorldDir = null;
      rimLight.intensity = 0;
      rimWorldDir = null;
    }
    updateKeyLight();
    applyStageShade();
  }

  // Shade depth — the drama knob the model can't provide itself. The
  // dev model's MToon shade color is only ~19% darker than base
  // (#bebebe vs #e7e7e7, measured via debugVrmMaterials), so even a
  // pure-lateral key caps out at "room lighting". When a rig declares
  // shadeDepth < 1, its shade-side materials multiply DARKER for
  // film-grade contrast; unlit restores the model's own values. Unlike
  // brightness/albedo (inert on MToon), shadeColorFactor drives the
  // shader directly and is settable in place.
  const shadeOriginals = new Map();
  function applyStageShade() {
    if (!vrm) return;
    const depth = stageLighting?.rig?.shadeDepth ?? null;
    vrm.scene.traverse((o) => {
      const mats = o.material
        ? (Array.isArray(o.material) ? o.material : [o.material])
        : [];
      for (const m of mats) {
        const shade = m.shadeColorFactor ??
          m.uniforms?.shadeColorFactor?.value ?? null;
        if (!shade || !shade.isColor) continue;
        if (!shadeOriginals.has(m)) shadeOriginals.set(m, shade.clone());
        const orig = shadeOriginals.get(m);
        if (depth && depth < 1) shade.copy(orig).multiplyScalar(depth);
        else shade.copy(orig);
      }
    });
  }
  let brightness = settings.vrmBrightness ?? 1;
  applyLights();

  const clock = new THREE.Clock();
  let disposed = false;
  let nextBlinkAt = performance.now() + BLINK_MIN_MS +
    Math.random() * (BLINK_MAX_MS - BLINK_MIN_MS);
  let blinkStart = -1;
  let loadSeq = 0;
  const state = {
    speaking: false,
    thinking: false,
    mood: null, // MoodSample-shaped, from setMood
    special: null, // {term,url,hold} — the look's named deliberate action
    moodDeliberate: false, // deliberate beats ignore the emotes switch
    moodUmbrella: null, // resolved umbrella term (avatar.js owns the map)
    viseme: null, // {v, volume, at} from the voice pipeline's lipsync
  };
  let lastW = Math.max(frame.clientWidth, 1);
  let lastH = Math.max(frame.clientHeight, 1);

  // --- mood expressions ---
  //
  // VRM standard presets mapped from the umbrella tier, as ordered
  // fallback lists (models differ — this one ships no "relieved", so
  // affection lands on happy). Fear has no standard preset — wide-eyed
  // surprised reads closest. Custom model expressions win when their
  // name matches the mood term exactly.

  const UMBRELLA_TO_PRESETS = {
    joy: ["happy"],
    anger: ["angry"],
    sadness: ["sad"],
    surprise: ["surprised"],
    affection: ["relieved", "happy"],
    fear: ["surprised"],
  };
  let availableExpressions = new Set();
  const exprCurrent = new Map(); // managed names only (blink excluded)
  const exprManaged = new Set();
  // The emotes master switch: tracked through reload so a mid-session
  // toggle eases expressions to neutral and returns mood clips to idle
  // (the held-state default would otherwise keep the last emote on).
  let emotesOn = settings.emotesEnabled !== false;

  function captureExpressions() {
    availableExpressions = new Set();
    const em = vrm?.expressionManager;
    if (!em) return;
    for (const e of em.expressions ?? []) {
      if (e.expressionName) availableExpressions.add(e.expressionName);
    }
  }

  /** At beat end: keep a light version of the face on (the residual) —
   * 0 residual parks nothing and the face rests as before. */
  function parkResidual(mood) {
    const residual = settings.emote?.residual ?? 0.2;
    residualMood = mood && residual > 0
      ? {
        name: mood.name,
        umbrella: state.moodUmbrella,
        intensity: peakIntensity(mood) * residual,
      }
      : null;
  }

  /** The beat's full-face intensity (the same math the live beat uses). */
  function peakIntensity(mood) {
    return Math.min(
      1,
      Math.max(
        0.45,
        (Math.abs(mood.valence) + Math.abs(mood.arousal) +
          Math.abs(mood.dominance)) * 2.2,
      ),
    );
  }

  function updateExpressions(delta) {
    const em = vrm?.expressionManager;
    if (!em) return;
    // A face-performing VRMA clip owns the face: its expression curves
    // play through the mixer, and our writes would fight them. The
    // speech mouth stays ours (visemes are load-bearing).
    const vrmaFace = currentDriver?.kind === "vrma" &&
      currentDriver.faceOwned === true;
    const desired = new Map();
    // The trigger gates the CLASSIFIER's beats; deliberate beats (the
    // tool) always show (owner's ruling 2026-11-12). A deliberate beat
    // windows like any beat UNLESS it asked to hold.
    let mood = emotesOn || state.moodDeliberate ? state.mood : null;
    // Clipless beats (no matched clip — beatDriver null): the window is
    // N watched SECONDS, accumulated only while the page is visible.
    // Beats whose clip is playing own their window in updateMotion.
    if (
      mood && !(mood.deliberate && mood.hold) && !beatDriver &&
      state.moodDeliberate === false
    ) {
      if (document.visibilityState === "visible") beatWatchedSec += delta;
      if (beatWatchedSec >= (settings.emote?.windowSeconds ?? 5)) {
        parkResidual(mood);
        state.mood = null;
        mood = null;
        beatWatchedSec = 0;
      }
    } else if (!mood) {
      beatWatchedSec = 0;
    }
    if (mood?.name && !vrmaFace) {
      // Exact custom expression first, else the umbrella presets in
      // fallback order.
      let name = null;
      if (availableExpressions.has(mood.name)) name = mood.name;
      else {
        for (const preset of UMBRELLA_TO_PRESETS[state.moodUmbrella ?? ""] ?? []) {
          if (availableExpressions.has(preset)) {
            name = preset;
            break;
          }
        }
      }
      if (name) {
        desired.set(name, peakIntensity(mood));
      }
    } else if (emotesOn && residualMood && !vrmaFace) {
      // The lingering face: a light version of the last beat holds
      // until the next beat replaces it.
      if (availableExpressions.has(residualMood.name)) {
        desired.set(residualMood.name, residualMood.intensity);
      } else {
        for (
          const preset of UMBRELLA_TO_PRESETS[residualMood.umbrella ?? ""] ??
            []
        ) {
          if (availableExpressions.has(preset)) {
            desired.set(preset, residualMood.intensity);
            break;
          }
        }
      }
    }
    // Speaking mouth: viseme-driven when the voice pipeline feeds fresh
    // lip-sync (wawa-lipsync classifying the live TTS audio — vowels map
    // to VRM's standard mouth shapes, consonants to their nearest; PP is
    // lips-closed = no expression). The old sine jaw remains as the
    // fallback for speaking without viseme data.
    if (state.speaking) {
      const vis = state.viseme;
      if (vis && Date.now() - vis.at < 200) {
        const VOWEL_TO_EXPR = { aa: "aa", E: "ee", I: "ih", O: "oh", U: "ou" };
        const CONSONANT_TO_EXPR = {
          FF: "ih",
          TH: "ih",
          CH: "ih",
          SS: "ih",
          DD: "aa",
          kk: "oh",
          nn: "aa",
          RR: "oh",
          PP: null,
        };
        const expr = VOWEL_TO_EXPR[vis.v] ?? CONSONANT_TO_EXPR[vis.v];
        if (expr && availableExpressions.has(expr)) {
          // The classifier's volume is dB-compressed (speech reads
          // ~0.55-0.75 regardless of actual loudness) — map the useful
          // band of that range onto the mouth, so loudness still reads.
          const intensity = Math.min(
            1,
            Math.max(0.15, ((vis.volume || 0) - 0.45) * 3),
          );
          desired.set(expr, Math.max(desired.get(expr) ?? 0, intensity));
          // The jaw rides UNDER the shape: most vowel expressions are
          // lip morphs with little opening (only "aa" drops the jaw), so
          // shape-only driving reads as a barely-moving mouth. Volume
          // opens the jaw; the classified viseme shapes the lips over it.
          if (
            expr !== "aa" && vis.v !== "PP" &&
            availableExpressions.has("aa")
          ) {
            desired.set(
              "aa",
              Math.max(desired.get("aa") ?? 0, intensity * 0.55),
            );
          }
        }
      } else if (availableExpressions.has("aa")) {
        desired.set(
          "aa",
          (Math.sin(performance.now() / 90) * 0.5 + 0.5) * 0.45,
        );
      }
    }
    for (const name of desired.keys()) exprManaged.add(name);
    // Mouth expressions SNAP (~3x the ease rate of mood faces — moods
    // glide, speech articulates; a shared rate gave the mouth the slow
    // Deer-God drift).
    const MOUTH = new Set(["aa", "ih", "ou", "ee", "oh"]);
    for (const name of exprManaged) {
      // VRMA face: only the speech mouth writes; every other expression
      // belongs to the clip.
      if (vrmaFace && !MOUTH.has(name)) continue;
      const target = desired.get(name) ?? 0;
      const current = exprCurrent.get(name) ?? 0;
      const rate = MOUTH.has(name) ? 18 : 6;
      const next = current + (target - current) * Math.min(1, delta * rate);
      exprCurrent.set(name, next);
      em.setValue(name, next);
    }
  }

  // --- relaxed stance (when no animation files exist, drop the T-pose
  // procedurally by lowering the upper arms toward the body; BVH clips
  // override these rotations once they play) ---

  function relaxArms() {
    const hips = vrm.humanoid.getNormalizedBoneNode("hips");
    if (!hips) return;
    vrm.scene.updateMatrixWorld(true);
    const hipsX = hips.getWorldPosition(new THREE.Vector3()).x;
    const down = THREE.MathUtils.degToRad(65);
    for (const name of ["leftUpperArm", "rightUpperArm"]) {
      const arm = vrm.humanoid.getNormalizedBoneNode(name);
      if (!arm) continue;
      const armX = arm.getWorldPosition(new THREE.Vector3()).x;
      // Rotating around local Z lowers the arm; the sign depends on
      // which side of the hips the arm hangs.
      arm.rotation.z = armX > hipsX ? -down : down;
    }
  }

  // --- framing (mode-adaptive) ---
  //
  // vn: a bust shot — head to hips filling ~70% of the canvas height,
  // centered, minimal headroom. side (desktop only): knees-up at ~78%
  // height, with the camera slid sideways so the model sits on its side
  // of the screen. Frames derive from the model's bounding box
  // (hair/skirt included) plus humanoid bones for the cut points, so
  // nothing gets cropped by accident. No setViewOffset: cropping a side
  // region of the frame while the model renders at frame center leaves
  // the model outside the crop — invisible.
  //
  // The user-tunable vrmZoom (settings, 0.5–3) divides the framing
  // distance — higher = closer/bigger.

  // The framing has two speeds: SNAP on structural changes (model load,
  // mode/breakpoint/zoom/resize) and EASED follow during animation —
  // clips that kneel, crouch, or lean move the body out of a static
  // frame, so the live pose is re-measured periodically and the camera
  // glides to track it (hysteresis keeps loop noise from twitching).

  let framingTarget = null; // {dist, midY, shiftPx, sideActive}
  let reframeClock = 0;
  const REFRAME_INTERVAL = 0.6;
  const REFRAME_HYSTERESIS = 0.05;

  function computeFraming() {
    if (!vrm) return null;
    vrm.scene.updateMatrixWorld(true);
    const hips = vrm.humanoid.getNormalizedBoneNode("hips");
    const box = new THREE.Box3().setFromObject(vrm.scene);
    if (!hips || box.isEmpty()) return null;
    const hipsY = hips.getWorldPosition(new THREE.Vector3()).y;
    const side = document.body.dataset.avatarSide || "left";
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const zoom = settings.vrmZoom && isFinite(settings.vrmZoom)
      ? Math.min(Math.max(settings.vrmZoom, 0.5), 3)
      : 1;
    // Geometry comes from the body attribute avatar.js maintains (vnLock
    // + the breakpoint) — the framing never watches the viewport itself.
    const sideLayoutActive =
      document.body.dataset.avatarGeometry === "column";

    let top, bottom, fit, marginFrac = 0.02;
    if (sideLayoutActive) {
      // Knees-up span, anchored from the top like vn — fixed headroom,
      // the knees land wherever the fit puts them.
      const kneeL = vrm.humanoid.getNormalizedBoneNode("leftKnee");
      const kneeR = vrm.humanoid.getNormalizedBoneNode("rightKnee");
      const kneeY = kneeL || kneeR
        ? (kneeL && kneeR
          ? (kneeL.getWorldPosition(new THREE.Vector3()).y +
            kneeR.getWorldPosition(new THREE.Vector3()).y) / 2
          : (kneeL ?? kneeR).getWorldPosition(new THREE.Vector3()).y)
        : box.min.y + (box.max.y - box.min.y) * 0.35;
      top = box.max.y;
      bottom = kneeY;
      fit = 0.94;
      marginFrac = 0.03;
    } else {
      // Bust shot anchored to the OPEN space: the glass panel covers
      // the bottom ~35% of the canvas (avatar.css), so fit the
      // head→hips span into the visible 65%, tucked against the top
      // edge — the torso reads as continuing down behind the panel.
      top = box.max.y;
      bottom = hipsY;
      fit = 0.65 * 0.98;
    }
    const spanY = Math.max(top - bottom, 0.001);
    const dist = spanY / (2 * tanHalf * fit) / zoom;
    let midY = (top + bottom) / 2;

    // Vertical anchor: place the span from marginFrac off the canvas
    // top downward. A subject above the look-at point renders above
    // screen center: lookY = midY - (0.5 - c)·Hw.
    const c = marginFrac + fit / 2;
    const worldH = 2 * dist * tanHalf;
    midY = midY - (0.5 - c) * worldH;

    // Side placement shifts the PROJECTED FRAME, never the camera: a
    // laterally offset camera views the model off-axis (the 3/4 angle).
    // The crop window shifts the image the opposite way: a window moved
    // right shows center content left of frame-center. Width formula
    // mirrors avatar.css (--avatar-col-frac default 60%, capped at
    // 960px), both from the sideColumnWidth setting.
    let shiftPx = 0;
    if (sideLayoutActive) {
      const colFrac = Math.min(
        (settings.sideColumnWidth ?? 60) / 100,
        960 / lastW,
      );
      const areaCenterFrac = side === "left"
        ? (1 - colFrac) / 2
        : (1 + colFrac) / 2;
      shiftPx = -(areaCenterFrac - 0.5) * lastW;
    }
    return { dist, midY, shiftPx, sideActive: sideLayoutActive };
  }

  function applyFraming(target, snap) {
    framingTarget = target;
    if (!target) return;
    if (snap) {
      camera.position.set(0, target.midY, target.dist);
    }
    if (target.sideActive) {
      camera.setViewOffset(lastW, lastH, target.shiftPx, 0, lastW, lastH);
    } else {
      camera.clearViewOffset();
    }
    camera.rotation.set(0, 0, 0);
    camera.updateProjectionMatrix();
    if (vrm?.lookAt) vrm.lookAt.target = camera;
  }

  function frameModel() {
    applyFraming(computeFraming(), true);
  }

  /** Per-frame eased follow toward the framing target (and periodic
   * re-measure of the LIVE animated pose). */
  function easeFraming(delta) {
    if (!framingTarget) return;
    reframeClock += delta;
    if (reframeClock >= REFRAME_INTERVAL) {
      reframeClock = 0;
      const live = computeFraming();
      if (live) {
        const t = framingTarget;
        const noise = Math.abs(live.dist - t.dist) / t.dist +
          Math.abs(live.midY - t.midY) / Math.max(t.dist, 0.001);
        if (
          noise > REFRAME_HYSTERESIS || live.sideActive !== t.sideActive
        ) {
          // Structural flips snap; pose changes ease.
          applyFraming(live, live.sideActive !== t.sideActive);
        }
      }
    }
    const t = framingTarget;
    const k = 1 - Math.exp(-delta * 2.5);
    camera.position.y += (t.midY - camera.position.y) * k;
    camera.position.z += (t.dist - camera.position.z) * k;
    camera.position.x = 0;
    if (t.sideActive) {
      camera.setViewOffset(lastW, lastH, t.shiftPx, 0, lastW, lastH);
      camera.updateProjectionMatrix();
    }
  }

  // Re-frame when the GEOMETRY flips (avatar.js owns the breakpoint and
  // maintains the body attribute — this side only observes it).
  const breakpointListener = () => frameModel();
  const geometryObserver = new MutationObserver(breakpointListener);
  geometryObserver.observe(document.body, {
    attributeFilter: ["data-avatar-geometry"],
  });

  // --- model loading ---

  async function loadModel(url) {
    const seq = ++loadSeq;
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    const gltf = await loader.loadAsync(url);
    if (seq !== loadSeq || disposed) {
      VRMUtils.deepDispose(gltf.scene);
      return;
    }
    if (vrm) {
      scene.remove(vrm.scene);
      VRMUtils.deepDispose(vrm.scene);
      vrm = null;
    }
    vrm = gltf.userData.vrm;
    VRMUtils.rotateVRM0(vrm);
    if (vrm.lookAt) vrm.lookAt.target = camera;
    scene.add(vrm.scene);
    if (vrm.lookAt) {
      // Inside vrm.scene (the mixer's root — the lookAt track resolves
      // there); dies with the scene's deepDispose.
      lookAtProxy = new VRMLookAtQuaternionProxy(vrm.lookAt);
      lookAtProxy.name = "VRMLookAtQuaternionProxy";
      vrm.scene.add(lookAtProxy);
    }
    captureExpressions();
    relaxArms();
    frameModel();
    // Model swap: bound drivers reference the OLD rig's nodes — drop
    // them. loadAnimations rebinds from the clip cache (no re-parse
    // storm; the parse cache is model-independent).
    loadToken++;
    for (const d of drivers) d.dispose?.();
    drivers = [];
    idleDrivers = [];
    currentDriver = null;
    beatDriver = null;
    if (warmTimer) {
      clearTimeout(warmTimer);
      warmTimer = null;
    }
    loadAnimations();
    applyStageShade();
  }

  loadModel(settings.vrmModelUrl).catch((err) => {
    console.warn("[Avatar] VRM load failed:", err);
  });

  // --- BVH idle animations (.psycheros/avatar/animations/, served from
  // /avatar-assets/animations/): drivers write the normalized rig
  // directly each frame (see avatar-motion.js — the lab-proven
  // approach; AnimationMixer track binding does not resolve the
  // normalized rig and leaves the model still). Random cycle with a
  // 0.5s blend from a pose snapshot at each switch. With no files the
  // procedural stance + breathing carry the idle. ---

  let drivers = [];
  let currentDriver = null;
  let driverTime = 0;
  let fadeSnapshot = null; // [{node, quaternion, position}] at switch
  let fadeElapsed = -1;
  const FADE_SECONDS = 0.5;
  let cycleTimer = null;
  let lastEmoteKey = null;
  // The idle cycle draws ONLY from calm standing idles — dances,
  // exercises, sits, and big actions are emote/situational clips, and
  // letting them rotate randomly masquerades as (or buries) the mood
  // emote that fires at turn end.
  let idleDrivers = [];
  // The worn look's animation catalog (the manifest — term/umbrella ride
  // per entry) and the invalidation token async loads compare against.
  // The LAZY POOL: the manifest is the catalog; clips parse on demand
  // (idle pool up front, one per umbrella prewarmed, beats/poses load
  // their misses). An empty pool is fine — the procedural stance +
  // breathing carry the idle.
  let animManifest = []; // [{file, url, term, umbrella}]
  let loadToken = 0;
  let warmTimer = null;

  function captureRigPose() {
    const snap = [];
    const seen = new Set();
    for (const d of drivers) {
      for (const node of d.nodes()) {
        if (seen.has(node)) continue;
        seen.add(node);
        snap.push({
          node,
          quaternion: node.quaternion.clone(),
          position: node.position.clone(),
        });
      }
    }
    return snap;
  }

  function playDriver(next) {
    if (!next) return;
    // Leaving a face-performing VRMA clip: its last expression values
    // linger on the manager (the mixer never resets them) — zero the
    // face once so our expression loop eases from neutral, not from a
    // stuck performance.
    if (currentDriver?.kind === "vrma" && currentDriver !== next) {
      const em = vrm?.expressionManager;
      if (em) {
        for (const e of em.expressions ?? []) em.setValue(e.expressionName, 0);
      }
    }
    fadeSnapshot = currentDriver ? captureRigPose() : null;
    fadeElapsed = currentDriver ? 0 : -1;
    currentDriver = next;
    driverTime = 0;
  }

  function playRandomDriver() {
    // ONLY the standing idle pool — falling back to any loaded driver
    // made a library without idle-named clips rotate random EMOTION
    // clips as the resting pose. No idle pool: no idle rotation; the
    // procedural stance + breathing carry it.
    const pool = idleDrivers;
    if (!pool.length) return;
    let next = pool[Math.floor(Math.random() * pool.length)];
    if (pool.length > 1 && currentDriver) {
      let guard = 0;
      while (next === currentDriver && guard++ < 8) {
        next = pool[Math.floor(Math.random() * pool.length)];
      }
    }
    playDriver(next);
  }

  /** A mood beat arrived (keyed by timestamp — refetching the standing
   * mood must not re-trigger). Frozen time: a NAMED beat plays a
   * matching clip — exact term first (anger.bvh for anger), then the
   * same-umbrella family — ON LOOP and HOLDS it until the next beat;
   * "send a message, come back later" must still show the state. A
   * QUIET beat (or one with no matching clip) returns the body to the
   * calm idle cycle. */
  function triggerMoodAnimation(mood, umbrella) {
    // No pool at all (empty library): procedural stance carries the idle.
    if (!drivers.length && !animManifest.length) return;
    const key = `${mood?.name ?? "quiet"}:${mood?.at}`;
    if (key === lastEmoteKey) return;
    lastEmoteKey = key;
    // A sustained pose owns the body — beats move the FACE only. The
    // key still latches so the pin ending doesn't replay stale beats.
    if (posePinned) return;
    // Emotes off: no mood clips — any held one returns to idle.
    if (!emotesOn) {
      if (!cycleTimer) {
        playRandomDriver();
        cycleTimer = setInterval(playRandomDriver, 14000);
      }
      return;
    }

    // Resolution order: LOADED exact → MANIFEST exact (lazy — the exact
    // clip outranks a warm family stand-in) → loaded family → manifest
    // family (lazy). A lazy load plays when it lands unless a newer beat
    // superseded (the latched key changed).
    const playFrom = (entries) => {
      if (!entries.length) return false;
      playBeat(
        entries[Math.floor(Math.random() * entries.length)],
        mood,
        umbrella,
      );
      return true;
    };
    const lazyPlay = (entry) => {
      const key = `${mood?.name ?? "quiet"}:${mood?.at}`;
      const token = loadToken;
      ensureDriver(entry).then((driver) => {
        if (
          !driver || token !== loadToken || disposed || posePinned ||
          !emotesOn || key !== lastEmoteKey
        ) return;
        playBeat(driver, mood, umbrella);
      });
    };

    if (mood?.name && playFrom(drivers.filter((d) => d.term === mood.name))) {
      return;
    }
    const exactMiss = mood?.name
      ? animManifest.filter((e) => e.term === mood.name)
      : [];
    if (exactMiss.length) {
      lazyPlay(exactMiss[Math.floor(Math.random() * exactMiss.length)]);
    } else if (
      umbrella &&
      playFrom(drivers.filter((d) => d.umbrella && d.umbrella === umbrella))
    ) {
      return;
    } else if (umbrella) {
      const familyMiss = animManifest.find((e) => e.umbrella === umbrella);
      if (familyMiss) lazyPlay(familyMiss);
    }
    // Quiet or unmatched: calm idle.
    if (!cycleTimer) {
      playRandomDriver();
      cycleTimer = setInterval(playRandomDriver, 14000);
    }
  }

  /** Play a mood-beat clip with its window. Shared by the warm path
   * (driver already loaded) and the lazy miss path (loaded on demand). */
  function playBeat(chosen, mood, umbrella) {
    console.info(
      `[Avatar] mood beat (windowed): ${mood?.name}${umbrella ? " (" + umbrella + ")" : ""} → ${chosen.file}`,
    );
    if (cycleTimer) {
      clearInterval(cycleTimer);
      cycleTimer = null;
    }
    playDriver(chosen);
    // The beat is a gesture: N clip-loops, then the body rests (the
    // idle cycle resumes). Held deliberate beats have no window; the
    // expiry is checked in updateMotion against driverTime.
    beatDriver = currentDriver;
    beatExpiresAt = mood?.deliberate && mood?.hold
      ? Infinity
      : (chosen.duration || 4) *
        (settings.emote?.windowLoops ?? 2);
  }

  // A SUSTAINED pose pins the body: mood beats stop displacing it (the
  // face keeps emoting) until the next pose or reset.
  let posePinned = false;
  let poseSeq = 0;

  // The live beat's window: which driver is the beat, and the
  // driverTime at which it expires (N loops). Clipless beats use the
  // watched-seconds accumulator in updateExpressions instead.
  let beatDriver = null;
  let beatExpiresAt = Infinity;
  let beatWatchedSec = 0;
  // The LINGERING expression (VRM looks, face only): when a beat's
  // window ends, its expression holds at `residual` intensity until the
  // next beat, a deliberate emote, or a reset clears it.
  let residualMood = null; // { name, umbrella, intensity }

  /** A DELIBERATE pose (the avatar tool's pose action): play the named
   * file directly, held like a mood beat. Doesn't touch the stored mood —
   * the face keeps showing what it showed. A null file is a RESET: back
   * to the calm idle cycle (and any pin releases). */
  function performPose(file, sustained) {
    poseSeq++;
    posePinned = !!sustained && !!file;
    beatDriver = null;
    beatExpiresAt = Infinity;
    beatWatchedSec = 0;
    if (!file) {
      console.info("[Avatar] pose (deliberate): reset to idle");
      if (!cycleTimer) {
        playRandomDriver();
        cycleTimer = setInterval(playRandomDriver, 14000);
      } else {
        playRandomDriver();
      }
      return;
    }
    const driver = drivers.find((d) => d.file === file);
    if (!driver) {
      // Lazy pool miss: the named file isn't loaded yet — load it, then
      // pose (unless a newer pose/reset superseded meanwhile).
      const entry = animManifest.find((e) => e.file === file);
      if (!entry) return;
      const token = loadToken;
      const seq = poseSeq;
      ensureDriver(entry).then((d) => {
        if (!d || token !== loadToken || disposed || seq !== poseSeq) return;
        if (cycleTimer) {
          clearInterval(cycleTimer);
          cycleTimer = null;
        }
        console.info(
          `[Avatar] pose (deliberate${sustained ? ", sustained" : ""}): ${file}`,
        );
        playDriver(d);
      });
      return;
    }
    console.info(
      `[Avatar] pose (deliberate${sustained ? ", sustained" : ""}): ${file}`,
    );
    if (cycleTimer) {
      clearInterval(cycleTimer);
      cycleTimer = null;
    }
    playDriver(driver);
  }

  /** A SPECIAL emote (the look's freely named deliberate action, the
   * sprite special's motion twin): lazy-load the clip on demand and
   * perform it as a deliberate beat — held beats hold (Infinity), the
   * rest window like any beat. An explicit performance supersedes a
   * sustained pose (the pin releases). */
  function performSpecial(sp) {
    if (!sp?.url || !vrm || disposed) return;
    poseSeq++;
    posePinned = false;
    beatWatchedSec = 0;
    const file = sp.url.split("/").pop().split("?")[0];
    const entry = {
      file,
      url: sp.url,
      kind: /\.vrma(\?|$)/i.test(sp.url) ? "vrma" : "bvh",
      term: null,
      umbrella: null,
    };
    const token = loadToken;
    ensureDriver(entry).then((driver) => {
      if (!driver || token !== loadToken || disposed || !vrm) return;
      if (cycleTimer) {
        clearInterval(cycleTimer);
        cycleTimer = null;
      }
      console.info(
        `[Avatar] special (deliberate${sp.hold ? ", held" : ""}): ${
          sp.term ?? file
        }`,
      );
      playDriver(driver);
      beatDriver = currentDriver;
      beatExpiresAt = sp.hold
        ? Infinity
        : (driver.duration || 4) * (settings.emote?.windowLoops ?? 2);
    });
  }

  function updateMotion(deltaSec) {
    if (!currentDriver) return;
    driverTime += deltaSec;
    // The beat's clip-loop window: when the gesture has played out, the
    // body returns to the calm idle cycle (the face eases to rest on
    // its own — updateExpressions sees the expired beat as null mood).
    if (currentDriver === beatDriver && driverTime >= beatExpiresAt) {
      parkResidual(state.mood);
      state.mood = null;
      beatDriver = null;
      beatExpiresAt = Infinity;
      playRandomDriver();
      if (!cycleTimer) cycleTimer = setInterval(playRandomDriver, 14000);
      return;
    }
    currentDriver.update(driverTime);

    // Blend from the frozen pose snapshot toward the freshly sampled
    // pose over FADE_SECONDS.
    if (fadeElapsed >= 0 && fadeSnapshot) {
      fadeElapsed += deltaSec;
      const a = Math.min(fadeElapsed / FADE_SECONDS, 1);
      for (const s of fadeSnapshot) {
        const targetQ = s.node.quaternion.clone();
        s.node.quaternion.copy(s.quaternion).slerp(targetQ, a);
        const targetP = s.node.position.clone();
        s.node.position.copy(s.position).lerp(targetP, a);
      }
      if (a >= 1) fadeElapsed = -1;
    }
  }

  function isIdleFile(file) {
    const base = file.replace(/\.bvh$/i, "");
    return /^(neutral|.*idle)/i.test(base) && !/sit|kneel|lay/i.test(file);
  }

  function bindDriver(parsed, entry) {
    const driver = entry.kind === "vrma"
      ? createVrmaDriver(parsed, vrm)
      : createBvhDriver(parsed, vrm);
    if (!driver) return null;
    driver.file = entry.file;
    driver.term = entry.term ?? null;
    driver.umbrella = entry.umbrella ?? null;
    return driver;
  }

  function refreshIdleDrivers() {
    idleDrivers = drivers.filter((d) => isIdleFile(d.file));
  }

  /** Rebind every manifest entry already in the clip cache to the live
   * model — the cheap half of a look switch (no fetch, no parse). */
  function rebindFromCache() {
    for (const d of drivers) d.dispose?.();
    drivers = [];
    for (const entry of animManifest) {
      const parsed = clipCache.get(entry.url);
      if (!parsed) continue;
      const driver = bindDriver(parsed, entry);
      if (driver) drivers.push(driver);
    }
    refreshIdleDrivers();
  }

  /** Load one manifest entry's clip (cache → fetch → parse), bind it to
   * the live model, and register the driver. Returns the bound driver or
   * null (gone stale mid-load, bad file, dead rig). */
  async function ensureDriver(entry) {
    const existing = drivers.find((d) => d.file === entry.file);
    if (existing) return existing;
    if (disposed || !vrm) return null;
    const token = loadToken;
    let parsed = clipCache.get(entry.url);
    if (!parsed) {
      try {
        const fileRes = await fetch(entry.url);
        if (!fileRes.ok) return null;
        if (entry.kind === "vrma") {
          const gltfLoader = new GLTFLoader();
          gltfLoader.register((p) => new VRMAnimationLoaderPlugin(p));
          const buffer = await fileRes.arrayBuffer();
          // GLTFLoader.parse is callback-based (no promise form) — wrap.
          const gltf = await new Promise((resolve, reject) => {
            gltfLoader.parse(buffer, "", resolve, reject);
          });
          // 3.5.5 exposes the parsed animations as an array.
          parsed = gltf.userData.vrmAnimations?.[0] ?? null;
          if (!parsed) return null;
        } else {
          // An auth-fronting proxy can answer a fetch with a 200 HTML
          // login page — BVH parsing throws on that — so check the
          // content type BEFORE parsing and skip what isn't animation
          // data.
          const type = fileRes.headers.get("content-type") ?? "";
          if (type.includes("text/html")) return null;
          parsed = new BVHLoader().parse(await fileRes.text());
        }
        cacheClip(entry.url, parsed);
      } catch (err) {
        console.warn(
          "[Avatar] skipping animation", entry.file,
          err?.message ?? err,
        );
        return null;
      }
    } else {
      cacheClip(entry.url, parsed); // refresh LRU position
    }
    if (token !== loadToken || disposed || !vrm) return null;
    const driver = bindDriver(parsed, entry);
    if (!driver) return null;
    drivers.push(driver);
    // Bound the BOUND pool too: an evicted cache entry's driver still
    // holds its track data by closure — trim beyond the cache's cap
    // (idles and whatever is playing are kept).
    while (drivers.length > CLIP_CACHE_MAX + 8) {
      const idx = drivers.findIndex((d) =>
        d !== currentDriver && d !== beatDriver && !isIdleFile(d.file)
      );
      if (idx < 0) break;
      const evicted = drivers.splice(idx, 1)[0];
      evicted?.dispose?.();
    }
    refreshIdleDrivers();
    return driver;
  }

  /** Background prewarm: one clip per umbrella, spaced out so the main
   * thread breathes between parses. Most mood beats should hit a warm
   * clip; a cold one still loads on demand at beat time. */
  function startPrewarm(token) {
    if (warmTimer) clearTimeout(warmTimer);
    const targets = [];
    const umbrellas = new Set();
    for (const e of animManifest) {
      if (!e.umbrella || isIdleFile(e.file) || umbrellas.has(e.umbrella)) {
        continue;
      }
      umbrellas.add(e.umbrella);
      targets.push(e);
    }
    let i = 0;
    const step = async () => {
      if (token !== loadToken || disposed || !vrm || i >= targets.length) {
        return;
      }
      await ensureDriver(targets[i++]);
      warmTimer = setTimeout(step, 300);
    };
    warmTimer = setTimeout(step, 500);
  }

  async function loadAnimations() {
    try {
      // The pool belongs to the WORN look — the open conversation's when
      // the entity dressed it (same URL convention as avatar.js).
      const m = location.pathname.match(/^\/c\/([^/?#]+)/);
      const qs = m ? `?conversationId=${m[1]}` : "";
      const res = await fetch(`/api/avatar/animations${qs}`);
      if (!res.ok) return;
      const list = (await res.json()).animations || [];
      if (!vrm) return;
      loadToken++;
      const token = loadToken;
      animManifest = list.map((e) => ({
        file: e.file,
        url: e.url ||
          "/avatar-assets/animations/" + encodeURIComponent(e.file),
        kind: e.kind ??
          (/\.vrma$/i.test(e.file ?? "") ? "vrma" : "bvh"),
        term: e.term ?? null,
        umbrella: e.umbrella ?? null,
      }));
      rebindFromCache();
      // Standing idles first (capped — the rotation only needs a few),
      // sequentially: a phone survives a handful of small parses spaced
      // by their own fetch latency.
      const idleEntries = animManifest
        .filter((e) => isIdleFile(e.file))
        .slice(0, 8);
      for (const entry of idleEntries) {
        if (token !== loadToken || disposed) return;
        await ensureDriver(entry);
      }
      if (token !== loadToken || disposed) return;
      // Kick only when nothing is playing (fresh mount / model swap) —
      // a manifest refetch on a settings change must not restart the
      // live idle clip or cut a held beat.
      if (!currentDriver) playRandomDriver();
      // Cycle on a fixed cadence (long clips loop within their window,
      // short ones finish and hold their last frame until the switch).
      if (!cycleTimer) cycleTimer = setInterval(playRandomDriver, 14000);
      // A mood may have arrived while the clips were loading.
      if (state.mood) triggerMoodAnimation(state.mood, state.moodUmbrella);
      startPrewarm(token);
    } catch (err) {
      console.warn("[Avatar] animations unavailable:", err);
    }
  }

  // --- idle life: blink + breathing ---

  function updateBlink(nowMs, delta) {
    if (!vrm || !vrm.expressionManager) return;
    // A face-performing VRMA clip owns the blink curve.
    if (currentDriver?.kind === "vrma" && currentDriver.faceOwned) return;
    const em = vrm.expressionManager;
    if (blinkStart < 0) {
      if (nowMs >= nextBlinkAt) blinkStart = nowMs;
      else return;
    }
    const t = (nowMs - blinkStart) / BLINK_DURATION_MS;
    if (t >= 1) {
      em.setValue("blink", 0);
      blinkStart = -1;
      nextBlinkAt = nowMs + BLINK_MIN_MS +
        Math.random() * (BLINK_MAX_MS - BLINK_MIN_MS);
      return;
    }
    // close/open triangle
    em.setValue("blink", t < 0.5 ? t * 2 : (1 - t) * 2);
  }

  let breathPhase = 0;
  function updateBreathing(delta) {
    if (!vrm) return;
    const chest = vrm.humanoid.getNormalizedBoneNode("chest");
    if (!chest) return;
    if (chest.userData.avatarBreathBase === undefined) {
      chest.userData.avatarBreathBase = chest.position.y;
    }
    breathPhase += delta * 1.6;
    chest.position.y = chest.userData.avatarBreathBase +
      Math.sin(breathPhase) * 0.012;
  }

  // --- render loop (paused while hidden) ---

  const tick = () => {
    if (disposed) return;
    const frameVisible = frame.offsetParent !== null;
    if (!document.hidden && frameVisible) {
      const delta = Math.min(clock.getDelta(), 0.1);
      updateBlink(performance.now(), delta);
      updateMotion(delta);
      updateBreathing(delta);
      updateExpressions(delta);
      if (vrm) vrm.update(delta);
      // Reframe AFTER the pose update so the measured box is live.
      easeFraming(delta);
      updateKeyLight();
      renderer.render(scene, camera);
    } else {
      clock.getDelta(); // keep the delta from accumulating across pauses
    }
    renderer.setAnimationLoop(tick);
  };
  renderer.setAnimationLoop(tick);

  // --- resize ---

  const resizeObserver = new ResizeObserver(() => {
    const w = Math.max(frame.clientWidth, 1);
    const h = Math.max(frame.clientHeight, 1);
    lastW = w;
    lastH = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    frameModel();
  });
  resizeObserver.observe(frame);

  // --- public handle ---

  return {
    /** Settings changed — reload the model if the URL changed. */
    reload(nextSettings) {
      if (disposed || !nextSettings.vrmModelUrl) return;
      const wasOn = emotesOn;
      emotesOn = (nextSettings.emote?.trigger ?? "never") !== "never";
      // A mid-session toggle OFF releases the held mood clip (the
      // expressions ease to neutral on their own next tick).
      if (wasOn && !emotesOn && !cycleTimer) {
        playRandomDriver();
        cycleTimer = setInterval(playRandomDriver, 14000);
      }
      if (typeof nextSettings.vrmBrightness === "number") {
        brightness = nextSettings.vrmBrightness;
        applyLights();
      }
      if (nextSettings.vrmModelUrl !== settings.vrmModelUrl) {
        settings = nextSettings;
        loadModel(nextSettings.vrmModelUrl).catch((err) => {
          console.warn("[Avatar] VRM reload failed:", err);
        });
      } else {
        settings = nextSettings;
        frameModel(); // layout mode may have changed — reframe
        // Cheap now (manifest JSON + cache rebind): pick up uploaded or
        // deleted clips live instead of waiting for a page refresh.
        loadAnimations();
      }
    },
    setState(next) {
      if (next.speaking !== undefined) state.speaking = !!next.speaking;
      if (next.thinking !== undefined) state.thinking = !!next.thinking;
      if (next.viseme !== undefined) state.viseme = next.viseme ?? null;
      if (next.stageLighting !== undefined) {
        stageLighting = next.stageLighting ?? null;
        applyLights();
      }
      if (next.mood !== undefined) {
        residualMood = null;
        state.mood = next.mood ?? null;
      }
      if (next.moodDeliberate !== undefined) {
        state.moodDeliberate = !!next.moodDeliberate;
      }
      if (next.moodUmbrella !== undefined) {
        state.moodUmbrella = next.moodUmbrella ?? null;
      }
      if (next.pose !== undefined) {
        performPose(next.pose?.file ?? null, !!next.pose?.sustained);
      }
      if (next.special !== undefined) {
        state.special = next.special ?? null;
        if (state.special) performSpecial(state.special);
      }
      if (state.mood) triggerMoodAnimation(state.mood, state.moodUmbrella);
    },
    /** Diagnostic (console): every MToon material's base vs shade color.
     * Shade ≈ base means the model has NO shading terminator — no key
     * angle will ever read (the flat-lighting investigation). */
    dumpMaterials() {
      const rows = [];
      if (vrm) {
        vrm.scene.traverse((o) => {
          const mats = o.material
            ? (Array.isArray(o.material) ? o.material : [o.material])
            : [];
          for (const m of mats) {
            if (m.isMToonMaterial === undefined && !m.shadeColorFactor &&
              !m.uniforms?.shadeColorFactor) continue;
            const shade = m.shadeColorFactor ??
              m.uniforms?.shadeColorFactor?.value ?? null;
            rows.push({
              mesh: o.name || "(unnamed)",
              material: m.name || "(unnamed)",
              baseColor: m.color ? "#" + m.color.getHexString() : "?",
              shadeColor: shade ? "#" + shade.getHexString() : "?",
              shadeSameAsBase: m.color && shade
                ? m.color.getHexString() === shade.getHexString()
                : null,
            });
          }
        });
      }
      return rows;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      loadSeq++;
      resizeObserver.disconnect();
      geometryObserver.disconnect();
      renderer.setAnimationLoop(null);
      if (cycleTimer) clearInterval(cycleTimer);
      if (warmTimer) clearTimeout(warmTimer);
      if (vrm) {
        scene.remove(vrm.scene);
        VRMUtils.deepDispose(vrm.scene);
        vrm = null;
      }
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
