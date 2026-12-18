/**
 * Psycheros HTTP Server
 *
 * Main HTTP server for the Psycheros daemon. Handles routing, static file serving,
 * API endpoints, and SSE streaming for chat responses.
 *
 * @module
 */

import { DBClient } from "../db/mod.ts";
import {
  type BLESettings,
  type ButtplugSettings,
  type ChatImageUrlPart,
  createClientFromProfile,
  createDefaultClient,
  type DiscordGatewayConfig,
  type DiscordSettings,
  type EntityCoreLLMSettings,
  getActiveCaptioning,
  getActiveProfile,
  getDefaultBLESettings,
  getDefaultButtplugSettings,
  getDefaultDiscordGatewayConfig,
  getDefaultImageGenSettings,
  getDefaultLovenseSettings,
  type HomeSettings,
  type ImageGenSettings,
  type LLMClient,
  type LLMConnectionProfile,
  type LLMProfileSettings,
  type LLMSettings,
  loadBLESettings,
  loadButtplugSettings,
  loadDiscordGatewayConfig,
  loadDiscordSettings,
  loadEntityCoreLLMSettings,
  loadHomeSettings,
  loadImageGenSettings,
  loadLovenseSettings,
  loadProfileSettings,
  loadWebSearchSettings,
  type LovenseSettings,
  profileToLLMSettings,
  saveBLESettings,
  saveButtplugSettings,
  saveDiscordGatewayConfig,
  saveDiscordSettings,
  saveEntityCoreLLMSettings,
  saveHomeSettings,
  saveImageGenSettings,
  saveLovenseSettings,
  saveProfileSettings,
  saveWebSearchSettings,
  type WebSearchSettings,
} from "../llm/mod.ts";
import { supportsVision } from "../llm/model-capabilities.ts";
import { resetMoodClassifierCache } from "../flux/mood-classifier.ts";
import { standardFluxBlock } from "../flux/mode-note.ts";
import {
  moodModelBytes,
  moodModelDownloadState,
  moodModelOnDisk,
  startMoodModelDownload,
} from "../flux/mood-model-store.ts";
import {
  AVAILABLE_TOOLS,
  createDefaultRegistry,
  getEnabledToolNames,
  loadCustomTools,
  loadToolsSettings,
  saveToolsSettings,
  ToolRegistry,
  type ToolsSettings,
} from "../tools/mod.ts";
import { RESET_WORDS } from "../tools/avatar.ts";
import {
  DEFAULT_RAG_CONFIG,
  getConversationRAG,
  type RAGConfig,
} from "../rag/mod.ts";
import {
  catchUpSummarization,
  repairOrphanedSummaries,
} from "../memory/mod.ts";
import {
  DEFAULT_CUTOFF_HOUR,
  getTimezoneModifier,
} from "../memory/date-utils.ts";
import { Scheduler } from "../scheduler/mod.ts";
import type { HandlerResult } from "../scheduler/mod.ts";
import { getDisplayTimezone } from "../pulse/timezone.ts";

import type { MCPClient } from "../mcp-client/mod.ts";
import {
  getMcpServerManager,
  loadMcpServersSettings,
  syncMcpTools,
} from "../mcp-servers/mod.ts";
import {
  ensureImageDirs,
  libraryLocation,
  loadImageLibrarySettings,
  purgeAgedUploads,
  runImageLibraryMigration,
  saveImageLibrarySettings,
} from "../image-library/mod.ts";
import {
  getMcpServersViewModel,
  handleGetMcpServers,
  handleReconnectMcpServer,
  handleSaveMcpServers,
  handleTestMcpServer,
} from "./routes.ts";
import {
  getRemoteAccessState,
  loadRemoteAccessSettings,
  setRemoteAccessEnabled,
} from "./remote-access.ts";
import type { ConversationRAG } from "../rag/conversation.ts";
import { LorebookManager } from "../lorebook/mod.ts";
import { VaultManager } from "../vault/mod.ts";
import { loadVaultSettings } from "../vault/settings.ts";
import { PulseEngine } from "../pulse/mod.ts";
import { setPulseEngine } from "../tools/pulse-tools.ts";
import { DeviceStatusCache } from "./device-cache.ts";
import {
  captionTurnImages,
  ConversationMapper,
  DiscordGatewayClient,
  downloadTurnImages,
  MessageRouter,
  ResponseHandler,
} from "../discord/mod.ts";
import {
  computeEntityCoreEmbeddingEnv,
  type EmbeddingSettings,
  type EntityCoreEmbeddingSettings,
  getDefaultEmbeddingSettings,
  getDefaultEntityCoreEmbeddingSettings,
  loadEmbeddingSettings,
  loadEntityCoreEmbeddingSettings,
  readActiveDimension,
  ReEmbedOrchestrator,
  type ReEmbedSnapshot,
  resolveDimension,
  saveEmbeddingSettings,
  saveEntityCoreEmbeddingSettings,
} from "../embeddings/mod.ts";
import { setEmbedderConfig } from "../rag/embedder.ts";
import { join } from "@std/path";
import { MAX_REQUEST_BODY_SIZE, MAX_UPLOAD_BODY_SIZE } from "../constants.ts";
import {
  createPluginManager,
  PluginInstaller,
  type PluginManager,
} from "../plugins/mod.ts";
import type { PluginStatus } from "../../../plugin-api/src/mod.ts";
import {
  callTTS,
  handleActivateCaptioner,
  handleAudioSettingsFragment,
  handleBatchDeleteConversations,
  handleButtplugStatus,
  handleChat,
  handleChatFragment,
  handleChatRetry,
  handleChatStop,
  handleClearConversationContext,
  handleClearGlitchedMessage,
  handleConfirmReembed,
  handleConnectionsButtplugFragment,
  handleConnectionsDiscordFragment,
  handleConnectionsHomeFragment,
  handleConnectionsLovenseFragment,
  handleConnectionsSettingsFragment,
  handleConsolidationFragment,
  handleConsolidationRun,
  handleControlHomeDevice,
  handleConversationListFragment,
  handleConversationView,
  handleCORS,
  handleCreateConversation,
  handleCreateCustomFile,
  handleCreateEventRule,
  handleCreateGraphEdge,
  handleCreateGraphNode,
  handleCreateLorebook,
  handleCreateLorebookEntry,
  handleCreateSignificantMemory,
  handleCreateSnapshot,
  handleCustomToolsListFragment,
  handleDeleteAnchorImage,
  handleDeleteBackground,
  handleDeleteCaptioner,
  handleDeleteChatFont,
  handleDeleteConversation,
  handleDeleteCustomFile,
  handleDeleteCustomTool,
  handleDeleteEventRule,
  handleDeleteGraphEdge,
  handleDeleteGraphNode,
  handleDeleteImageGenSlot,
  handleDeleteListening,
  handleDeleteLorebook,
  handleDeleteLorebookEntry,
  handleDeleteMessage,
  handleDeleteSignificantMemory,
  handleDeleteSkillAPI,
  handleDeleteVault,
  handleDeleteVoice,
  handleDeviceBridge,
  handleDeviceCommand,
  handleDuplicateCaptioner,
  handleDuplicateImageGenSlot,
  handleDuplicateLLMProfile,
  handleDuplicateVoiceProfile,
  handleEmbeddingDownloadStatusSSE,
  handleEmbeddingsTabFragment,
  handleEmbedMemories,
  // handleEntityCoreConsolidationRun, // removed — consolidation runs automatically on startup
  handleEntityCoreEmbeddingPurge,
  handleEntityCoreEmbeddingRebuild,
  handleEntityCoreEmbeddingsTab,
  handleEntityCoreFragment,
  handleEntityCoreGraph,
  handleEntityCoreLLM,
  handleEntityCoreMaintenance,
  handleEntityCoreOverview,
  handleEntityCoreSnapshotPreview,
  handleEntityCoreSnapshots,
  handleEntityCoreSync,
  handleEvents,
  handleFlagGlitchedMessage,
  handleGalleryImages,
  handleGeneralSettingsFragment,
  handleGetAppearanceSettings,
  handleGetBLESettings,
  handleGetBLEStatus,
  handleGetButtplugSettings,
  handleGetContextSnapshots,
  handleGetDiscordSettings,
  handleGetEmbeddingSettings,
  handleGetEntityCoreEmbeddingSettings,
  handleGetEntityCoreLLMSettings,
  handleGetEventRules,
  handleGetGeneralSettings,
  handleGetGraphData,
  handleGetHeldSkillsAPI,
  handleGetHomeSettings,
  handleGetImageGenSettings,
  handleGetImageLibrarySettings,
  handleGetLLMSettings,
  handleGetLorebook,
  handleGetLovenseSettings,
  handleGetMessages,
  handleGetNotificationSettings,
  handleGetSASettings,
  handleGetSkillAPI,
  handleGetSnapshot,
  handleGetToolsSettings,
  handleGetVault,
  handleGetVaultSettings,
  handleGetVoiceSettings,
  handleGetVoiceStatus,
  handleGetWebSearchSettings,
  handleHealth,
  handleImportSillyTavernLorebook,
  handleIndex,
  handleInstructionsFragment,
  handleListAnchorImages,
  handleListBackgrounds,
  handleListConversations,
  handleListeningEditFragment,
  handleListLorebookEntries,
  handleListLorebooks,
  handleListSnapshots,
  handleListVault,
  handleLLMProfileEditFragment,
  handleLLMSettingsFragment,
  handleLorebookDetailFragment,
  handleLorebookEntryEditFragment,
  handleLorebooksFragment,
  handleLovenseStatus,
  handleMcpSync,
  handleMemoriesEditorFragment,
  handleMemoriesFragment,
  handleMemoriesListFragment,
  handleMemoriesSearchFragment,
  handleMemoryConsolidate,
  handleMessagesPaginated,
  handleNotificationTest,
  handleProbeDimension,
  handlePurgeUploadFulls,
  handlePushSubscribe,
  handlePushUnsubscribe,
  handlePushVapidKey,
  handleReadAloud,
  handleReembedStatusSSE,
  handleRerollMemory,
  handleResetLorebookState,
  handleRestoreMessage,
  handleRestoreSnapshot,
  handleSASettingsFragment,
  handleSaveAppearanceSettings,
  handleSaveBLESettings,
  handleSaveButtplugSettings,
  handleSaveCaptioner,
  handleSaveDiscordSettings,
  handleSaveEmbeddingSettings,
  handleSaveEntityCoreEmbeddingSettings,
  handleSaveEntityCoreLLMSettings,
  handleSaveGeneralSettings,
  handleSaveHomeSettings,
  handleSaveImageGenSettings,
  handleSaveImageGenSlot,
  handleSaveImageLibrarySettings,
  handleSaveListening,
  handleSaveLLMProfile,
  handleSaveLLMSettings,
  handleSaveLovenseSettings,
  handleSaveMemory,
  handleSaveMemoryInstructions,
  handleSaveNotificationSettings,
  handleSavePromptLabel,
  handleSaveSASettings,
  handleSaveSettingsFile,
  handleSaveSkillAPI,
  handleSaveToolsSettings,
  handleSaveVaultSettings,
  handleSaveVoice,
  handleSaveVoiceSettings,
  handleSaveWebSearchSettings,
  handleSearchVault,
  handleServeBackground,
  handleServeChatFont,
  handleServeImageFile,
  handleServiceWorker,
  handleSetActiveProfile,
  handleSetCaptioningEnabled,
  handleSettingsFileEditorFragment,
  handleSettingsFileListFragment,
  handleSettingsFragment,
  handleSettingsHubFragment,
  handleSkillEditorFragment,
  handleSkillsListFragment,
  handleSnapshotPreviewFragment,
  handleSnapshotsFragment,
  handleStartEmbeddingDownload,
  handleStaticFile,
  handleTestButtplugConnection,
  handleTestCaptioningConnection,
  handleTestImageGenConnection,
  handleTestListening,
  handleTestLLMConnection,
  handleTestLovenseConnection,
  handleTestTTSConnection,
  handleToggleTool,
  handleToolsSettingsFragment,
  handleUpdateAnchorImage,
  handleUpdateEventRule,
  handleUpdateGraphEdge,
  handleUpdateGraphNode,
  handleUpdateLorebook,
  handleUpdateLorebookEntry,
  handleUpdateMessage,
  handleUpdateTitle,
  handleUpdateVault,
  handleUploadAnchorImage,
  handleUploadBackground,
  handleUploadChatAttachment,
  handleUploadChatFont,
  handleUploadCustomTool,
  handleUploadIdentityFile,
  handleUploadVault,
  handleVaultDetailFragment,
  handleVaultFragment,
  handleVaultListFragment,
  handleVerifyImageLibrary,
  handleVisionAnchorsFragment,
  handleVisionCaptionerFragment,
  handleVisionGalleryFragment,
  handleVisionGeneratorsFragment,
  handleVisionImageGenSlotFragment,
  handleVisionSettingsFragment,
  handleVoiceCallFragment,
  handleVoiceEditFragment,
  handleVoiceWebSocket,
  handleWearableData,
  handleWearableStream,
  type RouteContext,
} from "./routes.ts";
import {
  handleCreatePulse,
  handleDeletePulse,
  handleGetPulse,
  handleGetPulseRun,
  handleGetRunningPulse,
  handleListPulseRuns,
  handleListPulseRunsForPulse,
  handleListPulses,
  handlePulseEditFragment,
  handlePulseFragment,
  handlePulseListFragment,
  handlePulseLogFragment,
  handlePulseNewFragment,
  handleStopPulse,
  handleTogglePulse,
  handleTriggerPulse,
  handleUpdatePulse,
  handleWebhookTrigger,
} from "../pulse/routes.ts";
import { getBroadcaster } from "./broadcaster.ts";
import { getDeviceBridge } from "./device-bridge.ts";
import { handleWhatsNew, startWhatsNewRefresh } from "./whats-new.ts";
import { getWearableConnectionManager } from "../wearable/mod.ts";
import { setTtsDebugEnabled, VoiceSessionManager } from "../voice/mod.ts";
import {
  getApprovalQueue,
  getQueryQueue,
  getWorkspaceSupervisor,
  type OpenCodeRunResult,
  readProjectsPath,
  readSandboxRetentionDays,
  readWorkspaceEntityName,
  resultForEntity,
  runSandboxRetention,
  setWorkspaceSupervisor,
  storedOutputNote,
  WorkspaceSupervisor,
} from "../workspace/mod.ts";
import {
  handleWorkspaceMcpRequest,
  memoryReaderFromMcp,
} from "../workspace/mod.ts";
import { initBackupService } from "../backup/mod.ts";
import {
  getDefaultVoiceSettings,
  loadVoiceSettings,
  saveVoiceSettings,
  ttsConfigured,
  ttsOnly,
  type VoiceSettings,
} from "../llm/voice-settings.ts";
import { EventRulesEngine } from "../wearable/event-rules-engine.ts";
import {
  type FluxSettings,
  getDefaultFluxSettings,
  loadFluxSettings,
  saveFluxSettings,
} from "../../../entity-flux/src/mod.ts";
import {
  type AvatarSettings,
  type AvatarSettingsGlobals,
  type AvatarSource,
  buildAvatarStanza,
  catalogueByUmbrella,
  deleteLookWithPromotion,
  findLookAnchor,
  getAvatarSettings,
  getAvatarSettingsGlobals,
  getConversationMood,
  getConversationSpecial,
  getLook,
  getWornLookKey,
  initAvatarMood,
  initAvatarSettingsStore,
  invalidateLookCache,
  isExactEmotionTerm,
  listMotionPool,
  loadAvatarSettings,
  lookAnimationsDir,
  lookDir,
  matchEmotionTerm,
  mutateAvatarSettings,
  normalizeAvatarSettings,
  scanLooks,
  setDefaultLook,
  sharedAnimationsDir,
  umbrellaFor,
  writeLookManifest,
} from "../avatar/mod.ts";
import {
  allLightIds,
  baseImageName,
  buildSceneStanza,
  DEFAULT_CHAT_GLASS_BLUR,
  DEFAULT_CHAT_GLASS_TINT,
  deleteSceneWithFallback,
  exportScenePack,
  getScene,
  getScenes,
  getStageGlobals,
  getStageState,
  importScenePack,
  initStageStore,
  loadStageSettings,
  readSceneManifest,
  scanScenes,
  sceneDir,
  sceneKeyFor,
  setStageDials,
  variationImageName,
  writeSceneManifest,
} from "../stage/mod.ts";
import {
  createFluxManager,
  getFluxSession,
  getHostDialogueRows,
  noteFluxStopped,
} from "../flux/mod.ts";
import type { FluxServerDeps } from "../flux/mod.ts";
import {
  clearFluxManagerInstance,
  disconnectFluxEgoTrigger,
  setFluxManagerInstance,
} from "../flux/mod.ts";
import type { FluxManager } from "../../../entity-flux/src/mod.ts";
import {
  handleAdminActionsFragment,
  handleAdminAddInstanceSuffix,
  handleAdminBatchPopulate,
  handleAdminDataMigrationChats,
  handleAdminDataMigrationGraph,
  handleAdminDataMigrationMemories,
  handleAdminDiagnosticsAPI,
  handleAdminDiagnosticsFragment,
  handleAdminEntityDataExport,
  handleAdminEntityDataExportSizes,
  handleAdminEntityDataFragment,
  handleAdminEntityDataImport,
  handleAdminEntityDataRestoreConversations,
  handleAdminFragment,
  handleAdminJobRowsFragment,
  handleAdminJobsAPI,
  handleAdminJobsFragment,
  handleAdminJobTriggerAPI,
  handleAdminLogEntriesAPI,
  handleAdminLogsAPI,
  handleAdminLogsFragment,
} from "./admin-routes.ts";
import { parseParts } from "./entity-export.ts";
import {
  handleAudioStatus,
  handlePurgeAudio,
  handleRetryUnderstanding,
  handleSaveAudioSettings,
  handleServeAudio,
  handleUploadAudio,
} from "./audio-routes.ts";
import { loadAudioSettings, purgeAgedAudio } from "../audio/mod.ts";
import { setServerStartTime } from "./diagnostics.ts";
import {
  handleInspectPluginGit,
  handleInspectPluginZip,
  handleInstallPluginDraft,
  handlePluginApplyUpdate,
  handlePluginCheckUpdate,
  handlePluginEvents,
  handlePluginLogDownload,
  handlePluginManagerHealth,
  handleRemoveInstalledPlugin,
} from "./plugin-manager-routes.ts";

/**
 * Minimal JSON response helper for workspace routes. Avoids touching the
 * main app's response patterns. Returns application/json with CORS header
 * so the OpenCode MCP client and the workspace UI can both consume it.
 */
function workspaceJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    },
  });
}

/**
 * Strip OpenAI-compatible endpoint suffixes from a profile's baseUrl.
 *
 * Psycheros LLM profiles often store the full chat-completions URL (the daemon
 * uses it as-is). OpenCode follows OpenAI SDK convention and appends the
 * endpoint path itself, so forwarding the full URL would produce a doubled
 * path and a 404. Normalize by stripping known suffixes before writing to
 * the sandbox's opencode.json.
 */
function stripEndpointSuffix(url: string): string {
  const suffixes = [
    "/chat/completions",
    "/completions",
    "/embeddings",
    "/responses",
  ];
  for (const suffix of suffixes) {
    if (url.endsWith(suffix)) {
      return url.slice(0, -suffix.length);
    }
  }
  return url;
}

/**
 * Read house rules (plan §13c) for the entity's workspace-context turn.
 * Same source as opencode's agent file — workspace-settings.json.
 * Returns undefined if no rules configured.
 */
async function readHouseRulesForEntityTurn(
  dataRoot: string,
): Promise<string | undefined> {
  try {
    const text = await Deno.readTextFile(
      `${dataRoot}/.psycheros/workspace-settings.json`,
    );
    const settings = JSON.parse(text) as { houseRules?: string };
    if (
      typeof settings.houseRules !== "string" ||
      settings.houseRules.trim().length === 0
    ) {
      return undefined;
    }
    return settings.houseRules;
  } catch {
    return undefined;
  }
}

/**
 * Server configuration options.
 */
export interface ServerConfig {
  /** Port to listen on */
  port: number;
  /** Hostname to bind to (default: "localhost") */
  hostname?: string;
  /**
   * Source root — where psycheros source lives. Used for serving static
   * web/ assets, reading templates, finding scripts, etc.
   */
  projectRoot: string;
  /**
   * Data root — where user-mutable runtime state lives (.psycheros/,
   * identity/, .snapshots/, memories/).
   * Set via PSYCHEROS_DATA_DIR env. Defaults to projectRoot for
   * backward compatibility with `deno task start` deployments.
   */
  dataRoot: string;
  /** Optional database path (default: {dataRoot}/.psycheros/psycheros.db) */
  dbPath?: string;
  /** List of tool names the entity is allowed to use (empty = no tools) */
  allowedTools?: string[];
  /** RAG configuration options */
  ragConfig?: Partial<RAGConfig>;
  /** Whether memory summarization is enabled (default: true) */
  memoryEnabled?: boolean;
  /** Optional MCP client for syncing with entity-core */
  mcpClient?: MCPClient;
}

/**
 * HTTP server for the Psycheros daemon.
 *
 * Manages the database, LLM client, tool registry, and handles
 * incoming HTTP requests with routing to appropriate handlers.
 *
 * @example
 * ```typescript
 * const server = new Server({
 *   port: 8080,
 *   projectRoot: "/path/to/project",
 * });
 *
 * await server.start();
 *
 * // Later...
 * server.stop();
 * ```
 */
/** Keepalive interval in milliseconds (30 seconds) */
const KEEPALIVE_INTERVAL_MS = 30_000;

/** JSON response helper for flux API routes. */
function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    headers: { "Content-Type": "application/json" },
  });
}

/** 403 response for flux routes when flux is disabled. */
function fluxDisabled(): Response {
  return new Response("Flux is disabled", { status: 403 });
}

/** 400 JSON error for stage upload routes. */
function jsonError(message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 400,
    headers: { "Content-Type": "application/json" },
  });
}

/** Read a single `file` multipart image upload (jpg/png/webp, ≤8 MB —
 * the avatar image-upload limits). */
async function readImageUpload(
  request: Request,
): Promise<{ bytes: Uint8Array; ext: string } | { error: string }> {
  let file: File | null = null;
  try {
    file = (await request.formData()).get("file") as File | null;
  } catch {
    return { error: "Invalid upload" };
  }
  if (!file) return { error: "No file provided" };
  const ext = (file.name.split(".").pop() ?? "").toLowerCase();
  if (!["jpg", "jpeg", "png", "webp"].includes(ext)) {
    return { error: "Unsupported image type (use jpg, png, or webp)" };
  }
  if (file.size > 8 * 1024 * 1024) return { error: "Image exceeds 8 MB" };
  return { bytes: new Uint8Array(await file.arrayBuffer()), ext };
}

async function readPackUpload(
  request: Request,
): Promise<{ bytes: Uint8Array } | { error: string }> {
  let file: File | null = null;
  try {
    file = (await request.formData()).get("file") as File | null;
  } catch {
    return { error: "Invalid upload" };
  }
  if (!file) return { error: "No file provided" };
  const ext = (file.name.split(".").pop() ?? "").toLowerCase();
  if (ext !== "zip") return { error: "Scene packs are zip files." };
  if (file.size > 64 * 1024 * 1024) return { error: "Pack exceeds 64 MB" };
  return { bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** Motion-clip filename gate (.bvh / .vrma only): the basename, inner
 * characters sanitized. Filenames are semantic — the idle rule, emotion
 * terms, numbered takes — so originals survive; only dangerous
 * characters are folded. Null = rejected. */
function sanitizeMotionFilename(raw: string): string | null {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(
    /^-+|-+$/g,
    "",
  );
  if (!clean || clean.includes("..")) return null;
  if (!/\.(bvh|vrma)$/i.test(clean)) return null;
  return clean;
}

function chunkParamsEqual(
  a: {
    thresholdChars: number;
    targetChars: number;
    minChars: number;
    maxChars: number;
    overlapChars: number;
  },
  b: {
    thresholdChars: number;
    targetChars: number;
    minChars: number;
    maxChars: number;
    overlapChars: number;
  },
): boolean {
  return a.thresholdChars === b.thresholdChars &&
    a.targetChars === b.targetChars &&
    a.minChars === b.minChars &&
    a.maxChars === b.maxChars &&
    a.overlapChars === b.overlapChars;
}

/**
 * Poll the MCP client with backoff until entity-core is connected AND
 * responds to a ping, or give up after the deadline. Used by the re-embed
 * orchestrator to wait for a freshly-restarted entity-core to finish boot.
 *
 * Returns true if entity-core is stable, false on timeout.
 */
async function waitForEntityCoreStable(
  mcpClient: MCPClient,
  timeoutMs = 60_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let delayMs = 500;
  while (Date.now() < deadline) {
    if (mcpClient.isConnected()) {
      const ok = await mcpClient.ping();
      if (ok) return true;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    delayMs = Math.min(delayMs * 1.5, 5000);
  }
  return false;
}

export class Server {
  private db: DBClient;
  private llm: LLMClient;
  private tools: ToolRegistry;
  private chatRAG: ConversationRAG | null = null;
  private ragConfig: RAGConfig;
  private abortController: AbortController;
  private config: ServerConfig;
  private keepaliveInterval: ReturnType<typeof setInterval> | null = null;
  private mcpClient: MCPClient | null = null;
  private lorebookManager: LorebookManager;
  private vaultManager: VaultManager;
  private llmProfileSettings: LLMProfileSettings;
  private webSearchSettings: WebSearchSettings;
  private discordSettings: DiscordSettings;
  private homeSettings: HomeSettings;
  private lovenseSettings: LovenseSettings;
  private buttplugSettings: ButtplugSettings;
  private bleSettings: BLESettings;
  private imageGenSettings: ImageGenSettings;
  private toolSettings: ToolsSettings;
  private entityCoreLLMSettings: EntityCoreLLMSettings;
  private embeddingSettings: EmbeddingSettings;
  private entityCoreEmbeddingSettings: EntityCoreEmbeddingSettings;
  private reEmbedOrchestrator: ReEmbedOrchestrator | null = null;
  private reEmbedListeners = new Set<(s: ReEmbedSnapshot) => void>();
  private customTools: Record<string, import("../tools/types.ts").Tool>;
  private pluginManager: PluginManager;
  private pluginInstaller: PluginInstaller;
  private pulseEngine: PulseEngine | null = null;
  private scheduler: Scheduler | null = null;
  private eventRulesEngine: EventRulesEngine | null = null;
  private deviceCache: DeviceStatusCache;
  private discordGatewayConfig: DiscordGatewayConfig;
  private discordGatewayClient: DiscordGatewayClient | null = null;
  private discordRouter: MessageRouter | null = null;
  private discordConversationMapper: ConversationMapper | null = null;
  private discordResponseHandler: ResponseHandler | null = null;
  private voiceSettings: VoiceSettings;
  private fluxSettings: FluxSettings;
  /** The avatar settings STORE owns the state (routes + the avatar
   * omnitool both mutate it); this getter is the read path. */
  private get avatarSettings(): AvatarSettings {
    return getAvatarSettings();
  }
  private fluxManager: FluxManager | null = null;
  /** Browser-eyes connection: the LAST-connected app's
   *  camera WebSocket — freshest intent is the single active source. */
  private eyesSocket: WebSocket | null = null;
  private fluxPaused = false;
  /** The conversation hosting the Ego this run (null = legacy Flux Space). */
  private fluxHostConversationId: string | null = null;

  /**
   * Create a new Server instance.
   *
   * @param config - Server configuration
   */
  constructor(config: ServerConfig) {
    this.config = config;

    // Initialize database
    const dbPath = config.dbPath ||
      `${config.dataRoot}/.psycheros/psycheros.db`;
    this.db = new DBClient(dbPath);

    // Initialize LLM client with env-var defaults (will be reloaded from settings in init())
    this.llm = createDefaultClient();
    this.llmProfileSettings = { profiles: [], activeProfileId: "" };

    // Initialize web search settings (will be reloaded from settings in init())
    this.webSearchSettings = {
      provider: "disabled",
      tavilyApiKey: "",
      braveApiKey: "",
    };

    // Initialize Discord settings (will be reloaded from settings in init())
    this.discordSettings = {
      botToken: "",
      defaultChannelId: "",
      enabled: false,
      gatewayEnabled: false,
      globalInstructions: "",
      showHubInSidebar: true,
    };
    this.discordGatewayConfig = getDefaultDiscordGatewayConfig();

    // Initialize Home settings (will be reloaded from settings in init())
    this.homeSettings = { devices: [] };

    // Initialize Lovense settings (will be reloaded from settings in init())
    this.lovenseSettings = getDefaultLovenseSettings();

    // Initialize Buttplug settings (will be reloaded from settings in init())
    this.buttplugSettings = getDefaultButtplugSettings();

    // Initialize BLE settings (will be reloaded from settings in init())
    this.bleSettings = getDefaultBLESettings();

    // Initialize Image Gen settings (will be reloaded from settings in init())
    this.imageGenSettings = getDefaultImageGenSettings();

    // Initialize tool settings (will be reloaded from settings in init())
    this.toolSettings = { toolOverrides: {} };

    // Initialize Entity-Core LLM settings (will be reloaded from settings in init())
    this.entityCoreLLMSettings = {};

    // Initialize embedding settings (will be reloaded in init())
    this.embeddingSettings = getDefaultEmbeddingSettings();
    this.entityCoreEmbeddingSettings = getDefaultEntityCoreEmbeddingSettings();

    // Initialize custom tools (will be loaded in init())
    this.customTools = {};
    this.pluginManager = createPluginManager(
      join(config.dataRoot, ".psycheros", "plugins"),
      () => this.llm,
      join(config.projectRoot, "bundled-plugins"),
      config.dataRoot,
      // Read at send time — plugins capture their services object in
      // start(), which runs before discord settings load.
      () => this.discordSettings.botToken || undefined,
    );
    this.pluginInstaller = new PluginInstaller(config.dataRoot);

    // Initialize voice settings (will be reloaded from settings in init())
    this.voiceSettings = getDefaultVoiceSettings();
    this.fluxSettings = getDefaultFluxSettings();

    // Initialize tool registry with only allowed tools
    this.tools = createDefaultRegistry(config.allowedTools ?? []);

    // Initialize RAG configuration
    this.ragConfig = {
      ...DEFAULT_RAG_CONFIG,
      ...config.ragConfig,
      memoriesDir: join(
        config.dataRoot,
        config.ragConfig?.memoriesDir ?? DEFAULT_RAG_CONFIG.memoriesDir,
      ),
    };

    // Initialize chat RAG if enabled
    if (this.ragConfig.enabled) {
      this.chatRAG = getConversationRAG(this.db.getRawDb());
    }

    // Store MCP client if provided
    this.mcpClient = config.mcpClient ?? null;

    // entity-core embedding-rebuild notifications → SSE `embedding_reindex`
    // events for the re-index banner. Suppressed while the re-embed
    // orchestrator runs — it emits its own events with its own phase totals.
    this.mcpClient?.setRebuildListener((e) => {
      if (this.reEmbedOrchestrator?.isRunning()) return;
      try {
        getBroadcaster().broadcastEvent(
          "embedding_reindex",
          e as unknown as Record<string, unknown>,
          null,
        );
      } catch {
        // Broadcaster not ready yet (early startup). Safe to drop — except
        // for `model_change_detected`, which is terminal and never re-sent.
        // That case is covered durably by the init() dimension check + the
        // app shell's load-time sync check.
      }
    });

    // Initialize lorebook manager
    this.lorebookManager = new LorebookManager(this.db);

    // Initialize vault manager
    this.vaultManager = new VaultManager(
      this.db,
      config.projectRoot,
      config.dataRoot,
    );
    // Obsidian integration mode (docs/design/vault-obsidian.md) — off by
    // default; the vault behaves exactly as before when disabled.
    this.vaultManager.migrateFlattenGlobal().catch(() => {});
    // Remote access self-heal: `tailscale serve` config can be wiped by a
    // reboot quirk, a Tailscale update, or node re-auth (users were re-
    // typing the command every boot). If the toggle says on but serve
    // isn't running, re-enable it silently.
    (async () => {
      try {
        const { enabled } = await loadRemoteAccessSettings(config.dataRoot);
        if (!enabled) return;
        const port = config.port ?? 3000;
        const state = await getRemoteAccessState(port);
        if (!state.serving) {
          await setRemoteAccessEnabled(config.dataRoot, port, true);
          console.log("[RemoteAccess] serve was down at boot — re-enabled");
        }
      } catch { /* best-effort */ }
    })();
    loadVaultSettings(config.dataRoot).then((vaultSettings) => {
      this.vaultManager?.setObsidianMode(vaultSettings.obsidianEnabled);
      // Upgrade path: an install that turned the mode on before
      // normalization existed still gets its one-time pass.
      if (vaultSettings.obsidianEnabled) {
        this.vaultManager?.normalizeForObsidian().catch(() => {});
      }
    }).catch(() => {});

    // Create abort controller for graceful shutdown
    this.abortController = new AbortController();

    // Chat search self-heal: a message with no embedding is invisible to
    // chat-memory search. An import clears the table, and an install from
    // before some of its messages were indexed has gaps; the pass that
    // indexes what the chat loop would have indexed runs in the background
    // once the boot is out of the way. A fully indexed install pays one query.
    setTimeout(() => {
      const signal = this.abortController?.signal;
      if (signal?.aborted || this.reEmbedOrchestrator?.isRunning()) return;
      this.chatRAG?.indexMissing({
        signal,
        onProgress: (indexed) => {
          if (indexed > 0 && indexed % 500 === 0) {
            console.log(
              `[ChatRAG] Search self-heal: ${indexed} messages indexed`,
            );
          }
        },
      }).then((result) => {
        if (result.indexed + result.failed > 0) {
          console.log(
            `[ChatRAG] Search self-heal: ${result.indexed} messages indexed, ${result.failed} failed`,
          );
        }
      }).catch(() => {});
    }, 20_000);

    // Initialize device status cache for SA system
    // Uses getters so settings changes from init()/UI updates are picked up on next refresh
    this.deviceCache = new DeviceStatusCache({
      homeSettings: () => this.homeSettings,
      lovenseSettings: () => this.lovenseSettings,
      buttplugSettings: () => this.buttplugSettings,
      bleSettings: () => this.bleSettings,
    });
  }

  /**
   * Initialize async dependencies (must be called before start()).
   */
  async init(): Promise<void> {
    this.llmProfileSettings = await loadProfileSettings(
      this.config.dataRoot,
    );
    this.webSearchSettings = await loadWebSearchSettings(
      this.config.dataRoot,
    );
    this.discordSettings = await loadDiscordSettings(this.config.dataRoot);
    this.discordGatewayConfig = await loadDiscordGatewayConfig(
      this.config.dataRoot,
    );
    this.homeSettings = await loadHomeSettings(this.config.dataRoot);
    this.lovenseSettings = await loadLovenseSettings(this.config.dataRoot);
    this.buttplugSettings = await loadButtplugSettings(this.config.dataRoot);
    this.bleSettings = await loadBLESettings(this.config.dataRoot);
    this.imageGenSettings = await loadImageGenSettings(this.config.dataRoot);
    this.entityCoreLLMSettings = await loadEntityCoreLLMSettings(
      this.config.dataRoot,
    );
    this.embeddingSettings = await loadEmbeddingSettings(this.config.dataRoot);
    this.entityCoreEmbeddingSettings = await loadEntityCoreEmbeddingSettings(
      this.config.dataRoot,
    );
    // What's New feed — background-cache GitHub releases for the splash.
    // Failures are non-fatal; the last cache keeps serving.
    startWhatsNewRefresh(this.config.dataRoot);
    // Apply the saved model to the embedder singleton's config BEFORE any
    // getEmbedder() call. Without this, the singleton defaults to MiniLM
    // (384d) and the first chat turn embeds the query at the wrong dim —
    // mismatching whatever the saved settings + vec tables actually use.
    setEmbedderConfig(
      this.embeddingSettings.modelRepoId,
      resolveDimension(this.embeddingSettings),
    );

    // Reconciliation check: the settings file is the embedder's truth, the
    // app_metadata row is the vec0 tables' truth. They diverge when a model
    // switch persisted settings but the re-embed never completed (or failed).
    // Every retrieval path then fails with dimension mismatches while turns
    // keep working — so surface it loudly here. The app shell re-checks this
    // on page load (see checkEmbeddingSync in psycheros.js) and offers the
    // re-index banner; this log line is the daemon-side trace.
    const settingsDim = resolveDimension(this.embeddingSettings);
    const tableDim = readActiveDimension(this.db.getRawDb());
    if (settingsDim !== tableDim) {
      console.error(
        `[Embeddings] Index out of sync: settings model is ${settingsDim}d but vec tables are ${tableDim}d. ` +
          `RAG, memory, vault, and graph retrieval will fail until re-indexed (Settings > Model Settings > Embeddings).`,
      );
    }

    // Wire the re-embed orchestrator. The entity-core trigger callback is
    // attached lazily on first run — mcpClient may still be connecting at
    // Server.init() time.
    this.reEmbedOrchestrator = new ReEmbedOrchestrator({
      db: this.db.getRawDb(),
      dataRoot: this.config.dataRoot,
      onProgress: (p) => {
        const snapshot = this.reEmbedOrchestrator?.getSnapshot();
        if (snapshot) {
          for (const listener of this.reEmbedListeners) {
            try {
              listener(snapshot);
            } catch {
              // listener errors non-fatal
            }
          }
        }
        // Unified re-index banner event — same shape as entity-core's
        // rebuild notifications, so the UI has one event type for both
        // journeys.
        const phase: import("../embeddings/reindex-event.ts").ReindexPhase =
          p.phase === "complete"
            ? "done"
            : p.phase === "error"
            ? "failed"
            : p.phase === "preparing"
            ? "started"
            : "progress";
        try {
          getBroadcaster().broadcastEvent(
            "embedding_reindex",
            { phase, done: p.current, total: p.total, message: p.message },
            null,
          );
        } catch {
          // Broadcaster not ready (early startup) — non-fatal
        }
      },
    });
    // Image library: one-time migration to the decoupled layout, then
    // ensure the library + light-side thumb dirs exist. Partial-failure
    // safe — the migrated flag only sets on a clean pass and retries
    // otherwise.
    const imageLibSettings = await loadImageLibrarySettings(
      this.config.dataRoot,
    );
    const library = libraryLocation(this.config.dataRoot, imageLibSettings);
    if (library.reason !== "kept") {
      console.log(
        `[ImageLibrary] ${
          library.reason === "configured-not-kept"
            ? "configured path"
            : "default location"
        } is not kept here; the library is at ${library.root}`,
      );
    }
    if (!imageLibSettings.migrated) {
      await runImageLibraryMigration(this.config.dataRoot, imageLibSettings);
      await saveImageLibrarySettings(this.config.dataRoot, imageLibSettings);
    } else {
      await ensureImageDirs(this.config.dataRoot, imageLibSettings);
    }

    this.toolSettings = await loadToolsSettings(this.config.dataRoot);
    this.customTools = await loadCustomTools(this.config.dataRoot);
    // External MCP servers: connect the configured set and keep the live
    // registry's MCP tools in sync with connection/opt-in state. Failures
    // are per-server (status surfaces in Plugins settings) — never fatal.
    const mcpManager = getMcpServerManager();
    mcpManager.onToolsChanged = () => syncMcpTools(this.tools);
    await mcpManager.applySettings(
      await loadMcpServersSettings(this.config.dataRoot),
    );
    this.voiceSettings = await loadVoiceSettings(this.config.dataRoot);
    // Boot path: the TTS debug gate must reflect the loaded settings —
    // updateVoiceSettings (the other setter call site) only runs on saves.
    setTtsDebugEnabled(this.voiceSettings.voiceChatDebug === true);
    this.fluxSettings = await loadFluxSettings(this.config.dataRoot);
    await initAvatarSettingsStore(
      this.config.dataRoot,
      await loadAvatarSettings(this.config.dataRoot),
      // Conversation → look mappings live in the DB (cleaned up with the
      // conversation); the store mirrors them for sync composition.
      {
        list: () => this.db.listConversationLooks(),
        set: (conversationId, lookKey) =>
          this.db.setConversationLook(conversationId, lookKey),
        clear: (conversationId) =>
          this.db.deleteConversationLook(conversationId),
        purgeLook: (lookKey) => this.db.purgeConversationLooksForLook(lookKey),
      },
    );
    await initStageStore(
      this.config.dataRoot,
      await loadStageSettings(this.config.dataRoot),
      // Conversation → scene staging lives in the DB (cleaned up with the
      // conversation); the store mirrors it for sync composition.
      {
        list: () => this.db.listConversationScenes(),
        set: (conversationId, sceneKey, variation, lightingOverride) =>
          this.db.setConversationScene(
            conversationId,
            sceneKey,
            variation,
            lightingOverride,
          ),
        clear: (conversationId) =>
          this.db.deleteConversationScene(conversationId),
        purgeScene: (sceneKey) =>
          this.db.purgeConversationScenesForScene(sceneKey),
      },
    );
    initAvatarMood({
      dataRoot: this.config.dataRoot,
      variant: () => this.fluxSettings.moodClassifierVariant ?? "int8",
    });
    // The flux manager is constructed + started in start() via
    // startFlux(), so it can be started/stopped at runtime without a
    // full server bounce (POST /api/flux/start|stop|restart).

    // Initialize the workspace supervisor (sub-agent OpenCode sessions).
    // Off-by-default — only takes effect when the `workspace` tool is enabled
    // and OpenCode is installed locally. Failure here doesn't break startup;
    // the supervisor just reports capabilities=disabled in that case.
    try {
      const workspaceRoot = join(
        this.config.dataRoot,
        ".psycheros",
        "workspace",
      );
      await Deno.mkdir(workspaceRoot, { recursive: true }).catch(() => {});
      const supervisor = new WorkspaceSupervisor({
        workspaceRoot,
        selfOrigin: `http://127.0.0.1:${this.config.port ?? 3000}`,
        db: this.db,
        projectRoot: this.config.projectRoot,
        dataRoot: this.config.dataRoot,
        entityName: await this.readEntityName(),
        contextBlock: await this.readWorkspaceContextBlock(),
        getWorkspaceLlmProfile: async () => this.readWorkspaceLlmProfile(),
        // The workspace's worker model (result summaries, write reflection) is
        // the active profile's worker, as it is for titles and memories — not
        // the env-keyed client, which only exists where the ZAI_* variables
        // are exported.
        createWorker: () => {
          const profile = this.getActiveLLMProfile();
          return profile
            ? createClientFromProfile(profile, {
              useWorker: true,
              thinkingEnabled: false,
            })
            : null;
        },
        onAsyncComplete: (sessionId, conversationId, run) => {
          this.handleWorkspaceAsyncComplete(sessionId, conversationId, run);
        },
        runEntityTurn: async (conversationId, userMessage, options) =>
          await this.runWorkspaceEntityTurn(
            conversationId,
            userMessage,
            options,
          ),
        // (sessionId travels inside options.sessionId — set by engaged-runner)
      });
      setWorkspaceSupervisor(supervisor);

      // Ask the OpenCode version once at start so the workspace status can
      // show it from the first page load. From here it is asked again only
      // when the workspace tool is used, or when the binary appears or moves.
      supervisor.detectCapabilities().catch(() => {});

      // Establish the shared OpenCode runtime (one node_modules, symlinked
      // into every sandbox) — promotes from an existing sandbox and sweeps
      // redundant copies. Best-effort; failure never blocks startup.
      try {
        const { ensureOpencodeRuntime } = await import(
          "../workspace/opencode-runtime.ts"
        );
        await ensureOpencodeRuntime(workspaceRoot, this.db);
      } catch (err) {
        console.warn(
          "[workspace] shared OpenCode runtime setup failed:",
          err instanceof Error ? err.message : String(err),
        );
      }

      // Clean up sessions stuck in "running" from a previous server lifecycle.
      // When the server restarts (--watch, crash, manual restart), any in-flight
      // sync/async sessions are orphaned — the OpenCode subprocess is dead but
      // the DB row still says "running." Mark them as failed so the entity and
      // UI don't wait forever.
      // NOTE: `suspended` sessions are intentionally NOT cleaned up — they
      // represent workspaces blocked on an ask_origin_conversation answer,
      // waiting for the user to respond. The user can answer from the
      // workspace list after a restart.
      const stuck = this.db.listWorkspaceSessions({
        status: ["pending", "running", "paused"],
      });
      for (const s of stuck) {
        this.db.updateWorkspaceSessionStatus(s.id, "failed", {
          error:
            "Server restarted while session was running — process was orphaned.",
        });
        console.log(
          `[workspace] cleaned up orphaned session ${s.id} (was ${s.status})`,
        );
      }

      // Recover any pending ask_origin_conversation queries from disk. The
      // queue persists pending queries to `<dataRoot>/.psycheros/workspace-pending-queries.json`
      // so they survive restarts. Re-enqueue + re-broadcast so the UI picks
      // them up (sub-bar, toast recovery) without the user losing the
      // question.
      getQueryQueue().initPersistence(this.config.dataRoot);
      getQueryQueue().recoverFromDisk();
    } catch (err) {
      console.error("[server] workspace supervisor init failed:", err);
    }

    // Initialize the unified backup service. Lives outside psycheros.db —
    // JSONL files under <dataRoot>/.psycheros/backups/. Every entity-data
    // write (messages, pulses, lorebooks, vault docs, custom tools) archives
    // the pre-edit state through this service before applying.
    initBackupService(this.config.dataRoot);

    await this.pluginManager.load();
    this.reloadLLMClient();
    this.reloadToolRegistry();

    // Index any vault template files seeded by init that aren't in the DB yet
    await this.vaultManager.indexSeededTemplates();

    // Load general settings to set PSYCHEROS_DISPLAY_TZ for server-side timestamp formatting
    try {
      const settingsText = await Deno.readTextFile(
        `${this.config.dataRoot}/.psycheros/general-settings.json`,
      );
      const settings = JSON.parse(settingsText) as { timezone?: string };
      if (settings.timezone) {
        Deno.env.set("PSYCHEROS_DISPLAY_TZ", settings.timezone);
      }
    } catch {
      // No settings file yet — use system default
    }
  }

  /**
   * Read the entity's display name for the workspace agent file + terminal
   * view. Single source of truth: the general-settings entityName (same name
   * used across the app).
   */
  private async readEntityName(): Promise<string> {
    return await readWorkspaceEntityName(this.config.dataRoot);
  }

  /**
   * Read the per-entity context block for the workspace agent file. Pulls
   * from workspace-settings.json; falls back to a minimal default.
   */
  private async readWorkspaceContextBlock(): Promise<string> {
    try {
      const text = await Deno.readTextFile(
        `${this.config.dataRoot}/.psycheros/workspace-settings.json`,
      );
      const settings = JSON.parse(text) as { contextBlock?: string };
      if (settings.contextBlock && typeof settings.contextBlock === "string") {
        return settings.contextBlock;
      }
    } catch {
      // No settings file — fall through
    }
    return "I am working with my human on this computer.";
  }

  /**
   * Read the LLM profile to forward to OpenCode at session spawn.
   *
   * Looks up `llmProfileId` from workspace-settings.json, then resolves it
   * against the in-memory `llmProfileSettings.profiles`. Returns undefined
   * if no profile is selected or the selected ID no longer exists.
   *
   * Called fresh on each session spawn (and resume), so changes to either
   * the workspace settings or the underlying profile propagate automatically.
   */
  private async readWorkspaceLlmProfile(): Promise<
    | { baseUrl: string; apiKey: string; model: string }
    | undefined
  > {
    let profileId: string | undefined;
    try {
      const text = await Deno.readTextFile(
        `${this.config.dataRoot}/.psycheros/workspace-settings.json`,
      );
      const settings = JSON.parse(text) as { llmProfileId?: string };
      if (
        settings.llmProfileId && typeof settings.llmProfileId === "string"
      ) {
        profileId = settings.llmProfileId;
      }
    } catch {
      // No settings file — fall through
    }
    if (!profileId) return undefined;

    const profile = this.llmProfileSettings?.profiles.find((p) =>
      p.id === profileId
    );
    if (!profile) return undefined;

    return {
      // Strip endpoint suffixes — Psycheros profiles often store the full
      // chat-completions URL (used as-is by the daemon's LLM client), but
      // OpenCode follows OpenAI SDK convention and appends `/chat/completions`
      // itself. Without stripping, OpenCode would request the doubled path
      // and get a 404.
      baseUrl: stripEndpointSuffix(profile.baseUrl),
      apiKey: profile.apiKey,
      model: profile.model,
    };
  }

  // ===========================================================================
  // Workspace route handlers
  // ===========================================================================

  private async handleWorkspaceStatus(): Promise<Response> {
    const supervisor = getWorkspaceSupervisor();
    if (!supervisor) {
      return workspaceJsonResponse({
        enabled: false,
        reason: "supervisor_not_initialized",
      });
    }
    const capabilities = await supervisor.detectCapabilities();
    const activeSessions = supervisor.listActiveSessions();
    const pinnedSessions = this.db.listPinnedWorkspaceSessions();
    return workspaceJsonResponse({
      enabled: capabilities.opencodeInstalled,
      capabilities,
      activeSessionCount: activeSessions.length,
      // What is waiting on the user. A session blocked on a question or a
      // write approval still counts as active — these say it is not working.
      pendingQuestions: getQueryQueue().listPending().length,
      pendingApprovals: getApprovalQueue().listPending().length,
      activeSessions: activeSessions.map((s) => ({
        id: s.id,
        conversationId: s.conversationId,
        status: s.status,
        mode: s.mode,
        goal: s.briefing.goal.slice(0, 80),
        stalled: supervisor.isStalled(s.id),
      })),
      pinnedSessions: pinnedSessions.map((s) => ({
        id: s.id,
        conversationId: s.conversationId,
        status: s.status,
        mode: s.mode,
        goal: s.briefing.goal.slice(0, 80),
      })),
    });
  }

  private async handleWorkspaceListSessions(): Promise<Response> {
    const supervisor = getWorkspaceSupervisor();
    if (!supervisor) {
      return workspaceJsonResponse({ sessions: [] });
    }
    const sessions = supervisor.listActiveSessions();
    return workspaceJsonResponse({ sessions });
  }

  private async handleWorkspaceGetSession(
    sessionId: string,
  ): Promise<Response> {
    const supervisor = getWorkspaceSupervisor();
    if (!supervisor) {
      return workspaceJsonResponse(
        { error: "supervisor_not_initialized" },
        503,
      );
    }
    const session = supervisor.getSession(sessionId);
    if (!session) {
      return workspaceJsonResponse({ error: "session_not_found" }, 404);
    }
    return workspaceJsonResponse({ session });
  }

  private async handleWorkspaceRespond(
    sessionId: string,
    request: Request,
  ): Promise<Response> {
    let body: { answer?: string; queryId?: string } = {};
    try {
      body = await request.json() as { answer?: string; queryId?: string };
    } catch {
      return workspaceJsonResponse(
        { ok: false, error: "Invalid JSON body" },
        400,
      );
    }

    const queue = getQueryQueue();
    // If a specific queryId given, answer that one; else find the pending
    // query for this session (Phase 2 supports one pending query per session).
    const target = body.queryId
      ? queue.get(body.queryId)
      : queue.getPendingForSession(sessionId);

    if (!target) {
      return workspaceJsonResponse(
        { ok: false, error: "No pending query for this session", sessionId },
        404,
      );
    }
    if (target.status !== "pending") {
      return workspaceJsonResponse(
        { ok: false, error: `Query already ${target.status}`, sessionId },
        409,
      );
    }

    const answer = typeof body.answer === "string" ? body.answer : "";
    if (!answer.trim()) {
      return workspaceJsonResponse(
        { ok: false, error: "Answer cannot be empty" },
        400,
      );
    }

    const resolved = queue.answer(target.id, answer);

    // Per plan §14 suspend model: the workspace was suspended waiting for
    // this answer. Resume it — the answer becomes the new instruction. For
    // engaged mode this re-invokes runEngagedSession with `resumeFrom`; for
    // sync/async it spawns a fresh opencode run with --continue.
    const supervisor = getWorkspaceSupervisor();
    if (supervisor) {
      try {
        await supervisor.resumeSession(sessionId, answer);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(
          `[workspace] resume after respond failed for ${sessionId}: ${msg}`,
        );
        // Query is resolved — return ok with the warning. The user can retry
        // via the workspace resume action if needed.
        return workspaceJsonResponse({
          ok: true,
          query: resolved,
          warning: `Query resolved but resume failed: ${msg}`,
        });
      }
    }

    return workspaceJsonResponse({ ok: true, query: resolved });
  }

  private async handleWorkspaceApprovalDecision(
    approvalId: string,
    approve: boolean,
    request: Request,
  ): Promise<Response> {
    let body: { reason?: string; decidedBy?: string } = {};
    try {
      body = await request.json() as { reason?: string; decidedBy?: string };
    } catch {
      // Body is optional — empty JSON or no body is fine.
    }

    const queue = getApprovalQueue();
    const proposal = queue.get(approvalId);
    if (!proposal) {
      return workspaceJsonResponse(
        { ok: false, error: "Unknown approval proposal", approvalId },
        404,
      );
    }
    if (proposal.status !== "pending") {
      return workspaceJsonResponse(
        {
          ok: false,
          error: `Proposal already ${proposal.status}`,
          approvalId,
        },
        409,
      );
    }

    const decidedBy = typeof body.decidedBy === "string"
      ? body.decidedBy
      : "user";
    const reason = typeof body.reason === "string" ? body.reason : undefined;

    const resolved = approve
      ? queue.approve(approvalId, decidedBy, reason)
      : queue.deny(approvalId, decidedBy, reason);

    return workspaceJsonResponse({ ok: true, proposal: resolved });
  }

  private handleWorkspaceListApprovals(): Response {
    const queue = getApprovalQueue();
    return workspaceJsonResponse({
      pending: queue.listPending(),
    });
  }

  /**
   * List pending query-back questions. Used by the browser on init / SSE
   * reconnect to re-render toasts that would otherwise be invisible after a
   * page refresh (EventSource doesn't replay missed events).
   */
  private handleWorkspaceListQueries(): Response {
    const queue = getQueryQueue();
    return workspaceJsonResponse({
      pending: queue.listPending(),
    });
  }

  /**
   * Toast idle timer fired — the user hasn't engaged with the toast for
   * 5 min. Signal the blocked ask_origin_conversation / ask_user tool call
   * to unblock (OpenCode / entity gets "[timed out]" and ends its turn),
   * then mark the session suspended. The query stays pending so the user
   * can still answer from the workspace list.
   *
   * Per plan §14: this is the suspend trigger. While
   * the toast is up the workspace stays RUNNING with the process alive
   * (blocking on the tool call). Only this signal transitions to suspended.
   */
  private handleWorkspaceSuspendQuery(queryId: string): Response {
    const queue = getQueryQueue();
    const query = queue.get(queryId);
    if (!query) {
      return workspaceJsonResponse(
        { ok: false, error: "Query not found" },
        404,
      );
    }
    if (query.status !== "pending") {
      return workspaceJsonResponse(
        { ok: false, error: `Query already ${query.status}` },
        409,
      );
    }

    // Signal any blocked waitForAnswer callers. They'll see the query is
    // still pending and return their "[timed out]" text — OpenCode / entity
    // ends its turn naturally.
    queue.signalSuspend(queryId);

    // Mark the session suspended. The supervisor's pending-query check
    // would also catch this on OpenCode exit, but setting it here is
    // defensive in case OpenCode is slow to exit or the entity needs
    // extra turns to wind down.
    const supervisor = getWorkspaceSupervisor();
    if (supervisor) {
      const session = supervisor.getSession(query.sessionId);
      if (session && session.status === "running") {
        this.db.updateWorkspaceSessionStatus(query.sessionId, "suspended", {
          opencodeSessionId: session.opencodeSessionId,
        });
      }
    }

    return workspaceJsonResponse({
      ok: true,
      queryId,
      sessionId: query.sessionId,
    });
  }

  /**
   * User-initiated session cancel — the killswitch for a session that is
   * stuck or unwanted, from the workspace list's Cancel button. Kills the
   * OpenCode subprocess (SIGTERM) and marks the session cancelled; the run's
   * own outcome is then recorded through finishRun, which keeps it cancelled.
   */
  private handleWorkspaceCancel(sessionId: string): Response {
    const supervisor = getWorkspaceSupervisor();
    if (!supervisor) {
      return workspaceJsonResponse(
        { ok: false, error: "supervisor not initialized" },
        503,
      );
    }
    const killed = supervisor.killSession(sessionId);
    return workspaceJsonResponse({
      ok: true,
      sessionId,
      killed,
      message: killed
        ? "OpenCode subprocess killed (SIGTERM). Session marked cancelled."
        : "No active subprocess found — session marked cancelled in DB only.",
    });
  }

  /**
   * Debug endpoint — directly invokes supervisor.openSession without going
   * through the entity/LLM. Lets us test the workspace plumbing in isolation.
   * Body: {goal: string, context?: string, mode?: "sync"|"async"|"collaborative"}.
   *
   * Not part of the public API — for local testing only.
   */
  private async handleWorkspaceDebugTestOpen(
    request: Request,
  ): Promise<Response> {
    const supervisor = getWorkspaceSupervisor();
    if (!supervisor) {
      return workspaceJsonResponse(
        { ok: false, error: "supervisor not initialized" },
        503,
      );
    }

    let body: { goal?: string; context?: string; mode?: string };
    try {
      body = await request.json() as {
        goal?: string;
        context?: string;
        mode?: string;
      };
    } catch {
      return workspaceJsonResponse({ ok: false, error: "Invalid JSON" }, 400);
    }

    if (!body.goal) {
      return workspaceJsonResponse(
        { ok: false, error: "Missing required field: goal" },
        400,
      );
    }

    try {
      const result = await supervisor.openSession({
        mode: (body.mode as "sync" | "async" | "collaborative") ?? "sync",
        briefing: {
          goal: body.goal,
          context: body.context,
        },
      });
      return workspaceJsonResponse({
        ok: true,
        session: result.session,
        run: {
          ok: result.run.ok,
          sessionId: result.run.sessionId,
          tokensUsed: result.run.tokensUsed,
          finalTextLength: result.run.finalText?.length ?? 0,
          finalTextPreview: result.run.finalText?.slice(0, 500),
          error: result.run.error,
          eventCount: result.run.rawEvents.length,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return workspaceJsonResponse(
        { ok: false, error: message },
        500,
      );
    }
  }

  /**
   * Persist workspace settings to <dataRoot>/.psycheros/workspace-settings.json.
   * The supervisor reads from this file at init; the read helpers here also
   * read on each request so changes take effect without restart for new sessions.
   */
  private async handleSaveWorkspaceSettings(
    request: Request,
  ): Promise<Response> {
    let body: Record<string, unknown> = {};
    try {
      body = await request.json() as Record<string, unknown>;
    } catch {
      return workspaceJsonResponse({ ok: false, error: "Invalid JSON" }, 400);
    }

    const settingsPath =
      `${this.config.dataRoot}/.psycheros/workspace-settings.json`;
    const existing = await this.readWorkspaceSettingsFile();
    const updated: Record<string, unknown> = { ...existing };

    if (typeof body.contextBlock === "string") {
      updated.contextBlock = body.contextBlock;
    }
    if (typeof body.partyhardDefault === "boolean") {
      updated.partyhardDefault = body.partyhardDefault;
    }
    // defaultIsolation: 'sandboxed' or 'feral'. Reject other values.
    if (
      typeof body.defaultIsolation === "string" &&
      (body.defaultIsolation === "sandboxed" ||
        body.defaultIsolation === "feral")
    ) {
      updated.defaultIsolation = body.defaultIsolation;
    }
    // llmProfileId: empty string clears it, valid string sets it.
    if (typeof body.llmProfileId === "string") {
      updated.llmProfileId = body.llmProfileId;
    }
    // opencodeBinaryPath: empty string clears it, valid string sets it.
    if (typeof body.opencodeBinaryPath === "string") {
      updated.opencodeBinaryPath = body.opencodeBinaryPath.trim() || undefined;
    }
    // projectsPath: empty string resets to the per-OS default.
    if (typeof body.projectsPath === "string") {
      updated.projectsPath = body.projectsPath.trim() || undefined;
    }
    // forwardLlmProfile: when false, Psycheros stops injecting its LLM
    // profile into per-session opencode.json and trusts the user's existing
    // OpenCode auth. Useful for users who already run OpenCode independently.
    if (typeof body.forwardLlmProfile === "boolean") {
      updated.forwardLlmProfile = body.forwardLlmProfile;
    }
    // alwaysAskPaths: array of path prefixes that ALWAYS prompt before
    // access (per plan §13b). Even Feral/partyhard respects this. Stored
    // as array of strings; UI sends newline-separated text, we split here.
    if (typeof body.alwaysAskPaths === "string") {
      updated.alwaysAskPaths = body.alwaysAskPaths
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    }
    // houseRules: free-form prose rules injected into both opencode agent
    // file AND entity workspace-context systemPromptSuffix (per plan §13c).
    if (typeof body.houseRules === "string") {
      updated.houseRules = body.houseRules;
    }
    if (
      typeof body.sandboxRetentionDays === "number" &&
      body.sandboxRetentionDays >= 0 && body.sandboxRetentionDays <= 365
    ) {
      updated.sandboxRetentionDays = Math.floor(body.sandboxRetentionDays);
    }
    // Migrate away the deprecated opencodeModel field if it lingered.
    delete updated.opencodeModel;

    try {
      await Deno.writeTextFile(settingsPath, JSON.stringify(updated, null, 2));
    } catch (err) {
      return workspaceJsonResponse(
        {
          ok: false,
          error: `Failed to save: ${
            err instanceof Error ? err.message : String(err)
          }`,
        },
        500,
      );
    }

    return workspaceJsonResponse({ ok: true, settings: updated });
  }

  /**
   * Read the raw workspace-settings.json (or empty object if missing).
   * Unlike readEntityName/readWorkspaceContextBlock which return defaults,
   * this returns the raw shape for the settings fragment to render.
   */
  private async readWorkspaceSettingsFile(): Promise<Record<string, unknown>> {
    try {
      const text = await Deno.readTextFile(
        `${this.config.dataRoot}/.psycheros/workspace-settings.json`,
      );
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  /**
   * Render the workspace settings fragment. Reads current settings (or defaults)
   * and renders a form. Save goes to POST /api/workspace/settings.
   */
  /**
   * Render the pinned-projects management list for the workspace settings
   * fragment: pinned sessions (Unpin + Open) plus recent finished sessions
   * (Pin) so the user has a pin path that doesn't depend on the entity.
   */
  private renderPinnedProjectsList(): string {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

    const rowHtml = (
      s: {
        id: string;
        conversationId: string;
        mode: string;
        status: string;
        briefing: { goal: string };
        lastActivityAt: string;
      },
      pinned: boolean,
    ): string => {
      const goal = s.briefing.goal.length > 70
        ? s.briefing.goal.slice(0, 67) + "..."
        : s.briefing.goal;
      return `<div class="pin-row" data-session-id="${esc(s.id)}">
  <div class="pin-row-body">
    <span class="pin-row-goal">${esc(goal)}</span>
    <span class="pin-row-meta">${esc(s.mode)} · ${esc(s.status)} · ${
        esc(s.lastActivityAt.slice(0, 10))
      }</span>
  </div>
  <a class="btn btn--ghost btn--xs" href="/c/${esc(s.conversationId)}">Open</a>
  <button type="button" class="btn btn--ghost btn--xs" onclick="Psycheros.toggleWorkspacePin('${
        esc(s.id)
      }', ${!pinned}, this)">${pinned ? "Unpin" : "Pin"}</button>
</div>`;
    };

    const pinned = this.db.listPinnedWorkspaceSessions();
    const recent = this.db
      .listWorkspaceSessions({
        status: ["complete", "failed", "cancelled"],
      })
      .filter((s) => !s.pinned)
      .slice(0, 8);

    const parts: string[] = [];
    if (pinned.length > 0) {
      parts.push(pinned.map((s) => rowHtml(s, true)).join("\n"));
    } else {
      parts.push(`<div class="pin-row-empty">No pinned projects.</div>`);
    }
    if (recent.length > 0) {
      parts.push(`<div class="pin-list-label">Recent sessions</div>`);
      parts.push(recent.map((s) => rowHtml(s, false)).join("\n"));
    }
    return parts.join("\n");
  }

  private async renderWorkspaceSettingsFragment(): Promise<Response> {
    const { renderSettingsBackButton } = await import("./templates.ts");
    // Read sync — the file is small and we don't want to make this method async
    // just for that. If read fails, fall back to empty defaults.
    let settings: Record<string, unknown> = {};
    try {
      const text = Deno.readTextFileSync(
        `${this.config.dataRoot}/.psycheros/workspace-settings.json`,
      );
      settings = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // defaults
    }

    const contextBlock = typeof settings.contextBlock === "string"
      ? settings.contextBlock
      : "";
    const partyhardDefault = settings.partyhardDefault === true;
    const sandboxRetentionDays =
      typeof settings.sandboxRetentionDays === "number" &&
        settings.sandboxRetentionDays >= 0
        ? Math.floor(settings.sandboxRetentionDays)
        : 7;
    const defaultIsolation = settings.defaultIsolation === "feral"
      ? "feral"
      : "sandboxed";
    const opencodeBinaryPath = typeof settings.opencodeBinaryPath === "string"
      ? settings.opencodeBinaryPath
      : "";
    // Show the resolved default as the concrete value so saving keeps it.
    const projectsPath = await readProjectsPath(this.config.dataRoot);
    const forwardLlmProfile = settings.forwardLlmProfile !== false;
    const alwaysAskPaths = Array.isArray(settings.alwaysAskPaths)
      ? (settings.alwaysAskPaths as string[]).join("\n")
      : "";
    const houseRules = typeof settings.houseRules === "string"
      ? settings.houseRules
      : "";
    const selectedProfileId = typeof settings.llmProfileId === "string"
      ? settings.llmProfileId
      : "";

    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

    // Build the LLM profile dropdown options from the in-memory profile list.
    // The active profile is marked as the suggested default if no workspace-
    // specific selection exists yet.
    const profileOptions = this.llmProfileSettings?.profiles ?? [];
    const activeProfileId = this.llmProfileSettings?.activeProfileId;
    const profileDropdown = profileOptions.length === 0
      ? `<p class="settings-field-hint">
          No LLM profiles configured. Create one in
          <a href="/fragments/settings/model">Model Settings</a> first.
        </p>`
      : `<select id="llmProfileId" name="llmProfileId">
          <option value="">— Select a profile —</option>
          ${
        profileOptions.map((p) => {
          const isSelected = p.id === selectedProfileId ||
            (selectedProfileId === "" && p.id === activeProfileId);
          return `<option value="${esc(p.id)}"${
            isSelected ? " selected" : ""
          }>${esc(p.name)} (${esc(p.model)})</option>`;
        }).join("")
      }
        </select>`;

    const html = `<div class="settings-view workspace-settings">
      <div class="settings-header">
        <div class="settings-header-row">
          ${renderSettingsBackButton()}
          <div>
            <h1 class="settings-title">Workspace</h1>
            <p class="settings-desc">The entity's OpenCode faculty — configuration, cleanup, and past sessions.</p>
          </div>
        </div>
      </div>

      <div class="settings-tabs">
        <button type="button" class="settings-tab active" data-tab="general" onclick="Psycheros.switchWorkspaceTab('general')">General</button>
        <button type="button" class="settings-tab" data-tab="sessions" onclick="Psycheros.switchWorkspaceTab('sessions')">Sessions</button>
      </div>

      <div class="settings-content" id="settings-content">
      <div id="workspace-tab-general">
      <form id="workspace-settings-form">
        <div class="settings-field">
          <label for="contextBlock">Context block</label>
          <textarea id="contextBlock" name="contextBlock" rows="4" placeholder="">${
      esc(contextBlock)
    }</textarea>
          <p class="settings-field-hint">Passed to the coding harness as standing context every turn.</p>
        </div>

        <div class="settings-field">
          <label for="llmProfileId">LLM profile</label>
          ${profileDropdown}
          <p class="settings-field-hint">
            Forwarded to OpenCode at session spawn — no separate
            <code>opencode auth</code> setup needed. Changes propagate to new
            sessions automatically.
          </p>
        </div>

        <div class="settings-field">
          <label>
            <input type="checkbox" id="forwardLlmProfile" name="forwardLlmProfile" ${
      forwardLlmProfile ? "checked" : ""
    } />
            Forward Psycheros LLM profile to OpenCode
          </label>
          <p class="settings-field-hint">
            Default ON — Psycheros writes its LLM profile into each
            per-session opencode.json and passes the API key via env var.
            Turn OFF if you already have OpenCode configured separately
            (via <code>opencode auth login</code> or your own config) and
            want Psycheros to use that as-is instead. When OFF, no provider
            or credentials are injected — OpenCode uses whatever auth it
            finds in <code>~/.config/opencode/</code>.
          </p>
        </div>

        <!-- Partyhard toggle disabled — OpenCode's --auto doesn't reliably
             gate in headless mode (opencode issues #13851, #16367). Kept in
             the settings JSON schema for compatibility; field hardcodes to
             false on save. Re-enable here + in workspace.ts if the
             coordination layer can enforce the bypass. -->
        <!--
        <div class="settings-field">
          <label>
            <input type="checkbox" id="partyhardDefault" name="partyhardDefault" ${
      partyhardDefault ? "checked" : ""
    } />
            Partyhard by default
          </label>
          <p class="settings-field-hint">
            Bypasses Tier 2/4 permission prompts (entity-data writes, computer path access).
            Does NOT bypass Tier 5 protected paths or OS sandbox.
          </p>
        </div>
        -->

        <div class="settings-field">
          <label for="defaultIsolation">Default isolation</label>
          <select id="defaultIsolation" name="defaultIsolation">
            <option value="sandboxed"${
      defaultIsolation === "sandboxed" ? " selected" : ""
    }>Sandboxed (locked down, work stays in workspace)</option>
            <option value="feral"${
      defaultIsolation === "feral" ? " selected" : ""
    }>Feral (host access — for "help me with my computer" workflows)</option>
          </select>
          <p class="settings-field-hint">
            Sandboxed wraps OpenCode in bwrap/sandbox-exec for kernel-level
            isolation — safe default. Feral runs OpenCode directly on the host
            so the entity can access your real files, projects, and SSH config.
            Tier 5 (daemon files) protected in both via classifyPath.
          </p>
          <p class="settings-field-hint">
            <strong>Windows:</strong> no OS sandbox yet — Sandboxed mode falls
            back to soft enforcement only (permission config + path
            classification), equivalent to Feral.
          </p>
        </div>

        <div class="settings-field">
          <label for="opencodeBinaryPath">OpenCode binary path (optional)</label>
          <input type="text" id="opencodeBinaryPath" name="opencodeBinaryPath" value="${
      esc(opencodeBinaryPath)
    }" placeholder="Auto-detected — set only if Psycheros can't find opencode" />
          <p class="settings-field-hint">
            Psycheros looks for <code>opencode</code> on PATH with
            <code>~/.opencode/bin/opencode</code> as fallback. Set this only
            if your OpenCode install lives elsewhere (npm/brew/scoop/choco/AUR
            installs, custom locations). Absolute path to the binary.
          </p>
        </div>

        <div class="settings-field">
          <label for="projectsPath">Projects folder</label>
          <input type="text" id="projectsPath" name="projectsPath" value="${
      esc(projectsPath)
    }" />
          <p class="settings-field-hint">
            Where <code>export_project</code> copies finished artifacts
            (documents, scripts, project dirs) out of workspace sandboxes —
            always with an approval toast. Defaults to <code>~/Projects</code>.
          </p>
        </div>

        <div class="settings-field">
          <label for="alwaysAskPaths">Always-ask paths</label>
          <textarea id="alwaysAskPaths" name="alwaysAskPaths" rows="4" placeholder="One path prefix per line — e.g.&#10;~/Documents/Taxes&#10;~/.password-store">${
      esc(alwaysAskPaths)
    }</textarea>
          <p class="settings-field-hint">
            Paths listed here ALWAYS prompt before access, even in Feral mode or with partyhard on.
            One prefix per line. Different from Tier 5 (which is hardcoded daemon files). Use for
            tax documents, password vaults, work product — anything too sensitive to auto-allow.
          </p>
        </div>

        <div class="settings-field">
          <label for="houseRules">House rules</label>
          <textarea id="houseRules" name="houseRules" rows="4" placeholder="Free-form rules for the entity and workspace. e.g.&#10;Don't git push to main&#10;Don't open Slack and send messages&#10;Don't run commands longer than 30 seconds without asking">${
      esc(houseRules)
    }</textarea>
          <p class="settings-field-hint">
            Plain-language rules injected into both OpenCode's agent file AND the entity's
            workspace-context prompt. Catches behavioral constraints no classifier can derive.
            These are prose — cooperative LLMs follow them; structural enforcement still
            requires Tier 5 / OS sandbox / approval queue.
          </p>
        </div>

        <div class="settings-field">
          <label for="sandboxRetentionDays">Sandbox retention (days)</label>
          <input type="number" id="sandboxRetentionDays" name="sandboxRetentionDays" min="0" max="365" value="${sandboxRetentionDays}" />
          <p class="settings-field-hint">
            Sandbox dirs for finished sessions older than this are deleted
            nightly (~63MB each — OpenCode installs its dependencies per
            session). Briefings and summaries are kept; only resuming a
            cleaned session stops being possible. 0 disables cleanup. Pin a
            session (Sessions tab) to exempt it from cleanup.
          </p>
        </div>

        <button type="button" class="btn btn--primary" onclick="Psycheros.saveWorkspaceSettings(document.getElementById('workspace-settings-form'));">Save settings</button>
      </form>

      <div class="workspace-status-card">
        <h3>OpenCode install</h3>
        <p id="workspace-opencode-status">Checking...</p>
        <script>
          (function() {
            fetch('/api/workspace/status').then(r => r.json()).then(data => {
              const el = document.getElementById('workspace-opencode-status');
              if (!el) return;
              if (data.enabled) {
                el.textContent = '✓ OpenCode ' + (data.capabilities && data.capabilities.opencodeVersion || '') + ' detected.';
              } else {
                el.textContent = '✕ OpenCode not found on PATH. Install from opencode.ai.';
              }
            }).catch(e => {
              const el = document.getElementById('workspace-opencode-status');
              if (el) el.textContent = 'Status check failed: ' + e.message;
            });
          })();
        </script>
      </div>
      </div>

      <div id="workspace-tab-sessions" style="display:none">
        <p class="settings-field-hint">
          <strong>Finished sessions are auto-deleted after the retention
          window (General tab) unless pinned.</strong> Pin a session to keep
          its files resumable no matter how long it sits idle. The entity can
          pin a session itself; manage pins here. Transcripts are ephemeral —
          Open links show the briefing, turns, and summary.
        </p>
        <div class="workspace-pin-list">${this.renderPinnedProjectsList()}</div>
      </div>
      </div>
    </div>`;

    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  /**
   * Called when an async workspace completes. Broadcasts UI event + creates a
   * transient Pulse that triggers entity inference about the completed work.
   */
  private async handleWorkspaceAsyncComplete(
    sessionId: string,
    conversationId: string,
    run: OpenCodeRunResult | null,
  ): Promise<void> {
    const ok = run?.ok ?? false;
    const cancelled = run?.cancelled === true;

    // Broadcast UI event — workspace.js renders the summary block in the
    // terminal view. Carries OpenCode's own final message, untruncated.
    getBroadcaster().broadcastEvent(
      "workspace_async_complete",
      { sessionId, conversationId, ok, cancelled, summary: run?.finalText },
      null, // global — surfaces wherever the user is
    );

    if (!this.pulseEngine) {
      console.warn(
        `[workspace] async completion for ${sessionId} but PulseEngine not initialized — summary stored, no inference trigger`,
      );
      return;
    }

    // Create a transient Pulse that fires entity inference about the completed work.
    try {
      const session = this.db.getWorkspaceSession(sessionId);
      const goal = session?.briefing.goal ?? "(unknown goal)";
      // A cancelled session is reported as that — the entity stopped it, or
      // the user did — never as a failure it would be right to retry.
      const statusLine = cancelled
        ? "was cancelled before it finished"
        : ok
        ? "completed successfully"
        : "failed";
      // The key information, never the output whole — the entity's context is
      // for its conversation with its user, not for a workspace's technical
      // output. `resultForEntity` is the one definition of what a result says,
      // shared with the tool results; the full output is a page away.
      const worker = getWorkspaceSupervisor()?.worker() ?? null;
      const summaryText = cancelled
        ? (run?.finalText
          ? `It had produced ${run.finalText.length} characters before the cancel — ${
            storedOutputNote(sessionId)
          }`
          : "(no output before the cancel)")
        : run
        ? await resultForEntity(run, sessionId, worker)
        : "(no summary available)";
      // The goal as the entity wrote it can run to kilobytes; the Pulse
      // quotes its beginning.
      const promptText = `Workspace session for "${goal.slice(0, 200)}${
        goal.length > 200 ? "…" : ""
      }" ${statusLine}.\n\n${summaryText}`;

      const pulse = this.db.createPulse({
        name: `Workspace: ${goal.slice(0, 50)}`,
        description: `Transient Pulse for workspace session ${sessionId}`,
        promptText,
        chatMode: "visible",
        conversationId, // runs in the origin conversation context
        enabled: true,
        triggerType: "cron", // no cron_expression — only triggered manually
        source: "entity",
        autoDelete: true, // removes itself after running
      });

      this.pulseEngine.triggerPulse(pulse.id, "workspace_completion");
    } catch (err) {
      console.error(
        `[workspace] failed to trigger completion Pulse for ${sessionId}:`,
        err,
      );
    }
  }

  /**
   * Run an entity turn inside a workspace conversation. Used by engaged mode
   * (plan §8) — OpenCode emits a response, then this method runs the entity
   * with full context (identity, RAG, memories) so the entity can respond to
   * OpenCode as a user would. Returns the entity's response text.
   *
   * Mirrors the EntityTurn construction in handleChat (routes.ts:1444) but
   * for the workspace conversation context. Uses a systemPromptSuffix to
   * discourage recursive `workspace` tool calls — the entity is already in
   * a workspace, it shouldn't open another.
   */
  private async runWorkspaceEntityTurn(
    conversationId: string,
    userMessage: string,
    options?: {
      pendingQuestion?: string;
      sessionId?: string;
      iteration?: number;
      currentCap?: number;
    },
  ): Promise<string> {
    const activeProfile = this.getActiveLLMProfile();
    const { EntityTurn } = await import("../entity/loop.ts");

    const turn = new EntityTurn(
      this.llm,
      this.db,
      () => this.tools,
      {
        projectRoot: this.config.projectRoot,
        dataRoot: this.config.dataRoot,
        chatRAG: this.chatRAG ?? undefined,
        mcpClient: this.mcpClient ?? undefined,
        lorebookManager: this.lorebookManager,
        vaultManager: this.vaultManager,
        webSearchSettings: this.webSearchSettings,
        discordSettings: this.discordSettings,
        homeSettings: this.homeSettings,
        imageGenSettings: this.imageGenSettings,
        voiceSettings: this.voiceSettings,
        lovenseSettings: this.lovenseSettings,
        buttplugSettings: this.buttplugSettings,
        bleSettings: this.bleSettings,
        deviceStatusCache: this.deviceCache,
        buildAvatarStanza: (conversationId) =>
          buildAvatarStanza(conversationId),
        buildSceneStanza: (conversationId) => buildSceneStanza(conversationId),
        // Classic chat carries the Flux block too: live getter, asked
        // for this turn's conversation — the same one the Pulse engine reads.
        fluxModeNote: () => this.fluxModeNote(conversationId),
        contextLength: activeProfile?.contextLength,
        contextStyle: activeProfile?.contextStyle,
        maxTokens: activeProfile?.maxTokens,
        persistentReasoningIntraTurn: this.llm.persistentReasoningIntraTurn,
        persistentReasoningInterTurns: activeProfile
          ?.persistentReasoningInterTurns,
        pluginManager: this.pluginManager,
      },
    );

    // Note: EntityTurn.process persists userMessage as a "user" role row
    // before generating the entity's "assistant" response. In the workspace
    // conversation that means OpenCode's response gets labeled as "user"
    // (functionally correct — entity IS the user of OpenCode, and the entity
    // is responding TO that message). Resist the temptation to also persist
    // it as "assistant" — that creates a duplicate row that confuses the LLM
    // in subsequent iterations.

    // Capture content chunks into a string for return. EntityTurn.process()
    // is a generator that yields chunks; we accumulate content-type chunks.
    let responseText = "";
    // House rules (plan §13c) read once per entity turn — appended to the
    // systemPromptSuffix below so the workspace-context entity sees the same
    // constraints the opencode agent file already carries.
    const houseRulesForTurn = await readHouseRulesForEntityTurn(
      this.config.dataRoot,
    );
    // Read the user's display name for the workspace context block.
    let userName = "the user";
    try {
      const gsText = await Deno.readTextFile(
        `${this.config.dataRoot}/.psycheros/general-settings.json`,
      );
      const gs = JSON.parse(gsText) as { userName?: string };
      if (gs.userName?.trim()) userName = gs.userName.trim();
    } catch {
      // fall back to generic
    }
    // Look up the session to get the original goal + context. These get
    // injected into the systemPromptSuffix so they survive token-budget
    // truncation — in long engaged sessions, the first message (the
    // briefing) can get trimmed out of the conversation history, and the
    // entity loses sight of the overall task.
    const wsSession = this.db.getWorkspaceSessionByConversation(conversationId);
    const sessionGoal = wsSession?.briefing?.goal;
    const sessionContext = wsSession?.briefing?.context;
    try {
      for await (
        const chunk of turn.process(
          conversationId,
          userMessage,
          {
            // Tell the entity it's in workspace context — don't call workspace
            // recursively. The `workspace` tool itself stays visible (entity
            // needs end_session / extend_iterations / ask_origin_conversation);
            // other workspace-only tools are gated by their `visibleIn`
            // predicates. House rules (plan §13c) appended so the
            // workspace-context entity sees the same user-defined constraints
            // opencode does.
            systemPromptSuffix: "\n\n=== ENGAGED WORKSPACE ===\n" +
              (sessionGoal ? `Session goal: ${sessionGoal}\n` : "") +
              (sessionContext ? `Context: ${sessionContext}\n` : "") +
              (options?.sessionId ? `Session ID: ${options.sessionId}\n` : "") +
              (options?.iteration && options?.currentCap
                ? (() => {
                  const remaining = options.currentCap! - options.iteration!;
                  const line =
                    `Iteration budget: ${options.iteration}/${options.currentCap} (${remaining} remaining).\n`;
                  // Warn when within 2 of the cap. The entity CAN extend on
                  // its current turn (the loop check happens after the entity
                  // turn), so this is the moment to call extend_iterations
                  // before the work gets cut off.
                  if (remaining <= 2) {
                    return line +
                      `⚠️ Approaching the iteration cap. If the work isn't ` +
                      "done, I call `extend_iterations` *now* — on the next " +
                      "turn the loop will have exited.\n";
                  }
                  return line;
                })()
                : "") +
              "This is an engaged workspace session. The conversation is direct: " +
              'the "user" messages are OpenCode\'s responses, and my text reply ' +
              "is automatically piped back to OpenCode as its next instruction. " +
              "I do NOT need to call any tool to communicate with OpenCode — my " +
              "text response IS the message. Calling `workspace` here is always " +
              "wrong (I'm already inside it; nesting just wastes tokens).\n\n" +
              "My tool calls during this turn (memory, identity, etc.) are NOT " +
              "visible to OpenCode — only my text reaches it. So if I want " +
              "OpenCode to know something, I say it in my reply.\n\n" +
              "When I see a question in OpenCode's response that only " +
              userName +
              " can answer (real-time state, preferences, decisions), I call " +
              "`ask_user` with the question. The answer comes back immediately. " +
              "Don't use `ask_user` for things I can answer from my own knowledge.\n\n" +
              (options?.pendingQuestion
                ? `OpenCode asked a question this turn: "${
                  options.pendingQuestion.slice(0, 400)
                }". ` +
                  "If I know the answer, I say it in my response. If I don't, I call ask_user.\n\n"
                : "") +
              "When the goal is met, I call `end_session` to end the loop. " +
              (options?.sessionId
                ? "My session_id for `end_session` is `" + options.sessionId +
                  "` (the 8-char prefix works too). "
                : "") +
              "If I don't end the session, the loop continues up to a max " +
              "iteration cap (currently 10). If I need more turns than the cap " +
              "allows — the work is genuinely unfinished, not just stalling — " +
              "I call `extend_iterations` with `session_id` and `additional` " +
              "(e.g. +5) to raise the cap. Hard ceiling at 50 total." +
              (houseRulesForTurn
                ? `\n\nHOUSE RULES (set by ${userName} — apply in letter and spirit):\n${houseRulesForTurn}`
                : ""),
            // Voice attribution isn't relevant here — this is workspace, not voice.
            voiceMode: false,
            // OpenCode's response is the entity's own faculty talking, not
            // the user — lorebook triggers must not fire on it.
            skipTriggerScan: true,
          },
        )
      ) {
        if (chunk.type === "content" && typeof chunk.content === "string") {
          responseText += chunk.content;
        }
      }
    } catch (err) {
      console.error(
        `[workspace.engaged] entity turn failed in ${conversationId}:`,
        err,
      );
      throw err;
    }

    return responseText.trim();
  }

  private async handleWorkspaceMcp(
    conversationId: string,
    request: Request,
  ): Promise<Response> {
    const supervisor = getWorkspaceSupervisor();
    if (!supervisor) {
      return workspaceJsonResponse(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "supervisor_not_initialized" },
        },
        503,
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return workspaceJsonResponse(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        },
        400,
      );
    }

    // Single request — batch not supported in Phase 1.
    const req = body as {
      jsonrpc?: string;
      id?: string | number | null;
      method: string;
      params?: Record<string, unknown> | unknown[];
    };
    const response = await handleWorkspaceMcpRequest(
      {
        db: supervisor.config_.db,
        projectRoot: supervisor.config_.projectRoot,
        dataRoot: supervisor.config_.dataRoot,
        // Memories are read-only in the workspace, through entity-core.
        memory: this.mcpClient
          ? memoryReaderFromMcp(this.mcpClient)
          : undefined,
        createWorker: () => supervisor.worker(),
      },
      conversationId,
      req,
    );
    return workspaceJsonResponse(response);
  }

  /**
   * Get the current LLM settings (derived from active profile).
   * @deprecated Use getLLMProfileSettings() or getActiveLLMProfile() instead.
   */
  getLLMSettings(): LLMSettings {
    const active = getActiveProfile(this.llmProfileSettings);
    return active
      ? profileToLLMSettings(active)
      : this.llmProfileSettings.profiles.length > 0
      ? profileToLLMSettings(this.llmProfileSettings.profiles[0])
      : {
        baseUrl: "",
        apiKey: "",
        model: "",
        workerModel: "",
        temperature: 0.7,
        topP: 1,
        topK: 0,
        frequencyPenalty: 0,
        presencePenalty: 0,
        maxTokens: 4096,
        contextLength: 128000,
        thinkingEnabled: false,
      };
  }

  /**
   * Update LLM settings, persist to disk, and hot-reload the client.
   * @deprecated Use updateLLMProfileSettings() instead.
   */
  async updateLLMSettings(settings: LLMSettings): Promise<void> {
    const active = getActiveProfile(this.llmProfileSettings);
    if (active) {
      // Merge flat settings into the active profile
      Object.assign(active, settings);
      await this.updateLLMProfileSettings(this.llmProfileSettings);
    }
  }

  /**
   * Get the current LLM profile settings (all profiles + active ID).
   */
  getLLMProfileSettings(): LLMProfileSettings {
    return this.llmProfileSettings;
  }

  /**
   * Update LLM profile settings, persist to disk, and hot-reload the client.
   */
  async updateLLMProfileSettings(settings: LLMProfileSettings): Promise<void> {
    this.llmProfileSettings = settings;
    await saveProfileSettings(this.config.dataRoot, settings);
    this.reloadLLMClient();
  }

  /**
   * Get the currently active LLM connection profile.
   */
  getActiveLLMProfile(): LLMConnectionProfile | null {
    return getActiveProfile(this.llmProfileSettings);
  }

  /**
   * The display timezone changed (Main Settings save): timezone-aware
   * pulse crons follow the new zone, and their schedules recompute
   * next_fire_at there. Legacy UTC-cron pulses keep firing as before.
   */
  handleDisplayTimezoneChanged(timezone: string | null): void {
    try {
      const scheduler = this.scheduler;
      if (!scheduler) return;
      if (timezone) {
        this.db.updatePulseScheduleTimezones(timezone);
      }
      this.pulseEngine?.resyncSchedules();

      // memory-daily follows the zone when the schedule exists (memory
      // must be enabled); re-defining with a changed timezone recomputes.
      if (scheduler.getSchedule("memory-daily")) {
        const hour = timezone
          ? DEFAULT_CUTOFF_HOUR
          : parseInt(Deno.env.get("PSYCHEROS_MEMORY_HOUR") || "4");
        scheduler.defineSchedule({
          id: "memory-daily",
          kind: "recurring",
          handler: "memory.summarize-daily",
          cronExpr: `0 ${hour} * * *`,
          timezone: timezone ?? null,
          catchupPolicy: "fire_once_then_align",
          maxAttempts: 1,
        });
      }
      console.log(
        `[Server] Display timezone changed to ${
          timezone ?? "system default"
        } — schedules resynced`,
      );
    } catch (error) {
      console.error(
        "[Server] Failed to resync schedules after timezone change:",
        error,
      );
    }
  }

  /**
   * Set the active LLM profile by ID, persist, and hot-reload the client.
   * Optionally restarts entity-core to pick up new credentials.
   */
  async setActiveProfile(profileId: string): Promise<void> {
    this.llmProfileSettings.activeProfileId = profileId;
    await saveProfileSettings(this.config.dataRoot, this.llmProfileSettings);
    this.reloadLLMClient();

    // Restart entity-core to pick up new LLM credentials
    if (this.mcpClient) {
      const active = getActiveProfile(this.llmProfileSettings);
      if (active) {
        // Apply entity-core LLM overrides on top of the active profile
        const ecSettings = await loadEntityCoreLLMSettings(
          this.config.dataRoot,
        );
        const ecTemperature = ecSettings.temperature ?? 0.3;
        const ecMaxTokens = ecSettings.maxTokens ?? 8000;

        console.log(
          "[Server] Restarting entity-core with updated LLM credentials...",
        );
        try {
          await this.mcpClient.restart({
            ENTITY_CORE_LLM_API_KEY: active.apiKey,
            ENTITY_CORE_LLM_BASE_URL: active.baseUrl,
            ENTITY_CORE_LLM_MODEL: ecSettings.model || active.model,
            ENTITY_CORE_LLM_TEMPERATURE: String(ecTemperature),
            ENTITY_CORE_LLM_MAX_TOKENS: String(ecMaxTokens),
          });
          console.log("[Server] entity-core restarted successfully");
        } catch (error) {
          console.error(
            "[Server] Failed to restart entity-core:",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }
  }

  /**
   * Get the current web search settings.
   */
  getWebSearchSettings(): WebSearchSettings {
    return this.webSearchSettings;
  }

  /**
   * Update web search settings, persist to disk, and reload tool registry.
   */
  async updateWebSearchSettings(settings: WebSearchSettings): Promise<void> {
    this.webSearchSettings = settings;
    await saveWebSearchSettings(this.config.dataRoot, settings);
    this.reloadToolRegistry();
  }

  /**
   * Get the current Discord settings.
   */
  getDiscordSettings(): DiscordSettings {
    return this.discordSettings;
  }

  /**
   * Update Discord settings, persist to disk, and reload tool registry.
   */
  async updateDiscordSettings(settings: DiscordSettings): Promise<void> {
    const prevGatewayEnabled = this.discordSettings.gatewayEnabled;
    this.discordSettings = settings;
    await saveDiscordSettings(this.config.dataRoot, settings);
    this.reloadToolRegistry();

    // Handle gateway enable/disable toggle
    if (settings.gatewayEnabled && !prevGatewayEnabled) {
      await this.startDiscordGateway();
    } else if (!settings.gatewayEnabled && prevGatewayEnabled) {
      this.stopDiscordGateway();
    }
  }

  /**
   * Get the current Discord gateway configuration.
   */
  getDiscordGatewayConfig(): DiscordGatewayConfig {
    return this.discordGatewayConfig;
  }

  /**
   * Update Discord gateway configuration and reconnect if needed.
   */
  async updateDiscordGatewayConfig(
    config: DiscordGatewayConfig,
  ): Promise<void> {
    const merged = { ...getDefaultDiscordGatewayConfig(), ...config };
    this.discordGatewayConfig = merged;
    await saveDiscordGatewayConfig(this.config.dataRoot, merged);

    // Hot-reload the router config if gateway is running
    if (this.discordRouter) {
      this.discordRouter.updateConfig(config);
    }
    if (this.discordGatewayClient) {
      this.discordGatewayClient.updateConfig(config);
    }
  }

  /**
   * Start the Discord Gateway client.
   */
  private async startDiscordGateway(): Promise<void> {
    if (
      !this.discordSettings.gatewayEnabled || !this.discordSettings.botToken
    ) return;

    try {
      this.discordConversationMapper = new ConversationMapper(this.db);
      this.discordGatewayClient = new DiscordGatewayClient(
        this.discordSettings.botToken,
        this.discordGatewayConfig,
      );
      this.discordResponseHandler = new ResponseHandler(
        this.discordSettings.botToken,
        null, // Will be updated once ready
      );

      this.discordRouter = new MessageRouter({
        gateway: this.discordGatewayClient,
        config: this.discordGatewayConfig,
        conversationMapper: this.discordConversationMapper,
        onTurn: (conversationId, userMessage, context) =>
          this.handleDiscordTurn(conversationId, userMessage, context),
        onMessage: (channelId, message) =>
          this.handleDiscordMessage(channelId, message),
        enrichAttachmentMarkers: (plan, channel) =>
          this.pluginManager.enrichAttachmentMarkers(plan, channel),
      });

      this.discordRouter.start();
      await this.discordGatewayClient.connect();

      // Update response handler with bot user ID once ready
      this.discordResponseHandler.updateBotUserId(
        this.discordGatewayClient.getBotUserId(),
      );

      console.log("[Discord] Gateway started successfully");
    } catch (error) {
      console.error(
        "[Discord] Failed to start gateway:",
        error instanceof Error ? error.message : String(error),
      );
      this.discordGatewayClient = null;
      this.discordRouter = null;
      this.discordResponseHandler = null;
    }
  }

  /**
   * Stop the Discord Gateway client.
   */
  private stopDiscordGateway(): void {
    if (this.discordRouter) {
      this.discordRouter.stop();
      this.discordRouter = null;
    }
    if (this.discordGatewayClient) {
      this.discordGatewayClient.disconnect();
      this.discordGatewayClient = null;
    }
    this.discordResponseHandler = null;
    this.discordConversationMapper = null;
  }

  /**
   * Restart the Discord Gateway.
   */
  async restartDiscordGateway(): Promise<void> {
    this.stopDiscordGateway();
    await this.startDiscordGateway();
  }

  /**
   * Persist an individual Discord message to the DB (for lurk mode display).
   * These messages appear in the channel view even when the entity doesn't respond.
   */
  private async handleDiscordMessage(
    channelId: string,
    message: import("../discord/router.ts").AccumulatedMessage,
  ): Promise<void> {
    const mapper = this.getDiscordConversationMapper();
    if (!mapper) return;

    const serverId = this.getServerIdForChannel(channelId);
    const serverName = this.getServerNameForChannel(channelId);

    const conversationId = await mapper.getOrCreateConversation(
      channelId,
      serverId,
      serverName,
      channelId,
      channelId,
      false,
      message.authorUsername,
    );

    const botTag = message.authorBot ? " [BOT]" : "";
    const replyTag = message.referenceMessageId
      ? ` (replying to ${message.referenceMessageId})`
      : "";
    const content =
      `**${message.authorUsername}** (<@${message.authorId}>)${botTag} (${
        new Date(message.timestamp).toLocaleTimeString([], {
          timeZone: getDisplayTimezone(),
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
      }) [msg:${message.messageId}]${replyTag}:\n${message.content}`;

    this.db.addMessage(conversationId, {
      role: "user",
      content,
    });
  }

  private getServerIdForChannel(channelId: string): string | null {
    for (const server of this.discordGatewayConfig.servers) {
      if (server.channels.some((c) => c.channelId === channelId)) {
        return server.serverId;
      }
    }
    return null;
  }

  private getServerNameForChannel(channelId: string): string | null {
    for (const server of this.discordGatewayConfig.servers) {
      if (server.channels.some((c) => c.channelId === channelId)) {
        return server.serverName;
      }
    }
    return null;
  }

  /**
   * Handle a Discord turn — process accumulated messages through the entity loop.
   */
  private async handleDiscordTurn(
    conversationId: string,
    userMessage: string,
    context: import("../discord/router.ts").DiscordTurnContext,
  ): Promise<void> {
    if (!this.discordResponseHandler) return;

    // Show typing indicator
    await this.discordResponseHandler.triggerTyping(context.channelId);

    // Build a scoped tool registry with Discord-allowed tools.
    // Always include act_in_discord even if the user's saved config omits it
    // (backwards compat for existing gateway configs).
    const { createDefaultRegistry } = await import("../tools/registry.ts");
    const allowedTools = [...this.discordGatewayConfig.allowedTools];
    if (!allowedTools.includes("act_in_discord")) {
      allowedTools.push("act_in_discord");
    }
    const discordTools = createDefaultRegistry(allowedTools);

    // Resolve the LLM profile for this turn. Server-channel turns use the
    // Discord-selected profile (e.g. a cheaper model for chatter); DMs and
    // anything unset fall back to the globally active profile. Resolved
    // per-turn so profile edits/deletions apply without a restart.
    const discordProfileId = this.discordGatewayConfig.llmProfileId;
    const discordProfile = discordProfileId && !context.isDM
      ? this.llmProfileSettings?.profiles.find((p) => p.id === discordProfileId)
      : undefined;
    const activeProfile = discordProfile ?? this.getActiveLLMProfile();

    let llm = this.llm;
    if (discordProfile) {
      try {
        llm = createClientFromProfile(discordProfile);
      } catch (error) {
        console.warn(
          "[Discord] Discord LLM profile unusable, falling back to active profile:",
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    // Build the entity config for this turn
    const { EntityTurn } = await import("../entity/loop.ts");

    const turn = new EntityTurn(
      llm,
      this.db,
      () => discordTools,
      {
        projectRoot: this.config.projectRoot,
        dataRoot: this.config.dataRoot,
        chatRAG: this.chatRAG ?? undefined,
        mcpClient: this.mcpClient ?? undefined,
        lorebookManager: this.lorebookManager,
        vaultManager: this.vaultManager,
        webSearchSettings: this.webSearchSettings,
        discordSettings: this.discordSettings,
        discordGatewayConfig: this.discordGatewayConfig,
        discordContext: context,
        fluxModeNote: this.fluxModeNote(conversationId),
        homeSettings: this.homeSettings,
        imageGenSettings: this.imageGenSettings,
        voiceSettings: this.voiceSettings,
        lovenseSettings: this.lovenseSettings,
        buttplugSettings: this.buttplugSettings,
        bleSettings: this.bleSettings,
        deviceStatusCache: this.deviceCache,
        buildAvatarStanza: (conversationId) =>
          buildAvatarStanza(conversationId),
        buildSceneStanza: (conversationId) => buildSceneStanza(conversationId),
        contextLength: activeProfile?.contextLength,
        contextStyle: activeProfile?.contextStyle,
        maxTokens: activeProfile?.maxTokens,
        pluginManager: this.pluginManager,
      },
    );

    // Run the entity turn — act_in_discord tool calls handle sending
    // messages directly. Accumulated text content is NOT sent to Discord;
    // it's persisted in the DB for conversation continuity but only tool
    // calls produce visible Discord output.
    try {
      // Prepend context header so the entity understands what the user message is
      const location = context.isDM
        ? `DM with ${context.senderUsername}`
        : `#${context.channelName}` +
          (context.serverName ? ` in the ${context.serverName} server` : "");
      const botId = this.discordGatewayClient?.getBotUserId();
      const botName = this.discordGatewayClient?.getBotUsername();
      const identity = botId
        ? ` My Discord identity is <@${botId}> (${botName ?? "unknown"}).`
        : "";
      const header =
        `[System Message: The following messages are piped in from a connected Discord channel (${location}). Each message shows the author, mention ID, timestamp, and message ID.${identity}]\n\n`;
      const contextualizedMessage = header + userMessage;

      // Resolve image attachments. Vision-capable models get live pixels as
      // transient vision parts; text-only models get captions via the
      // Settings > Vision captioning hookup when enabled. Either way the
      // persisted transcript keeps the [image N attached: ...] markers —
      // captions persist with the message, pixels never do.
      let visionImages: ChatImageUrlPart[] | undefined;
      let captionBlock = "";
      if (context.images?.length) {
        const model = activeProfile?.model;
        const activeCaptioning = getActiveCaptioning(this.imageGenSettings);
        const captioning = activeCaptioning?.enabled
          ? activeCaptioning
          : undefined;
        // The profile's multimodal toggle is AUTHORITATIVE
        // (declared, never assumed — guessing sends pixels to
        // unrecognized model strings). supportsVision demotes to an
        // advisory hint.
        if (activeProfile?.multimodal) {
          if (model && !supportsVision(model)) {
            console.log(
              `[Discord] Profile declares multimodal; model string "${model}" isn't in the known vision list — trusting the declaration`,
            );
          }
          const downloaded = await downloadTurnImages(context.images);
          if (downloaded.length > 0) {
            visionImages = downloaded;
          } else if (captioning) {
            captionBlock = await captionTurnImages(context.images, captioning);
          }
        } else if (captioning) {
          captionBlock = await captionTurnImages(context.images, captioning);
        } else {
          console.log(
            `[Discord] Model ${model} has no vision and captioning is off — image markers only`,
          );
        }
      }
      const turnMessage = captionBlock
        ? contextualizedMessage + captionBlock
        : contextualizedMessage;

      for await (
        const _ of turn.process(conversationId, turnMessage, {
          sourceType: "discord",
          discordContext: context,
          visionImages,
          skipStickyDecrement: true,
          skipUserPersist: context.skipUserMessagePersist,
        })
      ) {
        // Consume the generator — tool calls within the loop handle Discord output
      }
    } catch (error) {
      console.error(
        "[Discord] Entity turn error:",
        error instanceof Error ? error.message : String(error),
      );
    }

    if (context.activeTier) {
      console.log(
        `[Discord] Channel ${context.channelId}: entity turn completed (tier: ${context.activeTier})`,
      );
    }
  }

  /**
   * Get the Discord Gateway client (for status checks).
   */
  getDiscordGateway(): DiscordGatewayClient | null {
    return this.discordGatewayClient;
  }

  /**
   * Get the Discord conversation mapper (for DM queue management).
   */
  getDiscordConversationMapper(): ConversationMapper | null {
    return this.discordConversationMapper;
  }

  /**
   * Get the current Home settings.
   */
  getHomeSettings(): HomeSettings {
    return this.homeSettings;
  }

  /**
   * Update Home settings, persist to disk, and reload tool registry.
   */
  async updateHomeSettings(settings: HomeSettings): Promise<void> {
    this.homeSettings = settings;
    await saveHomeSettings(this.config.dataRoot, settings);
    this.reloadToolRegistry();
  }

  /**
   * Get the current Lovense settings.
   */
  getLovenseSettings(): LovenseSettings {
    return this.lovenseSettings;
  }

  /**
   * Update Lovense settings, persist to disk, and reload tool registry.
   */
  async updateLovenseSettings(settings: LovenseSettings): Promise<void> {
    this.lovenseSettings = settings;
    await saveLovenseSettings(this.config.dataRoot, settings);
    this.reloadToolRegistry();
  }

  /**
   * Get the current Buttplug settings.
   */
  getButtplugSettings(): ButtplugSettings {
    return this.buttplugSettings;
  }

  /**
   * Update Buttplug settings, persist to disk, and reload tool registry.
   */
  async updateButtplugSettings(settings: ButtplugSettings): Promise<void> {
    this.buttplugSettings = settings;
    await saveButtplugSettings(this.config.dataRoot, settings);
    this.reloadToolRegistry();
  }

  /**
   * Get the current BLE device bridge settings.
   */
  getBLESettings(): BLESettings {
    return this.bleSettings;
  }

  /**
   * Update BLE device bridge settings, persist to disk, and reload tool registry.
   */
  async updateBLESettings(settings: BLESettings): Promise<void> {
    this.bleSettings = settings;
    await saveBLESettings(this.config.dataRoot, settings);
    this.reloadToolRegistry();
  }

  /**
   * Get the device status cache for the SA system.
   */
  getDeviceStatusCache(): DeviceStatusCache {
    return this.deviceCache;
  }

  /**
   * Get the current image gen settings.
   */
  getImageGenSettings(): ImageGenSettings {
    return this.imageGenSettings;
  }

  /**
   * Update image gen settings, persist to disk, and reload tool registry.
   */
  async updateImageGenSettings(settings: ImageGenSettings): Promise<void> {
    this.imageGenSettings = settings;
    await saveImageGenSettings(this.config.dataRoot, settings);
    this.reloadToolRegistry();
  }

  /**
   * Update voice chat settings. The Deno-native walkie-talkie pipeline has
   * no subprocess lifecycle to manage — settings take effect on the next
   * session start.
   */
  async updateVoiceSettings(settings: VoiceSettings): Promise<void> {
    setTtsDebugEnabled(settings.voiceChatDebug === true);
    const wasEnabled = this.voiceSettings.enabled;
    // saveVoiceSettings returns the corrected settings (with masked API
    // keys replaced by the real ones from disk). Use that for the in-memory
    // state so the next voice session sees the real keys, not the masked
    // display values that came back from the UI.
    const corrected = await saveVoiceSettings(this.config.dataRoot, settings);
    this.voiceSettings = corrected;

    // If voice was just disabled, close any in-flight voice sessions.
    if (!corrected.enabled && wasEnabled) {
      VoiceSessionManager.getInstance().closeAll();
    }
  }

  /**
   * Get the current entity-core LLM settings.
   */
  getEntityCoreLLMSettings(): EntityCoreLLMSettings {
    return this.entityCoreLLMSettings;
  }

  /**
   * Get the active embedding settings (model + chunk params).
   */
  getEmbeddingSettings(): EmbeddingSettings {
    return this.embeddingSettings;
  }

  /**
   * Get the entity-core embedding overrides.
   */
  getEntityCoreEmbeddingSettings(): EntityCoreEmbeddingSettings {
    return this.entityCoreEmbeddingSettings;
  }

  /**
   * Persist new embedding settings without running the re-embed orchestrator.
   * Use when the caller has already verified that no migration is required
   * (e.g. loading defaults on first run) or has run the orchestrator
   * out-of-band.
   */
  async setEmbeddingSettings(settings: EmbeddingSettings): Promise<void> {
    this.embeddingSettings = settings;
    await saveEmbeddingSettings(this.config.dataRoot, settings);
  }

  /**
   * Persist new entity-core embedding overrides and restart MCP so the new
   * env vars take effect. Refuses with 400-equivalent (throws) if the
   * resolved dimension would diverge from Psycheros — graph search across
   * packages breaks otherwise.
   */
  async updateEntityCoreEmbeddingSettings(
    settings: EntityCoreEmbeddingSettings,
  ): Promise<void> {
    const resolvedRepo = settings.modelRepoId ??
      this.embeddingSettings.modelRepoId;
    const ecDim = resolveDimension({
      ...this.embeddingSettings,
      modelRepoId: resolvedRepo,
    });
    const psycherosDim = resolveDimension(this.embeddingSettings);
    if (ecDim !== psycherosDim) {
      throw new Error(
        `Dimension mismatch: entity-core override would use ${ecDim}-dim model ` +
          `but Psycheros is on ${psycherosDim}-dim. Cross-package graph search requires matching dimensions.`,
      );
    }

    this.entityCoreEmbeddingSettings = settings;
    await saveEntityCoreEmbeddingSettings(this.config.dataRoot, settings);

    if (this.mcpClient) {
      const env = computeEntityCoreEmbeddingEnv(
        this.embeddingSettings,
        settings,
      );
      console.log(
        "[Server] Restarting entity-core with updated embedding settings...",
      );
      try {
        await this.mcpClient.restart(env);
        console.log("[Server] entity-core restarted successfully");
      } catch (error) {
        console.error(
          "[Server] Failed to restart entity-core:",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  /**
   * Update embedding settings. If the new settings change the model,
   * dimension, or chunk params, the caller is expected to drive the
   * re-embed orchestrator separately — this method just persists and
   * reconfigures the singleton. Returns whether a re-embed is required.
   */
  async updateEmbeddingSettings(
    settings: EmbeddingSettings,
  ): Promise<boolean> {
    const oldDim = resolveDimension(this.embeddingSettings);
    const newDim = resolveDimension(settings);
    const modelChanged =
      this.embeddingSettings.modelRepoId !== settings.modelRepoId;
    const dimChanged = oldDim !== newDim;
    const chunkChanged = !chunkParamsEqual(
      this.embeddingSettings.chunkParams,
      settings.chunkParams,
    );

    this.embeddingSettings = settings;
    await saveEmbeddingSettings(this.config.dataRoot, settings);
    return modelChanged || dimChanged || chunkChanged;
  }

  /**
   * Kick off the re-embed orchestrator with the supplied next-settings.
   * Returns a reembedId (timestamp-based). Resolves once the run is started;
   * the actual re-embed runs asynchronously and progress is reported via
   * `subscribeReembed`.
   *
   * Throws if a run is already in progress.
   */
  async startReembed(next: EmbeddingSettings): Promise<string> {
    if (!this.reEmbedOrchestrator) {
      throw new Error("Re-embed orchestrator not initialized");
    }
    if (this.reEmbedOrchestrator.isRunning()) {
      throw new Error("Re-embed already in progress");
    }
    const reembedId = `reembed-${Date.now()}`;

    // Attach a fresh entity-core trigger that captures the current MCP
    // client. Each run gets its own closure so a mid-run MCP restart
    // doesn't change which client this run talks to.
    const mcpClient = this.mcpClient;
    if (mcpClient) {
      this.reEmbedOrchestrator.triggerEntityCoreRebuild = async () => {
        // Pause health pings for the duration — psycheros is CPU-bound
        // loading the new model and the ping watchdog would falsely
        // trip a reconnect storm that races with our explicit restart.
        mcpClient.pausePings();
        try {
          // 1. Restart entity-core with new env vars so it picks up the
          // new model.
          const env = computeEntityCoreEmbeddingEnv(
            next,
            this.entityCoreEmbeddingSettings,
          );
          await mcpClient.restart(env);
          // 2. Wait for entity-core to actually be ready. The restart()
          // call returns once the MCP handshake completes, but entity-core
          // is still running boot tasks (auto-rebuild, consolidation) and
          // may close+reopen the transport. Poll isAlive() until stable.
          const stable = await waitForEntityCoreStable(mcpClient);
          if (!stable) {
            throw new Error(
              "Entity-core did not stabilize after restart — try the re-embed again",
            );
          }
          // 3. Call rebuild_all on the now-stable subprocess.
          await mcpClient.callEmbeddingRebuildAll();
        } finally {
          mcpClient.resumePings();
        }
      };
    }

    // Run asynchronously — caller awaits only the kick-off.
    this.reEmbedOrchestrator.run(next).catch((error) => {
      console.error("[Server] Re-embed orchestrator failed:", error);
    });
    return reembedId;
  }

  /**
   * Subscribe to re-embed snapshot updates. Returns unsubscribe.
   */
  subscribeReembed(
    listener: (snapshot: ReEmbedSnapshot) => void,
  ): () => void {
    this.reEmbedListeners.add(listener);
    return () => this.reEmbedListeners.delete(listener);
  }

  /**
   * Update entity-core LLM settings, persist to disk, and restart MCP client.
   */
  async updateEntityCoreLLMSettings(
    settings: EntityCoreLLMSettings,
  ): Promise<void> {
    this.entityCoreLLMSettings = settings;
    await saveEntityCoreLLMSettings(this.config.dataRoot, settings);

    // Restart entity-core with updated LLM settings
    if (this.mcpClient) {
      const active = getActiveProfile(this.llmProfileSettings);
      if (active) {
        const ecTemperature = settings.temperature ?? 0.3;
        const ecMaxTokens = settings.maxTokens ?? 8000;

        console.log(
          "[Server] Restarting entity-core with updated LLM settings...",
        );
        try {
          await this.mcpClient.restart({
            ENTITY_CORE_LLM_MODEL: settings.model || active.model,
            ENTITY_CORE_LLM_TEMPERATURE: String(ecTemperature),
            ENTITY_CORE_LLM_MAX_TOKENS: String(ecMaxTokens),
          });
          console.log("[Server] entity-core restarted successfully");
        } catch (error) {
          console.error(
            "[Server] Failed to restart entity-core:",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }
  }

  /**
   * Get the current tools settings.
   */
  getToolSettings(): ToolsSettings {
    return this.toolSettings;
  }

  /**
   * Update tools settings, persist to disk, and reload tool registry.
   */
  async updateToolSettings(settings: ToolsSettings): Promise<void> {
    this.toolSettings = settings;
    await saveToolsSettings(this.config.dataRoot, settings);
    this.reloadToolRegistry();
  }

  /**
   * Re-create the LLM client from the active profile.
   */
  private reloadLLMClient(): void {
    const active = getActiveProfile(this.llmProfileSettings);
    if (active && active.apiKey) {
      this.llm = createClientFromProfile(active);
    }
    // If no active profile or no API key, keep the existing client (from env vars)
  }

  /**
   * Re-create the tool registry from current allowed tools.
   * Merges built-in tools with custom tools and resolves enabled list
   * from env var, user overrides, and auto-enabled tools.
   */
  private reloadToolRegistry(): void {
    // Build merged catalog: built-in + custom
    const allTools: Record<string, import("../tools/types.ts").Tool> = {
      ...AVAILABLE_TOOLS,
      ...this.customTools,
      ...this.pluginManager.getTools(),
    };
    const allNames = Object.keys(allTools);

    // Prune override keys for tools that no longer exist (removed built-ins,
    // deleted custom tools, uninstalled plugins). Kept: mcp_-prefixed names —
    // external-server tools register live and may not be up yet. Runs after
    // the rebuild so both boot and every settings save stay clean; the
    // PSYCHEROS_TOOLS warning at boot feeds from this file.
    loadToolsSettings(this.config.dataRoot).then((settings) => {
      const overrides = settings.toolOverrides ?? {};
      const stale = Object.keys(overrides).filter(
        (name) => !allNames.includes(name) && !name.startsWith("mcp_"),
      );
      if (stale.length === 0) return;
      for (const name of stale) delete overrides[name];
      return saveToolsSettings(this.config.dataRoot, {
        toolOverrides: overrides,
      })
        .then(() => {
          console.log(
            `[Tools] Pruned ${stale.length} stale override key(s): ${
              stale.join(", ")
            }`,
          );
        });
    }).catch(() => {});

    // Determine auto-enabled tools (e.g. web_search when provider is configured)
    const autoEnabled: string[] = [];
    if (
      this.webSearchSettings.provider === "tavily" ||
      this.webSearchSettings.provider === "brave"
    ) {
      autoEnabled.push("web_search");
    }
    if (this.discordSettings.enabled && this.discordSettings.botToken) {
      autoEnabled.push("send_discord_dm");
    }
    if (this.discordSettings.gatewayEnabled && this.discordSettings.botToken) {
      autoEnabled.push("act_in_discord");
    }
    if (this.homeSettings.devices.some((d) => d.enabled)) {
      autoEnabled.push("control_device");
    }
    if (
      this.lovenseSettings.enabled && this.lovenseSettings.connection.domain
    ) {
      autoEnabled.push("control_lovense");
    }
    if (this.buttplugSettings.enabled) {
      autoEnabled.push("control_toy");
    }
    if (this.imageGenSettings.generators.some((g) => g.enabled)) {
      autoEnabled.push("generate_image");
    }
    if (this.imageGenSettings.captioners.length > 0) {
      autoEnabled.push("describe_image");
    }
    // look_closer disabled — kept for repurposing (see registry.ts)

    // Resolve the final enabled list
    const enabledNames = getEnabledToolNames(
      this.toolSettings,
      allNames,
      this.config.allowedTools ?? [],
      autoEnabled,
    );

    // Build registry from resolved list
    const enabledSet = new Set(enabledNames.map((n) => n.toLowerCase()));
    const registry = new ToolRegistry();
    for (const [name, tool] of Object.entries(allTools)) {
      if (enabledSet.has(name.toLowerCase())) {
        registry.register(tool);
      }
    }
    this.tools = registry;
  }

  /**
   * Start the server.
   *
   * Begins listening for HTTP requests on the configured port.
   * Also starts the keepalive timer for persistent SSE connections.
   * If RAG is enabled, indexes memories on startup.
   */
  async start(): Promise<void> {
    setServerStartTime(new Date());
    const hostname = this.config.hostname || "localhost";
    const port = this.config.port;

    console.log(`Starting Psycheros server on http://${hostname}:${port}`);

    // Set data root on wearable connection manager for stream discovery
    getWearableConnectionManager().setDataRoot(this.config.dataRoot);

    // Initialize event rules engine and wire into wearable connection manager
    this.eventRulesEngine = new EventRulesEngine(this.config.dataRoot);
    await this.eventRulesEngine.reload();
    getWearableConnectionManager().setEventEngine(this.eventRulesEngine);

    // Ensure identity directories exist
    const identityDirs = ["self", "user", "relationship", "custom"];
    for (const dir of identityDirs) {
      try {
        const identityDir = join(this.config.dataRoot, "identity", dir);
        await Deno.mkdir(identityDir, { recursive: true });
      } catch {
        // Directory already exists, ignore
      }
    }

    // Ensure image generation directories exist
    const imageDirs = [
      ".psycheros/anchors",
    ];
    for (const dir of imageDirs) {
      try {
        await Deno.mkdir(join(this.config.dataRoot, dir), {
          recursive: true,
        });
      } catch {
        // Directory already exists, ignore
      }
    }

    // Set up the durable scheduler. It owns the `schedules` and `job_runs`
    // tables and a 5-second ticker. Every scheduled or event-triggered
    // task in Psycheros — daily memory summarization, identity snapshots,
    // identity-change pushes to entity-core, every flavour of Pulse
    // trigger — routes through it.
    this.scheduler = new Scheduler({
      db: this.db.getRawDb(),
      workerId: `psycheros-${Deno.pid}-${Date.now()}`,
    });

    // MCP identity sync — durable push (event-driven, one job per change)
    // and scheduled pull (every 5 minutes).
    if (this.mcpClient) {
      const mcp = this.mcpClient;
      mcp.setScheduler(this.scheduler);

      this.scheduler.register("mcp.push-identity-change", async (ctx) => {
        const { category, filename, content } = ctx.payload as {
          category: "self" | "user" | "relationship" | "custom";
          filename: string;
          content: string;
        };
        await mcp.pushIdentityChange(category, filename, content);
        return {
          status: "success",
          result: `Pushed ${category}/${filename}`,
        };
      });

      this.scheduler.register("mcp.pull-canonical-identity", async () => {
        // Skip-on-disconnect rather than fail-on-disconnect. The MCP
        // client owns reconnection; the 5-min tick handles recovery.
        // Failing the job here turns transient transport drops into
        // stderr noise + retry pressure with no benefit.
        if (!mcp.isConnected()) {
          return {
            status: "skipped",
            result: "MCP transport not connected; next tick will retry",
          };
        }
        try {
          await mcp.pull();
          return { status: "success", result: "Pulled canonical identity" };
        } catch (err) {
          // If the transport dropped between our isConnected() check
          // and callTool returning, the client's onclose handler has
          // already cleared `this.client` — so isConnected() now reads
          // false. Use that to detect the race instead of string-
          // matching SDK error messages, which would silently regress
          // if the SDK changed its wording.
          if (!mcp.isConnected()) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
              status: "skipped",
              result: `MCP transport dropped mid-pull: ${msg}`,
            };
          }
          throw err;
        }
      });
      this.scheduler.defineSchedule({
        id: "mcp-pull-canonical-identity",
        kind: "recurring",
        handler: "mcp.pull-canonical-identity",
        intervalSeconds: 300,
        catchupPolicy: "skip_missed",
        maxAttempts: 3,
        metadata: {
          name: "MCP Canonical Identity Pull",
          description: "Pull identity changes from entity-core every 5 minutes",
        },
      });
    }

    // Register memory summarization + identity snapshot handlers and
    // schedules. Both depend on MCP being available; without an MCP
    // connection there are no canonical memories to summarize into and
    // no canonical identity store to snapshot.
    if (this.config.memoryEnabled !== false && this.mcpClient) {
      const memoryTz = getDisplayTimezone();
      const memoryConfig = memoryTz
        ? { timezone: memoryTz, cutoffHour: DEFAULT_CUTOFF_HOUR }
        : undefined;
      const mcp = this.mcpClient;

      // Imported threads: their history is pre-consumed, their future
      // messages are ordinary. One-time backfill for imports that
      // predate automatic coverage marking.
      if (
        this.db.backfillImportChatCoverage(
          memoryTz
            ? getTimezoneModifier(memoryTz, DEFAULT_CUTOFF_HOUR)
            : undefined,
        )
      ) {
        console.log(
          "[Memory] Marked imported conversation history as already summarized",
        );
      }

      // Installs whose coverage backfill ran before the ledger knew an
      // import's landing moment swallowed the days a continued thread gained
      // between the import and the update. Release those back to the
      // catch-up; the ledger keeps the import day and everything before it.
      const released = this.db.repairImportCoverageForLateUpdaters(
        memoryTz
          ? getTimezoneModifier(memoryTz, DEFAULT_CUTOFF_HOUR)
          : undefined,
      );
      if (released > 0) {
        console.log(
          `[Memory] Import coverage repair: released ${released} day(s) an imported thread gained after landing here`,
        );
      }

      // Local wall-clock cron evaluated DST-aware by the scheduler — the
      // cutoff hour stays put across clock changes.
      const memoryHour = memoryTz
        ? DEFAULT_CUTOFF_HOUR
        : parseInt(Deno.env.get("PSYCHEROS_MEMORY_HOUR") || "4");
      const memoryCronPattern = `0 ${memoryHour} * * *`;
      if (memoryTz) {
        console.log(
          `[Memory] Timezone-aware scheduling: daily summary at ${memoryHour}:00 ${memoryTz}`,
        );
      } else {
        console.log(
          `[Memory] No timezone configured, using UTC: daily summary at ${memoryHour}:00 UTC`,
        );
      }

      // Same body runs both as the scheduled handler and as the
      // startup catch-up — catchUpSummarization is idempotent on dates
      // it has already summarized.
      const runDailySummarization = async (): Promise<HandlerResult> => {
        const count = await catchUpSummarization(
          this.db,
          mcp,
          this.config.dataRoot,
          memoryConfig,
          this.getActiveLLMProfile() ?? undefined,
        );
        return {
          status: "success",
          result: count > 0
            ? `Summarized ${count} day(s)`
            : "No unsummarized dates found",
        };
      };

      this.scheduler.register(
        "memory.summarize-daily",
        () => runDailySummarization(),
      );
      this.scheduler.defineSchedule({
        id: "memory-daily",
        kind: "recurring",
        handler: "memory.summarize-daily",
        cronExpr: memoryCronPattern,
        timezone: memoryTz ?? null,
        catchupPolicy: "fire_once_then_align",
        maxAttempts: 1,
        metadata: {
          name: "Daily Memory Summarization",
          description: "Summarize conversations into daily memory files",
          manualTrigger: true,
        },
      });

      // Image library: purge aged upload fulls (thumbs survive on the
      // light side). No-ops when uploadPurgeDays is 0.
      this.scheduler.register("image-library.purge-uploads", async () => {
        const settings = await loadImageLibrarySettings(this.config.dataRoot);
        if (settings.uploadPurgeDays <= 0) {
          return {
            status: "skipped",
            result: "Upload fullsize purge disabled",
          };
        }
        const purged = await purgeAgedUploads(
          this.config.dataRoot,
          settings,
          settings.uploadPurgeDays,
        );
        return {
          status: "success",
          result: purged > 0
            ? `Purged ${purged} upload fullsize files (older than ${settings.uploadPurgeDays} days)`
            : "No aged upload fulls",
        };
      });
      this.scheduler.defineSchedule({
        id: "image-library-purge-uploads",
        kind: "recurring",
        handler: "image-library.purge-uploads",
        cronExpr: "17 4 * * *",
        timezone: memoryTz ?? null,
        catchupPolicy: "fire_once_then_align",
        maxAttempts: 1,
        metadata: {
          name: "Upload Full-Image Purge",
          description:
            "Delete upload fulls older than the configured window (thumbnails survive)",
        },
      });

      // Audio: remove the person's clips and uploads past their window. The
      // entity's own clips never age out. No-ops on "never" (0 days).
      this.scheduler.register("audio.purge", async () => {
        const settings = await loadAudioSettings(this.config.dataRoot);
        if (settings.retentionDays <= 0) {
          return { status: "skipped", result: "Audio purge set to never" };
        }
        const purged = await purgeAgedAudio(
          this.config.dataRoot,
          settings.retentionDays,
        );
        return {
          status: "success",
          result: purged > 0
            ? `Purged ${purged} audio files (older than ${settings.retentionDays} days)`
            : "No aged audio",
        };
      });
      this.scheduler.defineSchedule({
        id: "audio-purge",
        kind: "recurring",
        handler: "audio.purge",
        cronExpr: "23 4 * * *",
        timezone: memoryTz ?? null,
        catchupPolicy: "fire_once_then_align",
        maxAttempts: 1,
        metadata: {
          name: "Audio Purge",
          description:
            "Delete audio clips and uploaded audio past their retention window",
        },
      });

      // Workspace sandbox retention — deletes sandbox dirs for terminal
      // sessions older than the retention window. Briefing/summary rows
      // survive; only resume becomes impossible for cleaned sessions.
      this.scheduler.register("workspace.sandbox-retention", async () => {
        const retentionDays = await readSandboxRetentionDays(
          this.config.dataRoot,
        );
        if (retentionDays === 0) {
          return { status: "skipped", result: "Retention disabled" };
        }
        const workspaceRoot = `${this.config.dataRoot}/.psycheros/workspace`;
        const result = await runSandboxRetention(
          workspaceRoot,
          this.db,
          retentionDays,
        );
        return {
          status: result.errors === 0 ? "success" : "skipped",
          result: `Cleaned ${result.cleaned} sandbox dirs (` +
            `${(result.reclaimedBytes / 1024 / 1024).toFixed(1)} MB)` +
            (result.errors > 0 ? `, ${result.errors} errors` : ""),
        };
      });
      this.scheduler.defineSchedule({
        id: "workspace-sandbox-retention",
        kind: "recurring",
        handler: "workspace.sandbox-retention",
        cronExpr: "15 4 * * *",
        catchupPolicy: "fire_once_then_align",
        maxAttempts: 1,
        metadata: {
          name: "Workspace Sandbox Retention",
          description:
            "Delete sandbox dirs for terminal sessions past the retention window",
          manualTrigger: true,
        },
      });

      // Startup integrity check + first summarization pass. Fire-and-forget
      // so it doesn't gate the HTTP server coming up; the scheduler will
      // still fire on schedule regardless.
      (async () => {
        try {
          await repairOrphanedSummaries(this.db, mcp);
        } catch (error) {
          console.error(
            "[Memory] Integrity check failed:",
            error instanceof Error ? error.message : String(error),
          );
        }
        try {
          await runDailySummarization();
        } catch (error) {
          console.error(
            "[Memory] Startup catch-up failed:",
            error instanceof Error ? error.message : String(error),
          );
        }
      })();

      // Weekly / monthly / yearly consolidation runs in entity-core, not
      // here — see packages/entity-core/src/mod.ts.

      const snapshotHour = parseInt(
        Deno.env.get("PSYCHEROS_SNAPSHOT_HOUR") || "3",
      );

      const runIdentitySnapshot = async (): Promise<HandlerResult> => {
        // Snapshots must go through MCP so they land in entity-core's
        // canonical data directory. If MCP is unavailable I skip rather
        // than create local-only snapshots the UI never reads.
        if (!this.mcpClient) {
          return {
            status: "skipped",
            result: "MCP not connected (snapshots require entity-core)",
          };
        }
        const result = await this.mcpClient.createSnapshot();
        if (result.success) {
          const count = result.snapshots?.length ?? 0;
          return {
            status: "success",
            result:
              `Created ${count} snapshots via MCP (cleanup handled by entity-core)`,
          };
        }
        throw new Error(result.error || "Unknown error");
      };

      this.scheduler.register(
        "identity.snapshot",
        () => runIdentitySnapshot(),
      );
      this.scheduler.defineSchedule({
        id: "identity-snapshot",
        kind: "recurring",
        handler: "identity.snapshot",
        cronExpr: `0 ${snapshotHour} * * *`,
        catchupPolicy: "fire_once_then_align",
        maxAttempts: 1,
        metadata: {
          name: "Daily Identity Snapshot",
          description: "Snapshot identity files and clean up old snapshots",
          manualTrigger: true,
        },
      });
    }

    // TTS keep-alive: prevents voice deletion on providers like Minimax.
    // Fires daily; a voice that asks for it is spoken for when due.
    this.scheduler.register(
      "voice.tts-keep-alive",
      async () => {
        let kept = 0;
        let skipped = 0;

        for (const voice of this.voiceSettings.voices) {
          if (voice.ttsKeepAliveDays <= 0 || !ttsConfigured(voice)) continue;

          const lastKeep = voice.lastKeepAlive
            ? new Date(voice.lastKeepAlive).getTime()
            : 0;
          const daysSince = (Date.now() - lastKeep) / (1000 * 60 * 60 * 24);

          if (daysSince < voice.ttsKeepAliveDays) {
            skipped++;
            continue;
          }
          try {
            await callTTS(ttsOnly(voice));
            kept++;
            console.log(
              `[Voice] TTS keep-alive success for voice "${voice.name}"`,
            );
            // Recorded against the settings as they are NOW, not the copy
            // this loop started with: a whole-object write from a stale
            // copy would overwrite whatever was saved while it ran.
            const stamp = new Date().toISOString();
            await this.updateVoiceSettings({
              ...this.voiceSettings,
              voices: this.voiceSettings.voices.map((v) =>
                v.id === voice.id ? { ...v, lastKeepAlive: stamp } : v
              ),
            });
          } catch (err) {
            console.error(
              `[Voice] TTS keep-alive failed for voice "${voice.name}":`,
              err instanceof Error ? err.message : String(err),
            );
          }
        }

        return {
          status: "success",
          result: kept > 0
            ? `Keep-alive sent for ${kept} voice(s), ${skipped} not due`
            : `${skipped} voice(s) not due, 0 sent`,
        };
      },
    );

    this.scheduler.defineSchedule({
      id: "voice-tts-keep-alive",
      kind: "recurring",
      handler: "voice.tts-keep-alive",
      cronExpr: "0 4 * * *",
      catchupPolicy: "fire_once_then_align",
      maxAttempts: 1,
      metadata: {
        name: "TTS Voice Keep-Alive",
        description:
          "Periodic TTS call to prevent voice deletion on providers like Minimax",
        manualTrigger: true,
      },
    });

    // Start keepalive timer for persistent SSE connections
    const broadcaster = getBroadcaster();
    this.keepaliveInterval = setInterval(() => {
      broadcaster.sendKeepalive();
    }, KEEPALIVE_INTERVAL_MS);

    // Start device status cache refresh for SA system
    this.deviceCache.start();

    // Initialize Pulse engine for autonomous entity prompts. The engine
    // registers its `pulse.execute` handler with the scheduler in start().
    this.pulseEngine = new PulseEngine(
      this.db,
      this.scheduler,
      () => this.llm,
      () => this.tools,
      {
        projectRoot: this.config.projectRoot,
        dataRoot: this.config.dataRoot,
        chatRAG: this.chatRAG ?? undefined,
        mcpClient: this.mcpClient ?? undefined,
        lorebookManager: this.lorebookManager,
        vaultManager: this.vaultManager,
        webSearchSettings: () => this.webSearchSettings,
        discordSettings: () => this.discordSettings,
        homeSettings: () => this.homeSettings,
        lovenseSettings: () => this.lovenseSettings,
        buttplugSettings: () => this.buttplugSettings,
        bleSettings: () => this.bleSettings,
        imageGenSettings: () => this.imageGenSettings,
        voiceSettings: () => this.voiceSettings,
        contextLength: () => this.getActiveLLMProfile()?.contextLength,
        contextStyle: () => this.getActiveLLMProfile()?.contextStyle,
        maxTokens: () => this.getActiveLLMProfile()?.maxTokens,
        persistentReasoningInterTurns: () =>
          this.getActiveLLMProfile()?.persistentReasoningInterTurns,
        deviceStatusCache: () => this.deviceCache,
        pluginManager: this.pluginManager,
        // Live getter, not a capture: the engine is built before any flux
        // start can exist, so a construction-time value is undefined for
        // life. Read at fire time.
        fluxManager: () => this.fluxManager ?? undefined,
        fluxModeNote: (conversationId) => this.fluxModeNote(conversationId),
      },
    );
    this.pulseEngine.start();

    // Wire pulse engine into the entity-facing pulse tool
    setPulseEngine(this.pulseEngine);

    // Wire pulse engine into event rules engine
    if (this.eventRulesEngine) {
      this.eventRulesEngine.setPulseEngine(this.pulseEngine);
    }

    // Flux is OFF UNTIL STARTED (off unless started includes boot): the
    // nervous-system manager is NEVER auto-started with the daemon. It
    // starts only via the explicit paths — the flux FAB / overlay
    // (hosted in a conversation) or POST /api/flux/start. The `enabled`
    // setting stays the master feature flag (routes 403 when off); it
    // does not imply running.
    // NOTE for the volatile snapshot: with no manager constructed at
    // boot, mood/textures/pool restore happens on the first explicit
    // start instead — unchanged behavior from the first start's view.

    // All handlers registered — start the scheduler ticker.
    this.scheduler.start();

    // Initialize Discord Gateway if enabled (non-blocking — don't prevent HTTP server start)
    this.startDiscordGateway().catch((error) => {
      console.error(
        "[Discord] Gateway startup failed:",
        error instanceof Error ? error.message : String(error),
      );
    });

    // Bind with retry to ride out the launchd KeepAlive restart race
    // where the previous instance hasn't fully released the port yet.
    // 5×500ms = 2.5s covers the macOS TIME_WAIT gap in practice; if we
    // still can't bind after that, something other than our prior self
    // is holding the port and the AddrInUse propagates cleanly.
    const maxBindAttempts = 5;
    const bindRetryDelayMs = 500;
    for (let attempt = 1; attempt <= maxBindAttempts; attempt++) {
      try {
        await Deno.serve(
          {
            port,
            hostname,
            signal: this.abortController.signal,
            onListen: ({ hostname, port }) => {
              console.log(
                `Psycheros server listening on http://${hostname}:${port}`,
              );
            },
          },
          (request) => this.handleRequest(request),
        ).finished;
        return;
      } catch (err) {
        if (
          err instanceof Deno.errors.AddrInUse && attempt < maxBindAttempts
        ) {
          console.error(
            `[Server] Port ${port} busy (attempt ${attempt}/${maxBindAttempts}), retrying in ${bindRetryDelayMs}ms — likely a previous instance still releasing.`,
          );
          await new Promise((r) => setTimeout(r, bindRetryDelayMs));
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * Merge activation state from my embodiment and my canonical core.
   */
  private async getPluginStatuses(): Promise<PluginStatus[]> {
    const statuses = new Map(
      this.pluginManager.getStatuses().map((status) => [status.id, status]),
    );
    const coreStatuses = await this.mcpClient?.getPluginStatuses() ?? [];

    for (const coreStatus of coreStatuses) {
      const localStatus = statuses.get(coreStatus.id);
      if (!localStatus) {
        statuses.set(coreStatus.id, coreStatus);
        continue;
      }
      statuses.set(coreStatus.id, {
        ...localStatus,
        active: localStatus.active || coreStatus.active,
        degraded: localStatus.degraded || coreStatus.degraded,
        lastError: localStatus.lastError ?? coreStatus.lastError,
        capabilities: {
          tools: localStatus.capabilities.tools +
            coreStatus.capabilities.tools,
          promptHooks: localStatus.capabilities.promptHooks +
            coreStatus.capabilities.promptHooks,
          routes: localStatus.capabilities.routes +
            coreStatus.capabilities.routes,
          resultDecorators: localStatus.capabilities.resultDecorators +
            coreStatus.capabilities.resultDecorators,
          browserScripts: localStatus.capabilities.browserScripts +
            coreStatus.capabilities.browserScripts,
          browserStyles: localStatus.capabilities.browserStyles +
            coreStatus.capabilities.browserStyles,
          settings: localStatus.capabilities.settings,
          discordMedia: localStatus.capabilities.discordMedia,
        },
      });
    }

    return await this.pluginInstaller.enrichStatuses([...statuses.values()]);
  }

  // ===========================================================================
  // Flux runtime controls — start/stop/restart the nervous system without a
  // full server bounce. Used by POST /api/flux/start|stop|restart and by the
  // settings-save path (to apply changes). Also called from start()/stop().
  // ===========================================================================

  /**
   * The EntityConfig tool context shares with classic EntityTurns — the
   * SAME member bundle the EntityTurn call sites pass (see runEntityTurn).
   * The Flux session's executeTools borrows it so session-turn tool calls
   * see every capability a classic-turn call would (vault, lorebook,
   * image-gen, plugin hooks) — a hand-rolled partial here is what makes
   * the vault tool return "not available" from session turns.
   */
  private entityToolConfig(): import("../entity/loop.ts").EntityConfig {
    return {
      projectRoot: this.config.projectRoot,
      dataRoot: this.config.dataRoot,
      mcpClient: this.mcpClient ?? undefined,
      lorebookManager: this.lorebookManager,
      vaultManager: this.vaultManager,
      webSearchSettings: this.webSearchSettings,
      discordSettings: this.discordSettings,
      homeSettings: this.homeSettings,
      imageGenSettings: this.imageGenSettings,
      voiceSettings: this.voiceSettings,
      lovenseSettings: this.lovenseSettings,
      buttplugSettings: this.buttplugSettings,
      bleSettings: this.bleSettings,
      deviceStatusCache: this.deviceCache,
      pluginManager: this.pluginManager,
      // The live manager — modulation tools compare conversation ids
      // against it; a stopped flux reads as undefined here naturally.
      fluxManager: this.fluxManager ?? undefined,
    };
  }

  /** Build the FluxServerDeps bundle from current server state. */
  private buildFluxDeps(): FluxServerDeps {
    return {
      db: this.db,
      dataRoot: this.config.dataRoot,
      projectRoot: this.config.projectRoot,
      mcpClient: this.mcpClient ?? null,
      getLlm: () => this.llm,
      getEntityConfig: () => this.entityToolConfig(),
      tools: () => this.tools,
      getVaultManager: () => this.vaultManager ?? null,
      getLorebookManager: () => this.lorebookManager ?? null,
      getPluginManager: () => this.pluginManager ?? null,
    };
  }

  /**
   * Construct + start the flux manager. Re-reads settings from disk so
   * runtime changes (via /api/flux/settings) apply. No-op if already
   * running (use restartFlux to apply changes). Returns an outcome the
   * API routes surface to the UI.
   */
  /**
   * Start flux — optionally hosted in a specific conversation
   * (conversation-hosted consciousness). No host → legacy mode (the
   * resolved "Flux Space" conversation). ONE instance: starting while
   * already running/paused on a different conversation refuses with a
   * clear message; migration is future work.
   */
  async startFlux(
    conversationId?: string | null,
  ): Promise<{ ok: boolean; message: string }> {
    if (this.fluxManager) {
      // Manager exists (paused or running). One instance at a time: an
      // EXPLICIT different host refuses. A bare start (no conversationId)
      // means "resume whatever is there" — the pause/resume controls
      // rely on that. (There is NO boot auto-start; nothing calls
      // startFlux at boot.)
      const requested = conversationId ?? null;
      if (requested !== null && requested !== this.fluxHostConversationId) {
        const currentTitle = this.fluxHostConversationId
          ? this.db.getConversation(this.fluxHostConversationId)?.title ??
            "its conversation"
          : "Flux Space";
        return {
          ok: false,
          message:
            `Flux is already active in "${currentTitle}". Stop it first — moving a running Flux State between conversations isn't built yet.`,
        };
      }
      // Same host — resume it. State (mood, textures, focus, mood
      // embedding) is preserved across pause/resume.
      this.fluxManager.start();
      setFluxManagerInstance(this.fluxManager, this.fluxHostConversationId);
      this.fluxPaused = false;
      console.log("[Flux] Manager resumed from pause");
      return { ok: true, message: "resumed" };
    }
    this.fluxSettings = await loadFluxSettings(this.config.dataRoot);
    if (!this.fluxSettings.enabled) {
      return { ok: false, message: "flux is disabled in settings" };
    }
    try {
      this.fluxManager = await createFluxManager(
        this.buildFluxDeps(),
        this.fluxSettings,
        conversationId ?? null,
      );
      this.fluxHostConversationId = conversationId ?? null;
      this.fluxManager.start();
      console.log(
        `[Flux] Manager started at runtime${
          conversationId ? " (hosted in conversation)" : ""
        }`,
      );
      return { ok: true, message: "started" };
    } catch (error) {
      console.error(
        "[Flux] Runtime start failed:",
        error instanceof Error ? error.message : String(error),
      );
      this.fluxManager = null;
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Stop + close the flux manager, clear its cached instance. */
  stopFlux(): { ok: boolean; message: string } {
    if (!this.fluxManager) return { ok: false, message: "not running" };
    // Stop state marker FIRST: the session's
    // record hooks must still be wired to carry it into the host
    // conversation with the actual stop moment. Graceful daemon shutdown
    // routes through here too; ungraceful deaths backfill at next start.
    try {
      noteFluxStopped();
    } catch {
      // Non-fatal — the start-side backfill covers it.
    }
    try {
      this.fluxManager.stop();
      this.fluxManager.close();
    } catch (error) {
      console.error(
        "[Flux] Stop error (continuing):",
        error instanceof Error ? error.message : String(error),
      );
    }
    this.fluxManager = null;
    this.fluxPaused = false;
    this.fluxHostConversationId = null;
    clearFluxManagerInstance();
    console.log("[Flux] Manager stopped at runtime");
    return { ok: true, message: "stopped" };
  }

  /**
   * Pause the flux manager — stop ticking (driver, organs, cleanup) but
   * keep the manager instance alive with all its state (mood, textures,
   * focus overrides, mood embedding). Resume via startFlux(). The Ego
   * trigger is disconnected so no turns process while paused.
   */
  pauseFlux(): { ok: boolean; message: string } {
    if (!this.fluxManager) return { ok: false, message: "not running" };
    this.fluxManager.stop();
    this.fluxPaused = true;
    // Keep the host binding (resume returns to the same conversation).
    // disconnectFluxEgoTrigger — not the full clear — so the SESSION
    // survives and the session API keeps serving the log while paused
    // (the pause-edit-resume cleanup flow depends on it).
    disconnectFluxEgoTrigger();
    console.log("[Flux] Manager paused (state preserved)");
    return { ok: true, message: "paused" };
  }

  /** Stop (if running) then start — applies the latest settings. */
  async restartFlux(): Promise<{ ok: boolean; message: string }> {
    // Preserve the host binding across restart — POST /api/flux/settings
    // auto-restarts, and losing the binding here would silently revert
    // a hosted run to Flux Space.
    const host = this.fluxHostConversationId;
    if (this.fluxManager) this.stopFlux();
    const started = await this.startFlux(host);
    return started.ok ? { ok: true, message: "restarted" } : started; // startFlux returns disabled/error reason.
  }

  /**
   * Stop the server gracefully.
   *
   * Aborts the server, clears the keepalive timer, and closes the database connection.
   */
  /**
   * The Flux block of a standard turn the server builds itself (workspace,
   * pulses, Discord): off in every conversation but the one hosting Flux.
   * When the feature is disabled, classic stays untouched: no block, no
   * leak.
   */
  fluxModeNote(conversationId: string | undefined): string | undefined {
    return standardFluxBlock(this.fluxSettings, conversationId);
  }

  async stop(): Promise<void> {
    console.log("Stopping Psycheros server...");

    // Close external MCP server connections (spawns included).
    await getMcpServerManager().stopAll();

    // Stop Discord Gateway
    this.stopDiscordGateway();

    // Stop pulse engine
    if (this.pulseEngine) {
      this.pulseEngine.stop();
    }

    // Stop flux manager (organs, driver, cleanup timer) and close its
    // tier-1 database.
    this.stopFlux();

    // Stop the scheduler — clears the ticker and aborts in-flight handlers.
    if (this.scheduler) {
      this.scheduler.stop();
    }

    // Stop device status cache refresh
    this.deviceCache.stop();
    await this.pluginManager.stop();

    // Close device bridge WebSocket connections
    getDeviceBridge().closeAll();

    // Close wearable connection manager WebSocket connections
    getWearableConnectionManager().closeAll();

    // Stop voice subsystem
    VoiceSessionManager.getInstance().closeAll();

    // Clear keepalive timer
    if (this.keepaliveInterval !== null) {
      clearInterval(this.keepaliveInterval);
      this.keepaliveInterval = null;
    }

    this.abortController.abort();
    this.db.close();
    console.log("Psycheros server stopped.");
  }

  /**
   * Get the route context for handlers.
   */
  private getContext(): RouteContext {
    return {
      db: this.db,
      llm: this.llm,
      tools: () => this.tools,
      projectRoot: this.config.projectRoot,
      dataRoot: this.config.dataRoot,
      chatRAG: this.chatRAG ?? undefined,
      ragConfig: this.ragConfig,
      memoryEnabled: this.config.memoryEnabled ?? true,
      mcpClient: this.mcpClient ?? undefined,
      lorebookManager: this.lorebookManager,
      vaultManager: this.vaultManager,
      pulseEngine: this.pulseEngine ?? undefined,
      fluxManager: this.fluxManager ?? undefined,
      fluxSettings: this.fluxSettings,
      scheduler: this.scheduler ?? undefined,
      onDisplayTimezoneChanged: (tz) => this.handleDisplayTimezoneChanged(tz),
      getLLMSettings: () => this.getLLMSettings(),
      updateLLMSettings: (settings) => this.updateLLMSettings(settings),
      getLLMProfileSettings: () => this.llmProfileSettings,
      updateLLMProfileSettings: (settings) =>
        this.updateLLMProfileSettings(settings),
      getActiveLLMProfile: () => this.getActiveLLMProfile(),
      setActiveProfile: (profileId) => this.setActiveProfile(profileId),
      getWebSearchSettings: () => this.webSearchSettings,
      updateWebSearchSettings: (settings) =>
        this.updateWebSearchSettings(settings),
      getDiscordSettings: () => this.discordSettings,
      updateDiscordSettings: (settings) => this.updateDiscordSettings(settings),
      getDiscordGatewayConfig: () => this.discordGatewayConfig,
      updateDiscordGatewayConfig: (config) =>
        this.updateDiscordGatewayConfig(config),
      getDiscordGateway: () => this.discordGatewayClient,
      getDiscordConversationMapper: () => this.discordConversationMapper,
      restartDiscordGateway: () => this.restartDiscordGateway(),
      getHomeSettings: () => this.homeSettings,
      updateHomeSettings: (settings) => this.updateHomeSettings(settings),
      getLovenseSettings: () => this.lovenseSettings,
      updateLovenseSettings: (settings) => this.updateLovenseSettings(settings),
      getButtplugSettings: () => this.buttplugSettings,
      updateButtplugSettings: (settings) =>
        this.updateButtplugSettings(settings),
      getBLESettings: () => this.bleSettings,
      updateBLESettings: (settings) => this.updateBLESettings(settings),
      getImageGenSettings: () => this.imageGenSettings,
      updateImageGenSettings: (settings) =>
        this.updateImageGenSettings(settings),
      getToolSettings: () => this.toolSettings,
      updateToolSettings: (settings) => this.updateToolSettings(settings),
      getEntityCoreLLMSettings: () => this.entityCoreLLMSettings,
      updateEntityCoreLLMSettings: (settings) =>
        this.updateEntityCoreLLMSettings(settings),
      getEmbeddingSettings: () => this.embeddingSettings,
      updateEmbeddingSettings: (settings) =>
        this.updateEmbeddingSettings(settings),
      getEntityCoreEmbeddingSettings: () => this.entityCoreEmbeddingSettings,
      updateEntityCoreEmbeddingSettings: (settings) =>
        this.updateEntityCoreEmbeddingSettings(settings),
      getDataRoot: () => this.config.dataRoot,
      startReembed: (settings) => this.startReembed(settings),
      subscribeReembed: (listener) => this.subscribeReembed(listener),
      getDeviceStatusCache: () => this.deviceCache,
      getEventRulesEngine: () => this.eventRulesEngine!,
      customTools: this.customTools,
      updateCustomTools: (tools) => {
        this.customTools = tools;
        this.reloadToolRegistry();
      },
      getVoiceSettings: () => this.voiceSettings,
      updateVoiceSettings: (settings) => this.updateVoiceSettings(settings),
      pluginManager: this.pluginManager,
    };
  }

  /**
   * Route incoming requests to the appropriate handler.
   *
   * @param request - The incoming HTTP request
   * @returns HTTP Response
   */
  private async handleRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method;
    const path = url.pathname;
    const ctx = this.getContext();

    // Handle CORS preflight
    if (method === "OPTIONS") {
      return handleCORS();
    }

    // Health check (lightweight, no middleware)
    if (method === "GET" && path === "/health") {
      return handleHealth();
    }

    // Enforce request body size limits
    if (method !== "GET" && method !== "OPTIONS" && method !== "HEAD") {
      const contentLength = request.headers.get("content-length");
      if (contentLength) {
        const size = parseInt(contentLength);
        const isUpload = path === "/api/backgrounds" ||
          path === "/api/chat-attachments" || path === "/api/audio/clips" ||
          path === "/api/anchor-images" ||
          path === "/api/avatar/image" || path === "/api/avatar/model" ||
          path === "/api/plugin-manager/inspect-zip" ||
          path === "/api/admin/data-migration/memories" ||
          path === "/api/admin/data-migration/chats" ||
          path === "/api/admin/data-migration/graph" ||
          path === "/api/admin/entity-data/import" ||
          path === "/api/admin/entity-data/restore-conversations";
        const limit = isUpload ? MAX_UPLOAD_BODY_SIZE : MAX_REQUEST_BODY_SIZE;
        if (size > limit) {
          return new Response(
            JSON.stringify({
              error: `Request body too large (max ${
                Math.round(limit / 1024 / 1024)
              }MB)`,
            }),
            {
              status: 413,
              headers: {
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*",
              },
            },
          );
        }
      }
    }

    try {
      // API Routes
      if (path.startsWith("/api/")) {
        return await this.handleAPIRoute(ctx, request, method, path);
      }

      // Static file and UI routes
      return await this.handleStaticRoute(ctx, method, path, url, request);
    } catch (error) {
      console.error("[Server] Request error:", error);
      return new Response(
        JSON.stringify({ error: "Internal server error" }),
        {
          status: 500,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
  }

  /**
   * Handle API routes.
   */
  private async handleAPIRoute(
    ctx: RouteContext,
    request: Request,
    method: string,
    path: string,
  ): Promise<Response> {
    // POST /api/chat/retry - Retry a failed turn without re-persisting user message
    if (method === "POST" && path === "/api/chat/retry") {
      return await handleChatRetry(ctx, request);
    }

    // POST /api/chat/stop - Mark in-flight turn as user-stopped so cancel()
    // can distinguish stop from network disconnect
    if (method === "POST" && path === "/api/chat/stop") {
      return await handleChatStop(ctx, request);
    }

    // POST /api/chat - Stream chat response
    if (method === "POST" && path === "/api/chat") {
      return await handleChat(ctx, request);
    }

    // GET /api/events - Persistent SSE event stream
    if (method === "GET" && path === "/api/events") {
      return handleEvents(ctx, request);
    }

    // GET /api/device-bridge - WebSocket endpoint for BLE device bridge
    if (method === "GET" && path === "/api/device-bridge") {
      return handleDeviceBridge(ctx, request);
    }

    // GET /api/whats-new - cached GitHub release notes for the splash
    if (method === "GET" && path === "/api/whats-new") {
      return await handleWhatsNew(ctx);
    }

    // GET /api/voice/status - Voice subsystem status
    if (method === "GET" && path === "/api/voice/status") {
      return handleGetVoiceStatus(ctx);
    }

    // GET /api/voice/settings - Voice chat settings
    if (method === "GET" && path === "/api/voice/settings") {
      return handleGetVoiceSettings(ctx);
    }

    // POST /api/voice/settings - Save voice chat settings
    if (method === "POST" && path === "/api/voice/settings") {
      return await handleSaveVoiceSettings(ctx, request);
    }

    // POST /api/voice/settings/duplicate - Clone a voice profile
    if (method === "POST" && path === "/api/voice/settings/duplicate") {
      return await handleDuplicateVoiceProfile(ctx, request);
    }

    // POST /api/voice/test-tts - Speak a line with the voice in the form
    if (method === "POST" && path === "/api/voice/test-tts") {
      return await handleTestTTSConnection(ctx, request);
    }

    // POST /api/voice/test-listening - One real request with the listening
    // service in the form
    if (method === "POST" && path === "/api/voice/test-listening") {
      return await handleTestListening(ctx, request);
    }

    // POST /api/voice/voice - Add or replace one voice
    if (method === "POST" && path === "/api/voice/voice") {
      return await handleSaveVoice(ctx, request);
    }

    // POST /api/voice/voice/delete - Remove one voice
    if (method === "POST" && path === "/api/voice/voice/delete") {
      return await handleDeleteVoice(ctx, request);
    }

    // POST /api/voice/listening - Add or replace one listening service
    if (method === "POST" && path === "/api/voice/listening") {
      return await handleSaveListening(ctx, request);
    }

    // POST /api/voice/listening/delete - Remove one listening service
    if (method === "POST" && path === "/api/voice/listening/delete") {
      return await handleDeleteListening(ctx, request);
    }

    // POST /api/voice/read-aloud - Synthesize a stored message (WAV bytes)
    if (method === "POST" && path === "/api/voice/read-aloud") {
      return await handleReadAloud(ctx, request);
    }

    // POST /api/voice/log - Diagnostic log endpoint for voice.js.
    // voice.js (running inside the Tauri webview) can't write to files or
    // the terminal directly. This endpoint lets it POST diagnostic lines
    // that get logged to the daemon's stderr, visible in the launcher's
    // View Logs. Works unconditionally — no debug flag needed.
    if (method === "POST" && path === "/api/voice/log") {
      const body = await request.text();
      console.log(`[Voice:js] ${body}`);
      return new Response("ok", { status: 200 });
    }

    // GET /api/voice/ws - WebSocket endpoint for voice chat
    if (method === "GET" && path.match(/^\/api\/voice\/ws/)) {
      return handleVoiceWebSocket(ctx, request);
    }

    // ===== Flux nervous-system API =====
    // Returns 403 on every flux route when flux is disabled (opt-in).

    // GET /api/flux/eyes — browser-eyes WebSocket. The
    // connected app streams JPEG frames from its camera. LAST-connected
    // wins: a new connection closes the previous one (the freshest
    // intent is the single active source). Frames route to the
    // motion-vision Sensory Organ via the manager seam; a stopped Flux
    // makes pushBrowserVideoFrame a no-op the organ never sees.
    if (method === "GET" && path === "/api/flux/eyes") {
      const { response, socket } = Deno.upgradeWebSocket(request);
      if (
        this.eyesSocket && this.eyesSocket !== socket &&
        this.eyesSocket.readyState === WebSocket.OPEN
      ) {
        try {
          this.eyesSocket.close();
        } catch {
          // Already closing.
        }
      }
      this.eyesSocket = socket;
      let eyesFrames = 0;
      console.log("[flux-eyes] browser camera connected (source active)");
      socket.onmessage = (ev) => {
        if (typeof ev.data === "string") return; // pings/hellos
        if (socket !== this.eyesSocket) return; // stale connection
        if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength === 0) {
          return;
        }
        this.fluxManager?.pushBrowserVideoFrame(new Uint8Array(ev.data));
        // Heartbeat: one line per 250 frames (~100s at cadence) so a
        // starved organ is diagnosable from the log.
        if (++eyesFrames % 250 === 0) {
          console.log(`[flux-eyes] ${eyesFrames} frames received`);
        }
      };
      socket.onclose = () => {
        console.log(
          `[flux-eyes] browser camera disconnected (${eyesFrames} frames)`,
        );
        if (this.eyesSocket === socket) this.eyesSocket = null;
      };
      return response;
    }

    if (method === "GET" && path === "/api/flux/status") {
      // The manager's own tick state is authoritative — last_resort's
      // end_flux_state stops it without nulling the server's reference or setting
      // fluxPaused, and that must report as stopped, not running.
      const state = !this.fluxManager || !this.fluxManager.isRunning
        ? "stopped"
        : this.fluxPaused
        ? "paused"
        : "running";
      return jsonResponse({
        enabled: this.fluxSettings.enabled,
        active: state === "running",
        state,
        spaceId: this.fluxManager?.fluxSpaceConversationId ?? null,
        mood: this.fluxManager?.renderMood() ?? null,
        moodState: this.fluxManager?.getMoodState() ?? null,
        // Familiarity (self-regulation observability): pool size + the
        // most recently damped candidate — tuning needs to see the
        // damping, not just trust it.
        familiarity: this.fluxManager?.getFamiliarityStatus() ?? null,
        // Sensory Organ health (check-engine strip under the PAD meters).
        organHealth: this.fluxManager?.getOrganHealth() ?? null,
        // The effective mode (posture first) — at-a-glance.
        sensoryMode: this.fluxManager?.getSensoryMode() ?? null,
        // The conversation hosting the Ego this run (null = legacy Flux
        // Space). Consumed by the FAB active state + future migration UX.
        // Browser eyes: true when a connected app should
        // open its camera — Flux running, motion-vision enabled, and the
        // organ's source set to "browser".
        eyesWanted: state === "running" &&
          this.fluxSettings.enabledOrgans.includes("motion-vision") &&
          this.fluxSettings.sensoryOrganSettings?.["motion-vision"]
              ?.visionSource === "browser",
        hostConversationId: this.fluxHostConversationId,
        hostTitle: this.fluxHostConversationId
          ? this.db.getConversation(this.fluxHostConversationId)?.title ?? null
          : null,
      });
    }

    if (method === "GET" && path === "/api/flux/settings") {
      return jsonResponse(this.fluxSettings);
    }

    // Mood-model provisioning: status,
    // variant/repo configuration, and background download for the
    // HuggingFace-hosted vad-bert variants. Product surface — for any
    // user's companion, not any one install.
    if (method === "GET" && path === "/api/flux/mood-model") {
      const variants = await Promise.all(
        (["int8", "fp32"] as const).map(async (v) => ({
          variant: v,
          onDisk: await moodModelOnDisk(this.config.dataRoot, v),
          bytes: await moodModelBytes(this.config.dataRoot, v),
          download: moodModelDownloadState(v),
        })),
      );
      return jsonResponse({
        variant: this.fluxSettings.moodClassifierVariant ?? "int8",
        repoId: this.fluxSettings.moodClassifierRepoId ?? "",
        variants,
      });
    }

    if (method === "POST" && path === "/api/flux/mood-model") {
      const body = (await request.json()) as {
        variant?: "int8" | "fp32";
        repoId?: string;
        download?: boolean;
      };
      const current = this.fluxSettings;
      const variant = body.variant ?? current.moodClassifierVariant ?? "int8";
      const repoId = typeof body.repoId === "string"
        ? body.repoId.trim()
        : current.moodClassifierRepoId ?? "";
      if (body.download) {
        const refusal = await startMoodModelDownload(
          this.config.dataRoot,
          variant,
          repoId,
        );
        if (refusal) return jsonResponse({ ok: false, message: refusal });
        return jsonResponse({ ok: true, message: `downloading ${variant}` });
      }
      // Config-only write (overlay; no flux restart needed — the
      // classifier cache resets when the variant actually changed).
      const variantChanged = variant !== current.moodClassifierVariant;
      const merged = {
        ...current,
        moodClassifierVariant: variant,
        moodClassifierRepoId: repoId,
      };
      this.fluxSettings = await saveFluxSettings(
        this.config.dataRoot,
        merged,
      );
      if (variantChanged) resetMoodClassifierCache();
      return jsonResponse({
        ok: true,
        message: variantChanged
          ? `variant set to ${variant} (applies to the next classification)`
          : "saved",
      });
    }

    // POST /api/flux/test-hookup — smoke-test what's TYPED in a hookup
    // card (not what's saved): one tiny chat completion against the
    // entered endpoint. A masked API key substitutes the stored real key
    // for that job, so testing after reload works without re-entering.
    if (method === "POST" && path === "/api/flux/test-hookup") {
      const body = (await request.json()) as {
        job?: string;
        url?: string;
        model?: string;
        apiKey?: string;
        thinkingEnabled?: boolean;
        params?: Record<string, unknown>;
      };
      const MASK = "••••";
      let apiKey = body.apiKey?.trim() || "";
      if (!apiKey || apiKey.includes(MASK)) {
        const job = body.job as
          | keyof NonNullable<FluxSettings["modelHookups"]>
          | undefined;
        const saved = job ? this.fluxSettings.modelHookups?.[job] : undefined;
        apiKey = saved?.apiKey ?? "";
      }
      if (!body.url || !body.model) {
        return jsonResponse({
          ok: false,
          error: "Endpoint URL and model are required.",
        });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      const started = Date.now();
      try {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
        };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const res = await fetch(body.url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: body.model,
            messages: [
              { role: "user", content: "Reply with the single word: ready" },
            ],
            stream: false,
            max_tokens: 16,
            ...(body.thinkingEnabled !== true
              ? { chat_template_kwargs: { enable_thinking: false } }
              : {}),
            ...(body.params ?? {}),
          }),
          signal: controller.signal,
        });
        const latencyMs = Date.now() - started;
        if (!res.ok) {
          const text = (await res.text()).slice(0, 300);
          return jsonResponse({
            ok: false,
            latencyMs,
            error: `HTTP ${res.status}: ${text}`,
          });
        }
        const data = await res.json().catch(() => null) as {
          choices?: Array<{ message?: { content?: string } }>;
        } | null;
        const reply = data?.choices?.[0]?.message?.content?.trim() ?? "";
        return jsonResponse({ ok: true, latencyMs, reply });
      } catch (err) {
        return jsonResponse({
          ok: false,
          latencyMs: Date.now() - started,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        clearTimeout(timer);
      }
    }

    // GET /api/flux/camera-devices — enumerate /dev/video* for the
    // Sensory tab's camera datalist. Best-effort: an empty list just
    // leaves the text input as a free-text field.
    if (method === "GET" && path === "/api/flux/camera-devices") {
      const devices: string[] = [];
      try {
        for (const entry of Deno.readDirSync("/dev")) {
          // NOTE: no isFile check — /dev/video* are character devices
          // (isFile reads false for them); the name pattern is the gate.
          if (/^video\d+$/.test(entry.name)) {
            devices.push(`/dev/${entry.name}`);
          }
        }
      } catch {
        // Non-Linux or unreadable /dev — empty list, free-text falls back.
      }
      devices.sort();
      return jsonResponse({ devices });
    }

    if (method === "POST" && path === "/api/flux/settings") {
      const body = (await request.json()) as Partial<FluxSettings>;
      // OVERLAY onto current settings — never replace. The settings
      // fragment renders a subset of fields (per-tab, per-descriptor);
      // a save from it must not wipe everything it didn't show. The
      // Sensory Organ bag merges per organ (a card's rendered fields
      // update that organ's entry; organs without a card pass through).
      // Without the overlay, a save silently resets file-edited values.
      // Model-hookup API keys: the fragment renders them MASKED — a
      // masked (or untouched-empty) incoming key preserves the stored
      // real one (the voice-settings preserve pattern).
      if (body.modelHookups) {
        const current = this.fluxSettings.modelHookups ?? {};
        const MASK = "••••";
        for (const job of Object.keys(body.modelHookups)) {
          const incoming = body.modelHookups[
            job as keyof typeof body.modelHookups
          ];
          const existing = current[
            job as keyof typeof current
          ];
          if (!incoming) continue;
          if (
            existing?.apiKey &&
            (!incoming.apiKey || incoming.apiKey.includes(MASK))
          ) {
            incoming.apiKey = existing.apiKey;
          }
        }
      }
      const merged = {
        ...this.fluxSettings,
        ...body,
        sensoryOrganSettings: {
          ...(this.fluxSettings.sensoryOrganSettings ?? {}),
          ...(body.sensoryOrganSettings ?? {}),
        },
      };
      this.fluxSettings = await saveFluxSettings(
        this.config.dataRoot,
        merged,
      );
      // Apply at runtime: RESTART a currently-running Flux to pick up
      // small-model, cadence, and threshold changes without a bounce.
      // A settings save NEVER cold-starts Flux — starting on save would
      // silently start Flux Space from a fresh boot, with no host
      // conversation and no indication. The drawer's Flux
      // row is the only door Flux starts through; a stopped (or paused)
      // Flux picks new settings up at its next start. `?apply=false`
      // skips even the restart (scripted/API config-only writes).
      const skipApply =
        new URL(request.url).searchParams.get("apply") === "false";
      const fluxLive = this.fluxManager !== null &&
        this.fluxManager.isRunning && !this.fluxPaused;
      const apply = skipApply || !fluxLive
        ? {
          ok: false,
          message: "not running — settings apply at the next start",
        }
        : await this.restartFlux();
      return jsonResponse({ settings: this.fluxSettings, applied: apply });
    }

    // POST /api/flux/organs/toggle — the timeline chip: flip one organ's
    // RUNTIME off state, live, no Flux restart. Membership (enabledOrgans)
    // belongs to the settings toggle and is never touched here; the
    // runtime-off list persists in flux settings but no settings UI edits
    // it — this endpoint is its only writer.
    if (method === "POST" && path === "/api/flux/organs/toggle") {
      const body = await request.json() as { organId?: string };
      const organId = body.organId?.trim();
      if (!organId) {
        return jsonResponse({ ok: false, message: "organId required" });
      }
      const result = this.fluxManager?.toggleOrganRuntime(organId);
      if (result == null) {
        return jsonResponse({
          ok: false,
          message: "organ not enabled — enable it in Settings > Flux",
        });
      }
      const runtimeOffOrgans = this.fluxManager!.getRuntimeOffOrgans();
      this.fluxSettings = await saveFluxSettings(this.config.dataRoot, {
        ...this.fluxSettings,
        runtimeOffOrgans,
      });
      return jsonResponse({ ok: true, off: result });
    }

    // ========================================
    // Avatar Display API Routes
    // ========================================

    // Composed for the REQUESTING conversation: a conversation the entity
    // has dressed wears its look; absent/unknown mapping wears the default.
    // The settings fragment (no conversation) gets the default truth.
    if (method === "GET" && path === "/api/avatar/settings") {
      const conversationId =
        new URL(request.url).searchParams.get("conversationId") ?? undefined;
      return jsonResponse(getAvatarSettings(conversationId || undefined));
    }

    // OVERLAY onto current globals — never replace (the settings-fragment
    // save rule; same rationale as the flux settings POST). Invalid enum
    // values fall back to CURRENT settings, never to defaults — garbage
    // input must not silently turn the avatar off. Visual fields and
    // defaultLook are NOT overlay fields: visuals are composed from the
    // worn look's directory, and switching goes through the look routes.
    // The per-model knobs (`vrmZoom`, `vrmBrightness`) route to the
    // DEFAULT look's manifest, not the globals.
    if (method === "POST" && path === "/api/avatar/settings") {
      const body = (await request.json()) as
        & Partial<AvatarSettingsGlobals>
        & { vrmZoom?: number; vrmBrightness?: number };
      const { vrmZoom, vrmBrightness, ...overlay } = body;
      // Enabling shows the avatar immediately (unless the save says
      // otherwise) — a master switch that appears not to work is the
      // one confusion worth engineering away.
      if (overlay.enabled === true && overlay.mode === undefined) {
        overlay.mode = "on";
      }
      if (
        (typeof vrmZoom === "number" && isFinite(vrmZoom)) ||
        (typeof vrmBrightness === "number" && isFinite(vrmBrightness))
      ) {
        const key = getAvatarSettingsGlobals().defaultLook;
        const look = await getLook(this.config.dataRoot, key);
        if (look) {
          await writeLookManifest(this.config.dataRoot, key, {
            name: look.name,
            source: look.source,
            description: look.description ?? undefined,
            vrmZoom: typeof vrmZoom === "number" && isFinite(vrmZoom)
              ? Math.min(Math.max(vrmZoom, 0.5), 3)
              : look.vrmZoom,
            vrmBrightness:
              typeof vrmBrightness === "number" && isFinite(vrmBrightness)
                ? Math.min(Math.max(vrmBrightness, 0.5), 3)
                : look.vrmBrightness,
            spriteZoom: look.spriteZoom,
          });
          await scanLooks(this.config.dataRoot);
        }
      }
      await mutateAvatarSettings((current) =>
        normalizeAvatarSettings(
          { ...current, ...overlay },
          current,
        )
      );
      return jsonResponse({ settings: getAvatarSettings() });
    }

    // ===================================================================
    // Stage — the scenes a conversation happens in. Design:
    // docs/design/stage.md
    // ===================================================================

    // GET /api/stage/state — the composed stage for a conversation (the
    // client render truth) + the frosted-conversation dials + the master
    // switch. ?conversationId= stages that conversation; absent = no
    // scene. Disabled = an empty state (the client hides the stage).
    if (method === "GET" && path === "/api/stage/state") {
      const conv = new URL(request.url).searchParams.get("conversationId") ??
        "";
      try {
        const g = getStageGlobals();
        return jsonResponse({
          state: g.scenesEnabled ? getStageState(conv || undefined) : {
            scene: null,
            variation: null,
            lighting: null,
          },
          scenesEnabled: g.scenesEnabled,
          chatGlassBlur: g.chatGlassBlur,
          chatGlassTint: g.chatGlassTint,
        });
      } catch {
        // Store not up (early boot) — an empty stage, never an error.
        return jsonResponse({
          state: { scene: null, variation: null, lighting: null },
          scenesEnabled: false,
          chatGlassBlur: DEFAULT_CHAT_GLASS_BLUR,
          chatGlassTint: DEFAULT_CHAT_GLASS_TINT,
        });
      }
    }

    // POST /api/stage/settings — { chatGlassBlur?, chatGlassTint?,
    // imageGeneratorId?, imageGenInstructions?, customLights? } set the
    // stage display settings (overlay — absent fields keep their values;
    // dials clamped, custom lights validated + capped server-side).
    if (method === "POST" && path === "/api/stage/settings") {
      const body = (await request.json()) as {
        chatGlassBlur?: number;
        chatGlassTint?: number;
        imageGeneratorId?: string | null;
        imageGenInstructions?: string;
        customLights?: unknown;
      };
      const settings = await setStageDials({
        chatGlassBlur: body.chatGlassBlur === undefined
          ? undefined
          : Number(body.chatGlassBlur),
        chatGlassTint: body.chatGlassTint === undefined
          ? undefined
          : Number(body.chatGlassTint),
        imageGeneratorId: body.imageGeneratorId,
        imageGenInstructions: body.imageGenInstructions,
        customLights: body.customLights,
      });
      return jsonResponse({ settings });
    }

    // GET /api/stage/scenes — the scene library (settings UI).
    if (method === "GET" && path === "/api/stage/scenes") {
      return jsonResponse({ scenes: getScenes() });
    }

    // POST /api/stage/scenes — create a scene { name } (manifest only;
    // images land via the upload routes — the look-create pattern).
    if (method === "POST" && path === "/api/stage/scenes") {
      const body = (await request.json()) as { name?: string };
      const bad = (message: string) =>
        new Response(JSON.stringify({ error: message }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      const rawName = (body.name ?? "").trim();
      const key = sceneKeyFor(rawName);
      if (!key) return bad("A scene name is required");
      if (getScenes().some((s) => s.key === key)) {
        return bad("A scene with that name already exists");
      }
      await writeSceneManifest(this.config.dataRoot, key, { name: rawName });
      await scanScenes(this.config.dataRoot);
      return jsonResponse({ key });
    }

    // POST /api/stage/scenes/import — install a scene pack (a zip of a
    // scene directory). Always a NEW scene: a name collision suffixes
    // the key — import never overwrites a scene the user has customized.
    if (method === "POST" && path === "/api/stage/scenes/import") {
      const upload = await readPackUpload(request);
      if ("error" in upload) return jsonError(upload.error);
      const result = await importScenePack(this.config.dataRoot, upload.bytes, {
        existingKeys: new Set(getScenes().map((s) => s.key)),
        knownLightIds: new Set(allLightIds()),
      });
      if ("error" in result) return jsonError(result.error);
      getBroadcaster().broadcastEvent(
        "scene_changed",
        { conversationId: null },
        null,
      );
      return jsonResponse(result);
    }

    // GET /api/stage/scenes/:key/export — the scene pack download
    // (scene.json + images zipped; the sharing path).
    {
      const exportMatch = path.match(
        /^\/api\/stage\/scenes\/([a-z0-9-]+)\/export$/,
      );
      if (method === "GET" && exportMatch) {
        const pack = await exportScenePack(
          this.config.dataRoot,
          exportMatch[1],
        );
        if (!pack) return new Response("Not Found", { status: 404 });
        return new Response(pack.bytes.buffer as ArrayBuffer, {
          headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${pack.filename}"`,
          },
        });
      }
    }

    // PATCH /api/stage/scenes/:key — manifest edits. OVERLAY, never
    // replace: absent fields keep their manifest values (the flux
    // fragment-save lesson — a partial save must not wipe what the form
    // didn't render). Images are file-driven (the upload routes own
    // manifest.image / variation image fields).
    {
      const scenePatchMatch = path.match(
        /^\/api\/stage\/scenes\/([a-z0-9-]+)$/,
      );
      if (method === "PATCH" && scenePatchMatch) {
        const key = scenePatchMatch[1];
        const manifest = await readSceneManifest(this.config.dataRoot, key);
        if (!manifest) return new Response("Not Found", { status: 404 });
        const body = (await request.json()) as {
          name?: string;
          description?: string | null;
          detail?: string | null;
          defaultVariation?: string | null;
          lighting?: string | null;
          drift?: boolean | null;
          variations?: Record<
            string,
            {
              description?: string | null;
              detail?: string | null;
              lighting?: string | null;
            } | null
          >;
        };
        if (typeof body.name === "string" && body.name.trim()) {
          manifest.name = body.name.trim();
        }
        if (body.description !== undefined) {
          manifest.description =
            typeof body.description === "string" && body.description.trim()
              ? body.description.trim()
              : undefined;
        }
        if (body.detail !== undefined) {
          manifest.detail =
            typeof body.detail === "string" && body.detail.trim()
              ? body.detail.trim()
              : undefined;
        }
        if (body.defaultVariation !== undefined) {
          manifest.defaultVariation =
            typeof body.defaultVariation === "string" &&
              body.defaultVariation.trim()
              ? body.defaultVariation.trim()
              : undefined;
        }
        if (body.lighting !== undefined) {
          // Any lighting slug — builtin preset or custom light id.
          manifest.lighting = typeof body.lighting === "string" &&
              /^[a-z0-9-]+$/.test(body.lighting.trim())
            ? body.lighting.trim()
            : undefined;
        }
        if (body.drift !== undefined) {
          manifest.drift = body.drift === true ? true : undefined;
        }
        if (body.variations && typeof body.variations === "object") {
          const vars = { ...(manifest.variations ?? {}) };
          for (const [vKey, patch] of Object.entries(body.variations)) {
            if (!/^[a-z0-9-]+$/.test(vKey)) continue;
            if (patch === null) {
              delete vars[vKey];
              continue;
            }
            const cur = { ...(vars[vKey] ?? {}) };
            if (patch.description !== undefined) {
              cur.description = typeof patch.description === "string" &&
                  patch.description.trim()
                ? patch.description.trim()
                : undefined;
            }
            if (patch.detail !== undefined) {
              cur.detail = typeof patch.detail === "string" &&
                  patch.detail.trim()
                ? patch.detail.trim()
                : undefined;
            }
            if (patch.lighting !== undefined) {
              cur.lighting = typeof patch.lighting === "string" &&
                  /^[a-z0-9-]+$/.test(patch.lighting.trim())
                ? patch.lighting.trim()
                : undefined;
            }
            vars[vKey] = cur;
          }
          manifest.variations = Object.keys(vars).length ? vars : undefined;
        }
        await writeSceneManifest(this.config.dataRoot, key, manifest);
        await scanScenes(this.config.dataRoot);
        getBroadcaster().broadcastEvent(
          "scene_changed",
          { conversationId: null },
          null,
        );
        return jsonResponse({
          scene: await getScene(this.config.dataRoot, key),
        });
      }

      // DELETE /api/stage/scenes/:key — the directory dies with it,
      // staged conversations fall back (mappings purged in the store).
      if (method === "DELETE" && scenePatchMatch) {
        const ok = await deleteSceneWithFallback(scenePatchMatch[1]);
        if (!ok) return new Response("Not Found", { status: 404 });
        await scanScenes(this.config.dataRoot);
        getBroadcaster().broadcastEvent(
          "scene_changed",
          { conversationId: null },
          null,
        );
        return jsonResponse({ ok: true });
      }
    }

    // POST /api/stage/scenes/:key/image — the scene's base image (one
    // base per scene; an upload replaces the previous base file).
    {
      const baseImageMatch = path.match(
        /^\/api\/stage\/scenes\/([a-z0-9-]+)\/image$/,
      );
      if (method === "POST" && baseImageMatch) {
        const key = baseImageMatch[1];
        const upload = await readImageUpload(request);
        if ("error" in upload) return jsonError(upload.error);
        const dir = sceneDir(this.config.dataRoot, key);
        await Deno.mkdir(dir, { recursive: true });
        const name = baseImageName(upload.ext);
        // Drop other base.* files — one base per scene.
        for await (const entry of Deno.readDir(dir)) {
          if (
            entry.isFile && entry.name.startsWith("base.") &&
            entry.name !== name
          ) {
            await Deno.remove(join(dir, entry.name));
          }
        }
        await Deno.writeFile(join(dir, name), upload.bytes);
        const manifest = (await readSceneManifest(this.config.dataRoot, key)) ??
          { name: key };
        manifest.image = name;
        await writeSceneManifest(this.config.dataRoot, key, manifest);
        await scanScenes(this.config.dataRoot);
        getBroadcaster().broadcastEvent(
          "scene_changed",
          { conversationId: null },
          null,
        );
        return jsonResponse({
          scene: await getScene(this.config.dataRoot, key),
        });
      }
    }

    // POST /api/stage/scenes/:key/variations/:vkey/image — a variation's
    // image; the variation is born here if it doesn't exist yet.
    {
      const varImageMatch = path.match(
        /^\/api\/stage\/scenes\/([a-z0-9-]+)\/variations\/([a-z0-9-]+)\/image$/,
      );
      if (method === "POST" && varImageMatch) {
        const [, key, vKey] = varImageMatch;
        const upload = await readImageUpload(request);
        if ("error" in upload) return jsonError(upload.error);
        const manifest = await readSceneManifest(this.config.dataRoot, key);
        if (!manifest) return new Response("Not Found", { status: 404 });
        const dir = sceneDir(this.config.dataRoot, key);
        await Deno.mkdir(dir, { recursive: true });
        const name = variationImageName(vKey, upload.ext);
        // Drop this variation's other files (one image per variation).
        for await (const entry of Deno.readDir(dir)) {
          if (
            entry.isFile && entry.name.startsWith(`var-${vKey}.`) &&
            entry.name !== name
          ) {
            await Deno.remove(join(dir, entry.name));
          }
        }
        await Deno.writeFile(join(dir, name), upload.bytes);
        const variations = { ...(manifest.variations ?? {}) };
        variations[vKey] = { ...(variations[vKey] ?? {}), image: name };
        manifest.variations = variations;
        await writeSceneManifest(this.config.dataRoot, key, manifest);
        await scanScenes(this.config.dataRoot);
        getBroadcaster().broadcastEvent(
          "scene_changed",
          { conversationId: null },
          null,
        );
        return jsonResponse({
          scene: await getScene(this.config.dataRoot, key),
        });
      }
    }

    // DELETE /api/stage/scenes/:key/variations/:vkey — the manifest entry
    // AND its image files die together (files are the upload routes'
    // business; a manifest-only PATCH would orphan them on disk).
    {
      const varDeleteMatch = path.match(
        /^\/api\/stage\/scenes\/([a-z0-9-]+)\/variations\/([a-z0-9-]+)$/,
      );
      if (method === "DELETE" && varDeleteMatch) {
        const [, key, vKey] = varDeleteMatch;
        const manifest = await readSceneManifest(this.config.dataRoot, key);
        if (!manifest) return new Response("Not Found", { status: 404 });
        if (manifest.variations?.[vKey]) {
          const { [vKey]: _drop, ...rest } = manifest.variations;
          manifest.variations = Object.keys(rest).length ? rest : undefined;
          if (manifest.defaultVariation === vKey) {
            manifest.defaultVariation = undefined;
          }
          const dir = sceneDir(this.config.dataRoot, key);
          try {
            for await (const entry of Deno.readDir(dir)) {
              if (entry.isFile && entry.name.startsWith(`var-${vKey}.`)) {
                await Deno.remove(join(dir, entry.name));
              }
            }
          } catch { /* directory gone */ }
          await writeSceneManifest(this.config.dataRoot, key, manifest);
          await scanScenes(this.config.dataRoot);
          getBroadcaster().broadcastEvent(
            "scene_changed",
            { conversationId: null },
            null,
          );
        }
        return jsonResponse({ ok: true });
      }
    }

    // POST /api/avatar/look — the wardrobe route (user surface: the
    // DEFAULT look). { name, source } creates a look (born wearing the
    // shared animation pool); { name } alone sets it as the default.
    if (method === "POST" && path === "/api/avatar/look") {
      const body = (await request.json()) as {
        name?: string;
        source?: string;
      };
      const bad = (message: string) =>
        new Response(JSON.stringify({ error: message }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      const rawName = (body.name ?? "").trim();
      const key = rawName.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(
        /^-+|-+$/g,
        "",
      );
      if (!key) return bad("A look name is required");
      const looks = await scanLooks(this.config.dataRoot);
      const existing = looks.find((l) => l.key === key);
      if (body.source !== undefined) {
        // Any well-formed source id — built-ins or out-of-tree ids a
        // plugin declares (its renderer registers the same id).
        if (
          typeof body.source !== "string" ||
          !/^[a-z0-9][a-z0-9-]*$/.test(body.source)
        ) {
          return bad(
            "source must be a lowercase slug (image, sprites, vrm, or a plugin-declared source id)",
          );
        }
        if (existing) return bad("A look with that name already exists");
        await writeLookManifest(this.config.dataRoot, key, {
          name: rawName,
          source: body.source as AvatarSource,
        });
        // Creating does NOT steal the default — the caller lands in the
        // new look's edit view and tags "everyday default" explicitly.
        await scanLooks(this.config.dataRoot);
        return jsonResponse({ key, settings: getAvatarSettings() });
      } else if (!existing) {
        return bad("No look with that name exists");
      }
      const next = await setDefaultLook(key);
      if (!next) return bad("No look with that name exists");
      return jsonResponse({ key, settings: getAvatarSettings() });
    }

    // PATCH /api/avatar/look/:key — rename a look (display name only;
    // the directory slug is immutable).
    const lookPatchMatch = path.match(/^\/api\/avatar\/look\/([a-z0-9-]+)$/);
    if (method === "PATCH" && lookPatchMatch) {
      const key = lookPatchMatch[1];
      const body = (await request.json()) as {
        name?: string;
        description?: string;
        emoteTrigger?: string | null;
        emoteWindowLoops?: number | null;
        emoteWindowSeconds?: number | null;
        vrmZoom?: number;
        vrmBrightness?: number;
        spriteZoom?: number;
      };
      const look = await getLook(this.config.dataRoot, key);
      if (!look) return new Response("Not Found", { status: 404 });
      // Name optional on partial updates (live sliders PATCH without
      // one); the current name stands unless a new one is sent.
      const name = (body.name ?? "").trim() || look.name;
      if (!name) {
        return new Response(
          JSON.stringify({ error: "A new name is required" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      const numOrNull = (
        v: number | null | undefined,
        inherit: number | null,
      ): number | undefined =>
        v === undefined ? (inherit ?? undefined) : (v === null ? undefined : v);
      const clamped = (v: number): number => Math.min(Math.max(v, 0.5), 3);
      await writeLookManifest(this.config.dataRoot, key, {
        name,
        source: look.source,
        description: body.description !== undefined
          ? (body.description.trim() || undefined)
          : (look.description ?? undefined),
        emoteTrigger: body.emoteTrigger === undefined
          ? (look.emoteTrigger ?? undefined)
          : body.emoteTrigger === null ||
              body.emoteTrigger === "" ||
              !["speech", "messages", "never"].includes(body.emoteTrigger)
          ? undefined
          : (body.emoteTrigger as "speech" | "messages" | "never"),
        emoteWindowLoops: numOrNull(
          body.emoteWindowLoops,
          look.emoteWindowLoops,
        ),
        emoteWindowSeconds: numOrNull(
          body.emoteWindowSeconds,
          look.emoteWindowSeconds,
        ),
        vrmZoom: typeof body.vrmZoom === "number" && isFinite(body.vrmZoom)
          ? clamped(body.vrmZoom)
          : look.vrmZoom,
        vrmBrightness:
          typeof body.vrmBrightness === "number" && isFinite(body.vrmBrightness)
            ? clamped(body.vrmBrightness)
            : look.vrmBrightness,
        spriteZoom: typeof body.spriteZoom === "number" &&
            isFinite(body.spriteZoom)
          ? clamped(body.spriteZoom)
          : look.spriteZoom,
      });
      await scanLooks(this.config.dataRoot);
      // Manifest edits change composed settings — tell live surfaces
      // (other tabs, the entity's own surface) like the store does.
      getBroadcaster().broadcastEvent(
        "avatar_settings_changed",
        { conversationId: null },
        null,
      );
      return jsonResponse({ settings: getAvatarSettings() });
    }

    // DELETE /api/avatar/look/:key — remove a look. The directory dies
    // with it; its files were its own. Conversations wearing it fall
    // back to the default (mappings purged). Deleting the DEFAULT look
    // promotes the first remaining look to default; deleting the last
    // look empties the wardrobe (a supported state — compose falls back
    // to an empty image look and the fragment prompts to create one).
    const lookDeleteMatch = path.match(/^\/api\/avatar\/look\/([a-z0-9-]+)$/);
    if (method === "DELETE" && lookDeleteMatch) {
      const deleted = await deleteLookWithPromotion(
        this.config.dataRoot,
        lookDeleteMatch[1],
      );
      if (!deleted) return new Response("Not Found", { status: 404 });
      return jsonResponse({ settings: getAvatarSettings() });
    }

    // POST/DELETE /api/avatar/look/:key/anchor — the look's snapshot
    // reference (an anchor.<ext> file; NOT a scan asset, rendering never
    // reads it, so no cache invalidation or settings broadcast).
    {
      const anchorMatch = path.match(
        /^\/api\/avatar\/look\/([a-z0-9-]+)\/anchor$/,
      );
      if (anchorMatch && method === "POST") {
        const key = anchorMatch[1];
        const look = await getLook(this.config.dataRoot, key);
        if (!look) return new Response("Not Found", { status: 404 });
        const upload = await readImageUpload(request);
        if ("error" in upload) return jsonError(upload.error);
        const dir = lookDir(this.config.dataRoot, key);
        await Deno.mkdir(dir, { recursive: true });
        const name = `anchor.${upload.ext}`;
        // One anchor per look (an upload replaces the previous file).
        try {
          for await (const entry of Deno.readDir(dir)) {
            if (
              entry.isFile && /^anchor\./i.test(entry.name) &&
              entry.name.toLowerCase() !== name
            ) {
              await Deno.remove(join(dir, entry.name));
            }
          }
        } catch { /* fresh dir */ }
        await Deno.writeFile(join(dir, name), upload.bytes);
        return jsonResponse({ ok: true, anchor: name });
      }
      if (anchorMatch && method === "DELETE") {
        const dir = lookDir(this.config.dataRoot, anchorMatch[1]);
        const existing = await findLookAnchor(
          this.config.dataRoot,
          anchorMatch[1],
        );
        if (existing) await Deno.remove(join(dir, existing));
        return jsonResponse({ ok: true });
      }
    }

    // POST /api/avatar/look/:key/rescan — a custom avatar pipeline's plugin
    // has placed a file the host scans for by name: a named action's
    // `sprite-special-<term>.<ext>` picture or `specials/<term>.<bvh|vrma>`
    // clip. Files under any other name are the plugin's to serve and need
    // none of this; these are scan assets, so the look is scanned again and
    // live surfaces are told, as after a manifest edit.
    const lookRescanMatch = path.match(
      /^\/api\/avatar\/look\/([a-z0-9-]+)\/rescan$/,
    );
    if (method === "POST" && lookRescanMatch) {
      const key = lookRescanMatch[1];
      if (!await getLook(this.config.dataRoot, key)) {
        return new Response("Not Found", { status: 404 });
      }
      invalidateLookCache();
      const look = (await scanLooks(this.config.dataRoot)).find((l) =>
        l.key === key
      );
      getBroadcaster().broadcastEvent(
        "avatar_settings_changed",
        { conversationId: null },
        null,
      );
      return jsonResponse({
        specials: Object.keys(look?.specialEmotes ?? {}),
      });
    }

    // GET /api/avatar/animations — the MERGED motion-pool manifest (see
    // listMotionPool): shared clips + the look's overrides. Default: the
    // WORN look's (the requesting conversation's when dressed, else the
    // default's). ?look=<key> pins a look; ?pool=shared pins the plain
    // shared library (the hub).
    if (method === "GET" && path === "/api/avatar/animations") {
      const params = new URL(request.url).searchParams;
      if (params.get("pool") === "shared") {
        return jsonResponse(
          await listMotionPool(this.config.dataRoot, "shared"),
        );
      }
      const lookParam = params.get("look");
      const conversationId = lookParam
        ? undefined
        : params.get("conversationId") ?? undefined;
      const lookKey = lookParam ?? getWornLookKey(conversationId || undefined);
      return jsonResponse(await listMotionPool(this.config.dataRoot, lookKey));
    }

    // POST /api/avatar/animations — batch-upload motion clips (.bvh /
    // .vrma). Targets: `pool=shared` (the hub's shared library) or the
    // look's OWN override layer (`pool=own` or default — same-named
    // files override the shared pool, new names add to it; the dir is
    // created when absent). Replacing an existing file is allowed — the
    // manifest's mtime ?v= busts client caches. Broadcasts
    // avatar_settings_changed so live panes refetch.
    if (method === "POST" && path === "/api/avatar/animations") {
      const bad = (message: string) =>
        new Response(JSON.stringify({ error: message }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      let files: File[] = [];
      let lookField: string | null = null;
      let poolField: string | null = null;
      try {
        const formData = await request.formData();
        files = [...formData.getAll("files"), ...formData.getAll("file")]
          .filter((f): f is File => f instanceof File && f.size > 0);
        const lf = formData.get("look");
        if (typeof lf === "string" && lf.length > 0) lookField = lf;
        const pf = formData.get("pool");
        if (typeof pf === "string" && pf.length > 0) poolField = pf;
      } catch {
        return bad("Invalid upload");
      }
      if (!files.length) return bad("No files provided");
      if (files.length > 40) return bad("Batch limit is 40 files");
      const looks = await scanLooks(this.config.dataRoot);
      const lookKey = lookField ?? getAvatarSettings().defaultLook;
      const dir = poolField === "shared"
        ? sharedAnimationsDir(this.config.dataRoot)
        : lookAnimationsDir(this.config.dataRoot, lookKey);
      const listKey = poolField === "shared" ? "shared" : lookKey;
      if (poolField !== "shared" && !looks.some((l) => l.key === lookKey)) {
        return bad("Unknown look");
      }
      await Deno.mkdir(dir, { recursive: true });
      const saved: string[] = [];
      const skipped: Array<{ file: string; reason: string }> = [];
      for (const f of files) {
        const name = sanitizeMotionFilename(f.name);
        if (!name) {
          skipped.push({
            file: f.name,
            reason: "unsupported type (.bvh / .vrma)",
          });
          continue;
        }
        if (f.size > 24 * 1024 * 1024) {
          skipped.push({ file: f.name, reason: "exceeds 24 MB" });
          continue;
        }
        await Deno.writeFile(
          join(dir, name),
          new Uint8Array(await f.arrayBuffer()),
        );
        saved.push(name);
      }
      // An override layer coming into existence changes the look's scan
      // state (hasOwnAnimations) — drop the cache, re-warm.
      if (poolField !== "shared") {
        invalidateLookCache();
        await scanLooks(this.config.dataRoot);
      }
      if (saved.length) {
        getBroadcaster().broadcastEvent(
          "avatar_settings_changed",
          { conversationId: null },
          null,
        );
      }
      return jsonResponse({
        ok: true,
        saved,
        skipped,
        ...(await listMotionPool(this.config.dataRoot, listKey)),
      });
    }

    // DELETE /api/avatar/animations/:file — remove a clip. Targets match
    // POST: `pool=shared` for the shared library, else the look's own
    // override layer.
    const animDeleteMatch = path.match(
      /^\/api\/avatar\/animations\/([A-Za-z0-9._-]+)$/,
    );
    if (method === "DELETE" && animDeleteMatch) {
      const filename = animDeleteMatch[1];
      if (filename.includes("..")) {
        return new Response("Forbidden", { status: 403 });
      }
      const params = new URL(request.url).searchParams;
      const lookKey = params.get("look") ?? getAvatarSettings().defaultLook;
      const dir = params.get("pool") === "shared"
        ? sharedAnimationsDir(this.config.dataRoot)
        : lookAnimationsDir(this.config.dataRoot, lookKey);
      try {
        await Deno.remove(join(dir, filename));
      } catch {
        return new Response("Not found", { status: 404 });
      }
      getBroadcaster().broadcastEvent(
        "avatar_settings_changed",
        { conversationId: null },
        null,
      );
      return jsonResponse({ ok: true });
    }

    // DELETE /api/avatar/look/:key/anim-pool — remove ALL of the look's
    // override-layer clips (its animations/ dir dies with them; the look
    // keeps reading the shared pool, which it never stopped reading).
    const animPoolMatch = path.match(
      /^\/api\/avatar\/look\/([a-z0-9-]+)\/anim-pool$/,
    );
    if (method === "DELETE" && animPoolMatch) {
      const key = animPoolMatch[1];
      const looks = await scanLooks(this.config.dataRoot);
      if (!looks.some((l) => l.key === key)) {
        return new Response("Unknown look", { status: 404 });
      }
      await Deno.remove(
        lookAnimationsDir(this.config.dataRoot, key),
        { recursive: true },
      ).catch(() => {});
      invalidateLookCache();
      await scanLooks(this.config.dataRoot);
      getBroadcaster().broadcastEvent(
        "avatar_settings_changed",
        { conversationId: null },
        null,
      );
      return jsonResponse({ ok: true });
    }

    // GET /api/avatar/mood — the conversation's current mood sample
    // (last entity turn's score; null until the first turn post-boot).
    if (method === "GET" && path === "/api/avatar/mood") {
      const conversationId = new URL(request.url).searchParams.get(
        "conversationId",
      );
      if (!conversationId) {
        return new Response(
          JSON.stringify({ error: "conversationId required" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return jsonResponse({
        mood: getConversationMood(conversationId),
        special: getConversationSpecial(conversationId),
      });
    }

    // GET /api/avatar/mood-sprites — the WORN look's mood sprites (variant
    // lists per term) with their umbrella assignment, plus the full
    // grouped vocabulary. The settings browser configures the DEFAULT look;
    // a conversation view asks with its own conversationId.
    if (method === "GET" && path === "/api/avatar/mood-sprites") {
      const conversationId =
        new URL(request.url).searchParams.get("conversationId") ?? undefined;
      const sprites = Object.entries(
        getAvatarSettings(conversationId || undefined).moodSprites,
      ).map(([term, urls]) => ({ term, urls, umbrella: umbrellaFor(term) }));
      return jsonResponse({ sprites, vocabulary: catalogueByUmbrella() });
    }

    // DELETE /api/avatar/mood-sprite/:term — remove the term's variant
    // files from a look's directory (discovery drops the term). Targets
    // the DEFAULT look unless ?look= names another (the per-look edit
    // view always names its look). The same route shape serves SPECIAL
    // emotes via /api/avatar/special-emote/:term.
    const spriteDeleteMatch = (prefix: string) =>
      path.match(new RegExp(`^/api/avatar/${prefix}/([a-z0-9-]+)$`));
    const moodSpriteDeleteMatch = spriteDeleteMatch("mood-sprite") ??
      spriteDeleteMatch("special-emote");
    if (method === "DELETE" && moodSpriteDeleteMatch) {
      const isSpecial = path.includes("/special-emote/");
      const term = moodSpriteDeleteMatch[1];
      const lookKey = new URL(request.url).searchParams.get("look") ??
        getAvatarSettingsGlobals().defaultLook;
      const target = await getLook(this.config.dataRoot, lookKey);
      const pool = isSpecial ? target?.specialEmotes : target?.moodSprites;
      if (!target || !pool || !(term in pool)) {
        return new Response("Not Found", { status: 404 });
      }
      const lookDirPath = lookDir(this.config.dataRoot, lookKey);
      // Variant files are <stem>.<ext> and <stem>-<n>.<ext>.
      const stem = isSpecial ? `sprite-special-${term}` : `sprite-mood-${term}`;
      try {
        for await (const entry of Deno.readDir(lookDirPath)) {
          if (
            entry.isFile &&
            (entry.name.startsWith(`${stem}.`) ||
              entry.name.startsWith(`${stem}-`))
          ) {
            await Deno.remove(join(lookDirPath, entry.name)).catch(() => {});
          }
        }
      } catch { /* directory gone */ }
      // Motion specials (3D looks): specials/<term>(-N).<bvh|vrma> — the
      // take regex is exact so "sit" never eats "sit-down".
      if (isSpecial) {
        try {
          const takeRe = new RegExp(`^${term}(-\\d+)?\\.(bvh|vrma)$`, "i");
          for await (
            const entry of Deno.readDir(join(lookDirPath, "specials"))
          ) {
            if (entry.isFile && takeRe.test(entry.name)) {
              await Deno.remove(join(lookDirPath, "specials", entry.name))
                .catch(() => {});
            }
          }
        } catch { /* no specials dir */ }
      }
      invalidateLookCache();
      await scanLooks(this.config.dataRoot);
      return jsonResponse({ settings: getAvatarSettings() });
    }

    // POST /api/avatar/image — upload into a look's directory
    // (.psycheros/avatar/looks/<key>/, served from
    // /avatar-assets/looks/<key>/). Form fields: `file`, `type` =
    // "standin" (default) | "sprite-neutral" | "sprite-speaking" |
    // "sprite-thinking" | "mood", optional `term` (settings-browser mood
    // pick), optional `look` (default: the active look). NO settings
    // mutation — files land, the cache drops, discovery does the rest.
    // A stand-in upload makes the look an image look, a sprite upload
    // makes it a sprite look (the upload re-points the source); a first
    // upload into a not-yet-existing look creates it.
    if (method === "POST" && path === "/api/avatar/image") {
      let file: File | null = null;
      let uploadType = "standin";
      let termField: string | null = null;
      let lookField: string | null = null;
      try {
        const formData = await request.formData();
        file = formData.get("file") as File | null;
        const typeField = formData.get("type");
        if (typeof typeField === "string" && typeField.length > 0) {
          uploadType = typeField;
        }
        const tf = formData.get("term");
        if (typeof tf === "string" && tf.length > 0) termField = tf;
        const lf = formData.get("look");
        if (typeof lf === "string" && lf.length > 0) lookField = lf;
      } catch {
        return new Response(
          JSON.stringify({ error: "Invalid upload" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      const badRequest = (message: string) =>
        new Response(JSON.stringify({ error: message }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      if (!file) return badRequest("No file provided");
      const ext = (file.name.split(".").pop() ?? "").toLowerCase();
      // Motion clips (.bvh/.vrma) ride the special path — a 3D look's
      // named deliberate action (the sprite special's twin).
      const isMotionClip = ext === "bvh" || ext === "vrma";
      if (isMotionClip && uploadType !== "special") {
        return badRequest(
          "Motion clips upload as special emotes (3D looks) or via the animation pools",
        );
      }
      if (isMotionClip) {
        if (file.size > 24 * 1024 * 1024) {
          return badRequest("Clip exceeds 24 MB");
        }
      } else {
        if (!["jpg", "jpeg", "png", "webp"].includes(ext)) {
          return badRequest("Unsupported image type (use jpg, png, or webp)");
        }
        if (file.size > 8 * 1024 * 1024) {
          return badRequest("Image exceeds 8 MB");
        }
      }
      if (
        uploadType !== "standin" && uploadType !== "mood" &&
        uploadType !== "special" && uploadType !== "sprite-neutral"
      ) {
        return badRequest("Unknown upload type");
      }
      let moodTerm: string | null = null;
      let moodVariant: number | null = null;
      let specialTerm: string | null = null;
      let specialVariant: number | null = null;
      if (uploadType === "mood") {
        // A picked term (the settings browser) wins over the filename.
        const picked = termField ? matchEmotionTerm(termField) : null;
        const base = (file.name.split(".").slice(0, -1).join(".") || "")
          .toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(
            /^-+|-+$/g,
            "",
          );
        // A trailing number is a VARIANT SLOT (anger2 / anger-2 → anger,
        // slot 2): the mood picks the lane, the number keeps takes
        // separate — same convention as the animation pool.
        const variantMatch = base.match(/^(.*?)[-]?(\d+)$/);
        const nameForMatch = variantMatch ? variantMatch[1] : base;
        const matched = picked ??
          (nameForMatch ? matchEmotionTerm(nameForMatch) : null);
        if (!matched) {
          return badRequest(
            "Unrecognized mood name — name the file after an emotion (joy, anger, desire, …)",
          );
        }
        moodTerm = matched.term;
        if (variantMatch) moodVariant = parseInt(variantMatch[2]);
      } else if (uploadType === "special") {
        // Special emotes are FREELY named deliberate actions — the name
        // field is the term (slugified), takes by trailing number. Reset
        // words and emotion-catalogue terms are reserved so the entity's
        // exits and moods can never be shadowed.
        const slug = (termField ?? "").toLowerCase().trim().replace(
          /[^a-z0-9]+/g,
          "-",
        ).replace(/^-+|-+$/g, "");
        if (!slug) {
          return badRequest("Special emotes need a name.");
        }
        if (RESET_WORDS.has(slug)) {
          return badRequest("That name is reserved (it means back to rest).");
        }
        if (isExactEmotionTerm(slug)) {
          return badRequest(
            "That name is a mood — upload it as a mood sprite instead.",
          );
        }
        const variantMatch = slug.match(/^(.*?)-(\d+)$/);
        if (variantMatch) {
          specialTerm = variantMatch[1];
          specialVariant = parseInt(variantMatch[2]);
        } else {
          specialTerm = slug;
        }
      }

      // Resolve the target look: the named one when it exists, else the
      // active look. An upload into a look with no directory yet CREATES
      // it — first-run "just upload" keeps working.
      const settings = getAvatarSettings();
      const named = lookField
        ? (await scanLooks(this.config.dataRoot)).find((l) =>
          l.key === lookField
        )
        : null;
      const look = named ??
        (await getLook(this.config.dataRoot, settings.defaultLook));
      const lookKey = look?.key ?? settings.defaultLook;
      const avatarDir = lookDir(this.config.dataRoot, lookKey);

      await Deno.mkdir(avatarDir, { recursive: true });
      const safeExt = ext === "jpeg" ? "jpg" : ext;
      const writeFiles = async (stem: string) => {
        // A re-upload with a different extension shouldn't leave the old
        // slot file lying around — each slot shows exactly one image.
        for (const stale of ["jpg", "png", "webp"]) {
          if (stale !== safeExt) {
            await Deno.remove(join(avatarDir, `${stem}.${stale}`)).catch(
              () => {},
            );
          }
        }
        await Deno.writeFile(
          join(avatarDir, `${stem}.${safeExt}`),
          new Uint8Array(await file.arrayBuffer()),
        );
      };
      if (uploadType === "standin") {
        await writeFiles("stand-in");
        await writeLookManifest(this.config.dataRoot, lookKey, {
          name: look?.name ?? lookKey,
          source: "image",
          description: look?.description ?? undefined,
          vrmZoom: look?.vrmZoom,
          vrmBrightness: look?.vrmBrightness,
        });
      } else if (uploadType === "mood" && moodTerm) {
        const stem = moodVariant === null
          ? `sprite-mood-${moodTerm}`
          : `sprite-mood-${moodTerm}-${moodVariant}`;
        await writeFiles(stem);
      } else if (uploadType === "special" && specialTerm) {
        if (isMotionClip) {
          const stem = specialVariant === null
            ? specialTerm
            : `${specialTerm}-${specialVariant}`;
          const specialsDir = join(avatarDir, "specials");
          await Deno.mkdir(specialsDir, { recursive: true });
          await Deno.writeFile(
            join(specialsDir, `${stem}.${ext}`),
            new Uint8Array(await file.arrayBuffer()),
          );
        } else {
          const stem = specialVariant === null
            ? `sprite-special-${specialTerm}`
            : `sprite-special-${specialTerm}-${specialVariant}`;
          await writeFiles(stem);
        }
      } else {
        await writeFiles("sprite-neutral");
        await writeLookManifest(this.config.dataRoot, lookKey, {
          name: look?.name ?? lookKey,
          source: "sprites",
          description: look?.description ?? undefined,
          emoteTrigger: look?.emoteTrigger ?? undefined,
          emoteWindowLoops: look?.emoteWindowLoops ?? undefined,
          emoteWindowSeconds: look?.emoteWindowSeconds ?? undefined,
          vrmZoom: look?.vrmZoom,
          vrmBrightness: look?.vrmBrightness,
        });
      }
      invalidateLookCache();
      await scanLooks(this.config.dataRoot);
      return jsonResponse({ settings: getAvatarSettings() });
    }

    // POST /api/avatar/model — upload the VRM model (.vrm only, ≤64 MB)
    // into a look's directory. The ORIGINAL filename is kept (sanitized —
    // provenance; the file is the file the author shipped) and replaces
    // any other .vrm in the look: one model per look. Optional `look`
    // field targets a non-active look.
    if (method === "POST" && path === "/api/avatar/model") {
      let file: File | null = null;
      let lookField: string | null = null;
      try {
        const formData = await request.formData();
        file = formData.get("file") as File | null;
        const lf = formData.get("look");
        if (typeof lf === "string" && lf.length > 0) lookField = lf;
      } catch {
        return new Response(
          JSON.stringify({ error: "Invalid upload" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      const badRequest = (message: string) =>
        new Response(JSON.stringify({ error: message }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      if (!file) return badRequest("No file provided");
      const ext = (file.name.split(".").pop() ?? "").toLowerCase();
      if (ext !== "vrm") {
        return badRequest("Only .vrm model files are supported");
      }
      if (file.size > 64 * 1024 * 1024) {
        return badRequest("Model exceeds 64 MB");
      }
      const settings = getAvatarSettings();
      const named = lookField
        ? (await scanLooks(this.config.dataRoot)).find((l) =>
          l.key === lookField
        )
        : null;
      const look = named ??
        (await getLook(this.config.dataRoot, settings.defaultLook));
      const lookKey = look?.key ?? settings.defaultLook;
      const avatarDir = lookDir(this.config.dataRoot, lookKey);
      await Deno.mkdir(avatarDir, { recursive: true });
      const originalStem = (file.name.split(".").slice(0, -1).join(".") || "")
        .toLowerCase().trim().replace(/[^a-z0-9._-]+/g, "-").replace(
          /^-+|-+$/g,
          "",
        ) || "model";
      const filename = `${originalStem}.vrm`;
      // One model per look: remove the OTHER .vrm files, then land.
      try {
        for await (const entry of Deno.readDir(avatarDir)) {
          if (
            entry.isFile && entry.name.toLowerCase().endsWith(".vrm") &&
            entry.name !== filename
          ) {
            await Deno.remove(join(avatarDir, entry.name)).catch(() => {});
          }
        }
      } catch { /* fresh dir */ }
      await Deno.writeFile(
        join(avatarDir, filename),
        new Uint8Array(await file.arrayBuffer()),
      );
      await writeLookManifest(this.config.dataRoot, lookKey, {
        name: look?.name ?? lookKey,
        source: "vrm",
        description: look?.description ?? undefined,
        vrmZoom: look?.vrmZoom,
        vrmBrightness: look?.vrmBrightness,
      });
      invalidateLookCache();
      await scanLooks(this.config.dataRoot);
      return jsonResponse({ settings: getAvatarSettings() });
    }

    if (method === "POST" && path === "/api/flux/start") {
      // Conversation-hosted consciousness: an optional { conversationId }
      // binds the Ego's dialogue to that conversation for this run.
      // Absent/empty body → legacy mode (Flux Space).
      let conversationId: string | undefined;
      try {
        const body = await request.json() as { conversationId?: string };
        if (body?.conversationId?.trim()) {
          conversationId = body.conversationId.trim();
        }
      } catch {
        // No body / not JSON — legacy start.
      }
      return jsonResponse(await this.startFlux(conversationId ?? null));
    }

    if (method === "POST" && path === "/api/flux/pause") {
      return jsonResponse(this.pauseFlux());
    }

    if (method === "POST" && path === "/api/flux/stop") {
      return jsonResponse(this.stopFlux());
    }

    if (method === "POST" && path === "/api/flux/restart") {
      return jsonResponse(await this.restartFlux());
    }

    if (method === "GET" && path === "/api/flux/entries") {
      if (!this.fluxManager) return fluxDisabled();
      const url = new URL(request.url);
      const since = url.searchParams.get("since");
      const limit = parseInt(url.searchParams.get("limit") ?? "50", 10);
      const entries = since
        ? this.fluxManager.getEntriesSince(since)
        : this.fluxManager.getRecentEntries(limit);
      return jsonResponse(entries);
    }

    // POST /api/flux/debug-promote — DEBUG: artificially promote a
    // noticing/musing/reverie line to test where
    // Ego wakes land. Routes a synthetic line through the REAL promotion
    // path: timeline entry with the module's tint + the universal wake
    // door (interior, satiation applies). Remove when the tuning
    // conversation lands.
    if (method === "POST" && path === "/api/flux/debug-promote") {
      if (!this.fluxManager) return fluxDisabled();
      const body = await request.json() as {
        source?: "musing" | "reverie" | "noticing";
        content?: string;
      };
      const source = body.source ?? "musing";
      const content = body.content?.trim() ||
        "A quiet line for testing: something brushed against my attention and I want to say it out loud.";
      const result = await this.fluxManager.debugPromote(source, content);
      return jsonResponse(result);
    }

    if (method === "POST" && path === "/api/flux/message") {
      if (!this.fluxManager) return fluxDisabled();
      const body = (await request.json()) as { content: string };
      if (!body.content?.trim()) {
        return new Response("Empty content", { status: 400 });
      }
      this.fluxManager.postUserMessage(body.content);
      return jsonResponse({ ok: true });
    }

    // POST /api/flux/session/edit — edit one session entry's content.
    // The malformed-timestamp cleanup path: pause flux, fix the words,
    // resume. Only content changes; id/kind/timestamp are immutable.
    if (method === "POST" && path === "/api/flux/session/edit") {
      const session = getFluxSession();
      if (!session) return fluxDisabled();
      const body = (await request.json()) as { id: string; content: string };
      if (!body.id || typeof body.content !== "string") {
        return new Response("id and content required", { status: 400 });
      }
      const updated = session.editEntry(body.id, body.content);
      if (!updated) return new Response("Entry not found", { status: 404 });
      return jsonResponse(updated);
    }

    // GET /api/flux/session — the Ego session log (for the edit UI).
    if (method === "GET" && path === "/api/flux/session") {
      const session = getFluxSession();
      if (!session) return fluxDisabled();
      // The session lazy-loads on first generate; the API must not read
      // an unloaded log (returned only this-process entries — compaction
      // briefings went missing from the timeline exactly this way).
      await session.load();
      // Storage alignment: DIALOGUE comes from the messages table (the
      // record); ambient from durable. Merge by timestamp; the disjoint
      // sets make de-dup unnecessary. The dialogue conversation is the
      // live HOST (conversation-hosted consciousness) — the resolved
      // Flux Space in legacy mode.
      const dialogue = getHostDialogueRows(this.db, 60);
      return jsonResponse([...dialogue, ...session.getEntries()]);
    }

    // POST /api/flux/clear — clear the Flux Space workspace for a fresh
    // start. Wipes: tier-1 observations, tier-2 durable entries +
    // promoted observations, texture summaries. The Ego model's
    // dialogue history and Mood Organ state are preserved — only the
    // sensory/ambient layer resets.
    if (method === "POST" && path === "/api/flux/clear") {
      if (!this.fluxManager) return fluxDisabled();
      this.fluxManager.clearWorkspace();
      return jsonResponse({ ok: true, message: "workspace cleared" });
    }

    // ===================================================================
    // Workspace routes (sub-agent OpenCode sessions)
    // ===================================================================

    // GET /api/workspace/status — capabilities + active session count
    if (method === "GET" && path === "/api/workspace/status") {
      return await this.handleWorkspaceStatus();
    }

    // GET /api/workspace/sessions — list sessions (default: active only)
    if (method === "GET" && path === "/api/workspace/sessions") {
      return await this.handleWorkspaceListSessions();
    }

    // POST /api/workspace/settings - Save workspace settings
    if (method === "POST" && path === "/api/workspace/settings") {
      return await this.handleSaveWorkspaceSettings(request);
    }

    // GET /api/workspace/sessions/:id — get one session
    const wsSessionMatch = path.match(/^\/api\/workspace\/sessions\/([^/]+)$/);
    if (method === "GET" && wsSessionMatch) {
      return await this.handleWorkspaceGetSession(wsSessionMatch[1]);
    }

    // POST /api/workspace/sessions/:id/respond — respond to query-back
    const wsRespondMatch = path.match(
      /^\/api\/workspace\/sessions\/([^/]+)\/respond$/,
    );
    if (method === "POST" && wsRespondMatch) {
      return await this.handleWorkspaceRespond(wsRespondMatch[1], request);
    }

    // POST /api/workspace/queries/:id/suspend — toast idle timer fired.
    // Resolves the blocked ask_origin_conversation / ask_user tool call so
    // OpenCode / entity can end its turn, then marks the session suspended.
    // Query stays pending so the user can still answer from the workspace list.
    const wsSuspendQueryMatch = path.match(
      /^\/api\/workspace\/queries\/([^/]+)\/suspend$/,
    );
    if (method === "POST" && wsSuspendQueryMatch) {
      return await this.handleWorkspaceSuspendQuery(wsSuspendQueryMatch[1]);
    }

    // POST /api/workspace/sessions/:id/cancel — user killswitch
    const wsCancelMatch = path.match(
      /^\/api\/workspace\/sessions\/([^/]+)\/cancel$/,
    );
    if (method === "POST" && wsCancelMatch) {
      return this.handleWorkspaceCancel(wsCancelMatch[1]);
    }

    // POST /api/workspace/sessions/:id/pin — toggle retention exemption.
    // Body: {"pinned": boolean} (default true).
    const wsPinMatch = path.match(
      /^\/api\/workspace\/sessions\/([^/]+)\/pin$/,
    );
    if (method === "POST" && wsPinMatch) {
      let pinned = true;
      try {
        const body = await request.json() as { pinned?: boolean };
        if (typeof body.pinned === "boolean") pinned = body.pinned;
      } catch {
        // No/invalid body — default pin=true.
      }
      const session = this.db.getWorkspaceSession(wsPinMatch[1]);
      if (!session) {
        return workspaceJsonResponse(
          { ok: false, error: "Session not found" },
          404,
        );
      }
      this.db.setWorkspaceSessionPinned(session.id, pinned);
      return workspaceJsonResponse({ ok: true, pinned });
    }

    // POST /api/workspace/approvals/:id/approve — approve a pending write
    const wsApprovalMatch = path.match(
      /^\/api\/workspace\/approvals\/([^/]+)\/(approve|deny)$/,
    );
    if (method === "POST" && wsApprovalMatch) {
      return await this.handleWorkspaceApprovalDecision(
        wsApprovalMatch[1],
        wsApprovalMatch[2] === "approve",
        request,
      );
    }

    // GET /api/workspace/approvals — list pending approvals (for UI polling fallback)
    if (method === "GET" && path === "/api/workspace/approvals") {
      return this.handleWorkspaceListApprovals();
    }

    // GET /api/workspace/queries — list pending query-back questions.
    if (method === "GET" && path === "/api/workspace/queries") {
      return this.handleWorkspaceListQueries();
    }

    // POST /api/workspace/debug/test-open — debug endpoint to spawn a workspace
    // session directly without going through the entity/LLM. Body: {goal, context?, mode?}.
    // Useful for testing the workspace plumbing in isolation. Not part of the
    // public API surface — guarded by checking that the request came from localhost.
    if (method === "POST" && path === "/api/workspace/debug/test-open") {
      return await this.handleWorkspaceDebugTestOpen(request);
    }

    // POST /api/workspace/mcp/:sessionId — MCP JSON-RPC endpoint
    const wsMcpMatch = path.match(/^\/api\/workspace\/mcp\/([^/]+)$/);
    if (wsMcpMatch) {
      return await this.handleWorkspaceMcp(wsMcpMatch[1], request);
    }

    // POST /api/device/command - Send command to BLE device via bridge
    if (method === "POST" && path === "/api/device/command") {
      return handleDeviceCommand(ctx, request);
    }

    // GET /api/device/stream - WebSocket endpoint for entity-plexus wearable streaming
    if (method === "GET" && path === "/api/device/stream") {
      return handleWearableStream(ctx, request);
    }

    // POST /api/device/data - HTTP fallback for entity-plexus wearable data
    if (method === "POST" && path === "/api/device/data") {
      return await handleWearableData(ctx, request);
    }

    // /api/ingest routes — same handlers, aliased for reverse-proxy bearer-auth gating
    // The auth proxy is configured to only allow client_credentials tokens on /api/ingest
    if (method === "POST" && path === "/api/ingest") {
      return await handleWearableData(ctx, request);
    }
    if (method === "GET" && path === "/api/ingest/stream") {
      return handleWearableStream(ctx, request);
    }

    // GET /api/ble-settings - BLE device bridge settings
    if (method === "GET" && path === "/api/ble-settings") {
      return handleGetBLESettings(ctx);
    }

    // POST /api/ble-settings - Save BLE device bridge settings
    if (method === "POST" && path === "/api/ble-settings") {
      return await handleSaveBLESettings(ctx, request);
    }

    // GET /api/ble-status - Currently connected BLE device IDs (for live polling)
    if (method === "GET" && path === "/api/ble-status") {
      return handleGetBLEStatus(ctx);
    }

    // Event Rules CRUD
    if (method === "GET" && path === "/api/event-rules") {
      return handleGetEventRules(ctx);
    }
    if (method === "POST" && path === "/api/event-rules") {
      return await handleCreateEventRule(ctx, request);
    }
    const eventRuleIdMatch = path.match(/^\/api\/event-rules\/([^/]+)$/);
    if (eventRuleIdMatch) {
      const ruleId = eventRuleIdMatch[1];
      if (method === "PUT") {
        return await handleUpdateEventRule(ctx, request, ruleId);
      }
      if (method === "DELETE") return await handleDeleteEventRule(ctx, ruleId);
    }

    if (method === "GET" && path === "/api/plugins") {
      return Response.json(await this.getPluginStatuses());
    }

    // ===== External MCP servers (the entity as client) =====

    if (method === "GET" && path === "/api/mcp-servers") {
      return await handleGetMcpServers(ctx);
    }

    if (method === "POST" && path === "/api/mcp-servers") {
      return await handleSaveMcpServers(ctx, request);
    }

    if (method === "POST" && path === "/api/mcp-servers/test") {
      return await handleTestMcpServer(ctx, request);
    }

    if (method === "POST" && path === "/api/mcp-servers/reconnect") {
      return await handleReconnectMcpServer(ctx, request);
    }

    if (method === "POST" && path === "/api/plugin-manager/inspect-zip") {
      return await handleInspectPluginZip(this.pluginInstaller, request);
    }

    if (method === "POST" && path === "/api/plugin-manager/inspect-git") {
      return await handleInspectPluginGit(this.pluginInstaller, request);
    }

    if (method === "POST" && path === "/api/plugin-manager/install-draft") {
      return await handleInstallPluginDraft(this.pluginInstaller, request);
    }

    const pluginManagerRemoveMatch = path.match(
      /^\/api\/plugin-manager\/plugins\/([^/]+)$/,
    );
    if (method === "DELETE" && pluginManagerRemoveMatch) {
      return await handleRemoveInstalledPlugin(
        this.pluginInstaller,
        pluginManagerRemoveMatch[1],
      );
    }

    // Per-plugin event log + plain-text log download. Must be matched
    // before the catch-all plugin-route regex below, which would otherwise
    // swallow /api/plugin-manager/plugins/<id>/... paths into the plugin
    // route handler and return 404.
    const pluginManagerEventsMatch = path.match(
      /^\/api\/plugin-manager\/plugins\/([^/]+)\/events$/,
    );
    if (method === "GET" && pluginManagerEventsMatch) {
      return handlePluginEvents(
        this.pluginManager,
        pluginManagerEventsMatch[1],
        new URL(request.url),
      );
    }

    const pluginManagerLogMatch = path.match(
      /^\/api\/plugin-manager\/plugins\/([^/]+)\/log$/,
    );
    if (method === "GET" && pluginManagerLogMatch) {
      return await handlePluginLogDownload(
        this.pluginManager,
        pluginManagerLogMatch[1],
      );
    }

    if (method === "GET" && path === "/api/plugin-manager/health") {
      return handlePluginManagerHealth(this.pluginManager);
    }

    const pluginManagerCheckUpdateMatch = path.match(
      /^\/api\/plugin-manager\/plugins\/([^/]+)\/check-update$/,
    );
    if (method === "POST" && pluginManagerCheckUpdateMatch) {
      return await handlePluginCheckUpdate(
        join(this.config.dataRoot, ".psycheros", "plugins"),
        pluginManagerCheckUpdateMatch[1],
      );
    }

    const pluginManagerApplyUpdateMatch = path.match(
      /^\/api\/plugin-manager\/plugins\/([^/]+)\/update$/,
    );
    if (method === "POST" && pluginManagerApplyUpdateMatch) {
      return await handlePluginApplyUpdate(
        this.pluginInstaller,
        pluginManagerApplyUpdateMatch[1],
        request,
      );
    }

    const pluginApiMatch = path.match(/^\/api\/plugins\/([^/]+)(\/.*)?$/);
    if (pluginApiMatch) {
      return await this.pluginManager.handleApiRoute(
        pluginApiMatch[1],
        pluginApiMatch[2] ?? "/",
        request,
      );
    }

    // GET /api/conversations - List conversations (JSON)
    if (method === "GET" && path === "/api/conversations") {
      return handleListConversations(ctx);
    }

    // POST /api/conversations - Create conversation
    if (method === "POST" && path === "/api/conversations") {
      return await handleCreateConversation(ctx, request);
    }

    // GET /api/conversations/:id/context - Get current context snapshot
    const contextMatch = path.match(
      /^\/api\/conversations\/([^/]+)\/context$/,
    );
    if (method === "GET" && contextMatch) {
      return handleGetContextSnapshots(ctx, contextMatch[1]);
    }

    // GET /api/conversations/:id/messages - Get messages
    const messagesMatch = path.match(
      /^\/api\/conversations\/([^/]+)\/messages$/,
    );
    if (method === "GET" && messagesMatch) {
      const conversationId = messagesMatch[1];
      return handleGetMessages(ctx, conversationId);
    }

    // GET /api/conversations/:id/messages/paginated - Paginated messages
    const paginatedMessagesMatch = path.match(
      /^\/api\/conversations\/([^/]+)\/messages\/paginated$/,
    );
    if (method === "GET" && paginatedMessagesMatch) {
      const conversationId = paginatedMessagesMatch[1];
      const url = new URL(request.url);
      const before = url.searchParams.get("before") || undefined;
      const beforeId = url.searchParams.get("beforeId") || undefined;
      const limit = url.searchParams.get("limit")
        ? parseInt(url.searchParams.get("limit")!)
        : undefined;
      return handleMessagesPaginated(
        ctx,
        conversationId,
        before,
        beforeId,
        limit,
      );
    }

    // PUT /api/messages/:id - Update message content
    const updateMessageMatch = path.match(/^\/api\/messages\/([^/]+)$/);
    if (method === "PUT" && updateMessageMatch) {
      const messageId = updateMessageMatch[1];
      return await handleUpdateMessage(ctx, messageId, request);
    }

    // POST /api/messages/:id/delete — soft-delete (tombstone). Plan §9f.
    const deleteMessageMatch = path.match(
      /^\/api\/messages\/([^/]+)\/delete$/,
    );
    if (method === "POST" && deleteMessageMatch) {
      const messageId = deleteMessageMatch[1];
      return await handleDeleteMessage(ctx, messageId, request);
    }

    // POST /api/messages/:id/restore — undo soft-delete.
    const restoreMessageMatch = path.match(
      /^\/api\/messages\/([^/]+)\/restore$/,
    );
    if (method === "POST" && restoreMessageMatch) {
      const messageId = restoreMessageMatch[1];
      return await handleRestoreMessage(ctx, messageId, request);
    }

    // POST /api/messages/:id/flag-glitched — mark corrupted.
    const flagGlitchedMatch = path.match(
      /^\/api\/messages\/([^/]+)\/flag-glitched$/,
    );
    if (method === "POST" && flagGlitchedMatch) {
      const messageId = flagGlitchedMatch[1];
      return await handleFlagGlitchedMessage(ctx, messageId, request);
    }

    // POST /api/messages/:id/clear-glitched — clear glitched flag.
    const clearGlitchedMatch = path.match(
      /^\/api\/messages\/([^/]+)\/clear-glitched$/,
    );
    if (method === "POST" && clearGlitchedMatch) {
      const messageId = clearGlitchedMatch[1];
      return await handleClearGlitchedMessage(ctx, messageId, request);
    }

    // POST /api/messages/:id/retry-understanding — hear an audio clip again.
    const retryUnderstandingMatch = path.match(
      /^\/api\/messages\/([^/]+)\/retry-understanding$/,
    );
    if (method === "POST" && retryUnderstandingMatch) {
      return await handleRetryUnderstanding(
        ctx,
        retryUnderstandingMatch[1],
        request,
      );
    }

    // PATCH /api/conversations/:id/title - Update title
    const titleMatch = path.match(/^\/api\/conversations\/([^/]+)\/title$/);
    if (method === "PATCH" && titleMatch) {
      const conversationId = titleMatch[1];
      return await handleUpdateTitle(ctx, conversationId, request);
    }

    // DELETE /api/conversations - Batch delete conversations
    if (method === "DELETE" && path === "/api/conversations") {
      return await handleBatchDeleteConversations(ctx, request);
    }

    // DELETE /api/conversations/:id - Delete single conversation
    const deleteMatch = path.match(/^\/api\/conversations\/([^/]+)$/);
    if (method === "DELETE" && deleteMatch) {
      const conversationId = deleteMatch[1];
      return handleDeleteConversation(ctx, conversationId, request);
    }

    // POST /api/conversations/:id/clear-context - Insert context divider
    const clearContextMatch = path.match(
      /^\/api\/conversations\/([^/]+)\/clear-context$/,
    );
    if (method === "POST" && clearContextMatch) {
      const conversationId = clearContextMatch[1];
      return await handleClearConversationContext(ctx, conversationId);
    }

    // POST /api/settings/file/:directory/:filename - Save settings file
    const settingsFileMatch = path.match(
      /^\/api\/settings\/file\/([^/]+)\/([^/]+)$/,
    );
    if (method === "POST" && settingsFileMatch) {
      const directory = settingsFileMatch[1];
      const filename = settingsFileMatch[2];
      return await handleSaveSettingsFile(ctx, directory, filename, request);
    }

    // POST /api/settings/prompt-label/:directory/:filename - Save prompt label
    const promptLabelMatch = path.match(
      /^\/api\/settings\/prompt-label\/([^/]+)\/([^/]+)$/,
    );
    if (method === "POST" && promptLabelMatch) {
      const directory = promptLabelMatch[1];
      const filename = promptLabelMatch[2];
      return await handleSavePromptLabel(ctx, directory, filename, request);
    }

    // POST /api/settings/custom/create - Create custom file
    if (method === "POST" && path === "/api/settings/custom/create") {
      return await handleCreateCustomFile(ctx, request);
    }

    // POST /api/settings/identity/upload - Upload identity file
    if (method === "POST" && path === "/api/settings/identity/upload") {
      return await handleUploadIdentityFile(ctx, request);
    }

    // DELETE /api/settings/file/custom/:filename - Delete custom file
    const deleteCustomMatch = path.match(
      /^\/api\/settings\/file\/custom\/([^/]+)$/,
    );
    if (method === "DELETE" && deleteCustomMatch) {
      return await handleDeleteCustomFile(ctx, deleteCustomMatch[1]);
    }

    // POST /api/memory/consolidate/:granularity - Trigger memory consolidation
    const memoryConsolidateMatch = path.match(
      /^\/api\/memory\/consolidate\/(weekly|monthly|yearly)$/,
    );
    if (method === "POST" && memoryConsolidateMatch) {
      const granularity = memoryConsolidateMatch[1];
      return await handleMemoryConsolidate(ctx, granularity);
    }

    // POST /api/memories/consolidation/run - Run catch-up consolidation
    if (method === "POST" && path === "/api/memories/consolidation/run") {
      return await handleConsolidationRun(ctx);
    }

    // POST /api/memories/instructions - Save custom daily memory instructions
    if (method === "POST" && path === "/api/memories/instructions") {
      return await handleSaveMemoryInstructions(ctx, request);
    }

    // POST /api/entity-core/consolidation/run - removed: consolidation runs automatically on startup
    // if (method === "POST" && path === "/api/entity-core/consolidation/run") {
    //   return await handleEntityCoreConsolidationRun(ctx);
    // }

    // POST /api/entity-core/embeddings/purge - Purge orphaned memory embeddings
    if (
      method === "POST" && path === "/api/entity-core/embeddings/purge"
    ) {
      return await handleEntityCoreEmbeddingPurge(ctx);
    }

    // POST /api/entity-core/embeddings/rebuild - Rebuild all memory embeddings
    if (
      method === "POST" && path === "/api/entity-core/embeddings/rebuild"
    ) {
      return await handleEntityCoreEmbeddingRebuild(ctx);
    }

    // POST /api/entity-core/sync - Manual sync (pull + push)
    if (method === "POST" && path === "/api/entity-core/sync") {
      return await handleEntityCoreSync(ctx);
    }

    // POST /api/entity-core/actions/embed-memories - Run embed-existing-memories script
    if (
      method === "POST" && path === "/api/entity-core/actions/embed-memories"
    ) {
      const body = await request.json() as Record<string, unknown>;
      return await handleEmbedMemories(ctx, body);
    }

    // GET /api/entity-core-llm-settings - Get entity-core LLM settings
    if (method === "GET" && path === "/api/entity-core-llm-settings") {
      return handleGetEntityCoreLLMSettings(ctx);
    }

    // POST /api/entity-core-llm-settings - Save entity-core LLM settings
    if (method === "POST" && path === "/api/entity-core-llm-settings") {
      return await handleSaveEntityCoreLLMSettings(ctx, request);
    }

    // ========================================
    // Embedding Settings API Routes
    // ========================================

    // GET /api/embedding-settings - Return active settings + presets + downloaded status
    if (method === "GET" && path === "/api/embedding-settings") {
      return await handleGetEmbeddingSettings(ctx);
    }

    // POST /api/embedding-settings - Validate + persist new settings
    if (method === "POST" && path === "/api/embedding-settings") {
      return await handleSaveEmbeddingSettings(ctx, request);
    }

    // POST /api/embedding-settings/confirm-reembed - Kick off orchestrator
    if (
      method === "POST" && path === "/api/embedding-settings/confirm-reembed"
    ) {
      return await handleConfirmReembed(ctx);
    }

    // GET /api/embedding-settings/reembed-status - SSE stream
    if (method === "GET" && path === "/api/embedding-settings/reembed-status") {
      return handleReembedStatusSSE(ctx);
    }

    // POST /api/embedding-settings/download - Start model download
    if (method === "POST" && path === "/api/embedding-settings/download") {
      return await handleStartEmbeddingDownload(ctx, request);
    }

    // GET /api/embedding-settings/download-status - SSE stream
    if (
      method === "GET" && path === "/api/embedding-settings/download-status"
    ) {
      const url = new URL(request.url);
      return handleEmbeddingDownloadStatusSSE(ctx, url);
    }

    // POST /api/embedding-settings/probe-dimension - Fetch custom model dim
    if (
      method === "POST" && path === "/api/embedding-settings/probe-dimension"
    ) {
      return await handleProbeDimension(ctx, request);
    }

    // GET /api/entity-core/embedding-settings - Get entity-core embedding overrides
    if (method === "GET" && path === "/api/entity-core/embedding-settings") {
      return handleGetEntityCoreEmbeddingSettings(ctx);
    }

    // POST /api/entity-core/embedding-settings - Save entity-core embedding overrides
    if (method === "POST" && path === "/api/entity-core/embedding-settings") {
      return await handleSaveEntityCoreEmbeddingSettings(ctx, request);
    }

    // ========================================
    // Memories API Routes
    // ========================================

    // POST /api/memories/significant/create - Create new significant memory
    // Must be before the :granularity/:date catch-all
    if (method === "POST" && path === "/api/memories/significant/create") {
      return await handleCreateSignificantMemory(ctx, request);
    }

    // DELETE /api/memories/significant/:filename - Delete a significant memory
    const deleteSignificantMatch = path.match(
      /^\/api\/memories\/significant\/(.+)$/,
    );
    if (method === "DELETE" && deleteSignificantMatch) {
      const filename = deleteSignificantMatch[1];
      return await handleDeleteSignificantMemory(ctx, filename);
    }

    // POST /api/memories/:granularity/:date/reroll - Regenerate a memory
    // from its sources (must match before the plain save route)
    const rerollMemoryMatch = path.match(
      /^\/api\/memories\/(daily|weekly|monthly|yearly)\/([^/]+)\/reroll$/,
    );
    if (method === "POST" && rerollMemoryMatch) {
      return await handleRerollMemory(
        ctx,
        rerollMemoryMatch[1],
        decodeURIComponent(rerollMemoryMatch[2]),
      );
    }

    // POST /api/memories/:granularity/:date - Save edited memory
    const saveMemoryMatch = path.match(
      /^\/api\/memories\/(daily|weekly|monthly|yearly|significant)\/([^/]+)$/,
    );
    if (method === "POST" && saveMemoryMatch) {
      const granularity = saveMemoryMatch[1];
      const date = saveMemoryMatch[2];
      return await handleSaveMemory(ctx, granularity, date, request);
    }

    // POST /api/mcp/sync - Manually trigger MCP sync
    if (method === "POST" && path === "/api/mcp/sync") {
      return await handleMcpSync(ctx);
    }

    // GET /api/snapshots - List all snapshots
    if (method === "GET" && path === "/api/snapshots") {
      return await handleListSnapshots(ctx);
    }

    // POST /api/snapshots/create - Create manual snapshot
    if (method === "POST" && path === "/api/snapshots/create") {
      return await handleCreateSnapshot(ctx);
    }

    // GET /api/snapshots/:id - Get snapshot content
    const snapshotMatch = path.match(/^\/api\/snapshots\/(.+)$/);
    if (method === "GET" && snapshotMatch) {
      return await handleGetSnapshot(ctx, snapshotMatch[1]);
    }

    // POST /api/snapshots/:id/restore - Restore snapshot
    const snapshotRestoreMatch = path.match(
      /^\/api\/snapshots\/(.+)\/restore$/,
    );
    if (method === "POST" && snapshotRestoreMatch) {
      return await handleRestoreSnapshot(ctx, snapshotRestoreMatch[1]);
    }

    // Lorebook Routes
    // GET /api/lorebooks - List lorebooks
    if (method === "GET" && path === "/api/lorebooks") {
      return handleListLorebooks(ctx);
    }

    // POST /api/lorebooks - Create lorebook
    if (method === "POST" && path === "/api/lorebooks") {
      return await handleCreateLorebook(ctx, request);
    }

    // POST /api/lorebooks/import-sillytavern - Import from SillyTavern
    if (method === "POST" && path === "/api/lorebooks/import-sillytavern") {
      return await handleImportSillyTavernLorebook(ctx, request);
    }

    // Lorebook entry routes - must match before :id routes
    // GET /api/lorebooks/:id/entries - List entries
    const lorebookEntriesMatch = path.match(
      /^\/api\/lorebooks\/([^/]+)\/entries$/,
    );
    if (lorebookEntriesMatch) {
      const lorebookId = lorebookEntriesMatch[1];
      if (method === "GET") {
        return handleListLorebookEntries(ctx, lorebookId);
      }
      if (method === "POST") {
        return await handleCreateLorebookEntry(ctx, lorebookId, request);
      }
    }

    // Entry-specific routes
    const lorebookEntryMatch = path.match(
      /^\/api\/lorebooks\/([^/]+)\/entries\/([^/]+)$/,
    );
    if (lorebookEntryMatch) {
      const lorebookId = lorebookEntryMatch[1];
      const entryId = lorebookEntryMatch[2];
      if (method === "PUT") {
        return await handleUpdateLorebookEntry(
          ctx,
          lorebookId,
          entryId,
          request,
        );
      }
      if (method === "DELETE") {
        return handleDeleteLorebookEntry(ctx, lorebookId, entryId);
      }
    }

    // GET /api/lorebooks/:id - Get lorebook
    // PUT /api/lorebooks/:id - Update lorebook
    // DELETE /api/lorebooks/:id - Delete lorebook
    const lorebookMatch = path.match(/^\/api\/lorebooks\/([^/]+)$/);
    if (lorebookMatch) {
      const lorebookId = lorebookMatch[1];
      if (method === "GET") {
        return handleGetLorebook(ctx, lorebookId);
      }
      if (method === "PUT") {
        return await handleUpdateLorebook(ctx, lorebookId, request);
      }
      if (method === "DELETE") {
        return handleDeleteLorebook(ctx, lorebookId);
      }
    }

    // DELETE /api/lorebooks/state/:conversationId - Reset sticky state
    const lorebookStateMatch = path.match(/^\/api\/lorebooks\/state\/([^/]+)$/);
    if (method === "DELETE" && lorebookStateMatch) {
      return handleResetLorebookState(ctx, lorebookStateMatch[1]);
    }

    // ========================================
    // Knowledge Graph API Routes
    // ========================================

    // GET /api/graph - Get full graph data
    if (method === "GET" && path === "/api/graph") {
      return await handleGetGraphData(ctx, request);
    }

    // POST /api/graph/nodes - Create node
    if (method === "POST" && path === "/api/graph/nodes") {
      return await handleCreateGraphNode(ctx, request);
    }

    // POST /api/graph/edges - Create edge
    if (method === "POST" && path === "/api/graph/edges") {
      return await handleCreateGraphEdge(ctx, request);
    }

    // PUT/DELETE /api/graph/nodes/:id - Update or delete node
    const graphNodeMatch = path.match(/^\/api\/graph\/nodes\/([^/]+)$/);
    if (graphNodeMatch) {
      if (method === "PUT") {
        return await handleUpdateGraphNode(ctx, request, graphNodeMatch[1]);
      }
      if (method === "DELETE") {
        return await handleDeleteGraphNode(ctx, graphNodeMatch[1]);
      }
    }

    // PUT/DELETE /api/graph/edges/:id - Update or delete edge
    const graphEdgeMatch = path.match(/^\/api\/graph\/edges\/([^/]+)$/);
    if (graphEdgeMatch) {
      if (method === "PUT") {
        return await handleUpdateGraphEdge(ctx, request, graphEdgeMatch[1]);
      }
      if (method === "DELETE") {
        return await handleDeleteGraphEdge(ctx, graphEdgeMatch[1]);
      }
    }

    // ========================================
    // Background Image API Routes
    // ========================================

    // GET /api/backgrounds - List background images
    // POST /api/backgrounds - Upload background image
    if (path === "/api/backgrounds") {
      if (method === "GET") {
        return await handleListBackgrounds(ctx);
      }
      if (method === "POST") {
        return await handleUploadBackground(ctx, request);
      }
    }

    // DELETE /api/backgrounds/:filename - Delete background image
    const backgroundDeleteMatch = path.match(/^\/api\/backgrounds\/([^/]+)$/);
    if (method === "DELETE" && backgroundDeleteMatch) {
      const filename = backgroundDeleteMatch[1];
      return await handleDeleteBackground(ctx, filename);
    }

    // ========================================
    // LLM Settings API Routes
    // ========================================

    // ========================================
    // General Settings API Routes
    // ========================================

    // GET /api/general-settings - Get current general settings
    if (method === "GET" && path === "/api/general-settings") {
      return await handleGetGeneralSettings(ctx);
    }

    // POST /api/general-settings - Save general settings
    if (method === "POST" && path === "/api/general-settings") {
      return await handleSaveGeneralSettings(ctx, request);
    }

    // GET /api/general-settings/font/file - The uploaded conversation font
    if (
      method === "GET" && path === "/api/general-settings/font/file"
    ) {
      return await handleServeChatFont(ctx, new URL(request.url));
    }

    // POST /api/general-settings/font - Upload the conversation font
    if (method === "POST" && path === "/api/general-settings/font") {
      return await handleUploadChatFont(ctx, request);
    }

    // DELETE /api/general-settings/font - Remove the uploaded font
    if (method === "DELETE" && path === "/api/general-settings/font") {
      return await handleDeleteChatFont(ctx);
    }

    // ========================================
    // Situational Awareness Settings API Routes
    // ========================================

    // GET /api/sa-settings - Get current SA settings
    if (method === "GET" && path === "/api/sa-settings") {
      return await handleGetSASettings(ctx);
    }

    // POST /api/sa-settings - Save SA settings
    if (method === "POST" && path === "/api/sa-settings") {
      return await handleSaveSASettings(ctx, request);
    }

    // ========================================
    // Appearance Settings API Routes
    // ========================================

    // GET /api/appearance-settings - Get current appearance settings
    if (method === "GET" && path === "/api/appearance-settings") {
      return await handleGetAppearanceSettings(ctx);
    }

    // POST /api/appearance-settings - Save appearance settings
    if (method === "POST" && path === "/api/appearance-settings") {
      return await handleSaveAppearanceSettings(ctx, request);
    }

    // ========================================
    // LLM Settings API Routes
    // ========================================

    // GET /api/llm-settings - Get current settings
    if (method === "GET" && path === "/api/llm-settings") {
      return handleGetLLMSettings(ctx);
    }

    // POST /api/llm-settings - Save settings (bulk, used by delete)
    if (method === "POST" && path === "/api/llm-settings") {
      return await handleSaveLLMSettings(ctx, request);
    }

    // POST /api/llm-settings/profile - Add or update a single profile
    if (method === "POST" && path === "/api/llm-settings/profile") {
      return await handleSaveLLMProfile(ctx, request);
    }

    // POST /api/llm-settings/reset - Reset to defaults
    if (method === "POST" && path === "/api/llm-settings/reset") {
      const { handleResetLLMSettings } = await import("./routes.ts");
      return await handleResetLLMSettings(ctx);
    }

    // POST /api/llm-settings/test - Test connection
    if (method === "POST" && path === "/api/llm-settings/test") {
      return await handleTestLLMConnection(ctx, request);
    }

    // POST /api/llm-settings/set-active - Set active profile
    if (method === "POST" && path === "/api/llm-settings/set-active") {
      return await handleSetActiveProfile(ctx, request);
    }

    // POST /api/llm-settings/duplicate - Clone a profile (server-side credential copy)
    if (method === "POST" && path === "/api/llm-settings/duplicate") {
      return await handleDuplicateLLMProfile(ctx, request);
    }

    // ========================================
    // Web Search Settings API Routes
    // ========================================

    // GET /api/web-search-settings - Get current web search settings
    if (method === "GET" && path === "/api/web-search-settings") {
      return handleGetWebSearchSettings(ctx);
    }

    // POST /api/web-search-settings - Save web search settings
    if (method === "POST" && path === "/api/web-search-settings") {
      return await handleSaveWebSearchSettings(ctx, request);
    }

    // POST /api/web-search-settings/reset - Reset to defaults
    if (method === "POST" && path === "/api/web-search-settings/reset") {
      const { handleResetWebSearchSettings } = await import("./routes.ts");
      return await handleResetWebSearchSettings(ctx);
    }

    // ========================================
    // Discord Settings API Routes
    // ========================================

    // GET /api/discord-settings - Get current Discord settings
    if (method === "GET" && path === "/api/discord-settings") {
      return handleGetDiscordSettings(ctx);
    }

    // POST /api/discord-settings - Save Discord settings
    if (method === "POST" && path === "/api/discord-settings") {
      return await handleSaveDiscordSettings(ctx, request);
    }

    // POST /api/discord-settings/reset - Reset to defaults
    if (method === "POST" && path === "/api/discord-settings/reset") {
      const { handleResetDiscordSettings } = await import("./routes.ts");
      return await handleResetDiscordSettings(ctx);
    }

    // ========================================
    // Discord Gateway API Routes
    // ========================================

    // GET /api/discord/status - Gateway connection status
    if (method === "GET" && path === "/api/discord/status") {
      const { handleGetDiscordStatus } = await import("./routes.ts");
      return handleGetDiscordStatus(ctx);
    }

    // GET /api/discord/gateway-config - Get gateway configuration
    if (method === "GET" && path === "/api/discord/gateway-config") {
      const { handleGetDiscordGatewayConfig } = await import("./routes.ts");
      return handleGetDiscordGatewayConfig(ctx);
    }

    // POST /api/discord/gateway-config - Save gateway configuration
    if (method === "POST" && path === "/api/discord/gateway-config") {
      const { handleSaveDiscordGatewayConfig } = await import("./routes.ts");
      return await handleSaveDiscordGatewayConfig(ctx, request);
    }

    // POST /api/discord/gateway/restart - Restart gateway connection
    if (method === "POST" && path === "/api/discord/gateway/restart") {
      const { handleRestartDiscordGateway } = await import("./routes.ts");
      return await handleRestartDiscordGateway(ctx);
    }

    // GET /api/discord/conversations - List Discord conversations
    if (method === "GET" && path === "/api/discord/conversations") {
      const { handleGetDiscordConversations } = await import("./routes.ts");
      return handleGetDiscordConversations(ctx);
    }

    // GET /api/discord/dm-whitelist - Get DM whitelist
    if (method === "GET" && path === "/api/discord/dm-whitelist") {
      const { handleGetDmWhitelist } = await import("./routes.ts");
      return handleGetDmWhitelist(ctx);
    }

    // POST /api/discord/dm-whitelist - Add entry to DM whitelist
    if (method === "POST" && path === "/api/discord/dm-whitelist") {
      const { handleAddDmWhitelistEntry } = await import("./routes.ts");
      return await handleAddDmWhitelistEntry(ctx, request);
    }

    // DELETE /api/discord/dm-whitelist/:userId - Remove from DM whitelist
    if (
      method === "DELETE" &&
      path.match(/^\/api\/discord\/dm-whitelist\/([^/]+)$/)
    ) {
      const { handleRemoveDmWhitelistEntry } = await import("./routes.ts");
      const userId = path.match(/^\/api\/discord\/dm-whitelist\/([^/]+)$/)?.[1];
      return await handleRemoveDmWhitelistEntry(ctx, userId!);
    }

    // PATCH /api/discord/dm-whitelist/:userId - Update whitelist entry notes
    if (
      method === "PATCH" &&
      path.match(/^\/api\/discord\/dm-whitelist\/([^/]+)$/)
    ) {
      const { handleUpdateDmWhitelistNotes } = await import("./routes.ts");
      const userId = path.match(/^\/api\/discord\/dm-whitelist\/([^/]+)$/)?.[1];
      return await handleUpdateDmWhitelistNotes(ctx, userId!, request);
    }

    // ========================================
    // Home Settings API Routes
    // ========================================

    // GET /api/home-settings - Get current home settings
    if (method === "GET" && path === "/api/home-settings") {
      return handleGetHomeSettings(ctx);
    }

    // POST /api/home-settings - Save home settings
    if (method === "POST" && path === "/api/home-settings") {
      return await handleSaveHomeSettings(ctx, request);
    }

    // POST /api/home-device/control - Direct user device control (safety override)
    if (method === "POST" && path === "/api/home-device/control") {
      return await handleControlHomeDevice(ctx, request);
    }

    // ========================================
    // Lovense Settings API Routes
    // ========================================

    // GET /api/lovense-settings - Get current Lovense settings
    if (method === "GET" && path === "/api/lovense-settings") {
      return handleGetLovenseSettings(ctx);
    }

    // POST /api/lovense-settings - Save Lovense settings
    if (method === "POST" && path === "/api/lovense-settings") {
      return await handleSaveLovenseSettings(ctx, request);
    }

    // POST /api/lovense-settings/test - Test Lovense connection
    if (method === "POST" && path === "/api/lovense-settings/test") {
      return await handleTestLovenseConnection(ctx, request);
    }

    // GET /api/lovense-status - Quick Lovense connection check for header icon
    if (method === "GET" && path === "/api/lovense-status") {
      return await handleLovenseStatus(ctx);
    }

    // ========================================
    // Buttplug Settings API Routes
    // ========================================

    // GET /api/buttplug-settings - Get current Buttplug settings
    if (method === "GET" && path === "/api/buttplug-settings") {
      return handleGetButtplugSettings(ctx);
    }

    // POST /api/buttplug-settings - Save Buttplug settings
    if (method === "POST" && path === "/api/buttplug-settings") {
      return await handleSaveButtplugSettings(ctx, request);
    }

    // POST /api/buttplug-settings/test - Test Buttplug connection
    if (method === "POST" && path === "/api/buttplug-settings/test") {
      return await handleTestButtplugConnection(ctx, request);
    }

    // GET /api/buttplug-status - Quick Buttplug connection check
    if (method === "GET" && path === "/api/buttplug-status") {
      return await handleButtplugStatus(ctx);
    }

    // ========================================
    // Image Gen Settings API Routes
    // ========================================

    // GET /api/image-gen-settings - Get current image gen settings
    if (method === "GET" && path === "/api/image-gen-settings") {
      return handleGetImageGenSettings(ctx);
    }

    // POST /api/image-gen-settings - Save image gen settings
    if (method === "POST" && path === "/api/image-gen-settings") {
      return await handleSaveImageGenSettings(ctx, request);
    }

    // POST /api/image-gen-settings/slot - Save a single generator slot (preserves API keys)
    if (method === "POST" && path === "/api/image-gen-settings/slot") {
      return await handleSaveImageGenSlot(ctx, request);
    }

    // POST /api/image-gen-settings/test - Generate a tiny test image through one generator
    if (method === "POST" && path === "/api/image-gen-settings/test") {
      return await handleTestImageGenConnection(ctx, request);
    }

    // POST /api/image-gen-settings/captioning-test - Caption a tiny test image
    if (
      method === "POST" && path === "/api/image-gen-settings/captioning-test"
    ) {
      return await handleTestCaptioningConnection(ctx, request);
    }

    // POST /api/image-gen-settings/duplicate - Clone a generator slot
    if (method === "POST" && path === "/api/image-gen-settings/duplicate") {
      return await handleDuplicateImageGenSlot(ctx, request);
    }

    // POST /api/image-gen-settings/captioner - Upsert a captioner profile
    if (method === "POST" && path === "/api/image-gen-settings/captioner") {
      return await handleSaveCaptioner(ctx, request);
    }

    // POST /api/image-gen-settings/captioner/activate - Set active captioner
    if (
      method === "POST" &&
      path === "/api/image-gen-settings/captioner/activate"
    ) {
      return await handleActivateCaptioner(ctx, request);
    }

    // POST /api/image-gen-settings/captioner/delete - Remove a captioner
    if (
      method === "POST" &&
      path === "/api/image-gen-settings/captioner/delete"
    ) {
      return await handleDeleteCaptioner(ctx, request);
    }

    // POST /api/image-gen-settings/captioner/duplicate - Clone a captioner
    if (
      method === "POST" &&
      path === "/api/image-gen-settings/captioner/duplicate"
    ) {
      return await handleDuplicateCaptioner(ctx, request);
    }

    // POST /api/image-gen-settings/captioner/enabled - Auto-caption gate
    if (
      method === "POST" &&
      path === "/api/image-gen-settings/captioner/enabled"
    ) {
      return await handleSetCaptioningEnabled(ctx, request);
    }

    // POST /api/image-gen-settings/delete - Delete a single generator slot
    if (method === "POST" && path === "/api/image-gen-settings/delete") {
      return await handleDeleteImageGenSlot(ctx, request);
    }

    // POST /api/image-gen-settings/reset - Reset to defaults
    if (method === "POST" && path === "/api/image-gen-settings/reset") {
      const { handleResetImageGenSettings } = await import("./routes.ts");
      return await handleResetImageGenSettings(ctx);
    }

    // GET /api/anchor-images - List anchor images
    if (method === "GET" && path === "/api/anchor-images") {
      return handleListAnchorImages(ctx);
    }

    // POST /api/anchor-images - Upload anchor image
    if (method === "POST" && path === "/api/anchor-images") {
      return await handleUploadAnchorImage(ctx, request);
    }

    // PATCH /api/anchor-images/:id - Update anchor image
    const anchorUpdateMatch = path.match(/^\/api\/anchor-images\/([^/]+)$/);
    if (method === "PATCH" && anchorUpdateMatch) {
      return await handleUpdateAnchorImage(ctx, anchorUpdateMatch[1], request);
    }

    // DELETE /api/anchor-images/:id - Delete anchor image
    const anchorDeleteMatch = path.match(/^\/api\/anchor-images\/([^/]+)$/);
    if (method === "DELETE" && anchorDeleteMatch) {
      return await handleDeleteAnchorImage(ctx, anchorDeleteMatch[1]);
    }

    // GET /api/chat-attachments - Upload chat attachment
    if (method === "POST" && path === "/api/chat-attachments") {
      return await handleUploadChatAttachment(ctx, request);
    }

    // GET /api/gallery/images - List gallery images (thumbs source of truth)
    if (method === "GET" && path === "/api/gallery/images") {
      return await handleGalleryImages(ctx, request);
    }

    // POST /api/gallery/purge-uploads - Delete ALL upload full-size files
    if (method === "POST" && path === "/api/gallery/purge-uploads") {
      return await handlePurgeUploadFulls(ctx);
    }

    // GET/POST /api/image-library-settings - Library path + purge window
    if (method === "GET" && path === "/api/image-library-settings") {
      return await handleGetImageLibrarySettings(ctx);
    }
    if (method === "POST" && path === "/api/image-library-settings") {
      return await handleSaveImageLibrarySettings(ctx, request);
    }

    // POST /api/image-library/verify - Pair thumbs against resolvable fulls
    if (method === "POST" && path === "/api/image-library/verify") {
      return await handleVerifyImageLibrary(ctx);
    }

    // ========================================
    // Audio API Routes (audio clips, uploaded audio)
    // ========================================

    // POST /api/audio/clips - Store an audio clip or an uploaded audio file
    if (method === "POST" && path === "/api/audio/clips") {
      return await handleUploadAudio(ctx, request);
    }

    // GET /api/audio/status - Whether anything can hear clips (the mic)
    if (method === "GET" && path === "/api/audio/status") {
      return await handleAudioStatus(ctx);
    }

    // POST /api/audio/settings - Which listening service hears clips,
    // and how long recordings are kept (an overlay)
    if (method === "POST" && path === "/api/audio/settings") {
      return await handleSaveAudioSettings(ctx, request);
    }

    // POST /api/audio/purge - Remove every clip and upload now
    if (method === "POST" && path === "/api/audio/purge") {
      return await handlePurgeAudio(ctx);
    }

    // ========================================
    // Tools Settings API Routes
    // ========================================

    // GET /api/tools-settings - Get current tools settings
    if (method === "GET" && path === "/api/tools-settings") {
      return handleGetToolsSettings(ctx);
    }

    // POST /api/tools-settings - Save tools settings
    if (method === "POST" && path === "/api/tools-settings") {
      return await handleSaveToolsSettings(ctx, request);
    }

    // POST /api/tools-settings/toggle - Switch one tool on or off (an overlay)
    if (method === "POST" && path === "/api/tools-settings/toggle") {
      return await handleToggleTool(ctx, request);
    }

    // POST /api/custom-tools/upload - Upload a custom tool .js file
    if (method === "POST" && path === "/api/custom-tools/upload") {
      return await handleUploadCustomTool(ctx, request);
    }

    // DELETE /api/custom-tools/:name - Delete a custom tool
    if (method === "DELETE" && path.startsWith("/api/custom-tools/")) {
      const toolName = path.slice("/api/custom-tools/".length);
      if (toolName && toolName !== "upload" && toolName !== "list") {
        return await handleDeleteCustomTool(ctx, toolName);
      }
    }

    // GET /api/custom-tools/list - Custom tools list HTML for in-place refresh
    if (method === "GET" && path === "/api/custom-tools/list") {
      return handleCustomToolsListFragment(ctx);
    }

    // ========================================
    // Skills API Routes (Settings > Tools > Skills)
    // ========================================

    // GET /api/skills/list - Skills list HTML for in-place refresh
    if (method === "GET" && path === "/api/skills/list") {
      return await handleSkillsListFragment(ctx);
    }

    // GET /api/skills/held - held skill names for chip strip polling
    if (method === "GET" && path === "/api/skills/held") {
      return handleGetHeldSkillsAPI(ctx, request);
    }

    // POST /api/skills - Create or update a skill
    if (method === "POST" && path === "/api/skills") {
      return await handleSaveSkillAPI(ctx, request);
    }

    // GET /api/skills/:name - Full skill JSON
    if (method === "GET" && path.startsWith("/api/skills/")) {
      const skillName = path.slice("/api/skills/".length);
      if (skillName && skillName !== "list" && skillName !== "held") {
        return await handleGetSkillAPI(ctx, skillName);
      }
    }

    // DELETE /api/skills/:name - Delete a skill
    if (method === "DELETE" && path.startsWith("/api/skills/")) {
      const skillName = path.slice("/api/skills/".length);
      if (skillName && skillName !== "list" && skillName !== "held") {
        return await handleDeleteSkillAPI(ctx, skillName);
      }
    }

    // ========================================
    // Admin API Routes
    // ========================================

    // GET /api/admin/logs - JSON log entries with filtering
    if (method === "GET" && path === "/api/admin/logs") {
      return handleAdminLogsAPI(ctx, new URL(request.url));
    }

    // GET /api/admin/logs/entries - HTML partial of log entries
    if (method === "GET" && path === "/api/admin/logs/entries") {
      return handleAdminLogEntriesAPI(ctx, new URL(request.url));
    }

    // GET /api/admin/diagnostics - JSON diagnostics snapshot
    if (method === "GET" && path === "/api/admin/diagnostics") {
      return await handleAdminDiagnosticsAPI(ctx);
    }

    // GET /api/admin/jobs - JSON scheduled jobs status
    if (method === "GET" && path === "/api/admin/jobs") {
      return handleAdminJobsAPI(ctx);
    }

    // GET /api/admin/jobs/rows - HTML partial of job table rows
    if (method === "GET" && path === "/api/admin/jobs/rows") {
      return handleAdminJobRowsFragment(ctx);
    }

    // POST /api/admin/jobs/:id/trigger - Manually trigger a scheduled job
    if (
      method === "POST" && path.startsWith("/api/admin/jobs/") &&
      path.endsWith("/trigger")
    ) {
      const jobId = path.slice("/api/admin/jobs/".length, -"/trigger".length);
      return await handleAdminJobTriggerAPI(ctx, jobId);
    }

    // POST /api/admin/actions/batch-populate - Run batch-populate-graph script
    if (method === "POST" && path === "/api/admin/actions/batch-populate") {
      const body = await request.json().catch(() => ({}));
      return await handleAdminBatchPopulate(ctx, body);
    }

    // POST /api/admin/actions/add-instance-suffix - Add instance suffix to memory files
    if (
      method === "POST" && path === "/api/admin/actions/add-instance-suffix"
    ) {
      const body = await request.json().catch(() => ({}));
      return await handleAdminAddInstanceSuffix(ctx, body);
    }

    // GET /api/admin/entity-data/export/sizes - What each export part holds
    if (method === "GET" && path === "/api/admin/entity-data/export/sizes") {
      return await handleAdminEntityDataExportSizes(ctx);
    }

    // /api/admin/entity-data/export?parts=entity,media,settings - One archive
    // with the asked-for parts, streamed. POST is the launcher's backup; GET
    // is the browser's own download, which streams to disk in every browser.
    if (
      (method === "POST" || method === "GET") &&
      path === "/api/admin/entity-data/export"
    ) {
      const url = new URL(request.url);
      const skipEntityCore = url.searchParams.get("partial") === "1";
      return await handleAdminEntityDataExport(
        ctx,
        parseParts(url.searchParams.get("parts")),
        skipEntityCore,
        method,
      );
    }

    // POST /api/admin/entity-data/import - Import entity data from zip
    if (method === "POST" && path === "/api/admin/entity-data/import") {
      return handleAdminEntityDataImport(ctx, request);
    }

    // POST /api/admin/entity-data/restore-conversations - Restore conversations from JSON
    if (
      method === "POST" &&
      path === "/api/admin/entity-data/restore-conversations"
    ) {
      return await handleAdminEntityDataRestoreConversations(ctx, request);
    }

    // POST /api/admin/data-migration/memories - Import memory .md files
    if (method === "POST" && path === "/api/admin/data-migration/memories") {
      return await handleAdminDataMigrationMemories(ctx, request);
    }

    // POST /api/admin/data-migration/chats - Import conversations from chats.db
    if (method === "POST" && path === "/api/admin/data-migration/chats") {
      return await handleAdminDataMigrationChats(ctx, request);
    }

    // POST /api/admin/data-migration/graph - Import knowledge graph from graph.db
    if (method === "POST" && path === "/api/admin/data-migration/graph") {
      return await handleAdminDataMigrationGraph(ctx, request);
    }

    // ========================================
    // Pulse API Routes
    // ========================================

    // GET /api/pulses - List all pulses
    if (method === "GET" && path === "/api/pulses") {
      return handleListPulses(ctx);
    }

    // POST /api/pulses - Create pulse
    if (method === "POST" && path === "/api/pulses") {
      return await handleCreatePulse(ctx, request);
    }

    // GET /api/pulses/runs - List pulse runs
    if (method === "GET" && path === "/api/pulses/runs") {
      return handleListPulseRuns(ctx, new URL(request.url));
    }

    // POST /api/webhook/pulse/:id - Webhook trigger
    const webhookPulseMatch = path.match(/^\/api\/webhook\/pulse\/([^/]+)$/);
    if (method === "POST" && webhookPulseMatch) {
      return await handleWebhookTrigger(ctx, webhookPulseMatch[1], request);
    }

    // Pulse-specific routes
    const pulseMatch = path.match(/^\/api\/pulses\/([^/]+)$/);
    if (pulseMatch) {
      const pulseId = pulseMatch[1];
      if (method === "GET") {
        return handleGetPulse(ctx, pulseId);
      }
      if (method === "PUT") {
        return await handleUpdatePulse(ctx, pulseId, request);
      }
      if (method === "DELETE") {
        return handleDeletePulse(ctx, pulseId);
      }
    }

    // POST /api/pulses/:id/trigger - Manual trigger
    const pulseTriggerMatch = path.match(/^\/api\/pulses\/([^/]+)\/trigger$/);
    if (method === "POST" && pulseTriggerMatch) {
      return await handleTriggerPulse(ctx, pulseTriggerMatch[1], request);
    }

    // POST /api/pulses/:id/toggle - Flip enabled from the list view
    const pulseToggleMatch = path.match(/^\/api\/pulses\/([^/]+)\/toggle$/);
    if (method === "POST" && pulseToggleMatch) {
      return await handleTogglePulse(ctx, pulseToggleMatch[1]);
    }

    // POST /api/pulses/:id/stop - Abort a running Pulse
    const pulseStopMatch = path.match(/^\/api\/pulses\/([^/]+)\/stop$/);
    if (method === "POST" && pulseStopMatch) {
      return await handleStopPulse(ctx, pulseStopMatch[1], request);
    }

    // GET /api/pulses/running/:conversationId - Get running Pulse for conversation
    const pulseRunningMatch = path.match(/^\/api\/pulses\/running\/([^/]+)$/);
    if (method === "GET" && pulseRunningMatch) {
      return handleGetRunningPulse(ctx, pulseRunningMatch[1], request);
    }

    // GET /api/pulses/:id/runs - Runs for a specific pulse
    const pulseRunsMatch = path.match(/^\/api\/pulses\/([^/]+)\/runs$/);
    if (method === "GET" && pulseRunsMatch) {
      return handleListPulseRunsForPulse(
        ctx,
        pulseRunsMatch[1],
        new URL(request.url),
      );
    }

    // GET /api/pulses/runs/:runId - Single run details
    const pulseRunMatch = path.match(/^\/api\/pulses\/runs\/([^/]+)$/);
    if (method === "GET" && pulseRunMatch) {
      return handleGetPulseRun(ctx, pulseRunMatch[1]);
    }

    // ========================================
    // Vault API Routes
    // ========================================

    // GET /api/vault - List vault documents
    // POST /api/vault - Upload vault document
    if (path === "/api/vault") {
      if (method === "GET") {
        return handleListVault(ctx);
      }
      if (method === "POST") {
        return await handleUploadVault(ctx, request);
      }
    }

    // POST /api/vault/search - Search vault
    if (method === "POST" && path === "/api/vault/search") {
      return await handleSearchVault(ctx, request);
    }

    // Vault document CRUD
    const vaultMatch = path.match(/^\/api\/vault\/([^/]+)$/);
    if (vaultMatch) {
      const vaultId = vaultMatch[1];
      if (method === "GET") {
        return handleGetVault(ctx, vaultId);
      }
      if (method === "PUT") {
        return await handleUpdateVault(ctx, vaultId, request);
      }
      if (method === "DELETE") {
        return handleDeleteVault(ctx, vaultId, request);
      }
    }

    // ========================================
    // Push Notification API Routes
    // ========================================

    // GET /api/push/vapid-key - Get VAPID public key
    if (method === "GET" && path === "/api/push/vapid-key") {
      return await handlePushVapidKey(ctx);
    }

    // POST /api/push/subscribe - Store push subscription
    if (method === "POST" && path === "/api/push/subscribe") {
      return await handlePushSubscribe(ctx, request);
    }

    // POST /api/push/unsubscribe - Remove push subscription
    if (method === "POST" && path === "/api/push/unsubscribe") {
      return await handlePushUnsubscribe(ctx, request);
    }

    // ========================================
    // Desktop Notification Routes
    // ========================================

    // GET /api/notifications/settings - Toggle state
    if (method === "GET" && path === "/api/notifications/settings") {
      return await handleGetNotificationSettings(ctx);
    }

    // POST /api/notifications/settings - Persist toggles
    if (method === "POST" && path === "/api/notifications/settings") {
      return await handleSaveNotificationSettings(ctx, request);
    }

    // POST /api/notifications/test - Send a test push
    if (method === "POST" && path === "/api/notifications/test") {
      return await handleNotificationTest(ctx);
    }

    // GET/POST /api/remote-access - secure remote access (tailscale serve)
    if (method === "GET" && path === "/api/remote-access") {
      const state = await getRemoteAccessState(this.config.port ?? 3000);
      return jsonResponse(state);
    }
    if (method === "POST" && path === "/api/remote-access") {
      const body = await request.json() as { enabled?: boolean };
      const state = await setRemoteAccessEnabled(
        this.config.dataRoot,
        this.config.port ?? 3000,
        body.enabled === true,
      );
      return jsonResponse(state);
    }

    // GET/POST /api/vault-settings - Obsidian integration toggle
    if (method === "GET" && path === "/api/vault-settings") {
      return handleGetVaultSettings(ctx);
    }
    if (method === "POST" && path === "/api/vault-settings") {
      return await handleSaveVaultSettings(ctx, request);
    }

    // 404 for unknown API routes
    return new Response(
      JSON.stringify({ error: "API endpoint not found" }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  /**
   * Handle static file and UI routes.
   */
  private async handleStaticRoute(
    ctx: RouteContext,
    method: string,
    path: string,
    url?: URL,
    request?: Request,
  ): Promise<Response> {
    // Only allow GET for static files
    if (method !== "GET") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { "Content-Type": "text/plain" },
      });
    }

    // GET / - Serve app shell
    if (path === "/" || path === "/index.html") {
      return handleIndex(ctx);
    }

    // GET /flux — the Flux Space continuous-presence surface (served as a
    // standalone page when flux is enabled; 403 otherwise).
    if (path === "/flux") {
      if (!this.fluxManager) return fluxDisabled();
      const { renderFluxSpacePage } = await import("./templates.ts");
      // Labels use the user's and entity's chosen names (general
      // settings), with neutral fallbacks when unset.
      let fluxUserName = "the user";
      const fluxEntityName = await this.readEntityName();
      try {
        const gsText = await Deno.readTextFile(
          `${this.config.dataRoot}/.psycheros/general-settings.json`,
        );
        const gs = JSON.parse(gsText) as { userName?: string };
        if (gs.userName?.trim()) fluxUserName = gs.userName.trim();
      } catch {
        // fall back to generic
      }
      return new Response(
        renderFluxSpacePage({
          entityName: fluxEntityName,
          userName: fluxUserName,
        }),
        {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        },
      );
    }

    // GET /sw.js - Version-stamped service worker. Substitutes the running
    // VERSION into the cache-name so each release evicts stale offline assets.
    if (path === "/sw.js") {
      return await handleServiceWorker(ctx);
    }

    // GET /c/:id - Serve conversation page (always full app shell)
    const convMatch = path.match(/^\/c\/([^/]+)$/);
    if (convMatch) {
      return handleConversationView(ctx, convMatch[1]);
    }

    // Fragment routes (HTML partials for HTMX)
    // GET /fragments/chat/:id - Chat view fragment
    const chatFragmentMatch = path.match(/^\/fragments\/chat\/([^/]+)$/);
    if (chatFragmentMatch) {
      return handleChatFragment(ctx, chatFragmentMatch[1]);
    }

    // GET /fragments/conv-list - Conversation list fragment
    if (path === "/fragments/conv-list") {
      return handleConversationListFragment(ctx);
    }

    // GET /fragments/settings - Settings hub page fragment
    if (path === "/fragments/settings") {
      return handleSettingsHubFragment(ctx);
    }

    // GET /fragments/settings/general - General settings fragment
    if (path === "/fragments/settings/general") {
      return await handleGeneralSettingsFragment(ctx);
    }

    // GET /fragments/settings/workspace - Workspace settings fragment
    if (path === "/fragments/settings/workspace") {
      return await this.renderWorkspaceSettingsFragment();
    }

    // GET /fragments/settings/sa - Situational Awareness settings fragment
    if (path === "/fragments/settings/sa") {
      return await handleSASettingsFragment(ctx);
    }

    // GET /fragments/settings/core-prompts - Settings page fragment
    if (path === "/fragments/settings/core-prompts") {
      return handleSettingsFragment(ctx);
    }

    // GET /fragments/settings/core-prompts/:directory - File list fragment
    const settingsDirMatch = path.match(
      /^\/fragments\/settings\/core-prompts\/([^/]+)$/,
    );
    if (settingsDirMatch) {
      return await handleSettingsFileListFragment(ctx, settingsDirMatch[1]);
    }

    // GET /fragments/settings/file/:directory/:filename - File editor fragment
    const settingsFileMatch = path.match(
      /^\/fragments\/settings\/file\/([^/]+)\/([^/]+)$/,
    );
    if (settingsFileMatch) {
      return await handleSettingsFileEditorFragment(
        ctx,
        settingsFileMatch[1],
        settingsFileMatch[2],
      );
    }

    // GET /fragments/settings/snapshots - Snapshots list fragment
    if (path === "/fragments/settings/snapshots") {
      return await handleSnapshotsFragment(ctx);
    }

    // GET /fragments/settings/snapshots/:id - Snapshot preview fragment
    const snapshotPreviewMatch = path.match(
      /^\/fragments\/settings\/snapshots\/(.+)$/,
    );
    if (snapshotPreviewMatch) {
      return await handleSnapshotPreviewFragment(ctx, snapshotPreviewMatch[1]);
    }

    // Lorebook Fragment Routes
    // GET /fragments/settings/lorebooks - Lorebooks list fragment
    if (path === "/fragments/settings/lorebooks") {
      return handleLorebooksFragment(ctx);
    }

    // GET /fragments/settings/lorebooks/:id - Single lorebook view
    const lorebookDetailMatch = path.match(
      /^\/fragments\/settings\/lorebooks\/([^/]+)$/,
    );
    if (lorebookDetailMatch) {
      return handleLorebookDetailFragment(ctx, lorebookDetailMatch[1]);
    }

    // GET /fragments/settings/lorebooks/:bookId/entries/:entryId/edit - Entry editor
    const lorebookEntryEditMatch = path.match(
      /^\/fragments\/settings\/lorebooks\/([^/]+)\/entries\/([^/]+)\/edit$/,
    );
    if (lorebookEntryEditMatch) {
      return handleLorebookEntryEditFragment(
        ctx,
        lorebookEntryEditMatch[1],
        lorebookEntryEditMatch[2],
      );
    }

    // ========================================
    // Knowledge Graph Fragment Routes
    // ========================================

    // ========================================
    // Entity Core Fragment Routes
    // ========================================

    // GET /fragments/settings/entity-core - Entity Core hub
    if (path === "/fragments/settings/entity-core") {
      return handleEntityCoreFragment(ctx);
    }

    // GET /fragments/settings/entity-core/overview
    if (path === "/fragments/settings/entity-core/overview") {
      return await handleEntityCoreOverview(ctx);
    }

    // GET /fragments/settings/entity-core/llm
    if (path === "/fragments/settings/entity-core/llm") {
      return handleEntityCoreLLM(ctx);
    }

    // GET /fragments/settings/entity-core/embeddings - Embedding overrides
    if (path === "/fragments/settings/entity-core/embeddings") {
      return handleEntityCoreEmbeddingsTab(ctx);
    }

    // GET /fragments/settings/entity-core/graph
    if (path === "/fragments/settings/entity-core/graph") {
      return await handleEntityCoreGraph(ctx);
    }

    // GET /fragments/settings/entity-core/maintenance
    if (path === "/fragments/settings/entity-core/maintenance") {
      return handleEntityCoreMaintenance(ctx);
    }

    // GET /fragments/settings/entity-core/snapshots
    if (path === "/fragments/settings/entity-core/snapshots") {
      return await handleEntityCoreSnapshots(ctx);
    }

    // GET /fragments/entity-core/snapshots/:id - Snapshot preview in Entity Core context
    if (path.startsWith("/fragments/entity-core/snapshots/")) {
      const snapshotId = decodeURIComponent(
        path.slice("/fragments/entity-core/snapshots/".length),
      );
      return await handleEntityCoreSnapshotPreview(ctx, snapshotId);
    }

    // ========================================
    // Memories Fragment Routes
    // ========================================

    // GET /fragments/settings/memories - Memories tabbed view
    if (path === "/fragments/settings/memories") {
      return handleMemoriesFragment(ctx);
    }

    // GET /fragments/settings/memories/consolidation - Consolidation catch-up tab
    if (path === "/fragments/settings/memories/consolidation") {
      return await handleConsolidationFragment(ctx);
    }

    // GET /fragments/settings/memories/instructions - Custom daily memory instructions tab
    if (path === "/fragments/settings/memories/instructions") {
      return await handleInstructionsFragment(ctx);
    }

    // GET /fragments/settings/memories/search?q=... - Search memories
    if (path === "/fragments/settings/memories/search") {
      return await handleMemoriesSearchFragment(
        ctx,
        url ?? new URL("http://localhost"),
      );
    }

    // GET /fragments/settings/memories/:granularity - Memory file list
    const memoriesListMatch = path.match(
      /^\/fragments\/settings\/memories\/([^/]+)$/,
    );
    if (memoriesListMatch) {
      return await handleMemoriesListFragment(
        ctx,
        memoriesListMatch[1],
        url ?? new URL("http://localhost"),
      );
    }

    // GET /fragments/settings/memories/:granularity/:date - Memory editor
    const memoriesEditorMatch = path.match(
      /^\/fragments\/settings\/memories\/([^/]+)\/([^/]+)$/,
    );
    if (memoriesEditorMatch) {
      return await handleMemoriesEditorFragment(
        ctx,
        memoriesEditorMatch[1],
        memoriesEditorMatch[2],
      );
    }

    // ========================================
    // Vault Fragment Routes
    // ========================================

    // GET /fragments/settings/vault - Vault management fragment
    if (path === "/fragments/settings/vault") {
      return await handleVaultFragment(ctx, url ?? new URL("http://localhost"));
    }

    // GET /fragments/settings/vault/list - filtered list region (search box /
    // tag chips swap this). MUST match before the :id pattern below.
    if (path === "/fragments/settings/vault/list") {
      return await handleVaultListFragment(
        ctx,
        url ?? new URL("http://localhost"),
      );
    }

    // GET /fragments/settings/vault/:id - Vault document detail fragment
    const vaultDetailMatch = path.match(
      /^\/fragments\/settings\/vault\/([^/]+)$/,
    );
    if (vaultDetailMatch) {
      return await handleVaultDetailFragment(ctx, vaultDetailMatch[1]);
    }

    // ========================================
    // LLM Settings Fragment Route
    // ========================================

    // GET /fragments/settings/llm - LLM settings hub (profile cards)
    if (path === "/fragments/settings/llm") {
      return handleLLMSettingsFragment(ctx);
    }

    // GET /fragments/settings/llm/embeddings - Embeddings tab in Model Settings
    if (path === "/fragments/settings/llm/embeddings") {
      return await handleEmbeddingsTabFragment(ctx);
    }

    // GET /fragments/settings/llm/new - New profile form
    if (path === "/fragments/settings/llm/new") {
      return handleLLMProfileEditFragment(ctx);
    }

    // GET /fragments/settings/llm/:id - Edit existing profile form
    const llmProfileMatch = path.match(/^\/fragments\/settings\/llm\/([^/]+)$/);
    if (llmProfileMatch && method === "GET") {
      return handleLLMProfileEditFragment(ctx, llmProfileMatch[1]);
    }

    // GET /fragments/settings/connections - External connections hub fragment
    if (path === "/fragments/settings/connections") {
      return handleConnectionsSettingsFragment(ctx);
    }

    // GET /fragments/settings/connections/discord - Discord connection settings fragment
    if (path === "/fragments/settings/connections/discord") {
      return handleConnectionsDiscordFragment(ctx);
    }

    // ========================================
    // Discord Gateway Fragment Routes
    // ========================================

    // GET /fragments/discord - Discord hub view
    if (path === "/fragments/discord") {
      const { renderDiscordHub } = await import("./templates.ts");
      const conversations = ctx.db.listConversationsBySource("discord");
      const gateway = ctx.getDiscordGateway();
      // Fix up conversation titles that contain channel IDs instead of names
      if (gateway) {
        for (const conv of conversations) {
          const ch = conv.sourceChannelId
            ? gateway.getChannels().get(conv.sourceChannelId)
            : undefined;
          if (ch?.name && conv.sourceServerName) {
            conv.title = `${conv.sourceServerName} > #${ch.name}`;
          } else if (ch?.name && !conv.sourceServerId) {
            conv.title = `DM > ${ch.name}`;
          }
        }
      }

      // Group channels by guild for hub display
      const channelsByGuild = new Map<
        string,
        Array<{ id: string; name: string }>
      >();
      if (gateway) {
        for (const [, ch] of gateway.getChannels()) {
          if (ch.type === 0 && ch.guild_id) {
            const list = channelsByGuild.get(ch.guild_id) ?? [];
            list.push({ id: ch.id, name: ch.name });
            channelsByGuild.set(ch.guild_id, list);
          }
        }
      }

      const html = renderDiscordHub({
        connected: gateway?.isConnected() ?? false,
        botUsername: gateway?.getBotUsername() ?? null,
        guildCount: gateway?.getGuilds().size ?? 0,
        guilds: [...(gateway?.getGuilds().entries() ?? [])].map(([id, g]) => ({
          id,
          name: g.name,
          memberCount: g.member_count,
          channels: channelsByGuild.get(id) ?? [],
        })),
        conversations,
        gatewayConfig: ctx.getDiscordGatewayConfig(),
      });
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // GET /fragments/discord/channel/:channelId - Discord channel chat view
    if (path.match(/^\/fragments\/discord\/channel\//)) {
      const { renderDiscordChannelView } = await import("./templates.ts");
      const channelId = path.replace("/fragments/discord/channel/", "");
      const conv = ctx.db.getConversationByChannel(channelId);
      const messages = conv ? ctx.db.getMessages(conv.id) : [];
      let entityName = "Assistant";
      try {
        const gs = JSON.parse(
          await Deno.readTextFile(
            `${this.config.dataRoot}/.psycheros/general-settings.json`,
          ),
        );
        if (gs.entityName) entityName = gs.entityName;
      } catch {
        // fall back to default entityName if settings file is missing or malformed
      }
      // Look up channel mode and real name from gateway
      let channelMode: string | undefined;
      let realChannelName: string | undefined;
      const gwConfig = ctx.getDiscordGatewayConfig();
      const gateway = ctx.getDiscordGateway();
      if (channelId) {
        // Look up real name from gateway channel cache
        const cached = gateway?.getChannels()?.get(channelId);
        if (cached?.name) realChannelName = cached.name;
        // Look up mode from config
        if (gwConfig) {
          for (const server of gwConfig.servers) {
            const ch = server.channels.find((c) => c.channelId === channelId);
            if (ch) {
              channelMode = ch.mode;
              break;
            }
          }
        }
      }
      const html = renderDiscordChannelView(
        conv,
        messages,
        entityName,
        channelMode,
        realChannelName,
      );
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // GET /fragments/discord/dm-queue - DM approval queue view

    // GET /fragments/settings/connections/home - Home automation settings fragment
    if (path === "/fragments/settings/connections/home") {
      return handleConnectionsHomeFragment(ctx);
    }

    // GET /fragments/settings/connections/lovense - Lovense settings fragment
    if (path === "/fragments/settings/connections/lovense") {
      return handleConnectionsLovenseFragment(ctx);
    }

    // GET /fragments/settings/connections/buttplug - Buttplug settings fragment
    if (path === "/fragments/settings/connections/buttplug") {
      return handleConnectionsButtplugFragment(ctx);
    }

    // GET /fragments/settings/vision - Vision settings fragment
    if (path === "/fragments/settings/vision") {
      return handleVisionSettingsFragment(ctx);
    }

    // GET /fragments/settings/vision/generators - Generators tab content
    if (path === "/fragments/settings/vision/generators") {
      return handleVisionGeneratorsFragment(ctx);
    }

    // GET /fragments/settings/vision/captioning - Legacy captioning editor
    // path — now opens the ACTIVE captioner's editor (or a fresh one).
    if (path === "/fragments/settings/vision/captioning") {
      return handleVisionCaptionerFragment(
        ctx,
        ctx.getImageGenSettings().activeCaptionerId,
      );
    }

    // GET /fragments/settings/vision/captioner/new - New captioner profile
    if (path === "/fragments/settings/vision/captioner/new") {
      return handleVisionCaptionerFragment(ctx, null);
    }

    // GET /fragments/settings/vision/captioner/:id - Captioner editor
    const visionCaptionerMatch = path.match(
      /^\/fragments\/settings\/vision\/captioner\/([^/]+)$/,
    );
    if (visionCaptionerMatch) {
      return handleVisionCaptionerFragment(ctx, visionCaptionerMatch[1]);
    }

    // GET /fragments/settings/vision/anchors - Anchors tab content
    if (path === "/fragments/settings/vision/anchors") {
      return handleVisionAnchorsFragment(ctx);
    }

    // GET /fragments/settings/vision/gallery - Gallery tab content
    if (path === "/fragments/settings/vision/gallery") {
      return handleVisionGalleryFragment(ctx);
    }

    // GET /fragments/settings/vision/image-gen/new - Create new generator slot
    if (path === "/fragments/settings/vision/image-gen/new") {
      return handleVisionImageGenSlotFragment(ctx, crypto.randomUUID());
    }

    // GET /fragments/settings/vision/image-gen/:id - Image gen slot settings fragment
    const visionImageGenSlotMatch = path.match(
      /^\/fragments\/settings\/vision\/image-gen\/([^/]+)$/,
    );
    if (visionImageGenSlotMatch) {
      return handleVisionImageGenSlotFragment(ctx, visionImageGenSlotMatch[1]);
    }

    // Serve generated images from .psycheros/generated-images/
    if (path.startsWith("/generated-images/")) {
      return handleServeImageFile(ctx, path);
    }

    // Serve anchor images from .psycheros/anchors/
    if (path.startsWith("/anchors/")) {
      return handleServeImageFile(ctx, path);
    }

    // Serve chat attachments from .psycheros/chat-attachments/
    if (path.startsWith("/chat-attachments/")) {
      return handleServeImageFile(ctx, path);
    }

    // Serve audio clips, uploaded audio and the entity's clips from
    // .psycheros/audio/ — with byte ranges, which <audio> asks for.
    if (path.startsWith("/audio/")) {
      return await handleServeAudio(
        ctx,
        request ?? new Request("http://localhost/audio/"),
        path,
      );
    }

    // Serve motion clips from .psycheros/avatar/animations/ (flat, .bvh
    // / .vrma — checked BEFORE the parent prefix, which would 403 the
    // subpath). Manifest URLs carry ?v=<mtime> so a replaced file is a
    // NEW cache key; the long cache is safe.
    if (path.startsWith("/avatar-assets/animations/")) {
      const filename = path.slice("/avatar-assets/animations/".length);
      const ext = filename.split(".").pop()?.toLowerCase();
      if (!/^[A-Za-z0-9._-]+$/.test(filename) || !ext || ext === filename) {
        return new Response("Not found", { status: 404 });
      }
      if (ext !== "bvh" && ext !== "vrma") {
        return new Response("Not found", { status: 404 });
      }
      try {
        const data = await Deno.readFile(
          join(
            this.config.dataRoot,
            ".psycheros",
            "avatar",
            "animations",
            filename,
          ),
        );
        return new Response(data, {
          headers: {
            "Content-Type": ext === "vrma"
              ? "model/gltf-binary"
              : "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=86400",
          },
        });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }

    // Serve avatar images from .psycheros/avatar/
    if (path.startsWith("/avatar-assets/")) {
      return handleServeImageFile(ctx, path);
    }

    // Serve scene images from .psycheros/scenes/ (long-cached; URLs carry
    // an mtime version so a replaced image busts the cache — scenes.ts
    // builds them).
    {
      const stageAssetMatch = path.match(
        /^\/stage-assets\/scenes\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)$/,
      );
      if (stageAssetMatch) {
        const [, key, file] = stageAssetMatch;
        const ext = (file.split(".").pop() ?? "").toLowerCase();
        if (!["jpg", "jpeg", "png", "webp"].includes(ext)) {
          return new Response("Not found", { status: 404 });
        }
        try {
          const data = await Deno.readFile(
            join(sceneDir(this.config.dataRoot, key), file),
          );
          return new Response(data, {
            headers: {
              "Content-Type": `image/${ext === "jpg" ? "jpeg" : ext}`,
              "Cache-Control": "public, max-age=31536000, immutable",
              "Access-Control-Allow-Origin": "*",
            },
          });
        } catch {
          return new Response("Not found", { status: 404 });
        }
      }
    }

    // GET /fragments/settings/tools - Tools settings UI fragment
    if (path === "/fragments/settings/tools") {
      return handleToolsSettingsFragment(ctx);
    }

    // GET /fragments/settings/skills/new - New skill editor fragment
    if (path === "/fragments/settings/skills/new") {
      return await handleSkillEditorFragment(ctx, null);
    }

    // GET /fragments/settings/skills/edit/:name - Skill editor fragment
    const skillEditorMatch = path.match(
      /^\/fragments\/settings\/skills\/edit\/([^/]+)$/,
    );
    if (skillEditorMatch) {
      return await handleSkillEditorFragment(ctx, skillEditorMatch[1]);
    }

    if (path === "/fragments/settings/plugins") {
      const { renderPluginsSettings } = await import("./templates.ts");
      return new Response(
        renderPluginsSettings(
          await this.getPluginStatuses(),
          await this.pluginInstaller.listUnmanagedCustomTools(),
        ),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/plugins/list — Plugins tab panel (tab swap)
    if (path === "/fragments/settings/plugins/list") {
      const { renderPluginsTabPanel } = await import("./templates.ts");
      return new Response(
        renderPluginsTabPanel(
          await this.getPluginStatuses(),
          await this.pluginInstaller.listUnmanagedCustomTools(),
        ),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/plugins/mcp — MCP Servers tab panel
    if (path === "/fragments/settings/plugins/mcp") {
      const { renderMcpServersTab } = await import("./templates.ts");
      return new Response(
        renderMcpServersTab(await getMcpServersViewModel(ctx)),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/flux — Flux nervous-system settings card.
    if (path === "/fragments/settings/flux") {
      const { renderFluxSettings } = await import("./templates.ts");
      const profiles = this.llmProfileSettings.profiles.map((p) => ({
        id: p.id,
        name: p.name,
        model: p.model,
        workerModel: p.workerModel,
      }));
      return new Response(
        renderFluxSettings(
          this.fluxSettings,
          this.fluxManager !== null,
          profiles,
          this.llmProfileSettings.activeProfileId ?? null,
        ),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/avatar — Avatar display settings card.
    if (path === "/fragments/settings/avatar") {
      const { renderAvatarSettings } = await import("./templates.ts");
      const modelOnDisk =
        (await moodModelOnDisk(this.config.dataRoot, "int8")) ||
        (await moodModelOnDisk(this.config.dataRoot, "fp32"));
      return new Response(
        renderAvatarSettings(
          this.avatarSettings,
          await scanLooks(this.config.dataRoot),
          modelOnDisk,
          null,
          this.pluginManager.declaredAvatarSources(),
        ),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/stage (+ /stage/avatar — the tab row's own
    // target; the tab buttons never worked without it) — the Stage card's
    // Avatar tab. The legacy /fragments/settings/avatar path renders the
    // same view.
    if (
      path === "/fragments/settings/stage" ||
      path === "/fragments/settings/stage/avatar"
    ) {
      const { renderAvatarSettings } = await import("./templates.ts");
      const modelOnDisk =
        (await moodModelOnDisk(this.config.dataRoot, "int8")) ||
        (await moodModelOnDisk(this.config.dataRoot, "fp32"));
      const looks = await scanLooks(this.config.dataRoot);
      return new Response(
        renderAvatarSettings(
          this.avatarSettings,
          looks,
          modelOnDisk,
          // The shared library section renders when any 3D look exists.
          looks.some((l) => l.source === "vrm")
            ? await listMotionPool(this.config.dataRoot, "shared")
            : null,
          this.pluginManager.declaredAvatarSources(),
        ),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/stage/scenes — the Scenes tab (the scene
    // library hub).
    if (path === "/fragments/settings/stage/scenes") {
      const { renderScenesSettings } = await import("./templates.ts");
      return new Response(
        renderScenesSettings(
          getScenes(),
          getStageGlobals(),
          (this.imageGenSettings?.generators ?? []).filter((g) => g.enabled),
        ),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/stage/scenes/new — create mode. GET
    // /fragments/settings/stage/scenes/:key — one scene's edit sub-view
    // (the look-edit-view pattern).
    const sceneViewMatch = path.match(
      /^\/fragments\/settings\/stage\/scenes\/([a-z0-9-]+)$/,
    );
    if (sceneViewMatch) {
      const key = sceneViewMatch[1] === "new" ? null : sceneViewMatch[1];
      const { renderSceneEditView } = await import("./templates.ts");
      const scene = key ? await getScene(this.config.dataRoot, key) : null;
      if (key && !scene) return new Response("Not Found", { status: 404 });
      return new Response(renderSceneEditView(scene), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // GET /fragments/settings/avatar/looks/new — create mode (the same
    // edit view, no key yet). GET /fragments/settings/avatar/looks/:key —
    // one look's edit sub-view (the LLM-profile-edit pattern; the hub
    // lives on the main avatar settings page).
    const lookViewMatch = path.match(
      /^\/fragments\/settings\/avatar\/looks\/([a-z0-9-]+)$/,
    );
    if (lookViewMatch) {
      const key = lookViewMatch[1] === "new" ? null : lookViewMatch[1];
      const { renderLookEditView } = await import("./templates.ts");
      const look = key ? await getLook(this.config.dataRoot, key) : null;
      if (key && !look) return new Response("Not Found", { status: 404 });
      // Custom sources: the declaring plugin owns the look's ASSETS
      // section (rendered inline). Disabled or missing plugin → a quiet
      // explanatory note instead.
      let pluginSection = "";
      if (look && !["image", "sprites", "vrm"].includes(look.source)) {
        const declared = this.pluginManager
          .declaredAvatarSources()
          .find((d) => d.source === look.source);
        const note = (text: string) =>
          `<section class="theme-section"><p class="theme-section-desc">${text}</p></section>`;
        if (!declared) {
          pluginSection = note(
            `No installed plugin declares the source "${look.source}" — its renderer can't load.`,
          );
        } else if (!declared.enabled) {
          pluginSection = note(
            `The ${declared.pluginName} plugin is disabled — enable it in Plugins to manage this look's assets and render it.`,
          );
        } else {
          const services = this.pluginManager.getServices(
            declared.pluginId,
          );
          // A plugin that exports no lookFragment keeps a look's setup
          // with the plugin — nothing of the look's is here to upload.
          const html = services && declared.hasLookFragment
            ? await this.pluginManager.renderLookFragment(
              look.source,
              look,
              {
                statePath: services.statePath,
                env: services.env,
                targetElementId: `look-${look.key}-plugin`,
              },
            )
            : null;
          pluginSection = html ??
            note(
              declared.hasLookFragment
                ? `The ${declared.pluginName} plugin doesn't render a section for this look.`
                : `The ${declared.pluginName} plugin keeps this look's setup with the plugin — there are no files to manage here.`,
            );
        }
      }
      return new Response(
        renderLookEditView(
          look,
          look !== null &&
            look.key === getAvatarSettingsGlobals().defaultLook,
          pluginSection,
          // Every declared source: the enabled ones join the create
          // form, and all of them name a look's medium.
          this.pluginManager.declaredAvatarSources(),
          // The snapshot reference (anchor.<ext>), probed at render —
          // not a scan asset.
          look ? await findLookAnchor(this.config.dataRoot, look.key) : null,
          // The Animations section's manifest (vrm looks only).
          look?.source === "vrm"
            ? await listMotionPool(this.config.dataRoot, look.key)
            : null,
        ),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/plugins/<id> — plugin-owned settings page.
    // Reachable even when the plugin is disabled, so operators can configure
    // credentials before enabling. The plugin's settingsFragment callback
    // returns the inner HTML; the host wraps it in standard settings chrome.
    const pluginSettingsMatch = path.match(
      /^\/fragments\/settings\/plugins\/([^/]+)$/,
    );
    if (pluginSettingsMatch) {
      const pluginId = decodeURIComponent(pluginSettingsMatch[1]);
      if (!this.pluginManager.hasSettings(pluginId)) {
        return new Response("Not Found", { status: 404 });
      }
      const services = this.pluginManager.getServices(pluginId);
      if (!services) {
        return new Response("Not Found", { status: 404 });
      }
      const targetElementId = `plugin-settings-${pluginId}`;
      try {
        const fragment = await this.pluginManager.renderSettingsFragment(
          pluginId,
          {
            statePath: services.statePath,
            env: services.env,
            targetElementId,
          },
        );
        const status = (await this.getPluginStatuses()).find((s) =>
          s.id === pluginId
        );
        const { renderPluginOwnedSettings } = await import("./templates.ts");
        return new Response(
          renderPluginOwnedSettings(
            status?.name ?? pluginId,
            pluginId,
            fragment,
          ),
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      } catch (error) {
        console.error(
          `[Plugins] Failed to render settings fragment for ${pluginId}:`,
          error,
        );
        return new Response("Internal Server Error", { status: 500 });
      }
    }

    // ========================================
    // Pulse Fragment Routes
    // ========================================

    // GET /fragments/settings/pulse - Main Pulse tabbed view
    if (path === "/fragments/settings/pulse") {
      return handlePulseFragment(ctx);
    }

    // GET /fragments/settings/pulse/new - New Pulse editor
    if (path === "/fragments/settings/pulse/new") {
      return handlePulseNewFragment(ctx);
    }

    // GET /fragments/settings/pulse/log - Execution log
    if (path === "/fragments/settings/pulse/log") {
      return handlePulseLogFragment(
        ctx,
        url ?? new URL(`http://localhost${path}`),
      );
    }

    // GET /fragments/settings/pulse/list - Prompt list partial
    if (path === "/fragments/settings/pulse/list") {
      return handlePulseListFragment(ctx);
    }

    // GET /fragments/settings/pulse/:id/edit - Edit Pulse editor
    const pulseEditMatch = path.match(
      /^\/fragments\/settings\/pulse\/([^/]+)\/edit$/,
    );
    if (pulseEditMatch) {
      return handlePulseEditFragment(ctx, pulseEditMatch[1]);
    }

    // ========================================
    // Admin Panel Fragment Routes
    // ========================================

    // GET /fragments/admin - Admin hub
    if (path === "/fragments/admin") {
      return handleAdminFragment(ctx);
    }

    // GET /fragments/admin/logs - Log viewer
    if (path === "/fragments/admin/logs") {
      return handleAdminLogsFragment(ctx);
    }

    // GET /fragments/admin/diagnostics - Diagnostics dashboard
    if (path === "/fragments/admin/diagnostics") {
      return await handleAdminDiagnosticsFragment(ctx);
    }

    // GET /fragments/admin/jobs - Scheduled jobs dashboard
    if (path === "/fragments/admin/jobs") {
      return handleAdminJobsFragment(ctx);
    }

    // GET /fragments/admin/actions - Actions panel
    if (path === "/fragments/admin/actions") {
      return handleAdminActionsFragment(ctx);
    }

    // GET /fragments/admin/entity-data - Entity Data tab
    if (path === "/fragments/admin/entity-data") {
      return handleAdminEntityDataFragment(ctx);
    }

    // GET /fragments/voice-call/:conversationId - Voice call overlay fragment
    const voiceCallMatch = path.match(/^\/fragments\/voice-call\/([^/]+)$/);
    if (voiceCallMatch) {
      return handleVoiceCallFragment(ctx, voiceCallMatch[1]);
    }

    // GET /fragments/flux/:conversationId - Flux overlay fragment
    // (conversation-hosted consciousness; the app shell's flux.js mounts
    // this — config tags only, no executable script in the fragment).
    const fluxOverlayMatch = path.match(/^\/fragments\/flux\/([^/]+)$/);
    if (fluxOverlayMatch) {
      if (!this.fluxSettings.enabled) return fluxDisabled();
      const conv = this.db.getConversation(fluxOverlayMatch[1]);
      if (!conv) return new Response("Conversation not found", { status: 404 });
      const { renderFluxOverlayView } = await import("./templates.ts");
      let fluxUserName = "the user";
      const fluxEntityName = await this.readEntityName();
      try {
        const gsText = await Deno.readTextFile(
          `${this.config.dataRoot}/.psycheros/general-settings.json`,
        );
        const gs = JSON.parse(gsText) as { userName?: string };
        if (gs.userName?.trim()) fluxUserName = gs.userName.trim();
      } catch {
        // fall back to generic
      }
      const health = this.fluxManager?.getOrganHealth() ?? null;
      return new Response(
        renderFluxOverlayView(
          conv.id,
          fluxEntityName,
          fluxUserName,
          conv.title ?? "a conversation",
          {
            state: this.fluxManager
              ? (this.fluxPaused ? "paused" : "running")
              : "stopped",
            moodState: this.fluxManager?.getMoodState() ?? null,
            organHealth: health,
          },
        ),
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    // GET /fragments/settings/voice - The Audio settings page, on its
    // first tab
    if (path === "/fragments/settings/voice") {
      return await handleAudioSettingsFragment(ctx, "profiles", true);
    }

    // GET /fragments/settings/voice/<tab> - One tab of the Audio settings
    // (what a tab click swaps in)
    const audioTabMatch = path.match(
      /^\/fragments\/settings\/voice\/(profiles|calls|clips)$/,
    );
    if (audioTabMatch) {
      return await handleAudioSettingsFragment(
        ctx,
        audioTabMatch[1] as "profiles" | "calls" | "clips",
      );
    }

    // GET /fragments/settings/voice/listening/new - New listening service
    if (path === "/fragments/settings/voice/listening/new") {
      return handleListeningEditFragment(ctx, null);
    }

    // GET /fragments/settings/voice/listening/:id - Edit a listening service
    const listeningMatch = path.match(
      /^\/fragments\/settings\/voice\/listening\/([^/]+)$/,
    );
    if (listeningMatch) {
      return handleListeningEditFragment(ctx, listeningMatch[1]);
    }

    // GET /fragments/settings/voice/new - New voice
    if (path === "/fragments/settings/voice/new") {
      return handleVoiceEditFragment(ctx, null);
    }

    // GET /fragments/settings/voice/:id - Edit a voice
    const voiceProfileMatch = path.match(
      /^\/fragments\/settings\/voice\/([^/]+)$/,
    );
    if (voiceProfileMatch) {
      return handleVoiceEditFragment(ctx, voiceProfileMatch[1]);
    }

    // GET /backgrounds/:filename - Serve background image files
    if (path.startsWith("/backgrounds/")) {
      const filename = path.replace("/backgrounds/", "");
      return await handleServeBackground(ctx, filename);
    }

    const pluginAssetMatch = path.match(/^\/plugins\/([^/]+)\/(.+)$/);
    if (pluginAssetMatch) {
      return await this.pluginManager.serveAsset(
        pluginAssetMatch[1],
        pluginAssetMatch[2],
      );
    }

    // Serve static files from web/ directory
    return await handleStaticFile(ctx, path);
  }
}
