# LLM Client and Model Capabilities

Deep reference for `src/llm/client.ts` — the OpenAI-compatible LLM client — and
`src/llm/model-capabilities.ts`. It handles chat completion (streaming and
non-streaming), provider-specific headers, and model parameter filtering. For
the trap list (provider misroute recovery, required OpenRouter headers), see
"LLM client and model capabilities" in [`../CLAUDE.md`](../CLAUDE.md).

## Model capabilities

`src/llm/model-capabilities.ts` — an ordered array of model-family rules that
detects which sampling parameters a model supports from its name string. First
match wins. `filterSamplingParams()` strips unsupported parameters before the
API call and logs what was removed. Zero-value no-op params (`topK=0`,
`frequencyPenalty=0`, `presencePenalty=0`) are silently skipped rather than
stripped — they're defaults, not intentional user choices. Non-zero values on
unsupported models still warn. Unknown models get a permissive default (send
everything). The rules cover OpenAI o-series, GPT-5.x (including 5.5),
GPT-4.x/3.5, Claude, DeepSeek, Gemini, Qwen, GLM, Llama, Mistral, Kimi, and
Gemma — including OpenRouter-prefixed names like
`anthropic/claude-sonnet-4-20250514`. GPT-5.x only supports `maxTokens`
(sampling params rejected like o-series).

The same module gates vision via `supportsVision()` — extend that table for new
model families rather than adding ad-hoc model-name checks elsewhere. Unknown
models default to vision-capable (permissive, same philosophy as sampling
params).

### What a worker model is sent

A worker client — `createClientFromProfile(profile, { useWorker: true })`, the
model named by `workerModel` on the same connection — is sent none of the
connection's settings: no sampling (not even a per-call `temperature`), no
thinking, no reasoning effort. Only a token limit goes out, and it is capped:
`Math.min(profile.maxTokens, WORKER_MAX_TOKENS)`, 8,192. The worker is often a
different model from the main one, and a model that refuses a setting would fail
every small job it is given — titles, daily memories, result summaries. Before
this the worker inherited the connection's sampling and was protected only by
the family filter, which sends everything to a model it does not recognize.
`tests/llm_default_sampling_test.ts` pins it.

When a worker fails before producing anything — its name mistyped or since
retired, a refused request, the server down after the client's own retries — the
main model of the same connection does the job instead, once, and the log says
so (`WorkerClient` in `client.ts`): a daily memory matters more than which model
wrote it. `chatStream` makes its request before it yields a chunk, so the
handover happens with nothing written yet; a failure after text has begun stays
the caller's, as for any client. A refused key (401/403) is not retried — the
main model stands behind the same one. With no worker named, the worker client
is the main model already (with the worker's settings). A worker named the same
as the main model gets no retry. `tests/llm_worker_fallback_test.ts` pins it. An
empty answer is not a failure: a worker that returns nothing is left as it is.

### Default sampling (per LLM profile, `useDefaultSampling`)

Off by default. When on, `buildRequest()` hands the family filter only the token
limit: no `temperature`, `top_p`, `top_k`, or penalties leave on any call made
from the profile — the main model, the worker model, and a per-call
`temperature` override alike — and the model samples with its own defaults. It
is for models that reject the settings rather than ignore them: Anthropic
answers 400 to a request carrying `temperature` together with `top_p`, and its
newest models refuse both outright, while the Settings sliders always carry a
value. A switch rather than a Claude rule in the family table, which says what a
model supports, not what the person wants sent. It rides the profile like
`multimodal` — backfilled off for profiles saved earlier, coerced to a boolean
by the save route. Test Connection sends the connection's settings on one short
turn (no tools), so a refused setting fails there too, with the provider's
message.

## Reasoning parameters

Gated on provider in `buildRequest()`:

- **Z.ai / NanoGPT**: sends `thinking: { type: "enabled" }` — enables Z.ai's
  chain-of-thought return. When persistent reasoning is on (intra-turn), also
  sends `clear_thinking: false` so Z.ai's Preserved Thinking retains reasoning
  across iterations of the agent loop instead of wiping it.
- **OpenRouter**: sends `reasoning: {}` — tells OpenRouter to return reasoning
  tokens (ignored without it).
- **Other providers**: no parameter sent; reasoning tokens returned
  automatically if the model supports them.

### Reasoning effort (per LLM profile, `reasoningEffort`)

Optional free-form write-in (empty = never sent). Sent verbatim while thinking
is on when the model's family accepts the param (`supportsReasoningEffortParam`
in model-capabilities.ts): top-level `reasoning_effort` for Z.ai GLM 4.6+/5.x,
DeepSeek's current models, Kimi K2-thinking/K3+, Grok 3-mini/4.x/fast/5+, and
OpenAI o-series/GPT-5 — whatever word was typed, since providers keep inventing
values (xhigh, none, …) and an allowlist would always lag. OpenRouter profiles
get the normalized `reasoning.effort` instead (its normalizer maps or drops per
backing model, so any value is safe). Known families WITHOUT the param (gpt-4o,
llama, claude, old GLM ≤4.5, deepseek-r1-era names) drop the value with a log
line — that's the stale-setting-after-model-switch footgun guard. Unknown model
names are permissive (a typed value reaches the custom endpoint — vLLM-style
servers map reasoning_effort themselves); this is the same
permissive-for-unknown philosophy as sampling params, made safe by the empty
default. The profile-save route normalizes to a short lowercase token so
hand-edited settings can't smuggle arbitrary strings into requests.

### Models that refuse tools with reasoning

Some models refuse function tools together with reasoning on chat completions.
OpenAI's gpt-5.6 family answers 400 with "Function tools with reasoning_effort
are not supported for <model> in /v1/chat/completions. To use function tools,
use /v1/responses or set reasoning_effort to 'none'." There the model's default
reasoning already counts, so a request carrying no effort setting is refused too
— and every entity turn carries tools. No profile setting could avoid it.

`makeRequest` (client.ts) reads that refusal and sends the request once more
with `reasoning_effort: "none"`, and remembers the endpoint and model
(`reasoningOffWithTools`, for the daemon's run): later tool requests for it go
out with reasoning off from the first attempt. Requests without tools are left
alone, an effort set on the profile gives way only on tool turns, and any other
400 is raised as it was. It is learned from the provider's own message, so it
needs no model-name rule and covers the next model that does this.

Kept to that one message on purpose: "Unsupported parameter: 'X'" and "use
max_completion_tokens instead" are still errors to fix through the profile.

## Persistent reasoning (two scopes, both opt-in per LLM profile)

- **Intra-turn** (`persistentReasoningIntraTurn: "auto" | "on" | "off"` on
  `LLMConnectionProfile`): threads `reasoning_content` back to the next
  inference call within one entity turn — between tool-call iterations. Required
  by DeepSeek's spec on tool-call turns and essential for Z.ai Preserved
  Thinking coherence on multi-step tool chains. Without it, the agent loop at
  `loop.ts:1519` would push assistant messages without their reasoning, and
  DeepSeek would 400 on the next call. `"auto"` resolves to
  `preset.supportsPersistentReasoning && thinkingEnabled` in
  `createClientFromProfile`; `"on"` is an unconditional override for unverified
  endpoints (Venice, Together, self-hosted vLLM, OpenRouter backing models known
  to honor the field). Voice and worker clients force it off via
  `createClientFromProfile`'s options override.
- **Inter-turn** (`persistentReasoningInterTurns: number`): how many past entity
  turns carry their `reasoning_content` into the next request. Counted in
  user-visible turns (user→entity exchanges), not DB rows — each turn may
  contribute multiple assistant rows from its agent loop.
  `selectReasoningEligibleHistory()` in `loop.ts` walks newest→oldest treating
  each user message as a turn boundary. 0 disables.

## Token-budget two-pass trim

`token-budget.ts`: when reasoning replay is enabled, a single assistant message
can carry 1–5k tokens of reasoning (DeepSeek-R1 can hit 10k+). Naive FIFO would
drop the whole turn plus cascade via sanitization (orphaned tool_calls). The
walk does three branches per message: fits-with-reasoning → keep;
fits-without-reasoning → strip `reasoning_content` and keep; fits-neither →
break. Stripped messages get a fresh object with `reasoning_content: undefined`
so input data isn't mutated. `BudgetResult.reasoningStripped` /
`reasoningRetained` are recomputed after sanitization (the sanitizer may drop
messages that were originally counted in either bucket). Both surface in the
Context Inspector Metrics tab and the `[Context] Truncated` log line.

## Reasoning response parsing

`processChunk()` checks four SSE delta fields in priority order:
`reasoning_content` (Z.ai), `reasoning` (OpenRouter/DeepSeek), `thinking`
(Claude via OpenRouter), `reasoning_details` (OpenRouter structured array —
extracts `text` from entries with `type: "reasoning.text"`). Adding a new
provider that returns reasoning in a different field means extending this chain.

## Provider headers

`buildProviderHeaders()` adds provider-specific HTTP headers:

- **OpenRouter**: `HTTP-Referer` + `X-Title` (required, or requests fail with
  "Missing Authentication header")
- **Anthropic**: `anthropic-beta: prompt-caching-2024-07-31`
