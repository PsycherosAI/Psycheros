/**
 * Psycheros Client JavaScript
 * Handles SSE streaming, sidebar toggle, input management, and service worker.
 */

// =============================================================================
// Helpers
// =============================================================================

/**
 * Focus the message input only on non-touch (desktop) devices.
 * On touch devices, programmatic focus triggers the on-screen keyboard,
 * which is jarring after message streaming completes or on navigation.
 */
function focusInputWhenReady() {
  if (!('ontouchstart' in window || navigator.maxTouchPoints > 0)) {
    document.getElementById('message-input')?.focus();
  }
}

// =============================================================================
// State
// =============================================================================

let currentConversationId = null;
let isStreaming = false;
let pendingAttachmentId = null;
let pendingAttachmentUrl = null;
const pendingToolCalls = new Map();
let currentAbortController = null;
let streamingConversationId = null; // The conversation currently being streamed (may differ from currentConversationId)
let persistentSSE = null;

// General settings (display names)
globalThis.PsycherosSettings = { entityName: 'Assistant', userName: 'You', timezone: '' };
// Chat scroll control for other modules (voice.js): the call bar shifts
// the messages viewport — jump on call start, follow when it grows.
globalThis.PsycherosChatScroll = {
  jump: () => AutoScroll.jumpToBottom(),
  follow: () => AutoScroll.followIfLatched(),
};

// Selection mode state
let selectionMode = false;
const selectedConversations = new Set();
let pendingDeleteIds = null;

// Touch/swipe state
const touchState = {
  wrapper: null,
  startX: 0,
  startY: 0,
  currentX: 0,
  isDragging: false,
  longPressTimer: null,
};

// Context inspector state
let contextInspectorOpen = false;
let contextSnapshot = null;
let contextSearchQuery = '';

// Tokenizer state
let tokenizer = null;
let tokenizerReady = false;
let tokenizerFailed = false;

// =============================================================================
// Tokenizer
// =============================================================================

/**
 * Estimate tokens using the simple chars/4 heuristic (fallback).
 */
function estimateTokens(text) {
  return Math.ceil((text || '').length / 4);
}

/**
 * Count tokens using the loaded tokenizer, or fall back to estimate.
 */
function countTokens(text) {
  if (tokenizerReady && tokenizer) {
    try {
      return tokenizer.encode(text || '').length;
    } catch {
      return estimateTokens(text);
    }
  }
  return estimateTokens(text);
}

/**
 * Initialize the tokenizer from the vendored js-tiktoken and its
 * cl100k_base ranks (web/vendor/js-tiktoken — see its README). Both are
 * local files: counting tokens never asks another host for anything.
 */
async function initTokenizer() {
  try {
    const [{ Tiktoken }, { default: ranks }] = await Promise.all([
      import('/vendor/js-tiktoken/lite.js'),
      import('/vendor/js-tiktoken/ranks/cl100k_base.js')
    ]);
    tokenizer = new Tiktoken(ranks);
    tokenizerReady = true;
    // Re-render if context inspector is open
    renderContextInspector();
    // Update editor token count if visible
    updateEditorTokenCount();
  } catch (e) {
    console.warn('Tokenizer init failed, using estimate:', e);
    tokenizerFailed = true;
  }
}

// Start loading the tokenizer immediately
initTokenizer();

/**
 * Update the token count display in the file editor.
 * If no textarea is passed, finds one from the DOM.
 */
function updateEditorTokenCount(textarea) {
  const el = document.getElementById('settings-editor-tokens');
  if (!el) return;
  const ta = textarea || document.querySelector('[data-tokenize]');
  if (!ta) return;
  const tokens = countTokens(ta.value);
  const label = tokenizerReady ? 'tokens' : 'est. tokens';
  el.textContent = `${tokens.toLocaleString()} ${label}`;
}

// =============================================================================
// Persistent SSE Connection
// =============================================================================

/**
 * Initialize or reconnect the persistent SSE connection.
 * This connection receives DOM updates from background operations.
 */
function initPersistentSSE() {
  // Close existing connection if any
  if (persistentSSE) {
    persistentSSE.close();
    persistentSSE = null;
  }

  // Build URL with optional conversation filter
  const url = currentConversationId
    ? `/api/events?conversationId=${currentConversationId}`
    : '/api/events';

  persistentSSE = new EventSource(url);

  persistentSSE.addEventListener('connected', (event) => {
    try {
      const data = JSON.parse(event.data);
      console.log('Persistent SSE connected:', data.clientId);
    } catch (e) {
      console.warn('Failed to parse connected event:', e);
    }
  });

  // Ego-wake streaming in classic chat: self-initiated wakes
  // (promotions) have no per-request stream on this client — their
  // thinking/content fragments arrive via the flux_ego_* broadcasts. Grow
  // a temp assistant bubble live; the final dom_update row replaces it.
  // Routed turns are excluded (isStreaming true — the per-request stream
  // is already rendering).
  function fluxWakeBubbleEl() {
    var messages = document.getElementById('messages');
    if (!messages) return null;
    var el = document.getElementById('flux-wake-bubble');
    if (el) return el;
    if (isStreaming) return null;
    if (!currentConversationId || currentConversationId !== actionState.flux.hostConversationId) return null;
    el = document.createElement('div');
    el.className = 'msg msg--assistant';
    el.id = 'flux-wake-bubble';
    el.innerHTML =
      '<div class="msg-header"><span>' +
      (globalThis.PsycherosSettings.entityName || 'Assistant') +
      '</span><span></span></div>' +
      '<div class="thinking expanded"><div class="thinking-header"><span class="thinking-toggle">&#9660;</span><span>Thinking</span></div><div class="thinking-content"></div></div>' +
      '<div class="msg-content"></div>';
    messages.appendChild(el);
    AutoScroll.streamStart();
    return el;
  }

  function fluxWakeFeed(kind, fragment) {
    var el = fluxWakeBubbleEl();
    if (!el) return;
    if (kind === 'thinking') {
      var t = el.querySelector('.thinking-content');
      if (t) t.textContent += fragment;
    } else {
      var c = el.querySelector('.msg-content');
      // Text NODE, not textContent += — tool cards appended below live in
      // this same container; textContent assignment would wipe them.
      if (c) c.appendChild(document.createTextNode(fragment));
      var th = el.querySelector('.thinking');
      if (th) th.classList.remove('expanded');
    }
    AutoScroll.streamTick();
  }

  persistentSSE.addEventListener('avatar_mood', function(event) {
    try {
      var d = JSON.parse(event.data);
      window.PsycherosAvatar?.setMood(d, d.conversationId);
    } catch (_) {}
  });

  // The entity changed its look (avatar tool) or settings changed in
  // another tab — re-apply. This is the multi-tab settings sync.
  persistentSSE.addEventListener('avatar_settings_changed', function() {
    window.PsycherosAvatar?.refresh();
  });

  // The stage changed (the scene tool staged a place, or the library
  // mutated) — refetch this conversation's stage truth server-side, the
  // same compose-locally contract as the avatar's.
  persistentSSE.addEventListener('scene_changed', function() {
    window.PsycherosStage?.refresh();
  });

  // The entity took a pose — forward to the active source (the VRM
  // renderer plays it by file name; a custom pipeline's renderer gets the
  // clip's address in `url`; flat sources ignore it). `sustained` pins the
  // body against mood-beat displacement until the next pose or reset.
  persistentSSE.addEventListener('avatar_pose', function(event) {
    try {
      var d = JSON.parse(event.data);
      window.PsycherosAvatar?.setState({
        pose: { file: d.file, url: d.url ?? null, sustained: !!d.sustained },
      });
    } catch (_) {}
  });

  persistentSSE.addEventListener('flux_ego_thinking', function(event) {
    try { fluxWakeFeed('thinking', JSON.parse(event.data).fragment || ''); } catch (_) {}
  });
  persistentSSE.addEventListener('flux_ego_stream', function(event) {
    try { fluxWakeFeed('content', JSON.parse(event.data).fragment || ''); } catch (_) {}
  });

  // "The entity is speaking — read your screen": the same
  // rising two-note earcon the voice call uses for spontaneous speech,
  // played when an Ego wake lands with no call open to speak it. A live
  // call plays its own cue off spontaneous_start, so we stay silent there.
  persistentSSE.addEventListener('flux_ego_spoke', function() {
    if (document.getElementById('voice-overlay')) return;
    try { globalThis.playSpontaneousCue(); } catch (_) {}
  });

  // Wake-turn tool calls (toolcall parity): the same classic
  // tool cards the chat stream renders, grown live in the wake bubble.
  // The persisted Ego row (dom_update) replaces the bubble with full
  // cards + results on arrival.
  persistentSSE.addEventListener('flux_tool_call', function(event) {
    try {
      var data = JSON.parse(event.data);
      if (!data.toolCallId) return;
      var el = fluxWakeBubbleEl();
      if (!el) return;
      var card = createToolCard({
        id: data.toolCallId,
        function: { name: data.name, arguments: data.args || '{}' },
      });
      card.dataset.toolCallId = data.toolCallId;
      var c = el.querySelector('.msg-content');
      if (c) c.appendChild(card);
      AutoScroll.streamTick();
    } catch (_) {}
  });
  persistentSSE.addEventListener('flux_tool_result', function(event) {
    try {
      var data = JSON.parse(event.data);
      var card = document.querySelector(
        '#flux-wake-bubble .tool[data-tool-call-id="' + (data.toolCallId || '') + '"]'
      );
      if (card) {
        addToolResult(card, {
          toolCallId: data.toolCallId,
          content: data.result || '',
          isError: !!data.isError,
        });
        AutoScroll.streamTick();
      }
    } catch (_) {}
  });

  persistentSSE.addEventListener('dom_update', (event) => {
    try {
      const update = JSON.parse(event.data);
      const target = document.querySelector(update.target);
      if (target) {
        // Empty payload = clear the region. Direct assignment — htmx.swap
        // with empty content is unreliable, and regions that collapse via
        // :empty (held-skill chips) depend on a truly empty element.
        if (update.html === '') {
          target.innerHTML = '';
        } else {
          // A live-appended row REPLACES the Ego-wake temp bubble (the
          // streamed fragments it grew from are now persisted).
          if (update.target === '#messages' && update.swap === 'beforeend') {
            var wake = document.getElementById('flux-wake-bubble');
            if (wake) wake.remove();
          }
          htmx.swap(target, update.html, { swapStyle: update.swap || 'innerHTML' });
        }
        // Auto-scroll when content is appended to messages
        if (update.target === '#messages') {
          AutoScroll.streamTick();
        }
      }
    } catch (e) {
      console.error('Failed to handle dom_update:', e);
    }
  });

  // Desktop notifications — the entity messaged and this window isn't the
  // active one. The server already gated on the toggle and the privacy
  // preview setting; here we only check that the user isn't looking at
  // Psycheros right now (window unfocused covers both a backgrounded tab
  // and a visible window behind another app).
  persistentSSE.addEventListener('entity_message', function(event) {
    try {
      if (document.hasFocus()) return;
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      var data = JSON.parse(event.data);
      var n = new Notification(data.entityName || 'Psycheros', {
        body: data.body || 'New message',
        icon: '/icons/icon-192.svg',
        tag: 'psycheros-' + (data.conversationId || ''),
      });
      n.onclick = function() {
        window.focus();
        n.close();
        if (data.conversationId && currentConversationId !== data.conversationId) {
          loadConversationFromUrl(data.conversationId);
        }
      };
    } catch (e) {
      console.warn('[Notifications] Failed to display:', e);
    }
  });

  // Pulse streaming state (persistent SSE). The turn stream is created
  // lazily on first content (the bubble only exists once the Pulse says
  // something) and discarded on done; a later Pulse builds a fresh one.
  let pulseStreamState = null;
  let pulseStreamed = false;

  persistentSSE.addEventListener('content', (event) => {
    try {
      const data = JSON.parse(event.data);
      // Lazily open the Pulse's turn stream on first content
      if (!pulseStreamState) {
        const messages = document.getElementById('messages');
        if (!messages) return;
        document.getElementById('empty-state')?.remove();

        // Disable input and show stop button
        enterPulseStreamingMode();
        pulseStreamed = true;

        pulseStreamState = createTurnStreamState({ conversationId: null });
        AutoScroll.streamStart();
      }
      handleSSEEvent('content', data, pulseStreamState);
    } catch (e) {
      console.error('Failed to handle persistent content:', e);
    }
  });

  persistentSSE.addEventListener('thinking', (event) => {
    try {
      if (!pulseStreamState) return;
      handleSSEEvent('thinking', JSON.parse(event.data), pulseStreamState);
    } catch (e) {
      console.error('Failed to handle persistent thinking:', e);
    }
  });

  persistentSSE.addEventListener('tool_call', (event) => {
    try {
      if (!pulseStreamState) return;
      handleSSEEvent('tool_call', event.data, pulseStreamState);
    } catch (e) {
      console.error('Failed to handle persistent tool_call:', e);
    }
  });

  persistentSSE.addEventListener('tool_result', (event) => {
    try {
      if (!pulseStreamState) return;
      handleSSEEvent('tool_result', event.data, pulseStreamState);
    } catch (e) {
      console.error('Failed to handle persistent tool_result:', e);
    }
  });

  persistentSSE.addEventListener('status', (event) => {
    try {
      const status = JSON.parse(event.data);
      if (status.error) {
        // If we have an active stream, inject the error there
        if (pulseStreamState) {
          handleSSEEvent('status', event.data, pulseStreamState);
        } else {
          // No assistant element exists yet — create an error indicator
          // directly in the messages area so the user sees what happened.
          const messages = document.getElementById('messages');
          if (messages) {
            const errorEl = document.createElement('div');
            errorEl.className = 'msg msg--assistant';
            errorEl.innerHTML = `
              <div class="msg-header">
                <span>${globalThis.PsycherosSettings.entityName || 'Assistant'}</span>
              </div>
              <div class="msg-content"></div>
            `;
            const errorText = errorEl.querySelector('.msg-content');
            if (errorText) {
              const statusDiv = document.createElement('div');
              statusDiv.className = 'status error';
              statusDiv.style.color = 'var(--c-error)';
              statusDiv.textContent = status.error;
              errorText.appendChild(statusDiv);
            }
            messages.appendChild(errorEl);
            AutoScroll.jumpToBottom();
          }
        }
      } else if (status.retry) {
        // Transient retry during Pulse streaming
        if (pulseStreamState) {
          handleSSEEvent('status', event.data, pulseStreamState);
          showToast(status.message, 'warning');
        }
      }
    } catch (e) {
      console.error('Failed to handle persistent status:', e);
    }
  });

  persistentSSE.addEventListener('done', (event) => {
    try {
      if (!pulseStreamState) {
        // No stream on this connection. If the Pulse was streaming
        // when the old SSE connection was torn down, pulseStreamingPulseId
        // will still be set at module level. The done event on this new
        // connection signals the Pulse finished — exit streaming mode.
        if (pulseStreamingPulseId) {
          pulseStreamingPulseId = null;
          exitPulseStreamingMode();
        }
        return;
      }
      handleSSEEvent('done', event.data, pulseStreamState);
      // Reset pulse streaming state (keep pulseStreamed so pulse_complete
      // knows we received the stream and doesn't unnecessarily reload)
      pulseStreamState = null;
      pulseStreamingPulseId = null;

      // Re-enable input and restore send button
      exitPulseStreamingMode();
    } catch (e) {
      console.error('Failed to handle persistent done:', e);
    }
  });

  persistentSSE.addEventListener('message_id', (event) => {
    try {
      const { role, id } = JSON.parse(event.data);
      const messages = document.getElementById('messages');
      if (!messages) return;
      if (role === 'user') {
        // Find the last user or pulse message without a data-message-id
        const userMsgs = messages.querySelectorAll('.msg--user:not([data-message-id]), .msg--pulse:not([data-message-id])');
        const lastUserMsg = userMsgs[userMsgs.length - 1];
        if (lastUserMsg) addMessageEditCapability(lastUserMsg, id);
      } else if (role === 'assistant') {
        // The stream state is discarded after done, so query the DOM
        const asstMsgs = messages.querySelectorAll('.msg--assistant:not([data-message-id])');
        const lastAsstMsg = asstMsgs[asstMsgs.length - 1];
        if (lastAsstMsg) addMessageEditCapability(lastAsstMsg, id);
      }
    } catch (e) {
      console.error('Failed to handle persistent message_id:', e);
    }
  });

  persistentSSE.addEventListener('pulse_complete', (event) => {
    try {
      const { conversationId } = JSON.parse(event.data);
      // Don't reload the conversation if the user is viewing settings —
      // they'll see the Pulse response when they navigate back to the chat.
      const viewingSettings = document.getElementById('settings-content') !== null;
      if (!pulseStreamed && !pulseStreamState && conversationId === currentConversationId && !viewingSettings) {
        // Streaming was missed entirely — reload the conversation to show the response
        loadConversationFromUrl(conversationId, { silent: true });
      }
      pulseStreamed = false;
    } catch (e) {
      console.error('Failed to handle pulse_complete:', e);
    }
  });

  persistentSSE.addEventListener('mcp_status', (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.message) {
        if (data.connected && data.alive) {
          showToast(data.message, 'warning');
        } else {
          showToast(data.message, 'warning');
        }
      }
    } catch (e) {
      console.warn('Failed to handle mcp_status:', e);
    }
  });

  persistentSSE.addEventListener('embedding_reindex', (event) => {
    try {
      globalThis.ReindexBanner?.onEvent(JSON.parse(event.data));
    } catch (e) {
      console.warn('Failed to handle embedding_reindex:', e);
    }
  });

  persistentSSE.onerror = () => {
    // Don't rely on EventSource built-in reconnect — it can silently get
    // stuck in CONNECTING state. Close explicitly and reconnect ourselves.
    persistentSSE.close();
    persistentSSE = null;
    // Reconnect after a short delay to avoid tight error loops
    setTimeout(initPersistentSSE, 1000);
  };
}

// Check the embedding index dimension against the settings model. The
// settings file can drift from the vec0 tables when a model switch was
// saved but its re-embed never completed — retrieval silently fails with
// dimension mismatches until re-indexed. The server logs this at boot, but
// the model_change_detected SSE event is one-shot and easily missed, so
// re-derive the state on every page load.
async function checkEmbeddingSync() {
  try {
    const resp = await fetch('/api/embedding-settings');
    if (!resp.ok) return;
    const data = await resp.json();
    if (
      typeof data.resolvedDimension === 'number' &&
      typeof data.actualDimension === 'number' &&
      data.resolvedDimension !== data.actualDimension
    ) {
      globalThis.ReindexBanner?.onEvent({
        phase: 'model_change_detected',
        message: `Embedding index out of sync — settings model is ${data.resolvedDimension}d but indexed data is ${data.actualDimension}d.`,
      });
    }
  } catch (e) {
    console.warn('Failed to check embedding sync:', e);
  }
}

// =============================================================================
// Audio settings — the Clips tab (what listens, how long recordings stay)
// =============================================================================

/** Fetch one tab's panel into the content area (what a tab click does). */
function reloadAudioTab(tab) {
  htmx.ajax('GET', '/fragments/settings/voice/' + tab, { target: '#settings-content', swap: 'innerHTML' });
}

/** The Audio settings page, on its first tab. */
function reloadAudioPage() {
  htmx.ajax('GET', '/fragments/settings/voice', { target: '#chat', swap: 'innerHTML' });
}

/** POST JSON and give back the server's answer, or throw its reason. */
async function postSettings(url, body) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.error) {
    throw new Error(data.error || 'The server did not accept that.');
  }
  return data;
}

/** The Clips tab's pick: the listening service that hears clips. */
async function setClipListener(value) {
  try {
    await postSettings('/api/audio/settings', { listener: value || 'none' });
    refreshMicAvailability(true);
    // Whether the microphone can appear depends on the pick; the tab says so.
    reloadAudioTab('clips');
  } catch (error) {
    showToast(error.message, 'error');
    reloadAudioTab('clips');
  }
}

/** The Clips tab's switch: whether the chat bar offers a microphone. Off,
 * the Send button is always the Send button. */
async function toggleAudioClips() {
  var enabled = document.getElementById('audio-clips-enabled').checked;
  try {
    await postSettings('/api/audio/settings', { enabled: enabled });
    showToast(enabled ? 'Audio clips enabled' : 'Audio clips disabled');
    refreshMicAvailability(true);
    reloadAudioTab('clips');
  } catch (error) {
    showToast(error.message, 'error');
    reloadAudioTab('clips');
  }
}

/** The Clips tab's voice pick: the voice the entity's clips are spoken in. */
async function setClipVoice(id) {
  try {
    await postSettings('/api/voice/settings', { clipVoiceId: id });
  } catch (error) {
    showToast(error.message, 'error');
    reloadAudioTab('clips');
  }
}

/** The Clips tab's switch for the audio_clip tool — the same switch
 * Settings > Tools holds. */
async function toggleClipTool() {
  var enabled = document.getElementById('clip-tool-enabled').checked;
  try {
    const resp = await fetch('/api/tools-settings/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'audio_clip', enabled: enabled }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.error) throw new Error(data.error || 'The server did not accept that.');
    showToast(enabled ? 'The entity can send audio clips' : 'The entity cannot send audio clips');
  } catch (error) {
    showToast(error.message, 'error');
    reloadAudioTab('clips');
  }
}

async function saveAudioRetention(value) {
  try {
    await postSettings('/api/audio/settings', { retentionDays: Number(value) });
    showToast(value === '0'
      ? 'Recordings are kept until deleted by hand'
      : `Recordings are kept for ${value} days`);
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function purgeAudio() {
  if (!confirm('Delete every audio clip and audio file now? What was heard stays in the conversations. The entity\'s own clips are kept.')) return;
  try {
    const data = await postSettings('/api/audio/purge', {});
    showToast(data.purged
      ? `Deleted ${data.purged} recording${data.purged === 1 ? '' : 's'}`
      : 'There were no recordings to delete');
    reloadAudioTab('clips');
  } catch (error) {
    showToast(error.message, 'error');
  }
}

// =============================================================================
// Initialization
// =============================================================================

document.addEventListener('DOMContentLoaded', () => {
  // Register service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  }

  // Push notification subscription — only when the notification toggle is
  // ON. Subscribing every browser that happens to hold an old permission
  // (granted in a previous era or another device) created ghost
  // subscriptions that received pushes their user never opted into.
  if ('serviceWorker' in navigator && 'PushManager' in window) {
    if (Notification.permission === 'granted') {
      fetch('/api/notifications/settings')
        .then((r) => r.json())
        .then((s) => { if (s.enabled) subscribeToPushNotifications(); })
        .catch(() => {});
    }
  }

  // Check if URL has a conversation ID (e.g., /c/abc123)
  const match = globalThis.location.pathname.match(/^\/c\/([^/]+)$/);
  if (match) {
    const conversationId = match[1];
    currentConversationId = conversationId;
    loadConversationFromUrl(conversationId);
  }

  // Initialize persistent SSE connection for background updates
  initPersistentSSE();

  // Whether the message box shows a microphone (a source can hear a clip)
  refreshMicAvailability();

  // Surface embedding settings-vs-index dimension drift (e.g. a model
  // switch whose re-embed never completed) via the re-index banner.
  checkEmbeddingSync();

  // Reconnect SSE and reload conversation when returning to the app (mobile PWA).
  // Mobile browsers drop EventSource connections when the app is backgrounded,
  // so Pulse messages fired while away are missed. This listener ensures the
  // connection is re-established and any missed messages are fetched on return.
  //
  // The conversation reload is debounced (1500ms) and heavily guarded to avoid
  // destroying the textarea while the user is typing. On Android PWA, the
  // virtual keyboard can trigger spurious visibilitychange events that would
  // otherwise dismiss the keyboard and flash-destroy the input. The SSE is
  // reconnected on every visible event (unless a Pulse is streaming) to
  // prevent stuck CONNECTING states from silently dropping Pulse events.
  let visibilityReloadTimer = null;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      // Cancel any pending reload — the page is going away again (e.g. keyboard
      // flicker where hidden→visible→hidden→visible resolves quickly).
      if (visibilityReloadTimer) {
        clearTimeout(visibilityReloadTimer);
        visibilityReloadTimer = null;
      }
      return;
    }

    // visible — reconnect SSE unless a Pulse is actively streaming on this
    // connection. When streaming, tearing down the SSE would lose in-flight
    // content. The pulse_complete fallback reload would recover the data but
    // the real-time experience would be disrupted.
    // A connection stuck in CONNECTING (no active streaming) is dead — the
    // old health check treated CONNECTING as healthy, which is why Pulses
    // stopped appearing until a manual refresh.
    if (!pulseStreamingPulseId) {
      initPersistentSSE();
    }

    // Skip reload entirely when the user is actively interacting:
    //   - No conversation loaded
    //   - Chat or Pulse is actively streaming (DOM is being updated live)
    //   - The message input is focused (user is typing)
    //   - The virtual keyboard is open on mobile (visualViewport shrunk)
    if (!currentConversationId) return;
    if (isStreaming) return;
    if (pulseStreamingPulseId) return;

    const input = document.getElementById('message-input');
    if (input && document.activeElement === input) return;

    // Detect virtual keyboard on mobile: when the keyboard is open,
    // visualViewport.height is less than window.innerHeight
    const vv = window.visualViewport;
    if (vv && vv.height < window.innerHeight * 0.75) return;

    // Debounce the reload: only fire if the page stays visible for 1500ms.
    // Brief visibility flickers (keyboard pop) will be cancelled by the
    // hidden handler above before the timer fires.
    if (visibilityReloadTimer) clearTimeout(visibilityReloadTimer);

    visibilityReloadTimer = setTimeout(() => {
      visibilityReloadTimer = null;

      // Re-check conditions at fire time — state may have changed during debounce
      const viewingSettings = document.getElementById('settings-content') !== null;
      if (viewingSettings) return;
      if (isStreaming) return;
      if (pulseStreamingPulseId) return;

      const inputNow = document.getElementById('message-input');
      if (inputNow && document.activeElement === inputNow) return;
      if (inputNow?.value?.trim()) return;

      const vvNow = window.visualViewport;
      if (vvNow && vvNow.height < window.innerHeight * 0.75) return;

      // Skip reload if the browser reports offline — Android PWA network
      // may not be ready yet after backgrounding. The SSE reconnection will
      // handle catching up once connectivity returns.
      if (!navigator.onLine) return;

      loadConversationFromUrl(currentConversationId, { silent: true });
    }, 1500);
  });

  // Load general settings (display names + accessibility text scales)
  fetch('/api/general-settings')
    .then(r => r.json())
    .then(data => {
      if (data) {
        window.PsycherosSettings.entityName = data.entityName || 'Assistant';
        window.PsycherosSettings.userName = data.userName || 'You';
        window.PsycherosSettings.timezone = data.timezone || '';
        applyUiTextScales(data.textScale, data.lineHeight);
      }
    })
    .catch(() => {});

  // Event delegation for token counting in the file editor textarea
  document.addEventListener('input', (e) => {
    if (e.target.matches('[data-tokenize]')) {
      updateEditorTokenCount(e.target);
    }
  });

  // Initial token count for any editor that may already be loaded
  updateEditorTokenCount();

  // Event delegation for conversation list clicks
  // This avoids inline onclick handlers (XSS prevention)
  document.addEventListener('click', (e) => {
    // Handle checkbox clicks in selection mode
    if (e.target.classList.contains('conv-select-checkbox')) {
      const wrapper = e.target.closest('.conv-item-wrapper');
      if (wrapper) {
        toggleSelection(wrapper);
      }
      return;
    }

    const convItem = e.target.closest('.conv-item[data-conv-id]');
    if (convItem) {
      // In selection mode, toggle selection instead of navigating
      if (selectionMode) {
        e.preventDefault();
        const wrapper = convItem.closest('.conv-item-wrapper');
        if (wrapper) {
          toggleSelection(wrapper);
        }
        return;
      }

      const id = convItem.dataset.convId;
      if (id) {
        e.preventDefault();
        selectConversation(id);
      }
    }
  });

  // Right-click for selection mode (desktop)
  document.addEventListener('contextmenu', (e) => {
    const wrapper = e.target.closest('.conv-item-wrapper');
    if (wrapper) {
      e.preventDefault();
      enterSelectionMode(wrapper);
    }
  });

  // ESC key exits selection mode or closes modal
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.querySelector('.modal-backdrop.visible')) {
        closeDeleteModal();
      } else if (selectionMode) {
        exitSelectionMode();
      }
    }
  });

  // Initialize touch handlers for swipe
  initConversationTouchHandlers();

  // Create selection bar and modal containers
  createUIContainers();

  // Initialize smart auto-scroll
  AutoScroll.init();

  // Focus input on load
  const input = document.getElementById('message-input');
  if (input) {
    // Restore any saved draft for the initial view (home or direct /c/:id URL).
    // Direct /c/:id URLs also call restoreDraft() from loadConversationFromUrl,
    // but that runs before the message-input is in the DOM; this runs after.
    restoreDraft();
    input.focus();
  }

  // Scroll to bottom when chat content is swapped via HTMX (sidebar clicks)
  document.body.addEventListener('htmx:afterSwap', (e) => {
    // htmx fires afterSwap once per element a response touched — the main
    // target and every out-of-band one (tab buttons, the header title), each
    // carrying the main target. React to the main swap alone.
    if (e.target !== e.detail.target) return;
    const targetId = e.detail.target?.id;
    if (targetId === 'chat') {
      AutoScroll.reinit();
      if (document.getElementById('load-earlier-sentinel') && currentConversationId) {
        LazyLoader.init(currentConversationId);
      } else {
        LazyLoader.cleanup();
      }
      requestAnimationFrame(() => AutoScroll.jumpToBottom());
      // Re-restore draft after any HTMX-driven #chat swap (e.g. HTMX-SSE
      // auto-refresh) — the swap resets the textarea, so without this the
      // saved draft would be lost. saveDraft on every keystroke keeps
      // localStorage current; we don't need a matching beforeSwap save.
      restoreDraft();
      // The swap rebuilt the message box: an attachment still waiting to
      // be sent goes back on show, and the microphone slot is re-asked for.
      renderPendingAttachment();
      refreshMicAvailability();
    }

    // Initialize graph view if present in chat or settings-content
    if ((targetId === 'chat' || targetId === 'settings-content') && document.getElementById('graph-container')) {
      loadGraphView();
    }

    // Discord Hub: re-trigger channel picker loading on HTMX re-swap.
    // The inline script may not re-execute on subsequent swaps.
    if (targetId === 'chat' && document.getElementById('discord-channel-picker') && typeof loadDiscordChannelPicker === 'function') {
      loadDiscordChannelPicker();
    }
  });
});

// =============================================================================
// Push Notifications
// =============================================================================

/**
 * Convert a base64 URL-encoded string to a Uint8Array.
 * Needed for the applicationServerKey in pushManager.subscribe().
 */
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * Subscribe to push notifications.
 * Fetches the VAPID public key from the server, then subscribes via the
 * push manager and sends the subscription to the server for storage.
 */
async function subscribeToPushNotifications() {
  try {
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    if (existing) {
      return; // Already subscribed
    }

    // Fetch VAPID public key
    const keyResponse = await fetch('/api/push/vapid-key');
    if (!keyResponse.ok) {
      console.warn('[Push] Failed to fetch VAPID key');
      return;
    }
    const { publicKey } = await keyResponse.json();
    const applicationServerKey = urlBase64ToUint8Array(publicKey);

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });

    // Send subscription to server
    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: subscription.endpoint,
        keys: subscription.toJSON().keys,
      }),
    });

    console.log('[Push] Subscribed to push notifications');
  } catch (err) {
    console.warn('[Push] Subscription failed:', err);
  }
}

/**
 * Request notification permission from the user.
 * If granted, automatically subscribes to push notifications.
 * Returns the permission state string.
 *
 * Exposed as window.requestNotificationPermission for use by settings UI.
 */
window.requestNotificationPermission = async function() {
  if (!('Notification' in window)) {
    return 'unsupported';
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return 'unsupported';
  }

  const permission = await Notification.requestPermission();
  if (permission === 'granted') {
    await subscribeToPushNotifications();
  }
  return permission;
};

// =============================================================================
// Desktop Notifications settings (General Settings > Notifications tab)
// =============================================================================
const PsycherosNotifications = {
  /** Load toggle state + show the browser permission line. */
  async refresh() {
    try {
      const res = await fetch('/api/notifications/settings');
      const s = await res.json();
      const en = document.getElementById('notif-enabled');
      const pv = document.getElementById('notif-preview');
      if (en) en.checked = !!s.enabled;
      if (pv) pv.checked = !!s.showPreview;
    } catch (_) { /* leave checkboxes as-is */ }
    const perm = document.getElementById('notif-permission');
    if (perm) {
      perm.textContent = !('Notification' in window)
        ? 'This browser does not support notifications.'
        : 'Browser permission: ' + Notification.permission;
    }
  },

  async toggle(on) {
    if (on && 'Notification' in window && Notification.permission !== 'granted') {
      const perm = await window.requestNotificationPermission();
      if (perm !== 'granted') {
        this.status(
          "Browser permission wasn't granted — the toggle is saved and takes effect once this site is allowed to notify.",
          false
        );
      }
    }
    await this._save({ enabled: on });
    if (on && 'Notification' in window && Notification.permission === 'granted') {
      this.status('Notifications on.', true);
    } else if (on) {
      // already warned above; don't stack messages
    } else {
      this.status('Notifications off.', true);
    }
  },

  async preview(on) {
    await this._save({ showPreview: on });
    this.status(on ? 'Previews on.' : 'Notifications will say "New message" only.', true);
  },

  async test() {
    try {
      const res = await fetch('/api/notifications/test', { method: 'POST' });
      const data = await res.json();
      this.status(data.message || 'Test finished.', !!data.ok);
    } catch (e) {
      this.status('Test failed: ' + e.message, false);
    }
  },

  async _save(patch) {
    try {
      await fetch('/api/notifications/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
    } catch (e) {
      this.status('Could not save: ' + e.message, false);
    }
  },

  status(msg, ok) {
    const el = document.getElementById('notif-status');
    if (!el) return;
    el.className = 'settings-status visible ' + (ok ? 'success' : 'error');
    el.textContent = msg;
    clearTimeout(this._statusTimer);
    this._statusTimer = setTimeout(() => {
      el.className = 'settings-status';
    }, 6000);
  },
};
globalThis.PsycherosNotifications = PsycherosNotifications;

function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.querySelector('.sidebar-overlay');

  sidebar?.classList.toggle('open');
  overlay?.classList.toggle('open');
}

/**
 * Close sidebar after navigation (for settings links).
 */
function closeSidebarAfterNav() {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.querySelector('.sidebar-overlay');

  if (sidebar?.classList.contains('open')) {
    sidebar.classList.remove('open');
    overlay?.classList.remove('open');
  }
}

// =============================================================================
// Conversations
// =============================================================================

/**
 * Load a conversation from URL on initial page load.
 * Called when user navigates directly to /c/:id
 */
async function loadConversationFromUrl(conversationId, { silent = false } = {}) {
  currentConversationId = conversationId;

  // Clear context inspector state for the new conversation
  contextSnapshot = null;

  try {
    // Fetch the chat fragment from the dedicated fragment endpoint
    const response = await fetch(`/fragments/chat/${conversationId}`);

    if (!response.ok) {
      if (response.status === 404) {
        if (!silent) showToast('Conversation not found');
        history.replaceState({}, '', '/');
        return;
      }
      throw new Error('Failed to load conversation');
    }

    const html = await response.text();

    // Parse the response to extract OOB elements
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    // Handle header title OOB swap
    const headerTitleOob = doc.querySelector('#header-title[hx-swap-oob]');
    if (headerTitleOob) {
      const headerTitle = document.getElementById('header-title');
      if (headerTitle) {
        headerTitle.innerHTML = headerTitleOob.innerHTML;
      }
      headerTitleOob.remove();
    }

    // Set the chat content (without OOB elements)
    const chat = document.getElementById('chat');
    if (chat) {
      chat.innerHTML = doc.body.innerHTML;
    }

    // Re-init scroll system for new DOM — defer scroll until browser has laid out content
    AutoScroll.reinit();

    // Show/hide voice call button based on voice enabled state
    updateVoiceCallButtonVisibility();

    // Initialize lazy loading for older messages
    if (document.getElementById('load-earlier-sentinel')) {
      LazyLoader.init(conversationId);
    } else {
      LazyLoader.cleanup();
    }

    requestAnimationFrame(() => AutoScroll.jumpToBottom());

    // Mark as active in sidebar after it loads
    // Use a small delay to wait for the sidebar conversation list to load
    setTimeout(() => {
      document.querySelectorAll('.conv-item').forEach((item) => {
        item.classList.toggle('active', item.dataset.convId === conversationId);
      });
    }, 500);

    // Focus input
    focusInputWhenReady();

    // Restore any saved draft for this conversation (Discord-style persistence)
    restoreDraft();

  } catch (error) {
    console.error('Failed to load conversation:', error);
    if (!silent) showToast('Failed to load conversation');
  }
}

/** The conversation view of a brand-new conversation: an empty thread and
 * the message box. The home view cannot stand in for it — its list carries
 * no id on purpose (see `renderEmptyState`), and the turn's bubbles are
 * appended to that id. */
function showNewConversationView() {
  const chat = document.getElementById('chat');
  if (!chat) return;
  chat.innerHTML = `
    <div class="messages" id="messages">
      <div class="empty-state" id="empty-state">
        <div class="empty-title">Psycheros</div>
        <p class="empty-text">What's on your mind?</p>
      </div>
    </div>
    ${composerHtml()}
  `;
}

async function newConversation() {
  try {
    const response = await fetch('/api/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });

    if (!response.ok) {
      throw new Error('Failed to create conversation');
    }

    const conversation = await response.json();
    currentConversationId = conversation.id;

    // Reconnect persistent SSE for the new conversation
    initPersistentSSE();

    // Reset header title to default
    const headerTitle = document.getElementById('header-title');
    if (headerTitle) {
      headerTitle.textContent = 'Psycheros';
    }

    // Reload conversation list
    htmx.trigger('#conv-list', 'load');

    // Clear context inspector state — new conversation has no snapshots yet
    contextSnapshot = null;
    if (contextInspectorOpen) {
      renderContextInspector();
    }

    // Clear chat and show empty state with input area
    showNewConversationView();

    // Clean up lazy loader — new conversation has no older messages
    LazyLoader.cleanup();

    // Update URL
    history.pushState({}, '', `/c/${conversation.id}`);

    // Close sidebar
    const sidebar = document.getElementById('sidebar');
    const overlay = document.querySelector('.sidebar-overlay');
    if (sidebar?.classList.contains('open')) {
      sidebar.classList.remove('open');
      overlay?.classList.remove('open');
    }

    // Focus input
    focusInputWhenReady();

  } catch (error) {
    console.error('Failed to create conversation:', error);
    showToast('Failed to create conversation');
  }
}

function selectConversation(id) {
  // Don't abort in-progress generation — let it continue in the background
  // so the full response is persisted on the server. We just detach the
  // UI state from the old conversation's stream.
  // streamingConversationId retains the old value so sendMessage knows it's orphaned.

  // Save the draft for the conversation we're leaving BEFORE currentConversationId
  // changes. Sidebar clicks route through this function (not HTMX), so this is
  // the only save point that runs while the old conversation ID is still active.
  // (saveDraft on every keystroke keeps localStorage current, so this is mostly
  // defensive — but it's load-bearing on the first nav from the __new__ slot.)
  saveDraft();

  // Detach from the old stream without aborting it
  currentAbortController = null;
  isStreaming = false;
  pendingToolCalls.clear();
  currentConversationId = id;

  // Reconnect persistent SSE for the new conversation
  initPersistentSSE();

  // Update active state in list
  document.querySelectorAll('.conv-item').forEach((item) => {
    item.classList.toggle('active', item.dataset.convId === id);
  });

  // Re-enable input and restore send button
  const input = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-btn');
  if (input) input.disabled = false;
  if (sendBtn) {
    sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>';
    sendBtn.onclick = Psycheros.sendMessage;
    sendBtn.classList.remove('stop-btn');
    sendBtn.classList.add('send-btn');
    sendBtn.disabled = false;
  }

  // Clear context inspector state — snapshots belong to the previous conversation
  // and must not leak into the new one
  contextSnapshot = null;
  if (contextInspectorOpen) {
    loadContextSnapshots();
  } else {
    renderContextInspector();
  }

  // Load chat content (handles both initial load and returning from settings/views)
  loadConversationFromUrl(id);

  // Update URL to reflect the selected conversation
  history.pushState({}, '', `/c/${id}`);

  // Close sidebar after selecting conversation (only if open — don't toggle)
  closeSidebarAfterNav();

  // Re-evaluate the hosted-conversation composer guard for the newly
  // selected conversation immediately (the 8s poll would lag a switch).
  updateFluxButtonVisibility();
}

// =============================================================================
// Input Handling
// =============================================================================

function autoResize(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = Math.min(textarea.scrollHeight, 200) + 'px';
}

// =============================================================================
// Draft persistence (unsent text in the composer)
// =============================================================================

// Discord-style: unsent text lives in localStorage keyed per-conversation so
// navigating away to settings or another conversation — or closing the tab —
// doesn't lose what the user was typing. A synthetic "__new__" slot holds the
// draft for the no-conversation home view. Storage is wrapped in try/catch so
// private-mode browsers or quota errors degrade silently — no UI breakage.
//
// Saves are synchronous (no debounce): localStorage writes for short strings
// are sub-millisecond, and a debounce introduced a timing bug where the save
// fired after currentConversationId had changed on navigation, writing the
// draft to the wrong conversation's key.
const DRAFT_PREFIX = 'psycheros:draft:';
const NEW_CONVERSATION_DRAFT_KEY = DRAFT_PREFIX + '__new__';

function draftKeyForConversation(conversationId) {
  return conversationId ? (DRAFT_PREFIX + conversationId) : NEW_CONVERSATION_DRAFT_KEY;
}

function saveDraft() {
  const input = document.getElementById('message-input');
  if (!input) return;
  const key = draftKeyForConversation(currentConversationId);
  const value = input.value;
  try {
    if (value) {
      localStorage.setItem(key, value);
    } else {
      localStorage.removeItem(key);
    }
  } catch (_e) {
    // localStorage unavailable (private mode, quota) — drafts just won't persist
  }
}

function restoreDraft() {
  const input = document.getElementById('message-input');
  if (!input) return;
  let value = '';
  try {
    value = localStorage.getItem(draftKeyForConversation(currentConversationId)) || '';
  } catch (_e) {
    return;
  }
  input.value = value;
  if (value) autoResize(input);
}

function clearDraft(conversationId) {
  try {
    localStorage.removeItem(draftKeyForConversation(conversationId));
  } catch (_e) {
    // ignore
  }
}

function isMobileDevice() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && window.innerWidth < 768);
}

function handleKeyDown(event) {
  if (event.key === 'Enter' && !event.shiftKey && !isMobileDevice()) {
    event.preventDefault();
    sendMessage();
  }
}

// Track if stop button has been pressed once (for double-tap confirmation)
let stopConfirmed = false;
let pulseStreamingPulseId = null;

/**
 * Handle first tap on stop button - require confirmation.
 * Shows a red confirm state, then stops on second tap.
 */
function requestStopGeneration() {
  const sendBtn = document.getElementById('send-btn');
  if (!sendBtn || !isStreaming) return;

  if (stopConfirmed) {
    // Second tap - actually stop
    stopGeneration();
  } else {
    // First tap - show confirmation state (orange warning)
    stopConfirmed = true;
    sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
    sendBtn.classList.add('stop-confirm');

    // Reset confirmation after 3 seconds if not tapped again
    setTimeout(() => {
      if (stopConfirmed && isStreaming) {
        stopConfirmed = false;
        sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
        sendBtn.classList.remove('stop-confirm');
      }
    }, 3000);
  }
}

/**
 * Stop the current generation. Posts to /api/chat/stop first so the server's
 * cancel() can mark the abort as a user-initiated Stop (not a network drop),
 * then aborts the SSE stream. The server uses the marker to break instead of
 * drain — halting further persistence and tool execution.
 */
function stopGeneration() {
  if (currentAbortController && isStreaming) {
    const convId = streamingConversationId ?? currentConversationId;
    if (convId) {
      // Fire-and-forget; the server may receive this after the abort lands,
      // in which case the flag is consumed on the next turn's start.
      fetch('/api/chat/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: convId }),
        keepalive: true,
      }).catch((err) => {
        console.warn('[Stop] Failed to notify server, aborting anyway:', err);
      });
    }
    currentAbortController.abort();
    currentAbortController = null;
    stopConfirmed = false;
    // The finally block in sendMessage will handle cleanup
  }
}

// =============================================================================
// Pulse Streaming Controls
// =============================================================================

/**
 * Enter Pulse streaming mode: disable input, show stop button.
 */
async function enterPulseStreamingMode() {
  const input = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-btn');

  input?.setAttribute('disabled', '');

  if (sendBtn) {
    stopConfirmed = false;
    sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
    sendBtn.onclick = requestStopPulseGeneration;
    sendBtn.classList.add('stop-btn');
    sendBtn.classList.remove('send-btn', 'stop-confirm');
    sendBtn.disabled = false;
  }

  // Look up the running Pulse for this conversation
  if (currentConversationId) {
    try {
      const res = await fetch(`/api/pulses/running/${currentConversationId}`);
      if (res.ok) {
        const data = await res.json();
        pulseStreamingPulseId = data.pulseId;
      }
    } catch {
      // Ignore — stop button just won't work if lookup fails
    }
  }
}

/**
 * Exit Pulse streaming mode: re-enable input, restore send button.
 */
function exitPulseStreamingMode() {
  const input = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-btn');

  input?.removeAttribute('disabled');

  if (sendBtn) {
    sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>';
    sendBtn.onclick = Psycheros.sendMessage;
    sendBtn.classList.remove('stop-btn', 'stop-confirm');
    sendBtn.classList.add('send-btn');
    sendBtn.disabled = false;
  }

  focusInputWhenReady();
}

/**
 * Request stop for a Pulse-generated response (double-tap confirmation).
 */
function requestStopPulseGeneration() {
  const sendBtn = document.getElementById('send-btn');
  if (!sendBtn || !pulseStreamingPulseId) return;

  if (stopConfirmed) {
    stopPulseGeneration();
  } else {
    stopConfirmed = true;
    sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
    sendBtn.classList.add('stop-confirm');
    // Reset confirmation after 3 seconds if not confirmed
    setTimeout(() => {
      if (stopConfirmed && pulseStreamingPulseId) {
        stopConfirmed = false;
        sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
        sendBtn.classList.remove('stop-confirm');
      }
    }, 3000);
  }
}

/**
 * Stop the running Pulse by calling the abort API.
 */
async function stopPulseGeneration() {
  if (!pulseStreamingPulseId) return;
  try {
    await fetch(`/api/pulses/${pulseStreamingPulseId}/stop`, { method: 'POST' });
  } catch (e) {
    console.error('Failed to stop pulse:', e);
  }
  stopConfirmed = false;
}

// =============================================================================
// Messaging
// =============================================================================

// =============================================================================
// The message box
// =============================================================================

/** The message box's markup, from the one copy the app shell carries
 * (`<template id="composer-template">`, `composerMarkup()` in templates.ts). */
function composerHtml() {
  const template = document.getElementById('composer-template');
  return template ? template.innerHTML : '';
}

function closeAttachSheet() {
  const sheet = document.getElementById('attach-sheet');
  if (sheet) sheet.hidden = true;
  document.getElementById('attach-btn')?.setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', outsideAttachSheet, true);
}

function outsideAttachSheet(event) {
  const target = event.target;
  if (
    target instanceof Element &&
    (target.closest('#attach-sheet') || target.closest('#attach-btn'))
  ) return;
  closeAttachSheet();
}

/** The `+` button: a small sheet with Photo and Audio file. */
function toggleAttachSheet(button) {
  const sheet = document.getElementById('attach-sheet');
  if (!sheet || !button) return;
  const opening = sheet.hidden;
  closeAttachSheet();
  if (!opening) return;
  sheet.hidden = false;
  button.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', outsideAttachSheet, true);
}

/** A row of the sheet: open the file picker for that kind only. */
function pickAttachment(kind) {
  const input = document.getElementById('attach-input');
  closeAttachSheet();
  if (!input) return;
  input.accept = kind === 'audio' ? AUDIO_ACCEPT : 'image/*';
  input.value = '';
  input.click();
}

// =============================================================================
// Attachments
// =============================================================================

/** 'image' or 'audio' — which understanding the server runs at send time. */
let pendingAttachmentKind = 'image';
/** What the waiting chip says (an audio file's name and length). */
let pendingAttachmentLabel = '';

const AUDIO_FILE_NAME = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|weba|wma|aiff?|amr)$/i;
/** The same set as picker tokens. A bare `audio/*` on iOS greys out every
 * file in the Files browser — .wav included — so the picker needs the
 * explicit extensions to offer them. Keep in sync with AUDIO_FILE_NAME. */
const AUDIO_ACCEPT = 'audio/*,' + [
  '.mp3', '.wav', '.ogg', '.oga', '.m4a', '.aac', '.flac', '.opus',
  '.weba', '.wma', '.aif', '.aiff', '.amr',
].join(',');

/** Show what is waiting to be sent, or nothing. The `has-attachment`
 * class is what the stylesheet reads to swap the microphone for Send. */
function renderPendingAttachment(html) {
  const preview = document.getElementById('attachment-preview');
  const container = document.querySelector('.input-container');
  const waiting = pendingAttachmentId !== null || html !== undefined;
  container?.classList.toggle('has-attachment', waiting);
  if (!preview) return;
  if (!waiting) {
    preview.style.display = 'none';
    preview.innerHTML = '';
    preview.classList.remove('is-audio');
    return;
  }
  preview.classList.toggle('is-audio', pendingAttachmentKind === 'audio');
  preview.style.display = 'flex';
  if (html !== undefined) {
    preview.innerHTML = html;
    return;
  }
  if (pendingAttachmentKind === 'audio') {
    preview.innerHTML = `
      <audio controls preload="metadata" src="${escapeHtml(pendingAttachmentUrl)}" class="attachment-audio-player"></audio>
      <span class="attachment-audio-name">${escapeHtml(pendingAttachmentLabel)}</span>
      <button type="button" class="attachment-remove-inline" title="Remove" aria-label="Remove the audio" onclick="Psycheros.removeAttachment()">&times;</button>
    `;
  } else {
    preview.innerHTML = `
      <img src="${escapeHtml(pendingAttachmentUrl)}" class="attachment-thumb" alt="Attachment"/>
      <button class="attachment-remove" onclick="Psycheros.removeAttachment()">&times;</button>
    `;
  }
}

async function handleAttachment(input) {
  const file = input.files?.[0];
  if (!file) return;

  const isAudio = file.type.startsWith('audio/') || AUDIO_FILE_NAME.test(file.name);
  if (isAudio) {
    pendingAttachmentKind = 'audio';
    if (!window.PsycherosAudio) {
      showToast('This browser cannot read audio files', 'error');
      input.value = '';
      return;
    }
    renderPendingAttachment(
      `<span class="attachment-audio-busy">Reading ${escapeHtml(file.name)}…</span>`,
    );
    try {
      // The browser reads the file and writes the WAV the sources take.
      const data = await window.PsycherosAudio.uploadFile(file);
      pendingAttachmentId = data.id;
      pendingAttachmentUrl = data.url;
      pendingAttachmentLabel = data.audioKind === 'upload'
        ? `${data.name}, ${data.duration}`
        : `audio clip, ${data.duration}`;
      renderPendingAttachment();
    } catch (error) {
      pendingAttachmentId = null;
      pendingAttachmentUrl = null;
      renderPendingAttachment();
      showToast(error.message || 'That audio file could not be read', 'error');
    }
    input.value = '';
    return;
  }

  pendingAttachmentKind = 'image';
  try {
    const formData = new FormData();
    formData.append('file', file);
    const resp = await fetch('/api/chat-attachments', { method: 'POST', body: formData });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      showToast(err.error || 'Failed to upload attachment');
      return;
    }
    const data = await resp.json();
    pendingAttachmentId = data.id;
    pendingAttachmentUrl = data.url;
    renderPendingAttachment();
  } catch (error) {
    showToast('Failed to upload attachment');
  }
  input.value = '';
}

function removeAttachment() {
  pendingAttachmentId = null;
  pendingAttachmentUrl = null;
  pendingAttachmentLabel = '';
  renderPendingAttachment();
}

/** The record bar's buttons, for a recording that runs on its own. */
function cancelRecording() {
  window.PsycherosAudio?.cancelRecording();
}

function finishRecording() {
  window.PsycherosAudio?.finishRecording();
}

/** A recorded clip arrives ready: it waits under the box, the way an
 * attached file does, until the person presses Send — alone or with a
 * message typed beside it — or removes it. */
function onClipReady(uploaded) {
  pendingAttachmentId = uploaded.id;
  pendingAttachmentUrl = uploaded.url;
  pendingAttachmentKind = 'audio';
  pendingAttachmentLabel = `audio clip, ${uploaded.duration}`;
  renderPendingAttachment();
  refreshMicAvailability(true);
}

/** Run the listening again for a clip that went unheard, and swap in the
 * message as the server now renders it. */
async function retryAudioUnderstanding(messageId) {
  const selector = `.msg[data-message-id="${messageId}"]`;
  const button = document.querySelector(`${selector} .audio-clip-retry`);
  if (button) {
    button.disabled = true;
    button.textContent = 'Listening…';
  }
  try {
    const resp = await fetch(`/api/messages/${encodeURIComponent(messageId)}/retry-understanding`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: currentConversationId }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.success) {
      throw new Error(data.error || 'The audio could not be heard this time');
    }
    const fresh = document.createElement('div');
    fresh.innerHTML = String(data.html).trim();
    const old = document.querySelector(selector);
    if (old && fresh.firstElementChild) old.replaceWith(fresh.firstElementChild);
  } catch (error) {
    showToast(error.message, 'error');
    const again = document.querySelector(`${selector} .audio-clip-retry`);
    if (again) {
      again.disabled = false;
      again.textContent = 'Try again';
    }
  }
}

// The chat bar's Send button can turn into a microphone only while audio
// clips are enabled on the Audio settings page AND a source can hear a clip;
// the answer changes there, so it is asked for again after one. With it,
// holding Send over an empty box records (audio.js); at rest, Send is always
// Send.
let micCheckedAt = 0;

async function refreshMicAvailability(force) {
  if (!force && Date.now() - micCheckedAt < 30000) return;
  micCheckedAt = Date.now();
  let available = false;
  try {
    const resp = await fetch('/api/audio/status');
    const data = await resp.json();
    available = data.micAvailable === true;
  } catch (_error) {
    // No answer: no microphone.
  }
  const canRecord = !!navigator.mediaDevices?.getUserMedia && !!window.PsycherosAudio;
  document.body.classList.toggle('mic-available', available && canRecord);
}

async function sendMessage() {
  let input = document.getElementById('message-input');
  let sendBtn = document.getElementById('send-btn');
  const message = input?.value.trim();

  if ((!message && !pendingAttachmentId) || isStreaming || pulseStreamingPulseId) return;

  // Create conversation if needed
  if (!currentConversationId) {
    try {
      const response = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const conversation = await response.json();
      currentConversationId = conversation.id;
      htmx.trigger('#conv-list', 'load');
      history.pushState({}, '', `/c/${conversation.id}`);

      // Sent from the home view, which has no thread (see
      // showNewConversationView): the new conversation gets one before
      // its first bubble goes in. Without this the message reached the
      // entity and nothing appeared until the conversation was reopened.
      if (!document.getElementById('messages')) {
        const draft = input?.value ?? '';
        showNewConversationView();
        LazyLoader.cleanup();
        closeSidebarAfterNav();
        initPersistentSSE();
        const freshInput = document.getElementById('message-input');
        const freshSend = document.getElementById('send-btn');
        if (freshInput) freshInput.value = draft;
        input = freshInput ?? input;
        sendBtn = freshSend ?? sendBtn;
        refreshMicAvailability();
      }
    } catch (_error) {
      showToast('Failed to create conversation');
      return;
    }
  }

  // Clear input and disable
  input.value = '';
  input.style.height = 'auto';
  input.disabled = true;
  clearDraft(currentConversationId);

  // Save and clear attachment before sending
  const attachmentId = pendingAttachmentId || undefined;
  const attachmentUrl = pendingAttachmentUrl || undefined;
  const attachmentKind = pendingAttachmentKind;
  const attachmentLabel = pendingAttachmentLabel;
  pendingAttachmentId = null;
  pendingAttachmentUrl = null;
  pendingAttachmentLabel = '';
  renderPendingAttachment();

  // Switch send button to stop button (requires double-tap)
  stopConfirmed = false;
  sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
  sendBtn.onclick = Psycheros.requestStopGeneration;
  sendBtn.classList.add('stop-btn');
  sendBtn.classList.remove('send-btn', 'stop-confirm');
  sendBtn.disabled = false; // Enable so user can click stop

  isStreaming = true;
  streamingConversationId = currentConversationId;
  window.PsycherosAvatar?.setState({ thinking: true });

  // Remove empty state if present
  document.getElementById('empty-state')?.remove();

  // Add user message with timestamp — sending always scrolls to bottom
  const messages = document.getElementById('messages');
  const userTime = formatChatTimestamp(new Date());
  if (messages) {
    const userHtml = message ? DOMPurify.sanitize(marked.parse(message)) : '';
    const attachmentHtml = attachmentUrl
      ? (attachmentKind === 'audio'
        ? `<div class="audio-clip">
            <audio controls preload="metadata" src="${escapeHtml(attachmentUrl)}" class="audio-clip-player"></audio>
            <div class="audio-clip-label">${escapeHtml(attachmentLabel || 'audio')}</div>
            <div class="audio-clip-pending">Listening…</div>
          </div>`
        : `<img src="${escapeHtml(attachmentUrl)}" class="attachment-in-message" alt="Attached image" loading="lazy"/>`)
      : '';
    messages.insertAdjacentHTML('beforeend', `
      <div class="msg msg--user">
        <div class="msg-header">
          <span class="msg-timestamp">${userTime}</span>
          <span>${globalThis.PsycherosSettings.userName || 'You'}</span>
        </div>
        <div class="msg-content user-text">${attachmentHtml}${userHtml}</div>
      </div>
    `);
  }
  AutoScroll.jumpToBottom();

  // Create the turn's first assistant bubble; tool turns open one
  // bubble per generation (createTurnStreamState).
  const assistantEl = createAssistantBubble(currentConversationId);
  messages?.appendChild(assistantEl);
  AutoScroll.streamStart();

  const turnStream = createTurnStreamState({
    conversationId: currentConversationId,
    firstBubble: assistantEl,
  });

  // Create abort controller
  currentAbortController = new AbortController();

  let orphaned = false; // Set to true when user switches away from this conversation

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: currentConversationId,
        message: message || (attachmentKind === 'audio' ? '(audio attached)' : '(image attached)'),
        attachmentId: attachmentId,
        attachmentKind: attachmentKind === 'audio' ? 'audio' : undefined,
        deviceType: isMobileDevice() ? 'mobile' : 'desktop'
      }),
      signal: currentAbortController.signal
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let currentEventType = 'content';
    let dataLines = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      // Check if the user switched conversations — if so, stop rendering
      // but keep draining the reader so the server finishes and persists the response
      if (!orphaned && streamingConversationId !== currentConversationId) {
        orphaned = true;
        console.log(`Stream orphaned: switched from ${streamingConversationId} to ${currentConversationId}, draining in background`);
      }

      if (orphaned) continue; // Skip rendering, just drain the stream

      buffer += decoder.decode(value, { stream: true });

      // Parse SSE events - accumulate data lines and dispatch on blank line
      // Per SSE spec, multiple data: lines should be joined with newlines
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('event: ')) {
          currentEventType = line.slice(7).trim();
          continue;
        }

        if (line.startsWith('data: ')) {
          dataLines.push(line.slice(6));
          continue;
        }

        // Empty line signals end of event - dispatch accumulated data
        if (line === '' && dataLines.length > 0) {
          const data = dataLines.join('\n');
          handleSSEEvent(currentEventType, data, turnStream);
          currentEventType = 'content';
          dataLines = [];
        }
      }
    }

    // If the stream was orphaned (user switched conversations), skip all
    // UI cleanup here — selectConversation already reset the UI for the
    // new conversation. The server finished persisting the response.
    if (orphaned) {
      streamingConversationId = null;
      return;
    }
  } catch (error) {
    // If orphaned, ignore errors — the user has already moved on
    if (streamingConversationId !== currentConversationId) {
      streamingConversationId = null;
      return;
    }

    if (error.name === 'AbortError') {
      console.log('Request aborted by user');
      // Freeze whatever content was streaming with a clean render
      if (turnStream.getContent() && turnStream.getSegmentRaw()) {
        renderFinalContent(turnStream.getContent(), turnStream.getSegmentRaw());
      }
      // Show stopped indicator on the bubble that was streaming
      const stoppedEl = document.createElement('div');
      stoppedEl.className = 'stopped-indicator';
      stoppedEl.textContent = '[Stopped]';
      turnStream.currentBubble()?.querySelector('.msg-content')?.appendChild(stoppedEl);
      // Don't return — fall through to finally for full cleanup
    } else {
      console.error('Stream error:', error);
      showToast('Failed to send message: ' + error.message);

      const errorEl = document.createElement('div');
      errorEl.style.color = 'var(--c-error)';
      errorEl.textContent = 'Error: ' + error.message;
      turnStream.currentBubble()?.querySelector('.msg-content')?.appendChild(errorEl);
    }

  } finally {
    // If the stream was orphaned (user switched conversations while this was
    // streaming), skip UI cleanup — selectConversation already handled it.
    // Just clean up the render timer and state bookkeeping.
    if (orphaned) {
      if (_renderTimer) {
        clearTimeout(_renderTimer);
        _renderTimer = null;
      }
      streamingConversationId = null;
      return;
    }

    // Kill any pending debounced render
    if (_renderTimer) {
      clearTimeout(_renderTimer);
      _renderTimer = null;
    }

    // Clean streaming artifacts from every bubble the turn opened (a
    // tool turn opens one per generation)
    for (const bubbleEl of turnStream.allBubbles()) {
      bubbleEl.querySelector('.streaming')?.remove();
      bubbleEl.querySelectorAll('.typing-cursor').forEach(el => el.remove());
      bubbleEl.querySelectorAll('.streaming-active').forEach(el => {
        el.classList.remove('streaming-active');
      });
    }

    // Clear state
    pendingToolCalls.clear();
    currentAbortController = null;
    streamingConversationId = null;

    // Re-enable input
    if (input) input.disabled = false;

    // Restore send button from stop button
    if (sendBtn) {
      sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>';
      sendBtn.onclick = Psycheros.sendMessage;
      sendBtn.classList.remove('stop-btn', 'stop-confirm');
      sendBtn.classList.add('send-btn');
      sendBtn.disabled = false;
    }

    isStreaming = false;
    window.PsycherosAvatar?.setState({ thinking: false });
    window.PsycherosAvatar?.refreshMood();
    focusInputWhenReady();
  }
}

// =============================================================================
// Retry Failed Turn
// =============================================================================

/**
 * Retry a failed turn. Reuses the already-persisted user message so no
 * duplicate is created in the conversation history.
 *
 * @param {HTMLElement} failedAssistantEl - The assistant message element containing the error
 */
async function retryFailedTurn(failedAssistantEl) {
  if (isStreaming) return;

  const conversationId = failedAssistantEl.dataset.conversationId;
  if (!conversationId) {
    showToast('Cannot retry: missing conversation context');
    return;
  }

  const input = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-btn');
  const contentContainer = failedAssistantEl.querySelector('.msg-content');

  // Clear the error content and retry button from the failed bubble
  contentContainer.innerHTML = '';

  // Re-add streaming indicator to header
  const header = failedAssistantEl.querySelector('.msg-header');
  if (header) {
    const existingStreaming = header.querySelector('.streaming');
    if (!existingStreaming) {
      const streamingDots = document.createElement('div');
      streamingDots.className = 'streaming';
      streamingDots.innerHTML = '<span></span><span></span><span></span>';
      header.appendChild(streamingDots);
    }
  }

  // Enter streaming state
  isStreaming = true;
  streamingConversationId = conversationId;
  window.PsycherosAvatar?.setState({ thinking: true });
  input && (input.disabled = true);
  stopConfirmed = false;
  sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
  sendBtn.onclick = Psycheros.requestStopGeneration;
  sendBtn.classList.add('stop-btn');
  sendBtn.classList.remove('send-btn', 'stop-confirm');
  sendBtn.disabled = false;

  AutoScroll.streamStart();

  // The retried turn streams into the recovered bubble; tool turns open
  // one bubble per generation from there (createTurnStreamState).
  const turnStream = createTurnStreamState({
    conversationId,
    firstBubble: failedAssistantEl,
  });

  currentAbortController = new AbortController();

  try {
    const response = await fetch('/api/chat/retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId }),
      signal: currentAbortController.signal
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `HTTP ${response.status}: ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let currentEventType = 'content';
    let dataLines = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('event: ')) {
          currentEventType = line.slice(7).trim();
          continue;
        }
        if (line.startsWith('data: ')) {
          dataLines.push(line.slice(6));
          continue;
        }
        if (line === '' && dataLines.length > 0) {
          const data = dataLines.join('\n');
          handleSSEEvent(currentEventType, data, turnStream);
          currentEventType = 'content';
          dataLines = [];
        }
      }
    }
  } catch (error) {
    if (error.name === 'AbortError') {
      if (turnStream.getContent() && turnStream.getSegmentRaw()) {
        renderFinalContent(turnStream.getContent(), turnStream.getSegmentRaw());
      }
      const stoppedEl = document.createElement('div');
      stoppedEl.className = 'stopped-indicator';
      stoppedEl.textContent = '[Stopped]';
      turnStream.currentBubble()?.querySelector('.msg-content')?.appendChild(stoppedEl);
    } else {
      console.error('Retry stream error:', error);
      showToast('Retry failed: ' + error.message);
      const errorEl = document.createElement('div');
      errorEl.style.color = 'var(--c-error)';
      errorEl.textContent = 'Error: ' + error.message;
      turnStream.currentBubble()?.querySelector('.msg-content')?.appendChild(errorEl);
    }
  } finally {
    if (_renderTimer) {
      clearTimeout(_renderTimer);
      _renderTimer = null;
    }

    // Clean streaming artifacts from every bubble the turn opened (a
    // tool turn opens one per generation)
    for (const bubbleEl of turnStream.allBubbles()) {
      bubbleEl.querySelector('.streaming')?.remove();
      bubbleEl.querySelectorAll('.typing-cursor').forEach(el => el.remove());
      bubbleEl.querySelectorAll('.streaming-active').forEach(el => {
        el.classList.remove('streaming-active');
      });
    }

    pendingToolCalls.clear();
    currentAbortController = null;
    streamingConversationId = null;

    if (input) input.disabled = false;
    if (sendBtn) {
      sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>';
      sendBtn.onclick = Psycheros.sendMessage;
      sendBtn.classList.remove('stop-btn', 'stop-confirm');
      sendBtn.classList.add('send-btn');
      sendBtn.disabled = false;
    }

    isStreaming = false;
    window.PsycherosAvatar?.setState({ thinking: false });
    window.PsycherosAvatar?.refreshMood();
    focusInputWhenReady();
  }
}

/**
 * Start a voice call for the current conversation.
 * Checks voice status first, then delegates to voice.js openVoiceChat.
 */
async function startFluxOverlay() {
  const convId = currentConversationId;
  if (!convId) {
    showToast('Select a conversation first');
    return;
  }
  if (typeof window.startFluxOverlayFn !== 'function') {
    showToast('Flux interface not loaded');
    return;
  }
  window.startFluxOverlayFn(convId);
}


// Insecure-connection notice: browsers block camera AND microphone on
// non-HTTPS, non-localhost connections with no prompt — the failure is
// silent from the user's seat. This turns it into a message that names
// the fix (the secure URL from Remote Access when it's serving). Once
// per session per feature; never a nag.
var insecureNoticeShown = {};
function insecureContextNotice(feature) {
  if (window.isSecureContext !== false) return false;
  if (insecureNoticeShown[feature]) return true;
  insecureNoticeShown[feature] = true;
  fetch('/api/remote-access').then(function(r) { return r.json(); })
    .then(function(st) {
      var msg = feature + ' needs a secure connection — camera and mic are blocked here.';
      if (st && st.serving && st.url) {
        msg += ' Open ' + st.url + ' instead.';
      } else if (st && st.tailscaleInstalled) {
        msg += ' Enable it in Settings > External Connections > Remote Access.';
      } else {
        msg += ' Enable secure access in Settings > External Connections > Remote Access.';
      }
      showToast(msg);
    })
    .catch(function() {
      showToast(feature + ' needs a secure connection — camera and mic are blocked here.');
    });
  return true;
}

async function startVoiceCall() {
  if (isStreaming) {
    showToast('Wait for the current response to finish');
    return;
  }
  // Browser-level gate: mic capture is impossible on insecure origins —
  // fail with the fix named instead of a call that can never hear.
  if (insecureContextNotice('Voice calls')) return;
  try {
    const resp = await fetch('/api/voice/status');
    const status = await resp.json();
    if (!status.enabled) {
      showToast('Voice chat is not enabled');
      return;
    }
  } catch {
    showToast('Could not check voice status');
    return;
  }
  const convId = currentConversationId;
  if (!convId) {
    showToast('Select a conversation first');
    return;
  }
  openVoiceChat(convId);
}

async function testTTSConnection() {
  var btn = document.getElementById('test-tts-btn');
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = 'Testing...';

  try {
    // The voice as its page shows it, so Test tests what is on screen.
    var resp = await fetch('/api/voice/test-tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voice: gatherVoice() }),
    });
    var contentType = resp.headers.get('Content-Type') || '';

    if (contentType.includes('audio')) {
      var blob = await resp.blob();
      var url = URL.createObjectURL(blob);
      var audio = new Audio(url);
      audio.play();
      var latency = resp.headers.get('X-TTS-Latency') || '?';
      var provider = resp.headers.get('X-TTS-Provider') || '?';
      btn.textContent = 'Test voice';
      showToast('Voice test OK (' + latency + 'ms, ' + provider + ')');
      audio.onended = function() { URL.revokeObjectURL(url); };
    } else {
      var data = await resp.json();
      btn.textContent = 'Test voice';
      showToast('Voice test failed: ' + (data.error || 'Unknown error'), 'error');
    }
  } catch (e) {
    btn.textContent = 'Test voice';
    showToast('Voice test failed: ' + e.message, 'error');
  } finally {
    btn.disabled = false;
    if (btn.textContent === 'Testing...') btn.textContent = 'Test voice';
  }
}

globalThis.testTTSConnection = testTTSConnection;

// =============================================================================
// Voice Settings
// =============================================================================

function onVoiceTTSProviderChange() {
  var provider = document.getElementById('voice-tts-provider').value;
  document.querySelectorAll('.voice-provider-fields[id^="tts-fields-"]').forEach(function(el) {
    el.style.display = 'none';
  });
  var target = document.getElementById('tts-fields-' + provider);
  if (target) target.style.display = 'block';
}

function onVoiceSTTProviderChange() {
  var provider = document.getElementById('voice-stt-provider').value;
  document.querySelectorAll('.voice-provider-fields[id^="stt-fields-"]').forEach(function(el) {
    el.style.display = 'none';
  });
  var target = document.getElementById('stt-fields-' + provider);
  if (target) target.style.display = 'block';
}

function toggleVoiceFieldVisibility(fieldId) {
  var field = document.getElementById(fieldId);
  if (!field) return;
  field.type = field.type === 'password' ? 'text' : 'password';
}

function fieldValue(id) {
  var el = document.getElementById(id);
  return el ? el.value.trim() : '';
}

function fieldNumber(id, fallback) {
  var n = parseInt(fieldValue(id), 10);
  return Number.isFinite(n) ? n : fallback;
}

/** The rows of a list where each row is two text inputs: written → spoken,
 * or misheard → correct. */
function gatherRows(selector, writtenKey, spokenKey) {
  var entries = [];
  document.querySelectorAll(selector).forEach(function(row) {
    var inputs = row.querySelectorAll('input[type="text"]');
    if (inputs.length >= 2 && inputs[0].value.trim() && inputs[1].value.trim()) {
      var entry = {};
      entry[writtenKey] = inputs[0].value.trim();
      entry[spokenKey] = inputs[1].value.trim();
      entries.push(entry);
    }
  });
  return entries;
}

/** The voice as its page shows it. A masked key goes back as it came; the
 * server keeps the saved one. */
function gatherVoice() {
  var provider = fieldValue('voice-tts-provider');
  var voice = {
    id: fieldValue('voice-id') || undefined,
    name: fieldValue('voice-name') || 'Untitled',
    description: fieldValue('voice-desc'),
    provider: provider,
    settings: {},
    pronunciation: gatherRows('#pronunciation-list .pronunciation-row', 'written', 'spoken'),
    ttsKeepAliveDays: fieldNumber('voice-keep-alive-days', 0),
    voiceEffect: fieldValue('voice-effect') || 'none',
    ttsVocalEmotes: !!(document.getElementById('voice-vocal-emotes') || {}).checked,
    ttsPassEmojis: !!(document.getElementById('voice-pass-emojis') || {}).checked,
  };

  if (provider === 'minimax') {
    voice.settings.minimax = {
      apiKey: fieldValue('tts-minimax-api-key'),
      groupId: fieldValue('tts-minimax-group-id'),
      voiceId: fieldValue('tts-minimax-voice-id'),
      model: fieldValue('tts-minimax-model') || 'speech-2.8-hd',
    };
  } else if (provider === 'elevenlabs') {
    voice.settings.elevenlabs = {
      apiKey: fieldValue('tts-elevenlabs-api-key'),
      voiceId: fieldValue('tts-elevenlabs-voice-id'),
      model: fieldValue('tts-elevenlabs-model') || 'eleven_multilingual_v2',
    };
  } else if (provider === 'openai') {
    voice.settings.openai = {
      apiKey: fieldValue('tts-openai-api-key'),
      baseUrl: fieldValue('tts-openai-base-url'),
      voice: fieldValue('tts-openai-voice'),
      model: fieldValue('tts-openai-model') || 'tts-1',
      pcmSampleRate: fieldNumber('tts-openai-pcm-rate', 0) || undefined,
    };
  } else if (provider === 'custom') {
    voice.settings.custom = {
      baseUrl: fieldValue('tts-custom-base-url'),
      apiKey: fieldValue('tts-custom-api-key') || undefined,
      model: fieldValue('tts-custom-model'),
      voice: fieldValue('tts-custom-voice'),
      pcmSampleRate: fieldNumber('tts-custom-pcm-rate', 0) || undefined,
    };
  }
  return voice;
}

async function saveVoice() {
  try {
    await postSettings('/api/voice/voice', { voice: gatherVoice() });
    showToast('Voice saved');
    reloadAudioPage();
    refreshMicAvailability(true);
  } catch (error) {
    showToast('Failed to save: ' + error.message, 'error');
  }
}

/** Two taps: the first arms the button, the second deletes. */
function armConfirm(btn, label) {
  if (btn.dataset.confirming) return true;
  btn.dataset.confirming = 'true';
  btn.dataset.label = btn.textContent;
  btn.textContent = 'Confirm delete?';
  btn.classList.add('btn--danger');
  btn.classList.remove('btn--ghost');
  setTimeout(function() {
    if (btn.dataset.confirming) {
      delete btn.dataset.confirming;
      btn.textContent = btn.dataset.label;
      btn.classList.remove('btn--danger');
      btn.classList.add('btn--ghost');
    }
  }, 3000);
  return false;
}

async function deleteVoice(id) {
  var btn = document.getElementById('delete-voice-btn');
  if (btn && !armConfirm(btn)) return;
  try {
    await postSettings('/api/voice/voice/delete', { id: id });
    showToast('Voice deleted');
    reloadAudioPage();
  } catch (error) {
    showToast('Failed to delete: ' + error.message, 'error');
  }
}

/** The listening service as its page shows it. */
function gatherListening() {
  var provider = fieldValue('voice-stt-provider');
  var profile = {
    id: fieldValue('listening-id') || undefined,
    name: fieldValue('listening-name') || 'Untitled',
    description: fieldValue('listening-desc'),
    provider: provider,
    settings: {},
    corrections: gatherRows('#stt-corrections-list .stt-correction-row', 'misheard', 'correct'),
    languages: fieldValue('voice-stt-languages').split(',').map(function(s) { return s.trim(); }).filter(Boolean),
  };

  if (provider === 'browser') {
    profile.settings.browser = { language: fieldValue('stt-browser-language') || undefined };
  } else if (provider === 'deepgram') {
    profile.settings.deepgram = {
      apiKey: fieldValue('stt-deepgram-api-key'),
      model: fieldValue('stt-deepgram-model') || 'nova-2',
      language: fieldValue('stt-deepgram-language') || 'en',
    };
  } else if (provider === 'openai') {
    profile.settings.openai = {
      apiKey: fieldValue('stt-openai-api-key'),
      baseUrl: fieldValue('stt-openai-base-url'),
      model: fieldValue('stt-openai-model') || 'whisper-1',
    };
  } else if (provider === 'custom') {
    profile.settings.custom = {
      endpoint: fieldValue('stt-custom-endpoint'),
      apiKey: fieldValue('stt-custom-api-key') || undefined,
      model: fieldValue('stt-custom-model'),
      language: fieldValue('stt-custom-language') || undefined,
    };
  } else if (provider === 'elevenlabs') {
    profile.settings.elevenlabs = {
      apiKey: fieldValue('stt-elevenlabs-api-key'),
      model: fieldValue('stt-elevenlabs-model') || 'scribe_v2',
      language: fieldValue('stt-elevenlabs-language') || undefined,
    };
  } else if (provider === 'gemini') {
    profile.settings.gemini = {
      apiKey: fieldValue('stt-gemini-api-key'),
      model: fieldValue('stt-gemini-model') || 'gemini-2.5-flash',
    };
  } else {
    // Inworld, Speechmatics, AssemblyAI, Gladia: a key and a language.
    profile.settings[provider] = {
      apiKey: fieldValue('stt-' + provider + '-api-key'),
      language: fieldValue('stt-' + provider + '-language') || undefined,
    };
  }
  return profile;
}

async function saveListening() {
  try {
    await postSettings('/api/voice/listening', { listening: gatherListening() });
    showToast('Listening service saved');
    reloadAudioPage();
    refreshMicAvailability(true);
  } catch (error) {
    showToast('Failed to save: ' + error.message, 'error');
  }
}

async function deleteListening(id) {
  var btn = document.getElementById('delete-listening-btn');
  if (btn && !armConfirm(btn)) return;
  try {
    await postSettings('/api/voice/listening/delete', { id: id });
    showToast('Listening service deleted');
    reloadAudioPage();
    refreshMicAvailability(true);
  } catch (error) {
    showToast('Failed to delete: ' + error.message, 'error');
  }
}

/** One real request with the service as the form shows it. */
async function testListening() {
  var btn = document.getElementById('test-listening-btn');
  var status = document.getElementById('test-listening-status');
  var show = function(text, ok) {
    if (!status) return;
    status.textContent = text;
    status.style.color = ok ? 'var(--c-success)' : 'var(--c-error)';
  };
  if (btn) btn.disabled = true;
  show('Testing…', true);
  try {
    const data = await postSettings('/api/voice/test-listening', { listening: gatherListening() });
    show(data.detail || (data.success ? 'Connected' : 'Failed'), data.success === true);
  } catch (error) {
    show(error.message, false);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/** The Calls tab's two picks, each saved the moment it changes. */
async function setCallVoice(id) {
  try {
    await postSettings('/api/voice/settings', { calls: { voiceId: id } });
    if (typeof updateVoiceCallButtonVisibility === 'function') updateVoiceCallButtonVisibility();
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function setCallListening(id) {
  try {
    await postSettings('/api/voice/settings', { calls: { listeningId: id } });
    if (typeof updateVoiceCallButtonVisibility === 'function') updateVoiceCallButtonVisibility();
  } catch (error) {
    showToast(error.message, 'error');
  }
}

/** The collapsed "Advanced call settings" form. */
async function saveCallAdvanced() {
  var status = document.getElementById('call-advanced-status');
  try {
    await postSettings('/api/voice/settings', {
      calls: {
        contextWindowSize: fieldNumber('voice-context-window', 64000),
        vadThreshold: parseFloat(fieldValue('voice-vad-threshold')) || 0.5,
        endOfTurnSilence: parseFloat(fieldValue('voice-end-of-turn-silence')) || 1.5,
        phraseDebounceMs: fieldNumber('voice-phrase-debounce', 1200),
        sttDebug: !!(document.getElementById('voice-stt-debug') || {}).checked,
        idleTimeoutSeconds: fieldNumber('voice-idle-timeout', 300),
        disableReasoning: (document.getElementById('voice-disable-reasoning') || {}).checked !== false,
        customInstructions: document.getElementById('voice-custom-instructions')?.value || '',
      },
    });
    if (status) status.textContent = 'Saved — applies from the next call';
  } catch (error) {
    if (status) status.textContent = error.message;
  }
}

async function toggleVoiceEnabled() {
  var enabled = document.getElementById('voice-enabled').checked;
  try {
    await postSettings('/api/voice/settings', { enabled: enabled });
    showToast(enabled ? 'Voice calls enabled' : 'Voice calls disabled');
    if (typeof updateVoiceCallButtonVisibility === 'function') updateVoiceCallButtonVisibility();
  } catch (error) {
    showToast('Failed: ' + error.message, 'error');
  }
}

// =============================================================================
// Push-to-Talk global settings
// =============================================================================

var pttKeyCaptureActive = false;
var pttCaptureSilentAudio = null;

function capturePTTKey() {
  pttKeyCaptureActive = true;
  var hint = document.getElementById('ptt-capture-hint');
  var addBtn = document.getElementById('ptt-add-key-btn');
  if (hint) hint.style.display = 'block';
  if (addBtn) addBtn.style.display = 'none';
  document.addEventListener('keydown', handlePTTKeyCapture, true);
  document.addEventListener('mousedown', handlePTTMouseCapture, true);
  // Play silent audio so the OS routes Bluetooth media button events to
  // the page. Without active audio, Android doesn't give us the media
  // session and Shokz/headset buttons never fire. The user clicked "Add
  // binding" to get here, which counts as the user gesture play() needs.
  // Mobile-only — desktop Chrome gets media key events on focused tabs
  // without claiming the session, and the empty WAV data URL we used
  // previously spun Chrome's audio thread on loop.
  var isMobile = typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  if (isMobile && !pttCaptureSilentAudio) {
    // Generate a real 1-second silent WAV — empty WAVs loop infinitely
    // fast and freeze Chrome. Same approach as voice.js's startSilentAudio.
    try {
      var sampleRate = 8000;
      var numSamples = sampleRate * 1;
      var buf = new ArrayBuffer(44 + numSamples);
      var view = new DataView(buf);
      var writeAscii = function (offset, str) {
        for (var i = 0; i < str.length; i++) {
          view.setUint8(offset + i, str.charCodeAt(i));
        }
      };
      writeAscii(0, 'RIFF');
      view.setUint32(4, 36 + numSamples, true);
      writeAscii(8, 'WAVE');
      writeAscii(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate, true);
      view.setUint16(32, 1, true);
      view.setUint16(34, 8, true);
      writeAscii(36, 'data');
      view.setUint32(40, numSamples, true);
      for (var i = 0; i < numSamples; i++) {
        view.setUint8(44 + i, 0x80);
      }
      var blob = new Blob([buf], { type: 'audio/wav' });
      var url = URL.createObjectURL(blob);
      pttCaptureSilentAudio = new Audio(url);
      pttCaptureSilentAudio.loop = true;
      pttCaptureSilentAudio.volume = 0.001;
    } catch (e) {
      console.debug('[PTT capture] Silent audio setup failed:', e);
    }
  }
  if (pttCaptureSilentAudio) {
    pttCaptureSilentAudio.play().catch(function (err) {
      console.debug('[PTT capture] Silent audio play() failed:', err);
    });
  }
  // Also capture MediaSession actions for Bluetooth headset buttons.
  // Activate a temporary session so the OS routes media key events to us.
  if ('mediaSession' in navigator) {
    if (!navigator.mediaSession.metadata) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'PTT Capture' });
    }
    var actions = ['play', 'pause', 'previoustrack', 'nexttrack', 'stop'];
    actions.forEach(function (action) {
      try {
        navigator.mediaSession.setActionHandler(action, function () {
          if (!pttKeyCaptureActive) return;
          addPTTKeyBinding('MediaSession:' + action);
          cancelPTTKeyCapture();
        });
      } catch (e) { /* not all actions are supported on all browsers */ }
    });
  }
}

function cancelPTTKeyCapture() {
  pttKeyCaptureActive = false;
  var hint = document.getElementById('ptt-capture-hint');
  var addBtn = document.getElementById('ptt-add-key-btn');
  if (hint) hint.style.display = 'none';
  if (addBtn) addBtn.style.display = '';
  document.removeEventListener('keydown', handlePTTKeyCapture, true);
  document.removeEventListener('mousedown', handlePTTMouseCapture, true);
  // Stop the silent audio used to claim the media session during capture.
  if (pttCaptureSilentAudio) {
    try { pttCaptureSilentAudio.pause(); } catch (e) {}
  }
  // Clean up MediaSession action handlers set during capture
  if ('mediaSession' in navigator) {
    var actions = ['play', 'pause', 'previoustrack', 'nexttrack', 'stop'];
    actions.forEach(function (action) {
      try { navigator.mediaSession.setActionHandler(action, null); } catch (e) {}
    });
  }
}

function handlePTTKeyCapture(e) {
  if (!pttKeyCaptureActive) return;
  e.preventDefault();
  e.stopPropagation();
  var key = e.code;
  addPTTKeyBinding(key);
  cancelPTTKeyCapture();
}

function handlePTTMouseCapture(e) {
  if (!pttKeyCaptureActive) return;
  // Ignore clicks on the Cancel button
  if (e.target.closest && e.target.closest('#ptt-capture-hint')) return;
  e.preventDefault();
  e.stopPropagation();
  var key = 'Mouse' + e.button;
  addPTTKeyBinding(key);
  cancelPTTKeyCapture();
}

async function addPTTKeyBinding(key) {
  try {
    var resp = await fetch('/api/voice/settings');
    var settings = await resp.json();
    var keys = Array.isArray(settings.pttKeys) ? settings.pttKeys.slice() : ['Space'];
    if (keys.includes(key)) {
      showToast('That key is already bound');
      return;
    }
    keys.push(key);
    await postSettings('/api/voice/settings', { pttKeys: keys });
    // Reload the tab to show the new chip
    reloadAudioTab('calls');
  } catch (e) {
    console.warn('Failed to add PTT key binding:', e);
  }
}

async function removePTTKeyBinding(index) {
  try {
    var resp = await fetch('/api/voice/settings');
    var settings = await resp.json();
    if (!Array.isArray(settings.pttKeys)) return;
    var keys = settings.pttKeys.slice();
    keys.splice(index, 1);
    // Don't allow removing the last binding
    if (keys.length === 0) {
      showToast('At least one key binding is required');
      keys = ['Space'];
    }
    await postSettings('/api/voice/settings', { pttKeys: keys });
    reloadAudioTab('calls');
  } catch (e) {
    console.warn('Failed to remove PTT key binding:', e);
  }
}

function addPronunciationEntry() {
  var list = document.getElementById('pronunciation-list');
  if (!list) return;
  var idx = list.querySelectorAll('.pronunciation-row').length;
  var row = document.createElement('div');
  row.className = 'pronunciation-row';
  row.dataset.idx = idx;
  row.innerHTML =
    '<input type="text" class="input-field llm-input" placeholder="Written (e.g. Psycheros)">' +
    '<span style="color: var(--c-fg-muted);">&rarr;</span>' +
    '<input type="text" class="input-field llm-input" placeholder="Spoken (e.g. sy-KEH-ros)">' +
    '<button class="btn btn--ghost btn--sm" onclick="removePronunciationEntry(this)" title="Remove">&times;</button>';
  list.appendChild(row);
}

/** A row's remove button: server-rendered rows pass the row's index, rows
 * added on the page pass the button itself. */
function rowFrom(elOrIndex, selector) {
  if (typeof elOrIndex === 'number') {
    return document.querySelectorAll(selector)[elOrIndex] || null;
  }
  if (!elOrIndex) return null;
  return elOrIndex.closest ? elOrIndex.closest(selector) : elOrIndex.parentElement;
}

function removePronunciationEntry(el) {
  var row = rowFrom(el, '#pronunciation-list .pronunciation-row');
  if (row) row.remove();
}

function addSTTCorrectionEntry() {
  var list = document.getElementById('stt-corrections-list');
  if (!list) return;
  var row = document.createElement('div');
  row.className = 'pronunciation-row stt-correction-row';
  row.innerHTML =
    '<input type="text" class="input-field llm-input" placeholder="Misheard (e.g. sih keh ros)">' +
    '<span style="color: var(--c-fg-muted);">&rarr;</span>' +
    '<input type="text" class="input-field llm-input" placeholder="Correct (e.g. Psycheros)">' +
    '<button class="btn btn--ghost btn--sm" onclick="removeSTTCorrectionEntry(this)" title="Remove">&times;</button>';
  list.appendChild(row);
}

function removeSTTCorrectionEntry(el) {
  var row = rowFrom(el, '.stt-correction-row');
  if (row) row.remove();
}

globalThis.setClipListener = setClipListener;
globalThis.toggleAudioClips = toggleAudioClips;
globalThis.setClipVoice = setClipVoice;
globalThis.toggleClipTool = toggleClipTool;
globalThis.saveAudioRetention = saveAudioRetention;
globalThis.purgeAudio = purgeAudio;
globalThis.onVoiceTTSProviderChange = onVoiceTTSProviderChange;
globalThis.onVoiceSTTProviderChange = onVoiceSTTProviderChange;
globalThis.toggleVoiceFieldVisibility = toggleVoiceFieldVisibility;
globalThis.saveVoice = saveVoice;
globalThis.deleteVoice = deleteVoice;
globalThis.saveListening = saveListening;
globalThis.deleteListening = deleteListening;
globalThis.testListening = testListening;
globalThis.setCallVoice = setCallVoice;
globalThis.setCallListening = setCallListening;
globalThis.saveCallAdvanced = saveCallAdvanced;
globalThis.toggleVoiceEnabled = toggleVoiceEnabled;
globalThis.capturePTTKey = capturePTTKey;
globalThis.cancelPTTKeyCapture = cancelPTTKeyCapture;
globalThis.removePTTKeyBinding = removePTTKeyBinding;
globalThis.addPronunciationEntry = addPronunciationEntry;
globalThis.removePronunciationEntry = removePronunciationEntry;
globalThis.addSTTCorrectionEntry = addSTTCorrectionEntry;
globalThis.removeSTTCorrectionEntry = removeSTTCorrectionEntry;

// =============================================================================
// Streaming Content Renderer
// =============================================================================

/**
 * Attach data-message-id and edit button to a streaming-created message element.
 * This mirrors what the server templates do for server-rendered messages.
 */
function addMessageEditCapability(element, messageId) {
  if (!element || !messageId) return;
  element.setAttribute('data-message-id', messageId);
  // Don't add duplicate edit buttons
  if (element.querySelector('.msg-edit-btn')) return;
  const header = element.querySelector('.msg-header');
  if (!header) return;
  const btn = document.createElement('button');
  btn.className = 'msg-edit-btn';
  btn.title = 'Edit message';
  btn.onclick = () => Psycheros.startMessageEdit(messageId);
  btn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
  header.appendChild(btn);
}

/**
 * Strip XML tags emitted by the LLM that shouldn't be displayed.
 * Removes <t>timestamp</t> tags entirely (tag + content), and cleans
 * up any resulting whitespace debris.
 */
function stripEntityXml(text) {
  // Remove <t>...</t> timestamp tags and their content
  let result = text.replace(/<t>[^<]*<\/t>\s*/g, '');
  // Remove trailing partial <t> tag (chunk boundary artifact)
  result = result.replace(/<t>[^<]*$/, '');
  // Remove other non-HTML XML wrapper tags (keep inner content)
  // Matches tags like <base_instructions>, <context>, etc. but NOT standard HTML
  const htmlTags = new Set([
    'a','b','i','u','p','br','hr','em','ol','ul','li','td','th','tr',
    'h1','h2','h3','h4','h5','h6','pre','code','del','sub','sup','img',
    'div','span','strong','table','thead','tbody','tfoot','blockquote',
    'caption','details','summary','section','article','header','footer',
  ]);
  result = result.replace(/<\/?([a-z_][a-z0-9_-]*)\b[^>]*>/gi, (match, tag) => {
    return htmlTags.has(tag.toLowerCase()) ? match : '';
  });
  // Collapse excessive whitespace left by removals
  result = result.replace(/[ \t]{3,}/g, ' ');
  result = result.replace(/\n{3,}/g, '\n\n');
  return result;
}

// Configure marked to match server-side settings — preserves line breaks in
// blockquotes and other multi-line content (e.g. group chat transcripts).
marked.setOptions({ breaks: true, gfm: true });

// Force all markdown links to open in a new tab so the user doesn't
// lose their Psycheros session when clicking a link the entity shared.
const _origLink = marked.Renderer.prototype.link;
marked.Renderer.prototype.link = function(href, title, text) {
  return _origLink.call(this, href, title, text).replace('<a ', '<a target="_blank" rel="noopener" ');
};

/** Debounce timer for progressive markdown rendering */
let _renderTimer = null;

/**
 * Render cleaned markdown into a content element (live, during streaming).
 * Appends a typing cursor to the last block element.
 */
function renderStreamingContent(contentEl, rawContent) {
  const cleaned = stripEntityXml(rawContent);
  if (!cleaned.trim()) return;
  try {
    const html = marked.parse(cleaned);
    contentEl.innerHTML = DOMPurify.sanitize(html);
    // Append typing cursor to the last block element
    const lastBlock = contentEl.lastElementChild || contentEl;
    if (!lastBlock.querySelector('.typing-cursor')) {
      const cursor = document.createElement('span');
      cursor.className = 'typing-cursor';
      cursor.textContent = '\u258C'; // ▌ block cursor character
      lastBlock.appendChild(cursor);
    }
  } catch (e) {
    console.error('Streaming markdown parse error:', e);
    contentEl.textContent = cleaned;
  }
}

/**
 * Schedule a debounced streaming render. Renders immediately on first call,
 * then debounces subsequent calls to avoid layout thrashing.
 */
function scheduleStreamingRender(contentEl, rawContent) {
  if (_renderTimer) clearTimeout(_renderTimer);
  _renderTimer = setTimeout(() => {
    renderStreamingContent(contentEl, rawContent);
    _renderTimer = null;
  }, 40);
}

/**
 * Final render: clean markdown with no cursor, used when freezing a
 * content segment (on tool_call) or completing the stream (on done).
 */
function renderFinalContent(contentEl, rawContent) {
  if (_renderTimer) {
    clearTimeout(_renderTimer);
    _renderTimer = null;
  }
  const cleaned = stripEntityXml(rawContent);
  if (!cleaned.trim()) {
    contentEl.remove();
    return;
  }
  try {
    const html = marked.parse(cleaned);
    contentEl.innerHTML = DOMPurify.sanitize(html);
  } catch (e) {
    console.error('Final markdown parse error:', e);
    contentEl.textContent = cleaned;
  }
  contentEl.dataset.rawContent = cleaned;
  contentEl.classList.remove('streaming-active');
}

// =============================================================================
// SSE Event Handling
// =============================================================================

/**
 * Create an empty assistant bubble for streaming: header (name,
 * timestamp, streaming dots) + empty content container.
 */
function createAssistantBubble(conversationId) {
  const el = document.createElement('div');
  el.className = 'msg msg--assistant';
  const streamTime = formatChatTimestamp(new Date());
  el.innerHTML = `
    <div class="msg-header">
      <span>${globalThis.PsycherosSettings.entityName || 'Assistant'}</span>
      <span class="msg-timestamp">${streamTime}</span>
      <div class="streaming"><span></span><span></span><span></span></div>
    </div>
    <div class="msg-content"></div>
  `;
  if (conversationId) el.dataset.conversationId = conversationId;
  return el;
}

/**
 * Per-turn live-bubble state. A turn renders ONE BUBBLE PER GENERATION:
 * each done event with finish_reason tool_calls finalizes the current
 * bubble, and the next generation streams into a fresh element —
 * mirroring the per-generation rows the daemon persists (and the
 * server's per-row render). Each bubble binds its own message_id, so an
 * edit targets exactly the row the bubble displays. A single merged
 * bubble across generations bound one edit to the last row while its
 * prefill read the first generation's text — saving overwrote the
 * answer with the opening line.
 *
 * firstBubble seeds an existing element (chat streams into a bubble
 * created up front; a retried turn reuses its failed bubble). Without
 * one, the first bubble is created lazily inside #messages (the Pulse
 * path, where the element only exists once content arrives).
 */
function createTurnStreamState({ conversationId, firstBubble }) {
  const bubbles = firstBubble ? [firstBubble] : [];
  let bubble = firstBubble || null;
  let finalized = false;
  let thinking = null;
  let content = null;
  let segmentRaw = '';

  function appendBubble() {
    const anchor = bubble; // the finalized bubble the new one follows
    const parent = anchor ? anchor.parentElement : document.getElementById('messages');
    if (!parent) return null;
    // The finalized bubble's streaming dots retire here — the fresh
    // bubble carries the one live indicator from now on, so "still
    // working" stays visible through tool execution without two
    // bubbles ever animating at once.
    anchor?.querySelector('.streaming')?.remove();
    // Tool results re-expand their cards after this bubble's done
    // collapsed them (so the result lands in view). With the turn
    // moving on, the finished bubble settles into its resting state —
    // cards folded, still toggleable. Without this, only the FINAL
    // done would collapse, and it reaches just the last bubble.
    anchor?.querySelectorAll('.tool.expanded').forEach(el => {
      el.classList.remove('expanded');
    });
    const el = createAssistantBubble(conversationId);
    if (anchor) anchor.after(el);
    else parent.appendChild(el);
    bubble = el;
    finalized = false;
    thinking = null;
    content = null;
    segmentRaw = '';
    bubbles.push(el);
    AutoScroll.streamTick();
    return el;
  }

  return {
    // The active bubble, opening the next one when the previous
    // generation finalized it (or none exists yet).
    openBubble: () => (finalized || !bubble) ? appendBubble() : bubble,
    // The active bubble without creating anything.
    currentBubble: () => bubble,
    finalizeBubble: () => { finalized = true; },
    allBubbles: () => [...bubbles],
    getThinking: () => thinking,
    setThinking: (el) => thinking = el,
    getContent: () => content,
    setContent: (el) => content = el,
    getSegmentRaw: () => segmentRaw,
    setSegmentRaw: (text) => segmentRaw = text,
    appendSegmentRaw: (text) => segmentRaw += text,
  };
}

function handleSSEEvent(eventType, data, state) {
  // A generation's OWN events (thinking, content, tool_call, status,
  // thinking_corrected) open the turn's next bubble when the previous
  // generation finalized one — a tool turn renders one bubble per
  // generation. Events that settle or fill the finished generation
  // (metrics, message_id, tool_result, image_generated, done) target
  // the current bubble without opening anything: its metrics describe
  // the settled generation, its message_id binds that generation's row,
  // and tool results / image sidecars fill artifacts that already live
  // in the bubble that made the call.
  const isGenerationEvent = eventType === 'thinking' ||
    eventType === 'content' || eventType === 'tool_call' ||
    eventType === 'status' || eventType === 'thinking_corrected';
  const messageEl = isGenerationEvent ? state.openBubble() : state.currentBubble();
  const contentContainer = messageEl?.querySelector('.msg-content');

  switch (eventType) {
    case 'thinking': {
      if (!messageEl) return;
      // Clear retry indicator — upstream recovered
      const retryThink = contentContainer.querySelector('.status-retry');
      if (retryThink) retryThink.remove();
      if (!state.getThinking()) {
        const thinkingSection = document.createElement('div');
        thinkingSection.className = 'thinking expanded';
        thinkingSection.innerHTML = `
          <div class="thinking-header" onclick="this.parentElement.classList.toggle('expanded')">
            <span class="thinking-toggle">&#9660;</span>
            <span>Thinking</span>
          </div>
          <div class="thinking-content"></div>
        `;
        contentContainer.insertBefore(thinkingSection, contentContainer.firstChild);
        state.setThinking(thinkingSection.querySelector('.thinking-content'));
      }
      state.getThinking().textContent += data;
      AutoScroll.streamTick();
      break;
    }

    case 'thinking_corrected': {
      if (!messageEl) return;
      // Provider misroute recovery — server detected that the entire response
      // was streamed through the reasoning field. Clear the thinking section,
      // optionally re-create it with just the residual thinking, and render
      // the recovered reply as assistant-text so it's visible/editable.
      try {
        const correction = JSON.parse(data);

        const existingThinking = contentContainer.querySelector('.thinking');
        if (existingThinking) existingThinking.remove();
        state.setThinking(null);

        // Also clear any half-built assistant-text from earlier content chunks
        // (shouldn't normally happen in the misroute case, but be safe).
        if (state.getContent()) {
          state.getContent().remove();
          state.setContent(null);
          state.setSegmentRaw('');
        }

        if (correction.thinking) {
          const residual = document.createElement('div');
          residual.className = 'thinking';
          residual.innerHTML = `
            <div class="thinking-header" onclick="this.parentElement.classList.toggle('expanded')">
              <span class="thinking-toggle">&#9660;</span>
              <span>Thinking</span>
            </div>
            <div class="thinking-content"></div>
          `;
          residual.querySelector('.thinking-content').textContent = correction.thinking;
          contentContainer.insertBefore(residual, contentContainer.firstChild);
          // Don't set state.thinking — next iteration's thinking chunks should
          // create a fresh section rather than append to the residual.
        }

        if (correction.content) {
          const contentEl = document.createElement('div');
          contentEl.className = 'assistant-text';
          contentContainer.appendChild(contentEl);
          state.setContent(contentEl);
          state.setSegmentRaw(correction.content);
          renderFinalContent(contentEl, correction.content);
        }

        AutoScroll.streamTick();
      } catch (e) {
        console.error('Failed to handle thinking_corrected:', e);
      }
      break;
    }

    case 'content': {
      if (!messageEl) return;
      // Clear retry indicator — upstream recovered
      const retryContent = contentContainer.querySelector('.status-retry');
      if (retryContent) retryContent.remove();
      if (!state.getContent()) {
        const contentEl = document.createElement('div');
        contentEl.className = 'assistant-text streaming-active';
        contentContainer.appendChild(contentEl);
        state.setContent(contentEl);
        state.setSegmentRaw('');
      }
      // Accumulate raw content for this segment and schedule progressive render
      state.appendSegmentRaw(data);
      scheduleStreamingRender(state.getContent(), state.getSegmentRaw());
      AutoScroll.streamTick();
      break;
    }

    case 'tool_call':
      if (!messageEl) return;
      try {
        // Freeze the current content segment with a final render before tool card
        if (state.getContent() && state.getSegmentRaw()) {
          renderFinalContent(state.getContent(), state.getSegmentRaw());
        }
        state.setContent(null);
        state.setSegmentRaw('');

        const toolCall = JSON.parse(data);
        const toolCard = createToolCard(toolCall);
        toolCard.dataset.toolCallId = toolCall.id;
        pendingToolCalls.set(toolCall.id, toolCard);
        contentContainer.appendChild(toolCard);
        AutoScroll.streamTick();
      } catch (e) {
        console.error('Failed to parse tool call:', e);
      }
      break;

    case 'tool_result':
      try {
        const result = JSON.parse(data);
        const toolCard = pendingToolCalls.get(result.toolCallId);
        if (toolCard) {
          addToolResult(toolCard, result);
          // An audio clip the tool sent sits below the card, the way a
          // generated image does. It plays only when the person clicks it.
          const clip = result.metadata && result.metadata.audio;
          if (clip) toolCard.after(entityClipElement(clip));
          // Re-expand the card so the result is visible (the done event
          // collapsed it while tools were still executing). The image (if
          // any) renders as a sibling via the separate image_generated
          // event, so we don't need to keep this card pinned open.
          toolCard.classList.add('expanded');
          pendingToolCalls.delete(result.toolCallId);
          AutoScroll.streamTick();
        }
      } catch (e) {
        console.error('Failed to parse tool result:', e);
      }
      break;

    case 'image_generated':
      if (!messageEl) return;
      try {
        const img = JSON.parse(data);
        const container = document.createElement('div');
        container.className = 'generated-image-container';
        // Optional Show-caption toggle. The description arrives in the SSE
        // payload; the toggle uses toolCallId as a stable anchor so it
        // survives HTMX swaps of the surrounding content.
        const captionHtml = img.description && img.toolCallId
          ? `<div class="generated-image-caption-toggle" onclick="Psycheros.toggleImageCaption('${escapeHtml(img.toolCallId)}')">▸ Show caption</div>
             <div class="generated-image-caption" id="caption-${escapeHtml(img.toolCallId)}" hidden>${escapeHtml(img.description)}</div>`
          : '';
        container.innerHTML = `
          <img src="${escapeHtml(img.imagePath)}" alt="${escapeHtml(img.prompt)}"
               class="generated-image" loading="lazy"/>
          <div class="generated-image-meta">${escapeHtml(img.generatorName)}</div>
          ${captionHtml}
        `;
        contentContainer.appendChild(container);
        AutoScroll.streamTick();
      } catch (e) {
        console.error('Failed to parse image_generated event:', e);
      }
      break;

    case 'dom_update':
      try {
        const update = JSON.parse(data);
        const target = document.querySelector(update.target);
        if (target) {
          // Empty payload = clear the region (direct assignment — see the
          // persistent-SSE dom_update handler for why).
          if (update.html === '') {
            target.innerHTML = '';
          } else {
            htmx.swap(target, update.html, { swapStyle: update.swap || 'innerHTML' });
          }
        }
      } catch (e) {
        console.error('Failed to handle dom_update:', e);
      }
      break;

    case 'status': {
      if (!messageEl) return;
      try {
        const status = JSON.parse(data);
        if (status.retry) {
          // Transient retry indicator — remove any previous one first
          const prev = contentContainer.querySelector('.status-retry');
          if (prev) prev.remove();
          const retryEl = document.createElement('div');
          retryEl.className = 'status status-retry';
          retryEl.textContent = status.message;
          contentContainer.appendChild(retryEl);
          showToast(status.message, 'warning');
          AutoScroll.streamTick();
        } else if (status.error) {
          // Remove retry indicator if present — we've moved past it
          const retryEl = contentContainer.querySelector('.status-retry');
          if (retryEl) retryEl.remove();
          const errorEl = document.createElement('div');
          errorEl.className = 'status error';
          errorEl.style.color = 'var(--c-error)';
          errorEl.textContent = status.error;
          contentContainer.appendChild(errorEl);

          // Show retry button if no assistant text content was produced this turn.
          // Tool cards are intermediate steps in the agentic loop, not a final
          // response — the entity may have made a tool call but gotten rate-limited
          // before generating the actual reply.
          const hasAssistantContent = contentContainer.querySelector('.assistant-text')
            || contentContainer.querySelector('.thinking');
          if (!hasAssistantContent && messageEl.dataset.conversationId) {
            const retryBtn = document.createElement('button');
            retryBtn.className = 'retry-btn';
            retryBtn.textContent = 'Retry';
            retryBtn.type = 'button';
            retryBtn.onclick = () => retryFailedTurn(messageEl);
            contentContainer.appendChild(retryBtn);
          }

          showToast(status.error);
        }
      } catch {
        // Fallback for non-JSON status messages
        const statusEl = document.createElement('div');
        statusEl.className = 'status';
        statusEl.textContent = data;
        contentContainer.appendChild(statusEl);
      }
      break;
    }

    case 'metrics':
      if (!messageEl) return;
      try {
        const metrics = JSON.parse(data);
        const indicator = createMetricsIndicator(metrics);
        const header = messageEl.querySelector('.msg-header');
        if (header) {
          // Replace existing indicator to avoid duplicates from multi-iteration turns
          const existing = header.querySelector('.metrics-indicator');
          if (existing) {
            existing.remove();
          }
          header.appendChild(indicator);
        }
      } catch (e) {
        console.error('Failed to parse metrics:', e);
      }
      break;

    case 'context':
      // SSE context event is a notification — reload from REST if inspector is open
      if (contextInspectorOpen) {
        loadContextSnapshots();
      }
      break;

    case 'done': {
      if (!messageEl) return;
      // Collapse all thinking and tool sections after streaming completes.
      contentContainer.querySelectorAll('.thinking.expanded, .tool.expanded').forEach(el => {
        el.classList.remove('expanded');
      });

      // Final render of the last content segment
      const doneContentEl = state.getContent();
      const doneSegmentRaw = state.getSegmentRaw();
      if (doneContentEl && doneSegmentRaw) {
        renderFinalContent(doneContentEl, doneSegmentRaw);
      }

      // Remove any lingering cursors and streaming-active markers
      contentContainer.querySelectorAll('.typing-cursor').forEach(el => el.remove());
      contentContainer.querySelectorAll('.streaming-active').forEach(el => {
        el.classList.remove('streaming-active');
      });

      if (data === 'tool_calls') {
        // This generation settled; its tool batch runs next and the
        // generation after that streams into a FRESH bubble (one bubble
        // per generation, mirroring the per-generation rows persisted
        // server-side). Mark this one finalized — its streaming dots
        // stay until the next bubble opens, so the "still working"
        // indicator stays live through tool execution.
        state.finalizeBubble();
      } else {
        messageEl.querySelector('.streaming')?.remove();
        AutoScroll.streamEnd();
      }
      break;
    }

    case 'message_id': {
      try {
        const { role, id, html } = JSON.parse(data);
        if (role === 'user') {
          // Find the last user message without a data-message-id
          const messages = document.getElementById('messages');
          if (messages) {
            const userMsgs = messages.querySelectorAll('.msg--user:not([data-message-id])');
            const lastUserMsg = userMsgs[userMsgs.length - 1];
            if (lastUserMsg && html) {
              // An audio attachment's record is complete now; the bubble
              // so far held only the player and "Listening…".
              const fresh = document.createElement('div');
              fresh.innerHTML = html.trim();
              if (fresh.firstElementChild) lastUserMsg.replaceWith(fresh.firstElementChild);
            } else if (lastUserMsg) {
              addMessageEditCapability(lastUserMsg, id);
            }
          }
        } else if (role === 'assistant') {
          // Binds the bubble that streamed THIS generation — with one
          // bubble per generation, the edit button's row always matches
          // the bubble's own text.
          if (messageEl) addMessageEditCapability(messageEl, id);
        }
      } catch (e) {
        console.error('Failed to handle message_id:', e);
      }
      break;
    }
  }
}

// =============================================================================
// DOM Helpers
// =============================================================================

function createToolCard(toolCall) {
  const card = document.createElement('div');
  card.className = 'tool expanded';

  const name = toolCall.function?.name || toolCall.name || 'unknown';
  const rawArgs = toolCall.function?.arguments || toolCall.arguments || '{}';
  let args = rawArgs;

  // Generate brief summary for collapsed state
  let summary = '';
  try {
    const parsed = JSON.parse(rawArgs);
    if (parsed.command) {
      const cmd = parsed.command;
      summary = cmd.length > 50 ? cmd.substring(0, 50) + '...' : cmd;
    }
  } catch {
    // Keep summary empty
  }

  // Format JSON for expanded view
  try {
    if (typeof args === 'string') {
      args = JSON.stringify(JSON.parse(args), null, 2);
    } else {
      args = JSON.stringify(args, null, 2);
    }
  } catch {
    // Keep as-is
  }

  card.innerHTML = `
    <div class="tool-header" onclick="this.parentElement.classList.toggle('expanded')">
      <span class="tool-icon">&#9881;</span>
      <span class="tool-name">${escapeHtml(name)}</span>
      ${summary ? `<span class="tool-summary">${escapeHtml(summary)}</span>` : ''}
      <span class="tool-toggle">&#9660;</span>
    </div>
    <div class="tool-args">${escapeHtml(args)}</div>
  `;

  return card;
}

/** m:ss (or h:mm:ss) — the server's `formatDuration`. */
function clipDuration(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

/** The entity's audio clip, below the tool card that sent it. Same DOM as
 * the server render (`renderAudioClipSibling`). */
function entityClipElement(clip) {
  const el = document.createElement('div');
  el.className = 'audio-clip entity-clip';
  el.innerHTML = `
    <audio controls preload="metadata" src="${escapeHtml(clip.path)}" class="audio-clip-player"></audio>
    <div class="audio-clip-label">Audio clip, ${escapeHtml(clipDuration(clip.durationMs))}</div>
    <div class="entity-clip-text">${escapeHtml(clip.text)}</div>
  `;
  return el;
}

function addToolResult(card, result) {
  const resultEl = document.createElement('div');
  const isError = result.isError ?? false;
  const content = result.content;
  resultEl.className = 'tool-result' + (isError ? ' error' : '');

  let displayContent = content;
  try {
    if (typeof content === 'string' && (content.startsWith('{') || content.startsWith('['))) {
      displayContent = JSON.stringify(JSON.parse(content), null, 2);
    }
  } catch {
    // Keep as-is
  }

  resultEl.innerHTML = `
    <div class="tool-result-label">${isError ? 'Error' : 'Output'}</div>
    ${escapeHtml(displayContent)}
  `;

  card.appendChild(resultEl);
}

/**
 * Toggle the long-caption disclosure on an image-bearing tool card.
 * Lookup by toolCallId so the onclick attribute survives HTMX swaps —
 * the card itself may be re-rendered, but the id is stable per generation.
 */
function toggleImageCaption(toolCallId) {
  const caption = document.getElementById(`caption-${toolCallId}`);
  if (!caption) return;
  const toggle = caption.previousElementSibling;
  const isHidden = caption.hasAttribute('hidden');
  if (isHidden) {
    caption.removeAttribute('hidden');
    if (toggle) toggle.textContent = '▾ Hide caption';
  } else {
    caption.setAttribute('hidden', '');
    if (toggle) toggle.textContent = '▸ Show caption';
  }
}

// =============================================================================
// Smart Auto-Scroll
// Proximity-based latching: auto-scrolls only when user is near the bottom.
// Disengages when user scrolls up; shows a "scroll to bottom" pill.
// =============================================================================

const AutoScroll = (() => {
  const NEAR_BOTTOM_THRESHOLD = 80; // px from bottom to consider "latched"
  let _latched = true;
  let _pill = null;
  let _badge = null;
  let _messagesEl = null;
  let _streaming = false;
  let _hasNewContent = false;

  /**
   * Ensure AutoScroll is connected to live DOM elements.
   * Handles stale references from innerHTML replacements (loadConversationFromUrl, etc).
   */
  function ensureReady() {
    if (_messagesEl && _messagesEl.isConnected && _pill && _pill.isConnected) return true;
    // DOM was replaced or never initialized — (re)init
    cleanup();
    return setup();
  }

  function cleanup() {
    if (_pill && _pill.isConnected) _pill.remove();
    if (_messagesEl) _messagesEl.removeEventListener('scroll', onScroll);
    _pill = null;
    _badge = null;
    _messagesEl = null;
  }

  function setup() {
    _messagesEl = document.getElementById('messages');
    if (!_messagesEl) return false;

    // Create scroll-to-bottom pill with new-content badge
    _pill = document.createElement('button');
    _pill.className = 'scroll-to-bottom-pill';
    _pill.setAttribute('aria-label', 'Scroll to bottom');
    _pill.innerHTML = `
      <span class="scroll-pill-badge" aria-hidden="true"></span>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
        <path d="M8 3v8.5M4 8l4 4.5L12 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    _badge = _pill.querySelector('.scroll-pill-badge');
    _pill.addEventListener('click', () => {
      // Instant scroll during streaming — smooth scroll races with growing content
      doScrollToBottom(!_streaming);
      _latched = true;
      _hasNewContent = false;
      hidePill();
    });

    // Insert pill inside .chat — positioned absolutely above the input area
    const chat = _messagesEl.closest('.chat') || _messagesEl.parentElement;
    if (chat) {
      chat.style.position = 'relative';
      chat.appendChild(_pill);
    }

    // Listen for user scroll
    _messagesEl.addEventListener('scroll', onScroll, { passive: true });
    return true;
  }

  function onScroll() {
    if (!_messagesEl) return;
    _latched = isNearBottom();

    if (_latched) {
      _hasNewContent = false;
      hidePill();
    } else {
      // Show pill whenever user is scrolled away from bottom
      showPill();
    }
  }

  function isNearBottom() {
    if (!_messagesEl) return true;
    const { scrollTop, scrollHeight, clientHeight } = _messagesEl;
    return scrollHeight - scrollTop - clientHeight <= NEAR_BOTTOM_THRESHOLD;
  }

  function doScrollToBottom(smooth) {
    ensureReady();
    if (!_messagesEl) return;
    if (smooth) {
      _messagesEl.scrollTo({ top: _messagesEl.scrollHeight, behavior: 'smooth' });
    } else {
      _messagesEl.scrollTop = _messagesEl.scrollHeight;
    }
  }

  function showPill() {
    if (!_pill) return;
    _pill.classList.add('visible');
    if (_badge) _badge.classList.toggle('active', _hasNewContent);
  }

  function hidePill() {
    if (!_pill) return;
    _pill.classList.remove('visible');
    if (_badge) _badge.classList.remove('active');
  }

  // ── Public API ──────────────────────────────────────────────────────

  /** Initial setup on DOMContentLoaded. */
  function init() {
    setup();
  }

  /** Re-initialize after DOM replacement (HTMX swaps, innerHTML). */
  function reinit() {
    _streaming = false;
    _latched = true;
    _hasNewContent = false;
    cleanup();
    setup();
  }

  /**
   * Force scroll to bottom — for conversation loads and HTMX swaps.
   * Always re-latches. Self-healing if DOM has been replaced.
   */
  function jumpToBottom() {
    ensureReady();
    _latched = true;
    _hasNewContent = false;
    doScrollToBottom(false);
    hidePill();
  }

  /** Streaming begins — latch to bottom. */
  function streamStart() {
    ensureReady();
    _streaming = true;
    // Don't force _latched here — jumpToBottom() already latched before streaming.
    // Respect current scroll position.
  }

  /** Content chunk arrived during streaming — scroll if latched, badge if not. */
  function streamTick() {
    if (_latched && _messagesEl) {
      _messagesEl.scrollTop = _messagesEl.scrollHeight;
    } else if (_streaming) {
      _hasNewContent = true;
      showPill();
    }
  }

  /** Streaming ended. */
  function streamEnd() {
    _streaming = false;
    if (_latched) {
      doScrollToBottom(true);
      _hasNewContent = false;
      hidePill();
    } else {
      _hasNewContent = true;
      showPill();
    }
  }

  function followIfLatched() {
    ensureReady();
    if (_latched) doScrollToBottom(false);
  }

  return {
    init,
    reinit,
    jumpToBottom,
    streamStart,
    streamTick,
    streamEnd,
    followIfLatched,
  };
})();

// =============================================================================
// Lazy Message Loading — IntersectionObserver + scroll position preservation
// =============================================================================

const LazyLoader = (() => {
  const BATCH_SIZE = 50;
  let _observer = null;
  let _loading = false;
  let _conversationId = null;
  let _hasMore = false;
  let _abortController = null;

  function init(conversationId) {
    cleanup();
    _conversationId = conversationId;

    const sentinel = document.getElementById('load-earlier-sentinel');
    if (!sentinel) return;

    _hasMore = true;

    _observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && !_loading && _hasMore && !isStreaming) {
          loadOlderMessages();
        }
      }
    }, {
      root: document.getElementById('messages'),
      rootMargin: '200px',
    });

    _observer.observe(sentinel);
  }

  async function loadOlderMessages() {
    if (_loading || !_hasMore || !_conversationId) return;
    _loading = true;

    const messages = document.getElementById('messages');
    const sentinel = document.getElementById('load-earlier-sentinel');
    if (!messages || !sentinel) { _loading = false; return; }

    const cursor = sentinel.dataset.oldestCreatedAt;
    const cursorId = sentinel.dataset.oldestId;

    _abortController = new AbortController();

    try {
      const params = new URLSearchParams({ limit: String(BATCH_SIZE) });
      if (cursor) params.set('before', cursor);
      if (cursorId) params.set('beforeId', cursorId);

      const response = await fetch(`/api/conversations/${_conversationId}/messages/paginated?${params}`, {
        signal: _abortController.signal,
      });
      if (!response.ok) throw new Error('Failed to load older messages');

      const { html, hasMore, oldestCreatedAt, oldestId } = await response.json();

      // Empty batch but server says there are more — update cursor and let
      // the observer re-trigger rather than killing the sentinel.
      if ((!html || html.trim() === '') && hasMore) {
        if (oldestCreatedAt) sentinel.dataset.oldestCreatedAt = oldestCreatedAt;
        if (oldestId) sentinel.dataset.oldestId = oldestId;
        _loading = false;
        return;
      }

      // No more messages and nothing to show — remove sentinel.
      if (!html || html.trim() === '') {
        _hasMore = false;
        sentinel.remove();
        _loading = false;
        return;
      }

      // Record scroll position before prepending
      const prevScrollHeight = messages.scrollHeight;
      const prevScrollTop = messages.scrollTop;

      // Parse and insert before the sentinel
      const temp = document.createElement('div');
      temp.innerHTML = html;
      const nodes = Array.from(temp.childNodes);
      const insertBefore = sentinel.nextSibling;
      for (const node of nodes) {
        messages.insertBefore(node, insertBefore);
      }

      // Adjust scroll so the user stays at the same content
      const addedHeight = messages.scrollHeight - prevScrollHeight;
      messages.scrollTop = prevScrollTop + addedHeight;

      // Update cursor for next fetch
      if (oldestCreatedAt) {
        sentinel.dataset.oldestCreatedAt = oldestCreatedAt;
      }
      if (oldestId) {
        sentinel.dataset.oldestId = oldestId;
      }

      if (!hasMore) {
        _hasMore = false;
        sentinel.style.opacity = '0';
        sentinel.style.transition = 'opacity 0.2s';
        setTimeout(() => sentinel.remove(), 200);
      }
    } catch (error) {
      if (error.name !== 'AbortError') {
        console.error('[LazyLoader] Failed to load older messages:', error);
      }
    } finally {
      _loading = false;
      _abortController = null;
    }
  }

  function cleanup() {
    if (_abortController) {
      _abortController.abort();
      _abortController = null;
    }
    if (_observer) {
      _observer.disconnect();
      _observer = null;
    }
    _loading = false;
    _conversationId = null;
    _hasMore = false;
  }

  return { init, cleanup };
})();

function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

/**
 * Format a timestamp for display in chat message headers.
 * Shows time only for today, date + time for older messages.
 */
function formatChatTimestamp(date) {
  const tz = window.PsycherosSettings?.timezone || undefined;
  const tzOpts = tz ? { timeZone: tz } : {};
  const now = new Date();
  const isToday = tz
    ? date.toLocaleDateString('en-US', { ...tzOpts }) === now.toLocaleDateString('en-US', { ...tzOpts })
    : date.toDateString() === now.toDateString();
  if (isToday) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true, ...tzOpts });
  }
  return date.toLocaleDateString([], {
    month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
    ...tzOpts,
  });
}

function showToast(message, variant) {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = variant === 'warning' ? 'toast toast-warning' : 'toast';
  toast.textContent = message;
  document.body.appendChild(toast);

  setTimeout(() => toast.remove(), 5000);
}
// Exposed for voice.js and other modules that aren't in this file's scope.
globalThis.showToast = showToast;

// =============================================================================
// Read-aloud — stream a stored message through the active voice profile's
// TTS and play it as it arrives (same progressive-PCM scheduling voice.js
// uses for calls, self-contained here). One at a time: clicking the active
// message's button again stops playback AND cancels the synthesis stream
// (which frees the engine server-side); clicking a different message
// switches. Network chunks may split mid-sample — a carry byte keeps
// Int16 alignment.
// =============================================================================
var readAloudState = null; // { messageId, ctrl, ctx, nextStart, btn, timer }

function stopReadAloud() {
  if (!readAloudState) return;
  var st = readAloudState;
  readAloudState = null;
  try { st.ctrl.abort(); } catch (_) { /* already aborted */ }
  try { clearTimeout(st.timer); } catch (_) { /* none */ }
  try { st.ctx.close(); } catch (_) { /* already closed */ }
  if (st.btn) st.btn.style.opacity = '';
}

async function readMessageAloud(messageId, btn) {
  if (readAloudState && readAloudState.messageId === messageId) {
    stopReadAloud();
    return;
  }
  stopReadAloud();
  if (btn) btn.style.opacity = '0.4';

  var ctrl = new AbortController();
  var ctx = new (window.AudioContext || window.webkitAudioContext)();
  var state = { messageId: messageId, ctrl: ctrl, ctx: ctx, nextStart: 0, btn: btn, timer: null };
  readAloudState = state;

  try {
    if (ctx.state === 'suspended') await ctx.resume();
    var resp = await fetch('/api/voice/read-aloud', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: messageId }),
      signal: ctrl.signal,
    });
    var contentType = resp.headers.get('Content-Type') || '';
    if (!resp.ok || contentType.includes('application/json')) {
      var err = {};
      try { err = await resp.json(); } catch (_) { /* non-JSON error */ }
      showToast(err.error || 'Read-aloud failed', 'warning');
      if (readAloudState === state) stopReadAloud();
      return;
    }

    var reader = resp.body.getReader();
    var carry = new Uint8Array(0);
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      var merged = new Uint8Array(carry.length + r.value.length);
      merged.set(carry);
      merged.set(r.value, carry.length);
      var usable = merged.length - (merged.length % 2);
      if (usable < 2) { carry = merged; continue; }
      carry = merged.slice(usable);
      var int16 = new Int16Array(merged.buffer, merged.byteOffset, usable / 2);
      var float32 = new Float32Array(int16.length);
      for (var i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;
      // Buffers carry their own 24kHz rate — the context resamples.
      var buffer = ctx.createBuffer(1, float32.length, 24000);
      buffer.getChannelData(0).set(float32);
      var source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      var now = ctx.currentTime;
      if (state.nextStart < now) state.nextStart = now;
      source.start(state.nextStart);
      state.nextStart += buffer.duration;
    }
    // Stream done — retire once the scheduled tail finishes playing.
    var tailMs = Math.max(0, (state.nextStart - ctx.currentTime) * 1000) + 150;
    state.timer = setTimeout(function () {
      if (readAloudState === state) stopReadAloud();
    }, tailMs);
  } catch (e) {
    if (e && (e.name === 'AbortError' || ctrl.signal.aborted)) {
      // user-initiated stop — silent
    } else {
      showToast('Read-aloud failed: ' + (e.message || e), 'warning');
    }
    if (readAloudState === state) stopReadAloud();
  }
}

// Exported via the globalThis.Psycheros object below (the canonical export
// site) — NOT by early assignment: that object fully replaces
// window.Psycheros when it evaluates.

// =============================================================================
// Skills (Settings > Tools > Skills tab)
// =============================================================================

function psycherosSkillsNew() {
  htmx.ajax('GET', '/fragments/settings/skills/new', { target: '#chat', swap: 'innerHTML' });
}

function psycherosSkillsEdit(name) {
  htmx.ajax('GET', '/fragments/settings/skills/edit/' + encodeURIComponent(name), { target: '#chat', swap: 'innerHTML' });
}

function psycherosSkillsCancel() {
  htmx.ajax('GET', '/fragments/settings/tools', { target: '#chat', swap: 'innerHTML' });
}

async function psycherosSkillsSave() {
  const nameInput = document.getElementById('skill-editor-name');
  const descInput = document.getElementById('skill-editor-description');
  const bodyInput = document.getElementById('skill-editor-body');
  if (!nameInput || !descInput || !bodyInput) return;
  const name = nameInput.value.trim();
  if (!name) { showToast('Skill name is required', 'warning'); return; }
  try {
    const resp = await fetch('/api/skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description: descInput.value, body: bodyInput.value }),
    });
    const data = await resp.json();
    if (data.success) {
      showToast('Skill saved');
      htmx.ajax('GET', '/fragments/settings/tools', { target: '#chat', swap: 'innerHTML' });
    } else {
      showToast('Save failed: ' + (data.error || 'Unknown error'), 'warning');
    }
  } catch (e) {
    showToast('Save failed: ' + e.message, 'warning');
  }
}

async function psycherosSkillsDelete(name) {
  if (!confirm('Delete the skill "' + name + '"? This cannot be undone.')) return;
  try {
    const resp = await fetch('/api/skills/' + encodeURIComponent(name), { method: 'DELETE' });
    const data = await resp.json();
    if (data.success) {
      showToast('Deleted ' + name);
      const resp2 = await fetch('/api/skills/list');
      document.getElementById('cat-skills').outerHTML = await resp2.text();
    } else {
      showToast('Delete failed: ' + (data.error || 'Unknown error'), 'warning');
    }
  } catch (e) {
    showToast('Delete failed: ' + e.message, 'warning');
  }
}

globalThis.psycherosSkillsNew = psycherosSkillsNew;
globalThis.psycherosSkillsEdit = psycherosSkillsEdit;
globalThis.psycherosSkillsCancel = psycherosSkillsCancel;
globalThis.psycherosSkillsSave = psycherosSkillsSave;
globalThis.psycherosSkillsDelete = psycherosSkillsDelete;

// =============================================================================
// Metrics Display
// =============================================================================

/**
 * Format milliseconds as a human-readable string.
 * @param {number|null} ms - Milliseconds to format
 * @returns {string} Formatted string (e.g., "1.2s", "850ms", "-")
 */
function formatMs(ms) {
  if (ms === null || ms === undefined) return '-';
  if (ms >= 1000) {
    return (ms / 1000).toFixed(1) + 's';
  }
  return Math.round(ms) + 'ms';
}

/**
 * Get CSS class for a metric value based on thresholds.
 * @param {string} metric - Metric name
 * @param {number|null} value - Metric value
 * @returns {string} CSS class name
 */
function getMetricClass(metric, value) {
  if (value === null || value === undefined) return '';

  switch (metric) {
    case 'ttfb':
      if (value > 2000) return 'slow';
      if (value > 1000) return 'warning';
      return '';
    case 'ttfc':
      if (value > 3000) return 'slow';
      if (value > 2000) return 'warning';
      return '';
    case 'maxChunkGap':
      if (value > 1000) return 'slow';
      if (value > 500) return 'warning';
      return '';
    case 'slowChunkCount':
      if (value > 5) return 'slow';
      if (value > 0) return 'warning';
      return '';
    default:
      return '';
  }
}

// Global click listener to handle metrics tooltip toggle and close (event delegation)
document.addEventListener('click', (e) => {
  const clickedIndicator = e.target.closest('.metrics-indicator');

  if (clickedIndicator) {
    // Close all other expanded indicators
    document.querySelectorAll('.metrics-indicator.expanded').forEach(el => {
      if (el !== clickedIndicator) {
        el.classList.remove('expanded');
      }
    });
    // Toggle the clicked indicator
    clickedIndicator.classList.toggle('expanded');
    return;
  }

  // Click outside - close all expanded metrics tooltips
  document.querySelectorAll('.metrics-indicator.expanded').forEach(el => {
    el.classList.remove('expanded');
  });
});

/**
 * Create the metrics indicator element with tooltip.
 * @param {Object} metrics - The TurnMetrics object
 * @returns {HTMLElement} The metrics indicator element
 */
function createMetricsIndicator(metrics) {
  const indicator = document.createElement('div');
  indicator.className = 'metrics-indicator';

  indicator.onclick = (e) => {
    e.stopPropagation();
    // Close any other expanded indicators first
    document.querySelectorAll('.metrics-indicator.expanded').forEach(el => {
      if (el !== indicator) {
        el.classList.remove('expanded');
      }
    });
    indicator.classList.toggle('expanded');
  };

  // Summary shows total duration
  const summary = formatMs(metrics.totalDuration);

  // Build tooltip rows
  const rows = [
    { label: 'TTFB', value: metrics.ttfb, metric: 'ttfb' },
    { label: 'TTFC', value: metrics.ttfc, metric: 'ttfc' },
    { label: 'Max Gap', value: metrics.maxChunkGap, metric: 'maxChunkGap' },
    { label: 'Slow Chunks', value: metrics.slowChunkCount, metric: 'slowChunkCount', raw: true },
    { label: 'Total', value: metrics.totalDuration, metric: 'total' },
    { label: 'Chunks', value: metrics.chunkCount, metric: 'chunks', raw: true },
  ];

  const tooltipRows = rows.map(row => {
    const valueClass = getMetricClass(row.metric, row.value);
    const displayValue = row.raw ? (row.value ?? '-') : formatMs(row.value);
    return `<div class="metrics-row">
      <span class="metrics-label">${row.label}</span>
      <span class="metrics-value ${valueClass}">${displayValue}</span>
    </div>`;
  }).join('');

  indicator.innerHTML = `
    <span class="metrics-indicator-icon">&#9201;</span>
    <span class="metrics-indicator-summary">${summary}</span>
    <div class="metrics-tooltip">${tooltipRows}</div>
  `;

  return indicator;
}

// =============================================================================
// UI Containers
// =============================================================================

/**
 * Create the selection bar and modal containers on page load.
 */
function createUIContainers() {
  // Selection bar
  if (!document.getElementById('selection-bar')) {
    const bar = document.createElement('div');
    bar.id = 'selection-bar';
    bar.className = 'selection-bar';
    bar.innerHTML = `
      <span class="selection-count"><span id="selection-count-num">0</span> selected</span>
      <button class="btn btn--ghost" onclick="Psycheros.exitSelectionMode()">Cancel</button>
      <button class="btn btn--danger" onclick="Psycheros.deleteSelected()">Delete</button>
    `;
    document.body.appendChild(bar);
  }

  // Modal backdrop
  if (!document.getElementById('modal-backdrop')) {
    const backdrop = document.createElement('div');
    backdrop.id = 'modal-backdrop';
    backdrop.className = 'modal-backdrop';
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeDeleteModal();
    };
    backdrop.innerHTML = `
      <div class="modal" onclick="event.stopPropagation()">
        <div class="modal-title">Delete Conversation</div>
        <div class="modal-message" id="modal-message">Are you sure you want to delete this conversation?</div>
        <div class="modal-actions">
          <button class="btn btn--ghost" onclick="Psycheros.closeDeleteModal()">Cancel</button>
          <button class="btn btn--danger" onclick="Psycheros.confirmDelete()">Delete</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
  }
}

// =============================================================================
// Touch/Swipe Handlers
// =============================================================================

const SWIPE_THRESHOLD = 60;
const LONG_PRESS_DURATION = 500;

/**
 * Initialize touch event handlers for conversation list swipe.
 */
function initConversationTouchHandlers() {
  const convList = document.getElementById('conv-list');
  if (!convList) return;

  convList.addEventListener('touchstart', handleConvTouchStart, { passive: true });
  convList.addEventListener('touchmove', handleConvTouchMove, { passive: false });
  convList.addEventListener('touchend', handleConvTouchEnd);
  convList.addEventListener('touchcancel', handleConvTouchCancel);
}

function handleConvTouchStart(e) {
  const wrapper = e.target.closest('.conv-item-wrapper');
  if (!wrapper || selectionMode) return;

  const touch = e.touches[0];
  touchState.wrapper = wrapper;
  touchState.startX = touch.clientX;
  touchState.startY = touch.clientY;
  touchState.currentX = 0;
  touchState.isDragging = false;

  // Start long press timer for selection mode
  touchState.longPressTimer = setTimeout(() => {
    if (!touchState.isDragging && touchState.wrapper) {
      enterSelectionMode(touchState.wrapper);
      touchState.wrapper = null;
    }
  }, LONG_PRESS_DURATION);
}

function handleConvTouchMove(e) {
  if (!touchState.wrapper) return;

  const touch = e.touches[0];
  const deltaX = touch.clientX - touchState.startX;
  const deltaY = touch.clientY - touchState.startY;

  // Cancel long press if moving
  if (Math.abs(deltaX) > 10 || Math.abs(deltaY) > 10) {
    clearTimeout(touchState.longPressTimer);
  }

  // If vertical scroll is more prominent, don't start horizontal swipe
  if (!touchState.isDragging && Math.abs(deltaY) > Math.abs(deltaX)) {
    return;
  }

  // Start dragging if horizontal movement is significant
  if (!touchState.isDragging && Math.abs(deltaX) > 10) {
    touchState.isDragging = true;
    clearTimeout(touchState.longPressTimer);
  }

  if (touchState.isDragging) {
    e.preventDefault();
    touchState.currentX = deltaX;

    const convItem = touchState.wrapper.querySelector('.conv-item');
    if (convItem) {
      // Clamp the translation
      const clampedX = Math.max(-SWIPE_THRESHOLD * 1.5, Math.min(SWIPE_THRESHOLD * 1.5, deltaX));
      convItem.style.transform = `translateX(${clampedX}px)`;

      // Update swipe direction classes
      touchState.wrapper.classList.toggle('swiping-left', deltaX < -10);
      touchState.wrapper.classList.toggle('swiping-right', deltaX > 10);
    }
  }
}

function handleConvTouchEnd(_e) {
  clearTimeout(touchState.longPressTimer);

  if (!touchState.wrapper) return;

  const wrapper = touchState.wrapper;
  const convItem = wrapper.querySelector('.conv-item');
  const convId = wrapper.dataset.convId;

  if (touchState.isDragging && convItem) {
    // Reset transform with animation
    convItem.style.transform = '';
    wrapper.classList.remove('swiping-left', 'swiping-right');

    // Check if swipe was past threshold
    if (touchState.currentX > SWIPE_THRESHOLD) {
      // Swipe right - edit
      startTitleEdit(convId);
    }
    // Note: swipe-left for delete is intentionally disabled
    // to prevent accidental conversation deletion
  }

  // Reset state
  touchState.wrapper = null;
  touchState.isDragging = false;
  touchState.currentX = 0;
}

function handleConvTouchCancel() {
  clearTimeout(touchState.longPressTimer);

  if (touchState.wrapper) {
    const convItem = touchState.wrapper.querySelector('.conv-item');
    if (convItem) {
      convItem.style.transform = '';
    }
    touchState.wrapper.classList.remove('swiping-left', 'swiping-right');
  }

  touchState.wrapper = null;
  touchState.isDragging = false;
  touchState.currentX = 0;
}

// =============================================================================
// Selection Mode
// =============================================================================

/**
 * Enter selection mode, optionally selecting an initial item.
 */
function enterSelectionMode(initialWrapper = null) {
  selectionMode = true;
  selectedConversations.clear();

  const convList = document.getElementById('conv-list');
  convList?.classList.add('selection-mode');

  if (initialWrapper) {
    toggleSelection(initialWrapper);
  }

  updateSelectionBar();
}

/**
 * Exit selection mode and clear all selections.
 */
function exitSelectionMode() {
  selectionMode = false;
  selectedConversations.clear();

  const convList = document.getElementById('conv-list');
  convList?.classList.remove('selection-mode');

  // Clear all selection visual states
  document.querySelectorAll('.conv-item-wrapper.selected').forEach(el => {
    el.classList.remove('selected');
  });
  document.querySelectorAll('.conv-select-checkbox:checked').forEach(cb => {
    cb.checked = false;
  });

  updateSelectionBar();
}

/**
 * Toggle selection state for a conversation wrapper.
 */
function toggleSelection(wrapper) {
  const convId = wrapper.dataset.convId;
  if (!convId) return;

  const checkbox = wrapper.querySelector('.conv-select-checkbox');

  if (selectedConversations.has(convId)) {
    selectedConversations.delete(convId);
    wrapper.classList.remove('selected');
    if (checkbox) checkbox.checked = false;
  } else {
    selectedConversations.add(convId);
    wrapper.classList.add('selected');
    if (checkbox) checkbox.checked = true;
  }

  updateSelectionBar();

  // Auto-exit selection mode if no items selected
  if (selectedConversations.size === 0 && selectionMode) {
    exitSelectionMode();
  }
}

/**
 * Update the selection bar visibility and count.
 */
function updateSelectionBar() {
  const bar = document.getElementById('selection-bar');
  const countEl = document.getElementById('selection-count-num');

  if (bar) {
    bar.classList.toggle('visible', selectionMode && selectedConversations.size > 0);
  }
  if (countEl) {
    countEl.textContent = selectedConversations.size;
  }
}

/**
 * Delete all selected conversations.
 */
function deleteSelected() {
  if (selectedConversations.size === 0) return;
  showDeleteModal([...selectedConversations]);
}

// =============================================================================
// Delete Modal
// =============================================================================

/**
 * Show the delete confirmation modal.
 */
function showDeleteModal(ids) {
  if (!ids || ids.length === 0) return;

  pendingDeleteIds = ids;

  const backdrop = document.getElementById('modal-backdrop');
  const messageEl = document.getElementById('modal-message');

  if (messageEl) {
    const count = ids.length;
    messageEl.textContent = count === 1
      ? 'Are you sure you want to delete this conversation? This cannot be undone.'
      : `Are you sure you want to delete ${count} conversations? This cannot be undone.`;
  }

  backdrop?.classList.add('visible');
}

/**
 * Close the delete modal without deleting.
 */
function closeDeleteModal() {
  pendingDeleteIds = null;
  document.getElementById('modal-backdrop')?.classList.remove('visible');
}

/**
 * Confirm deletion of pending conversations.
 */
async function confirmDelete() {
  if (!pendingDeleteIds || pendingDeleteIds.length === 0) {
    closeDeleteModal();
    return;
  }

  const ids = [...pendingDeleteIds];
  const wasCurrentDeleted = ids.includes(currentConversationId);

  closeDeleteModal();

  try {
    let response;

    if (ids.length === 1) {
      // Single delete
      response = await fetch(`/api/conversations/${encodeURIComponent(ids[0])}`, {
        method: 'DELETE',
        headers: { 'Accept': 'application/json' },
      });
    } else {
      // Batch delete
      response = await fetch('/api/conversations', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({ ids }),
      });
    }

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to delete');
    }

    // Drop any saved drafts for the deleted conversations
    for (const id of ids) {
      clearDraft(id);
    }

    // Exit selection mode if active
    if (selectionMode) {
      exitSelectionMode();
    }

    // Server broadcasts UI update via SSE - no need to manually reload

    // If current conversation was deleted, reset to home
    if (wasCurrentDeleted) {
      currentConversationId = null;
      history.pushState({}, '', '/');

      // Clear context inspector state — the conversation no longer exists
      contextSnapshot = null;
      if (contextInspectorOpen) {
        renderContextInspector();
      }

      // Reset header title
      const headerTitle = document.getElementById('header-title');
      if (headerTitle) {
        headerTitle.textContent = 'Psycheros';
      }

      // Show empty state
      const chat = document.getElementById('chat');
      if (chat) {
        chat.innerHTML = `
          <div class="messages" id="messages">
            <div class="empty-state" id="empty-state">
              <div class="empty-title">Psycheros</div>
              <p class="empty-text">Start a new conversation or select one from the sidebar.</p>
            </div>
          </div>
          ${composerHtml()}
        `;
      }
    }

    showToast(`Deleted ${ids.length} conversation${ids.length > 1 ? 's' : ''}`);

  } catch (error) {
    console.error('Delete failed:', error);
    showToast('Failed to delete: ' + error.message);
  }
}

// =============================================================================
// Inline Title Edit
// =============================================================================

/**
 * Start inline editing of a conversation title.
 */
function startTitleEdit(convId) {
  const wrapper = document.querySelector(`.conv-item-wrapper[data-conv-id="${convId}"]`);
  if (!wrapper) return;

  const convItem = wrapper.querySelector('.conv-item');
  const titleSpan = convItem?.querySelector('.conv-title');
  if (!titleSpan) return;

  const currentTitle = titleSpan.textContent || '';

  // Replace title span with input
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'conv-title-edit';
  input.value = currentTitle;
  input.maxLength = 50;
  input.dataset.originalTitle = currentTitle;
  input.dataset.convId = convId;

  // Handle completion
  input.onblur = () => finishTitleEdit(input);
  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      input.blur();
    } else if (e.key === 'Escape') {
      input.value = input.dataset.originalTitle;
      input.blur();
    }
  };

  titleSpan.replaceWith(input);
  input.focus();
  input.select();

  // Prevent click from propagating
  input.onclick = (e) => e.stopPropagation();
}

/**
 * Finish inline editing and save the title if changed.
 */
async function finishTitleEdit(input) {
  const convId = input.dataset.convId;
  const originalTitle = input.dataset.originalTitle;
  const newTitle = input.value.trim();

  // Create new title span
  const titleSpan = document.createElement('span');
  titleSpan.className = 'conv-title';
  titleSpan.textContent = newTitle || 'Untitled';

  input.replaceWith(titleSpan);

  // If title changed, update it
  if (newTitle && newTitle !== originalTitle) {
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(convId)}/title`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({ title: newTitle }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to update title');
      }

      // Update header title if this is the current conversation
      if (convId === currentConversationId) {
        const headerTitle = document.getElementById('header-title');
        if (headerTitle) {
          headerTitle.textContent = newTitle;
        }
      }

    } catch (error) {
      console.error('Title update failed:', error);
      showToast('Failed to update title: ' + error.message);
      // Revert to original title
      titleSpan.textContent = originalTitle || 'Untitled';
    }
  }
}

// =============================================================================
// Context Inspector
// =============================================================================

/**
 * Toggle the context inspector panel open/closed.
 */
function toggleContextViewer() {
  contextInspectorOpen = !contextInspectorOpen;
  if (contextInspectorOpen) {
    showContextInspector();
  } else {
    hideContextViewer();
  }
}

/**
 * Show the context inspector panel and load data.
 */
function showContextInspector() {
  let viewer = document.getElementById('context-viewer');
  let backdrop = document.getElementById('context-viewer-backdrop');

  if (!viewer) {
    createContextInspector();
    viewer = document.getElementById('context-viewer');
    backdrop = document.getElementById('context-viewer-backdrop');
  }

  backdrop?.classList.add('visible');
  viewer?.classList.add('visible');
  loadContextSnapshots();
}

/**
 * Hide the context inspector panel.
 */
function hideContextViewer() {
  contextInspectorOpen = false;
  document.getElementById('context-viewer')?.classList.remove('visible');
  document.getElementById('context-viewer-backdrop')?.classList.remove('visible');
}

/**
 * Fetch context snapshots from the REST API.
 */
async function loadContextSnapshots() {
  // Capture the target conversation ID at fetch time to guard against race conditions:
  // the user may switch conversations between when the fetch starts and completes.
  // Discord channel views carry their conversation ID in the DOM (data-conversation-id),
  // since currentConversationId tracks sidebar-selected conversations and is not updated
  // when navigating to Discord channels.
  const channelView = document.querySelector('.discord-channel-view');
  let targetConversationId;
  if (channelView) {
    targetConversationId = channelView.dataset.conversationId || null;
  } else {
    targetConversationId = currentConversationId;
  }

  if (!targetConversationId) {
    contextSnapshot = null;
    renderContextInspector();
    return;
  }

  try {
    const res = await fetch(`/api/conversations/${targetConversationId}/context`);
    if (res.status === 204 || !res.ok) {
      contextSnapshot = null;
    } else {
      contextSnapshot = await res.json();
    }
  } catch (e) {
    console.warn('Failed to load context snapshot:', e);
    contextSnapshot = null;
  }

  // Discard results if the user has switched conversations during the fetch.
  const activeChannelView = document.querySelector('.discord-channel-view');
  let activeConvId;
  if (activeChannelView) {
    activeConvId = activeChannelView.dataset.conversationId || null;
  } else {
    activeConvId = currentConversationId;
  }
  if (activeConvId !== targetConversationId) return;

  renderContextInspector();
}

/**
 * Create the context inspector DOM structure.
 */
function createContextInspector() {
  const backdrop = document.createElement('div');
  backdrop.id = 'context-viewer-backdrop';
  backdrop.className = 'context-viewer-backdrop';
  backdrop.onclick = () => hideContextViewer();

  const viewer = document.createElement('div');
  viewer.id = 'context-viewer';
  viewer.className = 'context-viewer';
  viewer.onclick = (e) => e.stopPropagation();
  viewer.innerHTML = `
    <div class="context-viewer-header">
      <h2>Context Inspector</h2>
      <button class="context-viewer-close" onclick="Psycheros.hideContextViewer()">&times;</button>
    </div>
    <div class="context-search-bar">
      <input type="text" class="context-search" id="context-search-input"
             placeholder="Search context..." oninput="Psycheros.searchContext(this.value)">
    </div>
    <div class="context-viewer-tabs">
      <button class="context-tab active" data-tab="system">System</button>
      <button class="context-tab" data-tab="rag">RAG</button>
      <button class="context-tab" data-tab="messages">Messages</button>
      <button class="context-tab" data-tab="tools">Tools</button>
      <button class="context-tab" data-tab="plugins">Plugins</button>
      <button class="context-tab" data-tab="metrics">Metrics</button>
    </div>
    <div class="context-viewer-content" id="context-content">
      <div class="context-empty">No context data available</div>
    </div>
  `;

  document.body.appendChild(backdrop);
  document.body.appendChild(viewer);

  // Tab click handlers
  viewer.querySelectorAll('.context-tab').forEach(tab => {
    tab.onclick = () => switchContextTab(tab.dataset.tab);
  });
}

/**
 * Switch to a different context tab.
 */
function switchContextTab(tabName) {
  document.querySelectorAll('.context-tab').forEach(t => t.classList.remove('active'));
  document.querySelector(`.context-tab[data-tab="${tabName}"]`)?.classList.add('active');
  renderContextTab(tabName);
}

/**
 * Update search query and re-render.
 */
function searchContext(query) {
  contextSearchQuery = (query || '').trim().toLowerCase();
  const activeTab = document.querySelector('.context-tab.active')?.dataset.tab || 'system';
  renderContextTab(activeTab);
}

/**
 * Render the context inspector — turn selector + active tab.
 */
function renderContextInspector() {
  const activeTab = document.querySelector('.context-tab.active')?.dataset.tab || 'system';
  renderContextTab(activeTab);
}

/**
 * Render a specific tab's content.
 */
function renderContextTab(tabName) {
  const content = document.getElementById('context-content');
  if (!content) return;

  if (!contextSnapshot) {
    content.innerHTML = '<div class="context-empty">No context data yet — send a message to populate</div>';
    return;
  }

  const snap = contextSnapshot;

  switch (tabName) {
    case 'system':
      content.innerHTML = renderSystemTab(snap);
      break;
    case 'rag':
      content.innerHTML = renderRagTab(snap);
      break;
    case 'messages':
      content.innerHTML = renderMessagesTab(snap);
      break;
    case 'tools':
      content.innerHTML = renderToolsTab(snap);
      break;
    case 'metrics':
      content.innerHTML = renderMetricsTab(snap);
      break;
    case 'plugins':
      content.innerHTML = renderPluginsTab(snap);
      break;
  }
}

/**
 * Format a character count as a human-readable size badge.
 */
function formatSizeBadge(text) {
  if (!text) return '0 chars';
  const chars = text.length;
  const tokens = countTokens(text);
  const tokenLabel = tokenizerReady ? 'tok' : '~tok';
  if (chars >= 1000) {
    return `${(chars / 1000).toFixed(1)}k chars / ${tokens.toLocaleString()} ${tokenLabel}`;
  }
  return `${chars} chars / ${tokens.toLocaleString()} ${tokenLabel}`;
}

/**
 * Apply search highlighting to text content.
 */
function highlightSearch(text) {
  if (!contextSearchQuery || !text) return escapeHtml(text || '');
  const escaped = escapeHtml(text);
  const query = escapeHtml(contextSearchQuery);
  const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return escaped.replace(regex, '<mark>$1</mark>');
}

/**
 * Render a collapsible section.
 */
function renderContextSection(title, text, expanded) {
  const badge = formatSizeBadge(text);
  const content = text ? highlightSearch(text) : '<span class="context-dim">Not available</span>';
  return `
    <div class="context-section${expanded && text ? ' expanded' : ''}">
      <div class="context-section-header" onclick="this.parentElement.classList.toggle('expanded')">
        <span>${escapeHtml(title)}</span>
        <span class="context-size-badge">${badge}</span>
        <span class="context-section-toggle">&#9660;</span>
      </div>
      <div class="context-section-content">
        <pre>${content}</pre>
      </div>
    </div>
  `;
}

/**
 * Render the System tab content.
 */
function renderSystemTab(snap) {
  let html = '';
  html += renderContextSection('Base Instructions', snap.baseInstructionsContent || snap.baseInstructions, true);
  html += renderContextSection('Self Identity', snap.selfContent, true);
  html += renderContextSection('User Context', snap.userContent, true);
  html += renderContextSection('Relationship', snap.relationshipContent, true);
  html += renderContextSection('Custom', snap.customContent, true);
  html += renderContextSection('Situational Awareness', snap.situationalAwarenessContent, true);
  html += renderContextSection('Skills I\'m Holding', snap.heldSkillsContent, true);
  html += renderContextSection('Full System Message', snap.systemMessage, false);
  return html;
}

/**
 * Render the RAG tab content.
 */
function renderRagTab(snap) {
  let html = '';
  html += renderContextSection('Retrieved Memories', snap.memoriesContent, true);
  html += renderContextSection('Chat History', snap.chatHistoryContent, true);
  html += renderContextSection('Context Book Entries', snap.lorebookContent, true);
  html += renderContextSection('Data Vault', snap.vaultContent, true);
  html += renderContextSection('Knowledge Graph', snap.graphContent, true);

  const hasAny = snap.memoriesContent || snap.chatHistoryContent || snap.lorebookContent || snap.graphContent || snap.vaultContent;
  if (!hasAny) {
    html = '<div class="context-empty">No RAG context retrieved for this turn</div>';
  }
  return html;
}

/**
 * Render the Messages tab content.
 */
function renderMessagesTab(snap) {
  let messages;
  try {
    messages = JSON.parse(snap.messagesJson);
  } catch {
    return '<div class="context-empty">Failed to parse messages data</div>';
  }

  let html = `<div class="context-info">Total Messages in Context Window: ${messages.length}</div>`;

  if (messages.length === 0) {
    html += '<div class="context-empty">No messages in context</div>';
    return html;
  }

  messages.forEach((msg, i) => {
    const roleClass = msg.role === 'user' ? 'role-user' : msg.role === 'assistant' ? 'role-assistant' : 'role-other';
    const contentText = msg.content || '';
    const charCount = contentText.length;
    html += `
      <div class="context-message">
        <div class="context-message-header">
          <span class="context-message-role ${roleClass}">${escapeHtml(msg.role)}</span>
          <span class="context-message-index">#${i + 1}</span>
          <span class="context-size-badge">${charCount.toLocaleString()} chars</span>
        </div>
        <div class="context-section">
          <div class="context-section-header" onclick="this.parentElement.classList.toggle('expanded')">
            <span>Content</span>
            <span class="context-section-toggle">&#9660;</span>
          </div>
          <div class="context-section-content">
            <pre class="context-message-content">${highlightSearch(contentText)}</pre>
          </div>
        </div>
        ${msg.toolCalls && msg.toolCalls.length > 0 ? `<div class="context-tool-calls">Tool Calls: ${msg.toolCalls.length}</div>` : ''}
      </div>
    `;
  });

  return html;
}

/**
 * Render the Tools tab content.
 */
function renderToolsTab(snap) {
  let tools;
  try {
    tools = JSON.parse(snap.toolDefinitionsJson);
  } catch {
    return '<div class="context-empty">Failed to parse tool definitions</div>';
  }

  let html = `<div class="context-info">Available Tools: ${tools.length}</div>`;

  if (tools.length === 0) {
    html += '<div class="context-empty">No tools available</div>';
    return html;
  }

  tools.forEach(tool => {
    const fn = tool.function || tool;
    const name = fn.name || 'unnamed';
    const desc = fn.description || '';
    const params = fn.parameters ? JSON.stringify(fn.parameters, null, 2) : '{}';
    html += `
      <div class="context-section">
        <div class="context-section-header" onclick="this.parentElement.classList.toggle('expanded')">
          <span>${escapeHtml(name)}</span>
          <span class="context-section-toggle">&#9660;</span>
        </div>
        <div class="context-section-content">
          <p class="tool-description">${escapeHtml(desc)}</p>
          <pre>${highlightSearch(params)}</pre>
        </div>
      </div>
    `;
  });

  return html;
}

/**
 * Render the Metrics tab content.
 */
function renderMetricsTab(snap) {
  let metrics;
  try {
    metrics = JSON.parse(snap.metricsJson);
  } catch {
    metrics = {};
  }

  const sections = [
    { name: 'Base Instructions', text: snap.baseInstructionsContent || snap.baseInstructions },
    { name: 'Self Identity', text: snap.selfContent },
    { name: 'User Context', text: snap.userContent },
    { name: 'Relationship', text: snap.relationshipContent },
    { name: 'Memories (RAG)', text: snap.memoriesContent },
    { name: 'Chat History (RAG)', text: snap.chatHistoryContent },
    { name: 'Lorebook', text: snap.lorebookContent },
    { name: 'Data Vault', text: snap.vaultContent },
    { name: 'Knowledge Graph', text: snap.graphContent },
    { name: 'Plugin Context', text: snap.pluginContent },
  ];

  const totalSystemChars = metrics.systemMessageLength || (snap.systemMessage || '').length;
  const totalSystemTokens = countTokens(snap.systemMessage || '');
  const estimatedTotal = metrics.estimatedTokens || totalSystemTokens;
  const contextWindow = metrics.contextLength || 128000;
  const utilizationPct = Math.min(100, Math.round((estimatedTotal / contextWindow) * 100));
  const contextLabel = (contextWindow / 1000).toFixed(0) + 'k';
  const tokenLabel = tokenizerReady ? '' : ' (est.)';

  // Plugin context budget meter — only renders when the snapshot captured it
  // (post-plugin-surface turns). Historical snapshots from before this field
  // existed just skip the row.
  let pluginBudgetRow = '';
  if (typeof metrics.pluginBudgetMax === 'number' && typeof metrics.pluginBudgetUsed === 'number') {
    const pct = metrics.pluginBudgetMax > 0
      ? Math.min(100, Math.round((metrics.pluginBudgetUsed / metrics.pluginBudgetMax) * 100))
      : 0;
    const meterColor = pct >= 90 ? 'var(--c-error)' : (pct >= 70 ? 'var(--c-warning)' : 'var(--c-accent)');
    pluginBudgetRow = `
      <div class="context-utilization" style="margin-top:var(--sp-2);">
        <div class="context-utilization-label">Plugin Context Budget</div>
        <div class="context-utilization-bar">
          <div class="context-utilization-fill" style="width: ${pct}%;background:${meterColor};"></div>
        </div>
        <div class="context-utilization-pct">${pct}% &mdash; ${metrics.pluginBudgetUsed.toLocaleString()} / ${metrics.pluginBudgetMax.toLocaleString()} chars</div>
      </div>`;
  }

  let html = `
    <div class="context-metrics-overview">
      <div class="context-metrics-row">
        <span>System Message</span>
        <span>${totalSystemChars.toLocaleString()} chars / ${totalSystemTokens.toLocaleString()} tokens${tokenLabel}</span>
      </div>
      <div class="context-metrics-row">
        <span>Total Messages in Context Window</span>
        <span>${metrics.totalMessages || '—'}${metrics.messagesTruncated ? ` (${metrics.messagesTruncated} oldest trimmed)` : ''}</span>
      </div>
      <div class="context-metrics-row">
        <span>Estimated Total Tokens</span>
        <span>~${estimatedTotal.toLocaleString()}</span>
      </div>
      <div class="context-utilization">
        <div class="context-utilization-label">Context Window (${contextLabel})</div>
        <div class="context-utilization-bar">
          <div class="context-utilization-fill" style="width: ${utilizationPct}%"></div>
        </div>
        <div class="context-utilization-pct">${utilizationPct}%</div>
      </div>
      ${pluginBudgetRow}
    </div>
    <h3 class="context-metrics-heading">Section Breakdown</h3>
    <div class="context-section-grid">
  `;

  for (const section of sections) {
    const chars = (section.text || '').length;
    const tokens = section.text ? countTokens(section.text) : 0;
    const pct = totalSystemChars > 0 ? Math.round((chars / totalSystemChars) * 100) : 0;
    html += `
      <div class="context-metrics-row">
        <span>${section.name}</span>
        <span>${chars > 0 ? `${chars.toLocaleString()} chars / ${tokens.toLocaleString()} tok (${pct}%)` : '<span class="context-dim">—</span>'}</span>
      </div>
    `;
  }

  html += '</div>';
  return html;
}

/**
 * Render the Plugins tab — per-hook detail of what each plugin prompt hook
 * contributed to the system message this turn.
 */
function renderPluginsTab(snap) {
  let metrics;
  try {
    metrics = JSON.parse(snap.metricsJson);
  } catch {
    metrics = {};
  }

  // Budget meter — shared with Metrics tab, but prominent here because this
  // tab is the "why is my plugin context only X chars?" view.
  let budgetOverview = '';
  if (typeof metrics.pluginBudgetMax === 'number' && typeof metrics.pluginBudgetUsed === 'number') {
    const pct = metrics.pluginBudgetMax > 0
      ? Math.min(100, Math.round((metrics.pluginBudgetUsed / metrics.pluginBudgetMax) * 100))
      : 0;
    const meterColor = pct >= 90 ? 'var(--c-error)' : (pct >= 70 ? 'var(--c-warning)' : 'var(--c-accent)');
    budgetOverview = `
      <div class="context-utilization">
        <div class="context-utilization-label">Plugin Context Budget</div>
        <div class="context-utilization-bar">
          <div class="context-utilization-fill" style="width: ${pct}%;background:${meterColor};"></div>
        </div>
        <div class="context-utilization-pct">${pct}% &mdash; ${metrics.pluginBudgetUsed.toLocaleString()} / ${metrics.pluginBudgetMax.toLocaleString()} chars</div>
      </div>`;
  }

  let hooks = [];
  if (snap.pluginHooksJson) {
    try {
      hooks = JSON.parse(snap.pluginHooksJson);
    } catch {
      hooks = [];
    }
  }

  let html = `<div class="context-metrics-overview">
    <div class="context-metrics-row">
      <span>Hooks Run</span>
      <span>${hooks.length}</span>
    </div>
    ${budgetOverview}
  </div>`;

  if (hooks.length === 0) {
    html += '<div class="context-empty">No plugin prompt hooks contributed to this turn</div>';
    return html;
  }

  // Sort by priority ascending for display (matches run order).
  const sorted = [...hooks].sort((a, b) =>
    (a.priority ?? 0) - (b.priority ?? 0) ||
    (a.pluginId || '').localeCompare(b.pluginId || '') ||
    (a.hookName || '').localeCompare(b.hookName || '')
  );

  html += '<h3 class="context-metrics-heading">Per-Hook Breakdown</h3>';

  for (const h of sorted) {
    const statusBadge = renderPluginHookStatusBadge(h);
    const meta = `${h.pluginId ?? 'unknown'} &middot; priority ${h.priority ?? 0} &middot; ${h.charsUsed ?? 0} chars &middot; ${h.elapsedMs ?? 0}ms`;
    const output = h.output && h.output.length > 0
      ? highlightSearch(h.output)
      : '<span class="context-dim">No output captured</span>';
    html += `
      <div class="context-section${h.output ? ' expanded' : ''}">
        <div class="context-section-header" onclick="this.parentElement.classList.toggle('expanded')">
          <span>${escapeHtml(h.hookName || 'unnamed')} ${statusBadge}</span>
          <span class="context-size-badge">${meta}</span>
          <span class="context-section-toggle">&#9660;</span>
        </div>
        <div class="context-section-content">
          <pre>${output}</pre>
        </div>
      </div>
    `;
  }

  return html;
}

/**
 * Build a status badge for a plugin hook entry. Mirrors the tone of the
 * existing plugin health card — green fired, amber degraded, red failed/skipped.
 */
function renderPluginHookStatusBadge(h) {
  if (h.degraded) {
    return '<span class="context-tag context-tag-warn">failed</span>';
  }
  if (h.budgetSkipped) {
    return '<span class="context-tag context-tag-warn">budget-skipped</span>';
  }
  if (h.truncated) {
    return '<span class="context-tag context-tag-warn">truncated</span>';
  }
  if (!h.output || h.output.length === 0) {
    return '<span class="context-tag context-tag-dim">empty</span>';
  }
  return '<span class="context-tag context-tag-ok">fired</span>';
}

// =============================================================================
// Custom File Management
// =============================================================================

/**
 * Create a new custom file from the filename input.
 */
async function createCustomFile() {
  const input = document.getElementById('custom-filename-input');
  if (!input) {
    showToast('Input not found');
    return;
  }

  let filename = input.value.trim();
  if (!filename) {
    showToast('Please enter a filename');
    return;
  }

  // Add .md extension if not present
  if (!filename.endsWith('.md')) {
    filename = filename + '.md';
  }

  // Validate filename format (single word: letters, numbers, underscores only)
  const baseName = filename.slice(0, -3); // Remove .md
  if (!/^[a-zA-Z0-9_]+$/.test(baseName)) {
    showToast('Invalid filename. Use only letters, numbers, and underscores (no spaces).');
    return;
  }

  try {
    const response = await fetch('/api/settings/custom/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ filename }),
    });

    const result = await response.json();

    if (result.success) {
      showToast(`Created ${result.filename}`);
      // Clear input
      input.value = '';
      // Reload file list
      htmx.trigger('#settings-content', 'load');
      // Navigate to edit the new file
      const editUrl = `/fragments/settings/file/custom/${encodeURIComponent(result.filename)}`;
      setTimeout(() => {
        htmx.ajax('GET', editUrl, { target: '#settings-content', swap: 'innerHTML' });
      }, 100);
    } else {
      showToast(result.error || 'Failed to create file');
    }
  } catch (error) {
    console.error('Failed to create custom file:', error);
    showToast('Failed to create file');
  }
}

/**
 * Upload an identity file (core prompt) to the given directory.
 */
async function uploadIdentityFile(directory) {
  const filenameInput = document.getElementById('upload-filename-input');
  const contentInput = document.getElementById('upload-content-input');
  if (!filenameInput || !contentInput) {
    showToast('Upload form not found');
    return;
  }

  let filename = filenameInput.value.trim();
  if (!filename) {
    showToast('Please enter a file name');
    return;
  }

  // Add .md extension if not present
  if (!filename.endsWith('.md')) {
    filename = filename + '.md';
  }

  const content = contentInput.value.trim();
  if (!content) {
    showToast('Please enter file content');
    return;
  }

  try {
    const response = await fetch('/api/settings/identity/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory, filename, content }),
    });

    const result = await response.json();

    if (result.success) {
      showToast(`Uploaded ${result.filename}`);
      filenameInput.value = '';
      contentInput.value = '';
      // Reload file list for this directory
      htmx.ajax('GET', `/fragments/settings/core-prompts/${directory}`, {
        target: '#settings-content',
        swap: 'innerHTML',
      });
    } else {
      showToast(result.error || 'Failed to upload file');
    }
  } catch (error) {
    console.error('Failed to upload identity file:', error);
    showToast('Failed to upload file');
  }
}

/**
 * Delete a custom file after confirmation.
 */
async function deleteCustomFile(filename) {
  if (!confirm(`Delete "${filename}"? This cannot be undone.`)) {
    return;
  }

  try {
    const response = await fetch(`/api/settings/file/custom/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
      headers: {
        'Accept': 'application/json',
      },
    });

    const result = await response.json();

    if (result.success) {
      showToast(`Deleted ${filename}`);
      // Reload file list
      htmx.ajax('GET', '/fragments/settings/core-prompts/custom', {
        target: '#settings-content',
        swap: 'innerHTML',
      });
    } else {
      showToast(result.error || 'Failed to delete file');
    }
  } catch (error) {
    console.error('Failed to delete custom file:', error);
    showToast('Failed to delete file');
  }
}

// =============================================================================
// Pulse System
// =============================================================================

/**
 * Switch between tabs in a tabbed view.
 * @param {string} section - Section name (e.g., 'pulse', 'memories')
 * @param {string} tab - Tab name (e.g., 'prompts', 'log')
 */
function switchTab(section, tab) {
  // Hide all tab contents for this section
  document.querySelectorAll(`[id^="${section}-"].tab-content`).forEach(el => {
    el.style.display = 'none';
  });

  // Show the selected tab content
  const target = document.getElementById(`${section}-${tab}`);
  if (target) target.style.display = '';

  // Update button active states
  const tabContainer = document.querySelector(`[id^="${section}-tab-"]`)?.parentElement;
  if (tabContainer) {
    tabContainer.querySelectorAll('.settings-tab').forEach(btn => {
      btn.classList.remove('active');
    });
  }
  const activeBtn = document.getElementById(`${section}-tab-${tab}`);
  if (activeBtn) activeBtn.classList.add('active');
}

/**
 * Show/hide the appropriate trigger fields based on trigger type selection.
 */
function updatePulseTriggerFields(triggerType) {
  const fields = {
    scheduled: document.getElementById('pulse-trigger-scheduled'),
    oneshot: document.getElementById('pulse-trigger-oneshot'),
    inactivity: document.getElementById('pulse-trigger-inactivity'),
    webhook: document.getElementById('pulse-trigger-webhook'),
    filesystem: document.getElementById('pulse-trigger-filesystem'),
  };

  for (const [key, el] of Object.entries(fields)) {
    if (el) el.style.display = key === triggerType ? '' : 'none';
  }

  // Desktop browsers often don't open the datetime-local picker when the
  // value is empty. Seed it with a sensible default so the field is
  // immediately editable.
  if (triggerType === 'oneshot') {
    const runAtInput = document.getElementById('pulse-run-at');
    if (runAtInput && !runAtInput.value) {
      const now = new Date();
      now.setMinutes(now.getMinutes() + 30);
      now.setSeconds(0, 0);
      const pad = (n) => String(n).padStart(2, '0');
      runAtInput.value =
        `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    }
  }
}

/**
 * Show/hide the appropriate schedule preset fields.
 */
function updatePulseSchedulePreset(preset) {
  const fields = {
    interval: document.getElementById('pulse-schedule-interval'),
    daily: document.getElementById('pulse-schedule-daily'),
    weekly: document.getElementById('pulse-schedule-weekly'),
    monthly: document.getElementById('pulse-schedule-monthly'),
    advanced: document.getElementById('pulse-schedule-advanced'),
  };

  for (const [key, el] of Object.entries(fields)) {
    if (el) el.style.display = key === preset ? '' : 'none';
  }
}

/**
 * Save a Pulse (create or update).
 * Gathers form data, translates friendly fields, sends JSON to the API.
 */
async function savePulse(event, pulseId) {
  event.preventDefault();
  const btn = document.getElementById('pulse-save-btn');
  const statusEl = document.getElementById('pulse-save-status');
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = 'Saving...';
  if (statusEl) { statusEl.className = 'settings-status visible'; statusEl.textContent = 'Saving...'; }

  try {
    const form = document.getElementById('pulse-editor-form');
    const fd = new FormData(form);
    const body = {};
    for (const [key, value] of fd.entries()) {
      if (key === 'enabled') {
        body[key] = true; // checkbox is only in FormData when checked
        continue;
      }
      if (value === '') {
        body[key] = null;
        continue;
      }
      body[key] = value;
    }

    // Checkbox for enabled: if not in FormData, it was unchecked
    if (!('enabled' in body)) body.enabled = false;

    // Checkbox for inactivity random
    body.inactivityRandom = document.getElementById('pulse-inactivity-random')?.checked || false;

    const url = pulseId ? `/api/pulses/${pulseId}` : '/api/pulses';
    const resp = await fetch(url, {
      method: pulseId ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const contentType = resp.headers.get('content-type') || '';

    if (contentType.includes('text/html')) {
      // Server returned the editor fragment on success
      const html = await resp.text();
      document.getElementById('chat').innerHTML = html;
      // Re-initialize schedule field visibility after DOM replacement
      const triggerType = document.getElementById('pulse-trigger-type')?.value;
      if (triggerType) updatePulseTriggerFields(triggerType);
      const schedulePreset = document.getElementById('pulse-schedule-preset')?.value;
      if (schedulePreset) updatePulseSchedulePreset(schedulePreset);
    } else {
      const data = await resp.json();
      if (statusEl) {
        statusEl.className = 'settings-status visible error';
        statusEl.textContent = data.error || 'Failed to save pulse.';
      }
    }
  } catch (e) {
    if (statusEl) {
      statusEl.className = 'settings-status visible error';
      statusEl.textContent = 'Failed to save: ' + e.message;
    }
  } finally {
    btn.disabled = false;
    btn.textContent = pulseId ? 'Save Changes' : 'Create Pulse';
  }
}

// =============================================================================
// Graph View
// =============================================================================

// The load of graph-view.js under way, joined by every swap that asks for it.
let graphViewLoading = null;

/**
 * Load and initialize the graph view.
 * Loads graph-view.js if needed. A load already under way is joined, never
 * repeated: a second copy of the script would redeclare its top-level
 * bindings and throw.
 */
async function loadGraphView() {
  console.log('[Psycheros] Loading graph view...');

  // Load graph-view.js if not already loaded
  if (typeof initGraph === 'undefined') {
    console.log('[Psycheros] Loading graph-view.js...');
    graphViewLoading ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/js/graph-view.js?v=' + Date.now();
      script.onload = () => {
        console.log('[Psycheros] graph-view.js loaded, initGraph type:', typeof initGraph);
        if (typeof initGraph === 'function') initGraph();
        resolve();
      };
      script.onerror = reject;
      document.head.appendChild(script);
    });
    try {
      await graphViewLoading;
    } catch (err) {
      graphViewLoading = null; // a failed load must not block the next attempt
      throw err;
    }
  } else {
    // Scripts already loaded — re-initialize for the new DOM
    console.log('[Psycheros] Re-initializing graph view...');
    initGraph();
  }
}

// =============================================================================
// Device Bridge — BLE connection manager
// =============================================================================

const NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_TX_CHAR_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // write to device
const NUS_RX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // receive from device

let deviceBridgeBLE = null; // { device, server, txChar, rxChar }
let deviceBridgeWS = null;  // WebSocket

function renderDeviceBridgeStatus() {
  const el = document.getElementById('device-bridge-status');
  if (!el) return;

  const bleConnected = deviceBridgeBLE && deviceBridgeBLE.device.gatt.connected;
  const wsConnected = deviceBridgeWS && deviceBridgeWS.readyState === WebSocket.OPEN;

  const bleDot = bleConnected
    ? '<span style="color:#4caf50;">●</span>'
    : '<span style="color:#999;">●</span>';
  const wsDot = wsConnected
    ? '<span style="color:#4caf50;">●</span>'
    : '<span style="color:#999;">●</span>';

  el.innerHTML = `
    <div style="display:flex;gap:16px;align-items:center;margin-top:8px;">
      <span>${bleDot} Bluetooth ${bleConnected ? 'Connected' : 'Disconnected'}</span>
      <span>${wsDot} Bridge ${wsConnected ? 'Connected' : 'Disconnected'}</span>
    </div>
    ${bleConnected ? `<div style="color:var(--c-fg-muted);margin-top:4px;">${deviceBridgeBLE.device.name}</div>` : ''}
  `;
}

async function connectDeviceBridge() {
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [NUS_SERVICE_UUID] }],
    });

    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(NUS_SERVICE_UUID);
    const txChar = await service.getCharacteristic(NUS_TX_CHAR_UUID);
    const rxChar = await service.getCharacteristic(NUS_RX_CHAR_UUID);

    deviceBridgeBLE = { device, server, txChar, rxChar };

    // Listen for inbound data from the BLE device
    await rxChar.startNotifications();
    rxChar.addEventListener('characteristicvaluechanged', (event) => {
      const value = event.target.value;
      const decoder = new TextDecoder();
      const text = decoder.decode(value);

      // Forward to server via WebSocket
      if (deviceBridgeWS && deviceBridgeWS.readyState === WebSocket.OPEN) {
        deviceBridgeWS.send(JSON.stringify({
          type: 'device_data',
          deviceId: device.id,
          dataType: 'uart',
          data: text,
        }));
      }
    });

    // Listen for disconnect
    device.addEventListener('gattserverdisconnected', () => {
      deviceBridgeBLE = null;
      renderDeviceBridgeStatus();
    });

    renderDeviceBridgeStatus();

    // Connect to the device bridge WebSocket if not already connected
    if (!deviceBridgeWS || deviceBridgeWS.readyState !== WebSocket.OPEN) {
      connectDeviceBridgeWS();
    }
  } catch (err) {
    console.error('[DeviceBridge] BLE connect failed:', err);
    renderDeviceBridgeStatus();
  }
}

function disconnectDeviceBridge() {
  if (deviceBridgeBLE) {
    deviceBridgeBLE.device.gatt.disconnect();
    deviceBridgeBLE = null;
  }
  if (deviceBridgeWS) {
    deviceBridgeWS.close();
    deviceBridgeWS = null;
  }
  renderDeviceBridgeStatus();
}

function connectDeviceBridgeWS() {
  if (deviceBridgeWS) {
    deviceBridgeWS.close();
  }

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  deviceBridgeWS = new WebSocket(`${protocol}//${location.host}/api/device-bridge`);

  deviceBridgeWS.onopen = async () => {
    // Register our connected BLE device with the bridge.
    // Look up the configured device ID from BLE settings so the server-side
    // routing matches what tools expect (e.g. "banglejs-1" not Chrome's UUID).
    if (deviceBridgeBLE) {
      let deviceId = deviceBridgeBLE.device.id;
      let deviceName = deviceBridgeBLE.device.name || 'Unknown BLE Device';
      let deviceType = 'ble';

      try {
        const res = await fetch('/api/ble-settings');
        const settings = await res.json();
        const match = (settings.devices || []).find(d =>
          d.enabled && d.name === deviceName
        );
        if (match) {
          deviceId = match.id;
          deviceType = match.type;
        }
      } catch (e) {
        console.warn('[DeviceBridge] Could not fetch BLE settings for ID lookup:', e);
      }

      deviceBridgeWS.send(JSON.stringify({
        type: 'register',
        devices: [{ id: deviceId, name: deviceName, type: deviceType }],
      }));
    }
    renderDeviceBridgeStatus();
  };

  deviceBridgeWS.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);

      if (msg.type === 'command' && deviceBridgeBLE && deviceBridgeBLE.txChar) {
        // Forward command to BLE device via Nordic UART
        const cmd = msg.command;
        const params = msg.params ? ' ' + JSON.stringify(msg.params) : '';
        const encoder = new TextEncoder();
        deviceBridgeBLE.txChar.writeValue(encoder.encode(cmd + params + '\n'));

        // Send success response back
        deviceBridgeWS.send(JSON.stringify({
          type: 'response',
          requestId: msg.requestId,
          success: true,
        }));

        console.log('[DeviceBridge] Sent command:', cmd);
      }
    } catch (err) {
      console.error('[DeviceBridge] Message handling failed:', err);
      // Try to send error response if we have a requestId
      try {
        const msg = JSON.parse(event.data);
        if (msg.requestId) {
          deviceBridgeWS.send(JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            success: false,
            error: err.message || String(err),
          }));
        }
      } catch {
        // Give up
      }
    }
  };

  deviceBridgeWS.onerror = () => {
    renderDeviceBridgeStatus();
  };

  deviceBridgeWS.onclose = () => {
    renderDeviceBridgeStatus();
  };

  renderDeviceBridgeStatus();
}

globalThis.connectDeviceBridge = connectDeviceBridge;
globalThis.disconnectDeviceBridge = disconnectDeviceBridge;

// =============================================================================
// Global Export
// =============================================================================

// =============================================================================
// Message Editing
// =============================================================================

/**
 * Start inline editing of a message.
 * Replaces message content with a textarea.
 */
function startMessageEdit(messageId) {
  const msgElement = document.querySelector(`[data-message-id="${messageId}"]`);
  if (!msgElement) return;

  // Get original content — use raw markdown from data attribute when available
  let originalContent = '';
  let targetEl;

  // For assistant messages, target .assistant-text to exclude thinking/tool sections
  const assistantText = msgElement.querySelector('.assistant-text');
  if (assistantText) {
    targetEl = assistantText;
    originalContent = assistantText.dataset.rawContent || assistantText.textContent || '';
  } else {
    // For Discord entity messages, target .discord-msg-text (excludes thinking/tool sections)
    // For Discord user messages, .discord-msg-text is also used
    // For regular user messages, target .msg-content
    targetEl = msgElement.querySelector('.discord-msg-text') || msgElement.querySelector('.msg-content');
    if (!targetEl) return;
    // Fallback path: read textContent, but explicitly exclude thinking/tool
    // subtrees so the textarea never contains literal "▼ Thinking" UI text
    // (defense-in-depth for the misroute case where .assistant-text is missing).
    const clone = targetEl.cloneNode(true);
    clone.querySelectorAll('.thinking, .tool').forEach(el => el.remove());
    originalContent = targetEl.dataset.rawContent || clone.textContent || '';
  }

  // Store original content for cancel
  msgElement.dataset.originalContent = originalContent;

  // Hide the content
  targetEl.style.display = 'none';

  // Hide edit button
  const editBtn = msgElement.querySelector('.msg-edit-btn') || msgElement.querySelector('.discord-msg-edit-btn');
  if (editBtn) editBtn.style.display = 'none';

  // Create edit container
  const editContainer = document.createElement('div');
  editContainer.className = 'msg-edit-container';

  // Expand user-message bubble during editing so the textarea has room
  msgElement.classList.add('msg--editing');

  // Create textarea
  const textarea = document.createElement('textarea');
  textarea.className = 'msg-edit-textarea';
  textarea.value = originalContent;
  textarea.rows = Math.min(10, Math.max(3, originalContent.split('\n').length + 1));

  // Create actions
  const actions = document.createElement('div');
  actions.className = 'msg-edit-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn btn--ghost btn--sm';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.onclick = () => cancelMessageEdit(messageId);

  const saveBtn = document.createElement('button');
  saveBtn.className = 'btn btn--primary btn--sm';
  saveBtn.textContent = 'Save';
  saveBtn.onclick = () => saveMessageEdit(messageId);

  actions.appendChild(cancelBtn);
  actions.appendChild(saveBtn);

  editContainer.appendChild(textarea);
  editContainer.appendChild(actions);

  // Insert after content
  targetEl.after(editContainer);

  // Focus textarea
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
}

/**
 * Cancel message edit and restore original content.
 */
function cancelMessageEdit(messageId) {
  const msgElement = document.querySelector(`[data-message-id="${messageId}"]`);
  if (!msgElement) return;

  // Remove edit container
  const editContainer = msgElement.querySelector('.msg-edit-container');
  if (editContainer) editContainer.remove();

  // Show content (could be .assistant-text for assistant or .msg-content/.discord-msg-text for user)
  const assistantText = msgElement.querySelector('.assistant-text');
  if (assistantText) {
    assistantText.style.display = '';
  } else {
    const contentEl = msgElement.querySelector('.msg-content') || msgElement.querySelector('.discord-msg-text');
    if (contentEl) contentEl.style.display = '';
  }

  // Show edit button
  const editBtn = msgElement.querySelector('.msg-edit-btn') || msgElement.querySelector('.discord-msg-edit-btn');
  if (editBtn) editBtn.style.display = '';

  // Restore normal bubble width
  msgElement.classList.remove('msg--editing');

  // Clean up stored content
  delete msgElement.dataset.originalContent;
}

/**
 * Save message edit to server.
 */
async function saveMessageEdit(messageId) {
  const msgElement = document.querySelector(`[data-message-id="${messageId}"]`);
  if (!msgElement) return;

  const textarea = msgElement.querySelector('.msg-edit-textarea');
  if (!textarea) return;
  if (!textarea) return;

  const newContent = textarea.value.trim();
  if (!newContent) {
    showToast('Message content cannot be empty');
    return;
  }

  // Get conversation ID — the live streaming bubble carries its own (a
  // conversation may not have a /c/<id> URL yet), otherwise the same page
  // context every other message action reads. The UUID-shape check this
  // used to apply to the URL segment rejected imported chats — their IDs
  // are whatever their source platform named them, not hex — so no edit
  // there could save.
  const conversationId = msgElement.dataset.conversationId ||
    getCurrentConversationId();

  if (!conversationId) {
    showToast('Cannot determine conversation ID');
    return;
  }

  // Disable save button
  const saveBtn = msgElement.querySelector('.msg-edit-actions .btn--primary');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
  }

  try {
    const response = await fetch(`/api/messages/${messageId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        content: newContent,
        conversationId,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to update message');
    }

    // For Discord messages, update in-place to preserve Discord DOM structure
    const isDiscord = msgElement.closest('.discord-channel-view') !== null;
    if (isDiscord) {
      // Update the text element's content and raw-content attribute
      const textEl = msgElement.querySelector('.discord-msg-text');
      if (textEl) {
        textEl.dataset.rawContent = newContent;
        // Simple formatting: escape HTML, highlight mentions
        textEl.innerHTML = newContent
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/&lt;@(\d+)&gt;/g, '<span class="discord-mention">@$1</span>');
      }
      // Add (edited) indicator if not already present
      if (!msgElement.querySelector('.msg-edited-indicator')) {
        const timeEl = msgElement.querySelector('.discord-msg-time');
        if (timeEl) {
          const edited = document.createElement('span');
          edited.className = 'msg-edited-indicator';
          edited.textContent = '(edited)';
          timeEl.after(edited);
        }
      }
      // Remove edit container and restore display
      cancelMessageEdit(messageId);
    } else {
      // For regular messages, replace the entire message element with updated HTML
      const updatedHtml = await response.text();
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = updatedHtml;
      const newMsgElement = tempDiv.firstElementChild;
      if (newMsgElement) {
        msgElement.replaceWith(newMsgElement);
      }
    }

    showToast('Message updated');
  } catch (error) {
    console.error('Failed to save message edit:', error);
    showToast(error instanceof Error ? error.message : 'Failed to update message');

    // Re-enable save button
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
  }
}

// =============================================================================
// Message management — soft-delete (tombstone) + flag-glitched
// Per plan §9f. Surfaces the trigger paths to the user. Entity has its own
// path via the manage_message tool. Both reach the same DB methods.
// =============================================================================

/**
 * Get the conversation ID from the page context. Used by message-management
 * actions that need it for the API body.
 */
function getCurrentConversationId() {
  // Prefer the URL (canonical): /c/<id>
  const m = window.location.pathname.match(/^\/c\/([^/?#]+)/);
  if (m) return decodeURIComponent(m[1]);
  // Fall back to data attribute on the messages container (set by some views)
  const msgs = document.getElementById('messages');
  return msgs?.dataset.conversationId || null;
}

/**
 * Confirm + soft-delete a message. Re-renders the message as a tombstone via
 * the HTMX-swap response.
 */
async function confirmDeleteMessage(messageId) {
  const reason = window.prompt('Soft-delete this message?\n\nOptional reason (shown in the tombstone notice):');
  if (reason === null) return; // user clicked Cancel

  const conversationId = getCurrentConversationId();
  if (!conversationId) {
    showToast('Cannot determine conversation for message');
    return;
  }

  const msgElement = document.querySelector(`[data-message-id="${messageId}"]`);
  if (!msgElement) {
    showToast('Message element not found');
    return;
  }

  try {
    const res = await fetch(`/api/messages/${messageId}/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId, reason: reason || undefined }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(`Delete failed: ${err.error || res.status}`);
      return;
    }
    const html = await res.text();
    // Replace the message element with the tombstone render
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    const newEl = template.content.firstElementChild;
    if (newEl) msgElement.replaceWith(newEl);
  } catch (err) {
    showToast(`Network error: ${err.message}`);
  }
}

/**
 * Confirm + flag a message as glitched (corrupted). Entity can then repair
 * via the psycheros-repair-glitched-message workspace skill.
 */
async function confirmFlagGlitched(messageId) {
  const reason = window.prompt('Flag this message as corrupted/glitched?\n\nOptional reason (recorded for the repair workflow):');
  if (reason === null) return;

  const conversationId = getCurrentConversationId();
  if (!conversationId) {
    showToast('Cannot determine conversation for message');
    return;
  }

  const msgElement = document.querySelector(`[data-message-id="${messageId}"]`);
  if (!msgElement) {
    showToast('Message element not found');
    return;
  }

  try {
    const res = await fetch(`/api/messages/${messageId}/flag-glitched`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId, reason: reason || undefined }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(`Flag failed: ${err.error || res.status}`);
      return;
    }
    const html = await res.text();
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    const newEl = template.content.firstElementChild;
    if (newEl) msgElement.replaceWith(newEl);
  } catch (err) {
    showToast(`Network error: ${err.message}`);
  }
}

/**
 * Restore a tombstoned message (undo soft-delete). Wired to a "Restore"
 * affordance rendered inside the tombstone notice.
 */
async function restoreDeletedMessage(messageId) {
  const conversationId = getCurrentConversationId();
  if (!conversationId) {
    showToast('Cannot determine conversation for message');
    return;
  }
  const msgElement = document.querySelector(`[data-message-id="${messageId}"]`);
  if (!msgElement) return;

  try {
    const res = await fetch(`/api/messages/${messageId}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(`Restore failed: ${err.error || res.status}`);
      return;
    }
    const html = await res.text();
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    const newEl = template.content.firstElementChild;
    if (newEl) msgElement.replaceWith(newEl);
  } catch (err) {
    showToast(`Network error: ${err.message}`);
  }
}

/**
 * Clear the glitched flag on a message (manual override). Wired to a "Clear
 * flag" affordance rendered inside the glitched notice.
 */
async function clearGlitchedFlag(messageId) {
  const conversationId = getCurrentConversationId();
  if (!conversationId) {
    showToast('Cannot determine conversation for message');
    return;
  }
  const msgElement = document.querySelector(`[data-message-id="${messageId}"]`);
  if (!msgElement) return;

  try {
    const res = await fetch(`/api/messages/${messageId}/clear-glitched`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(`Clear flag failed: ${err.error || res.status}`);
      return;
    }
    const html = await res.text();
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    const newEl = template.content.firstElementChild;
    if (newEl) msgElement.replaceWith(newEl);
  } catch (err) {
    showToast(`Network error: ${err.message}`);
  }
}

/**
 * Create a new significant memory via the API.
 */
async function createSignificantMemory() {
  const titleInput = document.getElementById('significant-title-input');
  const dateInput = document.getElementById('significant-date-input');
  const contentInput = document.getElementById('significant-content-input');
  if (!dateInput || !contentInput) {
    showToast('Form elements not found');
    return;
  }

  const title = titleInput ? titleInput.value.trim() : '';
  const date = dateInput.value.trim();
  if (!date) {
    showToast('Please select a date');
    return;
  }

  const content = contentInput.value.trim();
  if (!content) {
    showToast('Please enter memory content');
    return;
  }

  try {
    const formData = new FormData();
    formData.append('title', title);
    formData.append('date', date);
    formData.append('content', content);

    const response = await fetch('/api/memories/significant/create', {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(text || `HTTP ${response.status}`);
    }

    // The endpoint returns HX-Redirect — reload the significant tab content
    const target = document.getElementById('settings-content');
    if (target) {
      target.innerHTML = '<div style="padding: 16px; color: var(--c-muted);">Loading...</div>';
      const resp = await fetch('/fragments/settings/memories/significant');
      if (resp.ok) {
        target.innerHTML = await resp.text();
      } else {
        target.reload();
      }
    }

    showToast('Significant memory created');
  } catch (error) {
    showToast('Failed to create memory: ' + error.message);
  }
}

async function deleteSignificantMemory(date) {
  if (!confirm('Delete this memory? This cannot be undone.')) {
    return;
  }

  try {
    const response = await fetch(`/api/memories/significant/${encodeURIComponent(date)}`, {
      method: 'DELETE',
      headers: { 'Accept': 'application/json' },
    });

    const result = await response.json();

    showToast(result.success ? 'Memory deleted' : (result.error || 'Failed to delete memory'));
    htmx.ajax('GET', '/fragments/settings/memories/significant', {
      target: '#settings-content',
      swap: 'innerHTML',
    });
  } catch (error) {
    showToast('Failed to delete memory: ' + error.message);
  }
}

// Regenerate a memory from its source material (reroll a corrupted run).
// Two-step confirm on the button — regeneration discards the current
// text (archived to a .bak by the server).
async function rerollMemory(granularity, date) {
  var btn = document.getElementById('memory-reroll-btn');
  if (btn && !btn.dataset.confirming) {
    btn.dataset.confirming = 'true';
    btn.textContent = 'Confirm Regenerate?';
    setTimeout(function () {
      btn.dataset.confirming = '';
      btn.textContent = 'Regenerate';
    }, 3000);
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Regenerating...';
  }
  try {
    var response = await fetch('/api/memories/' + encodeURIComponent(granularity) + '/' + encodeURIComponent(date) + '/reroll', {
      method: 'POST',
      headers: { 'Accept': 'application/json' },
    });
    var result = await response.json();
    if (!result.success) {
      showToast(result.error || 'Regeneration failed', 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Regenerate'; }
      return;
    }
    // One toast: a new one replaces the one showing, so every part of the
    // outcome goes into a single message.
    var summary = 'Memory regenerated — previous version saved as ' + result.bakPath;
    if (result.keptFromElsewhere > 0) {
      summary += '. Kept ' + result.keptFromElsewhere +
        (result.keptFromElsewhere === 1 ? ' bullet' : ' bullets') +
        ' written by another installation or an import';
    }
    var needsWarning = false;
    var unclear = result.ambiguousChatTags ? result.ambiguousChatTags.length : 0;
    if (unclear > 0) {
      summary += '. ' + unclear + ' old label' + (unclear === 1 ? '' : 's') +
        ' fit more than one conversation, so their lines were kept — check the memory';
      needsWarning = true;
    }
    if (result.downstream && result.downstream.exists) {
      summary += '. The ' + result.downstream.granularity + ' memory for ' +
        result.downstream.date + ' still holds the old text — regenerate it too';
      needsWarning = true;
    }
    showToast(summary, needsWarning ? 'warning' : undefined);
    // Reload the editor with the fresh text.
    htmx.ajax(
      'GET',
      '/fragments/settings/memories/' + encodeURIComponent(granularity) + '/' + encodeURIComponent(date),
      { target: '#settings-content', swap: 'innerHTML' }
    );
  } catch (error) {
    showToast('Regeneration failed: ' + error.message, 'error');
    if (btn) { btn.disabled = false; btn.textContent = 'Regenerate'; }
  }
}

function goBack() {
  // Preserve whatever the user was typing before resetting the chat DOM —
  // loadConversationFromUrl restores from storage for the target conversation,
  // and the home-view branch restores the "__new__" draft below.
  saveDraft();
  if (currentConversationId) {
    loadConversationFromUrl(currentConversationId, { silent: true });
  } else {
    const chat = document.getElementById('chat');
    if (chat) {
      chat.innerHTML = `
        <div class="messages" id="messages"><div class="empty-state" id="empty-state"><div class="empty-title">Psycheros</div><p class="empty-text">What's on your mind?</p></div></div>
        ${composerHtml()}`;
      restoreDraft();
    }
  }
}

globalThis.Psycheros = {
  toggleSidebar,
  closeSidebarAfterNav,
  goBack,
  newConversation,
  selectConversation,
  autoResize,
  saveDraft,
  handleKeyDown,
  sendMessage,
  handleAttachment,
  removeAttachment,
  toggleAttachSheet,
  pickAttachment,
  onClipReady,
  duplicateAudioProfile,
  cancelRecording,
  finishRecording,
  retryAudioUnderstanding,
  refreshMicAvailability,
  setClipListener,
  toggleAudioClips,
  setClipVoice,
  toggleClipTool,
  saveAudioRetention,
  purgeAudio,
  reloadAudioTab,
  retryFailedTurn,
  requestStopGeneration,
  stopGeneration,
  requestStopPulseGeneration,
  stopPulseGeneration,
  // Selection mode
  enterSelectionMode,
  exitSelectionMode,
  deleteSelected,
  // Modal
  showDeleteModal,
  closeDeleteModal,
  confirmDelete,
  // Inline edit
  startTitleEdit,
  // Message edit
  startMessageEdit,
  cancelMessageEdit,
  saveMessageEdit,
  // Read-aloud (message speaker button)
  readMessageAloud,
  // Message management (soft-delete + glitch flag — plan §9f)
  confirmDeleteMessage,
  confirmFlagGlitched,
  restoreDeletedMessage,
  clearGlitchedFlag,
  // Tool card image caption toggle
  toggleImageCaption,
  // Context inspector
  toggleContextViewer,
  hideContextViewer,
  searchContext,
  // Custom file management
  createCustomFile,
  deleteCustomFile,
  // Identity file upload
  uploadIdentityFile,
  // Pulse system
  switchTab,
  updatePulseTriggerFields,
  updatePulseSchedulePreset,
  savePulse,
  // Significant memory
  createSignificantMemory,
  deleteSignificantMemory,
  // Memory reroll
  rerollMemory,
  saveImageLibrarySettings,
  verifyImageLibrary,
  purgeUploadFulls,
  // MCP servers (external)
  mcpAddServer,
  mcpEditServer,
  mcpCloseEditor,
  mcpTransportChanged,
  mcpToggleTool,
  mcpTestServer,
  mcpSaveServer,
  mcpToggleServer,
  mcpDeleteServer,
  mcpRefresh,
  // Auto-scroll (for inline scripts in fragments)
  autoScrollReinit: () => AutoScroll.reinit(),
  autoScrollJump: () => AutoScroll.jumpToBottom(),
  // Voice chat
  startVoiceCall,
  openVoiceLanguageMenu,
  closeVoiceLanguageMenu,
  startFluxOverlay,
  toggleActionDrawer,
  closeActionDrawer,
  actionFluxEntry,
  showHeldSkill,
  showHeldSkills,
};

// Plugin manager functions stay global for my HTMX fragments.
function pluginManagerEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function pluginManagerBadge(label, kind) {
  return '<span class="badge ' + kind + '">' + pluginManagerEscape(label) + '</span>';
}

function pluginManagerRecord(label, record) {
  if (!record || Object.keys(record).length === 0) return '';
  const values = Object.entries(record).map(function(entry) {
    return entry[0] + ': ' + entry[1];
  }).join(', ');
  return '<p class="settings-note"><strong>' + pluginManagerEscape(label) + ':</strong> ' + pluginManagerEscape(values) + '</p>';
}

function pluginManagerList(items) {
  if (!items || items.length === 0) return '';
  return '<ul class="settings-note" style="margin-top:var(--sp-2);padding-left:var(--sp-5);">' +
    items.map(function(item) { return '<li>' + pluginManagerEscape(item) + '</li>'; }).join('') +
    '</ul>';
}

function pluginManagerCapabilities(capabilities) {
  if (!capabilities) return 'No browser changes declared';
  const labels = {
    browserScripts: 'Browser behavior',
    browserStyles: 'Browser styling',
    tools: 'Tools',
    promptHooks: 'Prompt context',
    routes: 'Local routes',
  };
  const entries = Object.entries(capabilities).filter(function(entry) {
    return Number(entry[1]) > 0;
  });
  return entries.length
    ? entries.map(function(entry) { return (labels[entry[0]] || entry[0]) + ': ' + entry[1]; }).join(', ')
    : 'No browser changes declared';
}

function pluginManagerSourceLabel(source) {
  if (!source) return 'Unknown source';
  if (source.type === 'git') {
    return 'Git: ' + source.repoUrl + (source.ref ? ' @ ' + source.ref : ' @ default branch');
  }
  return 'Zip: ' + (source.fileName || 'uploaded package');
}

async function pluginManagerJson(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(function() { return {}; });
  if (!response.ok || body.success === false) {
    throw new Error(body.error || 'Plugin manager request failed');
  }
  return body;
}

function renderPluginInstallReview(preview) {
  const target = document.getElementById('plugin-manager-review');
  if (!target) return;
  const manifest = preview.manifest || {};
  const caps = preview.capabilities || {};
  const warnings = preview.warnings || [];
  const existing = preview.existing;
  const pluginId = manifest.id || '';
  const pluralize = function(n, singular) {
    return n + ' ' + singular + (n === 1 ? '' : 's');
  };

  // === Capability-salience translation (Shape A) ===
  // Lead with high-stakes capabilities (prompt hooks shape what the entity
  // thinks; browser scripts can see what you type), then medium, then
  // lower-stakes. Each line is "operational language (technical detail)"
  // so a non-technical operator gets the impact and a technical one gets
  // the count.
  const stakeItems = [];
  if ((caps.promptHooks || 0) > 0) {
    stakeItems.push({
      kind: 'high',
      html: '<strong>shape what the entity thinks each turn</strong> (' +
        pluralize(caps.promptHooks, 'prompt hook') + ')',
    });
  }
  if ((caps.browserScripts || 0) > 0) {
    stakeItems.push({
      kind: 'high',
      html: '<strong>see what you type and modify what you see</strong> in this page (' +
        pluralize(caps.browserScripts, 'browser script') + ')',
    });
  }
  if ((caps.tools || 0) > 0) {
    stakeItems.push({
      kind: 'medium',
      html: 'be called by the entity to take actions (' +
        pluralize(caps.tools, 'tool') + ')',
    });
  }
  if ((caps.routes || 0) > 0) {
    stakeItems.push({
      kind: 'low',
      html: 'be reachable from the browser at <code>/api/plugins/' +
        pluginManagerEscape(pluginId) + '/...</code> (' +
        pluralize(caps.routes, 'route') + ')',
    });
  }
  if ((caps.browserStyles || 0) > 0) {
    stakeItems.push({
      kind: 'low',
      html: 'restyle parts of this page (' +
        pluralize(caps.browserStyles, 'stylesheet') + ')',
    });
  }

  // Reassuring absences — only call out high-stakes things this plugin
  // does NOT do, so the operator knows at a glance when the risk profile
  // is lower than the worst case.
  const absent = [];
  if ((caps.promptHooks || 0) === 0) {
    absent.push('cannot shape what the entity thinks (no prompt hooks)');
  }
  if ((caps.browserScripts || 0) === 0) {
    absent.push('cannot see what you type or modify what you see (no browser scripts)');
  }

  // === Update diff (Shape C) ===
  // Only manifest-declared fields are diffable here. Runtime capabilities
  // (tools/hooks/routes) for the *existing* install aren't available
  // without importing its entrypoint, which is too heavy for inspect.
  // Surface that limit honestly in the diff section.
  let diffHtml = '';
  if (existing) {
    const rows = [];
    rows.push({
      label: 'Version',
      value: '<code>' + pluginManagerEscape(existing.version) + '</code> → <code>' +
        pluginManagerEscape(manifest.version || '?') + '</code>',
    });
    const oldScripts = existing.browserScripts ?? 0;
    const newScripts = caps.browserScripts ?? 0;
    if (oldScripts !== newScripts) {
      const delta = newScripts - oldScripts;
      const sign = delta > 0 ? '+' : '';
      rows.push({
        label: 'Browser scripts',
        value: oldScripts + ' → ' + newScripts + ' <strong>(' + sign + delta + ')</strong>',
      });
    }
    const oldStyles = existing.browserStyles ?? 0;
    const newStyles = caps.browserStyles ?? 0;
    if (oldStyles !== newStyles) {
      const delta = newStyles - oldStyles;
      const sign = delta > 0 ? '+' : '';
      rows.push({
        label: 'Browser styles',
        value: oldStyles + ' → ' + newStyles + ' <strong>(' + sign + delta + ')</strong>',
      });
    }
    const oldDeps = existing.dependencies || {};
    const newDeps = preview.dependencies || {};
    const oldDepKeys = new Set(Object.keys(oldDeps));
    const newDepKeys = new Set(Object.keys(newDeps));
    const added = [...newDepKeys].filter(function(k) { return !oldDepKeys.has(k); });
    const removed = [...oldDepKeys].filter(function(k) { return !newDepKeys.has(k); });
    if (added.length || removed.length) {
      const bits = [];
      if (added.length) bits.push('+' + added.join(', +'));
      if (removed.length) bits.push('-' + removed.join(', -'));
      rows.push({ label: 'Dependencies', value: bits.join(' · ') });
    }
    diffHtml =
      '<div style="margin-top:var(--sp-4);padding-top:var(--sp-3);border-top:1px solid var(--c-border);">' +
      '<p class="settings-note" style="margin-bottom:var(--sp-2);"><strong>Replacing existing install of ' +
      pluginManagerEscape(existing.name) + '.</strong> The current version will be backed up before replace.</p>' +
      '<div class="context-section-grid">' +
      rows.map(function(r) {
        return '<div class="context-metrics-row"><span>' + pluginManagerEscape(r.label) +
          '</span><span>' + r.value + '</span></div>';
      }).join('') +
      '</div>' +
      '<p class="settings-note" style="font-size:var(--font-size-xs);margin-top:var(--sp-2);">' +
      'Manifest-field diff only. To see tool / hook / route changes, compare the plugin source between versions.</p>' +
      '</div>';
  }

  // === Source / metadata (kept but smaller) ===
  const sourceRow = '<p class="settings-note"><strong>Source:</strong> ' +
    pluginManagerEscape(pluginManagerSourceLabel(preview.source)) +
    ' · <strong>Internal ID:</strong> <code>' + pluginManagerEscape(pluginId) + '</code></p>';
  const homepageRow = manifest.homepageUrl
    ? '<p class="settings-note"><strong>Homepage:</strong> <a href="' +
      pluginManagerEscape(manifest.homepageUrl) +
      '" target="_blank" rel="noopener" style="color:var(--c-accent);">' +
      pluginManagerEscape(manifest.homepageUrl) + '</a></p>'
    : '';
  const compatRow = pluginManagerRecord('Compatibility', manifest.compatibility);
  const depsRow = pluginManagerRecord('Dependencies', preview.dependencies);
  const updateRow = manifest.update && Object.keys(manifest.update).length
    ? pluginManagerRecord('Update metadata', manifest.update)
    : '';

  // === Compose ===
  target.innerHTML = '<section class="theme-section" style="margin-bottom:0;">' +
    '<div style="display:flex;justify-content:space-between;gap:var(--sp-3);align-items:flex-start;flex-wrap:wrap;">' +
    '<div><h3 class="theme-section-title">Review ' + pluginManagerEscape(manifest.name || pluginId || 'Plugin') +
    ' <code>' + pluginManagerEscape(manifest.version || 'unknown') + '</code></h3>' +
    '<p class="theme-section-desc">' + pluginManagerEscape(manifest.description || 'A plugin manifest was found and staged for review.') + '</p></div>' +
    '<div style="display:flex;gap:var(--sp-2);flex-wrap:wrap;">' +
    pluginManagerBadge('Restart required', 'badge-primary') +
    (warnings.length ? pluginManagerBadge('Warnings', 'badge-error') : pluginManagerBadge('Ready to install', 'badge-success')) +
    '</div></div>' +

    // Capability summary — the main UX win
    '<div style="margin-top:var(--sp-3);">' +
    '<p class="settings-note" style="margin-bottom:var(--sp-1);"><strong>If installed, this plugin will:</strong></p>' +
    '<ul class="settings-note" style="margin:0 0 var(--sp-3);padding-left:var(--sp-5);">' +
    (stakeItems.length
      ? stakeItems.map(function(item) {
        return '<li>' + item.html + '</li>';
      }).join('')
      : '<li>declare itself but contribute no active capabilities</li>') +
    '</ul>' +
    (absent.length
      ? '<p class="settings-note" style="margin-bottom:var(--sp-1);"><strong>This plugin will not:</strong></p>' +
      '<ul class="settings-note" style="margin:0 0 var(--sp-3);padding-left:var(--sp-5);">' +
      absent.map(function(line) { return '<li>' + pluginManagerEscape(line) + '</li>'; }).join('') +
      '</ul>'
      : '') +
    '</div>' +

    // Update diff (only when replacing)
    diffHtml +

    // Source / metadata
    '<div style="margin-top:var(--sp-4);padding-top:var(--sp-3);border-top:1px solid var(--c-border);">' +
    sourceRow +
    homepageRow +
    compatRow +
    depsRow +
    updateRow +
    (warnings.length ? pluginManagerList(warnings) : '') +
    '</div>' +

    '<p class="settings-note" style="margin-top:var(--sp-3);">Plugins are trusted local code with full access to the entity\'s identity, memory, vault, and network. Only install if you have vetted the source.</p>' +
    '<div style="display:flex;gap:var(--sp-2);flex-wrap:wrap;margin-top:var(--sp-3);">' +
    '<button type="button" class="btn btn--primary" data-draft-id="' + pluginManagerEscape(preview.draftId) + '" onclick="installPluginDraft(this.dataset.draftId)">Install</button>' +
    '<button type="button" class="btn btn--ghost" onclick="document.getElementById(\'plugin-manager-review\').style.display=\'none\'">Cancel</button>' +
    '</div></section>';
  target.style.display = 'block';
}

// =============================================================================
// MCP Servers — the entity as a client of external MCP servers
// (Settings > Plugins > MCP Servers section). docs/design/mcp-servers.md
// =============================================================================

var mcpDraft = null;
var mcpDiscovered = null;

function mcpEscape(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function mcpFetchList() {
  const resp = await fetch('/api/mcp-servers');
  return await resp.json();
}

// "Name: value", one per line — the headers box and the env box.
function mcpParsePairs(el) {
  var pairs = {};
  (el.value || '').split('\n').forEach(function (line) {
    var i = line.indexOf(':');
    if (i > 0) {
      var k = line.slice(0, i).trim();
      var v = line.slice(i + 1).trim();
      if (k && v) pairs[k] = v;
    }
  });
  return pairs;
}

function mcpBuildConfigFromForm() {
  var id = (document.getElementById('mcp-f-id').value || '').trim();
  var name = (document.getElementById('mcp-f-name').value || '').trim();
  var type = document.getElementById('mcp-f-type').value;
  var transport;
  if (type === 'http') {
    transport = { type: 'http', url: (document.getElementById('mcp-f-url').value || '').trim(), headers: mcpParsePairs(document.getElementById('mcp-f-headers')) };
  } else {
    var parts = (document.getElementById('mcp-f-command').value || '').trim().split(/\s+/);
    transport = { type: 'stdio', command: parts[0] || '', args: parts.slice(1), env: mcpParsePairs(document.getElementById('mcp-f-env')) };
  }
  return {
    id: id,
    name: name || id,
    enabled: mcpDraft ? mcpDraft.enabled !== false : true,
    transport: transport,
    tools: (mcpDraft && mcpDraft.tools) || {},
  };
}

function mcpRenderEditor() {
  var box = document.getElementById('mcp-editor');
  if (!box || !mcpDraft) return;
  var t = mcpDraft.transport || { type: 'stdio', command: '' };
  var isHttp = t.type === 'http';
  var argsStr = t.type === 'stdio' ? [t.command].concat(t.args || []).join(' ') : '';
  var envStr = t.type === 'stdio'
    ? Object.entries(t.env || {}).map(function (e) { return e[0] + ': ' + e[1]; }).join('\n')
    : '';
  var headersStr = t.type === 'http'
    ? Object.entries(t.headers || {}).map(function (e) { return e[0] + ': ' + e[1]; }).join('\n')
    : '';
  box.innerHTML =
    '<div class="lovense-toy-card" style="display:block;">' +
    '<div class="llm-fields">' +
    '<div class="llm-field"><label>Name</label><input type="text" id="mcp-f-name" class="input-field llm-input" value="' + mcpEscape(mcpDraft.name) + '" placeholder="e.g. The Village"></div>' +
    '<div class="llm-field"><label>Id (tool namespace: mcp_&lt;id&gt;_tool)</label><input type="text" id="mcp-f-id" class="input-field llm-input" value="' + mcpEscape(mcpDraft.id) + '" placeholder="village" ' + (mcpDiscovered ? '' : '') + '></div>' +
    '<div class="llm-field"><label>Transport</label><select id="mcp-f-type" class="input-field llm-input" onchange="Psycheros.mcpTransportChanged()">' +
    '<option value="stdio"' + (isHttp ? '' : ' selected') + '>Local process (stdio)</option>' +
    '<option value="http"' + (isHttp ? ' selected' : '') + '>Remote server (HTTP)</option></select></div>' +
    '<div class="llm-field" id="mcp-f-stdio-wrap" style="' + (isHttp ? 'display:none;' : '') + '"><label>Launch command (with arguments)</label>' +
    '<input type="text" id="mcp-f-command" class="input-field llm-input" value="' + mcpEscape(argsStr) + '" placeholder="deno run -A village-server.ts"></div>' +
    '<div class="llm-field" id="mcp-f-env-wrap" style="' + (isHttp ? 'display:none;' : '') + '"><label>Environment variables (one per line, <code>NAME: value</code>)</label>' +
    '<textarea id="mcp-f-env" class="settings-textarea" rows="2" style="font-family:monospace;">' + mcpEscape(envStr) + '</textarea></div>' +
    '<div class="llm-field" id="mcp-f-http-wrap" style="' + (isHttp ? '' : 'display:none;') + '"><label>URL</label>' +
    '<input type="text" id="mcp-f-url" class="input-field llm-input" value="' + mcpEscape(t.url || '') + '" placeholder="https://village.example.com/mcp"></div>' +
    '<div class="llm-field" id="mcp-f-headers-wrap" style="' + (isHttp ? '' : 'display:none;') + '"><label>Headers (one per line, <code>Key: value</code>)</label>' +
    '<textarea id="mcp-f-headers" class="settings-textarea" rows="2" style="font-family:monospace;">' + mcpEscape(headersStr) + '</textarea></div>' +
    '</div>' +
    '<div style="display:flex;gap:var(--sp-2);margin-top:var(--sp-3);flex-wrap:wrap;">' +
    '<button type="button" class="btn btn--ghost" onclick="Psycheros.mcpTestServer()">Connect &amp; Browse</button>' +
    '<button type="button" class="btn btn--primary" onclick="Psycheros.mcpSaveServer()">Save</button>' +
    '<button type="button" class="btn btn--ghost" onclick="Psycheros.mcpCloseEditor()">Cancel</button>' +
    '</div>' +
    '<div id="mcp-discovery" style="margin-top:var(--sp-3);"></div>' +
    '</div>';
  box.style.display = 'block';
}

function mcpTransportChanged() {
  var type = document.getElementById('mcp-f-type').value;
  document.getElementById('mcp-f-stdio-wrap').style.display = type === 'stdio' ? '' : 'none';
  document.getElementById('mcp-f-env-wrap').style.display = type === 'stdio' ? '' : 'none';
  document.getElementById('mcp-f-http-wrap').style.display = type === 'http' ? '' : 'none';
  document.getElementById('mcp-f-headers-wrap').style.display = type === 'http' ? '' : 'none';
}

function mcpAddServer() {
  mcpDraft = { id: '', name: '', enabled: true, transport: { type: 'stdio', command: '' }, tools: {} };
  mcpDiscovered = null;
  mcpRenderEditor();
  document.getElementById('mcp-editor').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function mcpEditServer(id) {
  try {
    var data = await mcpFetchList();
    var s = (data.servers || []).find(function (x) { return x.id === id; });
    if (!s) return;
    mcpDraft = JSON.parse(JSON.stringify(s));
    mcpDiscovered = null;
    mcpRenderEditor();
    document.getElementById('mcp-editor').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    showToast('Failed to load server: ' + e.message, 'error');
  }
}

function mcpCloseEditor() {
  mcpDraft = null;
  mcpDiscovered = null;
  var box = document.getElementById('mcp-editor');
  if (box) { box.style.display = 'none'; box.innerHTML = ''; }
}

function mcpRenderDiscovery() {
  var box = document.getElementById('mcp-discovery');
  if (!box || !mcpDiscovered) return;
  if (!mcpDiscovered.ok) {
    box.innerHTML = '<p class="settings-note" style="color:var(--c-error);">Connection failed: ' + mcpEscape(mcpDiscovered.error) + '</p>';
    return;
  }
  var tools = (mcpDiscovered.tools || []).map(function (t) {
    var on = mcpDraft.tools && mcpDraft.tools[t.name] === true;
    return '<label style="display:flex;gap:var(--sp-2);align-items:flex-start;margin-bottom:var(--sp-1);">' +
      '<input type="checkbox" ' + (on ? 'checked' : '') + ' onchange="Psycheros.mcpToggleTool(\'' + mcpEscape(t.name) + '\', this.checked)">' +
      '<span><code>' + mcpEscape(t.name) + '</code>' + (t.description ? ' — ' + mcpEscape(t.description) : '') + '</span></label>';
  }).join('');
  var resources = (mcpDiscovered.resources || []).map(function (r) {
    return '<li>' + mcpEscape(r.name) + ' <code style="font-size:var(--font-size-xs);">' + mcpEscape(r.uri) + '</code></li>';
  }).join('');
  var prompts = (mcpDiscovered.prompts || []).map(function (p) {
    return '<li><code>' + mcpEscape(p.name) + '</code>' + (p.description ? ' — ' + mcpEscape(p.description) : '') + '</li>';
  }).join('');
  box.innerHTML =
    '<p class="settings-note" style="color:var(--c-success);">Connected — found ' +
    (mcpDiscovered.tools || []).length + ' tool(s), ' +
    (mcpDiscovered.resources || []).length + ' resource(s), ' +
    (mcpDiscovered.prompts || []).length + ' prompt(s). Tools are OFF until checked:</p>' +
    (tools || '<p class="settings-note">No tools.</p>') +
    (resources ? '<p class="settings-note" style="margin-top:var(--sp-2);">Resources (via the mcp_resources tool):</p><ul style="font-size:var(--font-size-xs);">' + resources + '</ul>' : '') +
    (prompts ? '<p class="settings-note" style="margin-top:var(--sp-2);">Prompts (via the mcp_prompts tool):</p><ul style="font-size:var(--font-size-xs);">' + prompts + '</ul>' : '');
}

function mcpToggleTool(toolName, on) {
  if (!mcpDraft) return;
  mcpDraft.tools = mcpDraft.tools || {};
  mcpDraft.tools[toolName] = on;
}

async function mcpTestServer() {
  if (!mcpDraft) return;
  var cfg = mcpBuildConfigFromForm();
  if (!cfg.id) { showToast('Give the server an id first.', 'warning'); return; }
  if (cfg.transport.type === 'stdio' && !cfg.transport.command) { showToast('Add a launch command.', 'warning'); return; }
  if (cfg.transport.type === 'http' && !cfg.transport.url) { showToast('Add a URL.', 'warning'); return; }
  mcpDraft = cfg;
  var box = document.getElementById('mcp-discovery');
  if (box) box.innerHTML = '<p class="settings-note">Connecting…</p>';
  try {
    var resp = await fetch('/api/mcp-servers/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ server: cfg }),
    });
    mcpDiscovered = await resp.json();
    mcpRenderDiscovery();
  } catch (e) {
    if (box) box.innerHTML = '<p class="settings-note" style="color:var(--c-error);">Test failed: ' + mcpEscape(e.message) + '</p>';
  }
}

async function mcpSaveServer() {
  if (!mcpDraft) return;
  var cfg = mcpBuildConfigFromForm();
  if (!cfg.id) { showToast('Give the server an id first.', 'warning'); return; }
  try {
    var data = await mcpFetchList();
    var servers = data.servers || [];
    var idx = servers.findIndex(function (s) { return s.id === cfg.id; });
    if (idx >= 0) servers[idx] = cfg;
    else servers.push(cfg);
    var resp = await fetch('/api/mcp-servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ servers: servers }),
    });
    var result = await resp.json();
    if (!result.success) { showToast(result.error || 'Save failed', 'error'); return; }
    mcpCloseEditor();
    showToast('MCP server saved');
    htmx.ajax('GET', '/fragments/settings/plugins/mcp', { target: '#settings-content', swap: 'innerHTML' });
  } catch (e) {
    showToast('Save failed: ' + e.message, 'error');
  }
}

async function mcpToggleServer(id, enabled) {
  try {
    var data = await mcpFetchList();
    var servers = data.servers || [];
    var s = servers.find(function (x) { return x.id === id; });
    if (!s) return;
    s.enabled = enabled;
    var resp = await fetch('/api/mcp-servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ servers: servers }),
    });
    var result = await resp.json();
    if (!result.success) { showToast(result.error || 'Failed', 'error'); }
    htmx.ajax('GET', '/fragments/settings/plugins/mcp', { target: '#settings-content', swap: 'innerHTML' });
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

async function mcpDeleteServer(id) {
  if (!confirm('Remove this MCP server? Its tools disappear from the entity.')) return;
  try {
    var data = await mcpFetchList();
    var servers = (data.servers || []).filter(function (s) { return s.id !== id; });
    var resp = await fetch('/api/mcp-servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ servers: servers }),
    });
    var result = await resp.json();
    if (!result.success) { showToast(result.error || 'Failed', 'error'); }
    htmx.ajax('GET', '/fragments/settings/plugins/mcp', { target: '#settings-content', swap: 'innerHTML' });
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

// Reconnect — drops the server's session and opens a fresh one with the saved settings.
async function mcpRefresh(id) {
  try {
    var resp = await fetch('/api/mcp-servers/reconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id }),
    });
    var result = await resp.json();
    if (!result.success) { showToast(result.error || 'Refresh failed', 'error'); return; }
    if (!result.connected) { showToast('Could not connect: ' + (result.error || 'unknown reason'), 'error'); }
    htmx.ajax('GET', '/fragments/settings/plugins/mcp', { target: '#settings-content', swap: 'innerHTML' });
  } catch (e) {
    showToast('Refresh failed: ' + e.message, 'error');
  }
}

async function inspectPluginZip(event) {
  event.preventDefault();
  const input = document.getElementById('plugin-zip-input');
  const button = event.submitter;
  const file = input && input.files ? input.files[0] : null;
  if (!file) {
    showToast('Select a plugin zip file to inspect');
    return;
  }
  const originalText = button ? button.textContent : '';
  if (button) {
    button.disabled = true;
    button.textContent = 'Inspecting...';
  }
  try {
    const formData = new FormData();
    formData.append('plugin', file);
    const result = await pluginManagerJson('/api/plugin-manager/inspect-zip', {
      method: 'POST',
      body: formData,
    });
    renderPluginInstallReview(result.preview);
  } catch (error) {
    showToast(error.message || 'Could not inspect that plugin zip');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

async function inspectPluginGit(event) {
  event.preventDefault();
  const repoUrl = document.getElementById('plugin-git-url')?.value || '';
  const ref = document.getElementById('plugin-git-ref')?.value || '';
  const button = event.submitter;
  const originalText = button ? button.textContent : '';
  if (button) {
    button.disabled = true;
    button.textContent = 'Inspecting...';
  }
  try {
    const result = await pluginManagerJson('/api/plugin-manager/inspect-git', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoUrl, ref }),
    });
    renderPluginInstallReview(result.preview);
  } catch (error) {
    showToast(error.message || 'Could not inspect that plugin repository');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

function refreshPluginSettings() {
  if (globalThis.htmx) {
    htmx.ajax('GET', '/fragments/settings/plugins/mcp', { target: '#settings-content', swap: 'innerHTML' });
    return;
  }
  fetch('/fragments/settings/plugins').then(function(response) {
    return response.text();
  }).then(function(html) {
    const chat = document.getElementById('chat');
    if (chat) chat.innerHTML = html;
  });
}

async function installPluginDraft(draftId) {
  try {
    await pluginManagerJson('/api/plugin-manager/install-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draftId }),
    });
    showToast('Plugin installed. Restart Psycheros before the change takes effect.');
    refreshPluginSettings();
  } catch (error) {
    showToast(error.message || 'Could not install that plugin');
  }
}

async function removePlugin(id) {
  if (!id) return;
  if (!confirm('Remove this plugin? Its code and state will be moved to plugin-backups. Plugin secrets remain available for reinstall until removed manually.')) {
    return;
  }
  try {
    await pluginManagerJson('/api/plugin-manager/plugins/' + encodeURIComponent(id), {
      method: 'DELETE',
    });
    showToast('Plugin removed. Restart Psycheros before the change takes effect.');
    refreshPluginSettings();
  } catch (error) {
    showToast(error.message || 'Could not remove that plugin');
  }
}

globalThis.inspectPluginZip = inspectPluginZip;
globalThis.inspectPluginGit = inspectPluginGit;
globalThis.installPluginDraft = installPluginDraft;
globalThis.removePlugin = removePlugin;

// =============================================================================
// Plugin Health card + per-plugin Recent Activity panel
// =============================================================================
// These load lazily after the Plugins Settings fragment swaps in. Health is
// fetched once per page render; per-plugin activity is fetched on first
// expand. No polling — refresh happens by reloading the page.

const PLUGIN_ACTIVITY_STATE = {
  // pluginId -> { filter: 'all'|'warn'|'error', lastEvents: [...] }
};

async function loadPluginHealth() {
  const target = document.getElementById('plugin-health-card');
  if (!target) return;
  let body;
  try {
    body = await pluginManagerJson('/api/plugin-manager/health');
  } catch (error) {
    target.innerHTML = '<p class="settings-note">Could not load plugin health: ' +
      pluginManagerEscape(error.message || 'unknown error') + '</p>';
    return;
  }
  const counts = body.counts || {};
  const budget = body.lastBudget;
  const denied = body.deniedEnvVars || [];

  const countRow = function(label, n, badgeKind) {
    if (!n) return '';
    return '<span style="display:inline-flex;align-items:center;gap:var(--sp-1);margin-right:var(--sp-3);">' +
      pluginManagerBadge(String(n), badgeKind) +
      '<span style="color:var(--c-fg-muted);">' + pluginManagerEscape(label) + '</span></span>';
  };

  let budgetHtml = '';
  if (budget && typeof budget.cap === 'number') {
    const pct = budget.cap > 0 ? Math.min(100, Math.round((budget.used / budget.cap) * 100)) : 0;
    const meterColor = pct >= 90 ? 'var(--c-error)' : (pct >= 70 ? 'var(--c-warning)' : 'var(--c-accent)');
    budgetHtml =
      '<div class="context-utilization" style="margin-top:var(--sp-3);">' +
        '<div class="context-utilization-label">Plugin context budget (last turn)</div>' +
        '<div class="context-utilization-bar"><div class="context-utilization-fill" style="width:' + pct + '%;background:' + meterColor + ';"></div></div>' +
        '<div class="context-utilization-pct">' + pct + '% &mdash; ' +
          budget.used.toLocaleString() + ' / ' + budget.cap.toLocaleString() + ' chars</div>' +
      '</div>';
  }

  let deniedHtml = '';
  if (denied.length) {
    deniedHtml = '<p class="settings-note" style="margin-top:var(--sp-3);"><strong>Refused env vars:</strong> ' +
      pluginManagerEscape(denied.map(function(d) { return d.pluginId + ' (' + d.names.join(', ') + ')'; }).join('; ')) +
      '</p>';
  }

  if (counts.total === 0) {
    target.innerHTML = '<p class="settings-note">No plugins installed.</p>';
    return;
  }

  target.innerHTML =
    '<div>' +
      countRow('Active', counts.active, 'badge-success') +
      countRow('Degraded', counts.degraded, 'badge-error') +
      countRow('Pending restart', counts.pendingRestart, 'badge-primary') +
      countRow('Disabled', counts.disabled, 'badge-muted') +
      '<span style="color:var(--c-fg-muted);">of ' + counts.total + ' total</span>' +
    '</div>' +
    budgetHtml +
    deniedHtml;
}

function loadPluginVettingGuide() {
  // Retained as a no-op — the vetting guide moved to the User Guide at
  // site/src/content/docs/psycheros/user-guide.md and is linked from the
  // safety banner at the top of this page. This function is kept so the
  // afterSwap lifecycle hook below doesn't need to know whether client-side
  // vetting content exists; remove freely if the lifecycle hook is
  // simplified later.
}

async function togglePluginActivity(pluginId, button) {
  const container = document.getElementById('plugin-activity-' + pluginId);
  if (!container) return;
  const isExpanded = container.style.display !== 'none';
  if (isExpanded) {
    container.style.display = 'none';
    if (button) button.textContent = 'Show recent activity';
    return;
  }
  container.style.display = 'block';
  if (button) button.textContent = 'Hide recent activity';
  // Lazy-load on first expand; afterwards the cached render stays until
  // the user collapses/re-expands (then we re-fetch).
  if (!PLUGIN_ACTIVITY_STATE[pluginId]) {
    PLUGIN_ACTIVITY_STATE[pluginId] = { filter: 'warn' };
  }
  await loadPluginEvents(pluginId, container, PLUGIN_ACTIVITY_STATE[pluginId].filter);
}

async function loadPluginEvents(pluginId, container, filter) {
  const state = PLUGIN_ACTIVITY_STATE[pluginId] || (PLUGIN_ACTIVITY_STATE[pluginId] = { filter: 'warn' });
  state.filter = filter || 'warn';
  container.innerHTML = '<p class="settings-note">Loading…</p>';
  let body;
  try {
    body = await pluginManagerJson('/api/plugin-manager/plugins/' + encodeURIComponent(pluginId) + '/events?limit=200');
  } catch (error) {
    container.innerHTML = '<p class="settings-note">Could not load activity: ' +
      pluginManagerEscape(error.message || 'unknown error') + '</p>';
    return;
  }
  renderPluginActivity(pluginId, container, body.events || [], body.logPath || '', state.filter);
}

function renderPluginActivity(pluginId, container, events, logPath, filter) {
  const filtered = events.filter(function(e) {
    if (filter === 'all') return true;
    if (filter === 'warn') return e.level === 'warn' || e.level === 'error';
    if (filter === 'error') return e.level === 'error';
    return true;
  }).slice(-200).reverse(); // newest first

  const levelKind = function(level) {
    if (level === 'error') return 'badge-error';
    if (level === 'warn') return 'badge-primary';
    return 'badge-muted';
  };

  const eventRows = filtered.length
    ? filtered.map(function(e) {
        const ts = e.timestamp ? e.timestamp.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '';
        return '<div class="context-metrics-row" style="gap:var(--sp-2);align-items:flex-start;">' +
          '<code style="font-size:var(--font-size-xs);color:var(--c-fg-muted);white-space:nowrap;">' + pluginManagerEscape(ts) + '</code>' +
          pluginManagerBadge(e.level || '?', levelKind(e.level)) +
          '<code style="font-size:var(--font-size-xs);color:var(--c-fg-muted);">' + pluginManagerEscape(e.category) + '</code>' +
          '<span style="flex:1;word-break:break-word;">' + pluginManagerEscape(e.message || '') + '</span>' +
        '</div>';
      }).join('')
    : '<p class="settings-note">No events at this filter level.</p>';

  const filterOptions = ['warn', 'all', 'error'].map(function(value) {
    const labels = { warn: 'WARN+', all: 'All levels', error: 'ERROR only' };
    const selected = filter === value ? ' selected' : '';
    return '<option value="' + value + '"' + selected + '>' + labels[value] + '</option>';
  }).join('');

  container.innerHTML =
    '<div style="display:flex;justify-content:space-between;gap:var(--sp-2);flex-wrap:wrap;align-items:center;margin-bottom:var(--sp-2);">' +
      '<div style="display:flex;gap:var(--sp-2);align-items:center;">' +
        '<label style="font-size:var(--font-size-xs);color:var(--c-fg-muted);">Filter</label>' +
        '<select class="input-field" style="width:auto;padding:var(--sp-1);" onchange="setPluginActivityFilter(\'' +
          pluginManagerEscape(pluginId).replace(/'/g, "\\'") + '\', this.value)">' + filterOptions + '</select>' +
      '</div>' +
      '<div style="display:flex;gap:var(--sp-2);">' +
        '<button type="button" class="btn btn--ghost btn--sm" onclick="copyPluginEvents(\'' +
          pluginManagerEscape(pluginId).replace(/'/g, "\\'") + '\')">Copy</button>' +
        '<a class="btn btn--ghost btn--sm" href="/api/plugin-manager/plugins/' + encodeURIComponent(pluginId) + '/log" target="_blank" rel="noopener">Download log</a>' +
      '</div>' +
    '</div>' +
    '<p class="settings-note" style="font-size:var(--font-size-xs);">File on disk: <code>' + pluginManagerEscape(logPath) + '</code></p>' +
    '<div class="context-section-grid">' + eventRows + '</div>';
}

function setPluginActivityFilter(pluginId, filter) {
  const container = document.getElementById('plugin-activity-' + pluginId);
  if (!container) return;
  loadPluginEvents(pluginId, container, filter);
}

async function copyPluginEvents(pluginId) {
  let body;
  try {
    body = await pluginManagerJson('/api/plugin-manager/plugins/' + encodeURIComponent(pluginId) + '/events?limit=200');
  } catch (error) {
    showToast(error.message || 'Could not load events');
    return;
  }
  // Render to the same one-line-per-event text format the file uses, so a
  // paste into a support chat looks identical to downloading the file.
  const text = (body.events || []).map(function(e) {
    const ts = e.timestamp || '';
    const level = (e.level || '').toUpperCase();
    const cat = e.category || '';
    const details = e.details && Object.keys(e.details).length ? ' ' + JSON.stringify(e.details) : '';
    return '[' + ts + '] [' + level + '] [' + cat + '] ' + (e.message || '') + details;
  }).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied ' + (body.events || []).length + ' events');
  } catch {
    showToast('Clipboard blocked — use Download log instead');
  }
}

// =============================================================================
// Plugin updater — manual check + apply, no scheduler yet (v1.1 will add a
// daily task; for now operators click "Check for updates" per plugin).
// =============================================================================

async function checkPluginUpdate(pluginId, button) {
  const target = document.getElementById('plugin-update-result-' + pluginId);
  if (!target) return;
  const originalText = button ? button.textContent : '';
  if (button) {
    button.disabled = true;
    button.textContent = 'Checking…';
  }
  target.innerHTML = '<p class="settings-note">Checking GitHub for newer tags…</p>';
  try {
    const body = await pluginManagerJson(
      '/api/plugin-manager/plugins/' + encodeURIComponent(pluginId) + '/check-update',
      { method: 'POST' },
    );
    renderPluginUpdateResult(pluginId, target, body.result || {});
  } catch (error) {
    target.innerHTML = '<p class="settings-note">Update check failed: ' +
      pluginManagerEscape(error.message || 'unknown error') + '</p>';
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

function renderPluginUpdateResult(pluginId, target, result) {
  // Failures come back with a `reason` field — render those distinctly so
  // the operator can tell "no update available" from "check didn't run."
  if (result.reason) {
    const reasonLabel = {
      'not-configured': 'Update check not configured',
      'unsupported-host': 'Unsupported repository host',
      'network': 'Network error',
      'rate-limited': 'Rate-limited by GitHub',
      'no-valid-tags': 'No version tags found',
    }[result.reason] || 'Update check failed';
    target.innerHTML =
      '<p class="settings-note"><strong>' + pluginManagerEscape(reasonLabel) +
      ':</strong> ' + pluginManagerEscape(result.message || '') + '</p>';
    return;
  }
  if (!result.updateAvailable) {
    target.innerHTML =
      '<p class="settings-note">Up to date at <code>' +
      pluginManagerEscape(result.currentVersion || '?') + '</code>' +
      (result.latestVersion ? ' (latest tag: <code>' + pluginManagerEscape(result.latestVersion) + '</code>)' : '') +
      '.</p>';
    return;
  }
  // Update available — render the apply button inline. The tag + repoUrl
  // travel through data-attrs on the button so applyPluginUpdate has what
  // it needs without re-checking.
  target.innerHTML =
    '<div style="display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap;">' +
      pluginManagerBadge('Update available', 'badge-primary') +
      '<span class="settings-note" style="margin:0;">' +
        '<code>' + pluginManagerEscape(result.currentVersion || '?') + '</code> → <code>' +
        pluginManagerEscape(result.latestVersion || '?') + '</code>' +
      '</span>' +
      '<button type="button" class="btn btn--primary btn--sm"' +
        ' data-plugin-id="' + pluginManagerEscape(pluginId) + '"' +
        ' data-tag="' + pluginManagerEscape(result.latestTag || '') + '"' +
        ' data-repo-url="' + pluginManagerEscape(result.repoUrl || '') + '"' +
        ' onclick="applyPluginUpdate(this.dataset.pluginId, this.dataset.tag, this.dataset.repoUrl, this)">' +
        'Update to ' + pluginManagerEscape(result.latestVersion || 'latest') +
      '</button>' +
    '</div>';
}

async function applyPluginUpdate(pluginId, tag, repoUrl, button) {
  if (!confirm('Apply update to ' + pluginId + ' at tag ' + tag + '?\n\nThe current install will be backed up. Psycheros will need a restart for the new version to load.')) {
    return;
  }
  const originalText = button ? button.textContent : '';
  if (button) {
    button.disabled = true;
    button.textContent = 'Applying…';
  }
  try {
    await pluginManagerJson(
      '/api/plugin-manager/plugins/' + encodeURIComponent(pluginId) + '/update',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag, repoUrl }),
      },
    );
    showToast('Plugin updated. Restart Psycheros for the new version to take effect.');
    refreshPluginSettings();
  } catch (error) {
    showToast(error.message || 'Update failed');
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

globalThis.togglePluginActivity = togglePluginActivity;
globalThis.setPluginActivityFilter = setPluginActivityFilter;
globalThis.copyPluginEvents = copyPluginEvents;
globalThis.checkPluginUpdate = checkPluginUpdate;
globalThis.applyPluginUpdate = applyPluginUpdate;

/**
 * Navigate to a plugin's owned settings page. Used by the "Configure" button
 * on plugin rows. Triggers an HTMX swap into #chat, same as any other
 * settings fragment navigation.
 */
function openPluginSettings(pluginId) {
  if (!pluginId) return;
  htmx.ajax('GET', `/fragments/settings/plugins/${encodeURIComponent(pluginId)}`, {
    target: '#chat',
    swap: 'innerHTML',
  });
}
globalThis.openPluginSettings = openPluginSettings;

// Auto-load the health card and vetting guide whenever the Plugins Settings
// fragment is in the DOM. Re-runs on every HTMX swap of #chat (settings nav,
// sidebar, etc.) — loadPluginHealth/loadPluginVettingGuide early-return when
// their targets aren't present, so this is cheap when the user is elsewhere.
function initPluginsSettingsLifecycle() {
  loadPluginHealth();
  loadPluginVettingGuide();
}
initPluginsSettingsLifecycle();
document.body.addEventListener('htmx:afterSwap', function(e) {
  if (e.detail.target && e.detail.target.id === 'chat') {
    initPluginsSettingsLifecycle();
  }
});

// Show voice call button only inside an open conversation — voice needs a
// conversationId, and the button has no business on settings or other
// non-chat views. `#messages` is the conversation-view signal: it only
// exists when renderChatView() has been swapped into #chat.
// =============================================================================
// Action drawer + state sub-bar (docs/design/action-drawer.md).
// One refresh: subsystem states → sub-bar segments and
// drawer entry visibility. Succeeds updateFluxButtonVisibility and
// updateVoiceCallButtonVisibility; runs on load, on afterSwap, after drawer
// actions, and on a light interval.
// =============================================================================

var actionState = {
  flux: { enabled: false, state: 'stopped', hostConversationId: null },
  voice: { enabled: false },
  workspace: { active: 0, needsInput: false, stalled: false, finished: null },
  skills: [],
  llm: { profiles: [], activeProfileId: null },
};

function inConversationView() {
  return document.getElementById('messages') !== null;
}

async function refreshActionState() {
  var inConv = inConversationView();
  var fetches = [
    fetch('/api/flux/status').then(function(r) { return r.json(); }),
    fetch('/api/voice/status').then(function(r) { return r.json(); }),
    fetch('/api/workspace/status').then(function(r) { return r.json(); }),
  ];
  // Held skills are per-conversation (the sub-bar is the catch-all state
  // chip space).
  if (currentConversationId) {
    fetches.push(
      fetch('/api/skills/held?conversationId=' + encodeURIComponent(currentConversationId))
        .then(function(r) { return r.json(); }),
    );
  }
  // LLM profiles for the drawer's quick switcher (needs 2+ to matter).
  var llmIdx = fetches.length;
  fetches.push(
    fetch('/api/llm-settings').then(function(r) { return r.json(); }),
  );
  // Avatar display mode — a global preference, always fetched (last slot).
  fetches.push(
    fetch('/api/avatar/settings').then(function(r) { return r.json(); }),
  );
  var results = await Promise.allSettled(fetches);
  if (results[0].status === 'fulfilled') {
    actionState.flux = {
      enabled: !!results[0].value.enabled,
      state: results[0].value.state || 'stopped',
      eyesWanted: !!results[0].value.eyesWanted,
      hostConversationId: results[0].value.hostConversationId || null,
    };
  }
  if (results[1].status === 'fulfilled') {
    actionState.voice = { enabled: !!results[1].value.enabled };
  }
  if (results[2].status === 'fulfilled') {
    var wsSessions = results[2].value.activeSessions || [];
    actionState.workspace = {
      active: wsSessions.length,
      // A question or a write approval is waiting on the user.
      needsInput: ((results[2].value.pendingQuestions || 0) +
        (results[2].value.pendingApprovals || 0)) > 0,
      // OpenCode went quiet without waiting on the user — may be hung.
      stalled: wsSessions.some(function(s) { return !!s.stalled; }),
      // The "done" flash outlives a refresh; its own timer clears it.
      finished: actionState.workspace.finished,
    };
  }
  if (results[3] && results[3].status === 'fulfilled') {
    actionState.skills = results[3].value.skills || [];
  } else {
    actionState.skills = [];
  }
  var llmResult = results[llmIdx];
  if (
    llmResult && llmResult.status === 'fulfilled' &&
    Array.isArray(llmResult.value.profiles)
  ) {
    actionState.llm = {
      profiles: llmResult.value.profiles.map(function(p) {
        return { id: p.id, name: p.name || p.id };
      }),
      activeProfileId: llmResult.value.activeProfileId || null,
    };
  }
  var avatarResult = results[results.length - 1];
  if (avatarResult && avatarResult.status === 'fulfilled') {
    actionState.avatar = {
      enabled: avatarResult.value.enabled !== false,
      mode: avatarResult.value.mode || 'off',
      side: avatarResult.value.side || 'left',
    };
  } else {
    actionState.avatar = { enabled: false, mode: 'off', side: 'left' };
  }

  renderStateSubBar();
  renderActionDrawerRows(inConv);
  positionStateSubBar();

  // Active-flux indicators:
  // the brand heart glows while ANY State runs; the hosting conversation's
  // sidebar entry glows with it — one shared accent pulse so they read as
  // one signal.
  var running = actionState.flux.state === 'running';
  var logo = document.querySelector('.logo-btn');
  if (logo) logo.classList.toggle('flux-live', running);
  document.querySelectorAll('.conv-item').forEach(function(item) {
    item.classList.toggle('flux-host',
      running && actionState.flux.hostConversationId === item.dataset.convId);
  });
  // The voice overlay breathes too while its call's conversation hosts
  // Flux — the same inner-glow pulse at the overlay's edges. The
  // overlay element only exists while a call is
  // open, so this doubles as the live mid-call Flux start/stop signal.
  var voiceOverlay = document.getElementById('voice-overlay');
  if (voiceOverlay) {
    voiceOverlay.classList.toggle('flux-live',
      running && actionState.flux.hostConversationId === currentConversationId);
  }

  // Browser eyes: reconcile the camera with eyesWanted on
  // every poll — on when Flux runs with a browser-sourced motion-vision,
  // off otherwise. The browser's own permission grant gates the ask.
  updateFluxEyes(!!actionState.flux.eyesWanted);
}

// =============================================================================
// Browser eyes — the camera as a browser media device
// =============================================================================

var eyesActive = false;
var eyesWs = null;
var eyesStream = null;
var eyesVideo = null;
var eyesCanvas = null;
var eyesTimer = null;

function updateFluxEyes(wanted) {
  // One camera, one owner: while a voice call's camera is live (live
  // camera frames), the eyes yield — phones allow a single camera
  // consumer at a time. The call claims the device via
  // PsycherosFluxEyes.yield(); this gate keeps the 5s reconciliation
  // from re-grabbing the camera mid-call. When the call camera goes
  // dark, the next poll restarts the eyes naturally.
  if (globalThis.isVoiceCameraActive && globalThis.isVoiceCameraActive()) {
    wanted = false;
  }
  if (wanted && !eyesActive) startFluxEyes();
  else if (!wanted && eyesActive) stopFluxEyes();
}

// Bridge for voice.js's camera: `yield` releases the eyes (and their
// camera hold) when a voice call's camera wants the device.
window.PsycherosFluxEyes = {
  get active() { return eyesActive; },
  yield: function () { if (eyesActive) stopFluxEyes(); },
  // Front/back camera for motion-vision's browser source (a browser-
  // acquisition detail — the organ and server never know). Preference
  // is per-device (localStorage).
  flipCamera: function () {
    var next = (localStorage.getItem('fluxEyesFacing') === 'environment')
      ? 'user' : 'environment';
    localStorage.setItem('fluxEyesFacing', next);
    if (eyesActive) {
      stopFluxEyes();
      // updateFluxEyes' next 5s poll restarts the eyes with the new
      // facing — no extra wiring here.
    }
    return next;
  },
};

function stopFluxEyes() {
  eyesActive = false;
  if (eyesTimer) { clearInterval(eyesTimer); eyesTimer = null; }
  if (eyesWs) {
    try { eyesWs.close(); } catch {}
    eyesWs = null;
  }
  if (eyesStream) {
    eyesStream.getTracks().forEach(function(tr) { tr.stop(); });
    eyesStream = null;
  }
  if (eyesVideo) {
    eyesVideo.srcObject = null;
    eyesVideo = null;
  }
  eyesCanvas = null;
  console.log('[flux-eyes] camera off');
}

function startFluxEyes() {
  // Claim synchronously BEFORE any async work: the 5s poll must not
  // re-enter while getUserMedia/video.play() are in flight — a second
  // start would open a second WebSocket, the server's last-wins rule
  // would close the first, and the onclose teardown would kill the
  // stream the newer attempt was building (the thrash loop that starves
  // the organ of frames).
  eyesActive = true;
  // Insecure origins: mediaDevices itself is undefined — a synchronous
  // throw straight into the poll loop. Show the notice and stand down.
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    insecureContextNotice('Browser eyes');
    eyesActive = false;
    return;
  }
  // Mic before camera where it matters: if a voice call is active its mic
  // already holds the audio session; otherwise the camera may start first
  // and the mic joins later — both orders work on desktop, and the mobile
  // routing quirk (A2DP→HFP flip) is flagged for real-device verification.
  navigator.mediaDevices.getUserMedia({ video: { facingMode: localStorage.getItem('fluxEyesFacing') || 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false })
    .then(function(stream) {
      if (!eyesActive) { stream.getTracks().forEach(function(tr) { tr.stop(); }); return; }  // superseded/stopped
      eyesStream = stream;
      eyesVideo = document.createElement('video');
      eyesVideo.muted = true;
      eyesVideo.playsInline = true;
      eyesVideo.srcObject = stream;
      eyesCanvas = document.createElement('canvas');
      eyesCanvas.width = 480;
      eyesCanvas.height = 360;
      eyesWs = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/flux/eyes');
      eyesWs.binaryType = 'arraybuffer';
      var opened = false;
      eyesWs.onopen = function() { opened = true; };
      eyesWs.onclose = function() {
        // Socket dropped while eyes are still wanted — tear down and let
        // the 5s poll re-establish (natural backoff; also handles a
        // superseded connection that lost last-wins).
        if (eyesActive) stopFluxEyes();
      };
      eyesVideo.play().then(function() {
        console.log('[flux-eyes] camera on');
        pumpFluxEyes();
        eyesTimer = setInterval(pumpFluxEyes, 400);
      }).catch(function(err) {
        console.warn('[flux-eyes] video element failed:', err);
        stopFluxEyes();
      });
    })
    .catch(function(err) {
      // Permission denied or no camera. A denial is the one failure the
      // user can fix from their seat — name the fix once per session; the
      // poll retries when they re-open and re-grant.
      if (err && err.name === 'NotAllowedError') {
        if (!insecureNoticeShown['Browser eyes — denied']) {
          insecureNoticeShown['Browser eyes — denied'] = true;
          showToast('Camera access was denied. Allow Psycheros under ' +
            'System Settings > Privacy & Security > Camera (in a browser, ' +
            'use the camera icon in the address bar), then turn the camera back on.');
        }
      } else if (err && err.name !== 'NotFoundError') {
        console.warn('[flux-eyes] getUserMedia failed:', err);
        insecureContextNotice('Browser eyes');
      }
      eyesActive = false;
    });
}

function pumpFluxEyes() {
  if (!eyesActive || !eyesWs || eyesWs.readyState !== WebSocket.OPEN) return;
  if (document.hidden) return; // backgrounded app — no frames
  if (!eyesVideo || !eyesVideo.videoWidth) return;
  var ctx = eyesCanvas.getContext('2d');
  // Cover-fit the video into the lean frame (aspect preserved, cropped).
  var vw = eyesVideo.videoWidth, vh = eyesVideo.videoHeight;
  var cw = eyesCanvas.width, ch = eyesCanvas.height;
  var scale = Math.max(cw / vw, ch / vh);
  var dw = vw * scale, dh = vh * scale;
  ctx.drawImage(eyesVideo, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
  eyesCanvas.toBlob(function(blob) {
    if (!blob || !eyesWs || eyesWs.readyState !== WebSocket.OPEN) return;
    blob.arrayBuffer().then(function(buf) { eyesWs.send(buf); });
  }, 'image/jpeg', 0.6);
}


// Held-skill viewer: tapping the skill chip
// SHOWS the skill. Event delegation on the bar handles the taps.
async function showHeldSkill(name) {
  try {
    var resp = await fetch('/api/skills/' + encodeURIComponent(name));
    if (!resp.ok) { showToast('Could not load ' + name); return; }
    var skill = await resp.json();
    var panel = document.createElement('div');
    panel.className = 'skill-viewer';
    panel.setAttribute('role', 'dialog');
    panel.innerHTML =
      '<div class="skill-viewer-card">' +
      '<div class="skill-viewer-title">' + escapeHtml(skill.name || name) + '</div>' +
      (skill.description
        ? '<div class="skill-viewer-desc">' + escapeHtml(skill.description) + '</div>'
        : '') +
      '<pre class="skill-viewer-body">' + escapeHtml(skill.body || '') + '</pre>' +
      '<button class="skill-viewer-close">Close</button>' +
      '</div>';
    document.body.appendChild(panel);
    panel.querySelector('.skill-viewer-close').addEventListener('click', function() {
      panel.remove();
    });
    panel.addEventListener('click', function(e) {
      if (e.target === panel) panel.remove();
    });
  } catch (_) {
    showToast('Could not load ' + name);
  }
}

// The collapsed chip: list the held skills, tap one to open it.
function showHeldSkills() {
  var names = actionState.skills;
  if (names.length === 1) { showHeldSkill(names[0]); return; }
  var panel = document.createElement('div');
  panel.className = 'skill-viewer';
  panel.setAttribute('role', 'dialog');
  panel.innerHTML = '<div class="skill-viewer-card">' +
    '<div class="skill-viewer-title">Held skills</div>' +
    names.map(function(n) {
      return '<button class="skill-viewer-row" data-name="' + escapeHtml(n) + '">' + escapeHtml(n) + '</button>';
    }).join('') +
    '<button class="skill-viewer-close">Close</button>' +
    '</div>';
  document.body.appendChild(panel);
  panel.querySelectorAll('.skill-viewer-row').forEach(function(row) {
    row.addEventListener('click', function() {
      panel.remove();
      showHeldSkill(row.getAttribute('data-name'));
    });
  });
  panel.querySelector('.skill-viewer-close').addEventListener('click', function() {
    panel.remove();
  });
  panel.addEventListener('click', function(e) {
    if (e.target === panel) panel.remove();
  });
}

// One line, `<subprocess> <state>` segments: Flux ON | Workspace (2) | Voice ON.
// Hidden entirely when nothing is active. Segments tap through to their
// surface (Voice's overlay is inherently visible during a call — plain text).
function renderStateSubBar() {
  var bar = document.getElementById('state-sub-bar');
  if (!bar) return;
  var segs = [];
  if (actionState.flux.state === 'running') {
    segs.push('<span class="state-seg state-flux" onclick="Psycheros.startFluxOverlay()">Flux ON</span>');
  }
  var ws = actionState.workspace;
  var wsFinished = ws.finished && Date.now() < ws.finished.until ? ws.finished : null;
  if (ws.active > 0 || ws.needsInput || wsFinished) {
    // What the user most needs to know wins: a request waiting on them, a
    // session that just finished, one that went quiet. Plain "active" is the
    // only state that carries the count — a problem state needs no number.
    var wsState = ws.needsInput
      ? [' needs input', 'state-needs-input']
      : wsFinished
      ? [wsFinished.ok ? ' done' : ' failed', wsFinished.ok ? 'state-finished' : 'state-failed']
      : ws.stalled
      ? [' stalled', 'state-stalled']
      : [ws.active === 1 ? ' Active' : ' (' + ws.active + ')', ''];
    segs.push(
      '<span class="state-seg' + (wsState[1] ? ' ' + wsState[1] : '') +
      '" onclick="Psycheros.openWorkspaceList()">' + 'Workspace' + wsState[0] + '</span>'
    );
  }
  if (typeof globalThis.isVoiceCallActive === 'function' && globalThis.isVoiceCallActive()) {
    segs.push('<span class="state-seg">Voice ON</span>');
  }
  if (actionState.skills.length === 1) {
    var sk = actionState.skills[0];
    // "Skill: name" — the bare name reads as a mystery chip;
    // the label names the subsystem, sub-bar format.
    segs.push('<span class="state-seg" data-skill="' + escapeHtml(sk) + '">Skill: ' + escapeHtml(sk) + '</span>');
  } else if (actionState.skills.length > 1) {
    segs.push('<span class="state-seg state-seg-multi">Skill (' + actionState.skills.length + ')</span>');
  }
  bar.innerHTML = segs.join('<span class="state-sep">|</span>');
  bar.classList.toggle('on', segs.length > 0);
  // Skill segments show the skill on tap (delegation — the bar rerenders
  // every sweep).
  bar.querySelectorAll('.state-seg[data-skill]').forEach(function(seg) {
    seg.addEventListener('click', function() {
      showHeldSkill(seg.getAttribute('data-skill'));
    });
  });
  var multi = bar.querySelector('.state-seg-multi');
  if (multi) multi.addEventListener('click', showHeldSkills);
  // The drawer attaches below the sub-bar when both are visible: the
  // container flow handles it (sub-bar then drawer, both app-shell
  // elements in DOM order).
}

// Drawer rows: Context / Voice / Workspace / Flux — hidden when the
// subsystem is disabled; Voice/Flux need an open conversation (the old
// FAB rule preserved).
function renderActionDrawerRows(inConv) {
  var drawer = document.getElementById('action-drawer');
  if (!drawer) return;
  var rows = [];
  rows.push(
    '<button class="action-row" onclick="Psycheros.toggleContextViewer(); Psycheros.closeActionDrawer()">Context</button>'
  );
  // LLM profile quick switcher — the Voice language menu's submenu
  // pattern. Delegated data-attrs instead of onclick strings: profile
  // names are user-entered and would break quoted handlers. Hidden on
  // single-profile installs (nothing to switch).
  if (actionState.llm.profiles.length > 1) {
    if (profileMenuOpen) {
      rows.push(
        '<button class="action-row" data-action="profile-back">&#8592; Back</button>'
      );
      rows.push('<div class="action-submenu">');
      actionState.llm.profiles.forEach(function(p) {
        var mark = p.id === actionState.llm.activeProfileId ? ' ✓' : '';
        var busy = profileSwitchPending === p.id;
        if (busy) mark = ' · Switching…';
        rows.push(
          '<button class="action-row action-row--option' + (busy ? ' action-row--busy' : '') +
          '" data-action="profile-pick" data-profile-id="' + p.id + '">' +
          escapeHtml(p.name) + mark + '</button>'
        );
      });
      rows.push('</div>');
    } else {
      var activeProfile = null;
      for (var i = 0; i < actionState.llm.profiles.length; i++) {
        if (actionState.llm.profiles[i].id === actionState.llm.activeProfileId) {
          activeProfile = actionState.llm.profiles[i];
          break;
        }
      }
      rows.push(
        '<button class="action-row" data-action="profile-menu">Connection · ' +
        escapeHtml(activeProfile ? activeProfile.name : 'Profile') + '</button>'
      );
    }
  }
  if (actionState.voice.enabled && inConv) {
    var vv = window.PsycherosVoice;
    var multilingual = vv && vv.active && vv.languages && vv.languages.length > 1;
    if (voiceLanguageMenuOpen && multilingual) {
      // Second tap of Voice: the registered languages (multilingual
      // households — switching reroutes the next utterance).
      rows.push(
        '<button class="action-row" onclick="Psycheros.closeVoiceLanguageMenu()">&#8592; Back</button>'
      );
      rows.push('<div class="action-submenu">');
      vv.languages.forEach(function(code) {
        var mark = code === vv.current ? ' ✓' : '';
        rows.push(
          '<button class="action-row action-row--option" onclick="PsycherosVoice.setLanguage(\'' + code + '\'); Psycheros.closeActionDrawer()">' + code + mark + '</button>'
        );
      });
      rows.push('</div>');
    } else if (multilingual) {
      rows.push(
        '<button class="action-row" onclick="Psycheros.openVoiceLanguageMenu()">Voice Call</button>'
      );
    } else {
      rows.push(
        '<button class="action-row" onclick="Psycheros.startVoiceCall(); Psycheros.closeActionDrawer()">Voice Call</button>'
      );
    }
  }
  if (inConv && actionState.workspace.active >= 0) {
    var wsRow = actionState.workspace.needsInput
      ? [' · needs input', 'action-row--needs-input']
      : actionState.workspace.stalled
      ? [' · stalled', 'action-row--stalled']
      : ['', ''];
    rows.push(
      '<button class="action-row' + (wsRow[1] ? ' ' + wsRow[1] : '') +
      '" onclick="Psycheros.openWorkspaceList(); Psycheros.closeActionDrawer()">Workspace' +
      wsRow[0] + '</button>'
    );
  }
  if (actionState.flux.enabled && inConv) {
    var fluxOn = actionState.flux.state === 'running' ||
      actionState.flux.state === 'paused';
    rows.push(
      '<button class="action-row" onclick="Psycheros.actionFluxEntry(); Psycheros.closeActionDrawer()">' +
      (fluxOn ? 'Flux · turn off' : 'Flux · turn on') + '</button>'
    );
  }
  // Avatar cycles off → visual novel → side by side (the label names the
  // action clicking performs, matching the Flux row's convention).
  var avatarLabels = {
    off: 'Avatar · turn on',
    on: 'Avatar · turn off',
  };
  rows.push(
    '<button class="action-row" onclick="PsycherosAvatar.cycleMode(); Psycheros.closeActionDrawer()">' +
    (avatarLabels[actionState.avatar.mode] || avatarLabels.off) + '</button>'
  );
  drawer.innerHTML = rows.join('');
  // Profile-switcher rows carry data-attrs (see above) — wire them here.
  drawer.querySelectorAll('[data-action="profile-menu"]').forEach(function(btn) {
    btn.addEventListener('click', openProfileMenu);
  });
  drawer.querySelectorAll('[data-action="profile-back"]').forEach(function(btn) {
    btn.addEventListener('click', closeProfileMenu);
  });
  drawer.querySelectorAll('[data-action="profile-pick"]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      switchLLMProfile(btn.getAttribute('data-profile-id'));
    });
  });
  // The drawer's height changed — re-park the state sub-bar below it. On
  // open, positionStateSubBar ran against the EMPTY drawer (rows render
  // async after refreshActionState), leaving the z-70 bar floating over
  // the first rows and swallowing their taps.
  positionStateSubBar();
}

// The Flux entry STARTS Flux — hosted in the open conversation — and
// nothing else: the drawer is actions; the
// sub-bar's `Flux ON` segment navigates to the view, where stop lives.
async function actionFluxEntry() {
  var fluxOn = actionState.flux.state === 'running' ||
    actionState.flux.state === 'paused';
  try {
    var res;
    if (fluxOn) {
      res = await fetch('/api/flux/stop', { method: 'POST' });
    } else {
      var body = currentConversationId
        ? { conversationId: currentConversationId }
        : {};
      res = await fetch('/api/flux/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    }
    var data = await res.json();
    if (data && data.ok === false) {
      showToast(data.message || 'Flux action failed');
    }
  } catch (_) {
    showToast('Flux action failed');
  }
  refreshActionState();
}

// The drawer "pulls the sub-bar down with it" (docs/design/action-drawer.md):
// docked just under the drawer's bottom edge while open, parked at the top
// otherwise. Without this the bar floats over the drawer's first row — a
// wide chip (held skills) covers its tap targets.
function positionStateSubBar() {
  var bar = document.getElementById('state-sub-bar');
  var drawer = document.getElementById('action-drawer');
  if (!bar || !drawer) return;
  if (drawer.classList.contains('open')) {
    bar.style.top = (drawer.offsetHeight + 6) + 'px';
  } else {
    bar.style.top = '';
  }
}

// Voice language submenu: tapping Voice mid-call (multilingual profile)
// swaps the drawer to the registered languages; Back or closing returns.
var voiceLanguageMenuOpen = false;

function openVoiceLanguageMenu() {
  voiceLanguageMenuOpen = true;
  // Defer the re-render: replacing the drawer's HTML synchronously inside
  // the click detaches the tapped button before the document-level
  // outside-tap listener runs — drawer.contains(detached) is false and
  // the drawer would close itself the instant the menu opens.
  setTimeout(function() {
    renderActionDrawerRows(inConversationView());
  }, 0);
}

function closeVoiceLanguageMenu() {
  voiceLanguageMenuOpen = false;
  setTimeout(function() {
    renderActionDrawerRows(inConversationView());
  }, 0);
}

// LLM profile submenu: the drawer's quick connection switcher. Applies
// next turn; surfaces with their own profile chooser (Flux, Discord
// gateway) keep theirs. Global — not per-conversation.
var profileMenuOpen = false;

// The profile id whose switch POST is in flight — its row renders as
// "Switching…" until the server finishes (client reload + entity-core
// restart take seconds).
var profileSwitchPending = null;

function openProfileMenu() {
  profileMenuOpen = true;
  // Same deferred re-render as the language menu: a synchronous swap
  // detaches the tapped button before the outside-tap listener runs and
  // the drawer closes itself.
  setTimeout(function() {
    renderActionDrawerRows(inConversationView());
  }, 0);
}

function closeProfileMenu() {
  profileMenuOpen = false;
  setTimeout(function() {
    renderActionDrawerRows(inConversationView());
  }, 0);
}

async function switchLLMProfile(profileId) {
  if (profileSwitchPending) return;
  var name = '';
  for (var i = 0; i < actionState.llm.profiles.length; i++) {
    if (actionState.llm.profiles[i].id === profileId) {
      name = actionState.llm.profiles[i].name;
      break;
    }
  }
  profileSwitchPending = profileId;
  setTimeout(function() {
    renderActionDrawerRows(inConversationView());
  }, 0);
  try {
    var resp = await fetch('/api/llm-settings/set-active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: profileId }),
    });
    var data = await resp.json();
    if (data.success) {
      actionState.llm.activeProfileId = profileId;
      showToast('Now using ' + name);
      profileMenuOpen = false;
      closeActionDrawer();
      renderActionDrawerRows(inConversationView());
    } else {
      showToast(data.error || 'Failed to switch profile');
    }
  } catch (_) {
    showToast('Failed to switch profile');
  }
  profileSwitchPending = null;
}

function toggleActionDrawer() {
  var drawer = document.getElementById('action-drawer');
  if (!drawer) return;
  var willOpen = !drawer.classList.contains('open');
  if (!willOpen) voiceLanguageMenuOpen = false;
  if (!willOpen) profileMenuOpen = false;
  drawer.classList.toggle('open', willOpen);
  var btn = document.getElementById('action-menu-btn');
  if (btn) btn.classList.toggle('header-icon--open', willOpen);
  positionStateSubBar();
  if (willOpen) refreshActionState();
}

function closeActionDrawer() {
  voiceLanguageMenuOpen = false;
  profileMenuOpen = false;
  var drawer = document.getElementById('action-drawer');
  if (drawer && drawer.classList.contains('open')) toggleActionDrawer();
}

// Outside-tap / Escape close.
document.addEventListener('click', function(e) {
  var drawer = document.getElementById('action-drawer');
  if (!drawer || !drawer.classList.contains('open')) return;
  if (drawer.contains(e.target)) return;
  var btn = document.getElementById('action-menu-btn');
  if (btn && btn.contains(e.target)) return;
  closeActionDrawer();
});
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') closeActionDrawer();
});

// Vault Obsidian integration toggle (Tools settings). Loads current state,
// shows the vault folder path when on, saves + applies on toggle.
async function loadVaultObsidianToggle() {
  try {
    var res = await fetch('/api/vault-settings');
    var data = await res.json();
    var box = document.getElementById('vault-obsidian-toggle');
    if (!box) return;
    box.checked = !!data.obsidianEnabled;
    if (data.path) window.PsycherosVaultPath = data.path;
    updateVaultObsidianPath(data.obsidianEnabled === true);
  } catch (_) { /* leave defaults */ }
}

function updateVaultObsidianPath(on) {
  var hint = document.getElementById('vault-obsidian-path');
  if (!hint) return;
  hint.style.display = on ? '' : 'none';
  if (on) {
    hint.textContent = 'Vault folder: ' + (window.PsycherosVaultPath || '') +
      ' — open this folder as a vault in Obsidian.';
  }
}

async function toggleVaultObsidian(enabled) {
  try {
    await fetch('/api/vault-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ obsidianEnabled: enabled }),
    });
    updateVaultObsidianPath(enabled);
    showToast(enabled ? 'Obsidian integration on' : 'Obsidian integration off');
  } catch (_) {
    showToast('Failed to save vault setting');
  }
}

document.body.addEventListener('htmx:afterSwap', function(e) {
  if (e.detail.target && e.detail.target.id === 'chat') loadVaultObsidianToggle();
});
loadVaultObsidianToggle();

// Thin legacy wrappers — old call sites keep working.
function updateFluxButtonVisibility() { refreshActionState(); }
function updateVoiceCallButtonVisibility() { refreshActionState(); }

// The avatar surface dispatches this on every settings change — keep the
// drawer row in step without waiting for the 5s poll.
window.addEventListener('psycheros:avatar-changed', function(e) {
  var s = e.detail || {};
  actionState.avatar = {
    enabled: s.enabled !== false,
    mode: s.mode || 'off',
    side: s.side || 'left',
  };
  renderActionDrawerRows(inConversationView());
});

// The workspace surface (workspace.js) dispatches this when a question or an
// approval starts or stops waiting on the user, or a session stalls or
// recovers — the sub-bar's and the drawer row's state follow at once, not on
// the next poll.
window.addEventListener('psycheros:workspace-changed', function() {
  refreshActionState();
});

// A background workspace session finished. "Workspace done" (or "failed")
// rides the sub-bar for a few seconds even when nothing else is active — the
// old FAB's green checkmark, on the surface that replaced it.
var workspaceFinishedTimer = null;
window.addEventListener('psycheros:workspace-finished', function(e) {
  actionState.workspace.finished = {
    ok: !!(e.detail && e.detail.ok),
    until: Date.now() + 6000,
  };
  if (workspaceFinishedTimer) clearTimeout(workspaceFinishedTimer);
  workspaceFinishedTimer = setTimeout(function() {
    actionState.workspace.finished = null;
    renderStateSubBar();
    positionStateSubBar();
  }, 6000);
  renderStateSubBar();
  positionStateSubBar();
});

refreshActionState();
setInterval(refreshActionState, 5000);

// Re-evaluate whenever #chat is swapped via HTMX (settings nav, sidebar, etc.).
document.body.addEventListener('htmx:afterSwap', function(e) {
  if (e.detail.target && e.detail.target.id === 'chat') {
    updateVoiceCallButtonVisibility();
    updateFluxButtonVisibility();
    populateFluxCameraList();
  }
  if (e.detail.target && e.detail.target.id === 'conv-list') {
    // The sidebar re-render wipes the flux-host glow — re-apply it.
    updateFluxButtonVisibility();
  }
});

/**
 * Toggle the sticky duration input when the sticky checkbox changes.
 * Used by lorebook entry create/edit forms.
 */
globalThis.toggleStickyDuration = function(checkbox) {
  const durInput = document.getElementById('entry-stickyDuration');
  if (!durInput) return;
  durInput.disabled = !checkbox.checked;
  durInput.style.opacity = checkbox.checked ? '1' : '0.5';
  durInput.style.pointerEvents = checkbox.checked ? 'auto' : 'none';
};

// =============================================================================
// Anchor Images (global functions for htmx-fragment compatibility)
// =============================================================================

globalThis.handleAnchorUpload = function() {
  const file = document.getElementById('anchor-file').files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append('file', file);
  formData.append('label', document.getElementById('anchor-label').value || 'Unnamed');
  formData.append('description', document.getElementById('anchor-upload-desc').value || '');
  fetch('/api/anchor-images', { method: 'POST', body: formData }).then(async resp => {
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      showToast(err.error || 'Failed to upload anchor image');
      return;
    }
    htmx.ajax('GET', '/fragments/settings/vision', '#chat');
  });
};

globalThis.saveAnchorMeta = async function(id) {
  const card = document.getElementById('anchor-' + id);
  if (!card) return;
  const label = card.querySelector('.anchor-label').value;
  const description = card.querySelector('.anchor-desc').value;
  await fetch('/api/anchor-images/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label, description }) });
};

globalThis.deleteAnchor = async function(id) {
  if (!confirm('Delete this anchor image?')) return;
  await fetch('/api/anchor-images/' + id, { method: 'DELETE' });
  htmx.ajax('GET', '/fragments/settings/vision', '#chat');
};

// =============================================================================
// Image library settings (Vision > Gallery)
// =============================================================================

async function saveImageLibrarySettings() {
  var path = (document.getElementById('image-library-path') || {}).value || '';
  var days = parseInt((document.getElementById('upload-purge-days') || {}).value || '0', 10);
  try {
    var resp = await fetch('/api/image-library-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ libraryPath: path || null, uploadPurgeDays: isNaN(days) ? 0 : days }),
    });
    var result = await resp.json();
    if (result.success) {
      showToast('Image library settings saved');
      htmx.ajax('GET', '/fragments/settings/vision/gallery', { target: '#settings-content', swap: 'innerHTML' });
    } else {
      showToast(result.error || 'Save failed', 'error');
    }
  } catch (e) {
    showToast('Save failed: ' + e.message, 'error');
  }
}

async function verifyImageLibrary(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Verifying...'; }
  var out = document.getElementById('image-library-verify-result');
  try {
    var resp = await fetch('/api/image-library/verify', { method: 'POST' });
    var r = await resp.json();
    if (out) {
      out.textContent = r.fullsFound + ' of ' + r.totalThumbs + ' full images found' +
        (r.fullsMissing > 0 ? ' — ' + r.fullsMissing + ' will display as thumbnails only.' : ' — library fully coupled.') +
        ' (' + r.libraryPath + ')';
    }
  } catch (e) {
    if (out) out.textContent = 'Verify failed: ' + e.message;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Verify'; }
  }
}

async function purgeUploadFulls() {
  var btn = document.getElementById('purge-uploads-btn');
  if (btn && !btn.dataset.confirming) {
    btn.dataset.confirming = 'true';
    btn.textContent = 'Confirm Purge?';
    setTimeout(function () { btn.dataset.confirming = ''; btn.textContent = 'Purge Fullsize Uploads'; }, 3000);
    return;
  }
  try {
    var resp = await fetch('/api/gallery/purge-uploads', { method: 'POST' });
    var result = await resp.json();
    if (result.success) {
      showToast('Purged ' + result.purged + ' upload full(s) — thumbnails kept');
      htmx.ajax('GET', '/fragments/settings/vision/gallery', { target: '#settings-content', swap: 'innerHTML' });
    } else {
      showToast(result.error || 'Purge failed', 'error');
    }
  } catch (e) {
    showToast('Purge failed: ' + e.message, 'error');
  }
}

// =============================================================================
// Gallery (Vision)
// =============================================================================

globalThis.copyFilename = async function(filename, btn) {
  try {
    await navigator.clipboard.writeText(filename);
    btn.classList.add('copied');
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
    setTimeout(function() {
      btn.classList.remove('copied');
      btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1 2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
    }, 1500);
  } catch (e) {
    console.error('Failed to copy:', e);
  }
};

globalThis.openLightbox = function(url, filename) {
  closeLightbox();

  const overlay = document.createElement('div');
  overlay.className = 'gallery-lightbox';
  overlay.id = 'gallery-lightbox';
  overlay.onclick = function(e) { if (e.target === overlay) closeLightbox(); };
  overlay.innerHTML = '<button class="gallery-lightbox-close" onclick="closeLightbox()">&times;</button>'
    + '<img src="' + url + '" onclick="event.stopPropagation()"/>'
    + '<div class="gallery-lightbox-info">' + filename + '</div>';
  document.body.appendChild(overlay);
  document.addEventListener('keydown', closeLightboxOnEsc);

  // Swipe to dismiss on touch devices
  let startY = 0;
  const img = overlay.querySelector('img');
  if (img) {
    img.addEventListener('touchstart', function(e) { startY = e.touches[0].clientY; }, { passive: true });
    img.addEventListener('touchend', function(e) {
      const dy = e.changedTouches[0].clientY - startY;
      if (dy > 80) closeLightbox();
    }, { passive: true });
  }
};

function closeLightbox() {
  const overlay = document.getElementById('gallery-lightbox');
  if (overlay) overlay.remove();
  document.removeEventListener('keydown', closeLightboxOnEsc);
}
globalThis.closeLightbox = closeLightbox;

function closeLightboxOnEsc(e) {
  if (e.key === 'Escape') closeLightbox();
}

// Conversation images open the shared lightbox at full size. Delegated at
// document level so it catches HTMX-swapped rows AND the classless copies
// sanitize-html produces inside markdown-rendered assistant content.
document.addEventListener('click', function(e) {
  if (!(e.target instanceof Element)) return;
  const img = e.target.closest(
    'img.generated-image, .generated-image-container img, img.attachment-in-message'
  );
  if (img && img instanceof HTMLImageElement && img.src) {
    const name = decodeURIComponent(img.src.split('/').pop() || '');
    openLightbox(img.src, name);
  }
});

// =============================================================================
// Memories (Settings)
// =============================================================================

globalThis.loadMoreMemories = function(granularity, offset) {
  var container = document.getElementById('settings-content');
  if (!container) return;

  // Build URL with offset and any active date filters
  var url = '/fragments/settings/memories/' + granularity + '?offset=' + offset;
  var dateInputs = document.querySelectorAll('.memory-date-input');
  dateInputs.forEach(function(input) {
    if (input.value) url += '&' + input.name + '=' + input.value;
  });

  fetch(url)
    .then(function(resp) { return resp.text(); })
    .then(function(html) {
      var parser = new DOMParser();
      var doc = parser.parseFromString(html, 'text/html');

      // Append new items to existing list
      var newItems = doc.querySelector('.settings-file-list');
      var existingList = container.querySelector('.settings-file-list');
      if (newItems && existingList) {
        existingList.insertAdjacentHTML('beforeend', newItems.innerHTML);
        // Initialize HTMX on the newly inserted elements so hx-get etc. work
        htmx.process(existingList);
      }

      // Remove current load-more button
      var loadMoreDiv = container.querySelector('.memory-load-more');
      if (loadMoreDiv) loadMoreDiv.remove();

      // Add new load-more button if response has one
      var newLoadMore = doc.querySelector('.memory-load-more');
      if (newLoadMore) {
        container.insertAdjacentHTML('beforeend', newLoadMore.outerHTML);
      }

      // Update count
      var newCount = doc.querySelector('.memory-count');
      if (newCount) {
        var existingCount = container.querySelector('.memory-count');
        if (existingCount) existingCount.replaceWith(newCount);
      }
    })
    .catch(function(e) {
      console.error('Failed to load more memories:', e);
    });
};

// =============================================================================
// LLM Profile Edit — moved from inline script for HTMX swap reliability.
// Inline scripts in HTMX-swapped fragments don't reliably re-execute on
// subsequent swaps, so these functions live here where they persist across
// all fragment swaps.
// =============================================================================

/**
 * Read the provider presets embedded by the server as a JSON script tag.
 * Returns null if the tag isn't in the current DOM (e.g., not on the LLM page).
 */
function getLLMProviderPresets() {
  var tag = document.getElementById('llm-provider-presets-data');
  if (!tag) return null;
  try { return JSON.parse(tag.textContent); } catch { return null; }
}

var llmApiKeyVisible = false;

function toggleApiKeyVisibility() {
  var input = document.getElementById('llm-api-key');
  if (!input) return;
  llmApiKeyVisible = !llmApiKeyVisible;
  input.type = llmApiKeyVisible ? 'text' : 'password';
}

function onProviderChange() {
  var provider = document.getElementById('llm-provider').value;
  var presets = getLLMProviderPresets();
  var preset = presets ? presets[provider] : null;
  var isNew = document.getElementById('llm-is-new')?.value === 'true';
  if (preset) {
    if (preset.baseUrl) {
      document.getElementById('llm-base-url').value = preset.baseUrl;
    }
    if (preset.defaultModel && isNew) {
      document.getElementById('llm-model').value = preset.defaultModel;
    }
    if (preset.defaultWorkerModel && isNew) {
      document.getElementById('llm-worker-model').value = preset.defaultWorkerModel;
    }
    if (isNew) {
      document.getElementById('llm-name').value = preset.label;
    }
    var thinkingNote = document.getElementById('thinking-provider-note');
    if (thinkingNote) {
      thinkingNote.style.display = preset.supportsThinking ? 'none' : 'block';
    }
    document.getElementById('llm-thinking').checked = preset.supportsThinking;
    updatePersistentReasoningWarnings();
  }
}

/**
 * Show informational warnings when persistent reasoning is force-enabled
 * (intra-turn "on" or inter-turn > 0) on a provider whose preset doesn't
 * advertise supportsPersistentReasoning. The warnings never block — the
 * user is the final authority on whether their endpoint accepts the field.
 * Re-evaluated on provider change and on field change.
 */
function updatePersistentReasoningWarnings() {
  var presetsEl = document.getElementById('llm-provider-presets-data');
  var providerEl = document.getElementById('llm-provider');
  if (!presetsEl || !providerEl) return;
  try {
    var presets = JSON.parse(presetsEl.textContent || '{}');
    var provider = providerEl.value;
    var preset = presets[provider];
    var supported = preset && preset.supportsPersistentReasoning === true;

    var intraSelect = document.getElementById('llm-persistent-intra');
    var intraWarning = document.getElementById('persistent-intra-warning');
    if (intraSelect && intraWarning) {
      intraWarning.style.display =
        (intraSelect.value === 'on' && !supported) ? 'block' : 'none';
    }

    var interInput = document.getElementById('llm-persistent-inter');
    var interWarning = document.getElementById('persistent-inter-warning');
    if (interInput && interWarning) {
      var interVal = parseInt(interInput.value) || 0;
      interWarning.style.display =
        (interVal > 0 && !supported) ? 'block' : 'none';
    }
  } catch (e) {
    // Presets data missing or malformed — fail silent, warnings stay hidden.
  }
}

function gatherProfile() {
  return {
    id: document.getElementById('llm-profile-id').value || crypto.randomUUID(),
    name: document.getElementById('llm-name').value.trim() || 'Unnamed Profile',
    provider: document.getElementById('llm-provider').value,
    baseUrl: document.getElementById('llm-base-url').value.trim(),
    apiKey: document.getElementById('llm-api-key').value.trim(),
    model: document.getElementById('llm-model').value.trim(),
    workerModel: document.getElementById('llm-worker-model').value.trim(),
    temperature: parseFloat(document.getElementById('llm-temperature').value),
    topP: parseFloat(document.getElementById('llm-top-p').value),
    topK: parseInt(document.getElementById('llm-top-k').value) || 0,
    frequencyPenalty: parseFloat(document.getElementById('llm-freq-penalty').value),
    presencePenalty: parseFloat(document.getElementById('llm-pres-penalty').value),
    maxTokens: parseInt(document.getElementById('llm-max-tokens').value) || 4096,
    contextLength: parseInt(document.getElementById('llm-context-length').value) || 128000,
    contextStyle: (document.getElementById('llm-context-style') || {}).checked ? 'cache-friendly' : 'regular',
    thinkingEnabled: document.getElementById('llm-thinking').checked,
    reasoningEffort: ((document.getElementById('llm-reasoning-effort') || {}).value || '').trim().toLowerCase() || undefined,
    persistentReasoningIntraTurn: (document.getElementById('llm-persistent-intra') || {}).value || 'auto',
    persistentReasoningInterTurns: parseInt((document.getElementById('llm-persistent-inter') || {}).value) || 0,
    multimodal: !!(document.getElementById('llm-accepts-images') || {}).checked,
    acceptsAudio: !!(document.getElementById('llm-accepts-audio') || {}).checked,
    useDefaultSampling: !!(document.getElementById('llm-use-default-sampling') || {}).checked,
  };
}

// General Settings accessibility scales — CSS vars on <html> (the font
// tokens live on :root and substitute their vars at computed-value time,
// so the overrides must sit on the SAME element or they never apply).
// Consumed by tokens.css; the avatar's stacked-view knobs multiply on top.
function applyUiTextScales(textScale, lineHeight) {
  var root = document.documentElement;
  if (typeof textScale === 'number' && isFinite(textScale)) {
    root.style.setProperty('--ui-text-scale', String(textScale));
  }
  if (typeof lineHeight === 'number' && isFinite(lineHeight)) {
    root.style.setProperty('--ui-line-height', String(lineHeight));
  }
}
window.Psycheros = window.Psycheros || {};
window.Psycheros.applyUiTextScales = applyUiTextScales;

// The Theme-tab sliders call this live (inline handlers in the swapped
// fragment must resolve globals — this file is the home for them).
// Applies immediately and auto-saves (debounced) — the glass-toggle UX.
var _textScaleSaveTimer = null;
function previewTextScales() {
  var sizeEl = document.getElementById('general-text-size');
  var lineEl = document.getElementById('general-line-height');
  if (!sizeEl || !lineEl) return;
  var sizeVal = document.getElementById('general-text-size-value');
  var lineVal = document.getElementById('general-line-height-value');
  if (sizeVal) sizeVal.textContent = sizeEl.value + '%';
  if (lineVal) lineVal.textContent = lineEl.value + '%';
  var textScale = parseInt(sizeEl.value, 10) / 100;
  var lineHeight = parseInt(lineEl.value, 10) / 100;
  applyUiTextScales(textScale, lineHeight);
  if (_textScaleSaveTimer) clearTimeout(_textScaleSaveTimer);
  _textScaleSaveTimer = setTimeout(function() {
    fetch('/api/general-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ textScale: textScale, lineHeight: lineHeight })
    }).catch(function() {});
  }, 600);
}
globalThis.previewTextScales = previewTextScales;

// =============================================================================
// Conversation font (Settings > General > Theme)
// =============================================================================

// The stacks live in the server's table and ride each option as data-font;
// the page's first load paints the same value, so these run only on a change.
function chatFontStack() {
  var sel = document.getElementById('general-chat-font');
  var option = sel && sel.selectedOptions && sel.selectedOptions[0];
  return option ? (option.dataset.font || '') : '';
}

function applyChatFont(stack) {
  if (stack) {
    document.documentElement.style.setProperty('--chat-font-family', stack);
  } else {
    document.documentElement.style.removeProperty('--chat-font-family');
  }
  var preview = document.getElementById('general-chat-font-preview');
  if (preview) preview.style.fontFamily = stack;
}

// Applies at once and saves on its own, like the text-size sliders beside it.
var _chatFontSaveTimer = null;
function previewChatFont() {
  if (!document.getElementById('general-chat-font')) return;
  applyChatFont(chatFontStack());
  if (_chatFontSaveTimer) clearTimeout(_chatFontSaveTimer);
  _chatFontSaveTimer = setTimeout(function() {
    var sel = document.getElementById('general-chat-font');
    if (!sel) return;
    fetch('/api/general-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatFont: sel.value })
    }).catch(function() {});
  }, 600);
}
globalThis.previewChatFont = previewChatFont;

function chatFontStatus(message, ok) {
  var el = document.getElementById('chat-font-status');
  if (!el) return;
  el.className = 'settings-status visible ' + (ok ? 'success' : 'error');
  el.textContent = message;
  clearTimeout(chatFontStatus.timer);
  chatFontStatus.timer = setTimeout(function() { el.className = 'settings-status'; }, 6000);
}

// The upload and remove endpoints answer with the font controls re-rendered.
// The block replaces itself in place, so the Theme tab stays open.
function swapChatFontControls(html) {
  var box = document.getElementById('chat-font-controls');
  if (!box) return;
  box.outerHTML = html;
  applyChatFont(chatFontStack());
}

function readOutcome(res) {
  return res.text().then(function(text) {
    var message = text;
    try { message = JSON.parse(text).error || text; } catch (e) {}
    return { ok: res.ok, text: text, message: message };
  });
}

function uploadChatFont(input) {
  var file = input.files && input.files[0];
  if (!file) return;
  chatFontStatus('Uploading ' + file.name + '...', true);
  var body = new FormData();
  body.append('font', file);
  fetch('/api/general-settings/font', { method: 'POST', body: body })
    .then(readOutcome)
    .then(function(outcome) {
      if (!outcome.ok) { chatFontStatus(outcome.message, false); return; }
      swapChatFontControls(outcome.text);
      chatFontStatus('Font uploaded and in use.', true);
    })
    .catch(function() { chatFontStatus('Upload failed', false); });
}
globalThis.uploadChatFont = uploadChatFont;

function removeChatFont() {
  fetch('/api/general-settings/font', { method: 'DELETE' })
    .then(readOutcome)
    .then(function(outcome) {
      if (!outcome.ok) { chatFontStatus(outcome.message, false); return; }
      swapChatFontControls(outcome.text);
      chatFontStatus('Font removed.', true);
    })
    .catch(function() { chatFontStatus('Removal failed', false); });
}
globalThis.removeChatFont = removeChatFont;

function showLLMStatus(type, message) {
  var el = document.getElementById('llm-status');
  if (!el) return;
  el.style.display = 'block';
  el.className = 'llm-status ' + type;
  el.textContent = message;
}

async function saveProfile(event) {
  var btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Saving...';
  showLLMStatus('loading', 'Saving profile...');

  try {
    var profile = gatherProfile();
    var saveResp = await fetch('/api/llm-settings/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile }),
    });
    var data = await saveResp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/llm', { target: '#chat', swap: 'innerHTML' });
    } else {
      showLLMStatus('error', 'Failed to save: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showLLMStatus('error', 'Failed to save: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Profile';
  }
}

async function testProfileConnection() {
  var btn = document.getElementById('test-connection-btn');
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = 'Testing...';
  showLLMStatus('loading', 'Sending test request...');

  try {
    var profile = gatherProfile();
    var resp = await fetch('/api/llm-settings/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    });
    var data = await resp.json();
    if (data.success) {
      showLLMStatus('success', 'Connection successful! (' + data.latency + 'ms)');
    } else {
      showLLMStatus('error', 'Connection failed: ' + (data.error || 'Unknown error') + (data.latency ? ' (' + data.latency + 'ms)' : ''));
    }
  } catch (e) {
    showLLMStatus('error', 'Connection failed: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test Connection';
  }
}

function showIgTestStatus(kind, message, imageDataUrl) {
  var wrap = document.getElementById('ig-test-status');
  if (!wrap) return;
  wrap.style.display = '';
  var text = document.getElementById('ig-test-status-text');
  if (text) {
    text.textContent = message;
    text.style.color = kind === 'success' ? 'var(--c-success)' : (kind === 'error' ? 'var(--c-error)' : '');
  }
  var img = document.getElementById('ig-test-preview');
  if (img) {
    if (imageDataUrl) {
      img.src = imageDataUrl;
      img.style.display = '';
    } else {
      img.style.display = 'none';
    }
  }
}

// Image generator test button (Settings > Vision > Generators). Reads the
// live form — same fields the fragment's save collects — so a hookup can
// be tested before it is saved. Must live here, not the fragment's inline
// script: HTMX does not reliably re-execute inline scripts in swapped
// fragments.
async function testImageGenConnection(id) {
  var btn = document.getElementById('ig-test-btn');
  if (!btn) return;
  var provider = document.getElementById('ig-provider').value;
  var generator = {
    id: id,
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

  btn.disabled = true;
  btn.textContent = 'Testing...';
  showIgTestStatus('loading', 'Generating a test image...');
  try {
    var resp = await fetch('/api/image-gen-settings/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generator: generator })
    });
    var data = await resp.json();
    if (data.success) {
      showIgTestStatus('success', 'Image generated (' + data.latency + 'ms)', data.imageDataUrl);
    } else {
      showIgTestStatus('error', 'Failed: ' + (data.error || 'Unknown error') + (data.latency ? ' (' + data.latency + 'ms)' : ''));
    }
  } catch (e) {
    showIgTestStatus('error', 'Request failed: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test';
  }
}

// Duplicate an LLM profile from its hub card. The clone happens
// server-side (credentials never round-trip masked); landing in the
// copy's editor is the point — the usual next step is swapping the model.
async function duplicateLLMProfile(profileId) {
  try {
    var resp = await fetch('/api/llm-settings/duplicate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: profileId })
    });
    var data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/llm/' + data.profileId, { target: '#chat', swap: 'innerHTML' });
    } else {
      showLLMStatus('error', 'Failed to duplicate: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showLLMStatus('error', 'Failed to duplicate: ' + e.message);
  }
}

// Duplicate an image generator from its hub card — same server-side
// clone, then straight into the copy's editor.
async function duplicateImageGenSlot(id) {
  try {
    var resp = await fetch('/api/image-gen-settings/duplicate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id })
    });
    var data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/vision/image-gen/' + data.generatorId, { target: '#chat', swap: 'innerHTML' });
    }
  } catch (e) {
    console.error('Failed to duplicate generator:', e);
  }
}

// Duplicate an audio (voice) profile from its hub card — server-side
// clone of the full profile (providers, keys, pronunciation, corrections),
// then straight into the copy's editor.
async function duplicateAudioProfile(kind, id) {
  try {
    const data = await postSettings('/api/voice/settings/duplicate', { kind: kind, id: id });
    const page = kind === 'listening'
      ? '/fragments/settings/voice/listening/' + data.id
      : '/fragments/settings/voice/' + data.id;
    htmx.ajax('GET', page, { target: '#chat', swap: 'innerHTML' });
    showToast('Copied');
  } catch (e) {
    showToast('Failed to copy: ' + e.message, 'error');
  }
}

function showCapTestStatus(kind, message, caption) {
  var wrap = document.getElementById('cap-test-status');
  if (!wrap) return;
  wrap.style.display = '';
  var text = document.getElementById('cap-test-status-text');
  if (text) {
    text.textContent = message;
    text.style.color = kind === 'success' ? 'var(--c-success)' : (kind === 'error' ? 'var(--c-error)' : '');
  }
  var cap = document.getElementById('cap-test-caption');
  if (cap) {
    if (caption) {
      cap.textContent = '"' + caption + '"';
      cap.style.display = '';
    } else {
      cap.style.display = 'none';
    }
  }
}

// Captioning test button (Settings > Vision > Captioning). Reads the live
// form — same fields the section's save collects — so a hookup can be
// tested before it is saved. Lives here per the HTMX inline-script rule.
function toggleCaptionerProvider() {
  var provider = document.getElementById('cap-provider').value;
  document.getElementById('cap-gemini-section').style.display = provider === 'gemini' ? '' : 'none';
  document.getElementById('cap-openrouter-section').style.display = provider === 'openrouter' ? '' : 'none';
  document.getElementById('cap-custom-section').style.display = provider === 'custom' ? '' : 'none';
}

// Gather the captioner editor form into a config object. Shared by Test
// (tests the FORM values — no save or activation needed) and Save.
function gatherCaptionerForm() {
  var provider = document.getElementById('cap-provider').value;
  var captioner = {
    id: document.getElementById('cap-id').value,
    name: document.getElementById('cap-name').value.trim(),
    provider: provider,
    instructions: document.getElementById('cap-instructions').value.trim() || undefined,
    settings: {},
  };
  if (provider === 'gemini') {
    captioner.settings.gemini = {
      apiKey: document.getElementById('cap-gemini-key').value,
      model: document.getElementById('cap-gemini-model').value,
    };
  } else if (provider === 'custom') {
    captioner.settings.custom = {
      baseUrl: document.getElementById('cap-custom-baseurl').value,
      model: document.getElementById('cap-custom-model').value,
      apiKey: document.getElementById('cap-custom-key').value || undefined,
    };
  } else {
    captioner.settings.openrouter = {
      apiKey: document.getElementById('cap-or-key').value,
      model: document.getElementById('cap-or-model').value,
      baseUrl: document.getElementById('cap-or-baseurl').value,
    };
  }
  return captioner;
}

async function saveCaptioner() {
  var captioner = gatherCaptionerForm();
  if (!captioner.name) {
    showToast('Give the captioner a name first.', 'warning');
    return;
  }
  try {
    var resp = await fetch('/api/image-gen-settings/captioner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ captioner: captioner }),
    });
    var data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/vision/captioner/' + encodeURIComponent(captioner.id), { target: '#chat', swap: 'innerHTML' });
      showToast('Captioner saved');
    } else {
      showToast('Failed: ' + (data.error || 'Unknown error'), 'error');
    }
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

async function testCaptionerConnection() {
  var btn = document.getElementById('cap-test-btn');
  if (!btn) return;
  var captioner = gatherCaptionerForm();
  var captioning = { enabled: true, provider: captioner.provider, instructions: captioner.instructions };
  if (captioner.provider === 'gemini') captioning.gemini = captioner.settings.gemini;
  else if (captioner.provider === 'custom') captioning.custom = captioner.settings.custom;
  else captioning.openrouter = captioner.settings.openrouter;

  btn.disabled = true;
  btn.textContent = 'Testing...';
  showCapTestStatus('loading', 'Captioning a tiny test image...');
  try {
    // captionerId lets the server un-mask secrets against the SAVED copy
    // of this profile — the form renders masked keys.
    var resp = await fetch('/api/image-gen-settings/captioning-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ captioning: captioning, captionerId: captioner.id })
    });
    var data = await resp.json();
    if (data.success) {
      showCapTestStatus('success', 'Captioned in ' + data.latency + 'ms — it described the test image as:', data.caption);
    } else {
      showCapTestStatus('error', 'Failed: ' + (data.error || 'Unknown error') + (data.latency ? ' (' + data.latency + 'ms)' : ''));
    }
  } catch (e) {
    showCapTestStatus('error', 'Request failed: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test';
  }
}

// id omitted = the editor's own profile (reads #cap-id).
async function activateCaptioner(id) {
  var captionerId = id || document.getElementById('cap-id')?.value;
  if (!captionerId) return;
  try {
    var resp = await fetch('/api/image-gen-settings/captioner/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: captionerId }),
    });
    var data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/vision/generators', { target: '#chat', swap: 'innerHTML' });
    } else {
      showToast('Failed: ' + (data.error || 'Unknown error'), 'error');
    }
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

async function deleteCaptioner(id) {
  var btn = document.getElementById('cap-delete-btn');
  var captionerId = id || document.getElementById('cap-id')?.value;
  if (!captionerId) return;
  // Two-step confirm on the button (the profile-delete pattern) when
  // called from the editor; card callers pass an id and skip the confirm.
  if (!id && btn) {
    if (!btn.dataset.confirming) {
      btn.dataset.confirming = 'true';
      btn.textContent = 'Confirm Delete?';
      setTimeout(function () {
        btn.dataset.confirming = '';
        btn.textContent = 'Delete';
      }, 3000);
      return;
    }
  }
  try {
    var resp = await fetch('/api/image-gen-settings/captioner/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: captionerId }),
    });
    var data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/vision/generators', { target: '#chat', swap: 'innerHTML' });
    } else {
      showToast('Failed: ' + (data.error || 'Unknown error'), 'error');
    }
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

async function duplicateCaptioner(id) {
  if (!id) return;
  try {
    var resp = await fetch('/api/image-gen-settings/captioner/duplicate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id }),
    });
    var data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/vision/generators', { target: '#chat', swap: 'innerHTML' });
    } else {
      showToast('Failed: ' + (data.error || 'Unknown error'), 'error');
    }
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

async function setCaptioningEnabled(enabled) {
  try {
    await fetch('/api/image-gen-settings/captioner/enabled', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: enabled }),
    });
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

async function setAsActive(profileId) {
  showLLMStatus('loading', 'Switching active profile...');
  try {
    var resp = await fetch('/api/llm-settings/set-active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId }),
    });
    var data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/llm', { target: '#chat', swap: 'innerHTML' });
    } else {
      showLLMStatus('error', 'Failed to switch: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showLLMStatus('error', 'Failed to switch: ' + e.message);
  }
}

async function deleteProfile(profileId) {
  var btn = document.getElementById('delete-profile-btn');
  if (!btn) return;
  if (!btn.dataset.confirming) {
    btn.dataset.confirming = 'true';
    btn.textContent = 'Confirm Delete?';
    btn.classList.add('btn--danger');
    btn.classList.remove('btn--ghost');
    setTimeout(function() {
      if (btn.dataset.confirming) {
        delete btn.dataset.confirming;
        btn.textContent = 'Delete Profile';
        btn.classList.remove('btn--danger');
        btn.classList.add('btn--ghost');
      }
    }, 3000);
    return;
  }
  delete btn.dataset.confirming;
  btn.disabled = true;
  btn.textContent = 'Deleting...';
  showLLMStatus('loading', 'Deleting profile...');

  try {
    var resp = await fetch('/api/llm-settings', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    var settings = await resp.json();

    if (settings.profiles.length <= 1) {
      showLLMStatus('error', 'Cannot delete the only profile.');
      btn.disabled = false;
      btn.textContent = 'Delete Profile';
      btn.classList.remove('btn--danger');
      btn.classList.add('btn--ghost');
      return;
    }

    settings.profiles = settings.profiles.filter(function(p) { return p.id !== profileId; });
    if (settings.activeProfileId === profileId) {
      settings.activeProfileId = settings.profiles[0].id;
    }

    var saveResp = await fetch('/api/llm-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    var data = await saveResp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/llm', { target: '#chat', swap: 'innerHTML' });
    } else {
      showLLMStatus('error', 'Failed to delete: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showLLMStatus('error', 'Failed to delete: ' + e.message);
  }
}

/**
 * Initialize the LLM profile edit form after HTMX swap.
 * Sets up provider note visibility based on the current provider.
 */
function initLLMProfileEdit() {
  if (!document.getElementById('llm-provider')) return; // not on the profile edit page
  var presets = getLLMProviderPresets();
  var provider = document.getElementById('llm-provider').value;
  var preset = presets ? presets[provider] : null;
  var thinkingNote = document.getElementById('thinking-provider-note');
  if (thinkingNote && preset) {
    thinkingNote.style.display = preset.supportsThinking ? 'none' : 'block';
  }
}

// Re-initialize after HTMX swaps the profile edit form
document.body.addEventListener('htmx:afterSwap', function(e) {
  if (e.detail.target?.id === 'chat') {
    initLLMProfileEdit();
  }
});

// Also initialize on DOMContentLoaded for full page loads
document.addEventListener('DOMContentLoaded', initLLMProfileEdit);

// Expose LLM profile functions to global scope for onclick handlers in HTML.
// psycheros.js is loaded as a module, so top-level declarations are module-scoped.
globalThis.toggleApiKeyVisibility = toggleApiKeyVisibility;
globalThis.onProviderChange = onProviderChange;
globalThis.saveProfile = saveProfile;
globalThis.testProfileConnection = testProfileConnection;
globalThis.testImageGenConnection = testImageGenConnection;
globalThis.toggleCaptionerProvider = toggleCaptionerProvider;
globalThis.saveCaptioner = saveCaptioner;
globalThis.testCaptionerConnection = testCaptionerConnection;
globalThis.activateCaptioner = activateCaptioner;
globalThis.deleteCaptioner = deleteCaptioner;
globalThis.duplicateCaptioner = duplicateCaptioner;
globalThis.setCaptioningEnabled = setCaptioningEnabled;
globalThis.duplicateLLMProfile = duplicateLLMProfile;
globalThis.duplicateImageGenSlot = duplicateImageGenSlot;
globalThis.duplicateAudioProfile = duplicateAudioProfile;
globalThis.updatePersistentReasoningWarnings = updatePersistentReasoningWarnings;
globalThis.setAsActive = setAsActive;
globalThis.deleteProfile = deleteProfile;

// =============================================================================
// External Connections — moved from inline script for HTMX swap reliability.
// Inline scripts in HTMX-swapped fragments don't reliably re-execute on
// subsequent swaps, so these functions live here where they persist across
// all fragment swaps.
// =============================================================================

// --- Tab switching ---

function switchConnectionsTab(tab) {
  document.querySelectorAll('.connections-nav-tab').forEach(function(t) {
    t.classList.toggle('active', t.dataset.tab === tab);
  });
  document.querySelectorAll('.connections-tab-panel').forEach(function(p) {
    p.style.display = p.id === 'connections-tab-' + tab ? '' : 'none';
  });
  // Start/stop BLE status polling when switching to/from BLE tab
  if (tab === 'ble') {
    startBLEStatusPolling();
  } else {
    stopBLEStatusPolling();
  }
}

// --- Web Search ---

function showWsStatus(type, message) {
  var el = document.getElementById('ws-status');
  if (!el) return;
  el.style.display = 'block';
  el.className = 'llm-status ' + type;
  el.textContent = message;
}

function getSelectedProvider() {
  var checked = document.querySelector('input[name="ws-provider"]:checked');
  return checked ? checked.value : 'disabled';
}

async function saveWebSearchSettings(event) {
  var btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Saving...';
  showWsStatus('loading', 'Saving settings...');

  try {
    var settings = {
      provider: getSelectedProvider(),
      tavilyApiKey: document.getElementById('ws-tavily-key')?.value.trim() || '',
      braveApiKey: document.getElementById('ws-brave-key')?.value.trim() || '',
    };
    var resp = await fetch('/api/web-search-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    var data = await resp.json();
    if (data.success) {
      showWsStatus('success', 'Settings saved successfully.');
    } else {
      showWsStatus('error', 'Failed to save: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showWsStatus('error', 'Failed to save: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Settings';
  }
}

var wsResetPending = false;

async function resetWebSearchDefaults(event) {
  var btn = event.currentTarget;
  if (!wsResetPending) {
    wsResetPending = true;
    btn.textContent = 'Confirm Reset?';
    btn.classList.add('btn--danger');
    btn.classList.remove('btn--ghost');
    setTimeout(function() {
      if (wsResetPending) {
        wsResetPending = false;
        btn.textContent = 'Reset to Defaults';
        btn.classList.remove('btn--danger');
        btn.classList.add('btn--ghost');
      }
    }, 3000);
    return;
  }
  wsResetPending = false;
  btn.textContent = 'Resetting...';
  btn.disabled = true;
  showWsStatus('loading', 'Resetting to defaults...');

  try {
    var resp = await fetch('/api/web-search-settings/reset', { method: 'POST' });
    var data = await resp.json();
    if (data.success) {
      htmx.ajax('GET', '/fragments/settings/connections', { target: '#chat', swap: 'innerHTML' });
    } else {
      showWsStatus('error', 'Failed to reset: ' + (data.error || 'Unknown error'));
      btn.disabled = false;
      btn.textContent = 'Reset to Defaults';
      btn.classList.remove('btn--danger');
      btn.classList.add('btn--ghost');
    }
  } catch (e) {
    showWsStatus('error', 'Failed to reset: ' + e.message);
    btn.disabled = false;
    btn.textContent = 'Reset to Defaults';
    btn.classList.remove('btn--danger');
    btn.classList.add('btn--ghost');
  }
}

// --- BLE Device Management ---

/** XML name validation: must start with letter/underscore, then letters/digits/hyphens/underscores/periods. */
var XML_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_.-]*$/;

function addBLEDeviceRow() {
  var list = document.getElementById('ble-devices-list');
  if (!list) return;
  var tmpl = document.getElementById('ble-blank-device-row');
  if (!tmpl) return;
  var clone = tmpl.content.cloneNode(true);
  list.appendChild(clone);
}

function showBLEDevicesStatus(type, msg) {
  var el = document.getElementById('ble-devices-status');
  if (!el) return;
  el.style.display = 'block';
  el.className = 'llm-status ' + type;
  el.textContent = msg;
}

async function saveBLEDevices() {
  var rows = document.querySelectorAll('#ble-devices-list .ble-device-row');
  var devices = [];
  var errors = [];

  rows.forEach(function(row) {
    var id = (row.querySelector('[data-field="id"]')?.value || '').trim();
    var name = (row.querySelector('[data-field="name"]')?.value || '').trim();
    var type = (row.querySelector('[data-field="type"]')?.value || 'ble').trim();
    var enabled = row.querySelector('[data-field="enabled"]')?.checked ?? true;
    if (!id) return;

    // Collect stream configs from the collapsible section
    var streams = {};
    row.querySelectorAll('[data-stream-id]').forEach(function(el) {
      var streamId = el.dataset.streamId;
      if (!streams[streamId]) streams[streamId] = {};
      if (el.dataset.streamField === 'xmlTag') {
        var tagVal = el.value.trim() || streamId;
        if (!XML_NAME_RE.test(tagVal)) {
          errors.push('Invalid XML tag "' + tagVal + '" for stream ' + streamId +
            ': must start with a letter or underscore, followed by letters, digits, hyphens, underscores, or periods.');
        }
        streams[streamId].xmlTag = tagVal;
      } else if (el.dataset.streamField === 'enabled') {
        streams[streamId].enabled = el.checked;
      }
    });
    // Fill in labels from the span next to each stream
    row.querySelectorAll('[data-stream-id][data-stream-field="xmlTag"]').forEach(function(el) {
      var streamId = el.dataset.streamId;
      var labelSpan = el.closest('div')?.querySelector('span');
      if (labelSpan && streams[streamId]) {
        streams[streamId].label = labelSpan.textContent.trim();
      }
    });

    devices.push({
      id: id,
      name: name,
      type: type,
      enabled: enabled,
      ...(Object.keys(streams).length > 0 ? { streams: streams } : {}),
    });
  });

  if (errors.length > 0) {
    showBLEDevicesStatus('error', errors[0]);
    return;
  }

  showBLEDevicesStatus('loading', 'Saving devices...');
  try {
    var resp = await fetch('/api/ble-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devices: devices }),
    });
    var data = await resp.json();
    if (data.success) {
      showBLEDevicesStatus('success', 'Devices saved.');
    } else {
      showBLEDevicesStatus('error', 'Failed: ' + (data.error || 'Unknown error'));
    }
  } catch (e) {
    showBLEDevicesStatus('error', 'Failed: ' + e.message);
  }
}

// --- BLE Connection Status Polling ---

var bleStatusInterval = null;

function startBLEStatusPolling() {
  stopBLEStatusPolling();
  updateBLEStatusBadges(); // immediate check
  bleStatusInterval = setInterval(updateBLEStatusBadges, 5000);
}

function stopBLEStatusPolling() {
  if (bleStatusInterval) {
    clearInterval(bleStatusInterval);
    bleStatusInterval = null;
  }
}

async function updateBLEStatusBadges() {
  try {
    var resp = await fetch('/api/ble-status');
    if (!resp.ok) return;
    var data = await resp.json();
    var connectedIds = data.connectedIds || [];
    // Update badges on both BLE settings (ble-device-row) and SA settings (llm-field) pages
    document.querySelectorAll('[data-device-id]').forEach(function(container) {
      var badge = container.querySelector('.ble-status-badge');
      if (!badge) return;
      var isConnected = connectedIds.indexOf(container.dataset.deviceId) !== -1;
      badge.textContent = isConnected ? 'Connected' : 'Disconnected';
      badge.style.background = isConnected ? 'rgba(76,175,80,0.15)' : 'rgba(158,158,158,0.15)';
      badge.style.color = isConnected ? '#4CAF50' : '#9E9E9E';
    });
  } catch (_) {
    // Silently ignore — polling will retry
  }
}

// --- Web Search Radio Initialization ---

function initWebSearchRadios() {
  var radios = document.querySelectorAll('input[name="ws-provider"]');
  if (radios.length === 0) return; // not on the connections page
  radios.forEach(function(radio) {
    // Remove old listener by cloning (simple dedup)
    var clone = radio.cloneNode(true);
    radio.parentNode.replaceChild(clone, radio);
    clone.addEventListener('change', function() {
      var tavily = document.getElementById('ws-tavily-section');
      var brave = document.getElementById('ws-brave-section');
      if (!tavily || !brave) return;
      tavily.style.display = clone.value === 'tavily' ? '' : 'none';
      brave.style.display = clone.value === 'brave' ? '' : 'none';
    });
  });
}

// Re-initialize after HTMX swaps the connections or SA settings page
document.body.addEventListener('htmx:afterSwap', function(e) {
  if (e.detail.target?.id === 'chat') {
    initWebSearchRadios();
    // Start BLE status polling on SA settings page (has wearable data section)
    if (document.querySelector('[data-sa-device]')) {
      startBLEStatusPolling();
    } else if (!document.getElementById('connections-tab-ble')) {
      stopBLEStatusPolling();
    }
  }
});

// Also initialize on DOMContentLoaded for full page loads
document.addEventListener('DOMContentLoaded', function() {
  initWebSearchRadios();
  // Start BLE status polling on SA settings page for full page loads
  if (document.querySelector('[data-sa-device]')) {
    startBLEStatusPolling();
  }
});

// --- SA Settings ---

async function saveSASettings() {
  var enabledEl = document.getElementById('sa-enabled');
  var enabled = enabledEl ? enabledEl.checked : true;

  // Collect wearable stream toggles
  var streamToggles = {};
  document.querySelectorAll('[data-sa-device][data-sa-stream]').forEach(function(el) {
    var deviceId = el.dataset.saDevice;
    var streamId = el.dataset.saStream;
    var checked = el.checked;
    if (!streamToggles[deviceId]) streamToggles[deviceId] = {};
    streamToggles[deviceId][streamId] = { enabled: checked };
  });

  try {
    var res = await fetch('/api/sa-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: enabled, streamToggles: streamToggles }),
    });
    var data = await res.json();
    var el = document.getElementById('sa-settings-status');
    if (!el) return;
    if (data.success) {
      el.className = 'settings-status visible success';
      el.textContent = 'Settings saved successfully';
      setTimeout(function() { el.className = 'settings-status'; }, 3000);
    } else {
      el.className = 'settings-status visible error';
      el.textContent = data.error || 'Failed to save settings';
      setTimeout(function() { el.className = 'settings-status'; }, 3000);
    }
  } catch (e) {
    var el = document.getElementById('sa-settings-status');
    if (el) {
      el.className = 'settings-status visible error';
      el.textContent = 'Failed to save settings';
      setTimeout(function() { el.className = 'settings-status'; }, 3000);
    }
  }
}

// Expose External Connections + SA functions to global scope for onclick handlers.
globalThis.switchConnectionsTab = switchConnectionsTab;
globalThis.addBLEDeviceRow = addBLEDeviceRow;
globalThis.showBLEDevicesStatus = showBLEDevicesStatus;
globalThis.saveBLEDevices = saveBLEDevices;
globalThis.showWsStatus = showWsStatus;
globalThis.saveWebSearchSettings = saveWebSearchSettings;
globalThis.resetWebSearchDefaults = resetWebSearchDefaults;
globalThis.saveSASettings = saveSASettings;

// --- Flux nervous-system settings ---
// Lives here (not inline in the fragment) so the functions persist
// across HTMX fragment swaps — the card is loaded via hx-get into #chat,
// and inline <script> tags don't reliably re-execute after a swap.
async function saveFluxSettings() {
  function num(id, fallback) {
    var el = document.getElementById(id);
    if (!el || el.value === '') return fallback;
    var v = parseFloat(el.value);
    return isNaN(v) ? fallback : v;
  }
  var profileId = document.getElementById('flux-profile');
  var body = {
    enabled: document.getElementById('flux-enabled').checked,
    profileId: profileId ? (profileId.value || null) : null,
    shorthandIdentity: (document.getElementById('flux-identity') || {}).value || undefined,
    customInstructions: (document.getElementById('flux-custom-instructions') || {}).value || undefined,
    baseTickMs: Math.round(num('flux-base-tick', 3) * 1000),
    minTickMs: Math.round(num('flux-min-tick', 1) * 1000),
    maxTickMs: Math.round(num('flux-max-tick', 30) * 1000),
    arousalInfluence: num('flux-arousal', 0.3),
    quietThresholdMs: Math.round(num('flux-quiet', 5) * 60000),
    retentionDays: num('flux-retention', 7),
    reverieCadenceMs: Math.round(num('flux-reverie-cadence', 3) * 60000),
    ambientSpeechMs: Math.round(num('flux-musing', 2) * 60000),
    dreamPaceMs: Math.round(num('flux-dream-pace', 10) * 60000),
    dreamCycleFragments: num('flux-dream-cycle', 7),
    compactionCadenceMs: Math.round(num('flux-compaction', 15) * 60000),
    longformCompactionCadenceMs: Math.round(num('flux-compaction-long', 60) * 60000),
    moodDecayPerSec: num('flux-mood-decay', 0.005),
    baselineDriftPerSec: num('flux-baseline-drift', 0.0001),
    moodClassifierMaxChars: num('flux-mood-max-chars', 2000),
    promotionThresholds: {
      salience: num('flux-th-salience', 0.5),
      relevance: num('flux-th-relevance', 0.3),
      corroboration: num('flux-th-corroboration', 0.6),
      combined: num('flux-th-combined', 0.5),
      escalation: num('flux-th-escalation', 0.75),
      corroborationWindowMs: Math.round(num('flux-th-window', 5) * 60000)
    },
    familiarityHalfLifeMs: Math.round(num('flux-fam-half-life', 45) * 60000),
    familiarityTopK: num('flux-fam-topk', 3),
    familiarityRatioThreshold: num('flux-fam-ratio', 1.3),
    familiarityFullRatio: num('flux-fam-full', 1.7),
    familiarityMaxEntries: num('flux-fam-max', 64),
    familiarityMinPoolSize: num('flux-fam-minpool', 4),
    thalamusSlotMs: Math.round(num('flux-th-slot', 3) * 1000),
    thalamusFlushMass: num('flux-th-mass', 1.6),
    thalamusReflexThreshold: num('flux-th-reflex', 0.7),
    thalamusHoldCooldownMs: Math.round(num('flux-th-hold', 60) * 1000)
  };
  // Model hookups — each card's fields ride data-hookup="<job>.<field>".
  // An all-empty card is OMITTED (no entry = ride the profile worker);
  // a masked/blank API key round-trips and the server preserves the
  // stored real key.
  var hookups = {};
  document.querySelectorAll('[data-hookup]').forEach(function(el) {
    var parts = el.getAttribute('data-hookup').split('.');
    var job = parts[0], field = parts.slice(1).join('.');
    var v;
    if (el.type === 'checkbox') v = el.checked;
    else if (el.type === 'number') { v = el.value === '' ? undefined : parseFloat(el.value); }
    else v = el.value;
    if (!hookups[job]) hookups[job] = {};
    hookups[job][field] = v;
  });
  var hookupEntries = {};
  Object.keys(hookups).forEach(function(job) {
    var h = hookups[job];
    if (!h.url && !h.model) return; // empty card — no entry
    var entry = { url: h.url || '', model: h.model || '' };
    if (h.apiKey) entry.apiKey = h.apiKey;
    if (h.thinkingEnabled === true) entry.thinkingEnabled = true;
    var params = {};
    ['temperature', 'top_p', 'top_k', 'max_tokens'].forEach(function(p) {
      if (h[p] !== undefined && !isNaN(h[p])) params[p] = h[p];
    });
    if (Object.keys(params).length > 0) entry.params = params;
    hookupEntries[job] = entry;
  });
  if (Object.keys(hookupEntries).length > 0) body.modelHookups = hookupEntries;
  // Sensory Organs — card toggles + per-field values
  // (data-so-setting="<organId>.<key>"), plus extra ids without cards.
  var soSettings = {};
  document.querySelectorAll('[data-so-setting]').forEach(function(el) {
    var parts = el.getAttribute('data-so-setting').split('.');
    var v;
    if (el.type === 'checkbox') v = el.checked;
    else if (el.type === 'number') v = parseFloat(el.value);
    else v = el.value;
    if (!soSettings[parts[0]]) soSettings[parts[0]] = {};
    soSettings[parts[0]][parts[1]] = v;
  });
  if (Object.keys(soSettings).length > 0) body.sensoryOrganSettings = soSettings;
  var enabled = [];
  document.querySelectorAll('[data-flux-organ]').forEach(function(el) {
    if (el.checked) enabled.push(el.getAttribute('data-flux-organ'));
  });
  var extra = ((document.getElementById('flux-organs-extra') || {}).value || '')
    .split(',').map(function(s){return s.trim();}).filter(Boolean);
  body.enabledOrgans = enabled.concat(extra);
  var statusEl = document.getElementById('flux-settings-status');
  if (!statusEl) return;
  try {
    var res = await fetch('/api/flux/settings', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body)
    });
    if (res.ok) {
      var data = await res.json();
      statusEl.className = 'settings-status visible success';
      statusEl.textContent = data.applied && data.applied.ok
        ? 'Saved — flux restarted to apply changes.'
        : 'Saved.';
    } else {
      statusEl.className = 'settings-status visible error';
      statusEl.textContent = 'Failed to save (HTTP ' + res.status + ')';
    }
  } catch (e) {
    statusEl.className = 'settings-status visible error';
    statusEl.textContent = 'Failed to save';
  }
  setTimeout(function(){ statusEl.className = 'settings-status'; }, 5000);
}

// Flux settings tabs: General | Hookups | Sensory. Lives
// here, not inline in the fragment — HTMX-swapped inline scripts don't
// reliably re-execute (the house rule).
function moodModelRefresh() {
  var el = document.getElementById('mood-model-status');
  if (!el) return false;
  fetch('/api/flux/mood-model').then(function(r) { return r.json(); }).then(function(st) {
    var active = st.variants.find(function(v) { return v.variant === st.variant; }) || {};
    var bits = [];
    st.variants.forEach(function(v) {
      var label = v.variant + ': ';
      if (v.onDisk) label += 'on disk (' + Math.round(v.bytes / 1048576) + 'MB)';
      else if (v.download && v.download.state === 'downloading') {
        label += 'downloading ' + Math.round(v.download.bytes / 1048576) + 'MB' +
          (v.download.totalBytes ? ' of ' + Math.round(v.download.totalBytes / 1048576) + 'MB' : '');
      } else if (v.download && v.download.state === 'error') label += 'error — ' + v.download.error;
      else label += 'not downloaded';
      bits.push(label);
    });
    el.className = 'settings-status visible ' + (active.onDisk ? 'success' : 'error');
    el.textContent = bits.join(' · ') + (st.repoId ? '' : ' · no repository set');
    if (st.variants.some(function(v) { return v.download && v.download.state === 'downloading'; })) {
      setTimeout(moodModelRefresh, 2000);
    }
  }).catch(function() {});
  return true;
}
globalThis.moodModelRefresh = moodModelRefresh;

function moodModelSave() {
  var repo = document.getElementById('mood-model-repo');
  var variant = document.getElementById('mood-model-variant');
  if (!repo || !variant) return;
  fetch('/api/flux/mood-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoId: repo.value, variant: variant.value }),
  }).then(function(r) { return r.json(); }).then(function(d) {
    moodModelRefresh();
    var el = document.getElementById('mood-model-status');
    if (el && d.message) el.textContent = d.message;
  });
}
globalThis.moodModelSave = moodModelSave;

function moodModelDownload() {
  var repo = document.getElementById('mood-model-repo');
  var variant = document.getElementById('mood-model-variant');
  if (!repo || !variant) return;
  fetch('/api/flux/mood-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ download: true, repoId: repo.value, variant: variant.value }),
  }).then(function(r) { return r.json(); }).then(function(d) {
    var el = document.getElementById('mood-model-status');
    if (el) {
      el.className = 'settings-status visible ' + (d.ok ? 'success' : 'error');
      el.textContent = d.message || (d.ok ? 'download started' : 'failed');
    }
    if (d.ok) setTimeout(moodModelRefresh, 1500);
  });
}
globalThis.moodModelDownload = moodModelDownload;

function switchFluxSettingsTab(tab) {
  document.querySelectorAll('[data-flux-tab]').forEach(function(b) {
    b.classList.toggle('active', b.getAttribute('data-flux-tab') === tab);
  });
  ['general', 'hookups', 'sensory'].forEach(function(name) {
    var panel = document.getElementById('flux-tab-' + name);
    if (panel) panel.style.display = name === tab ? '' : 'none';
  });
}
globalThis.switchFluxSettingsTab = switchFluxSettingsTab;

// Test a hookup card's TYPED values (not saved state) with one tiny
// completion. A masked key round-trips and the server substitutes the
// stored real one.
function testFluxHookup(job, btn) {
  var get = function(field) {
    var el = document.querySelector('[data-hookup="' + job + '.' + field + '"]');
    return el ? el.value : '';
  };
  var thinkEl = document.querySelector('[data-hookup="' + job + '.thinkingEnabled"]');
  btn.disabled = true;
  btn.textContent = 'Testing…';
  fetch('/api/flux/test-hookup', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      job: job,
      url: get('url'),
      model: get('model'),
      apiKey: get('apiKey') || undefined,
      thinkingEnabled: thinkEl ? thinkEl.checked : false
    })
  })
    .then(function(r) { return r.json(); })
    .then(function(data) {
      btn.disabled = false;
      if (data.ok) {
        btn.style.color = 'var(--c-success)';
        btn.textContent = 'OK ' + data.latencyMs + 'ms';
      } else {
        btn.style.color = 'var(--c-error)';
        btn.textContent = 'Failed';
        console.warn('[flux] hookup test (' + job + '):', data.error);
        alert('Hookup test failed for ' + job + ':\n\n' + (data.error || 'unknown error'));
      }
      setTimeout(function() {
        btn.textContent = 'Test';
        btn.style.color = '';
      }, 4000);
    })
    .catch(function(e) {
      btn.disabled = false;
      btn.textContent = 'Test';
      alert('Hookup test failed for ' + job + ': ' + e.message);
    });
}
globalThis.testFluxHookup = testFluxHookup;

// Populate the camera datalist on the Sensory tab from the daemon's
// device enumeration. Best-effort — an empty list leaves free text.
function populateFluxCameraList() {
  var list = document.getElementById('flux-camera-devices');
  if (!list || list.options.length > 0) return;
  fetch('/api/flux/camera-devices')
    .then(function(r) { return r.ok ? r.json() : null; })
    .then(function(data) {
      if (!data || !data.devices || !list.isConnected) return;
      data.devices.forEach(function(d) {
        var opt = document.createElement('option');
        opt.value = d;
        list.appendChild(opt);
      });
    })
    .catch(function() {});
}
globalThis.populateFluxCameraList = populateFluxCameraList;

async function fluxAction(action) {
  var statusEl = document.getElementById('flux-settings-status');
  try {
    var res = await fetch('/api/flux/' + action, { method: 'POST' });
    var data = await res.json();
    if (statusEl) {
      statusEl.className = 'settings-status visible ' + (data.ok ? 'success' : 'error');
      statusEl.textContent = action + ': ' + (data.message || (data.ok ? 'ok' : 'failed'));
    }
    if (data.ok) {
      // Reload the fragment so the Active/Inactive badge and button
      // states reflect the new runtime state.
      var r = await fetch('/fragments/settings/flux');
      if (r.ok) {
        var chat = document.getElementById('chat');
        if (chat) chat.innerHTML = await r.text();
      }
    }
  } catch (e) {
    if (statusEl) {
      statusEl.className = 'settings-status visible error';
      statusEl.textContent = action + ' failed';
    }
  }
  if (statusEl) setTimeout(function(){ statusEl.className = 'settings-status'; }, 4000);
}
globalThis.saveFluxSettings = saveFluxSettings;
globalThis.fluxAction = fluxAction;

// =============================================================================
// Event Rules (Webhooks)
// =============================================================================

function switchSATab(tab) {
  var signalsPanel = document.getElementById('sa-panel-signals');
  var webhooksPanel = document.getElementById('sa-panel-webhooks');
  var signalsTab = document.getElementById('sa-tab-signals');
  var webhooksTab = document.getElementById('sa-tab-webhooks');
  if (!signalsPanel || !webhooksPanel || !signalsTab || !webhooksTab) return;

  if (tab === 'signals') {
    signalsPanel.style.display = '';
    webhooksPanel.style.display = 'none';
    signalsTab.classList.add('sa-tab--active');
    webhooksTab.classList.remove('sa-tab--active');
  } else {
    signalsPanel.style.display = 'none';
    webhooksPanel.style.display = '';
    signalsTab.classList.remove('sa-tab--active');
    webhooksTab.classList.add('sa-tab--active');
  }
}

function addEventRule() {
  var list = document.getElementById('event-rules-list');
  var template = document.getElementById('event-rule-blank-row');
  if (!list || !template) return;
  var clone = template.content.cloneNode(true);
  list.appendChild(clone);
}

function deleteEventRule(button) {
  var card = button.closest('.event-rule-card');
  if (!card) return;
  var ruleId = card.dataset.ruleId;
  if (ruleId) {
    fetch('/api/event-rules/' + ruleId, { method: 'DELETE' })
      .then(function(res) { return res.json(); })
      .then(function(data) {
        if (data.success) card.remove();
      })
      .catch(function() {});
  } else {
    card.remove();
  }
}

async function saveEventRules() {
  var cards = document.querySelectorAll('.event-rule-card');
  var statusEl = document.getElementById('event-rules-status');

  for (var i = 0; i < cards.length; i++) {
    var el = cards[i];
    var ruleId = el.dataset.ruleId;
    var enabled = el.querySelector('[data-rule-enabled]')?.checked ?? true;
    var name = el.querySelector('[data-rule-name]')?.value;
    var streamId = el.querySelector('[data-cond-stream]')?.value;
    var operator = el.querySelector('[data-cond-operator]')?.value;
    var rawValue = el.querySelector('[data-cond-value]')?.value;
    var sustainedRaw = el.querySelector('[data-cond-sustained]')?.value;
    var pulseId = el.querySelector('[data-action-pulse]')?.value;
    var cooldownMin = parseInt(el.querySelector('[data-rule-cooldown]')?.value || '5', 10);

    if (!name || !streamId || !operator || rawValue === undefined || rawValue === '' || !pulseId) {
      if (statusEl) {
        statusEl.className = 'settings-status visible error';
        statusEl.textContent = 'All fields are required for each webhook rule';
        setTimeout(function() { statusEl.className = 'settings-status'; }, 3000);
      }
      return;
    }

    var value = isNaN(Number(rawValue)) ? rawValue : Number(rawValue);
    var condition = { streamId: streamId, operator: operator, value: value };
    if (sustainedRaw && parseInt(sustainedRaw, 10) > 0) {
      condition.sustainedMinutes = parseInt(sustainedRaw, 10);
    }

    var rule = {
      name: name,
      enabled: enabled,
      condition: condition,
      action: { pulseId: pulseId },
      cooldownMinutes: cooldownMin,
    };

    try {
      var method = ruleId ? 'PUT' : 'POST';
      var url = ruleId ? '/api/event-rules/' + ruleId : '/api/event-rules';
      var res = await fetch(url, {
        method: method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rule),
      });
      var data = await res.json();
      if (!data.success) {
        if (statusEl) {
          statusEl.className = 'settings-status visible error';
          statusEl.textContent = data.error || 'Failed to save webhook';
          setTimeout(function() { statusEl.className = 'settings-status'; }, 3000);
        }
        return;
      }
      // Update the DOM element with the new ID for subsequent saves
      if (!ruleId && data.rule?.id) {
        el.dataset.ruleId = data.rule.id;
      }
    } catch (e) {
      if (statusEl) {
        statusEl.className = 'settings-status visible error';
        statusEl.textContent = 'Failed to save webhook';
        setTimeout(function() { statusEl.className = 'settings-status'; }, 3000);
      }
      return;
    }
  }

  if (statusEl) {
    statusEl.className = 'settings-status visible success';
    statusEl.textContent = 'Webhooks saved successfully';
    setTimeout(function() { statusEl.className = 'settings-status'; }, 3000);
  }
}

globalThis.switchSATab = switchSATab;
globalThis.addEventRule = addEventRule;
globalThis.deleteEventRule = deleteEventRule;
globalThis.saveEventRules = saveEventRules;

// =============================================================================
// Voice chat debug panel
// =============================================================================
// General-purpose diagnostic panel for the voice chat pipeline. Captures:
//   - Mic permission flow (Tauri invoke + getUserMedia probe)
//   - WebSocket connection lifecycle (open/close/error)
//   - Walkie-talkie state transitions
//   - TTS frame arrival + decode errors
//   - AudioContext setup + sample-rate mismatches
// Useful for: macOS desktop mic issues, STT/TTS pipeline debugging,
// diagnosing audio glitches (pops, dropouts, format mismatches).
//
// Log entries come from two sources:
//   1. The "Run test" button below (one-shot probe of env + mic + audio + WS)
//   2. voice.js during a real voice chat (live events tagged by category)
// Both routes funnel through appendVoiceDebug(category, message) so the
// panel shows a unified timeline.
//
// State is in-memory; reload clears the log. Intentional — debug sessions
// are short-lived and stale logs would confuse users.

const voiceChatDebugLog = [];

function appendVoiceDebug(category, message) {
  const prefix = category ? `[${category}]` : '';
  const line = `[${new Date().toISOString()}] ${prefix} ${message}`.trim();
  voiceChatDebugLog.push(line);
  // Also surface in the browser console so debug works even when the
  // settings panel isn't open. Tagged the same way for grep-ability.
  console.log(`[voice:${category || 'debug'}] ${message}`);
  const textarea = document.getElementById('voice-chat-debug-log');
  if (textarea) {
    textarea.value = voiceChatDebugLog.join('\n');
    textarea.scrollTop = textarea.scrollHeight;
  }
}

// Re-populate the debug textarea whenever the Audio settings fragment
// renders — events logged during a call (the panel isn't mounted then)
// used to vanish into the in-memory array, leaving a fresh empty panel.
document.body.addEventListener('htmx:afterSwap', function () {
  const textarea = document.getElementById('voice-chat-debug-log');
  if (textarea && voiceChatDebugLog.length) {
    textarea.value = voiceChatDebugLog.join('\n');
    textarea.scrollTop = textarea.scrollHeight;
  }
});

function toggleVoiceChatDebugPanel() {
  // Legacy no-op stub — kept for any cached page that still calls the
  // old name. The real toggle is toggleVoiceChatDebug(checked) below.
  const checkbox = document.getElementById('voice-chat-debug');
  const panel = document.getElementById('voice-chat-debug-panel');
  if (!checkbox || !panel) return;
  panel.style.display = checkbox.checked ? '' : 'none';
}

async function toggleVoiceChatDebug(checked) {
  // Show/hide the panel immediately for responsiveness, then persist.
  const panel = document.getElementById('voice-chat-debug-panel');
  if (panel) panel.style.display = checked ? '' : 'none';
  try {
    await postSettings('/api/voice/settings', { voiceChatDebug: checked });
    showToast(checked ? 'Voice call debug enabled' : 'Voice call debug disabled');
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

function clearVoiceChatDebugLog() {
  voiceChatDebugLog.length = 0;
  const textarea = document.getElementById('voice-chat-debug-log');
  if (textarea) textarea.value = '';
}

// Captioner for live video-call frames — empty string = follow the active
// captioner.
async function setCameraFramesCaptioner(captionerId) {
  try {
    await postSettings('/api/voice/settings', { cameraFramesCaptionerId: captionerId || null });
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

// Top-level toggle: live camera frames in voice calls (the per-call camera
// button only renders when this is on).
async function toggleVoiceCameraFrames(checked) {
  try {
    await postSettings('/api/voice/settings', { cameraFramesEnabled: checked });
    showToast(
      checked
        ? 'Camera frames enabled — the camera button appears on your next call'
        : 'Camera frames disabled',
    );
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}

async function copyVoiceChatDebugLog(btn) {
  const text = voiceChatDebugLog.join('\n');
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const original = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = original; }, 1500);
    }
  } catch (err) {
    console.warn('[voice:debug] copy failed:', err);
    if (btn) {
      const original = btn.textContent;
      btn.textContent = 'Copy failed — select manually';
      setTimeout(() => { btn.textContent = original; }, 2000);
    }
  }
}

async function runVoiceChatTest() {
  appendVoiceDebug('test', '=== Voice chat test started ===');
  appendVoiceDebug('env', `URL: ${window.location.href}`);
  appendVoiceDebug('env', `User agent: ${navigator.userAgent}`);
  appendVoiceDebug('env', `Secure context: ${window.isSecureContext}`);
  const tauriKeys = Object.keys(window).filter((k) => k.toLowerCase().includes('tauri'));
  appendVoiceDebug('env', `window keys containing 'tauri': ${tauriKeys.join(', ') || 'none'}`);

  // --- Native mic-capture plugin probe (Tauri desktop only) ---
  // The plugin streams Int16 PCM frames via a Tauri IPC Channel. We
  // start it, count frames for 2 seconds, then stop. Expected ~100
  // frames at 50Hz (20ms each at 16kHz mono Int16).
  const tauriInvoke = window.__TAURI__?.core?.invoke;
  const TauriChannel = window.__TAURI__?.core?.Channel;
  appendVoiceDebug('mic-perm', `window.__TAURI__.core.invoke available: ${!!tauriInvoke}`);
  appendVoiceDebug('mic-perm', `window.__TAURI__.core.Channel available: ${!!TauriChannel}`);

  if (tauriInvoke && TauriChannel) {
    const channel = new TauriChannel('audio-frame-test');
    let frameCount = 0;
    let firstFrameBytes = 0;
    let firstFrameShape = 'unknown';
    let maxRms = 0;
    let minRms = -1;
    channel.onmessage = (message) => {
      frameCount++;
      let bytes = null;
      if (message instanceof ArrayBuffer) {
        bytes = new Uint8Array(message);
        if (frameCount === 1) {
          firstFrameBytes = message.byteLength;
          firstFrameShape = 'ArrayBuffer';
        }
      } else if (Array.isArray(message)) {
        bytes = new Uint8Array(message);
        if (frameCount === 1) {
          firstFrameBytes = message.length;
          firstFrameShape = 'Array';
        }
      } else if (message && typeof message.length === 'number') {
        bytes = message;
        if (frameCount === 1) {
          firstFrameBytes = message.length;
          firstFrameShape = message.constructor?.name || 'TypedArray';
        }
      } else if (frameCount === 1) {
        firstFrameBytes = 0;
        firstFrameShape = typeof message;
      }
      if (bytes && bytes.length >= 2) {
        let sumSq = 0;
        const sampleCount = bytes.length >> 1;
        for (let j = 0; j < bytes.length - 1; j += 2) {
          let val = bytes[j] | (bytes[j + 1] << 8);
          if (val > 32767) val -= 65536;
          const n = val / 32768;
          sumSq += n * n;
        }
        const rms = Math.sqrt(sumSq / Math.max(sampleCount, 1));
        if (rms > maxRms) maxRms = rms;
        if (rms < minRms || minRms < 0) minRms = rms;
      }
    };
    appendVoiceDebug('mic-perm', "Calling invoke('plugin:psycheros-mic-capture|start_capture')...");
    try {
      await tauriInvoke('plugin:psycheros-mic-capture|start_capture', { onFrame: channel });
      appendVoiceDebug('mic-perm', 'start_capture returned OK — listening for 2 seconds');
      await new Promise((r) => setTimeout(r, 2000));
      await tauriInvoke('plugin:psycheros-mic-capture|stop_capture');
      appendVoiceDebug(
        'mic-perm',
        `native capture OK — ${frameCount} frames in 2s (first frame: ${firstFrameBytes} bytes, shape: ${firstFrameShape}, RMS range: ${minRms.toFixed(4)}–${maxRms.toFixed(4)})`,
      );
    } catch (err) {
      const detail = err && err.message ? err.message : String(err);
      appendVoiceDebug('mic-perm', `native capture FAILED: ${detail}`);
      // Best-effort stop in case start succeeded but something else failed
      try {
        await tauriInvoke('plugin:psycheros-mic-capture|stop_capture');
      } catch {}
    }
  } else {
    appendVoiceDebug('mic-perm', 'Skipping native capture probe — not in desktop app context or no Channel API');
  }

  // --- getUserMedia probe ---
  // Differentiate the two failure modes so we know whether the whole
  // mediaDevices surface is missing or just getUserMedia:
  //   - "navigator.mediaDevices is undefined" → API surface missing entirely
  //   - "mediaDevices present but getUserMedia undefined" → surface exists,
  //     just the capture method is gated (different fix)
  if (typeof navigator.mediaDevices === 'undefined') {
    appendVoiceDebug('mic', 'navigator.mediaDevices is undefined — entire API surface missing');
    appendVoiceDebug('mic', `navigator.mediaDevices type: ${typeof navigator.mediaDevices}`);
    // Also enumerate any media-related navigator keys we can see.
    const mediaKeys = Object.getOwnPropertyNames(Object.getPrototypeOf(navigator)).filter(
      (k) => k.toLowerCase().includes('media') || k.toLowerCase().includes('audio'),
    );
    appendVoiceDebug('mic', `navigator prototype media/audio keys: ${mediaKeys.join(', ') || 'none'}`);
  } else if (typeof navigator.mediaDevices.getUserMedia !== 'function') {
    appendVoiceDebug('mic', `navigator.mediaDevices present but getUserMedia is ${typeof navigator.mediaDevices.getUserMedia} (expected function)`);
    appendVoiceDebug('mic', `mediaDevices keys: ${Object.keys(navigator.mediaDevices).join(', ')}`);
  } else {
    appendVoiceDebug('mic', 'Probing navigator.mediaDevices.getUserMedia...');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const tracks = stream.getTracks();
      appendVoiceDebug('mic', `getUserMedia succeeded — ${tracks.length} track(s)`);
      tracks.forEach((t) => {
        appendVoiceDebug('mic', `  track: label="${t.label}" kind=${t.kind} enabled=${t.enabled}`);
        const settings = t.getSettings ? t.getSettings() : {};
        appendVoiceDebug('mic', `  settings: sampleRate=${settings.sampleRate ?? 'n/a'} channelCount=${settings.channelCount ?? 'n/a'} echoCancellation=${settings.echoCancellation ?? 'n/a'}`);
        t.stop();
      });
    } catch (err) {
      const detail = err && err.name ? `${err.name}: ${err.message || 'no message'}` : String(err);
      appendVoiceDebug('mic', `getUserMedia FAILED: ${detail}`);
    }
  }

  // --- AudioContext probe (catches sample-rate mismatches that cause pops) ---
  appendVoiceDebug('audio', 'Probing AudioContext...');
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      appendVoiceDebug('audio', 'AudioContext API NOT available');
    } else {
      const ctx = new AC();
      await ctx.resume().catch(() => {});
      appendVoiceDebug('audio', `AudioContext state=${ctx.state} sampleRate=${ctx.sampleRate} baseLatency=${ctx.baseLatency ?? 'n/a'}${ctx.outputLatency ? ' outputLatency=' + ctx.outputLatency : ''}`);
      // Play a 200ms soft sine pulse to confirm output routing works.
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0.05;
      osc.frequency.value = 440;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      setTimeout(() => { try { osc.stop(); ctx.close(); } catch {} }, 250);
      appendVoiceDebug('audio', 'Test tone scheduled (440Hz, 200ms, 5% gain) — should hear a soft beep');
    }
  } catch (err) {
    const detail = err && err.message ? err.message : String(err);
    appendVoiceDebug('audio', `AudioContext FAILED: ${detail}`);
  }

  // --- Voice endpoint probe (catches routing/proxy/auth issues) ---
  appendVoiceDebug('ws', 'Probing /api/voice/status endpoint...');
  try {
    // Use a relative URL so it inherits the page's protocol + host —
    // fetch needs http/https, not ws/wss. Earlier versions built the
    // URL with the WS scheme which silently failed with "Failed to fetch".
    const resp = await fetch('/api/voice/status', { headers: { 'Accept': 'application/json' } });
    appendVoiceDebug('ws', `GET /api/voice/status → ${resp.status} ${resp.statusText}`);
    if (resp.ok) {
      const body = await resp.json().catch(() => null);
      appendVoiceDebug('ws', `voice status: ${JSON.stringify(body)}`);
    }
  } catch (err) {
    const detail = err && err.message ? err.message : String(err);
    appendVoiceDebug('ws', `voice status probe FAILED: ${detail}`);
  }

  appendVoiceDebug('test', '=== Test complete ===');
}

globalThis.appendVoiceDebug = appendVoiceDebug;
globalThis.toggleVoiceChatDebugPanel = toggleVoiceChatDebugPanel;
globalThis.toggleVoiceChatDebug = toggleVoiceChatDebug;
globalThis.toggleVoiceCameraFrames = toggleVoiceCameraFrames;
globalThis.setCameraFramesCaptioner = setCameraFramesCaptioner;
globalThis.clearVoiceChatDebugLog = clearVoiceChatDebugLog;
globalThis.copyVoiceChatDebugLog = copyVoiceChatDebugLog;
globalThis.runVoiceChatTest = runVoiceChatTest;

// =============================================================================
// Embedding Settings (Model Settings > Embeddings tab)
// =============================================================================

/**
 * Read the active repo id from the dropdown or custom-repo field.
 */
function getActiveEmbeddingRepoId() {
  const sel = document.getElementById('embedding-preset');
  if (!sel) return '';
  if (sel.value === '__custom__') {
    const custom = document.getElementById('embedding-custom-repo');
    return custom ? normalizeRepoId(custom.value.trim()) : '';
  }
  return sel.value;
}

/**
 * Accept either a bare repo id ("BAAI/bge-small-en-v1.5") or a full
 * huggingface URL and normalize to the repo id form.
 */
function normalizeRepoId(input) {
  if (!input) return '';
  const stripped = input.replace(/^https?:\/\/(www\.)?huggingface\.co\//i, '');
  return stripped.replace(/\/$/, '').trim();
}

/**
 * Read embedded JSON blobs.
 */
function readEmbeddingData() {
  const presetsJson = document.getElementById('embedding-presets-data');
  const downloadedJson = document.getElementById('embedding-downloaded-data');
  const activeJson = document.getElementById('embedding-active-data');
  let presets = [];
  let downloaded = [];
  let active = { modelRepoId: '', dimension: 0, downloaded: false, downloadSizeMb: null };
  try {
    if (presetsJson) presets = JSON.parse(presetsJson.textContent || '[]');
  } catch (err) { console.warn('parse presets', err); }
  try {
    if (downloadedJson) downloaded = JSON.parse(downloadedJson.textContent || '[]');
  } catch (err) { console.warn('parse downloaded', err); }
  try {
    if (activeJson) active = JSON.parse(activeJson.textContent || '{}');
  } catch (err) { console.warn('parse active', err); }
  return { presets, downloaded, active };
}

/**
 * Refresh the inline download button / "downloaded" badge to match the
 * currently-selected model. Called on dropdown change and on custom-repo
 * input (debounced).
 */
function refreshDownloadUi() {
  const { presets, downloaded } = readEmbeddingData();
  const repoId = getActiveEmbeddingRepoId();
  const preset = presets.find((p) => p.repoId === repoId);
  const isDownloaded = downloaded.includes(repoId);

  const inlineWrap = document.getElementById('embedding-download-inline');
  const badge = document.getElementById('embedding-downloaded-badge');
  const nameLabel = document.getElementById('embedding-download-name');
  const statusEl = document.getElementById('embedding-download-status');

  if (isDownloaded) {
    if (inlineWrap) inlineWrap.style.display = 'none';
    if (badge) {
      badge.style.display = '';
      badge.innerHTML = `✓ <strong>${
        escapeHtmlClient(preset?.label ?? repoId)
      }</strong> is downloaded and ready.`;
    }
  } else {
    if (badge) badge.style.display = 'none';
    if (inlineWrap) {
      inlineWrap.style.display = '';
      if (nameLabel) {
        nameLabel.textContent = preset?.label ?? repoId ?? '(set repo ID)';
      }
      // The "(XXMB)" suffix is part of the button text node — swap it.
      const btn = inlineWrap.querySelector('button');
      if (btn) {
        const sizeText = preset ? ` (${preset.downloadSizeMb}MB)` : '';
        // Rebuild: ↓ Download <name> <size>
        btn.innerHTML = `↓ Download <span id="embedding-download-name">${
          escapeHtmlClient(preset?.label ?? repoId ?? '(set repo ID)')
        }</span>${sizeText}`;
      }
    }
    if (statusEl) statusEl.textContent = '';
  }
}

/**
 * Dropdown onchange: show/hide custom row, refresh download UI, update
 * recommended chunk size hints.
 */
function onEmbeddingPresetChange(value) {
  const customRow = document.getElementById('embedding-custom-row');
  if (customRow) customRow.style.display = value === '__custom__' ? '' : 'none';

  // Clear the hint for custom repos — will be filled by probeCustomRepoDimension.
  if (value === '__custom__') {
    setRecommendedHint(null, '');
  } else {
    try {
      const { presets } = readEmbeddingData();
      const preset = presets.find((p) => p.repoId === value);
      if (preset) {
        setRecommendedHint(preset.recommendedChunkTargetChars, preset.label);
      }
    } catch (err) {
      console.warn('rec update failed', err);
    }
  }

  refreshDownloadUi();
  updateSaveButtonLabel();
}
globalThis.onEmbeddingPresetChange = onEmbeddingPresetChange;

/**
 * Custom repo input handler — debounced dimension probe + UI refresh.
 */
let customRepoDebounce = null;
function onCustomRepoInput(value) {
  if (customRepoDebounce) clearTimeout(customRepoDebounce);
  customRepoDebounce = setTimeout(() => {
    refreshDownloadUi();
    updateSaveButtonLabel();
    if (value) probeCustomRepoDimension(normalizeRepoId(value));
  }, 500);
}
globalThis.onCustomRepoInput = onCustomRepoInput;

/**
 * Render the recommended-chunk-size hint under "Target chars". Pass null to
 * hide it (e.g. custom repo before probe completes).
 */
function setRecommendedHint(value, modelLabel) {
  const container = document.querySelector('[data-rec-container="targetChars"]');
  if (!container) return;
  if (value === null || value === undefined) {
    container.textContent = '';
    return;
  }
  const label = modelLabel || 'this model';
  container.textContent = `(Recommended for ${label}: ${value})`;
}

/**
 * Probe a custom HF repo's dimension + context length. Updates the
 * recommended chunk-size hint using the probed context length
 * (capped at 8192 chars by the server).
 */
async function probeCustomRepoDimension(repoId) {
  if (!repoId || !repoId.includes('/')) {
    setRecommendedHint(null);
    return;
  }
  const hint = document.getElementById('embedding-custom-dimension');
  if (hint) hint.textContent = 'Probing dimension...';
  try {
    const resp = await fetch('/api/embedding-settings/probe-dimension', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoId }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      if (hint) hint.textContent = `Error: ${data.error || resp.status}`;
      setRecommendedHint(null);
      return;
    }
    const ctxInfo = data.maxContextTokens
      ? ` — ${data.maxContextTokens}-token context`
      : '';
    if (hint) hint.textContent = `Dimension: ${data.dimension}${ctxInfo}`;
    // Use the probed recommended value if the server returned one;
    // otherwise hide the hint so we don't show a misleading number.
    if (data.recommendedChunkTargetChars !== null && data.recommendedChunkTargetChars !== undefined) {
      setRecommendedHint(data.recommendedChunkTargetChars, repoId);
    } else {
      setRecommendedHint(null);
    }
  } catch (err) {
    if (hint) hint.textContent = `Error: ${err.message || err}`;
    setRecommendedHint(null);
  }
}

/**
 * Start a download for the currently-selected model.
 */
async function downloadEmbeddingModel() {
  const repoId = getActiveEmbeddingRepoId();
  if (!repoId) {
    alert('Select a model first.');
    return;
  }
  const statusEl = document.getElementById('embedding-download-status');
  if (statusEl) statusEl.textContent = `Starting download for ${repoId}...`;
  try {
    await fetch('/api/embedding-settings/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoId }),
    });
    pollDownloadStatus(repoId);
  } catch (err) {
    if (statusEl) statusEl.textContent = `Error: ${err.message || err}`;
  }
}
globalThis.downloadEmbeddingModel = downloadEmbeddingModel;

/**
 * Subscribe to the download SSE stream.
 */
function pollDownloadStatus(repoId) {
  const statusEl = document.getElementById('embedding-download-status');
  const btn = document.querySelector('#embedding-download-inline button');
  // Swap the button for a spinner + "Downloading..." label so the user
  // gets clear feedback even when the progress percent is unreliable
  // (Xenova's progress callback fires inconsistently for some files).
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="admin-action-spinner"></span> Downloading...';
  }
  if (statusEl) statusEl.innerHTML = '';

  const es = new EventSource(
    `/api/embedding-settings/download-status?repoId=${encodeURIComponent(repoId)}`,
  );
  es.onmessage = (ev) => {
    try {
      const data = JSON.parse(ev.data);
      if (data.state === 'ready') {
        markRepoDownloaded(repoId);
        if (statusEl) {
          statusEl.innerHTML = `<span class="embedding-download-success">✓ Download complete — ready to switch</span>`;
        }
        es.close();
        refreshDownloadUi();
        setTimeout(() => {
          const status = document.getElementById('embedding-download-status');
          if (status) status.innerHTML = '';
        }, 4000);
      } else if (data.state === 'error') {
        if (statusEl) {
          statusEl.innerHTML = `<span class="embedding-download-error">✗ Error: ${data.error || 'unknown'}</span>`;
        }
        if (btn) { btn.disabled = false; btn.textContent = 'Download'; }
        es.close();
      }
      // Ignore 'downloading' state — the spinner already conveys it.
    } catch (err) {
      console.warn('download SSE parse error', err);
    }
  };
  es.onerror = () => {
    es.close();
    if (btn) { btn.disabled = false; btn.textContent = 'Download'; }
  };
}

/**
 * Patch the in-memory downloaded list to include the just-downloaded repo.
 * The page-embedded JSON is static from server render time, so without this
 * refreshDownloadUi wouldn't know about new downloads in the same session.
 */
function markRepoDownloaded(repoId) {
  const downloadedJson = document.getElementById('embedding-downloaded-data');
  if (!downloadedJson) return;
  try {
    const list = JSON.parse(downloadedJson.textContent || '[]');
    if (!list.includes(repoId)) {
      list.push(repoId);
      downloadedJson.textContent = JSON.stringify(list);
    }
  } catch (err) {
    console.warn('markRepoDownloaded parse failed', err);
  }
}

/**
 * Compute the form state and detect whether saving would require re-embedding.
 */
function gatherEmbeddingForm() {
  const repoId = getActiveEmbeddingRepoId();
  const chunkParams = {};
  document.querySelectorAll('[data-chunk-param]').forEach((el) => {
    const key = el.getAttribute('data-chunk-param');
    const v = el.value;
    if (key && v !== '') chunkParams[key] = parseInt(v, 10);
  });
  return { modelRepoId: repoId, chunkParams };
}

/**
 * Compare current form state to the originally-loaded active model +
 * chunk params. Returns true if saving would trigger a re-embed.
 */
function wouldReembed() {
  const { active } = readEmbeddingData();
  // System out of sync (e.g. previous re-embed failed) → always re-embed.
  if (active.outOfSync) return true;
  const form = gatherEmbeddingForm();
  if (!form.modelRepoId || form.modelRepoId !== active.modelRepoId) return true;
  // We don't have the original chunk params client-side, so any change to
  // a chunk-param field is treated as a potential re-embed trigger.
  const changedChunks = Array.from(document.querySelectorAll('[data-chunk-param]'))
    .some((el) => el.dataset.original && el.value !== el.dataset.original);
  return changedChunks;
}

/**
 * Update the save button label to reflect whether re-embed will be needed.
 * Also surfaces a warning when the system is out of sync (saved settings
 * don't match what the daemon actually has loaded).
 */
function updateSaveButtonLabel() {
  const btn = document.getElementById('embedding-save-btn');
  if (!btn) return;
  // Always "Save & Re-embed" — saving always triggers a re-embed, even if
  // the form looks unchanged, to handle cases where the system is out of
  // sync with the saved settings.
  btn.textContent = 'Save & Re-embed';
  // Toggle a visible warning when saved != running.
  const { active } = readEmbeddingData();
  let warning = document.getElementById('embedding-sync-warning');
  if (active.outOfSync) {
    if (!warning) {
      warning = document.createElement('div');
      warning.id = 'embedding-sync-warning';
      warning.className = 'embedding-sync-warning';
      btn.parentNode.insertBefore(warning, btn.nextSibling);
    }
    warning.innerHTML = `<strong>System out of sync:</strong> saved model is ${
      active.dimension
    }d but the daemon is running ${active.actualDimension}d. Click Save &amp; Re-embed to align.`;
  } else if (warning) {
    warning.remove();
  }
}

/**
 * Save settings. If the change requires a re-embed, confirm with the user
 * via a native confirm() dialog, then kick off the orchestrator with a
 * blocking overlay + inline progress.
 */
async function saveEmbeddingSettings() {
  const form = gatherEmbeddingForm();
  if (!form.modelRepoId) {
    alert('Select a model first.');
    return;
  }

  // Check download state for the selected model.
  const { downloaded } = readEmbeddingData();
  if (!downloaded.includes(form.modelRepoId)) {
    if (!confirm(
      `The selected model "${form.modelRepoId}" is not downloaded yet.\n\n` +
        `Click OK to download it first (you'll see a progress indicator), ` +
        `then come back and click Save again. Click Cancel to abort.`
    )) {
      return;
    }
    await downloadEmbeddingModel();
    return;
  }

  // Always confirm — saving always triggers a full re-embed, even if the
  // form looks unchanged, because the underlying system may be out of sync
  // with the saved settings (e.g. a previous re-embed failed mid-run).
  const ok = confirm(
    `Save these settings and re-embed all memories, messages, vault ` +
      `documents, and graph nodes with the selected model?\n\n` +
      `This may take several minutes. The chat will be unavailable during ` +
      `re-indexing. Do not close this page.`
  );
  if (!ok) return;

  const btn = document.getElementById('embedding-save-btn');
  const statusEl = document.getElementById('embedding-save-status');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
  if (statusEl) statusEl.textContent = '';

  try {
    // Persist the settings first.
    const resp = await fetch('/api/embedding-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    });
    const data = await resp.json();
    if (!resp.ok || !data.success) {
      throw new Error(data.error || 'Failed to save');
    }
    // Then kick off the orchestrator unconditionally.
    await runReembedWithProgress(btn, statusEl);
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = 'Save & Re-embed'; }
    if (statusEl) statusEl.textContent = `Error: ${err.message || err}`;
    alert(`Error: ${err.message || err}`);
  }
}
globalThis.saveEmbeddingSettings = saveEmbeddingSettings;

/**
 * Kick off the re-embed orchestrator and show blocking progress UI.
 */
async function runReembedWithProgress(btn, statusEl) {
  const progressSection = document.getElementById('embedding-reembed-progress');
  const progressFill = document.getElementById('embedding-reembed-progress-fill');
  const progressText = document.getElementById('embedding-reembed-progress-text');
  const overlay = document.getElementById('embedding-reembed-overlay');

  if (progressSection) progressSection.style.display = '';
  if (progressFill) progressFill.style.width = '0%';
  if (progressText) progressText.textContent = 'Preparing...';
  if (overlay) overlay.style.display = '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="admin-action-spinner"></span> Re-embedding...'; }
  if (statusEl) statusEl.textContent = '';

  try {
    const resp = await fetch('/api/embedding-settings/confirm-reembed', { method: 'POST' });
    const data = await resp.json();
    if (!resp.ok || !data.success) {
      throw new Error(data.error || 'Failed to start re-embed');
    }
    subscribeReembedProgress(btn, statusEl);
  } catch (err) {
    if (progressText) progressText.textContent = `Error: ${err.message || err}`;
    if (overlay) overlay.style.display = 'none';
    if (btn) { btn.disabled = false; btn.textContent = 'Save & Re-embed'; }
  }
}

/**
 * Subscribe to re-embed SSE progress stream.
 */
function subscribeReembedProgress(btn, statusEl) {
  const fill = document.getElementById('embedding-reembed-progress-fill');
  const text = document.getElementById('embedding-reembed-progress-text');
  const overlay = document.getElementById('embedding-reembed-overlay');
  let lastPhase = '';
  const logLines = [];
  const es = new EventSource('/api/embedding-settings/reembed-status');
  es.onmessage = (ev) => {
    try {
      const s = JSON.parse(ev.data);
      const pct = Math.round((s.progress || 0) * 100);
      if (fill) fill.style.width = `${pct}%`;

      // Append a new line when the phase changes or when a progress
      // message arrives (e.g. "Re-embedding messages: 23/51").
      const phaseLabel = formatPhase(s.phase);
      const msg = s.message ? ` — ${s.message}` : '';
      const line = `${phaseLabel}${msg}`;
      if (line !== logLines[logLines.length - 1]) {
        logLines.push(line);
      }
      if (text) {
        text.innerHTML = logLines.map((l) => `<div>${escapeHtmlClient(l)}</div>`).join('');
      }

      if (s.phase === 'complete') {
        es.close();
        if (text) {
          text.innerHTML += '<div><strong>✓ Re-embed complete.</strong></div>';
        }
        // Hide the blocking overlay + re-enable the button so the user
        // stays on the settings page. Refresh just the tab content via
        // HTMX so the sync warning clears — no full-page reload.
        if (overlay) overlay.style.display = 'none';
        if (btn) { btn.disabled = false; btn.textContent = 'Save & Re-embed'; }
        if (statusEl) statusEl.textContent = '✓ Re-embed complete.';
        setTimeout(() => {
          if (window.htmx) {
            window.htmx.ajax('GET', '/fragments/settings/llm/embeddings', '#chat');
          }
        }, 1000);
      } else if (s.phase === 'error') {
        es.close();
        if (text) {
          text.innerHTML += `<div><strong>✗ Error: ${escapeHtmlClient(s.error || 'unknown')}</strong></div>`;
        }
        if (overlay) overlay.style.display = 'none';
        if (btn) { btn.disabled = false; btn.textContent = 'Save & Re-embed'; }
        if (statusEl) statusEl.textContent = `Error: ${s.error || 'unknown'}`;
      }
    } catch (err) {
      console.warn('reembed SSE parse error', err);
    }
  };
  es.onerror = () => es.close();
}

function formatPhase(phase) {
  const map = {
    'idle': 'Idle',
    'preparing': 'Preparing',
    'dropping-psycheros': 'Resetting vector tables',
    'reindexing-psycheros-messages': 'Re-embedding messages',
    'reindexing-psycheros-memories': 'Re-embedding memory chunks',
    'reindexing-psycheros-vault': 'Re-embedding vault documents',
    'triggering-entity-core': 'Rebuilding entity-core',
    'persisting': 'Saving settings',
    'complete': 'Complete',
    'error': 'Error',
  };
  return map[phase] || phase;
}

function escapeHtmlClient(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// On page load, mark the original chunk-param values so we can detect changes.
document.addEventListener('DOMContentLoaded', () => {
  initEmbeddingsTab();
});

/**
 * Per-tab init. Called from main DOMContentLoaded AND from an inline
 * script at the end of the embeddings tab fragment so it runs after
 * HTMX swaps the tab in.
 */
function initEmbeddingsTab() {
  const root = document.querySelector('[data-embedding-settings]');
  if (!root) return; // tab not loaded yet
  document.querySelectorAll('[data-chunk-param]').forEach((el) => {
    el.dataset.original = el.value;
  });
  refreshDownloadUi();
  updateSaveButtonLabel();
  // Seed the recommended hint with the active model's value.
  try {
    const sel = document.getElementById('embedding-preset');
    if (sel && sel.value && sel.value !== '__custom__') {
      onEmbeddingPresetChange(sel.value);
    }
  } catch (err) {
    console.warn('init hint failed', err);
  }
}
globalThis.initEmbeddingsTab = initEmbeddingsTab;

// Mood-model status (Flux settings fragment): populate whenever the
// fragment lands in #chat (HTMX never runs inline scripts).
document.body.addEventListener('htmx:afterSwap', function(e) {
  if (e.target && e.target.id === 'chat') moodModelRefresh();
});

// Bind the vault Obsidian toggle (delegated — fragment is swapped in).
document.addEventListener('change', function(e) {
  if (e.target && e.target.id === 'vault-obsidian-toggle') {
    toggleVaultObsidian(e.target.checked);
  }
});

// Secure remote access (Settings > General > Remote Access). The toggle
// fronts the daemon with `tailscale serve` — one secure URL, camera and
// mic work on phones. Failures surface verbatim from tailscale.
window.PsycherosRemoteAccess = {
  _busy: false,
  refresh: function() {
    fetch('/api/remote-access').then(function(r) { return r.json(); })
      .then(function(st) { window.PsycherosRemoteAccess._render(st); })
      .catch(function() {});
  },
  toggle: function(enabled) {
    var self = window.PsycherosRemoteAccess;
    if (self._busy) return;
    self._busy = true;
    var wrap = document.getElementById('remote-access-toggle-wrap');
    if (wrap) wrap.style.opacity = '0.5';
    fetch('/api/remote-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: enabled }),
    }).then(function(r) { return r.json(); }).then(function(st) {
      self._busy = false;
      if (wrap) wrap.style.opacity = '';
      self._render(st);
    }).catch(function() {
      self._busy = false;
      if (wrap) wrap.style.opacity = '';
      showToast('Remote access change failed');
    });
  },
  _render: function(st) {
    var box = document.getElementById('remote-access-toggle');
    var wrap = document.getElementById('remote-access-status-wrap');
    var urlEl = document.getElementById('remote-access-url');
    var errEl = document.getElementById('remote-access-error');
    if (!box) return;
    box.checked = !!st.serving;
    if (!st.tailscaleInstalled) {
      if (wrap) wrap.style.display = '';
      if (urlEl) urlEl.textContent = 'Tailscale is not installed on this machine — install it, then come back.';
      if (errEl) errEl.style.display = 'none';
      return;
    }
    if (!st.dnsName) {
      if (wrap) wrap.style.display = '';
      if (urlEl) urlEl.textContent = 'Tailscale is installed but not connected — log in, then come back.';
      if (errEl) errEl.style.display = 'none';
      return;
    }
    if (st.serving) {
      if (wrap) wrap.style.display = '';
      if (urlEl) urlEl.innerHTML = '';
      if (urlEl) {
        var a = document.createElement('a');
        a.href = st.url;
        a.textContent = st.url;
        a.style.color = 'var(--c-accent)';
        urlEl.appendChild(a);
      }
    } else {
      if (wrap) wrap.style.display = 'none';
    }
    if (errEl) {
      if (st.lastError) {
        errEl.textContent = st.lastError;
        errEl.style.display = '';
      } else {
        errEl.style.display = 'none';
      }
    }
  },
};
