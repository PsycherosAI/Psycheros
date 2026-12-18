/**
 * Walkie-talkie voice pipeline.
 *
 * One user utterance → one EntityTurn.process() call → streamed content
 * chunks routed to TTS. No turn aggregation, no VAD-driven turn-end timers,
 * no cascading responses.
 *
 * State machine:
 *
 *   IDLE ──(audio starts arriving OR ptt_start)──→ RECORDING
 *   RECORDING ──(user_silence OR ptt_end)──→ PROCESSING
 *   PROCESSING ──(first TTS frame)──→ SPEAKING
 *   SPEAKING ──(TTS done)──→ IDLE
 *
 * For browser-native STT the browser sends a finalized transcript directly,
 * so we skip RECORDING and go IDLE → PROCESSING.
 *
 * The pipeline emits events that the session manager translates into
 * WebSocket messages forwarded to the browser:
 *
 *   { type: "state", state: "idle" | "recording" | "processing" | "speaking" }
 *   { type: "transcript", role: "user" | "assistant", text: string }
 *   binary audio frames (Int16 PCM 16kHz mono)
 *
 * All context-building (identity, SA, lorebook, RAG, vault, graph,
 * image-gen, history loading) is handled by EntityTurn — voice mode gets
 * the same context text chat gets. The pipeline only owns the audio side:
 * mic → STT → EntityTurn.process() → sentence-buffer → TTS → audio frames.
 */

import type { EntityTurn } from "../entity/loop.ts";
import type { ChatImageUrlPart } from "../llm/types.ts";
import type { VoiceProfile } from "../llm/voice-settings.ts";
import {
  applySTTCorrections,
  applyTTSPronunciation,
  normalizePunctuationForSpeech,
  prepareSpeechText,
  stripTTag,
} from "./pronunciation.ts";
import { streamTTS } from "./tts.ts";

/** Voice-chat debug log gate (the global VoiceSettings flag — surfaced by
 * updateVoiceSettings on every settings load). When on, the TTS dispatch
 * path journals its steps: a wedged turn then names its own layer. */
let ttsDebugEnabled = false;
export function setTtsDebugEnabled(on: boolean): void {
  ttsDebugEnabled = on;
}
import { emitReplyAudio, pcm16ToWav } from "./events.ts";
import { transcribe } from "./stt.ts";
import type { ToolCall, ToolResult } from "../types.ts";

export type WalkieTalkieState =
  | "idle"
  | "recording"
  | "processing"
  | "speaking";

export type WalkieTalkieEvent =
  | { type: "state"; state: WalkieTalkieState }
  | {
    type: "transcript";
    role: "user" | "assistant";
    text: string;
    /** The turn's tool calls (assistant rows only) — rendered as the
     * same tool cards a reload shows. */
    toolCalls?: ToolCall[];
    /** Tool results keyed for renderMessage's pairing map. */
    toolResults?: ToolResult[];
    /** Original wording for DISPLAY — `text` is TTS-normalized (emphasis
     * stripped, dashes → commas) and reads wrong in the chat. */
    displayText?: string;
    /** The turn's accumulated thinking — live rows render the same
     * collapsed section a reload does. */
    thinking?: string;
  }
  | { type: "audio"; data: Uint8Array }
  | { type: "pulse_start"; name: string }
  | { type: "spontaneous_start" }
  | { type: "tool_start"; toolName: string; toolCallId: string }
  | {
    type: "tool_end";
    toolCallId: string;
    /** The call + its result — live chat rows render the card when the
     * tool COMPLETES (chronological, matching reload's intermediate row). */
    toolCall?: ToolCall;
    result?: ToolResult;
  }
  | { type: "error"; message: string };

/** Maximum chars to accumulate before flushing a sentence to TTS. */
const MAX_SENTENCE_CHARS = 200;
/** Sentence boundary characters trigger an immediate flush. */
const SENTENCE_BOUNDARY = /[.!?。\n]/;

/**
 * A stashed live-camera frame, one-and-done: the browser captures a JPEG
 * at utterance end and sends it just before the turn-trigger message
 * (user_silence / ptt_end / transcript). The next user turn consumes it;
 * it is never persisted anywhere.
 */
export interface VoiceFrameResolution {
  /** Native vision content part for multimodal profiles (transient). */
  visionImages?: ChatImageUrlPart[];
  /** Marker prepended to the user message — the transcript's record. */
  marker?: string;
}

/** Resolves a base64 JPEG into transient pixels and/or a caption marker.
 * Built by the WS route from the active LLM profile + captioning settings
 * (the same vision gate the chat attachment path uses). */
export type VoiceFrameResolver = (
  jpegBase64: string,
) => Promise<VoiceFrameResolution>;

/** Stashed frames older than this are dropped at consume time. Covers the
 * case where a turn never processes (empty STT result) and the frame would
 * otherwise ride the NEXT utterance, long after the moment it captured. */
const USER_FRAME_TTL_MS = 15_000;

/** The live-frame marker prepended to the persisted user message — the
 * transcript's permanent record of each shared frame (pixels are
 * transient). Display surfaces strip it (LIVE_FRAME_MARKER_RE) so the
 * chat never shows the caption text; the entity's context keeps it. */
const LIVE_FRAME_MARKER = "[video call — single live frame]";
export const LIVE_FRAME_MARKER_RE = /^\[video call[^\]]*\]\s*/;

export interface WalkieTalkieSessionOptions {
  profile: VoiceProfile;
  entityTurn: EntityTurn;
  conversationId: string;
  /**
   * Flux-session routing: when the conversation is the live
   * Flux host, voice turns run through the Flux session (continuous
   * context, briefings, mood) instead of the classic episodic
   * EntityTurn — same rule as Pulse routing. The trigger is
   * AWAITABLE (resolves with the Ego's reply text for TTS). Null when
   * flux is off/stopped or the conversation isn't hosted — the classic
   * path runs untouched.
   */
  fluxTurn?: (
    prompt: string,
    sourceDescription: string,
    opts?: { systemSuffix?: string },
  ) => Promise<string | null>;
  /** Appended to EntityTurn's system message (VOICE CHAT MODE note + customInstructions) */
  systemPromptSuffix: string;
}

export class WalkieTalkieSession {
  private profile: VoiceProfile;
  private entityTurn: EntityTurn;
  private fluxTurn:
    | ((
      prompt: string,
      sourceDescription: string,
      opts?: { systemSuffix?: string },
    ) => Promise<string | null>)
    | undefined;
  private conversationId: string;
  private systemPromptSuffix: string;
  /**
   * Live STT language for this call (mid-call switching via the action
   * drawer's Voice row). Null = the profile's own language settings.
   * "auto" = omit the language parameter (Whisper-family auto-detect).
   */
  sttLanguage: string | null = null;
  /**
   * Live-frame vision resolution (single-frame video). Set by the WS route
   * at session creation; null on sessions where no resolver was wired —
   * stashed frames then ride as marker-only.
   */
  visionResolver: VoiceFrameResolver | null = null;
  /** Latest browser-captured camera frame, awaiting the user turn that
   * follows it. Consumed (cleared) by the next user turn; TTL-guarded. */
  private pendingUserFrame: { base64: string; at: number } | null = null;
  private _state: WalkieTalkieState = "idle";
  private audioBuffer: Uint8Array[] = [];
  private eventHandler: ((event: WalkieTalkieEvent) => void) | null = null;
  private currentTurnAbort: AbortController | null = null;
  private _stopped = false;
  /**
   * True while a Pulse-driven turn is in flight (between processPulseTurn
   * start and the response completing). User transcripts that arrive
   * during this window are QUEUED rather than dropped — the Pulse is
   * system-initiated, so the user's intentional turn should still go
   * through once the Pulse finishes. (Verbal blips during a normal
   * entity response are still dropped — see isEntityMidResponse guard.)
   */
  private _isPulseTurn = false;
  /**
   * True while a spontaneous reply (ONE MOUTH) is being spoken. Like a
   * Pulse turn, it's system-initiated — a user transcript arriving
   * during it is QUEUED, not dropped (the press was intentional; they
   * hear him out, then their turn runs). Verbal blips during a normal
   * entity response are still dropped.
   */
  private _isSpontaneousTurn = false;
  private queuedUserTranscript: string | null = null;

  constructor(opts: WalkieTalkieSessionOptions) {
    this.profile = opts.profile;
    this.entityTurn = opts.entityTurn;
    this.fluxTurn = opts.fluxTurn;
    this.conversationId = opts.conversationId;
    this.systemPromptSuffix = opts.systemPromptSuffix;
  }

  get state(): WalkieTalkieState {
    return this._state;
  }

  /** Subscribe to pipeline events. Only one handler at a time. */
  onEvent(handler: (event: WalkieTalkieEvent) => void): void {
    this.eventHandler = handler;
  }

  /** Append audio data to the recording buffer (server-side STT only). */
  pushAudio(audio: Uint8Array): void {
    if (this._stopped) return;
    // Drop frames while the entity is mid-response. TTS audio leaking back
    // into the mic (imperfect echo cancellation) would otherwise accumulate
    // in the buffer and get processed after the entity finishes — letting
    // the entity respond to its own echo. The walkie-talkie model is non-
    // interruptible: anything spoken during the entity's turn is ignored.
    if (this._state === "processing" || this._state === "speaking") return;
    // Buffer frames even before state transitions (e.g. VAD latency).
    // State is set explicitly by ptt_start or user_speech_start.
    // Don't auto-transition on first frame — that causes "Recording" UI
    // to show immediately on call start instead of staying "Listening".
    this.audioBuffer.push(audio);
  }

  /**
   * Process a user turn from accumulated audio (server-side STT mode).
   * Returns when TTS playback completes or the turn is cancelled.
   */
  async processAudioTurn(): Promise<void> {
    if (this._stopped) return;
    // Browser-side VAD can fire `user_silence` while the entity is
    // responding (audio frames are dropped during speaking/processing,
    // so the buffer stays empty). Don't change state in that case —
    // wait for the entity to finish.
    if (this.isEntityMidResponse()) {
      this.audioBuffer = [];
      return;
    }
    if (this.audioBuffer.length === 0) {
      // A VAD cross that produced no buffered frames must not leave the
      // pipeline latched in "recording" — the call-state seam would read
      // perpetual user-speaking and the wake door would never open.
      // Back to idle; listening resumes cleanly.
      if (this._state === "recording") this.setState("idle");
      return;
    }
    const totalBytes = this.audioBuffer.reduce((n, a) => n + a.length, 0);
    const audio = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of this.audioBuffer) {
      audio.set(chunk, offset);
      offset += chunk.length;
    }
    this.audioBuffer = [];

    this.setState("processing");
    const turnAbort = new AbortController();
    this.currentTurnAbort = turnAbort;
    try {
      // Diagnostic: log audio duration so we can tell whether truncation
      // happens before Deepgram (frames missing) or after (Deepgram endpointing).
      // 16kHz mono Int16 = 32000 bytes/sec.
      const audioSeconds = (audio.byteLength / 32000).toFixed(2);
      console.log(
        `[Voice:debug] processAudioTurn — sending ${audio.byteLength} bytes (${audioSeconds}s) to ${this.profile.providerSettings.stt.provider}`,
      );
      const { text: rawText } = await transcribe(
        audio,
        this.profile,
        this.sttLanguage ?? undefined,
      );
      if (turnAbort.signal.aborted) return;
      console.log(
        `[Voice:debug] STT returned ${rawText.length} chars: ${
          rawText.slice(0, 200)
        }`,
      );
      const text = applySTTCorrections(rawText.trim(), this.profile);
      if (!text) {
        this.setState("idle");
        return;
      }
      await this.runEntityTurn(text, turnAbort.signal);
    } catch (err) {
      if (turnAbort.signal.aborted) return;
      // Journaled in the daemon log — STT failures were once visible only
      // as a clipped status line on iOS, leaving nothing greppable.
      console.error(
        `[Voice] STT failed (${this.profile.providerSettings.stt.provider}${
          this.sttLanguage ? `, lang ${this.sttLanguage}` : ""
        }):`,
        err,
      );
      this.emit({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
      this.setState("idle");
    } finally {
      if (this.currentTurnAbort === turnAbort) this.currentTurnAbort = null;
    }
  }

  /**
   * Process a user turn from pre-transcribed text (browser-native STT).
   * Returns when TTS playback completes or the turn is cancelled.
   *
   * Browser STT keeps listening during the entity's turn, so spurious
   * transcripts (verbal blips, background voices picked up by the mic)
   * would otherwise interrupt mid-response. Drop them.
   */
  async processTextTurn(rawText: string): Promise<void> {
    if (this._stopped) return;
    // If the entity is mid-response to a NORMAL user turn (not a Pulse),
    // drop the transcript — it's a verbal blip or background voice, and
    // we don't want it interrupting. The walkie-talkie model is non-
    // interruptible for normal turns.
    //
    // If the entity is mid-response to a PULSE, queue the transcript
    // instead. The Pulse is system-initiated; the user's intentional
    // turn should still go through once the Pulse finishes.
    if (this.isEntityMidResponse()) {
      if (this._isPulseTurn || this._isSpontaneousTurn) {
        this.queuedUserTranscript = rawText;
      }
      return;
    }
    const text = applySTTCorrections(rawText.trim(), this.profile);
    if (!text) return;

    this.setState("processing");
    const turnAbort = new AbortController();
    this.currentTurnAbort = turnAbort;
    try {
      await this.runEntityTurn(text, turnAbort.signal);
    } catch (err) {
      if (turnAbort.signal.aborted) return;
      // Journaled in the daemon log — STT failures were once visible only
      // as a clipped status line on iOS, leaving nothing greppable.
      console.error(
        `[Voice] STT failed (${this.profile.providerSettings.stt.provider}${
          this.sttLanguage ? `, lang ${this.sttLanguage}` : ""
        }):`,
        err,
      );
      this.emit({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
      this.setState("idle");
    } finally {
      if (this.currentTurnAbort === turnAbort) this.currentTurnAbort = null;
    }
  }

  /**
   * Drive a queued Pulse through the voice pipeline. Emits a `pulse_start`
   * event first (browser plays the heartbeat cue + shows the toast), waits
   * briefly for the cue, then runs EntityTurn.process with the Pulse prompt
   * + voice options + Pulse metadata (so EntityTurn adds the
   * `[System — Pulse "..."]` prefix to the persisted message).
   *
   * The session manager drains pendingPulses at speaking→idle transitions.
   * User voice turns stay disabled throughout (state is processing/speaking,
   * pushAudio drops frames, user_silence gets ignored — same as a normal
   * entity response).
   */
  async processPulseTurn(
    promptText: string,
    pulseMeta: {
      pulseId: string;
      pulseName: string;
      skipStickyDecrement?: boolean;
      skipTriggerScan?: boolean;
    },
  ): Promise<void> {
    if (this._stopped) return;
    // Transition to processing FIRST so the browser UI immediately reflects
    // "the entity is busy" (greyed waveform, "Thinking..." label). Then
    // emit pulse_start (triggers the heartbeat cue + toast) and pause
    // briefly so the cue plays cleanly before TTS starts.
    this.setState("processing");
    this._isPulseTurn = true;
    const turnAbort = new AbortController();
    this.currentTurnAbort = turnAbort;
    try {
      this.emit({ type: "pulse_start", name: pulseMeta.pulseName });
      // I own cancellation while the pulse cue plays before my response.
      await new Promise((r) => setTimeout(r, 250));
      if (this._stopped || turnAbort.signal.aborted) return;
      await this.runEntityTurn(promptText, turnAbort.signal, pulseMeta);
    } catch (err) {
      if (turnAbort.signal.aborted) return;
      // Journaled in the daemon log — STT failures were once visible only
      // as a clipped status line on iOS, leaving nothing greppable.
      console.error(
        `[Voice] STT failed (${this.profile.providerSettings.stt.provider}${
          this.sttLanguage ? `, lang ${this.sttLanguage}` : ""
        }):`,
        err,
      );
      this.emit({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
      this.setState("idle");
    } finally {
      if (this.currentTurnAbort === turnAbort) this.currentTurnAbort = null;
      this._isPulseTurn = false;
      // If the user's transcript arrived during the Pulse response (race
      // case the userSpeaking guard didn't catch), process it now that
      // the pipeline is idle again.
      const queued = this.queuedUserTranscript;
      this.queuedUserTranscript = null;
      if (queued && !this._stopped) {
        // Defer slightly so the idle state event fires first and any
        // pending Pulse drain check runs (otherwise we'd jump straight
        // into another turn before the session manager sees idle).
        setTimeout(() => {
          void this.processTextTurn(queued);
        }, 0);
      }
    }
  }

  /**
   * Speak an ALREADY-GENERATED Ego reply into the call (spontaneous
   * speech, ONE MOUTH): the wake door passed during quiet,
   * so his mouth opens unprompted. No LLM call, no persistence — the
   * Flux session's record hooks already wrote the rows; this is purely
   * the voice channel. The spontaneous_start cue fires first so the
   * browser plays the pre-speech earcon (his "opening his mouth"
   * signal, which also covers TTS first-frame latency). The call is
   * busy from entry to idle — he wins races; a PTT press defers until
   * he's done.
   */
  async speakSpontaneous(text: string): Promise<void> {
    if (this._stopped) return;
    // Belt-and-braces: the door checked quiet before generating, but
    // the user may have started talking since. If we're not idle, the
    // reply stays text (it lives in the session record) — never speak
    // over an in-flight exchange.
    if (this._state !== "idle") {
      console.log(
        "[Voice:pipeline] spontaneous reply skipped — call not idle; reply stays text",
      );
      return;
    }
    const cleanedFull = prepareSpeechText(text, this.profile).trim();
    if (!cleanedFull) return;

    const turnAbort = new AbortController();
    this.currentTurnAbort = turnAbort;
    const signal = this.currentTurnAbort.signal;
    this.setState("processing");
    this.emit({ type: "spontaneous_start" });
    this._isSpontaneousTurn = true;
    let ttsFailed = false;

    // Sentence-flush over a complete text (the reply arrives whole —
    // the session generates full turns): same streaming shape as
    // runEntityTurn's flush so audio behavior is identical.
    let sentenceBuffer = "";
    const flushSentence = async () => {
      const chunk = sentenceBuffer;
      sentenceBuffer = "";
      if (!chunk.trim() || ttsFailed || signal.aborted) return;
      const spoken = applyTTSPronunciation(chunk, this.profile);
      // Same double-speak guard as the reply path: retry only before
      // any audio has been emitted.
      let emittedChunks = 0;
      const speakOnce = async () => {
        let firstFrame = true;
        for await (const frame of streamTTS(spoken, this.profile)) {
          if (signal.aborted) return;
          if (firstFrame) {
            firstFrame = false;
            this.setState("speaking");
          }
          emittedChunks++;
          this.emit({ type: "audio", data: frame });
        }
      };
      try {
        try {
          await speakOnce();
        } catch (first) {
          if (
            signal.aborted || ttsFailed || emittedChunks > 0
          ) {
            throw first;
          }
          console.warn(
            "[Voice:pipeline] spontaneous TTS failed before any audio, retrying once:",
            first instanceof Error ? first.message : String(first),
          );
          await speakOnce();
        }
      } catch (ttsErr) {
        console.error(
          "[Voice:pipeline] spontaneous TTS failed:",
          ttsErr instanceof Error ? ttsErr.message : String(ttsErr),
        );
        ttsFailed = true;
        this.emit({
          type: "error",
          message:
            "He had something to say, but the voice failed — it's in the chat as text.",
        });
      }
    };

    try {
      for (const piece of cleanedFull) {
        if (signal.aborted) break;
        sentenceBuffer += piece;
        if (SENTENCE_BOUNDARY.test(piece)) {
          await flushSentence();
        } else if (sentenceBuffer.length >= MAX_SENTENCE_CHARS) {
          await flushSentence();
        }
      }
      if (!signal.aborted && sentenceBuffer.trim()) await flushSentence();
    } finally {
      if (this.currentTurnAbort === turnAbort) this.currentTurnAbort = null;
      this._isSpontaneousTurn = false;
      this.finishVoiceTurn(cleanedFull, signal);
      // A transcript that arrived while he spoke spontaneously (the
      // user pressed during his reply) runs now — same drain pattern as
      // the Pulse turn's finally.
      const queued = this.queuedUserTranscript;
      this.queuedUserTranscript = null;
      if (queued && !this._stopped) {
        setTimeout(() => {
          void this.processTextTurn(queued);
        }, 0);
      }
    }
  }

  /** Cancel any in-flight turn and reset state to idle. */
  async cancel(): Promise<void> {
    if (this.currentTurnAbort) {
      this.currentTurnAbort.abort();
    }
    this.audioBuffer = [];
    this.setState("idle");
  }

  /**
   * Drop any audio accumulated in the recording buffer. Called by the
   * session manager on `ptt_start` so server-side STT + PTT only
   * transcribes audio from the hold period, not from session start.
   */
  clearAudioBuffer(): void {
    this.audioBuffer = [];
  }

  /** Stash the latest live-camera frame (base64 JPEG). Last-write-wins —
   * only the frame captured at the utterance's end should ride the turn. */
  stashUserFrame(base64: string): void {
    this.pendingUserFrame = { base64, at: Date.now() };
  }

  /** Take the stashed frame if one is fresh, clearing the slot either way. */
  private consumeUserFrame(): string | null {
    const frame = this.pendingUserFrame;
    this.pendingUserFrame = null;
    if (!frame) return null;
    if (Date.now() - frame.at > USER_FRAME_TTL_MS) return null;
    return frame.base64;
  }

  /** Current size of the recording buffer in bytes (diagnostic). */
  audioBufferLength(): number {
    return this.audioBuffer.reduce((n, a) => n + a.length, 0);
  }

  /** Stop the session entirely. Future events are dropped. */
  stop(): void {
    this._stopped = true;
    if (this.currentTurnAbort) {
      this.currentTurnAbort.abort();
    }
  }

  // ===========================================================================
  // Internal
  // ===========================================================================

  /**
   * Returns true if a new user turn would interrupt an in-flight entity
   * response. The walkie-talkie model is non-interruptible by default —
   * user verbal blips and background voices during the entity's turn are
   * ignored until the entity finishes speaking.
   */
  private isEntityMidResponse(): boolean {
    return this._state === "processing" || this._state === "speaking";
  }

  /**
   * Drive an EntityTurn.process() iteration, routing content chunks to the
   * TTS pipeline. EntityTurn handles all the context-building, tool
   * execution, persistence (with `[Voice Chat] ` prefix via messagePrefix),
   * context snapshots, and metrics.
  /**
   * Drive an EntityTurn.process() iteration, routing content chunks to the
   * TTS pipeline. EntityTurn handles all the context-building, tool
   * execution, persistence (with `[Voice Chat] ` prefix via messagePrefix),
   * context snapshots, and metrics.
   *
   * `pulseOptions` is set when this turn is being driven by a queued Pulse
   * — EntityTurn adds the `[System — Pulse "..."]` prefix so the entity
   * knows the prompt is system-automated.
   */
  private async runEntityTurn(
    userText: string,
    signal: AbortSignal,
    pulseOptions?: {
      pulseId: string;
      pulseName: string;
      skipStickyDecrement?: boolean;
      skipTriggerScan?: boolean;
    },
  ): Promise<void> {
    if (signal.aborted) return;
    // Live-camera frame (single-frame video): consume the frame the
    // browser sent at this utterance's end and resolve it through the
    // vision gate — pixels transient, marker persisted (the chat
    // attachment discipline). Pulse turns never consume a user frame:
    // a Pulse draining between stash and the user's own turn must not
    // eat their capture. Frame loss must never kill the voice turn.
    let turnVisionImages: ChatImageUrlPart[] | undefined;
    const frameBase64 = pulseOptions ? null : this.consumeUserFrame();
    if (frameBase64) {
      try {
        const resolved = this.visionResolver
          ? await this.visionResolver(frameBase64)
          : { marker: LIVE_FRAME_MARKER };
        turnVisionImages = resolved.visionImages;
        if (resolved.marker) {
          userText = `${resolved.marker} ${userText}`;
        }
      } catch (frameErr) {
        console.error(
          "[Voice:pipeline] live frame resolution failed — continuing without it:",
          frameErr instanceof Error ? frameErr.message : String(frameErr),
        );
      }
    }

    if (signal.aborted) return;

    // Emit the user-side transcript for browser UI display. EntityTurn
    // persists the same text (with prefix) to the DB. displayText drops
    // the live-frame marker — the call view and chat rows never show the
    // caption; the entity's context and history keep it.
    this.emit({
      type: "transcript",
      role: "user",
      text: userText,
      displayText: userText.replace(LIVE_FRAME_MARKER_RE, "").trim(),
    });

    let fullResponse = "";
    let sentenceBuffer = "";
    let firstFrameSent = false;
    // Set when TTS synthesis fails mid-turn. The turn stays alive: the
    // EntityTurn stream keeps draining so the reply still persists, and
    // the user gets an error event explaining the silence. Losing the
    // voice must never cost the message — a dropped reply reads as the
    // entity going dark mid-sentence, and the text is unrecoverable
    // (it only ever existed inside this pipeline).
    let ttsFailed = false;
    let ttsNotified = false;
    this.turnPcm = [];
    this.turnPcmBytes = 0;
    this.turnToolCalls = [];
    this.turnToolResults = [];
    this.turnThinking = "";

    const debugTts = ttsDebugEnabled;
    const flushSentence = async () => {
      const text = sentenceBuffer;
      sentenceBuffer = "";
      if (debugTts) {
        console.log(
          `[Voice:debug] flushSentence: ${text.length} chars${
            ttsFailed ? " (TTS already failed — skipping)" : ""
          }`,
        );
      }
      if (!text.trim()) return;
      // First TTS failure already logged — don't hammer a broken TTS
      // endpoint with the rest of the reply. Keep draining so the
      // EntityTurn stream runs to completion and persists the message.
      if (ttsFailed) return;
      // Order matters: strip <t> tags first (they wrap content we want to
      // preserve), then normalize punctuation (em/en dashes → commas, etc.),
      // then apply user pronunciation substitutions.
      const cleaned = prepareSpeechText(text, this.profile);
      if (!cleaned.trim()) return;
      const spokenText = applyTTSPronunciation(cleaned, this.profile);
      // One retry per sentence: transient provider drops ("error
      // reading a body from connection" — MiniMax) recover with a
      // fresh fetch.
      // Chunks already emitted by THIS flush — a retry after partial
      // audio would re-speak the sentence from the start and the user
      // hears it twice. Retry only when the drop happened before
      // anything played; a mid-stream drop after audio degrades to
      // text.
      let emittedChunks = 0;
      const synthStart = Date.now();
      let firstFrameAt = 0;
      const speakOnce = async () => {
        for await (const chunk of streamTTS(spokenText, this.profile)) {
          if (signal?.aborted) return;
          if (!firstFrameSent) {
            firstFrameSent = true;
            firstFrameAt = Date.now();
            this.setState("speaking");
          }
          emittedChunks++;
          this.turnPcm.push(chunk);
          this.turnPcmBytes += chunk.byteLength;
          this.emit({ type: "audio", data: chunk });
        }
      };
      try {
        try {
          await speakOnce();
        } catch (first) {
          if (
            signal?.aborted || ttsFailed || emittedChunks > 0
          ) {
            throw first;
          }
          console.warn(
            "[Voice:pipeline] TTS failed before any audio, retrying once:",
            first instanceof Error ? first.message : String(first),
          );
          await speakOnce();
        }
        if (debugTts) {
          console.log(
            `[Voice:debug] streamTTS done: ${emittedChunks} frames, first frame ${
              firstFrameAt ? firstFrameAt - synthStart + "ms" : "never"
            }`,
          );
        }
      } catch (ttsErr) {
        console.error(
          "[Voice:pipeline] TTS fetch failed for text:",
          JSON.stringify(spokenText).slice(0, 200),
        );
        console.error(
          "[Voice:pipeline] TTS error:",
          ttsErr instanceof Error ? ttsErr.message : String(ttsErr),
        );
        // Degrade gracefully: keep the turn alive so the EntityTurn stream
        // drains to completion and the reply persists to the DB. Throwing
        // here kills the generator mid-tool-chain, orphaning the final
        // message (the text exists only inside this pipeline, so it is
        // unrecoverable). The user hears silence for the rest of the turn
        // and gets one error event explaining why; the message still lands
        // in the chat transcript.
        ttsFailed = true;
        if (!ttsNotified) {
          ttsNotified = true;
          this.emit({
            type: "error",
            message:
              "Voice output failed mid-reply — the rest of this response will be text-only in the chat, but it was saved.",
          });
        }
      }
    };

    try {
      // Flux-host routing: hosted conversation → the
      // continuous session. The reply arrives as one text (the session
      // generates complete turns); it flows through the identical
      // sentence-flush → TTS path below, so audio behavior is
      // unchanged. The session's record hooks persist both rows (the
      // user row via the trigger's appendUserMessage).
      if (!pulseOptions && this.fluxTurn) {
        // The trigger returns null when the session can't take the turn
        // (stopped mid-call, no manager) — fall through to the classic
        // path rather than dropping the user's words.
        // The voice-mode framing rides the Flux path too: without it,
        // hosted voice calls lose their keep-it-brief instructions and
        // run verbose.
        const fluxReply = await this.fluxTurn(userText, "voice message", {
          systemSuffix: this.systemPromptSuffix,
        });
        if (signal?.aborted) {
          this.setState("idle");
          return;
        }
        if (debugTts) {
          console.log(
            `[Voice:debug] fluxTurn returned ${
              fluxReply === null ? "null (classic path)" : "string"
            }`,
          );
        }
        if (typeof fluxReply === "string") {
          if (fluxReply.trim()) {
            sentenceBuffer = fluxReply;
            await flushSentence();
            fullResponse = fluxReply;
          }
          return this.finishVoiceTurn(fullResponse, signal);
        }
      }

      const stream = this.entityTurn.process(this.conversationId, userText, {
        signal,
        voiceMode: true,
        systemPromptSuffix: this.systemPromptSuffix,
        messagePrefix: "[Voice Chat] ",
        ...(turnVisionImages ? { visionImages: turnVisionImages } : {}),
        ...(pulseOptions ?? {}),
      });

      for await (const event of stream) {
        // Drain the generator even after disconnect so post-yield
        // persistence (tool results) still runs. Breaking would skip
        // the db.addMessage after a tool_result yield, orphaning the
        // tool call — same bug that affected the chat handlers.
        if (signal?.aborted) continue;
        // Route stream events by type. Content feeds the TTS pipeline;
        // tool_call / tool_result drive the tool toast + chime in the
        // browser; other event types (metrics, context snapshots,
        // message_id, image_generated, dom_update) are ignored —
        // EntityTurn handles persistence internally.
        if (event.type === "tool_call") {
          this.turnToolCalls.push(event.toolCall);
          this.emit({
            type: "tool_start",
            toolName: event.toolCall.function.name,
            toolCallId: event.toolCall.id,
          });
          continue;
        }
        if (event.type === "tool_result") {
          this.turnToolResults.push(event.result);
          const call = this.turnToolCalls.find(
            (c) => c.id === event.result.toolCallId,
          );
          this.emit({
            type: "tool_end",
            toolCallId: event.result.toolCallId,
            toolCall: call,
            result: event.result,
          });
          continue;
        }
        if (event.type === "status" && event.status.error) {
          this.emit({ type: "error", message: event.status.error });
          continue;
        }
        if (event.type === "thinking") {
          this.turnThinking += event.content;
          continue;
        }
        if (event.type !== "content") continue;
        const piece = event.content;
        fullResponse += piece;
        sentenceBuffer += piece;
        // Re-check signal before any TTS call — don't synthesize audio
        // for a disconnected client. fullResponse still accumulates
        // (cheap) but is discarded post-loop on abort.
        if (signal?.aborted) continue;
        // Flush at sentence boundaries or when buffer gets large
        const lastChar = piece[piece.length - 1];
        if (lastChar && SENTENCE_BOUNDARY.test(lastChar)) {
          await flushSentence();
        } else if (sentenceBuffer.length >= MAX_SENTENCE_CHARS) {
          await flushSentence();
        }
      }
      // Flush any remaining buffered text
      if (!signal?.aborted && sentenceBuffer.trim()) {
        await flushSentence();
      }
    } catch (err) {
      // Try to flush what we have before surfacing the error
      if (sentenceBuffer.trim() && !signal?.aborted) {
        try {
          await flushSentence();
        } catch { /* surface original error instead */ }
      }
      throw err;
    }

    this.finishVoiceTurn(fullResponse, signal);
  }

  /** Shared turn tail: assistant transcript event + return to idle. */
  private finishVoiceTurn(
    fullResponse: string,
    signal: AbortSignal | undefined,
  ): void {
    if (signal?.aborted) {
      if (this.currentTurnAbort?.signal === signal) this.setState("idle");
      return;
    }
    // Emit the assistant-side transcript (raw response, no TTS
    // substitutions). Persisted by EntityTurn (classic) or the session's
    // record hooks (flux) — the pipeline never writes.
    const cleanedResponse = normalizePunctuationForSpeech(
      stripTTag(fullResponse),
    ).trim();
    if (cleanedResponse) {
      this.emit({
        type: "transcript",
        role: "assistant",
        text: cleanedResponse,
        displayText: stripTTag(fullResponse).trim(),
        thinking: this.turnThinking || undefined,
      });
    }
    if (this.turnPcmBytes > 0) {
      const pcm = new Uint8Array(this.turnPcmBytes);
      let at = 0;
      for (const chunk of this.turnPcm) {
        pcm.set(chunk, at);
        at += chunk.byteLength;
      }
      emitReplyAudio({
        conversationId: this.conversationId,
        wav: pcm16ToWav(pcm),
        text: cleanedResponse,
      });
    }
    this.setState("idle");
  }

  /** The current turn's synthesized audio, for reply-audio consumers
   * (see events.ts) — reset at each turn, drained at finish. */
  private turnPcm: Uint8Array[] = [];
  private turnPcmBytes = 0;
  private turnToolCalls: ToolCall[] = [];
  private turnToolResults: ToolResult[] = [];
  private turnThinking = "";

  public setState(state: WalkieTalkieState): void {
    if (this._stopped) return;
    if (this._state === state) return;
    this._state = state;
    this.emit({ type: "state", state });
  }

  private emit(event: WalkieTalkieEvent): void {
    if (this._stopped) return;
    try {
      this.eventHandler?.(event);
    } catch (err) {
      console.error("[Voice:pipeline] event handler threw:", err);
    }
  }
}
