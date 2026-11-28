/**
 * I use this to send an audio clip in the conversation — for now always
 * text spoken aloud in my own voice, words that are better heard than read.
 * The clip plays only when the person clicks it; my reply beside it stays
 * text. The tool is named for the clip, not for speech: other kinds of
 * audio can join it later without a new tool.
 */

import { formatDuration, storeEntityClip } from "../audio/mod.ts";
import {
  clipVoice,
  ttsConfigured,
  ttsOnly,
  type VoiceProfile,
} from "../llm/voice-settings.ts";
import { getVoiceSessionManager } from "../voice/session-manager.ts";
import {
  applyTTSPronunciation,
  prepareSpeechText,
} from "../voice/pronunciation.ts";
import { streamTTS, TARGET_SAMPLE_RATE } from "../voice/tts.ts";
import type { Tool, ToolContext } from "./types.ts";
import type { MessageMetadata, ToolResult } from "../types.ts";

const MAX_TEXT_CHARS = 1000;

export const audioClipTool: Tool = {
  definition: {
    type: "function",
    function: {
      name: "audio_clip",
      description:
        "I send a short audio clip in this conversation: the text, spoken aloud in my own voice. For words that land better heard than read.",
      parameters: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description:
              `Exactly what I say in the clip, up to ${MAX_TEXT_CHARS} characters.`,
          },
        },
        required: ["text"],
      },
    },
  },
  // Offered only where it can be heard and made: a voice is set up for
  // calls (the clip is spoken in it), no live call holds the conversation
  // (the call already speaks), and this is not a Discord turn (its window
  // shows no player).
  visibleIn: (ctx) =>
    ttsConfigured(clipVoice(ctx.config?.voiceSettings)) &&
    !ctx.config?.discordContext &&
    !getVoiceSessionManager().isConversationInVoice(ctx.conversationId),
  execute: executeAudioClip,
};

async function executeAudioClip(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const raw = typeof args.text === "string" ? args.text.trim() : "";
  if (!raw) {
    return {
      toolCallId: ctx.toolCallId,
      content: "Error: nothing to speak — 'text' is needed.",
      isError: true,
    };
  }
  if (raw.length > MAX_TEXT_CHARS) {
    return {
      toolCallId: ctx.toolCallId,
      content:
        `Error: that is ${raw.length} characters and a clip carries up to ${MAX_TEXT_CHARS}. Say less, or send it as more than one clip.`,
      isError: true,
    };
  }
  const voice = clipVoice(ctx.config.voiceSettings);
  if (!ttsConfigured(voice)) {
    return {
      toolCallId: ctx.toolCallId,
      content:
        "Error: no voice is set up for me yet — one is added under Settings → Audio.",
      isError: true,
    };
  }
  // Clips are spoken in the voice the Clips tab picks, with the same
  // preparation a call's speech gets.
  const profile: VoiceProfile = ttsOnly(voice);
  const spoken = applyTTSPronunciation(
    prepareSpeechText(raw, profile).trim(),
    profile,
  );
  if (!spoken) {
    return {
      toolCallId: ctx.toolCallId,
      content: "Error: there is nothing speakable in that text.",
      isError: true,
    };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of streamTTS(spoken, profile)) {
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } catch (error) {
    return {
      toolCallId: ctx.toolCallId,
      content: `Error: the speech service did not answer (${
        error instanceof Error ? error.message : String(error)
      }).`,
      isError: true,
    };
  }
  if (total === 0) {
    return {
      toolCallId: ctx.toolCallId,
      content: "Error: the speech service returned no audio.",
      isError: true,
    };
  }

  const pcm = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    pcm.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const clip = await storeEntityClip(
    ctx.config.dataRoot,
    pcm,
    TARGET_SAMPLE_RATE,
  );
  const audio: NonNullable<MessageMetadata["audio"]> = {
    path: clip.url,
    filePath: `audio/entity/${clip.filename}`,
    text: raw,
    durationMs: clip.durationMs,
  };
  return {
    toolCallId: ctx.toolCallId,
    content: `Audio clip sent — ${formatDuration(clip.durationMs)}.`,
    metadata: { audio },
  };
}
