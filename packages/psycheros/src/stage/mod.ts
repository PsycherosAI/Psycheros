/**
 * The stage — the shared scene a conversation happens in. Scenes (dirs are
 * scenes), per-conversation staging, and the SA scene stanza. Design doc:
 * docs/design/stage.md.
 */

export {
  baseImageName,
  deleteSceneDir,
  getCachedScenes,
  getScene,
  invalidateSceneCache,
  readSceneManifest,
  scanScenes,
  sceneDir,
  sceneKeyFor,
  scenesRoot,
  variationImageName,
  writeSceneManifest,
} from "./scenes.ts";
export type {
  Scene,
  SceneManifest,
  SceneVariation,
  SceneVariationManifest,
} from "./scenes.ts";

export {
  DEFAULT_CHAT_GLASS_BLUR,
  DEFAULT_CHAT_GLASS_TINT,
  deleteSceneWithFallback,
  getScenes,
  getStageGlobals,
  getStageState,
  initStageStore,
  loadStageSettings,
  purgeConversationSceneMappings,
  setConversationLighting,
  setConversationScene,
  setStageDials,
} from "./settings-store.ts";
export type {
  ConversationSceneAdapter,
  StageGlobals,
  StageLighting,
  StageState,
} from "./settings-store.ts";
export {
  allLightIds,
  allLightNames,
  customToRig,
  getLightingPreset,
  isLightingPresetId,
  LIGHT_DIRECTIONS,
  LIGHTING_PRESETS,
  normalizeCustomLight,
  resolveAnyLight,
  resolveLightingPreset,
  resolveLightingRig,
  SPRITE_BLEND_MODES,
} from "./lighting.ts";
export type {
  CustomLight,
  LightDirection,
  LightingPreset,
  LightingRig,
  SpriteBlendMode,
} from "./lighting.ts";

export { buildSceneStanza } from "./stanza.ts";

export { exportScenePack, importScenePack } from "./packs.ts";
export type { ScenePackImportOptions, ScenePackImportResult } from "./packs.ts";
