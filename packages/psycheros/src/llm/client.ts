/**
 * LLM Client
 *
 * Handles communication with LLM APIs using the OpenAI-compatible protocol.
 * Supports streaming requests, tool calling, and chain-of-thought reasoning.
 * Works with any OpenAI-compatible endpoint (OpenRouter, OpenAI, Alibaba, etc.).
 */

import type { ToolDefinition } from "../types.ts";
import type { LLMConnectionProfile } from "./provider-presets.ts";
import { inferProvider, LLM_PROVIDER_PRESETS } from "./provider-presets.ts";
import type {
  ChatContent,
  ChatMessage,
  ChatRequest,
  ChatResponseChunk,
  LLMConfig,
  StreamChunk,
} from "./types.ts";
import { LLMError } from "./types.ts";
import type { MetricsCollector } from "../metrics/mod.ts";
import { recordChunk, recordFirstByte } from "../metrics/mod.ts";
import {
  detectModelCapabilities,
  filterSamplingParams,
  supportsEnableThinkingParam,
  supportsReasoningEffortParam,
  supportsThinkingToggle,
} from "./model-capabilities.ts";

/**
 * Accumulator for building tool calls from streamed chunks.
 */
interface ToolCallAccumulator {
  id: string;
  name: string;
  arguments: string;
}

/**
 * Emit accumulated tool calls as StreamChunks.
 * Clears the accumulator map after emitting.
 */
function* emitAccumulatedToolCalls(
  accumulators: Map<number, ToolCallAccumulator>,
): Generator<StreamChunk, void, unknown> {
  for (const [index, acc] of accumulators) {
    if (acc.id && acc.name) {
      yield {
        type: "tool_call",
        toolCall: {
          id: acc.id,
          type: "function",
          function: {
            name: acc.name,
            arguments: acc.arguments,
          },
        },
      };
    }
    accumulators.delete(index);
  }
}

/** Promise-based delay for retry backoff. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build provider-specific HTTP headers.
 *
 * OpenRouter requires an `HTTP-Referer` or `X-Title` header to identify
 * the calling application. Without it, requests return
 * "Missing Authentication header". I send both headers so OpenRouter
 * can attribute traffic correctly regardless of which header it checks.
 */
function buildProviderHeaders(baseUrl: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const lower = baseUrl.toLowerCase();

  if (lower.includes("openrouter.ai")) {
    headers["HTTP-Referer"] = "https://github.com/anthropics/psycheros";
    headers["X-Title"] = "Psycheros";
  }

  return headers;
}

function estimateContentChars(content: ChatContent): number {
  if (typeof content === "string") return content.length;
  return content.reduce((sum, part) => {
    if (part.type === "text") return sum + part.text.length;
    // Image tokens vary by provider and resolution. I keep this conservative
    // for request logging without pretending data URL bytes are prompt text.
    return sum + 1200;
  }, 0);
}

/**
 * Endpoint-and-model pairs whose provider refused function tools together
 * with reasoning, and that now get reasoning turned off whenever a request
 * carries tools. OpenAI's gpt-5.6 family does this on chat completions, and
 * there the model's default reasoning already counts: a request with no
 * effort setting at all is refused too, so no profile setting could avoid
 * it. Learned from the provider's own rejection, so a model name needs no
 * rule here.
 */
const reasoningOffWithTools = new Set<string>();

/**
 * Endpoint-and-model pairs whose provider refuses requests that try to turn
 * reasoning off — "reasoning is mandatory" endpoints. OpenRouter's
 * reasoning-mandatory models reject every off-switch this client speaks
 * (`reasoning: {enabled: false}`, `thinking: {type: "disabled"}`,
 * `enable_thinking: false`, `reasoning_effort: "none"` alike), and every
 * small job sends one, because titles, peeks, memories and voice all run
 * with thinking off. Requests to a learned endpoint carry no off-switch at
 * all: the mandatory reasoning stays on, the same omission an unknown model
 * family gets. Learned from the provider's own rejection, so a model name
 * needs no rule here.
 */
const reasoningMandatory = new Set<string>();

/** The key the learning sets remember an endpoint-model pair under. */
function endpointKey(config: LLMConfig): string {
  return `${config.baseUrl}|${config.model}`;
}

/** Whether this request body carries an explicit reasoning-off switch. */
function carriesReasoningOff(request: ChatRequest): boolean {
  return request.thinking?.type === "disabled" ||
    request.enable_thinking === false ||
    request.reasoning?.enabled === false ||
    request.reasoning_effort === "none";
}

/**
 * Turn reasoning off in the shape the provider's own API speaks: OpenRouter
 * takes the reasoning object, completions-native providers the effort
 * parameter. Whatever the request already carried gives way.
 */
function applyReasoningOff(request: ChatRequest, config: LLMConfig): void {
  const provider = config.provider?.toLowerCase() ?? "";
  if (
    provider === "openrouter" ||
    config.baseUrl.toLowerCase().includes("openrouter.ai")
  ) {
    request.reasoning = { enabled: false };
  } else {
    request.reasoning_effort = "none";
  }
}

/** The provider's text when it refused tools carried with reasoning. */
const toolsWithReasoningRefusal =
  /function tools with reasoning_effort are not supported/i;

/** The provider's text when it refused a request that disabled reasoning. */
const reasoningOffRefusal = /reasoning (?:is mandatory|cannot be disabled)/i;

/**
 * The provider's error text if a 400 body matches `pattern`, else null.
 * Direct providers put the text at `error.message`; proxies bury the
 * upstream text inside their own envelope (OpenRouter: `error.metadata.raw`
 * under "Provider returned error"), so the match runs over the whole
 * serialized body and the message for the log is best-effort.
 */
async function providerRefusal(
  copy: Response,
  pattern: RegExp,
): Promise<string | null> {
  let body: unknown;
  try {
    body = await copy.json();
  } catch {
    return null;
  }
  const text = JSON.stringify(body);
  if (!pattern.test(text)) return null;
  const error = (body as {
    error?: { message?: unknown; metadata?: { raw?: unknown } };
  })?.error;
  // The upstream text beats the proxy's own envelope line ("Provider
  // returned error") when both are there.
  if (typeof error?.metadata?.raw === "string" && error.metadata.raw) {
    return error.metadata.raw;
  }
  if (typeof error?.message === "string" && error.message) {
    return error.message;
  }
  return text.slice(0, 300);
}

/**
 * Client for communicating with the LLM API.
 */
export class LLMClient {
  private readonly config: LLMConfig;
  private readonly providerHeaders: Record<string, string>;
  private _loggedReasoningField = false;

  constructor(config: LLMConfig) {
    this.config = config;
    this.providerHeaders = buildProviderHeaders(config.baseUrl);
  }

  /**
   * Whether I carry my reasoning_content back to the next inference call
   * within one entity turn. Exposed so callers (EntityTurn construction in
   * routes.ts) can pass the resolved value through to EntityConfig without
   * re-implementing the tri-state resolution.
   */
  get persistentReasoningIntraTurn(): boolean {
    return this.config.persistentReasoningIntraTurn;
  }

  /**
   * Make a streaming chat request.
   *
   * Yields parsed chunks that classify the content type for easy consumption.
   * Tool calls are accumulated across chunks and emitted when complete.
   *
   * @param messages - The conversation messages
   * @param tools - Optional tool definitions
   * @param options - Optional request parameters including metrics collector
   * @yields StreamChunk objects with classified content
   */
  async *chatStream(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    options?: {
      temperature?: number;
      maxTokens?: number;
      metricsCollector?: MetricsCollector;
    },
  ): AsyncGenerator<StreamChunk, void, unknown> {
    const request = this.buildRequest(messages, tools, true, options);
    const firstChunkTimeout = this.config.firstChunkTimeout ?? 180_000;
    const streamStallTimeout = this.config.streamStallTimeout ?? 120_000;

    // Log the outgoing request for observability
    const toolCount = tools?.length ?? 0;
    const messageCount = messages.length;
    // Rough token estimate: ~4 chars per token across all message content + tool defs
    const payloadChars =
      messages.reduce((acc, m) => acc + estimateContentChars(m.content), 0) +
      (tools ? JSON.stringify(tools).length : 0);
    const estimatedTokens = Math.ceil(payloadChars / 4);
    console.log(
      `[LLM] Sending request to ${this.config.baseUrl} — model=${this.config.model}, ` +
        `messages=${messageCount}, tools=${toolCount}, thinking=${this.config.thinkingEnabled}, ` +
        `~${estimatedTokens} tokens (${payloadChars} chars)`,
    );
    const requestStart = Date.now();

    const response = await this.makeRequest(request);

    const connectMs = Date.now() - requestStart;
    console.log(
      `[LLM] Connected in ${connectMs}ms — HTTP ${response.status} ${response.statusText}`,
    );

    // Record first byte timing if metrics collector is provided
    if (options?.metricsCollector) {
      recordFirstByte(options.metricsCollector);
    }

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    if (!response.body) {
      throw new LLMError("Response body is null", "NO_BODY");
    }

    // Validate response content-type — if the upstream didn't return SSE,
    // the stream parser will silently produce 0 content chunks.
    const contentType = response.headers.get("content-type") || "";
    if (
      !contentType.includes("text/event-stream") &&
      !contentType.includes("text/plain")
    ) {
      throw new LLMError(
        `Upstream returned non-streaming response (content-type: ${
          contentType || "missing"
        }) — ` +
          "check that the base URL points to the chat completions endpoint " +
          "(e.g. https://openrouter.ai/api/v1/chat/completions)",
        "INVALID_RESPONSE_TYPE",
      );
    }

    // Track tool calls being accumulated across chunks
    const toolCallAccumulators = new Map<number, ToolCallAccumulator>();

    // Track the last finish reason we saw (to use in done event)
    let lastFinishReason: string | null = null;
    // Track if we've already emitted a done event
    let doneEmitted = false;
    // Track content chunks for stall/empty detection
    let contentChunkCount = 0;
    let thinkingChunkCount = 0;
    // Track consecutive malformed chunks
    let consecutiveMalformed = 0;
    const MAX_CONSECUTIVE_MALFORMED = 5;
    // Track whether we've received any data yet (first chunk gets a longer timeout)
    let receivedFirstChunk = false;
    // Collect raw lines for diagnostics when stream produces 0 content.
    // Captures ALL non-empty lines (not just data: lines) so non-SSE
    // responses (e.g. JSON errors, HTML pages) are also visible.
    const rawLines: string[] = [];
    const MAX_RAW_LINES = 20;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        // First read gets a longer timeout since the model may be thinking before
        // producing any output. Subsequent reads use the shorter stall timeout.
        const timeout = receivedFirstChunk
          ? streamStallTimeout
          : firstChunkTimeout;
        const { done, value } = await this.readWithTimeout(reader, timeout);

        if (done) {
          // Flush any remaining bytes from the decoder
          buffer += decoder.decode();
          break;
        }

        if (!receivedFirstChunk) {
          receivedFirstChunk = true;
          const firstChunkMs = Date.now() - requestStart;
          console.log(`[LLM] First stream data arrived in ${firstChunkMs}ms`);
        }

        buffer += decoder.decode(value, { stream: true });

        // Process complete lines from the buffer
        const lines = buffer.split("\n");
        buffer = lines.pop() || ""; // Keep incomplete line in buffer

        for (const line of lines) {
          const trimmed = line.trim();
          // Collect non-empty lines for diagnostics
          if (trimmed.length > 0) {
            if (rawLines.length >= MAX_RAW_LINES) rawLines.shift();
            rawLines.push(trimmed);
          }

          const chunk = this.parseSSELine(line);

          if (chunk === null) {
            consecutiveMalformed = 0; // Reset on valid (empty/comment) lines
            continue; // Empty line or comment
          }

          if (chunk === "done") {
            const elapsed = Date.now() - requestStart;
            console.log(
              `[LLM] Stream complete — ${contentChunkCount} content chunks (${thinkingChunkCount} thinking) in ${elapsed}ms, ` +
                `finish_reason=${lastFinishReason || "stop"}`,
            );
            // Emit any remaining tool calls before done
            yield* emitAccumulatedToolCalls(toolCallAccumulators);
            // Only emit done if we haven't already (from finish_reason)
            if (!doneEmitted) {
              yield { type: "done", finishReason: lastFinishReason || "stop" };
              doneEmitted = true;
            }
            return;
          }

          if (chunk === "malformed") {
            consecutiveMalformed++;
            if (consecutiveMalformed >= MAX_CONSECUTIVE_MALFORMED) {
              throw new LLMError(
                `Received ${MAX_CONSECUTIVE_MALFORMED} consecutive malformed SSE chunks from the API — ` +
                  "the upstream response may be corrupted",
                "MALFORMED_STREAM",
              );
            }
            continue;
          }

          consecutiveMalformed = 0; // Reset on valid parsed chunk

          // Detect upstream error responses in the SSE stream.
          // Some providers (e.g. OpenRouter) return errors with HTTP 200 in the
          // stream body: {"error":{"message":"...","code":"..."}} instead of the
          // normal {"choices":[...]} format. Without this check, error responses
          // are silently dropped by processChunk (which returns early on missing
          // choices), resulting in 0 content chunks and no visible error.
          const rawChunk = chunk as unknown as Record<string, unknown>;
          if (
            "error" in rawChunk && rawChunk.error &&
            typeof rawChunk.error === "object"
          ) {
            const err = rawChunk.error as Record<string, unknown>;
            const errMsg = typeof err.message === "string"
              ? err.message
              : JSON.stringify(err);
            const errCode = typeof err.code === "string"
              ? err.code
              : "UPSTREAM_STREAM_ERROR";
            console.error(
              `[LLM] Upstream error in SSE stream: ${errMsg} (code=${errCode})`,
            );
            throw new LLMError(`Upstream API error: ${errMsg}`, errCode);
          }

          // Process the chunk
          for (
            const streamChunk of this.processChunk(
              chunk,
              toolCallAccumulators,
            )
          ) {
            // Track finish reason but don't emit done yet - wait for [DONE] signal
            if (streamChunk.type === "done") {
              lastFinishReason = streamChunk.finishReason;
              // Don't yield the done chunk here - we'll emit it when we see [DONE]
              continue;
            }
            if (
              streamChunk.type === "content" || streamChunk.type === "thinking"
            ) {
              contentChunkCount++;
              if (streamChunk.type === "thinking") thinkingChunkCount++;
            }
            // Record chunk timing for metrics
            if (options?.metricsCollector) {
              const isContent = streamChunk.type === "content" ||
                streamChunk.type === "thinking";
              recordChunk(options.metricsCollector, isContent);
            }
            yield streamChunk;
          }
        }
      }

      // Process any remaining buffer
      if (buffer.trim()) {
        const chunk = this.parseSSELine(buffer);
        if (chunk && chunk !== "done" && chunk !== "malformed") {
          for (
            const streamChunk of this.processChunk(
              chunk,
              toolCallAccumulators,
            )
          ) {
            if (streamChunk.type === "done") {
              lastFinishReason = streamChunk.finishReason;
              continue;
            }
            if (
              streamChunk.type === "content" || streamChunk.type === "thinking"
            ) {
              contentChunkCount++;
              if (streamChunk.type === "thinking") thinkingChunkCount++;
            }
            // Record chunk timing for metrics
            if (options?.metricsCollector) {
              const isContent = streamChunk.type === "content" ||
                streamChunk.type === "thinking";
              recordChunk(options.metricsCollector, isContent);
            }
            yield streamChunk;
          }
        }
      }

      // If we never got a [DONE] signal but the stream ended, emit done now
      if (!doneEmitted) {
        const elapsed = Date.now() - requestStart;
        console.warn(
          `[LLM] Stream ended without [DONE] signal — ${contentChunkCount} content chunks (${thinkingChunkCount} thinking) in ${elapsed}ms, ` +
            `finish_reason=${lastFinishReason || "unknown"}`,
        );
        // When 0 content chunks were received, dump all raw lines for diagnosis.
        // This catches non-SSE responses, upstream errors, or format mismatches
        // that would otherwise be completely invisible.
        if (contentChunkCount === 0) {
          if (rawLines.length > 0) {
            console.error(
              "[LLM] Raw response data (0 content chunks — possible non-SSE response or upstream error):\n" +
                rawLines.map((l) => `  ${l}`).join("\n"),
            );
          } else {
            console.error(
              "[LLM] Stream ended with 0 content chunks and received no parseable data at all",
            );
          }
        }
        // Emit any remaining tool calls
        yield* emitAccumulatedToolCalls(toolCallAccumulators);
        yield { type: "done", finishReason: lastFinishReason || "stop" };
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be released after cancel() in timeout path
      }
    }
  }

  /**
   * Read from a stream reader with a stall timeout.
   * If no data arrives within the timeout period, throws an LLMError.
   */
  private readWithTimeout(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    timeoutMs: number,
  ): Promise<ReadableStreamReadResult<Uint8Array>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // Cancel the reader to tear down the underlying TCP connection.
        // This also resolves the pending read() with { done: true },
        // but since our promise is already rejected, that's a no-op.
        reader.cancel().catch(() => {});
        reject(
          new LLMError(
            `LLM stream timed out — no data received for ${
              Math.round(timeoutMs / 1000)
            }s. ` +
              "The upstream API may be overloaded or the connection was dropped.",
            "STREAM_STALL_TIMEOUT",
          ),
        );
      }, timeoutMs);

      reader.read().then(
        (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /**
   * Build a chat request object.
   */
  private buildRequest(
    messages: ChatMessage[],
    tools: ToolDefinition[] | undefined,
    stream: boolean,
    options?: { temperature?: number; maxTokens?: number },
  ): ChatRequest {
    const request: ChatRequest = {
      model: this.config.model,
      messages,
      stream,
    };

    const provider = this.config.provider?.toLowerCase() || "";
    const baseUrl = this.config.baseUrl.toLowerCase();

    if (this.config.thinkingEnabled) {
      if (
        provider === "zai" || provider === "nanogpt" ||
        baseUrl.includes("api.z.ai") || baseUrl.includes("nano-gpt")
      ) {
        // Z.ai / NanoGPT: use the thinking parameter to enable reasoning.
        // When I carry my reasoning_content back to subsequent inference
        // calls (intra-turn persistence), Z.ai's Preserved Thinking needs
        // clear_thinking: false so the API doesn't wipe reasoning between
        // iterations of my agent loop.
        request.thinking = { type: "enabled" };
        if (this.config.persistentReasoningIntraTurn) {
          request.thinking.clear_thinking = false;
        }
      } else if (
        provider === "openrouter" || baseUrl.includes("openrouter.ai")
      ) {
        // OpenRouter: use the reasoning parameter to enable reasoning tokens
        request.reasoning = {};
      }
      // Other providers: reasoning tokens returned automatically if model supports them

      // Reasoning effort — free-form write-in, sent verbatim when the
      // family accepts the param (or OpenRouter normalizes it). Known
      // families without the param drop it: a stale effort value after a
      // model switch must not 400 the turn.
      const effort = this.config.reasoningEffort?.trim();
      if (effort) {
        if (
          provider === "openrouter" || baseUrl.includes("openrouter.ai")
        ) {
          request.reasoning = { ...(request.reasoning ?? {}), effort };
        } else if (supportsReasoningEffortParam(this.config.model)) {
          request.reasoning_effort = effort;
        } else {
          console.warn(
            `[LLM] Model "${this.config.model}" does not support a reasoning-effort parameter — "${effort}" stripped from request`,
          );
        }
      }
    } else if (!reasoningMandatory.has(endpointKey(this.config))) {
      // Thinking off has to actually reach the provider. Absent a
      // parameter, hybrid reasoners default to thinking on and burn the
      // completion budget before a visible token — an omitted setting
      // reads as a muted one, not a disabled one. The off-switch goes
      // out only in a shape the model family is verified to accept;
      // everyone else keeps the omission (and the summarizer's own
      // output budget and retry ladder cover the difference).
      const zaiShaped = provider === "zai" || provider === "nanogpt" ||
        baseUrl.includes("api.z.ai") || baseUrl.includes("nano-gpt");
      const deepseekShaped = baseUrl.includes("api.deepseek.com");
      const alibabaShaped = provider === "alibaba" ||
        baseUrl.includes("dashscope") || baseUrl.includes("qwencloud") ||
        baseUrl.includes("aliyuncs");
      const openrouterShaped = provider === "openrouter" ||
        baseUrl.includes("openrouter.ai");

      if (
        (zaiShaped || deepseekShaped) &&
        supportsThinkingToggle(this.config.model)
      ) {
        // DeepSeek's official API documents the same thinking param as
        // Z.ai — same shape, same off-switch.
        request.thinking = { type: "disabled" };
      } else if (
        alibabaShaped && supportsEnableThinkingParam(this.config.model)
      ) {
        // Model Studio's toggle is a top-level body param, and not
        // every hosted model accepts false — always-thinking variants
        // (GLM-5.3, Kimi-K3 direct) fail the request, so their rules
        // carry no flag.
        request.enable_thinking = false;
      } else if (openrouterShaped) {
        request.reasoning = { enabled: false };
      }
    }

    if (tools && tools.length > 0) {
      request.tools = tools;
      request.tool_choice = "auto";
    }

    // Gather effective values: per-call options override config-level defaults
    const effectiveTemperature = options?.temperature ??
      this.config.temperature;
    const effectiveMaxTokens = options?.maxTokens ?? this.config.maxTokens;

    // Filter parameters against the model's capabilities. With the
    // default-sampling switch on, only the token limit goes in.
    const sampling = this.config.useDefaultSampling === true ? {} : {
      temperature: effectiveTemperature,
      topP: this.config.topP,
      topK: this.config.topK,
      frequencyPenalty: this.config.frequencyPenalty,
      presencePenalty: this.config.presencePenalty,
    };
    const { params, stripped } = filterSamplingParams(this.config.model, {
      ...sampling,
      maxTokens: effectiveMaxTokens,
    });

    if (stripped.length > 0) {
      const family = detectModelCapabilities(this.config.model).family;
      console.warn(
        `[LLM] Model "${this.config.model}" (${family}) does not support: ` +
          stripped.map((s) => `${s.param}=${s.value}`).join(", ") +
          " — stripped from request",
      );
    }

    if (params.temperature !== undefined) {
      request.temperature = params.temperature;
    }

    if (params.maxTokens !== undefined) {
      const capabilities = detectModelCapabilities(this.config.model);
      if (capabilities.usesMaxCompletionTokens) {
        request.max_completion_tokens = params.maxTokens;
      } else {
        request.max_tokens = params.maxTokens;
      }
    }

    if (params.topP !== undefined) {
      request.top_p = params.topP;
    }

    if (params.topK !== undefined && params.topK > 0) {
      request.top_k = params.topK;
    }

    if (params.frequencyPenalty !== undefined) {
      request.frequency_penalty = params.frequencyPenalty;
    }

    if (params.presencePenalty !== undefined) {
      request.presence_penalty = params.presencePenalty;
    }

    return request;
  }

  /**
   * Make the HTTP request to the API with a connection timeout.
   * Retries on transient errors (rate limit, 5xx, network) with exponential backoff.
   *
   * A 400 that refuses function tools with reasoning sends the request once
   * more with reasoning off, and remembers that for the model. A 400 that
   * refuses reasoning-off instead — "reasoning is mandatory" — sends it once
   * more without any off-switch, and remembers that.
   * @throws LLMError on permanent failures or after exhausting retries
   */
  private async makeRequest(request: ChatRequest): Promise<Response> {
    const maxRetries = this.config.maxRetries ?? 3;
    const baseDelayMs = 1000;
    const jitterMs = 500;
    const endpoint = endpointKey(this.config);
    const mandatoryReasoning = reasoningMandatory.has(endpoint);
    if (mandatoryReasoning) {
      // Learned refusal: this endpoint rejects the off-switches. Drop only
      // those — a reasoning-on request keeps its shape — so the tools
      // workaround's off-switch below never lands here either.
      if (request.reasoning_effort === "none") delete request.reasoning_effort;
      if (request.reasoning?.enabled === false) delete request.reasoning;
      if (request.thinking?.type === "disabled") delete request.thinking;
      if (request.enable_thinking === false) delete request.enable_thinking;
    } else if (request.tools?.length && reasoningOffWithTools.has(endpoint)) {
      applyReasoningOff(request, this.config);
    }

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const connectTimeout = this.config.connectTimeout ?? 180_000;
      const controller = new AbortController();
      const timer = setTimeout(() => {
        console.error(
          `[LLM] Connection timeout — no HTTP response from API after ${
            Math.round(connectTimeout / 1000)
          }s. Aborting request.`,
        );
        controller.abort();
      }, connectTimeout);

      let response: Response;
      try {
        response = await fetch(this.config.baseUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.config.apiKey}`,
            ...this.providerHeaders,
          },
          body: JSON.stringify(request),
          signal: controller.signal,
        });
      } catch (error) {
        clearTimeout(timer);
        if (error instanceof DOMException && error.name === "AbortError") {
          if (attempt < maxRetries) {
            const delay = baseDelayMs * (2 ** attempt) +
              Math.random() * jitterMs;
            console.warn(
              `[LLM] Connection timeout, retry ${
                attempt + 1
              }/${maxRetries} after ${Math.round(delay)}ms`,
            );
            await sleep(delay);
            continue;
          }
          throw new LLMError(
            `LLM API connection timed out after ${connectTimeout}ms — the upstream API may be down or unreachable`,
            "CONNECT_TIMEOUT",
          );
        }
        // Network error
        if (attempt < maxRetries) {
          const delay = baseDelayMs * (2 ** attempt) + Math.random() * jitterMs;
          console.warn(
            `[LLM] Network error, retry ${attempt + 1}/${maxRetries} after ${
              Math.round(delay)
            }ms`,
          );
          await sleep(delay);
          continue;
        }
        const message = error instanceof Error
          ? error.message
          : "Unknown network error";
        throw new LLMError(`Network error: ${message}`, "NETWORK_ERROR");
      }

      clearTimeout(timer);

      // Check if the response status warrants a retry
      const status = response.status;
      if (status === 429 || status >= 500) {
        if (attempt < maxRetries) {
          // Parse retry-after header if present (seconds or HTTP date)
          let retryAfterMs = baseDelayMs * (2 ** attempt) +
            Math.random() * jitterMs;
          const retryAfter = response.headers.get("retry-after");
          if (retryAfter) {
            const parsed = parseInt(retryAfter, 10);
            if (!isNaN(parsed)) {
              retryAfterMs = parsed * 1000 + Math.random() * jitterMs;
            }
          }
          console.warn(
            `[LLM] HTTP ${status}, retry ${attempt + 1}/${maxRetries} after ${
              Math.round(retryAfterMs)
            }ms`,
          );
          // Consume the body so the connection can be reused
          await response.body?.cancel();
          await sleep(retryAfterMs);
          continue;
        }
        // Exhausted retries — return the error response and let the caller handle it
        return response;
      }

      // A model that refused tools with reasoning goes again with reasoning
      // off — once. A second refusal is returned for the caller to raise.
      if (
        status === 400 && request.tools?.length &&
        !reasoningOffWithTools.has(endpoint)
      ) {
        const refusal = await providerRefusal(
          response.clone(),
          toolsWithReasoningRefusal,
        );
        if (refusal) {
          reasoningOffWithTools.add(endpoint);
          console.warn(
            `[LLM] ${this.config.model} at ${this.config.baseUrl} refused function tools with reasoning on: "${refusal}" — sending reasoning off with tools from now on`,
          );
          return await this.makeRequest(request);
        }
      }

      // An endpoint that refused the off-switch goes again without one —
      // once. Learned endpoints have theirs stripped before the request, so
      // a second refusal is returned for the caller to raise.
      if (
        status === 400 && !mandatoryReasoning &&
        carriesReasoningOff(request)
      ) {
        const refusal = await providerRefusal(
          response.clone(),
          reasoningOffRefusal,
        );
        if (refusal) {
          reasoningMandatory.add(endpoint);
          console.warn(
            `[LLM] ${this.config.model} at ${this.config.baseUrl} refuses requests that turn reasoning off: "${refusal}" — sending no reasoning off-switch to it from now on`,
          );
          return await this.makeRequest(request);
        }
      }

      return response;
    }

    // Should not reach here, but satisfy the compiler
    throw new LLMError("Unexpected retry loop exit", "INTERNAL_ERROR");
  }

  /**
   * Handle an error response from the API.
   */
  private async handleErrorResponse(response: Response): Promise<never> {
    let errorMessage = `API request failed with status ${response.status}`;
    let errorCode: string | undefined;

    try {
      const errorBody = await response.json();
      if (errorBody.error) {
        errorMessage = errorBody.error.message || errorMessage;
        errorCode = errorBody.error.code;
      }
    } catch {
      // If we can't parse the error body, use the status text
      errorMessage = `${errorMessage}: ${response.statusText}`;
    }

    console.error(
      `[LLM] API error — HTTP ${response.status}, code=${
        errorCode || "none"
      }, message=${errorMessage}`,
    );

    throw new LLMError(errorMessage, errorCode, response.status);
  }

  /**
   * Parse a single SSE line.
   *
   * @returns The parsed chunk, "done" for end signal, or null for empty/comment lines
   */
  private parseSSELine(
    line: string,
  ): ChatResponseChunk | "done" | "malformed" | null {
    const trimmed = line.trim();

    // Skip empty lines and comments
    if (!trimmed || trimmed.startsWith(":")) {
      return null;
    }

    // Check for data prefix
    if (!trimmed.startsWith("data:")) {
      return null;
    }

    // Extract the data content
    const data = trimmed.slice(5).trim();

    // Check for done signal
    if (data === "[DONE]") {
      return "done";
    }

    // Parse JSON
    try {
      return JSON.parse(data) as ChatResponseChunk;
    } catch {
      console.warn("[LLM] Failed to parse SSE chunk:", data.substring(0, 200));
      return "malformed";
    }
  }

  /**
   * Process a parsed chunk and yield stream chunks.
   *
   * Note: This yields a "done" chunk when finish_reason is present, but
   * the caller should intercept this to track the finish reason rather
   * than forwarding it directly to consumers. The actual done event
   * should be emitted when the [DONE] SSE signal is received.
   */
  private *processChunk(
    chunk: ChatResponseChunk,
    toolCallAccumulators: Map<number, ToolCallAccumulator>,
  ): Generator<StreamChunk, void, unknown> {
    // Guard against missing or empty choices array
    if (!chunk.choices || chunk.choices.length === 0) {
      return;
    }

    for (const choice of chunk.choices) {
      const delta = choice.delta;

      // Guard against missing delta
      if (!delta) {
        continue;
      }

      // Handle thinking/reasoning content
      // Check multiple fields used by different providers:
      // - reasoning_content: Zhipu/Z.ai direct
      // - reasoning: OpenRouter, DeepSeek, some proxies
      // - thinking: Claude via OpenRouter
      // - reasoning_details: OpenRouter structured reasoning array
      let reasoning: string | undefined;
      let detectedField: string | undefined;
      if (delta.reasoning_content) {
        reasoning = delta.reasoning_content;
        detectedField = "reasoning_content";
      } else if (delta.reasoning) {
        reasoning = delta.reasoning;
        detectedField = "reasoning";
      } else if (delta.thinking) {
        reasoning = delta.thinking;
        detectedField = "thinking";
      } else if (
        delta.reasoning_details && delta.reasoning_details.length > 0
      ) {
        reasoning = delta.reasoning_details
          .filter((d) => d.type === "reasoning.text" && d.text)
          .map((d) => d.text)
          .join("");
        if (reasoning) detectedField = "reasoning_details";
      }
      if (reasoning) {
        if (!this._loggedReasoningField) {
          console.log(
            `[LLM] Detected reasoning via delta.${detectedField} — model supports chain-of-thought`,
          );
          this._loggedReasoningField = true;
        }
        yield { type: "thinking", content: reasoning };
      }

      // Handle main content
      if (delta.content) {
        yield { type: "content", content: delta.content };
      }

      // Handle tool calls (accumulate across chunks)
      if (delta.tool_calls) {
        for (const toolCallDelta of delta.tool_calls) {
          const index = toolCallDelta.index;

          // Get or create accumulator for this tool call index
          let acc = toolCallAccumulators.get(index);
          if (!acc) {
            acc = { id: "", name: "", arguments: "" };
            toolCallAccumulators.set(index, acc);
          }

          // Accumulate the tool call data
          if (toolCallDelta.id) {
            acc.id = toolCallDelta.id;
          }
          if (toolCallDelta.function?.name) {
            acc.name = toolCallDelta.function.name;
          }
          if (toolCallDelta.function?.arguments) {
            acc.arguments += toolCallDelta.function.arguments;
          }
        }
      }

      // Handle finish reason
      if (choice.finish_reason) {
        // Log non-standard finish reasons with the full raw chunk for diagnostics
        const expectedReasons = new Set(["stop", "tool_calls", "length"]);
        if (!expectedReasons.has(choice.finish_reason)) {
          console.error(
            `[LLM] Unexpected finish_reason="${choice.finish_reason}" — raw chunk: ` +
              JSON.stringify(chunk),
          );
        }

        // Emit completed tool calls when we hit tool_calls finish reason
        if (choice.finish_reason === "tool_calls") {
          yield* emitAccumulatedToolCalls(toolCallAccumulators);
        }

        // Yield done with the actual finish reason
        // (caller should intercept this and emit later with [DONE])
        yield { type: "done", finishReason: choice.finish_reason };
      }
    }
  }
}

/**
 * Create an LLM client with the default configuration.
 *
 * If no API key is provided via options or ZAI_API_KEY env var, returns an
 * unconfigured placeholder client. The server will still start and the user
 * can configure a key through the web UI. Actual API calls will fail until
 * a key is set.
 *
 * @param options - Optional configuration overrides
 */
export function createDefaultClient(
  options?: Partial<LLMConfig>,
): LLMClient {
  const apiKey = options?.apiKey || Deno.env.get("ZAI_API_KEY");

  if (!apiKey) {
    // No key yet — return an unconfigured client so the server can start.
    // The user can set a key via Settings > LLM Settings in the web UI.
    return new LLMClient({
      baseUrl: "",
      apiKey: "",
      model: "",
      thinkingEnabled: false,
      persistentReasoningIntraTurn: false,
      provider: "custom",
    });
  }

  const config: LLMConfig = {
    baseUrl: options?.baseUrl ||
      Deno.env.get("ZAI_BASE_URL") ||
      "https://api.z.ai/api/paas/v4/chat/completions",
    apiKey,
    model: options?.model || Deno.env.get("ZAI_MODEL") || "glm-4.7",
    thinkingEnabled: options?.thinkingEnabled ?? true,
    persistentReasoningIntraTurn: options?.persistentReasoningIntraTurn ??
      false,
    provider: options?.provider ?? "custom",
    ...parseTimeoutEnvVars(options),
  };

  return new LLMClient(config);
}

/**
 * Create an LLM client configured for the worker model.
 *
 * Uses the same API credentials but with a lighter model (ZAI_WORKER_MODEL)
 * suitable for quick tasks like auto-titling conversations.
 *
 * @param options - Optional configuration overrides
 */
export function createWorkerClient(
  options?: Partial<LLMConfig>,
): LLMClient {
  const apiKey = options?.apiKey || Deno.env.get("ZAI_API_KEY");

  if (!apiKey) {
    // Throw instead of returning a broken empty-URL client. Callers wrap
    // construction in try/catch and fall back gracefully (e.g. distillSummary
    // falls through to finalText). The previous behavior — returning an
    // LLMClient with baseUrl:"" — failed at chat-time with cryptic
    // "Invalid URL: ''" errors that bypassed the fallback path entirely.
    throw new Error(
      "createWorkerClient: no API key configured. Set ZAI_API_KEY env var " +
        "or pass options.apiKey (e.g. from the user's selected LLM profile).",
    );
  }

  const config: LLMConfig = {
    baseUrl: options?.baseUrl ||
      Deno.env.get("ZAI_BASE_URL") ||
      "https://api.z.ai/api/paas/v4/chat/completions",
    apiKey,
    model: options?.model || Deno.env.get("ZAI_WORKER_MODEL") || "GLM-4.5-Air",
    thinkingEnabled: options?.thinkingEnabled ?? false, // Worker model doesn't need thinking
    persistentReasoningIntraTurn: options?.persistentReasoningIntraTurn ??
      false,
    ...parseTimeoutEnvVars(options),
  };

  return new LLMClient(config);
}

/**
 * The most a worker model is ever allowed to answer with. The worker does
 * small jobs — titles, daily memories, summaries — and a main model's token
 * limit can exceed what a smaller worker accepts.
 */
export const WORKER_MAX_TOKENS = 8_192;

/**
 * Create an LLM client from a connection profile.
 *
 * @param profile - The connection profile to use
 * @param options - Optional overrides:
 *   - useWorker: Use the profile's workerModel instead of the main model.
 *     A worker takes none of the connection's sampling settings and none of
 *     its thinking settings — only a token limit, capped at
 *     WORKER_MAX_TOKENS: it is often a different model behind the same
 *     connection, and one that refuses a setting would fail every small job.
 *   - thinkingEnabled: Override the profile's thinking setting
 *   - persistentReasoningIntraTurn: Override the profile's persistent-reasoning setting
 * @throws LLMError if the profile has no API key
 */
export function createClientFromProfile(
  profile: LLMConnectionProfile,
  options?: {
    useWorker?: boolean;
    thinkingEnabled?: boolean;
    persistentReasoningIntraTurn?: boolean;
  },
): LLMClient {
  if (!profile.apiKey) {
    throw new LLMError(
      "API key is required in the connection profile.",
      "MISSING_API_KEY",
    );
  }

  const worker = options?.useWorker === true;
  const config: LLMConfig = {
    baseUrl: profile.baseUrl,
    apiKey: profile.apiKey,
    model: worker && profile.workerModel ? profile.workerModel : profile.model,
    thinkingEnabled: options?.thinkingEnabled ??
      (worker ? false : profile.thinkingEnabled),
    // Effort rides only the main model with thinking on — worker clients
    // run thinking off, and the client gates the send behind thinkingEnabled.
    ...(worker || options?.thinkingEnabled === false
      ? {}
      : { reasoningEffort: profile.reasoningEffort }),
    persistentReasoningIntraTurn: resolvePersistentReasoningIntraTurn(
      profile,
      options,
    ),
    provider: profile.provider,
    ...(worker
      ? {
        // No sampling setting reaches a worker — not even a per-call
        // temperature, which the default-sampling switch withholds too.
        maxTokens: Math.min(profile.maxTokens, WORKER_MAX_TOKENS),
        useDefaultSampling: true,
      }
      : {
        temperature: profile.temperature,
        topP: profile.topP,
        topK: profile.topK,
        frequencyPenalty: profile.frequencyPenalty,
        presencePenalty: profile.presencePenalty,
        maxTokens: profile.maxTokens,
        useDefaultSampling: profile.useDefaultSampling,
      }),
    ...parseTimeoutEnvVars(),
  };

  // A worker with a main model behind it hands a failed job to that model.
  // With no worker named, the client is the main model already.
  if (worker && profile.workerModel && profile.workerModel !== profile.model) {
    return new WorkerClient(
      config,
      profile.workerModel,
      () => createClientFromProfile(profile),
    );
  }
  return new LLMClient(config);
}

/**
 * Whether a failed worker job is worth asking the main model for. A refused
 * key is not: the main model stands behind the same one.
 */
function handsOver(error: unknown): boolean {
  return !(error instanceof LLMError &&
    (error.statusCode === 401 || error.statusCode === 403));
}

/**
 * A worker client that hands its job to the main model when the worker fails
 * before producing anything.
 *
 * The worker is often a different model behind the same connection — its
 * name mistyped, since retired, out of room for the request — and the jobs
 * it does (titles, daily memories, result summaries) matter more than which
 * model does them. `chatStream` makes its request before it yields a chunk,
 * so every such failure lands with nothing written yet and the main model
 * can start the job clean. A failure after text has begun stays the
 * caller's, as it is for any client.
 */
class WorkerClient extends LLMClient {
  private main: LLMClient | null = null;

  constructor(
    config: LLMConfig,
    private readonly workerModel: string,
    private readonly buildMain: () => LLMClient,
  ) {
    super(config);
  }

  override async *chatStream(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    options?: {
      temperature?: number;
      maxTokens?: number;
      metricsCollector?: MetricsCollector;
    },
  ): AsyncGenerator<StreamChunk, void, unknown> {
    const worker = super.chatStream(messages, tools, options)
      [Symbol.asyncIterator]();
    let first: IteratorResult<StreamChunk>;
    try {
      first = await worker.next();
    } catch (error) {
      if (!handsOver(error)) throw error;
      console.warn(
        `[LLM] Worker model "${this.workerModel}" failed (${
          error instanceof Error ? error.message : String(error)
        }) — the main model is doing this job instead`,
      );
      this.main ??= this.buildMain();
      yield* this.main.chatStream(messages, tools, options);
      return;
    }
    if (!first.done) yield first.value;
    yield* worker;
  }
}

/**
 * Resolve the profile's `persistentReasoningIntraTurn` tri-state to a boolean
 * for use on `LLMConfig`.
 *
 * Resolution order:
 *  1. If thinking is disabled (voice mode, worker clients), persistent
 *     reasoning is forced off — there's nothing to persist if no reasoning
 *     is being emitted.
 *  2. An explicit override (`options.persistentReasoningIntraTurn`) wins.
 *  3. Otherwise, the profile's tri-state decides:
 *     - `"on"`  — unconditional enable, regardless of provider.
 *     - `"off"` — unconditional disable.
 *     - `"auto"` — enable iff the provider's preset advertises
 *       `supportsPersistentReasoning`.
 *
 * The `"on"` override is load-bearing — it's the escape hatch for custom
 * endpoints (Venice, Together, self-hosted vLLM) and OpenRouter backing
 * models that accept `reasoning_content` even though we haven't verified
 * them. No preset flag can disable it.
 */
function resolvePersistentReasoningIntraTurn(
  profile: LLMConnectionProfile,
  options?: {
    useWorker?: boolean;
    thinkingEnabled?: boolean;
    persistentReasoningIntraTurn?: boolean;
  },
): boolean {
  const thinkingEnabled = options?.thinkingEnabled ??
    (options?.useWorker ? false : profile.thinkingEnabled);
  if (!thinkingEnabled) return false;
  if (options?.persistentReasoningIntraTurn !== undefined) {
    return options.persistentReasoningIntraTurn;
  }
  switch (profile.persistentReasoningIntraTurn) {
    case "on":
      return true;
    case "off":
      return false;
    case "auto":
    default: {
      // For "custom" endpoints, the preset is generic and advertises no
      // special capabilities — but the endpoint may be pointed at a known
      // provider (e.g. Z.ai via the /coding/paas path). Infer the effective
      // provider from the baseUrl so URL-routed custom endpoints pick up the
      // same supportsPersistentReasoning flag as their first-class siblings.
      // First-class providers (zai, openrouter, etc.) pass through unchanged.
      const effectiveProvider = profile.provider === "custom"
        ? inferProvider(profile.baseUrl)
        : profile.provider;
      return LLM_PROVIDER_PRESETS[effectiveProvider]
        ?.supportsPersistentReasoning === true;
    }
  }
}

/**
 * Parse timeout-related env vars, with options taking precedence.
 */
function parseTimeoutEnvVars(
  options?: Partial<LLMConfig>,
): Pick<
  LLMConfig,
  "connectTimeout" | "firstChunkTimeout" | "streamStallTimeout"
> {
  const result: Pick<
    LLMConfig,
    "connectTimeout" | "firstChunkTimeout" | "streamStallTimeout"
  > = {};

  const connectTimeout = options?.connectTimeout ??
    parseEnvInt("ZAI_CONNECT_TIMEOUT");
  if (connectTimeout !== undefined) result.connectTimeout = connectTimeout;

  const firstChunkTimeout = options?.firstChunkTimeout ??
    parseEnvInt("ZAI_FIRST_CHUNK_TIMEOUT");
  if (firstChunkTimeout !== undefined) {
    result.firstChunkTimeout = firstChunkTimeout;
  }

  const streamStallTimeout = options?.streamStallTimeout ??
    parseEnvInt("ZAI_STREAM_STALL_TIMEOUT");
  if (streamStallTimeout !== undefined) {
    result.streamStallTimeout = streamStallTimeout;
  }

  return result;
}

/**
 * Parse an environment variable as an integer (milliseconds). Returns undefined if not set or invalid.
 */
function parseEnvInt(name: string): number | undefined {
  const raw = Deno.env.get(name);
  if (!raw) return undefined;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
