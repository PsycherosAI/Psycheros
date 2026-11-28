/**
 * Voice reply-audio events — the generic tap for in-process consumers
 * (a performed-avatar pipeline is the first). The pipeline accumulates a
 * voice turn's synthesized PCM and, at turn end, offers the full
 * utterance as a WAV to subscribers. Listeners run detached — a consumer
 * can never delay or break a voice turn.
 */

export interface ReplyAudioEvent {
  conversationId: string;
  /** The turn's full utterance: PCM16LE mono 24 kHz WAV bytes. */
  wav: Uint8Array<ArrayBuffer>;
  /** Spoken text (post pronunciation/substitution) — diagnostics. */
  text: string;
}

type Listener = (event: ReplyAudioEvent) => void;

const listeners = new Set<Listener>();

/** Subscribe to completed voice replies. Returns an unsubscribe fn. */
export function onReplyAudio(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The pipeline's emit — fire-and-forget, listener errors contained. */
export function emitReplyAudio(event: ReplyAudioEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (err) {
      console.warn("[Voice] reply-audio listener threw:", err);
    }
  }
}

/** Wrap PCM16LE mono samples as a RIFF/WAV byte buffer (24 kHz). */
export function pcm16ToWav(
  pcm: Uint8Array,
  sampleRate = 24000,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.length);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits
  ascii(36, "data");
  view.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}
