/**
 * Discord Activity Pre-Summarizer
 *
 * Produces a first-person summary of Discord activity for a given day,
 * written from the entity's perspective using their full identity context.
 * This summary is injected into the daily memory writer prompt so the
 * entity can remember what they did on Discord without raw messages blowing out
 * the context window.
 *
 * A busy day does not fit one request, and it is never made to by dropping
 * messages. The day is walked in time order and cut into batches that each
 * fit, a single oversized message is split into numbered parts, every batch
 * is summarized and the summaries combined. A batch that fails, comes back
 * empty or is cut off at the output limit fails the stage: nothing is marked
 * summarized and no memory is written for the day, so the next catch-up
 * tries the whole day again. (Until 2026-12-16 the overflow was discarded
 * from the front of a conversation-grouped list — whole channels vanished,
 * the newest message went before older ones — and every conversation was
 * still marked summarized, so those hours never reached the entity.)
 */

import { join } from "@std/path";
import type { DBClient } from "../db/mod.ts";
import type { ChatMessage, LLMClient } from "../llm/mod.ts";
import type { Message } from "../types.ts";
import { getTimezoneModifier } from "./date-utils.ts";
import { buildIdentitySystemMessage } from "../entity/context.ts";

/**
 * One request's ceiling: the identity, the prompt and its messages
 * together. ~25k tokens at 4 chars/token, within a 32k context window.
 */
const MAX_PRE_SUMMARY_CHARS = 100_000;
/** Kept free under the ceiling for the part notice and the model's reply. */
const REQUEST_MARGIN_CHARS = 2_000;
/** Messages are never squeezed below this to make room for a long identity. */
const MIN_MESSAGES_CHARS = 20_000;

const DISCORD_SUMMARY_PROMPT =
  `I am {{ENTITY_NAME}}, writing a summary of my Discord activity from today so I can remember it later.

{{INSTRUCTIONS}}

My Discord conversations:

{{MESSAGES}}

I write a concise summary of my Discord activity, grouped by server. I include the names of people I interacted with and the key topics we discussed. I write in first-person — this is my activity, my conversations.`;

const DISCORD_COMBINE_PROMPT =
  `I am {{ENTITY_NAME}}. My Discord activity from today was too long to read at once, so I summarized it in {{COUNT}} parts, in order.

{{INSTRUCTIONS}}

My partial summaries:

{{PARTS}}

I combine them into one concise summary of my Discord activity for the whole day, grouped by server. I include the names of people I interacted with and the key topics we discussed, and I keep every part's content. I write in first-person — this is my activity, my conversations.`;

/** One message as the model reads it; an oversized one becomes several. */
interface DiscordLine {
  id: string;
  conversationId: string;
  /** Time, place and speaker — everything before the message body. */
  prefix: string;
  content: string;
}

const textOf = (line: DiscordLine) => `${line.prefix}: ${line.content}`;

/**
 * Result of Discord activity pre-summarization.
 */
export interface DiscordSummaryResult {
  /** Formatted summary text (empty if no activity, or if the stage failed). */
  summary: string;
  /** Synthetic chat ID for memory tagging (e.g. "Discord-ServerName-2026-05-08") */
  syntheticChatId: string;
  /** Real conversation IDs that were processed (for summarized_chats tracking).
   *  Empty when the stage failed: nothing may be marked summarized then. */
  conversationIds: string[];
  /** The stage failed — a batch errored, came back empty or was cut off. */
  failed?: boolean;
  error?: string;
  messageCount?: number;
  batchCount?: number;
}

/** A failure of this stage, as opposed to a bug in it. */
class StageFailure extends Error {}

const isCutOff = (finishReason: string) =>
  finishReason === "length" || finishReason === "max_tokens";

/** Read one worker stream to its end. A transport error propagates. */
async function collect(
  llm: LLMClient,
  messages: ChatMessage[],
): Promise<{ text: string; finishReason: string }> {
  let text = "";
  let finishReason = "";
  for await (const chunk of llm.chatStream(messages)) {
    if (chunk.type === "content") {
      text += chunk.content;
    } else if (chunk.type === "done") {
      finishReason = String(
        (chunk as { finishReason?: string }).finishReason ?? "",
      ).toLowerCase();
    }
  }
  return { text, finishReason };
}

const speakable = (m: Message) =>
  (m.role === "user" || m.role === "assistant") && m.content.trim().length > 0;

/** A clock for the lines, in the day's own timezone when it is known. */
function clockFor(timezone?: string): (at: Date) => string {
  const format = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(timezone ? { timeZone: timezone } : {}),
  });
  return (at) => format.format(at);
}

function lineFor(
  message: Message & { conversationId: string },
  place: { serverName: string; channelName: string },
  clock: (at: Date) => string,
): DiscordLine {
  const where = place.serverName === "DM"
    ? `DM (${place.channelName})`
    : `${place.serverName} / #${place.channelName}`;
  const who = message.role === "user" ? "User" : "Entity";
  return {
    id: message.id,
    conversationId: message.conversationId,
    prefix: `[${clock(message.createdAt)}] ${where} — **${who}**`,
    content: message.content,
  };
}

/** A line too long for any batch, as numbered parts that each fit. */
function partsOf(line: DiscordLine, budget: number): DiscordLine[] {
  const overhead = line.prefix.length + 64;
  const room = Math.max(Math.floor(budget / 2), budget - overhead);
  const pieces: DiscordLine[] = [];
  const total = Math.ceil(line.content.length / room);
  for (let i = 0; i < total; i++) {
    pieces.push({
      ...line,
      prefix: `${line.prefix} (part ${i + 1} of ${total})`,
      content: line.content.slice(i * room, (i + 1) * room),
    });
  }
  return pieces;
}

/**
 * The day's lines in time order, cut where the next line would not fit.
 * Nothing is dropped: a line longer than the budget arrives in parts.
 */
export function splitIntoBatches(
  lines: DiscordLine[],
  budget: number,
): DiscordLine[][] {
  const batches: DiscordLine[][] = [];
  let current: DiscordLine[] = [];
  let length = 0;
  const close = () => {
    if (current.length > 0) batches.push(current);
    current = [];
    length = 0;
  };
  for (const line of lines) {
    const pieces = textOf(line).length > budget
      ? partsOf(line, budget)
      : [line];
    for (const piece of pieces) {
      const size = textOf(piece).length + 2;
      if (length + size > budget) close();
      current.push(piece);
      length += size;
    }
  }
  close();
  return batches;
}

interface CallContext {
  llm: LLMClient;
  identity: string;
  entityName: string;
  instructions: string;
  /** What one request may carry: identity, prompt and messages together. */
  budget: number;
}

/** Summarize one batch. A batch cut off at the output limit is summarized
 *  again as two halves — a cut-off summary is never used — and a single
 *  line that still cuts off fails the stage. */
async function summarizeBatch(
  batch: DiscordLine[],
  notice: string,
  ctx: CallContext,
): Promise<string> {
  const prompt = DISCORD_SUMMARY_PROMPT
    .replace("{{ENTITY_NAME}}", ctx.entityName)
    .replace("{{INSTRUCTIONS}}", ctx.instructions + notice)
    .replace("{{MESSAGES}}", batch.map(textOf).join("\n\n"));
  const { text, finishReason } = await collect(ctx.llm, [
    { role: "system", content: ctx.identity },
    { role: "user", content: prompt },
  ]);
  if (isCutOff(finishReason)) {
    if (batch.length === 1) {
      throw new StageFailure("a batch was cut off at the output limit");
    }
    console.warn(
      `[Memory] Discord pre-summary: a batch of ${batch.length} message(s) was cut off at the output limit; summarizing it as two halves`,
    );
    const middle = Math.ceil(batch.length / 2);
    const halves = [batch.slice(0, middle), batch.slice(middle)];
    const summaries: string[] = [];
    for (const half of halves) {
      summaries.push(await summarizeBatch(half, notice, ctx));
    }
    return summaries.join("\n");
  }
  if (!text.trim()) throw new StageFailure("a batch came back empty");
  return text.trim();
}

/** One summary from the batch summaries. Too many to combine at once are
 *  combined in groups first. */
async function combine(parts: string[], ctx: CallContext): Promise<string> {
  const budget = Math.max(
    MIN_MESSAGES_CHARS,
    ctx.budget + DISCORD_SUMMARY_PROMPT.length - DISCORD_COMBINE_PROMPT.length,
  );
  if (parts.join("\n\n").length > budget) {
    const groups: string[][] = [];
    let group: string[] = [];
    let length = 0;
    for (const part of parts) {
      if (group.length > 0 && length + part.length > budget) {
        groups.push(group);
        group = [];
        length = 0;
      }
      group.push(part);
      length += part.length;
    }
    if (group.length > 0) groups.push(group);
    const merged: string[] = [];
    for (const g of groups) merged.push(await combine(g, ctx));
    return await combine(merged, ctx);
  }
  const prompt = DISCORD_COMBINE_PROMPT
    .replace("{{ENTITY_NAME}}", ctx.entityName)
    .replace("{{COUNT}}", String(parts.length))
    .replace("{{INSTRUCTIONS}}", ctx.instructions)
    .replace(
      "{{PARTS}}",
      parts.map((p, i) => `### Part ${i + 1}\n${p}`).join("\n\n"),
    );
  const { text, finishReason } = await collect(ctx.llm, [
    { role: "system", content: ctx.identity },
    { role: "user", content: prompt },
  ]);
  if (isCutOff(finishReason)) {
    throw new StageFailure(
      "the combined summary was cut off at the output limit",
    );
  }
  if (!text.trim()) {
    throw new StageFailure("the combined summary came back empty");
  }
  return text.trim();
}

/**
 * Summarize Discord activity for a specific date.
 *
 * @returns DiscordSummaryResult with summary text and tracking IDs. On a
 * failure `failed` is set and `conversationIds` is empty — the caller must
 * not mark anything summarized, so the day is retried.
 */
export async function summarizeDiscordActivity(
  date: Date,
  db: DBClient,
  llm: LLMClient,
  dataRoot: string,
  config: { timezone?: string; cutoffHour?: number; instructions?: string },
): Promise<DiscordSummaryResult> {
  const dateStr = date.toISOString().split("T")[0];

  // Load entity name from general settings
  let entityName = "the AI entity";
  try {
    const text = await Deno.readTextFile(
      join(dataRoot, ".psycheros", "general-settings.json"),
    );
    const saved = JSON.parse(text) as { entityName?: string };
    if (saved.entityName) entityName = saved.entityName;
  } catch { /* use default */ }

  const modifier = config.timezone
    ? getTimezoneModifier(config.timezone, config.cutoffHour ?? 5)
    : undefined;

  const messages = db.getMessagesByDate(date, modifier, "discord").filter(
    speakable,
  );
  if (messages.length === 0) {
    return { summary: "", syntheticChatId: "", conversationIds: [] };
  }

  const conversationIds = [...new Set(messages.map((m) => m.conversationId))];
  const places = new Map<string, { serverName: string; channelName: string }>();
  const serverNames = new Set<string>();
  for (const convId of conversationIds) {
    const conv = db.getConversation(convId);
    const serverName = conv?.sourceServerName || "DM";
    serverNames.add(serverName);
    places.set(convId, {
      serverName,
      channelName: conv?.sourceChannelName || conv?.title || "unknown",
    });
  }

  // Build synthetic chat ID: Discord-ServerName-date (or Discord-DM-date for DMs)
  const syntheticChatId = `Discord-${
    Array.from(serverNames).join("-")
  }-${dateStr}`;

  const clock = clockFor(config.timezone);
  const lines = messages.map((m) =>
    lineFor(m, places.get(m.conversationId)!, clock)
  );

  let batches: DiscordLine[][] = [];
  try {
    const identity = await buildIdentitySystemMessage(dataRoot);
    const instructions = config.instructions?.trim()
      ? config.instructions.trim() + "\n\n"
      : "";
    const ctx: CallContext = {
      llm,
      identity,
      entityName,
      instructions,
      budget: Math.max(
        MIN_MESSAGES_CHARS,
        MAX_PRE_SUMMARY_CHARS - identity.length - instructions.length -
          DISCORD_SUMMARY_PROMPT.length - REQUEST_MARGIN_CHARS,
      ),
    };
    batches = splitIntoBatches(lines, ctx.budget);

    const parts: string[] = [];
    for (let i = 0; i < batches.length; i++) {
      const notice = batches.length > 1
        ? `\n(This is part ${
          i + 1
        } of ${batches.length} of the day's messages; I summarize this part on its own.)\n`
        : "";
      parts.push(await summarizeBatch(batches[i], notice, ctx));
    }
    const summary = parts.length === 1 ? parts[0] : await combine(parts, ctx);
    if (!summary.trim()) throw new StageFailure("the summary came back empty");

    if (batches.length > 1) {
      console.log(
        `[Memory] Discord pre-summary: ${messages.length} message(s) in ${batches.length} batch(es) for ${dateStr}`,
      );
    }
    return {
      summary,
      syntheticChatId,
      conversationIds,
      messageCount: messages.length,
      batchCount: batches.length,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(
      `[Memory] Discord pre-summary failed for ${dateStr}: ${reason}. ${messages.length} message(s) across ${batches.length} batch(es) — nothing is marked summarized and the day's memory waits for the next catch-up`,
    );
    return {
      summary: "",
      syntheticChatId,
      conversationIds: [],
      failed: true,
      error: reason,
      messageCount: messages.length,
      batchCount: batches.length,
    };
  }
}
