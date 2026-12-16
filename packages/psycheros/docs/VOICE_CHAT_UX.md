# Voice Chat

Deep reference for the voice chat subsystem. For the trap list (load-bearing
wirings that bite), see the "Voice chat subsystem" section of
[`../CLAUDE.md`](../CLAUDE.md). For end-user feature list, see the main README.

## What it is

Phone-call-style voice overlay. User speaks, entity responds via TTS. Turn model
is **walkie-talkie**: one utterance → one STT call → one LLM call → one TTS
response. Explicit `idle → recording → processing →
speaking → idle` state
machine. No real-time aggregator, no cascading responses.

The walkie-talkie model is a deliberate trade: latency doesn't drop, but the
user expects to wait. The state indicator ("Listening / Recording / Thinking /
Speaking") makes the wait visible. For low-latency setups (cloud STT < 500ms +
fast LLM + fast TTS), a real-time mode could be revived — see
[`../pipecat-shelved/SHELVED.md`](../pipecat-shelved/SHELVED.md) for revival
conditions.

## Architecture

```
Browser (Web Speech API or PCM capture)
  ──WebSocket──→ Psycheros (:3000)
                   STT (server-side) → LLM (streaming) → TTS (streaming)
                   audio frames back to browser as Int16 PCM 24kHz
```

**Key design decisions:**

- **Opt-in and isolated** — master feature flag (`VoiceSettings.enabled`)
  defaults to `false`. When off, the voice routes return 403 and no audio state
  exists.
- **Two STT paths** — `"browser"` uses the Web Speech API (browser transcribes;
  daemon receives text; zero server-side STT cost, works on phones).
  `"deepgram"` / `"openai"` / `"custom"` are server-side: the browser streams
  PCM and the daemon calls the provider. For local Whisper servers, point
  `"custom"` at the server's `baseUrl`.
- **Two input modes** (global, toggled mid-call from the overlay): default
  end-of-speech detection (browser-side energy VAD with a configurable silence
  threshold for server-side STT; phrase-debounce for browser STT), and opt-in
  push-to-talk (hold a button or configured key binding to record, release to
  send — useful for users who stutter, think before speaking, or are in noisy
  environments). Key bindings accept keyboard codes, mouse buttons, and
  MediaSession actions for Bluetooth headsets.
- **Voices, listening services and one set of call settings** (2026-11-26) —
  Settings > Audio has three tabs. _Profiles_ holds voices (one speech service
  each, with pronunciation, keep-alive, voice effect and the two speech toggles)
  and listening services (one service that turns sound into words, with
  corrections and call languages). _Calls_ says which voice a call speaks with,
  which listening service hears, and holds the call behaviour: custom
  instructions, context window size, VAD threshold (`vadThreshold`), end-of-turn
  silence (`endOfTurnSilence`), browser-STT phrase debounce
  (`phraseDebounceMs`), STT debug toggle (`sttDebug`), idle timeout and the
  reasoning-disable toggle. A call still receives ONE `VoiceProfile`, composed
  at read time by `composeCallProfile`; the bundled profiles saved before the
  split are migrated at load. Storage: `.psycheros/voice-settings.json`.
- **Phone-call UI** — dedicated overlay, not embedded in the chat. After a call
  ends, the transcript is persisted as regular messages prefixed `[Voice Chat]`
  via `db.addMessage` under the per-conversation write lock — so the text
  conversation can continue naturally with the voice exchange as context.
- **Independent context window** — voice mode uses its own rolling context
  window (default 64k tokens) from the call settings, not the text LLM profile's
  setting.
- **Reuses EntityTurn infrastructure** — voice mode constructs an `EntityTurn`
  with the same `EntityConfig` as text chat (`handleChat` in `routes.ts`) and
  drives `entityTurn.process()` from the voice pipeline. The entity gets
  identical context for voice as for text: full situational awareness, lorebook
  triggers, RAG-retrieved memories, chat history RAG, vault documents, knowledge
  graph context, image-gen descriptions, context snapshots, metrics. No bespoke
  system message — single source of truth.
- **Voice-specific `ProcessOptions`** — `voiceMode: true`, `systemPromptSuffix`
  (VOICE CHAT MODE note + the call settings' custom instructions),
  `messagePrefix:
  "[Voice Chat] "` (prepended to persisted messages so voice
  attribution is visible in history; parrot-emitted copies stripped before
  persist, same pattern as `<t>` tag handling). Tools are enabled for voice
  turns — the entity can call any tool during a voice call; pass
  `disableTools: true` explicitly to suppress tools for a specific voice turn.
- **TTS pronunciation + STT corrections** — string substitution maps on the
  voice and on the listening service, applied at different pipeline stages.
  Pronunciation rewrites LLM output before TTS (e.g. "Psycheros" →
  "sy-KEH-ros"). Corrections rewrite STT output before the LLM sees it (e.g.
  "sih keh ros" → "Psycheros"). Same matching rules (word-boundary,
  case-insensitive, preserves leading capitalization).
- **Reasoning disable** — calls can opt out of LLM thinking tokens
  (`disableReasoning: true`, the default for latency; Calls tab, Advanced).
  Passed to the LLM client as `thinkingEnabled: false`.
- **Streaming TTS playback** — LLM tokens accumulate into a sentence buffer. At
  sentence boundaries (`.`, `!`, `?`, newline) or 200 chars, the buffer is
  flushed: `<t>` tags stripped, TTS pronunciation applied, then streamed to the
  provider. Audio frames are sent to the browser as soon as they arrive so the
  user hears speech while the rest of the response is still generating.
- **Yin Yang mode** — toggle button (☯) in the voice overlay switches from voice
  input to text input mid-call. Typed text uses the same `{type: "transcript"}`
  message path as browser STT, so all infrastructure works unchanged. Stops
  `MediaStreamTrack`s on entry so the browser releases the hardware mic;
  re-acquires on exit (server-side STT only).
- **Voice effects** — the voice's `voiceEffect` field applies a Web Audio filter
  chain between `playbackGain` and destination. Six presets: `none`, `comms`
  (sci-fi intercom), `robot` (ring mod), `telephone` (bandpass), `deep`
  (lowpass + bass), `cavern` (feedback delay). All cheap (1–3 nodes each). "Test
  Effect" button on the voice's page.

**Module layout:**

- `src/voice/session-manager.ts` — `VoiceSessionManager` singleton: session
  lifecycle, browser message handling, multi-device lock, idle timeout. No
  longer persists transcripts — EntityTurn persists per-message during the call
  (with `[Voice Chat]` prefix via `messagePrefix`).
- `src/voice/pipeline.ts` — `WalkieTalkieSession` class: the per-session state
  machine. Drives `EntityTurn.process()` and routes content chunks to TTS. Emits
  state/transcript/audio events the session manager forwards to the browser.
- `src/voice/stt.ts` — server-side STT providers (Deepgram, OpenAI, custom).
  Wraps PCM in a WAV header before upload. Browser-native STT never reaches this
  module — text arrives pre-transcribed.
- `src/voice/tts.ts` — streaming TTS providers (MiniMax, ElevenLabs, OpenAI,
  custom). All output is normalized to Int16 PCM 24kHz mono so the browser's
  playback queue can consume frames directly. Sources at other rates go through
  a band-limited (windowed-sinc) resampler — raw PCM streams carry no rate
  metadata, so the source rate resolves from a Content-Type `rate=` hint, then
  the profile's `pcmSampleRate` setting, then a 24000 Hz default. WAV/MP3
  responses read the rate from the file.
- `src/voice/pronunciation.ts` — `applyTTSPronunciation`, `applySTTCorrections`,
  `stripTimestamps`, `stripTTag`.
- `src/voice/mod.ts` — barrel.
- `src/llm/voice-settings.ts` — types, persistence, masking, profile
  normalization. Includes `ttsKeepAliveDays` and `lastKeepAlive` on
  `VoiceProfile` for keep-alive scheduling.
- `web/js/voice.js` — client-side voice logic: mic capture via `getUserMedia`,
  PCM resampling (48kHz→16kHz), browser SpeechRecognition integration,
  browser-side energy VAD for end-of-speech detection, PTT button handling,
  audio playback queue, waveform canvas visualization, mute/deafen/end controls,
  keyboard shortcuts. Exported via `globalThis` for HTMX onclick handlers.
  Detects Tauri at runtime (`window.__TAURI__?.core?.invoke`) and calls the
  launcher's `request_mic_permission` command before `getUserMedia` — works
  around a macOS WKWebView bug where the system mic prompt never fires inside
  the desktop app. Falls through cleanly in browser mode and on older launchers
  without the command (try/catch logs a warning). See
  [`../launcher-v2/CLAUDE.md`](../launcher-v2/CLAUDE.md) "Traps that bite" for
  the full bug + workaround context.
- `web/css/voice.css` — phone-call overlay styles, waveform canvas, control
  buttons, toast notifications, voice banner. Loaded via `@import "voice.css"`
  in `main.css`.
- `pipecat-shelved/` — the previous Pipecat-based pipeline, preserved for a
  future real-time mode. See `pipecat-shelved/SHELVED.md` for revival conditions
  and what was ported.

**Daemon ↔ Browser protocol** (JSON control messages + binary audio over
WebSocket):

```
Browser → Daemon:   { type: "ptt_start" } | { type: "ptt_end" }
                   { type: "user_silence" }   (browser VAD ended speech)
                   { type: "transcript", text }  (browser-native STT result)
                   { type: "user_frame", data }  (base64 JPEG — live camera
                     frame, sent just before the turn trigger; one-and-done)
                   { type: "mute" } | { type: "unmute" }
                   { type: "end_call" } | { type: "ping" }
                   Binary: Int16 PCM 16kHz mono frames (server-side STT only)

Daemon → Browser:   { type: "state", state: "idle" | "recording" | "processing" | "speaking" }
                   { type: "transcript", role, text }
                   { type: "session_ended" }
                   { type: "error", message } | { type: "pong" }
                   { type: "keepalive" }   (every 20s, unsolicited — proxy idle insurance)
                   Binary: Int16 PCM 24kHz mono TTS frames
```

**Proxy keepalive (2026-11-17, bidirectional 2026-11-18):** web installs behind
proxies (Cloudflare ~100s idle, nginx variants) reap silent sockets. The
browser's own 25s ping can't fire while its main thread is frozen — a frozen or
briefly-hung tab used to lose the call to a proxy timeout, then hit the
"Conversation already in a voice session" zombie window until the proxy closed
(the rejection is journaled now). The daemon pushes `{type:"keepalive"}` every
20s on active sessions: outbound traffic resets every hop's idle timer, and the
browser answers each push with `{type:"pong"}` — a client that acknowledges
nothing for 60s (half-open socket: network transition, no FIN) is reaped with a
journaled reason and the conversation lock releases; a client that thaws inside
the window keeps its call. TTS synthesis fetches time out at 10s (header phase)
— a hung provider degrades to a text-only reply instead of wedging the call.
Related: when `voiceChatDebug` is on, every `voiceDebug()` line also POSTs to
`/api/voice/log` — crash breadcrumbs that survive the tab.

**Server wiring:** voice settings load in `Server.init()`, voice routes
registered in `handleAPIRoute()`, cleanup in `Server.stop()`.
`updateVoiceSettings()` closes in-flight sessions when voice is disabled — no
subprocess lifecycle to manage anymore.

**TTS keep-alive:** profiles with `ttsKeepAliveDays > 0` get a daily scheduler
check (`voice.tts-keep-alive` at 4 AM) that calls TTS directly if the interval
has elapsed, preventing voice deletion on providers like Minimax. The
`lastKeepAlive` timestamp is persisted in `voice-settings.json`.

**TTS test endpoint:** `POST /api/voice/test-tts` calls the active profile's TTS
provider directly (no walkie-talkie pipeline) and returns raw MP3 bytes. Used by
the "Test TTS" button and the keep-alive scheduler (via `callTTS()` in
`routes.ts`).

## STT provider trade-offs

Two paths, configured per voice profile in Audio settings:

| Provider                   | When to use                              | Trade-offs                                                                                                                                                                                                                   |
| -------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser` (Web Speech API) | Free, no API key, audio stays in browser | Chrome Android has a cluster of quirks (see "Browser STT on Chrome Android" below). No censorship toggle — Google's service censors swear words; built-in profanity restorations in `pronunciation.ts` undo the common ones. |
| `deepgram`                 | Recommended for reliability              | Real-time streaming, no censorship, generous free tier                                                                                                                                                                       |
| `openai` (Whisper)         | When Whisper is preferred                | Slower than Deepgram, accurate                                                                                                                                                                                               |
| `custom`                   | Self-hosted Whisper / Kokoro / etc.      | The full transcription endpoint, called as saved; the request is OpenAI-shaped (audio file + model). Profiles saved with a base URL are converted on load                                                                    |
| `elevenlabs` (Scribe)      | When ElevenLabs is preferred             | Its own request shape (`/v1/speech-to-text`, `model_id`, `xi-api-key`); a recording in, the words out                                                                                                                        |

For production deployments, prefer server-side STT. Browser STT is a free
fallback that comes with real reliability costs on mobile.

## Browser STT on Chrome Android

A cluster of quirks that all needed separate fixes. Server-side STT modes are
unaffected.

- **Mic conflict** — `getUserMedia` holding the mic silently blocks
  `SpeechRecognition`. Browser STT mode skips `getUserMedia` entirely; the
  waveform canvas stayed blank (now removed). Server-side modes still acquire
  the stream for PCM streaming.
- **Rapid-cycling system tones** — auto-restart on `onend` needs a 300ms delay
  on mobile or Chrome Android's "listening" / "no longer listening" tones
  overlap. Desktop doesn't have this issue; in PTT mode the restart is immediate
  so words right after a pause aren't lost in the gap.
- **Premature turn-end** — `interimResults: false` makes Chrome Android end
  recognition aggressively. Switched to `interimResults: true` (still only send
  finals via the `isFinal` filter).
- **Phrase fragmentation** — Chrome fires finals at every phrase pause. Phrase
  accumulator + `phraseDebounceMs` (default 1200ms, configurable per profile)
  batches into one utterance.
- **Cumulative-result snowball** — Chrome Android also fires cumulative finals
  ("okay" → "okay I'm" → "okay I'm trying"). Detection in onresult: if the new
  transcript starts with the joined buffer (case-insensitive,
  punctuation-insensitive), replace instead of append.

## PTT (push-to-talk)

PTT keys are the only global PTT config (`VoiceSettings.pttKeys[]`, accepting
keyboard codes, mouse buttons, and MediaSession actions); PTT itself is per-call
— toggled mid-call from the overlay, initialized from the voice profile's
`pushToTalk`. Keyboard/mouse bindings use hold semantics (keydown/keyup);
MediaSession bindings (Bluetooth headset buttons) use toggle semantics.

Keybind capture flow plays silent audio to claim the OS media session so the
headset button event routes to the page. Mobile-only — desktop gets media key
events on focused tabs without claiming the session, and the silent audio
approach previously froze Chrome browser-wide on desktop (empty WAV data URL
looped infinitely fast).

Toggle buttons (PTT, Yin Yang) call `.blur()` after click so the PTT keybind
doesn't fall through to browser-default "activate focused button" behavior.

### Subtle PTT behaviors (load-bearing)

These are easy to break by accident. Each was a real bug.

- **Silence detector must re-check `pttEnabled` every loop iteration.** The
  detector is gated at session start
  (`!pttEnabled && sttProvider !== "browser"`), but if the user toggles PTT on
  mid-call, the loop is already running. Without a `pttEnabled` check inside
  `check()` (plus clearing any pending `silenceTimer`), VAD keeps firing
  `user_silence` mid-hold and ends the turn early.
- **Mid-call PTT toggles must reach the SERVER, not just the browser.** The
  toggle button sends `{ type: "ptt_mode_changed", pttMode }` on the voice WS;
  the session manager updates `session.pttMode` (and clears a stale `pttHolding`
  when leaving PTT). Before this existed, the client-side toggle crashed on a
  stale variable name (`ws`, not `voiceWs`) — and even the intended message used
  the wrong field (`event:` instead of `type:`) with no server handler, so the
  server-side audio gate kept the call-start mode: continuous audio accepted
  during PTT, voice silently dropped when PTT was toggled off.
- **Browser STT `onend` must restart recognition when still holding PTT.**
  Chrome's internal VAD fires `onend` after a silence. In PTT mode, if
  `pttHolding` is still true, restart recognition (immediately on desktop, 300ms
  delay on mobile for system-tone separation). Otherwise speech after a pause is
  silently lost. `pttHolding` flips to false in `endPTT()` _before_
  `recognition.stop()`, so an intentional release does not trigger a restart.
- **Phrase buffer must not flush mid-hold.** `flushSttPhraseBuffer` bails when
  `pttHolding` is true. Without this guard, a pause longer than
  `phraseDebounceMs` mid-hold pushes a partial transcript and the daemon starts
  processing before the user has released.
- **`endPTT` flush must defer to `onend`, not fire on `stop()`.** Chrome emits
  one last `final result` between `recognition.stop()` and `onend` for any
  speech in flight when the user released. If `endPTT` flushes synchronously (or
  via `setTimeout(0)`), that trailing phrase is split into its own transcript —
  and since the daemon is now mid-response to the first transcript, the trailing
  phrase is dropped by the `isEntityMidResponse` guard. Fix: set a
  `pendingEndPTTFlush` flag in `endPTT`, run the actual flush in `onend`, with a
  500ms fallback timeout for the rare case where `onend` never fires.

## Flux-hosted calls — one mouth (2026-10-10)

Classic voice is a walkie-talkie: you wake someone, talk, hang up. A Flux-hosted
call is a different object — an open mic into a mind that's already awake and
living. The contract (owner-ruled):

- **One mouth.** During a Flux-hosted call, the Ego's spoken voice is their only
  output channel. A wake while the user is speaking or a turn is in flight is
  HELD — the trigger rides their context as an ambient briefing (the caller's
  untinted timeline degrade path) and they weave it into their next spoken turn
  by choice. Nothing generates in parallel, nothing posts invisible text behind
  the overlay.
- **The door decides when it opens.** In quiet (nobody talking, nothing in
  flight), a wake that passes the Familiarity door generates and SPEAKS
  unprompted — spontaneous speech, pushed to the call as a server-initiated WS
  message. All trigger classes, one rule; only the Ego is ever TTS'd. This is
  the walk-with-a-headset shape: presence is warm background, they speak when
  something true happens.
- **They win races.** Spontaneous speech in flight completes. A PTT press during
  it defers (the hold arms at idle with a clean buffer), and a browser-STT
  transcript that lands mid-speech queues like a Pulse turn instead of dropping.
- **Pre-speech earcon.** A quiet ascending C5→E5 figure (`spontaneous_start`
  event) plays before their audio — the only rising cue in the vocabulary,
  doubling as first-frame TTS latency cover.
- **No idle death.** Flux-hosted calls run with `idleTimeoutSeconds: 0` — quiet
  is when spontaneous speech happens. Classic calls keep the profile setting (0
  = never, honored end-to-end).

Machinery: `FluxSession.generate()` serializes on a promise chain (no two
generations ever run in parallel — voice, wake, or pulse). The Flux host seam
(`FluxHostConfig`) carries `voiceCallState()` (quiet / user-speaking / busy /
null, derived from pipeline state + `userSpeaking` + `pttHolding`) and
`speakSpontaneous(text)` (the pipeline's no-LLM, no-persistence speak path — the
session's record hooks already wrote the rows). The call-state seam is
mode-agnostic; **PTT is the recommended noisy-environment and walk mode** (cold
mic, exact quiet-detection, wind-proof).

VAD sensitivity: the profile's `vadThreshold` slider (0–1) maps to an RMS gate
client-side (`mapVadThreshold` in voice.js → 0.005–0.1 RMS; 0.5 ≈ 0.0525, above
a typical room's ambient noise). It rides the `#voice-status-cfg` tag. The
detector-start debug log names the effective threshold. If background noise
keeps starting turns, raise the slider.

## Voice attribution

`is_voice` column on the messages table is authoritative — the `[Voice Chat]`
prefix in content is **derived** (regenerated from the column at read time), not
stored. Same pattern as timestamps (stored in `created_at`, regenerated as `<t>`
tags on read).

Persist-side strip catches parroted `[Voice Chat]` prefixes AND `<t>` tags from
LLM output before they enter the DB. Streaming-side strip catches leading prefix
during chunk streaming so users never see it flash live. Read paths (ChatRAG,
history, browser rendering) prepend the prefix when `isVoice=true`, strip stray
prefixes as defense-in-depth.

Strips in 5+ places across the codebase are non-load-bearing (belt and
suspenders for the column). Don't rely on them for correctness — they exist to
handle legacy data and LLM parrots that slip through.

## Mobile vs desktop

| Concern                       | Mobile (Android Chrome)                                                              | Desktop (Chrome/Firefox)             |
| ----------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------ |
| Wake lock                     | `navigator.wakeLock.request('screen')` — primary, may be overridden by battery saver | Works reliably                       |
| Silent audio                  | Mobile-only — claims media session for Bluetooth buttons, screen-off fallback        | Skipped (caused browser-wide freeze) |
| Mic access                    | One consumer at a time — `getUserMedia` blocks `SpeechRecognition`                   | Multiple consumers OK                |
| SpeechRecognition reliability | Quirky (see Chrome Android section)                                                  | Standard                             |

## Read-aloud (message speaker button)

Assistant message rows (not user/Pulse rows, not the Discord view) carry a
speaker action button next to edit: `POST /api/voice/read-aloud
{messageId}`
streams the stored message through the ACTIVE voice profile's TTS as progressive
PCM (24kHz mono 16-bit, `audio/pcm;rate=24000`) — playback starts on the FIRST
frame while the rest still synthesizes, the same streaming shape voice calls
drink from. The client schedules chunks on a private AudioContext
(self-contained; never touches the call pipeline's graph). Text prep matches the
voice pipeline (`prepareSpeechText` + pronunciation rewrites) plus image-marker
stripping. Clicking the active message's button stops playback AND cancels the
synthesis stream — the server watches `request.signal` and stops draining the
engine on disconnect (a long message otherwise holds a serialized engine for its
full synthesis time). The first frame is pulled server-side BEFORE the stream
commits so provider failures (including the 10s header-phase timeout) return a
toastable JSON error instead of a broken audio stream.

## Vocal emotes + emoji (per voice profile)

Bracketed performance tags (`[laughs]`, `[whispers]`) pass TTS text prep
(`prepareSpeechText`) untouched — whether they're PERFORMED is between the
entity's writing and the provider. The tag-capable set as of 2026-11: ElevenLabs
v3/v4 (natural-language tags), MiniMax speech-2.8+ (~19 interjection tags;
speech-02 has none), Chatterbox (paralinguistic tags), Omnivoice (tag-aware
chunking). Kokoro and Pocket TTS have no tag support.

Two per-profile toggles in Settings → Voice (both default off):

- **Vocal emotes** (`ttsVocalEmotes`) — converts asterisk-wrapped VOCAL SOUND
  actions (`*laughs*`, `*cries*`, `*sighs*` — see `VOCAL_EMOTE_WORDS` in
  pronunciation.ts) to bracket tags so tag-capable providers perform them.
  Vocabulary-gated on purpose: converting a non-vocal action (`*nods*`) would
  make tag-aware engines SKIP the tag — the beat vanishes from the audio instead
  of being spoken — and narration-length actions
  (`*puts my arms around you and hugs you*`) must stay spoken words. Extend the
  vocabulary as providers document more sounds; it's the convergence list across
  the tag-capable engines.
- **Pass emojis** (`ttsPassEmojis`) — emoji are stripped from spoken text by
  default (most engines ignore them, some read their names, local models can
  garble). Enable only for a provider documented to use them for emotion
  control. Display text is never touched.

Both apply everywhere TTS text is prepared — calls, spontaneous speech,
read-aloud — via the shared `prepareSpeechText` seam. The persisted transcript
keeps emojis and the entity's original markers; only the synthesis input
changes.

## Live camera frames (single-frame video)

A global Voice setting (`cameraFramesEnabled`, default off) adds a per-call
camera button (🎥) to the voice overlay. While lit, the browser holds a
video-only `getUserMedia` stream (`audio: false` always — the mic belongs to the
capture path or, in browser STT mode, to `SpeechRecognition`) and shows a
FaceTime-style self-view bubble. A JPEG frame (≤512px long edge, quality 0.65)
is captured at each utterance's end and sent as `{ type: "user_frame", data }`
just before the turn trigger (`user_silence` / `ptt_end` / `transcript`) — WS
ordering guarantees it lands before the turn processes. 512px keeps faces
readable while trimming the per-utterance image-token cost (vision tokens scale
with pixels).

Server-side the frame is **one-and-done**: the pipeline stashes it, the next
user turn consumes and clears it (TTL 15s; Pulse turns never eat a user frame),
and `makeVoiceFrameResolver` (routes.ts) runs the SAME vision gate as chat
attachments — multimodal profiles get transient pixels (a `visionImages` content
part on that one LLM call, never persisted); text-only profiles get a caption
via the vision-captioning settings (the captioner is TOLD it is one still frame
from a live call camera, so it doesn't describe a static photo); neither
configured degrades to a bare marker. The marker —
`[video call — single live frame]` (optionally `| seeing: <caption>`) — prepends
the STORED user message: the entity's context and history keep the frame's
record, but display never shows it — the transcript event carries a
`displayText` with the marker stripped, and `renderMessage` strips it at read
time (`LIVE_FRAME_MARKER_RE`). Nothing is ever written to chat attachments or
the gallery.

Front/back camera switching ("look at me" vs "look at what I'm seeing"): tapping
the self-view bubble cycles `facingMode` when more than one video input exists
(post-permission `enumerateDevices`); a single-webcam desktop gets no switch
affordance. The front camera is mirrored in the preview only — captured frames
are never mirrored.

**One camera, one owner (browser eyes yield).** Flux's browser-sourced
motion-vision holds the camera continuously (`startFluxEyes` in psycheros.js,
frames over `/api/flux/eyes`) — and phones allow a single camera consumer at a
time. The call camera wins: `toggleVoiceCamera` claims its state synchronously
(the flux-eyes acquisition-race lesson) and calls
`window.PsycherosFluxEyes.yield()` before `getUserMedia`; `updateFluxEyes` won't
restart the eyes while `globalThis.isVoiceCameraActive()` is true. When the call
camera goes dark (toggle off or call end), the 5s reconciliation poll restarts
the eyes naturally. The organ treats the frame drought as "app backgrounded" and
simply waits — no server-side change.

## Known gotchas

- **Voice FAB visibility depends on `#messages`.** The floating call button
  (`#voice-call-btn`) lives in `renderAppShell()` as a sibling of `#chat` (so it
  survives HTMX swaps) and is shown only when
  `document.getElementById('messages')` exists — i.e., inside an open
  conversation. `updateVoiceCallButtonVisibility` in `web/js/psycheros.js`
  re-evaluates on every `htmx:afterSwap` into `#chat`. Renaming or removing the
  `#messages` id silently breaks the gate (FAB would disappear everywhere, or
  appear on settings if switched to a negative check).
- **Masked API keys leak into runtime state.** `saveVoiceSettings` returns
  corrected settings; `updateVoiceSettings` must store those, not the masked
  incoming values. `isMaskedApiKey()` + `ensureRealKey()` guards at every
  TTS/STT fetch site catch future masking bugs with a clear "re-enter your API
  key" message instead of a cryptic ByteString error.
- **Each TTS/STT provider uses a different auth header.** Don't assume
  `Authorization: Bearer` everywhere. MiniMax, OpenAI, and custom
  OpenAI-compatible endpoints use Bearer; **ElevenLabs requires `xi-api-key`**
  and rejects Bearer with `"Provided authorization header was invalid."` Keep
  both call sites in sync when touching TTS auth: `streamElevenLabs` in
  `voice/tts.ts` (live pipeline) and `callTTS` in `server/routes.ts` (Test TTS
  button + keep-alive scheduler).
- **Streamed PCM chunks must be byte-aligned before Int16 playback.** HTTP
  framing can split a 2-byte Int16 sample across two chunks; if the client
  treats each chunk independently, `new Int16Array(oddByteLengthBuffer)` throws
  RangeError and every subsequent sample plays as static ("TV losing signal").
  The OpenAI path had this fixed inline (`leftover` carry in
  `streamOpenAICompatible`); ElevenLabs and MiniMax were missing it and would
  static intermittently on Mac especially. `alignChunks()` in `voice/tts.ts` is
  the shared helper — apply it to any new TTS provider's raw byte stream. The
  browser side (`queueAudioFrame` in `web/js/voice.js`) also carries odd bytes
  **Playback takeover seam:** an avatar source whose impl declares
  `takesOverVoicePlayback: true` (a performed pipeline — its takes carry the
  audio) suppresses raw TTS frames client-side (`voice.js` consults
  `window.PsycherosAvatar.ownsVoicePlayback()` before queueing). Daemon-side,
  the pipeline accumulates each turn's synthesized PCM and emits the completed
  utterance as PCM16 WAV to in-process subscribers (`onReplyAudio`,
  `src/voice/events.ts`) — generic seams, no pipeline knowledge here. across
  WebSocket frames via `pendingBytes` as defense-in-depth. Reset on cleanup AND
  on idle-when-playback-empty (mid-sentence aborts can leave a stale byte).
- **Test TTS plays a different format than live voice.** `callTTS` in
  `server/routes.ts` deliberately requests default-format audio (MP3 for
  ElevenLabs, MiniMax, OpenAI) so the browser can decode a single blob — fine
  for a one-shot button click. Live voice uses raw PCM (24kHz Int16) for
  streaming latency. So "Test TTS works but live voice sounds like static" is
  the signature of a streaming-PCM alignment bug, not a provider-config bug.
- **Mic access requires a secure origin.** Browsers silently refuse
  `getUserMedia` on `http://<lan-ip>:port` — no prompt, no error, just denial.
  Users on Mac hitting Psycheros from another machine over plain HTTP will see
  "mic not asking for permission" because the browser won't even prompt. Three
  valid contexts: `http://localhost:3000`, any `https://` URL, or the Tauri
  desktop app (which uses `http://tauri.localhost` internally). The client
  (`setupAudioCapture` in `web/js/voice.js`) detects `!window.isSecureContext`
  and shows an actionable toast — don't strip that check.
- **Tauri macOS desktop needs `NSMicrophoneUsageDescription`** in
  `packages/launcher-v2/src-tauri/Info.plist` (auto-discovered by Tauri 2).
  Without it, macOS won't even prompt the user for mic access — the app silently
  can't capture audio. Windows/Linux Tauri don't need an analog; WebView2 treats
  `tauri.localhost` as secure and OS mic privacy is user-level.
- **Custom OpenAI-compatible TTS servers may return MP3 or WAV, not PCM.** The
  OpenAI TTS API supports `response_format: "pcm"` (raw 24kHz Int16), but
  third-party servers (PocketTTS, Kokoro, etc.) often ignore the parameter and
  return MP3 by default — played as raw PCM that's the "TV losing signal" static
  again. `streamOpenAICompatible` in `voice/tts.ts` now sniffs the first chunk's
  magic bytes + Content-Type and switches paths: WAV is parsed inline (44-byte
  header walk, no new dep); MP3 is decoded via `mpg123-decoder` (WASM, libmpg123
  reference decoder, ~77 KB). Detection logs to the console as "Custom server
  returned mp3 (requested pcm) — decoding transparently." Raw PCM stays on the
  low-latency streaming path. The user shouldn't need to write a FastAPI
  translation layer between their TTS server and Psycheros — that was the
  original bug.
- **Multi-device lock.** One voice session per conversation. Second client
  trying to start voice on the same conversation is rejected.
- **Pulse queuing.** Pulses that fire during a voice call are queued and drained
  at the next conversational break (entity finishes speaking, user isn't
  mid-utterance). Voice call ending with Pulses queued → each resolved as
  `skipped`, fires again on next schedule.
- **Per-conversation write lock.** All persistence for a specific conversation
  must take the per-conversation lock (`acquireLock` in
  `utils/conversation-lock.ts`). Voice turns and chat turns both hold it from
  user-message-persist through final response. Without it, concurrent writes
  corrupt role alternation.
- **`recognition.onend` auto-restart** has three branches that are easy to
  confuse: (1) `pendingEndPTTFlush` → flush the phrase buffer and return
  (recognition just ended from `endPTT`); (2) `pttEnabled && pttHolding` →
  restart recognition (Chrome VAD fired mid-hold); (3) non-PTT path → restart
  with 300ms delay. Out-of-order checks cause either infinite restart loops or
  lost speech.
- **Mid-response audio + `user_speech_start` must respect pipeline state.** TTS
  audio leaking back into the mic (imperfect echo cancellation) triggers the
  browser VAD during the entity's turn. Two server-side guards prevent the
  walkie-talkie state machine from corrupting: `pipeline.pushAudio()` drops
  frames while `processing`/`speaking` (so echo audio doesn't accumulate and get
  processed after the entity finishes); and the `user_speech_start` handler in
  `session-manager.ts` still sets `userSpeaking` (Pulse draining needs it) but
  skips `setState("recording")` when the entity is mid-response. Without either
  guard, state would jump `speaking` → `recording`, `isEntityMidResponse()`
  would return false on the next `user_silence`, and `processAudioTurn` would
  run `setState("processing")` on top of the in-flight turn — firing the "sent"
  tone mid-speaking and potentially having the entity respond to their own echo.

## Open work

- **Per-conversation voice profiles** — currently global active profile.
  Different conversations might want different voices / languages.
- **Cloud STT latency improvements** — beyond what existing providers offer;
  would need to evaluate new providers as they come online.
- **Local TTS packaging** — Kokoro/Chatterbox bundling so users don't have to
  run a separate TTS server. Currently configured via custom `baseUrl`.

## Out of scope

These were considered and deferred during the pivot from Pipecat:

- **Real-time interruption** — barge-in during entity speech. Walkie- talkie
  model is non-interruptible by design. Reviving needs the shelved Pipecat
  pipeline or an equivalent real-time aggregator.
- **Server-side echo cancellation** — `getUserMedia` enables browser echo
  cancellation; no server processing added.
- **Speaker identification** — filtering out non-user speech would need an ML
  model (Web GPU client-side or server-side). Workaround today: push-to-talk
  mode in noisy environments.
