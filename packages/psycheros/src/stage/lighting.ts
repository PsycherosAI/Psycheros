/**
 * Lighting rigs — one contract, many renderers (docs/design/stage.md,
 * phase 2).
 *
 * A rig is the stage's light: a KEY light (color + intensity + the
 * direction it comes from) and an AMBIENT fill, plus the sprite-overlay
 * recipe (blend colors for the mask-clipped gradient overlays — VRM
 * needs real lights, flat art needs blend layers).
 *
 * Tuning law (the flat-wash lesson, 2026-11-15): the COLOR lives in the
 * key light — MToon's ambient is directionless and tints the whole model
 * uniformly, so a colored ambient reads as a flat wash, not lighting.
 * Ambient stays near-neutral and dim (it's fill for the shade side), and
 * each preset angles the key (a camera-riding headlight has no
 * directional contrast to read as light). `keyDir` is the VRM renderer's
 * world-space light direction; absent = the default near-headlight. And
 * `shadeDepth` is the drama knob models can't give themselves: measured
 * on the dev model (debugVrmMaterials), MToon shade colors run only
 * ~19% darker than base — even a pure-lateral key caps at "room
 * lighting". A rig's shadeDepth multiplies the shade side darker while
 * worn; unlit restores the model's own values. No `backdrop` treatment
 * (readability is the frosted conversation panel, settled in phase 1).
 *
 * Presets are the shipped vocabulary; scenes and variations reference
 * them by id. Custom rigs (hex inline in a manifest) are a later phase —
 * the manifest field is preset-id-only for now. There is NO global
 * default rig: unlit (null) is the avatar's natural state unless a
 * scene, variation, or the entity's explicit call says otherwise.
 */

export interface LightingRig {
  key: { color: string; intensity: number };
  /** The key light's world-space direction [x, y, z] — VRM only; angles
   * the light so shading reads. */
  keyDir?: [number, number, number];
  /** VRM only: a second accent light from (usually) the opposing side —
   * the neon two-tone. Off when absent. */
  rim?:
    | { color: string; intensity: number; keyDir?: [number, number, number] }
    | null;
  ambient: { color: string; intensity: number };
  /** VRM only: multiplies the model's MToon shade colors DARKER while
   * worn (1 = the model's own values; unlit always restores them). Most
   * models ship shade only ~20% darker than base, capping drama at
   * "room lighting" — this is the film-grade contrast knob. */
  shadeDepth?: number;
  /** Blend colors for the sprite/image overlay layers (CSS colors with
   * alpha). Null/absent = flat art stays unlit. `blend` is the KEY
   * overlay's mix-blend-mode (Photoshop-flavored names, 2D sprites
   * only); the shadow overlay is always multiply. */
  sprite?: {
    topLight?: string;
    bottomShadow?: string;
    blend?: SpriteBlendMode;
  } | null;
}

export interface LightingPreset {
  id: string;
  name: string;
  rig: LightingRig;
}

export const LIGHTING_PRESETS: LightingPreset[] = [
  {
    id: "daylight",
    name: "Daylight",
    rig: {
      // Matches the renderer's native white lights — the neutral preset.
      key: { color: "#ffffff", intensity: 1.0 },
      ambient: { color: "#ffffff", intensity: 1.6 },
      sprite: null,
    },
  },
  {
    id: "golden-hour",
    name: "Golden Hour",
    rig: {
      // Near-pure lateral raking sun — diagnostic-maximum angle (the
      // flat-lighting investigation; tune back once shading is confirmed
      // visible).
      key: { color: "#ffb267", intensity: 1.4 },
      keyDir: [1, 0.12, 0.1],
      shadeDepth: 0.6,
      ambient: { color: "#ffffff", intensity: 0.45 },
      sprite: {
        topLight: "rgba(255,180,100,0.5)",
        bottomShadow: "rgba(70,40,50,0.32)",
      },
    },
  },
  {
    id: "overcast",
    name: "Overcast",
    rig: {
      // High soft key, generous neutral fill — the flat, shadowless look
      // IS the weather (the one deliberately un-dramatic rig).
      key: { color: "#e8edf4", intensity: 0.8 },
      keyDir: [0.2, 1.6, 0.3],
      // shadeDepth stays 1 — the model's own mild shading IS the soft
      // look; deepening it would betray the weather.
      ambient: { color: "#ffffff", intensity: 1.4 },
      sprite: {
        topLight: "rgba(235,240,248,0.3)",
        bottomShadow: "rgba(120,130,150,0.2)",
      },
    },
  },
  {
    id: "candlelight",
    name: "Candlelight",
    rig: {
      // Pure lateral flame, near-zero fill — maximum terminator for the
      // diagnostic pass.
      key: { color: "#ff9d45", intensity: 1.5 },
      keyDir: [1, 0.05, 0.15],
      shadeDepth: 0.4,
      ambient: { color: "#ffffff", intensity: 0.3 },
      sprite: {
        topLight: "rgba(255,160,70,0.6)",
        bottomShadow: "rgba(45,20,12,0.5)",
      },
    },
  },
  {
    id: "moonlight",
    name: "Moonlight",
    rig: {
      // Cool hard key high-lateral, thin fill.
      key: { color: "#9fc0ec", intensity: 1.3 },
      keyDir: [0.95, 0.5, 0],
      shadeDepth: 0.35,
      ambient: { color: "#ffffff", intensity: 0.3 },
      sprite: {
        topLight: "rgba(170,200,245,0.45)",
        bottomShadow: "rgba(10,18,45,0.5)",
      },
    },
  },
  {
    id: "neon",
    name: "Neon",
    rig: {
      // The nightclub: near-dark room with a faint PINK glow in the air
      // (colored ambient is safe as atmosphere at this intensity — the
      // flat-wash lesson was ambient CARRYING the look at 0.4+), a hot
      // pink key from above-behind one shoulder, cyan rim opposing low
      // (the two-tone), shade crushed toward silhouette.
      key: { color: "#ff4fbe", intensity: 1.8 },
      keyDir: [-0.45, 0.9, -1],
      rim: { color: "#37f2e6", intensity: 1.2, keyDir: [0.9, 0.4, -0.5] },
      shadeDepth: 0.18,
      ambient: { color: "#ffd9f2", intensity: 0.22 },
      sprite: {
        topLight: "rgba(255,80,190,0.7)",
        bottomShadow: "rgba(8,35,55,0.6)",
      },
    },
  },
];

const PRESETS_BY_ID = new Map(LIGHTING_PRESETS.map((p) => [p.id, p]));

export function isLightingPresetId(id: string): boolean {
  return PRESETS_BY_ID.has(id);
}

/** The preset by id, or null. */
export function getLightingPreset(id: string): LightingPreset | null {
  return PRESETS_BY_ID.get(id) ?? null;
}

// =============================================================================
// Custom lights — the user-authored library (Settings > Scenes)
// =============================================================================

/** The KEY overlay's blend mode on 2D sprites — CSS/Photoshop names.
 * soft-light = subtle photographic, overlay = punchy contrast, screen =
 * glow (washes dark lineart at strength), multiply = darkens, color =
 * pure tint (hue/sat only, luminosity untouched). The shadow overlay is
 * fixed to multiply. */
export type SpriteBlendMode =
  | "soft-light"
  | "overlay"
  | "screen"
  | "multiply"
  | "color";

export const SPRITE_BLEND_MODES: SpriteBlendMode[] = [
  "soft-light",
  "overlay",
  "screen",
  "multiply",
  "color",
];

/** Compass directions a custom light's keys can come from — mapped to
 * proven world-space vectors; never raw numbers in the UI. */
export type LightDirection =
  | "front"
  | "front-left"
  | "side-left"
  | "back-left"
  | "back"
  | "back-right"
  | "side-right"
  | "front-right"
  | "overhead";

export const LIGHT_DIRECTIONS: LightDirection[] = [
  "front",
  "front-left",
  "side-left",
  "back-left",
  "back",
  "back-right",
  "side-right",
  "front-right",
  "overhead",
];

/** [x, y, z] per direction — tuned against the preset rigs (near-pure
 * lateral reads as drama; see the tuning law). */
const DIRECTION_VECTORS: Record<LightDirection, [number, number, number]> = {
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

/** The user-facing shape (Settings > Scenes inline rows). Two keys —
 * the second optional (off unless a color is set) — riding the rig's
 * key + rim slots so two-tone looks like neon are creatable. */
export interface CustomLight {
  id: string;
  name: string;
  keyColor: string;
  keyIntensity: number;
  keyDirection: LightDirection;
  /** Second key (the two-tone accent) — present only with a color. */
  secondColor?: string;
  secondIntensity?: number;
  secondDirection?: LightDirection;
  ambientColor: string;
  ambientIntensity: number;
  shadeDepth: number;
  /** The KEY overlay's blend on 2D sprites (default soft-light). The
   * light itself covers BOTH renderers — this only shapes the 2D
   * half. */
  spriteBlend?: SpriteBlendMode;
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return `rgba(255,255,255,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function darkenRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return `rgba(10,15,25,${alpha})`;
  const n = parseInt(m[1], 16);
  // A quarter-brightness version of the color — cool floor under the
  // scene's own tint rather than flat black.
  return `rgba(${((n >> 16) & 255) * 0.25 | 0},${((n >> 8) & 255) * 0.25 | 0},${
    (n & 255) * 0.25 | 0
  },${alpha})`;
}

/** Build the renderer rig from a custom light. The SPRITE recipe is
 * DERIVED, explicit, and shown in the UI: the top gradient borrows key 1
 * (or key 2 when only it exists), the bottom shadow is a quarter-bright
 * version of key 2 or a neutral dark floor, and the alphas scale with
 * shadeDepth — deeper VRM shade ⇒ stronger sprite floor. */
export function customToRig(custom: CustomLight): LightingRig {
  const topSource = custom.keyColor || custom.secondColor || "#ffffff";
  const bottomSource = custom.secondColor ?? custom.ambientColor;
  const shadowAlpha = Math.min(0.25 + (1 - custom.shadeDepth) * 0.45, 0.65);
  const hasSecond = !!custom.secondColor;
  return {
    key: {
      color: custom.keyColor || "#ffffff",
      intensity: clampNum(custom.keyIntensity, 0.1, 3, 1.4),
    },
    keyDir: DIRECTION_VECTORS[custom.keyDirection] ??
      DIRECTION_VECTORS["side-left"],
    ...(hasSecond
      ? {
        rim: {
          color: custom.secondColor!,
          intensity: clampNum(custom.secondIntensity ?? 1.2, 0.1, 3, 1.2),
          keyDir: DIRECTION_VECTORS[custom.secondDirection ?? "side-right"],
        },
      }
      : {}),
    ambient: {
      color: custom.ambientColor || "#ffffff",
      intensity: clampNum(custom.ambientIntensity, 0, 3, 0.45),
    },
    shadeDepth: clampNum(custom.shadeDepth, 0.1, 1, 1),
    sprite: {
      topLight: hexToRgba(topSource, 0.5),
      bottomShadow: darkenRgba(bottomSource, shadowAlpha),
      blend: SPRITE_BLEND_MODES.includes(custom.spriteBlend as SpriteBlendMode)
        ? custom.spriteBlend
        : "soft-light",
    },
  };
}

function clampNum(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === "number" && isFinite(value)
    ? Math.min(Math.max(value, min), max)
    : fallback;
}

/** The live custom library — set by the store on load/mutation (single
 * source of truth stays stage-settings.json). */
let customLights: CustomLight[] = [];

export function setCustomLights(list: CustomLight[]): void {
  customLights = list;
}

export function getCustomLights(): CustomLight[] {
  return customLights;
}

/** Resolve a lighting id to its rig — builtin presets first, then the
 * custom library; null for unknown ids (a deleted custom composes its
 * scenes to unlit, never an error). */
export function resolveLightingRig(id: string): LightingRig | null {
  const preset = PRESETS_BY_ID.get(id);
  if (preset) return preset.rig;
  const custom = customLights.find((c) => c.id === id);
  return custom ? customToRig(custom) : null;
}

/** Loose-name resolution across BOTH libraries — the entity's light
 * vocabulary ("candle", or a custom "dim study"). Returns the id + rig,
 * or null. */
export function resolveAnyLight(
  raw: string,
): { id: string; name: string; rig: LightingRig } | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  const preset = PRESETS_BY_ID.get(lower) ??
    LIGHTING_PRESETS.find((p) => p.name.toLowerCase() === lower) ??
    LIGHTING_PRESETS.find((p) => p.id.includes(lower)) ?? null;
  if (preset) return { id: preset.id, name: preset.name, rig: preset.rig };
  const custom = customLights.find((c) => c.id === lower) ??
    customLights.find((c) => c.name.toLowerCase() === lower) ??
    customLights.find((c) =>
      c.id.includes(lower) || c.name.toLowerCase().includes(lower)
    ) ?? null;
  if (custom) {
    return { id: custom.id, name: custom.name, rig: customToRig(custom) };
  }
  return null;
}

/** Every light's display name — the tool index and stanza vocabulary. */
export function allLightNames(): string[] {
  return [
    ...LIGHTING_PRESETS.map((p) => p.name.toLowerCase()),
    ...customLights.map((c) => c.name.toLowerCase()),
  ];
}

/** Every light id — the stanza's `lights=` list. */
export function allLightIds(): string[] {
  return [
    ...LIGHTING_PRESETS.map((p) => p.id),
    ...customLights.map((c) => c.id),
  ];
}

/** Validate/normalize an incoming custom-light entry from the UI. */
export function normalizeCustomLight(
  raw: unknown,
  index: number,
): CustomLight | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" && r.name.trim()
    ? r.name.trim()
    : `Light ${index + 1}`;
  const id = typeof r.id === "string" && /^[a-z0-9-]+$/.test(r.id)
    ? r.id
    : name.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "") ||
      `light-${index + 1}`;
  const hex = (v: unknown, fallback: string) =>
    typeof v === "string" && /^#?[0-9a-f]{6}$/i.test(v.trim())
      ? (v.trim().startsWith("#") ? v.trim() : `#${v.trim()}`)
      : fallback;
  const dir = (v: unknown, fallback: LightDirection): LightDirection =>
    typeof v === "string" && LIGHT_DIRECTIONS.includes(v as LightDirection)
      ? v as LightDirection
      : fallback;
  return {
    id,
    name,
    keyColor: hex(r.keyColor, "#ffffff"),
    keyIntensity: clampNum(r.keyIntensity, 0.1, 3, 1.4),
    keyDirection: dir(r.keyDirection, "side-left"),
    ...(typeof r.secondColor === "string" && r.secondColor.trim()
      ? {
        secondColor: hex(r.secondColor, "#37f2e6"),
        secondIntensity: clampNum(r.secondIntensity, 0.1, 3, 1.2),
        secondDirection: dir(r.secondDirection, "side-right"),
      }
      : {}),
    ambientColor: hex(r.ambientColor, "#ffffff"),
    ambientIntensity: clampNum(r.ambientIntensity, 0, 3, 0.45),
    shadeDepth: clampNum(r.shadeDepth, 0.1, 1, 1),
    spriteBlend: SPRITE_BLEND_MODES.includes(r.spriteBlend as SpriteBlendMode)
      ? (r.spriteBlend as SpriteBlendMode)
      : "soft-light",
  };
}

/** Resolve a loose name ("candle", "Golden Hour") to a preset — the tool
 * accepts vibes, the same loose naming as scenes. Null when nothing
 * answers. */
export function resolveLightingPreset(raw: string): LightingPreset | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  return PRESETS_BY_ID.get(lower) ??
    LIGHTING_PRESETS.find((p) => p.name.toLowerCase() === lower) ??
    LIGHTING_PRESETS.find((p) => p.id.includes(lower)) ??
    null;
}
