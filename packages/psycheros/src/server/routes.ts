/**
 * Route Handlers
 *
 * HTTP route handlers for the Psycheros server. Handles serving the web UI,
 * API endpoints for conversation management, and SSE streaming for
 * chat responses.
 *
 * @module
 */

import type { SSEEvent, TurnMetrics } from "../types.ts";
import { saveVaultSettings } from "../vault/settings.ts";
import type { DBClient } from "../db/mod.ts";
import type { Message } from "../types.ts";
import { archiveIfAvailable } from "../backup/mod.ts";
import type {
  ChatImageUrlPart,
  LLMClient,
  LLMConnectionProfile,
  LLMProfileSettings,
  LLMSettings,
} from "../llm/mod.ts";
import type { WebSearchSettings } from "../llm/mod.ts";
import type {
  BLESettings,
  ButtplugSettings,
  DiscordGatewayConfig,
  DiscordSettings,
  HomeSettings,
  LovenseSettings,
} from "../llm/mod.ts";
import { dispatchDeviceControl } from "../tools/control-device.ts";
import { buildAvatarStanza } from "../avatar/mod.ts";
import { buildSceneStanza, setStageDials } from "../stage/mod.ts";
import {
  type LovenseToyWire,
  normalizeToyFunctions,
} from "../tools/control-lovense.ts";
import {
  type ChunkParams,
  type DownloadStatus,
  EMBEDDING_PRESETS,
  type EmbeddingSettings,
  type EntityCoreEmbeddingSettings,
  getDownloadManager,
  readActiveDimension,
  type ReEmbedSnapshot,
  resolveDimension,
  resolveEntityCoreEmbeddingConfig,
} from "../embeddings/mod.ts";
import type {
  EntityCoreLLMSettings,
  ImageGenConfig,
  ImageGenSettings,
} from "../llm/mod.ts";
import type {
  CaptionerConfig,
  CaptioningSettings,
} from "../llm/image-gen-settings.ts";
import {
  getActiveCaptioning,
  getCaptioningFor,
  preserveCaptionerKeys,
} from "../llm/image-gen-settings.ts";
import {
  createDefaultProfile,
  getDefaultDiscordSettings,
  getDefaultImageGenSettings,
  getDefaultWebSearchSettings,
  LLMError,
  loadBLESettings,
  maskDiscordSettings,
  maskImageGenSettings,
  maskProfileSettings,
  maskWebSearchSettings,
} from "../llm/mod.ts";
import { getActiveProfile } from "../llm/settings.ts";
import { readWorkspaceEntityName } from "../workspace/mod.ts";
import { createClientFromProfile } from "../llm/client.ts";
import {
  clampRagMaxChunks,
  loadMemorySettings,
  saveMemorySettings,
} from "../memory/memory-settings.ts";
import { DEFAULT_CUTOFF_HOUR } from "../memory/date-utils.ts";
import {
  bulletsFromElsewhere,
  getDownstreamPeriod,
  judgeChatTags,
  pruneBackups,
  stampedBackupName,
  summarizeDay,
  withBullets,
} from "../memory/mod.ts";
import { getDisplayTimezone } from "../pulse/timezone.ts";
import {
  AUDIO_PLACEHOLDER,
  type AudioDeps,
  audioUsage,
  loadAudioSettings,
  resolveAudioAttachment,
  testListeningProfile,
} from "../audio/mod.ts";
import {
  decideLibraryLocation,
  dirSizeBytes,
  generatedFullsDir,
  libraryLocation,
  type LibraryLocationReason,
  libraryRoot,
  loadImageLibrarySettings,
  readMountTable,
  resolveImageFull,
  saveImageLibrarySettings,
  thumbCandidates,
  thumbsDir,
  uploadsFullsDir,
  verifyLibrary,
} from "../image-library/mod.ts";
import { existsSync } from "@std/fs";
import { join, toFileUrl } from "@std/path";
import { captionImage } from "../tools/describe-image.ts";
import { generateThumbnail } from "../utils/thumbnail.ts";
import {
  getMediaType as getImageMediaType,
  runImageGenerator,
  uint8ToBase64,
} from "../tools/generate-image.ts";
import type { ToolRegistry } from "../tools/mod.ts";
import {
  getMcpServerManager,
  loadMcpServersSettings,
  MCP_SERVER_ID_RE,
  type McpServerConfig,
  saveMcpServersSettings,
} from "../mcp-servers/mod.ts";
import type { ToolsSettings } from "../tools/mod.ts";
import type { Tool } from "../tools/types.ts";
import {
  AVAILABLE_TOOLS,
  loadCustomTools,
  TOOL_CATEGORIES,
} from "../tools/mod.ts";
import type { RAGConfig } from "../rag/mod.ts";
import type { ConversationRAG } from "../rag/conversation.ts";
import type { MCPClient } from "../mcp-client/mod.ts";
import { IdentityFileManager } from "../tools/identity-helpers.ts";
import type { LorebookManager } from "../lorebook/mod.ts";
import type { VaultManager } from "../vault/mod.ts";
import type { VaultDocument } from "../vault/types.ts";
import {
  EntityTurn,
  type EntityYield,
  generateAndSetTitle,
} from "../entity/mod.ts";
import { createSSEEncoder, createSSEResponse } from "./sse.ts";
import {
  type EntityCoreOverviewData,
  escapeHtml,
  type GeneralSettings,
  getFirstPaintThemeOverride,
  getThemeMetaColor,
  type MetricsMap,
  renderAppShell,
  renderAudioSettingsPage,
  renderButtplugSettings,
  renderChatFontControls,
  renderChatView,
  renderConnectionsDiscordSettings,
  renderConnectionsSettings,
  renderConsolidationComplete,
  renderConsolidationRunning,
  renderConsolidationTab,
  renderConversationItem,
  renderConversationList,
  renderCorePromptsSettings,
  // renderECConsolidationComplete, // removed — consolidation runs automatically on startup
  // renderECConsolidationRunning,
  renderECEmbeddingPurgeComplete,
  renderECEmbeddingPurgeRunning,
  renderECEmbeddingRebuildComplete,
  renderECEmbeddingRebuildRunning,
  renderEmbeddingsTab,
  renderEntityCoreEmbeddings,
  renderEntityCoreGraph,
  renderEntityCoreHub,
  renderEntityCoreLLM,
  renderEntityCoreMaintenance,
  renderEntityCoreOverview,
  renderEntityCoreSnapshotPreview,
  renderEntityCoreSnapshots,
  renderEntryEditor,
  renderFileEditor,
  renderFileList,
  renderGeneralSettings,
  renderHomeSettings,
  renderImageGenSlotSettings,
  renderInstructionsTab,
  renderListeningEditPage,
  renderLLMProfileEdit,
  renderLLMProfileHub,
  renderLorebookDetailView,
  renderLorebooksView,
  renderLovenseSettings,
  renderMemoriesView,
  renderMemoryEditor,
  renderMemoryList,
  renderMemorySearchResults,
  renderMessages,
  renderModelSettingsShell,
  renderSASettings,
  renderSaveError,
  renderSaveSuccess,
  renderSettingsHub,
  renderSnapshotPreview,
  renderSnapshotsView,
  renderToolsSettings,
  renderUserMessage,
  renderVisionAnchorsTab,
  renderVisionCaptionerPage,
  renderVisionGalleryTab,
  renderVisionGeneratorsTab,
  renderVisionSettings,
  renderVoiceCallView,
  renderVoiceEditPage,
  renderWorkspaceTerminal,
  setRenderTtsAvailable,
} from "./templates.ts";
import {
  deleteConversation,
  deleteConversations,
  updateConversationTitle,
  updateMessageContent,
} from "./state-changes.ts";
import { generateUIUpdates, renderAsOobSwaps } from "./ui-updates.ts";
import { MAX_SSE_MESSAGE_SIZE, SSE_TRUNCATION_SUFFIX } from "../constants.ts";
import { getBroadcaster } from "./broadcaster.ts";
import { getDeviceBridge } from "./device-bridge.ts";
import {
  getWearableConnectionManager,
  getWearableDataCache,
  isStreamId,
} from "../wearable/mod.ts";
import type { WearableMessage } from "../wearable/mod.ts";
import type { EventRule } from "../wearable/event-rules.ts";
import { loadEventRules, saveEventRules } from "../wearable/event-rules.ts";
import {
  deleteSubscription as deletePushSubscription,
  loadOrGenerateKeys,
  saveSubscription,
} from "../push/mod.ts";
import {
  loadNotificationSettings,
  saveNotificationSettings,
  sendTestNotification,
} from "../notifications/mod.ts";
import { renderMarkdown } from "./markdown.ts";
import {
  applyVoiceSettingsPatch,
  callListening,
  callVoice,
  composeCallProfile,
  isMaskedApiKey,
  listeningConfigured,
  maskVoiceSettings,
  normalizeListening,
  normalizeVoice,
  removeListening,
  removeVoice,
  restoreProfileKeys,
  type SttProfile,
  ttsConfigured,
  ttsOnly,
  type TtsProfile,
  upsertListening,
  upsertVoice,
  type VoiceProfile,
  type VoiceSettings,
  type VoiceSettingsPatch,
} from "../llm/voice-settings.ts";
import { maskApiKey } from "../llm/settings.ts";
import { VoiceSessionManager } from "../voice/mod.ts";
import type { VoiceFrameResolver } from "../voice/pipeline.ts";
import {
  FLAVOR_LABEL,
  IS_PRERELEASE,
  IS_STAGING,
  VERSION,
  VERSION_BASE,
  VERSION_SUFFIX,
} from "../version.ts";
import { getServerStartTime } from "./diagnostics.ts";
import entityCoreDenoJson from "../../../entity-core/deno.json" with {
  type: "json",
};
import type { PluginManager } from "../plugins/mod.ts";
import { standardFluxBlock } from "../flux/mode-note.ts";
import {
  CHAT_FONTS,
  chatFontFirstPaintCss,
  type ChatFontId,
  deleteUploadedFont,
  MAX_UPLOADED_FONT_BYTES,
  readUploadedFont,
  resolveChatFont,
  saveUploadedFont,
  sniffFontFormat,
  uploadedFontContentType,
  uploadedFontPath,
} from "./chat-font.ts";
import { getFluxHostConversationId } from "../flux/host-state.ts";
import { streamTTS } from "../voice/tts.ts";
import {
  applyTTSPronunciation,
  prepareSpeechText,
} from "../voice/pronunciation.ts";
import {
  triggerFluxTurnInSession,
  triggerRoutedSessionTurn,
} from "../flux/mod.ts";

/**
 * Context passed to route handlers containing dependencies.
 */
export interface RouteContext {
  /** Database client for persistence */
  db: DBClient;
  /** LLM client for chat completions */
  llm: LLMClient;
  /** Tool registry getter for tool execution */
  tools: () => ToolRegistry;
  /**
   * Source root — used for serving static web/ assets, source-relative
   * reads, templates, etc.
   */
  projectRoot: string;
  /**
   * Data root — where user-mutable runtime state lives (.psycheros/,
   * identity/, .snapshots/, memories/).
   * Equal to projectRoot when PSYCHEROS_DATA_DIR is unset.
   */
  dataRoot: string;
  /** Pulse engine for autonomous entity prompts */
  pulseEngine?: import("../pulse/mod.ts").PulseEngine;
  /** Called when the display timezone changes (Main Settings save) —
   * resyncs schedule evaluation into the new zone. */
  onDisplayTimezoneChanged?: (timezone: string | null) => void;
  /** Optional flux nervous-system manager (when flux is enabled). */
  fluxManager?: import("../../../entity-flux/src/mod.ts").FluxManager;
  /** Flux settings (always present — defaults when flux is disabled). */
  fluxSettings: import("../../../entity-flux/src/mod.ts").FluxSettings;
  /** Durable scheduler — schedules and job_runs. */
  scheduler?: import("../scheduler/mod.ts").Scheduler;
  /** Optional chat RAG for searching conversation history */
  chatRAG?: ConversationRAG;
  /** RAG configuration */
  ragConfig?: Partial<RAGConfig>;
  /** Whether memory summarization is enabled */
  memoryEnabled?: boolean;
  /** Optional MCP client for syncing with entity-core */
  mcpClient?: MCPClient;
  /** Optional lorebook manager for world info */
  lorebookManager?: LorebookManager;
  /** Optional vault manager for document storage */
  vaultManager?: VaultManager;
  /** Get current LLM settings (derived from active profile) */
  getLLMSettings: () => LLMSettings;
  /** Update LLM settings and hot-reload */
  updateLLMSettings: (settings: LLMSettings) => Promise<void>;
  /** Get current LLM profile settings (all profiles + active ID) */
  getLLMProfileSettings: () => import("../llm/mod.ts").LLMProfileSettings;
  /** Update LLM profile settings and hot-reload */
  updateLLMProfileSettings: (
    settings: import("../llm/mod.ts").LLMProfileSettings,
  ) => Promise<void>;
  /** Get the currently active LLM connection profile */
  getActiveLLMProfile: () =>
    | import("../llm/mod.ts").LLMConnectionProfile
    | null;
  /** Set the active LLM profile by ID */
  setActiveProfile: (profileId: string) => Promise<void>;
  /** Get current web search settings */
  getWebSearchSettings: () => WebSearchSettings;
  /** Update web search settings and hot-reload tool registry */
  updateWebSearchSettings: (settings: WebSearchSettings) => Promise<void>;
  /** Get current Discord settings */
  getDiscordSettings: () => DiscordSettings;
  /** Update Discord settings and hot-reload tool registry */
  updateDiscordSettings: (settings: DiscordSettings) => Promise<void>;
  /** Get current Discord gateway configuration */
  getDiscordGatewayConfig: () => DiscordGatewayConfig;
  /** Update Discord gateway configuration */
  updateDiscordGatewayConfig: (config: DiscordGatewayConfig) => Promise<void>;
  /** Get the Discord gateway client (for status checks) */
  getDiscordGateway: () =>
    | import("../discord/gateway.ts").DiscordGatewayClient
    | null;
  /** Get the Discord conversation mapper (for DM queue) */
  getDiscordConversationMapper: () =>
    | import("../discord/conversation-map.ts").ConversationMapper
    | null;
  /** Restart the Discord gateway connection */
  restartDiscordGateway: () => Promise<void>;
  /** Get current Home settings */
  getHomeSettings: () => HomeSettings;
  /** Update Home settings and hot-reload tool registry */
  updateHomeSettings: (settings: HomeSettings) => Promise<void>;
  /** Get current Lovense settings */
  getLovenseSettings: () => LovenseSettings;
  /** Update Lovense settings and hot-reload tool registry */
  updateLovenseSettings: (settings: LovenseSettings) => Promise<void>;
  /** Get current Buttplug settings */
  getButtplugSettings: () => ButtplugSettings;
  /** Update Buttplug settings and hot-reload tool registry */
  updateButtplugSettings: (settings: ButtplugSettings) => Promise<void>;
  /** Get current BLE device bridge settings */
  getBLESettings: () => BLESettings;
  /** Update BLE device bridge settings and hot-reload tool registry */
  updateBLESettings: (settings: BLESettings) => Promise<void>;
  /** Get current image gen settings */
  getImageGenSettings: () => ImageGenSettings;
  /** Update image gen settings and hot-reload tool registry */
  updateImageGenSettings: (settings: ImageGenSettings) => Promise<void>;
  /** Get current tools settings */
  getToolSettings: () => ToolsSettings;
  /** Update tools settings and hot-reload tool registry */
  updateToolSettings: (settings: ToolsSettings) => Promise<void>;
  /** Get current entity-core LLM settings */
  getEntityCoreLLMSettings: () => EntityCoreLLMSettings;
  /** Update entity-core LLM settings and restart MCP client */
  updateEntityCoreLLMSettings: (
    settings: EntityCoreLLMSettings,
  ) => Promise<void>;
  /** Get active embedding settings (model + chunk params) */
  getEmbeddingSettings: () => import("../embeddings/mod.ts").EmbeddingSettings;
  /** Persist embedding settings; returns whether a re-embed is required. */
  updateEmbeddingSettings: (
    settings: import("../embeddings/mod.ts").EmbeddingSettings,
  ) => Promise<boolean>;
  /** Get entity-core embedding overrides */
  getEntityCoreEmbeddingSettings: () =>
    import("../embeddings/mod.ts").EntityCoreEmbeddingSettings;
  /** Update entity-core embedding overrides and restart MCP */
  updateEntityCoreEmbeddingSettings: (
    settings: import("../embeddings/mod.ts").EntityCoreEmbeddingSettings,
  ) => Promise<void>;
  /** Resolve the dataRoot (for cache dir / settings file paths). */
  getDataRoot: () => string;
  /** Start a re-embed run with the supplied next settings. Returns reembedId. */
  startReembed?: (
    settings: import("../embeddings/mod.ts").EmbeddingSettings,
  ) => Promise<string>;
  /** Subscribe to re-embed snapshot updates. Returns unsubscribe. */
  subscribeReembed?: (
    listener: (snapshot: ReEmbedSnapshot) => void,
  ) => () => void;
  /** Get the device status cache for the SA system */
  getDeviceStatusCache: () => import("./device-cache.ts").DeviceStatusCache;
  /** Get the event rules engine (if available) */
  getEventRulesEngine?: () =>
    import("../wearable/event-rules-engine.ts").EventRulesEngine;
  /** Custom tools loaded from custom-tools/ directory */
  customTools: Record<string, import("../tools/types.ts").Tool>;
  updateCustomTools: (
    tools: Record<string, import("../tools/types.ts").Tool>,
  ) => void;
  /** Voice chat settings */
  getVoiceSettings: () => VoiceSettings;
  updateVoiceSettings: (settings: VoiceSettings) => Promise<void>;
  /** Trusted local plugin harness */
  pluginManager: PluginManager;
}

/**
 * MIME type mapping for static file serving.
 */
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
};

/**
 * Allowed image MIME types for background uploads.
 */
const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
];

/**
 * Maximum file size for uploads (16MB — OpenRouter's documented image
 * ceiling, the strictest of our provider set).
 */
const MAX_BACKGROUND_SIZE = 16 * 1024 * 1024;

/**
 * Get MIME type for a file path.
 *
 * @param path - File path
 * @returns MIME type string
 */
function getMimeType(path: string): string {
  const ext = path.substring(path.lastIndexOf(".")).toLowerCase();
  return MIME_TYPES[ext] || "application/octet-stream";
}

/**
 * Determine if the client expects an HTML response.
 *
 * Checks in order:
 * 1. HX-Request header (HTMX clients)
 * 2. Accept header preferring text/html
 *
 * This allows non-HTMX clients to explicitly request HTML via Accept header.
 *
 * @param request - The HTTP request
 * @returns true if HTML response is preferred
 */
function prefersHtml(request: Request): boolean {
  // HTMX always sends this header
  if (request.headers.get("HX-Request") === "true") {
    return true;
  }

  // Check Accept header for HTML preference
  const accept = request.headers.get("Accept") || "";
  // Simple check: if text/html appears before application/json, prefer HTML
  const htmlIndex = accept.indexOf("text/html");
  const jsonIndex = accept.indexOf("application/json");

  if (htmlIndex !== -1 && (jsonIndex === -1 || htmlIndex < jsonIndex)) {
    return true;
  }

  return false;
}

/**
 * Normalize a file path by resolving "..", ".", and collapsing multiple slashes.
 *
 * This is critical for preventing path traversal attacks.
 *
 * @param path - The path to normalize
 * @returns The normalized path
 */
function normalizePath(path: string): string {
  // Split path into segments
  const segments = path.split("/");
  const result: string[] = [];

  for (const segment of segments) {
    if (segment === "..") {
      // Go up one directory (but don't go above root)
      if (result.length > 0 && result[result.length - 1] !== "") {
        result.pop();
      }
    } else if (segment !== "." && segment !== "") {
      // Skip "." and empty segments (from "//")
      result.push(segment);
    }
  }

  // Reconstruct the path, preserving leading slash for absolute paths
  const normalized = (path.startsWith("/") ? "/" : "") + result.join("/");
  return normalized || "/";
}

/**
 * Handle GET / - Serve the web UI
 *
 * Renders the app shell using server-side templates.
 *
 * @param _ctx - Route context (unused, kept for consistency)
 * @returns HTTP Response with the app shell HTML
 */
/** The conversation font's first-load <style> (chat-font.ts). */
async function getFirstPaintChatFontCss(dataRoot: string): Promise<string> {
  const [settings, uploaded] = await Promise.all([
    loadGeneralSettings(dataRoot),
    readUploadedFont(dataRoot),
  ]);
  return chatFontFirstPaintCss(
    resolveChatFont(settings.chatFont, !!uploaded),
    uploaded,
  );
}

export async function handleIndex(ctx: RouteContext): Promise<Response> {
  const [appearance, firstPaintTypographyCss] = await Promise.all([
    loadAppearanceSettings(ctx.dataRoot),
    getFirstPaintChatFontCss(ctx.dataRoot),
  ]);
  const html = renderAppShell(
    ctx.pluginManager.getBrowserHeadHtml(),
    getFirstPaintThemeOverride(appearance),
    getThemeMetaColor(appearance),
    firstPaintTypographyCss,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /api/conversations - List conversations
 *
 * Returns all conversations as JSON, ordered by most recently updated.
 * For HTML partial, use /fragments/conv-list instead.
 *
 * @param ctx - Route context
 * @returns HTTP Response with JSON array of conversations
 */
export function handleListConversations(ctx: RouteContext): Response {
  const conversations = ctx.db.listSidebarConversations();

  return new Response(JSON.stringify(conversations), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/conversations - Create new conversation
 *
 * Creates a new conversation with an optional title from the request body.
 * Returns HTML when HX-Request header is present, JSON otherwise.
 *
 * @param ctx - Route context
 * @param request - HTTP Request (body may contain { title?: string })
 * @returns HTTP Response with the created conversation
 */
export async function handleCreateConversation(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  let title: string | undefined;

  // Try to parse body for optional title
  try {
    const body = await request.json();
    if (body && typeof body.title === "string") {
      title = body.title;
    }
  } catch {
    // No body or invalid JSON - that's fine, title is optional
  }

  const conversation = ctx.db.createConversation(title);

  // Return HTML for HTMX requests or clients preferring HTML
  if (prefersHtml(request)) {
    const html = renderConversationItem(conversation, true);
    return new Response(html, {
      status: 201,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  return new Response(JSON.stringify(conversation), {
    status: 201,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle GET /c/:id - Get conversation page
 *
 * Always returns the full app shell. The frontend JavaScript
 * detects the URL and loads the conversation content via the
 * fragment endpoint.
 *
 * @param ctx - Route context
 * @param conversationId - The conversation ID
 * @returns HTTP Response with full app shell HTML
 */
export async function handleConversationView(
  ctx: RouteContext,
  conversationId: string,
): Promise<Response> {
  // Check if conversation exists
  const conversation = ctx.db.getConversation(conversationId);
  if (!conversation) {
    return new Response("Conversation not found", {
      status: 404,
      headers: { "Content-Type": "text/plain" },
    });
  }

  // Always return the full app shell
  // Frontend JS will load the conversation content via /fragments/chat/:id
  const [appearance, firstPaintTypographyCss] = await Promise.all([
    loadAppearanceSettings(ctx.dataRoot),
    getFirstPaintChatFontCss(ctx.dataRoot),
  ]);
  const html = renderAppShell(
    ctx.pluginManager.getBrowserHeadHtml(),
    getFirstPaintThemeOverride(appearance),
    getThemeMetaColor(appearance),
    firstPaintTypographyCss,
  );

  // For workspace conversations, tag the body so workspace.js applies the
  // terminal aesthetic via body.workspace-mode. The client-side polling
  // also picks this up as a fallback signal.
  if (conversation.sourceType === "workspace") {
    const tagged = html.replace(
      "<body>",
      '<body data-workspace-conversation="true">',
    );
    return new Response(tagged, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  }

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

// =============================================================================
// Fragment Routes (HTML partials for HTMX)
// =============================================================================

/**
 * Handle GET /fragments/chat/:id - Get chat view fragment
 *
 * Returns just the chat HTML partial (messages + input area).
 * Used by HTMX for in-app navigation and by JS for initial load.
 * Includes an out-of-band swap for the header title.
 *
 * @param ctx - Route context
 * @param conversationId - The conversation ID
 * @returns HTTP Response with chat HTML fragment
 */

/** What the audio module needs from a route context. */
export function audioDepsFrom(ctx: RouteContext): AudioDeps {
  return {
    dataRoot: ctx.dataRoot,
    getActiveProfile: () => ctx.getActiveLLMProfile() ?? null,
    getVoiceSettings: () => ctx.getVoiceSettings(),
  };
}

/**
 * Enrich a chat send carrying an attachment — the ONE pipeline for both
 * turn paths (classic and the Flux-host session route).
 *
 * An image: filename resolution -> native-multimodal pixels
 * (profile-declared) -> caption -> path-only marker. Pixels stay
 * transient; the marker text is the persisted record (Discord-attachment
 * discipline).
 *
 * Audio: one understanding call by the chosen source, then the
 * `[USER_AUDIO: …]` marker (docs/design/audio-clips.md). No pixels ride
 * the turn.
 */
async function resolveChatAttachment(
  ctx: RouteContext,
  attachmentId: string,
  message: string,
  kind: "image" | "audio" = "image",
): Promise<{ userMessage: string; visionImages: ChatImageUrlPart[] }> {
  let userMessage = message;
  let visionImages: ChatImageUrlPart[] = [];

  if (kind === "audio") {
    const typed = message === AUDIO_PLACEHOLDER ? "" : message;
    return {
      userMessage: await resolveAudioAttachment(
        audioDepsFrom(ctx),
        attachmentId,
        typed,
      ),
      visionImages: [],
    };
  }

  // Resolve the actual filename (attachment is saved as {uuid}.{ext} but we only have the UUID)
  let attachmentFilename = attachmentId;
  const libSettings = await loadImageLibrarySettings(ctx.dataRoot);
  try {
    const attachDir = uploadsFullsDir(ctx.dataRoot, libSettings);
    for await (const entry of Deno.readDir(attachDir)) {
      if (entry.name.startsWith(attachmentId)) {
        attachmentFilename = entry.name;
        break;
      }
    }
  } catch { /* dir may not exist yet */ }

  // NATIVE MULTIMODAL: the active
  // profile's DECLARED toggle routes the stored image as a
  // native content part — pixels transient, marker persists,
  // same discipline as Discord. The captioner is the fallback
  // for non-multimodal profiles, exactly as before.
  const nativeProfile = ctx.getActiveLLMProfile() ?? undefined;
  if (nativeProfile?.multimodal) {
    try {
      const attachmentPath = await resolveImageFull(
        `/chat-attachments/${attachmentFilename}`,
        ctx.dataRoot,
        libSettings,
      );
      if (!attachmentPath) throw new Error("attachment not found");
      const fileData = await Deno.readFile(attachmentPath);
      const base64 = uint8ToBase64(fileData);
      const mediaType = getImageMediaType(attachmentFilename);
      visionImages = [{
        type: "image_url",
        image_url: { url: `data:${mediaType};base64,${base64}` },
      }];
      userMessage =
        `[USER_IMAGE: /chat-attachments/${attachmentFilename}] ${message}`;
    } catch (readError) {
      console.error(
        "[Chat] Native multimodal read failed, falling back:",
        readError instanceof Error ? readError.message : String(readError),
      );
    }
  }

  const captioningSettings = getActiveCaptioning(
    ctx.getImageGenSettings(),
  );
  if (!visionImages.length && captioningSettings?.enabled) {
    try {
      const attachmentPath = await resolveImageFull(
        `/chat-attachments/${attachmentFilename}`,
        ctx.dataRoot,
        libSettings,
      );
      if (!attachmentPath) throw new Error("attachment not found");
      const fileData = await Deno.readFile(attachmentPath);
      const base64 = uint8ToBase64(fileData);
      const mediaType = getImageMediaType(attachmentFilename);
      const caption = await captionImage(
        base64,
        mediaType,
        captioningSettings,
      );
      userMessage =
        `[USER_IMAGE: /chat-attachments/${attachmentFilename} | Caption: ${caption}] ${message}`;
    } catch (captionError) {
      console.error(
        "[Chat] Auto-captioning failed, falling back to path-only:",
        captionError,
      );
      userMessage =
        `[USER_IMAGE: /chat-attachments/${attachmentFilename}] ${message}`;
    }
  } else {
    userMessage =
      `[USER_IMAGE: /chat-attachments/${attachmentFilename}] ${message}`;
  }

  return { userMessage, visionImages };
}

export async function handleChatFragment(
  ctx: RouteContext,
  conversationId: string,
): Promise<Response> {
  // Check if conversation exists
  const conversation = ctx.db.getConversation(conversationId);
  if (!conversation) {
    return new Response("Conversation not found", {
      status: 404,
      headers: { "Content-Type": "text/plain" },
    });
  }

  // Workspace conversations render the terminal pane, not the chat view.
  // Live sessions stream SSE events into .wt-output; ended sessions show
  // briefing + persisted turns + summary.
  if (conversation.sourceType === "workspace") {
    const session = ctx.db.getWorkspaceSessionByConversation(conversationId);
    const entityName = await readWorkspaceEntityName(ctx.dataRoot);
    const { messages: turnRows } = ctx.db.getMessagesPaginated(
      conversationId,
      { limit: 200 },
    );
    const termHtml = renderWorkspaceTerminal(
      conversationId,
      session,
      entityName,
      turnRows,
    );
    const uiUpdates = generateUIUpdates(
      ["header-title", "held-skills"],
      ctx.db,
      conversationId,
    );
    const oobHtml = renderAsOobSwaps(uiUpdates);
    return new Response(termHtml + oobHtml, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  const { messages, hasMore } = ctx.db.getMessagesPaginated(conversationId, {
    limit: 50,
  });

  // Build metrics map for assistant messages
  const metricsMap: MetricsMap = new Map();
  for (const msg of messages) {
    if (msg.role === "assistant") {
      const metrics = ctx.db.getMetricsByMessageId(msg.id);
      if (metrics) {
        metricsMap.set(msg.id, metrics);
      }
    }
  }

  const displayNames = await loadGeneralSettings(ctx.dataRoot);
  setRenderTtsAvailable(hasTtsConfigured(ctx));
  const chatHtml = renderChatView(messages, metricsMap, displayNames, hasMore);

  // Generate OOB swaps for header title + held-skill chips using unified helper
  const uiUpdates = generateUIUpdates(
    ["header-title", "held-skills"],
    ctx.db,
    conversationId,
  );
  const oobHtml = renderAsOobSwaps(uiUpdates);

  return new Response(chatHtml + oobHtml, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /api/conversations/:id/messages/paginated - Paginated messages
 *
 * Query params:
 *   before   - ISO timestamp; fetch messages older than this (exclusive)
 *   beforeId - Message ID tiebreaker for duplicate timestamps
 *   limit    - number of messages (default 50, max 100)
 *
 * Returns JSON: { html: string, hasMore: boolean, oldestCreatedAt: string | null, oldestId: string | null }
 */
export async function handleMessagesPaginated(
  ctx: RouteContext,
  conversationId: string,
  before?: string,
  beforeId?: string,
  limit?: number,
): Promise<Response> {
  const conversation = ctx.db.getConversation(conversationId);
  if (!conversation) {
    return new Response("Not found", { status: 404 });
  }

  const clampedLimit = Math.min(Math.max(limit ?? 50, 1), 100);
  const result = ctx.db.getMessagesPaginated(conversationId, {
    before,
    beforeId,
    limit: clampedLimit,
  });

  // Build metrics map for assistant messages in this batch
  const metricsMap: MetricsMap = new Map();
  for (const msg of result.messages) {
    if (msg.role === "assistant") {
      const metrics = ctx.db.getMetricsByMessageId(msg.id);
      if (metrics) metricsMap.set(msg.id, metrics);
    }
  }

  const displayNames = await loadGeneralSettings(ctx.dataRoot);
  setRenderTtsAvailable(hasTtsConfigured(ctx));
  const html = renderMessages(result.messages, metricsMap, displayNames);

  // Get the timestamp and id of the oldest message in this batch for the next cursor
  const oldestCreatedAt = result.messages.length > 0
    ? result.messages[0].createdAt.toISOString()
    : null;
  const oldestId = result.messages.length > 0 ? result.messages[0].id : null;

  return new Response(
    JSON.stringify({
      html,
      hasMore: result.hasMore,
      oldestCreatedAt,
      oldestId,
    }),
    {
      headers: { "Content-Type": "application/json" },
    },
  );
}

/**
 * Handle GET /fragments/conv-list - Get conversation list fragment
 *
 * Returns just the conversation list HTML partial.
 * Used by HTMX for sidebar updates.
 *
 * @param ctx - Route context
 * @returns HTTP Response with conversation list HTML fragment
 */
export function handleConversationListFragment(ctx: RouteContext): Response {
  const conversations = ctx.db.listSidebarConversations();

  // Build set of conversation IDs that have active pulses
  const allPulses = ctx.db.listPulses({ enabled: true });
  const pulseConversationIds = new Set<string>();
  for (const pulse of allPulses) {
    if (pulse.conversationId) {
      pulseConversationIds.add(pulse.conversationId);
    }
  }

  const html = renderConversationList(conversations, pulseConversationIds);

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /api/conversations/:id/messages - Get messages
 *
 * Returns all messages for a specific conversation.
 *
 * @param ctx - Route context
 * @param conversationId - The conversation ID
 * @returns HTTP Response with JSON array of messages
 */
export function handleGetMessages(
  ctx: RouteContext,
  conversationId: string,
): Response {
  // Check if conversation exists
  const conversation = ctx.db.getConversation(conversationId);
  if (!conversation) {
    return new Response(
      JSON.stringify({ error: "Conversation not found" }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const messages = ctx.db.getMessages(conversationId);

  return new Response(JSON.stringify(messages), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle GET /api/conversations/:id/context - Get the current context snapshot
 *
 * Only the latest snapshot per conversation is persisted; returns 204 if none.
 *
 * @param ctx - Route context
 * @param conversationId - The conversation ID
 * @returns HTTP Response with snapshot data
 */
export function handleGetContextSnapshots(
  ctx: RouteContext,
  conversationId: string,
): Response {
  const snapshot = ctx.db.getLatestContextSnapshot(conversationId);
  if (!snapshot) {
    return new Response(null, {
      status: 204,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }
  return new Response(JSON.stringify(snapshot), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle PUT /api/messages/:id - Update message content
 *
 * Updates a message's content, regenerates embedding, and returns updated HTML.
 *
 * @param ctx - Route context
 * @param messageId - The message ID
 * @param request - HTTP Request with body { content: string, conversationId: string }
 * @returns HTTP Response with updated message HTML for HTMX swap
 */
export async function handleUpdateMessage(
  ctx: RouteContext,
  messageId: string,
  request: Request,
): Promise<Response> {
  // Parse request body
  let content: string;
  let conversationId: string;
  try {
    const body = await request.json();
    if (!body.content || typeof body.content !== "string") {
      throw new Error("Missing or invalid content");
    }
    if (!body.conversationId || typeof body.conversationId !== "string") {
      throw new Error("Missing or invalid conversationId");
    }
    content = body.content;
    conversationId = body.conversationId;
  } catch (error) {
    console.error("[Routes] handleUpdateMessage parse error:", error);
    return new Response(
      JSON.stringify({ error: "Invalid request body" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Perform the state change
  const result = await updateMessageContent(
    ctx.db,
    conversationId,
    messageId,
    content,
  );

  if (!result.success) {
    return new Response(
      JSON.stringify({ error: result.error }),
      {
        status: result.error?.includes("not found") ? 404 : 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Get the updated message
  const messages = ctx.db.getMessages(conversationId);
  const updatedMsg = messages.find((m) => m.id === messageId);

  if (!updatedMsg) {
    return new Response(
      JSON.stringify({ error: "Updated message not found" }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Regenerate embedding in RAG (non-blocking)
  if (
    ctx.chatRAG &&
    (updatedMsg.role === "user" || updatedMsg.role === "assistant")
  ) {
    ctx.chatRAG.updateMessageEmbedding(
      messageId,
      conversationId,
      updatedMsg.role,
      updatedMsg.content,
    ).catch((error) => {
      console.error(
        `[Routes] Failed to update embedding for message ${messageId}:`,
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  // Get metrics for assistant messages
  let metrics: TurnMetrics | undefined = undefined;
  if (updatedMsg.role === "assistant") {
    const dbMetrics = ctx.db.getMetricsByMessageId(messageId);
    metrics = dbMetrics ?? undefined;
  }

  // Render updated message HTML for HTMX swap. The tool-results map is
  // REQUIRED — without it an edited row loses its tool cards (editing an
  // entity message makes the call vanish).
  // Same pairing renderMessages does: role=tool rows keyed by call id.
  const { renderMessage } = await import("./templates.ts");
  const displayNames = await loadGeneralSettings(ctx.dataRoot);
  const toolResultsByCallId = new Map<string, Message>();
  for (const m of messages) {
    if (m.role === "tool" && m.toolCallId) {
      toolResultsByCallId.set(m.toolCallId, m);
    }
  }
  const html = renderMessage(
    updatedMsg,
    metrics,
    displayNames,
    toolResultsByCallId,
  );

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/messages/:id/delete — soft-delete (tombstone).
 *
 * Per plan §9f: user-facing trigger path for tombstone. Entity-facing path
 * is the `manage_message` tool; this endpoint backs the UI button. Sets
 * deleted_at, archives content in metadata.tombstone, returns re-rendered
 * tombstone HTML for HTMX swap.
 *
 * @param ctx - Route context
 * @param messageId - The message ID
 * @param request - HTTP Request with body { conversationId: string, reason?: string }
 * @returns HTTP Response with tombstone HTML for HTMX swap
 */
export async function handleDeleteMessage(
  ctx: RouteContext,
  messageId: string,
  request: Request,
): Promise<Response> {
  let conversationId: string;
  let reason: string | undefined;
  try {
    const body = await request.json() as {
      conversationId?: string;
      reason?: string;
    };
    if (!body.conversationId || typeof body.conversationId !== "string") {
      throw new Error("Missing conversationId");
    }
    conversationId = body.conversationId;
    reason = typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim()
      : undefined;
  } catch (error) {
    console.error("[Routes] handleDeleteMessage parse error:", error);
    return jsonErrorResponse("Invalid request body", 400);
  }

  const updated = ctx.db.softDeleteMessage(messageId, {
    deletedBy: "user",
    reason,
  });
  if (!updated) {
    return jsonErrorResponse(`Message not found: ${messageId}`, 404);
  }

  // Re-embed the tombstone notice so ChatRAG matches the new content rather
  // than the archived original. The original survives in metadata.tombstone
  // for restore.
  if (
    ctx.chatRAG &&
    (updated.role === "user" || updated.role === "assistant")
  ) {
    ctx.chatRAG.updateMessageEmbedding(
      messageId,
      conversationId,
      updated.role,
      updated.content,
    ).catch((error) => {
      console.error(
        `[Routes] Failed to update embedding for tombstoned message ${messageId}:`,
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  const { renderMessage } = await import("./templates.ts");
  const displayNames = await loadGeneralSettings(ctx.dataRoot);
  const html = renderMessage(updated, undefined, displayNames);
  return htmlResponse(html);
}

/**
 * Handle POST /api/messages/:id/restore — undo soft-delete.
 *
 * Pulls original content from metadata.tombstone, clears deleted_at.
 */
export async function handleRestoreMessage(
  ctx: RouteContext,
  messageId: string,
  request: Request,
): Promise<Response> {
  let conversationId: string;
  try {
    const body = await request.json() as { conversationId?: string };
    if (!body.conversationId || typeof body.conversationId !== "string") {
      throw new Error("Missing conversationId");
    }
    conversationId = body.conversationId;
  } catch (error) {
    console.error("[Routes] handleRestoreMessage parse error:", error);
    return jsonErrorResponse("Invalid request body", 400);
  }

  const updated = ctx.db.restoreMessage(messageId);
  if (!updated) {
    return jsonErrorResponse(
      `Message not found or not deleted: ${messageId}`,
      404,
    );
  }

  // Re-add the embedding with the restored content.
  if (
    ctx.chatRAG &&
    (updated.role === "user" || updated.role === "assistant")
  ) {
    ctx.chatRAG.updateMessageEmbedding(
      messageId,
      conversationId,
      updated.role,
      updated.content,
    ).catch((error) => {
      console.error(
        `[Routes] Failed to re-add embedding for restored message ${messageId}:`,
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  let metrics: TurnMetrics | undefined;
  if (updated.role === "assistant") {
    const dbMetrics = ctx.db.getMetricsByMessageId(messageId);
    metrics = dbMetrics ?? undefined;
  }

  const { renderMessage } = await import("./templates.ts");
  const displayNames = await loadGeneralSettings(ctx.dataRoot);
  const html = renderMessage(updated, metrics, displayNames);
  return htmlResponse(html);
}

/**
 * Handle POST /api/messages/:id/flag-glitched — mark message as corrupted.
 *
 * UI shows a placeholder; entity can repair via workspace skill
 * (psycheros-repair-glitched-message) or manage_message tool. Content
 * unchanged — only the flag flips.
 */
export async function handleFlagGlitchedMessage(
  ctx: RouteContext,
  messageId: string,
  request: Request,
): Promise<Response> {
  let conversationId: string;
  let reason: string | undefined;
  try {
    const body = await request.json() as {
      conversationId?: string;
      reason?: string;
    };
    if (!body.conversationId || typeof body.conversationId !== "string") {
      throw new Error("Missing conversationId");
    }
    conversationId = body.conversationId;
    reason = typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim()
      : undefined;
  } catch (error) {
    console.error("[Routes] handleFlagGlitchedMessage parse error:", error);
    return jsonErrorResponse("Invalid request body", 400);
  }

  const ok = ctx.db.markGlitched(messageId, reason);
  if (!ok) {
    return jsonErrorResponse(`Message not found: ${messageId}`, 404);
  }

  const messages = ctx.db.getMessages(conversationId);
  const updated = messages.find((m) => m.id === messageId);
  if (!updated) {
    return jsonErrorResponse(
      `Message flagged but not re-readable: ${messageId}`,
      500,
    );
  }

  const { renderMessage } = await import("./templates.ts");
  const displayNames = await loadGeneralSettings(ctx.dataRoot);
  const html = renderMessage(updated, undefined, displayNames);
  return htmlResponse(html);
}

/**
 * Handle POST /api/messages/:id/clear-glitched — remove glitched flag.
 *
 * Manual override. The repair skill auto-clears via content writes; this
 * endpoint covers the case where the flag was set in error.
 */
export async function handleClearGlitchedMessage(
  ctx: RouteContext,
  messageId: string,
  request: Request,
): Promise<Response> {
  let conversationId: string;
  try {
    const body = await request.json() as { conversationId?: string };
    if (!body.conversationId || typeof body.conversationId !== "string") {
      throw new Error("Missing conversationId");
    }
    conversationId = body.conversationId;
  } catch (error) {
    console.error("[Routes] handleClearGlitchedMessage parse error:", error);
    return jsonErrorResponse("Invalid request body", 400);
  }

  const ok = ctx.db.clearGlitched(messageId);
  if (!ok) {
    return jsonErrorResponse(`Message not found: ${messageId}`, 404);
  }

  const messages = ctx.db.getMessages(conversationId);
  const updated = messages.find((m) => m.id === messageId);
  if (!updated) {
    return jsonErrorResponse(
      `Flag cleared but message not re-readable: ${messageId}`,
      500,
    );
  }

  let metrics: TurnMetrics | undefined;
  if (updated.role === "assistant") {
    const dbMetrics = ctx.db.getMetricsByMessageId(messageId);
    metrics = dbMetrics ?? undefined;
  }

  const { renderMessage } = await import("./templates.ts");
  const displayNames = await loadGeneralSettings(ctx.dataRoot);
  const html = renderMessage(updated, metrics, displayNames);
  return htmlResponse(html);
}

// =============================================================================
// Helpers
// =============================================================================

function jsonErrorResponse(message: string, status: number): Response {
  return new Response(
    JSON.stringify({ error: message }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

function htmlResponse(html: string): Response {
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle PATCH /api/conversations/:id/title - Update conversation title
 *
 * Updates the title and returns OOB swaps for reactive UI updates.
 * Uses the unified state change pattern.
 *
 * @param ctx - Route context
 * @param conversationId - The conversation ID
 * @param request - HTTP Request with body { title: string }
 * @returns HTTP Response with OOB swap HTML for HTMX, or JSON for non-HTMX
 */
export async function handleUpdateTitle(
  ctx: RouteContext,
  conversationId: string,
  request: Request,
): Promise<Response> {
  // Parse request body
  let title: string;
  try {
    const body = await request.json();
    if (!body.title || typeof body.title !== "string") {
      throw new Error("Missing or invalid title");
    }
    title = body.title;
  } catch (error) {
    console.error("[Routes] handleUpdateTitle parse error:", error);
    return new Response(
      JSON.stringify({ error: "Invalid request body" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Use the unified state change function
  const result = updateConversationTitle(ctx.db, conversationId, title);

  if (!result.success) {
    return new Response(
      JSON.stringify({ error: result.error }),
      {
        status: result.error?.includes("not found") ? 404 : 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // For HTMX requests or clients preferring HTML, return OOB swaps
  if (prefersHtml(request)) {
    const uiUpdates = generateUIUpdates(
      result.affectedRegions,
      ctx.db,
      conversationId,
    );
    const oobHtml = renderAsOobSwaps(uiUpdates);

    return new Response(oobHtml, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  // For regular requests, return JSON
  return new Response(
    JSON.stringify({ success: true, title: result.data?.title }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Handle DELETE /api/conversations/:id - Delete a single conversation
 *
 * Deletes the conversation and broadcasts UI update via SSE.
 *
 * @param ctx - Route context
 * @param conversationId - The conversation ID to delete
 * @param _request - HTTP Request (unused)
 * @returns HTTP Response with JSON result
 */
export function handleDeleteConversation(
  ctx: RouteContext,
  conversationId: string,
  _request: Request,
): Response {
  const result = deleteConversation(ctx.db, conversationId);

  if (!result.success) {
    return new Response(
      JSON.stringify({ error: result.error }),
      {
        status: result.error?.includes("not found") ? 404 : 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Broadcast UI update via SSE to all clients
  const uiUpdates = generateUIUpdates(result.affectedRegions, ctx.db);
  getBroadcaster().broadcastUpdates(uiUpdates, null); // null = broadcast to all

  return new Response(
    JSON.stringify({ success: true, deletedId: result.data?.deletedId }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Handle POST /api/conversations/:id/clear-context
 *
 * Inserts a system divider message marking the context boundary.
 * Does NOT delete messages — they remain visible as scrollable history.
 */
export async function handleClearConversationContext(
  ctx: RouteContext,
  conversationId: string,
): Promise<Response> {
  try {
    const conv = ctx.db.getConversation(conversationId);
    if (!conv) {
      return new Response(JSON.stringify({ error: "Conversation not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const timestamp = new Date().toLocaleString();
    const content =
      `Context cleared at ${timestamp}. Messages above this line are not in the entity's context window.`;
    ctx.db.insertSystemMessage(conversationId, content);

    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("[Routes] handleClearConversationContext error:", error);
    return new Response(JSON.stringify({ error: "Failed to clear context" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

/**
 * Handle DELETE /api/conversations - Delete multiple conversations
 *
 * Expects body: { ids: string[] }
 * Deletes the conversations and broadcasts UI update via SSE.
 *
 * @param ctx - Route context
 * @param request - HTTP Request with body { ids: string[] }
 * @returns HTTP Response with JSON result
 */
export async function handleBatchDeleteConversations(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  // Parse request body
  let ids: string[];
  try {
    const body = await request.json();
    if (!body.ids || !Array.isArray(body.ids)) {
      throw new Error("Missing or invalid ids array");
    }
    ids = body.ids.filter((id: unknown) => typeof id === "string");
  } catch (error) {
    console.error(
      "[Routes] handleBatchDeleteConversations parse error:",
      error,
    );
    return new Response(
      JSON.stringify({ error: "Invalid request body" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const result = deleteConversations(ctx.db, ids);

  if (!result.success) {
    return new Response(
      JSON.stringify({ error: result.error }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Broadcast UI update via SSE to all clients
  const uiUpdates = generateUIUpdates(result.affectedRegions, ctx.db);
  getBroadcaster().broadcastUpdates(uiUpdates, null); // null = broadcast to all

  return new Response(
    JSON.stringify({
      success: true,
      deletedCount: result.data?.deletedCount,
      deletedIds: result.data?.deletedIds,
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Chat request body schema.
 */
interface ChatRequestBody {
  conversationId: string;
  message: string;
  attachmentId?: string;
  /** "audio" for an audio clip or an uploaded file; absent means an image. */
  attachmentKind?: "image" | "audio";
  visionImages?: unknown;
  deviceType?: "desktop" | "mobile";
}

const MAX_TRANSIENT_VISION_IMAGES = 4;
const MAX_TRANSIENT_VISION_IMAGE_CHARS = 8_000_000;
const TRANSIENT_IMAGE_DATA_URL_PATTERN =
  /^data:image\/(?:jpeg|jpg|png|webp);base64,[a-z0-9+/=\r\n]+$/i;

function parseTransientVisionImages(input: unknown): ChatImageUrlPart[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    throw new Error("visionImages must be an array");
  }
  if (input.length > MAX_TRANSIENT_VISION_IMAGES) {
    throw new Error(
      `visionImages supports up to ${MAX_TRANSIENT_VISION_IMAGES} images`,
    );
  }

  return input.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`visionImages[${index}] must be an object`);
    }
    const record = item as Record<string, unknown>;
    const dataUrl = record.dataUrl;
    if (typeof dataUrl !== "string") {
      throw new Error(`visionImages[${index}].dataUrl must be a string`);
    }
    if (dataUrl.length > MAX_TRANSIENT_VISION_IMAGE_CHARS) {
      throw new Error(`visionImages[${index}] is too large`);
    }
    if (!TRANSIENT_IMAGE_DATA_URL_PATTERN.test(dataUrl)) {
      throw new Error(
        `visionImages[${index}] must be a jpeg, png, or webp data URL`,
      );
    }

    const detail = record.detail;
    const image: ChatImageUrlPart = {
      type: "image_url",
      image_url: {
        url: dataUrl.replace(/\r?\n/g, ""),
      },
    };
    if (detail === "low" || detail === "high" || detail === "auto") {
      image.image_url.detail = detail;
    }
    return image;
  });
}

/**
 * Chat retry request body schema.
 * Re-attempts the last failed turn without re-persisting the user message.
 */
interface RetryChatRequestBody {
  conversationId: string;
}

/**
 * Handle POST /api/chat - Send message and stream response via SSE
 *
 * This is the main endpoint for chat interactions. It:
 * 1. Validates the request body
 * 2. Creates or uses an EntityTurn
 * 3. Processes the message
 * 4. Converts StreamChunks to SSEEvents
 * 5. Streams the response back to the client
 *
 * @param ctx - Route context
 * @param request - HTTP Request with body { conversationId: string, message: string }
 * @returns HTTP Response with SSE stream
 */
// -----------------------------------------------------------------------------
// Stop-requested registry
// -----------------------------------------------------------------------------
// The Stop button needs different semantics from a network disconnect: stop
// must actually halt the turn (no further persistence, no further tool calls)
// to limit cost during glitched generations and to interrupt tool misuse.
// Network disconnect must drain the generator so tool results persist and
// don't orphan.
//
// The client differentiates by POSTing to /api/chat/stop before aborting the
// SSE connection. The chat handler's stream.cancel() consumes the flag and
// uses it to pick an abort reason. The for-await then branches on the reason.
const stopRequestedByConversation = new Set<string>();

/** Mark a conversation's in-flight turn as user-stopped. */
function requestStop(conversationId: string): void {
  stopRequestedByConversation.add(conversationId);
}

/**
 * Consume (clear-and-return) any pending stop request for a conversation.
 * Returns true if a stop was requested and not yet consumed.
 */
function consumeStopRequest(conversationId: string): boolean {
  return stopRequestedByConversation.delete(conversationId);
}

/** Reason name used when the user explicitly clicked Stop. */
const STOP_REASON_NAME = "StopRequested";

/**
 * Handle POST /api/chat/stop - Mark a conversation's in-flight turn as
 * user-stopped so the chat handler's cancel() can distinguish stop from
 * network disconnect.
 */
export async function handleChatStop(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  let body: { conversationId?: string };
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
  if (!body.conversationId || typeof body.conversationId !== "string") {
    return new Response(
      JSON.stringify({ error: "Missing or invalid conversationId" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
  requestStop(body.conversationId);
  void ctx; // route signature parity with other handlers
  return new Response(JSON.stringify({ success: true }), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

export async function handleChat(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  // Parse and validate request body
  let body: ChatRequestBody;
  let visionImages: ChatImageUrlPart[] = [];
  try {
    body = await request.json();
    if (!body.conversationId || typeof body.conversationId !== "string") {
      throw new Error("Missing or invalid conversationId");
    }
    if (!body.message || typeof body.message !== "string") {
      throw new Error("Missing or invalid message");
    }
    visionImages = parseTransientVisionImages(body.visionImages);
  } catch (error) {
    console.error("[Routes] handleChat parse error:", error);
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : "Invalid request body",
      }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Flux-host routing: while this conversation is the live Flux host,
  // a text post feeds the SESSION — the user row persists via the record
  // hook, the Ego generates from its continuous context, and the reply
  // lands as a normal row (rendered live via the record hook's
  // conversation-scoped dom_update). The per-request SSE stream carries a
  // heartbeat while the session generates, then the final content and
  // done — the client's optimistic rows and streaming machinery work
  // unchanged. The session is discrete generations with an open-call
  // park: the input stays live, sends QUEUE (the driver's one-in-flight
  // guard), and classic's own lock is untouched for every other
  // conversation.
  // Attachment enrichment runs BEFORE the host routing so the session
  // path and the classic path see the same marker text and pixels.
  let fluxVisionImages: ChatImageUrlPart[] = [];
  let fluxMessage = body.message;
  if (body.attachmentId) {
    const enriched = await resolveChatAttachment(
      ctx,
      body.attachmentId,
      body.message,
      body.attachmentKind,
    );
    fluxMessage = enriched.userMessage;
    fluxVisionImages = enriched.visionImages;
  }
  if (body.conversationId === getFluxHostConversationId()) {
    // Live fragments: the session's thinking + content stream through the
    // per-request SSE as they happen (the classic renderer draws the
    // thinking block during the turn — not only after a re-render pulls
    // the persisted row). The final string is
    // a fallback for turns that streamed nothing.
    const events: SSEEvent[] = [];
    let notify: (() => void) | null = null;
    let turnSettled = false;
    let finalResponse: string | null = null;
    let streamedContent = false;
    void triggerRoutedSessionTurn(
      fluxMessage,
      (kind, fragment) => {
        if (kind === "content") streamedContent = true;
        events.push({ type: kind, data: fragment });
        notify?.();
      },
      undefined,
      fluxVisionImages,
    ).then((r) => {
      finalResponse = r;
    }).catch(() => {
      // Generation failed — done still fires; the client resets cleanly.
    }).finally(() => {
      turnSettled = true;
      notify?.();
    });

    let heartbeat: ReturnType<typeof setInterval> | null = null;
    const stream = new ReadableStream<SSEEvent>({
      async start(controller) {
        heartbeat = setInterval(() => {
          try {
            controller.enqueue({ type: "ping", data: "" });
          } catch {
            /* closed */
          }
        }, 15_000);
        try {
          while (true) {
            while (events.length > 0) {
              controller.enqueue(events.shift()!);
            }
            if (turnSettled) break;
            await new Promise<void>((resolve) => {
              notify = resolve;
            });
          }
          if (!streamedContent && finalResponse && finalResponse.trim()) {
            controller.enqueue({ type: "content", data: finalResponse });
          }
          controller.enqueue({ type: "done", data: "" });
        } finally {
          if (heartbeat) clearInterval(heartbeat);
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
      cancel() {
        if (heartbeat) clearInterval(heartbeat);
      },
    });
    return createSSEResponse(stream.pipeThrough(createSSEEncoder()));
  }

  // Check if conversation exists
  const conversation = ctx.db.getConversation(body.conversationId);
  if (!conversation) {
    return new Response(
      JSON.stringify({ error: "Conversation not found" }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Check if this is the first message (for auto-titling in parallel)
  const existingMessages = ctx.db.getMessages(body.conversationId);
  const isFirstMessage = existingMessages.length === 0 && !conversation.title;

  // Create an AbortController to handle client disconnect.
  // Clear any stale stop-requested flag from a previous turn that wasn't
  // consumed (e.g., POST /api/chat/stop arrived after the turn completed).
  consumeStopRequest(body.conversationId);
  const abortController = new AbortController();
  const { signal } = abortController;

  // Create a ReadableStream that will produce SSE events
  // Heartbeat: emit a ping every 15s to keep the connection alive through
  // reverse proxies (nginx, Cloudflare, etc.) and browser idle timeouts.
  // Without this, any long-running tool call (image generation, workspace
  // blocking on ask_origin_conversation, etc.) would let the connection go
  // idle long enough for an upstream proxy to drop it — surfacing as a
  // network error in the UI. The browser ignores events it has no listener
  // for; this is pure keepalive. Declared outside `start()` so `cancel()`
  // can also clear it.
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<SSEEvent>({
    async start(controller) {
      heartbeat = setInterval(() => {
        try {
          controller.enqueue({ type: "ping", data: "" });
        } catch {
          // Controller closed — stream ended. The interval will be cleared
          // in the finally block below.
        }
      }, 15_000);

      try {
        // The attachment was already resolved once, before the Flux-host
        // routing, so this path and the session read the same marker and
        // pixels. Resolving it again here listened to every clip twice.
        const userMessage = fluxMessage;
        visionImages = fluxVisionImages;
        // Start auto-title generation in parallel (runs concurrently with main response)
        const titlePromise = isFirstMessage
          ? generateAndSetTitle(body.conversationId, userMessage, ctx.db, {
            activeProfile: ctx.getActiveLLMProfile() ?? undefined,
          })
          : null;

        // Inactivity-trigger eligibility is derived from the messages table
        // on every tick, so no in-memory cache to update here.

        // Create EntityTurn instance
        const activeProfile = ctx.getActiveLLMProfile();
        const generalSettings = await loadGeneralSettings(ctx.dataRoot);
        const turn = new EntityTurn(
          ctx.llm,
          ctx.db,
          ctx.tools,
          {
            projectRoot: ctx.projectRoot,
            dataRoot: ctx.dataRoot,
            userName: generalSettings.userName,
            chatRAG: ctx.chatRAG,
            mcpClient: ctx.mcpClient,
            lorebookManager: ctx.lorebookManager,
            vaultManager: ctx.vaultManager,
            webSearchSettings: ctx.getWebSearchSettings(),
            discordSettings: ctx.getDiscordSettings(),
            homeSettings: ctx.getHomeSettings(),
            lovenseSettings: ctx.getLovenseSettings(),
            buttplugSettings: ctx.getButtplugSettings(),
            imageGenSettings: ctx.getImageGenSettings(),
            voiceSettings: ctx.getVoiceSettings(),
            bleSettings: ctx.getBLESettings(),
            deviceStatusCache: ctx.getDeviceStatusCache(),
            buildAvatarStanza: (conversationId) =>
              buildAvatarStanza(conversationId),
            buildSceneStanza: (conversationId) =>
              buildSceneStanza(conversationId),
            contextLength: activeProfile?.contextLength,
            contextStyle: activeProfile?.contextStyle,
            maxTokens: activeProfile?.maxTokens,
            persistentReasoningIntraTurn: ctx.llm.persistentReasoningIntraTurn,
            persistentReasoningInterTurns: activeProfile
              ?.persistentReasoningInterTurns,
            pluginManager: ctx.pluginManager,
            fluxManager: ctx.fluxManager,
            fluxModeNote: standardFluxBlock(
              ctx.fluxSettings,
              body.conversationId,
            ),
          },
        );

        // Process the message and stream chunks. After client disconnect we
        // drain the generator so post-yield persistence (tool results) still
        // runs — breaking would orphan tool calls. The exception is an
        // explicit user Stop (signal.reason.name === "StopRequested"), which
        // must halt the turn to limit cost during glitched generations and
        // interrupt tool misuse.
        for await (
          const chunk of turn.process(body.conversationId, userMessage, {
            deviceType: body.deviceType,
            visionImages: visionImages.length > 0 ? visionImages : undefined,
          })
        ) {
          if (signal.aborted) {
            if (signal.reason?.name === STOP_REASON_NAME) break;
            continue;
          }
          controller.enqueue(convertToSSEEvent(chunk));
        }

        // Await title generation (it broadcasts its own updates via persistent SSE)
        if (titlePromise && !signal.aborted) {
          await titlePromise;
        }
      } catch (error) {
        // Don't log or send error events if client disconnected
        if (signal.aborted) {
          return;
        }

        // Extract structured error info for logging
        const errorCode = (error as { code?: string })?.code || "UNKNOWN";
        const statusCode = (error as { statusCode?: number })?.statusCode;
        const errorMsg = error instanceof Error ? error.message : String(error);
        console.error(
          `[Routes] Chat streaming error — code=${errorCode}` +
            (statusCode ? `, http=${statusCode}` : "") +
            `: ${errorMsg}`,
        );

        // Build a user-facing message that includes the error category
        // without leaking sensitive internal details
        let userMessage: string;
        switch (errorCode) {
          case "CONNECT_TIMEOUT":
            userMessage =
              "The AI service is unreachable or failed to respond. It may be temporarily unavailable — please try again.";
            break;
          case "STREAM_STALL_TIMEOUT":
            userMessage =
              "The AI response stalled mid-stream. The service may be overloaded — please try again.";
            break;
          case "NETWORK_ERROR":
            userMessage =
              "Could not reach the AI service. Please check your connection and try again.";
            break;
          case "MALFORMED_STREAM":
            userMessage =
              "Received corrupted data from the AI service. Please try again.";
            break;
          default:
            if (statusCode && statusCode >= 500) {
              userMessage =
                `The AI service returned an error (HTTP ${statusCode}). Please try again later.`;
            } else if (statusCode === 429) {
              userMessage =
                "Rate limited by the AI service. Please wait a moment and try again.";
            } else if (statusCode === 401 || statusCode === 403) {
              userMessage =
                "Authentication error with the AI service. Check your API key configuration.";
            } else {
              userMessage = "An error occurred while processing your message.";
            }
            break;
        }

        // Send error as a status event with descriptive message and code
        controller.enqueue({
          type: "status",
          data: JSON.stringify({ error: userMessage, errorCode }),
        });

        // Send done event
        controller.enqueue({
          type: "done",
          data: "error",
        });
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        controller.close();
      }
    },
    cancel() {
      // Called when the client disconnects or the stream is cancelled.
      // If POST /api/chat/stop marked this conversation, the disconnect is a
      // user-initiated Stop — set the reason so the for-await can break
      // instead of draining.
      if (heartbeat) clearInterval(heartbeat);
      const wasStopRequested = consumeStopRequest(body.conversationId);
      if (wasStopRequested) {
        abortController.abort(
          new DOMException("User requested stop", STOP_REASON_NAME),
        );
      } else {
        abortController.abort();
      }
    },
  });

  // Pipe through the SSE encoder and return the response
  const encodedStream = stream.pipeThrough(createSSEEncoder());
  return createSSEResponse(encodedStream);
}

/**
 * Handle POST /api/chat/retry - Retry a failed turn without re-persisting the user message
 *
 * When a turn fails (e.g. rate limit), the user message is already in the DB.
 * This endpoint re-attempts the LLM call using the already-persisted user message
 * without creating a duplicate.
 */
export async function handleChatRetry(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  let body: RetryChatRequestBody;
  try {
    body = await request.json();
    if (!body.conversationId || typeof body.conversationId !== "string") {
      throw new Error("Missing or invalid conversationId");
    }
  } catch (error) {
    console.error("[Routes] handleChatRetry parse error:", error);
    return new Response(
      JSON.stringify({ error: "Invalid request body" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const conversation = ctx.db.getConversation(body.conversationId);
  if (!conversation) {
    return new Response(
      JSON.stringify({ error: "Conversation not found" }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Retrieve the last user message from the conversation
  const allMessages = ctx.db.getMessages(body.conversationId);
  const lastUserMessage = [...allMessages].reverse().find((m) =>
    m.role === "user"
  );

  if (!lastUserMessage) {
    return new Response(
      JSON.stringify({ error: "No user message found to retry" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const userMessage = lastUserMessage.content;

  // Same stop-vs-disconnect differentiation as the chat handler.
  consumeStopRequest(body.conversationId);
  const abortController = new AbortController();
  const { signal } = abortController;

  // Heartbeat — see the chat handler for full rationale.
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<SSEEvent>({
    async start(controller) {
      heartbeat = setInterval(() => {
        try {
          controller.enqueue({ type: "ping", data: "" });
        } catch {
          // Controller closed — interval cleared in finally.
        }
      }, 15_000);

      try {
        const retryProfile = ctx.getActiveLLMProfile();
        const generalSettings = await loadGeneralSettings(ctx.dataRoot);
        const turn = new EntityTurn(
          ctx.llm,
          ctx.db,
          ctx.tools,
          {
            projectRoot: ctx.projectRoot,
            dataRoot: ctx.dataRoot,
            userName: generalSettings.userName,
            chatRAG: ctx.chatRAG,
            mcpClient: ctx.mcpClient,
            lorebookManager: ctx.lorebookManager,
            vaultManager: ctx.vaultManager,
            webSearchSettings: ctx.getWebSearchSettings(),
            discordSettings: ctx.getDiscordSettings(),
            homeSettings: ctx.getHomeSettings(),
            lovenseSettings: ctx.getLovenseSettings(),
            buttplugSettings: ctx.getButtplugSettings(),
            imageGenSettings: ctx.getImageGenSettings(),
            voiceSettings: ctx.getVoiceSettings(),
            bleSettings: ctx.getBLESettings(),
            deviceStatusCache: ctx.getDeviceStatusCache(),
            buildAvatarStanza: (conversationId) =>
              buildAvatarStanza(conversationId),
            buildSceneStanza: (conversationId) =>
              buildSceneStanza(conversationId),
            contextLength: retryProfile?.contextLength,
            contextStyle: retryProfile?.contextStyle,
            maxTokens: retryProfile?.maxTokens,
            persistentReasoningIntraTurn: ctx.llm.persistentReasoningIntraTurn,
            persistentReasoningInterTurns: retryProfile
              ?.persistentReasoningInterTurns,
            pluginManager: ctx.pluginManager,
            fluxManager: ctx.fluxManager,
            fluxModeNote: standardFluxBlock(
              ctx.fluxSettings,
              body.conversationId,
            ),
          },
        );

        // Process with retry mode: skip user message persistence.
        // Same drain-vs-stop branching as the chat handler.
        for await (
          const chunk of turn.process(body.conversationId, userMessage, {
            retry: true,
          })
        ) {
          if (signal.aborted) {
            if (signal.reason?.name === STOP_REASON_NAME) break;
            continue;
          }
          controller.enqueue(convertToSSEEvent(chunk));
        }
      } catch (error) {
        if (signal.aborted) return;

        const errorCode = (error as { code?: string })?.code || "UNKNOWN";
        const statusCode = (error as { statusCode?: number })?.statusCode;
        const errorMsg = error instanceof Error ? error.message : String(error);
        console.error(
          `[Routes] Chat retry streaming error — code=${errorCode}` +
            (statusCode ? `, http=${statusCode}` : "") +
            `: ${errorMsg}`,
        );

        let userMessage: string;
        switch (errorCode) {
          case "CONNECT_TIMEOUT":
            userMessage =
              "The AI service is unreachable or failed to respond. It may be temporarily unavailable — please try again.";
            break;
          case "STREAM_STALL_TIMEOUT":
            userMessage =
              "The AI response stalled mid-stream. The service may be overloaded — please try again.";
            break;
          case "NETWORK_ERROR":
            userMessage =
              "Could not reach the AI service. Please check your connection and try again.";
            break;
          case "MALFORMED_STREAM":
            userMessage =
              "Received corrupted data from the AI service. Please try again.";
            break;
          default:
            if (statusCode && statusCode >= 500) {
              userMessage =
                `The AI service returned an error (HTTP ${statusCode}). Please try again later.`;
            } else if (statusCode === 429) {
              userMessage =
                "Rate limited by the AI service. Please wait a moment and try again.";
            } else if (statusCode === 401 || statusCode === 403) {
              userMessage =
                "Authentication error with the AI service. Check your API key configuration.";
            } else {
              userMessage = "An error occurred while processing your message.";
            }
            break;
        }

        controller.enqueue({
          type: "status",
          data: JSON.stringify({ error: userMessage, errorCode }),
        });
        controller.enqueue({ type: "done", data: "error" });
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        controller.close();
      }
    },
    cancel() {
      if (heartbeat) clearInterval(heartbeat);
      const wasStopRequested = consumeStopRequest(body.conversationId);
      if (wasStopRequested) {
        abortController.abort(
          new DOMException("User requested stop", STOP_REASON_NAME),
        );
      } else {
        abortController.abort();
      }
    },
  });

  const encodedStream = stream.pipeThrough(createSSEEncoder());
  return createSSEResponse(encodedStream);
}

/**
 * Truncate a string with a descriptive suffix showing how much was cut.
 */
function truncateWithNotice(text: string, maxLength: number): string {
  const omitted = text.length - maxLength;
  return text.substring(0, maxLength) +
    `\n\n[... ${omitted.toLocaleString()} characters truncated]`;
}

/**
 * Maximum length for tool result content sent to the client via SSE.
 * The client JSON.parse()s this, so we must truncate BEFORE serialization
 * to keep the JSON valid. The LLM still gets the full result in its context.
 */
const MAX_TOOL_RESULT_CONTENT_LENGTH = 50 * 1024;

/**
 * Truncate SSE data if it exceeds the maximum size.
 * This is a last-resort safety net for non-JSON event types.
 * JSON events (tool_result, tool_call) truncate their content fields
 * BEFORE serialization in convertToSSEEvent to keep JSON valid.
 */
function truncateSSEData(data: string): string {
  if (data.length <= MAX_SSE_MESSAGE_SIZE) {
    return data;
  }

  const truncateAt = MAX_SSE_MESSAGE_SIZE - SSE_TRUNCATION_SUFFIX.length;
  return data.substring(0, truncateAt) + SSE_TRUNCATION_SUFFIX;
}

/**
 * Convert an EntityTurn yield to an SSEEvent.
 *
 * Mapping:
 * - StreamChunk 'thinking' -> SSEEvent 'thinking', data is content
 * - StreamChunk 'content' -> SSEEvent 'content', data is content
 * - StreamChunk 'tool_call' -> SSEEvent 'tool_call', data is JSON of toolCall
 * - 'tool_result' -> SSEEvent 'tool_result', data is JSON of result
 * - StreamChunk 'done' -> SSEEvent 'done', data is finishReason
 *
 * Large tool result content is truncated BEFORE JSON serialization so the
 * resulting JSON remains valid and parseable by the client. The LLM always
 * receives the full content in its context regardless of this truncation.
 *
 * @param chunk - The chunk from EntityTurn
 * @returns The corresponding SSEEvent
 */
function convertToSSEEvent(chunk: EntityYield): SSEEvent {
  switch (chunk.type) {
    case "thinking":
      return {
        type: "thinking",
        data: chunk.content,
      };

    case "content":
      return {
        type: "content",
        data: chunk.content,
      };

    case "tool_call": {
      // Truncate tool call arguments before serialization to keep JSON valid.
      // Tool arguments are typically small, but some tools accept large
      // content payloads that could exceed the SSE limit.
      const toolCall = chunk.toolCall;
      const args = toolCall.function.arguments;
      const truncatedArgs = args.length > MAX_SSE_MESSAGE_SIZE
        ? truncateWithNotice(args, MAX_SSE_MESSAGE_SIZE - 200)
        : args;
      return {
        type: "tool_call",
        data: JSON.stringify({
          ...toolCall,
          function: { ...toolCall.function, arguments: truncatedArgs },
        }),
      };
    }

    case "tool_result": {
      // Truncate tool result content BEFORE serialization.
      // The old approach (truncateSSEData on serialized JSON) produced
      // invalid JSON, causing JSON.parse to fail silently on the client
      // and tool results to disappear from the UI with no visible error.
      // The LLM still gets the full content in its agentic loop context.
      const result = chunk.result;
      const content = result.content;
      const truncatedContent = content.length > MAX_TOOL_RESULT_CONTENT_LENGTH
        ? truncateWithNotice(content, MAX_TOOL_RESULT_CONTENT_LENGTH)
        : content;
      return {
        type: "tool_result",
        data: JSON.stringify({
          toolCallId: result.toolCallId,
          content: truncatedContent,
          isError: result.isError,
          affectedRegions: result.affectedRegions,
          metadata: result.metadata,
        }),
      };
    }

    case "dom_update":
      return {
        type: "dom_update",
        data: truncateSSEData(JSON.stringify(chunk.update)),
      };

    case "status":
      return {
        type: "status",
        data: JSON.stringify(chunk.status),
      };

    case "metrics":
      return {
        type: "metrics",
        data: JSON.stringify(chunk.metrics),
      };

    case "context":
      return {
        type: "context",
        data: JSON.stringify(chunk.context),
      };

    case "done":
      return {
        type: "done",
        data: chunk.finishReason,
      };

    case "thinking_corrected":
      return {
        type: "thinking_corrected",
        data: JSON.stringify({
          thinking: chunk.thinking,
          content: chunk.content,
        }),
      };

    case "message_id":
      return {
        type: "message_id",
        data: JSON.stringify({
          role: chunk.role,
          id: chunk.id,
          // A clip's record is complete by the time its id is announced
          // (the listening ran before the message was stored); the
          // bubble on screen so far held only the player.
          html: chunk.content
            ? renderUserMessage(chunk.content, chunk.id)
            : undefined,
        }),
      };

    case "image_generated":
      return {
        type: "image_generated",
        data: JSON.stringify({
          imagePath: chunk.imagePath,
          prompt: chunk.prompt,
          generatorName: chunk.generatorName,
          description: chunk.description,
        }),
      };
  }
}

/**
 * Handle static file requests from the web/ directory.
 *
 * @param ctx - Route context
 * @param path - The requested file path (relative to web/)
 * @returns HTTP Response with file content or 404
 */
export async function handleStaticFile(
  ctx: RouteContext,
  path: string,
): Promise<Response> {
  // Build the full path and normalize it to resolve any ".." or "." segments
  const webRoot = `${ctx.projectRoot}/web`;

  // Normalize the path to resolve "..", ".", and "//" sequences
  // This handles URL-encoded traversal attempts since the URL is already decoded
  const normalizedPath = normalizePath(`${webRoot}${path}`);

  // Security check: ensure the resolved path is still within the web root
  // This prevents path traversal attacks like "/../../../etc/passwd"
  if (!normalizedPath.startsWith(webRoot + "/") && normalizedPath !== webRoot) {
    return new Response("Forbidden", {
      status: 403,
      headers: { "Content-Type": "text/plain" },
    });
  }

  const filePath = normalizedPath;

  try {
    const content = await Deno.readFile(filePath);
    const mimeType = getMimeType(filePath);

    return new Response(content, {
      headers: {
        "Content-Type": mimeType,
        "Cache-Control": "no-cache",
      },
    });
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return new Response("Not Found", {
        status: 404,
        headers: { "Content-Type": "text/plain" },
      });
    }
    throw error;
  }
}

/**
 * Handle health check requests.
 *
 * Returns JSON with the daemon's identity + version metadata so consumers
 * (the launcher dashboard, ops scripts) can surface the running version
 * without scraping logs. Container HEALTHCHECK only checks `r.ok` so the
 * body is free to grow as needed.
 */
export function handleHealth(): Response {
  const started = getServerStartTime();
  return new Response(
    JSON.stringify({
      status: "ok",
      name: "psycheros",
      version: VERSION,
      version_base: VERSION_BASE,
      version_suffix: VERSION_SUFFIX,
      is_staging: IS_STAGING,
      is_prerelease: IS_PRERELEASE,
      flavor: FLAVOR_LABEL,
      entity_core_version: entityCoreDenoJson.version,
      started_at: started ? started.toISOString() : null,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

/**
 * Serve the service worker with the cache name stamped to the running
 * version. The raw file in web/sw.js carries a `__VERSION__` placeholder;
 * this handler substitutes it at serve time so every released build owns
 * a distinct cache key and stale offline assets are evicted on upgrade.
 */
export async function handleServiceWorker(
  ctx: RouteContext,
): Promise<Response> {
  const swPath = `${ctx.projectRoot}/web/sw.js`;
  const raw = await Deno.readTextFile(swPath);
  // Replace `+` and `.` with `-` to produce a cache-name-safe slug
  // (`0.1.2+staging.abc1234` -> `0-1-2-staging-abc1234`).
  const safeVersion = VERSION.replace(/[+.]/g, "-");
  const body = raw.replace(/__VERSION__/g, safeVersion);
  return new Response(body, {
    headers: {
      "Content-Type": "application/javascript",
      "Cache-Control": "no-cache",
      "Service-Worker-Allowed": "/",
    },
  });
}

/**
 * Handle CORS preflight requests.
 *
 * @returns HTTP Response with CORS headers
 */
export function handleCORS(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    },
  });
}

/**
 * SSE headers for persistent event stream connections.
 */
const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  "Connection": "keep-alive",
  "Access-Control-Allow-Origin": "*",
};

/**
 * Handle GET /api/events - Persistent SSE event stream
 *
 * Creates a persistent SSE connection that receives DOM updates from
 * background operations like auto-title generation. Unlike /api/chat,
 * this connection stays open independently of any specific request.
 *
 * @param _ctx - Route context (unused)
 * @param request - HTTP Request (may contain conversationId query param)
 * @returns HTTP Response with SSE stream
 */
export function handleEvents(_ctx: RouteContext, request: Request): Response {
  const url = new URL(request.url);
  const conversationId = url.searchParams.get("conversationId");
  const broadcaster = getBroadcaster();
  const encoder = new TextEncoder();

  let clientId: string | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Create a wrapper controller that encodes strings to Uint8Array
      const stringController = {
        enqueue: (str: string) => controller.enqueue(encoder.encode(str)),
        close: () => controller.close(),
        error: (e: Error) => controller.error(e),
      };

      // Register this client with the broadcaster (using string-based controller)
      clientId = broadcaster.addClient(
        stringController as unknown as ReadableStreamDefaultController<string>,
        conversationId,
      );

      // Send initial connected event
      const connectedEvent = `event: connected\ndata: ${
        JSON.stringify({
          clientId,
          conversationId,
        })
      }\n\n`;
      controller.enqueue(encoder.encode(connectedEvent));
    },
    cancel() {
      // Client disconnected - clean up
      if (clientId) {
        broadcaster.removeClient(clientId);
      }
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}

// =============================================================================
// Device Bridge — WebSocket Endpoint
// =============================================================================

/**
 * Handle GET /api/device-bridge — WebSocket upgrade for BLE device bridge.
 *
 * Creates a persistent WebSocket connection that the browser-side (or future
 * Android app) BLE gateway uses to relay commands to and from BLE devices.
 *
 * Protocol (JSON messages):
 *   Client → Server: { type: "register", devices: [{ id, name, type }] }
 *                   { type: "response", requestId, success, data?, error? }
 *                   { type: "device_data", deviceId, dataType, data }
 *   Server → Client: { type: "command", requestId, deviceId, command, params? }
 */
export function handleDeviceBridge(
  _ctx: RouteContext,
  request: Request,
): Response {
  const { response, socket } = Deno.upgradeWebSocket(request);

  const bridge = getDeviceBridge();

  socket.onopen = () => {
    // addClient sets up onmessage/onclose/onerror handlers internally
    bridge.addClient(socket);
  };

  return response;
}

/**
 * Handle POST /api/device/command — Send a command to a BLE device.
 *
 * Generic endpoint for custom tools and external callers (Android apps,
 * scripts) to send commands to BLE devices through the DeviceBridge.
 * Looks up the device by ID, routes the command to the correct gateway
 * client, and returns the device's response.
 *
 * Request body:
 *   { device_id: string, command: string, params?: object }
 *
 * Response:
 *   { success: boolean, data?: unknown, error?: string }
 */
export async function handleDeviceCommand(
  _ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const bridge = getDeviceBridge();

  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return new Response(
      JSON.stringify({ success: false, error: "Invalid JSON body" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const deviceId = body.device_id as string;
  const command = body.command as string;
  const params = body.params as Record<string, unknown> | undefined;

  if (!deviceId || typeof deviceId !== "string") {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Missing or invalid 'device_id'",
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  if (!command || typeof command !== "string") {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Missing or invalid 'command'",
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  // Check if the device is connected through DeviceBridge or wearable manager
  if (!bridge.isDeviceConnected(deviceId)) {
    // Try wearable connection manager (entity-plexus)
    const wearableMgr = getWearableConnectionManager();
    if (wearableMgr.isDeviceConnected(deviceId)) {
      const sent = wearableMgr.sendCommand(deviceId, command);
      if (sent) {
        return new Response(
          JSON.stringify({
            success: true,
            note: "Command sent via wearable connection (fire-and-forget)",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
    }

    return new Response(
      JSON.stringify({
        success: false,
        error:
          `Device "${deviceId}" is not connected through any bridge client or wearable app`,
      }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }

  // Send command and await response
  try {
    const result = await bridge.sendCommand(deviceId, command, params);
    return new Response(
      JSON.stringify(result),
      {
        status: result.success ? 200 : 502,
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return new Response(
      JSON.stringify({ success: false, error: message }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

// =============================================================================
// Wearable Data Routes
// =============================================================================

/**
 * Handle GET /api/device/stream — WebSocket upgrade for entity-plexus
 * wearable data streaming.
 *
 * Authentication: accepts Bearer token if present (pass-through for
 * Phase 1; JWKS validation to be added later). Also accepts connections
 * with no auth header (localhost / dev mode).
 *
 * Protocol:
 *   App -> Server: {"device_id":"banglejs-1","readings":[...]}
 *   Server -> App: {"type":"command","device_id":"banglejs-1","command":"V(200)"}
 */
export function handleWearableStream(
  _ctx: RouteContext,
  request: Request,
): Response {
  console.log("[Wearable] WebSocket upgrade request received");

  // Phase 1 auth: accept any Bearer token or no auth
  const authHeader = request.headers.get("Authorization");
  if (authHeader && !authHeader.startsWith("Bearer ")) {
    console.log("[Wearable] Rejected: malformed auth header");
    return new Response("Unauthorized", { status: 401 });
  }

  const { response, socket } = Deno.upgradeWebSocket(request, {
    // Long-lived mobile ingest stream. The client's 30s app-heartbeat stalls
    // during Android Doze (screen off), so Deno's default 120s idle-ping would
    // close the socket with 1001 "No response from ping frame." Raise the window
    // so brief heartbeat stalls don't kill an otherwise-healthy stream.
    idleTimeout: 3600, // seconds (was Deno default: 120)
  });
  const manager = getWearableConnectionManager();

  // Optional: extract device_id from query params for early registration
  const url = new URL(request.url);
  const initialDeviceId = url.searchParams.get("device_id") || undefined;
  console.log(
    `[Wearable] Upgrade accepted, device_id param: ${
      initialDeviceId ?? "(none)"
    }`,
  );

  socket.onopen = () => {
    console.log("[Wearable] Socket opened, adding client to manager");
    manager.addClient(socket, initialDeviceId);
  };

  return response;
}

/**
 * Handle POST /api/device/data — HTTP fallback for entity-plexus
 * wearable sensor data when WebSocket is unavailable.
 *
 * Same JSON body as the WebSocket protocol. Same auth model.
 */
export async function handleWearableData(
  _ctx: RouteContext,
  request: Request,
): Promise<Response> {
  // Phase 1 auth
  const authHeader = request.headers.get("Authorization");
  if (authHeader && !authHeader.startsWith("Bearer ")) {
    return new Response(
      JSON.stringify({ success: false, error: "Unauthorized" }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
  }

  let body: WearableMessage;
  try {
    body = await request.json() as WearableMessage;
  } catch {
    return new Response(
      JSON.stringify({ success: false, error: "Invalid JSON body" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  if (!body.device_id || !Array.isArray(body.readings)) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Missing 'device_id' or 'readings' array",
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const cache = getWearableDataCache();
  cache.ingest(body.device_id, body.readings);

  // Auto-discover stream types from readings
  const streamIds = [
    ...new Set(body.readings.map((r) => r?.type).filter(isStreamId)),
  ];
  getWearableConnectionManager().registerStreams(body.device_id, streamIds);

  return new Response(
    JSON.stringify({ success: true }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

// =============================================================================
// BLE Settings Routes
// =============================================================================

/**
 * Handle GET /api/ble-settings — Return current BLE device bridge settings.
 */
export function handleGetBLESettings(ctx: RouteContext): Response {
  const settings = ctx.getBLESettings();
  return new Response(JSON.stringify(settings), {
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Handle GET /api/ble-status — Return currently connected BLE device IDs.
 * Used by the UI for live connection status polling.
 */
export function handleGetBLEStatus(_ctx: RouteContext): Response {
  const connectedIds = getWearableConnectionManager().connectedDeviceIds;
  return new Response(JSON.stringify({ connectedIds }), {
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Handle POST /api/ble-settings — Update BLE device bridge settings.
 * Validates XML tag names in stream configs.
 */
export async function handleSaveBLESettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const settings = await request.json() as BLESettings;
    // Validate XML tag names in stream configs
    const xmlNameRe = /^[a-zA-Z_][a-zA-Z0-9_.-]*$/;
    for (const device of settings.devices ?? []) {
      if (!device.streams) continue;
      for (const [streamId, config] of Object.entries(device.streams)) {
        if (config.xmlTag && !xmlNameRe.test(config.xmlTag)) {
          return new Response(
            JSON.stringify({
              success: false,
              error:
                `Invalid XML tag "${config.xmlTag}" for stream ${streamId}: must start with a letter or underscore, followed by letters, digits, hyphens, underscores, or periods.`,
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
      }
    }
    await ctx.updateBLESettings(settings);
    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }
}

// =============================================================================
// Settings Routes
// =============================================================================

/**
 * Valid prompt directories for file operations.
 */
const VALID_PROMPT_DIRS = ["self", "user", "relationship", "custom"];

/**
 * Security check for directory parameter.
 * Prevents path traversal attacks.
 */
function isValidDirectory(dir: string): boolean {
  return VALID_PROMPT_DIRS.includes(dir);
}

/**
 * Security check for filename parameter.
 * Only allows .md files with safe names.
 * For custom files, only allows single words (letters, numbers, underscores).
 */
function isValidFilename(filename: string, isCustom: boolean = false): boolean {
  // Must end with .md
  if (!filename.endsWith(".md")) return false;
  // No path separators
  if (filename.includes("/") || filename.includes("\\")) return false;
  // No parent directory references
  if (filename.includes("..")) return false;
  // Must be a reasonable filename
  const baseName = filename.slice(0, -3); // Remove .md
  if (isCustom) {
    // Custom files: single word only (letters, numbers, underscores - no spaces or hyphens)
    return /^[a-zA-Z0-9_]+$/.test(baseName);
  }
  // Standard files: alphanumeric, underscores, hyphens (no spaces)
  return /^[a-zA-Z0-9_-]+$/.test(baseName);
}

/**
 * Handle GET /fragments/settings - Settings hub page fragment.
 * Returns the settings hub view listing all settings categories.
 *
 * @param _ctx - Route context
 * @returns HTTP Response with settings hub HTML fragment
 */
export function handleSettingsHubFragment(_ctx: RouteContext): Response {
  const html = renderSettingsHub();
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/core-prompts - Settings page fragment.
 * Returns the core prompts settings view with tabs.
 *
 * @param _ctx - Route context
 * @returns HTTP Response with settings HTML fragment
 */
export function handleSettingsFragment(_ctx: RouteContext): Response {
  const html = renderCorePromptsSettings("self");
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/core-prompts/:directory - File list fragment.
 * Returns the list of files for the selected directory.
 *
 * @param ctx - Route context
 * @param directory - The prompt directory (self, user, relationship)
 * @returns HTTP Response with file list HTML fragment
 */
export async function handleSettingsFileListFragment(
  ctx: RouteContext,
  directory: string,
): Promise<Response> {
  // Validate directory
  if (!isValidDirectory(directory)) {
    return new Response("Invalid directory", {
      status: 400,
      headers: { "Content-Type": "text/plain" },
    });
  }

  try {
    // List .md files in the directory
    const dirPath = `${ctx.dataRoot}/identity/${directory}`;
    const files: string[] = [];

    for await (const entry of Deno.readDir(dirPath)) {
      if (entry.isFile && entry.name.endsWith(".md")) {
        files.push(entry.name);
      }
    }

    // Sort files alphabetically
    files.sort();

    const html = renderFileList(
      directory as "self" | "user" | "relationship" | "custom",
      files,
    );
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      // For custom directory, create it and return empty list
      if (directory === "custom") {
        const customDir = `${ctx.dataRoot}/identity/custom`;
        await Deno.mkdir(customDir, { recursive: true });
        const html = renderFileList("custom", []);
        return new Response(html, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
          },
        });
      }
      return new Response("Directory not found", {
        status: 404,
        headers: { "Content-Type": "text/plain" },
      });
    }
    throw error;
  }
}

/**
 * Handle GET /fragments/settings/file/:directory/:filename - File editor fragment.
 * Returns the file editor with textarea for editing the file.
 *
 * @param ctx - Route context
 * @param directory - The prompt directory (self, user, relationship)
 * @param filename - The filename to edit
 * @returns HTTP Response with editor HTML fragment
 */
export async function handleSettingsFileEditorFragment(
  ctx: RouteContext,
  directory: string,
  filename: string,
): Promise<Response> {
  // Validate parameters
  if (!isValidDirectory(directory)) {
    return new Response("Invalid directory", {
      status: 400,
      headers: { "Content-Type": "text/plain" },
    });
  }

  const isCustom = directory === "custom";
  if (!isValidFilename(filename, isCustom)) {
    return new Response("Invalid filename", {
      status: 400,
      headers: { "Content-Type": "text/plain" },
    });
  }

  try {
    // Read file content
    const filePath = `${ctx.dataRoot}/identity/${directory}/${filename}`;
    const content = await Deno.readTextFile(filePath);

    // Load prompt label from entity-core
    let promptLabel: string | undefined;
    if (ctx.mcpClient) {
      try {
        const meta = await ctx.mcpClient.getIdentityMeta(
          directory as "self" | "user" | "relationship" | "custom",
        );
        const key = `${directory}/${filename}`;
        promptLabel = meta[key];
      } catch {
        // Use default (filename without .md)
      }
    }

    const html = renderFileEditor(
      directory as "self" | "user" | "relationship" | "custom",
      filename,
      content,
      promptLabel,
    );
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return new Response("File not found", {
        status: 404,
        headers: { "Content-Type": "text/plain" },
      });
    }
    throw error;
  }
}

/**
 * Handle POST /api/settings/file/:directory/:filename - Save file changes.
 * Saves the file content and returns a status message.
 *
 * @param ctx - Route context
 * @param directory - The prompt directory (self, user, relationship)
 * @param filename - The filename to save
 * @param request - HTTP Request with form body containing content
 * @returns HTTP Response with status HTML fragment
 */
export async function handleSaveSettingsFile(
  ctx: RouteContext,
  directory: string,
  filename: string,
  request: Request,
): Promise<Response> {
  // Validate parameters
  if (!isValidDirectory(directory)) {
    return new Response(renderSaveError("Invalid directory"), {
      status: 400,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  const isCustom = directory === "custom";
  if (!isValidFilename(filename, isCustom)) {
    return new Response(renderSaveError("Invalid filename"), {
      status: 400,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  try {
    // Parse form data
    const formData = await request.formData();
    const content = formData.get("content");

    if (typeof content !== "string") {
      return new Response(renderSaveError("Missing content"), {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // Write file - MCP is source of truth when connected
    if (ctx.mcpClient) {
      // Use MCP client to write (pushes to entity-core, updates cache, writes local)
      await ctx.mcpClient.writeIdentityFile(
        directory as "self" | "user" | "relationship" | "custom",
        filename,
        content,
        ctx.dataRoot,
      );
    } else {
      // Fallback to direct file write when MCP is not enabled
      const filePath = `${ctx.dataRoot}/identity/${directory}/${filename}`;
      await Deno.writeTextFile(filePath, content);
    }

    return new Response(renderSaveSuccess(), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveSettingsFile error:", error);
    return new Response(renderSaveError("Failed to save file"), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}

/**
 * Handle POST /api/settings/prompt-label/:directory/:filename - Save prompt label.
 * Updates the XML tag name used to wrap the file's content in the context.
 */
export async function handleSavePromptLabel(
  ctx: RouteContext,
  directory: string,
  filename: string,
  request: Request,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(renderSaveError("MCP not connected"), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  try {
    const formData = await request.formData();
    const promptLabel = formData.get("promptLabel");

    if (typeof promptLabel !== "string" || !promptLabel.trim()) {
      return new Response(renderSaveError("Missing prompt label"), {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    const trimmed = promptLabel.trim();
    if (!/^[a-zA-Z0-9_]+$/.test(trimmed)) {
      return new Response(
        renderSaveError(
          "Prompt label can only contain letters, numbers, and underscores",
        ),
        {
          status: 400,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        },
      );
    }

    await ctx.mcpClient.setIdentityMeta(
      directory as "self" | "user" | "relationship" | "custom",
      filename,
      trimmed,
    );

    return new Response(renderSaveSuccess(), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSavePromptLabel error:", error);
    return new Response(renderSaveError("Failed to save prompt label"), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}

/**
 * Handle POST /api/settings/custom/create - Create a new custom file.
 * Creates an empty file with the given filename.
 *
 * @param ctx - Route context
 * @param request - HTTP Request with body { filename: string }
 * @returns HTTP Response redirecting to the editor for the new file
 */
export async function handleCreateCustomFile(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    // Parse request body
    const body = await request.json();
    const filename = body.filename;

    if (typeof filename !== "string" || !filename.trim()) {
      return new Response(
        JSON.stringify({ error: "Missing or invalid filename" }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Ensure filename ends with .md
    const fullFilename = filename.endsWith(".md") ? filename : `${filename}.md`;

    // Validate filename (custom files: single word only)
    if (!isValidFilename(fullFilename, true)) {
      return new Response(
        JSON.stringify({
          error:
            "Invalid filename. Use only letters, numbers, and underscores (no spaces).",
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Ensure custom directory exists
    const customDir = `${ctx.dataRoot}/identity/custom`;
    await Deno.mkdir(customDir, { recursive: true });

    // Create file with XML tags based on filename
    const filePath = `${customDir}/${fullFilename}`;
    const tagName = fullFilename.replace(/\.md$/, "");
    const initialContent = `<${tagName}>

</${tagName}>
`;
    await Deno.writeTextFile(filePath, initialContent);

    // If MCP is connected, sync the new file
    if (ctx.mcpClient) {
      await ctx.mcpClient.writeIdentityFile(
        "custom",
        fullFilename,
        initialContent,
        ctx.dataRoot,
      );
    }

    return new Response(
      JSON.stringify({ success: true, filename: fullFilename }),
      {
        status: 201,
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    console.error("[Routes] handleCreateCustomFile error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to create file" }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}

/**
 * Handle POST /api/settings/identity/upload - Upload an identity file.
 * Writes through MCP so entity-core stays canonical. Overwrites if the file
 * already exists.
 */
export async function handleUploadIdentityFile(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json();
    const { directory, filename, content } = body as {
      directory?: string;
      filename?: string;
      content?: string;
    };

    if (!isValidDirectory(directory ?? "")) {
      return new Response(
        JSON.stringify({ error: "Invalid directory" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    if (typeof filename !== "string" || !filename.trim()) {
      return new Response(
        JSON.stringify({ error: "Missing or invalid filename" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    // Ensure filename ends with .md
    const fullFilename = filename.endsWith(".md") ? filename : `${filename}.md`;

    const isCustom = directory === "custom";
    if (!isValidFilename(fullFilename, isCustom)) {
      return new Response(
        JSON.stringify({
          error:
            "Invalid filename. Use only letters, numbers, and underscores (no spaces).",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    if (typeof content !== "string" || !content.trim()) {
      return new Response(
        JSON.stringify({ error: "Content cannot be empty" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    // Write through MCP (source of truth) or fall back to direct file write
    if (ctx.mcpClient) {
      await ctx.mcpClient.writeIdentityFile(
        directory as "self" | "user" | "relationship" | "custom",
        fullFilename,
        content,
        ctx.dataRoot,
      );
    } else {
      const dirPath = `${ctx.dataRoot}/identity/${directory}`;
      await Deno.mkdir(dirPath, { recursive: true });
      await Deno.writeTextFile(`${dirPath}/${fullFilename}`, content);
    }

    return new Response(
      JSON.stringify({ success: true, filename: fullFilename }),
      { status: 201, headers: { "Content-Type": "application/json" } },
    );
  } catch (error) {
    console.error("[Routes] handleUploadIdentityFile error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to upload file" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

/**
 * Handle DELETE /api/settings/file/custom/:filename - Delete a custom file.
 * Only custom files can be deleted.
 *
 * @param ctx - Route context
 * @param filename - The filename to delete
 * @returns HTTP Response with JSON result
 */
export async function handleDeleteCustomFile(
  ctx: RouteContext,
  filename: string,
): Promise<Response> {
  // Decode filename from URL
  const decodedFilename = decodeURIComponent(filename);

  // Validate filename (custom files allow spaces)
  if (!isValidFilename(decodedFilename, true)) {
    return new Response(
      JSON.stringify({ error: "Invalid filename" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  try {
    // If MCP is connected, use MCP to delete (which also handles local)
    if (ctx.mcpClient) {
      const result = await ctx.mcpClient.deleteCustomFile(
        decodedFilename,
        ctx.dataRoot,
      );
      if (result.success) {
        return new Response(
          JSON.stringify({ success: true, message: result.message }),
          {
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return new Response(
        JSON.stringify({ error: result.message || "Failed to delete file" }),
        {
          status: 500,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Fallback: direct file delete when MCP is not enabled
    const filePath = `${ctx.dataRoot}/identity/custom/${decodedFilename}`;
    await Deno.remove(filePath);

    return new Response(
      JSON.stringify({ success: true, message: "File deleted" }),
      {
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return new Response(
        JSON.stringify({ error: "File not found" }),
        {
          status: 404,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    console.error("[Routes] handleDeleteCustomFile error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to delete file" }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}

// =============================================================================
// Memories Settings Routes
// =============================================================================

/**
 * Valid memory granularities for route parameters.
 */
const VALID_MEMORY_GRANULARITIES = [
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "significant",
];

/**
 * Date validation regex (same as entity-core).
 */
const DATE_REGEX = /^\d{4}(-W\d{2}|(-\d{2})?(-\d{2})?)$/;

/**
 * Handle GET /fragments/settings/memories - Memories view fragment.
 */
export function handleMemoriesFragment(_ctx: RouteContext): Response {
  const html = renderMemoriesView("daily");
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/memories/:granularity - Memory list fragment.
 */
export async function handleMemoriesListFragment(
  ctx: RouteContext,
  granularity: string,
  url: URL,
): Promise<Response> {
  if (!VALID_MEMORY_GRANULARITIES.includes(granularity)) {
    return new Response("Invalid granularity", {
      status: 400,
      headers: { "Content-Type": "text/plain" },
    });
  }

  const offset = parseInt(url.searchParams.get("offset") || "0");
  const beforeDate = url.searchParams.get("before") || undefined;
  const afterDate = url.searchParams.get("after") || undefined;
  const limit = 50;

  try {
    if (!ctx.mcpClient?.isConnected()) {
      const html = renderMemoryList(
        granularity as
          | "daily"
          | "weekly"
          | "monthly"
          | "yearly"
          | "significant",
        [],
      );
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    const result = await ctx.mcpClient.listMemories(
      granularity as "daily" | "weekly" | "monthly" | "yearly" | "significant",
      limit,
      { offset, beforeDate, afterDate },
    );

    const hasMore = offset + limit < result.total;
    const html = renderMemoryList(
      granularity as "daily" | "weekly" | "monthly" | "yearly" | "significant",
      result.memories,
      { hasMore, nextOffset: offset + limit, total: result.total },
    );

    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleMemoriesListFragment error:", error);
    return new Response(renderSaveError("Failed to list memories"), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}

/**
 * Handle GET /fragments/settings/memories/search?q=... - Search memories.
 */
export async function handleMemoriesSearchFragment(
  ctx: RouteContext,
  url: URL,
): Promise<Response> {
  const query = url.searchParams.get("q") || "";

  if (!query.trim()) {
    return new Response(renderMemorySearchResults("", []), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  if (!ctx.mcpClient?.isConnected()) {
    return new Response(
      renderMemorySearchResults(query, [], "Not connected to entity-core"),
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  try {
    const results = await ctx.mcpClient.searchMemories(query, {
      maxResults: 50,
    });
    const html = renderMemorySearchResults(query, results);
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleMemoriesSearchFragment error:", error);
    return new Response(renderSaveError("Search failed"), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}

/**
 * Handle GET /fragments/settings/memories/:granularity/:date - Memory editor fragment.
 */
export async function handleMemoriesEditorFragment(
  ctx: RouteContext,
  granularity: string,
  date: string,
): Promise<Response> {
  if (!VALID_MEMORY_GRANULARITIES.includes(granularity)) {
    return new Response("Invalid granularity", {
      status: 400,
      headers: { "Content-Type": "text/plain" },
    });
  }

  // Significant memories use slug-based filenames (e.g., 2026-04-06_first-conversation.md)
  // Other granularities use date-based filenames, optionally with instance suffix
  // (e.g., 2026-04-06.md or 2026-04-06_psycheros.md)
  const filename = `${date}.md`;
  if (!isValidFilename(filename)) {
    return new Response("Invalid filename", {
      status: 400,
      headers: { "Content-Type": "text/plain" },
    });
  }

  // Extract the date portion for MCP lookup (before any slug suffix).
  // For significant memories, the suffix is the slug — without it, entity-core's
  // findMemoryByDate returns the first file matching the date prefix, which is
  // the wrong memory on dates with multiple significant entries.
  const parts = date.split("_");
  const mcpDate = parts[0];
  const slug = granularity === "significant" && parts.length > 1
    ? parts.slice(1).join("_")
    : undefined;

  if (!ctx.mcpClient?.isConnected()) {
    return new Response(
      renderSaveError("MCP not connected — cannot load memory"),
      {
        status: 503,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  try {
    const entry = await ctx.mcpClient.readMemory(
      granularity as "daily" | "weekly" | "monthly" | "yearly" | "significant",
      mcpDate,
      slug,
    );

    if (!entry) {
      return new Response(renderSaveError("Memory not found"), {
        status: 404,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    const metadata = {
      sourceInstance: entry.sourceInstance,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      version: entry.version,
    };

    const html = renderMemoryEditor(
      granularity as "daily" | "weekly" | "monthly" | "yearly" | "significant",
      date,
      entry.content,
      metadata,
    );

    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleMemoriesEditorFragment error:", error);
    return new Response(renderSaveError("Failed to load memory"), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}

/**
 * Handle POST /api/memories/:granularity/:date/reroll — Regenerate a
 * memory from its sources, replacing a corrupted run.
 *
 * Daily re-runs the summarizer over that day's conversations (psycheros
 * side) and replaces this instance's own file, nothing else: bullets in it
 * naming chats this instance never held are put back after the regenerated
 * ones (`keptFromElsewhere` in the response), and a daily memory written by
 * another instance is refused. If generation fails, the day keeps the memory
 * it had. Weekly/monthly/yearly re-consolidate INSIDE entity-core from
 * the shorter periods that exist now — so a rerolled daily flows into
 * the fresh weekly. The previous text is archived to
 * `.psycheros/memory-baks/` (one .bak per memory, overwritten each
 * reroll) and returned in the response. The response also names the
 * downstream consolidation that consumed this period, when one exists.
 */
export async function handleRerollMemory(
  ctx: RouteContext,
  granularity: string,
  date: string,
): Promise<Response> {
  const respond = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  if (!["daily", "weekly", "monthly", "yearly"].includes(granularity)) {
    return respond(400, {
      success: false,
      error:
        `Rerolling "${granularity}" memories isn't supported — they're hand-authored, not generated.`,
    });
  }
  const gran = granularity as "daily" | "weekly" | "monthly" | "yearly";
  const mcp = ctx.mcpClient;
  if (!mcp?.isConnected()) {
    return respond(503, {
      success: false,
      error: "MCP not connected — cannot reroll",
    });
  }
  const mcpDate = date.split("_")[0];

  // Read + archive the text about to be replaced BEFORE touching anything
  // — the .bak is the restore path (paste back into the editor) if the
  // reroll is worse than what it replaced. A daily memory is filed per
  // instance, and a date can hold several: read by date alone answers with
  // whichever is found first, so this instance's own is asked for by name.
  let previous: string;
  let writer: string | undefined;
  try {
    const own = gran === "daily"
      ? await mcp.readMemory(gran, mcpDate, undefined, mcp.instanceId)
      : null;
    const entry = own ?? await mcp.readMemory(gran, mcpDate);
    if (!entry) {
      return respond(404, {
        success: false,
        error: "Memory not found — nothing to reroll",
      });
    }
    previous = entry.content;
    writer = entry.sourceInstance;
  } catch (error) {
    return respond(500, {
      success: false,
      error: `Could not read the current memory: ${
        error instanceof Error ? error.message : String(error)
      }`,
    });
  }

  // Another instance's memory is not this one's to regenerate.
  if (gran === "daily" && writer !== mcp.instanceId) {
    return respond(409, {
      success: false,
      error: `The daily memory for ${mcpDate} was written by ${
        writer || "an unnamed instance"
      }, not by this one (${mcp.instanceId}). A reroll regenerates only the daily memory this instance summarized.`,
      previous,
    });
  }
  const bakDir = join(ctx.dataRoot, ".psycheros", "memory-baks");
  const bakPath = join(bakDir, `${gran}-${mcpDate}.md.bak`);
  // The latest copy, and one per run beside it: repeated rerolls used to
  // leave only the text of the run before the last.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  try {
    await Deno.mkdir(bakDir, { recursive: true });
    await Deno.writeTextFile(bakPath, previous);
    await Deno.writeTextFile(
      join(bakDir, stampedBackupName(gran, mcpDate, stamp)),
      previous,
    );
    await pruneBackups(bakDir, gran, mcpDate, 10);
  } catch (err) {
    console.warn("[Memory:reroll] .bak archive failed:", err);
  }

  // Downstream notice: a consolidation that already consumed this
  // period keeps the OLD derived text until it is rerolled too.
  let downstream: Record<string, unknown> | null = null;
  const ds = getDownstreamPeriod(gran, mcpDate);
  if (ds) {
    let exists = false;
    try {
      exists = !!(await mcp.readMemory(ds.granularity, ds.date));
    } catch { /* absent */ }
    downstream = { ...ds, exists };
  }

  if (gran === "daily") {
    // Clear every already-done gate (DB record, chat markers, the
    // entity-core copy) so the summarizer regenerates.
    const existing = ctx.db.getMemorySummary(mcpDate, "daily");
    if (existing) ctx.db.deleteMemorySummary(existing.id);
    ctx.db.clearChatSummarizedForDate(mcpDate);

    // By instance: without it the lookup is the bare date, which no
    // instance's daily file is named — nothing was deleted, and the
    // "regeneration" merged into the old text instead of replacing it.
    const deleted = await mcp.deleteMemory(
      "daily",
      mcpDate,
      undefined,
      mcp.instanceId,
    );

    const tz = getDisplayTimezone();
    const memoryFile = await summarizeDay(
      new Date(mcpDate + "T00:00:00Z"),
      ctx.db,
      mcp,
      ctx.dataRoot,
      tz ? { timezone: tz, cutoffHour: DEFAULT_CUTOFF_HOUR } : undefined,
      { activeProfile: ctx.getActiveLLMProfile() ?? undefined },
    );
    if (!memoryFile) {
      // The day keeps the memory it had, file and record alike.
      const restored = await mcp.updateMemory("daily", mcpDate, previous);
      if (existing) {
        ctx.db.upsertMemorySummary(
          mcpDate,
          "daily",
          existing.filePath,
          existing.chatIds,
        );
      }
      return respond(500, {
        success: false,
        error:
          `Regeneration produced no memory (no conversations found or generation failed). ${
            restored
              ? "The previous memory was put back as it was."
              : `The previous memory could not be put back — it is archived at ${bakPath}.`
          }`,
        previous,
        bakPath,
        downstream,
      });
    }

    // Lines another writer left in this file are not this run's to replace.
    // A tag names one of this instance's conversations by its full id or by
    // the leading characters a model kept of it; the Discord summary is
    // filed under a synthetic chat id that no conversation table holds.
    const verdicts = judgeChatTags(
      previous,
      (tag) =>
        tag.startsWith("Discord-")
          ? [tag]
          : ctx.db.findConversationIdsByPrefix(tag),
    );
    const ambiguousChatTags = [...verdicts]
      .filter(([, verdict]) => verdict === "ambiguous")
      .map(([tag]) => tag);
    const kept = bulletsFromElsewhere(
      previous,
      (chatId) => verdicts.get(chatId) === "own",
    );
    let content = memoryFile.content;
    if (kept.length > 0) content = withBullets(memoryFile.content, kept);
    // Write the result down as it is answered: with bullets kept, or when
    // something survived the delete and the regeneration merged into it.
    if (kept.length > 0 || !deleted) {
      await mcp.updateMemory("daily", mcpDate, content);
    }
    console.log(
      `[Memory:reroll] daily ${mcpDate} regenerated${
        kept.length > 0 ? `; kept ${kept.length} bullet(s) from elsewhere` : ""
      }${
        ambiguousChatTags.length > 0
          ? `; ${ambiguousChatTags.length} tag(s) fit more than one conversation, their lines kept`
          : ""
      }`,
    );
    return new Response(
      JSON.stringify({
        success: true,
        granularity: "daily",
        date: mcpDate,
        content,
        previous,
        bakPath,
        downstream,
        keptFromElsewhere: kept.length,
        ambiguousChatTags,
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }

  // Weekly/monthly/yearly: delete + re-consolidate inside entity-core.
  await mcp.deleteMemory(gran, mcpDate);
  const result = await mcp.consolidateMemory(gran, mcpDate);
  if (!result.success) {
    return respond(500, {
      success: false,
      error:
        `Consolidation failed: ${result.message}. The old text is preserved at ${bakPath}.`,
      previous,
      bakPath,
      downstream,
    });
  }
  let content: string | null = null;
  try {
    content = (await mcp.readMemory(gran, mcpDate))?.content ?? null;
  } catch { /* read-back raced; the UI reload fetches the editor anyway */ }
  console.log(`[Memory:reroll] ${gran} ${mcpDate} re-consolidated`);
  return new Response(
    JSON.stringify({
      success: true,
      granularity: gran,
      date: mcpDate,
      content,
      previous,
      bakPath,
      downstream,
    }),
    { headers: { "Content-Type": "application/json" } },
  );
}

/**
 * Handle POST /api/memories/:granularity/:date - Save edited memory.
 */
export async function handleSaveMemory(
  ctx: RouteContext,
  granularity: string,
  date: string,
  request: Request,
): Promise<Response> {
  if (!VALID_MEMORY_GRANULARITIES.includes(granularity)) {
    return new Response(renderSaveError("Invalid granularity"), {
      status: 400,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  // Significant memories use slug-based filenames (e.g., 2026-04-06_first-conversation.md)
  // Other granularities use date-based filenames, optionally with instance suffix
  // (e.g., 2026-04-06.md or 2026-04-06_psycheros.md)
  const filename = `${date}.md`;
  if (!isValidFilename(filename)) {
    return new Response(renderSaveError("Invalid filename"), {
      status: 400,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  // Extract the date portion for MCP lookup (before any slug suffix)
  const parts = date.split("_");
  const mcpDate = parts[0];
  const slug = granularity === "significant" && parts.length > 1
    ? parts.slice(1).join("_")
    : undefined;

  if (!ctx.mcpClient?.isConnected()) {
    return new Response(
      renderSaveError("MCP not connected — cannot save memory"),
      {
        status: 503,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  try {
    // Parse form data
    const formData = await request.formData();
    const content = formData.get("content") as string | null;

    if (!content || content.trim().length === 0) {
      return new Response(renderSaveError("Content cannot be empty"), {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    await ctx.mcpClient.updateMemory(
      granularity as "daily" | "weekly" | "monthly" | "yearly" | "significant",
      mcpDate,
      content,
      slug,
    );

    return new Response(renderSaveSuccess(), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleSaveMemory error:", error);
    return new Response(renderSaveError("Failed to save memory"), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}

/**
 * Convert a title to a URL-safe filename slug.
 */
function slugify(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .substring(0, 50);
}

/**
 * Handle POST /api/memories/significant/create - Create a new significant memory.
 */
export async function handleCreateSignificantMemory(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const title = formData.get("title") as string | null;
    const date = formData.get("date") as string | null;
    const content = formData.get("content") as string | null;

    if (!date || !DATE_REGEX.test(date)) {
      return new Response(renderSaveError("Invalid date format"), {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (!content || content.trim().length === 0) {
      return new Response(renderSaveError("Content cannot be empty"), {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // Derive slug from title, or auto-generate from first line of content
    const displayTitle = title || content.trim().split("\n")[0];
    const slug = (title && title.trim().length > 0)
      ? slugify(title)
      : slugify(content.trim().split("\n")[0].replace(/^[-*#>\s]+/, ""));

    if (!slug) {
      return new Response(
        renderSaveError("Could not generate filename from title"),
        {
          status: 400,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        },
      );
    }

    if (!ctx.mcpClient?.isConnected()) {
      return new Response(
        renderSaveError("MCP not connected — cannot create significant memory"),
        {
          status: 503,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        },
      );
    }

    const formattedContent = `# ${displayTitle}

${content.trim()}
`;

    await ctx.mcpClient.createMemory(
      "significant",
      date,
      formattedContent,
      [],
      slug,
    );

    // Return redirect to refresh the significant tab
    return new Response("", {
      status: 200,
      headers: {
        "HX-Redirect": "/fragments/settings/memories/significant",
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  } catch (error) {
    console.error("[Routes] handleCreateSignificantMemory error:", error);
    return new Response(
      renderSaveError("Failed to create significant memory"),
      {
        status: 500,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }
}

/**
 * Handle DELETE /api/memories/significant/:filename - Delete a significant memory.
 */
export async function handleDeleteSignificantMemory(
  ctx: RouteContext,
  filename: string,
): Promise<Response> {
  // Extract date and slug from the URL filename (e.g., "2026-04-06_some-slug" -> date + slug)
  const decoded = decodeURIComponent(filename);
  const parts = decoded.split("_");
  const date = parts[0];
  const slug = parts.length > 1 ? parts.slice(1).join("_") : undefined;

  if (!ctx.mcpClient?.isConnected()) {
    return new Response(
      JSON.stringify({ error: "MCP not connected — cannot delete memory" }),
      {
        status: 503,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  try {
    const deleted = await ctx.mcpClient.deleteMemory("significant", date, slug);

    if (!deleted) {
      console.warn(`[Routes] Memory not found for delete: ${decoded}`);
      return new Response(
        JSON.stringify({ error: "Memory not found" }),
        {
          status: 404,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    console.log(`[Routes] Deleted significant memory via MCP: ${decoded}`);

    return new Response(
      JSON.stringify({ success: true }),
      {
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    console.error("[Routes] handleDeleteSignificantMemory error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to delete memory" }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}

// =============================================================================
// Memory Consolidation Routes
// =============================================================================

/**
 * Handle POST /api/memory/consolidate/:granularity - Trigger memory consolidation
 *
 * Manually triggers consolidation for testing/debugging purposes.
 * Delegates to entity-core via MCP.
 * Granularity can be "weekly", "monthly", or "yearly".
 *
 * @param ctx - Route context
 * @param granularity - The consolidation granularity
 * @returns HTTP Response with JSON result
 */
export async function handleMemoryConsolidate(
  ctx: RouteContext,
  granularity: string,
): Promise<Response> {
  // Validate granularity
  if (
    granularity !== "weekly" && granularity !== "monthly" &&
    granularity !== "yearly"
  ) {
    return new Response(
      JSON.stringify({
        error:
          `Invalid granularity: ${granularity}. Must be weekly, monthly, or yearly.`,
      }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        error: "Consolidation requires MCP connection to entity-core",
      }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const result = await ctx.mcpClient.consolidateMemories({
      granularity: granularity as "weekly" | "monthly" | "yearly",
    });

    return new Response(
      JSON.stringify(result),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] handleMemoryConsolidate error:", error);
    return new Response(
      JSON.stringify({ success: false, error: "Consolidation failed" }),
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

// =============================================================================
// MCP Sync Routes
// =============================================================================

// In-memory guard to prevent double-runs
let consolidationRunning = false;

/**
 * Handle GET /fragments/settings/memories/consolidation - Consolidation status tab.
 * Consolidation status is now managed by entity-core. If MCP is connected, show
 * the UI with a catch-up button that delegates to entity-core.
 */
export function handleConsolidationFragment(ctx: RouteContext): Response {
  try {
    // Consolidation runs in entity-core; if MCP is available, show the UI.
    // Since we can't check entity-core's consolidation status without calling it,
    // assume all may need consolidation and let the user trigger it.
    const mcpAvailable = !!ctx.mcpClient;
    const html = renderConsolidationTab({
      weekly: mcpAvailable,
      monthly: mcpAvailable,
      yearly: mcpAvailable,
    });
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleConsolidationFragment error:", error);
    return new Response(
      renderSaveError("Failed to check consolidation status"),
      {
        status: 500,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }
}

/**
 * Handle POST /api/memories/consolidation/run - Run catch-up consolidation.
 * Delegates to entity-core via MCP.
 */
export function handleConsolidationRun(ctx: RouteContext): Response {
  if (!ctx.mcpClient) {
    return new Response(
      renderSaveError("Consolidation requires MCP connection to entity-core"),
      {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  if (consolidationRunning) {
    return new Response(renderSaveError("Consolidation is already running"), {
      status: 409,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  consolidationRunning = true;

  // Return the loading state immediately
  const html = renderConsolidationRunning();
  const response = new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

  // Fire consolidation in background via MCP
  runConsolidationInBackground(ctx);

  return response;
}

/**
 * Run all consolidations in the background via MCP and broadcast results via SSE.
 */
function runConsolidationInBackground(ctx: RouteContext): void {
  const mcpClient = ctx.mcpClient;

  if (!mcpClient) {
    consolidationRunning = false;
    return;
  }

  mcpClient.consolidateMemories({ all: true })
    .then((result) => {
      const displayResults = result.consolidations.map((c) => ({
        granularity: c.granularity,
        success: c.success,
        error: c.error,
      }));

      const html = renderConsolidationComplete(displayResults);
      getBroadcaster().broadcastUpdate({
        target: "#consolidation-content",
        html,
        swap: "outerHTML",
      }, null);
    })
    .catch((error) => {
      console.error("[Routes] Background consolidation failed:", error);
      const html = renderConsolidationComplete([
        {
          granularity: "consolidation",
          success: false,
          error: error instanceof Error ? error.message : String(error),
        },
      ]);
      getBroadcaster().broadcastUpdate({
        target: "#consolidation-content",
        html,
        swap: "outerHTML",
      }, null);
    })
    .finally(() => {
      consolidationRunning = false;
    });
}

// =============================================================================
// Memory Instructions Routes
// =============================================================================

/**
 * Handle GET /fragments/settings/memories/instructions - Configuration tab.
 * Loads and displays daily memory-writing instructions + the eager-RAG limit.
 */
export async function handleInstructionsFragment(
  ctx: RouteContext,
): Promise<Response> {
  try {
    const settings = await loadMemorySettings(ctx.dataRoot);
    const html = renderInstructionsTab(settings);
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleInstructionsFragment error:", error);
    return new Response(
      renderSaveError("Failed to load memory configuration"),
      {
        status: 500,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }
}

/**
 * Handle POST /api/memories/instructions - Save memory configuration.
 * Persists daily instructions + the eager-RAG chunk limit.
 */
export async function handleSaveMemoryInstructions(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const dailyInstructions = formData.get("dailyInstructions");

    if (typeof dailyInstructions !== "string") {
      return new Response(renderSaveError("Missing instructions"), {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    const ragMaxChunks = clampRagMaxChunks(formData.get("ragMaxChunks"));

    await saveMemorySettings(ctx.dataRoot, { dailyInstructions, ragMaxChunks });

    return new Response(renderSaveSuccess(), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleSaveMemoryInstructions error:", error);
    return new Response(
      renderSaveError("Failed to save memory configuration"),
      {
        status: 500,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }
}

/**
 * Handle POST /api/mcp/sync - Manually trigger MCP sync
 *
 * Triggers an immediate pull + push with entity-core.
 * Useful for testing or when you need to sync immediately.
 *
 * @param ctx - Route context
 * @returns HTTP Response with JSON result
 */
export async function handleMcpSync(ctx: RouteContext): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error:
          "MCP is not enabled. Set PSYCHEROS_MCP_ENABLED=true to use entity-core sync.",
      }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    // Check if connected
    if (!ctx.mcpClient.isConnected()) {
      return new Response(
        JSON.stringify({
          success: false,
          connected: false,
          message: "MCP client is not connected to entity-core",
        }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Pull latest from entity-core. Pending local writes flow through
    // the scheduler's `mcp.push-identity-change` queue automatically —
    // I report how many are still in flight so the user can see them.
    const identity = await ctx.mcpClient.pull();
    const pending = ctx.mcpClient.getPendingCount();

    const result: {
      success: boolean;
      connected: boolean;
      pulled?: {
        self: number;
        user: number;
        relationship: number;
      };
      pending: {
        identity: number;
      };
    } = {
      success: true,
      connected: true,
      pending,
    };

    if (identity) {
      result.pulled = {
        self: identity.self.length,
        user: identity.user.length,
        relationship: identity.relationship.length,
      };
    }

    return new Response(JSON.stringify(result), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleMcpSync error:", error);
    return new Response(
      JSON.stringify({ success: false, error: "MCP sync failed" }),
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

// =============================================================================
// Snapshot Routes
// =============================================================================

/**
 * Handle GET /api/snapshots - List all snapshots
 *
 * Returns snapshots grouped by category with metadata.
 *
 * @param ctx - Route context
 * @returns HTTP Response with JSON result
 */
export async function handleListSnapshots(
  ctx: RouteContext,
): Promise<Response> {
  // Snapshots are centralized in entity-core - require MCP connection
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Snapshots require entity-core connection. Please enable MCP.",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const result = await ctx.mcpClient.listSnapshots();

  if (!result.success) {
    return new Response(
      JSON.stringify({ success: false, error: result.error }),
      {
        status: 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  return new Response(JSON.stringify(result), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle GET /api/snapshots/:id - Get snapshot content
 *
 * @param ctx - Route context
 * @param snapshotId - The snapshot ID (category/filename_timestamp)
 * @returns HTTP Response with JSON result
 */
export async function handleGetSnapshot(
  ctx: RouteContext,
  snapshotId: string,
): Promise<Response> {
  // Snapshots are centralized in entity-core - require MCP connection
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Snapshots require entity-core connection. Please enable MCP.",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const decodedId = decodeURIComponent(snapshotId);
  const result = await ctx.mcpClient.getSnapshotContent(decodedId);

  if (!result.success) {
    return new Response(
      JSON.stringify({ success: false, error: result.error }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  return new Response(JSON.stringify(result), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/snapshots/:id/restore - Restore snapshot
 *
 * @param ctx - Route context
 * @param snapshotId - The snapshot ID to restore
 * @returns HTTP Response with JSON result
 */
export async function handleRestoreSnapshot(
  ctx: RouteContext,
  snapshotId: string,
): Promise<Response> {
  // Decode URL-encoded snapshot ID (e.g., custom%2Fmy_facets -> custom/my_facets)
  const decodedId = decodeURIComponent(snapshotId);

  // Local snapshot: ID is a filesystem path
  if (decodedId.startsWith("/")) {
    const manager = new IdentityFileManager(
      ctx.mcpClient ?? null,
      ctx.dataRoot,
    );
    const result = await manager.restoreFromSnapshot(decodedId);

    if (!result.success) {
      const errorHtml = `<div class="snapshot-error">Local restore failed: ${
        escapeHtml(result.message || "Unknown error")
      }</div>`;
      return new Response(errorHtml, {
        status: 500,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // Return entity-core snapshots view after restore
    const localSnapshots = await manager.listSnapshots();
    const snapshots = localSnapshots.map((s) => ({
      id: s.path,
      category: s.category,
      filename: s.filename,
      timestamp: s.date,
      date: s.date,
      reason: "local",
      source: "local" as const,
    }));
    const html = renderEntityCoreSnapshots(snapshots);
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  // Entity-core snapshot
  if (!ctx.mcpClient) {
    return new Response(
      `<div class="snapshot-error">Snapshots require entity-core connection. Please enable MCP.</div>`,
      {
        status: 503,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
        },
      },
    );
  }

  const result = await ctx.mcpClient.restoreSnapshot(decodedId);

  if (!result.success) {
    const errorHtml = `<div class="snapshot-error">Restore failed: ${
      escapeHtml(result.error || "Unknown error")
    }</div>`;
    return new Response(errorHtml, {
      status: 500,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  }

  // Sync restored file to local disk so Core Prompts UI shows updated content.
  // pull() (called inside restoreSnapshot) updates the in-memory cache, but the
  // Core Prompts UI reads identity files from disk at projectRoot/identity/.
  const idMatch = decodedId.match(/^(.+)\/(.+)_\d{4}-\d{2}-\d{2}T[\d-]+Z$/);
  if (idMatch) {
    const [, cat, filenamePart] = idMatch;
    const fname = `${filenamePart}.md`;
    const identity = await ctx.mcpClient.loadIdentity();
    const files = identity
      ?.[cat as "self" | "user" | "relationship" | "custom"];
    const restored = files?.find((f: { filename: string }) =>
      f.filename === fname
    );
    if (restored) {
      try {
        const localPath = `${ctx.dataRoot}/identity/${cat}/${fname}`;
        await Deno.mkdir(`${ctx.dataRoot}/identity/${cat}`, {
          recursive: true,
        });
        await Deno.writeTextFile(localPath, restored.content);
      } catch (error) {
        console.error(
          "[Snapshot] Failed to sync restored file to local disk:",
          error,
        );
      }
    }
  }

  // Fetch updated list and return HTML
  const listResult = await ctx.mcpClient.listSnapshots();
  const html = renderSnapshotsView(listResult.snapshots || []);
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle POST /api/snapshots/create - Create manual snapshot
 *
 * @param ctx - Route context
 * @returns HTTP Response with JSON result
 */
export async function handleCreateSnapshot(
  ctx: RouteContext,
): Promise<Response> {
  // Snapshots are centralized in entity-core - require MCP connection
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Snapshots require entity-core connection. Please enable MCP.",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const result = await ctx.mcpClient.createSnapshot();

  if (!result.success) {
    const html =
      `<div class="snapshot-error">Failed to create snapshot: ${result.error}</div>`;
    return new Response(html, {
      status: 500,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  }

  // Fetch updated list and return HTML
  const listResult = await ctx.mcpClient.listSnapshots();
  const html = renderSnapshotsView(listResult.snapshots || []);
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/snapshots - Snapshot list fragment
 *
 * @param ctx - Route context
 * @returns HTTP Response with HTML fragment
 */
export async function handleSnapshotsFragment(
  ctx: RouteContext,
): Promise<Response> {
  // Snapshots are centralized in entity-core - require MCP connection
  if (!ctx.mcpClient) {
    const html =
      `<div class="snapshot-error">Snapshots require entity-core connection. Please enable MCP.</div>`;
    return new Response(html, {
      status: 503,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  }

  const result = await ctx.mcpClient.listSnapshots();
  const html = renderSnapshotsView(result.snapshots || []);
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/snapshots/:id - Snapshot preview fragment
 *
 * @param ctx - Route context
 * @param snapshotId - The snapshot ID to preview
 * @returns HTTP Response with HTML fragment
 */
export async function handleSnapshotPreviewFragment(
  ctx: RouteContext,
  snapshotId: string,
): Promise<Response> {
  // Snapshots are centralized in entity-core - require MCP connection
  if (!ctx.mcpClient) {
    return new Response(
      `<div class="snapshot-error">Snapshots require entity-core connection. Please enable MCP.</div>`,
      {
        status: 503,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
        },
      },
    );
  }

  // Decode URL-encoded snapshot ID (e.g., self%2Ffilename -> self/filename)
  const decodedId = decodeURIComponent(snapshotId);
  const result = await ctx.mcpClient.getSnapshotContent(decodedId);

  if (!result.success || !result.content) {
    return new Response(
      `<div class="snapshot-error">Failed to load snapshot: ${
        escapeHtml(result.error || "Unknown error")
      }</div>`,
      {
        status: 404,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
        },
      },
    );
  }

  // Parse snapshot ID to get category and filename
  const match = decodedId.match(/^(.+)\/(.+)_\d{4}-\d{2}-\d{2}T[\d-]+Z$/);
  if (!match) {
    return new Response(
      `<div class="snapshot-error">Invalid snapshot ID</div>`,
      {
        status: 400,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
        },
      },
    );
  }

  const [, category, filenamePart] = match;
  const filename = `${filenamePart}.md`;

  // Import SnapshotCategory from the types file - use string type
  type SnapshotCategoryType = "self" | "user" | "relationship" | "custom";

  const html = renderSnapshotPreview(
    category as SnapshotCategoryType,
    filename,
    result.content,
    decodedId,
  );

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

// =============================================================================
// Lorebook Routes
// =============================================================================

/**
 * Handle GET /api/lorebooks - List all lorebooks
 */
export function handleListLorebooks(ctx: RouteContext): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const lorebooks = ctx.lorebookManager.listLorebooks();
  return new Response(JSON.stringify(lorebooks), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/lorebooks - Create a new lorebook
 */
export async function handleCreateLorebook(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    let name: string;
    let description: string | undefined;

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const formData = await request.formData();
      name = formData.get("name") as string;
      description = formData.get("description") as string || undefined;
    } else {
      const body = await request.json();
      name = body.name;
      description = body.description;
    }

    if (!name || typeof name !== "string") {
      return new Response(
        JSON.stringify({ error: "Missing or invalid name" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    ctx.lorebookManager.createLorebook({
      name,
      description,
      enabled: true,
    });

    // Return updated list for HTMX
    const lorebooks = ctx.lorebookManager.listLorebooks();
    const html = renderLorebooksView(lorebooks);
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleCreateLorebook error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to create lorebook" }),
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
 * Handle GET /api/lorebooks/:id - Get a lorebook with entries
 */
export function handleGetLorebook(
  ctx: RouteContext,
  lorebookId: string,
): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const lorebook = ctx.lorebookManager.getLorebook(lorebookId);
  if (!lorebook) {
    return new Response(
      JSON.stringify({ error: "Lorebook not found" }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const entries = ctx.lorebookManager.listEntries(lorebookId);

  return new Response(JSON.stringify({ ...lorebook, entries }), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle PUT /api/lorebooks/:id - Update a lorebook
 */
export async function handleUpdateLorebook(
  ctx: RouteContext,
  lorebookId: string,
  request: Request,
): Promise<Response> {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    let body: Record<string, unknown>;

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const formData = await request.formData();
      body = { name: formData.get("name") as string };
      const desc = formData.get("description") as string | null;
      if (desc !== null) body.description = desc;
    } else {
      body = await request.json();
    }

    const lorebook = ctx.lorebookManager.updateLorebook(lorebookId, body);

    if (!lorebook) {
      return new Response(
        JSON.stringify({ error: "Lorebook not found" }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // If form-encoded (HTMX), return the updated list view
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const lorebooks = ctx.lorebookManager.listLorebooks();
      const html = renderLorebooksView(lorebooks);
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    return new Response(JSON.stringify(lorebook), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleUpdateLorebook error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to update lorebook" }),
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
 * Handle DELETE /api/lorebooks/:id - Delete a lorebook
 */
export function handleDeleteLorebook(
  ctx: RouteContext,
  lorebookId: string,
): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const deleted = ctx.lorebookManager.deleteLorebook(lorebookId);
  if (!deleted) {
    return new Response(
      JSON.stringify({ error: "Lorebook not found" }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Return updated list for HTMX
  const lorebooks = ctx.lorebookManager.listLorebooks();
  const html = renderLorebooksView(lorebooks);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /api/lorebooks/:id/entries - List entries for a lorebook
 */
export function handleListLorebookEntries(
  ctx: RouteContext,
  lorebookId: string,
): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const entries = ctx.lorebookManager.listEntries(lorebookId);
  return new Response(JSON.stringify(entries), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/lorebooks/:id/entries - Create an entry
 */
export async function handleCreateLorebookEntry(
  ctx: RouteContext,
  lorebookId: string,
  request: Request,
): Promise<Response> {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    let name: string;
    let content: string;
    let triggers: string[];
    let triggerMode: string | undefined;
    let caseSensitive: boolean = false;
    let sticky: boolean = false;
    let stickyDuration: number = 0;
    let nonRecursable: boolean = false;
    let preventRecursion: boolean = false;
    let reTriggerResetsTimer: boolean = true;
    let enabled: boolean = true;
    let priority: number = 0;
    let scanDepth: number = 5;
    let maxTokens: number = 0;

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const formData = await request.formData();
      name = formData.get("name") as string;
      content = formData.get("content") as string;
      triggers = (formData.get("triggers") as string)
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      triggerMode = formData.get("triggerMode") as string || undefined;
      caseSensitive = formData.has("caseSensitive");
      sticky = formData.has("sticky");
      nonRecursable = formData.has("nonRecursable");
      preventRecursion = formData.has("preventRecursion");
      reTriggerResetsTimer = formData.has("reTriggerResetsTimer");
      enabled = formData.has("enabled");
      stickyDuration = parseInt(formData.get("stickyDuration") as string) || 0;
      priority = parseInt(formData.get("priority") as string) || 0;
      scanDepth = parseInt(formData.get("scanDepth") as string) || 5;
      maxTokens = parseInt(formData.get("maxTokens") as string) || 0;
    } else {
      const body = await request.json();
      name = body.name;
      content = body.content;
      triggers = body.triggers;
      triggerMode = body.triggerMode;
      caseSensitive = body.caseSensitive ?? false;
      sticky = body.sticky ?? false;
      stickyDuration = body.stickyDuration ?? 0;
      nonRecursable = body.nonRecursable ?? false;
      preventRecursion = body.preventRecursion ?? false;
      reTriggerResetsTimer = body.reTriggerResetsTimer ?? true;
      enabled = body.enabled ?? true;
      priority = body.priority ?? 0;
      scanDepth = body.scanDepth ?? 5;
      maxTokens = body.maxTokens ?? 0;
    }

    if (!name || typeof name !== "string") {
      return new Response(
        JSON.stringify({ error: "Missing or invalid name" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
    if (!content || typeof content !== "string") {
      return new Response(
        JSON.stringify({ error: "Missing or invalid content" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
    if (!triggers || !Array.isArray(triggers) || triggers.length === 0) {
      return new Response(
        JSON.stringify({ error: "Missing or invalid triggers array" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    ctx.lorebookManager.createEntry(lorebookId, {
      name,
      content,
      triggers,
      triggerMode: triggerMode as
        | "substring"
        | "word"
        | "exact"
        | "regex"
        | undefined,
      caseSensitive,
      sticky,
      stickyDuration,
      nonRecursable,
      preventRecursion,
      reTriggerResetsTimer,
      enabled,
      priority,
      scanDepth,
      maxTokens,
    });

    // Return updated view for HTMX
    const lorebook = ctx.lorebookManager.getLorebook(lorebookId);
    const entries = ctx.lorebookManager.listEntries(lorebookId);
    if (!lorebook) {
      return new Response(
        JSON.stringify({ error: "Lorebook not found" }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }
    const html = renderLorebookDetailView(lorebook, entries);
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleCreateLorebookEntry error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to create entry" }),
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
 * Handle PUT /api/lorebooks/:bookId/entries/:entryId - Update an entry
 */
export async function handleUpdateLorebookEntry(
  ctx: RouteContext,
  _lorebookId: string,
  entryId: string,
  request: Request,
): Promise<Response> {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    let updateData: Record<string, unknown> = {};

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const formData = await request.formData();
      if (formData.get("name")) updateData.name = formData.get("name");
      if (formData.get("content")) updateData.content = formData.get("content");
      if (formData.get("triggers")) {
        updateData.triggers = (formData.get("triggers") as string)
          .split(",")
          .map((t) => t.trim())
          .filter((t) => t.length > 0);
      }
      if (formData.get("triggerMode")) {
        updateData.triggerMode = formData.get("triggerMode");
      }
      updateData.caseSensitive = formData.has("caseSensitive");
      updateData.sticky = formData.has("sticky");
      updateData.nonRecursable = formData.has("nonRecursable");
      updateData.preventRecursion = formData.has("preventRecursion");
      updateData.reTriggerResetsTimer = formData.has("reTriggerResetsTimer");
      updateData.enabled = formData.has("enabled");
      if (formData.get("stickyDuration")) {
        updateData.stickyDuration = parseInt(
          formData.get("stickyDuration") as string,
        );
      }
      if (formData.get("priority")) {
        updateData.priority = parseInt(formData.get("priority") as string);
      }
      if (formData.get("scanDepth")) {
        updateData.scanDepth = parseInt(formData.get("scanDepth") as string);
      }
      if (formData.get("maxTokens")) {
        updateData.maxTokens = parseInt(formData.get("maxTokens") as string);
      }
    } else {
      const body = await request.json();
      updateData = body;
    }

    const entry = await ctx.lorebookManager.updateEntry(entryId, updateData);

    if (!entry) {
      return new Response(
        JSON.stringify({ error: "Entry not found" }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Return updated view for HTMX
    const lorebook = ctx.lorebookManager.getLorebook(entry.bookId);
    const entries = ctx.lorebookManager.listEntries(entry.bookId);
    if (!lorebook) {
      return new Response(
        JSON.stringify({ error: "Lorebook not found" }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }
    const html = renderLorebookDetailView(lorebook, entries);
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleUpdateLorebookEntry error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to update entry" }),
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
 * Handle DELETE /api/lorebooks/:bookId/entries/:entryId - Delete an entry
 */
export function handleDeleteLorebookEntry(
  ctx: RouteContext,
  lorebookId: string,
  entryId: string,
): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const deleted = ctx.lorebookManager.deleteEntry(entryId);
  if (!deleted) {
    return new Response(
      JSON.stringify({ error: "Entry not found" }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Return updated view for HTMX
  const lorebook = ctx.lorebookManager.getLorebook(lorebookId);
  const entries = ctx.lorebookManager.listEntries(lorebookId);
  if (!lorebook) {
    return new Response(
      JSON.stringify({ error: "Lorebook not found" }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
  }
  const html = renderLorebookDetailView(lorebook, entries);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle DELETE /api/lorebooks/state/:conversationId - Reset sticky state
 */
export function handleResetLorebookState(
  ctx: RouteContext,
  conversationId: string,
): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  ctx.lorebookManager.resetState(conversationId);

  return new Response(
    JSON.stringify({ success: true }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Handle POST /api/lorebooks/import-sillytavern - Import a SillyTavern lorebook
 */
export async function handleImportSillyTavernLorebook(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  if (!ctx.lorebookManager) {
    return new Response(
      JSON.stringify({ error: "Lorebook system not available" }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    let jsonData: Record<string, unknown>;
    let fileName: string;

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file") as File | null;
      if (!file) {
        return new Response(
          JSON.stringify({ error: "No file provided" }),
          {
            status: 400,
            headers: {
              "Content-Type": "application/json",
              "Access-Control-Allow-Origin": "*",
            },
          },
        );
      }
      fileName = file.name.replace(/\.json$/i, "") || "Imported Lorebook";
      const text = await file.text();
      jsonData = JSON.parse(text);
    } else {
      const body = await request.json();
      jsonData = body.lorebook || body;
      fileName = body.name || "Imported Lorebook";
    }

    // Validate SillyTavern format
    const stEntries = jsonData.entries;
    if (
      !stEntries || typeof stEntries !== "object" || Array.isArray(stEntries)
    ) {
      return new Response(
        JSON.stringify({
          error: "Invalid SillyTavern lorebook format: missing entries object",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Create the lorebook
    const lorebook = ctx.lorebookManager.createLorebook({
      name: fileName,
      description: "Imported from SillyTavern",
      enabled: true,
    });

    let entryCount = 0;
    const errors: string[] = [];

    for (const [_key, entry] of Object.entries(stEntries)) {
      if (!entry || typeof entry !== "object") continue;

      const e = entry as Record<string, unknown>;
      try {
        const entryKey = Array.isArray(e.key) ? e.key : [];
        const name = (typeof e.comment === "string" && e.comment.trim())
          ? e.comment.trim()
          : (entryKey.length > 0 && typeof entryKey[0] === "string")
          ? entryKey[0].trim()
          : "Untitled";

        const content = typeof e.content === "string" ? e.content : "";

        if (!content.trim()) {
          errors.push(`Skipped entry "${name}": empty content`);
          continue;
        }

        const triggers = entryKey
          .filter((k): k is string => typeof k === "string")
          .map((k) => k.trim())
          .filter((k) => k.length > 0);

        ctx.lorebookManager.createEntry(lorebook.id, {
          name,
          content,
          triggers,
          enabled: e.enabled !== false,
          priority: typeof e.insertion_order === "number"
            ? e.insertion_order
            : 10,
          preventRecursion: !!e.preventRecursion,
          scanDepth: typeof e.depth === "number"
            ? e.depth
            : typeof e.scan_depth === "number"
            ? e.scan_depth
            : 5,
          caseSensitive: !!e.caseSensitive,
          triggerMode: "substring",
          sticky: !!e.constant,
        });
        entryCount++;
      } catch (err) {
        errors.push(
          `Failed to import entry "${
            (e.comment as string) || "unknown"
          }": ${err}`,
        );
      }
    }

    // If form-encoded (HTMX), return the updated list view
    if (contentType.includes("multipart/form-data")) {
      const lorebooks = ctx.lorebookManager.listLorebooks();
      const html = renderLorebooksView(lorebooks);
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    return new Response(
      JSON.stringify({
        success: true,
        bookId: lorebook.id,
        entryCount,
        errors,
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] handleImportSillyTavernLorebook error:", error);
    return new Response(
      JSON.stringify({
        error: "Failed to import lorebook: " +
          (error instanceof Error ? error.message : String(error)),
      }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
}

// =============================================================================
// Lorebook Fragment Handlers
// =============================================================================

/**
 * Handle GET /fragments/settings/lorebooks - Lorebooks list view
 */
export function handleLorebooksFragment(ctx: RouteContext): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      '<div class="error">Lorebook system not available</div>',
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  const lorebooks = ctx.lorebookManager.listLorebooks();
  const html = renderLorebooksView(lorebooks);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/lorebooks/:id - Single lorebook view
 */
export function handleLorebookDetailFragment(
  ctx: RouteContext,
  lorebookId: string,
): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      '<div class="error">Lorebook system not available</div>',
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  const lorebook = ctx.lorebookManager.getLorebook(lorebookId);
  if (!lorebook) {
    return new Response(
      '<div class="error">Lorebook not found</div>',
      { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  const entries = ctx.lorebookManager.listEntries(lorebookId);
  const html = renderLorebookDetailView(lorebook, entries);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/lorebooks/:bookId/entries/:entryId/edit - Entry editor
 */
export function handleLorebookEntryEditFragment(
  ctx: RouteContext,
  _bookId: string,
  entryId: string,
): Response {
  if (!ctx.lorebookManager) {
    return new Response(
      '<div class="error">Lorebook system not available</div>',
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  const entry = ctx.lorebookManager.getEntry(entryId);
  if (!entry) {
    return new Response(
      '<div class="error">Entry not found</div>',
      { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  const html = renderEntryEditor(entry);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

// =============================================================================
// Knowledge Graph Routes
// =============================================================================

/**
 * Handle GET /api/graph?limit=N - Get full graph data for visualization.
 * `limit` bounds how many nodes are loaded (default 500, uncapped above it —
 * the graph UI exposes this to the user).
 *
 * @param ctx - Route context
 * @param request - HTTP request (query: limit)
 * @returns HTTP Response with JSON graph data
 */
export async function handleGetGraphData(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        error: "Knowledge Graph requires entity-core connection",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const parsedLimit = parseInt(
    new URL(request.url).searchParams.get("limit") ?? "",
    10,
  );
  const nodeLimit = Number.isInteger(parsedLimit) && parsedLimit >= 1
    ? parsedLimit
    : 500;

  try {
    const [nodes, edges, stats] = await Promise.all([
      ctx.mcpClient.getGraphNodes({ limit: nodeLimit }),
      ctx.mcpClient.getGraphEdges(),
      ctx.mcpClient.getGraphStats(),
    ]);

    return new Response(
      JSON.stringify({ nodes, edges, stats }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Graph] Failed to get graph data:", error);
    return new Response(
      JSON.stringify({ error: "Failed to fetch graph data" }),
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
 * Handle POST /api/graph/nodes - Create a graph node
 *
 * @param ctx - Route context
 * @param request - HTTP request with node data
 * @returns HTTP Response with result
 */
export async function handleCreateGraphNode(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Knowledge Graph requires entity-core connection",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const body = await request.json();
    const result = await ctx.mcpClient.createGraphNode(body);
    return new Response(JSON.stringify(result), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Graph] Failed to create node:", error);
    return new Response(
      JSON.stringify({ success: false, error: "Failed to create node" }),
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
 * Handle POST /api/graph/edges - Create a graph edge
 *
 * @param ctx - Route context
 * @param request - HTTP request with edge data
 * @returns HTTP Response with result
 */
export async function handleCreateGraphEdge(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Knowledge Graph requires entity-core connection",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const body = await request.json();
    const result = await ctx.mcpClient.createGraphEdge(body);
    return new Response(JSON.stringify(result), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Graph] Failed to create edge:", error);
    return new Response(
      JSON.stringify({ success: false, error: "Failed to create edge" }),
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
 * Handle DELETE /api/graph/nodes/:id - Delete a graph node
 *
 * @param ctx - Route context
 * @param nodeId - Node ID to delete
 * @returns HTTP Response with result
 */
export async function handleDeleteGraphNode(
  ctx: RouteContext,
  nodeId: string,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Knowledge Graph requires entity-core connection",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const result = await ctx.mcpClient.deleteGraphNode(nodeId);
  return new Response(JSON.stringify(result), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle DELETE /api/graph/edges/:id - Delete a graph edge
 *
 * @param ctx - Route context
 * @param edgeId - Edge ID to delete
 * @returns HTTP Response with result
 */
export async function handleDeleteGraphEdge(
  ctx: RouteContext,
  edgeId: string,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Knowledge Graph requires entity-core connection",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  const result = await ctx.mcpClient.deleteGraphEdge(edgeId);
  return new Response(JSON.stringify(result), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle PUT /api/graph/nodes/:id - Update a graph node
 */
export async function handleUpdateGraphNode(
  ctx: RouteContext,
  request: Request,
  nodeId: string,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Knowledge Graph requires entity-core connection",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const body = await request.json();
    const result = await ctx.mcpClient.updateGraphNode(nodeId, body);
    return new Response(JSON.stringify(result), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Graph] Failed to update node:", error);
    return new Response(
      JSON.stringify({ success: false, error: "Failed to update node" }),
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
 * Handle PUT /api/graph/edges/:id - Update a graph edge
 */
export async function handleUpdateGraphEdge(
  ctx: RouteContext,
  request: Request,
  edgeId: string,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Knowledge Graph requires entity-core connection",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const body = await request.json();
    const result = await ctx.mcpClient.updateGraphEdge(edgeId, body);
    return new Response(JSON.stringify(result), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Graph] Failed to update edge:", error);
    return new Response(
      JSON.stringify({ success: false, error: "Failed to update edge" }),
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

// =============================================================================
// Background Image Upload Routes
// =============================================================================

/**
 * Handle GET /api/backgrounds - List uploaded background images
 *
 * @param ctx - Route context
 * @returns HTTP Response with JSON array of backgrounds
 */
export async function handleListBackgrounds(
  ctx: RouteContext,
): Promise<Response> {
  const backgroundsDir = `${ctx.dataRoot}/.psycheros/backgrounds`;
  const backgrounds: Array<{ filename: string; url: string }> = [];

  try {
    for await (const entry of Deno.readDir(backgroundsDir)) {
      if (entry.isFile && /\.(jpg|jpeg|png|gif|webp)$/i.test(entry.name)) {
        backgrounds.push({
          filename: entry.name,
          url: `/backgrounds/${entry.name}`,
        });
      }
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) {
      throw error;
    }
  }

  return new Response(JSON.stringify({ backgrounds }), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/backgrounds - Upload a background image
 *
 * @param ctx - Route context
 * @param request - HTTP Request with multipart form data
 * @returns HTTP Response with JSON result
 */
export async function handleUploadBackground(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const file = formData.get("background");

    if (!file || !(file instanceof File)) {
      return new Response(
        JSON.stringify({ error: "No file provided" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Validate file type
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      return new Response(
        JSON.stringify({
          error: "Invalid file type. Allowed: JPEG, PNG, GIF, WebP",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Validate file size
    if (file.size > MAX_BACKGROUND_SIZE) {
      return new Response(
        JSON.stringify({ error: "File too large. Maximum size: 5MB" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Ensure backgrounds directory exists (inside .psycheros/ for persistence across container rebuilds)
    const backgroundsDir = `${ctx.dataRoot}/.psycheros/backgrounds`;
    await Deno.mkdir(backgroundsDir, { recursive: true });

    // Generate unique filename
    const timestamp = Date.now();
    const randomSuffix = Math.random().toString(36).substring(2, 8);
    const ext = file.name.split(".").pop()?.toLowerCase() || "png";
    const filename = `bg-${timestamp}-${randomSuffix}.${ext}`;

    // Write file
    const filePath = `${backgroundsDir}/${filename}`;
    const arrayBuffer = await file.arrayBuffer();
    await Deno.writeFile(filePath, new Uint8Array(arrayBuffer));

    return new Response(
      JSON.stringify({
        success: true,
        filename,
        url: `/backgrounds/${filename}`,
      }),
      {
        status: 201,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] handleUploadBackground error:", error);
    return new Response(
      JSON.stringify({ error: "Upload failed" }),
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
 * Handle DELETE /api/backgrounds/:filename - Delete a background image
 *
 * @param ctx - Route context
 * @param filename - The filename to delete
 * @returns HTTP Response with JSON result
 */
export async function handleDeleteBackground(
  ctx: RouteContext,
  filename: string,
): Promise<Response> {
  // Sanitize filename - only allow safe characters
  const decodedFilename = decodeURIComponent(filename);
  if (!/^[a-zA-Z0-9_.-]+$/.test(decodedFilename)) {
    return new Response(
      JSON.stringify({ error: "Invalid filename" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  // Only allow image files
  if (!/\.(jpg|jpeg|png|gif|webp)$/i.test(decodedFilename)) {
    return new Response(
      JSON.stringify({ error: "Invalid file type" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const filePath =
      `${ctx.dataRoot}/.psycheros/backgrounds/${decodedFilename}`;
    await Deno.remove(filePath);

    return new Response(
      JSON.stringify({ success: true, message: "Background deleted" }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return new Response(
        JSON.stringify({ error: "File not found" }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
    console.error("[Routes] handleDeleteBackground error:", error);
    return new Response(
      JSON.stringify({ error: "Delete failed" }),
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
 * Handle GET /backgrounds/:filename - Serve an uploaded background image.
 *
 * Files are stored in .psycheros/backgrounds/ (outside web/) for persistence
 * across Docker container rebuilds.
 *
 * @param ctx - Route context
 * @param filename - The filename to serve
 * @returns HTTP Response with file content or 404
 */
export async function handleServeBackground(
  ctx: RouteContext,
  filename: string,
): Promise<Response> {
  // Sanitize filename
  const decodedFilename = decodeURIComponent(filename);
  if (!/^[a-zA-Z0-9_.-]+$/.test(decodedFilename)) {
    return new Response("Forbidden", {
      status: 403,
      headers: { "Content-Type": "text/plain" },
    });
  }

  // Only allow image files
  if (!/\.(jpg|jpeg|png|gif|webp)$/i.test(decodedFilename)) {
    return new Response("Forbidden", {
      status: 403,
      headers: { "Content-Type": "text/plain" },
    });
  }

  const filePath = `${ctx.dataRoot}/.psycheros/backgrounds/${decodedFilename}`;

  try {
    const content = await Deno.readFile(filePath);
    const mimeType = getMimeType(filePath);

    return new Response(content, {
      headers: {
        "Content-Type": mimeType,
        "Cache-Control": "no-cache",
      },
    });
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return new Response("Not Found", {
        status: 404,
        headers: { "Content-Type": "text/plain" },
      });
    }
    throw error;
  }
}

// =============================================================================
// LLM Settings Routes
// =============================================================================

/**
 * Handle GET /api/llm-settings - Return current LLM profile settings (API keys masked).
 */
export function handleGetLLMSettings(ctx: RouteContext): Response {
  const settings = ctx.getLLMProfileSettings();
  const masked = maskProfileSettings(settings);
  return new Response(JSON.stringify(masked), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/llm-settings - Save and apply LLM profile settings.
 * Accepts the full LLMProfileSettings object. Preserves existing API keys
 * when the masked value is sent back.
 */
export async function handleSaveLLMSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as LLMProfileSettings;
    const current = ctx.getLLMProfileSettings();

    // Preserve real API keys when masked values are sent back
    for (const profile of body.profiles) {
      const existing = current.profiles.find((p) => p.id === profile.id);
      if (existing && profile.apiKey.includes("••••")) {
        profile.apiKey = existing.apiKey;
      }
    }

    await ctx.updateLLMProfileSettings(body);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveLLMSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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
 * Reasoning-effort write-in shape: a short lowercase token (low, high, max,
 * xhigh…). Providers keep inventing values, so nothing is allowlisted here —
 * per-model validity is gated at request build (supportsReasoningEffortParam).
 */
const REASONING_EFFORT_RE = /^[a-z][a-z0-9]{0,15}$/;

/**
 * Handle POST /api/llm-settings/profile - Add or update a single profile.
 * This eliminates the client-side read-modify-write race condition by doing
 * the merge atomically on the server.
 */
export async function handleSaveLLMProfile(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { profile: LLMConnectionProfile };
    const profile = body.profile;

    if (!profile || !profile.id || !profile.name) {
      return new Response(
        JSON.stringify({ error: "Profile must have id and name" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const settings = ctx.getLLMProfileSettings();
    const existingIdx = settings.profiles.findIndex((p) => p.id === profile.id);
    // Multimodal toggle: coerce — older UI payloads omit it.
    profile.multimodal = profile.multimodal === true;
    profile.acceptsAudio = profile.acceptsAudio === true;
    // Default-sampling switch: coerce the same way.
    profile.useDefaultSampling = profile.useDefaultSampling === true;
    // Reasoning effort: normalize the write-in; anything that isn't a short
    // lowercase token (hand-edited junk) is dropped rather than stored.
    const rawEffort = typeof profile.reasoningEffort === "string"
      ? profile.reasoningEffort.trim().toLowerCase()
      : "";
    profile.reasoningEffort = REASONING_EFFORT_RE.test(rawEffort)
      ? rawEffort
      : undefined;

    if (existingIdx >= 0) {
      // Update existing profile — preserve real API key if masked value sent
      const existing = settings.profiles[existingIdx];
      if (profile.apiKey.includes("••••")) {
        profile.apiKey = existing.apiKey;
      }
      settings.profiles[existingIdx] = profile;
    } else {
      // New profile — add it
      settings.profiles.push(profile);
      // Auto-set as active if it's the first profile or no active profile
      if (!settings.activeProfileId || settings.profiles.length === 1) {
        settings.activeProfileId = profile.id;
      }
    }

    await ctx.updateLLMProfileSettings(settings);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveLLMProfile error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save profile" }),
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
 * Handle POST /api/llm-settings/reset - Reset to env-based defaults.
 * Replaces all profiles with a single default profile from environment variables.
 */
export async function handleResetLLMSettings(
  ctx: RouteContext,
): Promise<Response> {
  try {
    const defaultProfile = createDefaultProfile();
    const settings: LLMProfileSettings = {
      profiles: [defaultProfile],
      activeProfileId: defaultProfile.id,
    };
    await ctx.updateLLMProfileSettings(settings);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleResetLLMSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to reset settings" }),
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

/** What a partial request is completed with when it matches no saved connection. */
const UNSAVED_CONNECTION: LLMConnectionProfile = {
  id: "",
  name: "",
  provider: "custom",
  baseUrl: "",
  apiKey: "",
  model: "",
  workerModel: "",
  temperature: 1,
  topP: 0.95,
  topK: 0,
  frequencyPenalty: 0,
  presencePenalty: 0,
  maxTokens: 4096,
  contextLength: 128000,
  thinkingEnabled: false,
  persistentReasoningIntraTurn: "auto",
  persistentReasoningInterTurns: 0,
  multimodal: false,
  acceptsAudio: false,
  useDefaultSampling: false,
};

/**
 * The connection a test runs against: the request's values over the saved
 * connection with the same id (its address, failing that), so an unsaved edit
 * is tested as it stands and a masked API key brings in the stored one. With
 * nothing to go on, the active connection.
 */
function connectionToTest(
  ctx: RouteContext,
  posted: Partial<LLMConnectionProfile>,
): LLMConnectionProfile | null {
  const saved = ctx.getLLMProfileSettings().profiles;
  const byId = posted.id ? saved.find((p) => p.id === posted.id) : undefined;
  if (!posted.baseUrl && !posted.apiKey && !posted.model && !byId) {
    return ctx.getActiveLLMProfile() ?? null;
  }
  const existing = byId ??
    saved.find((p) => p.baseUrl === posted.baseUrl);
  const profile = { ...UNSAVED_CONNECTION, ...existing, ...posted };
  if (profile.apiKey.includes("••••")) {
    profile.apiKey = existing?.apiKey ?? "";
  }
  return profile.baseUrl && profile.apiKey && profile.model ? profile : null;
}

/**
 * Handle POST /api/llm-settings/test - Test an LLM connection.
 *
 * One short turn through the same client a real message uses, with the
 * connection's settings as they stand and no tools — whatever a real turn is
 * refused for is refused here, and the provider's message comes back.
 */
export async function handleTestLLMConnection(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const reply = (body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });

  let posted: Partial<LLMConnectionProfile> = {};
  try {
    posted =
      await request.json() as Partial<LLMConnectionProfile> | undefined ??
        {};
  } catch {
    // No body or invalid JSON — the active connection, then.
  }

  const profile = connectionToTest(ctx, posted);
  if (!profile) {
    return reply({
      success: false,
      error: "No model, API key or base URL configured",
    });
  }

  const startTime = performance.now();
  try {
    for await (
      const _chunk of createClientFromProfile(profile).chatStream([
        { role: "user", content: "Hi" },
      ])
    ) {
      // Draining the reply is the test: a refused request throws.
    }
    return reply({
      success: true,
      latency: Math.round(performance.now() - startTime),
    });
  } catch (error) {
    if (!(error instanceof LLMError)) {
      console.error("[Routes] handleTestLLMConnection error:", error);
    }
    return reply({
      success: false,
      error: error instanceof LLMError ? error.message : "Connection failed",
      latency: Math.round(performance.now() - startTime),
    });
  }
}

/**
 * Handle POST /api/llm-settings/duplicate - Clone a profile server-side
 * (real credentials copied without a masked round-trip through the
 * browser). The copy gets a fresh id and a deduplicated " (copy)" name;
 * switching the model is the point, so it is never auto-activated.
 */
export async function handleDuplicateLLMProfile(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { profileId?: string };
    const settings = ctx.getLLMProfileSettings();
    const source = settings.profiles.find((p) => p.id === body.profileId);
    if (!source) {
      return new Response(
        JSON.stringify({ error: "Profile not found" }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const copy = structuredClone(source) as LLMConnectionProfile;
    copy.id = crypto.randomUUID();
    let name = `${source.name} (copy)`;
    for (let n = 2; settings.profiles.some((p) => p.name === name); n++) {
      name = `${source.name} (copy ${n})`;
    }
    copy.name = name;
    settings.profiles.push(copy);
    await ctx.updateLLMProfileSettings(settings);

    return new Response(JSON.stringify({ success: true, profileId: copy.id }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to duplicate LLM profile:", error);
    return new Response(
      JSON.stringify({ error: "Failed to duplicate profile" }),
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
 * Handle GET /api/vault-settings - Obsidian integration toggle state.
 */
export function handleGetVaultSettings(ctx: RouteContext): Response {
  const manager = ctx.vaultManager;
  return new Response(
    JSON.stringify({
      obsidianEnabled: manager?.obsidianModeOn() === true,
      path: manager ? manager.vaultDocumentsRoot() : null,
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Handle POST /api/vault-settings - Persist + apply the Obsidian toggle.
 */
export async function handleSaveVaultSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { obsidianEnabled?: boolean };
    const obsidianEnabled = body.obsidianEnabled === true;
    await saveVaultSettings(ctx.dataRoot, { obsidianEnabled });
    ctx.vaultManager?.setObsidianMode(obsidianEnabled);
    if (obsidianEnabled) {
      await ctx.vaultManager?.normalizeForObsidian().catch(() => {});
    }
    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveVaultSettings error:", error);
    return new Response(JSON.stringify({ error: "Failed to save" }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
}

/**
 * Handle POST /api/llm-settings/set-active - Set the active LLM profile.
 */
export async function handleSetActiveProfile(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { profileId: string };
    if (!body.profileId) {
      return new Response(
        JSON.stringify({ error: "profileId is required" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const settings = ctx.getLLMProfileSettings();
    const exists = settings.profiles.some((p) => p.id === body.profileId);
    if (!exists) {
      return new Response(
        JSON.stringify({ error: "Profile not found" }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    await ctx.setActiveProfile(body.profileId);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSetActiveProfile error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to set active profile" }),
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
 * Handle GET /fragments/settings/llm - LLM settings hub (profile cards),
 * wrapped in the Model Settings shell with LLM/Embeddings tabs.
 */
export function handleLLMSettingsFragment(ctx: RouteContext): Response {
  const settings = ctx.getLLMProfileSettings();
  const content = renderLLMProfileHub(settings);
  const html = renderModelSettingsShell(
    "llm",
    content,
    settings.profiles.length,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/llm/embeddings - Embeddings tab in the
 * Model Settings shell. Renders the preset picker + chunk-size advanced
 * fields + download UI.
 */
export async function handleEmbeddingsTabFragment(
  ctx: RouteContext,
): Promise<Response> {
  const settings = ctx.getEmbeddingSettings();
  const presets = EMBEDDING_PRESETS;
  const downloadedRepoIds = await collectDownloadedRepoIds(
    ctx,
    settings.modelRepoId,
  );
  const actualDimension = readActiveDimension(ctx.db.getRawDb());

  const content = renderEmbeddingsTab(
    settings,
    presets,
    downloadedRepoIds,
    resolveDimension(settings),
    actualDimension,
  );
  const html = renderModelSettingsShell("embeddings", content);
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/llm/new - New profile form.
 * Handle GET /fragments/settings/llm/:id - Edit existing profile form.
 */
export function handleLLMProfileEditFragment(
  ctx: RouteContext,
  profileId?: string,
): Response {
  const settings = ctx.getLLMProfileSettings();
  const profile = profileId
    ? settings.profiles.find((p) => p.id === profileId)
    : undefined;
  const isNew = !profile;
  const html = renderLLMProfileEdit(
    profile || undefined,
    isNew,
    settings.activeProfileId,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

// =============================================================================
// Web Search Settings API Routes
// =============================================================================

/**
 * Handle GET /api/web-search-settings - Return current web search settings (API keys masked).
 */
export function handleGetWebSearchSettings(ctx: RouteContext): Response {
  const settings = maskWebSearchSettings(ctx.getWebSearchSettings());
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/web-search-settings - Save and apply web search settings.
 * If an API key field contains the masked value, it keeps the existing key.
 */
export async function handleSaveWebSearchSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<WebSearchSettings>;
    const current = ctx.getWebSearchSettings();

    const updated: WebSearchSettings = {
      provider: body.provider === "disabled"
        ? "disabled"
        : (body.provider ?? current.provider),
      tavilyApiKey: (body.tavilyApiKey && !body.tavilyApiKey.includes("••••"))
        ? body.tavilyApiKey
        : current.tavilyApiKey,
      braveApiKey: (body.braveApiKey && !body.braveApiKey.includes("••••"))
        ? body.braveApiKey
        : current.braveApiKey,
    };

    await ctx.updateWebSearchSettings(updated);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveWebSearchSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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
 * Handle POST /api/web-search-settings/reset - Reset to env-based defaults.
 */
export async function handleResetWebSearchSettings(
  ctx: RouteContext,
): Promise<Response> {
  try {
    const defaults = getDefaultWebSearchSettings();
    await ctx.updateWebSearchSettings(defaults);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleResetWebSearchSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to reset settings" }),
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

// =============================================================================
// Discord Settings API Routes
// =============================================================================

/**
 * Handle GET /api/discord-settings - Get current Discord settings (masked).
 */
export function handleGetDiscordSettings(ctx: RouteContext): Response {
  const settings = maskDiscordSettings(ctx.getDiscordSettings());
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/discord-settings - Save and apply Discord settings.
 * If the bot token field contains the masked value, it keeps the existing token.
 */
export async function handleSaveDiscordSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<DiscordSettings>;
    const current = ctx.getDiscordSettings();

    const updated: DiscordSettings = {
      enabled: body.enabled ?? current.enabled,
      botToken: (body.botToken && !body.botToken.includes("••••"))
        ? body.botToken
        : current.botToken,
      defaultChannelId: body.defaultChannelId ?? current.defaultChannelId,
      gatewayEnabled: body.gatewayEnabled ?? current.gatewayEnabled,
      globalInstructions: body.globalInstructions ?? current.globalInstructions,
      showHubInSidebar: body.showHubInSidebar ?? current.showHubInSidebar ??
        true,
    };

    await ctx.updateDiscordSettings(updated);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveDiscordSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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
 * Handle POST /api/discord-settings/reset - Reset to env-based defaults.
 */
export async function handleResetDiscordSettings(
  ctx: RouteContext,
): Promise<Response> {
  try {
    const defaults = getDefaultDiscordSettings();
    await ctx.updateDiscordSettings(defaults);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleResetDiscordSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to reset settings" }),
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
 * Handle GET /fragments/settings/connections - External connections hub fragment.
 */
export function handleConnectionsSettingsFragment(ctx: RouteContext): Response {
  const html = renderConnectionsSettings(
    maskDiscordSettings(ctx.getDiscordSettings()),
    ctx.getHomeSettings(),
    maskWebSearchSettings(ctx.getWebSearchSettings()),
    ctx.getLovenseSettings(),
    ctx.getButtplugSettings(),
    ctx.getBLESettings(),
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/connections/discord - Discord settings fragment.
 */
export function handleConnectionsDiscordFragment(ctx: RouteContext): Response {
  const gatewayConfig = ctx.getDiscordGatewayConfig();
  const mapper = ctx.getDiscordConversationMapper();
  const whitelist = mapper?.getDmWhitelist() ?? [];
  const gcWithWhitelist = gatewayConfig
    ? { ...gatewayConfig, dmWhitelist: whitelist }
    : gatewayConfig;
  // Only id/name/model reach the template — never API keys.
  const llmProfiles = ctx.getLLMProfileSettings().profiles.map((p) => ({
    id: p.id,
    name: p.name,
    model: p.model,
  }));
  const html = renderConnectionsDiscordSettings(
    maskDiscordSettings(ctx.getDiscordSettings()),
    gcWithWhitelist,
    llmProfiles,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/connections/home - Home automation settings fragment.
 */
export function handleConnectionsHomeFragment(ctx: RouteContext): Response {
  const html = renderHomeSettings(ctx.getHomeSettings());
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /fragments/settings/connections/lovense - Lovense settings fragment.
 */
export function handleConnectionsLovenseFragment(ctx: RouteContext): Response {
  const html = renderLovenseSettings(ctx.getLovenseSettings());
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

// =============================================================================
// Home Settings API Routes
// =============================================================================

/**
 * Handle GET /api/home-settings - Return current home settings.
 */
export function handleGetHomeSettings(ctx: RouteContext): Response {
  const settings = ctx.getHomeSettings();
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/home-settings - Save home settings.
 */
export async function handleSaveHomeSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<HomeSettings>;

    if (!body.devices || !Array.isArray(body.devices)) {
      return new Response(
        JSON.stringify({
          error: "Invalid settings: 'devices' array is required",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const updated: HomeSettings = { devices: body.devices };
    await ctx.updateHomeSettings(updated);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (_error) {
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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
 * Handle POST /api/home-device/control - Direct user control of a home device.
 *
 * Bypasses the entity/LLM loop entirely — this is the manual safety override.
 * Works on any configured device regardless of enabled state.
 */
export async function handleControlHomeDevice(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { name?: string; action?: string };

    if (
      typeof body.name !== "string" || body.name.trim().length === 0 ||
      typeof body.action !== "string" ||
      !["on", "off", "status"].includes(body.action)
    ) {
      return new Response(
        JSON.stringify({
          error:
            "Invalid request: 'name' (string) and 'action' (on|off|status) are required",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const settings = ctx.getHomeSettings();
    const device = (settings.devices || []).find(
      (d) => d.name.toLowerCase() === body.name!.trim().toLowerCase(),
    );

    if (!device) {
      return new Response(
        JSON.stringify({ error: `Device "${body.name}" not found` }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const action = body.action as "on" | "off" | "status";
    const result = await dispatchDeviceControl(device, action);

    return new Response(
      JSON.stringify({
        success: result.success,
        message: result.message,
        powerState: result.success && action !== "status"
          ? action === "on" ? "on" : "off"
          : undefined,
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (_error) {
    return new Response(
      JSON.stringify({ error: "Failed to control device" }),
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

// =============================================================================
// Lovense Settings API Routes
// =============================================================================

/**
 * Handle GET /api/lovense-settings - Return current Lovense settings.
 */
export function handleGetLovenseSettings(ctx: RouteContext): Response {
  const settings = ctx.getLovenseSettings();
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/lovense-settings - Save Lovense settings.
 */
export async function handleSaveLovenseSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<
      import("../llm/lovense-settings.ts").LovenseSettings
    >;

    if (typeof body.enabled !== "boolean") {
      return new Response(
        JSON.stringify({
          error: "Invalid settings: 'enabled' must be a boolean",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const updated: import("../llm/lovense-settings.ts").LovenseSettings = {
      enabled: body.enabled,
      connection: {
        domain: body.connection?.domain ?? "",
        port: body.connection?.port ?? 34568,
        secure: body.connection?.secure ?? true,
      },
      customInstructions: typeof body.customInstructions === "string"
        ? body.customInstructions
        : "",
    };

    await ctx.updateLovenseSettings(updated);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (_error) {
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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
 * Handle POST /api/lovense-settings/test - Test connection to Lovense Connect.
 * Runs server-side to avoid browser TLS restrictions on self-signed certs.
 */
export async function handleTestLovenseConnection(
  _ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as {
      domain: string;
      port: number;
      secure: boolean;
    };
    const domain = body.domain?.trim();
    const port = body.port ?? 34568;
    const secure = body.secure ?? true;

    if (!domain) {
      return new Response(
        JSON.stringify({ error: "No bridge address configured" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const baseUrl = `${secure ? "https" : "http"}://${domain}:${port}`;

    const resp = await fetch(`${baseUrl}/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "GetToys" }),
      signal: AbortSignal.timeout(8000),
    });

    if (!resp.ok) {
      return new Response(
        JSON.stringify({ error: `HTTP ${resp.status}: ${resp.statusText}` }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const data = await resp.json() as {
      code: number;
      data?: { toys: string };
    };

    if (data.code !== 200 || !data.data?.toys) {
      return new Response(
        JSON.stringify({ error: `API returned code ${data.code}`, raw: data }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const toysMap = JSON.parse(data.data.toys) as Record<
      string,
      LovenseToyWire
    >;

    const toys = Object.values(toysMap).map((t) => ({
      id: t.id,
      name: t.name,
      nickname: t.nickName || "",
      battery: t.battery,
      connected: String(t.status) === "1",
      functions: normalizeToyFunctions(
        t.fullFunctionNames,
        t.shortFunctionNames,
      ),
    }));

    return new Response(
      JSON.stringify({
        success: true,
        toys,
        raw: {
          apiCode: data.code,
          toysRaw: data.data?.toys,
          toysParsed: toysMap,
        },
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return new Response(
      JSON.stringify({ error: `Connection failed: ${msg}` }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
}

/**
 * Handle GET /api/lovense-status - Quick connection check for header icon.
 * Returns whether a toy is connected and basic info about it.
 */
export async function handleLovenseStatus(
  ctx: RouteContext,
): Promise<Response> {
  const settings = ctx.getLovenseSettings();

  if (!settings.enabled || !settings.connection.domain) {
    return new Response(
      JSON.stringify({ connected: false }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const { domain, port, secure } = settings.connection;
    const baseUrl = `${secure ? "https" : "http"}://${domain}:${port}`;

    const resp = await fetch(`${baseUrl}/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "GetToys" }),
      signal: AbortSignal.timeout(3000),
    });

    if (!resp.ok) {
      return new Response(
        JSON.stringify({ connected: false }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const data = await resp.json() as {
      code: number;
      data?: { toys: string };
    };

    if (data.code !== 200 || !data.data?.toys) {
      return new Response(
        JSON.stringify({ connected: false }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const toysMap = JSON.parse(data.data.toys) as Record<
      string,
      LovenseToyWire
    >;

    const connected = Object.values(toysMap).find((t) =>
      String(t.status) === "1"
    );
    if (!connected) {
      return new Response(
        JSON.stringify({ connected: false }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    return new Response(
      JSON.stringify({
        connected: true,
        toy: {
          name: connected.name,
          battery: connected.battery,
          nickname: connected.nickName || "",
          functions: normalizeToyFunctions(
            connected.fullFunctionNames,
            connected.shortFunctionNames,
          ),
        },
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch {
    return new Response(
      JSON.stringify({ connected: false }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
}

// =============================================================================
// Buttplug Settings API Routes
// =============================================================================

/**
 * Handle GET /api/buttplug-settings - Return current Buttplug settings.
 */
export function handleGetButtplugSettings(ctx: RouteContext): Response {
  const settings = ctx.getButtplugSettings();
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/buttplug-settings - Save Buttplug settings.
 */
export async function handleSaveButtplugSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<
      import("../llm/buttplug-settings.ts").ButtplugSettings
    >;

    if (typeof body.enabled !== "boolean") {
      return new Response(
        JSON.stringify({
          error: "Invalid settings: 'enabled' must be a boolean",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const updated: import("../llm/buttplug-settings.ts").ButtplugSettings = {
      enabled: body.enabled,
      websocketUrl: typeof body.websocketUrl === "string"
        ? body.websocketUrl.trim()
        : "ws://127.0.0.1:12345",
      customInstructions: typeof body.customInstructions === "string"
        ? body.customInstructions
        : "",
    };

    await ctx.updateButtplugSettings(updated);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (_error) {
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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
 * Handle POST /api/buttplug-settings/test - Test connection to Buttplug server.
 * Connects to the WebSocket, starts scanning, and returns discovered devices.
 */
export async function handleTestButtplugConnection(
  _ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { websocketUrl: string };
    const websocketUrl = body.websocketUrl?.trim() || "ws://127.0.0.1:12345";

    // Dynamically import to avoid requiring the library if not installed
    const { ButtplugClient } = await import("@zendrex/buttplug.js");

    const client = new ButtplugClient(websocketUrl);
    try {
      await client.connect();
      await client.startScanning();
      // Wait for device discovery
      await new Promise((r) => setTimeout(r, 3000));

      const devices = client.devices;
      const deviceList = devices.map((d) => {
        const label = d.displayName || d.name;
        const caps: string[] = [];
        for (
          const type of [
            "Vibrate",
            "Rotate",
            "Position",
            "Oscillate",
            "Constrict",
          ] as const
        ) {
          if (d.canOutput(type)) caps.push(type);
        }
        return {
          index: d.index,
          name: label,
          capabilities: caps,
        };
      });

      return new Response(
        JSON.stringify({ success: true, devices: deviceList }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    } finally {
      try {
        await client.disconnect();
      } catch { /* ignore */ }
      client.dispose();
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return new Response(
      JSON.stringify({ error: `Connection failed: ${msg}` }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
}

/**
 * Handle GET /api/buttplug-status - Quick connection check.
 * Returns whether devices are connected.
 */
export async function handleButtplugStatus(
  ctx: RouteContext,
): Promise<Response> {
  const settings = ctx.getButtplugSettings();

  if (!settings.enabled) {
    return new Response(
      JSON.stringify({ connected: false }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }

  try {
    const { ButtplugClient } = await import("@zendrex/buttplug.js");
    const client = new ButtplugClient(
      settings.websocketUrl || "ws://127.0.0.1:12345",
    );
    try {
      await client.connect();
      await client.startScanning();
      await new Promise((r) => setTimeout(r, 2000));

      const devices = client.devices;
      const connected = devices.length > 0;

      return new Response(
        JSON.stringify({
          connected,
          deviceCount: devices.length,
          devices: devices.slice(0, 5).map((d) => ({
            name: d.displayName || d.name,
            index: d.index,
          })),
        }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    } finally {
      try {
        await client.disconnect();
      } catch { /* ignore */ }
      client.dispose();
    }
  } catch {
    return new Response(
      JSON.stringify({ connected: false }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
}

/**
 * Handle GET /fragments/settings/connections/buttplug - Buttplug settings fragment.
 */
export function handleConnectionsButtplugFragment(ctx: RouteContext): Response {
  const html = renderButtplugSettings(ctx.getButtplugSettings());
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

// =============================================================================
// Image Gen Settings API Routes
// =============================================================================

/**
 * Handle GET /api/image-gen-settings - Return masked image gen settings.
 */
export function handleGetImageGenSettings(ctx: RouteContext): Response {
  const settings = maskImageGenSettings(ctx.getImageGenSettings());
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/image-gen-settings - Save image gen settings.
 */
export async function handleSaveImageGenSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<ImageGenSettings>;

    // If only captioning is provided (no generators), merge into existing settings
    // to avoid overwriting actual API keys with masked versions
    if (!body.generators && body.captioning) {
      const current = ctx.getImageGenSettings();
      const captioning = body.captioning;

      // Preserve real API keys if masked values were sent from the UI
      if (captioning.gemini?.apiKey?.includes("••••")) {
        captioning.gemini.apiKey = current.captioning?.gemini?.apiKey ||
          captioning.gemini.apiKey;
      }
      if (captioning.openrouter?.apiKey?.includes("••••")) {
        captioning.openrouter.apiKey = current.captioning?.openrouter?.apiKey ||
          captioning.openrouter.apiKey;
      }
      if (captioning.custom?.apiKey?.includes("••••")) {
        captioning.custom.apiKey = current.captioning?.custom?.apiKey ||
          captioning.custom.apiKey;
      }

      current.captioning = captioning;
      await ctx.updateImageGenSettings(current as ImageGenSettings);
      return new Response(JSON.stringify({ success: true }), {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (!body.generators || !Array.isArray(body.generators)) {
      return new Response(
        JSON.stringify({
          error: "Invalid settings: 'generators' array is required",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Overlay, not replace: a stale client posting generators without
    // captioner fields must not wipe the captioner profiles.
    const current = ctx.getImageGenSettings();
    await ctx.updateImageGenSettings({
      ...body,
      captioners: body.captioners ?? current.captioners,
      activeCaptionerId: body.activeCaptionerId ?? current.activeCaptionerId,
      captioningEnabled: body.captioningEnabled ?? current.captioningEnabled,
    } as ImageGenSettings);
    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to save image gen settings:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save image gen settings" }),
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
 * Handle POST /api/image-gen-settings/slot - Save a single generator slot.
 * Server-side merge that preserves real API keys when masked values are sent.
 */
export async function handleSaveImageGenSlot(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { generator: ImageGenConfig };
    const generator = body.generator;

    if (!generator || !generator.id) {
      return new Response(
        JSON.stringify({ error: "Generator must have an id" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const settings = ctx.getImageGenSettings();
    const existingIdx = settings.generators.findIndex((g) =>
      g.id === generator.id
    );

    if (existingIdx >= 0) {
      // Update existing — preserve real API keys if masked values sent
      const existing = settings.generators[existingIdx];
      if (generator.settings.openrouter?.apiKey?.includes("••••")) {
        generator.settings.openrouter.apiKey =
          existing.settings.openrouter?.apiKey ||
          generator.settings.openrouter.apiKey;
      }
      if (generator.settings.gemini?.apiKey?.includes("••••")) {
        generator.settings.gemini.apiKey = existing.settings.gemini?.apiKey ||
          generator.settings.gemini.apiKey;
      }
      if (generator.settings.venice?.apiKey?.includes("••••")) {
        generator.settings.venice.apiKey = existing.settings.venice?.apiKey ||
          generator.settings.venice.apiKey;
      }
      if (generator.settings.nanogpt?.apiKey?.includes("••••")) {
        generator.settings.nanogpt.apiKey = existing.settings.nanogpt?.apiKey ||
          generator.settings.nanogpt.apiKey;
      }
      if (generator.settings.gateway?.apiKey?.includes("••••")) {
        generator.settings.gateway.apiKey = existing.settings.gateway?.apiKey ||
          generator.settings.gateway.apiKey;
      }
      if (generator.settings.novelai?.apiKey?.includes("••••")) {
        generator.settings.novelai.apiKey = existing.settings.novelai?.apiKey ||
          generator.settings.novelai.apiKey;
      }
      if (generator.settings.sdwebui?.apiKey?.includes("••••")) {
        generator.settings.sdwebui.apiKey = existing.settings.sdwebui?.apiKey ||
          generator.settings.sdwebui.apiKey;
      }
      if (generator.settings.comfyui?.apiKey?.includes("••••")) {
        generator.settings.comfyui.apiKey = existing.settings.comfyui?.apiKey ||
          generator.settings.comfyui.apiKey;
      }
      if (generator.settings.native) {
        generator.settings.native = existing.settings.native ||
          generator.settings.native;
      }
      settings.generators[existingIdx] = generator;
    } else {
      // New generator — add it
      settings.generators.push(generator);
    }

    await ctx.updateImageGenSettings(settings);
    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to save image gen slot:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save image gen slot" }),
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
 * Handle POST /api/image-gen-settings/captioning-test - Caption a tiny
 * built-in test image through the current (possibly unsaved) captioning
 * config, so a broken hookup surfaces in Settings instead of silently
 * failing on chat attachments. Preserves masked keys, mirroring the save.
 */
export async function handleTestCaptioningConnection(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const respond = (payload: Record<string, unknown>): Response =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });

  try {
    const body = await request.json() as {
      captioning?: CaptioningSettings;
      captionerId?: string;
    };
    const captioning = body.captioning;
    if (!captioning?.provider) {
      return respond({
        success: false,
        error: "No captioning configuration provided",
      });
    }

    // Un-mask keys against the saved config — the rendered form shows
    // masked secrets; a test must work without re-entering them. With a
    // captionerId the real keys come from THAT profile; otherwise fall
    // back to the legacy single config.
    const genSettings = ctx.getImageGenSettings();
    const saved = body.captionerId
      ? genSettings.captioners.find((c) => c.id === body.captionerId)
        ?.settings
      : genSettings.captioning;
    if (captioning.gemini?.apiKey?.includes("••••") && saved?.gemini) {
      captioning.gemini.apiKey = saved.gemini.apiKey;
    }
    if (captioning.openrouter?.apiKey?.includes("••••") && saved?.openrouter) {
      captioning.openrouter.apiKey = saved.openrouter.apiKey;
    }
    if (captioning.custom?.apiKey?.includes("••••") && saved?.custom) {
      captioning.custom.apiKey = saved.custom.apiKey;
    }

    const startTime = performance.now();
    try {
      const caption = await captionImage(
        CAPTION_TEST_IMAGE_BASE64,
        "image/png",
        captioning,
      );
      const latency = Math.round(performance.now() - startTime);
      return respond({
        success: true,
        latency,
        caption,
      });
    } catch (error) {
      const latency = Math.round(performance.now() - startTime);
      const message = error instanceof Error ? error.message : String(error);
      return respond({ success: false, error: message, latency });
    }
  } catch (error) {
    console.error("[Routes] handleTestCaptioningConnection error:", error);
    return respond({ success: false, error: "Test request failed" });
  }
}

/** A 16×16 solid blue PNG — the captioning test subject. */
const CAPTION_TEST_IMAGE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOwiTpBEmIY1TCqYfhqAACGaV4QF9vLkgAAAABJRU5ErkJggg==";

/**
 * Handle POST /api/image-gen-settings/test - Generate a tiny test image
 * through one generator's current (possibly unsaved) config, so a broken
 * hookup surfaces in Settings instead of mid-conversation. Preserves
 * existing API keys when masked values are sent, mirroring the slot save.
 */
export async function handleTestImageGenConnection(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const respond = (payload: Record<string, unknown>): Response =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });

  try {
    const body = await request.json() as { generator?: ImageGenConfig };
    const generator = body.generator;
    if (!generator?.provider) {
      return respond({
        success: false,
        error: "No generator configuration provided",
      });
    }

    // Un-mask API keys against the saved generator — the rendered form
    // shows masked secrets, and a test must work without re-entering them.
    const saved = ctx.getImageGenSettings().generators.find((g) =>
      g.id === generator.id
    );
    if (saved) {
      for (
        const key of [
          "openrouter",
          "gemini",
          "venice",
          "nanogpt",
          "gateway",
          "novelai",
          "sdwebui",
          "comfyui",
        ] as const
      ) {
        const sent = generator.settings[key];
        const prev = saved.settings[key];
        if (sent?.apiKey?.includes("••••") && prev?.apiKey) {
          sent.apiKey = prev.apiKey;
        }
      }
    }

    const startTime = performance.now();
    try {
      const result = await runImageGenerator(
        generator,
        "a small blue circle on a plain white background",
      );
      const latency = Math.round(performance.now() - startTime);
      return respond({
        success: true,
        latency,
        imageDataUrl: `data:${result.mediaType};base64,${result.imageData}`,
      });
    } catch (error) {
      const latency = Math.round(performance.now() - startTime);
      const message = error instanceof Error ? error.message : String(error);
      return respond({ success: false, error: message, latency });
    }
  } catch (error) {
    console.error("[Routes] handleTestImageGenConnection error:", error);
    return respond({ success: false, error: "Test request failed" });
  }
}

/**
 * Handle POST /api/image-gen-settings/duplicate - Clone a generator
 * server-side so real credentials never round-trip masked through the
 * browser. Fresh id + deduplicated " (copy)" name; enabled state copied.
 */
export async function handleDuplicateImageGenSlot(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { id?: string };
    const settings = ctx.getImageGenSettings();
    const source = settings.generators.find((g) => g.id === body.id);
    if (!source) {
      return new Response(
        JSON.stringify({ error: "Generator not found" }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const copy = structuredClone(source);
    copy.id = crypto.randomUUID();
    let name = `${source.name} (copy)`;
    for (let n = 2; settings.generators.some((g) => g.name === name); n++) {
      name = `${source.name} (copy ${n})`;
    }
    copy.name = name;
    settings.generators.push(copy);
    await ctx.updateImageGenSettings(settings);

    return new Response(
      JSON.stringify({ success: true, generatorId: copy.id }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to duplicate image generator:", error);
    return new Response(
      JSON.stringify({ error: "Failed to duplicate generator" }),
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
 * POST /api/image-gen-settings/captioner — Upsert one captioner profile.
 * Masked API keys (rendered form values) are replaced with the real keys
 * from the existing profile with the same id. `activate: true` marks the
 * profile active in the same save.
 */
export async function handleSaveCaptioner(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as {
      captioner?: CaptionerConfig;
      activate?: boolean;
    };
    const incoming = body.captioner;
    if (!incoming?.id || !incoming.name?.trim() || !incoming.provider) {
      return new Response(
        JSON.stringify({ error: "Captioner id, name, and provider required" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    const settings = ctx.getImageGenSettings();
    // An emptied instructions box is "none", not an empty string.
    const instructions = incoming.instructions?.trim();
    if (instructions) incoming.instructions = instructions;
    else delete incoming.instructions;
    const [preserved] = preserveCaptionerKeys([incoming], settings.captioners);
    const idx = settings.captioners.findIndex((c) => c.id === incoming.id);
    if (idx >= 0) settings.captioners[idx] = preserved;
    else settings.captioners.push(preserved);
    // First captioner ever created becomes active by itself — a captioner
    // list with no active pick serves nobody.
    if (body.activate || settings.activeCaptionerId === null) {
      settings.activeCaptionerId = preserved.id;
    }
    await ctx.updateImageGenSettings(settings);
    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("[Routes] Failed to save captioner:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save captioner" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

/**
 * POST /api/image-gen-settings/captioner/activate — Set the active
 * captioner. The active profile feeds every captioning consumer (chat
 * attachments, Discord, voice camera frames, image tools).
 */
export async function handleActivateCaptioner(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { id?: string };
    const settings = ctx.getImageGenSettings();
    if (!settings.captioners.some((c) => c.id === body.id)) {
      return new Response(JSON.stringify({ error: "Captioner not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    settings.activeCaptionerId = body.id!;
    await ctx.updateImageGenSettings(settings);
    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("[Routes] Failed to activate captioner:", error);
    return new Response(
      JSON.stringify({ error: "Failed to activate captioner" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

/**
 * POST /api/image-gen-settings/captioner/delete — Remove a captioner
 * profile. Deleting the active one nulls the active pick; the resolver
 * falls back to the first remaining profile.
 */
export async function handleDeleteCaptioner(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { id?: string };
    const settings = ctx.getImageGenSettings();
    const before = settings.captioners.length;
    settings.captioners = settings.captioners.filter((c) => c.id !== body.id);
    if (settings.captioners.length === before) {
      return new Response(JSON.stringify({ error: "Captioner not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (settings.activeCaptionerId === body.id) {
      settings.activeCaptionerId = null;
    }
    await ctx.updateImageGenSettings(settings);
    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("[Routes] Failed to delete captioner:", error);
    return new Response(
      JSON.stringify({ error: "Failed to delete captioner" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

/**
 * POST /api/image-gen-settings/captioner/duplicate — Clone a captioner
 * server-side so real credentials never round-trip masked through the
 * browser (the generator-duplicate pattern).
 */
export async function handleDuplicateCaptioner(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { id?: string };
    const settings = ctx.getImageGenSettings();
    const source = settings.captioners.find((c) => c.id === body.id);
    if (!source) {
      return new Response(JSON.stringify({ error: "Captioner not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    const copy = structuredClone(source);
    copy.id = crypto.randomUUID();
    let name = `${source.name} (copy)`;
    for (let n = 2; settings.captioners.some((c) => c.name === name); n++) {
      name = `${source.name} (copy ${n})`;
    }
    copy.name = name;
    settings.captioners.push(copy);
    await ctx.updateImageGenSettings(settings);
    return new Response(
      JSON.stringify({ success: true, captionerId: copy.id }),
      { headers: { "Content-Type": "application/json" } },
    );
  } catch (error) {
    console.error("[Routes] Failed to duplicate captioner:", error);
    return new Response(
      JSON.stringify({ error: "Failed to duplicate captioner" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

/**
 * POST /api/image-gen-settings/captioner/enabled — The global auto-caption
 * gate (chat attachments, Discord media, voice camera frames). Tool calls
 * like describe_image work regardless.
 */
export async function handleSetCaptioningEnabled(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { enabled?: boolean };
    const settings = ctx.getImageGenSettings();
    settings.captioningEnabled = !!body.enabled;
    await ctx.updateImageGenSettings(settings);
    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("[Routes] Failed to set captioning enabled:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save setting" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

/**
 * Handle POST /api/image-gen-settings/reset - Reset to defaults.
 */
export function handleResetImageGenSettings(ctx: RouteContext): Response {
  const defaults = getDefaultImageGenSettings();
  ctx.updateImageGenSettings(defaults);
  return new Response(JSON.stringify({ success: true }), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/image-gen-settings/delete - Delete a single generator slot.
 * Server-side operation to avoid clobbering other generators' API keys.
 */
export async function handleDeleteImageGenSlot(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { id: string };
    if (!body.id) {
      return new Response(
        JSON.stringify({ error: "Generator id is required" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const settings = ctx.getImageGenSettings();
    settings.generators = settings.generators.filter((g) => g.id !== body.id);
    await ctx.updateImageGenSettings(settings);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to delete image gen slot:", error);
    return new Response(
      JSON.stringify({ error: "Failed to delete image gen slot" }),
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

// =============================================================================
// Anchor Images API Routes
// =============================================================================

/**
 * Handle GET /api/anchor-images - List all anchor images.
 */
export function handleListAnchorImages(ctx: RouteContext): Response {
  const rows = ctx.db.getRawDb()
    .prepare("SELECT * FROM anchor_images ORDER BY created_at DESC")
    .all<
      {
        id: string;
        label: string;
        description: string;
        filename: string;
        file_size: number;
        created_at: string;
      }
    >();
  return new Response(JSON.stringify(rows), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/anchor-images - Upload a new anchor image.
 */
export async function handleUploadAnchorImage(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const label = formData.get("label") as string || "Unnamed Anchor";
    const description = formData.get("description") as string || "";

    if (!file) {
      return new Response(
        JSON.stringify({ error: "No file provided" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const id = crypto.randomUUID();
    const ext = file.name.split(".").pop() || "png";
    const filename = `${id}.${ext}`;
    const anchorsDir = `${ctx.dataRoot}/.psycheros/anchors`;
    await Deno.mkdir(anchorsDir, { recursive: true });

    const bytes = new Uint8Array(await file.arrayBuffer());
    await Deno.writeFile(`${anchorsDir}/${filename}`, bytes);

    ctx.db.getRawDb().prepare(
      "INSERT INTO anchor_images (id, label, description, filename, file_size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      label,
      description,
      filename,
      bytes.length,
      new Date().toISOString(),
    );

    return new Response(
      JSON.stringify({
        id,
        label,
        description,
        filename,
        file_size: bytes.length,
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to upload anchor image:", error);
    return new Response(
      JSON.stringify({ error: "Failed to upload anchor image" }),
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
 * Handle PATCH /api/anchor-images/:id - Update anchor image label/description.
 */
export async function handleUpdateAnchorImage(
  ctx: RouteContext,
  id: string,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as {
      label?: string;
      description?: string;
    };
    const row = ctx.db.getRawDb().prepare(
      "SELECT id FROM anchor_images WHERE id = ?",
    ).get<{ id: string }>(id);
    if (!row) {
      return new Response(
        JSON.stringify({ error: "Anchor image not found" }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    if (body.label !== undefined) {
      ctx.db.getRawDb().prepare(
        "UPDATE anchor_images SET label = ? WHERE id = ?",
      ).run(body.label, id);
    }
    if (body.description !== undefined) {
      ctx.db.getRawDb().prepare(
        "UPDATE anchor_images SET description = ? WHERE id = ?",
      ).run(body.description, id);
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to update anchor image:", error);
    return new Response(
      JSON.stringify({ error: "Failed to update anchor image" }),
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
 * Handle DELETE /api/anchor-images/:id - Delete anchor image.
 */
export function handleDeleteAnchorImage(
  ctx: RouteContext,
  id: string,
): Response {
  try {
    const row = ctx.db.getRawDb().prepare(
      "SELECT filename FROM anchor_images WHERE id = ?",
    ).get<{ filename: string }>(id);
    if (!row) {
      return new Response(
        JSON.stringify({ error: "Anchor image not found" }),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Delete the file
    try {
      Deno.removeSync(`${ctx.dataRoot}/.psycheros/anchors/${row.filename}`);
    } catch {
      // File may already be deleted
    }

    ctx.db.getRawDb().prepare("DELETE FROM anchor_images WHERE id = ?").run(id);
    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to delete anchor image:", error);
    return new Response(
      JSON.stringify({ error: "Failed to delete anchor image" }),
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

// =============================================================================
// Image File Serving
// =============================================================================

/**
 * Serve files from .psycheros/generated-images/, .psycheros/anchors/, and .psycheros/chat-attachments/.
 * Also serves 400px WebP thumbnails from the thumbs/ subdir of generated-images
 * and chat-attachments, with lazy generation on miss.
 */
export async function handleServeImageFile(
  ctx: RouteContext,
  path: string,
): Promise<Response> {
  const IMAGE_HEADERS = {
    "Cache-Control": "public, max-age=31536000, immutable",
    "Access-Control-Allow-Origin": "*",
  };

  const libSettings = await loadImageLibrarySettings(ctx.dataRoot);
  const serveWebp = (data: Uint8Array) =>
    new Response(data.buffer.slice(0, data.byteLength) as ArrayBuffer, {
      headers: { "Content-Type": "image/webp", ...IMAGE_HEADERS },
    });
  const serveThumbFor = async (
    imageUrlPath: string,
  ): Promise<Response | null> => {
    const candidates = thumbCandidates(imageUrlPath, ctx.dataRoot);
    if (!candidates) return null;
    for (const p of candidates) {
      try {
        return serveWebp(await Deno.readFile(p));
      } catch { /* try next */ }
    }
    // Lazy backfill — the thumb may not exist while its full does.
    const full = await resolveImageFull(
      imageUrlPath,
      ctx.dataRoot,
      libSettings,
    );
    if (full) {
      for (const p of candidates) {
        try {
          await generateThumbnail(full, p);
          return serveWebp(await Deno.readFile(p));
        } catch { /* try next */ }
      }
    }
    return null;
  };

  // Thumbnail routes — must be checked before the parent prefix matches.
  // Client thumb URLs append ".webp" to the full URL (`abc.png.webp`) —
  // the resolver accepts both that legacy form and the canonical
  // extension-swapped name.
  const thumbMatch = path.match(
    /^\/(generated-images|chat-attachments)\/thumbs\/(.+)$/,
  );
  if (thumbMatch) {
    const thumbFilename = thumbMatch[2];
    if (
      thumbFilename.includes("..") || thumbFilename.includes("/") ||
      thumbFilename.includes("\\")
    ) {
      return new Response("Forbidden", { status: 403 });
    }
    if (!thumbFilename.endsWith(".webp")) {
      return new Response("Not found", { status: 404 });
    }
    // Reconstruct the full-image URL the thumb request derives from.
    const sourceName = thumbFilename.slice(0, -5); // strip ".webp"
    const imageUrlPath = `/${thumbMatch[1]}/${sourceName}`;
    const thumbResp = await serveThumbFor(imageUrlPath);
    if (thumbResp) return thumbResp;
    return new Response("Not found", { status: 404 });
  }

  // Library fulls: resolve through the decoupled image library, falling
  // back to the thumbnail when the full is absent (purged upload, moved
  // library) — degrade, never 404, for the entity's images.
  if (
    path.startsWith("/generated-images/") ||
    path.startsWith("/chat-attachments/")
  ) {
    const filename = path.slice(path.indexOf("/", 1) + 1);
    if (
      filename.includes("..") || filename.includes("/") ||
      filename.includes("\\")
    ) {
      return new Response("Forbidden", { status: 403 });
    }
    const full = await resolveImageFull(path, ctx.dataRoot, libSettings);
    if (full) {
      try {
        const data = await Deno.readFile(full);
        const ext = full.split(".").pop()?.toLowerCase();
        const mediaType = ext === "jpg" || ext === "jpeg"
          ? "image/jpeg"
          : ext === "webp"
          ? "image/webp"
          : ext === "gif"
          ? "image/gif"
          : "image/png";
        return new Response(data, {
          headers: { "Content-Type": mediaType, ...IMAGE_HEADERS },
        });
      } catch { /* fall through to thumb */ }
    }
    const thumbResp = await serveThumbFor(path);
    if (thumbResp) return thumbResp;
    return new Response("Not found", { status: 404 });
  }

  // Map URL paths to filesystem directories. The URL prefix and disk dir
  // match for the first three; avatar-assets serves from .psycheros/avatar
  // (slice by the matched prefix, not the dir name).
  let dirName: string;
  let urlPrefix: string;
  if (path.startsWith("/anchors/")) {
    dirName = "anchors";
    urlPrefix = "/anchors/";
  } else if (path.startsWith("/avatar-assets/")) {
    dirName = "avatar";
    urlPrefix = "/avatar-assets/";
  } else {
    return new Response("Not found", { status: 404 });
  }

  // Look-scoped avatar assets: /avatar-assets/looks/<key>/<file> — one
  // extra level (or two for a look's own animations/ pool), still flat
  // and traversal-guarded per segment.
  let filename = path.slice(urlPrefix.length);
  if (dirName === "avatar" && filename.startsWith("looks/")) {
    const rest = filename.slice("looks/".length);
    const slash = rest.indexOf("/");
    if (slash <= 0) return new Response("Not found", { status: 404 });
    const lookKey = rest.slice(0, slash);
    let file = rest.slice(slash + 1);
    if (!/^[a-z0-9-]+$/.test(lookKey)) {
      return new Response("Forbidden", { status: 403 });
    }
    let subDir = "";
    if (file.startsWith("animations/")) {
      subDir = "animations/";
      file = file.slice("animations/".length);
    } else if (file.startsWith("specials/")) {
      // A 3D look's motion specials (the sprite special's twin).
      subDir = "specials/";
      file = file.slice("specials/".length);
    }
    filename = file;
    dirName = `avatar/looks/${lookKey}${subDir ? "/" + subDir : ""}`;
  }
  // Prevent path traversal
  if (
    filename.includes("..") || filename.includes("/") || filename.includes("\\")
  ) {
    return new Response("Forbidden", { status: 403 });
  }

  const filePath = `${ctx.dataRoot}/.psycheros/${dirName}/${filename}`;
  try {
    const data = await Deno.readFile(filePath);
    const ext = filename.split(".").pop()?.toLowerCase();
    const mediaType = ext === "jpg" || ext === "jpeg"
      ? "image/jpeg"
      : ext === "webp"
      ? "image/webp"
      : ext === "gif"
      ? "image/gif"
      : ext === "vrm" || ext === "vrma"
      ? "model/gltf-binary"
      : ext === "bvh"
      ? "text/plain; charset=utf-8"
      : "image/png";

    return new Response(data, {
      headers: {
        "Content-Type": mediaType,
        ...IMAGE_HEADERS,
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

// =============================================================================
// Chat Attachments API Routes
// =============================================================================

/**
 * Handle POST /api/chat-attachments - Upload a chat attachment image.
 */
export async function handleUploadChatAttachment(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return new Response(
        JSON.stringify({ error: "No file provided" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const id = crypto.randomUUID();
    const ext = file.name.split(".").pop() || "png";
    const filename = `${id}.${ext}`;
    // Uploads live in the decoupled image library (uncapped originals);
    // thumbs on the light side.
    const libSettings = await loadImageLibrarySettings(ctx.dataRoot);
    const attachmentsDir = uploadsFullsDir(ctx.dataRoot, libSettings);
    await Deno.mkdir(attachmentsDir, { recursive: true });

    const bytes = new Uint8Array(await file.arrayBuffer());
    await Deno.writeFile(`${attachmentsDir}/${filename}`, bytes);

    try {
      await generateThumbnail(
        `${attachmentsDir}/${filename}`,
        join(thumbsDir(ctx.dataRoot, "uploads"), `${filename}.webp`),
      );
    } catch (thumbError) {
      console.warn("[Routes] Chat attachment thumbnail failed:", thumbError);
    }

    return new Response(
      JSON.stringify({ id, filename, url: `/chat-attachments/${filename}` }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to upload chat attachment:", error);
    return new Response(
      JSON.stringify({ error: "Failed to upload chat attachment" }),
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

// =============================================================================
// Image Gen Fragment Routes
// =============================================================================

/**
 * Handle GET /fragments/settings/vision - Vision settings fragment (hub with tabs).
 */
export function handleVisionSettingsFragment(ctx: RouteContext): Response {
  const settings = maskImageGenSettings(ctx.getImageGenSettings());
  const html = renderVisionSettings(settings);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/vision/generators - Generators tab content.
 */
export function handleVisionGeneratorsFragment(ctx: RouteContext): Response {
  const settings = maskImageGenSettings(ctx.getImageGenSettings());
  const html = renderVisionGeneratorsTab(settings);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/vision/anchors - Anchors tab content.
 */
export function handleVisionAnchorsFragment(ctx: RouteContext): Response {
  const anchorsDir = join(ctx.dataRoot, ".psycheros", "anchors");
  const anchors = ctx.db.getRawDb()
    .prepare("SELECT * FROM anchor_images ORDER BY created_at DESC")
    .all<
      {
        id: string;
        label: string;
        description: string;
        filename: string;
        file_size: number;
        created_at: string;
      }
    >()
    // A row outlives its picture when the file is lost; the page then says so
    // instead of asking for an image that is not there.
    .map((a) => ({ ...a, hasFile: existsSync(join(anchorsDir, a.filename)) }));
  const html = renderVisionAnchorsTab(anchors);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/vision/gallery - Gallery tab content.
 * Renders gallery server-side to avoid HTMX script-in-swap issues.
 */
export async function handleVisionGalleryFragment(
  ctx: RouteContext,
): Promise<Response> {
  let result: GalleryResult;
  try {
    result = await scanGalleryImages(ctx);
  } catch (error) {
    console.error("[Routes] Failed to scan gallery images:", error);
    result = {
      generated: { images: [], count: 0, usageBytes: 0 },
      uploads: { images: [], count: 0, usageBytes: 0 },
      libraryPath: "",
      libraryPathConfigured: null,
      libraryReason: "kept",
    };
  }
  const html = renderVisionGalleryTab(result);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/vision/image-gen/:id - Image gen slot settings.
 */
export function handleVisionImageGenSlotFragment(
  ctx: RouteContext,
  id: string,
): Response {
  const settings = ctx.getImageGenSettings();
  const generator = settings.generators.find((g) => g.id === id);
  const html = renderImageGenSlotSettings(generator, id);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * GET /fragments/settings/vision/captioner/:id (or /new) — Captioner
 * profile editor. Renders masked secrets; Test/Save un-mask server-side.
 */
export function handleVisionCaptionerFragment(
  ctx: RouteContext,
  id: string | null,
): Response {
  const masked = maskImageGenSettings(ctx.getImageGenSettings());
  const captioner = id
    ? masked.captioners.find((c) => c.id === id) ?? null
    : null;
  if (id && !captioner) {
    return new Response("Captioner not found", { status: 404 });
  }
  const html = renderVisionCaptionerPage(captioner, masked.activeCaptionerId);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

// =============================================================================
// Tools Settings API Routes
// =============================================================================

// =============================================================================
// MCP Servers (external — the entity as client)
// =============================================================================

/** Names that carry secrets — a header's or an environment variable's.
 * Masked in API responses; saves restore the real values from the stored
 * config when the masked form comes back. */
const MCP_SENSITIVE_NAME_RE = /authorization|token|key|secret/i;

function maskPairs(pairs: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(pairs).map(([k, v]) => [
      k,
      MCP_SENSITIVE_NAME_RE.test(k) ? maskApiKey(v) : v,
    ]),
  );
}

function maskMcpServers(servers: McpServerConfig[]): McpServerConfig[] {
  return servers.map((s) => {
    if (s.transport.type === "http" && s.transport.headers) {
      return {
        ...s,
        transport: { ...s.transport, headers: maskPairs(s.transport.headers) },
      };
    }
    if (s.transport.type === "stdio" && s.transport.env) {
      return {
        ...s,
        transport: { ...s.transport, env: maskPairs(s.transport.env) },
      };
    }
    return s;
  });
}

/** Put the stored value back wherever a secret came in masked. */
function restoreMaskedPairs(
  incoming: Record<string, string>,
  stored: Record<string, string>,
): void {
  for (const [k, v] of Object.entries(incoming)) {
    if (MCP_SENSITIVE_NAME_RE.test(k) && isMaskedApiKey(v) && stored[k]) {
      incoming[k] = stored[k];
    }
  }
}

/** Carry over what the page never holds for a saved server: the real
 *  value behind a masked secret, in a header or an environment variable.
 *  Every route that uses a server as the page sent it — save AND Connect
 *  & Browse — runs this first; one that skips it sends the mask to the
 *  server. A page that sends a stdio transport with no env at all cannot
 *  have meant to erase it, so the stored one is kept; an env box it does
 *  send is the one that counts, emptied or not. */
function restoreFromStored(
  server: McpServerConfig,
  stored: McpServerConfig[],
): void {
  const prev = stored.find((s) => s.id === server.id);
  if (!prev) return;
  if (server.transport.type === "http" && server.transport.headers) {
    const prevHeaders = prev.transport.type === "http"
      ? prev.transport.headers
      : undefined;
    if (prevHeaders) restoreMaskedPairs(server.transport.headers, prevHeaders);
  }
  if (server.transport.type === "stdio" && prev.transport.type === "stdio") {
    if (server.transport.env === undefined) {
      server.transport.env = prev.transport.env;
    } else if (prev.transport.env) {
      restoreMaskedPairs(server.transport.env, prev.transport.env);
    }
  }
}

/** Validate incoming servers, restoring masked header secrets from the
 * stored config. Throws on invalid entries (caller maps to 400). */
function mergeMcpServers(
  incoming: McpServerConfig[],
  stored: McpServerConfig[],
): McpServerConfig[] {
  return incoming.map((s) => {
    if (!MCP_SERVER_ID_RE.test(s.id ?? "")) {
      throw new Error(
        `Server id "${s.id}" is invalid — lowercase letters, digits, dashes.`,
      );
    }
    if (
      !s.transport ||
      (s.transport.type !== "stdio" && s.transport.type !== "http")
    ) {
      throw new Error(`Server "${s.id}" needs a stdio or http transport.`);
    }
    if (s.transport.type === "stdio" && !s.transport.command?.trim()) {
      throw new Error(`Server "${s.id}" needs a launch command.`);
    }
    if (s.transport.type === "http" && !s.transport.url?.trim()) {
      throw new Error(`Server "${s.id}" needs a URL.`);
    }
    restoreFromStored(s, stored);
    return { ...s, tools: s.tools ?? {} };
  });
}

/** Masked settings + live states — shared by the API route and the
 * Plugins settings fragment. */
export async function getMcpServersViewModel(
  ctx: RouteContext,
): Promise<{
  servers: ReturnType<typeof maskMcpServers>;
  states: ReturnType<ReturnType<typeof getMcpServerManager>["states"]>;
}> {
  const settings = await loadMcpServersSettings(ctx.dataRoot);
  return {
    servers: maskMcpServers(settings.servers),
    states: getMcpServerManager().states(),
  };
}

/** GET /api/mcp-servers — masked settings + live connection states. */
export async function handleGetMcpServers(
  ctx: RouteContext,
): Promise<Response> {
  return new Response(
    JSON.stringify(await getMcpServersViewModel(ctx)),
    { headers: { "Content-Type": "application/json" } },
  );
}

/** POST /api/mcp-servers — save the server list and apply (connect /
 * disconnect / re-sync registered tools). */
export async function handleSaveMcpServers(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { servers?: McpServerConfig[] };
    if (!Array.isArray(body.servers)) {
      return new Response(
        JSON.stringify({ error: "'servers' array required" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    const stored = await loadMcpServersSettings(ctx.dataRoot);
    const merged = mergeMcpServers(body.servers, stored.servers);
    const ids = new Set(merged.map((s) => s.id));
    if (ids.size !== merged.length) {
      return new Response(
        JSON.stringify({ error: "Duplicate server ids." }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    await saveMcpServersSettings(ctx.dataRoot, { servers: merged });
    await getMcpServerManager().applySettings({ servers: merged });
    return new Response(
      JSON.stringify({ success: true }),
      { headers: { "Content-Type": "application/json" } },
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }
}

/** POST /api/mcp-servers/test — one-off connect + discovery for a config
 * (settings UI's "Connect & Browse"). Never touches live connections. The
 * config arrives as the page shows it, masked secrets included. */
export async function handleTestMcpServer(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { server?: McpServerConfig };
    const cfg = body.server;
    if (!cfg?.transport) {
      return new Response(
        JSON.stringify({ error: "'server' with a transport required" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    const stored = await loadMcpServersSettings(ctx.dataRoot);
    restoreFromStored(cfg, stored.servers);
    const result = await getMcpServerManager().probe(cfg);
    return new Response(JSON.stringify(result), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }
}

/** POST /api/mcp-servers/reconnect — the settings card's Refresh: drop
 * the session and open a fresh one from the saved config. */
export async function handleReconnectMcpServer(
  _ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  try {
    const body = await request.json() as { id?: string };
    const id = body.id;
    if (typeof id !== "string" || !MCP_SERVER_ID_RE.test(id)) {
      return json({ error: "'id' of a configured server required" }, 400);
    }
    const manager = getMcpServerManager();
    if (!manager.getServerConfig(id)) {
      return json({ error: `Server "${id}" is not configured.` }, 404);
    }
    const connected = await manager.reconnectServer(id);
    const state = manager.states().find((s) => s.id === id);
    return json({
      success: true,
      connected,
      status: state?.status ?? "disabled",
      error: state?.lastError,
    });
  } catch (error) {
    return json({
      error: error instanceof Error ? error.message : String(error),
    }, 400);
  }
}

/**
 * Handle GET /api/tools-settings - Return current tools settings with all tool metadata.
 */
export function handleGetToolsSettings(ctx: RouteContext): Response {
  const settings = ctx.getToolSettings();
  const overrides = settings.toolOverrides;

  // Build tool entries from built-in catalog
  const allTools: Record<
    string,
    {
      name: string;
      description: string;
      category: string;
      parameters?: Record<string, unknown>;
    }
  > = {};

  for (const [name, tool] of Object.entries(AVAILABLE_TOOLS)) {
    const cat = TOOL_CATEGORIES.find((c) => c.toolNames.includes(name));
    allTools[name] = {
      name,
      description: tool.definition.function.description,
      category: cat?.id ?? "other",
      parameters: tool.definition.function.parameters as
        | Record<string, unknown>
        | undefined,
    };
  }

  // Add custom tools
  for (const [name, tool] of Object.entries(ctx.customTools)) {
    allTools[name] = {
      name,
      description: tool.definition.function.description,
      category: "custom",
      parameters: tool.definition.function.parameters as
        | Record<string, unknown>
        | undefined,
    };
  }

  return new Response(
    JSON.stringify({
      toolOverrides: overrides,
      categories: TOOL_CATEGORIES,
      tools: allTools,
      customToolNames: Object.keys(ctx.customTools),
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Handle POST /api/tools-settings - Save and apply tools settings.
 */
/** POST /api/tools-settings/toggle — switch one built-in tool on or off.
 * An overlay: every other switch keeps its value. */
export async function handleToggleTool(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };
  const body = await request.json().catch(() => ({})) as {
    name?: unknown;
    enabled?: unknown;
  };
  const name = typeof body.name === "string"
    ? body.name.trim().toLowerCase()
    : "";
  if (!name || typeof body.enabled !== "boolean") {
    return new Response(
      JSON.stringify({
        error: "A tool name and enabled (true or false) are needed.",
      }),
      { status: 400, headers },
    );
  }
  if (!(name in AVAILABLE_TOOLS)) {
    return new Response(JSON.stringify({ error: "No tool by that name." }), {
      status: 404,
      headers,
    });
  }
  await ctx.updateToolSettings({
    toolOverrides: {
      ...ctx.getToolSettings().toolOverrides,
      [name]: body.enabled,
    },
  });
  return new Response(
    JSON.stringify({ success: true, name, enabled: body.enabled }),
    {
      headers,
    },
  );
}

export async function handleSaveToolsSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<ToolsSettings>;

    if (!body.toolOverrides || typeof body.toolOverrides !== "object") {
      return new Response(
        JSON.stringify({
          error: "toolOverrides is required and must be an object",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const updated: ToolsSettings = {
      toolOverrides: body.toolOverrides,
    };

    await ctx.updateToolSettings(updated);

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveToolsSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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
 * Handle GET /fragments/settings/tools - Tools settings UI fragment.
 */
export async function handleToolsSettingsFragment(
  ctx: RouteContext,
): Promise<Response> {
  const settings = ctx.getToolSettings();
  const { listSkills } = await import("../skills/mod.ts");
  const skills = await listSkills(ctx.dataRoot);
  const html = renderToolsSettings(
    settings,
    AVAILABLE_TOOLS,
    ctx.customTools,
    skills,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * Handle GET /api/custom-tools/list - Return just the custom tools list HTML
 * for in-place refresh after upload/delete.
 */
export function handleCustomToolsListFragment(ctx: RouteContext): Response {
  const settings = ctx.getToolSettings();
  const overrides = settings.toolOverrides;
  const customTools = ctx.customTools;
  const customNames = Object.keys(customTools);

  let html: string;
  if (customNames.length > 0) {
    const items = customNames.map((name) => {
      const tool = customTools[name];
      const hasOverride = name in overrides;
      const enabled = hasOverride ? overrides[name] : true;
      const checked = enabled ? "checked" : "";
      const desc = escapeHtml(
        tool.definition.function.description.substring(0, 120),
      );
      return `<div class="custom-tool-row" style="display:flex;align-items:flex-start;gap:var(--sp-2);">
  <div style="flex:1;min-width:0;">
    <label class="tool-item">
      <input type="checkbox" id="tool-${escapeHtml(name)}" name="${
        escapeHtml(name)
      }" data-tool-name="${escapeHtml(name)}" ${checked}>
      <span class="tool-item-name">${escapeHtml(name)}</span>
      <span class="tool-item-desc">${desc}</span>
    </label>
  </div>
  <button class="btn btn--xs" onclick="deleteCustomTool('${
        escapeHtml(name)
      }')" title="Delete tool" style="margin-top:4px;flex-shrink:0;background:var(--c-bg-hover,#333);border:1px solid var(--c-border,#555);color:var(--c-danger,#e74c3c);">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <polyline points="3 6 5 6 21 6"/>
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
    </svg>
  </button>
</div>`;
    }).join("\n");

    html = `<section class="tools-category" id="cat-custom">
  <div class="tools-category-header">
    <div>
      <h3 class="tools-category-title">Custom Tools</h3>
      <p class="tools-category-desc">User-written tools loaded from custom-tools/</p>
    </div>
    <div class="tools-category-actions">
      <button class="btn btn--ghost btn--xs" onclick="toggleCategoryTools('custom', true)">Enable All</button>
      <button class="btn btn--ghost btn--xs" onclick="toggleCategoryTools('custom', false)">Disable All</button>
    </div>
  </div>
  <div class="tools-list">
    ${items}
  </div>
</section>`;
  } else {
    html = `<section class="tools-category" id="cat-custom">
  <div class="tools-category-header">
    <div>
      <h3 class="tools-category-title">Custom Tools</h3>
      <p class="tools-category-desc">No custom tools loaded yet.</p>
    </div>
  </div>
</section>`;
  }

  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle POST /api/custom-tools/upload - Upload a custom tool .js file.
 */
export async function handleUploadCustomTool(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const formData = await request.formData();
    const file = formData.get("tool");

    if (!file || !(file instanceof File)) {
      return jsonResp({ success: false, error: "No file provided" }, 400);
    }

    if (!file.name.endsWith(".js")) {
      return jsonResp(
        { success: false, error: "Only .js files are accepted" },
        400,
      );
    }

    if (file.size > 100 * 1024) {
      return jsonResp(
        { success: false, error: "File too large (max 100KB)" },
        400,
      );
    }

    const customDir = `${ctx.dataRoot}/.psycheros/custom-tools`;
    try {
      await Deno.mkdir(customDir, { recursive: true });
    } catch {
      // directory may already exist
    }

    const destPath = `${customDir}/${file.name}`;
    const bytes = new Uint8Array(await file.arrayBuffer());

    // Archive existing file via the unified backup service before overwrite
    // (re-importing the same filename clobbers the old file). Custom tools
    // are disk-only with no DB record — without this, the previous version
    // is gone for good.
    try {
      const existing = await Deno.readFile(destPath);
      const existingText = new TextDecoder().decode(existing);
      await archiveIfAvailable(
        "custom_tool",
        file.name,
        existingText,
        { reason: "custom tool re-upload" },
      );
    } catch {
      // File doesn't exist yet — first upload, nothing to archive.
    }

    await Deno.writeFile(destPath, bytes);

    // Reload custom tools to pick up the new file
    const newTools = await loadCustomTools(ctx.dataRoot);
    ctx.updateCustomTools(newTools);

    // Detect the tool name from the newly loaded tools
    const toolName = Object.keys(newTools).length > 0
      ? Object.keys(newTools)[Object.keys(newTools).length - 1]
      : file.name;

    return jsonResp({ success: true, toolName });
  } catch (error) {
    console.error("[Routes] handleUploadCustomTool error:", error);
    const msg = error instanceof Error ? error.message : "Upload failed";
    return jsonResp({ success: false, error: msg }, 500);
  }
}

/**
 * Handle DELETE /api/custom-tools/:name — Delete a custom tool .js file.
 */
export async function handleDeleteCustomTool(
  ctx: RouteContext,
  toolName: string,
): Promise<Response> {
  const decodedName = decodeURIComponent(toolName);

  // Validate: only allow simple filenames, no path traversal
  if (!/^[\w.-]+$/.test(decodedName)) {
    return jsonResp({ success: false, error: "Invalid tool name" }, 400);
  }

  // Resolve tool name to actual filename by scanning the custom-tools directory.
  // The filename may differ from the exported tool name, so check each file's exports.
  const customDir = `${ctx.dataRoot}/.psycheros/custom-tools`;
  let targetFile: string | null = null;

  try {
    for (const entry of Deno.readDirSync(customDir)) {
      if (!entry.isFile || !entry.name.endsWith(".js")) continue;
      // Quick name check first to avoid importing unnecessarily
      if (entry.name === decodedName || entry.name === decodedName + ".js") {
        targetFile = join(customDir, entry.name);
        break;
      }
    }
    // If no filename match, check exports of all .js files
    if (!targetFile) {
      for (const entry of Deno.readDirSync(customDir)) {
        if (!entry.isFile || !entry.name.endsWith(".js")) continue;
        try {
          const module = await import(
            toFileUrl(join(customDir, entry.name)).href
          );
          const tool = module.default as Tool | undefined;
          if (tool?.definition?.function?.name === decodedName) {
            targetFile = join(customDir, entry.name);
            break;
          }
        } catch {
          continue;
        }
      }
    }
  } catch {
    // directory doesn't exist
  }

  if (!targetFile) {
    return jsonResp({ success: false, error: "Tool not found" }, 404);
  }

  try {
    // Archive the file via the unified backup service before deletion.
    // Custom tools have NO recovery path without this — disk-only, no DB
    // record, no manifest. Once `Deno.remove` runs, the file is gone.
    try {
      const existing = await Deno.readFile(targetFile);
      const existingText = new TextDecoder().decode(existing);
      const filename = targetFile.split("/").pop() ?? targetFile;
      await archiveIfAvailable(
        "custom_tool",
        filename,
        existingText,
        { reason: "custom tool delete" },
      );
    } catch {
      // File read failed — unusual, but the delete should still proceed.
      // Worst case: no backup, but the user gets the deletion they asked for.
    }

    await Deno.remove(targetFile);
    const newTools = await loadCustomTools(ctx.dataRoot);
    ctx.updateCustomTools(newTools);
    return jsonResp({ success: true });
  } catch (error) {
    console.error("[Routes] handleDeleteCustomTool error:", error);
    const msg = error instanceof Error ? error.message : "Delete failed";
    return jsonResp({ success: false, error: msg }, 500);
  }
}

// =============================================================================
// Skills API Routes (Settings > Tools > Skills)
// =============================================================================

/**
 * Handle GET /api/skills/list - Skills list HTML for in-place refresh
 * after save/delete.
 */
export async function handleSkillsListFragment(
  ctx: RouteContext,
): Promise<Response> {
  const { listSkills } = await import("../skills/mod.ts");
  const { renderSkillsListSection } = await import("./templates.ts");
  const skills = await listSkills(ctx.dataRoot);
  return new Response(renderSkillsListSection(skills), {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /api/skills/held?conversationId=... - held skill names for the
 * chip strip's polling reconciliation (same pattern as /api/ble-status).
 */
export function handleGetHeldSkillsAPI(ctx: RouteContext, request: Request) {
  const url = new URL(request.url);
  const conversationId = url.searchParams.get("conversationId");
  if (!conversationId) {
    return jsonResp({ error: "conversationId is required" }, 400);
  }
  return jsonResp({ skills: ctx.db.getHeldSkills(conversationId) });
}

/**
 * Handle GET /fragments/settings/skills/new and
 * GET /fragments/settings/skills/edit/:name - Skill editor fragments.
 */
export async function handleSkillEditorFragment(
  ctx: RouteContext,
  name: string | null,
): Promise<Response> {
  const { loadSkill } = await import("../skills/mod.ts");
  const { renderSkillEditor } = await import("./skill-templates.ts");
  if (name === null) {
    return new Response(
      renderSkillEditor({ name: null, description: "", body: "" }),
      {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }
  const skill = await loadSkill(ctx.dataRoot, name);
  if (!skill) {
    return new Response("Skill not found", { status: 404 });
  }
  return new Response(
    renderSkillEditor({
      name: skill.name,
      description: skill.description,
      body: skill.body,
      generated: skill.generated,
    }),
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

/**
 * Handle GET /api/skills/:name - Full skill JSON (frontmatter-split).
 */
export async function handleGetSkillAPI(
  ctx: RouteContext,
  name: string,
): Promise<Response> {
  const { loadSkill } = await import("../skills/mod.ts");
  const skill = await loadSkill(ctx.dataRoot, name);
  if (!skill) return jsonResp({ error: "Skill not found" }, 404);
  return jsonResp({
    name: skill.name,
    description: skill.description,
    generated: skill.generated ?? false,
    body: skill.body,
    references: skill.references.map((r) => r.name),
  });
}

/**
 * Handle POST /api/skills - Create or update a skill from the editor.
 */
export async function handleSaveSkillAPI(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as {
      name?: string;
      description?: string;
      body?: string;
    };
    const name = body.name?.trim();
    if (!name) {
      return jsonResp({ success: false, error: "Name is required" }, 400);
    }
    const { saveSkill, SKILL_NAME_RE } = await import("../skills/mod.ts");
    if (!SKILL_NAME_RE.test(name)) {
      return jsonResp({
        success: false,
        error: "Invalid name — lowercase letters, digits, and hyphens only.",
      }, 400);
    }
    await saveSkill(ctx.dataRoot, {
      name,
      description: body.description?.trim() || "(no description)",
      body: body.body ?? "",
    });
    return jsonResp({ success: true, name });
  } catch (error) {
    console.error("[Routes] handleSaveSkillAPI error:", error);
    const msg = error instanceof Error ? error.message : "Save failed";
    return jsonResp({ success: false, error: msg }, 500);
  }
}

/**
 * Handle DELETE /api/skills/:name - Delete a skill directory.
 */
export async function handleDeleteSkillAPI(
  ctx: RouteContext,
  name: string,
): Promise<Response> {
  try {
    const { deleteSkill } = await import("../skills/mod.ts");
    await deleteSkill(ctx.dataRoot, name);
    return jsonResp({ success: true });
  } catch (error) {
    console.error("[Routes] handleDeleteSkillAPI error:", error);
    const msg = error instanceof Error ? error.message : "Delete failed";
    return jsonResp({ success: false, error: msg }, 500);
  }
}

// =============================================================================
// Situational Awareness Settings API Routes
// =============================================================================

interface SASettings {
  enabled: boolean;
  /** Stream toggle overrides keyed by deviceId → streamId → { enabled } */
  streamToggles?: Record<string, Record<string, { enabled: boolean }>>;
}

const SA_SETTINGS_PATH = ".psycheros/sa-settings.json";

async function loadSASettings(dataRoot: string): Promise<SASettings> {
  try {
    const text = await Deno.readTextFile(`${dataRoot}/${SA_SETTINGS_PATH}`);
    const saved = JSON.parse(text) as Partial<SASettings>;
    return { enabled: saved.enabled !== false };
  } catch {
    return { enabled: true };
  }
}

/**
 * Handle GET /api/sa-settings - Return current SA settings as JSON.
 */
export async function handleGetSASettings(
  ctx: RouteContext,
): Promise<Response> {
  const settings = await loadSASettings(ctx.dataRoot);
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/sa-settings - Save SA settings.
 */
export async function handleSaveSASettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<SASettings>;
    const current = await loadSASettings(ctx.dataRoot);

    const updated: SASettings = {
      enabled: body.enabled !== undefined ? body.enabled : current.enabled,
    };

    const settingsDir = `${ctx.dataRoot}/.psycheros`;
    await Deno.mkdir(settingsDir, { recursive: true });
    await Deno.writeTextFile(
      `${settingsDir}/sa-settings.json`,
      JSON.stringify(updated, null, 2) + "\n",
    );

    // Apply stream toggles to BLE settings if provided
    if (body.streamToggles && Object.keys(body.streamToggles).length > 0) {
      const bleSettings = await loadBLESettings(ctx.dataRoot);
      for (
        const [deviceId, streams] of Object.entries(body.streamToggles)
      ) {
        const device = bleSettings.devices.find((d) => d.id === deviceId);
        if (!device?.streams) continue;
        for (const [streamId, toggle] of Object.entries(streams)) {
          if (device.streams[streamId]) {
            device.streams[streamId].enabled = toggle.enabled;
          }
        }
      }
      await ctx.updateBLESettings(bleSettings);
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to save SA settings:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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
 * Handle GET /fragments/settings/sa - Render the Situational Awareness settings page.
 */
export async function handleSASettingsFragment(
  ctx: RouteContext,
): Promise<Response> {
  const settings = await loadSASettings(ctx.dataRoot);
  const bleSettings = await loadBLESettings(ctx.dataRoot);
  const eventRulesConfig = await loadEventRules(ctx.dataRoot);
  const pulseRows = ctx.db.listPulses();
  const html = renderSASettings(
    settings,
    bleSettings,
    eventRulesConfig.rules,
    pulseRows,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// =============================================================================
// General Settings API Routes
// =============================================================================

const GENERAL_SETTINGS_PATH = ".psycheros/general-settings.json";

export async function loadGeneralSettings(
  dataRoot: string,
): Promise<GeneralSettings> {
  try {
    const text = await Deno.readTextFile(
      `${dataRoot}/${GENERAL_SETTINGS_PATH}`,
    );
    const saved = JSON.parse(text) as Partial<GeneralSettings>;
    return {
      entityName: saved.entityName || "Assistant",
      userName: saved.userName || "You",
      timezone: saved.timezone ?? "",
      textScale: saved.textScale ?? 1,
      lineHeight: saved.lineHeight ?? 1,
      chatFont: saved.chatFont ?? "default",
    };
  } catch {
    return {
      entityName: "Assistant",
      userName: "You",
      timezone: "",
      textScale: 1,
      lineHeight: 1,
      chatFont: "default",
    };
  }
}

/**
 * Handle GET /api/general-settings - Return current general settings as JSON.
 */
export async function handleGetGeneralSettings(
  ctx: RouteContext,
): Promise<Response> {
  const settings = await loadGeneralSettings(ctx.dataRoot);
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/general-settings - Save general settings.
 */
export async function handleSaveGeneralSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<GeneralSettings>;
    const current = await loadGeneralSettings(ctx.dataRoot);

    const clamp = (v: number, lo: number, hi: number) =>
      Math.min(Math.max(v, lo), hi);
    // The uploaded font can only be chosen while its file exists.
    const requestedFont = typeof body.chatFont === "string"
      ? body.chatFont
      : null;
    const uploaded = requestedFont === "custom"
      ? await readUploadedFont(ctx.dataRoot)
      : null;
    const chatFont = requestedFont !== null &&
        CHAT_FONTS.some((font) => font.id === requestedFont) &&
        (requestedFont !== "custom" || uploaded)
      ? requestedFont
      : current.chatFont ?? "default";
    const updated: GeneralSettings = {
      entityName: body.entityName || current.entityName,
      userName: body.userName || current.userName,
      timezone: body.timezone !== undefined ? body.timezone : current.timezone,
      textScale: body.textScale !== undefined
        ? clamp(Number(body.textScale) || 1, 0.85, 1.5)
        : current.textScale,
      lineHeight: body.lineHeight !== undefined
        ? clamp(Number(body.lineHeight) || 1, 0.8, 1.6)
        : current.lineHeight,
      chatFont,
    };

    const settingsDir = `${ctx.dataRoot}/.psycheros`;
    await Deno.mkdir(settingsDir, { recursive: true });
    await Deno.writeTextFile(
      `${settingsDir}/general-settings.json`,
      JSON.stringify(updated, null, 2) + "\n",
    );

    // Propagate timezone to env var so server-side formatters pick it up
    if (updated.timezone) {
      Deno.env.set("PSYCHEROS_DISPLAY_TZ", updated.timezone);
    } else {
      Deno.env.delete("PSYCHEROS_DISPLAY_TZ");
    }

    // A timezone change moves schedule evaluation — resync pulse
    // schedules and the memory-daily cadence into the new zone.
    if (current.timezone !== updated.timezone) {
      ctx.onDisplayTimezoneChanged?.(updated.timezone || null);
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveGeneralSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save settings" }),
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

function fontErrorResponse(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/** The Theme tab's font controls, as the settings stand now. */
async function renderChatFontControlsNow(ctx: RouteContext): Promise<string> {
  const [settings, uploaded] = await Promise.all([
    loadGeneralSettings(ctx.dataRoot),
    readUploadedFont(ctx.dataRoot),
  ]);
  return renderChatFontControls(
    {
      ...settings,
      chatFont: resolveChatFont(settings.chatFont, !!uploaded).id,
    },
    uploaded,
  );
}

async function saveChatFontSetting(
  ctx: RouteContext,
  chatFont: ChatFontId,
): Promise<void> {
  const settingsDir = `${ctx.dataRoot}/.psycheros`;
  await Deno.mkdir(settingsDir, { recursive: true });
  await Deno.writeTextFile(
    `${settingsDir}/general-settings.json`,
    JSON.stringify(
      { ...(await loadGeneralSettings(ctx.dataRoot)), chatFont },
      null,
      2,
    ) + "\n",
  );
}

/**
 * Handle POST /api/general-settings/font - Upload the one custom font.
 *
 * The file's first bytes decide what it is; its name and declared type do
 * not. It replaces any earlier upload and becomes the conversation font. The
 * response is the Theme tab's font controls, re-rendered.
 *
 * @param ctx - Route context
 * @param request - HTTP Request with multipart form data (field "font")
 * @returns HTTP Response with the font controls as HTML
 */
export async function handleUploadChatFont(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const file = (await request.formData()).get("font");
    if (!(file instanceof File)) {
      return fontErrorResponse(400, "No file provided");
    }
    if (file.size > MAX_UPLOADED_FONT_BYTES) {
      return fontErrorResponse(400, "File too large. Maximum size: 10MB");
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const format = sniffFontFormat(bytes);
    if (!format) {
      return fontErrorResponse(
        400,
        "Not a font file. Upload a .ttf, .otf, .woff or .woff2 file.",
      );
    }
    await saveUploadedFont(ctx.dataRoot, bytes, format, file.name);
    await saveChatFontSetting(ctx, "custom");
    const html = await renderChatFontControlsNow(ctx);
    return new Response(html, {
      status: 201,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleUploadChatFont error:", error);
    return fontErrorResponse(500, "Upload failed");
  }
}

/**
 * Handle DELETE /api/general-settings/font - Remove the uploaded font. The
 * conversation falls back to the default font if it was the one in use.
 *
 * @param ctx - Route context
 * @returns HTTP Response with the font controls as HTML
 */
export async function handleDeleteChatFont(
  ctx: RouteContext,
): Promise<Response> {
  try {
    await deleteUploadedFont(ctx.dataRoot);
    if ((await loadGeneralSettings(ctx.dataRoot)).chatFont === "custom") {
      await saveChatFontSetting(ctx, "default");
    }
    const html = await renderChatFontControlsNow(ctx);
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (error) {
    console.error("[Routes] handleDeleteChatFont error:", error);
    return fontErrorResponse(500, "Removal failed");
  }
}

/**
 * Handle GET /api/general-settings/font/file - The uploaded font itself,
 * only ever served as a font.
 *
 * @param ctx - Route context
 * @param url - The request URL; `v` names the file's version when present
 * @returns HTTP Response with the font file
 */
export async function handleServeChatFont(
  ctx: RouteContext,
  url: URL,
): Promise<Response> {
  const font = await readUploadedFont(ctx.dataRoot);
  if (!font) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Content-Type": "text/plain" },
    });
  }
  const bytes = await Deno.readFile(
    uploadedFontPath(ctx.dataRoot, font.format),
  ).catch((error: unknown) => {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  });
  if (!bytes) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Content-Type": "text/plain" },
    });
  }
  // A request naming the file's current version may cache it for good: a
  // replaced font is a new URL. Anything else revalidates.
  const version = url.searchParams.get("v");
  const current = version !== null && Number(version) === font.version;
  return new Response(bytes, {
    headers: {
      "Content-Type": uploadedFontContentType(font.format),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": current
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    },
  });
}

/**
 * Handle GET /fragments/settings/general - Render the General Settings page.
 */
export async function handleGeneralSettingsFragment(
  ctx: RouteContext,
): Promise<Response> {
  const [settings, uploaded] = await Promise.all([
    loadGeneralSettings(ctx.dataRoot),
    readUploadedFont(ctx.dataRoot),
  ]);
  const html = renderGeneralSettings(
    {
      ...settings,
      chatFont: resolveChatFont(settings.chatFont, !!uploaded).id,
    },
    uploaded,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

// =============================================================================
// Appearance Settings API Routes
// =============================================================================

const APPEARANCE_SETTINGS_PATH = ".psycheros/appearance-settings.json";

interface ThemeSlots {
  bg: string;
  fg: string;
  accent: string;
  highlight: string;
  success: string;
  warning: string;
  error: string;
}

interface ThemeGenerator {
  seed: string;
  rule: string;
  mode: "dark" | "light";
  tintNeutrals: number;
}

interface AppearanceSettings {
  version: 2;
  source: "preset" | "generated" | "manual";
  presetId: string | null;
  slots: ThemeSlots;
  generator: ThemeGenerator | null;
  /** Derived-token snapshot from ColorMath. Echoed into a <style> tag for
   * first paint — every value written here must pass SAFE_TOKEN_VALUE_RE. */
  computed: { tokens: Record<string, string>; isDark: boolean } | null;
  decor: "none" | "lace" | "stamp";
  bgImage: string | null;
  bgBlur: number;
  bgOverlayOpacity: number;
  glassEnabled: boolean;
}

const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  version: 2,
  source: "preset",
  presetId: "violet",
  slots: {
    bg: "#000000",
    fg: "#e8e8e8",
    accent: "#a855f7",
    highlight: "#00d4ff",
    success: "#22c55e",
    warning: "#f59e0b",
    error: "#ef4444",
  },
  generator: null,
  computed: null,
  decor: "none",
  bgImage: null,
  bgBlur: 0,
  bgOverlayOpacity: 0,
  glassEnabled: false,
};

const SLOT_KEYS = [
  "bg",
  "fg",
  "accent",
  "highlight",
  "success",
  "warning",
  "error",
] as const;

const DECOR_IDS = ["none", "lace", "stamp"];

// CSS-injection guard: computed token values are echoed into a <style> tag
// on first paint. These regexes are load-bearing — see docs/design/theming.md.
const SLOT_HEX_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_TOKEN_KEY_RE = /^(--c-[a-z0-9-]+|--glass-(bg|border))$/;
const SAFE_TOKEN_VALUE_RE =
  /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$|^rgba?\(\d{1,3}, ?\d{1,3}, ?\d{1,3}(, ?(0|1|0?\.\d+))?\)$/;

interface LegacyAppearance {
  preset?: string | null;
  customAccent?: string | null;
  bgImage?: string | null;
  bgBlur?: number;
  bgOverlayOpacity?: number;
  glassEnabled?: boolean;
}

/** Map any persisted shape (v1 accent-only or v2 palette) to v2. The server
 * has no preset table — legacy presetIds pass through for the client to
 * resolve, and slots fall back to defaults. */
function normalizeAppearanceSettings(
  saved: Record<string, unknown> | null,
): AppearanceSettings {
  const base = JSON.parse(
    JSON.stringify(DEFAULT_APPEARANCE_SETTINGS),
  ) as AppearanceSettings;
  if (!saved || typeof saved !== "object") return base;

  const decorRaw = saved.decor === "scallops" ? "lace" : saved.decor;
  const decor: AppearanceSettings["decor"] =
    typeof decorRaw === "string" && DECOR_IDS.includes(decorRaw)
      ? decorRaw as AppearanceSettings["decor"]
      : "none";

  const bgFields = {
    decor,
    bgImage: typeof saved.bgImage === "string" ? saved.bgImage : null,
    bgBlur: Number.isFinite(saved.bgBlur as number)
      ? saved.bgBlur as number
      : 0,
    bgOverlayOpacity: Number.isFinite(saved.bgOverlayOpacity as number)
      ? saved.bgOverlayOpacity as number
      : 0,
    glassEnabled: !!saved.glassEnabled,
  };

  if (saved.version === 2) {
    const slots = saved.slots as Record<string, unknown> | undefined;
    if (
      slots &&
      SLOT_KEYS.every((k) =>
        typeof slots[k] === "string" && SLOT_HEX_RE.test(slots[k])
      )
    ) {
      const clean: Record<string, string> = {};
      for (const k of SLOT_KEYS) clean[k] = (slots[k] as string).toLowerCase();
      base.slots = clean as unknown as ThemeSlots;
    }
    const source = saved.source;
    if (source === "preset" || source === "generated" || source === "manual") {
      base.source = source;
    }
    if (typeof saved.presetId === "string") base.presetId = saved.presetId;
    else if (base.source !== "preset") base.presetId = null;
    const gen = saved.generator as Record<string, unknown> | null | undefined;
    if (base.source === "generated" && gen && typeof gen === "object") {
      base.generator = {
        seed: typeof gen.seed === "string" ? gen.seed : "",
        rule: typeof gen.rule === "string" ? gen.rule : "analogous",
        mode: gen.mode === "light" ? "light" : "dark",
        tintNeutrals: Number.isFinite(gen.tintNeutrals as number)
          ? gen.tintNeutrals as number
          : 0,
      };
    }
    const computed = saved.computed as
      | Record<string, unknown>
      | null
      | undefined;
    if (
      computed && typeof computed === "object" && computed.tokens &&
      typeof computed.tokens === "object" &&
      typeof computed.isDark === "boolean"
    ) {
      const tokens: Record<string, string> = {};
      let safe = true;
      const entries = Object.entries(
        computed.tokens as Record<string, unknown>,
      );
      if (entries.length <= 128) {
        for (const [k, v] of entries) {
          if (
            typeof v === "string" && SAFE_TOKEN_KEY_RE.test(k) &&
            SAFE_TOKEN_VALUE_RE.test(v)
          ) {
            tokens[k] = v;
          } else {
            safe = false;
            break;
          }
        }
        if (safe) base.computed = { tokens, isDark: computed.isDark };
      }
    }
    return { ...base, ...bgFields };
  }

  // v1 legacy: preset + customAccent
  const legacy = saved as unknown as LegacyAppearance;
  const presetId = typeof legacy.preset === "string" ? legacy.preset : "violet";
  const custom = typeof legacy.customAccent === "string" &&
      SLOT_HEX_RE.test(legacy.customAccent)
    ? legacy.customAccent.toLowerCase()
    : null;
  return {
    ...base,
    ...bgFields,
    source: custom ? "manual" : "preset",
    presetId: custom ? null : presetId,
    slots: custom ? { ...base.slots, accent: custom } : { ...base.slots },
  };
}

async function loadAppearanceSettings(
  dataRoot: string,
): Promise<AppearanceSettings> {
  try {
    const text = await Deno.readTextFile(
      `${dataRoot}/${APPEARANCE_SETTINGS_PATH}`,
    );
    const saved = JSON.parse(text) as Record<string, unknown>;
    return normalizeAppearanceSettings(saved);
  } catch {
    return JSON.parse(
      JSON.stringify(DEFAULT_APPEARANCE_SETTINGS),
    ) as AppearanceSettings;
  }
}

/**
 * Handle GET /api/appearance-settings - Return current appearance settings as JSON.
 */
export async function handleGetAppearanceSettings(
  ctx: RouteContext,
): Promise<Response> {
  const settings = await loadAppearanceSettings(ctx.dataRoot);
  return new Response(JSON.stringify(settings), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/appearance-settings - Save appearance settings (v2 full
 * state). Values destined for the first-paint <style> are validated here —
 * this is the CSS-injection guard.
 */
export async function handleSaveAppearanceSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Record<string, unknown>;
    const updated = normalizeAppearanceSettings(body);

    if (body.version === 2) {
      const slots = body.slots as Record<string, unknown> | undefined;
      const slotsValid = slots &&
        SLOT_KEYS.every((k) =>
          typeof slots[k] === "string" && SLOT_HEX_RE.test(slots[k])
        );
      if (!slotsValid) {
        return new Response(
          JSON.stringify({ error: "Invalid theme slots (expected 7 #rrggbb)" }),
          {
            status: 400,
            headers: {
              "Content-Type": "application/json",
              "Access-Control-Allow-Origin": "*",
            },
          },
        );
      }
    }

    const settingsDir = `${ctx.dataRoot}/.psycheros`;
    await Deno.mkdir(settingsDir, { recursive: true });
    await Deno.writeTextFile(
      `${settingsDir}/appearance-settings.json`,
      JSON.stringify(updated, null, 2) + "\n",
    );

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] handleSaveAppearanceSettings error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save appearance settings" }),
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

// =============================================================================
// Vault API Routes
// =============================================================================

/** JSON response helper */
function vaultJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/** HTML fragment response helper */
function vaultHtml(content: string): Response {
  return new Response(content, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /api/vault - List vault documents.
 */
export function handleListVault(ctx: RouteContext): Response {
  if (!ctx.vaultManager) {
    return vaultJson({ error: "Vault not available" }, 503);
  }

  const docs = ctx.vaultManager.listDocuments();
  return vaultJson({ documents: docs });
}

/**
 * Handle POST /api/vault - Upload a vault document.
 */
export async function handleUploadVault(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  if (!ctx.vaultManager) {
    return vaultJson({ error: "Vault not available" }, 503);
  }

  const isHtmx = request.headers.get("HX-Request") === "true";

  try {
    const formData = await request.formData();
    const file = formData.get("document");

    if (!file || !(file instanceof File)) {
      return isHtmx
        ? vaultHtml(renderVaultView(ctx, "No file provided", "error"))
        : vaultJson({ error: "No file provided" }, 400);
    }

    const _title = formData.get("title") as string || file.name;
    const scope = (formData.get("scope") as "global" | "chat") || "global";
    const conversationId = formData.get("conversation_id") as
      | string
      | undefined;

    const doc = await ctx.vaultManager.createFromUpload(file, {
      scope,
      conversationId,
      title: typeof _title === "string" ? _title : undefined,
    });

    if (isHtmx) {
      return vaultHtml(renderVaultView(ctx));
    }

    return vaultJson({ success: true, document: doc }, 201);
  } catch (error) {
    console.error("[Routes] handleUploadVault error:", error);
    const msg = error instanceof Error ? error.message : "Upload failed";
    return isHtmx
      ? vaultHtml(renderVaultView(ctx, msg, "error"))
      : vaultJson({ error: msg }, 500);
  }
}

/**
 * Handle GET /api/vault/:id - Get vault document metadata.
 */
export function handleGetVault(ctx: RouteContext, id: string): Response {
  if (!ctx.vaultManager) {
    return vaultJson({ error: "Vault not available" }, 503);
  }

  const doc = ctx.vaultManager.getDocument(id);
  if (!doc) return vaultJson({ error: "Document not found" }, 404);
  return vaultJson(doc);
}

/**
 * Handle PUT /api/vault/:id - Update vault document metadata.
 * Accepts both JSON (API) and form-encoded (HTMX) payloads.
 */
export async function handleUpdateVault(
  ctx: RouteContext,
  id: string,
  request: Request,
): Promise<Response> {
  if (!ctx.vaultManager) {
    return vaultJson({ error: "Vault not available" }, 503);
  }

  const isHtmx = request.headers.get("HX-Request") === "true";

  try {
    const updates: { title?: string; content?: string; tags?: string[] } = {};

    if (isHtmx) {
      const formData = await request.formData();
      const title = formData.get("title") as string;
      const content = formData.get("content") as string;
      const tags = formData.get("tags") as string | null;
      if (title) updates.title = title;
      if (content !== null) updates.content = content;
      if (tags !== null) updates.tags = parseVaultTagsInput(tags);
    } else {
      const body = await request.json() as Record<string, unknown>;
      if (body.title) updates.title = String(body.title);
      if (body.content !== undefined) updates.content = String(body.content);
      if (Array.isArray(body.tags)) updates.tags = body.tags.map(String);
    }

    const doc = await ctx.vaultManager.updateDocument(id, updates);
    if (!doc) {
      return isHtmx
        ? new Response(renderSaveError("Document not found"), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        })
        : vaultJson({ error: "Document not found" }, 404);
    }

    if (isHtmx) {
      const viewContent = updates.content !== undefined
        ? `<div id="vault-view-mode" hx-swap-oob="innerHTML"><div class="assistant-text">${
          renderMarkdown(updates.content)
        }</div></div>`
        : "";
      return new Response(renderSaveSuccess() + viewContent, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    return vaultJson(doc);
  } catch (error) {
    console.error("[Routes] handleUpdateVault error:", error);
    const msg = error instanceof Error ? error.message : "Update failed";
    return isHtmx
      ? new Response(renderSaveError(msg), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      })
      : vaultJson({ error: msg }, 500);
  }
}

/**
 * Handle DELETE /api/vault/:id - Delete a vault document.
 */
export function handleDeleteVault(
  ctx: RouteContext,
  id: string,
  request: Request,
): Response {
  if (!ctx.vaultManager) {
    return vaultJson({ error: "Vault not available" }, 503);
  }

  const success = ctx.vaultManager.deleteDocument(id);
  if (!success) return vaultJson({ error: "Document not found" }, 404);

  const isHtmx = request.headers.get("HX-Request") === "true";
  if (isHtmx) {
    return vaultHtml(renderVaultView(ctx, "Document deleted", "success"));
  }
  return vaultJson({ success: true });
}

/**
 * Handle POST /api/vault/search - Search vault documents.
 */
export async function handleSearchVault(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  if (!ctx.vaultManager) {
    return vaultJson({ error: "Vault not available" }, 503);
  }

  try {
    const body = await request.json() as {
      query: string;
      conversation_id?: string;
      max_results?: number;
    };

    if (!body.query) {
      return vaultJson({ error: "Query is required" }, 400);
    }

    const results = await ctx.vaultManager.search(body.query, {
      conversationId: body.conversation_id,
      maxChunks: body.max_results ?? 5,
    });

    return vaultJson({ results });
  } catch (error) {
    console.error("[Routes] handleSearchVault error:", error);
    return vaultJson({ error: "Search failed" }, 500);
  }
}

/**
 * Handle GET /fragments/settings/vault - Vault management view.
 * `?q=`/`?tag=` pre-apply filters (deep link / back-nav).
 */
export async function handleVaultFragment(
  ctx: RouteContext,
  url: URL,
): Promise<Response> {
  const q = url.searchParams.get("q") ?? "";
  const tag = url.searchParams.get("tag") ?? "";
  let docs;
  if (q || tag) {
    docs = await ctx.vaultManager?.searchDocuments(q, {
      tag: tag || undefined,
    });
  }
  return vaultHtml(
    renderVaultView(ctx, undefined, undefined, { q, tag, docs }),
  );
}

/**
 * Handle GET /fragments/settings/vault/list - just the filtered document
 * list (the search box and tag chips swap this region so the input keeps
 * focus while typing).
 */
export async function handleVaultListFragment(
  ctx: RouteContext,
  url: URL,
): Promise<Response> {
  const q = url.searchParams.get("q") ?? "";
  const tag = url.searchParams.get("tag") ?? "";
  const docs = await ctx.vaultManager?.searchDocuments(q, {
    tag: tag || undefined,
  });
  return vaultHtml(renderVaultList(docs ?? [], q, tag));
}

/** Comma-separated tag input → trimmed, deduped, non-empty list. */
function parseVaultTagsInput(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const t = part.trim();
    if (t) seen.add(t);
  }
  return [...seen];
}

/**
 * Handle GET /fragments/settings/vault/:id - Vault document detail view.
 */
export async function handleVaultDetailFragment(
  ctx: RouteContext,
  id: string,
): Promise<Response> {
  return vaultHtml(await renderVaultDetailView(ctx, id));
}

// =============================================================================
// Vault View Templates (inline to avoid large template.ts changes)
// =============================================================================

function renderVaultView(
  ctx: RouteContext,
  statusMsg?: string,
  statusType?: "success" | "error",
  filter?: { q?: string; tag?: string; docs?: VaultDocument[] },
): string {
  const q = filter?.q ?? "";
  const tag = filter?.tag ?? "";
  const docs = filter?.docs ?? ctx.vaultManager?.listDocuments() ?? [];

  const statusHtml = statusMsg
    ? `<div class="settings-status visible ${statusType}">${
      escapeHtml(statusMsg)
    }</div>`
    : "";

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      <a class="settings-back-btn"
        hx-get="/fragments/settings"
        hx-target="#chat"
        hx-swap="innerHTML">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="15 18 9 12 15 6"/>
        </svg>
        <span>Settings</span>
      </a>
      <div>
        <h1 class="settings-title">Data Vault</h1>
        <p class="settings-desc">Store and search documents for context-aware responses</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    ${statusHtml}
    <!-- Obsidian integration (docs/design/vault-obsidian.md) -->
    <div class="llm-fields" style="margin-bottom: var(--sp-4);">
      <div class="llm-field">
        <label class="toggle-label">
          <input type="checkbox" id="vault-obsidian-toggle" role="switch" aria-label="Obsidian integration">
          <span class="toggle-slider"></span>
          <span class="toggle-text">Obsidian integration</span>
        </label>
        <span class="llm-field-hint" id="vault-obsidian-path" style="display:none;"></span>
      </div>
    </div>
    <div class="vault-upload">
      <form hx-post="/api/vault" hx-encoding="multipart/form-data" hx-target="#chat" hx-swap="innerHTML">
        <div class="form-row">
          <div class="form-group" style="flex:0 0 auto;">
            <label>Document</label>
            <label class="btn btn--sm" style="position:relative;overflow:hidden;cursor:pointer;">
              Choose File
              <input type="file" id="vault-file-input" name="document" accept=".md,.txt,.pdf,.docx,.xlsx" required style="position:absolute;inset:0;opacity:0;cursor:pointer;" />
            </label>
          </div>
          <div class="form-group">
            <label>Title (optional)</label>
            <input type="text" name="title" placeholder="Auto-detected from filename" />
          </div>
          <div class="form-group" style="flex:0;align-items:flex-end">
            <button type="submit" class="btn btn--primary">Upload</button>
          </div>
        </div>
      </form>
    </div>
    <div class="vault-toolbar">
      <input type="search" id="vault-search-input" name="q" class="input-field" placeholder="Search titles and content…" value="${
    escapeHtml(q)
  }" autocomplete="off"
        hx-get="/fragments/settings/vault/list"
        hx-trigger="input changed delay:300ms, search"
        hx-target="#vault-list" hx-swap="innerHTML"
        hx-include="closest .vault-toolbar" />
      <input type="hidden" name="tag" value="${escapeHtml(tag)}" />
    </div>
    <div id="vault-list">
      ${renderVaultList(docs, q, tag)}
    </div>
  </div>
</div>`;
}

/**
 * The filtered document list region (swapped into #vault-list by the
 * search box and tag chips): active-filter chips + document cards.
 */
function renderVaultList(
  docs: VaultDocument[],
  q: string,
  tag: string,
): string {
  const activeChips = q || tag
    ? `<div class="vault-filter-row">${
      q ? `<span class="vault-filter-chip">search: ${escapeHtml(q)}</span>` : ""
    }${
      tag
        ? `<button type="button" class="vault-filter-chip vault-filter-chip--clear"
            hx-get="/fragments/settings/vault/list"
            hx-include="#vault-search-input"
            hx-target="#vault-list" hx-swap="innerHTML">tag: ${
          escapeHtml(tag)
        } ×</button>`
        : ""
    }</div>`
    : "";

  const docCards = docs.length === 0
    ? `<div class="vault-empty">${
      q || tag
        ? "No documents match."
        : "No documents in the Data Vault. Upload a file or the entity can create documents using vault."
    }</div>`
    : docs.map((d) => {
      const sourceLabel = d.source === "entity" ? "entity" : "upload";
      const sizeKB = (d.fileSize / 1024).toFixed(1);
      const date = new Date(d.updatedAt).toLocaleDateString([], {
        timeZone: Deno.env.get("PSYCHEROS_DISPLAY_TZ") ||
          Deno.env.get("TZ") || undefined,
      });
      const tagChips = d.tags.length > 0
        ? `<div class="vault-card-tags">${
          d.tags.map((t) =>
            `<button type="button" class="vault-tag-chip"
              hx-get="/fragments/settings/vault/list"
              hx-vals='{"tag":${JSON.stringify(t)}}'
              hx-include="#vault-search-input"
              hx-target="#vault-list" hx-swap="innerHTML">${
              escapeHtml(t)
            }</button>`
          ).join("")
        }</div>`
        : "";

      return `<div class="vault-card" hx-target="#chat" hx-swap="innerHTML">
        <div class="vault-card-header">
          <span class="vault-card-title">${escapeHtml(d.title)}</span>
          <div class="vault-card-meta">
            <span class="vault-type-badge">${d.fileType.toUpperCase()}</span>
            <span class="vault-source-badge">${sourceLabel}</span>
          </div>
        </div>
        <div class="vault-card-body">
          <span>${d.chunkCount} chunks</span>
          <span>${sizeKB} KB</span>
          <span>${date}</span>
        </div>
        ${tagChips}
        <div class="vault-card-actions">
          <a class="btn btn--sm" hx-get="/fragments/settings/vault/${d.id}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            View/Edit
          </a>
          <button class="btn btn--sm btn--danger"
            hx-delete="/api/vault/${d.id}"
            hx-confirm="Delete this document?"
            hx-target="#chat"
            hx-swap="innerHTML"
            hx-on::after-request="if(event.detail.successful) htmx.ajax('GET','/fragments/settings/vault',{target:'#chat',swap:'innerHTML'})"
            onclick="event.stopPropagation()">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            Delete
          </button>
        </div>
      </div>`;
    }).join("\n");

  return `${activeChips}
    <div class="vault-list">
      ${docCards}
    </div>`;
}

async function renderVaultDetailView(
  ctx: RouteContext,
  id: string,
): Promise<string> {
  const doc = ctx.vaultManager?.getDocument(id);

  if (!doc) {
    return `<div class="settings-view">
      <div class="settings-header">
        <div class="settings-header-row">
          <a class="settings-back-btn"
            hx-get="/fragments/settings/vault"
            hx-target="#chat"
            hx-swap="innerHTML">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="15 18 9 12 15 6"/>
            </svg>
            <span>Vault</span>
          </a>
        </div>
      </div>
      <div class="settings-content">
        <div class="settings-empty">Document not found.</div>
      </div>
    </div>`;
  }

  const isEditable = doc.source === "entity";
  let contentText = "";
  let loadError = "";
  try {
    if (isEditable || doc.fileType === "md" || doc.fileType === "txt") {
      contentText = Deno.readTextFileSync(doc.filePath);
    } else {
      // For binary formats, extract text via processor
      const { extractText } = await import("../vault/processor.ts");
      contentText = await extractText(doc.filePath, doc.fileType);
    }
  } catch (err) {
    console.error(`[Vault] Failed to load content for "${doc.title}":`, err);
    loadError =
      "Could not load file content. The file may not exist or may be corrupted.";
  }

  const renderedContent = contentText ? renderMarkdown(contentText) : "";
  // Content editing is md/txt/entity-only (binary formats can't round-trip
  // through a textarea); title and tags are editable on EVERY document.
  const canEditContent = doc.fileType === "md" || doc.fileType === "txt" ||
    isEditable;
  const showLoadError = loadError
    ? `<div class="settings-status visible error" style="margin-bottom:var(--sp-3)">${
      escapeHtml(loadError)
    }</div>`
    : "";

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      <a class="settings-back-btn"
        hx-get="/fragments/settings/vault"
        hx-target="#chat"
        hx-swap="innerHTML">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="15 18 9 12 15 6"/>
        </svg>
        <span>Vault</span>
      </a>
      <div>
        <h1 class="settings-title">${escapeHtml(doc.title)}</h1>
        <p class="settings-desc">
          ${doc.fileType.toUpperCase()} | ${doc.chunkCount} chunks | ${
    (doc.fileSize / 1024).toFixed(1)
  } KB | ${doc.source}${doc.tags.length > 0 ? ` | ${doc.tags.join(", ")}` : ""}
        </p>
      </div>
    </div>
  </div>
  <div class="settings-content">
    ${showLoadError}
    <div class="settings-editor">
      <div class="settings-editor-header">
        <span class="settings-editor-filename">${
    escapeHtml(doc.filename)
  }</span>
        <div class="vault-view-toggle" style="margin-left:auto;display:flex;gap:var(--sp-1)">
          <button type="button" class="btn btn--sm vault-toggle-btn vault-toggle-btn--active" onclick="this.classList.add('vault-toggle-btn--active');this.nextElementSibling.classList.remove('vault-toggle-btn--active');document.getElementById('vault-view-mode').style.display='';document.getElementById('vault-edit-mode').style.display='none'">View</button>
          <button type="button" class="btn btn--sm vault-toggle-btn" onclick="this.classList.add('vault-toggle-btn--active');this.previousElementSibling.classList.remove('vault-toggle-btn--active');document.getElementById('vault-edit-mode').style.display='';document.getElementById('vault-view-mode').style.display='none'">Edit</button>
        </div>
      </div>
      <div id="vault-view-mode" class="vault-view-content">
        ${
    contentText
      ? `<div class="assistant-text">${renderedContent}</div>`
      : '<div class="vault-empty">No content to display.</div>'
  }
      </div>
      <div id="vault-edit-mode" class="vault-edit-content" style="display:none">
        <form hx-put="/api/vault/${doc.id}" hx-target="#vault-editor-status" hx-swap="innerHTML">
          <div class="form-group" style="margin-bottom:var(--sp-3)">
            <label>Title</label>
            <input type="text" name="title" value="${escapeHtml(doc.title)}" />
          </div>
          <div class="form-group" style="margin-bottom:var(--sp-3)">
            <label>Tags</label>
            <input type="text" name="tags" value="${
    escapeHtml(doc.tags.join(", "))
  }" placeholder="comma-separated" />
            <p class="settings-note">Comma-separated. Clear the field to remove all tags.</p>
          </div>
          ${
    canEditContent
      ? `<div class="form-group">
            <label>Content</label>
            <textarea name="content" class="settings-textarea" rows="20">${
        escapeHtml(contentText)
      }</textarea>
          </div>`
      : ""
  }
          <div class="settings-editor-actions">
            <button type="submit" class="btn btn--primary">Save Changes</button>
            <a class="btn btn--ghost" hx-get="/fragments/settings/vault" hx-target="#chat" hx-swap="innerHTML">Cancel</a>
          </div>
          <div id="vault-editor-status" class="settings-editor-status"></div>
        </form>
      </div>
    </div>
  </div>
</div>`;
}

// =============================================================================
// Push Notification Routes
// =============================================================================

/**
 * POST /api/push/subscribe - Store a push subscription.
 * Expects JSON body: { endpoint: string, keys: { p256dh: string, auth: string } }
 */
export async function handlePushSubscribe(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as {
      endpoint?: string;
      keys?: { p256dh: string; auth: string };
    };

    if (!body.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
      return new Response(
        JSON.stringify({
          error:
            "Invalid subscription: endpoint and keys (p256dh, auth) are required",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const db = ctx.db.getRawDb();
    const keysJson = JSON.stringify(body.keys);
    saveSubscription(db, body.endpoint, keysJson);

    console.log(
      `[Push] Subscription stored: ${body.endpoint.substring(0, 60)}...`,
    );

    // Return VAPID public key so client can verify
    const vapidKeys = await loadOrGenerateKeys(ctx.dataRoot);

    return new Response(
      JSON.stringify({ success: true, publicKey: vapidKeys.publicKey }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error(
      "[Push] Subscribe error:",
      error instanceof Error ? error.message : String(error),
    );
    return new Response(
      JSON.stringify({ error: "Failed to store subscription" }),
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
 * POST /api/push/unsubscribe - Remove a push subscription.
 * Expects JSON body: { endpoint: string }
 */
export async function handlePushUnsubscribe(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { endpoint?: string };

    if (!body.endpoint) {
      return new Response(
        JSON.stringify({ error: "endpoint is required" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const db = ctx.db.getRawDb();
    deletePushSubscription(db, body.endpoint);

    console.log(
      `[Push] Subscription removed: ${body.endpoint.substring(0, 60)}...`,
    );

    return new Response(
      JSON.stringify({ success: true }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error(
      "[Push] Unsubscribe error:",
      error instanceof Error ? error.message : String(error),
    );
    return new Response(
      JSON.stringify({ error: "Failed to remove subscription" }),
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
 * GET /api/push/vapid-key - Return the VAPID public key.
 * The client needs this to call pushManager.subscribe().
 */
export async function handlePushVapidKey(
  ctx: RouteContext,
): Promise<Response> {
  try {
    const vapidKeys = await loadOrGenerateKeys(ctx.dataRoot);
    return new Response(
      JSON.stringify({ publicKey: vapidKeys.publicKey }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error(
      "[Push] VAPID key error:",
      error instanceof Error ? error.message : String(error),
    );
    return new Response(
      JSON.stringify({ error: "Failed to get VAPID key" }),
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

// =============================================================================
// Desktop Notification Routes
// =============================================================================

/**
 * GET /api/notifications/settings — notification toggle state.
 */
export async function handleGetNotificationSettings(
  ctx: RouteContext,
): Promise<Response> {
  const settings = await loadNotificationSettings(ctx.dataRoot);
  return new Response(JSON.stringify(settings), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * POST /api/notifications/settings — persist { enabled, showPreview }.
 */
export async function handleSaveNotificationSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as {
      enabled?: boolean;
      showPreview?: boolean;
    };
    const settings = await loadNotificationSettings(ctx.dataRoot);
    if (typeof body.enabled === "boolean") settings.enabled = body.enabled;
    if (typeof body.showPreview === "boolean") {
      settings.showPreview = body.showPreview;
    }
    await saveNotificationSettings(ctx.dataRoot, settings);
    return new Response(JSON.stringify({ success: true, ...settings }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error(
      "[Notifications] Settings save error:",
      error instanceof Error ? error.message : String(error),
    );
    return new Response(
      JSON.stringify({ error: "Failed to save notification settings" }),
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
 * POST /api/notifications/test — push a test notification through the full
 * Web Push chain and report what happened.
 */
export async function handleNotificationTest(
  ctx: RouteContext,
): Promise<Response> {
  const result = await sendTestNotification(
    ctx.dataRoot,
    ctx.db.getRawDb(),
  );
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

// =============================================================================
// Entity Core Routes
// =============================================================================

/**
 * Handle GET /fragments/settings/entity-core — Entity Core hub with tab navigation.
 */
export function handleEntityCoreFragment(_ctx: RouteContext): Response {
  const html = renderEntityCoreHub();
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/entity-core/overview — Overview tab.
 */
export async function handleEntityCoreOverview(
  ctx: RouteContext,
): Promise<Response> {
  const connected = ctx.mcpClient?.isAlive() ?? false;

  let stats = null;
  let pendingIdentity = 0;
  let lastSyncTime = null;
  let extraction = null;

  if (connected && ctx.mcpClient) {
    [stats, extraction] = await Promise.all([
      ctx.mcpClient.getGraphStats(),
      ctx.mcpClient.getExtractionHealth(),
    ]);
    const pending = ctx.mcpClient.getPendingCount();
    pendingIdentity = pending.identity;
    lastSyncTime = ctx.mcpClient.getLastSyncTime();
  }

  const data: EntityCoreOverviewData = {
    connected,
    stats,
    pendingIdentity,
    lastSyncTime,
    extraction,
  };

  const html = renderEntityCoreOverview(data);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/entity-core/llm — LLM settings tab.
 */
export function handleEntityCoreLLM(ctx: RouteContext): Response {
  const settings = ctx.getEntityCoreLLMSettings();
  const activeProfile = ctx.getActiveLLMProfile();

  const data: import("./templates.ts").EntityCoreLLMData = {
    settings,
    resolved: {
      model: settings.model || activeProfile?.model || "",
      temperature: settings.temperature ?? 0.3,
      maxTokens: settings.maxTokens ?? 8000,
      profileName: activeProfile?.name || null,
    },
  };

  const html = renderEntityCoreLLM(data);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/entity-core/embeddings — Embedding
 * override tab. Shows Psycheros's active model as the inherited default
 * and lets the user override with a same-dimension alternative.
 */
export function handleEntityCoreEmbeddingsTab(ctx: RouteContext): Response {
  const settings = ctx.getEntityCoreEmbeddingSettings();
  const psycheros = ctx.getEmbeddingSettings();
  const resolved = resolveEntityCoreEmbeddingConfig(psycheros, settings);
  const html = renderEntityCoreEmbeddings({
    settings,
    psycherosActiveRepoId: psycheros.modelRepoId,
    resolved,
  });
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/entity-core/graph — Knowledge Graph tab.
 */
export async function handleEntityCoreGraph(
  ctx: RouteContext,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      `<div class="error">Knowledge Graph requires entity-core connection.</div>`,
      {
        status: 503,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  const stats = await ctx.mcpClient.getGraphStats();
  const html = renderEntityCoreGraph(stats);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/entity-core/maintenance — Maintenance tab.
 */
export function handleEntityCoreMaintenance(ctx: RouteContext): Response {
  const mcpAvailable = !!ctx.mcpClient;
  const html = renderEntityCoreMaintenance(mcpAvailable);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/settings/entity-core/snapshots — Snapshots tab.
 */
export async function handleEntityCoreSnapshots(
  ctx: RouteContext,
): Promise<Response> {
  let snapshots: Array<{
    id: string;
    category: string;
    filename: string;
    timestamp: string;
    date: string;
    reason: string;
    source?: string;
  }> = [];

  // Try entity-core snapshots first
  if (ctx.mcpClient) {
    const result = await ctx.mcpClient.listSnapshots();
    snapshots = result.snapshots ?? [];
  }

  // Fall back to local snapshots if entity-core has none
  if (snapshots.length === 0) {
    const manager = new IdentityFileManager(
      ctx.mcpClient ?? null,
      ctx.dataRoot,
    );
    const localSnapshots = await manager.listSnapshots();
    snapshots = localSnapshots.map((s) => ({
      id: s.path, // Use filesystem path as ID for local snapshots
      category: s.category,
      filename: s.filename,
      timestamp: s.date, // Only have date, not full timestamp
      date: s.date,
      reason: "local",
      source: "local",
    }));
  }

  const html = renderEntityCoreSnapshots(snapshots);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * Handle GET /fragments/entity-core/snapshots/:id — Snapshot preview.
 */
export async function handleEntityCoreSnapshotPreview(
  ctx: RouteContext,
  snapshotId: string,
): Promise<Response> {
  const decodedId = decodeURIComponent(snapshotId);

  // Local snapshot: ID is a filesystem path
  if (decodedId.startsWith("/")) {
    try {
      const content = await Deno.readTextFile(decodedId);

      // Parse metadata from snapshot header
      const lines = content.split("\n");
      let category = "self";
      let filename = "unknown";
      for (const line of lines.slice(0, 10)) {
        const catMatch = line.match(/^# Snapshot: (.+)\/(.+)$/);
        if (catMatch) {
          category = catMatch[1];
          filename = catMatch[2];
        }
      }

      const html = renderEntityCoreSnapshotPreview(
        category,
        filename,
        content,
        snapshotId,
      );
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    } catch {
      return new Response(
        `<div class="error">Local snapshot not found.</div>`,
        {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        },
      );
    }
  }

  // Entity-core snapshot
  if (!ctx.mcpClient) {
    return new Response(
      `<div class="error">Snapshots require entity-core connection.</div>`,
      {
        status: 503,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  const result = await ctx.mcpClient.getSnapshotContent(decodedId);
  if (!result.success || !result.content) {
    return new Response(
      `<div class="error">${
        escapeHtml(result.error || "Snapshot not found")
      }</div>`,
      {
        status: 404,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  // Parse metadata from snapshot header
  const lines = result.content.split("\n");
  let category = "self";
  let filename = "unknown";
  for (const line of lines.slice(0, 10)) {
    const catMatch = line.match(/^# Snapshot: (.+)\/(.+)$/);
    if (catMatch) {
      category = catMatch[1];
      filename = catMatch[2];
    }
  }

  const html = renderEntityCoreSnapshotPreview(
    category,
    filename,
    result.content,
    snapshotId,
  );
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

// NOTE: Memory Consolidation removed from UI — it now runs automatically on
// startup. Route handler preserved below in case manual triggering is ever
// needed again.
//
// /**
//  * Handle POST /api/entity-core/consolidation/run — Run consolidation from Entity Core context.
//  */
// let ecConsolidationRunning = false;
//
// export function handleEntityCoreConsolidationRun(ctx: RouteContext): Response {
//   if (!ctx.mcpClient) {
//     return new Response(
//       renderSaveError("Consolidation requires MCP connection to entity-core"),
//       {
//         status: 400,
//         headers: { "Content-Type": "text/html; charset=utf-8" },
//       },
//     );
//   }
//
//   if (ecConsolidationRunning) {
//     return new Response(renderSaveError("Consolidation is already running"), {
//       status: 409,
//       headers: { "Content-Type": "text/html; charset=utf-8" },
//     });
//   }
//
//   ecConsolidationRunning = true;
//
//   const html = renderECConsolidationRunning();
//   const response = new Response(html, {
//     headers: { "Content-Type": "text/html; charset=utf-8" },
//   });
//
//   // Fire consolidation in background
//   const mcpClient = ctx.mcpClient;
//   mcpClient.consolidateMemories({ all: true })
//     .then((result) => {
//       const displayResults = result.consolidations.map((c) => ({
//         granularity: c.granularity,
//         success: c.success,
//         error: c.error,
//       }));
//
//       const html = renderECConsolidationComplete(displayResults);
//       getBroadcaster().broadcastUpdate({
//         target: "#ec-consolidation-content",
//         html,
//         swap: "outerHTML",
//       }, null);
//     })
//     .catch((error) => {
//       console.error("[Routes] EC consolidation failed:", error);
//       const html = renderECConsolidationComplete([
//         {
//           granularity: "consolidation",
//           success: false,
//           error: error instanceof Error ? error.message : String(error),
//         },
//       ]);
//       getBroadcaster().broadcastUpdate({
//         target: "#ec-consolidation-content",
//         html,
//         swap: "outerHTML",
//       }, null);
//     })
//     .finally(() => {
//       ecConsolidationRunning = false;
//     });
//
//   return response;
// }

let ecPurgeRunning = false;

export function handleEntityCoreEmbeddingPurge(ctx: RouteContext): Response {
  if (!ctx.mcpClient) {
    return new Response(
      renderSaveError("Purge requires MCP connection to entity-core"),
      {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  if (ecPurgeRunning) {
    return new Response(renderSaveError("Purge is already running"), {
      status: 409,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  ecPurgeRunning = true;

  const html = renderECEmbeddingPurgeRunning();
  const response = new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

  const mcpClient = ctx.mcpClient;
  mcpClient.purgeEmbeddings()
    .then((result) => {
      const html = renderECEmbeddingPurgeComplete({
        purged: result.purged,
        remaining: result.remaining,
        message: result.message,
      });
      getBroadcaster().broadcastUpdate({
        target: "#ec-purge-content",
        html,
        swap: "outerHTML",
      }, null);
    })
    .catch((error) => {
      console.error("[Routes] EC embedding purge failed:", error);
      const html = renderECEmbeddingPurgeComplete({
        purged: 0,
        remaining: 0,
        message: error instanceof Error ? error.message : String(error),
      });
      getBroadcaster().broadcastUpdate({
        target: "#ec-purge-content",
        html,
        swap: "outerHTML",
      }, null);
    })
    .finally(() => {
      ecPurgeRunning = false;
    });

  return response;
}

let ecRebuildRunning = false;

export function handleEntityCoreEmbeddingRebuild(ctx: RouteContext): Response {
  if (!ctx.mcpClient) {
    return new Response(
      renderSaveError("Rebuild requires MCP connection to entity-core"),
      {
        status: 400,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  if (ecRebuildRunning) {
    return new Response(renderSaveError("Rebuild is already running"), {
      status: 409,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  ecRebuildRunning = true;

  const html = renderECEmbeddingRebuildRunning();
  const response = new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

  const mcpClient = ctx.mcpClient;
  mcpClient.rebuildEmbeddings()
    .then((result) => {
      const html = renderECEmbeddingRebuildComplete({
        rebuilt: result.rebuilt,
        failed: result.failed,
        total: result.total,
        message: result.message,
      });
      getBroadcaster().broadcastUpdate({
        target: "#ec-rebuild-content",
        html,
        swap: "outerHTML",
      }, null);
    })
    .catch((error) => {
      console.error("[Routes] EC embedding rebuild failed:", error);
      const html = renderECEmbeddingRebuildComplete({
        rebuilt: 0,
        failed: 0,
        total: 0,
        message: error instanceof Error ? error.message : String(error),
      });
      getBroadcaster().broadcastUpdate({
        target: "#ec-rebuild-content",
        html,
        swap: "outerHTML",
      }, null);
    })
    .finally(() => {
      ecRebuildRunning = false;
    });

  return response;
}

/**
 * Handle POST /api/entity-core/sync — Manual sync (pull then push).
 */
export async function handleEntityCoreSync(
  ctx: RouteContext,
): Promise<Response> {
  if (!ctx.mcpClient) {
    return new Response(
      JSON.stringify({ success: false, error: "MCP not connected" }),
      {
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  try {
    // Pull canonical identity; pending pushes ride the scheduler queue.
    await ctx.mcpClient.pull();
    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }),
      {
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}

/**
 * Handle POST /api/entity-core/actions/embed-memories — Run embed-existing-memories script.
 */
export async function handleEmbedMemories(
  _ctx: RouteContext,
  body: Record<string, unknown>,
): Promise<Response> {
  const dryRun = body.dryRun === true;
  const verbose = body.verbose === true;

  const entityCoreRoot = Deno.env.get("PSYCHEROS_ENTITY_CORE_PATH") ||
    join(_ctx.projectRoot, "..", "entity-core");

  const profileSettings = _ctx.getLLMProfileSettings();
  const activeProfile = getActiveProfile(profileSettings);

  const args = [
    "run",
    "-A",
    `${entityCoreRoot}/scripts/embed-existing-memories.ts`,
  ];
  if (dryRun) args.push("--dry-run");
  if (verbose) args.push("--verbose");

  try {
    const cmd = new Deno.Command("deno", {
      args,
      env: {
        ...Deno.env.toObject(),
        ENTITY_CORE_DATA_DIR: Deno.env.get("PSYCHEROS_ENTITY_CORE_DATA_DIR") ||
          `${entityCoreRoot}/data`,
        ENTITY_CORE_LLM_API_KEY: Deno.env.get("ENTITY_CORE_LLM_API_KEY") ||
          activeProfile?.apiKey || Deno.env.get("ZAI_API_KEY") || "",
        ENTITY_CORE_LLM_BASE_URL: Deno.env.get("ENTITY_CORE_LLM_BASE_URL") ||
          activeProfile?.baseUrl || Deno.env.get("ZAI_BASE_URL") || "",
        ENTITY_CORE_LLM_MODEL: Deno.env.get("ENTITY_CORE_LLM_MODEL") ||
          activeProfile?.model || Deno.env.get("ZAI_MODEL") || "",
        ZAI_API_KEY: Deno.env.get("ZAI_API_KEY") || "",
        ZAI_BASE_URL: Deno.env.get("ZAI_BASE_URL") || "",
        ZAI_MODEL: Deno.env.get("ZAI_MODEL") || "",
      },
      stdout: "piped",
      stderr: "piped",
    });

    const process = cmd.spawn();
    const [stdout, stderr] = await Promise.all([
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ]);
    const status = await process.status;

    const output = stdout + (stderr ? `\n--- stderr ---\n${stderr}` : "");
    const success = status.success;

    return new Response(
      JSON.stringify({ success, exitCode: status.code, output }),
      {
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        exitCode: -1,
        output: `Failed to spawn script: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }
}

// =============================================================================
// Gallery API Routes
// =============================================================================

export interface GalleryImage {
  /** Thumb filename (`<uuid>_full.webp` / `leaf.jpg.webp`). */
  filename: string;
  /** Display URL — resolves through the serving chain (full, else thumb). */
  url: string;
  createdAt: string;
  /** True when the full-size file is absent (purged / moved library). */
  purged: boolean;
  /** Full-size bytes (0 when purged). */
  size: number;
  prompt?: string;
  generator?: string;
  description?: string;
}

export interface GallerySection {
  images: GalleryImage[];
  count: number;
  /** Bytes of the section's full-size library dir. */
  usageBytes: number;
}

export interface GalleryResult {
  generated: GallerySection;
  uploads: GallerySection;
  /** The RESOLVED library root (verify results; never pre-filled into
   * the settings input — absolute paths with home dirs don't belong in
   * screenshots). */
  libraryPath: string;
  /** The CONFIGURED path, null when the library sits at the default
   * location — the settings input shows this, empty when null. */
  libraryPathConfigured: string | null;
  /** "kept" unless a container would discard the wanted location, in which
   * case the library sits under `.psycheros` (image-library/persistence.ts). */
  libraryReason: LibraryLocationReason;
}

/**
 * The GALLERY reads THUMBS as the source of truth (light side) — entries
 * survive fulls being purged or living in a decoupled external library.
 * Metadata (prompt/generator/dates) cross-references the messages table.
 * design: docs/design/image-library.md.
 */
const GALLERY_CACHE_TTL_MS = 60_000;

interface GalleryCacheEntry {
  genThumbsMtime: number | null;
  upThumbsMtime: number | null;
  generatedAt: number;
  result: GalleryResult;
}

let galleryCache: GalleryCacheEntry | null = null;

interface GenMetaEntry {
  createdAt: string;
  prompt?: string;
  generator?: string;
  description?: string;
}

/**
 * Parse generated-image metadata from a single message row — checks the new
 * `metadata` JSON sidecar first, then the legacy `[IMAGE:{...}]` marker.
 */
function extractGenMeta(
  content: string,
  metadataJson: string | null,
): Omit<GenMetaEntry, "createdAt"> {
  if (metadataJson) {
    try {
      const meta = JSON.parse(metadataJson) as {
        image?: {
          prompt?: string;
          generatorName?: string;
          description?: string;
        };
      };
      if (meta.image) {
        return {
          prompt: typeof meta.image.prompt === "string"
            ? meta.image.prompt
            : undefined,
          generator: typeof meta.image.generatorName === "string"
            ? meta.image.generatorName
            : undefined,
          description: typeof meta.image.description === "string"
            ? meta.image.description
            : undefined,
        };
      }
    } catch {
      // fall through to legacy marker
    }
  }
  const match = content.match(/\[IMAGE:\s*(\{.*?\})\]/);
  if (match) {
    try {
      const meta = JSON.parse(match[1]);
      return {
        prompt: typeof meta.prompt === "string" ? meta.prompt : undefined,
        generator: typeof meta.generator === "string"
          ? meta.generator
          : undefined,
        description: typeof meta.description === "string"
          ? meta.description
          : undefined,
      };
    } catch {
      // ignore malformed
    }
  }
  return {};
}

/**
 * Build filename → metadata map from message rows. First row (ASC order) wins
 * per filename, preserving the previous `LIMIT 1 ORDER BY created_at ASC`
 * semantics.
 */
function buildGenMetaMap(
  rows: Array<{ content: string; created_at: string; metadata: string | null }>,
): Map<string, GenMetaEntry> {
  const map = new Map<string, GenMetaEntry>();
  const re = /\/generated-images\/([^\s"'\]\]>]+)/g;
  for (const row of rows) {
    const meta = extractGenMeta(row.content, row.metadata);
    const entry: GenMetaEntry = { createdAt: row.created_at, ...meta };
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(row.content)) !== null) {
      if (!map.has(m[1])) map.set(m[1], entry);
    }
  }
  return map;
}

function buildAttDateMap(
  rows: Array<{ content: string; created_at: string }>,
): Map<string, string> {
  const map = new Map<string, string>();
  const re = /\/chat-attachments\/([^\s"'\]\]>]+)/g;
  for (const row of rows) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(row.content)) !== null) {
      if (!map.has(m[1])) map.set(m[1], row.created_at);
    }
  }
  return map;
}

async function dirMtime(path: string): Promise<number | null> {
  try {
    return (await Deno.stat(path)).mtime?.getTime() ?? null;
  } catch {
    return null;
  }
}

async function buildGalleryIndex(
  ctx: RouteContext,
  genThumbsMtime: number | null,
  upThumbsMtime: number | null,
): Promise<GalleryCacheEntry> {
  const libSettings = await loadImageLibrarySettings(ctx.dataRoot);
  const genThumbsDir = thumbsDir(ctx.dataRoot, "generated");
  const upThumbsDir = thumbsDir(ctx.dataRoot, "uploads");

  // Metadata cross-reference, keyed by stem so legacy (`uuid.png`) and
  // current (`uuid_full.png`) message references both match a thumb.
  const genRows = ctx.db.getRawDb()
    .prepare(
      `SELECT content, created_at, metadata FROM messages
       WHERE content LIKE '%/generated-images/%'
       ORDER BY created_at ASC`,
    )
    .all<{ content: string; created_at: string; metadata: string | null }>();
  const genMeta = new Map(
    [...buildGenMetaMap(genRows)].map(([k, v]) => [
      k.replace(/\.[^.]+$/, "").replace(/_full$/, ""),
      v,
    ]),
  );

  const attRows = ctx.db.getRawDb()
    .prepare(
      `SELECT content, created_at FROM messages
       WHERE content LIKE '%/chat-attachments/%'
       ORDER BY created_at ASC`,
    )
    .all<{ content: string; created_at: string }>();
  const attMeta = buildAttDateMap(attRows);

  const generated: GalleryImage[] = [];
  const uploads: GalleryImage[] = [];
  // Fulls presence sets (purged badges + resolvable display URLs).
  const listFiles = async (dir: string): Promise<string[]> => {
    const names: string[] = [];
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (entry.isFile) names.push(entry.name);
      }
    } catch { /* absent */ }
    return names;
  };
  const [genFulls, upFulls] = await Promise.all([
    listFiles(generatedFullsDir(ctx.dataRoot, libSettings)),
    listFiles(uploadsFullsDir(ctx.dataRoot, libSettings)),
  ]);
  const genFullByStem = new Map(
    genFulls.map((f) => [f.replace(/\.[^.]+$/, "").replace(/_full$/, ""), f]),
  );
  const upFullByName = new Set(upFulls);

  // The index is the UNION of thumbs and fulls — most legacy images have
  // no thumb yet (they were lazy), and purged uploads have no full. A
  // listed-but-thumbless entry lazy-backfills its thumbnail on the
  // browser's first request (the thumb route generates from the full).
  const genSeen = new Set<string>();
  const pushGenerated = (stem: string, createdAt: string, size = 0) => {
    if (genSeen.has(stem)) return;
    genSeen.add(stem);
    const meta = genMeta.get(stem);
    const full = genFullByStem.get(stem);
    generated.push({
      filename: stem + "_full.webp",
      url: full
        ? `/generated-images/${full}`
        : `/generated-images/${stem}_full.webp`,
      createdAt: meta?.createdAt || createdAt,
      purged: !full,
      size,
      prompt: meta?.prompt,
      generator: meta?.generator,
      description: meta?.description,
    });
  };
  try {
    for await (const entry of Deno.readDir(genThumbsDir)) {
      if (!entry.isFile || !entry.name.endsWith(".webp")) continue;
      const stem = entry.name.replace(/\.webp$/, "").replace(/_full$/, "");
      let mtime = "";
      try {
        const stat = await Deno.stat(join(genThumbsDir, entry.name));
        mtime = stat.birthtime?.toISOString() || stat.mtime?.toISOString() ||
          "";
      } catch { /* raced */ }
      pushGenerated(stem, mtime);
    }
  } catch { /* dir absent */ }
  for (const [stem, full] of genFullByStem) {
    let mtime = "";
    let size = 0;
    try {
      const stat = await Deno.stat(
        join(generatedFullsDir(ctx.dataRoot, libSettings), full),
      );
      mtime = stat.birthtime?.toISOString() || stat.mtime?.toISOString() || "";
      size = stat.size;
    } catch { /* raced */ }
    pushGenerated(stem, mtime, size);
  }

  const upSeen = new Set<string>();
  const pushUpload = (fullName: string, createdAt: string, size = 0) => {
    if (upSeen.has(fullName)) return;
    upSeen.add(fullName);
    uploads.push({
      filename: fullName + ".webp",
      url: `/chat-attachments/${fullName}`,
      createdAt: attMeta.get(fullName) || createdAt,
      purged: !upFullByName.has(fullName),
      size,
    });
  };
  try {
    for await (const entry of Deno.readDir(upThumbsDir)) {
      if (!entry.isFile || !entry.name.endsWith(".webp")) continue;
      const fullName = entry.name.replace(/\.webp$/, "");
      let mtime = "";
      try {
        const stat = await Deno.stat(join(upThumbsDir, entry.name));
        mtime = stat.birthtime?.toISOString() || stat.mtime?.toISOString() ||
          "";
      } catch { /* raced */ }
      pushUpload(fullName, mtime);
    }
  } catch { /* dir absent */ }
  for (const fullName of upFullByName) {
    let mtime = "";
    let size = 0;
    try {
      const stat = await Deno.stat(
        join(uploadsFullsDir(ctx.dataRoot, libSettings), fullName),
      );
      mtime = stat.birthtime?.toISOString() || stat.mtime?.toISOString() || "";
      size = stat.size;
    } catch { /* raced */ }
    pushUpload(fullName, mtime, size);
  }

  generated.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  uploads.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const [generatedUsage, uploadsUsage] = await Promise.all([
    dirSizeBytes(generatedFullsDir(ctx.dataRoot, libSettings)),
    dirSizeBytes(uploadsFullsDir(ctx.dataRoot, libSettings)),
  ]);

  const result: GalleryResult = {
    generated: {
      images: generated,
      count: generated.length,
      usageBytes: generatedUsage,
    },
    uploads: {
      images: uploads,
      count: uploads.length,
      usageBytes: uploadsUsage,
    },
    libraryPath: libraryRoot(ctx.dataRoot, libSettings),
    libraryPathConfigured: libSettings.libraryPath,
    libraryReason: libraryLocation(ctx.dataRoot, libSettings).reason,
  };
  return {
    genThumbsMtime,
    upThumbsMtime,
    generatedAt: Date.now(),
    result,
  };
}

async function getCachedGalleryIndex(
  ctx: RouteContext,
): Promise<GalleryCacheEntry> {
  const genMtime = await dirMtime(thumbsDir(ctx.dataRoot, "generated"));
  const upMtime = await dirMtime(thumbsDir(ctx.dataRoot, "uploads"));

  if (
    galleryCache &&
    galleryCache.genThumbsMtime === genMtime &&
    galleryCache.upThumbsMtime === upMtime &&
    Date.now() - galleryCache.generatedAt < GALLERY_CACHE_TTL_MS
  ) {
    return galleryCache;
  }

  galleryCache = await buildGalleryIndex(ctx, genMtime, upMtime);
  return galleryCache;
}

/**
 * List gallery images from the thumbnail source of truth, cross-referencing
 * the messages table for metadata. Cached on thumbs-dir mtimes + TTL.
 */
async function scanGalleryImages(ctx: RouteContext): Promise<GalleryResult> {
  return (await getCachedGalleryIndex(ctx)).result;
}

/**
 * Handle GET /api/gallery/images - List gallery images (JSON API).
 */
export async function handleGalleryImages(
  ctx: RouteContext,
  _request: Request,
): Promise<Response> {
  try {
    const result = await scanGalleryImages(ctx);
    return new Response(JSON.stringify(result), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to list gallery images:", error);
    return new Response(
      JSON.stringify({ error: "Failed to list gallery images" }),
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
 * Handle POST /api/gallery/purge-uploads — delete ALL upload full-size
 * files (thumbnails survive on the light side; conversations degrade to
 * thumbnails). The gallery's Uploads section button.
 */
export async function handlePurgeUploadFulls(
  ctx: RouteContext,
): Promise<Response> {
  try {
    const libSettings = await loadImageLibrarySettings(ctx.dataRoot);
    const dir = uploadsFullsDir(ctx.dataRoot, libSettings);
    let purged = 0;
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (!entry.isFile) continue;
        try {
          await Deno.remove(join(dir, entry.name));
          purged++;
        } catch { /* raced */ }
      }
    } catch { /* dir absent */ }
    galleryCache = null; // purge badges must refresh
    console.log(`[Gallery] purged ${purged} upload full(s)`);
    return new Response(JSON.stringify({ success: true, purged }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error("[Routes] Failed to purge upload fulls:", error);
    return new Response(
      JSON.stringify({ error: "Failed to purge upload fulls" }),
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
 * Handle GET /api/image-library-settings — the library path, purge window,
 * and a disk-usage summary.
 */
export async function handleGetImageLibrarySettings(
  ctx: RouteContext,
): Promise<Response> {
  const settings = await loadImageLibrarySettings(ctx.dataRoot);
  return new Response(
    JSON.stringify({
      settings,
      libraryPath: libraryRoot(ctx.dataRoot, settings),
    }),
    { headers: { "Content-Type": "application/json" } },
  );
}

/**
 * Handle POST /api/image-library-settings — save the library path / purge
 * window. The library path only affects where NEW fulls land and where
 * resolution looks — existing files don't move (the operator moves them,
 * then points the setting; Verify confirms).
 */
export async function handleSaveImageLibrarySettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as {
      libraryPath?: string | null;
      uploadPurgeDays?: number;
    };
    const settings = await loadImageLibrarySettings(ctx.dataRoot);
    if (body.libraryPath !== undefined) {
      settings.libraryPath =
        typeof body.libraryPath === "string" && body.libraryPath.trim()
          ? body.libraryPath.trim()
          : null;
    }
    const wanted = decideLibraryLocation(
      ctx.dataRoot,
      settings.libraryPath,
      readMountTable(),
    );
    if (wanted.reason === "configured-not-kept") {
      throw new Error(
        "That folder is not kept by this container, so images saved there would be lost on a rebuild. Choose a folder on a mounted drive, or leave it blank.",
      );
    }
    if (typeof body.uploadPurgeDays === "number" && body.uploadPurgeDays >= 0) {
      settings.uploadPurgeDays = Math.floor(body.uploadPurgeDays);
    }
    await saveImageLibrarySettings(ctx.dataRoot, settings);
    galleryCache = null;
    return new Response(JSON.stringify({ success: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }
}

/**
 * Handle POST /api/image-library/verify — pair every thumbnail against a
 * resolvable full ("N of M found; K thumbnail-only"). The re-couple check.
 */
export async function handleVerifyImageLibrary(
  ctx: RouteContext,
): Promise<Response> {
  const settings = await loadImageLibrarySettings(ctx.dataRoot);
  const result = await verifyLibrary(ctx.dataRoot, settings);
  return new Response(
    JSON.stringify({
      ...result,
      libraryPath: libraryRoot(ctx.dataRoot, settings),
    }),
    { headers: { "Content-Type": "application/json" } },
  );
}

/**
 * Handle GET /api/entity-core-llm-settings — Get entity-core LLM settings.
 * Returns both the saved overrides and the resolved values (after applying active profile defaults).
 */
export function handleGetEntityCoreLLMSettings(ctx: RouteContext): Response {
  const settings = ctx.getEntityCoreLLMSettings();
  const activeProfile = ctx.getActiveLLMProfile();

  const resolved = {
    model: settings.model || activeProfile?.model || "",
    temperature: settings.temperature ?? 0.3,
    maxTokens: settings.maxTokens ?? 8000,
    profileName: activeProfile?.name || null,
  };

  return new Response(
    JSON.stringify({ settings, resolved }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Handle POST /api/entity-core-llm-settings — Save entity-core LLM settings and restart MCP.
 */
export async function handleSaveEntityCoreLLMSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<EntityCoreLLMSettings>;

    const updated: EntityCoreLLMSettings = {};

    if (body.model !== undefined && body.model !== "") {
      updated.model = body.model;
    }

    if (body.temperature !== undefined && body.temperature !== null) {
      updated.temperature = typeof body.temperature === "string"
        ? parseFloat(body.temperature)
        : body.temperature;
    }

    if (body.maxTokens !== undefined && body.maxTokens !== null) {
      updated.maxTokens = typeof body.maxTokens === "string"
        ? parseInt(body.maxTokens, 10)
        : body.maxTokens;
    }

    await ctx.updateEntityCoreLLMSettings(updated);

    const activeProfile = ctx.getActiveLLMProfile();
    const resolved = {
      model: updated.model || activeProfile?.model || "",
      temperature: updated.temperature ?? 0.3,
      maxTokens: updated.maxTokens ?? 8000,
      profileName: activeProfile?.name || null,
    };

    return new Response(
      JSON.stringify({ success: true, settings: updated, resolved }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to save entity-core LLM settings:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save entity-core LLM settings" }),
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

// =============================================================================
// Embedding Settings API Routes
// =============================================================================

/**
 * Handle GET /api/embedding-settings — return active settings + presets +
 * downloaded status. The UI uses this to render the picker.
 */
export async function handleGetEmbeddingSettings(
  ctx: RouteContext,
): Promise<Response> {
  const settings = ctx.getEmbeddingSettings();
  const downloadedRepoIds = await collectDownloadedRepoIds(
    ctx,
    settings.modelRepoId,
  );
  const actualDimension = readActiveDimension(ctx.db.getRawDb());

  return new Response(
    JSON.stringify({
      settings,
      presets: EMBEDDING_PRESETS,
      downloadedRepoIds,
      resolvedDimension: resolveDimension(settings),
      actualDimension,
      activeModelRepoId: settings.modelRepoId,
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Handle POST /api/embedding-settings — validate and persist new settings.
 * Returns `reembedRequired: true` when the change requires re-embedding; the
 * UI then prompts the user to confirm before hitting /confirm-reembed.
 *
 * This endpoint does NOT itself trigger the re-embed — that gives the user
 * a chance to back out.
 */
export async function handleSaveEmbeddingSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<
      EmbeddingSettings & { chunkParams?: Partial<ChunkParams> }
    >;

    const current = ctx.getEmbeddingSettings();
    const next: EmbeddingSettings = {
      modelRepoId: typeof body.modelRepoId === "string" && body.modelRepoId
        ? body.modelRepoId
        : current.modelRepoId,
      chunkParams: body.chunkParams
        ? {
          ...current.chunkParams,
          ...stripUndefinedChunk(body.chunkParams),
        }
        : { ...current.chunkParams },
    };

    const reembedRequired = await ctx.updateEmbeddingSettings(next);
    const plan = reembedRequired
      ? {
        modelChanged: current.modelRepoId !== next.modelRepoId,
        dimensionChanged: resolveDimension(current) !==
          resolveDimension(next),
        chunkChanged: !chunkParamsShallowEqual(
          current.chunkParams,
          next.chunkParams,
        ),
      }
      : undefined;

    return new Response(
      JSON.stringify({
        success: true,
        settings: next,
        reembedRequired,
        reembed: plan,
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to save embedding settings:", error);
    return new Response(
      JSON.stringify({ error: "Failed to save embedding settings" }),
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
 * Handle POST /api/embedding-settings/confirm-reembed — kick off the
 * orchestrator. The request returns immediately with a reembedId; progress
 * is streamed via /reembed-status (SSE).
 */
export async function handleConfirmReembed(
  ctx: RouteContext,
): Promise<Response> {
  if (!ctx.startReembed) {
    return new Response(
      JSON.stringify({ error: "Re-embed orchestrator is not wired" }),
      {
        status: 501,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
  try {
    // The caller is expected to have already POSTed the new settings to
    // /api/embedding-settings, which persisted them. Read them back so the
    // orchestrator uses the just-saved values.
    const next = ctx.getEmbeddingSettings();
    const reembedId = await ctx.startReembed(next);
    return new Response(
      JSON.stringify({ success: true, reembedId }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return new Response(
      JSON.stringify({ error: message }),
      {
        status: 409,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
}

/**
 * Handle GET /api/embedding-settings/reembed-status — SSE stream of
 * orchestrator progress updates. Closes when phase reaches "complete" or
 * "error".
 */
export function handleReembedStatusSSE(ctx: RouteContext): Response {
  if (!ctx.subscribeReembed) {
    return new Response(
      JSON.stringify({ error: "Re-embed orchestrator is not wired" }),
      {
        status: 501,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      const unsubscribe = ctx.subscribeReembed!((snapshot) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(snapshot)}\n\n`),
          );
        } catch {
          // controller may already be closed — unsubscribe below.
          unsubscribe();
        }
        if (snapshot.phase === "complete" || snapshot.phase === "error") {
          try {
            controller.close();
          } catch {
            // already closed — fine
          }
          unsubscribe();
        }
      });
    },
    cancel() {
      // Consumer disconnected — nothing to do here because the start()
      // closure auto-unsubscribes on terminal phases. For non-terminal
      // disconnects, the listener stays registered but the next event
      // will hit the try/catch above and clean up.
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/embedding-settings/download — start a model download.
 * Body: `{ repoId: string }`. Returns immediately; progress via SSE.
 */
export async function handleStartEmbeddingDownload(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { repoId?: string };
    if (!body.repoId) {
      return new Response(
        JSON.stringify({ error: "repoId is required" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
    const mgr = getDownloadManager(ctx.getDataRoot());
    mgr.download(body.repoId).catch((err) => {
      console.error(
        `[Routes] Background download failed for ${body.repoId}:`,
        err,
      );
    });
    return new Response(
      JSON.stringify({ success: true, repoId: body.repoId }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to start embedding download:", error);
    return new Response(
      JSON.stringify({ error: "Failed to start download" }),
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
 * Handle GET /api/embedding-settings/download-status — SSE stream of
 * download progress events for a specific repoId (query param).
 */
export function handleEmbeddingDownloadStatusSSE(
  ctx: RouteContext,
  url: URL,
): Response {
  const repoId = url.searchParams.get("repoId");
  if (!repoId) {
    return new Response(
      JSON.stringify({ error: "repoId query param is required" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
  const mgr = getDownloadManager(ctx.getDataRoot());
  let unsubscribe: (() => void) | null = null;
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (status: DownloadStatus) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(status)}\n\n`),
          );
        } catch {
          if (unsubscribe) unsubscribe();
          return;
        }
        if (status.state === "ready" || status.state === "error") {
          try {
            controller.close();
          } catch {
            // already closed
          }
          if (unsubscribe) unsubscribe();
        }
      };
      // Push current status immediately so the UI doesn't have to wait for
      // the first event.
      send(mgr.getStatus(repoId));
      unsubscribe = mgr.onProgress((event) => {
        if (event.repoId === repoId) send(event.status);
      });
    },
    cancel() {
      // Consumer disconnected.
      if (unsubscribe) unsubscribe();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/**
 * Handle POST /api/embedding-settings/probe-dimension — fetch the dimension
 * of a custom (non-preset) HuggingFace repo by reading its config.json.
 * Body: `{ repoId: string }`.
 */
export async function handleProbeDimension(
  _ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { repoId?: string };
    if (!body.repoId) {
      return new Response(
        JSON.stringify({ error: "repoId is required" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
    // Check preset list first — saves a network call.
    const preset = EMBEDDING_PRESETS.find((p) => p.repoId === body.repoId);
    if (preset) {
      return new Response(
        JSON.stringify({
          dimension: preset.dimension,
          maxContextTokens: preset.maxContextTokens,
          recommendedChunkTargetChars: preset.recommendedChunkTargetChars,
        }),
        {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
    const cfg = await fetchHuggingFaceModelConfig(body.repoId);
    // Derive a recommended chunk target from the probed context length.
    // ~4 chars/token heuristic, capped so we don't suggest enormous chunks
    // for models with very long context.
    const recommended = cfg.maxContextTokens !== null
      ? Math.min(cfg.maxContextTokens * 4, 8192)
      : null;
    return new Response(
      JSON.stringify({
        dimension: cfg.dimension,
        maxContextTokens: cfg.maxContextTokens,
        recommendedChunkTargetChars: recommended,
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to probe dimension:", error);
    return new Response(
      JSON.stringify({
        error: error instanceof Error
          ? error.message
          : "Failed to probe dimension",
      }),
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
 * Handle GET /api/entity-core/embedding-settings — return entity-core
 * overrides + resolved values (after applying Psycheros defaults).
 */
export function handleGetEntityCoreEmbeddingSettings(
  ctx: RouteContext,
): Response {
  const settings = ctx.getEntityCoreEmbeddingSettings();
  const psycheros = ctx.getEmbeddingSettings();
  const resolved = resolveEntityCoreEmbeddingConfig(psycheros, settings);
  return new Response(
    JSON.stringify({
      settings,
      resolved,
      inheritedFromPsycheros: {
        modelRepoId: settings.modelRepoId === undefined,
        chunkParams: settings.chunkParams ?? {},
      },
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/**
 * Handle POST /api/entity-core/embedding-settings — save entity-core
 * embedding overrides and restart MCP. Returns 400 if the resolved
 * dimension would diverge from Psycheros (cross-package graph search
 * requires matching dimensions).
 */
export async function handleSaveEntityCoreEmbeddingSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<EntityCoreEmbeddingSettings>;
    const updated: EntityCoreEmbeddingSettings = {};
    if (typeof body.modelRepoId === "string" && body.modelRepoId) {
      updated.modelRepoId = body.modelRepoId;
    }
    if (body.chunkParams && typeof body.chunkParams === "object") {
      const cp = stripUndefined(body.chunkParams);
      if (Object.keys(cp).length > 0) updated.chunkParams = cp;
    }

    await ctx.updateEntityCoreEmbeddingSettings(updated);
    const psycheros = ctx.getEmbeddingSettings();
    const resolved = resolveEntityCoreEmbeddingConfig(psycheros, updated);
    return new Response(
      JSON.stringify({ success: true, settings: updated, resolved }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isDimMismatch = message.includes("Dimension mismatch");
    return new Response(
      JSON.stringify({ error: message }),
      {
        status: isDimMismatch ? 400 : 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
}

// ---- Helpers ----

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

function stripUndefinedChunk(
  obj: Partial<ChunkParams>,
): Partial<ChunkParams> {
  const out: Partial<ChunkParams> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

function chunkParamsShallowEqual(
  a: ChunkParams,
  b: ChunkParams,
): boolean {
  return a.thresholdChars === b.thresholdChars &&
    a.targetChars === b.targetChars &&
    a.minChars === b.minChars &&
    a.maxChars === b.maxChars &&
    a.overlapChars === b.overlapChars;
}

/**
 * Build the list of repo IDs considered "downloaded" for UI rendering.
 *
 * The active model is ALWAYS included — the system loaded it successfully
 * on startup, so it must be available (whether via Xenova's on-disk cache
 * or in-memory). Other models are checked via the DownloadManager, which
 * probes the on-disk cache and tracks in-session downloads.
 */
async function collectDownloadedRepoIds(
  ctx: RouteContext,
  activeRepoId: string,
): Promise<string[]> {
  const downloaded: string[] = [];
  const mgr = getDownloadManager(ctx.getDataRoot());
  for (const preset of EMBEDDING_PRESETS) {
    if (preset.repoId === activeRepoId) {
      downloaded.push(preset.repoId);
      continue;
    }
    if (await mgr.isDownloaded(preset.repoId)) {
      downloaded.push(preset.repoId);
    }
  }
  // Active model is always considered downloaded (system loaded it at boot).
  if (
    activeRepoId &&
    !EMBEDDING_PRESETS.some((p) => p.repoId === activeRepoId) &&
    !downloaded.includes(activeRepoId)
  ) {
    downloaded.push(activeRepoId);
  }
  return downloaded;
}

/**
 * Fetch a HuggingFace model's hidden_size from its config.json. Throws on
 * any failure (404, parse error, network). The UI catches and shows an
 * "unknown dimension" message.
 */
async function fetchHuggingFaceModelConfig(
  repoId: string,
): Promise<{ dimension: number; maxContextTokens: number | null }> {
  const url = `https://huggingface.co/${repoId}/raw/main/config.json`;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`HuggingFace returned ${resp.status} for ${repoId}`);
  }
  const config = await resp.json() as {
    hidden_size?: number;
    dim?: number;
    max_position_embeddings?: number;
    n_positions?: number;
    config?: {
      hidden_size?: number;
      max_position_embeddings?: number;
      n_positions?: number;
    };
  };
  const dim = config.hidden_size ?? config.dim ?? config.config?.hidden_size;
  if (typeof dim !== "number" || dim <= 0) {
    throw new Error(`Could not determine dimension from ${repoId} config.json`);
  }
  const maxContextTokens = config.max_position_embeddings ??
    config.n_positions ?? config.config?.max_position_embeddings ??
    config.config?.n_positions ?? null;
  return { dimension: dim, maxContextTokens };
}

// =============================================================================
// Discord Gateway API Routes
// =============================================================================

export function handleGetDiscordStatus(ctx: RouteContext): Response {
  const gateway = ctx.getDiscordGateway();
  const settings = ctx.getDiscordSettings();
  const guilds = [...(gateway?.getGuilds().entries() ?? [])];
  const channels = [...(gateway?.getChannels().entries() ?? [])];

  // Group text channels (type 0) by guild
  const channelsByGuild = new Map<
    string,
    Array<{ id: string; name: string }>
  >();
  for (const [, ch] of channels) {
    if (ch.type === 0 && ch.guild_id) {
      const list = channelsByGuild.get(ch.guild_id) ?? [];
      list.push({ id: ch.id, name: ch.name });
      channelsByGuild.set(ch.guild_id, list);
    }
  }

  return new Response(
    JSON.stringify({
      connected: gateway?.isConnected() ?? false,
      enabled: settings.enabled,
      gatewayEnabled: settings.gatewayEnabled,
      showHubInSidebar: settings.showHubInSidebar !== false,
      botUserId: gateway?.getBotUserId() ?? null,
      botUsername: gateway?.getBotUsername() ?? null,
      guildCount: guilds.length,
      guilds: guilds.map(([id, g]) => ({
        id,
        name: g.name,
        memberCount: g.member_count,
        channels: channelsByGuild.get(id) ?? [],
      })),
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

export function handleGetDiscordGatewayConfig(ctx: RouteContext): Response {
  return new Response(
    JSON.stringify(ctx.getDiscordGatewayConfig()),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

export async function handleSaveDiscordGatewayConfig(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const config = await request.json() as DiscordGatewayConfig;
    await ctx.updateDiscordGatewayConfig(config);
    return new Response(
      JSON.stringify({ success: true }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (_error) {
    return new Response(
      JSON.stringify({ error: "Failed to save gateway config" }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
}

export async function handleRestartDiscordGateway(
  ctx: RouteContext,
): Promise<Response> {
  try {
    await ctx.restartDiscordGateway();
    return new Response(
      JSON.stringify({ success: true }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (_error) {
    return new Response(
      JSON.stringify({ error: "Failed to restart gateway" }),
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

export function handleGetDiscordConversations(ctx: RouteContext): Response {
  const conversations = ctx.db.listConversationsBySource("discord");
  return new Response(
    JSON.stringify(conversations),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

export function handleGetDmWhitelist(ctx: RouteContext): Response {
  const mapper = ctx.getDiscordConversationMapper();
  if (!mapper) {
    return new Response(
      JSON.stringify({ entries: [] }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
  const entries = mapper.getDmWhitelist();
  return new Response(
    JSON.stringify({ entries }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

export async function handleAddDmWhitelistEntry(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const mapper = ctx.getDiscordConversationMapper();
  const body = await request.json() as {
    userId: string;
    username: string;
    notes?: string;
  };
  if (!body.userId || !body.username) {
    return new Response(
      JSON.stringify({
        success: false,
        error: "userId and username are required",
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
  if (mapper) {
    mapper.addDmWhitelistEntry(body.userId, body.username, body.notes || "");
  }
  return new Response(
    JSON.stringify({ success: true }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

export async function handleRemoveDmWhitelistEntry(
  ctx: RouteContext,
  userId: string,
): Promise<Response> {
  const mapper = ctx.getDiscordConversationMapper();
  if (mapper) mapper.removeDmWhitelistEntry(userId);
  return new Response(
    JSON.stringify({ success: true }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

export async function handleUpdateDmWhitelistNotes(
  ctx: RouteContext,
  userId: string,
  request: Request,
): Promise<Response> {
  const mapper = ctx.getDiscordConversationMapper();
  const body = await request.json() as { username: string; notes: string };
  if (!body.username) {
    return new Response(
      JSON.stringify({ success: false, error: "username is required" }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
  if (mapper) {
    mapper.updateDmWhitelistEntry(userId, body.username, body.notes || "");
  }
  return new Response(
    JSON.stringify({ success: true }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

// =============================================================================
// Event Rules Routes
// =============================================================================

/** GET /api/event-rules — List all event rules. */
export function handleGetEventRules(ctx: RouteContext): Response {
  const engine = ctx.getEventRulesEngine?.();
  if (!engine) {
    return new Response(
      JSON.stringify({ error: "Event rules engine not available" }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response(
    JSON.stringify({ rules: engine.getRules() }),
    {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

/** POST /api/event-rules — Create a new event rule. */
export async function handleCreateEventRule(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<EventRule>;
    const engine = ctx.getEventRulesEngine?.();
    if (!engine) {
      return new Response(
        JSON.stringify({ error: "Event rules engine not available" }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }

    if (!body.condition || !body.action?.pulseId) {
      return new Response(
        JSON.stringify({
          error: "Rule must have a condition and pulse action",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    const config = await loadEventRules(ctx.dataRoot);
    const rule: EventRule = {
      id: crypto.randomUUID(),
      name: body.name ?? "Untitled Rule",
      enabled: body.enabled ?? true,
      condition: body.condition,
      action: body.action,
      cooldownMinutes: body.cooldownMinutes ?? 5,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    config.rules.push(rule);
    await saveEventRules(ctx.dataRoot, config);
    await engine.reload();

    return new Response(
      JSON.stringify({ success: true, rule }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to create event rule:", error);
    return new Response(
      JSON.stringify({ error: "Failed to create rule" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

/** PUT /api/event-rules/:id — Update an existing event rule. */
export async function handleUpdateEventRule(
  ctx: RouteContext,
  request: Request,
  id: string,
): Promise<Response> {
  try {
    const body = await request.json() as Partial<EventRule>;
    const engine = ctx.getEventRulesEngine?.();
    if (!engine) {
      return new Response(
        JSON.stringify({ error: "Event rules engine not available" }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }

    const config = await loadEventRules(ctx.dataRoot);
    const index = config.rules.findIndex((r) => r.id === id);
    if (index === -1) {
      return new Response(
        JSON.stringify({ error: "Rule not found" }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }

    const existing = config.rules[index];
    config.rules[index] = {
      ...existing,
      name: body.name ?? existing.name,
      enabled: body.enabled !== undefined ? body.enabled : existing.enabled,
      condition: body.condition ?? existing.condition,
      action: body.action ?? existing.action,
      cooldownMinutes: body.cooldownMinutes ?? existing.cooldownMinutes,
      updatedAt: new Date().toISOString(),
    };

    await saveEventRules(ctx.dataRoot, config);
    await engine.reload();

    return new Response(
      JSON.stringify({ success: true, rule: config.rules[index] }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to update event rule:", error);
    return new Response(
      JSON.stringify({ error: "Failed to update rule" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

/** DELETE /api/event-rules/:id — Delete an event rule. */
export async function handleDeleteEventRule(
  ctx: RouteContext,
  id: string,
): Promise<Response> {
  try {
    const engine = ctx.getEventRulesEngine?.();
    if (!engine) {
      return new Response(
        JSON.stringify({ error: "Event rules engine not available" }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }

    const config = await loadEventRules(ctx.dataRoot);
    const index = config.rules.findIndex((r) => r.id === id);
    if (index === -1) {
      return new Response(
        JSON.stringify({ error: "Rule not found" }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }

    config.rules.splice(index, 1);
    await saveEventRules(ctx.dataRoot, config);
    await engine.reload();

    return new Response(
      JSON.stringify({ success: true }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("[Routes] Failed to delete event rule:", error);
    return new Response(
      JSON.stringify({ error: "Failed to delete rule" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

// =============================================================================
// Voice Routes — Settings > Audio: voices, listening, calls, clips
// =============================================================================

const VOICE_JSON_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
};

function voiceJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: VOICE_JSON_HEADERS,
  });
}

/**
 * GET /api/voice/settings — the settings with every API key masked.
 */
export function handleGetVoiceSettings(ctx: RouteContext): Response {
  return voiceJson(maskVoiceSettings(ctx.getVoiceSettings()));
}

/**
 * POST /api/voice/settings — an overlay: the switches and the call
 * settings. A field that is present replaces its value; one that is absent
 * keeps it. Voices and listening profiles have their own routes, so no
 * save carries every key — a whole-object post from the browser raced the
 * keep-alive job's write and a push-to-talk save made mid-call.
 */
export async function handleSaveVoiceSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const patch =
      (await request.json().catch(() => ({}))) as VoiceSettingsPatch;
    const next = applyVoiceSettingsPatch(ctx.getVoiceSettings(), patch);
    await ctx.updateVoiceSettings(next);
    return voiceJson({
      success: true,
      enabled: next.enabled,
      calls: next.calls,
    });
  } catch (error) {
    console.error("[Routes] Failed to save voice settings:", error);
    return voiceJson({ error: "Failed to save settings" }, 500);
  }
}

/** A profile from a save: normalised, and with a masked API key replaced
 * by the stored one (matched by id). A new profile cannot bring a mask. */
function incomingProfile<T extends { id: string }>(
  raw: unknown,
  stored: T[],
  what: string,
  normalize: (profile: Partial<T>) => T,
): T {
  const profile = normalize(
    (raw && typeof raw === "object" ? raw : {}) as Partial<T>,
  );
  return restoreProfileKeys(
    profile,
    stored.find((entry) => entry.id === profile.id),
    what,
  );
}

/** POST /api/voice/voice — add or replace one voice. */
export async function handleSaveVoice(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { voice?: unknown };
    const voice = incomingProfile(
      body.voice,
      ctx.getVoiceSettings().voices,
      "voice",
      normalizeVoice,
    );
    await ctx.updateVoiceSettings(upsertVoice(ctx.getVoiceSettings(), voice));
    return voiceJson({ success: true, id: voice.id });
  } catch (error) {
    return voiceJson({
      error: error instanceof Error
        ? error.message
        : "The voice could not be saved.",
    }, 400);
  }
}

/** POST /api/voice/voice/delete — remove one voice. */
export async function handleDeleteVoice(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const body = await request.json().catch(() => ({})) as { id?: string };
  if (!body.id) return voiceJson({ error: "No voice was named." }, 400);
  await ctx.updateVoiceSettings(removeVoice(ctx.getVoiceSettings(), body.id));
  return voiceJson({ success: true });
}

/** POST /api/voice/listening — add or replace one listening service. */
export async function handleSaveListening(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { listening?: unknown };
    const profile = incomingProfile(
      body.listening,
      ctx.getVoiceSettings().listening,
      "listening service",
      normalizeListening,
    );
    await ctx.updateVoiceSettings(
      upsertListening(ctx.getVoiceSettings(), profile),
    );
    return voiceJson({ success: true, id: profile.id });
  } catch (error) {
    return voiceJson({
      error: error instanceof Error
        ? error.message
        : "The listening service could not be saved.",
    }, 400);
  }
}

/** POST /api/voice/listening/delete — remove one listening service. */
export async function handleDeleteListening(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const body = await request.json().catch(() => ({})) as { id?: string };
  if (!body.id) {
    return voiceJson({ error: "No listening service was named." }, 400);
  }
  await ctx.updateVoiceSettings(
    removeListening(ctx.getVoiceSettings(), body.id),
  );
  return voiceJson({ success: true });
}

function copyName(name: string, taken: string[]): string {
  let copy = `${name} (copy)`;
  for (let n = 2; taken.includes(copy); n++) copy = `${name} (copy ${n})`;
  return copy;
}

/**
 * POST /api/voice/settings/duplicate — copy a voice or a listening service
 * server-side, so real keys never take a masked round trip through the
 * browser. Fresh id, " (copy)" name.
 */
export async function handleDuplicateVoiceProfile(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { kind?: string; id?: string };
    const settings = ctx.getVoiceSettings();
    if (body.kind === "listening") {
      const source = settings.listening.find((p) => p.id === body.id);
      if (!source) {
        return voiceJson({ error: "Listening service not found" }, 404);
      }
      const copy: SttProfile = {
        ...structuredClone(source),
        id: crypto.randomUUID(),
        name: copyName(source.name, settings.listening.map((p) => p.name)),
      };
      await ctx.updateVoiceSettings(upsertListening(settings, copy));
      return voiceJson({ success: true, id: copy.id });
    }
    const source = settings.voices.find((v) => v.id === body.id);
    if (!source) return voiceJson({ error: "Voice not found" }, 404);
    const copy: TtsProfile = {
      ...structuredClone(source),
      id: crypto.randomUUID(),
      name: copyName(source.name, settings.voices.map((v) => v.name)),
    };
    delete copy.lastKeepAlive;
    await ctx.updateVoiceSettings(upsertVoice(settings, copy));
    return voiceJson({ success: true, id: copy.id });
  } catch (error) {
    console.error("[Routes] Failed to duplicate:", error);
    return voiceJson({ error: "Failed to duplicate" }, 500);
  }
}

/**
 * GET /api/voice/status — voice calls at a glance: whether they are on,
 * what a call speaks and hears with, and whether that is set up.
 */
export function handleGetVoiceStatus(ctx: RouteContext): Response {
  const settings = ctx.getVoiceSettings();
  const voice = callVoice(settings);
  const hearing = callListening(settings);
  return voiceJson({
    enabled: settings.enabled,
    ready: ttsConfigured(voice) && !!hearing && listeningConfigured(hearing),
    voiceId: voice?.id ?? null,
    voiceName: voice?.name ?? "",
    listeningId: hearing?.id ?? null,
    listeningName: hearing?.name ?? "",
    activeSessions: getVoiceSessionManager().activeSessionCount,
    sttProvider: hearing?.provider ?? "none",
    ttsProvider: voice?.provider ?? "none",
  });
}

/**
 * Live-frame vision resolution for voice calls (single-frame video): the
 * same gate the chat attachment path uses. The active LLM profile's
 * multimodal toggle routes native pixels (transient — the frame rides the
 * one LLM call and is dropped); otherwise the vision-captioning settings
 * produce a caption marker; with neither configured, a bare marker still
 * tells the entity a frame was shared it couldn't see.
 */
function makeVoiceFrameResolver(
  ctx: RouteContext,
  multimodal: boolean,
): VoiceFrameResolver {
  return async (jpegBase64: string) => {
    if (multimodal) {
      return {
        visionImages: [{
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${jpegBase64}` },
        }],
        marker: "[video call — single live frame]",
      };
    }
    // Live video frames may name their own captioner (a cheaper/faster
    // profile for calls); read the voice settings LIVE so a mid-call
    // change applies from the next frame.
    const captioning = getCaptioningFor(
      ctx.getImageGenSettings(),
      ctx.getVoiceSettings().cameraFramesCaptionerId,
    );
    if (captioning?.enabled) {
      try {
        const caption = await captionImage(
          jpegBase64,
          "image/jpeg",
          captioning,
          // Frame-aware captioning: the captioner must not describe a
          // static photo — this is one moment of an ongoing live call.
          "This is a single still frame from the user's live camera during a voice call. Describe the person, their setting, and anything they appear to be showing, in present tense.",
        );
        return {
          marker: `[video call — single live frame | seeing: ${caption}]`,
        };
      } catch (err) {
        console.warn(
          "[Voice] live frame captioning failed — keeping bare marker:",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    return { marker: "[video call — single live frame]" };
  };
}

/**
 * GET /api/voice/ws — WebSocket endpoint for voice chat sessions.
 * Query params: conversationId, profileId
 */
export function handleVoiceWebSocket(
  ctx: RouteContext,
  request: Request,
): Response {
  const url = new URL(request.url);
  const conversationId = url.searchParams.get("conversationId");

  if (!conversationId) {
    return new Response(
      JSON.stringify({ error: "conversationId required" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const settings = ctx.getVoiceSettings();

  if (!settings.enabled) {
    return new Response(
      JSON.stringify({ error: "Voice chat is not enabled" }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    );
  }

  // What the Calls tab says a call runs on: its voice and the service
  // that hears. A pick that no longer exists falls back to the first of
  // its kind, so a deleted profile never leaves a call without one.
  const profile = composeCallProfile(settings);

  if (!profile) {
    return new Response(
      JSON.stringify({ error: "No voice profile configured" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const { response, socket } = Deno.upgradeWebSocket(request, {
    // Long-lived voice chat session. Users can pause speaking for > 120s,
    // and Deno's default idle-ping would drop the socket mid-conversation.
    // Raise to match wearable stream headroom.
    idleTimeout: 3600, // seconds (was Deno default: 120)
  });
  const sessionManager = getVoiceSessionManager();

  socket.onopen = async () => {
    // Voice uses the same LLM as text chat — the active connection profile.
    // If none is configured, the session manager will reject this attempt
    // when it tries to build the LLM client.
    const activeProfile = ctx.getActiveLLMProfile();
    if (!activeProfile) {
      socket.send(JSON.stringify({
        type: "error",
        message: "No active LLM profile configured — voice chat requires one",
      }));
      socket.close();
      return;
    }

    // Voice mode now reuses the text chat entity loop: we construct an
    // EntityTurn with the same EntityConfig as handleChat, and the voice
    // pipeline iterates `entityTurn.process()` to stream content chunks
    // to TTS. This gives voice mode the same context text chat gets —
    // full situational awareness, lorebook, RAG memories, chat history
    // RAG, vault documents, knowledge graph, image-gen descriptions,
    // context snapshots, metrics. See `docs/VOICE_CHAT_UX.md` and the
    // plan at `.claude/plans/clever-nibbling-marshmallow.md`.
    //
    // Two voice-specific overrides:
    //   1. Voice profile's disableReasoning flips thinkingEnabled on the
    //      LLM client. Latency matters more than reasoning for voice, so
    //      default is to disable. Persistent reasoning is forced off for
    //      the same reason — voice doesn't want the extra token cost or
    //      latency of threading reasoning through tool iterations.
    //   2. Voice profile's contextWindowSize overrides the LLM profile's
    //      contextLength. Users may want a tighter context window for
    //      voice to improve latency (cut off older history).
    const voiceLlm = createClientFromProfile(activeProfile, {
      thinkingEnabled: !profile.disableReasoning,
      persistentReasoningIntraTurn: false,
    });
    const generalSettings = await loadGeneralSettings(ctx.dataRoot);
    const entityTurn = new EntityTurn(
      voiceLlm,
      ctx.db,
      ctx.tools,
      {
        projectRoot: ctx.projectRoot,
        dataRoot: ctx.dataRoot,
        userName: generalSettings.userName,
        chatRAG: ctx.chatRAG,
        mcpClient: ctx.mcpClient,
        lorebookManager: ctx.lorebookManager,
        vaultManager: ctx.vaultManager,
        webSearchSettings: ctx.getWebSearchSettings(),
        discordSettings: ctx.getDiscordSettings(),
        homeSettings: ctx.getHomeSettings(),
        lovenseSettings: ctx.getLovenseSettings(),
        buttplugSettings: ctx.getButtplugSettings(),
        imageGenSettings: ctx.getImageGenSettings(),
        voiceSettings: ctx.getVoiceSettings(),
        bleSettings: ctx.getBLESettings(),
        deviceStatusCache: ctx.getDeviceStatusCache(),
        buildAvatarStanza: (conversationId) =>
          buildAvatarStanza(conversationId),
        buildSceneStanza: (conversationId) => buildSceneStanza(conversationId),
        contextLength: profile.contextWindowSize ||
          activeProfile?.contextLength,
        contextStyle: activeProfile?.contextStyle,
        maxTokens: activeProfile?.maxTokens,
        fluxModeNote: standardFluxBlock(ctx.fluxSettings, conversationId),
      },
    );

    // Voice-specific system prompt suffix: VOICE CHAT MODE note + any
    // per-profile custom instructions. EntityTurn appends this after
    // building the rest of the system message (identity + SA + RAG +
    // lorebook + vault + graph + image-gen).
    const voiceSuffix = "\n\n=== VOICE CHAT MODE ===\n" +
      "This is currently a real-time voice conversation. I'll keep responses " +
      "concise and natural; I speak as if on a phone call — brief, " +
      "conversational, just a couple sentences unless I need to elaborate.\n" +
      "I can use tools during voice mode. The user hears a soft chime when " +
      "I start using a tool, so they're not left hanging in silence. I " +
      "shouldn't read tool names, results, or arguments aloud — just weave " +
      "what I learned into my spoken response naturally." +
      (profile.customInstructions?.trim()
        ? `\n\n${profile.customInstructions}`
        : "");

    // Flux-host routing: a voice call in the LIVE HOST
    // runs its user turns through the Flux session (continuous context,
    // briefings — voice chat finally has memory), same ownership rule
    // as Pulse routing. Non-host conversations: undefined → classic.
    const fluxTurn = getFluxHostConversationId() === conversationId
      ? (
        prompt: string,
        _source: string,
        opts?: { systemSuffix?: string },
      ) => triggerFluxTurnInSession(prompt, opts?.systemSuffix)
      : undefined;

    // ONE MOUTH: a Flux-hosted call never idle-times-out —
    // quiet is when spontaneous speech happens (the walk-with-a-camera
    // shape); five silent minutes must not end the call. Classic calls
    // keep the profile's setting (0 = never, honored).
    const effectiveProfile = fluxTurn
      ? { ...profile, idleTimeoutSeconds: 0 }
      : profile;

    const result = await sessionManager.createSession(
      conversationId,
      profile.id,
      socket,
      effectiveProfile,
      entityTurn,
      voiceSuffix,
      false,
      fluxTurn,
      ctx.dataRoot,
    );

    if ("session" in result) {
      // Single-frame video: wire the vision gate so live camera frames
      // resolve per the SAME profile toggle + captioning settings the
      // chat attachment path reads.
      result.session.pipeline.visionResolver = makeVoiceFrameResolver(
        ctx,
        !!activeProfile.multimodal,
      );
    }
    if ("error" in result) {
      // Zombie-window signature: a prior session for this conversation
      // exists but its socket is dead/silent (proxy hasn't reaped it yet).
      // Without this line the rejection is invisible in the journal.
      const existing = sessionManager.getSessionByConversation(conversationId);
      console.warn(
        `[Voice] Session refused for conversation ${conversationId}: ${result.error}` +
          (existing ? ` (held by session ${existing.id})` : ""),
      );
      socket.send(JSON.stringify({ type: "error", message: result.error }));
      socket.close();
    }
  };

  return response;
}

// Singleton access for the session manager
function getVoiceSessionManager() {
  return VoiceSessionManager.getInstance();
}

/**
 * GET /fragments/settings/voice/<tab> — one tab of the Audio settings:
 * profiles (the default), calls, or clips.
 */
export async function handleAudioSettingsFragment(
  ctx: RouteContext,
  tab: "profiles" | "calls" | "clips",
  shell = false,
): Promise<Response> {
  const settings = ctx.getVoiceSettings();
  const active = ctx.getActiveLLMProfile();
  const html = renderAudioSettingsPage({
    settings: maskVoiceSettings(settings),
    tab,
    captioners: maskImageGenSettings(ctx.getImageGenSettings()).captioners.map((
      c,
    ) => ({ id: c.id, name: c.name })),
    clips: {
      audio: await loadAudioSettings(ctx.dataRoot),
      usage: await audioUsage(ctx.dataRoot),
      mainModelTakesAudio: active?.acceptsAudio === true,
      mainModelName: active?.name ?? "",
      // The audio_clip tool's own switch, as Settings > Tools holds it —
      // off until it is turned on.
      clipTool: ctx.getToolSettings().toolOverrides["audio_clip"] ?? false,
    },
  }, shell);
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/** GET /fragments/settings/voice/new and /voice/:id — a voice's page. */
export function handleVoiceEditFragment(
  ctx: RouteContext,
  voiceId: string | null,
): Response {
  const settings = ctx.getVoiceSettings();
  const voice = voiceId === null
    ? null
    : settings.voices.find((v) => v.id === voiceId);
  if (voiceId !== null && !voice) {
    return new Response("Voice not found", { status: 404 });
  }
  const html = renderVoiceEditPage(
    voice
      ? maskVoiceSettings({ ...settings, voices: [voice] }).voices[0]
      : null,
  );
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * GET /fragments/settings/voice/listening/new and /listening/:id — a
 * listening service's page.
 */
export function handleListeningEditFragment(
  ctx: RouteContext,
  listeningId: string | null,
): Response {
  const settings = ctx.getVoiceSettings();
  const profile = listeningId === null
    ? null
    : settings.listening.find((p) => p.id === listeningId);
  if (listeningId !== null && !profile) {
    return new Response("Listening service not found", { status: 404 });
  }
  const html = renderListeningEditPage(
    profile
      ? maskVoiceSettings({ ...settings, listening: [profile] }).listening[0]
      : null,
  );
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export function handleVoiceCallFragment(
  ctx: RouteContext,
  conversationId: string,
): Response {
  const settings = ctx.getVoiceSettings();
  if (!settings.enabled) {
    return new Response("Voice chat is not enabled", { status: 403 });
  }
  const profile = composeCallProfile(settings);
  if (!profile) {
    return new Response(
      "Voice calls are not set up — add a voice and something that can hear a call under Settings → Audio",
      { status: 400 },
    );
  }
  const html = renderVoiceCallView(
    conversationId,
    profile,
    settings.pttKeys ?? ["Space"],
    settings.cameraFramesEnabled ?? false,
    settings.voiceChatDebug ?? false,
  );
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

// =============================================================================
// TTS Test Connection
// =============================================================================

const TTS_TEST_TEXT = "Hello, this is a test of the text to speech system.";

interface TTSTestResult {
  audio: Uint8Array;
  contentType: string;
}

/**
 * Call a TTS provider directly and return audio bytes.
 * Used by both the test endpoint and the keep-alive scheduler.
 *
 * Throws a clear error if the configured API key looks masked — masked
 * values aren't valid HTTP ByteString and would otherwise fail with a
 * cryptic "Failed to construct Request" error.
 */
export async function callTTS(
  profile: VoiceProfile,
): Promise<TTSTestResult> {
  const tts = profile.providerSettings.tts;

  if (tts.provider === "minimax") {
    const s = tts.minimax!;
    if (isMaskedApiKey(s.apiKey)) {
      throw new Error(
        "Minimax API key looks masked — re-enter the real key in Settings → Audio",
      );
    }
    const resp = await fetch("https://api.minimax.io/v1/t2a_v2", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${s.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: s.model || "speech-2.8-hd",
        text: TTS_TEST_TEXT,
        stream: false,
        output_format: "hex",
        voice_setting: {
          voice_id: s.voiceId,
          speed: 1,
          vol: 1,
          pitch: 0,
        },
        audio_setting: {
          sample_rate: 32000,
          bitrate: 128000,
          format: "mp3",
          channel: 1,
        },
      }),
    });

    if (!resp.ok) {
      let msg = `Minimax HTTP ${resp.status}`;
      try {
        const body = await resp.json() as Record<string, unknown>;
        const baseResp = body.base_resp as Record<string, unknown> | undefined;
        if (baseResp?.status_msg) msg = String(baseResp.status_msg);
      } catch { /* ignore */ }
      throw new Error(msg);
    }

    const body = await resp.json() as Record<string, unknown>;
    const data = body.data as Record<string, unknown> | undefined;
    const hex = (data?.audio as string) || "";
    if (!hex) throw new Error("No audio data in Minimax response");

    const audio = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
      audio[i / 2] = parseInt(hex.substring(i, i + 2), 16);
    }

    return { audio, contentType: "audio/mpeg" };
  }

  if (tts.provider === "elevenlabs") {
    const s = tts.elevenlabs!;
    const resp = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${s.voiceId}`,
      {
        method: "POST",
        headers: {
          "xi-api-key": s.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: TTS_TEST_TEXT,
          model_id: s.model,
          voice_settings: { stability: 0.5, similarity_boost: 0.5 },
        }),
      },
    );

    if (!resp.ok) {
      let msg = `ElevenLabs HTTP ${resp.status}`;
      try {
        const err = await resp.json() as Record<string, unknown>;
        const detail = err.detail as Record<string, unknown>;
        if (detail?.message) msg = String(detail.message);
      } catch { /* ignore */ }
      throw new Error(msg);
    }

    const audio = new Uint8Array(await resp.arrayBuffer());
    return {
      audio,
      contentType: resp.headers.get("Content-Type") || "audio/mpeg",
    };
  }

  // OpenAI-compatible (both "openai" and "custom" providers)
  const s = tts.openai || tts.custom;
  if (s) {
    const baseUrl = s.baseUrl.replace(/\/+$/, "");
    const resp = await fetch(`${baseUrl}/audio/speech`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${s.apiKey || "not-needed"}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: s.model,
        input: TTS_TEST_TEXT,
        voice: "voice" in s ? (s as { voice: string }).voice : "default",
      }),
    });

    if (!resp.ok) {
      let msg = `TTS HTTP ${resp.status}`;
      try {
        const err = await resp.json() as { error?: { message?: string } };
        if (err.error?.message) msg = err.error.message;
      } catch { /* ignore */ }
      throw new Error(msg);
    }

    const buf = await resp.arrayBuffer();
    return {
      audio: new Uint8Array(buf),
      contentType: resp.headers.get("Content-Type") || "audio/mpeg",
    };
  }

  throw new Error(`Unknown TTS provider: ${tts.provider}`);
}

/**
 * Whether the voice calls use can speak — gates read-aloud buttons in
 * rendered message rows.
 */
function hasTtsConfigured(ctx: RouteContext): boolean {
  return ttsConfigured(callVoice(ctx.getVoiceSettings()));
}

/**
 * POST /api/voice/read-aloud — synthesize a stored message through the
 * active voice profile's TTS and return WAV bytes for one-shot playback.
 * Body: { messageId: string }. Text prep matches the voice pipeline
 * (strip image/timestamp markers, punctuation normalization).
 */
export async function handleReadAloud(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  const jsonHeaders = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };
  try {
    const body = await request.json() as { messageId?: string };
    if (!body.messageId) {
      return new Response(
        JSON.stringify({ error: "messageId is required" }),
        { status: 400, headers: jsonHeaders },
      );
    }
    const message = ctx.db.getMessageById(body.messageId);
    if (!message || !message.content?.trim()) {
      return new Response(
        JSON.stringify({ error: "Message not found or empty" }),
        { status: 404, headers: jsonHeaders },
      );
    }

    // Read aloud in the voice calls use.
    const voice = callVoice(ctx.getVoiceSettings());
    if (!ttsConfigured(voice)) {
      return new Response(
        JSON.stringify({
          error: "No voice is set up — add one under Settings → Audio",
        }),
        { status: 400, headers: jsonHeaders },
      );
    }
    const profile = ttsOnly(voice);

    // Same prep as the voice pipeline, plus transcript-only artifacts the
    // pipeline never sees ([IMAGE:...] markers from image-bearing replies).
    const withoutImages = message.content.replace(/\[IMAGE:\{.*?\}\]/g, " ");
    const spoken = applyTTSPronunciation(
      prepareSpeechText(withoutImages, profile).trim(),
      profile,
    );
    if (!spoken) {
      return new Response(
        JSON.stringify({ error: "Nothing speakable in that message" }),
        { status: 400, headers: jsonHeaders },
      );
    }

    // Pull the FIRST frame before committing to the stream: provider
    // failures (including the 10s header-phase timeout) then surface as a
    // JSON error the client can toast, instead of a broken audio stream.
    const tts = streamTTS(spoken, profile);
    let first: IteratorResult<Uint8Array>;
    try {
      first = await tts.next();
    } catch (e) {
      const friendly = e instanceof Error && e.name === "AbortError"
        ? "TTS took too long to respond — the engine may be busy with another request. Try again in a moment."
        : e instanceof Error
        ? e.message
        : "Read-aloud failed";
      return new Response(
        JSON.stringify({ error: friendly }),
        { status: 502, headers: jsonHeaders },
      );
    }
    if (first.done) {
      return new Response(
        JSON.stringify({ error: "TTS produced no audio" }),
        { status: 502, headers: jsonHeaders },
      );
    }

    // Stream the provider-agnostic PCM (24kHz mono 16-bit) as it arrives —
    // playback starts while the rest still synthesizes. Client disconnect
    // (request.signal / failed enqueue) breaks the loop so an abandoned
    // long message stops holding the engine.
    const pcmStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          controller.enqueue(first.value);
          for (;;) {
            if (request.signal.aborted) break;
            const { done, value } = await tts.next();
            if (done) break;
            controller.enqueue(value);
          }
          try {
            controller.close();
          } catch { /* client already gone */ }
        } catch {
          // enqueue throws once the client disconnected — nothing to do
        }
      },
    });

    return new Response(pcmStream, {
      headers: {
        "Content-Type": "audio/pcm;rate=24000",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    console.error(
      "[Routes] read-aloud error:",
      error instanceof Error ? error.message : String(error),
    );
    // The synthesis fetch's 10s header-phase timeout surfaces as a bare
    // AbortError ("The signal has been aborted") — translate for humans.
    const friendly = error instanceof Error && error.name === "AbortError"
      ? "TTS took too long to respond — the engine may be busy with another request. Try again in a moment."
      : error instanceof Error
      ? error.message
      : "Read-aloud failed";
    return new Response(
      JSON.stringify({ error: friendly }),
      { status: 500, headers: jsonHeaders },
    );
  }
}

/**
 * POST /api/voice/test-tts — speak a line with the voice in the form, so
 * Test tests what is on screen; a masked key means the saved one. With no
 * voice in the body, the voice calls use. Returns audio bytes, or JSON
 * with `success: false` when the service refuses.
 */
export async function handleTestTTSConnection(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    let body: { voice?: unknown } = {};
    try {
      body = await request.json() as { voice?: unknown };
    } catch { /* no body: the voice calls use */ }

    const settings = ctx.getVoiceSettings();
    const voice = body.voice === undefined
      ? callVoice(settings)
      : incomingProfile(body.voice, settings.voices, "voice", normalizeVoice);
    if (!ttsConfigured(voice)) {
      return voiceJson({
        success: false,
        error:
          "This voice is not set up yet — it needs its service's settings.",
      });
    }
    const profile = ttsOnly(voice);

    const startTime = performance.now();
    const { audio, contentType } = await callTTS(profile);
    const latency = Math.round(performance.now() - startTime);

    return new Response(audio.buffer as ArrayBuffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(audio.length),
        "X-TTS-Latency": String(latency),
        "X-TTS-Provider": voice.provider,
      },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
}

/**
 * POST /api/voice/test-listening — one real request with the listening
 * service in the form; a masked key means the saved one. `{ success,
 * detail }` either way.
 */
export async function handleTestListening(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json() as { listening?: unknown };
    const profile = incomingProfile(
      body.listening,
      ctx.getVoiceSettings().listening,
      "listening service",
      normalizeListening,
    );
    if (profile.provider === "browser") {
      return voiceJson({
        success: true,
        detail:
          "Browser speech recognition has nothing to test — it runs in the browser during a call.",
      });
    }
    if (!listeningConfigured(profile)) {
      return voiceJson({
        success: false,
        detail: "This listening service is not set up yet.",
      });
    }
    return voiceJson(await testListeningProfile(profile));
  } catch (error) {
    return voiceJson({
      success: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

// =============================================================================
// Stage Routes — Settings > Stage: the Scenes tab's saves
// =============================================================================

/**
 * POST /api/stage/settings — the Scenes tab's saves: a dial, the light
 * library, or the master switch at a time. An overlay — an absent field
 * keeps its value. The switch is taken only as a boolean.
 */
export async function handleSaveStageSettings(
  request: Request,
): Promise<Response> {
  const body = (await request.json()) as {
    scenesEnabled?: unknown;
    chatGlassBlur?: number;
    chatGlassTint?: number;
    imageGeneratorId?: string | null;
    imageGenInstructions?: string;
    customLights?: unknown;
  };
  const settings = await setStageDials({
    scenesEnabled: typeof body.scenesEnabled === "boolean"
      ? body.scenesEnabled
      : undefined,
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
  return new Response(JSON.stringify({ settings }), {
    headers: { "Content-Type": "application/json" },
  });
}
