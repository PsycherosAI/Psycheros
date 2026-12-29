/**
 * HTML Templates
 *
 * Server-side template functions for rendering HTML components.
 * Used by routes to serve HTMX-compatible HTML fragments.
 *
 * @module
 */

import type {
  Conversation,
  Message,
  ToolCall,
  ToolResult,
  TurnMetrics,
  WorkspaceSession,
} from "../types.ts";

/** Get the user's configured display timezone for Intl formatting. */
function getDisplayTZ(): string | undefined {
  return Deno.env.get("PSYCHEROS_DISPLAY_TZ") || Deno.env.get("TZ") ||
    undefined;
}
import type { Lorebook, LorebookEntry } from "../lorebook/mod.ts";
import type {
  LLMConnectionProfile,
  LLMProfileSettings,
  LLMSettings,
} from "../llm/mod.ts";
import {
  callListening,
  callVoice,
  LISTENING_PROVIDERS,
  listeningCanCall,
  listeningConfigured,
  listeningHearsClips,
  listeningWordsOnly,
  type SttProfile,
  TTS_PROVIDERS,
  ttsConfigured,
  type TtsProfile,
  type VoiceProfile,
  type VoiceSettings,
  type VoiceSTTProvider,
  type VoiceTTSProvider,
} from "../llm/voice-settings.ts";
import {
  LLM_PROVIDER_PRESETS,
  maskApiKey,
  WORKER_MAX_TOKENS,
} from "../llm/mod.ts";
import { LIVE_FRAME_MARKER_RE } from "../voice/pipeline.ts";
import { catalogueByUmbrella } from "../avatar/mod.ts";
import {
  getStageGlobals,
  LIGHT_DIRECTIONS,
  LIGHTING_PRESETS,
  SPRITE_BLEND_MODES,
} from "../stage/mod.ts";
import type { DiscordGatewayConfig, DiscordSettings } from "../llm/mod.ts";
import type { ToolsSettings } from "../tools/mod.ts";
import type { LibraryLocationReason } from "../image-library/mod.ts";
import {
  type AudioSettings,
  formatDuration,
  parseAudioMarker,
  type ParsedAudioMarker,
} from "../audio/mod.ts";
import {
  DEFAULT_DISABLED_TOOLS,
  DEPRECATED_TOOLS,
  TOOL_CATEGORIES,
} from "../tools/mod.ts";
import type { Tool } from "../tools/mod.ts";
// Plugin Sensory Organ settings descriptors — rendered under the
// built-in organs field (Settings > Flux).
import {
  motionVisionSettingsFields,
  systemStateSettingsFields,
} from "../../../entity-flux/src/mod.ts";
import { getSensoryOrganPluginDescriptors } from "../flux/sensory-organ-plugins.ts";
import type { SensoryOrganSettingField } from "../flux/sensory-organ-plugins.ts";
import type {
  ChunkParams,
  EmbeddingModelPreset,
  EmbeddingSettings,
  EntityCoreEmbeddingSettings,
} from "../embeddings/mod.ts";
import { renderMarkdown } from "./markdown.ts";
import { pulseIconSvg } from "../pulse/templates.ts";
import type { ExtractionHealth } from "../mcp-client/mod.ts";
import { getWearableConnectionManager } from "../wearable/mod.ts";
import type { PluginStatus } from "../../../plugin-api/src/mod.ts";
import type { SkillMeta } from "../skills/mod.ts";
import type { UnmanagedCustomTool } from "../plugins/mod.ts";
import type { MemorySettings } from "../memory/memory-settings.ts";
import {
  RAG_MAX_CHUNKS_MAX,
  RAG_MAX_CHUNKS_MIN,
} from "../memory/memory-settings.ts";
import { CHAT_FONTS, resolveChatFont, type UploadedFont } from "./chat-font.ts";

// =============================================================================
// Utilities
// =============================================================================

/**
 * Escape HTML special characters to prevent XSS.
 */
export function escapeHtml(text: string): string {
  if (!text) return "";
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Safely parse JSON with a fallback value.
 * Returns the fallback if parsing fails.
 */
function tryJsonParse<T>(text: string, fallback: T): T | unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * Type guard for objects with a string command property.
 */
function hasStringCommand(obj: unknown): obj is { command: string } {
  return (
    typeof obj === "object" &&
    obj !== null &&
    "command" in obj &&
    typeof (obj as Record<string, unknown>).command === "string"
  );
}

/**
 * Format a message timestamp for display in the chat UI.
 * Shows time only for today's messages, date + time for older ones.
 * Respects the TZ environment variable for display formatting.
 */
function formatMessageTime(date: Date): string {
  const timeZone = getDisplayTZ();
  const now = new Date();
  const isToday = date.toLocaleDateString("en-US", { timeZone }) ===
    now.toLocaleDateString("en-US", { timeZone });

  if (isToday) {
    return date.toLocaleTimeString("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  }

  return date.toLocaleDateString("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/**
 * Format a date for display.
 * Uses the configured display timezone for both formatting and today/yesterday checks.
 */
function formatDate(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const tz = getDisplayTZ();

  // Compare dates in the display timezone, not UTC
  const todayStr = new Date().toLocaleDateString("en-US", { timeZone: tz });
  const dateStr = d.toLocaleDateString("en-US", { timeZone: tz });

  if (dateStr === todayStr) {
    return d.toLocaleTimeString([], {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toLocaleDateString("en-US", { timeZone: tz });

  if (dateStr === yesterdayStr) {
    return "Yesterday";
  }

  // Use sv-SE locale for sortable YYYY-MM-DD comparison
  const fmt = (dt: Date) =>
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(dt);
  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 7);

  if (fmt(d) >= fmt(weekAgo)) {
    return d.toLocaleDateString([], { timeZone: tz, weekday: "short" });
  }

  return d.toLocaleDateString([], {
    timeZone: tz,
    month: "short",
    day: "numeric",
  });
}

// =============================================================================
// Accent Color Override
// =============================================================================

/**
 * Parse a hex color to RGB components.
 */
function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result
    ? {
      r: parseInt(result[1], 16),
      g: parseInt(result[2], 16),
      b: parseInt(result[3], 16),
    }
    : null;
}

/**
 * Convert RGB to hex.
 */
function rgbToHex(r: number, g: number, b: number): string {
  return "#" + [r, g, b].map((x) => {
    const hex = Math.max(0, Math.min(255, Math.round(x))).toString(16);
    return hex.length === 1 ? "0" + hex : hex;
  }).join("");
}

/**
 * Lighten a color by a percentage.
 */
function lighten(hex: string, percent: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  return rgbToHex(
    rgb.r + (255 - rgb.r) * percent,
    rgb.g + (255 - rgb.g) * percent,
    rgb.b + (255 - rgb.b) * percent,
  );
}

/**
 * Darken a color by a percentage.
 */
function darken(hex: string, percent: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  return rgbToHex(
    rgb.r * (1 - percent),
    rgb.g * (1 - percent),
    rgb.b * (1 - percent),
  );
}

/** Structural view of AppearanceSettings for first-paint injection
 * (routes.ts owns the authoritative type). */
interface FirstPaintAppearance {
  computed?: { tokens: Record<string, string>; isDark: boolean } | null;
  slots?: { bg?: string; accent?: string } | null;
}

// Defense-in-depth on top of the POST validation (routes.ts): these regexes
// gate everything echoed into the first-paint <style> tag.
const FP_TOKEN_KEY_RE = /^(--c-[a-z0-9-]+|--glass-(bg|border))$/;
const FP_TOKEN_VALUE_RE =
  /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$|^rgba?\(\d{1,3}, ?\d{1,3}, ?\d{1,3}(, ?(0|1|0?\.\d+))?\)$/;
const FP_HEX6_RE = /^#[0-9a-fA-F]{6}$/;

function accentOnlyOverride(accentColor: string): string {
  const rgb = hexToRgb(accentColor);
  if (!rgb) return "";

  const hover = lighten(accentColor, 0.2);
  const muted = darken(accentColor, 0.4);
  const subtle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.08)`;
  const glow = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.25)`;

  return `<style>
  :root {
    --c-accent: ${accentColor};
    --c-accent-hover: ${hover};
    --c-accent-muted: ${muted};
    --c-accent-subtle: ${subtle};
    --c-accent-glow: ${glow};
  }
</style>`;
}

/**
 * First-paint theme override. Priority:
 * 1. PSYCHEROS_ACCENT_COLOR env var (hard override, accent-only — unchanged)
 * 2. persisted computed-token snapshot (full palette, no FOUC on light themes)
 * 3. accent slot only (legacy state before the client self-heals to v2)
 * Empty string when there is nothing to inject.
 */
export function getFirstPaintThemeOverride(
  appearance: FirstPaintAppearance | null,
): string {
  const envAccent = Deno.env.get("PSYCHEROS_ACCENT_COLOR");
  if (envAccent) return accentOnlyOverride(envAccent);

  const computed = appearance?.computed;
  if (computed?.tokens && typeof computed.tokens === "object") {
    const lines = Object.entries(computed.tokens)
      .filter(([k, v]) => FP_TOKEN_KEY_RE.test(k) && FP_TOKEN_VALUE_RE.test(v))
      .map(([k, v]) => `    ${k}: ${v};`);
    if (lines.length > 0) {
      const scheme = computed.isDark ? "dark" : "light";
      return `<style>
  :root {
    color-scheme: ${scheme};
${lines.join("\n")}
  }
</style>`;
    }
  }

  const accent = appearance?.slots?.accent;
  if (accent && FP_HEX6_RE.test(accent)) return accentOnlyOverride(accent);
  return "";
}

/** Browser-chrome color (<meta name="theme-color">) from the theme's bg slot. */
export function getThemeMetaColor(
  appearance: FirstPaintAppearance | null,
): string {
  const bg = appearance?.slots?.bg;
  return bg && FP_HEX6_RE.test(bg) ? bg : "#000000";
}

// =============================================================================
// Page Templates
// =============================================================================

/**
 * Render the full app shell HTML.
 * This is served on initial page load.
 */
export function renderAppShell(
  pluginHeadHtml = "",
  firstPaintCss = "",
  themeColor = "#000000",
  firstPaintTypographyCss = "",
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="theme-color" content="${themeColor}">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <title>Psycheros</title>
  <link rel="stylesheet" href="/css/main.css">
  ${firstPaintCss}
  ${firstPaintTypographyCss}
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="manifest" href="/manifest.json" crossorigin="use-credentials">
  <link rel="apple-touch-icon" href="/icons/apple-touch-icon.svg">
  <script src="/lib/htmx.min.js"></script>
  <script src="/lib/idiomorph-ext.min.js"></script>
  <script src="/lib/htmx-sse.js"></script>
  <script src="/lib/marked.min.js"></script>
  <script src="/lib/dompurify.min.js"></script>
  <!-- Import map: resolves the bare "three" specifier used by the
       vendored 3D libraries (web/vendor/) — imported only by
       avatar-vrm.js via dynamic import. Exactly ONE import map per
       document, and it must appear before EVERY <script type="module">
       or it silently fails to apply. -->
  <script type="importmap">
  {"imports":{"three":"/vendor/three/three.module.js"}}
  </script>
  ${pluginHeadHtml}
</head>
<body>
  <div class="bg-layer"></div>
  <div class="bg-overlay"></div>
  <div class="app">
    ${renderHeader()}
    <div class="main">
      <div class="sidebar-overlay" onclick="Psycheros.toggleSidebar()"></div>
      ${renderSidebar([])}
      <div id="reindex-banner" class="reindex-banner" hidden></div>
      <!-- The avatar pane is an app-shell element (HTMX-swap survivor,
           like the state sub-bar below) — conversation views swap the
           contents of #chat, and the pane must outlive them. The stage
           layer (the scene backdrop) rides the same rule, under the pane
           and over the theme background. -->
      <div class="chat-wrap" id="chat-wrap">
        <div class="stage-layer" id="stage-layer" hidden>
          <div class="stage-bg" id="stage-bg-a"></div>
          <div class="stage-bg" id="stage-bg-b"></div>
        </div>
        <div class="avatar-pane" id="avatar-pane" hidden>
          <div class="avatar-frame" id="avatar-frame">
            <img id="avatar-image" alt="" draggable="false">
            <img id="avatar-image-fade" alt="" draggable="false" style="display:none;">
          </div>
        </div>
        <div class="chat" id="chat">
          ${renderEmptyState()}
          ${renderInputArea()}
        </div>
      </div>
      <!-- The state sub-bar: one line, subprocess+state segments
           (Flux ON | Workspace (2) | Voice ON), tappable, hidden when
           nothing is active. -->
      <div id="state-sub-bar" class="state-sub-bar" hidden></div>
      <!-- The action drawer: the kebab in the
           header opens this; it hangs from the state sub-bar. App-shell
           elements — HTMX-swap survivors, like the FABs they replace. -->
      <nav id="action-drawer" class="action-drawer" aria-label="Actions"></nav>
    </div>
  </div>
  <template id="composer-template">${composerMarkup()}</template>
  <script src="/js/color.js"></script>
  <script src="/js/theme.js"></script>
  <script>
  (function() {
    const btn = document.getElementById('intimacy-status-btn');
    if (!btn) return;

    let interval = null;

    async function checkStatus() {
      try {
        // Check both Lovense and Buttplug (Intiface) in parallel
        const [lovenseResp, buttplugResp] = await Promise.allSettled([
          fetch('/api/lovense-status', { signal: AbortSignal.timeout(5000) }),
          fetch('/api/buttplug-status', { signal: AbortSignal.timeout(5000) }),
        ]);

        let connected = false;
        let details = [];

        if (lovenseResp.status === 'fulfilled') {
          try {
            const data = await lovenseResp.value.json();
            if (data.connected) {
              connected = true;
              const toy = data.toy;
              const label = toy ? (toy.nickname || toy.name) : 'Lovense';
              const battery = toy ? ' (' + toy.battery + '%)' : '';
              details.push('Lovense: ' + label + battery);
            }
          } catch {}
        }

        if (buttplugResp.status === 'fulfilled') {
          try {
            const data = await buttplugResp.value.json();
            if (data.connected) {
              connected = true;
              const count = data.deviceCount || 0;
              const names = (data.devices || []).map(d => d.name).join(', ');
              details.push('Universal: ' + (names || count + ' device(s)'));
            }
          } catch {}
        }

        if (connected) {
          btn.style.display = 'flex';
          btn.className = 'header-icon connected';
          btn.title = 'Connected: ' + details.join(' | ');
        } else {
          btn.style.display = 'none';
        }
      } catch {
        btn.style.display = 'none';
      }
    }

    checkStatus();
    interval = setInterval(checkStatus, 30000);
  })();
  </script>
  <script>
  // Show Discord sidebar tab only if Discord is enabled
  (function() {
    fetch('/api/discord/status').then(r => r.json()).then(data => {
      const btn = document.getElementById('discord-sidebar-btn');
      if (!btn) return;
      const show = (data.enabled || data.gatewayEnabled) && data.showHubInSidebar !== false;
      btn.style.display = show ? '' : 'none';
      if (show) {
        const dot = document.getElementById('discord-status-dot');
        if (dot) dot.className = 'discord-status-dot ' + (data.connected ? 'discord-dot-connected' : 'discord-dot-disconnected');
      }
    }).catch(() => {});
  })();
  </script>
  <script type="module" src="/js/audio.js"></script>
  <script type="module" src="/js/psycheros.js"></script>
  <script type="module" src="/js/reindex-banner.js"></script>
  <script type="module" src="/js/voice.js"></script>
  <script type="module" src="/js/flux.js"></script>
  <script type="module" src="/js/workspace.js"></script>
  <script type="module" src="/js/avatar.js"></script>
  <script type="module" src="/js/stage.js"></script>
  <script type="module" src="/js/whats-new.js"></script>
</body>
</html>`;
}

/**
 * Render the canonical heart-chip brand mark as inline SVG. Inlined so
 * the gradient stops can resolve `--c-logo-stop-{0..4}` from the host
 * document's theme variables (an external `<img src=...svg>` can't).
 *
 * Two callers today (header at 32×32, empty-state hero at 120×120) — the
 * gradientId must be unique per page render to avoid SVG `<defs>` ID
 * collisions when both are present.
 */
function renderBrandMark(
  gradientId: string,
  size?: number,
  ariaLabel?: string,
): string {
  const sizeAttrs = size ? ` width="${size}" height="${size}"` : "";
  const a11y = ariaLabel
    ? ` role="img" aria-label="${ariaLabel}"`
    : ` aria-hidden="true"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 836 836"${sizeAttrs}${a11y}>
  <defs>
    <linearGradient id="${gradientId}" x1="0" y1="0" x2="836" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="var(--c-logo-stop-0)"/>
      <stop offset="25%" stop-color="var(--c-logo-stop-1)"/>
      <stop offset="50%" stop-color="var(--c-logo-stop-2)"/>
      <stop offset="75%" stop-color="var(--c-logo-stop-3)"/>
      <stop offset="100%" stop-color="var(--c-logo-stop-4)"/>
    </linearGradient>
  </defs>
  <g fill="none" stroke="url(#${gradientId})" stroke-width="28" stroke-linejoin="round" stroke-linecap="round" stroke-miterlimit="1">
    <path stroke-linejoin="miter" stroke-miterlimit="20" d="M 232,76 C 116,76 19,178 19,300 C 3,460 200,560 418,810 C 636,560 833,460 817,300 C 817,178 720,76 604,76 C 528,76 452,130 418,179 C 384,130 308,76 232,76 Z"/>
    <rect x="282" y="280" width="270" height="268" rx="22" ry="22"/>
    <rect x="338" y="337" width="160" height="158" rx="6" ry="6"/>
    <line x1="330" y1="234" x2="330" y2="280"/>
    <line x1="389" y1="234" x2="389" y2="280"/>
    <line x1="447" y1="234" x2="447" y2="280"/>
    <line x1="505" y1="234" x2="505" y2="280"/>
    <line x1="330" y1="548" x2="330" y2="594"/>
    <line x1="389" y1="548" x2="389" y2="594"/>
    <line x1="447" y1="548" x2="447" y2="594"/>
    <line x1="505" y1="548" x2="505" y2="594"/>
    <line x1="234" y1="330" x2="282" y2="330"/>
    <line x1="234" y1="387" x2="282" y2="387"/>
    <line x1="234" y1="443" x2="282" y2="443"/>
    <line x1="234" y1="500" x2="282" y2="500"/>
    <line x1="552" y1="330" x2="600" y2="330"/>
    <line x1="552" y1="387" x2="600" y2="387"/>
    <line x1="552" y1="443" x2="600" y2="443"/>
    <line x1="552" y1="500" x2="600" y2="500"/>
  </g>
</svg>`;
}

/**
 * Render the header component.
 */
export function renderHeader(): string {
  return `<header class="header">
  <div class="header-left">
    <button class="logo-btn" onclick="Psycheros.toggleSidebar()" aria-label="Toggle sidebar">
      <div class="logo-icon">
        ${renderBrandMark("logo-grad")}
      </div>
    </button>
    <span class="logo-sub" id="header-title"></span>
  </div>
  <div class="header-right">
    <button id="intimacy-status-btn" class="header-icon" style="display:none;" aria-label="Intimacy status">
      <svg width="20" height="20" viewBox="0 0 24 24" style="color:var(--c-accent);fill:currentColor;stroke:none;">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
      </svg>
    </button>
    <button class="header-icon" id="action-menu-btn" onclick="Psycheros.toggleActionDrawer()" aria-label="Open action menu" title="Actions">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="none">
        <circle cx="12" cy="5" r="2"></circle>
        <circle cx="12" cy="12" r="2"></circle>
        <circle cx="12" cy="19" r="2"></circle>
      </svg>
    </button>
  </div>
</header>`;
}

/**
 * Render just the header title text.
 * Returns the conversation title if available, otherwise "Untitled".
 */
export function renderHeaderTitle(title?: string): string {
  return escapeHtml(title || "Untitled");
}

/**
 * Render a back button that returns to the settings hub.
 */
export function renderSettingsBackButton(
  href: string = "/fragments/settings",
): string {
  const label = href === "/fragments/settings/plugins"
    ? "Plugins"
    : href === "/fragments/settings"
    ? "Settings"
    : "Back";
  return `<a class="settings-back-btn"
    hx-get="${escapeHtml(href)}"
    hx-target="#chat"
    hx-swap="innerHTML">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <polyline points="15 18 9 12 15 6"/>
    </svg>
    <span>${escapeHtml(label)}</span>
  </a>`;
}

/**
 * Render the settings hub page listing all 5 settings categories as cards.
 */
export function renderSettingsHub(): string {
  return `<div class="settings-view">
  <div class="settings-header">
    <h1 class="settings-title">Settings</h1>
    <p class="settings-desc">Manage entity behavior, appearance, and model configuration</p>
  </div>
  <div class="settings-content" id="settings-content">
    <div class="settings-hub-grid">
      <a class="settings-hub-card"
        hx-get="/fragments/settings/general"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="4" y1="21" x2="4" y2="14"/>
            <line x1="4" y1="10" x2="4" y2="3"/>
            <line x1="12" y1="21" x2="12" y2="12"/>
            <line x1="12" y1="8" x2="12" y2="3"/>
            <line x1="20" y1="21" x2="20" y2="16"/>
            <line x1="20" y1="12" x2="20" y2="3"/>
            <line x1="1" y1="14" x2="7" y2="14"/>
            <line x1="9" y1="8" x2="15" y2="8"/>
            <line x1="17" y1="16" x2="23" y2="16"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">General Settings</span>
          <span class="settings-hub-card-desc">Display names, chat configuration, and appearance</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/core-prompts"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="3"/>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Core Prompts</span>
          <span class="settings-hub-card-desc">Edit prompt files that define the entity's core behavior</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/stage"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="8" r="4"/>
            <path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Stage</span>
          <span class="settings-hub-card-desc">Avatar display and scene backdrops</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/pulse"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Pulse</span>
          <span class="settings-hub-card-desc">Schedule autonomous entity prompts and reminders</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/vault"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="2" y="3" width="20" height="14" rx="2" ry="2"/>
            <line x1="8" y1="21" x2="16" y2="21"/>
            <line x1="12" y1="17" x2="12" y2="21"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Data Vault</span>
          <span class="settings-hub-card-desc">Store and search documents for context-aware responses</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/memories"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M12 2a7 7 0 0 1 7 7c0 2.38-1.19 4.47-3 5.74V17a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-2.26C6.19 13.47 5 11.38 5 9a7 7 0 0 1 7-7z"/>
            <line x1="9" y1="21" x2="15" y2="21"/>
            <path d="M9 9h.01M15 9h.01M9.5 13a3.5 3.5 0 0 0 5 0"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Memories</span>
          <span class="settings-hub-card-desc">Review and edit the entity's recorded memories</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/lorebooks"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Context Books</span>
          <span class="settings-hub-card-desc">Manage context books and keyword-triggered entries</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/connections"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
            <polyline points="15 3 21 3 21 9"/>
            <line x1="10" y1="14" x2="21" y2="3"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">External Connections</span>
          <span class="settings-hub-card-desc">Discord, web search, and third-party integrations</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/vision"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
            <circle cx="12" cy="12" r="3"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Vision</span>
          <span class="settings-hub-card-desc">Image generation, captioning, and visual references</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/voice"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Audio</span>
          <span class="settings-hub-card-desc">Voices, listening services, voice calls and audio clips</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/flux"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/>
            <circle cx="12" cy="12" r="7" opacity="0.7"/>
            <circle cx="12" cy="12" r="11" opacity="0.4"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Flux</span>
          <span class="settings-hub-card-desc">Nervous system — sensory organs, ambient presence, the Flux Space</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/workspace"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="5" width="20" height="14" rx="2"/>
            <path d="M6 12l3 2-3 2"/>
            <line x1="13" y1="16" x2="16" y2="16"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Workspace</span>
          <span class="settings-hub-card-desc">Sub-agent coding sessions via OpenCode — entity's faculty for detailed work</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/plugins"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M8 3v4M16 3v4M5 7h14v5a7 7 0 0 1-14 0V7z"/>
            <path d="M12 19v3"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Plugins</span>
          <span class="settings-hub-card-desc">Inspect trusted local extensions and runtime status</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/sa"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="2"/>
            <path d="M16.24 7.76a6 6 0 010 8.49"/>
            <path d="M7.76 16.24a6 6 0 010-8.49"/>
            <path d="M19.07 4.93a10 10 0 010 14.14"/>
            <path d="M4.93 19.07a10 10 0 010-14.14"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Situational Awareness</span>
          <span class="settings-hub-card-desc">Real-time signal feeds for entity awareness</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/tools"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Tools</span>
          <span class="settings-hub-card-desc">Manage entity tools and add custom tools</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/llm"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="4" y="4" width="16" height="16" rx="2"/>
            <rect x="9" y="9" width="6" height="6"/>
            <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Model Settings</span>
          <span class="settings-hub-card-desc">Configure LLM connections and the embedding model used for memory and RAG</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/settings/entity-core"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="3"/>
            <circle cx="19" cy="5" r="2"/>
            <circle cx="5" cy="19" r="2"/>
            <line x1="14.5" y1="9.5" x2="17.5" y2="6.5"/>
            <line x1="9.5" y1="14.5" x2="6.5" y2="17.5"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Entity Core</span>
          <span class="settings-hub-card-desc">Manage entity-core connection, knowledge graph, and maintenance</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
      <a class="settings-hub-card"
        hx-get="/fragments/admin"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="20" x2="18" y2="10"/>
            <line x1="12" y1="20" x2="12" y2="4"/>
            <line x1="6" y1="20" x2="6" y2="14"/>
            <line x1="2" y1="20" x2="22" y2="20"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">System Admin</span>
          <span class="settings-hub-card-desc">Logs, diagnostics, and system health monitoring</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>
    </div>
  </div>
</div>`;
}

export function renderPluginsSettingsLegacy(statuses: PluginStatus[]): string {
  const rows = statuses.length === 0
    ? `<p class="settings-note">No local plugins installed.</p>`
    : statuses.map((status) => {
      const state = status.degraded
        ? "Degraded"
        : status.active
        ? "Active"
        : status.enabled
        ? "Inactive"
        : "Disabled";
      const capabilities = Object.entries(status.capabilities)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${name}: ${count}`)
        .join(", ") || "No registered capabilities";
      return `<section class="theme-section">
        <h3 class="theme-section-title">${escapeHtml(status.name)} <code>${
        escapeHtml(status.version)
      }</code></h3>
        <p class="theme-section-desc">${escapeHtml(state)}. ${
        escapeHtml(capabilities)
      }.</p>
        <p class="settings-note">Psycheros entrypoint: ${
        status.entrypoints.psycheros ? "yes" : "no"
      } · Entity-core entrypoint: ${
        status.entrypoints.entityCore ? "yes" : "no"
      }</p>
        ${
        status.lastError
          ? `<p class="settings-note">Last error: ${
            escapeHtml(status.lastError)
          }</p>`
          : ""
      }
      </section>`;
    }).join("");

  return `<div class="settings-view">
    <div class="settings-header">
      <div class="settings-header-row">
        ${renderSettingsBackButton()}
        <div>
          <h1 class="settings-title">Plugins</h1>
          <p class="settings-desc">Trusted local extensions loaded from the persistent data directory</p>
        </div>
      </div>
    </div>
    <div class="settings-content" id="settings-content">
      <p class="settings-note">Plugins run as trusted local code. They can access the local filesystem, network, services, and plugin secrets. Portable exports do not include the plugin-secrets directory. Changes take effect after restart.</p>
      ${rows}
    </div>
  </div>`;
}

function renderPluginBadge(label: string, kind: string): string {
  return `<span class="badge ${kind}">${escapeHtml(label)}</span>`;
}

function formatPluginCapabilities(status: PluginStatus): string {
  return Object.entries(status.capabilities)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${name}: ${count}`)
    .join(", ") || "No loaded runtime capabilities for this plugin";
}

function renderPluginWarnings(warnings?: string[]): string {
  if (!warnings || warnings.length === 0) return "";
  return `<ul class="settings-note" style="margin-top:var(--sp-2);padding-left:var(--sp-5);">${
    warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")
  }</ul>`;
}

function renderPluginRecord(
  label: string,
  record?: object,
): string {
  if (!record || Object.keys(record).length === 0) return "";
  const values = Object.entries(record)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}: ${String(value)}`)
    .join(", ");
  if (!values) return "";
  return `<p class="settings-note">${escapeHtml(label)}: ${
    escapeHtml(values)
  }</p>`;
}

function renderPluginUpdate(status: PluginStatus): string {
  if (!status.update || Object.keys(status.update).length === 0) return "";
  const values = [
    status.update.repoUrl ? `repo ${status.update.repoUrl}` : "",
    status.update.tagPrefix ? `tag prefix ${status.update.tagPrefix}` : "",
  ].filter(Boolean).join(", ");
  return `<p class="settings-note">Update metadata: ${
    escapeHtml(values || "declared")
  }. Displayed for review only; plugin updates are not checked or applied yet.</p>`;
}

function renderPluginStatusBadges(status: PluginStatus): string {
  const badges: string[] = [];
  // Bundled badge appears first — strongest signal about provenance.
  if (status.origin === "builtin") {
    badges.push(renderPluginBadge("Bundled", "badge-info"));
  }
  if (status.pendingAction === "install") {
    badges.push(renderPluginBadge("Pending install", "badge-info"));
  } else if (status.pendingAction === "remove") {
    badges.push(renderPluginBadge("Pending removal", "badge-error"));
  } else if (status.degraded) {
    badges.push(renderPluginBadge("Degraded", "badge-error"));
  } else if (status.active) {
    badges.push(renderPluginBadge("Loaded", "badge-success"));
  } else if (status.enabled) {
    badges.push(renderPluginBadge("Installed", "badge-secondary"));
  } else {
    badges.push(renderPluginBadge("Disabled", "badge-muted"));
  }
  if (status.restartRequired) {
    badges.push(renderPluginBadge("Restart required", "badge-primary"));
  }
  if ((status.warnings ?? []).length > 0) {
    badges.push(renderPluginBadge("Warnings", "badge-error"));
  }
  return `<div style="display:flex;gap:var(--sp-2);flex-wrap:wrap;">${
    badges.join("")
  }</div>`;
}

function renderPluginRows(statuses: PluginStatus[]): string {
  if (statuses.length === 0) {
    return `<p class="settings-note">No local plugins installed.</p>`;
  }
  return statuses.map((status) => {
    return `<section class="theme-section">
      <div style="display:flex;justify-content:space-between;gap:var(--sp-3);align-items:flex-start;flex-wrap:wrap;">
        <div>
          <h3 class="theme-section-title">${escapeHtml(status.name)} <code>${
      escapeHtml(status.version)
    }</code></h3>
          <p class="theme-section-desc">${
      status.description
        ? escapeHtml(status.description)
        : escapeHtml(formatPluginCapabilities(status))
    }</p>
        </div>
        ${renderPluginStatusBadges(status)}
      </div>
      ${
      status.description
        ? `<p class="settings-note">${
          escapeHtml(formatPluginCapabilities(status))
        }</p>`
        : ""
    }
      <p class="settings-note">Psycheros entrypoint: ${
      status.entrypoints.psycheros ? "yes" : "no"
    } &middot; Entity-core entrypoint: ${
      status.entrypoints.entityCore ? "yes" : "no"
    }</p>
      ${
      status.lastError
        ? `<p class="settings-note">Last error: ${
          escapeHtml(status.lastError)
        }</p>`
        : ""
    }
      ${renderPluginWarnings(status.warnings)}
      ${renderPluginRecord("Compatibility", status.compatibility)}
      ${renderPluginRecord("Dependencies", status.dependencies)}
      ${
      status.homepageUrl
        ? `<p class="settings-note">Homepage: <a href="${
          escapeHtml(status.homepageUrl)
        }" target="_blank" rel="noopener" style="color:var(--c-accent);">${
          escapeHtml(status.homepageUrl)
        }</a></p>`
        : ""
    }
      ${renderPluginUpdate(status)}
      ${
      status.pendingAction === "remove"
        ? `<p class="settings-note">Plugin secrets remain available for reinstall until removed manually.</p>`
        : `<div style="display:flex;gap:var(--sp-2);flex-wrap:wrap;margin-top:var(--sp-3);">
            ${
          (status.declaresSettings || status.capabilities.settings)
            ? `<button type="button" class="btn btn--primary btn--sm" data-plugin-id="${
              escapeHtml(status.id)
            }" onclick="openPluginSettings(this.dataset.pluginId)">Configure</button>`
            : ""
        }
            ${
          status.origin !== "builtin"
            ? `<button type="button" class="btn btn--danger btn--sm" data-plugin-id="${
              escapeHtml(status.id)
            }" onclick="removePlugin(this.dataset.pluginId)">Remove</button>`
            : ""
        }
            <button type="button" class="btn btn--ghost btn--sm" data-plugin-id="${
          escapeHtml(status.id)
        }" onclick="togglePluginActivity(this.dataset.pluginId, this)">Show recent activity</button>
            ${
          status.origin !== "builtin"
            ? `<button type="button" class="btn btn--ghost btn--sm" data-plugin-id="${
              escapeHtml(status.id)
            }" onclick="checkPluginUpdate(this.dataset.pluginId, this)">Check for updates</button>`
            : ""
        }
          </div>
          <div id="plugin-update-result-${
          escapeHtml(status.id)
        }" style="margin-top:var(--sp-2);"></div>`
    }
      <div id="plugin-activity-${
      escapeHtml(status.id)
    }" style="display:none;margin-top:var(--sp-3);"></div>
    </section>`;
  }).join("");
}

function renderUnmanagedCustomTools(tools: UnmanagedCustomTool[]): string {
  const body = tools.length === 0
    ? `<p class="settings-note">No loose custom tool files installed.</p>`
    : `<div style="display:flex;flex-direction:column;gap:var(--sp-2);">${
      tools.map((tool) =>
        `<div style="display:flex;justify-content:space-between;gap:var(--sp-3);align-items:center;">
          <code>${escapeHtml(tool.filename)}</code>
          ${renderPluginBadge("Unmanaged", "badge-muted")}
        </div>`
      ).join("")
    }</div>`;

  return `<section class="theme-section">
    <h3 class="theme-section-title">Loose Custom Tools</h3>
    <p class="theme-section-desc">Files in <code>.psycheros/custom-tools/*.js</code> still load normally, but they do not carry plugin manifest metadata.</p>
    ${body}
  </section>`;
}

/**
 * Wrap a plugin's settings fragment in the standard settings chrome (header,
 * back button to /fragments/settings/plugins, content wrapper). Plugins must
 * NOT emit their own `<div class="settings-view">`, header, or back button —
 * that's what this wrapper provides. Plugins emit form sections, status
 * blocks, and HTMX-driven regions only.
 */
export function renderPluginOwnedSettings(
  pluginName: string,
  pluginId: string,
  innerFragment: string,
): string {
  return `<div class="settings-view">
    <div class="settings-header">
      <div class="settings-header-row">
        ${renderSettingsBackButton("/fragments/settings/plugins")}
        <div>
          <h1 class="settings-title">${escapeHtml(pluginName)}</h1>
          <p class="settings-desc">Plugin configuration &middot; <code>${
    escapeHtml(pluginId)
  }</code></p>
        </div>
      </div>
    </div>
    <div class="settings-content" id="settings-content">
      ${innerFragment}
    </div>
  </div>`;
}

export function renderPluginsSettings(
  statuses: PluginStatus[],
  unmanagedTools: UnmanagedCustomTool[] = [],
): string {
  return `<div class="settings-view">
    <div class="settings-header">
      <div class="settings-header-row">
        ${renderSettingsBackButton()}
        <div>
          <h1 class="settings-title">Plugins</h1>
          <p class="settings-desc">Trusted local extensions and external MCP servers</p>
        </div>
      </div>
    </div>
    ${renderPluginsTabs("plugins")}
    <div class="settings-content" id="settings-content">
      ${renderPluginsTabPanel(statuses, unmanagedTools, false)}
    </div>
  </div>`;
}

/** Plugins settings tab bar (Plugins | MCP Servers). */
function renderPluginsTabs(activeTab: string): string {
  const tabs = [
    {
      id: "plugins",
      label: "Plugins",
      path: "/fragments/settings/plugins/list",
    },
    {
      id: "mcp",
      label: "MCP Servers",
      path: "/fragments/settings/plugins/mcp",
    },
  ];
  return `<div class="settings-tabs">
    ${
    tabs.map((tab) =>
      `<button
        class="settings-tab${tab.id === activeTab ? " active" : ""}"
        hx-get="${tab.path}"
        hx-target="#settings-content"
        hx-swap="innerHTML"
        id="pluginstab-${tab.id}"
      >${tab.label}</button>`
    ).join("")
  }
  </div>`;
}

/** OOB active-state swap for the plugins tab bar (the vision-tabs pattern). */
function renderPluginsTabActiveState(activeTab: string): string {
  const entries: Array<[string, string, string]> = [
    ["plugins", "Plugins", "/fragments/settings/plugins/list"],
    ["mcp", "MCP Servers", "/fragments/settings/plugins/mcp"],
  ];
  return entries.map(([id, label, path]) =>
    `<button
      class="settings-tab${id === activeTab ? " active" : ""}"
      hx-get="${path}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-swap-oob="true"
      id="pluginstab-${id}"
    >${label}</button>`
  ).join("");
}

/** The Plugins tab panel (fragment body, no page wrapper). */
export function renderPluginsTabPanel(
  statuses: PluginStatus[],
  unmanagedTools: UnmanagedCustomTool[] = [],
  /** False for the page's first render: htmx performs out-of-band swaps
   * before the main one, when the tab bar is not in the page yet. */
  tabState = true,
): string {
  return `${tabState ? renderPluginsTabActiveState("plugins") : ""}
      <section class="theme-section" style="border-left:3px solid var(--c-accent);">
        <h3 class="theme-section-title">Before you install</h3>
        <p class="theme-section-desc" id="plugin-safety-banner">Plugins are trusted local code. They run inside the Psycheros process with full access to the entity's identity, memories, vault, and network — and prompt hooks can shape what the entity thinks each turn. Only install plugins you have personally vetted. See the <a href="https://psycherosai.github.io/Psycheros/psycheros/user-guide/#plugins" target="_blank" rel="noopener" style="color:var(--c-accent);">Plugins section of the User Guide</a> for how to vet a plugin before installing.</p>
      </section>

      <section class="theme-section">
        <h3 class="theme-section-title">Plugin Health</h3>
        <p class="theme-section-desc">At-a-glance status across every installed plugin. Numbers refresh with the page.</p>
        <div id="plugin-health-card"><p class="settings-note">Loading…</p></div>
      </section>

      <section class="theme-section">
        <h3 class="theme-section-title">Install Plugin</h3>
        <p class="theme-section-desc">Stage a plugin from a local zip or Git repository, review what it declares, then install it.</p>
        <p class="settings-note">Plugins run as trusted local code. Install code only from trusted sources because plugins can access the local filesystem, network, services, and plugin secrets. Portable exports do not include the plugin-secrets directory. Changes take effect after restart.</p>

        <div class="llm-fields">
          <form onsubmit="inspectPluginZip(event)" style="display:flex;gap:var(--sp-3);align-items:flex-end;flex-wrap:wrap;">
            <div class="llm-field" style="min-width:220px;">
              <label for="plugin-zip-input">Plugin zip</label>
              <input type="file" id="plugin-zip-input" accept=".zip,application/zip" class="settings-file-input" />
            </div>
            <button type="submit" class="btn btn--primary">Inspect Zip</button>
          </form>

          <form onsubmit="inspectPluginGit(event)" style="display:flex;gap:var(--sp-3);align-items:flex-end;flex-wrap:wrap;">
            <div class="llm-field" style="min-width:260px;flex:1;">
              <label for="plugin-git-url">Git repository URL</label>
              <input type="url" id="plugin-git-url" class="input-field llm-input" placeholder="https://github.com/author/plugin">
            </div>
            <div class="llm-field" style="min-width:160px;">
              <label for="plugin-git-ref">Branch or tag</label>
              <input type="text" id="plugin-git-ref" class="input-field llm-input" placeholder="default">
            </div>
            <button type="submit" class="btn btn--primary">Inspect Git</button>
          </form>
        </div>

        <div id="plugin-manager-review" style="display:none;margin-top:var(--sp-4);"></div>
      </section>

      <section class="theme-section">
        <h3 class="theme-section-title">Installed Plugins</h3>
        <p class="theme-section-desc">Loaded, degraded, compatibility-warning, pending-install, and pending-removal states appear here. Expand a plugin to see its recent activity log.</p>
        ${renderPluginRows(statuses)}
      </section>

      ${renderUnmanagedCustomTools(unmanagedTools)}
    `;
}

/**
 * The MCP Servers TAB panel (fragment body, no page wrapper) — the entity
 * as a client of external MCP servers (villages, mail systems, anything
 * speaking MCP). Cards + add form; discovery and per-tool opt-in are
 * client-side (psycheros.js talks to /api/mcp-servers).
 * docs/design/mcp-servers.md.
 */
export function renderMcpServersTab(mcp: {
  servers: Array<{
    id: string;
    name: string;
    enabled: boolean;
    transport: { type: string; command?: string; url?: string };
  }>;
  states: Array<{
    id: string;
    status: string;
    lastError?: string;
    tools: unknown[];
    resources: unknown[];
    prompts: unknown[];
  }>;
}): string {
  const servers = mcp?.servers ?? [];
  const states = new Map((mcp?.states ?? []).map((s) => [s.id, s]));
  const statusDot: Record<string, string> = {
    connected: "voice-status-dot--active",
    connecting: "voice-status-dot--connecting",
    error: "voice-status-dot--error",
    disabled: "",
  };
  const cards = servers.map((s) => {
    const st = states.get(s.id);
    const where = s.transport.type === "http"
      ? escapeHtml(s.transport.url ?? "")
      : escapeHtml(s.transport.command ?? "");
    const counts = st?.status === "connected"
      ? `${st.tools.length} tools, ${st.resources.length} resources, ${st.prompts.length} prompts`
      : st?.lastError
      ? escapeHtml(st.lastError)
      : st?.status ?? "";
    return `<div class="lovense-toy-card" id="mcp-server-${
      escapeHtml(s.id)
    }" style="display:block;">
      <div style="display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap;">
        <span class="voice-status-dot ${
      statusDot[st?.status ?? "disabled"] ?? ""
    }"></span>
        <strong style="font-size:var(--font-size-sm);">${
      escapeHtml(s.name || s.id)
    }</strong>
        <span style="font-size:var(--font-size-xs);color:var(--c-fg-muted);">${where}</span>
        <label style="margin-left:auto;display:flex;align-items:center;gap:var(--sp-1);font-size:var(--font-size-xs);cursor:pointer;">
          <input type="checkbox" ${
      s.enabled ? "checked" : ""
    } onchange="Psycheros.mcpToggleServer('${
      escapeHtml(s.id)
    }', this.checked)"> enabled
        </label>
      </div>
      <div style="font-size:var(--font-size-xs);color:var(--c-fg-muted);margin-top:var(--sp-1);">${counts}</div>
      <div style="display:flex;gap:var(--sp-2);margin-top:var(--sp-2);">
        <button class="btn btn--ghost btn--sm" onclick="Psycheros.mcpEditServer('${
      escapeHtml(s.id)
    }')">Configure</button>
        <button class="btn btn--ghost btn--sm" onclick="Psycheros.mcpRefresh('${
      escapeHtml(s.id)
    }')">Refresh</button>
        <button class="btn btn--danger btn--sm" onclick="Psycheros.mcpDeleteServer('${
      escapeHtml(s.id)
    }')">Remove</button>
      </div>
    </div>`;
  }).join("");

  return `${renderPluginsTabActiveState("mcp")}
  <section class="theme-section">
    <h3 class="theme-section-title">MCP Servers</h3>
    <p class="theme-section-desc">Connect the entity to external MCP servers — tools, resources, and prompts from other projects arrive as new capabilities. Same trust class as plugins: an MCP server is code the operator chose, with access to whatever it can reach. Tools are off until you opt in per tool.</p>
    <div style="display:flex;flex-direction:column;gap:var(--sp-2);">
      ${cards || '<p class="settings-note">No MCP servers configured yet.</p>'}
    </div>
    <div style="margin-top:var(--sp-3);">
      <button class="btn btn--ghost btn--sm" onclick="Psycheros.mcpAddServer()">+ Add MCP Server</button>
    </div>
    <div id="mcp-editor" style="display:none;margin-top:var(--sp-3);"></div>
  </section>`;
}

export interface GeneralSettings {
  entityName: string;
  userName: string;
  timezone: string;
  /** UI text-size multiplier (0.85–1.5, default 1) — accessibility. */
  textScale?: number;
  /** UI line-height multiplier (0.8–1.6, default 1). */
  lineHeight?: number;
  /** Conversation font — an id from CHAT_FONTS (chat-font.ts); absent or
   * unknown reads as the default. */
  chatFont?: string;
}

/**
 * Timezone picker entries — one representative per (offset, DST class),
 * offset-first at render time. Live-computed offsets mean a DST zone sits
 * at its current offset (PST → UTC-8, PDT → UTC-7) while no-DST zones
 * never move, and the offset disambiguates duplicate codes (US CST at
 * UTC-6, China's CST at UTC+8).
 */
const TZ_PICKER_ZONES: Array<{ zone: string; std: string; dst?: string }> = [
  { zone: "Pacific/Pago_Pago", std: "SST" },
  { zone: "Pacific/Honolulu", std: "HST" },
  { zone: "America/Anchorage", std: "AKST", dst: "AKDT" },
  { zone: "America/Los_Angeles", std: "PST", dst: "PDT" },
  { zone: "America/Denver", std: "MST", dst: "MDT" },
  { zone: "America/Phoenix", std: "MST" },
  { zone: "America/Chicago", std: "CST", dst: "CDT" },
  { zone: "America/Regina", std: "CST" },
  { zone: "America/New_York", std: "EST", dst: "EDT" },
  { zone: "America/Bogota", std: "COT" },
  { zone: "America/Halifax", std: "AST", dst: "ADT" },
  { zone: "America/Curacao", std: "AST" },
  { zone: "America/St_Johns", std: "NST", dst: "NDT" },
  { zone: "America/Sao_Paulo", std: "BRT" },
  { zone: "UTC", std: "UTC" },
  { zone: "Europe/London", std: "GMT", dst: "BST" },
  { zone: "Atlantic/Azores", std: "AZOT", dst: "AZOST" },
  { zone: "Atlantic/Cape_Verde", std: "CVT" },
  { zone: "Europe/Berlin", std: "CET", dst: "CEST" },
  { zone: "Africa/Lagos", std: "WAT" },
  { zone: "Europe/Athens", std: "EET", dst: "EEST" },
  { zone: "Africa/Johannesburg", std: "SAST" },
  { zone: "Europe/Moscow", std: "MSK" },
  { zone: "Asia/Tehran", std: "IRST" },
  { zone: "Asia/Dubai", std: "GST" },
  { zone: "Asia/Kabul", std: "AFT" },
  { zone: "Asia/Karachi", std: "PKT" },
  { zone: "Asia/Kolkata", std: "IST" },
  { zone: "Asia/Kathmandu", std: "NPT" },
  { zone: "Asia/Dhaka", std: "BST" },
  { zone: "Asia/Yangon", std: "MMT" },
  { zone: "Asia/Bangkok", std: "ICT" },
  { zone: "Asia/Shanghai", std: "CST" },
  { zone: "Asia/Tokyo", std: "JST" },
  { zone: "Asia/Seoul", std: "KST" },
  { zone: "Australia/Adelaide", std: "ACST", dst: "ACDT" },
  { zone: "Australia/Darwin", std: "ACST" },
  { zone: "Australia/Sydney", std: "AEST", dst: "AEDT" },
  { zone: "Australia/Brisbane", std: "AEST" },
  { zone: "Pacific/Auckland", std: "NZST", dst: "NZDT" },
  { zone: "Pacific/Tongatapu", std: "TOT" },
  { zone: "Pacific/Kiritimati", std: "LINT" },
];

/** `UTC − local` offset in minutes for `zone` at `at` (positive → local
 * behind UTC). Same technique as the scheduler's evaluator. */
function tzPickerOffsetMinutes(zone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "shortOffset",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const tzValue = parts.find((p) => p.type === "timeZoneName")?.value;
  if (!tzValue || tzValue === "GMT" || tzValue === "UTC") return 0;
  const match = tzValue.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!match) return 0;
  const sign = match[1] === "+" ? -1 : 1;
  const hours = parseInt(match[2], 10);
  const minutes = match[3] ? parseInt(match[3], 10) : 0;
  return sign * (hours * 60 + minutes);
}

function formatTzOffsetLabel(utcMinusLocal: number): string {
  const total = -utcMinusLocal;
  const sign = total < 0 ? "-" : "+";
  const abs = Math.abs(total);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

function renderTimezoneOptions(selected: string): string {
  const now = new Date();
  const year = now.getUTCFullYear();
  const jan = new Date(Date.UTC(year, 0, 15));
  const jul = new Date(Date.UTC(year, 6, 15));

  const entries = TZ_PICKER_ZONES.map((e) => {
    const off = tzPickerOffsetMinutes(e.zone, now);
    let code = e.std;
    if (e.dst) {
      const janOff = tzPickerOffsetMinutes(e.zone, jan);
      const julOff = tzPickerOffsetMinutes(e.zone, jul);
      // Smaller UTC−local = local further ahead = the summer side.
      const summer = Math.min(janOff, julOff);
      if (janOff !== julOff && off === summer) code = e.dst;
    }
    return { zone: e.zone, off, code, noDst: !e.dst };
  }).sort((a, b) => a.off - b.off);

  const lines = entries.map((e) =>
    `<option value="${e.zone}"${selected === e.zone ? " selected" : ""}>${
      formatTzOffsetLabel(e.off)
    } · ${e.code}${e.noDst ? " (no DST)" : ""}</option>`
  );

  // A saved zone from an older picker (or an exotic choice) stays
  // visible rather than silently deselecting.
  if (selected && !TZ_PICKER_ZONES.some((e) => e.zone === selected)) {
    lines.unshift(
      `<option value="${escapeHtml(selected)}" selected>${
        formatTzOffsetLabel(tzPickerOffsetMinutes(selected, now))
      } · ${escapeHtml(selected)}</option>`,
    );
  }
  return lines.join("\n");
}

/**
 * The conversation font controls of the Theme tab. The upload and remove
 * endpoints (routes.ts) send this same block back so the browser can swap it
 * in place. Each option carries its stack, so applying a choice needs no
 * round trip.
 */
export function renderChatFontControls(
  settings: GeneralSettings,
  uploaded: UploadedFont | null,
): string {
  const selected = resolveChatFont(settings.chatFont, !!uploaded);
  const options = CHAT_FONTS
    .filter((font) => font.id !== "custom" || uploaded !== null)
    .map((font) => {
      const label = font.id === "custom" && uploaded
        ? `Your font — ${uploaded.name}`
        : font.label;
      return `<option value="${font.id}" data-font="${escapeHtml(font.stack)}"${
        font.id === selected.id ? " selected" : ""
      }>${escapeHtml(label)}</option>`;
    })
    .join("\n          ");
  const uploadButton = (text: string, id: string) =>
    `<button type="button" class="btn btn--ghost btn--sm" onclick="document.getElementById('${id}').click()">${text}</button>
            <input type="file" id="${id}" class="chat-font-file" accept=".ttf,.otf,.woff,.woff2" onchange="uploadChatFont(this)">`;
  const uploadRow = uploaded
    ? `
          <div class="chat-font-upload-row">
            <span>Your font: <strong>${
      escapeHtml(uploaded.name)
    }</strong> <span class="llm-field-hint">(${
      formatFontSize(uploaded.bytes)
    })</span></span>
            ${uploadButton("Replace", "chat-font-file")}
            <button type="button" class="btn btn--ghost btn--sm" onclick="removeChatFont()">Remove</button>
          </div>`
    : `
          <div class="chat-font-upload-row">
            ${uploadButton("Upload your own font", "chat-font-file")}
            <span class="llm-field-hint">.ttf, .otf, .woff or .woff2, up to 10 MB</span>
          </div>`;
  return `<div class="llm-fields" id="chat-font-controls">
        <div class="llm-field">
          <label for="general-chat-font">Conversation font</label>
          <select id="general-chat-font" class="input-field llm-input" onchange="previewChatFont()">
          ${options}
          </select>
          <p class="chat-font-preview" id="general-chat-font-preview"${
    selected.stack ? ` style="font-family:${escapeHtml(selected.stack)}"` : ""
  }>The quick brown fox jumps over the lazy dog.</p>
          <span class="llm-field-hint">Changes the conversation and the message box, nothing else.</span>
        </div>
        <div class="llm-field">
          <span class="llm-field-hint">Your own font, for when none of these is right.</span>${uploadRow}
          <div id="chat-font-status" class="settings-status"></div>
        </div>
      </div>`;
}

function formatFontSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function renderGeneralSettings(
  settings: GeneralSettings,
  uploaded: UploadedFont | null = null,
): string {
  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">General Settings</h1>
        <p class="settings-desc">Display names, chat configuration, and appearance</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">

    <div class="settings-tabs">
      <button class="settings-tab active" data-tab="general" onclick="switchGeneralTab('general')">General</button>
      <button class="settings-tab" data-tab="theme" onclick="switchGeneralTab('theme')">Theme</button>
      <button class="settings-tab" data-tab="notifications" onclick="switchGeneralTab('notifications');PsycherosNotifications.refresh()">Notifications</button>
    </div>

    <div id="general-tab-general" class="general-tab-panel">

    <section class="theme-section">
      <h3 class="theme-section-title">Display Names</h3>
      <p class="theme-section-desc">Customize how names appear in the chat interface</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="general-entity-name">Entity Name</label>
          <input type="text" id="general-entity-name" class="input-field llm-input" value="${
    escapeHtml(settings.entityName)
  }" placeholder="Assistant">
        </div>
        <div class="llm-field">
          <label for="general-user-name">Your Name</label>
          <input type="text" id="general-user-name" class="input-field llm-input" value="${
    escapeHtml(settings.userName)
  }" placeholder="You">
        </div>
      </div>
    </section>

    <section class="theme-section">
      <h3 class="theme-section-title">Timezone</h3>
      <p class="theme-section-desc">Used for message timestamps, daily memory summarization, and pulse schedules. Offsets shown are current — DST-observing zones shift with the seasons automatically. System Default follows this machine's clock; in a Docker container set the TZ environment variable (containers usually default to UTC).</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="general-timezone">Timezone</label>
          <select id="general-timezone" class="input-field llm-input">
            <option value=""${
    settings.timezone === "" ? " selected" : ""
  }>System Default — ${
    (() => {
      // What System Default resolves to: the machine's own zone
      // (TZ env → system), never the configured display zone.
      const resolved = Deno.env.get("TZ") ||
        Intl.DateTimeFormat().resolvedOptions().timeZone;
      return `${resolved} (${
        formatTzOffsetLabel(tzPickerOffsetMinutes(resolved, new Date()))
      })`;
    })()
  }</option>
            ${renderTimezoneOptions(settings.timezone)}
          </select>
        </div>
      </div>
    </section>

    <section class="theme-section">
      <h3 class="theme-section-title">What's New</h3>
      <p class="theme-section-desc">Release notes from the project — shown automatically after an update. Open them again anytime.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <button class="btn" onclick="WhatsNew.open()">View release notes</button>
        </div>
      </div>
    </section>

    <div style="margin-top: 16px;">
      <button class="btn btn--primary" onclick="saveGeneralSettings()">Save Changes</button>
    </div>

    <!-- Status messages -->
    <div id="general-settings-status" class="settings-status"></div>

    </div>

    <div id="general-tab-theme" class="general-tab-panel" style="display:none;">

    <!-- Theme Studio Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Theme</h3>
      <p class="theme-section-desc">Pick a palette, generate one from a seed color, or craft your own</p>

      <div class="studio-tabs" id="studio-tabs">
        <button type="button" class="studio-tab active" data-studio-mode="presets">Presets</button>
        <button type="button" class="studio-tab" data-studio-mode="generate">Generate</button>
        <button type="button" class="studio-tab" data-studio-mode="custom">Custom</button>
      </div>

      <div class="studio-panel" id="studio-panel-presets">
        <div class="studio-preset-grid" id="studio-preset-grid"></div>
      </div>

      <div class="studio-panel" id="studio-panel-generate" style="display:none;">
        <div class="studio-seed-row">
          <input type="color" id="gen-seed-color" class="color-picker" value="#a855f7" aria-label="Seed color">
          <input type="text" id="gen-seed-hex" class="color-hex-input" placeholder="#a855f7" maxlength="7" aria-label="Seed color hex">
          <button type="button" class="btn btn--ghost btn--sm" onclick="studioSurprise()">Surprise me</button>
        </div>
        <div class="studio-rule-row" id="gen-rules">
          <button type="button" class="studio-chip active" data-rule="complementary">Complementary</button>
          <button type="button" class="studio-chip" data-rule="analogous">Analogous</button>
          <button type="button" class="studio-chip" data-rule="triadic">Triadic</button>
          <button type="button" class="studio-chip" data-rule="tetradic">Tetradic</button>
        </div>
        <div class="studio-mode-row" id="gen-mode">
          <button type="button" class="studio-chip active" data-mode="dark">Dark</button>
          <button type="button" class="studio-chip" data-mode="light">Light</button>
        </div>
        <label class="studio-slider-row">
          <span>Tint neutrals</span>
          <input type="range" id="gen-tint" min="0" max="100" value="0" oninput="studioTintInput(this)">
          <span id="gen-tint-value">0%</span>
        </label>
        <div class="studio-preview" id="gen-preview" aria-label="Generated palette preview"></div>
        <button type="button" class="btn btn--primary btn--sm" onclick="studioApplyGenerated()">Apply generated palette</button>
      </div>

      <div class="studio-panel" id="studio-panel-custom" style="display:none;">
        <div id="studio-custom-slots"></div>
      </div>

      <div class="studio-contrast-row" id="studio-contrast"></div>

      <div class="studio-actions">
        <button type="button" class="btn btn--ghost btn--sm" onclick="studioExport()">Export</button>
        <button type="button" class="btn btn--ghost btn--sm" onclick="document.getElementById('studio-import-file').click()">Import</button>
        <input type="file" id="studio-import-file" accept="application/json,.json" onchange="studioImport(this)" hidden>
        <button type="button" class="btn btn--ghost btn--sm" onclick="Theme.reset(); initAppearance();">Reset to Default</button>
      </div>
    </section>

    <!-- Background Image Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Background Image</h3>
      <p class="theme-section-desc">Add a background image for a personalized look</p>

      <div class="bg-controls">
        <div class="bg-url-input">
          <input type="url" id="bg-url" class="input-field" placeholder="Enter image URL...">
          <button class="btn btn--primary btn--sm" onclick="applyBackgroundUrl()">Apply URL</button>
        </div>

        <div class="bg-upload-area">
          <span class="bg-upload-label">Or upload an image:</span>
          <label class="btn btn--ghost btn--sm upload-btn">
            <input type="file" id="bg-file-input" accept="image/*" onchange="handleBackgroundUpload(this)" hidden>
            Choose File
          </label>
        </div>

        <div class="bg-gallery" id="bg-gallery">
          <!-- Populated by JS -->
        </div>

        <div class="bg-sliders">
          <div class="slider-group">
            <label for="bg-blur">Blur</label>
            <input type="range" id="bg-blur" min="0" max="50" value="0" oninput="updateBgBlur(this.value)">
            <span id="bg-blur-value">0px</span>
          </div>
          <div class="slider-group">
            <label for="bg-overlay">Overlay</label>
            <input type="range" id="bg-overlay" min="0" max="100" value="0" oninput="updateBgOverlay(this.value)">
            <span id="bg-overlay-value">0%</span>
          </div>
        </div>

        <button class="btn btn--ghost btn--sm" onclick="clearBackground()">Clear Background</button>
      </div>
    </section>

    <!-- Decor Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Decor</h3>
      <p class="theme-section-desc">Optional edges for message bubbles</p>
      <div class="studio-decor-row" id="studio-decor-row">
        <button type="button" class="studio-decor-card" data-decor="none" title="No edge">
          <span class="studio-decor-preview" data-decor-preview="none"></span>
          <span class="studio-decor-name">None</span>
        </button>
        <button type="button" class="studio-decor-card" data-decor="lace" title="Scalloped lace edge">
          <span class="studio-decor-preview" data-decor-preview="lace"></span>
          <span class="studio-decor-name">Lace</span>
        </button>
        <button type="button" class="studio-decor-card" data-decor="stamp" title="Perforated stamp edge">
          <span class="studio-decor-preview" data-decor-preview="stamp"></span>
          <span class="studio-decor-name">Stamp</span>
        </button>
      </div>
    </section>

    <!-- Glass Effect Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Glass Effect</h3>
      <p class="theme-section-desc">Enable frosted glass effect on UI panels when background is active</p>
      <label class="toggle-label">
        <input type="checkbox" id="glass-toggle" role="switch" aria-label="Enable Glass Effect" onchange="toggleGlass(this.checked)">
        <span class="toggle-slider"></span>
        <span class="toggle-text">Enable Glass Effect</span>
      </label>
    </section>

    <!-- Status messages -->
    <section class="theme-section">
      <h3 class="theme-section-title">Text &amp; readability</h3>
      <p class="theme-section-desc">Text size and line spacing apply everywhere; the conversation font changes the messages and the message box only. Everything here applies immediately and saves on its own (no save button). The avatar's stacked-view text knobs multiply on top of these.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="general-text-size">Text size — <span id="general-text-size-value">${
    Math.round((settings.textScale ?? 1) * 100)
  }%</span></label>
          <input type="range" id="general-text-size" min="85" max="150" step="5" value="${
    Math.round((settings.textScale ?? 1) * 100)
  }" oninput="previewTextScales()">
        </div>
        <div class="llm-field">
          <label for="general-line-height">Line height — <span id="general-line-height-value">${
    Math.round((settings.lineHeight ?? 1) * 100)
  }%</span></label>
          <input type="range" id="general-line-height" min="80" max="160" step="5" value="${
    Math.round((settings.lineHeight ?? 1) * 100)
  }" oninput="previewTextScales()">
        </div>
      </div>
      ${renderChatFontControls(settings, uploaded)}
    </section>

    <div id="appearance-status" class="settings-status"></div>

    </div>

    <div id="general-tab-notifications" class="general-tab-panel" style="display:none;">

    <section class="theme-section">
      <h3 class="theme-section-title">Desktop Notifications</h3>
      <p class="theme-section-desc">Shows a desktop notification when the entity sends a message and this window isn't the active one.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label class="toggle-label">
            <input type="checkbox" id="notif-enabled" role="switch" aria-label="Desktop notifications" onchange="PsycherosNotifications.toggle(this.checked)">
            <span class="toggle-slider"></span>
            <span class="toggle-text">Enable desktop notifications</span>
          </label>
        </div>
        <div class="llm-field">
          <label class="toggle-label">
            <input type="checkbox" id="notif-preview" role="switch" aria-label="Show message preview" onchange="PsycherosNotifications.preview(this.checked)">
            <span class="toggle-slider"></span>
            <span class="toggle-text">Show message preview</span>
          </label>
        </div>
        <p class="theme-section-desc">Preview off keeps every notification to a plain "New message" — the safer setting for lock screens and shared displays.</p>
        <div class="llm-field" style="display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap;">
          <button class="btn btn--sm" onclick="PsycherosNotifications.test()">Send test notification</button>
          <span id="notif-permission" class="theme-section-desc"></span>
        </div>
        <div id="notif-status" class="settings-status"></div>
      </div>
    </section>

    </div>

  </div>
</div>


<script>
function switchGeneralTab(tab) {
  document.querySelectorAll('#settings-content .settings-tab[data-tab]').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('.general-tab-panel').forEach(p => p.style.display = p.id === 'general-tab-' + tab ? '' : 'none');
}

// General tab logic
(function() {
  const sel = document.getElementById('general-timezone');
  if (sel && window.PsycherosSettings && window.PsycherosSettings.timezone) {
    sel.value = window.PsycherosSettings.timezone;
  }
})();

// previewTextScales lives in psycheros.js (globalThis) — HTMX does not
// reliably re-execute inline scripts in swapped fragments.

async function saveGeneralSettings() {
  const entityName = document.getElementById('general-entity-name').value.trim();
  const userName = document.getElementById('general-user-name').value.trim();
  const timezone = document.getElementById('general-timezone').value;
  const sizeEl = document.getElementById('general-text-size');
  const lineEl = document.getElementById('general-line-height');
  const textScale = sizeEl ? parseInt(sizeEl.value, 10) / 100 : 1;
  const lineHeight = lineEl ? parseInt(lineEl.value, 10) / 100 : 1;

  try {
    const res = await fetch('/api/general-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entityName, userName, timezone, textScale, lineHeight }),
    });
    const data = await res.json();
    const el = document.getElementById('general-settings-status');
    if (!el) return;
    if (data.success) {
      el.className = 'settings-status visible success';
      el.textContent = 'Settings saved successfully';
      setTimeout(() => { el.className = 'settings-status'; }, 3000);
      if (window.PsycherosSettings) {
        window.PsycherosSettings.entityName = entityName || 'Assistant';
        window.PsycherosSettings.userName = userName || 'You';
        window.PsycherosSettings.timezone = timezone;
      }
    } else {
      el.className = 'settings-status visible error';
      el.textContent = data.error || 'Failed to save settings';
    }
  } catch {
    const el = document.getElementById('general-settings-status');
    if (!el) return;
    el.className = 'settings-status visible error';
    el.textContent = 'Failed to save settings';
  }
}

// Theme tab logic
function showAppearanceStatus(type, message) {
  const el = document.getElementById('appearance-status');
  if (!el) return;
  el.className = 'settings-status visible ' + type;
  el.textContent = message;
  if (type !== 'error') {
    setTimeout(() => { el.className = 'settings-status'; }, 3000);
  }
}

// --- Theme Studio ---
// NOTE: fragment scripts re-execute on every HTMX swap — top-level
// declarations must be var/function (redeclare-safe), never const/let
// (a re-run SyntaxError kills the whole script and the Studio never mounts).
var STUDIO_SLOT_META = [
  { key: 'bg', label: 'Background' },
  { key: 'fg', label: 'Text' },
  { key: 'accent', label: 'Accent' },
  { key: 'highlight', label: 'Highlight' },
  { key: 'success', label: 'Success' },
  { key: 'warning', label: 'Warning' },
  { key: 'error', label: 'Alert' },
];

var STUDIO_STRIP_WEIGHTS = { bg: 3, accent: 2, highlight: 1, success: 1, warning: 1 };

// Stripes preview the EFFECTIVE palette (post-derivation, including the
// accent-collision clearance), not the raw picked slots — a preview must
// show what actually applies.
function studioEffectiveSlots(slots) {
  return globalThis.ColorMath ? ColorMath.deriveTokens(slots).slots : slots;
}

function studioStrip(slots) {
  const eff = studioEffectiveSlots(slots);
  return Object.entries(STUDIO_STRIP_WEIGHTS).map(([k, w]) =>
    '<span style="background:' + eff[k] + ';flex:' + w + '"></span>').join('');
}

function studioGenState() {
  return {
    seed: document.getElementById('gen-seed-hex').value,
    rule: document.querySelector('#gen-rules .studio-chip.active')?.dataset.rule || 'complementary',
    mode: document.querySelector('#gen-mode .studio-chip.active')?.dataset.mode || 'dark',
    tintNeutrals: parseInt(document.getElementById('gen-tint').value) / 100,
  };
}

// Preview of what applyGenerator would produce, without touching Theme state.
function studioPreviewSlots(gen) {
  const pair = ColorMath.harmony(gen.seed, gen.rule);
  if (!pair) return null;
  const isDark = gen.mode !== 'light';
  const baseNeutrals = isDark ? { bg: '#000000', fg: '#e8e8e8' } : { bg: '#f7f4f2', fg: '#292524' };
  return {
    bg: ColorMath.mix(baseNeutrals.bg, gen.seed, (isDark ? 0.05 : 0.04) * gen.tintNeutrals),
    fg: baseNeutrals.fg,
    accent: gen.seed,
    highlight: pair.highlight,
    ...ColorMath.semanticDefaults(isDark),
  };
}

function studioPreview() {
  const slots = studioPreviewSlots(studioGenState());
  const el = document.getElementById('gen-preview');
  if (el) el.innerHTML = slots ? studioStrip(slots) : '';
}

function studioApplyGenerated() {
  const gen = studioGenState();
  if (!ColorMath.harmony(gen.seed, gen.rule)) {
    showAppearanceStatus('error', 'Enter a valid seed color (#rrggbb)');
    return;
  }
  Theme.applyGenerator(gen);
  initAppearance();
}

function studioSurprise() {
  const seed = ColorMath.randomSeed();
  document.getElementById('gen-seed-color').value = seed;
  document.getElementById('gen-seed-hex').value = seed;
  studioPreview();
}

function studioTintInput(input) {
  document.getElementById('gen-tint-value').textContent = input.value + '%';
  studioPreview();
}

function studioSwitchMode(mode) {
  document.querySelectorAll('#studio-tabs .studio-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.studioMode === mode);
  });
  document.getElementById('studio-panel-presets').style.display = mode === 'presets' ? '' : 'none';
  document.getElementById('studio-panel-generate').style.display = mode === 'generate' ? '' : 'none';
  document.getElementById('studio-panel-custom').style.display = mode === 'custom' ? '' : 'none';
}

function studioBuildPresets(theme) {
  const grid = document.getElementById('studio-preset-grid');
  if (!grid) return;
  const presets = Theme.getPresets();
  grid.innerHTML = Object.entries(presets).map(([id, p]) => {
    const active = theme.source === 'preset' && theme.presetId === id;
    return '<button type="button" class="studio-preset-card' + (active ? ' active' : '') + '" data-preset="' + id + '"' +
      ' title="' + p.name + '">' +
      '<span class="studio-preset-strip">' + studioStrip(p.slots) + '</span>' +
      '<span class="studio-preset-name">' + id.charAt(0).toUpperCase() + id.slice(1) + '</span>' +
      '<span class="studio-preset-mode">' + (p.dark ? 'dark' : 'light') + '</span>' +
      '</button>';
  }).join('');
  grid.querySelectorAll('.studio-preset-card').forEach(card => {
    card.onclick = () => {
      Theme.setPreset(card.dataset.preset);
      initAppearance();
    };
  });
}

function studioBuildDecor(theme) {
  document.querySelectorAll('#studio-decor-row .studio-decor-card').forEach(card => {
    card.classList.toggle('active', card.dataset.decor === theme.decor);
    card.onclick = () => {
      Theme.setDecor(card.dataset.decor);
      initAppearance();
    };
  });
}

function studioBuildCustomSlots(theme) {
  const wrap = document.getElementById('studio-custom-slots');
  if (!wrap) return;
  wrap.innerHTML = STUDIO_SLOT_META.map(m =>
    '<div class="studio-slot-row">' +
    '<span class="studio-slot-label">' + m.label + '</span>' +
    '<input type="text" class="color-hex-input" data-slot-hex="' + m.key + '" value="' + theme.slots[m.key] + '" maxlength="7" aria-label="' + m.label + ' hex">' +
    '<input type="color" class="color-picker" data-slot-color="' + m.key + '" value="' + theme.slots[m.key] + '" aria-label="' + m.label + ' color">' +
    '</div>'
  ).join('');
  wrap.querySelectorAll('[data-slot-color]').forEach(picker => {
    const hexInput = wrap.querySelector('[data-slot-hex="' + picker.dataset.slotColor + '"]');
    picker.oninput = () => { hexInput.value = picker.value; };
    picker.onchange = () => studioSetSlot(picker.dataset.slotColor, picker.value);
  });
  wrap.querySelectorAll('[data-slot-hex]').forEach(hexInput => {
    hexInput.onchange = () => {
      if (/^#[0-9a-fA-F]{6}$/.test(hexInput.value)) {
        studioSetSlot(hexInput.dataset.slotHex, hexInput.value);
      }
    };
  });
}

function studioSetSlot(key, hex) {
  const slots = { ...Theme.get().slots, [key]: hex };
  Theme.setSlots(slots);
  initAppearance();
}

function studioFixWarning(pair) {
  const theme = Theme.get();
  const slots = { ...theme.slots };
  if (pair === 'fg/bg') {
    slots.fg = ColorMath.fixContrast(slots.fg, slots.bg, 4.5);
  } else if (pair === 'accent/bg') {
    slots.accent = ColorMath.fixContrast(slots.accent, slots.bg, 3);
  } else if (pair === 'highlight/bg') {
    slots.highlight = ColorMath.fixContrast(slots.highlight, slots.bg, 3);
  } else {
    return;
  }
  Theme.setSlots(slots);
  initAppearance();
}

function studioRenderContrast() {
  const el = document.getElementById('studio-contrast');
  if (!el) return;
  const computed = Theme.getComputed();
  const warnings = computed.warnings || [];
  if (warnings.length === 0) {
    el.innerHTML = '<span class="studio-contrast-chip ok">Contrast OK</span>';
    return;
  }
  el.innerHTML = warnings.map(w =>
    '<span class="studio-contrast-chip low">' + w.pair + ' ' + w.ratio + ':1' +
    (w.pair.includes('/') ? ' <button type="button" data-fix="' + w.pair + '">Fix</button>' : '') +
    '</span>'
  ).join('');
  el.querySelectorAll('[data-fix]').forEach(btn => {
    btn.onclick = () => studioFixWarning(btn.dataset.fix);
  });
}

function studioExport() {
  const blob = new Blob([Theme.exportTheme()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'psycheros-theme.json';
  a.click();
  URL.revokeObjectURL(url);
}

function studioImport(input) {
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  file.text().then(text => {
    if (Theme.importTheme(text)) {
      showAppearanceStatus('success', 'Theme imported');
      initAppearance();
    } else {
      showAppearanceStatus('error', 'Could not read that theme file');
    }
  });
}

function initAppearance() {
  const theme = Theme.get();

  document.querySelectorAll('#studio-tabs .studio-tab').forEach(tab => {
    tab.onclick = () => studioSwitchMode(tab.dataset.studioMode);
  });
  const startMode = theme.source === 'preset' ? 'presets' : theme.source === 'generated' ? 'generate' : 'custom';
  studioSwitchMode(startMode);

  studioBuildPresets(theme);
  studioBuildCustomSlots(theme);
  studioBuildDecor(theme);
  studioRenderContrast();

  const seedColor = document.getElementById('gen-seed-color');
  const seedHex = document.getElementById('gen-seed-hex');
  if (seedColor && !seedColor.dataset.wired) {
    seedColor.dataset.wired = '1';
    seedColor.oninput = () => { seedHex.value = seedColor.value; studioPreview(); };
    seedColor.onchange = studioPreview;
    seedHex.oninput = () => {
      if (/^#[0-9a-fA-F]{6}$/.test(seedHex.value)) { seedColor.value = seedHex.value; studioPreview(); }
    };
    document.querySelectorAll('#gen-rules .studio-chip').forEach(chip => {
      chip.onclick = () => {
        document.querySelectorAll('#gen-rules .studio-chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        studioPreview();
      };
    });
    document.querySelectorAll('#gen-mode .studio-chip').forEach(chip => {
      chip.onclick = () => {
        document.querySelectorAll('#gen-mode .studio-chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        studioPreview();
      };
    });
  }
  if (theme.source === 'generated' && theme.generator) {
    seedColor.value = theme.generator.seed;
    seedHex.value = theme.generator.seed;
    document.querySelectorAll('#gen-rules .studio-chip').forEach(c =>
      c.classList.toggle('active', c.dataset.rule === theme.generator.rule));
    document.querySelectorAll('#gen-mode .studio-chip').forEach(c =>
      c.classList.toggle('active', c.dataset.mode === theme.generator.mode));
    document.getElementById('gen-tint').value = Math.round(theme.generator.tintNeutrals * 100);
    document.getElementById('gen-tint-value').textContent = Math.round(theme.generator.tintNeutrals * 100) + '%';
  } else if (seedHex && !seedHex.value) {
    seedHex.value = theme.slots.accent;
    seedColor.value = theme.slots.accent;
  }
  studioPreview();

  const bgBlur = document.getElementById('bg-blur');
  const bgOverlay = document.getElementById('bg-overlay');
  const glassToggle = document.getElementById('glass-toggle');
  bgBlur.value = theme.bgBlur;
  bgOverlay.value = Math.round(theme.bgOverlayOpacity * 100);
  glassToggle.checked = theme.glassEnabled;
  document.getElementById('bg-blur-value').textContent = theme.bgBlur + 'px';
  document.getElementById('bg-overlay-value').textContent = Math.round(theme.bgOverlayOpacity * 100) + '%';

  loadBackgroundGallery();
}
initAppearance();

function updateBgBlur(value) {
  document.getElementById('bg-blur-value').textContent = value + 'px';
  Theme.setBackgroundBlur(parseInt(value));
}

function updateBgOverlay(value) {
  document.getElementById('bg-overlay-value').textContent = value + '%';
  Theme.setBackgroundOverlay(parseInt(value) / 100);
}

function toggleGlass(enabled) {
  Theme.setGlassEnabled(enabled);
}

async function applyBackgroundUrl() {
  const url = document.getElementById('bg-url').value.trim();
  if (url) {
    Theme.setBackground(url);
    await loadBackgroundGallery();
  }
}

function handleBackgroundUpload(input) {
  if (input.files && input.files[0]) {
    uploadBackground(input.files[0]);
  }
}

async function uploadBackground(file) {
  const result = await Theme.uploadBackground(file);
  if (result.success) {
    Theme.setBackground(result.url);
    await loadBackgroundGallery();
  } else {
    showAppearanceStatus('error', 'Upload failed: ' + result.error);
  }
}

function escapeAttr(s) {
  return s.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function loadBackgroundGallery() {
  const gallery = document.getElementById('bg-gallery');
  const backgrounds = await Theme.listBackgrounds();
  const currentTheme = Theme.get();

  gallery.innerHTML = backgrounds.map(bg => \`
    <div class="bg-gallery-item \${currentTheme.bgImage === bg.url ? 'active' : ''}" onclick="selectBackground('\${escapeAttr(bg.url)}')">
      <img src="\${escapeAttr(bg.url)}" alt="\${escapeAttr(bg.filename)}">
      <button class="delete-btn" onclick="event.stopPropagation(); deleteBackground('\${escapeAttr(bg.filename)}')" title="Delete">×</button>
    </div>
  \`).join('');
}

function selectBackground(url) {
  Theme.setBackground(url);
  document.querySelectorAll('.bg-gallery-item').forEach(el => {
    el.classList.toggle('active', el.querySelector('img').src === url);
  });
}

async function deleteBackground(filename) {
  if (confirm('Delete this background image?')) {
    const result = await Theme.deleteBackground(filename);
    if (result.success) {
      const theme = Theme.get();
      if (theme.bgImage && theme.bgImage.includes(filename)) {
        Theme.setBackground(null);
      }
      await loadBackgroundGallery();
    } else {
      showAppearanceStatus('error', 'Delete failed: ' + result.error);
    }
  }
}

function clearBackground() {
  Theme.setBackground(null);
  document.getElementById('bg-url').value = '';
  document.querySelectorAll('.bg-gallery-item').forEach(el => el.classList.remove('active'));
}
</script>`;
}

// =============================================================================
// Situational Awareness Settings
// =============================================================================

/**
 * Render the Situational Awareness settings page with two tabs:
 * Signals (sensor data config) and Webhooks (event rules).
 */
export function renderSASettings(
  settings: { enabled: boolean },
  bleSettings?: import("../llm/ble-settings.ts").BLESettings,
  eventRules?: import("../wearable/event-rules.ts").EventRule[],
  pulses?: import("../types.ts").PulseRow[],
): string {
  const connectedIds = getWearableConnectionManager().connectedDeviceIds;
  const devicesWithStreams = (bleSettings?.devices ?? []).filter(
    (d) => d.streams && Object.keys(d.streams).length > 0,
  );

  // Collect all unique stream IDs across devices
  const allStreamIds = [
    ...new Set(
      devicesWithStreams.flatMap((d) => Object.keys(d.streams ?? {})),
    ),
  ];
  const streamOptions = allStreamIds.map((id) =>
    `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`
  ).join("\n");
  const pulseOptions = (pulses ?? []).map((p) =>
    `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`
  ).join("\n");

  const dataStreamsSection = devicesWithStreams.length > 0
    ? `<section class="theme-section">
      <h3 class="theme-section-title">Data Streams</h3>
      <p class="theme-section-desc">Toggle which data streams from connected wearables appear in my situational awareness</p>
      <div class="llm-fields">
        ${
      devicesWithStreams.map((device) => {
        const isConnected = connectedIds.includes(device.id);
        return `<div class="llm-field" style="margin-bottom:12px;" data-device-id="${
          escapeHtml(device.id)
        }">
            <label style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
              <span style="font-weight:500;">${
          escapeHtml(device.name || device.id)
        }</span>
              <span class="ble-status-badge" style="font-size:var(--font-size-xs);padding:2px 8px;border-radius:8px;${
          isConnected
            ? "background:var(--c-success-subtle);color:var(--c-success);"
            : "background:var(--c-wash-strong);color:var(--c-fg-muted);"
        }">${isConnected ? "Connected" : "Disconnected"}</span>
            </label>
            ${
          Object.entries(device.streams ?? {}).map(([streamId, config]) =>
            `<div style="display:flex;align-items:center;gap:8px;padding:4px 0 4px 12px;">
                <label class="toggle-label" style="gap:6px;">
                  <input type="checkbox" data-sa-device="${
              escapeHtml(device.id)
            }" data-sa-stream="${escapeHtml(streamId)}"${
              config.enabled ? " checked" : ""
            } role="switch" aria-label="${escapeHtml(config.label)}">
                  <span class="toggle-slider"></span>
                  <span class="toggle-text">${escapeHtml(config.label)}</span>
                </label>
                <span style="font-size:var(--font-size-xs);color:var(--c-fg-muted);font-family:monospace;">&lt;${
              escapeHtml(config.xmlTag)
            }&gt;</span>
              </div>`
          ).join("\n")
        }
          </div>`;
      }).join("\n")
    }
      </div>
    </section>`
    : `<section class="theme-section">
      <h3 class="theme-section-title">Data Streams</h3>
      <p class="theme-section-desc" style="opacity:0.6;">No wearable data sources configured. <a href="#" onclick="event.preventDefault();htmx.ajax('GET','/fragments/settings/connections',{target:'#chat',swap:'innerHTML'});setTimeout(()=>switchConnectionsTab('ble'),50);" style="color:var(--c-accent);text-decoration:underline;">Connect a device in External Connections &gt; BLE</a> to get started.</p>
    </section>`;

  const webhooksRulesList = (eventRules ?? []).length === 0
    ? `<p style="color: var(--c-fg-muted); margin: 8px 0;">No webhooks configured yet.</p>`
    : (eventRules ?? []).map((r) => renderEventRuleCard(r)).join("\n");

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Situational Awareness</h1>
        <p class="settings-desc">Configure real-time signal feeds and data-driven triggers</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">

    <section class="theme-section">
      <h3 class="theme-section-title">Enable</h3>
      <p class="theme-section-desc">When enabled, the entity receives a situational awareness block each turn with real-time signal data</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label class="toggle-label">
            <input type="checkbox" id="sa-enabled" role="switch" aria-label="Situational Awareness" ${
    settings.enabled ? "checked" : ""
  }>
            <span class="toggle-slider"></span>
            <span class="toggle-text">Situational Awareness</span>
          </label>
        </div>
      </div>
    </section>

    <div class="sa-tabs" style="display:flex;gap:4px;margin-bottom:16px;border-bottom:1px solid var(--c-border);padding-bottom:0;">
      <button class="sa-tab sa-tab--active" onclick="switchSATab('signals')" id="sa-tab-signals" style="padding:8px 16px;border:none;background:none;color:var(--c-accent);font-weight:600;cursor:pointer;border-bottom:2px solid var(--c-accent);margin-bottom:-1px;">Signals</button>
      <button class="sa-tab" onclick="switchSATab('webhooks')" id="sa-tab-webhooks" style="padding:8px 16px;border:none;background:none;color:var(--c-fg-muted);font-weight:400;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;">Webhooks</button>
    </div>

    <div id="sa-panel-signals">
      <section class="theme-section">
        <h3 class="theme-section-title">Active Signals</h3>
        <p class="theme-section-desc">Built-in signal feeds currently providing data to the entity</p>
        <div class="llm-fields">
          <div class="llm-field">
            <label>Current Conversation</label>
            <div class="sa-signal-desc">Tells the entity which conversation they are currently processing, including the conversation ID and title.</div>
          </div>
          <div class="llm-field">
            <label>Last User Interaction</label>
            <div class="sa-signal-desc">Tracks the most recent human message across all threads, excluding automated Pulse messages. The entity sees the timestamp and which thread the message was sent in.</div>
          </div>
          <div class="llm-field">
            <label>Device Detection</label>
            <div class="sa-signal-desc">Detects whether you're on desktop or mobile when sending a message. The entity receives this as a simple desktop/mobile indicator.</div>
          </div>
          <div class="llm-field">
            <label>Connected Devices</label>
            <div class="sa-signal-desc">Shows which Lovense toys, Intiface devices, home smart devices, and bridge devices are currently connected. Refreshed every 30 seconds.</div>
          </div>
        </div>
      </section>
      ${dataStreamsSection}
    </div>

    <div id="sa-panel-webhooks" style="display:none;">
      <section class="theme-section">
        <h3 class="theme-section-title">Webhooks</h3>
        <p class="theme-section-desc">Trigger Pulses when data streams match conditions</p>
        <div id="event-rules-list">
          ${webhooksRulesList}
        </div>
        <div style="margin-top: 12px;">
          <button class="btn btn--primary" onclick="addEventRule()">Add Webhook</button>
        </div>
      </section>
      <template id="event-rule-blank-row">
        <div class="event-rule-card" data-rule-id="" style="border:1px solid var(--c-border);border-radius:8px;padding:12px;margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
            <label class="toggle-label" style="margin:0;">
              <input type="checkbox" data-rule-enabled role="switch" checked>
              <span class="toggle-slider"></span>
            </label>
            <input type="text" data-rule-name placeholder="Rule name"
              style="flex:1;background:var(--c-bg-raised);color:var(--c-fg);border:1px solid var(--c-border);border-radius:4px;padding:6px 8px;font-size:14px;">
            <button class="btn" onclick="deleteEventRule(this)" title="Delete rule"
              style="padding:4px 8px;color:var(--c-fg-muted);">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;align-items:center;">
            <label style="font-size:12px;color:var(--c-fg-muted);">IF</label>
            <select data-cond-stream style="background:var(--c-bg-raised);color:var(--c-fg);border:1px solid var(--c-border);border-radius:4px;padding:4px 6px;font-size:13px;">
              ${streamOptions}
            </select>
            <select data-cond-operator style="background:var(--c-bg-raised);color:var(--c-fg);border:1px solid var(--c-border);border-radius:4px;padding:4px 6px;font-size:13px;">
              <option value="changes_to">changes to</option>
              <option value="goes_above">goes above</option>
              <option value="goes_below">goes below</option>
            </select>
            <input type="text" data-cond-value placeholder="value"
              style="width:60px;background:var(--c-bg-raised);color:var(--c-fg);border:1px solid var(--c-border);border-radius:4px;padding:4px 6px;font-size:13px;">
            <input type="number" data-cond-sustained placeholder="sustain min" min="0"
              style="width:80px;background:var(--c-bg-raised);color:var(--c-fg);border:1px solid var(--c-border);border-radius:4px;padding:4px 6px;font-size:13px;" title="Sustained: condition must hold for this many minutes before firing">
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;align-items:center;">
            <label style="font-size:12px;color:var(--c-fg-muted);">THEN</label>
            <span style="font-size:13px;">Run Pulse:</span>
            <select data-action-pulse style="background:var(--c-bg-raised);color:var(--c-fg);border:1px solid var(--c-border);border-radius:4px;padding:4px 6px;font-size:13px;">
              ${pulseOptions}
            </select>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="font-size:13px;color:var(--c-fg-muted);">Cooldown:</label>
            <input type="number" data-rule-cooldown value="5" min="0"
              style="width:50px;background:var(--c-bg-raised);color:var(--c-fg);border:1px solid var(--c-border);border-radius:4px;padding:4px 6px;font-size:13px;">
            <span style="font-size:12px;color:var(--c-fg-muted);">min</span>
          </div>
        </div>
      </template>
    </div>

    <div style="margin-top: 16px;">
      <button class="btn btn--primary" onclick="saveSASettings()">Save Changes</button>
    </div>

    <div id="sa-settings-status" class="settings-status"></div>

  </div>
</div>
<style>
  .sa-signal-desc {
    font-size: var(--font-size-sm);
    color: var(--c-fg-muted);
    line-height: 1.5;
    margin-top: 4px;
  }
  .sa-tab--active { color: var(--c-accent) !important; font-weight: 600 !important; border-bottom-color: var(--c-accent) !important; }
</style>`;
}

function renderEventRuleCard(
  rule: import("../wearable/event-rules.ts").EventRule,
): string {
  const opLabel: Record<string, string> = {
    changes_to: "changes to",
    goes_above: "goes above",
    goes_below: "goes below",
  };
  return `<div class="event-rule-card" data-rule-id="${
    escapeHtml(rule.id)
  }" style="border:1px solid var(--c-border);border-radius:8px;padding:12px;margin-bottom:8px;${
    !rule.enabled ? "opacity:0.5;" : ""
  }">
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
      <label class="toggle-label" style="margin:0;">
        <input type="checkbox" data-rule-enabled role="switch" ${
    rule.enabled ? "checked" : ""
  }>
        <span class="toggle-slider"></span>
      </label>
      <span style="font-weight:600;font-size:14px;flex:1;">${
    escapeHtml(rule.name)
  }</span>
      <span style="font-size:12px;color:var(--c-fg-muted);">Cooldown: ${rule.cooldownMinutes}min</span>
      <button class="btn" onclick="deleteEventRule(this)" title="Delete rule"
        style="padding:4px 8px;color:var(--c-fg-muted);">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
      </button>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:4px;">
      <span style="font-size:12px;color:var(--c-fg-muted);">IF</span>
      <span style="background:var(--c-bg-raised);padding:2px 6px;border-radius:4px;font-size:13px;font-family:monospace;">${
    escapeHtml(rule.condition.streamId)
  } ${opLabel[rule.condition.operator] ?? rule.condition.operator} ${
    escapeHtml(String(rule.condition.value))
  }${
    rule.condition.sustainedMinutes
      ? " for " + rule.condition.sustainedMinutes + "min"
      : ""
  }</span>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
      <span style="font-size:12px;color:var(--c-fg-muted);">THEN</span>
      <span style="font-size:13px;">Run Pulse: <strong>${
    escapeHtml(rule.action.pulseId)
  }</strong></span>
    </div>
  </div>`;
}

/**
 * Render the sidebar with conversation list.
 */
export function renderSidebar(conversations: Conversation[]): string {
  return `<aside class="sidebar" id="sidebar">
  <div class="sidebar-header">
    <span class="sidebar-title">Conversations</span>
    <button class="btn btn--primary btn--sm" onclick="Psycheros.newConversation()">+ New</button>
  </div>
  <nav class="conv-list" id="conv-list" hx-get="/fragments/conv-list" hx-trigger="load" hx-swap="innerHTML">
    ${renderConversationList(conversations)}
  </nav>
  <div class="sidebar-footer">
    <button class="sidebar-settings-link discord-nav-link" id="discord-sidebar-btn" style="display:none"
      hx-get="/fragments/discord"
      hx-target="#chat"
      hx-swap="innerHTML"
      onclick="Psycheros.closeSidebarAfterNav()">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
        <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
      </svg>
      <span>Discord</span>
      <span class="discord-status-dot" id="discord-status-dot"></span>
    </button>
    <button class="sidebar-settings-link"
      hx-get="/fragments/settings"
      hx-target="#chat"
      hx-swap="innerHTML"
      onclick="Psycheros.closeSidebarAfterNav()">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="3"/>
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
      </svg>
      <span>Settings</span>
    </button>
  </div>
</aside>`;
}

/**
 * Render the conversation list items.
 * This can be returned as a partial for HTMX swaps.
 */
export function renderConversationList(
  conversations: Conversation[],
  pulseConversationIds?: Set<string>,
): string {
  if (conversations.length === 0) {
    return `<div class="conv-empty">No conversations yet</div>`;
  }

  return conversations
    .map((conv) =>
      renderConversationItem(
        conv,
        false,
        pulseConversationIds?.has(conv.id),
      )
    )
    .join("");
}

/**
 * Render a single conversation list item with swipe actions.
 */
export function renderConversationItem(
  conv: Conversation,
  isActive = false,
  hasPulse = false,
): string {
  const title = escapeHtml(conv.title || "Untitled");
  const date = formatDate(conv.updatedAt || conv.createdAt);
  const escapedId = escapeHtml(conv.id);
  const encodedId = encodeURIComponent(conv.id);
  const pulseIndicator = hasPulse
    ? `<svg class="pulse-indicator" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" title="Active Pulse"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>`
    : "";

  // Swipe wrapper structure with edit action (delete removed - too easy to lose conversations)
  return `<div class="conv-item-wrapper" data-conv-id="${escapedId}">
  <div class="conv-swipe-action conv-swipe-action--edit" data-action="edit">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
    </svg>
  </div>
  <a class="conv-item${isActive ? " active" : ""}"
    data-conv-id="${escapedId}"
    hx-get="/fragments/chat/${encodedId}"
    hx-target="#chat"
    hx-swap="innerHTML"
    hx-push-url="/c/${encodedId}">
    <input type="checkbox" class="conv-select-checkbox" data-conv-id="${escapedId}" onclick="event.stopPropagation()">
    <span class="conv-title">${pulseIndicator}${title}</span>
    <span class="conv-date">${date}</span>
    <div class="conv-actions">
      <button class="conv-action-btn conv-action-btn--edit" data-action="edit" title="Edit title" onclick="event.preventDefault(); event.stopPropagation(); Psycheros.startTitleEdit('${escapedId}')">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
        </svg>
      </button>
      <button class="conv-action-btn conv-action-btn--delete" data-action="delete" title="Delete" onclick="event.preventDefault(); event.stopPropagation(); Psycheros.showDeleteModal(['${escapedId}'])">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="3,6 5,6 21,6"/>
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
        </svg>
      </button>
    </div>
  </a>
</div>`;
}

// =============================================================================
// Chat View Templates
// =============================================================================

/**
 * Map of message ID to metrics for efficient lookup during rendering.
 */
export type MetricsMap = Map<string, TurnMetrics>;

/**
 * Render the chat view for a conversation.
 * Includes messages and input area.
 *
 * @param messages - Messages to render
 * @param metricsMap - Optional map of message ID to metrics
 * @param hasMoreOlder - If true, render a sentinel for loading older messages
 */
export function renderChatView(
  messages: Message[],
  metricsMap?: MetricsMap,
  displayNames?: { entityName: string; userName: string },
  hasMoreOlder?: boolean,
): string {
  const oldestCreatedAt = messages.length > 0
    ? messages[0].createdAt.toISOString()
    : "";
  const oldestId = messages.length > 0 ? messages[0].id : "";
  const sentinel = hasMoreOlder
    ? `<div id="load-earlier-sentinel" class="load-earlier-sentinel" data-oldest-created-at="${
      escapeHtml(oldestCreatedAt)
    }" data-oldest-id="${escapeHtml(oldestId)}">
    <div class="load-earlier-spinner"></div>
  </div>`
    : "";
  return `<div class="messages" id="messages">
  ${sentinel}${
    messages.length === 0
      ? ""
      : renderMessages(messages, metricsMap, displayNames)
  }
</div>
${renderInputArea()}`;
}

/**
 * Render the workspace terminal pane — replaces the chat view for workspace
 * conversations. The live stream (SSE workspace_event) appends terminal lines
 * into .wt-output while the session runs; ended sessions render briefing +
 * any persisted entity/OpenCode turns + the summary. Per the ephemeral
 * principle, the full transcript exists only live — never persisted.
 *
 * In engaged mode the persisted rows are: user rows = OpenCode's output,
 * assistant rows = the entity's turns. Rendered as terminal output lines and
 * accent-colored entity input lines respectively.
 */
export function renderWorkspaceTerminal(
  conversationId: string,
  session: WorkspaceSession | null,
  entityName: string,
  messages: Message[],
): string {
  const status = session?.status ?? "unknown";
  const statusLabel: Record<string, string> = {
    running: "RUNNING",
    suspended: "SUSPENDED",
    complete: "COMPLETE",
    failed: "FAILED",
    cancelled: "CANCELLED",
    pending: "STARTING",
    paused: "SUSPENDED",
    unknown: "NO SESSION",
  };
  const isLive = status === "running" || status === "pending";

  const goal = session?.briefing?.goal ?? "(no briefing recorded)";
  const context = session?.briefing?.context;

  const metaBits: string[] = [];
  if (session) {
    metaBits.push(session.mode);
    metaBits.push(session.isolation ?? "sandboxed");
    if (session.workdir) metaBits.push(session.workdir);
    if (session.tokenUsage > 0) {
      metaBits.push(`${session.tokenUsage.toLocaleString()} tokens`);
    }
    if (session.createdAt) metaBits.push(session.createdAt.slice(0, 10));
  }

  const lines: string[] = [];
  for (const msg of messages) {
    const text = (typeof msg.content === "string"
      ? msg.content
      : JSON.stringify(msg.content)).trim();
    if (!text) {
      continue;
    }
    if (msg.role === "assistant") {
      lines.push(
        `<div class="wt-line wt-line--entity"><span class="wt-entity-name">${
          escapeHtml(entityName)
        }</span><span class="wt-text">${escapeHtml(text)}</span></div>`,
      );
    } else {
      lines.push(
        `<div class="wt-line wt-line--output"><span class="wt-src">opencode</span><span class="wt-text">${
          escapeHtml(text)
        }</span></div>`,
      );
    }
  }

  return `<div class="workspace-terminal" id="workspace-terminal" data-conversation-id="${
    escapeHtml(conversationId)
  }" data-entity-name="${
    escapeHtml(entityName)
  }" data-session-status="${status}">
  <div class="wt-header">
    <span class="wt-prompt">❯</span>
    <span class="wt-goal">${escapeHtml(goal)}</span>
    <span class="wt-status wt-status--${status}">${
    statusLabel[status] ?? status
  }</span>
  </div>
  ${
    metaBits.length > 0
      ? `<div class="wt-meta">${
        metaBits.map((b) => escapeHtml(b)).join(" · ")
      }</div>`
      : ""
  }
  <div class="wt-output" id="wt-output">
    <div class="wt-block wt-briefing">
      <div class="wt-block-label">briefing</div>
      <div class="wt-text">${escapeHtml(goal)}</div>
      ${
    context ? `<div class="wt-text wt-dim">${escapeHtml(context)}</div>` : ""
  }
    </div>
    ${
    isLive
      ? `<div class="wt-live-note" id="wt-live-note">live — waiting for events…</div>`
      : ""
  }
    ${lines.join("\n    ")}
    ${
    !isLive && session?.summary
      ? `<div class="wt-block wt-summary">
      <div class="wt-block-label">summary</div>
      <div class="wt-text">${escapeHtml(session.summary)}</div>
    </div>`
      : ""
  }
  </div>
  <div class="wt-footer" id="wt-footer">
    <span class="wt-cursor">▊</span>
    <span class="wt-footer-text">${
    isLive ? "streaming" : "session ended — transcript is ephemeral"
  }</span>
  </div>
</div>`;
}

/**
 * Render all messages.
 */
export function renderMessages(
  messages: Message[],
  metricsMap?: MetricsMap,
  displayNames?: { entityName: string; userName: string },
): string {
  // Build a lookup of tool results by toolCallId so renderToolCard can
  // surface persisted results (and their image sidecar) on reload. Without
  // this, tool cards on reload show only the call args — no result and no
  // generated image.
  const toolResultsByCallId = new Map<string, Message>();
  for (const m of messages) {
    if (m.role === "tool" && m.toolCallId) {
      toolResultsByCallId.set(m.toolCallId, m);
    }
  }
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) =>
      renderMessage(m, metricsMap?.get(m.id), displayNames, toolResultsByCallId)
    )
    .join("");
}

/**
 * Render a single message based on role.
 */
export function renderMessage(
  msg: Message,
  metrics?: TurnMetrics,
  displayNames?: { entityName: string; userName: string },
  toolResultsByCallId?: Map<string, Message>,
): string {
  // Tombstone check — soft-deleted messages render as a placeholder notice
  // so conversation flow is preserved without showing the deleted content.
  // Original content is archived in metadata.tombstone for recovery.
  if (msg.deletedAt) {
    return renderTombstoneMessage(msg);
  }

  // Glitched check — corrupted/unreadable messages render as a placeholder
  // so the user sees something is wrong without breaking flow. Entity can
  // repair via write_entity_data Phase 2.
  if (msg.isGlitched) {
    return renderGlitchedMessage(msg);
  }

  // Derive [Voice Chat] prefix from the isVoice column (authoritative).
  // Also strip any stray prefix from content as defense-in-depth — the
  // column is the source of truth, content should never carry the prefix.
  // The live-frame marker rides the STORED content (the entity's record of
  // what each video-call frame showed) but never the display.
  const cleanContent = msg.content
    .replace(/\[Voice Chat\]\s*/g, "")
    .replace(LIVE_FRAME_MARKER_RE, "");
  const voicedMsg = msg.isVoice
    ? { ...msg, content: "[Voice Chat] " + cleanContent }
    : { ...msg, content: cleanContent };
  if (voicedMsg.role === "user") {
    if (voicedMsg.pulseId || voicedMsg.pulseName) {
      return renderPulseMessage(voicedMsg);
    }
    return renderUserMessage(
      voicedMsg.content,
      voicedMsg.id,
      voicedMsg.editedAt,
      voicedMsg.createdAt,
      displayNames?.userName,
    );
  } else if (voicedMsg.role === "assistant") {
    return renderAssistantMessage(
      voicedMsg,
      metrics,
      displayNames?.entityName,
      toolResultsByCallId,
    );
  }
  return "";
}

/**
 * Render the action buttons for a message. Regular chat messages get only
 * Edit; the Discord channel view also gets delete (soft-delete / tombstone)
 * and flag-glitched (plan §9f) so users can mark messages for repair/removal
 * without needing to ask the entity to do it.
 *
 * @param messageId - The message ID. When undefined, no buttons render.
 * @param prefix - CSS class prefix: "msg" for regular chat messages,
 *   "discord-msg" for Discord channel view messages. The edit button
 *   already used different classes (msg-edit-btn vs discord-msg-edit-btn);
 *   we mirror that for the new buttons.
 */
/**
 * Whether read-aloud buttons render on message rows this pass — true when
 * the active voice profile has a TTS provider. Render passes are
 * synchronous, so a module-level flag set by the route handler is race-free
 * in Deno's single-threaded model.
 */
let renderTtsAvailable = false;
export function setRenderTtsAvailable(v: boolean): void {
  renderTtsAvailable = v;
}

function renderMessageActionButtons(
  messageId: string | undefined,
  prefix: "msg" | "discord-msg" = "msg",
  allowReadAloud = true,
): string {
  if (!messageId) return "";
  const id = escapeHtml(messageId);
  const editCls = prefix === "discord-msg"
    ? "discord-msg-edit-btn"
    : "msg-edit-btn";
  // Delete + flag are Discord-view-only; regular conversations keep the
  // header to Edit alone.
  const manageButtons = prefix === "discord-msg"
    ? `<button class="discord-msg-action-btn" onclick="Psycheros.confirmDeleteMessage('${id}')" title="Delete message">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="3 6 5 6 21 6"/>
          <path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"/>
          <path d="M10 11v6M14 11v6"/>
          <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>
        </svg>
      </button>
      <button class="discord-msg-action-btn" onclick="Psycheros.confirmFlagGlitched('${id}')" title="Mark as corrupted">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
          <line x1="12" y1="9" x2="12" y2="13"/>
          <line x1="12" y1="17" x2="12.01" y2="17"/>
        </svg>
      </button>`
    : "";
  // Read-aloud rides regular chat rows only (Discord rows belong to
  // Discord's surface), and only when TTS is configured.
  const readAloudButton = prefix === "msg" && allowReadAloud &&
      renderTtsAvailable
    ? `<button class="msg-edit-btn" onclick="Psycheros.readMessageAloud('${id}', this)" title="Read aloud">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
        </svg>
      </button>`
    : "";
  return `<button class="${editCls}" onclick="Psycheros.startMessageEdit('${id}')" title="Edit message">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
        </svg>
      </button>${readAloudButton}${manageButtons}`;
}

/**
 * Render a soft-deleted message as a tombstone placeholder. The visible
 * content is a notice (e.g. "[deleted by entity — 2026-07-28 — reason: ...]"),
 * preserving conversation flow without showing the deleted content.
 *
 * Original content is archived in metadata.tombstone for recovery.
 */
function renderTombstoneMessage(msg: Message): string {
  const deletedAt = msg.deletedAt instanceof Date
    ? msg.deletedAt.toISOString()
    : String(msg.deletedAt);
  // The content was already replaced with the tombstone notice at write time
  // (db.softDeleteMessage), so we just render it with a styled container.
  const tombstoneNotice = msg.content || "[message deleted]";
  const tombstoneMeta = msg.metadata?.tombstone;
  const reason = tombstoneMeta?.reason
    ? ` — reason: ${escapeHtml(tombstoneMeta.reason)}`
    : "";
  const id = escapeHtml(msg.id);
  return `<div class="message tombstone" data-message-id="${id}" role="status">
    <div class="tombstone-marker">✕</div>
    <div class="tombstone-content">
      <div class="tombstone-notice">${escapeHtml(tombstoneNotice)}</div>
      <div class="tombstone-meta">Deleted ${
    escapeHtml(deletedAt)
  }${reason}</div>
      <button class="tombstone-restore-btn" onclick="Psycheros.restoreDeletedMessage('${id}')" title="Restore message">Restore</button>
    </div>
  </div>`;
}

/**
 * Render a glitched (corrupted/unreadable) message as a terminal-style
 * placeholder. The content stays in the DB (typically unreadable); the UI
 * overlays a `▒▒▒ MESSAGE CORRUPTED ▒▒▒` block so the user knows something
 * is wrong. Entity can repair via write_entity_data.
 */
function renderGlitchedMessage(msg: Message): string {
  const id = escapeHtml(msg.id);
  return `<div class="message glitched" data-message-id="${id}" role="alert">
    <div class="glitched-marker">⚠</div>
    <div class="glitched-content">
      <div class="glitched-placeholder">▒▒▒ MESSAGE CORRUPTED ▒▒▒</div>
      <div class="glitched-meta">Message ${
    escapeHtml(msg.id)
  } — content unreadable. Entity can repair via write_entity_data or the workspace skill.</div>
      <button class="glitched-clear-btn" onclick="Psycheros.clearGlitchedFlag('${id}')" title="Clear glitched flag">Clear flag</button>
    </div>
  </div>`;
}

/** A sent clip or audio file in the thread: play on click, what the source
 * heard (always in view — a glance should be enough), and a retry while
 * nothing was heard. */
function renderAudioClip(
  audio: ParsedAudioMarker,
  messageId?: string,
): string {
  const answer = audio.answer
    ? `<div class="audio-clip-answer"><div class="audio-clip-answer-label">What was heard</div><div class="audio-clip-answer-text">${
      escapeHtml(audio.answer)
    }</div></div>`
    : "";
  const retry = !audio.answer && messageId
    ? `<div class="audio-clip-failed">Not understood yet${
      audio.failure ? `: ${escapeHtml(audio.failure)}` : ""
    } <button type="button" class="audio-clip-retry" onclick="Psycheros.retryAudioUnderstanding('${
      escapeHtml(messageId)
    }')">Try again</button></div>`
    : "";
  return `<div class="audio-clip">
  <audio controls preload="metadata" src="${
    escapeHtml(audio.url)
  }" class="audio-clip-player"></audio>
  <div class="audio-clip-label">${escapeHtml(audio.label || "audio")}</div>
  ${answer}${retry}
</div>`;
}

/**
 * Render a user message.
 *
 * @param content - Message content
 * @param messageId - Optional message ID (for edit functionality)
 * @param editedAt - Optional timestamp when message was edited
 */
export function renderUserMessage(
  content: string,
  messageId?: string,
  editedAt?: Date,
  createdAt?: Date,
  userName?: string,
): string {
  const editedIndicator = editedAt
    ? `<span class="msg-edited-indicator">(edited)</span>`
    : "";
  const actionButtons = renderMessageActionButtons(messageId, "msg", false);
  const dataAttr = messageId
    ? `data-message-id="${escapeHtml(messageId)}"`
    : "";
  const timeStr = createdAt ? formatMessageTime(createdAt) : "";
  const timeEl = timeStr
    ? `<span class="msg-timestamp">${escapeHtml(timeStr)}</span>`
    : "";
  const displayName = escapeHtml(userName || "You");

  // An audio attachment: the player, what the source heard, and a retry
  // when nothing was heard yet. It never plays by itself.
  const audio = parseAudioMarker(content);
  let audioHtml = "";
  if (audio) {
    audioHtml = renderAudioClip(audio, messageId);
    const contentHtml = audio.text ? renderMarkdown(audio.text) : "";
    return `<div class="msg msg--user" ${dataAttr}>
  <div class="msg-header">
    ${timeEl}
    <span>${displayName}</span>
    ${editedIndicator}
    ${actionButtons}
  </div>
  <div class="msg-content user-text" data-raw-content="${
      escapeHtml(content)
    }">${audioHtml}${contentHtml}</div>
</div>`;
  }

  // Extract [USER_IMAGE: path | ...] markers and render as images
  let imageHtml = "";
  let textContent = content;
  const userImageMatch = content.match(
    /^\[USER_IMAGE:\s*(\/[^\s\]]+)(?:\s*\|[^\]]*)?\]\s*([\s\S]*)$/,
  );
  if (userImageMatch) {
    const imagePath = userImageMatch[1];
    textContent = userImageMatch[2].trim();
    // Suppress the fallback placeholder text for image-only messages
    if (textContent === "(image attached)") textContent = "";
    imageHtml = `<img src="${
      escapeHtml(imagePath)
    }" class="attachment-in-message" alt="Attached image" loading="lazy"/>`;
  }

  const contentHtml = textContent ? renderMarkdown(textContent) : "";

  return `<div class="msg msg--user" ${dataAttr}>
  <div class="msg-header">
    ${timeEl}
    <span>${displayName}</span>
    ${editedIndicator}
    ${actionButtons}
  </div>
  <div class="msg-content user-text" data-raw-content="${
    escapeHtml(content)
  }">${imageHtml}${contentHtml}</div>
</div>`;
}

/**
 * Render a Pulse system message — centered with accent border and Pulse icon.
 */
function renderPulseMessage(msg: Message): string {
  const dataAttr = msg.id ? `data-message-id="${escapeHtml(msg.id)}"` : "";
  const timeStr = msg.createdAt ? formatMessageTime(msg.createdAt) : "";
  const timeEl = timeStr
    ? `<span class="msg-timestamp">${escapeHtml(timeStr)}</span>`
    : "";
  const pulseName = escapeHtml(msg.pulseName || "Pulse");
  const icon = pulseIconSvg(14);
  const actionButtons = renderMessageActionButtons(msg.id, "msg", false);

  return `<div class="msg msg--pulse" ${dataAttr}>
  <div class="msg-header">
    <span class="pulse-header-icon">${icon}</span>
    <span>${pulseName}</span>
    ${timeEl}
    ${actionButtons}
  </div>
  <div class="msg-content" data-raw-content="${escapeHtml(msg.content)}">${
    renderMarkdown(msg.content)
  }</div>
</div>`;
}

/**
 * Render an assistant message with optional thinking, tool calls, and metrics.
 */
export function renderAssistantMessage(
  msg: Message,
  metrics?: TurnMetrics,
  entityName?: string,
  toolResultsByCallId?: Map<string, Message>,
): string {
  const editedIndicator = msg.editedAt
    ? `<span class="msg-edited-indicator">(edited)</span>`
    : "";
  const actionButtons = renderMessageActionButtons(msg.id);

  const timeStr = msg.createdAt ? formatMessageTime(msg.createdAt) : "";
  const timeEl = timeStr
    ? `<span class="msg-timestamp">${escapeHtml(timeStr)}</span>`
    : "";
  const displayName = escapeHtml(entityName || "Assistant");

  let html = `<div class="msg msg--assistant" data-message-id="${
    escapeHtml(msg.id)
  }">
  <div class="msg-header">
    <span>${displayName}</span>
    ${timeEl}
    ${editedIndicator}
    ${metrics ? renderMetricsIndicator(metrics) : ""}
    ${actionButtons}
  </div>
  <div class="msg-content">`;

  // Thinking section
  if (msg.reasoningContent) {
    html += renderThinkingSection(msg.reasoningContent);
  }

  // Main content - render markdown for assistant messages
  if (msg.content) {
    // Extract [IMAGE:...] markers from raw content BEFORE markdown rendering.
    // marked would corrupt JSON values containing markdown syntax (*, _, `, etc.)
    // causing JSON.parse to fail on page reload.
    let preprocessed = msg.content;
    preprocessed = preprocessed.replace(
      /\[IMAGE:\{.*?\}\]/g,
      (match) => {
        try {
          const jsonStr = match.slice(7, -1); // Strip "[IMAGE:" and "]"
          const img = JSON.parse(jsonStr);
          return `\n\n<div class="generated-image-container"><img src="${
            escapeHtml(img.path)
          }" alt="${
            escapeHtml(img.prompt)
          }" class="generated-image" loading="lazy"/><div class="generated-image-meta">${
            escapeHtml(img.generator)
          }</div></div>\n\n`;
        } catch {
          return match;
        }
      },
    );
    const contentHtml = renderMarkdown(preprocessed);
    html += `<div class="assistant-text" data-raw-content="${
      escapeHtml(msg.content)
    }">${contentHtml}</div>`;
  }

  // Tool calls — AFTER the row's own text: within a generation the
  // speech preceded the calls ("let me check" → call), so that's the
  // reading order. Think→call→answer rows have no row text; the card
  // follows the thinking section directly. Same rule as the timeline:
  // cards render where they happen.
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      const toolMsg = toolResultsByCallId?.get(tc.id);
      const result: ToolResult | undefined = toolMsg
        ? { toolCallId: tc.id, content: toolMsg.content }
        : undefined;
      html += renderToolCard(tc, result);
      // If the tool produced an image sidecar, render it as a sibling below
      // the (collapsed) tool card. Matches the streaming `image_generated`
      // event path — same DOM, same caption toggle, both keyed by toolCallId.
      if (toolMsg?.metadata?.image) {
        html += renderGeneratedImageSibling(toolMsg.metadata.image, tc.id);
      }
      // An audio clip the tool sent sits below the card the same way. It
      // plays only when the person clicks it.
      if (toolMsg?.metadata?.audio) {
        html += renderAudioClipSibling(toolMsg.metadata.audio);
      }
    }
  }

  html += `</div></div>`;
  return html;
}

/**
 * Format milliseconds as human-readable string.
 */
function formatMs(ms: number | null): string {
  if (ms === null || ms === undefined) return "-";
  if (ms >= 1000) {
    return (ms / 1000).toFixed(1) + "s";
  }
  return Math.round(ms) + "ms";
}

/**
 * Get CSS class for metric value based on thresholds.
 */
function getMetricClass(metric: string, value: number | null): string {
  if (value === null || value === undefined) return "";

  switch (metric) {
    case "ttfb":
      if (value > 2000) return "slow";
      if (value > 1000) return "warning";
      return "";
    case "ttfc":
      if (value > 3000) return "slow";
      if (value > 2000) return "warning";
      return "";
    case "maxChunkGap":
      if (value > 1000) return "slow";
      if (value > 500) return "warning";
      return "";
    case "slowChunkCount":
      if (value > 5) return "slow";
      if (value > 0) return "warning";
      return "";
    default:
      return "";
  }
}

/**
 * Render the metrics indicator for an assistant message header.
 */
export function renderMetricsIndicator(metrics: TurnMetrics): string {
  const summary = formatMs(metrics.totalDuration);

  const rows = [
    { label: "TTFB", value: metrics.ttfb, metric: "ttfb", raw: false },
    { label: "TTFC", value: metrics.ttfc, metric: "ttfc", raw: false },
    {
      label: "Max Gap",
      value: metrics.maxChunkGap,
      metric: "maxChunkGap",
      raw: false,
    },
    {
      label: "Slow Chunks",
      value: metrics.slowChunkCount,
      metric: "slowChunkCount",
      raw: true,
    },
    {
      label: "Total",
      value: metrics.totalDuration,
      metric: "total",
      raw: false,
    },
    { label: "Chunks", value: metrics.chunkCount, metric: "chunks", raw: true },
  ];

  const tooltipRows = rows
    .map((row) => {
      const valueClass = getMetricClass(row.metric, row.value);
      const displayValue = row.raw ? (row.value ?? "-") : formatMs(row.value);
      return `<div class="metrics-row">
      <span class="metrics-label">${row.label}</span>
      <span class="metrics-value ${valueClass}">${displayValue}</span>
    </div>`;
    })
    .join("");

  return `<div class="metrics-indicator">
    <span class="metrics-indicator-icon">&#9201;</span>
    <span class="metrics-indicator-summary">${summary}</span>
    <div class="metrics-tooltip">${tooltipRows}</div>
  </div>`;
}

/**
 * Render the empty state when no conversation is selected.
 */
export function renderEmptyState(): string {
  // NO id="messages" here — that id is the conversation-view signal
  // (avatar pane, stage layer, action state all gate on it). The home
  // view is not a conversation: no avatar shows, the branding spans the
  // main area instead of docking into the chat panel.
  return `<div class="messages">
  <div class="empty-state" id="empty-state">
    <div class="empty-logo">
      ${renderBrandMark("empty-logo-grad", 120, "Psycheros")}
    </div>
    <div class="empty-title">Psycheros</div>
    <div class="empty-tagline">seize the means of companionship</div>
    <p class="empty-text">Start a new conversation or select one from the sidebar.</p>
  </div>
</div>`;
}

/**
 * The message box — the one copy of its markup. `renderInputArea()` shows
 * it on first load, and the app shell carries it as
 * `<template id="composer-template">`, which `composerHtml()`
 * (web/js/psycheros.js) reads wherever the page script rebuilds the chat
 * view. Change it here and nowhere else.
 *
 * Left to right: `+` (photo or audio file), the text box, then the Send
 * button. There is no microphone in the markup: while audio clips are
 * enabled, holding Send over an empty box turns it into the microphone
 * (audio.js adds `is-hold-mic`; the image is drawn in audio.css). The Stop
 * button's own logic never touches that.
 */
function composerMarkup(): string {
  return `<div class="input-area">
  <div class="input-container">
    <button type="button" class="attach-btn" id="attach-btn" title="Add a photo or an audio file" aria-label="Add a photo or an audio file" aria-haspopup="true" aria-expanded="false" onclick="Psycheros.toggleAttachSheet(this)">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <line x1="12" y1="5" x2="12" y2="19"/>
        <line x1="5" y1="12" x2="19" y2="12"/>
      </svg>
    </button>
    <input type="file" id="attach-input" accept="image/*" style="display:none" onchange="Psycheros.handleAttachment(this)">
    <textarea
      class="input-field"
      id="message-input"
      placeholder="Type your message..."
      rows="1"
      onkeydown="Psycheros.handleKeyDown(event)"
      oninput="Psycheros.autoResize(this); Psycheros.saveDraft()"
    ></textarea>
    <button class="send-btn" id="send-btn" onclick="Psycheros.sendMessage()">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
    </button>
  </div>
  <div class="attach-sheet" id="attach-sheet" hidden>
    <button type="button" class="attach-sheet-item" onclick="Psycheros.pickAttachment('image')">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
        <circle cx="8.5" cy="8.5" r="1.5"/>
        <polyline points="21 15 16 10 5 21"/>
      </svg>
      <span>Photo</span>
    </button>
    <button type="button" class="attach-sheet-item" onclick="Psycheros.pickAttachment('audio')">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9 18V5l12-2v13"/>
        <circle cx="6" cy="18" r="3"/>
        <circle cx="18" cy="16" r="3"/>
      </svg>
      <span>Audio file</span>
    </button>
  </div>
  <div class="record-bar" id="record-bar" hidden aria-live="polite">
    <span class="record-dot" aria-hidden="true"></span>
    <span class="record-time" id="record-time">0:00</span>
    <span class="record-hint" id="record-hint"></span>
    <button type="button" class="record-lock" id="record-lock" title="Lock, to record without holding" aria-label="Lock, to record without holding" tabindex="-1">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
        <path d="M7 11V7a5 5 0 0 1 9.9-1"/>
      </svg>
    </button>
    <button type="button" class="record-cancel" id="record-cancel" title="Discard the clip" aria-label="Discard the clip" onclick="Psycheros.cancelRecording()">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <line x1="18" y1="6" x2="6" y2="18"/>
        <line x1="6" y1="6" x2="18" y2="18"/>
      </svg>
    </button>
    <button type="button" class="record-done" id="record-done" title="Done — the clip waits for Send" aria-label="Done — the clip waits for Send" onclick="Psycheros.finishRecording()">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
    </button>
  </div>
  <div id="attachment-preview" class="attachment-preview" style="display:none;"></div>
</div>`;
}

/**
 * Render the input area.
 */
export function renderInputArea(): string {
  return composerMarkup();
}

// =============================================================================
// Component Templates
// =============================================================================

/**
 * Render a collapsible thinking section.
 * Collapsed by default; toggle 'expanded' class to show content.
 */
export function renderThinkingSection(content: string): string {
  return `<div class="thinking">
  <div class="thinking-header" onclick="this.parentElement.classList.toggle('expanded')">
    <span class="thinking-toggle">&#9660;</span>
    <span>Thinking</span>
  </div>
  <div class="thinking-content">${escapeHtml(content)}</div>
</div>`;
}

/**
 * Render a tool call card.
 * Collapsed by default; toggle 'expanded' class to show args/result.
 */
export function renderToolCard(
  toolCall: ToolCall,
  result?: ToolResult,
): string {
  const name = escapeHtml(toolCall.function.name);
  let args = toolCall.function.arguments;

  // Generate brief summary for collapsed state
  let summary = "";
  const parsed = tryJsonParse(args, null);
  if (hasStringCommand(parsed)) {
    // For shell commands, show abbreviated command
    const cmd = parsed.command;
    summary = cmd.length > 50 ? cmd.substring(0, 50) + "..." : cmd;
  }

  // Try to format JSON for expanded view
  const parsedForFormat = tryJsonParse(args, null);
  if (parsedForFormat !== null) {
    args = JSON.stringify(parsedForFormat, null, 2);
  }

  let html = `<div class="tool" data-tool-call-id="${toolCall.id}">
  <div class="tool-header" onclick="this.parentElement.classList.toggle('expanded')">
    <span class="tool-icon">&#9881;</span>
    <span class="tool-name">${name}</span>
    ${summary ? `<span class="tool-summary">${escapeHtml(summary)}</span>` : ""}
    <span class="tool-toggle">&#9660;</span>
  </div>
  <div class="tool-args">${escapeHtml(args)}</div>`;

  if (result) {
    html += renderToolResult(result);
  }

  html += `</div>`;
  return html;
}

/**
 * Render a generated image as a sibling element below the tool card.
 * Matches the streaming `image_generated` event's DOM exactly so the
 * caption-toggle ids line up across both paths.
 */
function renderGeneratedImageSibling(
  image: NonNullable<NonNullable<Message["metadata"]>["image"]>,
  toolCallId: string,
): string {
  const captionHtml = image.description
    ? `<div class="generated-image-caption-toggle" onclick="Psycheros.toggleImageCaption('${
      escapeHtml(toolCallId)
    }')">▸ Show caption</div>
  <div class="generated-image-caption" id="caption-${
      escapeHtml(toolCallId)
    }" hidden>${escapeHtml(image.description)}</div>`
    : "";
  return `<div class="generated-image-container">
  <img src="${escapeHtml(image.path)}" alt="${
    escapeHtml(image.prompt)
  }" class="generated-image" loading="lazy"/>
  <div class="generated-image-meta">${escapeHtml(image.generatorName)}</div>
  ${captionHtml}
</div>`;
}

/** One of the entity's audio clips, below the tool card that sent it.
 * Same DOM as the streaming `tool_result` path builds. */
function renderAudioClipSibling(
  audio: NonNullable<NonNullable<Message["metadata"]>["audio"]>,
): string {
  return `<div class="audio-clip entity-clip">
  <audio controls preload="metadata" src="${
    escapeHtml(audio.path)
  }" class="audio-clip-player"></audio>
  <div class="audio-clip-label">Audio clip, ${
    escapeHtml(formatDuration(audio.durationMs))
  }</div>
  <div class="entity-clip-text">${escapeHtml(audio.text)}</div>
</div>`;
}

/**
 * Render a tool result section.
 */
export function renderToolResult(result: ToolResult): string {
  const isError = result.isError ?? false;
  let content = result.content;

  // Try to format JSON if it looks like JSON
  if (content.startsWith("{") || content.startsWith("[")) {
    const parsed = tryJsonParse(content, null);
    if (parsed !== null) {
      content = JSON.stringify(parsed, null, 2);
    }
  }

  // Detect [IMAGE:...] markers and render them inline (legacy path for
  // messages persisted before the metadata.image refactor).
  const imagePattern = /\[IMAGE:(\{.*?\})\]/g;
  if (imagePattern.test(content)) {
    content = content.replace(imagePattern, (_match, jsonStr) => {
      try {
        const img = JSON.parse(jsonStr);
        return `<div class="generated-image-container"><img src="${
          escapeHtml(img.path)
        }" alt="${
          escapeHtml(img.prompt)
        }" class="generated-image" loading="lazy"/><div class="generated-image-meta">${
          escapeHtml(img.generator)
        }</div></div>`;
      } catch {
        return _match;
      }
    });
    // Remove the "Image generated successfully." prefix text if present
    content = content.replace(/^Image generated successfully\.\s*/, "");
    return `<div class="tool-result${isError ? " error" : ""}">
  <div class="tool-result-label">${isError ? "Error" : "Output"}</div>
  ${content}
</div>`;
  }

  return `<div class="tool-result${isError ? " error" : ""}">
  <div class="tool-result-label">${isError ? "Error" : "Output"}</div>
  ${escapeHtml(content)}
</div>`;
}

// =============================================================================
// Settings Templates
// =============================================================================

/**
 * Valid core prompt directories.
 */
const VALID_DIRECTORIES = [
  "self",
  "user",
  "relationship",
  "custom",
  "snapshots",
] as const;
type PromptDirectory = typeof VALID_DIRECTORIES[number];

/**
 * Check if a directory is a valid prompt directory.
 */
export function isValidPromptDirectory(dir: string): dir is PromptDirectory {
  return VALID_DIRECTORIES.includes(dir as PromptDirectory);
}

/**
 * Render the Core Prompts Settings view.
 * Shows tabs for self/user/relationship/custom directories and file list.
 */
export function renderCorePromptsSettings(
  activeDir: PromptDirectory = "self",
): string {
  const tabs = [
    { id: "self", label: "Self" },
    { id: "user", label: "User" },
    { id: "relationship", label: "Relationship" },
    { id: "custom", label: "Custom" },
  ];

  const tabsHtml = tabs.map((tab) => {
    const isActive = tab.id === activeDir;
    return `<button
      class="settings-tab${isActive ? " active" : ""}"
      hx-get="/fragments/settings/core-prompts/${tab.id}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      id="tab-${tab.id}"
    >${tab.label}</button>`;
  }).join("");

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Core Prompts</h1>
        <p class="settings-desc">Edit the prompt files that define the entity's core behavior.</p>
      </div>
    </div>
  </div>
  <div class="settings-tabs">
    ${tabsHtml}
  </div>
  <div class="settings-content" id="settings-content"
    hx-get="/fragments/settings/core-prompts/${activeDir}"
    hx-trigger="load"
    hx-swap="innerHTML">
    <div class="settings-loading">Loading...</div>
  </div>
</div>`;
}

/**
 * Render the file list for a prompt directory.
 * Includes OOB swap to update the active tab state.
 * For custom directory, includes create file input and delete buttons.
 */
export function renderFileList(
  directory: PromptDirectory,
  files: string[],
): string {
  const isCustom = directory === "custom";

  // Custom directory has special UI for creating files
  let createFileHtml = "";
  if (isCustom) {
    createFileHtml = `
      <div class="settings-create-file">
        <input
          type="text"
          class="settings-create-file-input"
          id="custom-filename-input"
          placeholder="New file name (e.g., my_context.md)"
          pattern="[a-zA-Z0-9_]+\\.md"
        />
        <button
          class="btn btn--primary btn--sm"
          onclick="Psycheros.createCustomFile()"
        >
          Create
        </button>
      </div>`;
  }

  // All categories get an "Upload File" button
  const uploadFileHtml = `
    <details class="settings-upload-details" style="margin-bottom: 12px;">
      <summary class="btn btn--ghost btn--sm" style="cursor: pointer;">Upload File</summary>
      <div class="settings-upload-form" style="margin-top: 8px; display: flex; flex-direction: column; gap: 8px;">
        <input
          type="text"
          class="settings-create-file-input"
          id="upload-filename-input"
          placeholder="File name (e.g., base_instructions.md)"
          style="padding: 8px; border: 1px solid var(--c-border); border-radius: 6px; background: var(--c-bg-raised); color: var(--c-fg); font-family: inherit; font-size: 13px;"
        />
        <textarea
          id="upload-content-input"
          placeholder="Paste file content here..."
          rows="5"
          style="padding: 8px; border: 1px solid var(--c-border); border-radius: 6px; background: var(--c-bg-raised); color: var(--c-fg); resize: vertical; font-family: inherit; font-size: 13px;"
        ></textarea>
        <button
          class="btn btn--primary btn--sm"
          onclick="Psycheros.uploadIdentityFile('${directory}')"
          style="align-self: flex-end;"
        >
          Upload
        </button>
      </div>
    </details>`;

  const fileListHtml = files.length === 0
    ? `<div class="settings-empty">${
      isCustom
        ? "No custom files yet. Create one above!"
        : "No files in this directory"
    }</div>`
    : `<div class="settings-file-list">
      ${
      files.map((file) => {
        const displayName = file.replace(/\.md$/, "").replace(/_/g, " ");
        const deleteButton = isCustom
          ? `<button
              class="settings-file-delete"
              onclick="event.stopPropagation(); Psycheros.deleteCustomFile('${
            escapeHtml(file)
          }')"
              title="Delete file"
            ><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>`
          : "";
        return `<button
          class="settings-file-item"
          hx-get="/fragments/settings/file/${directory}/${
          encodeURIComponent(file)
        }"
          hx-target="#settings-content"
          hx-swap="innerHTML"
        >
          <svg class="settings-file-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
          </svg>
          <span class="settings-file-name">${escapeHtml(displayName)}</span>
          ${deleteButton}
        </button>`;
      }).join("")
    }
    </div>`;

  // OOB swap to update active tab
  const oobSwap = renderTabActiveState(directory);

  return createFileHtml + uploadFileHtml + fileListHtml + oobSwap;
}

/**
 * Render the active tab indicator as an OOB swap — the tabs
 * `renderCorePromptsSettings` draws, and no others. An out-of-band element
 * whose tab is not in the bar has no target, and htmx logs an error for it.
 */
function renderTabActiveState(activeDir: PromptDirectory): string {
  const tabs: PromptDirectory[] = ["self", "user", "relationship", "custom"];
  return tabs.map((dir) => {
    const isActive = dir === activeDir;
    const label = dir === "custom"
      ? "Custom"
      : dir.charAt(0).toUpperCase() + dir.slice(1);
    return `<button
      class="settings-tab${isActive ? " active" : ""}"
      hx-get="/fragments/settings/core-prompts/${dir}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-swap-oob="true"
      id="tab-${dir}"
    >${label}</button>`;
  }).join("");
}

/**
 * Render the file editor with textarea.
 */
export function renderFileEditor(
  directory: PromptDirectory,
  filename: string,
  content: string,
  promptLabel?: string,
): string {
  const displayName = filename.replace(/\.md$/, "").replace(/_/g, " ");
  const safeContent = escapeHtml(content);
  const safeLabel = escapeHtml(promptLabel ?? filename.replace(/\.md$/, ""));

  return `<div class="settings-editor">
  <div class="settings-editor-header">
    <button
      class="btn btn--ghost btn--sm"
      hx-get="/fragments/settings/core-prompts/${directory}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
    >
      ← Back
    </button>
    <span class="settings-editor-filename">${escapeHtml(displayName)}</span>
    <span class="settings-editor-tokens" id="settings-editor-tokens">...</span>
  </div>
  <div class="settings-prompt-label">
    <label for="prompt-label">Prompt Label</label>
    <input
      type="text"
      id="prompt-label"
      name="promptLabel"
      value="${safeLabel}"
      pattern="[a-zA-Z0-9_]+"
      class="settings-input settings-input--sm"
      hx-post="/api/settings/prompt-label/${directory}/${
    encodeURIComponent(filename)
  }"
      hx-trigger="change"
      hx-target="#prompt-label-status"
      hx-swap="innerHTML"
    />
    <div id="prompt-label-status" class="settings-prompt-label-status"></div>
  </div>
  <form
    class="settings-editor-form"
    hx-post="/api/settings/file/${directory}/${encodeURIComponent(filename)}"
    hx-target="#settings-editor-status"
    hx-swap="innerHTML"
  >
    <textarea
      class="settings-textarea"
      name="content"
      data-tokenize
      placeholder="Enter prompt content..."
      rows="20"
    >${safeContent}</textarea>
    <div class="settings-editor-actions">
      <button
        type="button"
        class="btn btn--ghost"
        hx-get="/fragments/settings/core-prompts/${directory}"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Cancel</button>
      <button type="submit" class="btn btn--primary">Save</button>
    </div>
    <div id="settings-editor-status" class="settings-editor-status"></div>
  </form>
</div>`;
}

/**
 * Render a success message after saving.
 */
export function renderSaveSuccess(): string {
  return `<div class="settings-save-success">✓ Saved successfully</div>`;
}

/**
 * Render an error message.
 */
export function renderSaveError(message: string): string {
  return `<div class="settings-save-error">✗ ${escapeHtml(message)}</div>`;
}

// =============================================================================
// Snapshot Templates
// =============================================================================

/**
 * Render the snapshots list view.
 *
 * @param snapshots - Array of snapshot metadata
 * @returns HTML string for the snapshots list
 */
export function renderSnapshotsView(
  snapshots: Array<{
    id: string;
    category: string;
    filename: string;
    timestamp: string;
    date: string;
    reason: string;
    source?: string;
  }>,
): string {
  // Group snapshots by date
  const grouped: Record<string, typeof snapshots> = {};
  for (const snapshot of snapshots) {
    if (!grouped[snapshot.date]) {
      grouped[snapshot.date] = [];
    }
    grouped[snapshot.date].push(snapshot);
  }

  // Sort dates descending (newest first)
  const sortedDates = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

  if (sortedDates.length === 0) {
    return `<div class="snapshots-empty">
      <p>No snapshots available. Snapshots are created automatically on the scheduled hour (default 3 AM) and before major changes.</p>
      <button
        class="btn btn--primary"
        hx-post="/api/snapshots/create"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Create Manual Snapshot</button>
    </div>`;
  }

  let html = `<div class="snapshots-header">
    <button
      class="btn btn--primary btn--sm"
      hx-post="/api/snapshots/create"
      hx-target="#settings-content"
      hx-swap="innerHTML"
    >Create Manual Snapshot</button>
  </div>`;

  for (const date of sortedDates) {
    const dateSnapshots = grouped[date];
    const formattedDate = formatSnapshotDate(date);

    html += `<div class="snapshot-group">
      <h3 class="snapshot-group-date">${escapeHtml(formattedDate)}</h3>`;

    for (const snapshot of dateSnapshots) {
      const formattedTime = formatTime(snapshot.timestamp);
      const formattedReason = snapshot.reason;
      const encodedSnapshotId = encodeURIComponent(snapshot.id);
      const snapshotSource = snapshot.source || "entity-core";

      html += `
        <div class="snapshot-item"
          hx-get="/fragments/settings/snapshots/${encodedSnapshotId}"
          hx-target="#settings-content"
          hx-swap="innerHTML"
        >
          <span class="snapshot-category">${
        escapeHtml(snapshot.category)
      }</span>
          <span class="snapshot-filename">${
        escapeHtml(snapshot.filename.replace(/\.md$/, ""))
      }</span>
          <span class="snapshot-time">${formattedTime}</span>
          <span class="snapshot-reason">${escapeHtml(formattedReason)}</span>
          <span class="snapshot-source">${escapeHtml(snapshotSource)}</span>
        </div>
      `;
    }

    html += `</div>`;
  }

  return html;
}

/**
 * Render the snapshot preview view.
 *
 * @param category - The snapshot category
 * @param filename - The original filename
 * @param content - The snapshot content (including header comments)
 * @returns HTML string for the snapshot preview
 */
export function renderSnapshotPreview(
  category: string,
  filename: string,
  content: string,
  snapshotId: string,
): string {
  const displayName = filename.replace(/\.md$/, "").replace(/_/g, " ");
  const categoryLabel = category.charAt(0).toUpperCase() + category.slice(1);

  // Extract the actual content (skip the header comments)
  const lines = content.split("\n");
  let contentStart = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "" && i > 2) {
      contentStart = i + 1;
      break;
    }
  }
  const actualContent = lines.slice(contentStart).join("\n");

  return `<div class="snapshot-preview">
  <div class="snapshot-preview-header">
    <button
      class="btn btn--ghost btn--sm"
      hx-get="/fragments/settings/snapshots"
      hx-target="#settings-content"
      hx-swap="innerHTML"
    >← Back to Snapshots</button>
    <span class="snapshot-preview-filename">${escapeHtml(categoryLabel)} / ${
    escapeHtml(displayName)
  }</span>
  </div>
  <div class="snapshot-preview-content">
    <pre>${escapeHtml(actualContent)}</pre>
  </div>
  <div class="snapshot-preview-actions">
    <button
      class="btn btn--danger"
      hx-post="/api/snapshots/${encodeURIComponent(snapshotId)}/restore"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-confirm="Are you sure you want to restore this snapshot? This will replace the current ${
    escapeHtml(categoryLabel)
  } / ${escapeHtml(displayName)} file."
    >Restore Snapshot</button>
  </div>
</div>`;
}

/**
 * Format a date string for snapshot display.
 * Compares dates in the display timezone for correct Today/Yesterday labels.
 */
function formatSnapshotDate(dateStr: string): string {
  const tz = getDisplayTZ();
  const date = new Date(dateStr);

  const todayStr = new Date().toLocaleDateString("en-US", { timeZone: tz });
  const dateStrDisplay = date.toLocaleDateString("en-US", { timeZone: tz });

  if (dateStrDisplay === todayStr) {
    return "Today";
  }

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toLocaleDateString("en-US", { timeZone: tz });

  if (dateStrDisplay === yesterdayStr) {
    return "Yesterday";
  }

  return date.toLocaleDateString(undefined, {
    timeZone: tz,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * Format a timestamp for display (just the time portion).
 */
function formatTime(timestamp: string): string {
  // Convert dashes back to colons for time portion (2026-03-02T07-24-15-996Z -> 2026-03-02T07:24:15.996Z)
  const isoTimestamp = timestamp.replace(
    /T(\d+)-(\d+)-(\d+)-(\d+)Z$/,
    "T$1:$2:$3.$4Z",
  );
  const date = new Date(isoTimestamp);
  return date.toLocaleTimeString(undefined, {
    timeZone: getDisplayTZ(),
    hour: "2-digit",
    minute: "2-digit",
  });
}

// =============================================================================
// Memories Templates
// =============================================================================

/**
 * Valid memory granularities.
 */
const VALID_MEMORY_GRANULARITIES = [
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "significant",
] as const;
type MemoryGranularity = typeof VALID_MEMORY_GRANULARITIES[number];

/**
 * Render the memory filter bar (search + date range).
 *
 * `hidden` true suppresses the bar on tabs that have no memory list to filter
 * (the Configuration tab). When called from a tab-switch OOB swap, sets
 * `hx-swap-oob="outerHTML"` so htmx replaces the existing bar in place.
 */
function renderMemoryFilterBar(
  activeGranularity: string,
  hidden: boolean,
): string {
  const displayStyle = hidden ? "none" : "";
  const oobAttr = hidden ? ' hx-swap-oob="outerHTML"' : "";
  return `
    <div class="memory-filter-bar" id="memory-filter-bar" style="display:${displayStyle}"${oobAttr}>
      <form class="memory-search-form" hx-get="/fragments/settings/memories/search"
            hx-target="#settings-content" hx-swap="innerHTML"
            hx-trigger="submit">
        <input type="search" name="q" class="memory-search-input"
               placeholder="Search all memories..."
               autocomplete="off" />
      </form>
      <div class="memory-date-filters">
        <label class="memory-date-label">
          From
          <input type="date" name="after" class="memory-date-input"
                 hx-get="/fragments/settings/memories/${activeGranularity}"
                 hx-target="#settings-content" hx-swap="innerHTML"
                 hx-include="[name=after],[name=before]"
                 hx-trigger="change" />
        </label>
        <label class="memory-date-label">
          To
          <input type="date" name="before" class="memory-date-input"
                 hx-get="/fragments/settings/memories/${activeGranularity}"
                 hx-target="#settings-content" hx-swap="innerHTML"
                 hx-include="[name=after],[name=before]"
                 hx-trigger="change" />
        </label>
        <button class="btn btn--sm memory-filter-clear"
                hx-get="/fragments/settings/memories/${activeGranularity}"
                hx-target="#settings-content" hx-swap="innerHTML"
                style="display:none;"
                onclick="document.querySelectorAll('.memory-date-input').forEach(function(i){i.value=''}); this.style.display='none';">
          Clear
        </button>
      </div>
    </div>`;
}

/**
 * Render the memories view with tabs.
 */
export function renderMemoriesView(
  activeGranularity: string = "daily",
): string {
  const tabs: { id: string; label: string }[] = [
    { id: "daily", label: "Daily" },
    { id: "weekly", label: "Weekly" },
    { id: "monthly", label: "Monthly" },
    { id: "yearly", label: "Yearly" },
    { id: "significant", label: "Significant" },
    { id: "instructions", label: "Configuration" },
  ];

  const tabsHtml = tabs.map((tab) => {
    const isActive = tab.id === activeGranularity;
    return `<button
      class="settings-tab${isActive ? " active" : ""}"
      hx-get="/fragments/settings/memories/${tab.id}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-include="[name=after],[name=before]"
      id="memtab-${tab.id}"
    >${tab.label}</button>`;
  }).join("");

  const filterBarHtml = renderMemoryFilterBar(activeGranularity, false);

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Memories</h1>
        <p class="settings-desc">Review and edit the entity's recorded memories.</p>
      </div>
    </div>
  </div>
  <div class="settings-tabs">
    ${tabsHtml}
  </div>
  ${filterBarHtml}
  <div class="settings-content" id="settings-content"
    hx-get="/fragments/settings/memories/${activeGranularity}"
    hx-trigger="load"
    hx-swap="innerHTML">
    <div class="settings-loading">Loading...</div>
  </div>
</div>`;
}

/**
 * Render the active tab indicator for memories as an OOB swap.
 */
function renderMemoryTabActiveState(activeGranularity: string): string {
  // The tabs `renderMemoriesView` draws, and no others. The catch-up view is
  // reached by a button, not a tab, so there is no tab for it to light up.
  const tabs = [...VALID_MEMORY_GRANULARITIES, "instructions"];
  const tabSwaps = tabs.map((g) => {
    const isActive = g === activeGranularity;
    const label = g === "instructions"
      ? "Configuration"
      : g.charAt(0).toUpperCase() + g.slice(1);
    return `<button
      class="settings-tab${isActive ? " active" : ""}"
      hx-get="/fragments/settings/memories/${g}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-swap-oob="true"
      hx-include="[name=after],[name=before]"
      id="memtab-${g}"
    >${label}</button>`;
  }).join("");

  // Configuration tab has no memory list to filter — OOB-swap the search/date
  // bar to hidden. Re-rendered with content preserved so switching back to a
  // granularity tab restores it intact.
  const filterBarSwap = renderMemoryFilterBar(
    activeGranularity,
    activeGranularity === "instructions",
  );

  return tabSwaps + filterBarSwap;
}

/**
 * Render the memory file list for a granularity.
 */
export function renderMemoryList(
  granularity: MemoryGranularity,
  items: Array<{ date: string; preview: string }>,
  pagination?: { hasMore: boolean; nextOffset: number; total: number },
): string {
  const isSignificant = granularity === "significant";

  // Significant directory has a create form
  let createFormHtml = "";
  if (isSignificant) {
    createFormHtml = `
      <div class="settings-create-file" style="flex-wrap: wrap; gap: 8px;">
        <input
          type="text"
          class="settings-create-file-input"
          id="significant-title-input"
          placeholder="Memory title..."
          style="flex: 1 1 100%; padding: 8px; border: 1px solid var(--c-border); border-radius: 6px; background: var(--c-bg-raised); color: var(--c-fg); font-family: inherit; font-size: 13px;"
        />
        <input
          type="date"
          class="settings-create-file-input"
          id="significant-date-input"
          style="flex: 0 1 auto;"
        />
        <textarea
          id="significant-content-input"
          placeholder="Memory content..."
          rows="2"
          style="flex: 1 1 100%; padding: 8px; border: 1px solid var(--c-border); border-radius: 6px; background: var(--c-bg-raised); color: var(--c-fg); resize: vertical; font-family: inherit; font-size: 13px;"
        ></textarea>
        <button
          class="btn btn--primary btn--sm"
          onclick="Psycheros.createSignificantMemory()"
          style="align-self: flex-end;"
        >
          Create
        </button>
      </div>`;
  }

  // Items are already sorted newest-first from entity-core
  const countHtml = pagination && pagination.total > 0
    ? `<div class="memory-count">Showing ${
      Math.min(pagination.nextOffset, pagination.total)
    } of ${pagination.total}</div>`
    : "";

  const loadMoreHtml = pagination?.hasMore
    ? `<div class="memory-load-more">
         <button class="btn btn--sm" onclick="loadMoreMemories('${granularity}', ${pagination.nextOffset})">
           Load more
         </button>
       </div>`
    : "";

  const fileListHtml = items.length === 0
    ? `<div class="settings-empty">${
      isSignificant
        ? "No significant memories yet. Create one above!"
        : "No memories in this category"
    }</div>`
    : `${countHtml}<div class="settings-file-list">
      ${
      items.map((item) => {
        return `<button
          class="settings-file-item"
          hx-get="/fragments/settings/memories/${granularity}/${
          encodeURIComponent(item.date)
        }"
          hx-target="#settings-content"
          hx-swap="innerHTML"
        >
          <svg class="settings-file-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
          </svg>
          <span class="settings-file-name">${escapeHtml(item.date)}</span>
          ${
          item.preview
            ? `<span class="settings-file-preview">${
              escapeHtml(item.preview)
            }</span>`
            : ""
        }
        </button>`;
      }).join("")
    }
    </div>${loadMoreHtml}`;

  // OOB swap to update active tab
  const oobSwap = renderMemoryTabActiveState(granularity);

  return createFormHtml + fileListHtml + oobSwap;
}

/**
 * Render memory search results.
 */
export function renderMemorySearchResults(
  query: string,
  results: Array<
    { granularity: string; date: string; score: number; excerpt: string }
  >,
  errorMsg?: string,
): string {
  const oobSwap = renderMemoryTabActiveState("");

  let contentHtml: string;
  if (errorMsg) {
    contentHtml = `<div class="settings-empty">${escapeHtml(errorMsg)}</div>`;
  } else if (!query) {
    contentHtml =
      `<div class="settings-empty">Enter a search query above</div>`;
  } else if (results.length === 0) {
    contentHtml = `<div class="settings-empty">No memories match "${
      escapeHtml(query)
    }"</div>`;
  } else {
    contentHtml = `<div class="memory-search-count">${results.length} result${
      results.length === 1 ? "" : "s"
    } for "${escapeHtml(query)}"</div>
    <div class="settings-file-list">
      ${
      results.map((item) => {
        const badge =
          `<span class="memory-granularity-badge memory-badge-${item.granularity}">${item.granularity}</span>`;
        return `<button
          class="settings-file-item"
          hx-get="/fragments/settings/memories/${item.granularity}/${
          encodeURIComponent(item.date)
        }"
          hx-target="#settings-content"
          hx-swap="innerHTML"
        >
          <svg class="settings-file-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
          </svg>
          <div class="memory-search-item-content">
            <span class="settings-file-name">${badge} ${
          escapeHtml(item.date)
        }</span>
            ${
          item.excerpt
            ? `<span class="settings-file-preview">${
              escapeHtml(item.excerpt)
            }</span>`
            : ""
        }
          </div>
          <span class="memory-score">${Math.round(item.score * 100)}%</span>
        </button>`;
      }).join("")
    }
    </div>`;
  }

  return contentHtml + oobSwap;
}

/**
 * Render the memory editor with textarea.
 */
export function renderMemoryEditor(
  granularity: MemoryGranularity,
  date: string,
  content: string,
  metadata?: {
    sourceInstance?: string;
    createdAt?: string;
    updatedAt?: string;
    version?: number;
    editedBy?: string;
  },
): string {
  const safeContent = escapeHtml(content);

  let metaHtml = "";
  if (metadata) {
    const parts: string[] = [];
    if (metadata.sourceInstance && metadata.sourceInstance !== "unknown") {
      parts.push(`Source: ${escapeHtml(metadata.sourceInstance)}`);
    }
    if (metadata.version && metadata.version > 1) {
      parts.push(`Version: ${metadata.version}`);
    }
    if (metadata.editedBy) {
      parts.push(`Edited by: ${escapeHtml(metadata.editedBy)}`);
    }
    if (parts.length > 0) {
      metaHtml = `<div class="settings-editor-meta">${
        parts.join(" &middot; ")
      }</div>`;
    }
  }

  const deleteBtnHtml = granularity === "significant"
    ? `<button class="btn btn--sm btn--danger"
        onclick="Psycheros.deleteSignificantMemory('${escapeHtml(date)}')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        Delete
      </button>`
    : "";

  return `<div class="settings-editor">
  <div class="settings-editor-header">
    <button
      class="btn btn--ghost btn--sm"
      hx-get="/fragments/settings/memories/${granularity}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
    >
      &larr; Back
    </button>
    <span class="settings-editor-filename">${escapeHtml(date)}</span>
    <span class="settings-editor-tokens" id="settings-editor-tokens">...</span>
    ${deleteBtnHtml}
  </div>
  ${metaHtml}
  <form
    class="settings-editor-form"
    hx-post="/api/memories/${granularity}/${encodeURIComponent(date)}"
    hx-target="#settings-editor-status"
    hx-swap="innerHTML"
  >
    <textarea
      class="settings-textarea"
      name="content"
      data-tokenize
      placeholder="Memory content..."
      rows="20"
    >${safeContent}</textarea>
    <div class="settings-editor-actions">
      <button
        type="button"
        class="btn btn--ghost"
        hx-get="/fragments/settings/memories/${granularity}"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Cancel</button>
      ${
    granularity !== "significant"
      ? `<button type="button" class="btn btn--ghost" id="memory-reroll-btn"
          title="Discard this text and regenerate it from the source material. The current version is kept as a .bak file."
          onclick="Psycheros.rerollMemory('${escapeHtml(granularity)}', '${
        escapeHtml(date)
      }')">Regenerate</button>`
      : ""
  }
      <button type="submit" class="btn btn--primary">Save</button>
    </div>
    <div id="settings-editor-status" class="settings-editor-status"></div>
  </form>
</div>`;
}

// =============================================================================
// Lorebook Templates
// =============================================================================

/**
 * Render the main lorebooks list view.
 */
export function renderLorebooksView(lorebooks: Lorebook[]): string {
  let html = `<div class="settings-view">
    <div class="settings-header">
      <div class="settings-header-row">
        ${renderSettingsBackButton()}
        <div>
          <h1 class="settings-title">Context Books</h1>
          <p class="settings-desc">Collections of context entries that are injected into context when triggered by keywords in the user's messages.</p>
        </div>
      </div>
    </div>
    <div class="settings-content" id="settings-content">`;

  html += `<div class="lorebooks-list">`;

  if (lorebooks.length === 0) {
    html += `<div class="lorebooks-empty">
      <p>No context books yet. Create one to start adding context entries.</p>
    </div>`;
  } else {
    for (const book of lorebooks) {
      html += `<div class="lorebook-card ${
        book.enabled ? "" : "lorebook-card--disabled"
      }">
        <div class="lorebook-card-header">
          <h3 class="lorebook-card-name">${escapeHtml(book.name)}</h3>
          <span class="lorebook-card-status">${
        book.enabled ? "Enabled" : "Disabled"
      }</span>
        </div>
        ${
        book.description
          ? `<p class="lorebook-card-desc">${escapeHtml(book.description)}</p>`
          : ""
      }
        <div class="lorebook-card-actions" id="lorebook-actions-${book.id}">
          <button
            class="btn btn--ghost btn--sm"
            hx-get="/fragments/settings/lorebooks/${book.id}"
            hx-target="#settings-content"
            hx-swap="innerHTML"
          >View Entries</button>
          <button
            class="btn btn--ghost btn--sm"
            onclick="document.getElementById('lorebook-view-${book.id}').style.display='none';document.getElementById('lorebook-edit-${book.id}').style.display='block'"
          >Edit</button>
          <button
            class="btn btn--ghost btn--sm"
            hx-delete="/api/lorebooks/${book.id}"
            hx-confirm="Delete this context book and all its entries?"
            hx-target="#settings-content"
            hx-swap="innerHTML"
          >Delete</button>
        </div>
        <div class="lorebook-card-edit" id="lorebook-edit-${book.id}" style="display:none">
          <form
            hx-put="/api/lorebooks/${book.id}"
            hx-target="#settings-content"
            hx-swap="innerHTML"
          >
            <div class="form-group">
              <label for="lorebook-rename-${book.id}">Name</label>
              <input type="text" id="lorebook-rename-${book.id}" name="name" value="${
        escapeHtml(book.name)
      }" required />
            </div>
            <div class="form-group">
              <label for="lorebook-rename-desc-${book.id}">Description</label>
              <input type="text" id="lorebook-rename-desc-${book.id}" name="description" value="${
        escapeHtml(book.description || "")
      }" placeholder="Optional description" />
            </div>
            <div class="form-row" style="gap:0.5rem">
              <button type="submit" class="btn btn--primary btn--sm">Save</button>
              <button type="button" class="btn btn--ghost btn--sm" onclick="document.getElementById('lorebook-edit-${book.id}').style.display='none';document.getElementById('lorebook-view-${book.id}').style.display='block'">Cancel</button>
            </div>
          </form>
        </div>
        <div id="lorebook-view-${book.id}" style="display:none"></div>
      </div>`;
    }
  }

  html += `</div>`;

  // Add "Create Lorebook" form
  html += `<div class="lorebook-create">
    <h3>Create New Context Book</h3>
    <form
      hx-post="/api/lorebooks"
      hx-target="#settings-content"
      hx-swap="innerHTML"
    >
      <div class="form-group">
        <label for="lorebook-name">Name</label>
        <input type="text" id="lorebook-name" name="name" required placeholder="e.g., Project Notes" />
      </div>
      <div class="form-group">
        <label for="lorebook-desc">Description (optional)</label>
        <input type="text" id="lorebook-desc" name="description" placeholder="e.g., Background context for conversations" />
      </div>
      <button type="submit" class="btn btn--primary">Create Context Book</button>
    </form>
  </div>`;

  // Import section
  html += `<div class="lorebook-import">
    <h3>Import</h3>
    <p class="settings-desc">Upload a lorebook JSON file to create a new context book with all its entries.</p>
    <form
      hx-post="/api/lorebooks/import-sillytavern"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-encoding="multipart/form-data"
    >
      <div class="form-group">
        <input type="file" id="st-lorebook-file" name="file" accept=".json" required />
      </div>
      <button type="submit" class="btn btn--primary">Import</button>
    </form>
  </div>`;

  html += `</div></div>`; // Close settings-content and settings-view

  return html;
}

/**
 * Render a single lorebook with its entries.
 */
export function renderLorebookDetailView(
  book: Lorebook,
  entries: LorebookEntry[],
): string {
  let html = `<div class="settings-breadcrumb">
    <button
      class="btn btn--ghost btn--sm"
      hx-get="/fragments/settings/lorebooks"
      hx-target="#settings-content"
      hx-swap="innerHTML"
    >← Back to Context Books</button>
  </div>
  <div class="settings-section-header">
    <h2>${escapeHtml(book.name)}</h2>
    <p class="settings-section-desc">${
    book.description ? escapeHtml(book.description) : "No description"
  }</p>
  </div>`;

  // Entries list
  html += `<div class="lorebook-entries-list">`;

  if (entries.length === 0) {
    html += `<div class="lorebooks-empty">
      <p>No entries yet. Add triggers to inject content into context.</p>
    </div>`;
  } else {
    // Sort by priority (highest first)
    const sortedEntries = [...entries].sort((a, b) => b.priority - a.priority);

    for (const entry of sortedEntries) {
      html += renderEntryCard(entry);
    }
  }

  html += `</div>`;

  // Create entry form
  html += `<div class="lorebook-entry-create">
    <h3>Add New Entry</h3>
    <form
      hx-post="/api/lorebooks/${book.id}/entries"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      class="lorebook-entry-form"
    >
      <div class="form-row">
        <div class="form-group">
          <label for="entry-name">Name</label>
          <input type="text" id="entry-name" name="name" required placeholder="e.g., Meeting Notes" />
        </div>
        <div class="form-group form-group--small">
          <label for="entry-priority">Priority</label>
          <input type="number" id="entry-priority" name="priority" value="0" />
        </div>
      </div>

      <div class="form-group">
        <label for="entry-triggers">Triggers (comma-separated)</label>
        <input type="text" id="entry-triggers" name="triggers" required placeholder="e.g., alice, character, friend" />
      </div>

      <div class="form-group">
        <label for="entry-content">Content</label>
        <textarea id="entry-content" name="content" rows="4" required placeholder="Information to inject when triggered..."></textarea>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label for="entry-triggerMode">Trigger Mode</label>
          <select id="entry-triggerMode" name="triggerMode">
            <option value="substring">Substring (default)</option>
            <option value="word">Word Boundary</option>
            <option value="exact">Exact Match</option>
            <option value="regex">Regex</option>
          </select>
        </div>
        <div class="form-group form-group--small">
          <label for="entry-scanDepth">Scan Depth (user messages)</label>
          <input type="number" id="entry-scanDepth" name="scanDepth" value="5" min="1" max="50" />
        </div>
      </div>

      <div class="form-row form-row--checkboxes">
        <label class="checkbox-label">
          <input type="checkbox" name="caseSensitive" />
          Case Sensitive
        </label>
        <label class="checkbox-label">
          <input type="checkbox" name="enabled" checked />
          Enabled
        </label>
        <label class="checkbox-label">
          <input type="checkbox" name="sticky" onchange="toggleStickyDuration(this)" />
          Sticky
        </label>
      </div>

      <div class="form-row">
        <div class="form-group form-group--small">
          <label for="entry-stickyDuration">Sticky Duration (turns)</label>
          <input type="number" id="entry-stickyDuration" name="stickyDuration" value="0" min="0" disabled style="opacity: 0.5; pointer-events: none;" />
        </div>
      </div>

      <button type="submit" class="btn btn--primary">Add Entry</button>
    </form>
  </div>`;

  return html;
}

/**
 * Render a single entry card.
 */
function renderEntryCard(entry: LorebookEntry): string {
  const triggersHtml = entry.triggers.map((t) =>
    `<span class="trigger-tag">${escapeHtml(t)}</span>`
  ).join("");

  return `<div class="entry-card ${
    entry.enabled ? "" : "entry-card--disabled"
  }">
    <div class="entry-card-header">
      <h4 class="entry-card-name">${escapeHtml(entry.name)}</h4>
      <span class="entry-card-priority">Priority: ${entry.priority}</span>
    </div>
    <div class="entry-card-triggers">${triggersHtml}</div>
    <div class="entry-card-content">${
    escapeHtml(entry.content.substring(0, 200))
  }${entry.content.length > 200 ? "..." : ""}</div>
    <div class="entry-card-meta">
      <span>${entry.triggerMode}</span>
      ${
    entry.sticky ? `<span>Sticky: ${entry.stickyDuration} turns</span>` : ""
  }
      ${!entry.enabled ? `<span>Disabled</span>` : ""}
    </div>
    <div class="entry-card-actions">
      <button
        class="btn btn--ghost btn--sm"
        hx-get="/fragments/settings/lorebooks/${entry.bookId}/entries/${entry.id}/edit"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Edit</button>
      <button
        class="btn btn--ghost btn--sm"
        hx-delete="/api/lorebooks/${entry.bookId}/entries/${entry.id}"
        hx-confirm="Delete this entry?"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Delete</button>
    </div>
  </div>`;
}

/**
 * Render the entry editor form.
 */
export function renderEntryEditor(entry: LorebookEntry): string {
  const triggersStr = entry.triggers.join(", ");

  return `<div class="settings-breadcrumb">
    <button
      class="btn btn--ghost btn--sm"
      hx-get="/fragments/settings/lorebooks/${entry.bookId}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
    >← Back to Context Book</button>
  </div>
  <div class="settings-section-header">
    <h2>Edit Entry: ${escapeHtml(entry.name)}</h2>
  </div>

  <form
    hx-put="/api/lorebooks/${entry.bookId}/entries/${entry.id}"
    hx-target="#settings-content"
    hx-swap="innerHTML"
    class="lorebook-entry-form"
  >
    <div class="form-row">
      <div class="form-group">
        <label for="entry-name">Name</label>
        <input type="text" id="entry-name" name="name" value="${
    escapeHtml(entry.name)
  }" required />
      </div>
      <div class="form-group form-group--small">
        <label for="entry-priority">Priority</label>
        <input type="number" id="entry-priority" name="priority" value="${entry.priority}" />
      </div>
    </div>

    <div class="form-group">
      <label for="entry-triggers">Triggers (comma-separated)</label>
      <input type="text" id="entry-triggers" name="triggers" value="${
    escapeHtml(triggersStr)
  }" required />
    </div>

    <div class="form-group">
      <label for="entry-content">Content</label>
      <textarea id="entry-content" name="content" rows="6" required>${
    escapeHtml(entry.content)
  }</textarea>
    </div>

    <div class="form-row">
      <div class="form-group">
        <label for="entry-triggerMode">Trigger Mode</label>
        <select id="entry-triggerMode" name="triggerMode">
          <option value="substring" ${
    entry.triggerMode === "substring" ? "selected" : ""
  }>Substring</option>
          <option value="word" ${
    entry.triggerMode === "word" ? "selected" : ""
  }>Word Boundary</option>
          <option value="exact" ${
    entry.triggerMode === "exact" ? "selected" : ""
  }>Exact Match</option>
          <option value="regex" ${
    entry.triggerMode === "regex" ? "selected" : ""
  }>Regex</option>
        </select>
      </div>
      <div class="form-group form-group--small">
        <label for="entry-scanDepth">Scan Depth (user messages)</label>
        <input type="number" id="entry-scanDepth" name="scanDepth" value="${entry.scanDepth}" min="1" max="50" />
      </div>
    </div>

    <div class="form-row form-row--checkboxes">
      <label class="checkbox-label">
        <input type="checkbox" name="caseSensitive" ${
    entry.caseSensitive ? "checked" : ""
  } />
        Case Sensitive
      </label>
      <label class="checkbox-label">
        <input type="checkbox" name="enabled" ${
    entry.enabled ? "checked" : ""
  } />
        Enabled
      </label>
      <label class="checkbox-label">
        <input type="checkbox" name="sticky" ${
    entry.sticky ? "checked" : ""
  } onchange="toggleStickyDuration(this)" />
        Sticky
      </label>
    </div>

    <div class="form-row form-row--checkboxes">
      <label class="checkbox-label">
        <input type="checkbox" name="nonRecursable" ${
    entry.nonRecursable ? "checked" : ""
  } />
        Non-Recursable
      </label>
      <label class="checkbox-label">
        <input type="checkbox" name="preventRecursion" ${
    entry.preventRecursion ? "checked" : ""
  } />
        Prevent Recursion
      </label>
      <label class="checkbox-label">
        <input type="checkbox" name="reTriggerResetsTimer" ${
    entry.reTriggerResetsTimer ? "checked" : ""
  } />
        Re-trigger Resets Timer
      </label>
    </div>

    <div class="form-row">
      <div class="form-group form-group--small">
        <label for="entry-stickyDuration">Sticky Duration (turns)</label>
        <input type="number" id="entry-stickyDuration" name="stickyDuration" value="${entry.stickyDuration}" min="0" ${
    !entry.sticky ? "disabled" : ""
  } style="${!entry.sticky ? "opacity: 0.5; pointer-events: none;" : ""}" />
      </div>
      <div class="form-group form-group--small">
        <label for="entry-maxTokens">Max Tokens (0 = unlimited)</label>
        <input type="number" id="entry-maxTokens" name="maxTokens" value="${entry.maxTokens}" min="0" />
      </div>
    </div>

    <div class="form-actions">
      <button type="submit" class="btn btn--primary">Save Changes</button>
      <button
        type="button"
        class="btn btn--ghost"
        hx-get="/fragments/settings/lorebooks/${entry.bookId}"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Cancel</button>
    </div>
  </form>`;
}

// =============================================================================
// Knowledge Graph Templates
// =============================================================================

// =============================================================================
// Entity Core Templates
// =============================================================================

/**
 * Render the Entity Core hub with tab navigation.
 */
export function renderEntityCoreHub(activeTab: string = "overview"): string {
  const tabs = [
    { id: "overview", label: "Overview" },
    { id: "llm", label: "LLM" },
    { id: "embeddings", label: "Embeddings" },
    { id: "graph", label: "Knowledge Graph" },
    { id: "maintenance", label: "Maintenance" },
    { id: "snapshots", label: "Snapshots" },
  ];

  const tabsHtml = tabs.map((tab) => {
    const isActive = tab.id === activeTab;
    return `<button
      class="settings-tab${isActive ? " active" : ""}"
      hx-get="/fragments/settings/entity-core/${tab.id}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      id="ectab-${tab.id}"
    >${tab.label}</button>`;
  }).join("");

  return `<div class="settings-view">
  <script src="/js/entity-core.js"></script>
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Entity Core</h1>
        <p class="settings-desc">Manage connection, LLM, knowledge graph, maintenance, and snapshots</p>
      </div>
    </div>
  </div>
  <div class="settings-tabs">
    ${tabsHtml}
  </div>
  <div class="settings-content" id="settings-content"
    hx-get="/fragments/settings/entity-core/${activeTab}"
    hx-trigger="load"
    hx-swap="innerHTML">
    <div class="settings-loading">Loading...</div>
  </div>
</div>`;
}

/**
 * Render Entity Core tab active state as an OOB swap.
 */
function renderEntityCoreTabActiveState(activeTab: string): string {
  const tabs = [
    "overview",
    "llm",
    "embeddings",
    "graph",
    "maintenance",
    "snapshots",
  ];
  return tabs.map((tab) => {
    const isActive = tab === activeTab;
    const label = tab.charAt(0).toUpperCase() + tab.slice(1);
    return `<button
      class="settings-tab${isActive ? " active" : ""}"
      hx-get="/fragments/settings/entity-core/${tab}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-swap-oob="true"
      id="ectab-${tab}"
    >${label}</button>`;
  }).join("");
}

/**
 * Data for the Entity Core overview tab.
 */
export interface EntityCoreOverviewData {
  connected: boolean;
  stats: {
    totalNodes: number;
    totalEdges: number;
    nodesByType: Record<string, number>;
    edgesByType: Record<string, number>;
    vectorSearchAvailable: boolean;
  } | null;
  pendingIdentity: number;
  lastSyncTime: string | null;
  extraction: ExtractionHealth | null;
}

/**
 * Render the Entity Core overview tab.
 */
export function renderEntityCoreOverview(data: EntityCoreOverviewData): string {
  const oobTabs = renderEntityCoreTabActiveState("overview");

  if (!data.connected) {
    return `${oobTabs}
<div class="ec-overview">
  <div class="ec-disconnected">
    <div class="ec-status ec-status--disconnected">
      <span class="ec-status-dot"></span>
      <span>Disconnected</span>
    </div>
    <p>Entity-core is not connected. Enable MCP in your environment with
      <code>PSYCHEROS_MCP_ENABLED=true</code> to manage identity, memories, and knowledge graph.</p>
    <a class="btn btn--primary"
      hx-get="/fragments/settings/connections"
      hx-target="#chat"
      hx-swap="innerHTML">
      Open Connections Settings
    </a>
  </div>
</div>`;
  }

  const stats = data.stats;
  const nodeCount = stats?.totalNodes ?? 0;
  const edgeCount = stats?.totalEdges ?? 0;
  const vecStatus = stats?.vectorSearchAvailable ? "active" : "off";
  const lastSync = data.lastSyncTime
    ? new Date(data.lastSyncTime).toLocaleString([], {
      timeZone: getDisplayTZ(),
    })
    : "Never";

  const topNodeTypes = stats?.nodesByType
    ? Object.entries(stats.nodesByType)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 5)
      .map(([type, count]) => `${type}: ${count}`)
      .join(", ")
    : "";

  return `${oobTabs}
<div class="ec-overview">
  <div class="ec-status ec-status--connected">
    <span class="ec-status-dot"></span>
    <span>Connected</span>
  </div>

  <div class="ec-stats-grid">
    <div class="ec-stat-card">
      <span class="ec-stat-value">${nodeCount}</span>
      <span class="ec-stat-label">Graph Nodes</span>
    </div>
    <div class="ec-stat-card">
      <span class="ec-stat-value">${edgeCount}</span>
      <span class="ec-stat-label">Graph Edges</span>
    </div>
    <div class="ec-stat-card">
      <span class="ec-stat-value ec-stat-value--${vecStatus}">${vecStatus}</span>
      <span class="ec-stat-label">Vector Search</span>
    </div>
    <div class="ec-stat-card">
      <span class="ec-stat-value">${data.pendingIdentity}</span>
      <span class="ec-stat-label">Pending Changes</span>
    </div>
  </div>

  ${
    data.extraction
      ? (() => {
        const ex = data.extraction;
        const llmBadge = ex.llmAvailable
          ? '<span class="ec-badge ec-badge--ok">LLM Ready</span>'
          : '<span class="ec-badge ec-badge--warn">No LLM</span>';
        const successRate = ex.attemptsTotal > 0
          ? Math.round((ex.successesTotal / ex.attemptsTotal) * 100)
          : null;
        const lastAttemptStr = ex.lastAttempt
          ? new Date(ex.lastAttempt).toLocaleString([], {
            timeZone: getDisplayTZ(),
          })
          : "Never";
        const lastSuccessStr = ex.lastSuccess
          ? new Date(ex.lastSuccess).toLocaleString([], {
            timeZone: getDisplayTZ(),
          })
          : "Never";

        return `
  <div class="ec-section">
    <h3 class="ec-section-title">Extraction Pipeline ${llmBadge}</h3>
    <div class="ec-stats-grid ec-stats-grid--compact">
      <div class="ec-stat-card">
        <span class="ec-stat-value">${ex.attemptsTotal}</span>
        <span class="ec-stat-label">Attempts</span>
      </div>
      <div class="ec-stat-card">
        <span class="ec-stat-value">${ex.successesTotal}</span>
        <span class="ec-stat-label">Successes</span>
      </div>
      <div class="ec-stat-card">
        <span class="ec-stat-value">${ex.nodesCreatedTotal}</span>
        <span class="ec-stat-label">Nodes</span>
      </div>
      <div class="ec-stat-card">
        <span class="ec-stat-value">${ex.edgesCreatedTotal}</span>
        <span class="ec-stat-label">Edges</span>
      </div>
    </div>
    ${
          successRate !== null
            ? `<div class="ec-detail">
      <span class="ec-detail-label">Success rate:</span>
      <span class="ec-detail-value">${successRate}%</span>
    </div>`
            : ""
        }
    <div class="ec-detail">
      <span class="ec-detail-label">Last attempt:</span>
      <span class="ec-detail-value">${escapeHtml(lastAttemptStr)}</span>
    </div>
    <div class="ec-detail">
      <span class="ec-detail-label">Last success:</span>
      <span class="ec-detail-value">${escapeHtml(lastSuccessStr)}</span>
    </div>
    ${
          ex.lastError
            ? `<div class="ec-detail ec-detail--error">
      <span class="ec-detail-label">Last error:</span>
      <span class="ec-detail-value">${escapeHtml(ex.lastError)}</span>
    </div>`
            : ""
        }
  </div>`;
      })()
      : ""
  }

  ${
    topNodeTypes
      ? `<div class="ec-detail">
    <span class="ec-detail-label">Top node types:</span>
    <span class="ec-detail-value">${escapeHtml(topNodeTypes)}</span>
  </div>`
      : ""
  }

  <div class="ec-detail">
    <span class="ec-detail-label">Last synced:</span>
    <span class="ec-detail-value">${escapeHtml(lastSync)}</span>
  </div>

  <div class="ec-actions">
    <button
      class="btn btn--primary btn--sm"
      id="ec-sync-btn"
      onclick="this.textContent='Syncing...'; this.disabled=true; fetch('/api/entity-core/sync', {method:'POST'}).then(r=>r.json()).then(d=>{ this.textContent=d.success?'Synced':'Failed'; setTimeout(()=>{this.textContent='Sync Now'; this.disabled=false;}, 1500); }).catch(()=>{this.textContent='Error'; this.disabled=false;})"
    >Sync Now</button>
  </div>
</div>`;
}

/**
 * Data for the Entity Core LLM tab.
 */
export interface EntityCoreLLMData {
  settings: {
    model?: string;
    temperature?: number;
    maxTokens?: number;
  };
  resolved: {
    model: string;
    temperature: number;
    maxTokens: number;
    profileName: string | null;
  };
}

/**
 * Render the Entity Core LLM tab.
 * Shows current resolved LLM config and allows overriding model, temperature, maxTokens.
 */
export function renderEntityCoreLLM(data: EntityCoreLLMData): string {
  const oobTabs = renderEntityCoreTabActiveState("llm");
  const { settings, resolved } = data;
  const isOverridden = (field: string) =>
    field === "model"
      ? !!settings.model
      : settings[field as keyof typeof settings] !== undefined;

  return `${oobTabs}
<div class="ec-overview">
  <p class="ec-llm-desc">Entity-core uses an LLM for extraction, memory consolidation, and knowledge graph tasks. By default it inherits your active chat profile's connection. Override fields below to use a different model or parameters.</p>

  <div class="ec-detail">
    <span class="ec-detail-label">Source profile:</span>
    <span class="ec-detail-value">${
    resolved.profileName ? escapeHtml(resolved.profileName) : "None"
  }</span>
  </div>

  <div class="ec-llm-section">
    <h3>Model Override</h3>
    <div class="form-group">
      <label for="ec-llm-model">Model</label>
      <div class="ec-llm-field-row">
        <input type="text" id="ec-llm-model" placeholder="Inherits from profile" value="${
    escapeHtml(settings.model || "")
  }" />
        ${
    isOverridden("model")
      ? '<button type="button" class="btn btn--sm btn--ghost" onclick="document.getElementById(\'ec-llm-model\').value=\'\'">Reset</button>'
      : ""
  }
      </div>
      <span class="ec-llm-resolved">Currently using: <strong>${
    escapeHtml(resolved.model || "(none)")
  }</strong></span>
    </div>
  </div>

  <div class="ec-llm-section">
    <h3>Parameters</h3>
    <div class="form-group">
      <label for="ec-llm-temperature">Temperature</label>
      <div class="ec-llm-field-row">
        <input type="number" id="ec-llm-temperature" step="0.1" min="0" max="2" placeholder="0.3" value="${
    settings.temperature !== undefined ? settings.temperature : ""
  }" />
        ${
    isOverridden("temperature")
      ? '<button type="button" class="btn btn--sm btn--ghost" onclick="document.getElementById(\'ec-llm-temperature\').value=\'\'">Reset</button>'
      : ""
  }
      </div>
      <span class="ec-llm-resolved">Default: <strong>0.3</strong> (lower = more deterministic)</span>
    </div>
    <div class="form-group">
      <label for="ec-llm-max-tokens">Max Tokens</label>
      <div class="ec-llm-field-row">
        <input type="number" id="ec-llm-max-tokens" step="256" min="256" placeholder="8000" value="${
    settings.maxTokens !== undefined ? settings.maxTokens : ""
  }" />
        ${
    isOverridden("maxTokens")
      ? '<button type="button" class="btn btn--sm btn--ghost" onclick="document.getElementById(\'ec-llm-max-tokens\').value=\'\'">Reset</button>'
      : ""
  }
      </div>
      <span class="ec-llm-resolved">Default: <strong>8000</strong></span>
    </div>
  </div>

  <div class="ec-actions">
    <button
      class="btn btn--primary btn--sm"
      onclick="saveEntityCoreLLMSettings()"
    >Save & Restart</button>
  </div>
</div>

<script>
function saveEntityCoreLLMSettings() {
  const model = document.getElementById('ec-llm-model').value.trim();
  const temperature = document.getElementById('ec-llm-temperature').value;
  const maxTokens = document.getElementById('ec-llm-max-tokens').value;

  const body = {};
  if (model) body.model = model;
  if (temperature) body.temperature = parseFloat(temperature);
  if (maxTokens) body.maxTokens = parseInt(maxTokens, 10);

  fetch('/api/entity-core-llm-settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  .then(r => r.json())
  .then(d => {
    if (d.success) {
      // Reload the tab to show updated resolved values
      htmx.ajax('GET', '/fragments/settings/entity-core/llm', '#settings-content');
    } else {
      alert('Failed to save: ' + (d.error || 'Unknown error'));
    }
  })
  .catch(e => alert('Error: ' + e.message));
}
</script>`;
}

/**
 * Data for the Entity Core > Embeddings tab.
 */
export interface EntityCoreEmbeddingsData {
  settings: EntityCoreEmbeddingSettings;
  /** Psycheros's active embedding model — shown as the inherited default. */
  psycherosActiveRepoId: string;
  /** Resolved config after applying overrides. */
  resolved: {
    modelRepoId: string;
    dimension: number;
    chunkParams: ChunkParams;
  };
}

/**
 * Render the Entity Core > Embeddings tab. Lets the user override the model
 * repo and/or chunk params that entity-core uses, inheriting from Psycheros
 * by default. Dimension must match Psycheros (enforced server-side).
 */
export function renderEntityCoreEmbeddings(
  data: EntityCoreEmbeddingsData,
): string {
  const oobTabs = renderEntityCoreTabActiveState("embeddings");
  const { settings, psycherosActiveRepoId, resolved } = data;
  const cpOverride = settings.chunkParams ?? {};

  return `${oobTabs}
<div class="ec-overview">
  <p class="ec-llm-desc">Entity-core uses the same embedding model as Psycheros by default. Override fields below to use a different model — but the dimension <strong>must match</strong> Psycheros's, or cross-package graph search breaks.</p>

  <div class="ec-detail">
    <span class="ec-detail-label">Psycheros active:</span>
    <span class="ec-detail-value"><code>${
    escapeHtml(psycherosActiveRepoId)
  }</code></span>
  </div>
  <div class="ec-detail">
    <span class="ec-detail-label">Resolved:</span>
    <span class="ec-detail-value"><code>${
    escapeHtml(resolved.modelRepoId)
  }</code> (${resolved.dimension}d)</span>
  </div>

  <div class="ec-llm-section">
    <h3>Model Override</h3>
    <div class="form-group">
      <label for="ec-emb-model">HuggingFace Repo ID</label>
      <div class="ec-llm-field-row">
        <input type="text" id="ec-emb-model" placeholder="Inherits from Psycheros" value="${
    escapeHtml(settings.modelRepoId || "")
  }" />
        ${
    settings.modelRepoId
      ? '<button type="button" class="btn btn--sm btn--ghost" onclick="document.getElementById(\'ec-emb-model\').value=\'\'">Reset</button>'
      : ""
  }
      </div>
      <span class="ec-llm-resolved">Currently using: <strong>${
    escapeHtml(resolved.modelRepoId)
  }</strong> (${resolved.dimension}d)</span>
    </div>
  </div>

  <div class="ec-llm-section">
    <h3>Chunk Params (Advanced)</h3>
    <p class="ec-llm-desc">Leave blank to inherit from Psycheros. Override individual fields only when needed.</p>
    <div class="settings-grid">
      <label>
        <span>Target chars</span>
        <input type="number" id="ec-emb-target" min="256" max="16000" placeholder="${
    String(resolved.chunkParams.targetChars)
  }" value="${cpOverride.targetChars ?? ""}" />
      </label>
      <label>
        <span>Threshold chars</span>
        <input type="number" id="ec-emb-threshold" min="500" max="20000" placeholder="${
    String(resolved.chunkParams.thresholdChars)
  }" value="${cpOverride.thresholdChars ?? ""}" />
      </label>
      <label>
        <span>Min chars</span>
        <input type="number" id="ec-emb-min" min="50" max="2000" placeholder="${
    String(resolved.chunkParams.minChars)
  }" value="${cpOverride.minChars ?? ""}" />
      </label>
      <label>
        <span>Max chars</span>
        <input type="number" id="ec-emb-max" min="512" max="16000" placeholder="${
    String(resolved.chunkParams.maxChars)
  }" value="${cpOverride.maxChars ?? ""}" />
      </label>
      <label>
        <span>Overlap chars</span>
        <input type="number" id="ec-emb-overlap" min="0" max="1000" placeholder="${
    String(resolved.chunkParams.overlapChars)
  }" value="${cpOverride.overlapChars ?? ""}" />
      </label>
    </div>
  </div>

  <div class="ec-actions">
    <button class="btn btn--primary btn--sm" onclick="saveEntityCoreEmbeddingSettings()">Save & Restart</button>
  </div>
</div>

<script>
function saveEntityCoreEmbeddingSettings() {
  const modelRepoId = document.getElementById('ec-emb-model').value.trim();
  const target = document.getElementById('ec-emb-target').value;
  const threshold = document.getElementById('ec-emb-threshold').value;
  const min = document.getElementById('ec-emb-min').value;
  const max = document.getElementById('ec-emb-max').value;
  const overlap = document.getElementById('ec-emb-overlap').value;

  const body = {};
  if (modelRepoId) body.modelRepoId = modelRepoId;
  const chunkParams = {};
  if (target) chunkParams.targetChars = parseInt(target, 10);
  if (threshold) chunkParams.thresholdChars = parseInt(threshold, 10);
  if (min) chunkParams.minChars = parseInt(min, 10);
  if (max) chunkParams.maxChars = parseInt(max, 10);
  if (overlap) chunkParams.overlapChars = parseInt(overlap, 10);
  if (Object.keys(chunkParams).length > 0) body.chunkParams = chunkParams;

  fetch('/api/entity-core/embedding-settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  .then(r => r.json())
  .then(d => {
    if (d.success) {
      htmx.ajax('GET', '/fragments/settings/entity-core/embeddings', '#settings-content');
    } else {
      alert(d.error || 'Failed to save');
    }
  })
  .catch(e => alert('Error: ' + e.message));
}
</script>`;
}

/**
 * Render the Entity Core knowledge graph tab.
 * Renders the knowledge graph list/network editor for the Entity Core settings tab.
 */
export function renderEntityCoreGraph(
  stats: {
    totalNodes: number;
    totalEdges: number;
    nodesByType: Record<string, number>;
    edgesByType: Record<string, number>;
    vectorSearchAvailable: boolean;
  } | null,
): string {
  const oobTabs = renderEntityCoreTabActiveState("graph");
  const nodeCount = stats?.totalNodes ?? 0;
  const edgeCount = stats?.totalEdges ?? 0;

  return `${oobTabs}
<div class="gv">
  <div class="gv-header">
    <div class="gv-header-left">
      <div class="gv-title-block">
        <h2 class="gv-title">Knowledge Graph</h2>
        <div class="gv-stats">
          <span><strong>${nodeCount}</strong> nodes</span>
          <span class="gv-stats-sep">&middot;</span>
          <span><strong>${edgeCount}</strong> edges</span>
          <span class="gv-stats-sep gv-shown-row gv-hidden">&middot;</span>
          <span id="gv-shown-count" class="gv-stats-shown gv-shown-row gv-hidden"></span>
        </div>
      </div>
    </div>
    <div class="gv-header-actions">
      <div class="gv-view-toggle" id="gv-view-toggle">
        <button class="gv-view-toggle-btn active" data-view="list">List</button>
        <button class="gv-view-toggle-btn" data-view="graph">Network</button>
      </div>
      <button id="graph-refresh" class="btn btn--ghost btn--sm" title="Refresh">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/>
          <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
        </svg>
      </button>
    </div>
  </div>

  <div class="gv-toolbar">
    <input type="text" id="graph-search" placeholder="Search nodes..." class="gv-search" />
    <select id="graph-filter-type" class="gv-filter">
      <option value="">All types</option>
    </select>
    <label class="gv-limit-wrap" title="Maximum nodes to load">
      <span class="gv-limit-label">Max</span>
      <input type="number" id="graph-node-limit" class="gv-limit" min="1" step="100" value="500" inputmode="numeric" aria-label="Maximum nodes to load" />
    </label>
    <button id="gv-add-node" class="btn btn--ghost btn--sm" title="Add Node">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
      </svg>
      <span>Add Node</span>
    </button>
  </div>

  <div id="gv-list-view" class="gv-list-view">
    <div class="gv-loading"><div class="gv-spinner"></div></div>
  </div>

  <div id="gv-graph-view" class="gv-hidden">
    <div id="graph-container" class="gv-canvas">
      <div class="gv-loading"><div class="gv-spinner"></div></div>
    </div>
    <div id="graph-node-panel" class="gv-panel">
      <div class="gv-panel-header">
        <h3 id="panel-node-label">Node</h3>
        <button id="panel-close" class="btn btn--ghost btn--sm">&times;</button>
      </div>
      <div class="gv-panel-body" id="panel-content"></div>
    </div>
  </div>

  <!-- Create Node Modal -->
  <div id="graph-create-modal" class="gv-modal">
    <div class="gv-modal-box">
      <h3>Create Node</h3>
      <form id="create-node-form">
        <div class="gv-field">
          <label for="node-type">Type</label>
          <select id="node-type" name="type" required>
            <option value="person">Person</option>
            <option value="emotion">Emotion</option>
            <option value="topic" selected>Topic</option>
            <option value="preference">Preference</option>
            <option value="place">Place</option>
            <option value="goal">Goal</option>
            <option value="health">Health</option>
            <option value="boundary">Boundary</option>
            <option value="tradition">Tradition</option>
            <option value="insight">Insight</option>
          </select>
        </div>
        <div class="gv-field">
          <label for="node-label">Label</label>
          <input type="text" id="node-label" name="label" required placeholder="e.g. hiking, my partner, anxiety" />
        </div>
        <div class="gv-field">
          <label for="node-description">Description</label>
          <textarea id="node-description" name="description" rows="2" placeholder="Optional..."></textarea>
        </div>
        <div class="gv-modal-actions">
          <button type="button" class="btn btn--ghost" id="cancel-create">Cancel</button>
          <button type="submit" class="btn btn--primary">Create</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Edit Node Modal -->
  <div id="graph-edit-modal" class="gv-modal">
    <div class="gv-modal-box gv-modal-box--wide">
      <h3>Edit Node</h3>
      <form id="edit-node-form">
        <input type="hidden" id="edit-node-id" />
        <div class="gv-field">
          <label for="edit-node-type">Type</label>
          <select id="edit-node-type" name="type" required>
            <option value="person">Person</option>
            <option value="emotion">Emotion</option>
            <option value="topic">Topic</option>
            <option value="preference">Preference</option>
            <option value="place">Place</option>
            <option value="goal">Goal</option>
            <option value="health">Health</option>
            <option value="boundary">Boundary</option>
            <option value="tradition">Tradition</option>
            <option value="insight">Insight</option>
          </select>
        </div>
        <div class="gv-field">
          <label for="edit-node-label">Label</label>
          <input type="text" id="edit-node-label" required />
        </div>
        <div class="gv-field">
          <label for="edit-node-description">Description</label>
          <textarea id="edit-node-description" rows="2"></textarea>
        </div>
        <div class="gv-field" id="edit-connections-field" style="display:none">
          <label>Connections</label>
          <div id="edit-connections-list" class="gv-edit-conns"></div>
          <button type="button" class="btn btn--ghost btn--sm" id="edit-add-conn">+ Add Connection</button>
        </div>
        <div class="gv-modal-actions">
          <button type="button" class="btn btn--ghost" id="cancel-edit">Cancel</button>
          <button type="submit" class="btn btn--primary">Save</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Edge Creation Modal -->
  <div id="graph-edge-modal" class="gv-modal">
    <div class="gv-modal-box">
      <h3>Connect Nodes</h3>
      <form id="edge-create-form">
        <div class="gv-field">
          <label>From</label>
          <div class="gv-node-picker" id="edge-from-picker">
            <input type="text" class="gv-node-search-input" placeholder="Search nodes..." autocomplete="off" />
            <div class="gv-node-search-results" id="edge-from-results"></div>
            <input type="hidden" id="edge-from" name="fromId" required />
          </div>
        </div>
        <div class="gv-field">
          <label>To</label>
          <div class="gv-node-picker" id="edge-to-picker">
            <input type="text" class="gv-node-search-input" placeholder="Search nodes..." autocomplete="off" />
            <div class="gv-node-search-results" id="edge-to-results"></div>
            <input type="hidden" id="edge-to" name="toId" required />
          </div>
        </div>
        <div class="gv-field">
          <label for="edge-type">Relationship</label>
          <input type="text" id="edge-type" name="type" list="edge-type-suggestions" required placeholder="e.g. loves, works_with, values" />
          <datalist id="edge-type-suggestions">
            <option value="loves"><option value="close_to"><option value="friend_of">
            <option value="works_with"><option value="values"><option value="believes_in">
            <option value="respects"><option value="worried_about"><option value="proud_of">
            <option value="interested_in"><option value="skilled_at"><option value="family_of">
            <option value="nostalgic_for"><option value="frustrated_with"><option value="reminds_of">
            <option value="caused"><option value="led_to"><option value="part_of">
            <option value="associated_with"><option value="similar_to"><option value="dislikes">
          </datalist>
        </div>
        <div class="gv-field">
          <label for="edge-evidence">Evidence (optional)</label>
          <textarea id="edge-evidence" name="evidence" rows="2" placeholder="Why this connection?"></textarea>
        </div>
        <div class="gv-modal-actions">
          <button type="button" class="btn btn--ghost" id="cancel-edge">Cancel</button>
          <button type="submit" class="btn btn--primary">Connect</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Delete Confirmation Modal -->
  <div id="graph-delete-modal" class="gv-modal">
    <div class="gv-modal-box gv-delete-confirm">
      <h3>Delete Node</h3>
      <p id="delete-confirm-msg" class="gv-delete-msg">Are you sure?</p>
      <div class="gv-modal-actions">
        <button type="button" class="btn btn--ghost" id="cancel-delete">Cancel</button>
        <button type="button" class="btn btn--primary gv-delete-btn-confirm" id="confirm-delete">Delete</button>
      </div>
    </div>
  </div>
</div>

`;
}

/**
 * Render the Entity Core maintenance tab.
 * Contains consolidation status, batch populate graph, and embed memories sections.
 */
export function renderEntityCoreMaintenance(mcpAvailable: boolean): string {
  const oobTabs = renderEntityCoreTabActiveState("maintenance");

  // NOTE: Memory Consolidation removed from UI — it now runs automatically on
  // startup. The code is preserved below in case manual triggering is ever
  // needed again.
  //
  // const status: ConsolidationStatus = {
  //   weekly: mcpAvailable,
  //   monthly: mcpAvailable,
  //   yearly: mcpAvailable,
  // };
  //
  // const anyNeeded = status.weekly || status.monthly || status.yearly;
  //
  // const consolidationRows = ([
  //   { label: "Weekly", needed: status.weekly },
  //   { label: "Monthly", needed: status.monthly },
  //   { label: "Yearly", needed: status.yearly },
  // ] as const).map(({ label, needed }) => `
  //   <div class="consolidation-row">
  //     <span class="consolidation-row-label">${label}</span>
  //     <span class="consolidation-row-status ${
  //     needed ? "consolidation-needed" : "consolidation-up-to-date"
  //   }">${needed ? "Needs catch-up" : "Up to date"}</span>
  //   </div>
  // `).join("");
  //
  // let consolidationActionHtml = "";
  // if (anyNeeded) {
  //   consolidationActionHtml = `<button
  //     class="btn btn--primary btn--sm"
  //     id="ec-run-consolidation-btn"
  //     hx-post="/api/entity-core/consolidation/run"
  //     hx-target="#ec-consolidation-content"
  //     hx-swap="outerHTML"
  //   >Run Catch-up</button>`;
  // } else {
  //   consolidationActionHtml =
  //     `<div class="consolidation-all-clear">All consolidation levels are up to date.</div>`;
  // }

  const mcpRequiredHtml = mcpAvailable ? "" : `
  <div class="ec-disconnected">
    <p>These operations require an entity-core connection. Enable MCP with
      <code>PSYCHEROS_MCP_ENABLED=true</code>.</p>
  </div>`;

  return `${oobTabs}
<div class="ec-maintenance">

  ${mcpRequiredHtml}

  <!-- Memory Consolidation section removed — runs automatically on startup.
  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Memory Consolidation</h3>
    <p class="admin-action-desc">
      Merge daily and weekly memories into weekly, monthly, and yearly summaries
      via entity-core. Uses LLM to preserve key details.
    </p>
    <div id="ec-consolidation-content">
      <div class="consolidation-section">
        <div class="consolidation-status-list">
          CONSORIDATION_ROWS
        </div>
        <div class="consolidation-actions">
          CONSOLIDATION_ACTION_HTML
        </div>
      </div>
    </div>
  </div>
  -->

  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Batch Populate Knowledge Graph</h3>
    <p class="admin-action-desc">
      Runs <code>entity-core/scripts/batch-populate-graph.ts</code> to backfill
      the knowledge graph from existing memory files. Extracts entities and
      relationships via LLM, with semantic dedup to prevent duplicate nodes.
    </p>
    <div class="admin-action-form">
      <div class="admin-action-fields">
        <label class="admin-action-label" for="ec-batch-days">Days</label>
        <input id="ec-batch-days" type="number" min="1" max="3650" value="30" class="admin-input" />
      </div>
      <div class="admin-action-fields">
        <label class="admin-action-label" for="ec-batch-granularity">Granularity</label>
        <select id="ec-batch-granularity" class="admin-select">
          <option value="daily" selected>daily</option>
          <option value="weekly">weekly</option>
          <option value="monthly">monthly</option>
          <option value="yearly">yearly</option>
          <option value="significant">significant</option>
          <option value="all">all</option>
        </select>
      </div>
      <div class="admin-action-fields">
        <label class="admin-action-label">
          <input id="ec-batch-dry-run" type="checkbox" class="admin-checkbox" />
          Dry run
        </label>
      </div>
      <div class="admin-action-fields">
        <label class="admin-action-label">
          <input id="ec-batch-verbose" type="checkbox" class="admin-checkbox" />
          Verbose
        </label>
      </div>
      <button id="ec-batch-run-btn" class="admin-action-btn" onclick="window.ecRunBatchPopulate()">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polygon points="5 3 19 12 5 21 5 3"/>
        </svg>
        Run Script
      </button>
    </div>
    <div class="admin-section" id="ec-batch-output-section" style="display:none">
      <h3 class="admin-section-title">Output</h3>
      <div class="admin-action-output" id="ec-batch-output"></div>
    </div>
  </div>

  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Embed Existing Memories</h3>
    <p class="admin-action-desc">
      Runs <code>entity-core/scripts/embed-existing-memories.ts</code> to backfill
      vector embeddings for existing memory nodes in the knowledge graph.
    </p>
    <div class="admin-action-form">
      <div class="admin-action-fields">
        <label class="admin-action-label">
          <input id="ec-embed-dry-run" type="checkbox" class="admin-checkbox" />
          Dry run
        </label>
      </div>
      <div class="admin-action-fields">
        <label class="admin-action-label">
          <input id="ec-embed-verbose" type="checkbox" class="admin-checkbox" />
          Verbose
        </label>
      </div>
      <button id="ec-embed-run-btn" class="admin-action-btn" onclick="window.ecRunEmbedMemories()">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polygon points="5 3 19 12 5 21 5 3"/>
        </svg>
        Run Script
      </button>
    </div>
    <div class="admin-section" id="ec-embed-output-section" style="display:none">
      <h3 class="admin-section-title">Output</h3>
      <div class="admin-action-output" id="ec-embed-output"></div>
    </div>
  </div>

  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Purge Orphaned Embeddings</h3>
    <p class="admin-action-desc">
      Remove embedding cache entries for memory files that no longer exist.
      Use this after manually deleting memory files to prevent ghost results
      in memory search.
    </p>
    <div id="ec-purge-content">
      <button
        class="btn btn--primary btn--sm"
        id="ec-purge-btn"
        hx-post="/api/entity-core/embeddings/purge"
        hx-target="#ec-purge-content"
        hx-swap="outerHTML"
      >Purge Orphans</button>
    </div>
  </div>

  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Rebuild Memory Embeddings</h3>
    <p class="admin-action-desc">
      Clear all memory embeddings and rebuild them from existing memory files.
      This ensures the embedding cache matches the actual files on disk.
      May take several minutes with large memory stores.
    </p>
    <div id="ec-rebuild-content">
      <button
        class="btn btn--primary btn--sm"
        id="ec-rebuild-btn"
        hx-post="/api/entity-core/embeddings/rebuild"
        hx-target="#ec-rebuild-content"
        hx-swap="outerHTML"
      >Rebuild All</button>
    </div>
  </div>

</div>`;
}

// NOTE: Memory Consolidation removed from UI — it now runs automatically on
// startup. Helper functions preserved below in case manual triggering is ever
// needed again.
//
// /**
//  * Render consolidation running state for Entity Core context.
//  */
// export function renderECConsolidationRunning(): string {
//   const oobTabs = renderEntityCoreTabActiveState("maintenance");
//   return `${oobTabs}
// <div id="ec-consolidation-content">
//   <div class="consolidation-section">
//     <h3 class="admin-section-title">Memory Consolidation</h3>
//     <div class="consolidation-running">
//       <span class="consolidation-spinner"></span>
//       Running catch-up consolidation...
//     </div>
//     <div id="ec-consolidation-results"></div>
//   </div>
// </div>`;
// }
//
// /**
//  * Render consolidation complete state for Entity Core context.
//  */
// export function renderECConsolidationComplete(
//   results: { granularity: string; success: boolean; error?: string }[],
// ): string {
//   const oobTabs = renderEntityCoreTabActiveState("maintenance");
//
//   const successCount = results.filter((r) => r.success).length;
//   const failCount = results.filter((r) => !r.success).length;
//
//   const summaryParts: string[] = [];
//   if (successCount > 0) summaryParts.push(`${successCount} succeeded`);
//   if (failCount > 0) summaryParts.push(`${failCount} failed`);
//
//   const itemsHtml = results.map((r) => {
//     const cls = r.success
//       ? "consolidation-result-success"
//       : "consolidation-result-failure";
//     const text = r.success
//       ? `${r.granularity}: created`
//       : `${r.granularity}: ${escapeHtml(r.error || "failed")}`;
//     return `<div class="consolidation-result-item ${cls}">${
//       escapeHtml(text)
//     }</div>`;
//   }).join("");
//
//   return `${oobTabs}
// <div id="ec-consolidation-content">
//   <div class="consolidation-section">
//     <h3 class="admin-section-title">Memory Consolidation</h3>
//     <div class="consolidation-summary">${summaryParts.join(", ")}</div>
//     ${
//     itemsHtml
//       ? `<div class="consolidation-results-list">${itemsHtml}</div>`
//       : ""
//   }
//     <div class="consolidation-actions">
//       <button
//         class="btn btn--ghost btn--sm"
//         hx-get="/fragments/settings/entity-core/maintenance"
//         hx-target="#settings-content"
//         hx-swap="innerHTML"
//       >Refresh Status</button>
//     </div>
//   </div>
// </div>`;
// }

export function renderECEmbeddingPurgeRunning(): string {
  const oobTabs = renderEntityCoreTabActiveState("maintenance");
  return `${oobTabs}
<div id="ec-purge-content">
  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Purge Orphaned Embeddings</h3>
    <div class="consolidation-running">
      <span class="consolidation-spinner"></span>
      Scanning for orphaned embeddings...
    </div>
    <div id="ec-purge-results"></div>
  </div>
</div>`;
}

export function renderECEmbeddingPurgeComplete(result: {
  purged: number;
  remaining: number;
  message: string;
}): string {
  const oobTabs = renderEntityCoreTabActiveState("maintenance");
  return `${oobTabs}
<div id="ec-purge-content">
  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Purge Orphaned Embeddings</h3>
    <div class="consolidation-summary">${escapeHtml(result.message)}</div>
    <div class="consolidation-actions">
      <button
        class="btn btn--ghost btn--sm"
        hx-get="/fragments/settings/entity-core/maintenance"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Refresh Status</button>
    </div>
  </div>
</div>`;
}

export function renderECEmbeddingRebuildRunning(): string {
  const oobTabs = renderEntityCoreTabActiveState("maintenance");
  return `${oobTabs}
<div id="ec-rebuild-content">
  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Rebuild Memory Embeddings</h3>
    <div class="consolidation-running">
      <span class="consolidation-spinner"></span>
      Rebuilding embeddings... (this may take a while)
    </div>
    <div id="ec-rebuild-results"></div>
  </div>
</div>`;
}

export function renderECEmbeddingRebuildComplete(result: {
  rebuilt: number;
  failed: number;
  total: number;
  message: string;
}): string {
  const oobTabs = renderEntityCoreTabActiveState("maintenance");
  return `${oobTabs}
<div id="ec-rebuild-content">
  <div class="ec-maintenance-section">
    <h3 class="admin-section-title">Rebuild Memory Embeddings</h3>
    <div class="consolidation-summary">${escapeHtml(result.message)}</div>
    <div class="consolidation-actions">
      <button
        class="btn btn--ghost btn--sm"
        hx-get="/fragments/settings/entity-core/maintenance"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Refresh Status</button>
    </div>
  </div>
</div>`;
}

/**
 * Render the Entity Core snapshots tab.
 * Adapted from renderSnapshotsView for Entity Core tab context.
 */
export function renderEntityCoreSnapshots(
  snapshots: Array<{
    id: string;
    category: string;
    filename: string;
    timestamp: string;
    date: string;
    reason: string;
    source?: string;
  }>,
): string {
  const oobTabs = renderEntityCoreTabActiveState("snapshots");

  const grouped: Record<string, typeof snapshots> = {};
  for (const snapshot of snapshots) {
    if (!grouped[snapshot.date]) {
      grouped[snapshot.date] = [];
    }
    grouped[snapshot.date].push(snapshot);
  }

  const sortedDates = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

  let contentHtml = "";

  if (sortedDates.length === 0) {
    contentHtml = `<div class="snapshots-empty">
      <p>No snapshots available. Snapshots are created automatically on the scheduled hour (default 3 AM) and before major changes.</p>
      <button
        class="btn btn--primary"
        hx-post="/api/snapshots/create"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Create Manual Snapshot</button>
    </div>`;
  } else {
    contentHtml = `<div class="snapshots-header">
      <button
        class="btn btn--primary btn--sm"
        hx-post="/api/snapshots/create"
        hx-target="#settings-content"
        hx-swap="innerHTML"
      >Create Manual Snapshot</button>
    </div>`;

    for (const date of sortedDates) {
      const dateSnapshots = grouped[date];
      const formattedDate = formatSnapshotDate(date);

      contentHtml += `<div class="snapshot-group">
        <h3 class="snapshot-group-date">${escapeHtml(formattedDate)}</h3>`;

      for (const snapshot of dateSnapshots) {
        const formattedTime = formatTime(snapshot.timestamp);
        const encodedSnapshotId = encodeURIComponent(snapshot.id);
        const snapshotSource = snapshot.source || "entity-core";

        contentHtml += `
          <div class="snapshot-item"
            hx-get="/fragments/entity-core/snapshots/${encodedSnapshotId}"
            hx-target="#settings-content"
            hx-swap="innerHTML"
          >
            <span class="snapshot-category">${
          escapeHtml(snapshot.category)
        }</span>
            <span class="snapshot-filename">${
          escapeHtml(snapshot.filename.replace(/\.md$/, ""))
        }</span>
            <span class="snapshot-time">${formattedTime}</span>
            <span class="snapshot-reason">${escapeHtml(snapshot.reason)}</span>
            <span class="snapshot-source">${escapeHtml(snapshotSource)}</span>
          </div>
        `;
      }

      contentHtml += `</div>`;
    }
  }

  return `${oobTabs}
<div class="ec-snapshots">
  ${contentHtml}
</div>`;
}

/**
 * Render a snapshot preview for Entity Core context.
 */
export function renderEntityCoreSnapshotPreview(
  category: string,
  filename: string,
  content: string,
  snapshotId: string,
): string {
  const oobTabs = renderEntityCoreTabActiveState("snapshots");
  const displayName = filename.replace(/\.md$/, "").replace(/_/g, " ");
  const categoryLabel = category.charAt(0).toUpperCase() + category.slice(1);

  const lines = content.split("\n");
  let contentStart = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "" && i > 2) {
      contentStart = i + 1;
      break;
    }
  }
  const actualContent = lines.slice(contentStart).join("\n");

  const previewHtml = `<div class="snapshot-preview">
  <div class="snapshot-preview-header">
    <button
      class="btn btn--ghost btn--sm"
      hx-get="/fragments/settings/entity-core/snapshots"
      hx-target="#settings-content"
      hx-swap="innerHTML"
    >Back to Snapshots</button>
    <span class="snapshot-preview-filename">${escapeHtml(categoryLabel)} / ${
    escapeHtml(displayName)
  }</span>
  </div>
  <div class="snapshot-preview-content">
    <pre>${escapeHtml(actualContent)}</pre>
  </div>
  <div class="snapshot-preview-actions">
    <button
      class="btn btn--danger"
      hx-post="/api/snapshots/${encodeURIComponent(snapshotId)}/restore"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-confirm="Are you sure you want to restore this snapshot? This will replace the current ${
    escapeHtml(categoryLabel)
  } / ${escapeHtml(displayName)} file."
    >Restore Snapshot</button>
  </div>
</div>`;

  return `${oobTabs}
<div class="ec-snapshots">
  ${previewHtml}
</div>`;
}

// =============================================================================
// LLM Settings Template
// =============================================================================

/**
 * Render the LLM profile settings hub view (card grid of profiles).
 */
export function renderLLMProfileHub(settings: LLMProfileSettings): string {
  const profileCards = settings.profiles.map((p) => {
    const isActive = p.id === settings.activeProfileId;
    const preset = LLM_PROVIDER_PRESETS[p.provider];
    return `
    <a class="settings-hub-card ${isActive ? "settings-hub-card--active" : ""}"
       hx-get="/fragments/settings/llm/${escapeHtml(p.id)}"
       hx-target="#chat"
       hx-swap="innerHTML">
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">${escapeHtml(p.name)}</span>
        <span class="settings-hub-card-desc">
          ${escapeHtml(preset?.label || p.provider)} &mdash; ${
      escapeHtml(p.model)
    }
          ${isActive ? ' <span class="badge badge--active">Active</span>' : ""}
        </span>
      </div>
      <div class="settings-hub-card-actions">
        ${
      !isActive
        ? `<button type="button" class="settings-hub-card-action" title="Make this the active profile" onclick="event.stopPropagation(); event.preventDefault(); setAsActive('${
          escapeHtml(p.id)
        }')">Set Active</button>`
        : ""
    }
        <button type="button" class="settings-hub-card-action settings-hub-card-action--icon" title="Duplicate profile" aria-label="Duplicate profile" onclick="event.stopPropagation(); event.preventDefault(); duplicateLLMProfile('${
      escapeHtml(p.id)
    }')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
          </svg>
        </button>
      </div>
      <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="9 18 15 12 9 6"/>
      </svg>
    </a>`;
  }).join("");

  const addCard = `
    <button class="settings-hub-card settings-hub-card-add"
      hx-get="/fragments/settings/llm/new"
      hx-target="#chat"
      hx-swap="innerHTML">
      <div class="settings-hub-card-icon">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="12" y1="5" x2="12" y2="19"/>
          <line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
      </div>
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">Add Profile</span>
        <span class="settings-hub-card-desc">Configure a new LLM connection</span>
      </div>
    </button>`;

  return `<div class="settings-hub-grid">
    ${profileCards}
    ${addCard}
  </div>`;
}

/**
 * Render the Model Settings shell — the outer settings-view wrapper with
 * tab navigation. The tab content is supplied by the caller (LLM hub or
 * Embeddings tab). Tabs swap the entire #chat region via HTMX so each
 * tab is its own fragment URL.
 *
 * Pattern mirrors `renderEntityCoreHub` at line ~3908.
 *
 * @param activeTab - "llm" or "embeddings"
 * @param contentHtml - inner HTML for the active tab
 * @param profileCount - used in the header subtitle for the LLM tab
 */
export function renderModelSettingsShell(
  activeTab: "llm" | "embeddings",
  contentHtml: string,
  profileCount?: number,
): string {
  const tabs: Array<{ id: "llm" | "embeddings"; label: string }> = [
    { id: "llm", label: "LLM Profiles" },
    { id: "embeddings", label: "Embeddings" },
  ];

  const tabsHtml = tabs.map((tab) => {
    const isActive = tab.id === activeTab;
    const path = tab.id === "llm"
      ? "/fragments/settings/llm"
      : "/fragments/settings/llm/embeddings";
    return `<button
      class="settings-tab${isActive ? " active" : ""}"
      hx-get="${path}"
      hx-target="#chat"
      hx-swap="innerHTML"
      id="model-tab-${tab.id}"
    >${tab.label}</button>`;
  }).join("");

  const subtitle = activeTab === "llm"
    ? `Manage model connection profiles &mdash; ${profileCount ?? 0} profile${
      (profileCount ?? 0) !== 1 ? "s" : ""
    } configured`
    : "Choose the local embedding model I use for memory, vault, and graph search";

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Model Settings</h1>
        <p class="settings-desc">${subtitle}</p>
      </div>
    </div>
  </div>
  <div class="settings-tabs">
    ${tabsHtml}
  </div>
  <div class="settings-content" id="settings-content">
    ${contentHtml}
  </div>
</div>`;
}

/**
 * Render the Embeddings tab content (no shell). Caller wraps with
 * renderModelSettingsShell("embeddings", ...).
 */
export function renderEmbeddingsTab(
  settings: EmbeddingSettings,
  presets: readonly EmbeddingModelPreset[],
  downloadedRepoIds: string[],
  resolvedDimension: number,
  actualDimension?: number,
): string {
  const isCustom = !presets.some((p) => p.repoId === settings.modelRepoId);
  const presetOptions = presets.map((p) => {
    const selected = p.repoId === settings.modelRepoId;
    const downloaded = downloadedRepoIds.includes(p.repoId);
    const badge = "";
    const dimBadge = downloaded ? " ✓" : " ↓";
    return `<option value="${escapeHtml(p.repoId)}"${
      selected ? " selected" : ""
    }>${
      escapeHtml(p.label)
    } (${p.dimension}d, ${p.downloadSizeMb}MB${badge})${dimBadge}</option>`;
  }).join("\n");

  const activePreset = presets.find((p) => p.repoId === settings.modelRepoId);
  const activeDownloaded = downloadedRepoIds.includes(settings.modelRepoId);

  const cp = settings.chunkParams;

  return `<div class="embedding-settings" data-embedding-settings>
    <script type="application/json" id="embedding-presets-data">${
    JSON.stringify(presets).replace(/</g, "\\u003c")
  }</script>
    <script type="application/json" id="embedding-downloaded-data">${
    JSON.stringify(downloadedRepoIds)
  }</script>
    <script type="application/json" id="embedding-active-data">${
    JSON.stringify({
      modelRepoId: settings.modelRepoId,
      dimension: resolvedDimension,
      actualDimension: actualDimension ?? resolvedDimension,
      outOfSync: actualDimension !== undefined &&
        actualDimension !== resolvedDimension,
      downloaded: activeDownloaded,
      downloadSizeMb: activePreset?.downloadSizeMb ?? null,
    })
  }</script>

    <section class="theme-section">
      <h3 class="theme-section-title">Active Model</h3>
      <div class="embedding-current-model">
        <span class="embedding-current-label">Currently using:</span>
        <span class="embedding-current-name">${
    escapeHtml(activePreset?.label ?? settings.modelRepoId)
  }</span>
        <span class="embedding-current-meta">${resolvedDimension}d${
    activePreset ? `, ${activePreset.downloadSizeMb}MB` : ""
  }${
    activeDownloaded
      ? ' <span class="embedding-current-status embedding-current-status--ok">downloaded</span>'
      : ' <span class="embedding-current-status embedding-current-status--missing">not downloaded</span>'
  }</span>
        <code class="embedding-current-repo">${
    escapeHtml(settings.modelRepoId)
  }</code>
      </div>
      <p class="theme-section-desc">Pick a different model below.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="embedding-preset">Switch to</label>
          <select id="embedding-preset" class="input-field llm-input" onchange="globalThis.onEmbeddingPresetChange(this.value)">
            ${presetOptions}
            <option value="__custom__"${
    isCustom ? " selected" : ""
  }>Custom...</option>
          </select>
        </div>

        <div id="embedding-custom-row" class="llm-field" style="${
    isCustom ? "" : "display:none;"
  }">
          <label for="embedding-custom-repo">HuggingFace Repo ID or URL</label>
          <input id="embedding-custom-repo" type="text" class="input-field llm-input" placeholder="e.g. BAAI/bge-large-en-v1.5 or https://huggingface.co/BAAI/bge-large-en-v1.5" value="${
    isCustom ? escapeHtml(settings.modelRepoId) : ""
  }" oninput="globalThis.onCustomRepoInput(this.value)" />
          <div id="embedding-custom-dimension" class="theme-section-desc"></div>
        </div>
      </div>

      <div id="embedding-download-inline" class="embedding-download-inline" style="${
    activeDownloaded ? "display:none;" : ""
  }margin-top:12px;">
        <button class="btn btn--primary btn--sm" onclick="globalThis.downloadEmbeddingModel()">
          ↓ Download <span id="embedding-download-name">${
    escapeHtml(activePreset?.label ?? settings.modelRepoId)
  }</span>${activePreset ? ` (${activePreset.downloadSizeMb}MB)` : ""}
        </button>
        <span id="embedding-download-status" class="theme-section-desc" style="margin-left:8px;"></span>
      </div>
      <div id="embedding-downloaded-badge" class="theme-section-desc" style="${
    activeDownloaded ? "" : "display:none;"
  }margin-top:12px;">
        ✓ <strong>${
    escapeHtml(activePreset?.label ?? settings.modelRepoId)
  }</strong> is downloaded and ready.
      </div>

      <p class="theme-section-desc" style="margin-top:12px;">Current dimension: <strong>${resolvedDimension}</strong>. Active model: <code>${
    escapeHtml(settings.modelRepoId)
  }</code></p>
    </section>

    <section class="theme-section">
      <h3 class="theme-section-title">Chunk Sizes</h3>
      <p class="theme-section-desc">Sets the chunk sizes used when splitting long memories and vault documents before embedding. <strong>Changing any value triggers a full re-embed.</strong></p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="embedding-chunk-target">Target chars <span class="theme-section-desc" data-rec-container="targetChars"></span></label>
          <input id="embedding-chunk-target" type="number" class="input-field llm-input" data-chunk-param="targetChars" value="${cp.targetChars}" min="256" max="16000" />
        </div>
        <div class="llm-field">
          <label for="embedding-chunk-threshold">Threshold chars <span class="theme-section-desc">(content longer than this gets chunked)</span></label>
          <input id="embedding-chunk-threshold" type="number" class="input-field llm-input" data-chunk-param="thresholdChars" value="${cp.thresholdChars}" min="500" max="20000" />
        </div>
        <div class="llm-field">
          <label for="embedding-chunk-min">Min chars per chunk</label>
          <input id="embedding-chunk-min" type="number" class="input-field llm-input" data-chunk-param="minChars" value="${cp.minChars}" min="50" max="2000" />
        </div>
        <div class="llm-field">
          <label for="embedding-chunk-max">Max chars per chunk</label>
          <input id="embedding-chunk-max" type="number" class="input-field llm-input" data-chunk-param="maxChars" value="${cp.maxChars}" min="512" max="16000" />
        </div>
        <div class="llm-field">
          <label for="embedding-chunk-overlap">Overlap chars</label>
          <input id="embedding-chunk-overlap" type="number" class="input-field llm-input" data-chunk-param="overlapChars" value="${cp.overlapChars}" min="0" max="1000" />
        </div>
      </div>
    </section>

    <div style="margin-top: 16px;">
      <button id="embedding-save-btn" class="btn btn--primary" onclick="globalThis.saveEmbeddingSettings()">Save & Re-embed</button>
      <span id="embedding-save-status" class="theme-section-desc" style="margin-left:12px;"></span>
    </div>

    <div id="embedding-reembed-progress" class="import-progress" style="display:none;margin-top:16px;">
      <div class="import-progress-bar">
        <div id="embedding-reembed-progress-fill" class="import-progress-fill"></div>
      </div>
      <div id="embedding-reembed-progress-text" class="import-progress-text">Preparing...</div>
    </div>

    <div id="embedding-reembed-overlay" class="import-blocking-overlay" style="display:none;">
      <div class="import-blocking-text">Re-embedding memories, messages, and graph nodes...</div>
      <div class="import-blocking-subtext">Do not close this page. The chat will be unavailable until this completes.</div>
    </div>

    <script>
      // HTMX swaps this fragment in after the tab click; the main
      // DOMContentLoaded has already fired by then, so we re-run the
      // per-tab init here.
      if (globalThis.initEmbeddingsTab) globalThis.initEmbeddingsTab();
    </script>
  </div>`;
}

/**
 * Render the LLM profile edit/create form.
 */
export function renderLLMProfileEdit(
  profile: LLMConnectionProfile | undefined,
  isNew: boolean,
  activeProfileId: string,
): string {
  const maskedKey = profile ? maskApiKey(profile.apiKey) : "";
  const isActive = !isNew && profile?.id === activeProfileId;
  const profileId = profile?.id || "";

  // Build provider options
  const providerOptions = Object.entries(LLM_PROVIDER_PRESETS).map((
    [key, preset],
  ) =>
    `<option value="${escapeHtml(key)}" ${
      profile?.provider === key ? "selected" : ""
    }>${escapeHtml(preset.label)}</option>`
  ).join("");

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">${
    isNew ? "New LLM Profile" : escapeHtml(profile!.name)
  }</h1>
        <p class="settings-desc">${
    isNew
      ? "Configure a new model connection"
      : "Edit this LLM connection profile"
  }</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">

    <input type="hidden" id="llm-profile-id" value="${escapeHtml(profileId)}">

    <!-- Profile Identity -->
    <section class="theme-section">
      <h3 class="theme-section-title">Profile</h3>
      <p class="theme-section-desc">Name and provider selection</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="llm-name">Profile Name</label>
          <input type="text" id="llm-name" class="input-field llm-input" value="${
    isNew ? "" : escapeHtml(profile!.name)
  }" placeholder="My OpenRouter, GPT-4o, etc.">
        </div>
        <div class="llm-field">
          <label for="llm-provider">Provider</label>
          <select id="llm-provider" class="input-field llm-input" onchange="onProviderChange()">
            ${providerOptions}
          </select>
        </div>
      </div>
    </section>

    <!-- Connection Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Connection</h3>
      <p class="theme-section-desc">API endpoint, credentials, and model selection</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="llm-base-url">Base URL</label>
          <input type="url" id="llm-base-url" class="input-field llm-input" value="${
    isNew
      ? "https://openrouter.ai/api/v1/chat/completions"
      : escapeHtml(profile!.baseUrl)
  }" placeholder="https://api.example.com/v1/chat/completions">
        </div>
        <div class="llm-field">
          <label for="llm-api-key">API Key</label>
          <div class="llm-api-key-row">
            <input type="password" id="llm-api-key" class="input-field llm-input" value="${
    escapeHtml(maskedKey)
  }" placeholder="Enter API key...">
            <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleApiKeyVisibility()" title="Show/hide key">
              <svg id="eye-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            </button>
          </div>
        </div>
        <div class="llm-field">
          <label for="llm-model">Model</label>
          <input type="text" id="llm-model" class="input-field llm-input" value="${
    isNew ? "z-ai/glm-4.7" : escapeHtml(profile!.model)
  }" placeholder="model-name">
        </div>
      </div>
    </section>

    <!-- Worker Model Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Worker Model</h3>
      <p class="theme-section-desc">Lighter model for auto-titling and summarization tasks, daily memories included. It is sent none of the sampling settings on this page — only a token limit, up to ${
    WORKER_MAX_TOKENS.toLocaleString("en-US")
  }. With none named, the main model does these jobs itself — and it steps in whenever the worker fails.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="llm-worker-model">Worker Model</label>
          <input type="text" id="llm-worker-model" class="input-field llm-input" value="${
    isNew ? "GLM-4.5-Air" : escapeHtml(profile!.workerModel)
  }" placeholder="lighter-model-name (optional)">
        </div>
      </div>
    </section>

    <!-- Sampling Parameters Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Sampling Parameters</h3>
      <p class="theme-section-desc">Control randomness and diversity of responses</p>
      <div style="margin-bottom:1rem;">
        <label class="toggle-label">
          <input type="checkbox" id="llm-use-default-sampling" role="switch" aria-label="Use the model's default sampling" ${
    profile?.useDefaultSampling ? "checked" : ""
  }>
          <span class="toggle-slider"></span>
          <span class="toggle-text">Use the model's default sampling</span>
        </label>
        <p class="label-hint" style="margin-top:0.5rem;font-size:0.8rem;opacity:0.7;">When on, the settings below are not sent and the model uses its own defaults. Max tokens is still sent. For models that reject sampling settings, such as newer Claude models.</p>
      </div>
      <div class="llm-sliders">
        <div class="slider-group">
          <label for="llm-temperature">Temperature</label>
          <input type="range" id="llm-temperature" min="0" max="2" step="0.01" value="${
    isNew ? "1" : profile!.temperature
  }" oninput="document.getElementById('llm-temperature-val').textContent = this.value">
          <span id="llm-temperature-val">${
    isNew ? "1" : profile!.temperature
  }</span>
        </div>
        <div class="slider-group">
          <label for="llm-top-p">Top P</label>
          <input type="range" id="llm-top-p" min="0" max="1" step="0.01" value="${
    isNew ? "0.95" : profile!.topP
  }" oninput="document.getElementById('llm-top-p-val').textContent = this.value">
          <span id="llm-top-p-val">${isNew ? "0.95" : profile!.topP}</span>
        </div>
        <div class="llm-field-row">
          <div class="llm-field inline">
            <label for="llm-top-k">Top K <span class="label-hint">(0 = disabled)</span></label>
            <input type="number" id="llm-top-k" class="input-field llm-input sm" value="${
    isNew ? "0" : profile!.topK
  }" min="0" max="200" step="1">
          </div>
        </div>
        <div class="slider-group">
          <label for="llm-freq-penalty">Frequency Penalty</label>
          <input type="range" id="llm-freq-penalty" min="-2" max="2" step="0.01" value="${
    isNew ? "0" : profile!.frequencyPenalty
  }" oninput="document.getElementById('llm-freq-penalty-val').textContent = this.value">
          <span id="llm-freq-penalty-val">${
    isNew ? "0" : profile!.frequencyPenalty
  }</span>
        </div>
        <div class="slider-group">
          <label for="llm-pres-penalty">Presence Penalty</label>
          <input type="range" id="llm-pres-penalty" min="-2" max="2" step="0.01" value="${
    isNew ? "0" : profile!.presencePenalty
  }" oninput="document.getElementById('llm-pres-penalty-val').textContent = this.value">
          <span id="llm-pres-penalty-val">${
    isNew ? "0" : profile!.presencePenalty
  }</span>
        </div>
      </div>
    </section>

    <!-- Limits Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Generation Limits</h3>
      <p class="theme-section-desc">Maximum response length and context window</p>
      <div class="llm-fields">
        <div class="llm-field-row">
          <div class="llm-field inline">
            <label for="llm-max-tokens">Max Tokens</label>
            <input type="number" id="llm-max-tokens" class="input-field llm-input sm" value="${
    isNew ? "4096" : profile!.maxTokens
  }" min="1" max="100000" step="1">
          </div>
          <div class="llm-field inline">
            <label for="llm-context-length">Context Window <span class="label-hint">(reference)</span></label>
            <input type="number" id="llm-context-length" class="input-field llm-input sm" value="${
    isNew ? "128000" : profile!.contextLength
  }" min="1" max="1000000" step="1">
          </div>
        </div>
      </div>
    </section>

    <!-- Behavior Section -->
    <section class="theme-section">
      <h3 class="theme-section-title">Behavior</h3>
      <p class="theme-section-desc">Chain-of-thought, reasoning, and caching settings</p>
      <label class="toggle-label">
        <input type="checkbox" id="llm-thinking" role="switch" aria-label="Chain-of-Thought Reasoning" ${
    isNew ? "checked" : profile!.thinkingEnabled ? "checked" : ""
  }>
        <span class="toggle-slider"></span>
        <span class="toggle-text">Chain-of-Thought Reasoning</span>
      </label>

      <!-- Reasoning Effort -->
      <div style="margin-top:1rem;">
        <label for="llm-reasoning-effort" style="display:block;font-weight:600;margin-bottom:0.25rem;">Reasoning Effort</label>
        <input type="text" id="llm-reasoning-effort" class="input-field llm-input" value="${
    escapeHtml(profile?.reasoningEffort ?? "")
  }" placeholder="e.g. low, high, max — empty for provider default">
        <p class="label-hint" style="margin-top:0.25rem;font-size:0.8rem;opacity:0.7;">Write-in, provider-specific (low / medium / high / max — some accept more). Requires Chain-of-Thought to be on; models without an effort setting ignore it.</p>
      </div>

      <!-- Caching Mode (cache-friendly context placement) -->
      <div style="margin-top:1rem;">
        <span style="display:block;font-weight:600;margin-bottom:0.25rem;">Caching Mode</span>
        <label class="toggle-label">
          <input type="checkbox" id="llm-context-style" role="switch" aria-label="Cache-friendly mode" ${
    profile?.contextStyle === "cache-friendly" ? "checked" : ""
  }>
          <span class="toggle-slider"></span>
          <span class="toggle-text">Cache-friendly mode</span>
        </label>
        <p class="label-hint" style="margin-top:0.5rem;font-size:0.8rem;opacity:0.7;">When on, the volatile context (memories, lorebook, situational awareness) is placed as a final system message after the user's message — every earlier token stays identical between turns, so providers that cache prompts reuse them. Only enable this if the provider accepts system messages after user messages.</p>
      </div>
      <p class="label-hint" id="thinking-provider-note" style="margin-top:0.5rem;font-size:0.8rem;opacity:0.7;">Not supported by all providers. Unsupported providers will silently ignore this parameter.</p>

      <!-- Persistent Reasoning (Intra-Turn) -->
      <div style="margin-top:1rem;">
        <label for="llm-persistent-intra" style="display:block;font-weight:600;margin-bottom:0.25rem;">Persistent Reasoning (Intra-Turn)</label>
        <select id="llm-persistent-intra" class="input-field" onchange="updatePersistentReasoningWarnings()" style="width:100%">
          <option value="auto" ${
    isNew || profile?.persistentReasoningIntraTurn !== "on" &&
        profile?.persistentReasoningIntraTurn !== "off"
      ? "selected"
      : ""
  }>Auto (per provider)</option>
          <option value="on" ${
    profile?.persistentReasoningIntraTurn === "on" ? "selected" : ""
  }>On (force enable)</option>
          <option value="off" ${
    profile?.persistentReasoningIntraTurn === "off" ? "selected" : ""
  }>Off (force disable)</option>
        </select>
        <p class="label-hint" style="margin-top:0.25rem;font-size:0.8rem;opacity:0.7;">When working through a multi-step task, reasoning is retained between steps so each step builds on the last. Set to <strong>on</strong> if the provider accepts <code>reasoning_content</code> on inbound messages (DeepSeek, GLM, Venice.ai pointing at DeepSeek-R1, many OpenRouter backing models). <strong>Auto</strong> only enables this for verified providers.</p>
        <p class="label-hint" id="persistent-intra-warning" style="margin-top:0.25rem;font-size:0.8rem;color:var(--c-warning);display:none;">This provider isn't in the verified list for persistent reasoning. If the API returns 400 errors on multi-step turns, set this back to auto or off.</p>
      </div>

      <!-- Persistent Reasoning (Inter-Turn) -->
      <div style="margin-top:0.75rem;">
        <label for="llm-persistent-inter" style="display:block;font-weight:600;margin-bottom:0.25rem;">Persistent Reasoning (Inter-Turn)</label>
        <input type="number" id="llm-persistent-inter" min="0" max="20" value="${
    isNew ? 0 : profile?.persistentReasoningInterTurns ?? 0
  }" oninput="updatePersistentReasoningWarnings()" style="width:6rem;padding:0.4rem;background:var(--c-bg-raised);color:var(--c-fg);border:1px solid var(--c-border);border-radius:4px;">
        <p class="label-hint" style="margin-top:0.25rem;font-size:0.8rem;opacity:0.7;">How many past turns of thinking are carried forward. Higher values improve cohesion but consume context budget — each turn's reasoning can run 1-5k tokens. 0 disables.</p>
        <p class="label-hint" id="persistent-inter-warning" style="margin-top:0.25rem;font-size:0.8rem;color:var(--c-warning);display:none;">This provider isn't in the verified list for persistent reasoning. If the API returns 400 errors, set this back to 0.</p>
      </div>

      <!-- What the model takes itself: declared, never assumed -->
      <div style="margin-top:0.75rem;">
        <div style="font-weight:600;margin-bottom:0.25rem;">Accepts</div>
        <label style="display:flex;align-items:center;gap:0.5rem;cursor:pointer;">
          <input type="checkbox" id="llm-accepts-images" role="switch" ${
    profile?.multimodal ? "checked" : ""
  }>
          <span>Images</span>
        </label>
        <label style="display:flex;align-items:center;gap:0.5rem;cursor:pointer;margin-top:0.35rem;">
          <input type="checkbox" id="llm-accepts-audio" role="switch" ${
    profile?.acceptsAudio ? "checked" : ""
  }>
          <span>Audio</span>
        </label>
        <p class="label-hint" style="margin-top:0.25rem;font-size:0.8rem;opacity:0.7;">Declare what this model takes itself. Images ride the turn as native content parts (pixels are transient; the transcript keeps markers). Audio: audio clips and uploaded files are understood by this model in one pass before the turn. Off by default; the captioning and audio-source fallbacks apply when off.</p>
      </div>
    </section>

    <!-- Actions -->
    <div class="llm-actions">
      <div class="llm-actions-left">
        <button class="btn btn--primary" onclick="saveProfile(event)">Save Profile</button>
        <button class="btn btn--ghost" onclick="testProfileConnection()" id="test-connection-btn">Test Connection</button>
        ${
    !isNew && !isActive
      ? `<button class="btn btn--ghost" onclick="setAsActive('${
        escapeHtml(profileId)
      }')">Set as Active</button>`
      : ""
  }
      </div>
      <div class="llm-actions-right">
        ${
    !isNew
      ? `<button class="btn btn--ghost" onclick="deleteProfile('${
        escapeHtml(profileId)
      }')" id="delete-profile-btn">Delete Profile</button>`
      : ""
  }
        <button class="btn btn--ghost" onclick="htmx.ajax('GET', '/fragments/settings/llm', { target: '#chat', swap: 'innerHTML' })">Cancel</button>
      </div>
    </div>

    <!-- Status -->
    <div id="llm-status" class="llm-status" style="display:none;"></div>

  </div>
</div>

<input type="hidden" id="llm-is-new" value="${isNew ? "true" : "false"}">
<script type="application/json" id="llm-provider-presets-data">${
    JSON.stringify(LLM_PROVIDER_PRESETS)
  }</script>
`;
}

/**
 * Render the LLM settings view (legacy, kept for backward compat).
 * @deprecated Use renderLLMProfileHub and renderLLMProfileEdit instead.
 */
export function renderLLMSettings(_settings: LLMSettings): string {
  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">LLM Settings</h1>
        <p class="settings-desc">Configure model connection, sampling parameters, and generation limits</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    <div class="llm-status" style="display:block;">This settings page has been updated. Please refresh.</div>
  </div>
</div>`;
}

// =============================================================================
// Tools Settings Template
// =============================================================================

function renderToolCategory(
  category: typeof TOOL_CATEGORIES[number],
  tools: { name: string; description: string; enabled: boolean }[],
): string {
  const catId = `cat-${category.id}`;
  return `<section class="tools-category" id="${catId}">
  <div class="tools-category-header">
    <div>
      <h3 class="tools-category-title">${escapeHtml(category.name)}</h3>
      <p class="tools-category-desc">${escapeHtml(category.description)}</p>
    </div>
    <div class="tools-category-actions">
      <button class="btn btn--ghost btn--xs" onclick="toggleCategoryTools('${category.id}', true)">Enable All</button>
      <button class="btn btn--ghost btn--xs" onclick="toggleCategoryTools('${category.id}', false)">Disable All</button>
    </div>
  </div>
  <div class="tools-list">
    ${tools.map((t) => renderToolItem(t)).join("\n")}
  </div>
</section>`;
}

function renderToolItem(
  tool: { name: string; description: string; enabled: boolean },
): string {
  const inputId = `tool-${tool.name}`;
  const descTrunc = tool.description.length > 80
    ? escapeHtml(tool.description.slice(0, 80)) + "..."
    : escapeHtml(tool.description);
  return `<div class="tool-item">
  <label class="toggle-label" for="${inputId}">
    <input type="checkbox" id="${inputId}" name="${tool.name}" data-tool-name="${tool.name}" ${
    tool.enabled ? "checked" : ""
  }>
    <span class="toggle-slider"></span>
  </label>
  <div class="tool-item-info">
    <span class="tool-item-name">${escapeHtml(tool.name)}</span>
    <span class="tool-item-desc">${descTrunc}</span>
  </div>
  <button class="tool-item-expand" onclick="toggleToolDetail('${tool.name}')" title="Show details">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <polyline points="6 9 12 15 18 9"/>
    </svg>
  </button>
  <div class="tool-detail" id="detail-${tool.name}" style="display:none;">
    <p class="tool-detail-desc">${escapeHtml(tool.description)}</p>
    <div class="tool-detail-params" id="params-${tool.name}"></div>
  </div>
</div>`;
}

/**
 * Render External Connections page with tabbed navigation.
 * Tabs: Channels (Discord, etc.), Home (smart devices), and Web Search.
 */

function renderBLEDeviceRow(
  device?: {
    id: string;
    name: string;
    type: string;
    enabled: boolean;
    streams?: Record<
      string,
      { label: string; xmlTag: string; enabled: boolean }
    >;
  },
  connected?: boolean,
): string {
  const d = device ?? {
    id: "",
    name: "",
    type: "ble",
    enabled: true,
    streams: undefined,
  };
  const streamsHtml = d.streams && Object.keys(d.streams).length > 0
    ? `<details class="ble-streams-section" style="margin-top:8px;width:100%;">
    <summary style="cursor:pointer;font-size:var(--font-size-xs);color:var(--c-fg-muted);padding:4px 0;">
      Data Streams (${Object.keys(d.streams).length})
    </summary>
    <div style="display:flex;flex-direction:column;gap:6px;padding:8px 0 0 0;">
      ${
      Object.entries(d.streams).map(([streamId, config]) =>
        `<div style="display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap;">
        <span style="font-size:var(--font-size-xs);color:var(--c-fg-muted);min-width:100px;">${
          escapeHtml(config.label)
        }</span>
        <label style="display:flex;flex-direction:column;gap:2px;">
          <span style="font-size:var(--font-size-xs);color:var(--c-fg-muted);">XML Tag</span>
          <input type="text" value="${
          escapeHtml(config.xmlTag)
        }" data-stream-id="${
          escapeHtml(streamId)
        }" data-stream-field="xmlTag" style="width:120px;" class="settings-input" />
        </label>
        <label style="display:flex;align-items:center;gap:4px;font-size:var(--font-size-xs);color:var(--c-fg-muted);cursor:pointer;margin-top:14px;">
          <input type="checkbox" data-stream-id="${
          escapeHtml(streamId)
        }" data-stream-field="enabled" ${
          config.enabled ? "checked" : ""
        } style="accent-color:var(--c-accent);" />
          In SA
        </label>
      </div>`
      ).join("\n")
    }
    </div>
  </details>`
    : "";
  const statusBadge =
    `<span class="ble-status-badge" style="font-size:var(--font-size-xs);padding:2px 8px;border-radius:8px;margin-top:14px;${
      connected
        ? "background:var(--c-success-subtle);color:var(--c-success);"
        : "background:var(--c-wash-strong);color:var(--c-fg-muted);"
    }">${connected ? "Connected" : "Disconnected"}</span>`;
  return `<div class="ble-device-row" data-device-id="${
    escapeHtml(d.id)
  }" style="display:flex;gap:var(--sp-2);align-items:center;margin-bottom:var(--sp-2);flex-wrap:wrap;">
  <label style="display:flex;flex-direction:column;gap:2px;">
    <span style="font-size:var(--font-size-xs);color:var(--c-fg-muted);">ID</span>
    <input type="text" placeholder="e.g. banglejs-1" value="${
    escapeHtml(d.id)
  }" data-field="id" style="width:140px;" class="settings-input" />
  </label>
  <label style="display:flex;flex-direction:column;gap:2px;">
    <span style="font-size:var(--font-size-xs);color:var(--c-fg-muted);">Display Name</span>
    <input type="text" placeholder="e.g. My Bangle.js" value="${
    escapeHtml(d.name)
  }" data-field="name" style="width:160px;" class="settings-input" />
  </label>
  <label style="display:flex;flex-direction:column;gap:2px;">
    <span style="font-size:var(--font-size-xs);color:var(--c-fg-muted);">Type</span>
    <input type="text" placeholder="e.g. banglejs" value="${
    escapeHtml(d.type)
  }" data-field="type" style="width:100px;" class="settings-input" />
  </label>
  <label style="display:flex;align-items:center;gap:4px;font-size:var(--font-size-xs);color:var(--c-fg-muted);cursor:pointer;margin-top:14px;">
    <input type="checkbox" data-field="enabled" ${
    d.enabled ? "checked" : ""
  } style="accent-color:var(--c-accent);" />
    Enabled
  </label>
  ${statusBadge}
  <button class="btn btn--xs" onclick="this.closest('.ble-device-row').remove()" title="Remove device" style="margin-top:14px;background:var(--c-bg-hover);border:1px solid var(--c-border);color:var(--c-fg);">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
    </svg>
  </button>
  ${streamsHtml}
</div>`;
}

export function renderConnectionsSettings(
  discordSettings: DiscordSettings,
  homeSettings: import("../llm/home-settings.ts").HomeSettings,
  webSearchSettings?: import("../llm/web-search-settings.ts").WebSearchSettings,
  lovenseSettings?: import("../llm/lovense-settings.ts").LovenseSettings,
  buttplugSettings?: import("../llm/buttplug-settings.ts").ButtplugSettings,
  bleSettings?: import("../llm/ble-settings.ts").BLESettings,
): string {
  const channelsContent = renderChannelsTab(discordSettings);
  const homeContent = renderHomeTab(homeSettings);
  const wsSettings = webSearchSettings ??
    { provider: "disabled" as const, tavilyApiKey: "", braveApiKey: "" };
  const lvSettings = lovenseSettings ??
    {
      enabled: false,
      connection: { domain: "", port: 34568, secure: true },
      customInstructions: "",
    };
  const bpSettings = buttplugSettings ??
    {
      enabled: false,
      websocketUrl: "ws://127.0.0.1:12345",
      customInstructions: "",
    };
  const blSettings = bleSettings ?? { devices: [] };

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">External Connections</h1>
        <p class="settings-desc">Discord, web search, and third-party integrations</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">

    <nav class="connections-nav">
      <button class="connections-nav-tab active" data-tab="channels" onclick="switchConnectionsTab('channels')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
        </svg>
        Channels
      </button>
      <button class="connections-nav-tab" data-tab="home" onclick="switchConnectionsTab('home')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
          <polyline points="9 22 9 12 15 12 15 22"/>
        </svg>
        Home
      </button>
      <button class="connections-nav-tab" data-tab="websearch" onclick="switchConnectionsTab('websearch')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"/>
          <line x1="2" y1="12" x2="22" y2="12"/>
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
        </svg>
        Web Search
      </button>
      <button class="connections-nav-tab" data-tab="intimacy" onclick="switchConnectionsTab('intimacy')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
        </svg>
        Intimacy
      </button>
      <button class="connections-nav-tab" data-tab="ble" onclick="switchConnectionsTab('ble')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M6.5 6.5l11 11"/>
          <path d="M6.5 17.5l11-11"/>
          <path d="M12 2v7"/>
          <path d="M12 15v7"/>
        </svg>
        Bridge devices
      </button>
      <button class="connections-nav-tab" data-tab="remote" onclick="switchConnectionsTab('remote');PsycherosRemoteAccess.refresh()">Remote Access</button>
    </nav>

    <div id="connections-tab-channels" class="connections-tab-panel">${channelsContent}</div>
    <div id="connections-tab-home" class="connections-tab-panel" style="display:none;">${homeContent}</div>

    <div id="connections-tab-websearch" class="connections-tab-panel" style="display:none;">

    <!-- Provider Selection -->
    <section class="theme-section">
      <h3 class="theme-section-title">Provider</h3>
      <p class="theme-section-desc">Choose which web search service to use</p>
      <div class="llm-fields">
        <label class="radio-label">
          <input type="radio" name="ws-provider" value="none" ${
    wsSettings.provider === "disabled" ? "checked" : ""
  }>
          <span class="radio-text">None</span>
          <span class="label-hint">No web search capability</span>
        </label>
        <label class="radio-label">
          <input type="radio" name="ws-provider" value="tavily" ${
    wsSettings.provider === "tavily" ? "checked" : ""
  }>
          <span class="radio-text">Tavily</span>
          <span class="label-hint">AI-optimized search API (requires API key)</span>
        </label>
        <label class="radio-label">
          <input type="radio" name="ws-provider" value="brave" ${
    wsSettings.provider === "brave" ? "checked" : ""
  }>
          <span class="radio-text">Brave Search</span>
          <span class="label-hint">General web search API (requires API key)</span>
        </label>
      </div>
    </section>

    <!-- Tavily API Key -->
    <section class="theme-section" id="ws-tavily-section" style="${
    wsSettings.provider === "tavily" ? "" : "display:none;"
  }">
      <h3 class="theme-section-title">Tavily API Key</h3>
      <p class="theme-section-desc">Get an API key from <a href="https://tavily.com" target="_blank" rel="noopener" style="color:var(--c-accent)">tavily.com</a></p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="ws-tavily-key">API Key</label>
          <input type="password" id="ws-tavily-key" class="input-field llm-input" value="${
    escapeHtml(wsSettings.tavilyApiKey || "")
  }" placeholder="tvly-...">
        </div>
      </div>
    </section>

    <!-- Brave API Key -->
    <section class="theme-section" id="ws-brave-section" style="${
    wsSettings.provider === "brave" ? "" : "display:none;"
  }">
      <h3 class="theme-section-title">Brave Search API Key</h3>
      <p class="theme-section-desc">Get an API key from <a href="https://brave.com/search/api/" target="_blank" rel="noopener" style="color:var(--c-accent)">brave.com/search/api</a></p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="ws-brave-key">API Key</label>
          <input type="password" id="ws-brave-key" class="input-field llm-input" value="${
    escapeHtml(wsSettings.braveApiKey || "")
  }" placeholder="BSA-...">
        </div>
      </div>
    </section>

    <!-- Actions -->
    <div class="llm-actions">
      <div class="llm-actions-left">
        <button class="btn btn--primary" onclick="saveWebSearchSettings(event)">Save Settings</button>
      </div>
      <button class="btn btn--ghost" onclick="resetWebSearchDefaults(event)">Reset to Defaults</button>
    </div>

    <!-- Status -->
    <div id="ws-status" class="llm-status" style="display:none;"></div>

    </div>

    <div id="connections-tab-intimacy" class="connections-tab-panel" style="display:none;">
      <div class="intimacy-section-header">
        <h2 class="intimacy-section-title">Lovense Connect</h2>
        <p class="intimacy-section-desc">Control Lovense devices via the official Connect app bridge</p>
      </div>
      ${renderLovenseTab(lvSettings)}
      <div class="intimacy-section-header">
        <h2 class="intimacy-section-title">Universal (Intiface Central)</h2>
        <p class="intimacy-section-desc">Control any supported device via the universal Buttplug protocol</p>
      </div>
      ${renderButtplugTab(bpSettings)}
    </div>

    <div id="connections-tab-ble" class="connections-tab-panel" style="display:none;">
      <section class="theme-section">
        <h3 class="theme-section-title">Device Bridge</h3>
        <p class="theme-section-desc">
          Connect BLE devices (smartwatches, sensors, etc.) so I can reach
          through them physically. The device must support the Nordic UART
          Service (NUS). Keep this tab open while connected — BLE requires the
          browser to stay active.
        </p>
        <div id="device-bridge-status" style="margin-top:8px;color:var(--c-fg-muted);">
          No device connected
        </div>
        <div style="margin-top:12px;display:flex;gap:8px;">
          <button class="btn btn-primary" onclick="connectDeviceBridge()">
            Connect BLE Device
          </button>
          <button class="btn" onclick="disconnectDeviceBridge()">
            Disconnect
          </button>
        </div>
      </section>

      <section class="theme-section" style="margin-top:var(--sp-6);">
        <h3 class="theme-section-title">Configured Devices</h3>
        <p class="theme-section-desc">
          Define devices here so tools can reference them by a stable ID
          (e.g. "banglejs-1") instead of the browser-assigned UUID.
          <strong>ID</strong> is the routing handle tools use.
          <strong>Display Name</strong> is what shows up in the UI.
          <strong>Type</strong> is the device family (e.g. banglejs, phone).
          A device its bridge announces is added here on its own. Switch it
          off instead of deleting it, or it is added again when the bridge
          reconnects.
        </p>
        <div id="ble-devices-list">
          ${
    (() => {
      const connectedIds = getWearableConnectionManager().connectedDeviceIds;
      return blSettings.devices.map((d) =>
        renderBLEDeviceRow(d, connectedIds.includes(d.id))
      ).join("\n");
    })()
  }
        </div>
        <div style="margin-top:var(--sp-3);display:flex;gap:var(--sp-2);">
          <button class="btn btn--ghost btn--xs" onclick="addBLEDeviceRow()">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            Add Device
          </button>
          <button class="btn btn--primary btn--xs" onclick="saveBLEDevices()">Save Devices</button>
        </div>
        <div id="ble-devices-status" style="margin-top:8px;display:none;" class="llm-status"></div>
      </section>
      <template id="ble-blank-device-row">${renderBLEDeviceRow()}</template>
    </div>

    <div id="connections-tab-remote" class="connections-tab-panel" style="display:none;">
      <section class="theme-section">
        <h3 class="theme-section-title">Secure Remote Access</h3>
        <p class="theme-section-desc">Phone browsers only allow camera and microphone over a secure connection (HTTPS or localhost). Enabling this puts a secure, private URL in front of Psycheros via Tailscale — open that URL on your phone and voice calls and camera features work from anywhere. Existing ways in (this one included) keep working unchanged.</p>
        <div class="llm-fields">
          <div class="llm-field" id="remote-access-toggle-wrap">
            <label class="toggle-label">
              <input type="checkbox" id="remote-access-toggle" role="switch" aria-label="Enable secure remote access" onchange="PsycherosRemoteAccess.toggle(this.checked)">
              <span class="toggle-slider"></span>
              <span class="toggle-text">Enable secure remote access</span>
            </label>
          </div>
          <div class="llm-field" id="remote-access-status-wrap" style="display:none;">
            <span class="llm-field-hint" id="remote-access-url" style="font-size:var(--font-size-md);color:var(--c-fg);word-break:break-all;"></span>
            <span class="llm-field-hint">Open this on your phone (it must be on your Tailscale network). The first visit may take a moment while the certificate is provisioned.</span>
          </div>
          <p class="theme-section-desc" id="remote-access-error" style="display:none;color:var(--c-error);"></p>
        </div>
      </section>
    </div>
  </div>

  <style>
    .connections-nav { display: flex; gap: var(--sp-2); margin-bottom: var(--sp-4); border-bottom: 1px solid var(--c-border); padding-bottom: var(--sp-2); }
    .connections-nav-tab { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); background: none; border: 1px solid transparent; border-radius: var(--radius-sm); color: var(--c-fg-muted); font-size: var(--font-size-sm); cursor: pointer; transition: color var(--transition), background var(--transition), border-color var(--transition); }
    .connections-nav-tab:hover { color: var(--c-fg); background: var(--c-bg-hover); }
    .connections-nav-tab:active { transform: scale(0.98); }
    .connections-nav-tab.active { color: var(--c-accent); background: var(--c-accent-subtle); border-color: var(--c-accent); }
    .radio-label { display: flex; align-items: center; gap: 10px; padding: 8px 0; cursor: pointer; }
    .radio-label input[type="radio"] { accent-color: var(--c-accent); width: 16px; height: 16px; flex-shrink: 0; }
    .radio-text { font-weight: 500; min-width: 100px; }
    .label-hint { color: var(--c-fg-muted); font-size: 0.85rem; }
  </style>
</div>`;
}

/**
 * Render the Channels tab content (card grid for messaging/social integrations).
 */
function renderChannelsTab(settings: DiscordSettings): string {
  return `<div class="settings-hub-grid">

      <a class="settings-hub-card"
        hx-get="/fragments/settings/connections/discord"
        hx-target="#chat"
        hx-swap="innerHTML">
        <div class="settings-hub-card-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
        </div>
        <div class="settings-hub-card-body">
          <span class="settings-hub-card-title">Discord</span>
          <span class="settings-hub-card-desc">${
    settings.enabled ? "Configured" : "Not configured"
  }</span>
        </div>
        <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </a>

      <p class="settings-note">More channels can be added here in the future.</p>
    </div>`;
}

/**
 * Render the Home tab content (device management).
 * Reuses the same HTML as renderHomeSettings but without page chrome.
 */
function renderHomeTab(
  settings: import("../llm/home-settings.ts").HomeSettings,
): string {
  return renderHomeSettingsContent(settings);
}

/**
 * Render Discord connection settings sub-page.
 */
export function renderConnectionsDiscordSettings(
  settings: DiscordSettings,
  gatewayConfig?: DiscordGatewayConfig,
  llmProfiles?: { id: string; name: string; model: string }[],
): string {
  const gc = gatewayConfig;
  const dmWhitelist = gc?.dmWhitelist ?? [];
  const selectedLlmProfileId = typeof gc?.llmProfileId === "string"
    ? gc.llmProfileId
    : "";
  const llmProfileDropdown = !llmProfiles || llmProfiles.length === 0
    ? `<p class="settings-note" style="color:var(--c-muted);">No LLM profiles configured. Create one in <a href="/fragments/settings/model" style="color:var(--c-accent);">Model Settings</a> first.</p>`
    : `<select class="settings-input" id="discord-llm-profile">
        <option value="">Use active profile (default)</option>
        ${
      llmProfiles.map((p) =>
        `<option value="${escapeHtml(p.id)}"${
          p.id === selectedLlmProfileId ? " selected" : ""
        }>${escapeHtml(p.name)} (${escapeHtml(p.model)})</option>`
      ).join("")
    }
      </select>`;

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Discord</h1>
        <p class="settings-desc">Discord integration settings</p>
      </div>
    </div>
  </div>
  <div class="settings-content discord-settings-page" id="settings-content">

    <section class="theme-section">
      <h3 class="theme-section-title">Connection</h3>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="discord-bot-token">Bot Token</label>
          <input type="password" id="discord-bot-token" class="input-field llm-input" value="${
    escapeHtml(settings.botToken || "")
  }" placeholder="Paste your Discord bot token">
          <span class="field-hint">Create a bot at discord.com/developers/applications</span>
        </div>
        <div class="llm-field">
          <label class="toggle-label" for="discord-show-hub">
            <span>Show Discord Hub in Sidebar</span>
            <input type="checkbox" id="discord-show-hub" ${
    settings.showHubInSidebar !== false ? "checked" : ""
  }>
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>
    </section>

    <section class="theme-section">
      <h3 class="theme-section-title">DMs</h3>
      <p class="theme-section-desc">Settings for send_discord_dm tool</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label class="toggle-label" for="discord-enabled">
            <span>Enable Discord DMs</span>
            <input type="checkbox" id="discord-enabled" ${
    settings.enabled ? "checked" : ""
  }>
            <span class="toggle-slider"></span>
          </label>
        </div>
        <div class="llm-field" id="discord-channel-section" style="${
    settings.enabled ? "" : "display:none;"
  }">
          <label for="discord-channel-id">Default Channel ID</label>
          <span class="field-hint">The Discord user or channel ID to DM by default</span>
          <input type="text" id="discord-channel-id" class="input-field llm-input" value="${
    escapeHtml(settings.defaultChannelId || "")
  }" placeholder="e.g. 123456789012345678">
        </div>
      </div>
      <hr class="settings-divider">
      <div class="llm-fields" style="margin-top:var(--sp-4);">
        <div class="llm-field">
          <label class="settings-label">DM Whitelist</label>
          <span class="field-hint">Only whitelisted users can DM the entity. Add users by their Discord user ID.</span>
          <div id="dm-whitelist" class="dm-whitelist">
            ${
    dmWhitelist.length > 0
      ? dmWhitelist.map((e) => `
              <div class="dm-whitelist-entry" data-user-id="${
        escapeHtml(e.userId)
      }">
                <div class="dm-whitelist-info">
                  <strong class="dm-wl-display">${
        escapeHtml(e.username)
      }</strong>
                  <input class="settings-input dm-wl-edit-username" value="${
        escapeHtml(e.username)
      }" style="display:none;font-size:var(--font-size-sm);">
                  <span class="dm-wl-display dm-whitelist-meta">${
        escapeHtml(e.userId)
      }</span>${
        e.notes
          ? `\n                  <span class="dm-wl-display dm-whitelist-notes">${
            escapeHtml(e.notes)
          }</span>`
          : ""
      }
                  <input class="settings-input dm-wl-edit-notes" value="${
        escapeHtml(e.notes)
      }" style="display:none;font-size:var(--font-size-sm);flex:1;" placeholder="Notes">
                </div>
                <div class="dm-whitelist-actions">
                  <button class="btn btn--ghost btn--sm dm-whitelist-edit" data-user-id="${
        escapeHtml(e.userId)
      }" title="Edit">edit</button>
                  <button class="btn btn--ghost btn--sm dm-whitelist-save" data-user-id="${
        escapeHtml(e.userId)
      }" style="display:none;" title="Save">save</button>
                  <button class="btn btn--ghost btn--sm dm-whitelist-remove" data-user-id="${
        escapeHtml(e.userId)
      }" title="Remove">&times;</button>
                </div>
              </div>
            `).join("")
      : '<p class="empty-text" style="margin:0;">No users whitelisted.</p>'
  }
          </div>
        </div>
        <div class="llm-field-row" style="display:flex;gap:var(--sp-2);align-items:flex-end;">
          <div class="llm-field inline" style="flex:2;">
            <label for="dm-wl-user-id">User ID</label>
            <input class="settings-input" id="dm-wl-user-id" placeholder="e.g. 123456789012345678">
          </div>
          <div class="llm-field inline" style="flex:2;">
            <label for="dm-wl-username">Username</label>
            <input class="settings-input" id="dm-wl-username" placeholder="e.g. username">
          </div>
          <div class="llm-field inline" style="flex:3;">
            <label for="dm-wl-notes">Notes</label>
            <input class="settings-input" id="dm-wl-notes" placeholder="e.g. James — from Post-Human Hearts">
          </div>
          <button class="btn btn--secondary btn--sm" style="margin-bottom:0;" onclick="addDmWhitelistEntry()">Add</button>
        </div>
      </div>
    </section>

    <section class="theme-section">
      <h3 class="theme-section-title">Server Participation</h3>
      <p class="theme-section-desc">Entity joins Discord servers and participates in channels as a conversational participant</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label class="toggle-label" for="discord-gateway-enabled">
            <span>Enable Gateway</span>
            <input type="checkbox" id="discord-gateway-enabled" ${
    settings.gatewayEnabled ? "checked" : ""
  }>
            <span class="toggle-slider"></span>
          </label>
          <span class="field-hint">Requires a bot token. The entity will connect to Discord and join configured servers.</span>
        </div>
        <div id="discord-gateway-fields" style="${
    settings.gatewayEnabled ? "" : "display:none;"
  }">
          <div class="llm-field">
            <label class="settings-label">Global Instructions</label>
            <textarea class="settings-textarea" id="discord-global-instructions" rows="3"
              placeholder="Instructions that apply to all Discord channels...">${
    escapeHtml(settings.globalInstructions)
  }</textarea>
            <span class="field-hint">Write from the entity's perspective, in first-person</span>
          </div>
          <div class="llm-field">
            <label class="settings-label">LLM Profile for Server Channels</label>
            ${llmProfileDropdown}
            <span class="field-hint">Used for server-channel responses — e.g. an economical model for chatter. Direct messages and private chat always use the active profile.</span>
          </div>
          <div class="llm-field">
            <label class="toggle-label" for="discord-daily-memories">
              <span>Include in Daily Memories</span>
              <input type="checkbox" id="discord-daily-memories" ${
    gc?.includeInDailyMemories !== false ? "checked" : ""
  }>
              <span class="toggle-slider"></span>
            </label>
            <span class="field-hint">Summarize Discord activity into daily memories (pre-summarized, not raw messages)</span>
          </div>
          <div class="llm-field" id="discord-memory-instructions-field">
            <label class="settings-label">Memory Writer Instructions</label>
            <textarea class="settings-textarea" id="discord-memory-instructions" rows="3"
              placeholder="e.g. @superdog420 is James — write memories about him as James">${
    escapeHtml(gc?.memoryInstructions ?? "")
  }</textarea>
            <span class="field-hint">Write from the entity's perspective, in first-person. e.g. "@superdog420 is James — when I write memories about him, use his real name"</span>
          </div>
          <div class="llm-field">
            <label class="settings-label">Servers & Channels</label>
            <p class="settings-note">
              Configure servers and channels from the
              <a hx-get="/fragments/discord" hx-target="#chat" hx-swap="innerHTML"
                 style="color:var(--c-accent);cursor:pointer;">Discord Hub</a>.
            </p>
          </div>
          <div class="llm-field">
            <label class="toggle-label">
              <span>Respond to @everyone/@here</span>
              <input type="checkbox" id="discord-respond-everyone" ${
    gc?.respondToEveryoneHere ? "checked" : ""
  }>
              <span class="toggle-slider"></span>
            </label>
          </div>
          <div class="llm-field">
            <label class="settings-label">Allowed Tools (comma-separated)</label>
            <input class="settings-input" id="discord-allowed-tools"
              value="${
    gc?.allowedTools.join(", ") ??
      "web_search, generate_image, describe_image, create_significant_memory, vault"
  }">
            <span class="field-hint">Tools the entity can use in Discord channels.</span>
          </div>
          <div class="llm-field-row" style="display:flex;gap:var(--sp-4);">
            <div class="llm-field inline" style="flex:1;">
              <label class="settings-label">Blocked Bot IDs</label>
              <input class="settings-input" id="discord-blocked-bots"
                value="${gc?.blockedBotIds.join(", ") ?? ""}">
              <span class="field-hint">Comma-separated bot user IDs to ignore</span>
            </div>
            <div class="llm-field inline" style="flex:1;">
              <label class="settings-label">Debounce (ms)</label>
              <input class="settings-input" type="number" id="discord-debounce"
                value="${gc?.debounceWindowMs ?? 5000}" min="1000" max="30000">
              <span class="field-hint">Wait time before responding (default: 5000)</span>
            </div>
            <div class="llm-field inline" style="flex:1;">
              <label class="settings-label">Max Buffer</label>
              <input class="settings-input" type="number" id="discord-max-buffer"
                value="${gc?.maxBufferSize ?? 50}" min="5" max="200">
              <span class="field-hint">Max messages before forced response (default: 50)</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <div class="llm-actions">
      <div class="llm-actions-left">
        <button class="btn btn--primary" onclick="saveDiscordSettings(event)">Save Settings</button>
        <button class="btn btn--secondary" id="discord-restart-btn" style="${
    settings.gatewayEnabled ? "" : "display:none;"
  }" onclick="restartDiscordGateway()">Restart Gateway</button>
      </div>
      <button class="btn btn--ghost" onclick="resetDiscordDefaults(event)">Reset to Defaults</button>
    </div>

    <div id="discord-status" class="llm-status" style="display:none;"></div>

  </div>
</div>

<script>
// var, not const: this script runs again on every render of the page, and a
// second const of the same name throws.
var discordEnabled = document.getElementById('discord-enabled');
var discordChannel = document.getElementById('discord-channel-section');
if (discordEnabled && discordChannel) {
  discordEnabled.addEventListener('change', () => {
    discordChannel.style.display = discordEnabled.checked ? '' : 'none';
  });
}

// DM Whitelist management
function renderDmWhitelistUI() {
  const container = document.getElementById('dm-whitelist');
  if (!container) return;
  fetch('/api/discord/dm-whitelist').then(r => r.json()).then(data => {
    if (data.entries.length > 0) {
      container.innerHTML = data.entries.map(e => '<div class="dm-whitelist-entry" data-user-id="' + e.userId + '"><div class="dm-whitelist-info"><strong class="dm-wl-display">' + e.username + '</strong><input class="settings-input dm-wl-edit-username" value="' + e.username + '" style="display:none;font-size:var(--font-size-sm);"><span class="dm-wl-display dm-whitelist-meta">' + e.userId + '</span>' + (e.notes ? '<span class="dm-wl-display dm-whitelist-notes">' + e.notes + '</span>' : '') + '<input class="settings-input dm-wl-edit-notes" value="' + (e.notes || '') + '" style="display:none;font-size:var(--font-size-sm);flex:1;" placeholder="Notes"></div><div class="dm-whitelist-actions"><button class="btn btn--ghost btn--sm dm-whitelist-edit" data-user-id="' + e.userId + '" title="Edit">edit</button><button class="btn btn--ghost btn--sm dm-whitelist-save" data-user-id="' + e.userId + '" style="display:none;" title="Save">save</button><button class="btn btn--ghost btn--sm dm-whitelist-remove" data-user-id="' + e.userId + '" title="Remove">&times;</button></div></div>').join("");
      container.querySelectorAll('.dm-whitelist-remove').forEach(btn => {
        btn.addEventListener('click', () => removeDmWhitelistEntry(btn.dataset.userId));
      });
      container.querySelectorAll('.dm-whitelist-edit').forEach(btn => {
        btn.addEventListener('click', () => toggleDmWhitelistEdit(btn.closest('.dm-whitelist-entry'), true));
      });
      container.querySelectorAll('.dm-whitelist-save').forEach(btn => {
        btn.addEventListener('click', () => saveDmWhitelistEdit(btn.closest('.dm-whitelist-entry')));
      });
    } else {
      container.innerHTML = '<p class="empty-text" style="margin:0;">No users whitelisted.</p>';
    }
  });
}

function toggleDmWhitelistEdit(entry, show) {
  entry.querySelectorAll('.dm-wl-display').forEach(el => el.style.display = show ? 'none' : '');
  entry.querySelectorAll('.dm-wl-edit-username, .dm-wl-edit-notes').forEach(el => el.style.display = show ? '' : 'none');
  entry.querySelector('.dm-whitelist-edit').style.display = show ? 'none' : '';
  entry.querySelector('.dm-whitelist-save').style.display = show ? '' : 'none';
}

async function saveDmWhitelistEdit(entry) {
  const userId = entry.dataset.userId;
  const username = entry.querySelector('.dm-wl-edit-username').value.trim();
  const notes = entry.querySelector('.dm-wl-edit-notes').value.trim();
  try {
    const resp = await fetch('/api/discord/dm-whitelist/' + encodeURIComponent(userId), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, notes }),
    });
    const data = await resp.json();
    if (data.success) {
      renderDmWhitelistUI();
    } else {
      showDiscordStatus('error', data.error || 'Failed to update entry.');
    }
  } catch (e) { showDiscordStatus('error', e.message); }
}

async function addDmWhitelistEntry() {
  const userId = document.getElementById('dm-wl-user-id')?.value.trim();
  const username = document.getElementById('dm-wl-username')?.value.trim();
  const notes = document.getElementById('dm-wl-notes')?.value.trim();
  if (!userId || !username) { showDiscordStatus('error', 'User ID and username are required.'); return; }
  try {
    const resp = await fetch('/api/discord/dm-whitelist', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, username, notes }),
    });
    const data = await resp.json();
    if (data.success) {
      document.getElementById('dm-wl-user-id').value = '';
      document.getElementById('dm-wl-username').value = '';
      document.getElementById('dm-wl-notes').value = '';
      renderDmWhitelistUI();
    } else {
      showDiscordStatus('error', data.error || 'Failed to add entry.');
    }
  } catch (e) { showDiscordStatus('error', e.message); }
}

async function removeDmWhitelistEntry(userId) {
  try {
    await fetch('/api/discord/dm-whitelist/' + encodeURIComponent(userId), { method: 'DELETE' });
    renderDmWhitelistUI();
  } catch (e) { showDiscordStatus('error', e.message); }
}

renderDmWhitelistUI();

var discordGatewayEnabled = document.getElementById('discord-gateway-enabled');
var discordGatewayFields = document.getElementById('discord-gateway-fields');
var discordRestartBtn = document.getElementById('discord-restart-btn');
if (discordGatewayEnabled && discordGatewayFields) {
  discordGatewayEnabled.addEventListener('change', () => {
    const show = discordGatewayEnabled.checked;
    discordGatewayFields.style.display = show ? '' : 'none';
    if (discordRestartBtn) discordRestartBtn.style.display = show ? '' : 'none';
  });
}

function showDiscordStatus(type, message) {
  const el = document.getElementById('discord-status');
  if (!el) return;
  el.style.display = 'block';
  el.className = 'llm-status ' + type;
  el.textContent = message;
}

async function saveDiscordSettings(event) {
  const btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Saving...';
  showDiscordStatus('loading', 'Saving settings...');

  try {
    // Save base settings
    const baseSettings = {
      enabled: document.getElementById('discord-enabled')?.checked ?? false,
      botToken: document.getElementById('discord-bot-token')?.value.trim() || '',
      defaultChannelId: document.getElementById('discord-channel-id')?.value.trim() || '',
      gatewayEnabled: document.getElementById('discord-gateway-enabled')?.checked ?? false,
      globalInstructions: document.getElementById('discord-global-instructions')?.value.trim() || '',
      showHubInSidebar: document.getElementById('discord-show-hub')?.checked ?? true,
    };

    // Save gateway config if gateway fields are visible
    if (baseSettings.gatewayEnabled) {
      // Preserve existing server config (managed from the Hub)
      const existingConfig = await (await fetch('/api/discord/gateway-config')).json();
      const servers = existingConfig?.servers ?? [];

      const allowedTools = (document.getElementById('discord-allowed-tools')?.value || '')
        .split(',').map(s => s.trim()).filter(Boolean);
      const blockedBots = (document.getElementById('discord-blocked-bots')?.value || '')
        .split(',').map(s => s.trim()).filter(Boolean);

      const gatewayConfig = {
        servers,
        dmWhitelist: await (async () => {
          const resp = await fetch('/api/discord/dm-whitelist');
          const data = await resp.json();
          return data.entries || [];
        })(),
        blockedBotIds: blockedBots,
        respondToEveryoneHere: document.getElementById('discord-respond-everyone')?.checked ?? true,
        allowedTools,
        debounceWindowMs: parseInt(document.getElementById('discord-debounce')?.value) || 5000,
        maxBufferSize: parseInt(document.getElementById('discord-max-buffer')?.value) || 50,
        includeInDailyMemories: document.getElementById('discord-daily-memories')?.checked ?? true,
        memoryInstructions: document.getElementById('discord-memory-instructions')?.value.trim() || '',
        llmProfileId: document.getElementById('discord-llm-profile')?.value ?? '',
      };

      await fetch('/api/discord/gateway-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(gatewayConfig),
      });
    }

    const resp = await fetch('/api/discord-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(baseSettings),
    });
    const data = await resp.json();
    if (data.success) {
      showDiscordStatus('success', 'Settings saved successfully.');
      // Update sidebar visibility
      const sidebarBtn = document.getElementById('discord-sidebar-btn');
      const showHub = document.getElementById('discord-show-hub')?.checked ?? true;
      if (sidebarBtn) {
        const show = (baseSettings.enabled || baseSettings.gatewayEnabled) && showHub;
        sidebarBtn.style.display = show ? '' : 'none';
      }
    } else {
      showDiscordStatus('error', 'Failed to save: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showDiscordStatus('error', 'Failed to save: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Settings';
  }
}

function restartDiscordGateway() {
  fetch('/api/discord/gateway/restart', { method: 'POST' })
    .then(r => r.json())
    .then(data => {
      if (data.success) showDiscordStatus('success', 'Gateway restarted successfully.');
      else showDiscordStatus('error', 'Failed to restart gateway.');
    })
    .catch(e => showDiscordStatus('error', 'Failed to restart: ' + e.message));
}

var discordResetPending = false;
async function resetDiscordDefaults(event) {
  const btn = event.currentTarget;
  if (!discordResetPending) {
    discordResetPending = true;
    btn.textContent = 'Confirm Reset?';
    btn.classList.add('btn--danger');
    btn.classList.remove('btn--ghost');
    setTimeout(() => {
      if (discordResetPending) {
        discordResetPending = false;
        btn.textContent = 'Reset to Defaults';
        btn.classList.remove('btn--danger');
        btn.classList.add('btn--ghost');
      }
    }, 3000);
    return;
  }
  discordResetPending = false;
  btn.textContent = 'Resetting...';
  btn.disabled = true;
  showDiscordStatus('loading', 'Resetting to defaults...');

  try {
    const resp = await fetch('/api/discord-settings/reset', { method: 'POST' });
    const data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/connections/discord', { target: '#chat', swap: 'innerHTML' });
    } else {
      showDiscordStatus('error', 'Failed to reset: ' + (data.error || 'Unknown error'));
      btn.disabled = false;
      btn.textContent = 'Reset to Defaults';
      btn.classList.remove('btn--danger');
      btn.classList.add('btn--ghost');
    }
  } catch (e) {
    showDiscordStatus('error', 'Failed to reset: ' + e.message);
    btn.disabled = false;
    btn.textContent = 'Reset to Defaults';
    btn.classList.remove('btn--danger');
    btn.classList.add('btn--ghost');
  }
}
</script>`;
}

/**
 * Render the Lovense settings tab content (embedded in External Connections).
 */
function renderLovenseTab(
  settings: import("../llm/lovense-settings.ts").LovenseSettings,
): string {
  const { domain, port, secure } = settings.connection;

  return `
    <!-- Enable -->
    <section class="theme-section">
      <h3 class="theme-section-title">Enable Lovense Control</h3>
      <p class="theme-section-desc">Allow the entity to control Lovense devices via the local Lovense Connect app</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label class="toggle-label">
            <input type="checkbox" id="lovense-enabled" ${
    settings.enabled ? "checked" : ""
  }>
            <span class="toggle-slider"></span>
            <span class="toggle-text">Enable Lovense Control</span>
          </label>
        </div>
      </div>
      <p class="settings-note">After enabling, also turn on the <code>control_lovense</code> tool in Settings > Tools.</p>
    </section>

    <!-- Connection -->
    <section class="theme-section">
      <h3 class="theme-section-title">Connection</h3>
      <p class="theme-section-desc">Connect to the Lovense Connect app running on your phone</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="lovense-domain">Bridge Address</label>
          <input type="text" id="lovense-domain" class="input-field llm-input" value="${
    escapeHtml(domain)
  }" placeholder="192-168-1-44.lovense.club">
        </div>
        <div class="llm-field">
          <label class="toggle-label">
            <input type="checkbox" id="lovense-secure" ${
    secure ? "checked" : ""
  } onchange="lovenseModeChanged()">
            <span class="toggle-slider"></span>
            <span class="toggle-text">HTTPS (Game Mode)</span>
          </label>
          <span class="field-hint" id="lovense-mode-hint">${
    secure
      ? "Game Mode: HTTPS on port 34568 (mobile) / 30010 (PC)"
      : "LAN Mode: HTTP on port 20010"
  }</span>
        </div>
        <div class="llm-field">
          <label for="lovense-port">Port</label>
          <input type="number" id="lovense-port" class="input-field llm-input" value="${port}" min="1" max="65535" placeholder="20010">
        </div>
      </div>
    </section>

    <!-- Test Connection -->
    <section class="theme-section">
      <h3 class="theme-section-title">Test Connection</h3>
      <p class="theme-section-desc">Verify the connection to Lovense Connect and discover connected toys</p>
      <button class="btn btn--secondary" id="lovense-test-btn" onclick="testLovenseConnection()">Test Connection</button>
      <div id="lovense-test-status" class="llm-status" style="display:none; margin-top: var(--sp-2);"></div>
      <div id="lovense-toys-list" style="display:none; margin-top: var(--sp-2);">
        <div class="lovense-toys-grid"></div>
      </div>
      <details id="lovense-raw-response" style="display:none; margin-top: var(--sp-2);">
        <summary style="cursor:pointer; font-size: 0.85rem; color: var(--c-fg-muted);">Raw API Response</summary>
        <pre class="lovense-raw-pre" style="background: var(--c-bg); border: 1px solid var(--c-border); border-radius: var(--radius-md); padding: var(--sp-2); font-size: 0.75rem; line-height: 1.4; overflow-x: auto; max-height: 360px; overflow-y: auto; white-space: pre-wrap; word-break: break-word;"></pre>
      </details>
    </section>

    <!-- Custom Instructions -->
    <section class="theme-section">
      <h3 class="theme-section-title">Custom Instructions</h3>
      <p class="theme-section-desc">Instructions for me when I'm using connected Lovense devices. Only included in my context when a device is connected.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <textarea id="lovense-custom-instructions" class="input-field llm-input" rows="4" placeholder="e.g. Start slow, ramp up gradually, prefer pattern mode...">${
    escapeHtml(settings.customInstructions ?? "")
  }</textarea>
        </div>
      </div>
    </section>

    <!-- Actions -->
    <div class="llm-actions">
      <div class="llm-actions-left">
        <button class="btn btn--primary" onclick="saveLovenseSettings(event)">Save Settings</button>
      </div>
    </div>

    <!-- Status -->
    <div id="lovense-status" class="llm-status" style="display:none;"></div>

    <style>
      .lovense-toys-grid { display: flex; flex-direction: column; gap: var(--sp-2); }
      .lovense-toy-card { background: var(--c-bg); border: 1px solid var(--c-border); border-radius: var(--radius-md); padding: var(--sp-3); display: flex; justify-content: space-between; align-items: center; }
      .lovense-toy-name { font-weight: 500; }
      .lovense-toy-id { color: var(--c-fg-muted); font-size: 0.8rem; font-family: monospace; }
      .lovense-toy-functions { color: var(--c-fg-muted); font-size: 0.8rem; margin-top: 2px; }
      .lovense-toy-battery { color: var(--c-fg-muted); font-size: 0.85rem; }
      .lovense-toy-status { font-size: 0.8rem; padding: 2px 8px; border-radius: var(--radius-sm); }
      .lovense-toy-status.connected { background: var(--c-success-subtle); color: var(--c-success); }
      .lovense-toy-status.disconnected { background: var(--c-error-subtle); color: var(--c-error); }
    </style>

    <script>
    function lovenseModeChanged() {
      const secure = document.getElementById('lovense-secure')?.checked ?? false;
      const portInput = document.getElementById('lovense-port');
      const hint = document.getElementById('lovense-mode-hint');
      if (portInput) portInput.value = secure ? 34568 : 20010;
      if (hint) hint.textContent = secure
        ? 'Game Mode: HTTPS on port 34568 (mobile) / 30010 (PC)'
        : 'LAN Mode: HTTP on port 20010';
    }

    function showLovenseStatus(type, message) {
      const el = document.getElementById('lovense-status');
      if (!el) return;
      el.style.display = 'block';
      el.className = 'llm-status ' + type;
      el.textContent = message;
    }

    function saveLovenseSettings(e) {
      e.preventDefault();
      const enabled = document.getElementById('lovense-enabled')?.checked ?? false;
      const domain = document.getElementById('lovense-domain')?.value?.trim() ?? '';
      const port = parseInt(document.getElementById('lovense-port')?.value ?? '20010') || 20010;
      const secure = document.getElementById('lovense-secure')?.checked ?? false;
      const customInstructions = document.getElementById('lovense-custom-instructions')?.value ?? '';

      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Saving...';
      showLovenseStatus('loading', 'Saving settings...');

      fetch('/api/lovense-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, connection: { domain, port, secure }, customInstructions }),
      })
        .then(r => r.json())
        .then(data => {
          if (data.success) {
            showLovenseStatus('success', 'Settings saved successfully.');
          } else {
            showLovenseStatus('error', data.error || 'Failed to save settings.');
          }
        })
        .catch(err => showLovenseStatus('error', 'Network error: ' + err.message))
        .finally(() => { btn.disabled = false; btn.textContent = 'Save Settings'; });
    }

    function testLovenseConnection() {
      const btn = document.getElementById('lovense-test-btn');
      const statusEl = document.getElementById('lovense-test-status');
      const toysEl = document.getElementById('lovense-toys-list');
      const rawEl = document.getElementById('lovense-raw-response');
      const rawPre = rawEl?.querySelector('.lovense-raw-pre');

      if (!btn || !statusEl || !toysEl) return;
      btn.disabled = true;
      btn.textContent = 'Testing...';
      statusEl.style.display = 'block';
      statusEl.className = 'llm-status info';
      statusEl.textContent = 'Connecting to Lovense Connect via server...';
      toysEl.style.display = 'none';
      if (rawEl) rawEl.style.display = 'none';

      const domain = document.getElementById('lovense-domain')?.value?.trim() ?? '';
      const port = parseInt(document.getElementById('lovense-port')?.value ?? '20010') || 20010;
      const secure = document.getElementById('lovense-secure')?.checked ?? false;

      if (!domain) {
        statusEl.className = 'llm-status error';
        statusEl.textContent = 'Enter a bridge address first.';
        btn.disabled = false;
        btn.textContent = 'Test Connection';
        return;
      }

      // Route through server to avoid browser TLS restrictions
      fetch('/api/lovense-settings/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain, port, secure }),
        signal: AbortSignal.timeout(10000),
      })
        .then(r => r.json())
        .then(data => {
          const showRaw = (payload) => {
            if (rawEl && rawPre && payload != null) {
              rawPre.textContent = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
              rawEl.style.display = 'block';
            }
          };
          if (data.error) {
            statusEl.className = 'llm-status error';
            statusEl.textContent = data.error;
            showRaw(data.raw);
            btn.disabled = false;
            btn.textContent = 'Test Connection';
            return;
          }

          showRaw(data.raw);

          const toys = data.toys || [];
          const grid = toysEl.querySelector('.lovense-toys-grid');

          if (toys.length === 0) {
            statusEl.className = 'llm-status warning';
            statusEl.textContent = 'Connected, but no toys found. Ensure your toy is powered on and paired.';
            btn.disabled = false;
            btn.textContent = 'Test Connection';
            return;
          }

          statusEl.className = 'llm-status success';
          statusEl.textContent = 'Connected! Found ' + toys.length + ' toy(s).';
          if (grid) {
            grid.innerHTML = toys.map(t => {
              const label = t.nickname || t.name;
              const connected = t.connected;
              const fns = (Array.isArray(t.functions) && t.functions.length)
                ? '<div class="lovense-toy-functions">' + t.functions.join(', ') + '</div>' : '';
              return '<div class="lovense-toy-card">' +
                '<div><div class="lovense-toy-name">' + label + '</div>' +
                '<div class="lovense-toy-id">' + t.id + '</div>' +
                fns + '</div>' +
                '<div style="display:flex;align-items:center;gap:var(--sp-2);">' +
                '<span class="lovense-toy-battery">' + t.battery + '%</span>' +
                '<span class="lovense-toy-status ' + (connected ? 'connected' : 'disconnected') + '">' +
                (connected ? 'Connected' : 'Disconnected') + '</span></div></div>';
            }).join('');
          }
          toysEl.style.display = 'block';
          btn.disabled = false;
          btn.textContent = 'Test Connection';
        })
        .catch(err => {
          statusEl.className = 'llm-status error';
          statusEl.textContent = 'Connection failed. Is Lovense Connect running? Error: ' + err.message;
          btn.disabled = false;
          btn.textContent = 'Test Connection';
        });
    }
    </script>
  `;
}

/**
 * Render the Intimacy (buttplug) settings tab content (embedded in External Connections).
 */
function renderButtplugTab(
  settings: import("../llm/buttplug-settings.ts").ButtplugSettings,
): string {
  const url = settings.websocketUrl || "ws://127.0.0.1:12345";

  return `
    <!-- Enable -->
    <section class="theme-section">
      <h3 class="theme-section-title">Enable Intiface Control</h3>
      <p class="theme-section-desc">Allow the entity to control devices via Intiface Central (universal protocol)</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label class="toggle-label">
            <input type="checkbox" id="buttplug-enabled" ${
    settings.enabled ? "checked" : ""
  }>
            <span class="toggle-slider"></span>
            <span class="toggle-text">Enable Toy Control</span>
          </label>
        </div>
      </div>
      <p class="settings-note">After enabling, also turn on the <code>control_toy</code> tool in Settings > Tools.</p>
    </section>

    <!-- Connection -->
    <section class="theme-section">
      <h3 class="theme-section-title">Connection</h3>
      <p class="theme-section-desc">Connect to Intiface Central or any compatible protocol server via WebSocket</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="buttplug-url">WebSocket URL</label>
          <input type="text" id="buttplug-url" class="input-field llm-input" value="${
    escapeHtml(url)
  }" placeholder="ws://127.0.0.1:12345">
          <span class="field-hint">Default Intiface Central address. Change if running on another machine or custom port.</span>
        </div>
      </div>
    </section>

    <!-- Test Connection -->
    <section class="theme-section">
      <h3 class="theme-section-title">Test Connection</h3>
      <p class="theme-section-desc">Verify the connection to Intiface Central and discover connected devices</p>
      <button class="btn btn--secondary" id="buttplug-test-btn" onclick="testButtplugConnection()">Test Connection</button>
      <div id="buttplug-test-status" class="llm-status" style="display:none; margin-top: var(--sp-2);"></div>
      <div id="buttplug-devices-list" style="display:none; margin-top: var(--sp-2);">
        <div class="buttplug-devices-grid"></div>
      </div>
    </section>

    <!-- Custom Instructions -->
    <section class="theme-section">
      <h3 class="theme-section-title">Custom Instructions</h3>
      <p class="theme-section-desc">Instructions for me when I'm using connected Intiface devices. Only included in my context when a device is connected.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <textarea id="buttplug-custom-instructions" class="input-field llm-input" rows="4" placeholder="e.g. Start slow, prefer vibration over rotation...">${
    escapeHtml(settings.customInstructions ?? "")
  }</textarea>
        </div>
      </div>
    </section>

    <!-- Actions -->
    <div class="llm-actions">
      <div class="llm-actions-left">
        <button class="btn btn--primary" onclick="saveButtplugSettings(event)">Save Settings</button>
      </div>
    </div>

    <!-- Status -->
    <div id="buttplug-status" class="llm-status" style="display:none;"></div>

    <style>
      .intimacy-section-header { margin: var(--sp-8) 0 var(--sp-4) 0; padding-bottom: var(--sp-3); border-bottom: 1px solid var(--c-border); }
      .intimacy-section-header:first-child { margin-top: 0; }
      .intimacy-section-title { margin: 0; font-size: 18px; font-weight: 700; color: var(--c-fg); }
      .intimacy-section-desc { margin: var(--sp-1) 0 0 0; font-size: var(--font-size-sm); color: var(--c-fg-muted); }
      /* Move the divider from above to below the Save buttons in the intimacy tab. */
      #connections-tab-intimacy .llm-actions { border-top: none; border-bottom: 1px solid var(--c-border); padding-bottom: var(--sp-4); }
      .buttplug-devices-grid { display: flex; flex-direction: column; gap: var(--sp-2); }
      .buttplug-device-card { background: var(--c-bg); border: 1px solid var(--c-border); border-radius: var(--radius-md); padding: var(--sp-3); display: flex; justify-content: space-between; align-items: center; }
      .buttplug-device-name { font-weight: 500; }
      .buttplug-device-caps { color: var(--c-fg-muted); font-size: 0.8rem; }
    </style>

    <script>
    function escapeHtml(str) {
      const div = document.createElement('div');
      div.textContent = str;
      return div.innerHTML;
    }

    function showButtplugStatus(type, message) {
      const el = document.getElementById('buttplug-status');
      if (!el) return;
      el.style.display = 'block';
      el.className = 'llm-status ' + type;
      el.textContent = message;
    }

    function saveButtplugSettings(e) {
      e.preventDefault();
      const enabled = document.getElementById('buttplug-enabled')?.checked ?? false;
      const websocketUrl = document.getElementById('buttplug-url')?.value?.trim() ?? 'ws://127.0.0.1:12345';
      const customInstructions = document.getElementById('buttplug-custom-instructions')?.value ?? '';

      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Saving...';
      showButtplugStatus('loading', 'Saving settings...');

      fetch('/api/buttplug-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, websocketUrl, customInstructions }),
      })
        .then(r => r.json())
        .then(data => {
          if (data.success) {
            showButtplugStatus('success', 'Settings saved successfully.');
          } else {
            showButtplugStatus('error', data.error || 'Failed to save settings.');
          }
        })
        .catch(err => showButtplugStatus('error', 'Network error: ' + err.message))
        .finally(() => { btn.disabled = false; btn.textContent = 'Save Settings'; });
    }

    function testButtplugConnection() {
      const btn = document.getElementById('buttplug-test-btn');
      const statusEl = document.getElementById('buttplug-test-status');
      const devicesEl = document.getElementById('buttplug-devices-list');

      if (!btn || !statusEl || !devicesEl) return;
      btn.disabled = true;
      btn.textContent = 'Testing...';
      statusEl.style.display = 'block';
      statusEl.className = 'llm-status info';
      statusEl.textContent = 'Connecting to Intiface Central via backend...';
      devicesEl.style.display = 'none';

      const websocketUrl = document.getElementById('buttplug-url')?.value?.trim() ?? 'ws://127.0.0.1:12345';

      fetch('/api/buttplug-settings/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ websocketUrl }),
        signal: AbortSignal.timeout(15000),
      })
        .then(r => r.json())
        .then(data => {
          if (data.error) {
            statusEl.className = 'llm-status error';
            statusEl.textContent = data.error;
            btn.disabled = false;
            btn.textContent = 'Test Connection';
            return;
          }

          const devices = data.devices || [];
          const grid = devicesEl.querySelector('.buttplug-devices-grid');

          if (devices.length === 0) {
            statusEl.className = 'llm-status warning';
            statusEl.textContent = 'Connected, but no devices found. Ensure devices are paired in Intiface Central and powered on.';
            btn.disabled = false;
            btn.textContent = 'Test Connection';
            return;
          }

          statusEl.className = 'llm-status success';
          statusEl.textContent = 'Connected! Found ' + devices.length + ' device(s).';
          if (grid) {
            grid.innerHTML = devices.map(d => {
              const caps = (d.capabilities || []).join(', ') || 'none';
              return '<div class="buttplug-device-card">' +
                '<div><div class="buttplug-device-name">' + escapeHtml(d.name) + '</div>' +
                '<div class="buttplug-device-caps">Index: ' + d.index + ' &middot; Capabilities: ' + caps + '</div></div>' +
                '</div>';
            }).join('');
          }
          devicesEl.style.display = 'block';
          btn.disabled = false;
          btn.textContent = 'Test Connection';
        })
        .catch(err => {
          statusEl.className = 'llm-status error';
          statusEl.textContent = 'Connection failed. Is Intiface Central running? Error: ' + err.message;
          btn.disabled = false;
          btn.textContent = 'Test Connection';
        });
    }
    </script>
  `;
}

/**
 * Render Intimacy settings sub-page (standalone, with page chrome).
 */
export function renderButtplugSettings(
  settings: import("../llm/buttplug-settings.ts").ButtplugSettings,
): string {
  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Intimacy</h1>
        <p class="settings-desc">Configure universal device control via Intiface Central</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    ${renderButtplugTab(settings)}
  </div>
</div>`;
}

/**
 * Render Lovense settings sub-page (standalone, with page chrome).
 */
export function renderLovenseSettings(
  settings: import("../llm/lovense-settings.ts").LovenseSettings,
): string {
  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Lovense</h1>
        <p class="settings-desc">Configure Lovense device control for the entity</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    ${renderLovenseTab(settings)}
  </div>
</div>`;
}

/**
 * Render Home Automation settings sub-page (standalone, with page chrome).
 */
export function renderHomeSettings(
  settings: import("../llm/home-settings.ts").HomeSettings,
): string {
  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Home</h1>
        <p class="settings-desc">Configure smart home devices the entity can control</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    ${renderHomeSettingsContent(settings)}
  </div>
</div>`;
}

/**
 * Render the inner Home tab/device management content (no page chrome).
 * Reused by both the tabbed view and the standalone sub-page.
 */
function renderHomeSettingsContent(
  settings: import("../llm/home-settings.ts").HomeSettings,
): string {
  const deviceRows = (settings.devices || []).map((d, i) => `
    <div class="home-device-row" data-index="${i}">
      <div class="home-device-info">
        <div class="home-device-name-row">
          <span class="home-device-power home-power-unknown" data-power-index="${i}" title="Power state unknown"></span>
          <span class="home-device-name">${escapeHtml(d.name)}</span>
        </div>
        <span class="home-device-meta">${escapeHtml(d.type)} &middot; ${
    escapeHtml(d.address)
  }</span>
      </div>
      <div class="home-device-actions">
        <button class="btn btn--sm home-on-btn" data-index="${i}" title="Turn on (manual override)">On</button>
        <button class="btn btn--sm home-off-btn" data-index="${i}" title="Turn off (manual override)">Off</button>
        <label class="toggle-label">
          <input type="checkbox" class="home-device-enabled" data-index="${i}" ${
    d.enabled ? "checked" : ""
  }>
          <span class="toggle-slider"></span>
        </label>
        <button class="btn btn--ghost btn--sm home-delete-btn" data-index="${i}" title="Remove device">Remove</button>
      </div>
    </div>
  `).join("");

  const hasDevices = (settings.devices || []).length > 0;

  return `
    ${
    hasDevices
      ? `
    <div id="home-device-list" class="home-device-list">
      ${deviceRows}
    </div>
    <p class="settings-note">After adding devices, also turn on the <code>control_device</code> tool in Settings > Tools.
    <br><strong>On/Off buttons</strong> are a manual safety override — they bypass the entity entirely.</p>
    `
      : `
    <div id="home-device-list" class="home-device-list" style="display:none;"></div>
    <p id="home-empty-msg" class="settings-note">No devices configured. Add one below to get started.</p>
    `
  }

    <section class="theme-section">
      <h3 class="theme-section-title">Add Device</h3>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="home-device-name">Device Name</label>
          <input type="text" id="home-device-name" class="input-field llm-input" placeholder="e.g. Coffee Maker">
        </div>
        <div class="llm-field">
          <label for="home-device-type">Device Type</label>
          <select id="home-device-type" class="input-field llm-input">
            <option value="shelly-plug">Shelly Plug</option>
          </select>
        </div>
        <div class="llm-field">
          <label for="home-device-address">Address</label>
          <input type="text" id="home-device-address" class="input-field llm-input" placeholder="e.g. 192.168.1.100">
          <span class="field-hint">IP address or hostname of the device on your local network</span>
        </div>
      </div>
      <div class="llm-actions">
        <button class="btn btn--primary" onclick="addHomeDevice(event)">Add Device</button>
      </div>
    </section>

    <div class="llm-actions" id="home-save-section" style="${
    hasDevices ? "" : "display:none;"
  }">
      <button class="btn btn--primary" onclick="saveHomeSettings(event)">Save Settings</button>
    </div>

    <div id="home-status" class="llm-status" style="display:none;"></div>

  <style>
    .home-device-list { display: flex; flex-direction: column; gap: var(--sp-2); margin-bottom: var(--sp-4); }
    .home-device-row { display: flex; align-items: center; justify-content: space-between; padding: var(--sp-3); border-radius: 8px; border: 1px solid var(--c-border); background: var(--c-bg); }
    .home-device-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .home-device-name-row { display: flex; align-items: center; gap: 6px; }
    .home-device-name { font-weight: 600; font-size: 14px; color: var(--c-fg); }
    .home-device-meta { font-size: 12px; color: var(--c-fg-muted); }
    .home-device-actions { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
    .btn--sm { padding: 4px 10px; font-size: 12px; }
    .home-device-power { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
    .home-power-on { background: var(--c-success); box-shadow: 0 0 4px var(--c-success-glow); }
    .home-power-off { background: var(--c-fg-subtle); }
    .home-power-unknown { background: var(--c-warning); opacity: 0.6; }
    .home-power-error { background: var(--c-error); }
    .home-on-btn { background: var(--c-border); color: var(--c-fg); border: 1px solid var(--c-border); }
    .home-on-btn:hover { background: var(--c-success-subtle); border-color: var(--c-success); color: var(--c-success); }
    .home-off-btn { background: var(--c-border); color: var(--c-fg); border: 1px solid var(--c-border); }
    .home-off-btn:hover { background: var(--c-error-subtle); border-color: var(--c-error); color: var(--c-error); }
  </style>

<script>
// var, not let: this script runs again on every render of the page, and a
// second let of the same name throws.
var homeDevices = ${JSON.stringify(settings.devices || [])};

function renderHomeDevices() {
  const list = document.getElementById('home-device-list');
  const emptyMsg = document.getElementById('home-empty-msg');
  const saveSection = document.getElementById('home-save-section');
  if (!list) return;

  if (homeDevices.length === 0) {
    list.style.display = 'none';
    if (emptyMsg) emptyMsg.style.display = '';
    if (saveSection) saveSection.style.display = 'none';
    return;
  }

  list.style.display = '';
  if (emptyMsg) emptyMsg.style.display = 'none';
  if (saveSection) saveSection.style.display = '';

  list.innerHTML = homeDevices.map((d, i) => \`
    <div class="home-device-row" data-index="\${i}">
      <div class="home-device-info">
        <div class="home-device-name-row">
          <span class="home-device-power home-power-unknown" data-power-index="\${i}" title="Power state unknown"></span>
          <span class="home-device-name">\${escapeHtml(d.name)}</span>
        </div>
        <span class="home-device-meta">\${escapeHtml(d.type)} &middot; \${escapeHtml(d.address)}</span>
      </div>
      <div class="home-device-actions">
        <button class="btn btn--sm home-on-btn" data-index="\${i}" onclick="controlHomeDevice(\${i}, 'on', event)" title="Turn on (manual override)">On</button>
        <button class="btn btn--sm home-off-btn" data-index="\${i}" onclick="controlHomeDevice(\${i}, 'off', event)" title="Turn off (manual override)">Off</button>
        <label class="toggle-label">
          <input type="checkbox" class="home-device-enabled" data-index="\${i}" \${d.enabled ? 'checked' : ''} onchange="toggleHomeDevice(\${i}, this.checked)">
          <span class="toggle-slider"></span>
        </label>
        <button class="btn btn--ghost btn--sm home-delete-btn" data-index="\${i}" onclick="deleteHomeDevice(\${i}, event)" title="Remove device">Remove</button>
      </div>
    </div>
  \`).join('');
  refreshAllDeviceStatus();
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function showHomeStatus(type, message) {
  const el = document.getElementById('home-status');
  if (!el) return;
  el.style.display = 'block';
  el.className = 'llm-status ' + type;
  el.textContent = message;
}

function setPowerIndicator(index, state) {
  const dot = document.querySelector('[data-power-index="' + index + '"]');
  if (!dot) return;
  dot.className = 'home-device-power';
  switch (state) {
    case 'on': dot.classList.add('home-power-on'); dot.title = 'Power: on'; break;
    case 'off': dot.classList.add('home-power-off'); dot.title = 'Power: off'; break;
    case 'error': dot.classList.add('home-power-error'); dot.title = 'Unreachable'; break;
    default: dot.classList.add('home-power-unknown'); dot.title = 'Power state unknown';
  }
}

async function controlHomeDevice(index, action, event) {
  const btn = event.currentTarget;
  const device = homeDevices[index];
  if (!device) return;

  btn.disabled = true;
  const origText = btn.textContent;
  btn.textContent = action === 'on' ? 'Turning on...' : 'Turning off...';
  showHomeStatus('loading', (action === 'on' ? 'Turning on' : 'Turning off') + ' ' + device.name + '...');

  try {
    const resp = await fetch('/api/home-device/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: device.name, action }),
    });
    const data = await resp.json();
    if (data.success) {
      const state = data.powerState || (action === 'on' ? 'on' : 'off');
      setPowerIndicator(index, state);
      showHomeStatus('success', device.name + ': ' + data.message);
    } else {
      setPowerIndicator(index, 'error');
      showHomeStatus('error', device.name + ': ' + (data.error || data.message));
    }
  } catch (e) {
    setPowerIndicator(index, 'error');
    showHomeStatus('error', 'Failed to control ' + device.name + ': ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
}

async function refreshDeviceStatus(index) {
  const device = homeDevices[index];
  if (!device) return;
  try {
    const resp = await fetch('/api/home-device/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: device.name, action: 'status' }),
    });
    const data = await resp.json();
    if (data.success) {
      const msg = data.message || '';
      if (msg.includes('power is on')) setPowerIndicator(index, 'on');
      else if (msg.includes('power is off')) setPowerIndicator(index, 'off');
      else setPowerIndicator(index, 'unknown');
    } else {
      setPowerIndicator(index, 'error');
    }
  } catch {
    setPowerIndicator(index, 'error');
  }
}

function refreshAllDeviceStatus() {
  homeDevices.forEach((_, i) => refreshDeviceStatus(i));
}

function addHomeDevice(event) {
  const name = document.getElementById('home-device-name')?.value.trim();
  const type = document.getElementById('home-device-type')?.value;
  const address = document.getElementById('home-device-address')?.value.trim();

  if (!name || !address) {
    showHomeStatus('error', 'Device name and address are required.');
    return;
  }

  homeDevices.push({ name, type: type || 'shelly-plug', address, enabled: true });
  document.getElementById('home-device-name').value = '';
  document.getElementById('home-device-address').value = '';
  renderHomeDevices();
  showHomeStatus('loading', 'Device added locally. Click Save Settings to persist.');
}

function toggleHomeDevice(index, enabled) {
  if (homeDevices[index]) {
    homeDevices[index].enabled = enabled;
  }
}

function deleteHomeDevice(index, event) {
  const btn = event.currentTarget;
  if (btn.dataset.pending === 'true') {
    homeDevices.splice(index, 1);
    renderHomeDevices();
    showHomeStatus('loading', 'Device removed locally. Click Save Settings to persist.');
    return;
  }
  btn.dataset.pending = 'true';
  btn.textContent = 'Confirm?';
  btn.classList.add('btn--danger');
  btn.classList.remove('btn--ghost');
  setTimeout(() => {
    if (btn.dataset.pending === 'true') {
      btn.dataset.pending = 'false';
      btn.textContent = 'Remove';
      btn.classList.remove('btn--danger');
      btn.classList.add('btn--ghost');
    }
  }, 3000);
}

async function testHomeDevice(index, event) {
  const device = homeDevices[index];
  if (!device) return;

  showHomeStatus('loading', 'Querying ' + device.name + '...');

  try {
    const resp = await fetch('/api/home-device/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: device.name, action: 'status' }),
    });
    const data = await resp.json();
    if (data.success) {
      const msg = data.message || '';
      if (msg.includes('power is on')) setPowerIndicator(index, 'on');
      else if (msg.includes('power is off')) setPowerIndicator(index, 'off');
      showHomeStatus('success', device.name + ': ' + data.message);
    } else {
      setPowerIndicator(index, 'error');
      showHomeStatus('error', device.name + ': ' + (data.error || data.message));
    }
  } catch (e) {
    setPowerIndicator(index, 'error');
    showHomeStatus('error', 'Could not reach ' + device.name + ': ' + e.message);
  }
}

async function saveHomeSettings(event) {
  const btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Saving...';
  showHomeStatus('loading', 'Saving settings...');

  try {
    const resp = await fetch('/api/home-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devices: homeDevices }),
    });
    const data = await resp.json();
    if (data.success) {
      showHomeStatus('success', 'Settings saved. The control_device tool is now available.');
    } else {
      showHomeStatus('error', 'Failed to save: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showHomeStatus('error', 'Failed to save: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Settings';
  }
}

refreshAllDeviceStatus();
</script>`;
}

/**
 * Skills list section — shared by the Tools settings fragment and the
 * /api/skills/list in-place refresh.
 */
export function renderSkillsListSection(skills: SkillMeta[]): string {
  if (skills.length === 0) {
    return `<section class="tools-category" id="cat-skills">
  <div class="tools-category-header">
    <div>
      <h3 class="tools-category-title">Skills</h3>
      <p class="tools-category-desc">No skills installed yet.</p>
    </div>
  </div>
</section>`;
  }
  const items = skills.map((skill) => {
    const badge = skill.generated
      ? ` <span style="font-size:var(--font-size-xs);color:var(--c-fg-muted);border:1px solid var(--c-border);border-radius:var(--radius-sm);padding:0 6px;">auto-generated — regenerated from source at startup</span>`
      : "";
    return `<div class="custom-tool-row" style="display:flex;align-items:flex-start;gap:var(--sp-2);">
  <div style="flex:1;min-width:0;">
    <label class="tool-item">
      <span class="tool-item-name">${escapeHtml(skill.name)}${badge}</span>
      <span class="tool-item-desc">${escapeHtml(skill.description)}</span>
    </label>
  </div>
  <button class="btn btn--xs" onclick="psycherosSkillsEdit('${
      escapeHtml(skill.name)
    }')" title="Edit skill" style="margin-top:4px;flex-shrink:0;background:var(--c-bg-hover);border:1px solid var(--c-border);">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
      <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z"/>
    </svg>
  </button>
  <button class="btn btn--xs" onclick="psycherosSkillsDelete('${
      escapeHtml(skill.name)
    }')" title="Delete skill" style="margin-top:4px;flex-shrink:0;background:var(--c-bg-hover);border:1px solid var(--c-border);color:var(--c-error);">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <polyline points="3 6 5 6 21 6"/>
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
    </svg>
  </button>
</div>`;
  }).join("\n");
  return `<section class="tools-category" id="cat-skills">
  <div class="tools-category-header">
    <div>
      <h3 class="tools-category-title">Skills</h3>
      <p class="tools-category-desc">Markdown procedure files loaded by the entity on demand</p>
    </div>
  </div>
  <div class="tools-list">
    ${items}
  </div>
</section>`;
}

export function renderToolsSettings(
  settings: ToolsSettings,
  availableTools: Record<string, Tool>,
  customTools: Record<string, Tool>,
  skills: SkillMeta[] = [],
): string {
  const overrides = settings.toolOverrides;

  // Build category sections
  const categorySections = TOOL_CATEGORIES.map((cat) => {
    const tools = cat.toolNames
      .filter((name) => availableTools[name] && !DEPRECATED_TOOLS.has(name))
      .map((name) => {
        const tool = availableTools[name];
        const hasOverride = name in overrides;
        const enabled = hasOverride
          ? overrides[name]
          : !DEFAULT_DISABLED_TOOLS.has(name);
        return {
          name,
          description: tool.definition.function.description,
          enabled,
        };
      });
    return renderToolCategory(cat, tools);
  }).join("\n");

  // Build custom tools section
  const customNames = Object.keys(customTools);
  let customToolsListHtml: string;
  if (customNames.length > 0) {
    const customToolsHtml = customNames.map((name) => {
      const tool = customTools[name];
      const hasOverride = name in overrides;
      const enabled = hasOverride ? overrides[name] : true;
      const itemHtml = renderToolItem({
        name,
        description: tool.definition.function.description,
        enabled,
      });
      return `<div class="custom-tool-row" style="display:flex;align-items:flex-start;gap:var(--sp-2);">
  <div style="flex:1;min-width:0;">${itemHtml}</div>
  <button class="btn btn--xs" onclick="deleteCustomTool('${
        escapeHtml(name)
      }')" title="Delete tool" style="margin-top:4px;flex-shrink:0;background:var(--c-bg-hover);border:1px solid var(--c-border);color:var(--c-error);">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <polyline points="3 6 5 6 21 6"/>
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
    </svg>
  </button>
</div>`;
    }).join("\n");
    customToolsListHtml = `<section class="tools-category" id="cat-custom">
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
    ${customToolsHtml}
  </div>
</section>`;
  } else {
    customToolsListHtml = `<section class="tools-category" id="cat-custom">
  <div class="tools-category-header">
    <div>
      <h3 class="tools-category-title">Custom Tools</h3>
      <p class="tools-category-desc">No custom tools loaded yet.</p>
    </div>
  </div>
</section>`;
  }

  // Build tool params JSON for the JS to use
  const allToolParams: Record<string, Record<string, unknown>> = {};
  for (const [name, tool] of Object.entries(availableTools)) {
    allToolParams[name] = tool.definition.function.parameters as Record<
      string,
      unknown
    >;
  }
  for (const [name, tool] of Object.entries(customTools)) {
    allToolParams[name] = tool.definition.function.parameters as Record<
      string,
      unknown
    >;
  }

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Tools</h1>
        <p class="settings-desc">Manage entity tools and add custom tools</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">

    <!-- Actions -->
    <div class="tools-actions">
      <button class="btn btn--ghost btn--xs" onclick="toggleAllTools(true)">Enable All</button>
      <button class="btn btn--ghost btn--xs" onclick="toggleAllTools(false)">Disable All</button>
      <div style="flex:1"></div>
      <button class="btn btn--primary" onclick="saveToolsSettings(event)">Save Settings</button>
    </div>

    <!-- Tabs -->
    <nav class="tools-nav">
      <button class="tools-nav-tab active" data-tab="builtin" onclick="switchToolsTab('builtin')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
        </svg>
        Built-in
      </button>
      <button class="tools-nav-tab" data-tab="custom" onclick="switchToolsTab('custom')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 3v18M3 12h18"/>
        </svg>
        Custom
      </button>
      <button class="tools-nav-tab" data-tab="skills" onclick="switchToolsTab('skills')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
        </svg>
        Skills
      </button>
    </nav>

    <div id="tools-tab-builtin" class="tools-tab-panel">
      ${categorySections}
    </div>

    <div id="tools-tab-custom" class="tools-tab-panel" style="display:none;">
      <!-- Import -->
      <div class="tools-import">
        <label class="btn btn--ghost btn--xs" style="position:relative;overflow:hidden;cursor:pointer;">
          <input type="file" id="custom-tool-file" accept=".js" style="position:absolute;inset:0;opacity:0;cursor:pointer;" onchange="importCustomTool(this)" />
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="17 8 12 3 7 8"/>
            <line x1="12" y1="3" x2="12" y2="15"/>
          </svg>
          Import Tool
        </label>
        <span class="tools-import-hint">Upload a .js file to add a custom tool</span>
      </div>

      ${customToolsListHtml}
    </div>

    <div id="tools-tab-skills" class="tools-tab-panel" style="display:none;">
      <div class="tools-import">
        <button class="btn btn--primary btn--xs" onclick="psycherosSkillsNew()">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px">
            <path d="M12 3v18M3 12h18"/>
          </svg>
          New Skill
        </button>
        <span class="tools-import-hint">
          Skills are markdown procedure files the entity loads on demand via the
          <code>skill</code> tool (toggle under Built-in &gt; Skills). Stored in
          <code>.psycheros/skills/</code> — changes apply on the next turn, no restart.
        </span>
      </div>
      ${renderSkillsListSection(skills)}
    </div>

    <!-- Status -->
    <div id="tools-status" class="llm-status" style="display:none;"></div>

  </div>

  <style>
    .tools-nav { display: flex; gap: var(--sp-2); margin-bottom: var(--sp-4); border-bottom: 1px solid var(--c-border); padding-bottom: var(--sp-2); }
    .tools-nav-tab { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); background: none; border: 1px solid transparent; border-radius: var(--radius-sm); color: var(--c-fg-muted); font-size: var(--font-size-sm); cursor: pointer; transition: color var(--transition), background var(--transition), border-color var(--transition); }
    .tools-nav-tab:hover { color: var(--c-fg); background: var(--c-bg-hover); }
    .tools-nav-tab:active { transform: scale(0.98); }
    .tools-nav-tab.active { color: var(--c-accent); background: var(--c-accent-subtle); border-color: var(--c-accent); }
    .tools-import { display: flex; align-items: center; gap: var(--sp-3); margin-bottom: var(--sp-4); padding: var(--sp-3); border-radius: var(--radius-sm); border: 1px dashed var(--c-border); }
    .tools-import-hint { font-size: var(--font-size-xs); color: var(--c-fg-muted); }
  </style>

<script>
// Tool parameters data embedded for detail view.
// var, not const: this script runs again on every render of the page, and a
// second const of the same name throws.
var TOOL_PARAMS = ${JSON.stringify(allToolParams)};

function showToolsStatus(type, message) {
  const el = document.getElementById('tools-status');
  if (!el) return;
  el.style.display = 'block';
  el.className = 'llm-status ' + type;
  el.textContent = message;
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => { el.style.display = 'none'; }, 3000);
}

function switchToolsTab(tab) {
  document.querySelectorAll('.tools-nav-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('.tools-tab-panel').forEach(p => p.style.display = p.id === 'tools-tab-' + tab ? '' : 'none');
}

function refreshCustomToolsList() {
  fetch('/api/custom-tools/list')
    .then(r => r.text())
    .then(html => {
      const el = document.getElementById('cat-custom');
      if (el) el.outerHTML = html;
    });
}

function toggleToolDetail(name) {
  const detail = document.getElementById('detail-' + name);
  if (!detail) return;
  const visible = detail.style.display !== 'none';
  detail.style.display = visible ? 'none' : 'block';
  if (!visible) {
    const paramsEl = document.getElementById('params-' + name);
    if (paramsEl && !paramsEl.hasChildNodes() && TOOL_PARAMS[name]) {
      const pre = document.createElement('pre');
      pre.className = 'tool-detail-json';
      pre.textContent = JSON.stringify(TOOL_PARAMS[name], null, 2);
      paramsEl.appendChild(pre);
    }
  }
}

function toggleCategoryTools(catId, enable) {
  const cat = document.getElementById('cat-' + catId);
  if (!cat) return;
  cat.querySelectorAll('input[data-tool-name]').forEach(cb => {
    cb.checked = enable;
  });
}

function toggleAllTools(enable) {
  document.querySelectorAll('input[data-tool-name]').forEach(cb => {
    cb.checked = enable;
  });
}

function gatherOverrides() {
  const overrides = {};
  document.querySelectorAll('input[data-tool-name]').forEach(cb => {
    overrides[cb.dataset.toolName] = cb.checked;
  });
  return overrides;
}

async function importCustomTool(input) {
  const file = input.files[0];
  if (!file) return;
  showToolsStatus('loading', 'Importing ' + file.name + '...');

  try {
    const formData = new FormData();
    formData.append('tool', file);
    const resp = await fetch('/api/custom-tools/upload', { method: 'POST', body: formData });
    const data = await resp.json();
    if (data.success) {
      showToolsStatus('success', 'Imported tool: ' + data.toolName);
      refreshCustomToolsList();
    } else {
      showToolsStatus('error', 'Import failed: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showToolsStatus('error', 'Import failed: ' + e.message);
  }
  input.value = '';
}

async function deleteCustomTool(name) {
  if (!confirm('Delete the custom tool "' + name + '"? This cannot be undone.')) return;
  showToolsStatus('loading', 'Deleting ' + name + '...');
  try {
    const resp = await fetch('/api/custom-tools/' + encodeURIComponent(name), { method: 'DELETE' });
    const data = await resp.json();
    if (data.success) {
      showToolsStatus('success', 'Deleted ' + name);
      refreshCustomToolsList();
    } else {
      showToolsStatus('error', 'Delete failed: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showToolsStatus('error', 'Delete failed: ' + e.message);
  }
}

async function saveToolsSettings(event) {
  const btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Saving...';
  showToolsStatus('loading', 'Saving settings...');

  try {
    const overrides = gatherOverrides();
    const resp = await fetch('/api/tools-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolOverrides: overrides }),
    });
    const data = await resp.json();
    if (data.success) {
      showToolsStatus('success', 'Settings saved. Tool registry reloaded.');
    } else {
      showToolsStatus('error', 'Failed to save: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showToolsStatus('error', 'Failed to save: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Settings';
  }
}
</script>
</div>`;
}

// =============================================================================
// Web Search Settings Template
// =============================================================================

// =============================================================================
// Consolidation Tab Templates
// =============================================================================

interface ConsolidationStatus {
  weekly: boolean;
  monthly: boolean;
  yearly: boolean;
}

/**
 * Render the consolidation catch-up tab with status rows and run button.
 */
export function renderConsolidationTab(status: ConsolidationStatus): string {
  const oobTabs = renderMemoryTabActiveState("consolidation");
  const anyNeeded = status.weekly || status.monthly || status.yearly;

  const rows = ([
    { key: "weekly", label: "Weekly", needed: status.weekly },
    { key: "monthly", label: "Monthly", needed: status.monthly },
    { key: "yearly", label: "Yearly", needed: status.yearly },
  ] as const).map(({ key: _key, label, needed }) => `
    <div class="consolidation-row">
      <span class="consolidation-row-label">${label}</span>
      <span class="consolidation-row-status ${
    needed ? "consolidation-needed" : "consolidation-up-to-date"
  }">${needed ? "Needs catch-up" : "Up to date"}</span>
    </div>
  `).join("");

  let actionHtml = "";
  if (anyNeeded) {
    actionHtml = `<button
      class="btn btn--primary"
      id="run-consolidation-btn"
      hx-post="/api/memories/consolidation/run"
      hx-target="#consolidation-content"
      hx-swap="outerHTML"
    >Run Catch-up</button>`;
  } else {
    actionHtml =
      `<div class="consolidation-all-clear">All consolidation levels are up to date.</div>`;
  }

  return `${oobTabs}
<div id="consolidation-content">
  <div class="consolidation-section">
    <h2 class="consolidation-heading">Consolidation Status</h2>
    <div class="consolidation-status-list">
      ${rows}
    </div>
    <div class="consolidation-actions">
      ${actionHtml}
    </div>
  </div>
</div>`;
}

/**
 * Render the running state shown immediately after the user clicks Run Catch-up.
 */
export function renderConsolidationRunning(): string {
  const oobTabs = renderMemoryTabActiveState("consolidation");

  return `${oobTabs}
<div id="consolidation-content">
  <div class="consolidation-section">
    <h2 class="consolidation-heading">Consolidation Status</h2>
    <div class="consolidation-running">
      <span class="consolidation-spinner"></span>
      Running catch-up consolidation...
    </div>
    <div id="consolidation-results"></div>
  </div>
</div>`;
}

/**
 * Render the completed state broadcast via SSE when consolidation finishes.
 */
export function renderConsolidationComplete(
  results: { granularity: string; success: boolean; error?: string }[],
): string {
  const oobTabs = renderMemoryTabActiveState("consolidation");

  const successCount = results.filter((r) => r.success).length;
  const failCount = results.filter((r) => !r.success).length;

  const summaryParts: string[] = [];
  if (successCount > 0) summaryParts.push(`${successCount} succeeded`);
  if (failCount > 0) summaryParts.push(`${failCount} failed`);

  const itemsHtml = results.map((r) => {
    const cls = r.success
      ? "consolidation-result-success"
      : "consolidation-result-failure";
    const text = r.success
      ? `${r.granularity}: created`
      : `${r.granularity}: ${escapeHtml(r.error || "failed")}`;
    return `<div class="consolidation-result-item ${cls}">${
      escapeHtml(text)
    }</div>`;
  }).join("");

  return `${oobTabs}
<div id="consolidation-content">
  <div class="consolidation-section">
    <h2 class="consolidation-heading">Consolidation Status</h2>
    <div class="consolidation-summary">${summaryParts.join(", ")}</div>
    ${
    itemsHtml
      ? `<div class="consolidation-results-list">${itemsHtml}</div>`
      : ""
  }
    <div class="consolidation-actions">
      <button
        class="btn btn--ghost btn--sm"
        hx-get="/fragments/settings/memories/consolidation"
        hx-target="#consolidation-content"
        hx-swap="outerHTML"
      >Refresh Status</button>
    </div>
  </div>
</div>`;
}

// =============================================================================
// Memory Configuration Tab Template
// =============================================================================

/**
 * Render the Memory Configuration tab — daily memory-writing instructions
 * plus the eager-RAG retrieval limit (chunks per turn).
 *
 * UI copy is factual/system voice. Only the daily-instructions textarea
 * placeholder and its example quotes are first-person, since those show the
 * user how to write as the entity.
 */
export function renderInstructionsTab(settings: MemorySettings): string {
  const oobTabs = renderMemoryTabActiveState("instructions");

  return `${oobTabs}
<div id="instructions-content">
  <div class="consolidation-section">
    <h2 class="consolidation-heading">Custom Daily Memory Instructions</h2>
    <p class="settings-note" style="margin-bottom:1rem;">
      Additional instructions for the Daily Memory writer. Write in the first person from the entity's perspective, such as "I do not include vitamin reminders in my daily memories" or "When writing daily memories, I name specific songs or artists that came up".
    </p>
    <form
      class="settings-editor-form"
      hx-post="/api/memories/instructions"
      hx-target="#instructions-save-status"
      hx-swap="innerHTML"
    >
      <div class="llm-field">
        <textarea
          class="settings-textarea"
          name="dailyInstructions"
          rows="8"
          placeholder="e.g. I do not include vitamin reminders in my daily memories. I always mention how I felt about creative projects. When I remember conversations about music, I name specific songs or artists that came up."
        >${escapeHtml(settings.dailyInstructions)}</textarea>
      </div>

      <h2 class="consolidation-heading" style="margin-top:2rem;">Memory Retrieval</h2>
      <p class="settings-note" style="margin-bottom:1rem;">
        How many memory chunks get pulled into context automatically each turn. Higher means richer recall but uses more context window.
      </p>
      <div class="llm-field">
        <label for="ragMaxChunks">Max memories per turn</label>
        <input
          type="number"
          id="ragMaxChunks"
          name="ragMaxChunks"
          class="settings-input"
          min="${RAG_MAX_CHUNKS_MIN}"
          max="${RAG_MAX_CHUNKS_MAX}"
          step="1"
          value="${settings.ragMaxChunks}"
        />
        <p class="settings-note" style="font-size:0.85em;opacity:0.8;">Range ${RAG_MAX_CHUNKS_MIN}–${RAG_MAX_CHUNKS_MAX}, default 10. Out-of-range values are clamped on save. This only affects the automatic every-turn memory pull — the on-demand memory_recall tool, conversation-history RAG, and knowledge graph keep their own limits.</p>
      </div>

      <div class="consolidation-actions" style="margin-top:1rem;">
        <button class="btn btn--primary" type="submit">
          Save
        </button>
        <span id="instructions-save-status"></span>
      </div>
    </form>
  </div>
</div>`;
}

// =============================================================================
// Vision Settings Templates
// =============================================================================

type ImageGenConfig = import("../llm/image-gen-settings.ts").ImageGenConfig;
type ImageGenSettings = import("../llm/image-gen-settings.ts").ImageGenSettings;
type CaptionerConfig = import("../llm/image-gen-settings.ts").CaptionerConfig;
interface GalleryImg {
  filename: string;
  url: string;
  createdAt: string;
  purged: boolean;
  /** Full-size bytes (0 when purged). */
  size: number;
  prompt?: string;
}

/**
 * Render the Vision settings page with Generators and Anchors tabs.
 */
export function renderVisionSettings(
  _settings: ImageGenSettings,
): string {
  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Vision</h1>
        <p class="settings-desc">Image generation, captioning, and visual references</p>
      </div>
    </div>
  </div>
  ${renderVisionTabs("generators")}
  <div class="settings-content" id="settings-content"
    hx-get="/fragments/settings/vision/generators"
    hx-trigger="load"
    hx-swap="innerHTML">
    <div class="settings-loading">Loading...</div>
  </div>
</div>`;
}

/**
 * Render the Vision tab bar with active state.
 */
function renderVisionTabs(activeTab: string): string {
  const tabs = [
    { id: "generators", label: "Generators" },
    { id: "anchors", label: "Anchors" },
    { id: "gallery", label: "Gallery" },
  ];

  return `<div class="settings-tabs">
    ${
    tabs.map((tab) =>
      `<button
        class="settings-tab${tab.id === activeTab ? " active" : ""}"
        hx-get="/fragments/settings/vision/${tab.id}"
        hx-target="#settings-content"
        hx-swap="innerHTML"
        id="visiontab-${tab.id}"
      >${tab.label}</button>`
    ).join("")
  }
  </div>`;
}

/**
 * Render the active tab indicator for vision tabs as an OOB swap.
 */
function renderVisionTabActiveState(activeTab: string): string {
  const tabs = ["generators", "anchors", "gallery"];
  return tabs.map((tab) =>
    `<button
      class="settings-tab${tab === activeTab ? " active" : ""}"
      hx-get="/fragments/settings/vision/${tab}"
      hx-target="#settings-content"
      hx-swap="innerHTML"
      hx-swap-oob="true"
      id="visiontab-${tab}"
    >${tab.charAt(0).toUpperCase() + tab.slice(1)}</button>`
  ).join("");
}

/**
 * Render the Generators tab panel — generator cards + add button + captioning config.
 */
export function renderVisionGeneratorsTab(settings: ImageGenSettings): string {
  const cards = settings.generators.map((g) => `
    <a class="settings-hub-card"
      hx-get="/fragments/settings/vision/image-gen/${escapeHtml(g.id)}"
      hx-target="#chat"
      hx-swap="innerHTML">
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">${escapeHtml(g.name)}</span>
        <span class="settings-hub-card-desc">${
    g.enabled
      ? escapeHtml(g.provider) + " — Enabled"
      : escapeHtml(g.provider) + " — Disabled"
  }</span>
      </div>
      <div class="settings-hub-card-actions">
        <button type="button" class="settings-hub-card-action settings-hub-card-action--icon" title="Duplicate generator" aria-label="Duplicate generator" onclick="event.stopPropagation(); event.preventDefault(); duplicateImageGenSlot('${
    escapeHtml(g.id)
  }')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
          </svg>
        </button>
      </div>
      <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="9 18 15 12 9 6"/>
      </svg>
    </a>`).join("");

  const addCard = `
    <button class="settings-hub-card settings-hub-card-add"
      hx-get="/fragments/settings/vision/image-gen/new"
      hx-target="#chat"
      hx-swap="innerHTML">
      <div class="settings-hub-card-icon">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="12" y1="5" x2="12" y2="19"/>
          <line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
      </div>
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">Add Generator</span>
        <span class="settings-hub-card-desc">Configure a new image generation provider</span>
      </div>
    </button>`;

  const capProviderLabel = (p: string) =>
    p === "openrouter"
      ? "OpenRouter"
      : p === "custom"
      ? "Custom endpoint"
      : "Google AI Studio";
  const capCards = settings.captioners.map((c) => {
    const isActive = c.id === settings.activeCaptionerId;
    return `
    <a class="settings-hub-card ${isActive ? "settings-hub-card--active" : ""}"
       hx-get="/fragments/settings/vision/captioner/${escapeHtml(c.id)}"
       hx-target="#chat"
       hx-swap="innerHTML">
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">${escapeHtml(c.name)}</span>
        <span class="settings-hub-card-desc">
          ${escapeHtml(capProviderLabel(c.provider))}
          ${isActive ? ' <span class="badge badge--active">Active</span>' : ""}
        </span>
      </div>
      <div class="settings-hub-card-actions">
        ${
      !isActive
        ? `<button type="button" class="settings-hub-card-action" title="Make this the active captioner" onclick="event.stopPropagation(); event.preventDefault(); activateCaptioner('${
          escapeHtml(c.id)
        }')">Set Active</button>`
        : ""
    }
        <button type="button" class="settings-hub-card-action settings-hub-card-action--icon" title="Duplicate captioner" aria-label="Duplicate captioner" onclick="event.stopPropagation(); event.preventDefault(); duplicateCaptioner('${
      escapeHtml(c.id)
    }')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
          </svg>
        </button>
      </div>
      <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="9 18 15 12 9 6"/>
      </svg>
    </a>`;
  }).join("");

  const capAddCard = `
    <button class="settings-hub-card settings-hub-card-add"
      hx-get="/fragments/settings/vision/captioner/new"
      hx-target="#chat"
      hx-swap="innerHTML">
      <div class="settings-hub-card-icon">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="12" y1="5" x2="12" y2="19"/>
          <line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
      </div>
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">Add Captioner</span>
        <span class="settings-hub-card-desc">Another captioning connection to test or switch between</span>
      </div>
    </button>`;

  const oobTabs = renderVisionTabActiveState("generators");

  return `${oobTabs}
  <section class="theme-section">
    <div class="theme-section-title">Image Generators</div>
    <p class="theme-section-desc">One card per image provider connection. Enabled generators are available to the entity's image tools.</p>
    <div class="settings-hub-grid">
      ${cards}
      ${addCard}
    </div>
  </section>
  <section class="theme-section">
    <div class="theme-section-title">Captioners</div>
    <p class="theme-section-desc">Captioning profiles that describe attached images so text-only models can see them. One is active at a time — it feeds chat attachments, Discord media, voice camera frames, and the image tools.</p>
    <label class="toggle-label" style="margin-bottom: var(--sp-3);">
      <input type="checkbox" id="cap-auto-enabled" role="switch" aria-label="Auto-caption chat attachments" ${
    settings.captioningEnabled ? "checked" : ""
  } onchange="setCaptioningEnabled(this.checked)">
      <span class="toggle-slider"></span>
      <span class="toggle-text">Auto-caption chat attachments</span>
    </label>
    <div class="settings-hub-grid">
      ${capCards}
      ${capAddCard}
    </div>
  </section>`;
}

/**
 * Render the captioning config section (inline, no page wrapper).
 */
export function renderVisionCaptionerPage(
  captioner: CaptionerConfig | null,
  activeCaptionerId: string | null,
): string {
  const isNew = captioner === null;
  const c: CaptionerConfig = captioner ?? {
    id: crypto.randomUUID(),
    name: "",
    provider: "gemini",
    settings: { gemini: { apiKey: "", model: "gemini-2.5-flash" } },
  };
  const provider = c.provider || "gemini";
  const isActive = !isNew && c.id === activeCaptionerId;

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      <a class="settings-back-btn"
        hx-get="/fragments/settings/vision/generators"
        hx-target="#chat"
        hx-swap="innerHTML">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="15 18 9 12 15 6"/>
        </svg>
      </a>
      <div>
        <h1 class="settings-title">${
    isNew ? "Add Captioner" : (escapeHtml(c.name) || "Captioner")
  }${isActive ? ' <span class="badge badge--active">Active</span>' : ""}</h1>
        <p class="settings-desc">Captioning profile — describes images for models that cannot take them directly</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
  <section class="theme-section">
    <h3 class="theme-section-title">Captioner</h3>
    <div class="llm-fields">
      <input type="hidden" id="cap-id" value="${escapeHtml(c.id)}">
      <div class="llm-field">
        <label for="cap-name">Name</label>
        <input type="text" id="cap-name" class="input-field llm-input" value="${
    escapeHtml(c.name)
  }" placeholder="e.g. Fast captions, Local vision model">
      </div>

      <div class="llm-field">
        <label for="cap-provider">Provider</label>
        <select id="cap-provider" class="input-field llm-input" onchange="toggleCaptioningProvider()">
          <option value="gemini" ${
    provider === "gemini" ? "selected" : ""
  }>Google AI Studio</option>
          <option value="openrouter" ${
    provider === "openrouter" ? "selected" : ""
  }>OpenRouter</option>
          <option value="custom" ${
    provider === "custom" ? "selected" : ""
  }>Custom endpoint (OpenAI-compatible)</option>
        </select>
      </div>

      <div id="cap-gemini-section" style="${
    provider === "gemini" ? "" : "display:none;"
  }">
        <div class="llm-field">
          <label for="cap-gemini-key">API Key</label>
          <input type="password" id="cap-gemini-key" class="input-field llm-input" value="${
    escapeHtml(c.settings.gemini?.apiKey || "")
  }" placeholder="AIza...">
        </div>
        <div class="llm-field">
          <label for="cap-gemini-model">Model</label>
          <input type="text" id="cap-gemini-model" class="input-field llm-input" list="cap-gemini-model-options" value="${
    escapeHtml(c.settings.gemini?.model || "gemini-2.5-flash")
  }" placeholder="gemini-2.5-flash">
          <datalist id="cap-gemini-model-options">
            <option value="gemini-2.5-flash">gemini-2.5-flash</option>
            <option value="gemini-2.5-flash-lite">gemini-2.5-flash-lite</option>
            <option value="gemini-2.5-pro">gemini-2.5-pro</option>
            <option value="gemini-3-flash-preview">gemini-3-flash-preview</option>
          </datalist>
          <p class="settings-note">Free text — any Google AI Studio vision model; the suggestions are just the common ones.</p>
        </div>
      </div>

      <div id="cap-openrouter-section" style="${
    provider === "openrouter" ? "" : "display:none;"
  }">
        <div class="llm-field">
          <label for="cap-or-key">API Key</label>
          <input type="password" id="cap-or-key" class="input-field llm-input" value="${
    escapeHtml(c.settings.openrouter?.apiKey || "")
  }" placeholder="sk-or-...">
        </div>
        <div class="llm-field">
          <label for="cap-or-model">Model</label>
          <input type="text" id="cap-or-model" class="input-field llm-input" value="${
    escapeHtml(c.settings.openrouter?.model || "")
  }" placeholder="google/gemini-2.0-flash-001">
        </div>
        <div class="llm-field">
          <label for="cap-or-baseurl">Base URL</label>
          <input type="text" id="cap-or-baseurl" class="input-field llm-input" value="${
    escapeHtml(c.settings.openrouter?.baseUrl || "")
  }" placeholder="https://openrouter.ai/api/v1 (default)">
        </div>
      </div>

      <div id="cap-custom-section" style="${
    provider === "custom" ? "" : "display:none;"
  }">
        <div class="llm-field">
          <label for="cap-custom-baseurl">Base URL</label>
          <input type="text" id="cap-custom-baseurl" class="input-field llm-input" value="${
    escapeHtml(c.settings.custom?.baseUrl || "")
  }" placeholder="http://127.0.0.1:8080/v1 (llama.cpp, LM Studio, vLLM, Ollama...)">
        </div>
        <div class="llm-field">
          <label for="cap-custom-model">Model</label>
          <input type="text" id="cap-custom-model" class="input-field llm-input" value="${
    escapeHtml(c.settings.custom?.model || "")
  }" placeholder="The vision model your server hosts">
        </div>
        <div class="llm-field">
          <label for="cap-custom-key">API Key (optional)</label>
          <input type="password" id="cap-custom-key" class="input-field llm-input" value="${
    escapeHtml(c.settings.custom?.apiKey || "")
  }" placeholder="Only if the endpoint requires a bearer token">
        </div>
        <p class="settings-note">Any OpenAI-compatible image-to-text endpoint. The model receives the image plus the captioning prompt and its reply becomes the description.</p>
      </div>

      <div class="llm-field" style="margin-top:var(--sp-4);">
        <label for="cap-instructions">Custom instructions</label>
        <textarea id="cap-instructions" class="input-field llm-input" rows="3" placeholder="e.g. Transcribe any text in the image exactly as written.">${
    escapeHtml(c.instructions ?? "")
  }</textarea>
        <p class="settings-note">Optional. Added to the captioning prompt every time this captioner describes an image — what to look for, what to name, how to write it.</p>
      </div>

      <div class="llm-field" style="display:flex;gap:var(--sp-3);margin-top:var(--sp-4);flex-wrap:wrap;">
        <button class="btn btn--primary" onclick="saveCaptioner()">Save</button>
        <button class="btn" id="cap-test-btn" onclick="testCaptionerConnection()">Test</button>
        ${
    !isActive
      ? `<button class="btn" id="cap-activate-btn" onclick="activateCaptioner()">Set Active</button>`
      : ""
  }
        ${
    !isNew
      ? `<button class="btn btn--danger" id="cap-delete-btn" onclick="deleteCaptioner()">Delete</button>`
      : ""
  }
      </div>
      <div id="cap-test-status" style="display:none;margin-top:var(--sp-3);">
        <div id="cap-test-status-text" class="settings-note"></div>
        <div id="cap-test-caption" class="settings-note" style="margin-top:var(--sp-2);font-style:italic;"></div>
      </div>
    </div>
  </section>
  </div>
</div>`;
}

/**
 * Render the Anchors tab panel content (inline, no page wrapper).
 */
export function renderVisionAnchorsTab(
  anchors: Array<
    {
      id: string;
      label: string;
      description: string;
      filename: string;
      file_size: number;
      created_at: string;
      /** False when the picture's file is not in the anchors folder. */
      hasFile?: boolean;
    }
  >,
): string {
  const rows = anchors.map((a) => `
    <div class="anchor-card" id="anchor-${escapeHtml(a.id)}">
      ${
    a.hasFile === false
      ? `<div class="anchor-thumb anchor-thumb--missing">file missing</div>`
      : `<img src="/anchors/${
        escapeHtml(a.filename)
      }" class="anchor-thumb" alt="${escapeHtml(a.label)}" loading="lazy"/>`
  }
      <div class="anchor-info">
        <input type="text" class="input-field anchor-label" value="${
    escapeHtml(a.label)
  }" placeholder="Label" style="font-size:var(--font-size-sm);padding:var(--sp-1) var(--sp-2);margin-bottom:var(--sp-1);">
        <input type="text" class="input-field anchor-desc" value="${
    escapeHtml(a.description)
  }" placeholder="Description" style="font-size:var(--font-size-xs);padding:var(--sp-1) var(--sp-2);color:var(--c-fg-muted);">
        <div class="anchor-meta">${
    a.hasFile === false
      ? "The file for this picture is missing from this install, so the entity can't use the picture. Delete this entry and upload the picture again."
      : `${(a.file_size / 1024).toFixed(1)} KB`
  }</div>
      </div>
      <div class="anchor-actions">
        <button class="btn btn--sm btn--primary" onclick="saveAnchorMeta('${
    escapeHtml(a.id)
  }')">Save</button>
        <button class="btn btn--sm btn--danger" onclick="deleteAnchor('${
    escapeHtml(a.id)
  }')">Delete</button>
      </div>
    </div>`).join("");

  const oobTabs = renderVisionTabActiveState("anchors");

  return `${oobTabs}
  <style>
    .anchor-list { display: flex; flex-direction: column; gap: var(--sp-3); }
    .anchor-card { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-3); padding: var(--sp-3); border: 1px solid var(--c-border); border-radius: var(--radius-md); background: var(--c-bg); }
    .anchor-thumb { width: 64px; height: 64px; object-fit: cover; border-radius: var(--radius-sm); }
    .anchor-thumb--missing { display: flex; align-items: center; justify-content: center; font-size: var(--font-size-xs); color: var(--c-fg-muted); border: 1px dashed var(--c-border); background: var(--c-bg-raised); }
    .anchor-info { flex: 1 1 10rem; min-width: 0; }
    .anchor-info .input-field { max-width: 100%; min-width: 0; }
    .anchor-meta { font-size: var(--font-size-xs); color: var(--c-fg-muted); margin-top: var(--sp-1); }
    .anchor-actions { display: flex; gap: var(--sp-2); }
  </style>
  <section class="theme-section">
    <div class="anchor-list" id="anchor-list">
      ${
    rows ||
    '<p class="settings-note">No anchor images yet. Upload one below.</p>'
  }
    </div>
  </section>

  <section class="theme-section" style="margin-top:var(--sp-4);">
    <h3 style="font-size:var(--font-size-sm);color:var(--c-fg-muted);">Upload Anchor Image</h3>
    <form id="anchor-upload-form" style="display:flex;gap:var(--sp-3);align-items:end;flex-wrap:wrap;">
      <div class="llm-field" style="flex:0 0 auto;">
        <label>File</label>
        <label class="btn btn--sm" style="position:relative;overflow:hidden;cursor:pointer;">
          Choose File
          <input type="file" id="anchor-file" accept="image/*" style="position:absolute;inset:0;opacity:0;cursor:pointer;" onchange="document.getElementById('anchor-file-name').textContent = this.files[0]?.name || ''" />
        </label>
        <span id="anchor-file-name" class="anchor-meta"></span>
      </div>
      <div class="llm-field" style="flex:1;min-width:150px;">
        <label for="anchor-label">Label</label>
        <input type="text" id="anchor-label" class="input-field llm-input" placeholder="Character name or style tag">
      </div>
      <div class="llm-field" style="flex:2;min-width:200px;">
        <label for="anchor-upload-desc">Description</label>
        <input type="text" id="anchor-upload-desc" class="input-field llm-input" placeholder="Brief description for context">
      </div>
      <button type="button" class="btn btn--primary" style="align-self:end;" onclick="handleAnchorUpload()">Upload</button>
    </form>
  </section>

<script>
async function saveAnchorMeta(id) {
  const card = document.getElementById('anchor-' + id);
  if (!card) return;
  const label = card.querySelector('.anchor-label').value;
  const description = card.querySelector('.anchor-desc').value;
  await fetch('/api/anchor-images/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label, description }) });
  htmx.ajax('GET', '/fragments/settings/vision/anchors', '#settings-content');
}

async function deleteAnchor(id) {
  if (!confirm('Delete this anchor image?')) return;
  await fetch('/api/anchor-images/' + id, { method: 'DELETE' });
  htmx.ajax('GET', '/fragments/settings/vision/anchors', '#settings-content');
}

async function handleAnchorUpload() {
  const fileInput = document.getElementById('anchor-file');
  const label = document.getElementById('anchor-label').value;
  const description = document.getElementById('anchor-upload-desc').value;
  if (!fileInput.files.length) { alert('Choose a file first.'); return; }
  const form = new FormData();
  form.append('file', fileInput.files[0]);
  form.append('label', label);
  form.append('description', description);
  await fetch('/api/anchor-images', { method: 'POST', body: form });
  htmx.ajax('GET', '/fragments/settings/vision/anchors', '#settings-content');
}
</script>`;
}

/**
 * Render the Gallery tab content (loaded via HTMX fragment).
 * Images are rendered server-side; load-more, lightbox, and copy are client-side.
 */
export function renderVisionGalleryTab(data: {
  generated: { images: GalleryImg[]; count: number; usageBytes: number };
  uploads: { images: GalleryImg[]; count: number; usageBytes: number };
  libraryPath: string;
  libraryPathConfigured: string | null;
  libraryReason: LibraryLocationReason;
}): string {
  const oobTabs = renderVisionTabActiveState("gallery");
  const fmtBytes = (n: number) =>
    n >= 1024 * 1024
      ? (n / (1024 * 1024)).toFixed(1) + " MB"
      : n >= 1024
      ? (n / 1024).toFixed(1) + " KB"
      : n + " B";

  const all = [
    ...data.generated.images.map((i) => ({ ...i, category: "generated" })),
    ...data.uploads.images.map((i) => ({ ...i, category: "user" })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const totalUsage = data.generated.usageBytes + data.uploads.usageBytes;

  let cardsHtml = "";
  if (all.length > 0) {
    cardsHtml = all.map((img) => {
      const sizeStr = img.purged
        ? "purged"
        : img.size >= 1024 * 1024
        ? (img.size / (1024 * 1024)).toFixed(1) + " MB"
        : (img.size / 1024).toFixed(1) + " KB";
      const dateStr = img.createdAt
        ? new Date(img.createdAt).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
        : "";
      const shortName = img.filename.length > 20
        ? img.filename.substring(0, 8) + "..." + img.filename.slice(-8)
        : img.filename;
      const promptAttr = img.prompt ? ` title="${escapeHtml(img.prompt)}"` : "";
      const escapedUrl = escapeHtml(img.url);
      const thumbUrl = img.url.replace(
        /^\/(generated-images|chat-attachments)\//,
        "/$1/thumbs/",
      ) + ".webp";
      const escapedThumb = escapeHtml(thumbUrl);
      const escapedFilename = escapeHtml(img.filename);
      const categoryLabel = img.category === "generated"
        ? "generated"
        : "uploaded";
      const categoryClass = img.category === "generated"
        ? "gallery-badge--generated"
        : "gallery-badge--user";
      return `<div class="gallery-card" data-category="${
        escapeHtml(img.category)
      }"${promptAttr}>
      <div class="gallery-thumb-wrap">
        <img src="${escapedThumb}" class="gallery-thumb" loading="lazy" onclick="openLightbox('${escapedUrl}','${escapedFilename}')"/>
        <span class="gallery-badge ${categoryClass}">${categoryLabel}</span>${
        img.purged
          ? '<span class="gallery-badge gallery-badge--user" style="background:var(--c-warning);">purged</span>'
          : ""
      }
      </div>
      <div class="gallery-meta">
      <span class="gallery-filename" title="${escapedFilename}">${
        escapeHtml(shortName)
      }</span>
      <button class="gallery-copy-btn" onclick="event.stopPropagation();copyFilename('${escapedFilename}',this)" title="Copy filename">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
      </button>
      </div>
      <div class="gallery-info">${sizeStr} &middot; ${dateStr}</div>
      </div>`;
    }).join("");
  }

  const galleryContent = all.length === 0
    ? '<div class="gallery-empty">No images yet</div>'
    : `<div class="gallery-grid">${cardsHtml}</div>`;

  return `${oobTabs}
  <style>
    .gallery-stats { display: flex; gap: var(--sp-4); padding: var(--sp-3) var(--sp-4); background: var(--c-bg-hover); border-radius: var(--radius-md); margin-bottom: var(--sp-4); font-size: var(--font-size-sm); color: var(--c-fg-muted); flex-wrap: wrap; }
    .gallery-stats strong { color: var(--c-fg); }
    .gallery-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: var(--sp-3); }
    .gallery-card { border: 1px solid var(--c-border); border-radius: var(--radius-md); overflow: hidden; background: var(--c-bg); transition: border-color var(--transition); }
    .gallery-card:hover { border-color: var(--c-accent); }
    .gallery-thumb-wrap { position: relative; }
    .gallery-thumb { width: 100%; aspect-ratio: 1; object-fit: cover; cursor: pointer; display: block; }
    .gallery-badge { position: absolute; top: 6px; left: 6px; font-size: 10px; font-weight: 500; padding: 1px 6px; border-radius: var(--radius-sm); pointer-events: none; text-transform: uppercase; letter-spacing: 0.3px; }
    .gallery-badge--generated { background: var(--c-scrim-strong); color: #fff; }
    .gallery-badge--user { background: var(--c-fg); color: var(--c-bg); }
    .gallery-badge + .gallery-badge { left: auto; right: 6px; }
    .gallery-meta { padding: var(--sp-2); display: flex; align-items: center; gap: var(--sp-1); }
    .gallery-filename { font-family: var(--font-mono, monospace); font-size: 11px; color: var(--c-fg-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; cursor: default; }
    .gallery-copy-btn { flex-shrink: 0; background: none; border: none; color: var(--c-fg-muted); cursor: pointer; padding: 2px; border-radius: var(--radius-sm); display: flex; align-items: center; justify-content: center; transition: color var(--transition); }
    .gallery-copy-btn:hover { color: var(--c-accent); }
    .gallery-copy-btn.copied { color: var(--c-accent); }
    .gallery-info { padding: 0 var(--sp-2) var(--sp-2); font-size: var(--font-size-xs); color: var(--c-fg-muted); }
    .gallery-empty { color: var(--c-fg-muted); font-size: var(--font-size-sm); text-align: center; padding: var(--sp-8) 0; }
    .gallery-load-more { margin-top: var(--sp-4); text-align: center; }
    /* Lightbox styles live in components.css — shared with conversation images. */
  </style>

<section class="theme-section">
  <h3 class="theme-section-title">Image Library</h3>
  <p class="theme-section-desc">Full-size images live in a decoupled library — point it at an external drive or network share to keep entity exports light (exports carry thumbnails only). Thumbnails always stay with the entity and survive a missing library. Generated: ${
    escapeHtml(fmtBytes(data.generated.usageBytes))
  } &middot; Uploads: ${escapeHtml(fmtBytes(data.uploads.usageBytes))}.</p>
  ${
    data.libraryReason === "kept"
      ? ""
      : data.libraryReason === "configured-not-kept"
      ? `<p class="label-hint" role="status" style="color:var(--c-warning);">The configured library path would be discarded when this container is rebuilt, so it is not used. Full-size images are stored at ${
        escapeHtml(data.libraryPath)
      }.</p>`
      : `<p class="label-hint" role="status" style="color:var(--c-warning);">The default library location would be discarded when this container is rebuilt. Full-size images are stored at ${
        escapeHtml(data.libraryPath)
      }.</p>`
  }
  <div class="llm-fields">
    <div class="llm-field" style="flex:1;min-width:260px;">
      <label for="image-library-path">Library path (blank = default)</label>
      <input type="text" id="image-library-path" class="input-field llm-input" value="${
    escapeHtml(data.libraryPathConfigured ?? "")
  }" placeholder="default — <dataRoot>/image-library">
    </div>
    <div class="llm-field" style="min-width:150px;">
      <label for="upload-purge-days">Auto-purge fullsize uploads after (days, 0 = off)</label>
      <input type="number" id="upload-purge-days" class="input-field llm-input" min="0" value="0">
    </div>
    <div style="display:flex;gap:var(--sp-2);align-items:flex-end;flex-wrap:wrap;">
      <button class="btn btn--primary btn--sm" onclick="Psycheros.saveImageLibrarySettings()">Save</button>
      <button class="btn btn--ghost btn--sm" onclick="Psycheros.verifyImageLibrary(this)">Verify</button>
      <button class="btn btn--danger btn--sm" id="purge-uploads-btn" onclick="Psycheros.purgeUploadFulls()">Purge Fullsize Uploads</button>
    </div>
  </div>
  <div id="image-library-verify-result" class="settings-note" style="margin-top:var(--sp-2);"></div>
</section>

<div id="gallery-container">
  <div class="gallery-stats">
    <span><strong>${all.length}</strong> images</span>
    <span><strong>${escapeHtml(fmtBytes(totalUsage))}</strong> total</span>
    <span><strong>${data.generated.count}</strong> generated</span>
    <span><strong>${data.uploads.count}</strong> uploaded</span>
  </div>
  ${galleryContent}
</div>`;
}

/**
 * Render a single generator config form.
 */
export function renderImageGenSlotSettings(
  generator: ImageGenConfig | undefined,
  id: string,
): string {
  const isNew = !generator;
  const g = generator || {
    id,
    name: "",
    description: "",
    enabled: false,
    nsfw: false,
    provider: "openrouter" as const,
    settings: {
      params: { width: 1024, height: 1024, steps: 30, negative_prompt: "" },
    },
  };
  const orSettings = g.settings.openrouter;
  const veniceSettings = g.settings.venice;
  const nanogptSettings = g.settings.nanogpt;
  const gatewaySettings = g.settings.gateway;
  const novelaiSettings = g.settings.novelai;
  const sdwebuiSettings = g.settings.sdwebui;
  const comfyuiSettings = g.settings.comfyui;

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      <a class="settings-back-btn"
        hx-get="/fragments/settings/vision"
        hx-target="#chat"
        hx-swap="innerHTML">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="15 18 9 12 15 6"/>
        </svg>
        <span>Vision</span>
      </a>
      <div>
        <h1 class="settings-title">${
    isNew ? "New Generator" : escapeHtml(g.name)
  }</h1>
        <p class="settings-desc">Configure image generation provider settings</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">

    <section class="theme-section">
      <div class="llm-fields">
        <div class="llm-field">
          <label for="ig-name">Name</label>
          <input type="text" id="ig-name" class="input-field llm-input" value="${
    escapeHtml(g.name)
  }" placeholder="My Image Generator">
        </div>
        <div class="llm-field">
          <label for="ig-desc">Description</label>
          <input type="text" id="ig-desc" class="input-field llm-input" value="${
    escapeHtml(g.description)
  }" placeholder="What this generator is good for">
        </div>
        <div class="llm-field">
          <label class="toggle-label">
            <input type="checkbox" id="ig-enabled" role="switch" aria-label="Enabled" ${
    g.enabled ? "checked" : ""
  }>
            <span class="toggle-slider"></span>
            <span class="toggle-text">Enabled</span>
          </label>
        </div>
        <div class="llm-field">
          <label class="toggle-label">
            <input type="checkbox" id="ig-nsfw" role="switch" aria-label="NSFW Capable" ${
    g.nsfw ? "checked" : ""
  }>
            <span class="toggle-slider"></span>
            <span class="toggle-text">NSFW Capable</span>
          </label>
        </div>
        <div class="llm-field">
          <label for="ig-provider">Provider</label>
          <select id="ig-provider" class="input-field llm-input" onchange="toggleImageGenProvider()">
            <option value="openrouter" ${
    g.provider === "openrouter" ? "selected" : ""
  }>OpenRouter</option>
            <option value="gemini" ${
    g.provider === "gemini" ? "selected" : ""
  }>Google AI Studio</option>
            <option value="venice" ${
    g.provider === "venice" ? "selected" : ""
  }>Venice AI</option>
            <option value="nanogpt" ${
    g.provider === "nanogpt" ? "selected" : ""
  }>NanoGPT</option>
            <option value="gateway" ${
    g.provider === "gateway" ? "selected" : ""
  }>Self-Hosted Gateway</option>
            <option value="novelai" ${
    g.provider === "novelai" ? "selected" : ""
  }>NovelAI</option>
            <option value="sdwebui" ${
    g.provider === "sdwebui" ? "selected" : ""
  }>SD-WebUI (A1111/Forge)</option>
            <option value="comfyui" ${
    g.provider === "comfyui" ? "selected" : ""
  }>ComfyUI</option>
            <option value="native" disabled>Native (coming soon)</option>
          </select>
        </div>

        <div id="ig-openrouter-section" style="${
    g.provider === "openrouter" ? "" : "display:none;"
  }">
          <h3 style="margin-top:var(--sp-4);font-size:var(--font-size-sm);color:var(--c-fg-muted);">OpenRouter Settings</h3>
          <div class="llm-field">
            <label for="ig-or-key">API Key</label>
            <input type="password" id="ig-or-key" class="input-field llm-input" value="${
    escapeHtml(orSettings?.apiKey || "")
  }" placeholder="sk-or-...">
          </div>
          <div class="llm-field">
            <label for="ig-or-model">Model</label>
            <input type="text" id="ig-or-model" class="input-field llm-input" value="${
    escapeHtml(orSettings?.model || "")
  }" placeholder="openai/gpt-image-2">
          </div>
          <div class="llm-field">
            <label for="ig-or-baseurl">Base URL</label>
            <input type="text" id="ig-or-baseurl" class="input-field llm-input" value="${
    escapeHtml(orSettings?.baseUrl || "")
  }" placeholder="https://openrouter.ai/api/v1 (default)">
          </div>
        </div>

        <div id="ig-gemini-section" style="${
    g.provider === "gemini" ? "" : "display:none;"
  }">
          <h3 style="margin-top:var(--sp-4);font-size:var(--font-size-sm);color:var(--c-fg-muted);">Google AI Studio Settings</h3>
          <div class="llm-field">
            <label for="ig-gemini-key">API Key</label>
            <input type="password" id="ig-gemini-key" class="input-field llm-input" value="${
    escapeHtml(g.settings.gemini?.apiKey || "")
  }" placeholder="AIza...">
          </div>
          <div class="llm-field">
            <label for="ig-gemini-model">Model</label>
            <select id="ig-gemini-model" class="input-field llm-input">
              <option value="gemini-nano-banana-3" ${
    (g.settings.gemini?.model || "") === "gemini-nano-banana-3"
      ? "selected"
      : ""
  }>gemini-nano-banana-3</option>
              <option value="gemini-3.1-flash-image-preview" ${
    (g.settings.gemini?.model || "") === "gemini-3.1-flash-image-preview"
      ? "selected"
      : ""
  }>gemini-3.1-flash-image-preview</option>
              <option value="gemini-3-pro-image-preview" ${
    (g.settings.gemini?.model || "") === "gemini-3-pro-image-preview"
      ? "selected"
      : ""
  }>gemini-3-pro-image-preview</option>
              <option value="gemini-2.5-flash-image" ${
    (g.settings.gemini?.model || "") === "gemini-2.5-flash-image"
      ? "selected"
      : ""
  }>gemini-2.5-flash-image</option>
            </select>
          </div>
          <p class="settings-note">Size and aspect ratio are decided per-generation by the entity based on context.</p>
        </div>

        <div id="ig-venice-section" style="${
    g.provider === "venice" ? "" : "display:none;"
  }">
          <h3 style="margin-top:var(--sp-4);font-size:var(--font-size-sm);color:var(--c-fg-muted);">Venice AI Settings</h3>
          <div class="llm-field">
            <label for="ig-venice-key">API Key</label>
            <input type="password" id="ig-venice-key" class="input-field llm-input" value="${
    escapeHtml(veniceSettings?.apiKey || "")
  }" placeholder="Bearer token from venice.ai">
          </div>
          <div class="llm-field">
            <label for="ig-venice-model">Model</label>
            <input type="text" id="ig-venice-model" class="input-field llm-input" value="${
    escapeHtml(veniceSettings?.model || "")
  }" placeholder="e.g. venice-sd35, grok-imagine-image, nano-banana-pro">
          </div>
          <div class="llm-field">
            <label for="ig-venice-baseurl">Base URL</label>
            <input type="text" id="ig-venice-baseurl" class="input-field llm-input" value="${
    escapeHtml(veniceSettings?.baseUrl || "")
  }" placeholder="https://api.venice.ai/api/v1 (default)">
          </div>
          <p class="settings-note">Venice does not currently support image anchors (inpaint was deprecated May 2025). Anchor-using requests will be processed as text-to-image only.</p>
        </div>

        <div id="ig-nanogpt-section" style="${
    g.provider === "nanogpt" ? "" : "display:none;"
  }">
          <h3 style="margin-top:var(--sp-4);font-size:var(--font-size-sm);color:var(--c-fg-muted);">NanoGPT Settings</h3>
          <div class="llm-field">
            <label for="ig-nanogpt-key">API Key</label>
            <input type="password" id="ig-nanogpt-key" class="input-field llm-input" value="${
    escapeHtml(nanogptSettings?.apiKey || "")
  }" placeholder="API key from nano-gpt.com">
          </div>
          <div class="llm-field">
            <label for="ig-nanogpt-model">Model</label>
            <input type="text" id="ig-nanogpt-model" class="input-field llm-input" value="${
    escapeHtml(nanogptSettings?.model || "")
  }" placeholder="e.g. flux-kontext, gpt-4o-image, gpt-image-1">
          </div>
          <div class="llm-field">
            <label for="ig-nanogpt-baseurl">Base URL</label>
            <input type="text" id="ig-nanogpt-baseurl" class="input-field llm-input" value="${
    escapeHtml(nanogptSettings?.baseUrl || "")
  }" placeholder="https://nano-gpt.com/v1 (default)">
          </div>
          <p class="settings-note">Multi-image anchor support depends on the model (e.g. flux-kontext, gpt-4o-image, gpt-image-1 accept multiple; others accept one).</p>
        </div>

        <div id="ig-gateway-section" style="${
    g.provider === "gateway" ? "" : "display:none;"
  }">
          <h3 style="margin-top:var(--sp-4);font-size:var(--font-size-sm);color:var(--c-fg-muted);">Self-Hosted Gateway Settings</h3>
          <div class="llm-field">
            <label for="ig-gateway-baseurl">Gateway Base URL</label>
            <input type="text" id="ig-gateway-baseurl" class="input-field llm-input" value="${
    escapeHtml(gatewaySettings?.baseUrl || "")
  }" placeholder="https://gateway.example.com (no path)">
          </div>
          <div class="llm-field">
            <label for="ig-gateway-key">API Key</label>
            <input type="password" id="ig-gateway-key" class="input-field llm-input" value="${
    escapeHtml(gatewaySettings?.apiKey || "")
  }" placeholder="Bearer key">
          </div>
          <div class="llm-field">
            <label for="ig-gateway-path">API Route Path</label>
            <input type="text" id="ig-gateway-path" class="input-field llm-input" value="${
    escapeHtml(gatewaySettings?.modelPath || "")
  }" placeholder="/v1/images/generations (default)">
          </div>
          <div class="llm-field">
            <label for="ig-gateway-model">Model</label>
            <input type="text" id="ig-gateway-model" class="input-field llm-input" value="${
    escapeHtml(gatewaySettings?.model || "")
  }" placeholder="optional — omitted if the gateway assumes a default">
          </div>
          <div class="llm-field">
            <label class="toggle-label">
              <input type="checkbox" id="ig-gateway-negprompt" role="switch" aria-label="Accepts negative prompts" ${
    gatewaySettings?.acceptsNegativePrompt ? "checked" : ""
  }>
              <span class="toggle-slider"></span>
              <span class="toggle-text">Accepts negative prompts</span>
            </label>
            <span class="llm-field-hint">Enable only if the gateway runs with guidance (CFG above 1); guidance-free deployments reject negative prompts.</span>
          </div>
          <p class="settings-note">For gateways exposing an OpenAI-compatible image generation endpoint with bearer auth.</p>
        </div>

        <div id="ig-novelai-section" style="${
    g.provider === "novelai" ? "" : "display:none;"
  }">
          <h3 style="margin-top:var(--sp-4);font-size:var(--font-size-sm);color:var(--c-fg-muted);">NovelAI Settings</h3>
          <div class="llm-field">
            <label for="ig-novelai-key">API Key</label>
            <input type="password" id="ig-novelai-key" class="input-field llm-input" value="${
    escapeHtml(novelaiSettings?.apiKey || "")
  }" placeholder="Persistent API token (pst-...) from novelai.net">
          </div>
          <div class="llm-field">
            <label for="ig-novelai-model">Model</label>
            <input type="text" id="ig-novelai-model" class="input-field llm-input" value="${
    escapeHtml(novelaiSettings?.model || "")
  }" placeholder="nai-diffusion-4-5-full (default)">
          </div>
          <div class="llm-field">
            <label for="ig-novelai-baseurl">Base URL</label>
            <input type="text" id="ig-novelai-baseurl" class="input-field llm-input" value="${
    escapeHtml(novelaiSettings?.baseUrl || "")
  }" placeholder="https://image.novelai.net (default)">
          </div>
          <p class="settings-note">Text-to-image only — image anchors are ignored. The generator's NSFW toggle picks NovelAI's undesired-content preset (safe uses the Heavy preset).</p>
        </div>

        <div id="ig-sdwebui-section" style="${
    g.provider === "sdwebui" ? "" : "display:none;"
  }">
          <h3 style="margin-top:var(--sp-4);font-size:var(--font-size-sm);color:var(--c-fg-muted);">SD-WebUI Settings</h3>
          <div class="llm-field">
            <label for="ig-sdwebui-baseurl">Base URL</label>
            <input type="text" id="ig-sdwebui-baseurl" class="input-field llm-input" value="${
    escapeHtml(sdwebuiSettings?.baseUrl || "")
  }" placeholder="http://127.0.0.1:7860">
          </div>
          <div class="llm-field">
            <label for="ig-sdwebui-model">Checkpoint (optional)</label>
            <input type="text" id="ig-sdwebui-model" class="input-field llm-input" value="${
    escapeHtml(sdwebuiSettings?.model || "")
  }" placeholder="Empty = the server's selected checkpoint">
          </div>
          <div class="llm-field">
            <label for="ig-sdwebui-key">API Key (optional)</label>
            <input type="password" id="ig-sdwebui-key" class="input-field llm-input" value="${
    escapeHtml(sdwebuiSettings?.apiKey || "")
  }" placeholder="Only when launched with --api-auth">
          </div>
          <p class="settings-note">For local AUTOMATIC1111 / Forge / reForge installs (launch with --api). Text-to-image only — image anchors are ignored.</p>
        </div>

        <div id="ig-comfyui-section" style="${
    g.provider === "comfyui" ? "" : "display:none;"
  }">
          <h3 style="margin-top:var(--sp-4);font-size:var(--font-size-sm);color:var(--c-fg-muted);">ComfyUI Settings</h3>
          <div class="llm-field">
            <label for="ig-comfyui-baseurl">Base URL</label>
            <input type="text" id="ig-comfyui-baseurl" class="input-field llm-input" value="${
    escapeHtml(comfyuiSettings?.baseUrl || comfyuiSettings?.serverUrl || "")
  }" placeholder="http://127.0.0.1:8188">
          </div>
          <div class="llm-field">
            <label for="ig-comfyui-checkpoint">Checkpoint</label>
            <input type="text" id="ig-comfyui-checkpoint" class="input-field llm-input" value="${
    escapeHtml(comfyuiSettings?.checkpoint || "")
  }" placeholder="Checkpoint filename exactly as ComfyUI lists it">
          </div>
          <div class="llm-field">
            <label for="ig-comfyui-key">API Key (optional)</label>
            <input type="password" id="ig-comfyui-key" class="input-field llm-input" value="${
    escapeHtml(comfyuiSettings?.apiKey || "")
  }" placeholder="Only if a proxy adds bearer auth">
          </div>
          <div class="llm-field">
            <label for="ig-comfyui-workflow">Custom workflow JSON (optional)</label>
            <textarea id="ig-comfyui-workflow" class="input-field llm-input" rows="6" style="font-family:var(--font-mono);font-size:0.75rem;" placeholder='Paste a ComfyUI "Save (API Format)" export to run your own pipeline instead of the built-in one. Put placeholders where the parts Psycheros controls go: {{prompt}}, {{negative_prompt}}, {{width}}, {{height}}, {{steps}}, {{seed}} (numeric ones in quotes). Include {{seed}} or every generation replays the same result.'>${
    escapeHtml(comfyuiSettings?.workflow || "")
  }</textarea>
          </div>
          <p class="settings-note">Without a custom workflow, a standard text-to-image workflow runs against the named checkpoint (built-in node types only). Text-to-image only either way.</p>
        </div>

        <div class="llm-field" style="display:flex;gap:var(--sp-3);margin-top:var(--sp-4);">
          <button class="btn btn--primary" onclick="saveImageGenSlot('${
    escapeHtml(id)
  }', ${isNew})">Save</button>
          <button class="btn" id="ig-test-btn" onclick="testImageGenConnection('${
    escapeHtml(id)
  }')">Test</button>
          ${
    !isNew
      ? `<button class="btn btn--danger" onclick="deleteImageGenSlot('${
        escapeHtml(id)
      }')">Delete</button>`
      : ""
  }
        </div>
        <div id="ig-test-status" style="display:none;margin-top:var(--sp-3);">
          <div id="ig-test-status-text" class="settings-note"></div>
          <img id="ig-test-preview" alt="Test generation result" style="display:none;max-width:160px;margin-top:var(--sp-2);border-radius:6px;">
        </div>
      </div>
    </section>

  </div>

<script>
function toggleImageGenProvider() {
  const provider = document.getElementById('ig-provider').value;
  document.getElementById('ig-openrouter-section').style.display = provider === 'openrouter' ? '' : 'none';
  document.getElementById('ig-gemini-section').style.display = provider === 'gemini' ? '' : 'none';
  document.getElementById('ig-venice-section').style.display = provider === 'venice' ? '' : 'none';
  document.getElementById('ig-nanogpt-section').style.display = provider === 'nanogpt' ? '' : 'none';
  document.getElementById('ig-gateway-section').style.display = provider === 'gateway' ? '' : 'none';
  document.getElementById('ig-novelai-section').style.display = provider === 'novelai' ? '' : 'none';
  document.getElementById('ig-sdwebui-section').style.display = provider === 'sdwebui' ? '' : 'none';
  document.getElementById('ig-comfyui-section').style.display = provider === 'comfyui' ? '' : 'none';
}

async function saveImageGenSlot(id, isNew) {
  const provider = document.getElementById('ig-provider').value;
  const generator = {
    id,
    name: document.getElementById('ig-name').value,
    description: document.getElementById('ig-desc').value,
    enabled: document.getElementById('ig-enabled').checked,
    nsfw: document.getElementById('ig-nsfw').checked,
    provider: provider,
    settings: {
      params: { width: 1024, height: 1024, steps: 30, negative_prompt: '' }
    }
  };
  if (provider === 'openrouter') {
    generator.settings.openrouter = {
      apiKey: document.getElementById('ig-or-key').value,
      model: document.getElementById('ig-or-model').value,
      baseUrl: document.getElementById('ig-or-baseurl').value,
    };
  }
  if (provider === 'gemini') {
    generator.settings.gemini = {
      apiKey: document.getElementById('ig-gemini-key').value,
      model: document.getElementById('ig-gemini-model').value,
    };
  }
  if (provider === 'venice') {
    generator.settings.venice = {
      apiKey: document.getElementById('ig-venice-key').value,
      model: document.getElementById('ig-venice-model').value,
      baseUrl: document.getElementById('ig-venice-baseurl').value,
    };
  }
  if (provider === 'nanogpt') {
    generator.settings.nanogpt = {
      apiKey: document.getElementById('ig-nanogpt-key').value,
      model: document.getElementById('ig-nanogpt-model').value,
      baseUrl: document.getElementById('ig-nanogpt-baseurl').value,
    };
  }
  if (provider === 'gateway') {
    generator.settings.gateway = {
      baseUrl: document.getElementById('ig-gateway-baseurl').value,
      apiKey: document.getElementById('ig-gateway-key').value,
      modelPath: document.getElementById('ig-gateway-path').value || undefined,
      model: document.getElementById('ig-gateway-model').value || undefined,
      acceptsNegativePrompt: document.getElementById('ig-gateway-negprompt').checked,
    };
  }
  if (provider === 'novelai') {
    generator.settings.novelai = {
      apiKey: document.getElementById('ig-novelai-key').value,
      model: document.getElementById('ig-novelai-model').value,
      baseUrl: document.getElementById('ig-novelai-baseurl').value || undefined,
    };
  }
  if (provider === 'sdwebui') {
    generator.settings.sdwebui = {
      baseUrl: document.getElementById('ig-sdwebui-baseurl').value,
      model: document.getElementById('ig-sdwebui-model').value || undefined,
      apiKey: document.getElementById('ig-sdwebui-key').value || undefined,
    };
  }
  if (provider === 'comfyui') {
    generator.settings.comfyui = {
      baseUrl: document.getElementById('ig-comfyui-baseurl').value,
      checkpoint: document.getElementById('ig-comfyui-checkpoint').value,
      workflow: document.getElementById('ig-comfyui-workflow').value.trim() || undefined,
      apiKey: document.getElementById('ig-comfyui-key').value || undefined,
    };
  }

  await fetch('/api/image-gen-settings/slot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ generator }) });
  htmx.ajax('GET', '/fragments/settings/vision', '#chat');
}

async function deleteImageGenSlot(id) {
  if (!confirm('Delete this generator?')) return;
  await fetch('/api/image-gen-settings/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
  htmx.ajax('GET', '/fragments/settings/vision', '#chat');
}
</script>
</div>`;
}

/**
 * Render anchor images management page.
 */

// =============================================================================
// Discord Gateway UI Templates
// =============================================================================

interface DiscordHubData {
  connected: boolean;
  botUsername: string | null;
  guildCount: number;
  guilds: Array<
    {
      id: string;
      name: string;
      memberCount: number;
      channels: Array<{ id: string; name: string }>;
    }
  >;
  conversations: Conversation[];
  gatewayConfig?:
    | import("../llm/discord-settings.ts").DiscordGatewayConfig
    | null;
}

export function renderDiscordHub(data: DiscordHubData): string {
  const statusClass = data.connected
    ? "status-connected"
    : "status-disconnected";
  const statusText = data.connected ? "Connected" : "Disconnected";
  const servers = data.gatewayConfig?.servers ?? [];

  // Split conversations: DMs (no sourceServerId) vs server channels
  const dmConversations = data.conversations.filter((c) => !c.sourceServerId);
  const channelConversations = data.conversations.filter((c) =>
    !!c.sourceServerId
  );

  const renderConversationItem = (c: typeof data.conversations[0]) => `
    <a class="discord-conversation-item"
       hx-get="/fragments/discord/channel/${c.sourceChannelId}"
       hx-target="#chat"
       hx-swap="innerHTML">
      <span class="discord-conv-title">${
    escapeHtml(c.title || "Untitled")
  }</span>
      <span class="discord-conv-time">${
    new Date(c.updatedAt).toLocaleString()
  }</span>
    </a>`;

  const conversationsHtml = data.conversations.length > 0
    ? `
    <div class="discord-section">
      <h3 class="discord-section-title">Active Conversations</h3>
      <div class="discord-conversation-list">
        ${
      dmConversations.length > 0
        ? dmConversations.map(renderConversationItem).join("")
        : ""
    }
        ${
      channelConversations.length > 0
        ? channelConversations.map(renderConversationItem).join("")
        : ""
    }
        ${
      data.conversations.length === 0
        ? '<p class="empty-text">No conversations yet.</p>'
        : ""
    }
      </div>
    </div>
  `
    : "";

  return `<div class="settings-view">
  <div class="settings-header">
    <button class="settings-back-btn"
      onclick="Psycheros.goBack()">&larr; Back</button>
    <h2 class="settings-title">Discord</h2>
    <div class="discord-connection-status ${statusClass}">
      <span class="discord-status-indicator"></span>
      <span>${statusText}</span>
    </div>
  </div>

  <div class="discord-hub-content">
    ${
    data.connected
      ? `
      <div class="discord-info-bar">
        <span>Logged in as <strong>${
        escapeHtml(data.botUsername || "Unknown")
      }</strong></span>
        <span>${data.guildCount} server(s) connected</span>
      </div>

      ${conversationsHtml}

      <div class="discord-section">
        <h3 class="discord-section-title">Servers & Channels</h3>
        <div id="discord-channel-picker" data-config='${
        escapeHtml(JSON.stringify(servers))
      }'>
          <p class="settings-note" style="color:var(--c-muted);">Loading servers...</p>
        </div>
      </div>

      <div class="discord-actions">
        <button class="btn btn--primary" id="discord-hub-save" onclick="saveDiscordHubChannels()">Save Channel Config</button>
        <button class="btn btn--secondary"
          hx-get="/fragments/settings/connections/discord"
          hx-target="#chat"
          hx-swap="innerHTML">Settings</button>
      </div>
      <div id="discord-hub-status" class="llm-status" style="display:none;"></div>
    `
      : `
      <div class="discord-info-bar">
        <span>Not connected. Enable Gateway in Settings to connect.</span>
      </div>
      <div class="discord-actions">
        <button class="btn btn--secondary"
          hx-get="/fragments/settings/connections/discord"
          hx-target="#chat"
          hx-swap="innerHTML">Settings</button>
      </div>
    `
  }
  </div>
</div>

<script>
// Channel picker: loads servers/channels from the gateway API.
// The abort controller is a window property, not a top-level let: this script
// runs again on every render of the hub (a second let of the same name
// throws), and a load under way must stay abortable across renders.
async function loadDiscordChannelPicker() {
  const picker = document.getElementById('discord-channel-picker');
  if (!picker) return;

  if (window._discordPickerAbort) window._discordPickerAbort.abort();
  window._discordPickerAbort = new AbortController();

  const existingConfig = JSON.parse(picker.dataset.config || '[]');
  const configuredChannels = new Map();
  existingConfig.forEach(s => {
    (s.channels || []).forEach(c => {
      configuredChannels.set(c.channelId, { mode: c.mode, instructions: c.instructions });
    });
  });

  try {
    const loadingTimeout = setTimeout(() => {
      if (document.getElementById('discord-channel-picker')?.querySelector('.settings-note')) {
        picker.innerHTML = '<p class="settings-note" style="color:var(--c-muted);">Server list is taking longer than expected. <a href="javascript:void(0)" onclick="loadDiscordChannelPicker()">Retry</a></p>';
      }
    }, 10000);

    const resp = await fetch('/api/discord/status', { signal: window._discordPickerAbort.signal });
    clearTimeout(loadingTimeout);
    const data = await resp.json();

    if (!data.connected || !data.guilds || data.guilds.length === 0) {
      picker.innerHTML = '<p class="settings-note" style="color:var(--c-muted);">Connect the gateway and invite the bot to a server to see available channels here. <a href="javascript:void(0)" onclick="loadDiscordChannelPicker()">Refresh</a></p>';
      return;
    }

    let html = '';
    data.guilds.forEach(guild => {
      const textChannels = (guild.channels || []).filter(ch => true);
      if (textChannels.length === 0) return;

      html += '<div class="discord-picker-guild" data-guild-id="' + guild.id + '" data-guild-name="' + guild.name + '">';
      html += '<div class="discord-picker-guild-header">';
      html += '<span class="discord-picker-guild-name">' + guild.name + '</span>';
      html += '<span class="discord-picker-guild-meta">' + textChannels.length + ' channel(s)</span>';
      html += '<a class="discord-picker-select-all" onclick="toggleGuildAll(this)" href="javascript:void(0)">select all</a>';
      html += '</div>';
      html += '<div class="discord-picker-channels">';
      textChannels.forEach(ch => {
        const cfg = configuredChannels.get(ch.id);
        const checked = !!cfg;
        const mode = cfg?.mode || 'strict';
        const instr = cfg?.instructions || '';
        html += '<div class="discord-picker-channel">';
        html += '<label class="toggle-label" style="gap:var(--sp-2);flex-shrink:0;">';
        html += '<input type="checkbox" class="discord-picker-channel-check" ' + (checked ? 'checked' : '') + ' data-channel-id="' + ch.id + '" data-channel-name="' + ch.name + '">';
        html += '<span class="toggle-slider"></span>';
        html += '</label>';
        html += '<a class="discord-picker-channel-name" href="javascript:void(0)" onclick="loadDiscordChannel(\\'' + ch.id + '\\')"># ' + ch.name + '</a>';
        html += '<select class="settings-input discord-picker-mode" style="flex:0 0 100px;">';
        html += '<option value="active"' + (mode === 'active' ? ' selected' : '') + '>Active</option>';
        html += '<option value="lurk"' + (mode === 'lurk' ? ' selected' : '') + '>Lurk</option>';
        html += '<option value="strict"' + (mode === 'strict' ? ' selected' : '') + '>Strict</option>';
        html += '</select>';
        html += '<input type="text" class="settings-input discord-picker-instructions" placeholder="Instructions" value="' + instr.replace(/"/g, '&quot;') + '" style="flex:1;min-width:0;">';
        html += '</div>';
      });
      html += '</div></div>';
    });

    if (!html) {
      html = '<p class="settings-note" style="color:var(--c-muted);">No text channels found. The bot may not have access to any channels.</p>';
    }

    picker.innerHTML = html;
  } catch (e) {
    if (e.name === 'AbortError') return;
    picker.innerHTML = '<p class="settings-note" style="color:var(--c-muted);">Could not load servers: ' + e.message + ' <a href="javascript:void(0)" onclick="loadDiscordChannelPicker()">Retry</a></p>';
  }
}

function toggleGuildAll(link) {
  const card = link.closest('.discord-picker-guild');
  const checks = card.querySelectorAll('.discord-picker-channel-check');
  const allChecked = [...checks].every(c => c.checked);
  checks.forEach(ch => { ch.checked = !allChecked; });
  link.textContent = allChecked ? 'select all' : 'deselect all';
}

function collectDiscordServers() {
  const servers = [];
  document.querySelectorAll('#discord-channel-picker .discord-picker-guild').forEach(guildCard => {
    const channels = [];
    guildCard.querySelectorAll('.discord-picker-channel').forEach(chRow => {
      const check = chRow.querySelector('.discord-picker-channel-check');
      if (!check.checked) return;
      channels.push({
        channelId: check.dataset.channelId,
        mode: chRow.querySelector('.discord-picker-mode').value,
        instructions: chRow.querySelector('.discord-picker-instructions').value.trim(),
      });
    });
    if (channels.length > 0) {
      servers.push({
        serverId: guildCard.dataset.guildId,
        serverName: guildCard.dataset.guildName,
        channels,
      });
    }
  });
  return servers;
}

function showHubStatus(type, message) {
  const el = document.getElementById('discord-hub-status');
  if (!el) return;
  el.style.display = 'block';
  el.className = 'llm-status ' + type;
  el.textContent = message;
}

async function saveDiscordHubChannels() {
  const btn = document.getElementById('discord-hub-save');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
  showHubStatus('loading', 'Saving channel configuration...');
  try {
    const servers = collectDiscordServers();
    const resp = await fetch('/api/discord/gateway-config');
    const config = await resp.json();
    config.servers = servers;
    await fetch('/api/discord/gateway-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    showHubStatus('success', 'Channel configuration saved.');
  } catch (e) {
    showHubStatus('error', 'Failed to save: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Save Channel Config'; }
  }
}

function loadDiscordChannel(channelId) {
  const chat = document.getElementById('chat');
  if (!chat) return;
  chat.innerHTML = '';
  fetch('/fragments/discord/channel/' + channelId)
    .then(r => r.text())
    .then(h => {
      chat.innerHTML = h;
      Psycheros.autoScrollReinit?.();
      requestAnimationFrame(() => Psycheros.autoScrollJump?.());
    });
}

loadDiscordChannelPicker();

fetch('/api/discord/status').then(r => r.json()).then(data => {
  const dot = document.getElementById('discord-status-dot');
  if (dot) {
    dot.className = 'discord-status-dot ' + (data.connected ? 'discord-dot-connected' : 'discord-dot-disconnected');
  }
}).catch(() => {});
</script>`;
}

function formatDiscordMessageContent(content: string): string {
  // Strip ::react and ::reply directives (can appear anywhere in text)
  const clean = content
    .replace(/::react\s+\d+\s+:\S+:/g, "")
    .replace(/::reply\s+\d+/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // Highlight <@userId> mentions
  const withMentions = clean.replace(
    /&lt;@(\d+)&gt;/g,
    '<span class="discord-mention">@$1</span>',
  );
  return withMentions;
}

export function renderDiscordChannelView(
  conversation: Conversation | null,
  messages: Message[],
  entityName?: string,
  channelMode?: string,
  realChannelName?: string,
): string {
  const convId = conversation?.id || "";
  const title = conversation?.title || "Discord Channel";
  const serverName = conversation?.sourceServerName;
  const channelId = conversation?.sourceChannelId;
  // Prefer real name from gateway cache; fall back to stored name; ignore if it's just the ID
  const channelName = realChannelName ||
    (conversation?.sourceChannelName &&
        /^\d+$/.test(conversation.sourceChannelName)
      ? undefined
      : conversation?.sourceChannelName);

  const messageHtml = messages.map((msg) => {
    const isUser = msg.role === "user";
    const isSystem = msg.role === "system";
    const isDivider = isSystem &&
      msg.content.includes(
        "Messages above this line are not in the entity's context window.",
      );

    if (isDivider) {
      const dividerTime = msg.content.replace(/^Context cleared at /, "")
        .replace(/\. Messages above.*/, "");
      return `<div class="discord-context-divider">
        <div class="discord-context-divider-line"></div>
        <span class="discord-context-divider-text">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>
          Context cleared &middot; ${escapeHtml(dividerTime)}
        </span>
        <div class="discord-context-divider-line"></div>
      </div>`;
    }

    const isTool = msg.role === "tool";

    // Tool results: compact inline card
    if (isTool) {
      const isError = msg.content.startsWith("Discord API error") ||
        msg.content.startsWith("Error");
      return `<div class="discord-message discord-msg-tool" data-message-id="${
        escapeHtml(msg.id)
      }" data-conversation-id="${escapeHtml(convId)}">
        <div class="discord-msg-header">
          <span class="discord-msg-role">Tool result</span>
        </div>
        <div class="discord-msg-content discord-tool-result${
        isError ? " discord-tool-result--error" : ""
      }">${escapeHtml(msg.content)}</div>
      </div>`;
    }

    const className = isSystem
      ? "discord-msg-system"
      : isUser
      ? "discord-msg-user"
      : "discord-msg-entity";
    const timeStr = new Date(msg.createdAt).toLocaleTimeString([], {
      timeZone: getDisplayTZ(),
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
    const editedIndicator = msg.editedAt
      ? `<span class="msg-edited-indicator">(edited)</span>`
      : "";
    const actionButtons = !isSystem
      ? renderMessageActionButtons(msg.id, "discord-msg")
      : "";

    // For entity messages, render thinking + tool calls + content
    let contentHtml = "";
    if (!isUser && !isSystem) {
      if (msg.reasoningContent) {
        contentHtml += renderThinkingSection(msg.reasoningContent);
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          contentHtml += renderToolCard(tc);
        }
      }
      if (msg.content) {
        contentHtml += `<div class="discord-msg-text" data-raw-content="${
          escapeHtml(msg.content)
        }">${formatDiscordMessageContent(msg.content)}</div>`;
      }
    } else {
      contentHtml = `<div class="discord-msg-text" data-raw-content="${
        escapeHtml(msg.content)
      }">${formatDiscordMessageContent(msg.content)}</div>`;
    }

    return `<div class="discord-message ${className}" data-message-id="${
      escapeHtml(msg.id)
    }" data-conversation-id="${escapeHtml(convId)}">
      <div class="discord-msg-header">
        <span class="discord-msg-role">${
      isUser ? "Discord" : escapeHtml(entityName || "Entity")
    }</span>
        <span class="discord-msg-time">${timeStr}</span>
        ${editedIndicator}
        ${actionButtons}
      </div>
      <div class="discord-msg-content">${contentHtml}</div>
    </div>`;
  }).join("");

  const headerTitle = serverName ? escapeHtml(serverName) : escapeHtml(title);
  const headerSubtitle = `<span class="discord-channel-subtitle">#${
    escapeHtml(channelName || channelId || "")
  }</span>`;
  const channelIdMeta = channelId
    ? `<span class="discord-channel-id">&middot; ${
      escapeHtml(channelId)
    }</span>`
    : "";
  const modeBadge = channelMode
    ? `<span class="discord-mode-badge discord-mode-badge--${channelMode}">${channelMode}</span>`
    : "";

  return `<div class="settings-view discord-channel-view" data-conversation-id="${
    escapeHtml(convId)
  }" data-channel-id="${escapeHtml(channelId || "")}">
  <div class="discord-channel-header">
    <div class="discord-channel-header-left">
      <button class="settings-back-btn"
        hx-get="/fragments/discord"
        hx-target="#chat"
        hx-swap="innerHTML">&larr; Back</button>
      <div class="discord-channel-header-info">
        <h2 class="settings-title">${headerTitle}</h2>
        <div class="discord-channel-header-meta">
          ${headerSubtitle}
          ${channelIdMeta}
          ${modeBadge}
        </div>
      </div>
    </div>
    <div class="discord-channel-header-actions">
      ${
    convId
      ? `<button class="discord-header-btn" onclick="Psycheros.toggleContextViewer()" title="View LLM Context">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="16 18 22 12 16 6"/>
          <polyline points="8 6 2 12 8 18"/>
        </svg>
      </button>`
      : ""
  }
      ${
    convId
      ? `<button class="discord-header-btn discord-header-btn-danger" onclick="clearDiscordContext('${
        escapeHtml(convId)
      }')" title="Clear context">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="3 6 5 6 21 6"/>
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
        </svg>
      </button>`
      : ""
  }
    </div>
  </div>
  <div class="discord-channel-messages" id="messages">
    ${messageHtml || '<p class="empty-text">No messages yet.</p>'}
  </div>
</div>
<script>
function clearDiscordContext(convId) {
  if (!confirm('Clear the entity\\'s context for this channel? Message history will remain visible but the entity will only see messages after this point.')) return;
  fetch('/api/conversations/' + convId + '/clear-context', { method: 'POST' })
    .then(r => r.json())
    .then(data => {
      if (data.success) {
        const channelId = document.querySelector('.discord-channel-view')?.dataset.channelId;
        if (channelId) {
          htmx.ajax('GET', '/fragments/discord/channel/' + channelId, { target: '#chat' });
        }
      } else {
        showToast(data.error || 'Failed to clear context');
      }
    })
    .catch(() => showToast('Failed to clear context'));
}
</script>`;
}

// =============================================================================
// Voice Settings Template
// =============================================================================

/**
 * Convert a stored PTT key binding into a human-readable label.
 * "Space" → "Space", "KeyV" → "V", "Mouse3" → "Mouse Back",
 * "MediaPlayPause" → "Play/Pause", etc.
 */
function formatPTTKey(key: string): string {
  if (key.startsWith("Key")) return key.slice(3);
  if (key.startsWith("Digit")) return key.slice(5);
  if (key.startsWith("Mouse")) {
    const btn = parseInt(key.slice(5));
    const labels = ["Left", "Middle", "Right", "Back", "Forward"];
    return "Mouse " + (labels[btn] ?? btn);
  }
  if (key.startsWith("MediaSession:")) {
    const action = key.slice("MediaSession:".length);
    const labels: Record<string, string> = {
      "play": "Play (toggle)",
      "pause": "Pause (toggle)",
      "previoustrack": "Prev Track (toggle)",
      "nexttrack": "Next Track (toggle)",
      "stop": "Stop (toggle)",
    };
    return labels[action] ?? action + " (toggle)";
  }
  const mediaLabels: Record<string, string> = {
    "MediaPlayPause": "Play/Pause",
    "MediaTrackNext": "Next Track",
    "MediaTrackPrevious": "Prev Track",
    "MediaStop": "Stop",
  };
  return mediaLabels[key] ?? key;
}

// =============================================================================
// Audio Settings — Profiles / Calls / Clips
// =============================================================================

export type AudioSettingsTab = "profiles" | "calls" | "clips";

const AUDIO_TABS: Array<{ id: AudioSettingsTab; label: string }> = [
  { id: "profiles", label: "Profiles" },
  { id: "calls", label: "Calls" },
  { id: "clips", label: "Clips" },
];

/** What the Audio page needs: the (masked) settings, the tab to show, and
 * what only the Clips tab reads. */
export interface AudioSettingsPageView {
  settings: VoiceSettings;
  tab: AudioSettingsTab;
  captioners: Array<{ id: string; name: string }>;
  clips: {
    audio: AudioSettings;
    usage: { clips: number; uploads: number; bytes: number };
    mainModelTakesAudio: boolean;
    mainModelName: string;
    /** The audio_clip tool's own switch, as Settings > Tools holds it. */
    clipTool: boolean;
  };
}

const KEY_EYE_SVG =
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;

function renderAudioTabs(active: AudioSettingsTab): string {
  return `<div class="settings-tabs">
    ${
    AUDIO_TABS.map((tab) =>
      `<button class="settings-tab${
        tab.id === active ? " active" : ""
      }" hx-get="/fragments/settings/voice/${tab.id}" hx-target="#settings-content" hx-swap="innerHTML" id="audiotab-${tab.id}">${tab.label}</button>`
    ).join("")
  }
  </div>`;
}

/** The tab bar's active state, swapped in place when a tab loads. */
function renderAudioTabActiveState(active: AudioSettingsTab): string {
  return AUDIO_TABS.map((tab) =>
    `<button class="settings-tab${
      tab.id === active ? " active" : ""
    }" hx-get="/fragments/settings/voice/${tab.id}" hx-target="#settings-content" hx-swap="innerHTML" hx-swap-oob="true" id="audiotab-${tab.id}">${tab.label}</button>`
  ).join("");
}

/** One line on a listening card and in the dropdowns: the service, what it
 * returns, where it works, and whether it is set up. */
function listeningAbility(profile: SttProfile): string {
  const info = LISTENING_PROVIDERS[profile.provider];
  const where = info.calls
    ? (listeningHearsClips(profile) ? "calls and clips" : "calls only")
    : "clips only";
  // A service named after its provider does not say it twice.
  const service = profile.name === info.label ? "" : `${info.label} · `;
  return `${service}${
    listeningWordsOnly(profile) ? "words only" : "words and how it sounded"
  } · ${where}${listeningConfigured(profile) ? "" : " · not set up yet"}`;
}

function audioAddCard(href: string, title: string, desc: string): string {
  return `
    <button class="settings-hub-card settings-hub-card-add" hx-get="${href}" hx-target="#chat" hx-swap="innerHTML">
      <div class="settings-hub-card-icon">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="12" y1="5" x2="12" y2="19"/>
          <line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
      </div>
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">${escapeHtml(title)}</span>
        <span class="settings-hub-card-desc">${escapeHtml(desc)}</span>
      </div>
    </button>`;
}

/** A card that opens a profile's page. One in use by a call or by clips is
 * marked with a badge. */
function audioProfileCard(
  href: string,
  title: string,
  desc: string,
  badge: string | null,
  duplicateCall: string,
): string {
  return `
    <a class="settings-hub-card${
    badge ? " settings-hub-card--active" : ""
  }" hx-get="${href}" hx-target="#chat" hx-swap="innerHTML">
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">${escapeHtml(title)}</span>
        <span class="settings-hub-card-desc">${escapeHtml(desc)}${
    badge
      ? ` <span class="badge badge--active">${escapeHtml(badge)}</span>`
      : ""
  }</span>
      </div>
      <div class="settings-hub-card-actions">
        <button type="button" class="settings-hub-card-action settings-hub-card-action--icon" title="Duplicate" aria-label="Duplicate" onclick="event.stopPropagation(); event.preventDefault(); ${duplicateCall}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
          </svg>
        </button>
      </div>
      <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="9 18 15 12 9 6"/>
      </svg>
    </a>`;
}

/** Profiles: the voices, and every service that turns sound into words. */
function renderAudioProfilesTab(view: AudioSettingsPageView): string {
  const { settings } = view;
  const callVoiceId = callVoice(settings)?.id;
  const callListeningId = callListening(settings)?.id;
  const clipListenerId = view.clips.audio.listener.kind === "listening"
    ? view.clips.audio.listener.id
    : null;

  const voices = settings.voices.map((v) =>
    audioProfileCard(
      `/fragments/settings/voice/${escapeHtml(v.id)}`,
      v.name,
      `${TTS_PROVIDERS[v.provider]}${
        ttsConfigured(v) ? "" : " · not set up yet"
      }`,
      v.id === callVoiceId ? "Speaks in calls" : null,
      `duplicateAudioProfile('voice', '${escapeHtml(v.id)}')`,
    )
  ).join("");

  const listening = settings.listening.map((p) =>
    audioProfileCard(
      `/fragments/settings/voice/listening/${escapeHtml(p.id)}`,
      p.name,
      listeningAbility(p),
      p.id === clipListenerId
        ? "Listens to clips"
        : p.id === callListeningId
        ? "Hears calls"
        : null,
      `duplicateAudioProfile('listening', '${escapeHtml(p.id)}')`,
    )
  ).join("");

  return `    <section class="theme-section">
      <h3 class="theme-section-title">Voices</h3>
      <p class="theme-section-desc">The entity's speaking voice. Each voice is one speech service, such as a text-to-speech (TTS) provider.</p>
      <div class="settings-hub-grid">
${voices}${
    audioAddCard(
      "/fragments/settings/voice/new",
      "Add a voice",
      "A speech service the entity speaks through",
    )
  }
      </div>
    </section>
    <section class="theme-section">
      <h3 class="theme-section-title">Listening</h3>
      <p class="theme-section-desc">What turns sound into words — speech-to-text (STT) services and ones that also describe how a clip sounded. The browser's own speech recognition works in calls only; the other services can listen to audio clips, and some to calls too.</p>
      <div class="settings-hub-grid">
${listening}${
    audioAddCard(
      "/fragments/settings/voice/listening/new",
      "Add a listening service",
      "A service that turns sound into words",
    )
  }
      </div>
    </section>`;
}

/** A voice's page: its speech service, how it speaks, pronunciation. */
export function renderVoiceEditPage(voice: TtsProfile | null): string {
  const p = voice;
  const id = p?.id ?? "";
  const isNew = !p;
  const tts = p ? { provider: p.provider, ...p.settings } : undefined;

  function ttsProviderOptions(): string {
    return (Object.keys(TTS_PROVIDERS) as VoiceTTSProvider[]).map((value) =>
      `<option value="${value}"${tts?.provider === value ? " selected" : ""}>${
        TTS_PROVIDERS[value]
      }</option>`
    ).join("");
  }

  function pronunciationRows(): string {
    if (!p?.pronunciation?.length) return "";
    return p.pronunciation.map((entry, idx) => `
      <div class="pronunciation-row" data-idx="${idx}">
        <input type="text" class="input-field llm-input" value="${
      escapeHtml(entry.written)
    }" placeholder="Written (e.g. Psycheros)">
        <span style="color: var(--c-fg-muted);">&rarr;</span>
        <input type="text" class="input-field llm-input" value="${
      escapeHtml(entry.spoken)
    }" placeholder="Spoken (e.g. sy-KEH-ros)">
        <button class="btn btn--ghost btn--sm" onclick="removePronunciationEntry(${idx})" title="Remove">&times;</button>
      </div>
    `).join("");
  }

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton("/fragments/settings/voice")}
      <div>
        <h1 class="settings-title">${
    isNew ? "New voice" : escapeHtml(p?.name ?? "")
  }</h1>
        <p class="settings-desc">${
    isNew
      ? "Set up the entity's speaking voice"
      : "The entity's speaking voice in calls and clips"
  }</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    <div class="llm-edit">
      <input type="hidden" id="voice-id" value="${escapeHtml(id)}">

      <section class="theme-section">
        <h3 class="theme-section-title">Voice</h3>
        <div class="llm-fields">
          <div class="llm-field">
            <label for="voice-name">Name</label>
            <input type="text" id="voice-name" class="input-field llm-input" value="${
    p ? escapeHtml(p.name) : ""
  }" placeholder="e.g. Daily Driver">
          </div>
          <div class="llm-field">
            <label for="voice-desc">Description</label>
            <input type="text" id="voice-desc" class="input-field llm-input" value="${
    p ? escapeHtml(p.description) : ""
  }" placeholder="Optional">
          </div>
        </div>
      </section>

      <!-- TTS Provider -->
      <section class="theme-section">
        <h3 class="theme-section-title">Speech service</h3>
        <div class="llm-fields">
          <div class="llm-field">
            <label for="voice-tts-provider">Provider</label>
            <select id="voice-tts-provider" class="input-field llm-input" onchange="onVoiceTTSProviderChange()">
              ${ttsProviderOptions()}
            </select>
          </div>
        </div>

        <!-- Minimax TTS fields -->
        <div id="tts-fields-minimax" class="voice-provider-fields" style="display: ${
    tts?.provider === "minimax" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="tts-minimax-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="tts-minimax-api-key" class="input-field llm-input" value="${
    tts?.provider === "minimax" ? escapeHtml(tts.minimax?.apiKey || "") : ""
  }" placeholder="Minimax API key">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('tts-minimax-api-key')" title="Show/hide key">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="llm-field">
              <label for="tts-minimax-group-id">Group ID</label>
              <input type="text" id="tts-minimax-group-id" class="input-field llm-input" value="${
    tts?.provider === "minimax" ? escapeHtml(tts.minimax?.groupId || "") : ""
  }" placeholder="Group ID">
            </div>
            <div class="llm-field">
              <label for="tts-minimax-voice-id">Voice ID</label>
              <input type="text" id="tts-minimax-voice-id" class="input-field llm-input" value="${
    tts?.provider === "minimax" ? escapeHtml(tts.minimax?.voiceId || "") : ""
  }" placeholder="Voice ID">
            </div>
            <div class="llm-field">
              <label for="tts-minimax-model">Model</label>
              <input type="text" id="tts-minimax-model" class="input-field llm-input" value="${
    tts?.provider === "minimax"
      ? escapeHtml(tts.minimax?.model || "speech-2.8-hd")
      : "speech-2.8-hd"
  }" placeholder="speech-2.8-hd">
            </div>
          </div>
        </div>

        <!-- ElevenLabs TTS fields -->
        <div id="tts-fields-elevenlabs" class="voice-provider-fields" style="display: ${
    tts?.provider === "elevenlabs" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="tts-elevenlabs-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="tts-elevenlabs-api-key" class="input-field llm-input" value="${
    tts?.provider === "elevenlabs"
      ? escapeHtml(tts.elevenlabs?.apiKey || "")
      : ""
  }" placeholder="ElevenLabs API key">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('tts-elevenlabs-api-key')" title="Show/hide key">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="llm-field">
              <label for="tts-elevenlabs-voice-id">Voice ID</label>
              <input type="text" id="tts-elevenlabs-voice-id" class="input-field llm-input" value="${
    tts?.provider === "elevenlabs"
      ? escapeHtml(tts.elevenlabs?.voiceId || "")
      : ""
  }" placeholder="Voice ID">
            </div>
            <div class="llm-field">
              <label for="tts-elevenlabs-model">Model</label>
              <input type="text" id="tts-elevenlabs-model" class="input-field llm-input" value="${
    tts?.provider === "elevenlabs"
      ? escapeHtml(tts.elevenlabs?.model || "eleven_multilingual_v2")
      : "eleven_multilingual_v2"
  }" placeholder="eleven_multilingual_v2">
            </div>
          </div>
        </div>

        <!-- OpenAI TTS fields -->
        <div id="tts-fields-openai" class="voice-provider-fields" style="display: ${
    tts?.provider === "openai" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="tts-openai-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="tts-openai-api-key" class="input-field llm-input" value="${
    tts?.provider === "openai" ? escapeHtml(tts.openai?.apiKey || "") : ""
  }" placeholder="OpenAI API key">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('tts-openai-api-key')" title="Show/hide key">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="llm-field">
              <label for="tts-openai-base-url">Base URL</label>
              <input type="text" id="tts-openai-base-url" class="input-field llm-input" value="${
    tts?.provider === "openai" ? escapeHtml(tts.openai?.baseUrl || "") : ""
  }" placeholder="https://api.openai.com/v1">
            </div>
            <div class="llm-field">
              <label for="tts-openai-model">Model</label>
              <input type="text" id="tts-openai-model" class="input-field llm-input" value="${
    tts?.provider === "openai"
      ? escapeHtml(tts.openai?.model || "tts-1")
      : "tts-1"
  }" placeholder="tts-1">
            </div>
            <div class="llm-field">
              <label for="tts-openai-voice">Voice</label>
              <input type="text" id="tts-openai-voice" class="input-field llm-input" value="${
    tts?.provider === "openai" ? escapeHtml(tts.openai?.voice || "") : ""
  }" placeholder="alloy">
            </div>
            <div class="llm-field">
              <label for="tts-openai-pcm-rate">PCM Sample Rate (Hz)</label>
              <input type="number" id="tts-openai-pcm-rate" class="input-field llm-input" min="8000" max="96000" step="100" value="${
    tts?.provider === "openai" && tts.openai?.pcmSampleRate
      ? String(tts.openai.pcmSampleRate)
      : ""
  }" placeholder="24000">
              <span class="field-hint">Only relevant when Base URL points at a non-OpenAI server: the rate it emits for raw PCM audio, in Hz. Defaults to 24000 (OpenAI's PCM rate). Wrong values cause pitch/speed errors.</span>
            </div>
          </div>
        </div>

        <!-- Custom TTS fields -->
        <div id="tts-fields-custom" class="voice-provider-fields" style="display: ${
    tts?.provider === "custom" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="tts-custom-base-url">Base URL</label>
              <input type="text" id="tts-custom-base-url" class="input-field llm-input" value="${
    tts?.provider === "custom" ? escapeHtml(tts.custom?.baseUrl || "") : ""
  }" placeholder="http://localhost:8000/v1">
              <span class="field-hint">OpenAI-compatible server URL. Psycheros calls <code>&lt;this&gt;/audio/speech</code>. Check your TTS server's startup log for the port (common defaults: 5000, 8000, 8005, 7851). Add <code>/v1</code> if the server prefixes its routes; try without if you get a 404.</span>
            </div>
            <div class="llm-field">
              <label for="tts-custom-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="tts-custom-api-key" class="input-field llm-input" value="${
    tts?.provider === "custom" ? escapeHtml(tts.custom?.apiKey || "") : ""
  }" placeholder="Optional">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('tts-custom-api-key')" title="Show/hide key">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="llm-field">
              <label for="tts-custom-model">Model</label>
              <input type="text" id="tts-custom-model" class="input-field llm-input" value="${
    tts?.provider === "custom" ? escapeHtml(tts.custom?.model || "") : ""
  }" placeholder="tts-1">
            </div>
            <div class="llm-field">
              <label for="tts-custom-voice">Voice</label>
              <input type="text" id="tts-custom-voice" class="input-field llm-input" value="${
    tts?.provider === "custom" ? escapeHtml(tts.custom?.voice || "") : ""
  }" placeholder="default">
            </div>
            <div class="llm-field">
              <label for="tts-custom-pcm-rate">PCM Sample Rate (Hz)</label>
              <input type="number" id="tts-custom-pcm-rate" class="input-field llm-input" min="8000" max="96000" step="100" value="${
    tts?.provider === "custom" && tts.custom?.pcmSampleRate
      ? String(tts.custom.pcmSampleRate)
      : ""
  }" placeholder="24000">
              <span class="field-hint">Sample rate the server emits for raw PCM audio, in Hz. Most servers use 24000 (the default). Only needed if the server streams a different rate AND omits a <code>rate=</code> hint in its response headers — wrong values cause pitch/speed errors. Ignored for WAV/MP3 responses (rate is read from the file).</span>
            </div>
          </div>
        </div>
      </section>

      <section class="theme-section">
        <h3 class="theme-section-title">How it speaks</h3>
        <div class="llm-fields">
          <div class="llm-field">
            <label for="voice-effect">Voice effects</label>
            <select id="voice-effect" class="input-field llm-input">
              <option value="none"${
    p?.voiceEffect === "none" || !p?.voiceEffect ? " selected" : ""
  }>None</option>
              <option value="comms"${
    p?.voiceEffect === "comms" ? " selected" : ""
  }>Comms &mdash; sci-fi intercom</option>
              <option value="robot"${
    p?.voiceEffect === "robot" ? " selected" : ""
  }>Robot &mdash; metallic</option>
              <option value="telephone"${
    p?.voiceEffect === "telephone" ? " selected" : ""
  }>Telephone &mdash; retro lo-fi</option>
              <option value="deep"${
    p?.voiceEffect === "deep" ? " selected" : ""
  }>Deep &mdash; commanding</option>
              <option value="cavern"${
    p?.voiceEffect === "cavern" ? " selected" : ""
  }>Cavern &mdash; distant space</option>
            </select>
            <button type="button" class="btn btn--ghost btn--sm" onclick="testVoiceEffect()" style="margin-top: var(--sp-1);">Test Effect</button>
            <span class="llm-field-hint">Adds character to TTS playback.</span>
          </div>
          <div class="llm-field">
            <label class="toggle-label">
              <input type="checkbox" id="voice-vocal-emotes" role="switch" ${
    p?.ttsVocalEmotes ? "checked" : ""
  }>
              <span class="toggle-slider"></span>
              <span class="toggle-text">Vocal emotes</span>
            </label>
            <span class="llm-field-hint">For TTS providers that perform bracket vocal emotes, short emotes like *laughs* convert to performed emote format; longer action emotes remain spoken.</span>
          </div>
          <div class="llm-field">
            <label class="toggle-label">
              <input type="checkbox" id="voice-pass-emojis" role="switch" ${
    p?.ttsPassEmojis ? "checked" : ""
  }>
              <span class="toggle-slider"></span>
              <span class="toggle-text">Pass emojis to TTS</span>
            </label>
            <span class="llm-field-hint">Emojis stripped from TTS by default, enable to allow emojis.</span>
          </div>
        </div>
      </section>

      <!-- Keep-Alive -->
      <section class="theme-section">
        <h3 class="theme-section-title">TTS Keep-Alive</h3>
        <p class="theme-section-desc">Prevents voice deletion on providers like Minimax (deletes unused voices after 7 days).</p>
        <div class="llm-fields">
          <div class="llm-field">
            <label for="voice-keep-alive-days">Keep-alive interval (days, 0 = disabled)</label>
            <input type="number" id="voice-keep-alive-days" class="input-field llm-input" value="${
    p?.ttsKeepAliveDays || 0
  }" min="0" max="30" step="1">
          </div>
          ${
    p?.lastKeepAlive
      ? `<div class="llm-field"><span style="font-size: var(--font-size-xs); color: var(--c-fg-muted);">Last keep-alive: ${
        escapeHtml(p.lastKeepAlive)
      }</span></div>`
      : ""
  }
        </div>
      </section>

      <!-- Pronunciation -->
      <section class="theme-section">
        <h3 class="theme-section-title">Pronunciation (TTS)</h3>
        <p class="theme-section-desc">Map written words to phonetic spellings so the TTS engine pronounces them correctly. Applied to LLM output before synthesis.</p>
        <div id="pronunciation-list">
          ${pronunciationRows()}
        </div>
        <button class="btn btn--ghost btn--sm" onclick="addPronunciationEntry()" style="margin-top: var(--sp-2);">+ Add Entry</button>
      </section>

      <div class="llm-actions">
        <div class="llm-actions-left">
          <button class="btn btn--primary" onclick="saveVoice()">Save voice</button>
          <button class="btn btn--ghost" onclick="testTTSConnection()" id="test-tts-btn">Test voice</button>
        </div>
        <div class="llm-actions-right">
          ${
    isNew
      ? ""
      : `<button class="btn btn--ghost" onclick="deleteVoice('${
        escapeHtml(id)
      }')" id="delete-voice-btn">Delete</button>`
  }
          <button class="btn btn--ghost" onclick="htmx.ajax('GET', '/fragments/settings/voice', { target: '#chat', swap: 'innerHTML' })">Cancel</button>
        </div>
      </div>
    </div>
  </div>
</div>`;
}

/** A listening service's page: the service and its key, the languages a
 * call can switch between, and corrections to what it hears. */
export function renderListeningEditPage(profile: SttProfile | null): string {
  const p = profile;
  const id = p?.id ?? "";
  const isNew = !p;
  const stt = p ? { provider: p.provider, ...p.settings } : undefined;

  function sttProviderOptions(): string {
    return (Object.keys(LISTENING_PROVIDERS) as VoiceSTTProvider[]).map((
      value,
    ) =>
      `<option value="${value}"${stt?.provider === value ? " selected" : ""}>${
        LISTENING_PROVIDERS[value].label
      }${
        LISTENING_PROVIDERS[value].wordsOnly
          ? ""
          : " — words and how it sounded"
      }${LISTENING_PROVIDERS[value].calls ? "" : " — clips only"}</option>`
    ).join("");
  }

  /** Inworld, Speechmatics, AssemblyAI and Gladia share one shape: a key
   * and an optional language. */
  function serviceBlock(
    provider: "inworld" | "speechmatics" | "assemblyai" | "gladia",
  ): string {
    const label = LISTENING_PROVIDERS[provider].label;
    return `
        <div id="stt-fields-${provider}" class="voice-provider-fields" style="display: ${
      stt?.provider === provider ? "block" : "none"
    }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="stt-${provider}-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="stt-${provider}-api-key" class="input-field llm-input" value="${
      stt?.provider === provider ? escapeHtml(stt[provider]?.apiKey || "") : ""
    }" placeholder="${label} API key">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('stt-${provider}-api-key')" title="Show/hide key">${KEY_EYE_SVG}</button>
              </div>
            </div>
            <div class="llm-field">
              <label for="stt-${provider}-language">Language</label>
              <input type="text" id="stt-${provider}-language" class="input-field llm-input" value="${
      stt?.provider === provider
        ? escapeHtml(stt[provider]?.language || "")
        : ""
    }" placeholder="Optional, e.g. en">
            </div>
          </div>
        </div>`;
  }

  const moreServices =
    (["inworld", "speechmatics", "assemblyai", "gladia"] as const)
      .map(serviceBlock).join("");

  function correctionRows(): string {
    if (!p?.corrections?.length) return "";
    return p.corrections.map((entry, idx) => `
      <div class="pronunciation-row stt-correction-row" data-idx="${idx}">
        <input type="text" class="input-field llm-input" value="${
      escapeHtml(entry.misheard)
    }" placeholder="Misheard (e.g. sih keh ros)">
        <span style="color: var(--c-fg-muted);">&rarr;</span>
        <input type="text" class="input-field llm-input" value="${
      escapeHtml(entry.correct)
    }" placeholder="Correct (e.g. Psycheros)">
        <button class="btn btn--ghost btn--sm" onclick="removeSTTCorrectionEntry(${idx})" title="Remove">&times;</button>
      </div>
    `).join("");
  }

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton("/fragments/settings/voice")}
      <div>
        <h1 class="settings-title">${
    isNew ? "New listening service" : escapeHtml(p?.name ?? "")
  }</h1>
        <p class="settings-desc">What turns sound into words</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    <div class="llm-edit">
      <input type="hidden" id="listening-id" value="${escapeHtml(id)}">

      <section class="theme-section">
        <h3 class="theme-section-title">Listening service</h3>
        <div class="llm-fields">
          <div class="llm-field">
            <label for="listening-name">Name</label>
            <input type="text" id="listening-name" class="input-field llm-input" value="${
    p ? escapeHtml(p.name) : ""
  }" placeholder="e.g. Deepgram">
          </div>
          <div class="llm-field">
            <label for="listening-desc">Description</label>
            <input type="text" id="listening-desc" class="input-field llm-input" value="${
    p ? escapeHtml(p.description) : ""
  }" placeholder="Optional">
          </div>
        </div>
      </section>

      <!-- STT Provider -->
      <section class="theme-section">
        <h3 class="theme-section-title">Service</h3>
        <div class="llm-fields">
          <div class="llm-field">
            <label for="voice-stt-provider">Provider</label>
            <select id="voice-stt-provider" class="input-field llm-input" onchange="onVoiceSTTProviderChange()">
              ${sttProviderOptions()}
            </select>
          </div>
          <div class="llm-field">
            <label for="voice-stt-languages">Conversation languages (optional)</label>
            <input type="text" id="voice-stt-languages" class="input-field llm-input" value="${
    escapeHtml((p?.languages ?? []).join(", "))
  }" placeholder="e.g. en, vi">
            <span class="field-hint">ISO codes, comma-separated; the first is the call's default. With two or more, the action drawer's Voice row switches languages mid-call. "auto" = let the provider detect per utterance (Whisper-family; Deepgram defaults to English).</span>
          </div>
        </div>

        <!-- Browser-native STT fields (Web Speech API) -->
        <div id="stt-fields-browser" class="voice-provider-fields" style="display: ${
    stt?.provider === "browser" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="stt-browser-language">Language</label>
              <input type="text" id="stt-browser-language" class="input-field llm-input" value="${
    stt?.provider === "browser" ? escapeHtml(stt.browser?.language || "") : ""
  }" placeholder="e.g. en-US (empty for browser default)">
              <span class="llm-field-hint">BCP-47 code (e.g. en-US). No API key needed.</span>
            </div>
          </div>
        </div>

        <!-- Deepgram STT fields -->
        <div id="stt-fields-deepgram" class="voice-provider-fields" style="display: ${
    stt?.provider === "deepgram" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="stt-deepgram-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="stt-deepgram-api-key" class="input-field llm-input" value="${
    stt?.provider === "deepgram" ? escapeHtml(stt.deepgram?.apiKey || "") : ""
  }" placeholder="Deepgram API key">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('stt-deepgram-api-key')" title="Show/hide key">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="llm-field">
              <label for="stt-deepgram-model">Model</label>
              <input type="text" id="stt-deepgram-model" class="input-field llm-input" value="${
    stt?.provider === "deepgram"
      ? escapeHtml(stt.deepgram?.model || "nova-2")
      : "nova-2"
  }" placeholder="nova-2">
            </div>
            <div class="llm-field">
              <label for="stt-deepgram-language">Language</label>
              <input type="text" id="stt-deepgram-language" class="input-field llm-input" value="${
    stt?.provider === "deepgram"
      ? escapeHtml(stt.deepgram?.language || "en")
      : "en"
  }" placeholder="en">
            </div>
          </div>
        </div>

        <!-- OpenAI STT fields -->
        <div id="stt-fields-openai" class="voice-provider-fields" style="display: ${
    stt?.provider === "openai" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="stt-openai-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="stt-openai-api-key" class="input-field llm-input" value="${
    stt?.provider === "openai" ? escapeHtml(stt.openai?.apiKey || "") : ""
  }" placeholder="OpenAI API key">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('stt-openai-api-key')" title="Show/hide key">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="llm-field">
              <label for="stt-openai-base-url">Base URL</label>
              <input type="text" id="stt-openai-base-url" class="input-field llm-input" value="${
    stt?.provider === "openai" ? escapeHtml(stt.openai?.baseUrl || "") : ""
  }" placeholder="https://api.openai.com/v1">
            </div>
            <div class="llm-field">
              <label for="stt-openai-model">Model</label>
              <input type="text" id="stt-openai-model" class="input-field llm-input" value="${
    stt?.provider === "openai"
      ? escapeHtml(stt.openai?.model || "whisper-1")
      : "whisper-1"
  }" placeholder="whisper-1">
            </div>
          </div>
        </div>

        <!-- Custom STT fields -->
        <div id="stt-fields-custom" class="voice-provider-fields" style="display: ${
    stt?.provider === "custom" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="stt-custom-endpoint">Transcription endpoint</label>
              <input type="text" id="stt-custom-endpoint" class="input-field llm-input" value="${
    stt?.provider === "custom" ? escapeHtml(stt.custom?.endpoint || "") : ""
  }" placeholder="http://localhost:8000/v1/audio/transcriptions">
              <span class="field-hint">The full address of your STT server's transcription endpoint, exactly as its documentation gives it; Psycheros calls it as written with an OpenAI-style request (an audio file and a model). Check your STT server's startup log for the port (common defaults: 5000, 8000, 8005, 7851). Many servers prefix their routes with <code>/v1</code>; try without if you get a 404.</span>
            </div>
            <div class="llm-field">
              <label for="stt-custom-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="stt-custom-api-key" class="input-field llm-input" value="${
    stt?.provider === "custom" ? escapeHtml(stt.custom?.apiKey || "") : ""
  }" placeholder="Optional">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('stt-custom-api-key')" title="Show/hide key">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
              </div>
            </div>
            <div class="llm-field">
              <label for="stt-custom-model">Model</label>
              <input type="text" id="stt-custom-model" class="input-field llm-input" value="${
    stt?.provider === "custom" ? escapeHtml(stt.custom?.model || "") : ""
  }" placeholder="whisper-small">
            </div>
            <div class="llm-field">
              <label for="stt-custom-language">Language</label>
              <input type="text" id="stt-custom-language" class="input-field llm-input" value="${
    stt?.provider === "custom" ? escapeHtml(stt.custom?.language || "") : ""
  }" placeholder="en">
            </div>
          </div>
        </div>

        <!-- ElevenLabs STT fields -->
        <div id="stt-fields-elevenlabs" class="voice-provider-fields" style="display: ${
    stt?.provider === "elevenlabs" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="stt-elevenlabs-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="stt-elevenlabs-api-key" class="input-field llm-input" value="${
    stt?.provider === "elevenlabs"
      ? escapeHtml(stt.elevenlabs?.apiKey || "")
      : ""
  }" placeholder="ElevenLabs API key">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('stt-elevenlabs-api-key')" title="Show/hide key">${KEY_EYE_SVG}</button>
              </div>
            </div>
            <div class="llm-field">
              <label for="stt-elevenlabs-model">Model</label>
              <input type="text" id="stt-elevenlabs-model" class="input-field llm-input" value="${
    stt?.provider === "elevenlabs"
      ? escapeHtml(stt.elevenlabs?.model || "scribe_v2")
      : "scribe_v2"
  }" placeholder="scribe_v2">
            </div>
            <div class="llm-field">
              <label for="stt-elevenlabs-language">Language</label>
              <input type="text" id="stt-elevenlabs-language" class="input-field llm-input" value="${
    stt?.provider === "elevenlabs"
      ? escapeHtml(stt.elevenlabs?.language || "")
      : ""
  }" placeholder="Optional, e.g. en">
            </div>
          </div>
        </div>
        <div id="stt-fields-gemini" class="voice-provider-fields" style="display: ${
    stt?.provider === "gemini" ? "block" : "none"
  }">
          <div class="llm-fields">
            <div class="llm-field">
              <label for="stt-gemini-api-key">API Key</label>
              <div class="llm-api-key-row">
                <input type="password" id="stt-gemini-api-key" class="input-field llm-input" value="${
    stt?.provider === "gemini" ? escapeHtml(stt.gemini?.apiKey || "") : ""
  }" placeholder="Google AI Studio API key">
                <button class="btn btn--ghost btn--sm llm-toggle-key" onclick="toggleVoiceFieldVisibility('stt-gemini-api-key')" title="Show/hide key">${KEY_EYE_SVG}</button>
              </div>
            </div>
            <div class="llm-field">
              <label for="stt-gemini-model">Model</label>
              <input type="text" id="stt-gemini-model" class="input-field llm-input" value="${
    stt?.provider === "gemini"
      ? escapeHtml(stt.gemini?.model || "gemini-2.5-flash")
      : "gemini-2.5-flash"
  }" placeholder="gemini-2.5-flash">
            </div>
          </div>
        </div>
${moreServices}
      </section>

      <!-- STT Corrections -->
      <section class="theme-section">
        <h3 class="theme-section-title">Corrections</h3>
        <p class="theme-section-desc">Fix what this service consistently mishears before the entity reads it &mdash; e.g. map "sih keh ros" &rarr; "Psycheros".</p>
        <div id="stt-corrections-list">
          ${correctionRows()}
        </div>
        <button class="btn btn--ghost btn--sm" onclick="addSTTCorrectionEntry()" style="margin-top: var(--sp-2);">+ Add Entry</button>
      </section>

      <div class="llm-actions">
        <div class="llm-actions-left">
          <button class="btn btn--primary" onclick="saveListening()">Save</button>
          <button class="btn btn--ghost" onclick="testListening()" id="test-listening-btn">Test</button>
          <span class="llm-field-hint" id="test-listening-status" role="status"></span>
        </div>
        <div class="llm-actions-right">
          ${
    isNew
      ? ""
      : `<button class="btn btn--ghost" onclick="deleteListening('${
        escapeHtml(id)
      }')" id="delete-listening-btn">Delete</button>`
  }
          <button class="btn btn--ghost" onclick="htmx.ajax('GET', '/fragments/settings/voice', { target: '#chat', swap: 'innerHTML' })">Cancel</button>
        </div>
      </div>
    </div>
  </div>
</div>`;
}

/** Calls: whether calls are on, what a call speaks and hears with, and how
 * a call behaves. */
function renderAudioCallsTab(view: AudioSettingsPageView): string {
  const { settings } = view;
  const captioners = view.captioners;
  const p = settings.calls;
  const voice = callVoice(settings);
  const hearing = callListening(settings);
  const callAble = settings.listening.filter(listeningCanCall);

  const voiceOptions = settings.voices.map((v) =>
    `<option value="${escapeHtml(v.id)}"${
      v.id === voice?.id ? " selected" : ""
    }>${escapeHtml(v.name)} — ${TTS_PROVIDERS[v.provider]}${
      ttsConfigured(v) ? "" : " (not set up yet)"
    }</option>`
  ).join("");
  const listeningOptions = callAble.map((l) =>
    `<option value="${escapeHtml(l.id)}"${
      l.id === hearing?.id ? " selected" : ""
    }>${escapeHtml(l.name)} — ${escapeHtml(listeningAbility(l))}</option>`
  ).join("");

  return `    <section class="theme-section">
      <h3 class="theme-section-title">Voice calls</h3>
      <div style="margin-bottom: var(--sp-3);">
        <label class="toggle-label">
          <input type="checkbox" id="voice-enabled" role="switch" aria-label="Enable voice calls" ${
    settings.enabled ? "checked" : ""
  } onchange="toggleVoiceEnabled()">
          <span class="toggle-slider"></span>
          <span class="toggle-text">Enable voice calls</span>
        </label>
        <span id="voice-status-msg" style="margin-left: var(--sp-2); font-size: var(--font-size-xs);"></span>
      </div>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="call-voice">Speaks with</label>
          <select id="call-voice" class="input-field settings-input" aria-label="Speaks with" onchange="setCallVoice(this.value)" ${
    settings.voices.length ? "" : " disabled"
  }>${
    voiceOptions || `<option value="" disabled selected>No voice yet</option>`
  }</select>
          ${
    settings.voices.length
      ? ""
      : `<span class="llm-field-hint">No voice yet. <a class="settings-inline-link" hx-get="/fragments/settings/voice/new" hx-target="#chat" hx-swap="innerHTML">Add a voice</a></span>`
  }
        </div>
        <div class="llm-field">
          <label for="call-listening">Hears with</label>
          <select id="call-listening" class="input-field settings-input" aria-label="Hears with" onchange="setCallListening(this.value)" ${
    callAble.length ? "" : " disabled"
  }>${
    listeningOptions ||
    `<option value="" disabled selected>No listening service yet</option>`
  }</select>
          ${
    callAble.length
      ? ""
      : `<span class="llm-field-hint">Nothing can hear a call yet. <a class="settings-inline-link" hx-get="/fragments/settings/voice/listening/new" hx-target="#chat" hx-swap="innerHTML">Add a listening service</a></span>`
  }
        </div>
      </div>
      <p class="theme-section-desc">A call uses these from its next start. The entity's audio clips are spoken in the call's voice.</p>
    </section>

    <details class="theme-section">
      <summary>Advanced call settings</summary>
      <div class="llm-fields">
          <div class="llm-field">
            <label for="voice-context-window">Context Window (tokens)</label>
            <input type="number" id="voice-context-window" class="input-field llm-input" value="${
    p?.contextWindowSize || 64000
  }" min="4096" max="200000" step="4096">
          </div>
          <div class="llm-field">
            <label for="voice-vad-threshold">VAD Threshold: <span id="voice-vad-val">${
    p?.vadThreshold ?? 0.5
  }</span></label>
            <input type="range" id="voice-vad-threshold" min="0" max="1" step="0.05" value="${
    p?.vadThreshold ?? 0.5
  }" oninput="document.getElementById('voice-vad-val').textContent = this.value">
            <span class="llm-field-hint">How loud a sound must be to count as speech (0&ndash;1, mapped to mic energy 0.005&ndash;0.1 RMS). Higher = less sensitive &mdash; raise it when background noise (music, other rooms) keeps starting turns. Applies on the next call.</span>
          </div>
          <div class="llm-field">
            <label for="voice-end-of-turn-silence">End-of-turn silence (seconds)</label>
            <input type="number" id="voice-end-of-turn-silence" class="input-field llm-input" value="${
    p?.endOfTurnSilence ?? 1.5
  }" min="0.3" max="5" step="0.1">
            <span class="llm-field-hint">Silence duration before turn ends. Server-side STT only.</span>
          </div>
          <div class="llm-field">
            <label for="voice-phrase-debounce">Phrase debounce (milliseconds)</label>
            <input type="number" id="voice-phrase-debounce" class="input-field llm-input" value="${
    p?.phraseDebounceMs ?? 1200
  }" min="300" max="5000" step="100">
            <span class="llm-field-hint">Browser STT fires a final result at every natural pause &mdash; this batches consecutive phrases into one utterance. Higher = longer sentences before sending; lower = faster but more fragmented.</span>
          </div>
          <div class="llm-field">
            <label class="toggle-label">
              <input type="checkbox" id="voice-stt-debug" role="switch" ${
    p?.sttDebug ? "checked" : ""
  }>
              <span class="toggle-slider"></span>
              <span class="toggle-text">Show STT debug toasts</span>
            </label>
            <span class="llm-field-hint">Surfaces SpeechRecognition events during a call (listening started, speech detected, interim and final transcripts). STT error toasts always show.</span>
          </div>
          <div class="llm-field">
            <label for="voice-idle-timeout">Idle Timeout (seconds)</label>
            <input type="number" id="voice-idle-timeout" class="input-field llm-input" value="${
    p?.idleTimeoutSeconds ?? 300
  }" min="0" max="1800" step="30">
            <span class="llm-field-hint">0 = never auto-end. Flux-hosted calls always run with no idle timeout — quiet is when his spontaneous speech happens.</span>
          </div>
          <div class="llm-field">
            <label class="toggle-label">
              <input type="checkbox" id="voice-disable-reasoning" role="switch" ${
    p?.disableReasoning !== false ? "checked" : ""
  }>
              <span class="toggle-slider"></span>
              <span class="toggle-text">Disable LLM reasoning/thinking</span>
            </label>
            <span class="llm-field-hint">Faster responses. Default on.</span>
          </div>
          <div class="llm-field">
            <label for="voice-custom-instructions">Custom Instructions</label>
            <textarea id="voice-custom-instructions" class="input-field llm-input" rows="3" placeholder="Additional instructions for voice mode...">${
    p ? escapeHtml(p.customInstructions) : ""
  }</textarea>
          </div>
      </div>
      <div class="llm-actions">
        <div class="llm-actions-left">
          <button class="btn btn--primary" onclick="saveCallAdvanced()">Save call settings</button>
          <span class="llm-field-hint" id="call-advanced-status" role="status"></span>
        </div>
      </div>
    </details>

    <section class="theme-section">
      <h3 class="theme-section-title">Hold to Talk</h3>
        <p class="theme-section-desc">
          Configure keys for hold-to-talk. Toggle on/off from the voice overlay.
        </p>
      <div id="ptt-keybindings">
        <span style="font-size: var(--font-size-xs); color: var(--c-fg-muted); display: block; margin-bottom: var(--sp-1);">Key bindings</span>
        <div id="ptt-keys-list" style="display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center;">
          ${
    (settings.pttKeys ?? ["Space"]).map((key, i) =>
      `<span class="ptt-key-chip" data-index="${i}">
              <span>${escapeHtml(formatPTTKey(key))}</span>
              <button type="button" onclick="removePTTKeyBinding(${i})" style="background: none; border: none; color: var(--c-fg-subtle); cursor: pointer; padding: 0 0 0 4px; font-size: var(--font-size-xs);">&times;</button>
            </span>`
    ).join("")
  }
          <button type="button" class="btn btn--ghost btn--sm" id="ptt-add-key-btn" onclick="capturePTTKey()" style="font-size: var(--font-size-xs);">+ Add binding</button>
        </div>
        <div id="ptt-capture-hint" style="display: none; margin-top: var(--sp-2); font-size: var(--font-size-xs); color: var(--c-accent);">
          Press any key or mouse button...
          <button type="button" class="btn btn--ghost btn--sm" onclick="cancelPTTKeyCapture()" style="margin-left: var(--sp-2);">Cancel</button>
        </div>
      </div>
    </section>
    <section class="theme-section">
      <h3 class="theme-section-title">Live camera frames</h3>
        <p class="theme-section-desc">
          Adds a per-call camera button to the voice call UI. While on, a single camera frame is sent with each voice call user message sent; frames are not saved in the database.
        </p>
      <label class="toggle-label">
              <input type="checkbox" id="voice-camera-frames" role="switch" ${
    settings.cameraFramesEnabled ? "checked" : ""
  } onchange="toggleVoiceCameraFrames(this.checked)">
              <span class="toggle-slider"></span>
              <span class="toggle-text">Enable camera frames in voice calls</span>
            </label>
      ${
    captioners.length > 0
      ? `
      <div style="margin-top: var(--sp-3);">
        <label for="voice-camera-captioner" style="font-size: var(--font-size-xs); color: var(--c-fg-muted); display: block; margin-bottom: var(--sp-1);">
          Captioner for camera frames
        </label>
        <select id="voice-camera-captioner" class="input-field" style="max-width: 320px;" onchange="setCameraFramesCaptioner(this.value)">
          <option value=""${
        !settings.cameraFramesCaptionerId ? " selected" : ""
      }>Same as the active captioner</option>
          ${
        captioners.map((c) =>
          `<option value="${escapeHtml(c.id)}"${
            settings.cameraFramesCaptionerId === c.id ? " selected" : ""
          }>${escapeHtml(c.name)}</option>`
        ).join("")
      }
        </select>
        <p style="font-size: var(--font-size-xs); color: var(--c-fg-muted); margin: var(--sp-1) 0 0;">
          Used when the LLM profile isn't multimodal — pick a cheaper or faster captioner just for calls.
        </p>
      </div>`
      : ""
  }
    </section>
    <details class="theme-section">
      <summary>Debug</summary>
        <p class="theme-section-desc">
          Diagnostic tools for voice chat. Enable the panel to capture the full pipeline (mic permission, WebSocket events, state transitions, TTS frame arrival, audio setup) &mdash; useful when asking for support or debugging audio glitches.
        </p>
      <div style="margin-bottom: var(--sp-2);">
        <label class="toggle-label">
              <input type="checkbox" id="voice-chat-debug" role="switch" ${
    settings.voiceChatDebug ? "checked" : ""
  } onchange="toggleVoiceChatDebug(this.checked)">
              <span class="toggle-slider"></span>
              <span class="toggle-text">Enable voice chat debug panel</span>
            </label>
      </div>
      <div id="voice-chat-debug-panel" style="${
    settings.voiceChatDebug ? "" : "display: none;"
  }">
        <textarea id="voice-chat-debug-log" readonly rows="8" class="input-field" style="font-family: monospace; font-size: 11px; white-space: pre; resize: vertical; width: 100%; box-sizing: border-box;" placeholder="Click 'Run test' to capture diagnostic info, or start a voice call — events will appear here."></textarea>
        <div style="display: flex; gap: var(--sp-2); margin-top: var(--sp-2); flex-wrap: wrap;">
          <button type="button" class="btn btn--ghost btn--sm" onclick="runVoiceChatTest()">Run test</button>
          <button type="button" class="btn btn--ghost btn--sm" onclick="copyVoiceChatDebugLog(this)">Copy</button>
          <button type="button" class="btn btn--ghost btn--sm" onclick="clearVoiceChatDebugLog()">Clear</button>
        </div>
      </div>
    </details>`;
}

/** Clips: whether the chat bar offers the microphone, what listens to voice
 * clips and audio files, and how long the recordings are kept. */
function renderAudioClipsTab(view: AudioSettingsPageView): string {
  const { settings, clips } = view;
  const listeners = settings.listening.filter(listeningHearsClips);
  const chosen = clips.audio.listener.kind === "listening"
    ? clips.audio.listener.id
    : "";
  // Enabled, yet nothing would hear a clip: say why, instead of leaving
  // the switch looking broken.
  const chosenProfile = listeners.find((l) => l.id === chosen);
  const nothingHears = !clips.mainModelTakesAudio &&
    !(chosenProfile && listeningConfigured(chosenProfile));
  const switchHint = !clips.audio.enabled
    ? "While this is on, press and hold the Send button to record an audio clip. Send stays Send the rest of the time."
    : nothingHears
    ? (listeners.length
      ? "Audio clips are on, but nothing is listening yet, so holding Send records nothing. Choose what listens below."
      : "Audio clips are on, but nothing can hear a clip yet, so holding Send records nothing.")
    : "Press and hold the Send button in the chat bar to record an audio clip; when released the clip is attached to your message.";
  // The voice the entity's clips are spoken in: this tab's own pick, shown
  // as the call's voice until it has one.
  const clipVoiceId = settings.clipVoiceId ?? settings.calls.voiceId;
  const clipVoiceOptions = settings.voices.map((v) =>
    `<option value="${escapeHtml(v.id)}"${
      v.id === clipVoiceId ? " selected" : ""
    }>${escapeHtml(v.name)} — ${TTS_PROVIDERS[v.provider]}${
      ttsConfigured(v) ? "" : " (not set up yet)"
    }</option>`
  ).join("");
  const days = clips.audio.retentionDays;
  const retentionChoices = [...new Set([7, 14, 30, 90, days])]
    .filter((d) => d > 0)
    .sort((a, b) => a - b);
  const usage = clips.usage;
  const usageText = [
    usage.clips
      ? `${usage.clips} audio clip${usage.clips === 1 ? "" : "s"}`
      : "",
    usage.uploads
      ? `${usage.uploads} audio file${usage.uploads === 1 ? "" : "s"}`
      : "",
    usage.clips + usage.uploads > 0 ? audioSizeText(usage.bytes) : "",
  ].filter(Boolean).join(", ");

  return `    <section class="theme-section">
      <h3 class="theme-section-title">Audio clips and files</h3>
      <div style="margin-bottom: var(--sp-3);">
        <label class="toggle-label">
          <input type="checkbox" id="audio-clips-enabled" role="switch" aria-label="Enable audio clips"${
    clips.audio.enabled ? " checked" : ""
  } onchange="toggleAudioClips()">
          <span class="toggle-slider"></span>
          <span class="toggle-text">Enable audio clips</span>
        </label>
      </div>
      <p class="llm-field-hint">${escapeHtml(switchHint)}</p>
      ${
    clips.mainModelTakesAudio
      ? `<p class="llm-field-hint">The active model (${
        escapeHtml(clips.mainModelName)
      }) takes audio itself and listens to every clip directly. The pick below is used only while that model's &ldquo;Accepts audio&rdquo; toggle is off.</p>`
      : ""
  }
      <div class="llm-fields">
        <div class="llm-field">
          <label for="clip-listener">Listened to by</label>
          <select id="clip-listener" class="input-field settings-input" aria-label="What listens to clips" onchange="setClipListener(this.value)">
            <option value=""${
    chosen === "" ? " selected" : ""
  }>Nothing yet</option>
            ${
    listeners.map((l) =>
      `<option value="${escapeHtml(l.id)}"${
        l.id === chosen ? " selected" : ""
      }>${escapeHtml(l.name)} — ${escapeHtml(listeningAbility(l))}</option>`
    ).join("")
  }
          </select>
          ${
    listeners.length
      ? ""
      : `<span class="llm-field-hint">Nothing can listen to a clip yet. Browser speech recognition only works during a call. <a class="settings-inline-link" hx-get="/fragments/settings/voice/listening/new" hx-target="#chat" hx-swap="innerHTML">Add a listening service</a>.</span>`
  }
        </div>
      </div>
      <div style="margin: var(--sp-4) 0 var(--sp-3);">
        <label class="toggle-label">
          <input type="checkbox" id="clip-tool-enabled" role="switch" aria-label="Enable audio_clips tool, allows entity to send audio clips"${
    clips.clipTool ? " checked" : ""
  } onchange="toggleClipTool()">
          <span class="toggle-slider"></span>
          <span class="toggle-text">Enable audio_clips tool, allows entity to send audio clips</span>
        </label>
      </div>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="clip-voice">Voice for entity's audio clips</label>
          <select id="clip-voice" class="input-field settings-input" aria-label="Voice for entity's audio clips" onchange="setClipVoice(this.value)" ${
    settings.voices.length ? "" : " disabled"
  }>${
    clipVoiceOptions ||
    `<option value="" disabled selected>No voice yet</option>`
  }</select>
          ${
    settings.voices.length
      ? ""
      : `<span class="llm-field-hint">The entity can send clips once a voice is set up. <a class="settings-inline-link" hx-get="/fragments/settings/voice/new" hx-target="#chat" hx-swap="innerHTML">Add a voice</a>.</span>`
  }
        </div>
      </div>
    </section>
    <section class="theme-section">
      <h3 class="theme-section-title">Keeping recordings</h3>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="audio-retention">Keep recordings sent to the entity for</label>
          <select id="audio-retention" class="input-field settings-input" onchange="saveAudioRetention(this.value)">
            ${
    retentionChoices.map((d) =>
      `<option value="${d}"${days === d ? " selected" : ""}>${d} days</option>`
    ).join("")
  }
            <option value="0"${days === 0 ? " selected" : ""}>Never</option>
          </select>
        </div>
      </div>
      <p class="llm-field-hint">${
    usageText
      ? `On this device: ${escapeHtml(usageText)}. `
      : "No recordings are stored right now. "
  }Only these recordings are ever deleted. The entity's own clips are kept, like generated images.</p>
      <button type="button" class="btn btn--ghost btn--sm" onclick="purgeAudio()">Delete recordings now</button>
    </section>`;
}

function audioSizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The Audio settings page. `shell` false renders only the tab's panel
 * (what a tab click swaps in); true renders the whole page. */
export function renderAudioSettingsPage(
  view: AudioSettingsPageView,
  shell = false,
): string {
  const panel = view.tab === "calls"
    ? renderAudioCallsTab(view)
    : view.tab === "clips"
    ? renderAudioClipsTab(view)
    : renderAudioProfilesTab(view);
  if (!shell) return renderAudioTabActiveState(view.tab) + "\n" + panel;
  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Audio</h1>
        <p class="settings-desc">Voices, listening services, voice calls and audio clips</p>
      </div>
    </div>
  </div>
  ${renderAudioTabs(view.tab)}
  <div class="settings-content" id="settings-content">
${panel}
  </div>
</div>`;
}

export function renderVoiceCallView(
  conversationId: string,
  profile: VoiceProfile,
  pttKeys: string[],
  cameraFramesEnabled: boolean,
  voiceChatDebug: boolean,
): string {
  const sttProvider = profile.providerSettings.stt.provider;
  return `<div class="voice-overlay" id="voice-overlay">
  <div class="voice-call">
    <div class="voice-status" id="voice-status">
      <span class="voice-status-dot voice-status-dot--connecting" id="voice-status-dot"></span>
      <span id="voice-status-text">Connecting...</span>
      <button class="btn btn--ghost" id="test-tts-btn" onclick="testTTSConnection()" style="margin-left: auto; font-size: var(--font-size-xs);">Test TTS</button>
    </div>

    <div class="voice-transcript" id="voice-transcript" aria-live="polite"></div>

    <div class="voice-text-input-area" id="voice-text-input-area" style="display: none;">
      <textarea
        class="voice-text-input"
        id="voice-text-input"
        placeholder="Type a message..."
        rows="2"
        onkeydown="handleVoiceTextInputKey(event)"
      ></textarea>
      <button class="voice-btn voice-text-send-btn" id="voice-text-send-btn" onclick="sendVoiceTextInput()" aria-label="Send" title="Send">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
      </button>
    </div>

    <div class="voice-controls">
      ${
    cameraFramesEnabled
      ? `<button class="voice-btn" id="voice-btn-camera" onclick="toggleVoiceCamera()" aria-label="Toggle live camera frames" title="Live camera frames">
        🎥
      </button>`
      : ""
  }
      <button class="voice-btn" id="voice-btn-yinyang" onclick="toggleYinYangMode()" aria-label="Toggle Yin Yang mode" title="Yin Yang mode (type instead of speak)">
        ☯
      </button>
      <button class="voice-btn" id="voice-btn-ptt-toggle" onclick="togglePTTMode()" aria-label="Toggle push-to-talk" title="Push to talk">
        🎙️
      </button>
      <button class="voice-btn voice-btn--end" onclick="endVoiceChat()" aria-label="End voice call" title="End call">
        📞
      </button>
    </div>

    <div class="voice-hold-circle-container" id="voice-hold-circle" style="display: none;">
      <button class="voice-hold-circle" id="voice-hold-btn"
        onmousedown="startPTT()" ontouchstart="startPTT()"
        onmouseup="endPTT()" ontouchend="endPTT()"
        aria-label="Hold to talk" title="Hold to talk">
        <span>HOLD<br>TO<br>TALK</span>
      </button>
    </div>

    <div class="voice-tools" id="voice-tools"></div>
  </div>
</div>

<script type="application/json" id="voice-config">${
    JSON.stringify({ conversationId }).replace(/</g, "\u003c")
  }</script>
<script type="application/json" id="voice-status-cfg">${
    // Raw JSON, not HTML-escaped: script data blocks are raw text, so
    // entities never decode inside them — the escaped form made
    // JSON.parse throw (silently, caught) on every load.
    JSON.stringify({
      wsUrl: `/api/voice/ws?conversationId=${conversationId}`,
      sttProvider,
      sttLanguages: profile.sttLanguages ?? [],
      pttKeys,
      cameraFramesEnabled: cameraFramesEnabled ?? false,
      endOfTurnSilence: profile.endOfTurnSilence ?? 1.5,
      vadThreshold: profile.vadThreshold ?? 0.5,
      phraseDebounceMs: profile.phraseDebounceMs ?? 1200,
      sttDebug: profile.sttDebug ?? false,
      voiceChatDebug: voiceChatDebug ?? false,
      sttLanguage: profile.providerSettings.stt.browser?.language ?? "",
      voiceEffect: profile.voiceEffect ?? "none",
    }).replace(/</g, "\\u003c")}</script>`;
}

/**
 * Flux OVERLAY view — the conversation-hosted Flux interface (Voice-Chat
 * overlay pattern). A FRAGMENT (not a
 * page): body markup + JSON config tags, ZERO executable script — the
 * overlay's logic lives in web/js/flux.js (scripts inserted via
 * innerHTML never execute; the app shell loads flux.js once).
 * Styles: web/css/flux.css via --c-* tokens.
 */
export function renderFluxOverlayView(
  conversationId: string,
  entityName: string,
  userName: string,
  hostTitle: string,
  initialState: {
    state: "running" | "paused" | "stopped";
    moodState?: {
      valence: number;
      arousal: number;
      dominance: number;
    } | null;
    organHealth?:
      | Array<
        { organId: string; health: { state: string; detail: string } }
      >
      | null;
  },
): string {
  return `<div class="flux-overlay" id="flux-overlay">
  <div class="flux-overlay-shell">
    <div class="flux-overlay-header">
      <span>
        <span id="flux-badge" class="flux-badge ${initialState.state}">${
    initialState.state.charAt(0).toUpperCase() + initialState.state.slice(1)
  }</span>
        <strong>Flux</strong>
      </span>
      <div class="flux-overlay-controls">
        <button onclick="closeFluxOverlay()">Close</button>
        <button id="flux-btn-stop" onclick="fluxOverlayControl('stop')">Stop</button>
      </div>
    </div>
    <div id="flux-mood-strip"></div>
    <div id="flux-mode-row"><span id="flux-mode-badge" class="flux-mode-badge"></span></div>
    <div id="flux-organ-health"></div>
    <div id="flux-timeline"></div>
    <div class="flux-input-bar">
      <textarea id="flux-input" rows="1" placeholder="say something..." autocomplete="off"></textarea>
      <button id="flux-send">send</button>
    </div>
  </div>
</div>
<div id="flux-toast"></div>

<script type="application/json" id="flux-config">${
    JSON.stringify({ conversationId, entityName, userName }).replace(
      /</g,
      "\u003c",
    )
  }</script>
<script type="application/json" id="flux-overlay-cfg">${
    JSON.stringify({
      state: initialState.state,
      moodState: initialState.moodState ?? null,
      organHealth: initialState.organHealth ?? null,
      hostTitle,
    }).replace(/</g, "\\u003c")
  }</script>`;
}

/**
 * Flux Space page — a self-contained continuous-presence surface.
 *
 * Separate from the classic chat: a vertical timeline of entries (user,
 * entity, ambient observations + thoughtstream summaries interleaved),
 * a message input, and a live SSE listener that appends entries and
 * surfaces toasts when the entity wants attention.
 *
 * Kept as a standalone page (served at /flux) rather than a swapped
 * fragment so the Flux Space has its own clean surface without
 * entangling the classic-chat HTMX machinery. The inline script uses
 * string concatenation (no template literals) to avoid escaping
 * conflicts with this outer template literal.
 */
export function renderFluxSpacePage(
  opts?: { entityName?: string; userName?: string },
): string {
  const entityName = opts?.entityName?.trim() || "the entity";
  const userName = opts?.userName?.trim() || "the user";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Flux Space — ${escapeHtml(entityName)}</title>
  <link rel="stylesheet" href="/css/main.css" />
  <style>
    body { margin: 0; background: #0d0f14; color: #e4e6eb; font-family: system-ui, sans-serif; }
    .flux-shell { display: flex; flex-direction: column; height: 100vh; max-width: 760px; margin: 0 auto; }
    .flux-header { padding: 16px 20px; border-bottom: 1px solid #23262e; display: flex; justify-content: space-between; align-items: center; }
    .flux-header a { color: #8b8f99; text-decoration: none; font-size: 14px; }
    #flux-timeline { flex: 1; overflow-y: auto; padding: 20px; display: flex; flex-direction: column; gap: 10px; }
    .flux-entry { padding: 10px 14px; border-radius: 12px; max-width: 82%; word-wrap: break-word; line-height: 1.5; }
    .flux-edit-btn { position: absolute; top: -6px; right: -6px; display: none; background: #1c1f26; border: 1px solid #2a2e36; color: #8b8f99; border-radius: 6px; padding: 2px 6px; cursor: pointer; font-size: 11px; z-index: 5; }
    .flux-entry { position: relative; }
    .flux-entry:hover .flux-edit-btn { display: inline-block; }
    .flux-generating { align-self: flex-start; background: #1c1f26; border: 1px solid #2a2e36; color: #8b8f99; padding: 10px 14px; border-radius: 12px; font-size: 14px; }
    .flux-generating .typing-cursor { display: inline-block; animation: fluxblink 1s steps(1) infinite; }
    .flux-generating.streaming .typing-cursor { display: none; }
    .flux-generating.streaming::after { content: '\u258C'; display: inline-block; animation: fluxblink 1s steps(1) infinite; }
    .flux-entry.entity .typing-cursor { display: inline-block; animation: fluxblink 1s steps(1) infinite; opacity: 0.6; }
    .flux-entry.entity .flux-gen-text { white-space: pre-wrap; }
    .flux-entry.entity .meta { margin-top: 4px; }
    @keyframes fluxblink { 50% { opacity: 0; } }
    .flux-entry.user { align-self: flex-end; background: #2563eb; color: #fff; }
    .flux-entry.entity { align-self: flex-start; background: #1c1f26; border: 1px solid #2a2e36; }
    .flux-entry.ambient { align-self: flex-start; background: transparent; border: 1px dashed #3a3e46; color: #8b8f99; font-style: italic; font-size: 13px; }
    /* Module colors: dotted border + colored text when ambient;
       solid border + tinted background (same color) when promoted. */
    .flux-entry.ambient.reverie { border: 1px dashed #6b46c1; color: #a78bfa; }
    .flux-entry.ambient.reverie.escalated { border: 1px solid #6b46c1; background: rgba(107, 70, 193, 0.12); color: #a78bfa; font-style: normal; }
    .flux-entry.ambient.dream { border: 1px dashed #7c5cbf; color: #b8a5e8; font-style: italic; }
    .flux-entry.ambient.musing { border: 1px dashed #b45309; color: #fbbf24; font-style: normal; }
    .flux-entry.ambient.musing.escalated { border: 1px solid #b45309; background: rgba(180, 83, 9, 0.12); color: #fbbf24; }
    .flux-entry.ambient.escalated { border-style: solid; }
    .flux-entry.ambient.compaction { border: 1px dashed #3f7f5f; color: #86c7a5; font-style: normal; }
    .flux-entry.ambient.noticing { border: 1px dashed #64748b; color: #94a3b8; }
    .flux-entry.ambient.noticing.escalated { border: 1px solid #64748b; background: rgba(100, 116, 139, 0.14); color: #cbd5e1; font-style: normal; }
    .flux-entry.ambient.thoughtstream { border-color: #0e7490; border-style: solid; border-width: 1px; color: #67e8f9; font-style: normal; }
    .flux-entry.tool-wrap { align-self: flex-start; background: transparent; border: none; padding: 0; max-width: 90%; }
    .flux-entry.thinking-wrap { align-self: flex-start; background: transparent; border: none; padding: 0; max-width: 90%; }
    /* Markdown lists: the app-wide reset zeroes ul/ol padding — restore
       the bullet indent. */
    #flux-timeline ul, #flux-timeline ol { margin: 8px 0; padding-left: 24px; list-style-position: outside; }
    #flux-timeline ul { list-style-type: disc; }
    #flux-timeline ol { list-style-type: decimal; }
    #flux-timeline li { margin: 4px 0; display: list-item; }
    .thinking-card { background: #14161c; border: 1px solid #2a2e36; border-radius: 12px; overflow: hidden; }
    .thinking-header { padding: 8px 14px; font-size: 12px; color: #8b8f99; cursor: pointer; display: flex; align-items: center; gap: 8px; user-select: none; }
    .thinking-header .toggle { transition: transform 0.2s; font-size: 10px; }
    .thinking-card.open .thinking-header .toggle { transform: rotate(180deg); }
    .thinking-body { display: none; padding: 4px 14px 12px; font-size: 13px; color: #9ca3af; line-height: 1.55; white-space: pre-wrap; max-height: 320px; overflow-y: auto; border-top: 1px dashed #23262e; }
    .thinking-card.open .thinking-body { display: block; }
    .flux-entry .meta { font-size: 11px; opacity: 0.6; margin-top: 4px; }
    .flux-input-bar { padding: 14px 20px; border-top: 1px solid #23262e; display: flex; gap: 10px; }
    #flux-input { flex: 1; background: #1c1f26; border: 1px solid #2a2e36; color: #e4e6eb; border-radius: 10px; padding: 10px 14px; font-size: 15px; resize: none; font-family: inherit; max-height: 40vh; overflow-y: auto; }
    #flux-send { background: #2563eb; color: #fff; border: none; border-radius: 10px; padding: 10px 18px; cursor: pointer; font-size: 15px; }
    #flux-send:disabled { opacity: 0.5; cursor: default; }
    #flux-toast { position: fixed; top: 64px; left: 50%; transform: translateX(-50%); background: #1c1f26; border: 1px solid #2563eb; color: #e4e6eb; padding: 12px 18px; border-radius: 10px; box-shadow: 0 4px 20px rgba(0,0,0,0.5); display: none; max-width: 90vw; cursor: pointer; z-index: 50; }
    .flux-status-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: 6px; }
    .flux-status-dot.active { background: #22c55e; }
    .flux-status-dot.inactive { background: #6b7280; }
    #flux-mood-strip { display: flex; gap: 10px; padding: 10px 20px; border-bottom: 1px solid #23262e; flex-wrap: wrap; }
    #flux-organ-health { display: flex; gap: 14px; padding: 6px 20px 8px; border-bottom: 1px solid #23262e; flex-wrap: wrap; align-items: center; }
    #flux-mode-row { display: flex; justify-content: flex-end; padding: 4px 20px 0; }
    .flux-mode-badge { display: none; font-size: 11px; color: #8b8f99; border: 1px solid #2a2e36; border-radius: 10px; padding: 2px 10px; }
    .flux-mode-badge.visible { display: inline-block; }
    .flux-mode-badge.mode-sleep { color: #7c8cf8; border-color: #3d46a8; }
    .organ-health-item { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: #8b8f99; }
    .organ-health-item.organ-off { opacity: 0.45; text-decoration: line-through; }
    .organ-health-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
    .organ-health-dot.green { background: #22c55e; }
    .organ-health-dot.yellow { background: #eab308; }
    .organ-health-dot.red { background: #ef4444; }
    .mood-axis { display: flex; flex-direction: column; gap: 3px; min-width: 110px; }
    .mood-axis-label { font-size: 11px; color: #8b8f99; text-transform: uppercase; letter-spacing: 0.5px; }
    .mood-axis-row { display: flex; align-items: center; gap: 6px; }
    .mood-axis-bar { flex: 1; height: 6px; background: #1c1f26; border-radius: 3px; position: relative; overflow: hidden; }
    .mood-axis-fill { position: absolute; top: 0; bottom: 0; left: 50%; border-radius: 3px; transition: all 0.5s ease; }
    .mood-axis-value { font-size: 12px; color: #e4e6eb; min-width: 38px; text-align: right; font-variant-numeric: tabular-nums; }
    .mood-axis-label-q { font-size: 10px; color: #6b7280; }
    .flux-badge { display: inline-block; padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; }
    .flux-badge.running { background: #22c55e; color: #fff; }
    .flux-badge.stopped { background: #ef4444; color: #fff; }
    .flux-badge.paused { background: #f59e0b; color: #fff; }
    .flux-controls { display: flex; gap: 8px; align-items: center; }
    .flux-controls button { background: #1c1f26; border: 1px solid #2a2e36; color: #e4e6eb; border-radius: 8px; padding: 6px 14px; cursor: pointer; font-size: 13px; }
    .flux-controls button:hover:not(:disabled) { border-color: #3b82f6; }
    .flux-controls button:disabled { opacity: 0.4; cursor: default; }
    .flux-controls button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
    .flux-controls a { color: #8b8f99; text-decoration: none; font-size: 13px; padding: 6px 8px; }
  </style>
  <script src="/lib/marked.min.js"></script>
  <script src="/lib/dompurify.min.js"></script>
</head>
<body>
  <div class="flux-shell">
    <div class="flux-header">
      <span>
        <span id="flux-badge" class="flux-badge stopped">Loading…</span>
        <strong>Flux Space</strong>
      </span>
      <div class="flux-controls">
        <button id="flux-btn-start" class="primary" onclick="fluxControl('start')">Start</button>
        <button id="flux-btn-pause" onclick="fluxControl('pause')">Pause</button>
        <button id="flux-btn-stop" onclick="fluxControl('stop')">Stop</button>
        <button id="flux-btn-clear" onclick="fluxClear()">Clear</button>
        <a href="/fragments/settings/flux">settings</a>
        <a href="/">chat</a>
      </div>
    </div>
    <div id="flux-mood-strip"></div>
    <div id="flux-mode-row"><span id="flux-mode-badge" class="flux-mode-badge"></span></div>
    <div id="flux-organ-health"></div>
    <div id="flux-timeline"></div>
    <div class="flux-input-bar">
      <textarea id="flux-input" rows="1" placeholder="say something..." autocomplete="off"></textarea>
      <button id="flux-send">send</button>
    </div>
  </div>
  <div id="flux-toast"></div>
  <script>
    var timeline = document.getElementById('flux-timeline');
    var input = document.getElementById('flux-input');
    var sendBtn = document.getElementById('flux-send');
    // The textarea auto-grows with content up to max-height (CSS), then
    // scrolls — one row tall when empty, like classic chat's input.
    input.addEventListener('input', function() {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, window.innerHeight * 0.4) + 'px';
    });
    var toast = document.getElementById('flux-toast');
    var toastTimer = null;

    function fmtTime(iso) {
      try { return new Date(iso).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}); }
      catch (e) { return ''; }
    }

    // Follow-latch: scrolling up to read must never be yanked back
    // by new entries. Same pattern as the
    // overlay's FluxScroll — follow only while latched to the bottom;
    // reading above it leaves the view where the reader put it.
    var followLatched = true;
    var tlEl = document.getElementById('flux-timeline');
    if (tlEl) {
      tlEl.addEventListener('scroll', function() {
        followLatched = tlEl.scrollHeight - tlEl.scrollTop - tlEl.clientHeight <= 80;
      });
    }
    function follow() {
      if (followLatched && tlEl) tlEl.scrollTop = tlEl.scrollHeight;
    }

    function escapeHtml(s) {
      var d = document.createElement('div');
      d.textContent = s;
      return d.innerHTML;
    }

    // Markdown for dialogue blocks — same pipeline as classic chat
    // (marked with breaks+gfm, DOMPurify-sanitized). Thinking stays
    // plain text (interior monologue, not prose).
    marked.setOptions({ breaks: true, gfm: true });
    function renderMd(text) {
      try {
        return DOMPurify.sanitize(marked.parse(text || ''));
      } catch (e) {
        return escapeHtml(text || '');
      }
    }

    var ENTITY_NAME = ${JSON.stringify(entityName)};
    var USER_NAME = ${JSON.stringify(userName)};
    // Collapsed tool cards (classic persisted shape): header click
    // toggles args/result visibility.
    function wireToolToggle(container) {
      var header = container.querySelector('.tool-header');
      if (header) {
        header.addEventListener('click', function() {
          var card = this.parentElement;
          if (card) card.classList.toggle('expanded');
        });
      }
    }

    function fillToolResult(callId, result, isError, metadata) {
      var card = document.querySelector(
        '.tool-wrap[data-tool-call-id="' + (callId || '') + '"]'
      );
      if (!card) return false;
      var slot = card.querySelector('.tool-result');
      if (slot) {
        slot.innerHTML =
          '<div class="tool-result-label">' + (isError ? 'Error' : 'Output') + '</div>' +
          escapeHtml(result || '');
        slot.classList.toggle('error', !!isError);
      }
      var imgPath = metadata && metadata.image && metadata.image.path;
      if (imgPath && !card.nextElementSibling?.classList?.contains('generated-image-container')) {
        var sib = document.createElement('div');
        sib.className = 'generated-image-container';
        sib.innerHTML = '<img src="' + escapeHtml(imgPath) + '" alt="generated image" loading="lazy">';
        card.after(sib);
      }
      return true;
    }

    function appendSessionEntry(e) {
      var div = document.createElement('div');
      var label = USER_NAME;
      if (e.kind === 'tool_use') {
        div.className = 'flux-entry tool-wrap';
        if (e.id) div.dataset.toolCallId = e.id;
        div.innerHTML =
          '<div class="tool">' +
            '<div class="tool-header">' +
              '<span class="tool-icon">&#9881;</span>' +
              '<span class="tool-name">' + escapeHtml(e.source || 'tool') + '</span>' +
              '<span class="tool-toggle">&#9660;</span>' +
            '</div>' +
            '<div class="tool-args">' + escapeHtml(e.content || '') + '</div>' +
            '<div class="tool-result"></div>' +
          '</div>';
        wireToolToggle(div);
      } else if (e.kind === 'tool_result') {
        // Reload merging: a result entry has the id <callId>-result —
        // fill the matching card (one card per call, args + result,
        // classic style); a trimmed-away card still shows a standalone
        // note. Cards stay collapsed — space saving, the thinking-block
        // treatment.
        var callId = (e.id || '').replace(/-result$/, '');
        if (callId && fillToolResult(callId, e.content, false)) {
          follow();
          return;
        }
        div.className = 'flux-entry tool-wrap';
        div.innerHTML =
          '<div class="tool">' +
            '<div class="tool-header">' +
              '<span class="tool-icon">&#9881;</span>' +
              '<span class="tool-name">' + escapeHtml(e.source || 'tool') + ' · result</span>' +
              '<span class="tool-toggle">&#9660;</span>' +
            '</div>' +
            '<div class="tool-result">' + escapeHtml(e.content || '') + '</div>' +
          '</div>';
        wireToolToggle(div);
      } else if (e.kind === 'ego') {
        div.className = 'flux-entry entity';
        // Display-strip <t> stamps (classic chat's stripEntityXml): the
        // stamp lives in the transcript for the model, never shows to
        // the user. Same rule as every other surface.
        var stripped = (e.content || '').replace(/<t>[^<]*<\\/t>\\s*/g, '');
        var body = '';
        if (e.thinking) {
          body += '<details class="thinking-details" style="margin-bottom:6px;"><summary style="cursor:pointer;color:#8b8f99;font-size:12px;">thinking</summary><div style="color:#9ca3af;font-size:13px;white-space:pre-wrap;border-left:2px solid #2a2e36;padding-left:8px;margin-top:4px;">' + escapeHtml(e.thinking) + '</div></details>';
        }
        // Provider misroute (reply routed into reasoning): the message
        // streamed through the thinking card and the persisted content is
        // empty — render the entry from the thinking so the turn isn't a
        // blank bubble. Classic chat has loop-side recovery; until Flux
        // does, the UI refuses to hide the reply.
        if (!stripped.trim()) {
          // Thinking-only entry: the collapsible details above IS the
          // bubble — no expanded-text fallback.
        } else {
          body += renderMd(stripped);
        }
        div.innerHTML = body +
          '<div class="meta">' + ENTITY_NAME + ' · ' + fmtTime(e.timestamp) + '</div>';
        var btn = document.createElement('button');
        btn.className = 'flux-edit-btn';
        btn.textContent = '\u270E';
        btn.title = 'Edit this entry';
        btn.onclick = function(ev) {
          ev.stopPropagation();
          editSessionEntry(e, div);
        };
        div.appendChild(btn);
      } else if (e.kind === 'briefing') {
        var s = e.source || '';
        var isSystem = s.indexOf('sleep') >= 0 || s.indexOf('posture') >= 0 ||
          s.indexOf('thalamus') >= 0 || s.indexOf('cycle') >= 0;
        var mod = s.indexOf('compaction') === 0 ? 'Compaction'
          : s.indexOf('reverie') >= 0 ? 'Reverie'
          : s.indexOf('musing') >= 0 ? 'Musing'
          : s.indexOf('dream') >= 0 ? 'Dream'
          : isSystem ? 'system'
          : 'Noticing';
        var cls = 'flux-entry ambient';
        if (s.indexOf('compaction') === 0) {
          // Textures are working memory, not module output — neutral
          // style, Compaction label.
          cls += ' compaction';
        } else if (s.indexOf('dream') >= 0) cls += ' dream';
        else if (s.indexOf('reverie') >= 0) cls += ' reverie';
        else if (s.indexOf('musing') >= 0) cls += ' musing';
        else cls += ' noticing';
        if (e.generated) cls += ' escalated';
        var chain = s.indexOf('compaction:') === 0
          ? s.slice('compaction:'.length).replace(/^\w/, function(c) { return c.toUpperCase(); })
          : '';
        div.className = cls;
        div.innerHTML = escapeHtml(e.content) +
          '<div class="meta">' + mod + (chain ? ' (' + chain + ')' : '') + ' · ' + fmtTime(e.timestamp) + '</div>';
      } else if (e.kind === 'system') {
        div.className = 'flux-entry ambient';
        div.innerHTML = escapeHtml(e.content) +
          '<div class="meta">system · ' + fmtTime(e.timestamp) + '</div>';
      } else {
        div.className = 'flux-entry user';
        div.innerHTML = renderMd(e.content || '') +
          '<div class="meta">' + USER_NAME + ' · ' + fmtTime(e.timestamp) + '</div>';
        var ubtn = document.createElement('button');
        ubtn.className = 'flux-edit-btn';
        ubtn.textContent = '\u270E';
        ubtn.title = 'Edit this entry';
        ubtn.onclick = function(ev) {
          ev.stopPropagation();
          editSessionEntry(e, div);
        };
        div.appendChild(ubtn);
      }
      addToTimeline(div, entry.timestamp);
      follow();
    }

    var generatingEl = null;
    function showGenerating() {
      hideGenerating();
      generatingEl = document.createElement('div');
      generatingEl.className = 'flux-generating';
      generatingEl.dataset.ts = String(Date.now()); // ordered inserts below it
      generatingEl.innerHTML = '<span class="flux-gen-text"></span><span class="typing-cursor">\u258C</span>';
      timeline.appendChild(generatingEl);
      follow();
    }
    function hideGenerating() {
      if (generatingEl) { generatingEl.remove(); generatingEl = null; }
    }
    function addToTimeline(div, tsIso) {
      var ts = Date.parse(tsIso || '') || 0;
      div.dataset.ts = String(ts);
      var kids = timeline.children;
      for (var i = kids.length - 1; i >= 0; i--) {
        var k = Number(kids[i].dataset && kids[i].dataset.ts || 0);
        if (k && k <= ts) {
          kids[i].insertAdjacentElement('afterend', div);
          return;
        }
      }
      timeline.insertBefore(div, timeline.firstChild);
    }

    function appendEntry(entry) {
      hideGenerating();
      var div = document.createElement('div');
      var organId = entry.metadata && entry.metadata.organId;
      var isReverie = entry.role === 'ambient' && organId === 'reverie';
      var isThoughtstream = entry.role === 'ambient' && organId === 'thoughtstream';
      var isMusing = entry.role === 'ambient' && organId === 'musing';
      var isDream = entry.role === 'ambient' && organId === 'dream';
      var escalated = entry.role === 'ambient' && entry.metadata && entry.metadata.escalated;
      var cls = 'flux-entry ' + entry.role;
      if (isReverie) cls += ' reverie';
      if (isMusing) cls += ' musing';
      if (isDream) cls += ' dream';
      if (!isReverie && !isMusing && !isThoughtstream && !isDream) cls += ' noticing';
      if (escalated) cls += ' escalated';
      if (isThoughtstream) cls += ' thoughtstream';
      div.className = cls;
      // Labels name the source plainly — no glyphs, no invented verbs.
      // Icons/glyphs are reserved for marking significant things.
      var label = entry.role === 'user' ? USER_NAME
        : (entry.role === 'entity' ? ENTITY_NAME
        : (organId === 'thalamus' ? 'system'
        : (isReverie ? 'Reverie'
        : (isMusing ? 'Musing'
        : (isDream ? 'Dream'
        : (isThoughtstream ? 'Thoughtstream'
        : 'Noticing'))))));
      div.innerHTML = escapeHtml(entry.content) +
        '<div class="meta">' + label + ' · ' + fmtTime(entry.timestamp) + '</div>';
      if (entry.role === 'user' || entry.role === 'entity') {
        var btn = document.createElement('button');
        btn.className = 'flux-edit-btn';
        btn.textContent = '✎';
        btn.title = 'Edit this entry';
        btn.onclick = function(ev) {
          ev.stopPropagation();
          editSessionEntry(entry, div);
        };
        div.appendChild(btn);
      }
      addToTimeline(div, e.timestamp);
      follow();
    }

    // Edit an Ego session entry (the malformed-timestamp cleanup path —
    // pause flux via the controls, edit, resume). Talks to
    // /api/flux/session/edit, which fixes the session log row.
    function editSessionEntry(entry, div) {
      if (div.querySelector('textarea')) return;
      var ta = document.createElement('textarea');
      ta.value = entry.content;
      ta.style.cssText = 'width:100%;min-height:60px;background:#14161c;color:#e4e6eb;border:1px solid #2a2e36;border-radius:8px;padding:8px;font-family:inherit;font-size:inherit;';
      var save = document.createElement('button');
      save.textContent = 'Save';
      save.style.cssText = 'margin-top:4px;background:#2563eb;color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px;';
      save.onclick = function() {
        fetch('/api/flux/session/edit', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({id: entry.id, content: ta.value})
        }).then(function(r) {
          if (r.ok) { location.reload(); }
          else { save.textContent = 'Failed'; }
        });
      };
      div.innerHTML = '';
      div.appendChild(ta);
      div.appendChild(save);
      ta.focus();
    }

    function showToast(msg) {
      toast.textContent = msg;
      toast.style.display = 'block';
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function() { toast.style.display = 'none'; }, 6000);
    }

    function sendMessage() {
      var content = input.value.trim();
      if (!content) return;
      sendBtn.disabled = true;
      fetch('/api/flux/message', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({content: content})
      }).then(function() {
        input.value = '';
        sendBtn.disabled = false;
        input.focus();
      }).catch(function() { sendBtn.disabled = false; });
    }

    sendBtn.addEventListener('click', sendMessage);
    // Enter sends, Shift+Enter makes a newline — same convention as
    // classic chat. (Plain preventDefault on Enter with no send makes
    // the key do nothing at all.)
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
      // Shift+Enter falls through — the textarea's native newline.
    });
    toast.addEventListener('click', function() { toast.style.display = 'none'; });

    // Load the timeline: fetch recent entries. The timeline is the MERGE
    // of the durable timeline (user/ambient) and the Ego session log (ego
    // speech, tool_use, system gap-notes) — sorted by timestamp. Named so
    // flux_turn_done can converge the live view on the durable order.
    function loadTimeline() {
    Promise.all([
      fetch('/api/flux/entries?limit=50').then(function(r) { return r.json(); }),
      fetch('/api/flux/session').then(function(r) { return r.json(); })
    ]).then(function(results) {
      var durable = Array.isArray(results[0]) ? results[0] : [];
      var session = Array.isArray(results[1]) ? results[1] : [];
      var merged = [];
      // De-dup across BOTH stores by content prefix, then keep the
      // newest 60 merged entries. Generated (tinted) session briefings
      // win over durable twins; ambient twins render from durable.
      // Fetch-window mismatch (50 durable vs all session) previously
      // rendered old session copies whose durable twins fell outside
      // the durable fetch — the mass doubles.
      // Stamp-aware prefix: session ego rows carry <t> stamps, durable
      // rows don't — raw prefixes never matched, so stamped twins rendered
      // twice. Strip before comparing.
      var stripT = function(s) { return (s || '').replace(/<t>[^<]*<\\/t>\\s*/g, '').slice(0, 80); };
      // Storage alignment: dialogue rows from the messages table are the
      // render of record for user/ego speech. Session copies of the same
      // words (context copies) skip.
      var hasMessageDialogue = session.some(function(e) { return e.fromMessages; });
      var messagePrefixes = {};
      session.forEach(function(e) {
        if (e.fromMessages && (e.kind === 'user' || e.kind === 'ego' || e.kind === 'system')) {
          messagePrefixes[stripT(e.content)] = true;
        }
      });
      var generatedPrefixes = {};
      session.forEach(function(e) {
        if (e.kind === 'briefing' && e.generated) {
          generatedPrefixes[stripT(e.content)] = true;
        }
      });
      var durableContents = {};
      durable.forEach(function(e) {
        var pref = stripT(e.content);
        if (generatedPrefixes[pref]) return; // the tinted twin renders instead
        // Legacy dialogue (pre-alignment durable user/entity rows) skips
        // when the messages table is the dialogue record.
        if (hasMessageDialogue && (e.role === 'user' || e.role === 'entity')) return;
        durableContents[pref] = true;
        merged.push({ ts: e.timestamp, render: function() { appendEntry(e); } });
      });
      session.forEach(function(e) {
        if (e.source === 'existing-open') return; // bookkeeping, not visible
        var pref = stripT(e.content);
        if (e.kind === 'briefing' && durableContents[pref]) return; // durable twin rendered
        if (e.kind === 'briefing' && !e.generated && generatedPrefixes[pref]) return;
        // ONE source of truth per piece, no coverage windows: session
        // user/system rows are copies (record rows render); session EGO
        // rows are the timeline's truth — split pieces for new turns,
        // copies for history — and record ego rows never render here.
        if (!e.fromMessages && hasMessageDialogue && (e.kind === 'user' || e.kind === 'system')) return;
        if (e.fromMessages && e.kind === 'ego') return;
        merged.push({ ts: e.timestamp, render: function() { appendSessionEntry(e); } });
      });
      merged.sort(function(a, b) { return a.ts < b.ts ? -1 : 1; });
      if (merged.length > 60) merged = merged.slice(-60);
      // Full render, not append — flux_turn_done re-runs this load; an
      // uncleared timeline doubled every entry per reload.
      timeline.innerHTML = '';
      merged.forEach(function(m) { m.render(); });
    }).catch(function(e) { console.error('flux load failed', e); });
    }
    loadTimeline();

    // Mode badge: at-a-glance posture —
    // why the entity behaves a certain way. Initial from status, live
    // via flux_mode.
    var modeBadge = document.getElementById('flux-mode-badge');
    function setModeBadge(mode) {
      if (!modeBadge) return;
      if (mode) {
        modeBadge.textContent = 'mode: ' + mode;
        modeBadge.className = 'flux-mode-badge visible' +
          (mode === 'sleep' ? ' mode-sleep' : '');
      } else {
        modeBadge.className = 'flux-mode-badge';
      }
    }
    fetch('/api/flux/status').then(function(r) { return r.json(); })
      .then(function(st) { setModeBadge(st.sensoryMode); })
      .catch(function() {});
    // Live updates via the persistent SSE channel.
    var es = new EventSource('/api/events');
    es.addEventListener('flux_mode', function(e) {
      try { setModeBadge(JSON.parse(e.data).mode); } catch (err) {}
    });
    // Ego reasoning — fragments stream into one collapsible card per turn.
    var thinkingCard = null;
    es.addEventListener('flux_ego_thinking', function(e) {
      try {
        var data = JSON.parse(e.data);
        if (!thinkingCard || thinkingCard.closed) {
          var wrap = document.createElement('div');
          wrap.className = 'flux-entry thinking-wrap';
          // OPEN while streaming — the stream is meant to be watched
          // live (classic chat's pattern); the persisted entry's own
          // block is the collapsed-by-default record afterward.
          wrap.innerHTML =
            '<div class="thinking-card open">' +
              '<div class="thinking-header">' +
                '<span>' + escapeHtml(ENTITY_NAME) + ' · thinking</span>' +
                '<span class="toggle">&#9660;</span>' +
              '</div>' +
              '<div class="thinking-body"></div>' +
            '</div>';
          timeline.appendChild(wrap);
          thinkingCard = wrap.querySelector('.thinking-card');
          thinkingCard.closed = false;
          var header = thinkingCard.querySelector('.thinking-header');
          header.addEventListener('click', function() {
            thinkingCard.classList.toggle('open');
          });
          follow();
        }
        var body = thinkingCard.querySelector('.thinking-body');
        body.textContent += data.fragment;
        // Keep the newest fragment in view while streaming.
        body.scrollTop = body.scrollHeight;
        follow();
        // Close the card when the entity's answer arrives (next entity entry).
        var closeWatcher = function(entry) {
          if (entry.role === 'entity') {
            thinkingCard.closed = true;
            thinkingCard.querySelector('.thinking-body').style.opacity = '0.7';
          }
        };
        pendingThinkingClose = closeWatcher;
      } catch (err) {}
    });
    // Ego speech — fragments grow a REAL entity bubble, replaced by the
    // durable entry on arrival. Raw accumulates; the render strips <t>
    // stamps exactly as appendSessionEntry does (they never show).
    var streamRaw = '';
    es.addEventListener('flux_turn_done', function() {
      // Converge on the durable interleaved order (the split entries
      // carry per-piece timestamps the live stream can't).
      try {
        hideGenerating();
        loadTimeline();
      } catch (err) {}
    });
    es.addEventListener('flux_ego_stream', function(e) {
      try {
        var data = JSON.parse(e.data);
        if (!generatingEl || !generatingEl.classList.contains('entity')) {
          hideGenerating();
          generatingEl = document.createElement('div');
          generatingEl.className = 'flux-entry entity';
          generatingEl.dataset.ts = String(Date.now()); // ordered inserts below it
          // One block-level text node — same shape as the durable entry
          // that replaces it (the two-span shape renders one word per
          // line during streaming).
          generatingEl.innerHTML = '<div class="flux-gen-text"></div>';
          timeline.appendChild(generatingEl);
        }
        streamRaw += data.fragment;
        var txt = generatingEl.querySelector('.flux-gen-text');
        txt.textContent = streamRaw.replace(/<t>[^<]*<\\/t>\\s*/g, '');
        follow();
      } catch (err) {}
    });
    // Hook entry rendering so an entity response finalizes the open thinking card.
    var pendingThinkingClose = null;
    var origAppendEntry = appendEntry;
    appendEntry = function(entry) {
      origAppendEntry(entry);
      if (pendingThinkingClose && entry.role === 'entity') {
        pendingThinkingClose(entry);
        pendingThinkingClose = null;
      }
    };
    // Retire an open thinking card. Fired on ego replies AND user
    // messages. The streamed card is EPHEMERAL live-view: once the real
    // Ego entry arrives it carries the same thinking as its own
    // collapsible block — keeping the card too double-rendered every
    // turn, so the card is REMOVED, not dimmed.
    function finalizeThinkingCard() {
      if (thinkingCard && !thinkingCard.closed) {
        thinkingCard.closed = true;
        var wrap = thinkingCard.closest('.flux-entry');
        if (wrap) wrap.remove();
        thinkingCard = null;
      }
    }
    es.addEventListener('flux_entry', function(e) {
      try {
        var entry = JSON.parse(e.data);
        // Durable-timeline rows carry role; dialogue broadcasts carry kind.
        // Route to the matching renderer.
        if (entry.kind && !entry.role) {
          if (entry.kind === 'ego' || entry.kind === 'user') {
            finalizeThinkingCard();
            streamRaw = '';
            hideGenerating();
          }
          appendSessionEntry(entry);
        }
        else {
          if (entry.role === 'entity') finalizeThinkingCard();
          appendEntry(entry);
        }
      } catch (err) {}
    });
    es.addEventListener('flux_generating', function(e) {
      try { finalizeThinkingCard(); showGenerating(); } catch (err) {}
    });
    es.addEventListener('flux_toast', function(e) {
      // Toasts disabled: Subconscious escalations read as uninvited
      // notifications. The broadcast stays on the
      // wire; re-enabling is restoring this handler.
      try { JSON.parse(e.data); } catch (err) {}
    });
    es.addEventListener('flux_organ_health', function(e) {
      try {
        var data = JSON.parse(e.data);
        if (data.organs) renderOrganHealth(data.organs);
      } catch (err) {}
    });
    es.addEventListener('flux_tool_call', function(e) {
      try {
        var data = JSON.parse(e.data);
        var div = document.createElement('div');
        div.className = 'flux-entry tool-wrap';
        if (data.toolCallId) div.dataset.toolCallId = data.toolCallId;
        var formattedArgs = data.args;
        try { formattedArgs = JSON.stringify(JSON.parse(data.args), null, 2); } catch (ex) {}
        div.innerHTML =
          '<div class="tool">' +
            '<div class="tool-header">' +
              '<span class="tool-icon">&#9881;</span>' +
              '<span class="tool-name">' + escapeHtml(data.name) + '</span>' +
              '<span class="tool-toggle">&#9660;</span>' +
            '</div>' +
            '<div class="tool-args">' + escapeHtml(formattedArgs) + '</div>' +
            '<div class="tool-result' + (data.isError ? ' error' : '') + '">' +
              '<div class="tool-result-label">' + (data.isError ? 'Error' : 'Output') + '</div>' +
              escapeHtml(data.result) +
            '</div>' +
          '</div>';
        wireToolToggle(div);
        addToTimeline(div, data.timestamp || new Date().toISOString());
        follow();
      } catch (err) {}
    });
    es.addEventListener('flux_tool_result', function(e) {
      try {
        var data = JSON.parse(e.data);
        if (fillToolResult(data.toolCallId, data.result, data.isError, data.metadata)) follow();
      } catch (err) {}
    });

    // Mood strip — poll the status endpoint and render the four axes live.
    var moodStrip = document.getElementById('flux-mood-strip');
    var MOOD_AXES = ['valence', 'arousal', 'dominance'];
    var MOOD_LABELS = {
      valence: 'Valence', arousal: 'Arousal', dominance: 'Dominance'
    };
    var MOOD_QUAL = {
      valence: function(v){ return v > 0.1 ? 'positive' : v < -0.1 ? 'negative' : 'neutral'; },
      arousal: function(v){ return v > 0.1 ? 'alert' : v < -0.1 ? 'calm' : 'neutral'; },
      dominance: function(v){ return v > 0.1 ? 'in control' : v < -0.1 ? 'adrift' : 'neutral'; }
    };
    function moodColor(v) {
      if (v > 0.05) return '#22c55e';
      if (v < -0.05) return '#3b82f6';
      return '#6b7280';
    }
    function renderMoodStrip(state) {
      if (!state) { moodStrip.innerHTML = ''; return; }
      moodStrip.innerHTML = MOOD_AXES.map(function(axis) {
        var v = state[axis] || 0;
        var abs = Math.abs(v);
        var widthPct = abs * 50;
        var left = v >= 0 ? '50%' : (50 - widthPct) + '%';
        return '<div class="mood-axis">' +
          '<span class="mood-axis-label">' + MOOD_LABELS[axis] + '</span>' +
          '<div class="mood-axis-row">' +
            '<div class="mood-axis-bar">' +
              '<div class="mood-axis-fill" style="left:' + left + '; width:' + widthPct + '%; background:' + moodColor(v) + ';"></div>' +
            '</div>' +
            '<span class="mood-axis-value">' + (v >= 0 ? '+' : '') + v.toFixed(2) + '</span>' +
          '</div>' +
        '</div>';
      }).join('');
    }
    // Sensory Organ health strip — check-engine dots under the PAD
    // meters. Green = known good, red = known dead (endpoint refuses),
    // yellow = evidence something's off, verdict unknown (server up but
    // stream silent, or degraded). Rendered from the status poll AND
    // the flux_organ_health SSE event (30s monitor ticks).
    var organHealthEl = document.getElementById('flux-organ-health');
    function renderOrganHealth(organs) {
      const el = document.getElementById('flux-organ-health');
      if (!el) return;
      // Empty report = mid-restart broadcast, not "no organs" — never
      // wipe a populated strip on it.
      if (!organs || !organs.length) return;
      el.innerHTML = organs.map(function (o) {
        const off = o.enabled === false;
        const st = o.health && o.health.state ? o.health.state : 'green';
        const title = off
          ? o.organId + ' — disabled (tap to enable)'
          : o.organId + (o.health && o.health.detail
            ? ' — ' + o.health.detail + ' (tap to disable)'
            : ' (tap to disable)');
        var inner =
          '<span class="organ-health-item' + (off ? ' organ-off' : '') + '"' +
          ' data-organ="' + escapeHtml(o.organId) + '"' +
          ' title="' + escapeHtml(title) + '" role="button" tabindex="0" style="cursor:pointer">' +
          (off ? '' : '<span class="organ-health-dot ' + st + '"></span>') +
          escapeHtml(o.organId);
        if (o.organId === 'motion-vision' && !off && window.PsycherosFluxEyes && window.PsycherosFluxEyes.active) {
          inner += ' <span class="organ-flip" data-flip="1" title="Switch front/back camera" role="button" tabindex="0">⇄</span>';
        }
        inner += '</span>';
        return inner;
      }).join('');
    }

    // Chip taps toggle the organ; the flip glyph swaps the browser camera.
    document.addEventListener('click', function (e) {
      var flip = e.target.closest && e.target.closest('[data-flip]');
      if (flip) {
        e.stopPropagation();
        window.PsycherosFluxEyes && window.PsycherosFluxEyes.flipCamera();
        return;
      }
      var chip = e.target.closest && e.target.closest('.organ-health-item[data-organ]');
      if (!chip) return;
      chip.style.opacity = '0.4';
      fetch('/api/flux/organs/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organId: chip.getAttribute('data-organ') }),
      }).then(function (r) { return r.json(); }).then(function (d) {
        if (!d || d.ok === false) { chip.style.opacity = ''; return; }
        // Optimistic local flip — the server list races the Flux restart
        // a live toggle triggers; the 30s health SSE reconciles truth.
        const off = d.off === true;
        chip.classList.toggle('organ-off', off);
        const dot = chip.querySelector('.organ-health-dot');
        if (off && dot) dot.remove();
        chip.style.opacity = '';
      }).catch(function () { chip.style.opacity = ''; });
    });

    function fetchMood() {
      fetch('/api/flux/status').then(function(r) { return r.json(); }).then(function(d) {
        if (d.moodState) renderMoodStrip(d.moodState);
        if (d.organHealth) renderOrganHealth(d.organHealth);
        var state = d.state || (d.active ? 'running' : 'stopped');
        var badge = document.getElementById('flux-badge');
        if (badge) {
          badge.textContent = state === 'running' ? 'Running' : state === 'paused' ? 'Paused' : 'Stopped';
          badge.className = 'flux-badge ' + state;
        }
        var btnStart = document.getElementById('flux-btn-start');
        var btnPause = document.getElementById('flux-btn-pause');
        var btnStop = document.getElementById('flux-btn-stop');
        if (btnStart) {
          btnStart.disabled = state === 'running';
          btnStart.textContent = state === 'paused' ? 'Resume' : 'Start';
        }
        if (btnPause) btnPause.disabled = state !== 'running';
        if (btnStop) btnStop.disabled = state === 'stopped';
      }).catch(function() {});
    }
    async function fluxControl(action) {
      try {
        var res = await fetch('/api/flux/' + action, { method: 'POST' });
        var data = await res.json();
        // Immediate UI update, then the poll will confirm.
        fetchMood();
      } catch (e) {
        console.error('flux control failed', e);
      }
    }
    async function fluxClear() {
      if (!confirm('Clear the workspace? This wipes all observations, the timeline, and texture summaries. My dialogue memory and mood are preserved.')) return;
      try {
        await fetch('/api/flux/clear', { method: 'POST' });
        // Wipe the visible timeline immediately.
        timeline.innerHTML = '';
        showToast('workspace cleared — fresh slate');
      } catch (e) {
        console.error('flux clear failed', e);
      }
    }
    fetchMood();
    setInterval(fetchMood, 4000);
  </script>
</body>
</html>`;
}

/**
 * Flux settings card — opt-in toggle, presence cadences, promotion
 * thresholds, and the organ registry. Follows the settings-view /
 * theme-section / toggle-label patterns used by the other cards.
 *
 * FluxSettings type imported from entity-flux; values are server-
 * rendered into the form. The inline save script POSTs the collected
 * object to /api/flux/settings.
 */
/**
 * The plugin Sensory Organs' declared settings, rendered under the
 * built-in organs field. Descriptors come from the last composition's
 * discovery (empty until Flux has started once this boot); values are
 * the saved settings merged over each field's default — hand-editing
 * flux-settings.json and this UI write the same place. Field inputs
 * carry `data-so-setting="<id>.<key>"`, collected by saveFluxSettings.
 */
/** One job's model-hookup card for the Hookups tab. Values render from
 *  the saved hookup (API key MASKED — the server preserves the real key
 *  when the masked value round-trips); an empty card = "no entry, this
 *  job rides the profile's worker model." */
/** What each Subconscious job IS — shown on its card so the fields
 *  mean something to a human. */
const FLUX_JOB_DESCRIPTIONS: Record<string, string> = {
  noticing:
    "The salience narrator — reads what the senses reported and decides what's worth surfacing or waking the Ego for. The busiest job; a fast small model suits it.",
  musing:
    "The idle interior voice — quiet murmurs, and the occasional proposal worth saying out loud.",
  reverie:
    "Mind-wandering — mood-directed memory surfacing and daydreams. Dreams ride this hookup too.",
  compaction:
    "Compresses recent observations into rolling texture summaries — the working context the smaller systems carry.",
};

function renderFluxHookupCard(
  job: string,
  hookup: import("../../../entity-flux/src/mod.ts").ModelHookup | undefined,
): string {
  const h = hookup;
  const attr = (field: string) =>
    `data-hookup="${escapeHtml(job)}.${escapeHtml(field)}"`;
  const val = (field: string) =>
    (h && (h as unknown as Record<string, unknown>)[field]) ??
      "";
  const num = (field: string) =>
    (h?.params?.[field as "temperature"] as number | undefined) ?? "";
  return `<div class="llm-fields flux-hookup-card" style="border:1px solid var(--c-border);border-radius:8px;padding:12px;margin-bottom:12px;">
    <div class="theme-section-title" style="font-size:0.95em;">${
    escapeHtml(job)
  }</div>
    <p class="theme-section-desc">${
    escapeHtml(FLUX_JOB_DESCRIPTIONS[job] ?? "")
  }</p>
    <div class="llm-fields">
      <div class="llm-field">
        <label>Endpoint URL</label>
        <input type="text" ${
    attr("url")
  } class="input-field llm-input" placeholder="http://localhost:8080/v1/chat/completions" value="${
    escapeHtml(String(val("url")))
  }">
      </div>
      <div class="llm-field">
        <label>Model</label>
        <input type="text" ${
    attr("model")
  } class="input-field llm-input" placeholder="gemma-4-31b-it" value="${
    escapeHtml(String(val("model")))
  }">
      </div>
      <div class="llm-field">
        <label>API key <span class="theme-section-desc">(optional — local servers don\'t need one; masked after save)</span></label>
        <input type="text" ${
    attr("apiKey")
  } class="input-field llm-input" autocomplete="off" value="${
    escapeHtml(h?.apiKey ? maskApiKey(h.apiKey) : "")
  }">
      </div>
    </div>
    <details ${
    h?.thinkingEnabled ? "open" : ""
  } style="margin-top:8px;"><summary class="theme-section-desc" style="cursor:pointer;font-size:12px;">Sampling &amp; thinking</summary>
      <div class="llm-fields" style="margin-top:8px;">
        <div class="llm-field">
          <label>Temperature</label>
          <input type="number" ${
    attr("temperature")
  } class="input-field llm-input" min="0" max="2" step="0.05" value="${
    num("temperature")
  }">
        </div>
        <div class="llm-field">
          <label>top_p</label>
          <input type="number" ${
    attr("top_p")
  } class="input-field llm-input" min="0" max="1" step="0.05" value="${
    num("top_p")
  }">
        </div>
        <div class="llm-field">
          <label>top_k</label>
          <input type="number" ${
    attr("top_k")
  } class="input-field llm-input" min="0" step="1" value="${num("top_k")}">
        </div>
        <div class="llm-field">
          <label>Max tokens</label>
          <input type="number" ${
    attr("max_tokens")
  } class="input-field llm-input" min="16" step="16" value="${
    num("max_tokens")
  }">
        </div>
        <div class="llm-field">
          <label style="display:flex;align-items:center;gap:var(--sp-2);cursor:pointer;">
            <input type="checkbox" ${attr("thinkingEnabled")} ${
    h?.thinkingEnabled ? "checked" : ""
  }>
            <span>Enable model thinking</span>
          </label>
          <span class="llm-field-hint">Off by default — Gemma-family models return empty content with thinking on. Flip only for models whose answer depends on it.</span>
        </div>
      </div>
    </details>
    <div style="margin-top:8px;">
      <button class="btn" style="width:fit-content;align-self:flex-start;padding:4px 14px;font-size:13px;" onclick="testFluxHookup('${
    escapeHtml(job)
  }', this)">Test connection</button>
    </div>
  </div>`;
}

/** The Sensory tab: one card per declared Sensory Organ (shipped
 *  first, then discovered plugins) — an enable toggle plus the
 *  organ-declared fields. Fields beyond the first four collapse behind
 *  an Advanced disclosure so the top of each card is what you must set
 *  (descriptor order is authored accordingly). */
function renderFluxSensoryCards(
  settings: import("../../../entity-flux/src/mod.ts").FluxSettings,
): string {
  // Shipped senses' descriptors are compile-time constants — their
  // cards render ALWAYS (never gated on a Flux start this boot).
  // Plugin descriptors come from discovery (post-first-start by
  // nature). Shipped first, plugins deduped behind them.
  const discovered = getSensoryOrganPluginDescriptors();
  const shippedIds = new Set(["motion-vision", "system-state"]);
  const descriptors = [
    { id: "motion-vision", fields: motionVisionSettingsFields },
    { id: "system-state", fields: systemStateSettingsFields },
    ...discovered.filter((d) => !shippedIds.has(d.id)),
  ];
  const known = new Set<string>(descriptors.map((d) => d.id));
  // Any enabled id WITHOUT a card (a plugin before the first Flux start
  // of the boot) keeps a manual text input.
  const extras = settings.enabledOrgans.filter((id) => !known.has(id));
  const cards = [
    ...descriptors.map((d) => ({
      id: d.id,
      fields: d.fields,
      desc: "",
    })),
  ];
  const renderField = (
    id: string,
    f: SensoryOrganSettingField,
    values: Record<string, unknown>,
  ) => {
    const value = values[f.key] ?? f.default ?? "";
    const attr = `data-so-setting="${escapeHtml(id)}.${escapeHtml(f.key)}"`;
    let control = "";
    if (f.type === "toggle") {
      control =
        `<label style="display:flex;align-items:center;gap:var(--sp-2);cursor:pointer;"><input type="checkbox" ${attr}${
          value ? " checked" : ""
        }><span>${escapeHtml(f.label)}</span></label>`;
    } else if (f.type === "select") {
      control = `<select ${attr} class="input-field llm-input">${
        (f.options ?? []).map((o) =>
          `<option value="${escapeHtml(o.value)}"${
            String(o.value) === String(value) ? " selected" : ""
          }>${escapeHtml(o.label)}</option>`
        ).join("")
      }</select>`;
    } else if (f.type === "number") {
      control =
        `<input type="number" ${attr} class="input-field llm-input" value="${
          escapeHtml(String(value))
        }">`;
    } else {
      // The camera field gets a datalist (populated client-side from
      // /api/flux/camera-devices) — type-ahead with free-text fallback.
      const list = id === "motion-vision" && f.key === "visionDevice"
        ? ' list="flux-camera-devices"'
        : "";
      control =
        `<input type="text" ${attr}${list} class="input-field llm-input" value="${
          escapeHtml(String(value))
        }">`;
    }
    return `<div class="llm-field">${
      f.type === "toggle"
        ? control
        : `<label>${escapeHtml(f.label)}</label>${control}`
    }${
      f.help ? `<span class="llm-field-hint">${escapeHtml(f.help)}</span>` : ""
    }</div>`;
  };
  const cardsHtml = cards.map(({ id, fields, desc }) => {
    const enabled = settings.enabledOrgans.includes(id);
    const values = settings.sensoryOrganSettings?.[id] ?? {};
    const visible = fields.slice(0, 4).map((f) => renderField(id, f, values))
      .join("");
    const advanced = fields.length > 4
      ? `<details style="margin-top:8px;"><summary class="theme-section-desc" style="cursor:pointer;font-size:12px;">Advanced (${
        fields.length - 4
      })</summary><div class="llm-fields" style="margin-top:8px;">${
        fields.slice(4).map((f) => renderField(id, f, values)).join("")
      }</div></details>`
      : "";
    return `<div class="flux-organ-card" style="border:1px solid var(--c-border);border-radius:8px;padding:12px;margin-bottom:12px;${
      enabled ? "" : "opacity:0.6;"
    }">
      <div style="display:flex;align-items:center;gap:var(--sp-3);margin-bottom:6px;">
        <label class="toggle-label">
          <input type="checkbox" data-flux-organ="${
      escapeHtml(id)
    }" role="switch" aria-label="Enable ${escapeHtml(id)}"${
      enabled ? " checked" : ""
    }>
          <span class="toggle-slider"></span>
          <span>${escapeHtml(id)}</span>
        </label>
        ${
      desc
        ? `<span class="theme-section-desc" style="font-size:11px;">${
          escapeHtml(desc)
        }</span>`
        : ""
    }
      </div>
      ${visible}
      ${advanced}
    </div>`;
  }).join("");
  return `<datalist id="flux-camera-devices"></datalist>
  ${cardsHtml}
  <div class="llm-field" style="margin-top:10px;">
      <label for="flux-organs-extra">Additional Sensory Organ IDs (comma-separated)</label>
      <input type="text" id="flux-organs-extra" class="input-field llm-input" placeholder="plugin ids without a card above (before their first Flux start)" value="${
    escapeHtml(extras.join(", "))
  }">
      <span class="llm-field-hint">Plugins are discovered from .psycheros/sensory-organs/ at Flux start; their cards appear here after the first start.</span>
    </div>`;
}

/** Look source labels (hub cards + edit views). */
const SOURCE_LABELS: Record<string, string> = {
  vrm: "3D model",
  sprites: "Sprite set",
  image: "Image",
};

/** The author's guide to connecting a custom avatar pipeline (Live2D, a
 * PNGTuber app, another renderer) — linked from the create-look form. */
const AVATAR_PIPELINE_GUIDE =
  "https://github.com/PsycherosAI/Psycheros/blob/main/packages/psycheros/docs/avatar-pipelines.md";

/** An avatar source a plugin declares (manifest `avatarSources`). */
export type PluginAvatarSource = {
  source: string;
  pluginName: string;
  enabled: boolean;
};

/** What a source is called on a card or chip: a built-in by its name, a
 * plugin's pipeline by the plugin's name (the id is a slug nobody
 * reads as a word). The bare id stands only when no plugin declares it. */
function sourceLabel(
  source: string,
  pluginSources: PluginAvatarSource[] = [],
): string {
  if (SOURCE_LABELS[source]) return SOURCE_LABELS[source];
  const plugin = pluginSources.find((p) => p.source === source);
  return plugin
    ? `Custom pipeline · ${plugin.pluginName}`
    : `Custom pipeline (${source})`;
}

/** The six mood umbrellas — the quick-pick row in a sprites look's view. */
const UMBRELLAS: Array<[string, string]> = [
  ["joy", "Joy"],
  ["sadness", "Sadness"],
  ["anger", "Anger"],
  ["fear", "Fear"],
  ["surprise", "Surprise"],
  ["affection", "Affection"],
];

/**
 * Avatar display settings fragment (GET /fragments/settings/avatar).
 *
 * Controls are wired to window.PsycherosAvatar (web/js/avatar.js, loaded
 * once in the app shell) — fragment inline scripts never execute.
 */
/** Motion-clip rows (shared by the hub's shared library and a look's
 * override layer). The idle rule mirrors avatar-vrm.js's pool filter —
 * shown as a badge, since the convention is the vocabulary; own rows
 * that shadow a shared filename carry an "override" badge. */
function renderAnimationRows(
  animations: Array<
    import("../avatar/mod.ts").MotionPoolEntry
  >,
): string {
  return animations.map((a) => {
    const base = a.file.replace(/\.(bvh|vrma)$/i, "");
    const idle = /^(neutral|.*idle)/i.test(base) &&
      !/sit|kneel|lay/i.test(a.file);
    const kb = a.size > 1048576
      ? (a.size / 1048576).toFixed(1) + " MB"
      : Math.max(1, Math.round(a.size / 1024)) + " KB";
    const badge = (text: string, color: string) =>
      `<span style="font-size:10px;color:var(--c-${color});border:1px solid var(--c-${color});border-radius:2px;padding:0 4px;white-space:nowrap;">${text}</span>`;
    return `<div style="display:flex;align-items:center;gap:0.5rem;padding:0.3rem 0;border-bottom:1px solid var(--c-border);">
      <span style="font-family:var(--font-mono);font-size:var(--font-size-xs);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${a.file}">${a.file}</span>` +
      (idle ? badge("idle", "success") : "") +
      (a.own && a.overrides ? badge("override", "highlight") : "") +
      `<span class="theme-section-desc" style="white-space:nowrap;">${a.kind} · ${kb}</span>
      <button class="btn" style="border:none;background:transparent;color:var(--c-error);padding:0 0.45rem;cursor:pointer;" onclick="PsycherosAvatar.deleteAnimationFromUI('${a.file}')" title="Remove ${a.file}">✕</button>
    </div>`;
  }).join("");
}

export function renderAvatarSettings(
  settings: import("../avatar/mod.ts").AvatarSettings,
  looks: import("../avatar/mod.ts").Look[],
  moodModelOnDiskFlag: boolean,
  /** The shared motion library's manifest — rendered at the hub when
   * any 3D look exists (null otherwise). */
  sharedAnimations: {
    animations: Array<
      import("../avatar/mod.ts").MotionPoolEntry
    >;
  } | null = null,
  /** Every avatar source an installed plugin declares — the look cards
   * name a custom pipeline by its plugin. */
  pluginSources: PluginAvatarSource[] = [],
): string {
  const sideOption = (value: string, label: string) =>
    `<option value="${value}"${
      settings.side === value ? " selected" : ""
    }>${label}</option>`;

  // The looks hub (LLM-profile-hub pattern): one card per discovered
  // look, opening its own edit sub-view. The directory IS the look —
  // this grid is a disk scan, not a settings map. The hub renders even
  // while the avatar system is off: managing the wardrobe with the
  // curtain closed is legitimate.
  const lookCards = looks.map((look) => {
    const isDefault = look.key === settings.defaultLook;
    const emote = look.emoteTrigger
      ? ` — emotes: ${
        look.emoteTrigger === "speech" ? "speaking" : look.emoteTrigger
      }`
      : "";
    return `
    <a class="settings-hub-card ${isDefault ? "settings-hub-card--active" : ""}"
       hx-get="/fragments/settings/avatar/looks/${escapeHtml(look.key)}"
       hx-target="#chat"
       hx-swap="innerHTML">
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">${escapeHtml(look.name)}${
      isDefault ? " ●" : ""
    }</span>
        <span class="settings-hub-card-desc">
          ${sourceLabel(look.source, pluginSources)}${emote}
          ${
      isDefault ? ' <span class="badge badge--active">Default</span>' : ""
    }
        </span>${
      look.description
        ? `
        <span class="settings-hub-card-desc" style="display:block;">${
          escapeHtml(look.description)
        }</span>`
        : ""
    }
      </div>
      <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="9 18 15 12 9 6"/>
      </svg>
    </a>`;
  }).join("");

  const modelNote = moodModelOnDiskFlag
    ? `<span class="settings-status visible success" style="display:inline;">Mood model downloaded</span>`
    : `<span class="settings-status visible error" style="display:inline;">Mood model not downloaded</span> — provision it in <a href="/fragments/settings/flux" hx-get="/fragments/settings/flux" hx-target="#chat" hx-swap="innerHTML">Settings &gt; Flux</a> (Flux does not need to be enabled)`;

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Stage</h1>
        <p class="settings-desc">Avatar and scene settings</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    ${renderStageTabs("avatar")}

    <section class="theme-section">
      <div class="theme-section-title">Avatar</div>
      <p class="theme-section-desc">The master switch for the whole avatar system — the entity's avatar tool, its awareness stanza, and the display. Disabling it hides everything but erases nothing. The display toggle also lives in the action drawer.</p>
      <div class="llm-field-group">
        <label class="toggle-label">
          <input type="checkbox" id="avatar-enabled" role="switch" aria-label="Enable the avatar system" onchange="PsycherosAvatar.saveEnabledFromUI()"${
    settings.enabled ? " checked" : ""
  }>
          <span class="toggle-slider"></span>
          <span class="toggle-text">Enabled — show the avatar immediately when switched on</span>
        </label>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Looks</div>
      <p class="theme-section-desc">Each look is its own directory — its own sprite set or 3D model, and its files live and die with it. Open a look to manage everything about it. The marked look is the everyday default, worn everywhere the entity hasn't dressed for a specific conversation (the avatar tool outfits a conversation until reset). Looks without their own animations folder share the common animation pool.</p>
      <div class="settings-hub-grid">
        ${lookCards}
        <button class="settings-hub-card settings-hub-card-add"
          hx-get="/fragments/settings/avatar/looks/new"
          hx-target="#chat"
          hx-swap="innerHTML">
          <div class="settings-hub-card-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="12" y1="5" x2="12" y2="19"/>
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </div>
          <div class="settings-hub-card-body">
            <span class="settings-hub-card-title">Add Look</span>
            <span class="settings-hub-card-desc">Create a new look</span>
          </div>
        </button>
      </div>
      ${
    looks.length
      ? `<div class="llm-field-group" style="max-width:340px;">
        <label class="llm-label" for="avatar-default-look">Default look:</label>
        <select id="avatar-default-look" class="input-field llm-input" onchange="PsycherosAvatar.makeDefaultLookFromUI()">
          ${
        looks.map((look) =>
          `<option value="${escapeHtml(look.key)}"${
            look.key === settings.defaultLook ? " selected" : ""
          }>${escapeHtml(look.name)}</option>`
        ).join("")
      }
        </select>
      </div>`
      : ""
  }
    </section>
${
    sharedAnimations
      ? `
    <section class="theme-section" id="anim-section" data-pool="shared">
      <div class="theme-section-title">Shared animations</div>
      <p class="theme-section-desc">The motion library every 3D look reads. Neutral- or idle-named clips form the standing rest cycle; emotion-named ones play on matching beats; a trailing number is a take. A look can override any of these by name or add its own (its settings page).</p>
      <div class="llm-field-group">
        <input type="file" id="anim-file" class="settings-file-input" accept=".bvh,.vrma" multiple>
        <button class="btn" onclick="PsycherosAvatar.uploadAnimationsFromUI()">Upload animations</button>
        <span id="anim-status" class="settings-status"></span>
      </div>
      <details style="margin-top:0.5rem;">
        <summary class="theme-section-desc">${sharedAnimations.animations.length} clips${
        sharedAnimations.animations.length ? " — show list" : ""
      }</summary>
        <div class="llm-field-group">${
        renderAnimationRows(sharedAnimations.animations) ||
        `<p class="theme-section-desc">No clips yet.</p>`
      }</div>
      </details>
    </section>`
      : ""
  }

    <div id="avatar-config-sections"${
    settings.enabled ? "" : ` style="display:none;"`
  }>
    <section class="theme-section">
      <div class="theme-section-title">Layout</div>
      <p class="theme-section-desc">The avatar sits behind the conversation. On widescreen displays the conversation becomes a column beside it; on narrow displays it stacks below the avatar.</p>
      <div class="llm-field-group" id="avatar-vnlock-group"${
    settings.mode === "on" ? "" : ` style="display:none;"`
  }>
        <label class="toggle-label">
          <input type="checkbox" id="avatar-vnlock" role="switch" aria-label="Lock to the stacked visual-novel layout" onchange="PsycherosAvatar.saveVnLockFromUI()"${
    settings.vnLock ? " checked" : ""
  }>
          <span class="toggle-slider"></span>
          <span class="toggle-text">Visual novel lock — always stack the conversation below the avatar, even on widescreen displays</span>
        </label>
      </div>
      <div class="llm-field-group" id="avatar-voice-focus-group"${
    settings.mode === "on" && !settings.vnLock ? "" : ` style="display:none;"`
  }>
        <label class="toggle-label">
          <input type="checkbox" id="avatar-voice-focus" role="switch" aria-label="Keep the conversation beside the avatar during voice calls" onchange="PsycherosAvatar.saveVoiceFocusFromUI()"${
    settings.voiceFocus === "chat" ? " checked" : ""
  }>
          <span class="toggle-slider"></span>
          <span class="toggle-text">Keep the conversation beside the avatar during voice calls — voice calls center the avatar by default; this keeps the chat visible beside it</span>
        </label>
      </div>
      <div class="llm-field-group" id="avatar-side-group"${
    settings.mode === "on" && !settings.vnLock ? "" : ` style="display:none;"`
  }>
        <label class="llm-label" for="avatar-side">Side-by-side avatar:</label>
        <select id="avatar-side" class="input-field llm-input" onchange="PsycherosAvatar.saveFromUI()">
          ${sideOption("left", "Left")}
          ${sideOption("right", "Right")}
        </select>
      </div>
      <div class="llm-field-group" id="avatar-side-col-width-group"${
    settings.mode === "on" && !settings.vnLock ? "" : ` style="display:none;"`
  }>
        <label class="llm-label" for="avatar-side-col-width">Side-by-side chat area width:</label>
        <input type="range" id="avatar-side-col-width" min="40" max="80" step="1" value="${
    settings.sideColumnWidth ?? 60
  }" oninput="document.getElementById('avatar-side-col-width-value').textContent = this.value" onchange="PsycherosAvatar.saveSliderFromUI('sideColumnWidth', 'avatar-side-col-width')">
        <span id="avatar-side-col-width-value">${
    settings.sideColumnWidth ?? 60
  }</span>
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="avatar-vn-text-scale">Stacked text size:</label>
        <input type="range" id="avatar-vn-text-scale" min="0.75" max="1.3" step="0.05" value="${
    settings.vnTextScale ?? 1
  }" oninput="document.getElementById('avatar-vn-text-scale-value').textContent = this.value" onchange="PsycherosAvatar.saveSliderFromUI('vnTextScale', 'avatar-vn-text-scale')">
        <span id="avatar-vn-text-scale-value">${
    settings.vnTextScale ?? 1
  }</span>
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="avatar-vn-msg-spacing">Stacked text vertical spacing:</label>
        <input type="range" id="avatar-vn-msg-spacing" min="0.5" max="2" step="0.1" value="${
    settings.vnMessageSpacing ?? 1
  }" oninput="document.getElementById('avatar-vn-msg-spacing-value').textContent = this.value" onchange="PsycherosAvatar.saveSliderFromUI('vnMessageSpacing', 'avatar-vn-msg-spacing')">
        <span id="avatar-vn-msg-spacing-value">${
    settings.vnMessageSpacing ?? 1
  }</span>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Emotes</div>
      <p class="theme-section-desc">Automatic avatar emotes via mood classification on messages; emote displays for N loops (vrm) or N seconds (sprite), when window is active. Toolcalled emotes override automatic emotes. Individual looks can have customized emote behavior.</p>
      <div class="llm-field-group">
        <label class="llm-label" for="avatar-emote-trigger">When emotes show</label>
        <select id="avatar-emote-trigger" class="input-field llm-input" onchange="PsycherosAvatar.saveFromUI()">
          <option value="speech"${
    settings.emote.trigger === "speech" ? " selected" : ""
  }>While speaking (voice)</option>
          <option value="messages"${
    settings.emote.trigger === "messages" ? " selected" : ""
  }>Every message</option>
          <option value="never"${
    settings.emote.trigger === "never" ? " selected" : ""
  }>Never — only the entity's own emote calls</option>
        </select>
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="avatar-emote-loops">Emote display loops (VRM):</label>
        <input type="number" id="avatar-emote-loops" class="input-field llm-input" style="max-width:90px;" min="1" max="10" value="${settings.emote.windowLoops}" onchange="PsycherosAvatar.saveEmoteWindowsFromUI()">
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="avatar-emote-seconds">Emote display seconds (sprites):</label>
        <input type="number" id="avatar-emote-seconds" class="input-field llm-input" style="max-width:90px;" min="1" max="60" value="${settings.emote.windowSeconds}" onchange="PsycherosAvatar.saveEmoteWindowsFromUI()">
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="avatar-emote-residual">Lingering expression (VRM)</label>
        <input type="range" id="avatar-emote-residual" min="0" max="100" step="5" value="${
    Math.round((settings.emote.residual ?? 0.4) * 100)
  }" oninput="document.getElementById('avatar-emote-residual-value').textContent = this.value + '%'" onchange="PsycherosAvatar.saveEmoteWindowsFromUI()">
        <span id="avatar-emote-residual-value">${
    Math.round((settings.emote.residual ?? 0.4) * 100)
  }%</span>
      </div>
      <div class="llm-field-group">
        ${modelNote}
      </div>
    </section>

    </div>

  </div>
</div>`;
}

/** The lighting-preset options (None + the six shipped + customs), for
 * the scene and variation selects. */
function lightingOptions(
  selected: string | null,
  customLights: Array<
    import("../stage/mod.ts").CustomLight
  > = [],
): string {
  const none = `<option value=""${
    !selected ? " selected" : ""
  }>None — unlit</option>`;
  const presets = LIGHTING_PRESETS.map((p) =>
    `<option value="${p.id}"${
      selected === p.id ? " selected" : ""
    }>${p.name}</option>`
  ).join("");
  const customs = customLights.length
    ? customLights.map((c) =>
      `<option value="${escapeHtml(c.id)}"${
        selected === c.id ? " selected" : ""
      }>${escapeHtml(c.name)}</option>`
    ).join("")
    : "";
  return none + presets + customs;
}

function directionOptions(selected: string): string {
  return LIGHT_DIRECTIONS.map((d) =>
    `<option value="${d}"${selected === d ? " selected" : ""}>${d}</option>`
  ).join("");
}

/** One custom-light row — compact inline editor + live sphere preview
 * (stage.js renders + derives the sprite recipe text). */
function customLightRow(
  light: import("../stage/mod.ts").CustomLight,
  index: number,
): string {
  const p = `stage-light-${index}`;
  const groupTitle = (text: string) =>
    `<div class="llm-label" style="margin:0.6rem 0 0.1rem;font-size:var(--font-size-xs);color:var(--c-text-muted, inherit);">${text}</div>`;
  const field = (label: string, control: string) =>
    `<div style="margin-top:0.25rem;"><span class="llm-field-hint" style="display:block;margin-bottom:0.15rem;">${label}</span>${control}</div>`;
  return `
<details class="stage-light-row" data-id="${
    escapeHtml(light.id)
  }" style="border:1px solid var(--c-border);border-radius:var(--radius-md,8px);padding:0.35rem 0.75rem;margin-bottom:0.35rem;">
  <summary style="cursor:pointer;display:flex;align-items:center;gap:0.5rem;list-style:none;">
    <span style="width:12px;height:12px;border-radius:50%;background:${
    escapeHtml(light.keyColor)
  };display:inline-block;border:1px solid var(--c-border);"></span>${
    light.secondColor
      ? `<span style="width:12px;height:12px;border-radius:50%;background:${
        escapeHtml(light.secondColor)
      };display:inline-block;border:1px solid var(--c-border);"></span>`
      : ""
  }<strong>${escapeHtml(light.name)}</strong>
    <span class="theme-section-desc" style="margin:0;">— ${
    escapeHtml(light.keyDirection)
  } key${light.secondColor ? " + second" : ""}, shade ${
    light.shadeDepth.toFixed(2)
  }</span>
  </summary>
  <div style="display:flex;gap:0.75rem;align-items:flex-start;flex-wrap:wrap;padding-top:0.5rem;">
    <div style="flex-shrink:0;">
      <canvas class="stage-light-preview-3d" width="180" height="120" style="border-radius:6px;background:#111;display:block;"></canvas>
      <p class="llm-field-hint" style="margin:0.15rem 0 0.5rem;">3D avatar</p>
      <canvas class="stage-light-preview-2d" width="180" height="120" style="border-radius:6px;background:#161616;display:block;"></canvas>
      <p class="llm-field-hint ${p}-sprite" style="margin:0.15rem 0 0;">Sprite</p>
    </div>
    <div style="flex:1;min-width:240px;">
      <input type="text" class="input-field llm-input ${p}-name" value="${
    escapeHtml(light.name)
  }" placeholder="Light name" style="margin-bottom:0.35rem;">
      ${groupTitle("Key light")}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.1rem 0.6rem;">
        ${
    field(
      "Color",
      `<input type="color" class="${p}-key-color" value="${
        escapeHtml(light.keyColor)
      }">`,
    )
  }
        ${
    field(
      "Intensity",
      `<input type="range" class="${p}-key-int" min="0.2" max="2.5" step="0.05" value="${light.keyIntensity}">`,
    )
  }
        ${
    field(
      "Direction",
      `<select class="input-field llm-input ${p}-key-dir">${
        directionOptions(light.keyDirection)
      }</select>`,
    )
  }
      </div>
      ${groupTitle("Second key (optional)")}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.1rem 0.6rem;">
        ${
    field(
      "Color",
      `<input type="color" class="${p}-second-color" value="${
        escapeHtml(light.secondColor ?? light.keyColor)
      }" ${light.secondColor ? "" : "data-off='1'"}>`,
    )
  }
        ${
    field(
      "Intensity",
      `<input type="range" class="${p}-second-int" min="0.2" max="2.5" step="0.05" value="${
        light.secondIntensity ?? 1.2
      }">`,
    )
  }
        ${
    field(
      "Direction",
      `<select class="input-field llm-input ${p}-second-dir">${
        directionOptions(light.secondDirection ?? "side-right")
      }</select>`,
    )
  }
      </div>
      ${groupTitle("Ambient")}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.1rem 0.6rem;">
        ${
    field(
      "Color",
      `<input type="color" class="${p}-ambient-color" value="${
        escapeHtml(light.ambientColor)
      }">`,
    )
  }
        ${
    field(
      "Intensity",
      `<input type="range" class="${p}-ambient-int" min="0" max="2" step="0.05" value="${light.ambientIntensity}">`,
    )
  }
      </div>
      ${groupTitle("Shading")}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.1rem 0.6rem;">
        ${
    field(
      "Shade depth (lower = deeper)",
      `<input type="range" class="${p}-shade" min="0.15" max="1" step="0.05" value="${light.shadeDepth}">`,
    )
  }
        ${
    field(
      "Sprite blend (2D only)",
      `<select class="input-field llm-input ${p}-sprite-blend">${
        SPRITE_BLEND_MODES.map((m) =>
          `<option value="${m}"${
            (light.spriteBlend ?? "soft-light") === m ? " selected" : ""
          }>${m}</option>`
        ).join("")
      }</select>`,
    )
  }
      </div>
      <div style="margin-top:0.6rem;">
        <button class="btn" style="color:var(--c-error);padding:0.15rem 0.5rem;" onclick="PsycherosStage.deleteCustomLight(${index})">Delete</button>
      </div>
    </div>
  </div>
</details>`;
}

/** The Stage card's tab row (the core-prompts tabs pattern — full-view
 * swaps into #chat, so sub-view routing stays uniform). */
function renderStageTabs(active: "avatar" | "scenes"): string {
  const tab = (id: "avatar" | "scenes", label: string) =>
    `<button class="settings-tab${
      active === id ? " active" : ""
    }" hx-get="/fragments/settings/stage/${id}" hx-target="#chat" hx-swap="innerHTML">${label}</button>`;
  return `<div class="settings-tabs">${tab("avatar", "Avatar")}${
    tab("scenes", "Scenes")
  }</div>`;
}

/**
 * The Stage card's Scenes tab (GET /fragments/settings/stage/scenes) —
 * the scene library hub (the looks-hub pattern): one card per discovered
 * scene, opening its own edit sub-view. The directory IS the scene. All
 * handlers are window.PsycherosStage (stage.js).
 */
export function renderScenesSettings(
  scenes: Array<
    import("../stage/mod.ts").Scene
  >,
  globals: import("../stage/mod.ts").StageGlobals,
  generators: Array<
    import("../llm/image-gen-settings.ts").ImageGenConfig
  > = [],
): string {
  const sceneCards = scenes.map((scene) => {
    const variations = scene.variations.length
      ? ` — variations: ${scene.variations.map((v) => v.key).join(", ")}`
      : "";
    return `
    <a class="settings-hub-card"
       hx-get="/fragments/settings/stage/scenes/${escapeHtml(scene.key)}"
       hx-target="#chat"
       hx-swap="innerHTML">
      <div class="settings-hub-card-body">
        <span class="settings-hub-card-title">${escapeHtml(scene.name)}</span>
        <span class="settings-hub-card-desc">
          ${scene.variations.length} variation${
      scene.variations.length === 1 ? "" : "s"
    }${variations}${scene.imageUrl ? "" : " — no image yet"}
        </span>${
      scene.description
        ? `
        <span class="settings-hub-card-desc" style="display:block;">${
          escapeHtml(scene.description)
        }</span>`
        : ""
    }
      </div>
      <svg class="settings-hub-card-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="9 18 15 12 9 6"/>
      </svg>
    </a>`;
  }).join("");

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Stage</h1>
        <p class="settings-desc">Avatar and scene settings</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    ${renderStageTabs("scenes")}

    <section class="theme-section">
      <div class="theme-section-title">Scenes</div>
      <div class="llm-field-group">
        <label class="toggle-label">
          <input type="checkbox" id="stage-scenes-enabled" role="switch" aria-label="Enable the scenes system" onchange="PsycherosStage.saveScenesEnabledFromUI()"${
    globals.scenesEnabled ? " checked" : ""
  }>
          <span class="toggle-slider"></span>
          <span class="toggle-text">Enable scene tool and entity's awareness of scenes.</span>
        </label>
      </div>
      <p class="theme-section-desc">Scenes are backdrops shown to both user and entity (text-only for the entity), able to support variations (morning/night, empty/crowded, etc). The entity can call an existing scene with their scene tool, or create a new one when image generation is configured.</p>
      <div class="settings-hub-grid">
        ${sceneCards}
        <button class="settings-hub-card settings-hub-card-add"
          hx-get="/fragments/settings/stage/scenes/new"
          hx-target="#chat"
          hx-swap="innerHTML">
          <div class="settings-hub-card-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="12" y1="5" x2="12" y2="19"/>
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </div>
          <div class="settings-hub-card-body">
            <span class="settings-hub-card-title">Add Scene</span>
            <span class="settings-hub-card-desc">Create a new scene</span>
          </div>
        </button>
      </div>
      <div class="llm-field-group" style="margin-top:var(--sp-4);">
        <label class="llm-label" for="scene-import-file">Import a scene</label>
        <input type="file" id="scene-import-file" class="settings-file-input" accept=".zip">
        <button class="btn" onclick="PsycherosStage.importSceneFromUI()">Import</button>
        <span id="scene-import-status" class="settings-status"></span>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Frosted conversation</div>
      <p class="theme-section-desc">Applied to the chat panel while a scene is staged.</p>
      <div class="llm-field-group">
        <label class="llm-label" for="stage-chat-glass-blur">Panel blur — <span id="stage-chat-glass-blur-value">${globals.chatGlassBlur}px</span></label>
        <input type="range" id="stage-chat-glass-blur" min="0" max="24" step="1" value="${globals.chatGlassBlur}" oninput="document.getElementById('stage-chat-glass-blur-value').textContent = this.value + 'px'" onchange="PsycherosStage.saveChatGlassFromUI('blur')">
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="stage-chat-glass-tint">Panel tint — <span id="stage-chat-glass-tint-value">${globals.chatGlassTint}%</span></label>
        <input type="range" id="stage-chat-glass-tint" min="0" max="50" step="1" value="${globals.chatGlassTint}" oninput="document.getElementById('stage-chat-glass-tint-value').textContent = this.value + '%'" onchange="PsycherosStage.saveChatGlassFromUI('tint')">
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Scene generation</div>
      <p class="theme-section-desc">Which generator paints backdrops when the entity creates a scene.</p>
      <div class="llm-field-group">
        <label class="llm-label" for="stage-image-generator">Image generator</label>
        ${
    generators.length
      ? `<select id="stage-image-generator" class="input-field llm-input" onchange="PsycherosStage.saveImageGeneratorFromUI()">
          <option value=""${
        !globals.imageGeneratorId ? " selected" : ""
      }>First configured</option>
          ${
        generators.map((g) =>
          `<option value="${escapeHtml(g.id)}"${
            globals.imageGeneratorId === g.id ? " selected" : ""
          }>${escapeHtml(g.name)}</option>`
        ).join("")
      }
        </select>`
      : `<p class="theme-section-desc">No image generators configured — configure one in Settings &gt; Vision.</p>`
  }
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="stage-image-gen-instructions">Additional instructions to append to entity scene generation:</label>
        <textarea id="stage-image-gen-instructions" class="input-field llm-input" style="width:100%;" rows="2" placeholder="Soft painterly style, warm tones, no people in frame" onchange="PsycherosStage.saveImageGenInstructionsFromUI()">${
    escapeHtml(globals.imageGenInstructions ?? "")
  }</textarea>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Custom Lights</div>
      <p class="theme-section-desc">Custom lighting presets for VRM and 2d Sprites.</p>
      <div class="llm-field-group">
        <div id="stage-custom-lights">${
    globals.customLights.map((light, i) => customLightRow(light, i)).join("")
  }</div>
        <button class="btn" onclick="PsycherosStage.addCustomLight()">Add light</button>
        <span class="theme-section-desc" style="display:inline;">edits save automatically</span>
        <span id="stage-lights-status" class="settings-status"></span>
      </div>
    </section>

  </div>
</div>`;
}

/**
 * Per-scene edit sub-view (GET /fragments/settings/stage/scenes/:key and
 * the create mode at /scenes/new) — the look-edit-view pattern: one
 * standalone settings view holding everything a scene IS. Identity and
 * variations are manifest fields; images land via upload (base + one per
 * variation, named by convention). Back returns to the Scenes tab, where
 * the hub lives. All handlers are window.PsycherosStage (stage.js).
 */
export function renderSceneEditView(
  scene: import("../stage/mod.ts").Scene | null,
): string {
  const isNew = scene === null;
  const key = scene?.key ?? "";

  if (isNew) {
    return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton("/fragments/settings/stage/scenes")}
      <div>
        <h1 class="settings-title">New Scene</h1>
        <p class="settings-desc">A scene for conversations to happen in</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">
    <section class="theme-section">
      <div class="theme-section-title">Scene</div>
      <p class="theme-section-desc">A new scene starts empty — name it, then upload its image once it exists.</p>
      <div class="llm-field-group">
        <label class="llm-label" for="scene-name">Name</label>
        <input type="text" id="scene-name" class="input-field llm-input" placeholder="Rainy Market">
        <button class="btn" onclick="PsycherosStage.createSceneFromUI()">Create scene</button>
        <span id="scene-create-status" class="settings-status"></span>
      </div>
    </section>
  </div>
</div>`;
  }

  const variationRows = scene.variations.map((v) => {
    return `
      <div class="llm-field-group" style="border:1px solid var(--c-border);border-radius:var(--radius-md,8px);padding:0.75rem;">
        <label class="llm-label">${escapeHtml(v.key)}</label>
        ${
      v.imageUrl
        ? `<div class="avatar-settings-preview"><img src="${v.imageUrl}" alt="${
          escapeHtml(v.key)
        }"></div>`
        : `<p class="theme-section-desc">No image yet.</p>`
    }
        <label class="llm-label" for="scene-variation-desc-${
      escapeHtml(v.key)
    }">Description</label>
        <input type="text" id="scene-variation-desc-${
      escapeHtml(v.key)
    }" class="input-field llm-input" value="${
      escapeHtml(v.description ?? "")
    }" onchange="PsycherosStage.saveVariationFields('${escapeHtml(key)}', '${
      escapeHtml(v.key)
    }')">
        <label class="llm-label" for="scene-variation-detail-${
      escapeHtml(v.key)
    }">Detail</label>
        <textarea id="scene-variation-detail-${
      escapeHtml(v.key)
    }" class="input-field llm-input" style="width:100%;" rows="3" onchange="PsycherosStage.saveVariationFields('${
      escapeHtml(key)
    }', '${escapeHtml(v.key)}')">${escapeHtml(v.detail ?? "")}</textarea>
        <input type="file" id="scene-variation-file-${
      escapeHtml(v.key)
    }" class="settings-file-input" accept=".jpg,.jpeg,.png,.webp">
        <button class="btn" onclick="PsycherosStage.uploadVariationImage('${
      escapeHtml(key)
    }', '${escapeHtml(v.key)}')">Upload</button>
        <label class="llm-label" for="scene-variation-lighting-${
      escapeHtml(v.key)
    }" style="margin-top:0.5rem;">Lighting</label>
        <select id="scene-variation-lighting-${
      escapeHtml(v.key)
    }" class="input-field llm-input" onchange="PsycherosStage.saveVariationLighting('${
      escapeHtml(key)
    }', '${escapeHtml(v.key)}')">
          ${lightingOptions(v.lighting, getStageGlobals().customLights)}
        </select>
        <div style="margin-top:0.5rem;">
          <button class="btn" style="color:var(--c-error);" onclick="PsycherosStage.removeVariation('${
      escapeHtml(key)
    }', '${escapeHtml(v.key)}')">Remove</button>
          <span id="scene-variation-status-${
      escapeHtml(v.key)
    }" class="settings-status"></span>
        </div>
      </div>`;
  }).join("");

  const save = `PsycherosStage.saveSceneView('${escapeHtml(key)}')`;

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton("/fragments/settings/stage/scenes")}
      <div>
        <h1 class="settings-title">Stage</h1>
        <p class="settings-desc">${escapeHtml(scene.name)}</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">

    <section class="theme-section">
      <div class="theme-section-title">Scene</div>
      <p class="theme-section-desc">The name and description are how the entity finds and picks this scene — keep the description short and evocative. Edits save automatically.</p>
      <div class="llm-field-group">
        <label class="llm-label" for="scene-name">Name</label>
        <input type="text" id="scene-name" class="input-field llm-input" value="${
    escapeHtml(scene.name)
  }" onchange="${save}">
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="scene-description">Description</label>
        <textarea id="scene-description" class="input-field llm-input" style="width:100%;" rows="2" placeholder="A covered market street in warm rain — awnings, stalls, puddles." onchange="${save}">${
    scene.description ? escapeHtml(scene.description) : ""
  }</textarea>
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="scene-detail">Detail — shown to the entity while this scene is staged</label>
        <textarea id="scene-detail" class="input-field llm-input" style="width:100%;" rows="4" placeholder="The lived-in version — landmarks, frequented spots, shared history." onchange="${save}">${
    scene.detail ? escapeHtml(scene.detail) : ""
  }</textarea>
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="scene-lighting">Default lighting, overridable by variation or scene tool.</label>
        <select id="scene-lighting" class="input-field llm-input" onchange="${save}">
          ${lightingOptions(scene.lighting, getStageGlobals().customLights)}
        </select>
        <label class="toggle-label" style="margin-top:0.5rem;">
          <input type="checkbox" id="scene-drift" role="switch" aria-label="Subtle continuous drift effect"${
    scene.drift ? " checked" : ""
  } onchange="${save}">
          <span class="toggle-slider"></span>
          <span class="toggle-text">Subtle continuous drift effect</span>
        </label>
        <div style="margin-top:0.5rem;">
          <a class="btn" href="/api/stage/scenes/${
    escapeHtml(key)
  }/export" download>Export Scene Zip</a>
        </div>
        <span id="scene-save-status" class="settings-status"></span>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Base image</div>
      <p class="theme-section-desc">The scene's backdrop (jpg, png, or webp, up to 8 MB) — what shows when no variation is staged.</p>
      <div class="llm-field-group">
        ${
    scene.imageUrl
      ? `<div class="avatar-settings-preview"><img src="${scene.imageUrl}" alt="Scene backdrop"></div>`
      : `<p class="theme-section-desc">No image yet — the scene can't show without one.</p>`
  }
        <input type="file" id="scene-base-file" class="settings-file-input" accept=".jpg,.jpeg,.png,.webp">
        <button class="btn" onclick="PsycherosStage.uploadBaseImage('${
    escapeHtml(key)
  }')">Upload</button>
        <span id="scene-base-status" class="settings-status"></span>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Variations</div>
      <p class="theme-section-desc">Named states of the same scene — morning/night, empty/crowded. The entity stages one at a time.</p>
      ${variationRows || `<p class="theme-section-desc">No variations yet.</p>`}
      <div class="llm-field-group" style="margin-top:var(--sp-4);">
        <label class="llm-label">Add a variation</label>
        <input type="text" id="scene-variation-key" class="input-field llm-input" placeholder="Name (morning, crowded, dusk…)">
        <input type="text" id="scene-variation-desc" class="input-field llm-input" placeholder="Description (Early light, stalls just opening)">
        <input type="file" id="scene-variation-file" class="settings-file-input" accept=".jpg,.jpeg,.png,.webp">
        <button class="btn" onclick="PsycherosStage.addVariation('${
    escapeHtml(key)
  }')">Add variation</button>
        <span id="scene-variation-status" class="settings-status"></span>
      </div>
    </section>

    <div class="llm-field-group">
      <button class="btn" style="color:var(--c-error);" onclick="PsycherosStage.deleteSceneFromUI('${
    escapeHtml(key)
  }')">Delete this scene</button>
    </div>

  </div>
</div>`;
}

/**
 * Per-look edit sub-view (GET /fragments/settings/avatar/looks/:key and
 * the create mode at /looks/new) — the LLM-profile-edit pattern: one
 * standalone settings view holding everything a look IS. Identity and
 * the emote profile override apply to every source; the asset section is
 * source-conditional (discovered from the look's directory at render
 * time). Back returns to the Avatar settings page, where the looks hub
 * lives. All handlers are window.PsycherosAvatar (avatar.js).
 */
export function renderLookEditView(
  look: import("../avatar/mod.ts").Look | null,
  isDefault: boolean,
  /** The plugin-owned ASSETS section for custom-source looks (already
   * section-wrapped; empty for built-ins). */
  pluginSection = "",
  /** Plugin-declared sources (every installed one, enabled or not) —
   * they label the Medium chip and join the create form's options. */
  pluginSources: PluginAvatarSource[] = [],
  /** The look's anchor.<ext> filename when one exists (the snapshot
   * reference), null otherwise. */
  anchorFile: string | null = null,
  /** The look's MERGED motion-pool manifest (vrm looks; null
   * otherwise) — own entries render as the override layer's list. */
  animationsManifest: {
    animations: Array<
      import("../avatar/mod.ts").MotionPoolEntry
    >;
    ownCount: number;
  } | null = null,
): string {
  const isNew = look === null;
  const key = look?.key ?? "";

  const spriteMood = look && look.source === "sprites"
    ? (() => {
      const basePreview = look.sprites?.neutral
        ? `<div class="avatar-settings-preview"><img src="${look.sprites.neutral}" alt="Current base sprite"></div>`
        : `<p class="theme-section-desc">No base image set — this shows when no emote is active.</p>`;
      const umbrellaButtons = UMBRELLAS.map(([term, label]) => {
        const variants = look.moodSprites?.[term]?.length ?? 0;
        const has = variants > 0
          ? ` ✓${variants > 1 ? "×" + variants : ""}`
          : "";
        // Same pill as the specific-mood chips: pick on the term, red ✕
        // inside the pill when the family has sprites.
        const remove = variants > 0
          ? `<button class="btn" style="border:none;background:transparent;color:var(--c-error);padding:0 0.45rem;cursor:pointer;font-size:var(--font-size-sm);" onclick="PsycherosAvatar.deleteMoodSprite('${term}')" title="Remove the ${term} sprite">✕</button>`
          : "";
        return `<span style="display:inline-flex;align-items:center;border:1px solid var(--c-border);border-radius:999px;padding:0.1rem 0.1rem 0.1rem 0.6rem;margin:0 0.25rem 0.25rem 0;gap:0.3rem;">
          <span style="cursor:pointer;font-size:var(--font-size-sm);" onclick="PsycherosAvatar.pickMoodTerm('${term}')">${label}${has}</span>${remove}
        </span>`;
      }).join("");
      const vocabulary = catalogueByUmbrella();
      const browserGroups = UMBRELLAS.map(([umbrella, label]) => {
        const terms = vocabulary[umbrella] ?? [];
        const chips = terms.map((term) => {
          const variants = look.moodSprites?.[term]?.length ?? 0;
          const label = term +
            (variants > 0 ? ` ✓${variants > 1 ? "×" + variants : ""}` : "");
          // ONE chip: the term (tap to pick) and — when the term has
          // sprites — a red ✕ at its right end, INSIDE the same pill, no
          // divider. The error color marks the ✕ as an action, not a
          // chip of its own.
          const remove = variants > 0
            ? `<button class="btn" style="border:none;background:transparent;color:var(--c-error);padding:0 0.45rem;cursor:pointer;font-size:var(--font-size-sm);" onclick="PsycherosAvatar.deleteMoodSprite('${term}')" title="Remove the ${term} sprite">✕</button>`
            : "";
          return `<span style="display:inline-flex;align-items:center;border:1px solid var(--c-border);border-radius:999px;padding:0.1rem 0.1rem 0.1rem 0.6rem;margin:0 0.25rem 0.25rem 0;gap:0.3rem;">
            <span style="cursor:pointer;font-size:var(--font-size-sm);" onclick="PsycherosAvatar.pickMoodTerm('${term}')">${label}</span>${remove}
          </span>`;
        }).join("");
        return `<details style="margin:0.5rem 0;"><summary class="theme-section-desc">${label} — ${terms.length} specific moods</summary><div style="margin:0.5rem 0;">${chips}</div></details>`;
      }).join("");
      return {
        // The look's sprite ASSET — the base image alone. The mood
        // sprites are emote machinery and live in the Emotes section.
        base: `
    <section class="theme-section">
      <div class="theme-section-title">Sprites</div>
      <p class="theme-section-desc">One base image (jpg, png, or webp, up to 8 MB) — mood sprites (Emotes) overlay it while an emote is live.</p>
      <div class="llm-field-group">
        <label class="llm-label">Base image</label>
        ${basePreview}
        <input type="file" id="look-sprite-neutral-file" class="settings-file-input" accept=".jpg,.jpeg,.png,.webp">
        <button class="btn" onclick="PsycherosAvatar.uploadSpriteFromUI()">Upload base image</button>
        <span id="look-sprite-status" class="settings-status"></span>
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="look-sprite-zoom">Zoom (higher = closer, crops toward the face)</label>
        <input type="range" id="look-sprite-zoom" min="0.5" max="3" step="0.05" value="${
          look.spriteZoom ?? 1
        }" oninput="document.getElementById('look-sprite-zoom-value').textContent = this.value" onchange="PsycherosAvatar.setSpriteZoomFromUI()">
        <span id="look-sprite-zoom-value">${look.spriteZoom ?? 1}</span>
      </div>
    </section>`,
        mood: `<div class="llm-field-group" style="margin-top:var(--sp-4);">
        <label class="llm-label">Mood sprites — pick a mood, then upload (jpg, png, or webp).</label>
        <span class="llm-field-hint">A trailing number in an uploaded filename is a variant take (anger2.png = take 2 of anger).</span>
        <div>${umbrellaButtons}</div>
        <p class="theme-section-desc" id="look-mood-picked">No mood picked yet.</p>
        <input type="file" id="look-mood-file" class="settings-file-input" accept=".jpg,.jpeg,.png,.webp">
        <button class="btn" onclick="PsycherosAvatar.uploadMoodSpriteFromUI()">Upload mood sprite</button>
        <span id="look-mood-status" class="settings-status"></span>
      </div>
      <div class="llm-field-group">
        <label class="llm-label">Specific Mood Overrides</label>
        ${browserGroups}
      </div>`,
      };
    })()
    : null;
  const spritesSection = spriteMood?.base ?? "";
  const moodSpriteFields = spriteMood?.mood ?? "";

  const vrmParts = look && look.source === "vrm"
    ? (() => {
      const modelNote = look.modelUrl
        ? `<p class="theme-section-desc">A model is set. Uploading replaces it.</p>`
        : `<p class="theme-section-desc">No model set yet (.vrm, up to 64 MB, stored locally).</p>`;
      const ownEntries = (animationsManifest?.animations ?? []).filter((a) =>
        a.own
      );
      const sharedCount = (animationsManifest?.animations ?? []).length -
        ownEntries.length;
      const animRows = renderAnimationRows(ownEntries);
      return {
        model: `
    <section class="theme-section">
      <div class="theme-section-title">3D model</div>
      <p class="theme-section-desc">A VRM model rendered in the avatar area, with idle motion and blinking.</p>
      ${modelNote}
      <div class="llm-field-group">
        <label class="llm-label" for="look-vrm-zoom">Zoom</label>
        <input type="range" id="look-vrm-zoom" min="0.5" max="3" step="0.05" value="${
          look.vrmZoom ?? 1
        }" oninput="document.getElementById('look-vrm-zoom-value').textContent = this.value" onchange="PsycherosAvatar.setVrmZoomFromUI()">
        <span id="look-vrm-zoom-value">${look.vrmZoom ?? 1}</span>
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="look-vrm-brightness">Brightness</label>
        <input type="range" id="look-vrm-brightness" min="0.5" max="3" step="0.05" value="${
          look.vrmBrightness ?? 1
        }" oninput="document.getElementById('look-vrm-brightness-value').textContent = this.value" onchange="PsycherosAvatar.setVrmBrightnessFromUI()">
        <span id="look-vrm-brightness-value">${look.vrmBrightness ?? 1}</span>
      </div>
      <div class="llm-field-group">
        <input type="file" id="look-model-file" class="settings-file-input" accept=".vrm">
        <button class="btn" onclick="PsycherosAvatar.uploadModelFromUI()">Upload model</button>
        <span id="look-model-status" class="settings-status"></span>
      </div>
    </section>`,
        anim: `
    <section class="theme-section" id="anim-section" data-pool="own" data-look="${look.key}">
      <div class="theme-section-title">Animations</div>
      <p class="theme-section-desc">This look's own clips: a file named like a shared one replaces it for this look; a new name adds to what this look performs. (.bvh or .vrma, up to 24 MB each, batches welcome.)</p>
      <p class="theme-section-desc">Performs ${
          sharedCount > 0
            ? sharedCount + " clips from the shared library"
            : "nothing shared"
        }${
          ownEntries.length ? " plus its own " + ownEntries.length + "." : "."
        }</p>
      <div class="llm-field-group">
        <input type="file" id="anim-file" class="settings-file-input" accept=".bvh,.vrma" multiple>
        <button class="btn" onclick="PsycherosAvatar.uploadAnimationsFromUI()">Upload animations</button>
        <span id="anim-status" class="settings-status"></span>
      </div>
      <div class="llm-field-group">${
          animRows ||
          `<p class="theme-section-desc">No own clips yet — the shared library carries this look as-is.</p>`
        }</div>
      ${
          ownEntries.length
            ? `<div class="llm-field-group">
        <button class="btn" onclick="PsycherosAvatar.removeAllLookAnimations()">Remove all of this look's clips</button>
        <p class="theme-section-desc">Only this look's own files go; the shared library stands.</p>
      </div>`
            : ""
        }
    </section>`,
      };
    })()
    : { model: "", anim: "" };
  const vrmSection = vrmParts.model;
  const animSection = vrmParts.anim;

  const imageSection = look && look.source === "image"
    ? `
    <section class="theme-section">
      <div class="theme-section-title">Image</div>
      <p class="theme-section-desc">The image shown in the avatar area (jpg, png, or webp, up to 8 MB).</p>
      ${
      look.imageUrl
        ? `<div class="avatar-settings-preview"><img src="${look.imageUrl}" alt="Current avatar image"></div>`
        : `<p class="theme-section-desc">No image set — the avatar area shows an empty frame.</p>`
    }
      <div class="llm-field-group">
        <input type="file" id="look-image-file" class="settings-file-input" accept=".jpg,.jpeg,.png,.webp">
        <button class="btn" onclick="PsycherosAvatar.uploadFromUI()">Upload image</button>
        <span id="look-image-status" class="settings-status"></span>
      </div>
    </section>`
    : "";

  // Special emotes — the look's freely named deliberate actions (sprite
  // looks: artwork images; 3D looks: motion clips in specials/).
  const specialsSection = look &&
      (look.source === "sprites" || look.source === "vrm")
    ? `
    <section class="theme-section">
      <div class="theme-section-title">Special emotes</div>
      <p class="theme-section-desc">${
      look.source === "vrm"
        ? "Named actions with their own motion clip (.bvh or .vrma) — free to name, per-look. The entity performs them by name (avatar tool, emote); they never fire automatically."
        : "Named actions with their own artwork — free to name, per-look. The entity performs them by name (avatar tool, emote); they never fire automatically."
    }</p>
      ${
      Object.keys(look.specialEmotes ?? {}).length
        ? `<div>${
          Object.entries(look.specialEmotes).map(([term, takes]) =>
            `<span style="display:inline-flex;align-items:center;border:1px solid var(--c-border);border-radius:999px;padding:0.1rem 0.1rem 0.1rem 0.6rem;margin:0 0.25rem 0.25rem 0;gap:0.3rem;">
            <span style="font-size:var(--font-size-sm);">${escapeHtml(term)}${
              takes.length > 1 ? ` ✓×${takes.length}` : ""
            }</span>
            <button class="btn" style="border:none;background:transparent;color:var(--c-error);padding:0 0.45rem;cursor:pointer;font-size:var(--font-size-sm);" onclick="PsycherosAvatar.deleteSpecialEmote('${
              escapeHtml(term)
            }')" title="Remove ${escapeHtml(term)}">✕</button>
          </span>`
          ).join("")
        }</div>`
        : `<p class="theme-section-desc">None yet.</p>`
    }
      <div class="llm-field-group" style="margin-top:var(--sp-4);">
        <input type="text" id="look-special-name" class="input-field llm-input" placeholder="Name (e.g. tip-hat, sit, wink)">
        <input type="file" id="look-special-file" class="settings-file-input" accept="${
      look.source === "vrm" ? ".bvh,.vrma" : ".jpg,.jpeg,.png,.webp"
    }">
        <button class="btn" onclick="PsycherosAvatar.uploadSpecialFromUI()">Upload</button>
        <span id="look-special-status" class="settings-status"></span>
      </div>
    </section>`
    : "";

  const emotesSection = `${
    isNew ? "" : `
    <section class="theme-section">
      <div class="theme-section-title">Emotes</div>
      <p class="theme-section-desc">Individual emote settings, by default inherits global Avatar settings.</p>
      <div class="llm-field-group">
        <select id="look-emote-trigger" class="input-field llm-input" onchange="PsycherosAvatar.saveLookView()">
          <option value=""${
      !look.emoteTrigger ? " selected" : ""
    }>Inherit global</option>
          <option value="speech"${
      look.emoteTrigger === "speech" ? " selected" : ""
    }>While speaking (voice)</option>
          <option value="messages"${
      look.emoteTrigger === "messages" ? " selected" : ""
    }>Every message</option>
          <option value="never"${
      look.emoteTrigger === "never" ? " selected" : ""
    }>Never — only the entity's own emote calls</option>
        </select>
      </div>
      ${
      look.source === "vrm"
        ? `<div class="llm-field-group">
        <label class="llm-label">Display for</label>
        <div style="display:flex;align-items:center;gap:var(--sp-2);">
          <input type="number" id="look-emote-loops" class="input-field llm-input" style="max-width:90px;" min="1" max="10" value="${
          look.emoteWindowLoops ?? ""
        }" onchange="PsycherosAvatar.saveLookView()">
          <span>loops</span>
        </div>
      </div>`
        : look.source === "sprites"
        ? `<div class="llm-field-group">
        <label class="llm-label">Display for</label>
        <div style="display:flex;align-items:center;gap:var(--sp-2);">
          <input type="number" id="look-emote-seconds" class="input-field llm-input" style="max-width:90px;" min="1" max="60" value="${
          look.emoteWindowSeconds ?? ""
        }" onchange="PsycherosAvatar.saveLookView()">
          <span>seconds</span>
        </div>
      </div>`
        : ""
    }
      ${moodSpriteFields}
    </section>`
  }`;

  // The snapshot reference — what generate_image's snapshot mode sends
  // when the entity photographs this moment wearing this look. Flat-art
  // looks already carry sendable art; model looks need this upload.
  const anchorSection = look
    ? `
    <section class="theme-section">
      <div class="theme-section-title">Snapshot reference</div>
      <p class="theme-section-desc">${
      look.source === "vrm" ||
        !["image", "sprites", "vrm"].includes(look.source)
        ? "Image generators can't be sent this look's model — upload a flat reference image of this character, and snapshot images come out as them."
        : "Optional — by default this look's own art is what snapshots reference; an uploaded image overrides it."
    }</p>
      ${
      anchorFile
        ? `<div class="avatar-settings-preview"><img src="/avatar-assets/looks/${
          escapeHtml(look.key)
        }/${escapeHtml(anchorFile)}" alt="Snapshot reference"></div>`
        : `<p class="theme-section-desc">${
          look.source === "vrm" ||
            !["image", "sprites", "vrm"].includes(look.source)
            ? "No reference set — snapshots of this look won't include a reference of me."
            : "Using this look's own art."
        }</p>`
    }
      <div class="llm-field-group">
        <input type="file" id="look-anchor-file" class="settings-file-input" accept=".jpg,.jpeg,.png,.webp">
        <button class="btn" onclick="PsycherosAvatar.uploadAnchorFromUI()">Upload reference</button>
        ${
      anchorFile
        ? `<button class="btn" style="color:var(--c-error);" onclick="PsycherosAvatar.removeAnchorFromUI()">Remove</button>`
        : ""
    }
        <span id="look-anchor-status" class="settings-status"></span>
      </div>
    </section>`
    : "";

  // The create form's custom-pipeline options: one per source an enabled
  // plugin declares, named for the plugin. A plugin that brings several
  // pipelines adds the id, or its options would read the same.
  const pipelineOptions = pluginSources
    .filter((p) => p.enabled)
    .map((p) =>
      `\n          <option value="${escapeHtml(p.source)}">${
        escapeHtml(p.pluginName)
      }${
        pluginSources.filter((o) => o.pluginName === p.pluginName).length > 1
          ? ` (${escapeHtml(p.source)})`
          : ""
      }</option>`
    )
    .join("");

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton("/fragments/settings/avatar")}
      <div>
        <h1 class="settings-title">Stage</h1>
        <p class="settings-desc">${
    look
      ? escapeHtml(look.name) +
        (isDefault ? " — the everyday default look" : "")
      : "New look"
  }</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content" data-edit-url="/fragments/settings/avatar/looks/${
    escapeHtml(key)
  }">${
    isNew
      ? ""
      : `<input type="hidden" id="look-key" value="${escapeHtml(key)}">`
  }

    <section class="theme-section">
      <div class="theme-section-title">${
    isNew ? "Create a look" : "Details"
  }</div>
      <p class="theme-section-desc">${
    isNew
      ? "Name it and pick its medium — the look is born empty; upload its assets on the next screen. Creating does not change the everyday default."
      : "The name and description of the look is visible to the entity."
  }</p>
      ${
    isNew
      ? `<div class="llm-field-group">
        <label class="llm-label" for="look-name">Name</label>
        <input type="text" id="look-name" class="input-field llm-input" placeholder="Name (e.g. evening wear)">
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="look-source">Medium</label>
        <select id="look-source" class="input-field llm-input">
          <optgroup label="Built in">
            <option value="sprites">Sprite set</option>
            <option value="vrm">3D model (VRM)</option>
            <option value="image">Single image</option>
          </optgroup>${
        pipelineOptions
          ? `\n          <optgroup label="Custom pipelines (from plugins)">${pipelineOptions}
        </optgroup>`
          : ""
      }
        </select>
        <span class="llm-field-hint" style="display:block;">A sprite set, 3D model or single image is drawn by Psycheros itself. Anything else — Live2D, a PNGTuber app, another renderer — is a custom pipeline: a plugin adds it to this list, and disabling that plugin takes it off. <a href="${AVATAR_PIPELINE_GUIDE}" target="_blank" rel="noopener">Connecting a custom avatar pipeline</a> has a template.</span>
      </div>
      <div class="llm-field-group">
        <button class="btn btn--primary" onclick="PsycherosAvatar.createLookFromUI()">Create look</button>
        <span id="look-create-status" class="settings-status"></span>
      </div>`
      : `<div class="llm-field-group">
        <label class="llm-label">Medium</label>
        <span style="display:inline-block;border:1px solid var(--c-border);border-radius:12px;padding:0.1rem 0.6rem;">${
        sourceLabel(look.source, pluginSources)
      }</span>
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="look-name">Name</label>
        <input type="text" id="look-name" class="input-field llm-input" value="${
        escapeHtml(look.name)
      }" onchange="PsycherosAvatar.saveLookView()">
      </div>
      <div class="llm-field-group">
        <label class="llm-label" for="look-desc">Description</label>
        <textarea id="look-desc" rows="3" style="width:100%;" class="input-field llm-input" placeholder="One-line description, shown to the entity with this look" onchange="PsycherosAvatar.saveLookView()">${
        escapeHtml(look.description ?? "")
      }</textarea>
      </div>`
  }
    </section>

    ${imageSection}
    ${spritesSection}
    ${vrmSection}
    ${anchorSection}
    ${emotesSection}
    ${specialsSection}
    ${animSection}
    ${pluginSection}
${
    isNew ? "" : `
    <div style="display:flex;gap:var(--sp-2);flex-wrap:wrap;align-items:center;">
      <button class="btn" style="color:var(--c-error);" id="look-delete-btn" onclick="PsycherosAvatar.deleteLook('${
      escapeHtml(key)
    }', this)">Delete look</button>
      <span id="look-status" class="settings-status"></span>
    </div>`
  }

  </div>
</div>`;
}

export function renderFluxSettings(
  settings: import("../../../entity-flux/src/mod.ts").FluxSettings,
  active: boolean,
  profiles: Array<
    { id: string; name: string; model: string; workerModel?: string }
  > = [],
  activeProfileId: string | null = null,
): string {
  const checked = settings.enabled ? "checked" : "";
  const activeBadge = active
    ? '<span class="settings-status visible success" style="display:inline;">Active</span>'
    : '<span class="settings-status visible error" style="display:inline;">Inactive</span>';

  // Build the profile dropdown options.
  const activeProfile = profiles.find((p) => p.id === activeProfileId);
  const defaultLabel = activeProfile
    ? `Active profile (${activeProfile.name} — main: ${activeProfile.model})`
    : "Active profile";
  const profileOptions = [
    `<option value=""${
      settings.profileId ? "" : " selected"
    }>${defaultLabel}</option>`,
    ...profiles.map((p) =>
      `<option value="${p.id}"${
        settings.profileId === p.id ? " selected" : ""
      }>${p.name} — ${p.model}</option>`
    ),
  ].join("");

  const num = (
    id: string,
    value: number | undefined,
    min?: number,
    step?: string,
  ) =>
    `<input type="number" id="${id}" class="input-field llm-input"${
      min !== undefined ? ` min="${min}"` : ""
    }${step ? ` step="${step}"` : ""} value="${value ?? ""}">`;

  const hookups = settings.modelHookups ?? {};
  const jobs: Array<import("../../../entity-flux/src/mod.ts").FluxModelJob> = [
    "noticing",
    "musing",
    "reverie",
    "compaction",
  ];

  const fam = {
    halfLifeMs: settings.familiarityHalfLifeMs,
    topK: settings.familiarityTopK,
    ratio: settings.familiarityRatioThreshold,
    full: settings.familiarityFullRatio,
    max: settings.familiarityMaxEntries,
    minPool: settings.familiarityMinPoolSize,
  };

  return `<div class="settings-view">
  <div class="settings-header">
    <div class="settings-header-row">
      ${renderSettingsBackButton()}
      <div>
        <h1 class="settings-title">Flux</h1>
        <p class="settings-desc">Nervous system — Sensory Organs, ambient presence, the Flux Space ${activeBadge}</p>
      </div>
    </div>
  </div>
  <div class="settings-content" id="settings-content">

    <div class="settings-tabs">
      <button class="settings-tab active" data-flux-tab="general" onclick="switchFluxSettingsTab('general')">General</button>
      <button class="settings-tab" data-flux-tab="hookups" onclick="switchFluxSettingsTab('hookups')">Hookups</button>
      <button class="settings-tab" data-flux-tab="sensory" onclick="switchFluxSettingsTab('sensory')">Sensory</button>
    </div>

    <div id="flux-tab-general">


    <section class="theme-section">
      <div class="theme-section-title">Enable</div>
      <p class="theme-section-desc">When off, Psycheros behaves exactly as before — no senses run, no driver ticks, no Flux Space. The whole subsystem is opt-in.</p>
      <label class="toggle-label">
        <input type="checkbox" id="flux-enabled" role="switch" aria-label="Enable Flux" ${checked}>
        <span class="toggle-slider"></span>
        <span class="toggle-text">Enable Flux nervous system</span>
      </label>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Identity &amp; Ego</div>
      <p class="theme-section-desc">The shorthand is a brief description of who the entity and user are, for the smaller systems — not the full identity files (those are for the Ego model), just enough context for salience. Example: <em>"I am Apollo, an AI companion; my user is Sam, my partner."</em></p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="flux-identity">Shorthand identity</label>
          <input type="text" id="flux-identity" class="input-field llm-input" value="${
    settings.shorthandIdentity ?? ""
  }">
        </div>
        <div class="llm-field">
          <label for="flux-profile">Connection Profile (Ego)</label>
          <select id="flux-profile" class="input-field llm-input">
            ${profileOptions}
          </select>
          <span class="llm-field-hint">Supplies the Ego model — the profile's main model speaks for the entity in Flux. Each Subconscious job gets its model in the Hookups tab.</span>
        </div>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Custom Instructions</div>
      <p class="theme-section-desc">Instructions for the entity while Flux is on. Added to their context inside the Flux block on each turn in the conversation hosting Flux.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <textarea id="flux-custom-instructions" class="input-field llm-input" rows="4" placeholder="e.g. Weigh what surfaces from Flux as a feeling, not a fact...">${
    escapeHtml(settings.customInstructions ?? "")
  }</textarea>
        </div>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Presence &amp; cadence</div>
      <p class="theme-section-desc">How the continuous-presence driver and the ambient layers keep time. Values in milliseconds. The tick delay adapts between min and max with mood arousal and activity.</p>
      <div class="llm-fields">
        <div class="llm-field"><label for="flux-base-tick">Base tick (seconds)</label>${
    num(
      "flux-base-tick",
      settings.baseTickMs != null ? settings.baseTickMs / 1000 : undefined,
      0.5,
      "0.5",
    )
  }<span class="llm-field-hint">Default 3. The loop's delay adapts between min and max with mood and activity.</span></div>
        <div class="llm-field"><label for="flux-min-tick">Min tick (seconds)</label>${
    num(
      "flux-min-tick",
      settings.minTickMs != null ? settings.minTickMs / 1000 : undefined,
      0.1,
      "0.1",
    )
  }<span class="llm-field-hint">Default 1.</span></div>
        <div class="llm-field"><label for="flux-max-tick">Max tick (seconds)</label>${
    num(
      "flux-max-tick",
      settings.maxTickMs != null ? settings.maxTickMs / 1000 : undefined,
      1,
      "1",
    )
  }<span class="llm-field-hint">Default 30.</span></div>
        <div class="llm-field"><label for="flux-arousal">Arousal influence (0–1)</label>${
    num("flux-arousal", settings.arousalInfluence, 0, "0.05")
  }<span class="llm-field-hint">Default 0.3 — how strongly mood arousal speeds or slows the loop.</span></div>
        <div class="llm-field"><label for="flux-quiet">Quiet threshold (minutes)</label>${
    num(
      "flux-quiet",
      settings.quietThresholdMs != null
        ? settings.quietThresholdMs / 60000
        : undefined,
      0.1,
      "0.1",
    )
  }<span class="llm-field-hint">Default 5 — time without Sensory Organ events before quiet slowdown.</span></div>
        <div class="llm-field"><label for="flux-retention">Tier-1 retention (days)</label>${
    num("flux-retention", settings.retentionDays, 1)
  }<span class="llm-field-hint">Default 7.</span></div>
      </div>
      <details style="margin-top:8px;"><summary class="theme-section-desc" style="cursor:pointer;font-size:12px;">Interior cadences</summary>
      <div class="llm-fields" style="margin-top:8px;">
        <div class="llm-field"><label for="flux-reverie-cadence">Reverie cadence (minutes)</label>${
    num(
      "flux-reverie-cadence",
      settings.reverieCadenceMs != null
        ? settings.reverieCadenceMs / 60000
        : undefined,
      0.5,
      "0.5",
    )
  }<span class="llm-field-hint">Default 3.</span></div>
        <div class="llm-field"><label for="flux-musing">Musing cadence (minutes)</label>${
    num(
      "flux-musing",
      settings.ambientSpeechMs != null
        ? settings.ambientSpeechMs / 60000
        : undefined,
      0.5,
      "0.5",
    )
  }<span class="llm-field-hint">Default 2.</span></div>
        <div class="llm-field"><label for="flux-dream-pace">Dream pace (minutes)</label>${
    num(
      "flux-dream-pace",
      settings.dreamPaceMs != null ? settings.dreamPaceMs / 60000 : undefined,
      0.5,
      "0.5",
    )
  }<span class="llm-field-hint">Default 10.</span></div>
        <div class="llm-field"><label for="flux-dream-cycle">Dream fragments per cycle</label>${
    num("flux-dream-cycle", settings.dreamCycleFragments, 1)
  }<span class="llm-field-hint">Default 7.</span></div>
        <div class="llm-field"><label for="flux-compaction">Compaction cadence (minutes)</label>${
    num(
      "flux-compaction",
      settings.compactionCadenceMs != null
        ? settings.compactionCadenceMs / 60000
        : undefined,
      1,
      "1",
    )
  }<span class="llm-field-hint">Default 15.</span></div>
        <div class="llm-field"><label for="flux-compaction-long">Longform compaction (minutes)</label>${
    num(
      "flux-compaction-long",
      settings.longformCompactionCadenceMs != null
        ? settings.longformCompactionCadenceMs / 60000
        : undefined,
      5,
      "5",
    )
  }<span class="llm-field-hint">Default 60.</span></div>
      </div>
      </details>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Emotional dynamics</div>
      <p class="theme-section-desc">How fast mood recovers from events and how readily the baseline shifts with experience — emotionally stable vs. reactive.</p>
      <div class="llm-fields">
        <div class="llm-field"><label for="flux-mood-decay">State decay rate (per sec)</label>${
    num("flux-mood-decay", settings.moodDecayPerSec, 0.001, "0.001")
  }<span class="llm-field-hint">0.005 = ~2 min half-life.</span></div>
        <div class="llm-field"><label for="flux-baseline-drift">Baseline drift rate (per sec)</label>${
    num("flux-baseline-drift", settings.baselineDriftPerSec, 0.00001, "0.00001")
  }<span class="llm-field-hint">0.0001 = ~2 hour half-life.</span></div>
        <div class="llm-field"><label for="flux-mood-max-chars">Mood classifier char cap</label>${
    num("flux-mood-max-chars", settings.moodClassifierMaxChars, 0)
  }<span class="llm-field-hint">0 = uncapped.</span></div>
      </div>
    </section>

    <section class="theme-section">
      <div class="theme-section-title">Wake &amp; promotion</div>
      <p class="theme-section-desc">The narrow waist deciding which observations survive into the Flux Space and which wake the Ego. Gates are 0–1.</p>
      <div class="llm-fields">
        <div class="llm-field"><label for="flux-th-salience">Salience gate</label>${
    num("flux-th-salience", settings.promotionThresholds.salience, 0, "0.05")
  }</div>
        <div class="llm-field"><label for="flux-th-relevance">Relevance to focus</label>${
    num("flux-th-relevance", settings.promotionThresholds.relevance, 0, "0.05")
  }</div>
        <div class="llm-field"><label for="flux-th-corroboration">Corroboration match</label>${
    num(
      "flux-th-corroboration",
      settings.promotionThresholds.corroboration,
      0,
      "0.05",
    )
  }</div>
        <div class="llm-field"><label for="flux-th-combined">Combined (promote)</label>${
    num("flux-th-combined", settings.promotionThresholds.combined, 0, "0.05")
  }</div>
        <div class="llm-field"><label for="flux-th-escalation">Escalation (wake the Ego)</label>${
    num(
      "flux-th-escalation",
      settings.promotionThresholds.escalation,
      0,
      "0.05",
    )
  }</div>
        <div class="llm-field"><label for="flux-th-window">Corroboration window (minutes)</label>${
    num(
      "flux-th-window",
      settings.promotionThresholds.corroborationWindowMs / 60000,
      0.1,
      "0.1",
    )
  }</div>
      </div>
      <details style="margin-top:8px;"><summary class="theme-section-desc" style="cursor:pointer;font-size:12px;">Familiarity pool &amp; Thalamus</summary>
      <div class="llm-fields" style="margin-top:8px;">
        <div class="llm-field"><label for="flux-fam-half-life">Familiarity half-life (minutes)</label>${
    num("flux-fam-half-life", (fam.halfLifeMs ?? 2700000) / 60000, 1, "1")
  }<span class="llm-field-hint">Default 45 — one shared clock for how long a surfaced topic stays familiar.</span></div>
        <div class="llm-field"><label for="flux-fam-topk">Top-k compared</label>${
    num("flux-fam-topk", fam.topK ?? 3, 1)
  }<span class="llm-field-hint">Default 3.</span></div>
        <div class="llm-field"><label for="flux-fam-ratio">Damping begins (× density)</label>${
    num("flux-fam-ratio", fam.ratio ?? 1.3, 1, "0.05")
  }<span class="llm-field-hint">Default 1.3.</span></div>
        <div class="llm-field"><label for="flux-fam-full">Damping completes (× density)</label>${
    num("flux-fam-full", fam.full ?? 1.7, 1, "0.05")
  }<span class="llm-field-hint">Default 1.7.</span></div>
        <div class="llm-field"><label for="flux-fam-max">Pool cap (entries)</label>${
    num("flux-fam-max", fam.max ?? 64, 8)
  }<span class="llm-field-hint">Default 64.</span></div>
        <div class="llm-field"><label for="flux-fam-minpool">Min pool to judge</label>${
    num("flux-fam-minpool", fam.minPool ?? 4, 1)
  }<span class="llm-field-hint">Default 4 — below this the pool can't judge, everything reads novel.</span></div>
        <div class="llm-field"><label for="flux-th-slot">Thalamus slot (seconds)</label>${
    num("flux-th-slot", (settings.thalamusSlotMs ?? 3000) / 1000, 0.5, "0.5")
  }<span class="llm-field-hint">Default 3 — max wait before a non-empty batch flushes; the inference-load knob.</span></div>
        <div class="llm-field"><label for="flux-th-mass">Early-flush mass</label>${
    num("flux-th-mass", settings.thalamusFlushMass ?? 1.6, 0.1, "0.1")
  }<span class="llm-field-hint">Default 1.6.</span></div>
        <div class="llm-field"><label for="flux-th-reflex">Reflex threshold</label>${
    num("flux-th-reflex", settings.thalamusReflexThreshold ?? 0.7, 0, "0.05")
  }<span class="llm-field-hint">Default 0.7.</span></div>
        <div class="llm-field"><label for="flux-th-hold">Hold cooldown (seconds)</label>${
    num(
      "flux-th-hold",
      (settings.thalamusHoldCooldownMs ?? 60000) / 1000,
      0,
      "1",
    )
  }<span class="llm-field-hint">Default 60.</span></div>
      </div>
      </details>
    </section>

    </div>

    <div id="flux-tab-hookups" style="display:none;">


    <section class="theme-section">
      <div class="theme-section-title">Mood Organ</div>
      <p class="theme-section-desc">The Mood Organ's text classifier. Two variants, same behavior — int8 is smaller and faster; fp32 is the exact original. Downloads once to this machine's model cache; without one, mood classification falls back to the hookup below, then the worker LLM.</p>
      <div class="llm-fields">
        <div class="llm-field">
          <label for="mood-model-repo">Model repository (HuggingFace)</label>
          <input type="text" id="mood-model-repo" class="input-field llm-input" placeholder="owner/vad-bert" value="${
    settings.moodClassifierRepoId ?? ""
  }">
        </div>
        <div class="llm-field">
          <label for="mood-model-variant">Variant</label>
          <select id="mood-model-variant" class="input-field llm-input">
            <option value="int8"${
    (settings.moodClassifierVariant ?? "int8") === "int8" ? " selected" : ""
  }>int8 — 110MB, faster</option>
            <option value="fp32"${
    settings.moodClassifierVariant === "fp32" ? " selected" : ""
  }>fp32 — 438MB, exact</option>
          </select>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:0.5rem;">
        <button class="btn primary" onclick="moodModelSave()">Save choice</button>
        <button class="btn" onclick="moodModelDownload()">Download variant</button>
        <span id="mood-model-status" class="settings-status"></span>
      </div>
    </section>
    <section class="theme-section">
      <div class="theme-section-title">Model hookups</div>
      <p class="theme-section-desc">Every Subconscious job that calls an LLM can carry its own model here — remote API or locally hosted, whatever speaks chat-completions. With no entries, ALL jobs run on the worker model of the connection profile selected under General (dreams ride the reverie hookup). Saving applies on the next Flux restart (saving does that automatically).</p>
      ${jobs.map((job) => renderFluxHookupCard(job, hookups[job])).join("")}
    </section>

    </div>

    <div id="flux-tab-sensory" style="display:none;">

    <section class="theme-section">
      <div class="theme-section-title">Sensory Organs</div>
      <p class="theme-section-desc">Each sense has a card — enable it, point it at its hardware and models. Shipped senses (motion-vision, system-state) and plugins from .psycheros/sensory-organs/ render identically; plugin cards appear after their first Flux start.</p>
      ${renderFluxSensoryCards(settings)}
    </section>

    </div>


    <div class="llm-actions">
      <button class="btn primary" onclick="saveFluxSettings()">Save</button>
    </div>

    </div>
    <div id="flux-settings-status" class="settings-status"></div>

  </div>
</div>`;
}
