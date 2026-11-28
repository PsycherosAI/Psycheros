/**
 * What a workspace session's result says to the entity.
 *
 * The entity's context is for its conversation, not for a workspace's
 * technical output. What flows back — in a tool result or in the completion
 * Pulse — is the key information; the full output is read on request
 * (`output`). OpenCode's final message stands in for a summary only when it
 * is shorter than one would be.
 */

import type { ChatMessage } from "../llm/types.ts";
import type { LLMClient } from "../llm/client.ts";
import { createWorkerClient } from "../llm/mod.ts";
import type { OpenCodeRunResult } from "./session.ts";

const SUMMARY_SYSTEM_PROMPT =
  `You are reporting the result of a workspace session to the entity that delegated it. The entity is busy in a conversation with its user; your text is all it will see of the session, and it should never have to skip past detail to learn how things stand.

Write one or two sentences. They say what came of the work and what, if anything, the entity needs to do next:
- When something had to be fixed, built or found: say it was done (or quote the error if it failed) and name what changed.
- When the entity or its user must act — a decision, a value, a path to pass on — quote exactly that, nothing more.
- When the result is itself a longer text (an explanation, a draft, a report, a file), say only that it is done and stored. Never list the topics it covers or reproduce passages; the entity reads the text itself when it needs it.

Examples:
  Fixed the failing import in src/llm/client.ts; the tests pass. Nothing further needed.
  Done — the 200-word explanation you asked for is written.
  It failed: npm test exits 1 on two snapshot tests (expected output drifted after the rename). Nothing was changed.

A line saying that the full text is stored and how to read it is added after yours — don't write that part yourself, and don't say how long the text is.

Leave out how the work was done: steps, tool calls, logs, code, intermediate output, and remarks about rules the workspace followed. 500 tokens is an absolute ceiling for exceptional cases — a list of several items that each need action — never a target. Plain text.`;

/**
 * A final message no longer than this is the result itself: shorter than the
 * summary that would replace it.
 */
export const SHORT_OUTPUT_CHARS = 500;

/**
 * An answer the entity asked for is handed over whole, in a tool result, up
 * to this many characters (~3k tokens). Past it the result carries the first
 * page and the way to the rest.
 */
export const WHOLE_OUTPUT_CHARS = 12_000;

/** How much of a stored output one page of the workspace `output` action returns. */
export const OUTPUT_PAGE_CHARS = 6_000;
export const OUTPUT_PAGE_MAX_CHARS = 12_000;

/**
 * With no model to distil, how much of the output a result quotes before
 * pointing at the stored text. The whole message used to come back.
 */
export const FALLBACK_HEAD_CHARS = 1_500;

/** How much of a session's transcript the distiller is given. */
const DISTILLER_INPUT_CHARS = 48_000;

/**
 * Distill a workspace session result into what the entity needs to proceed.
 * Without a model the final message is returned whole (the legacy fallback —
 * `resultForEntity` does not use it; it pages instead).
 */
export async function distillSummary(
  run: OpenCodeRunResult,
  llm: LLMClient | null,
): Promise<string> {
  return (await distill(run, llm)) ?? run.finalText ??
    (run.ok
      ? "Workspace session completed."
      : `Workspace session failed: ${run.error ?? "unknown error"}`);
}

async function distill(
  run: OpenCodeRunResult,
  llm: LLMClient | null,
): Promise<string | null> {
  if (!llm) return null;
  try {
    const messages: ChatMessage[] = [
      { role: "system", content: SUMMARY_SYSTEM_PROMPT },
      { role: "user", content: buildTranscriptExcerpt(run) },
    ];
    let text = "";
    for await (const chunk of llm.chatStream(messages)) {
      if (chunk.type === "content") {
        text += chunk.content;
      }
    }
    const trimmed = text.trim();
    if (trimmed) return trimmed;
  } catch (err) {
    console.error("[workspace] summary distillation failed:", err);
  }
  return null;
}

/**
 * A finished run as the entity reads it — in a tool result or a completion
 * Pulse, the same text either way. The key information, never the output
 * whole and never cut off mid-thought:
 *
 * - a final message shorter than a summary is the result itself;
 * - otherwise what the model distils, and where the full output is;
 * - with no model to distil (none configured, or its call failed), the start
 *   of the output and where the rest is — the whole message used to come
 *   back here, and that is what filled the entity's context.
 *
 * The note about a failed run is part of the text; callers add their own
 * header.
 */
export async function resultForEntity(
  run: OpenCodeRunResult,
  sessionId: string,
  worker: LLMClient | null,
): Promise<string> {
  const note = run.ok
    ? ""
    : `\n\n(Note: the workspace reported a failure: ${
      run.error ?? "unknown error"
    })`;
  const output = run.finalText ?? "";
  if (!output) return "The workspace produced no final message." + note;
  if (output.length <= SHORT_OUTPUT_CHARS) return output + note;
  const stored = storedOutputNote(sessionId, { length: output.length });
  const summary = await distill(run, worker);
  if (summary) return `${summary}\n\n${stored}` + note;
  const page = pageOutput(output, 0, FALLBACK_HEAD_CHARS);
  return `(No summary model is configured, so this is the first ${page.text.length} characters of the output rather than its key points.)\n\n${page.text}\n\n${stored}` +
    note;
}

/**
 * The workspace's worker model, or null when there is none to use: the
 * supplied one first, else the env-keyed worker client (it throws when the
 * ZAI_* variables are unset). The workspace used to build that client alone,
 * so for anyone who configured a model through the UI no result was ever
 * distilled and no write proposal was reflected on.
 */
export function workerFrom(
  factory?: () => LLMClient | null,
): LLMClient | null {
  try {
    return factory?.() ?? createWorkerClient();
  } catch {
    return null;
  }
}

/**
 * One page of a stored output. `from` is where the page starts (an offset
 * past the end gives an empty page); `nextOffset` is absent on the last page.
 */
export function pageOutput(
  text: string,
  offset: number,
  limit: number,
): { text: string; total: number; from: number; nextOffset?: number } {
  const total = text.length;
  const from = Math.max(0, Math.min(Math.trunc(offset) || 0, total));
  const size = Math.max(
    1,
    Math.min(Math.trunc(limit) || OUTPUT_PAGE_CHARS, OUTPUT_PAGE_MAX_CHARS),
  );
  const end = Math.min(from + size, total);
  return {
    text: text.slice(from, end),
    total,
    from,
    ...(end < total ? { nextOffset: end } : {}),
  };
}

/**
 * Where the rest of a result is, as a result phrases it. `clarification`
 * names a stored answer instead of the session's output.
 */
export function storedOutputNote(
  sessionId: string,
  options: { what?: string; clarification?: number; length?: number } = {},
): string {
  const what = options.what ?? "The full output";
  const size = options.length !== undefined
    ? ` (${options.length} characters)`
    : "";
  const which = options.clarification !== undefined
    ? `, clarification: ${options.clarification}`
    : "";
  return `${what}${size} is stored: workspace action "output", session_id "${sessionId}"${which}, offset 0. Resuming the session does not retrieve it.`;
}

/**
 * Build the transcript excerpt the model distils from. Not the entire raw
 * event stream — that could be huge — but the meaningful narrative: assistant
 * messages and tool-call summaries. A long one is given as its start and its
 * end, so a big session still gets a summary instead of a failed call.
 */
function buildTranscriptExcerpt(run: OpenCodeRunResult): string {
  const lines: string[] = [];

  for (const event of run.rawEvents) {
    const text = extractEventText(event);
    if (text) {
      lines.push(text);
    }
  }

  if (lines.length === 0) {
    return run.finalText
      ? `(No structured events; final message):\n${run.finalText}`
      : "(Workspace produced no extractable output.)";
  }

  const transcript = lines.join("\n\n");
  if (transcript.length <= DISTILLER_INPUT_CHARS) return transcript;

  const head = Math.floor(DISTILLER_INPUT_CHARS / 4);
  const tail = DISTILLER_INPUT_CHARS - head;
  const omitted = transcript.length - head - tail;
  return `${
    transcript.slice(0, head)
  }\n\n[… ${omitted} characters omitted …]\n\n${transcript.slice(-tail)}`;
}

/**
 * Extract a human-readable text representation from an OpenCode event —
 * assistant text chunks, tool calls, tool results.
 */
function extractEventText(
  event: { type: string; [k: string]: unknown },
): string | null {
  switch (event.type) {
    // text events have part.text
    case "text":
    case "assistant":
    case "message": {
      const partText = (event as { part?: { text?: string } }).part?.text;
      const directText = (event as { text?: string }).text;
      const text = partText ?? directText;
      if (typeof text === "string" && text.trim()) return text;
      return null;
    }
    case "tool_call": {
      // Schema: { type: "tool_call", part: { name, args } } or top-level
      const part = (event as { part?: { name?: string; args?: unknown } }).part;
      const name = part?.name ?? (event as { name?: string }).name;
      const args = part?.args ?? (event as { args?: unknown }).args;
      return `[tool call: ${name ?? "unknown"}(${
        JSON.stringify(args ?? {}).slice(0, 200)
      })]`;
    }
    case "tool_result": {
      const part = (event as { part?: { result?: unknown } }).part;
      const result = part?.result ?? (event as { result?: unknown }).result;
      const text = typeof result === "string"
        ? result
        : JSON.stringify(result ?? "").slice(0, 300);
      return `[tool result: ${text}]`;
    }
    case "error": {
      const err = (event as { error?: { data?: { message?: string } } }).error;
      const msg = err?.data?.message;
      return msg ? `[error: ${msg}]` : null;
    }
    default:
      return null;
  }
}
