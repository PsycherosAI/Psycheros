import { assertEquals, assertStrictEquals } from "@std/assert";
import {
  runAgentLoop,
  runAgentLoopEvents,
  type TurnCoreConfig,
} from "../src/entity/turn-core.ts";
import type { LLMClient } from "../src/llm/client.ts";
import type { ChatMessage } from "../src/llm/types.ts";
import type { ToolCall } from "../src/types.ts";

import { bounded, deferred } from "./cancellation_test_utils.ts";

const call: ToolCall = {
  id: "c1",
  type: "function",
  function: { name: "effect", arguments: "{}" },
};
function config(
  client: object,
  controller: AbortController,
  extra: Partial<TurnCoreConfig> = {},
) {
  return {
    client: client as LLMClient,
    signal: controller.signal,
    maxIterations: 3,
    toolDefs: () => [],
    executeTools: async () => [],
    ...extra,
  };
}

Deno.test("turn-core pre-abort does not build definitions or start generation", async () => {
  const controller = new AbortController();
  controller.abort(new Error("stop"));
  let calls = 0;
  const out = await runAgentLoop(
    [],
    config(
      {
        async *chatStream() {
          calls++;
          yield { type: "done", finishReason: "stop" };
        },
      },
      controller,
      {
        toolDefs: () => {
          calls++;
          return [];
        },
      },
    ),
  );
  assertEquals(calls, 0);
  assertEquals("cancelled" in out && out.cancelled, true);
  assertEquals(out.exhausted, false);
});

for (const failure of ["error", "empty-finish"]) {
  Deno.test(`turn-core abort interrupts ${failure} retry without another generation`, async () => {
    const controller = new AbortController();
    let calls = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const out = await runAgentLoop(
        [],
        config(
          {
            async *chatStream() {
              calls++;
              if (failure === "error") throw new Error("network");
              yield { type: "done", finishReason: "error" };
            },
          },
          controller,
          {
            retry: {
              maxAttempts: 3,
              delayMs: 30,
              onRetry: () => {
                timer = setTimeout(() => controller.abort("user stop"), 0);
              },
            },
          },
        ),
      );
      assertEquals(calls, 1);
      assertEquals("cancelled" in out && out.cancelled, true);
      assertEquals(out.lastError, undefined);
    } finally {
      clearTimeout(timer);
    }
  });
}

Deno.test("turn-core abort does not enter misroute recovery", async () => {
  const controller = new AbortController();
  let calls = 0;
  const out = await runAgentLoop(
    [],
    config({
      async *chatStream() {
        calls++;
        yield { type: "done", finishReason: "tool_calls" };
        controller.abort();
      },
    }, controller),
  );
  assertEquals(calls, 1);
  assertEquals("cancelled" in out && out.cancelled, true);
});

Deno.test("turn-core forwards caller signal and fences late chunks from an ignoring client", async () => {
  const controller = new AbortController();
  const visible: string[] = [];
  let dispatched = 0;
  let seen: unknown;
  const out = await runAgentLoop(
    [],
    config(
      {
        async *chatStream(
          _messages: unknown,
          _tools: unknown,
          options: { signal?: AbortSignal } | undefined,
        ) {
          seen = options?.signal;
          yield { type: "content", content: "first" };
          yield { type: "content", content: "late" };
          yield { type: "tool_call", toolCall: call };
          yield { type: "done", finishReason: "tool_calls" };
        },
      },
      controller,
      {
        chunkHandlers: {
          onContent: (text) => {
            visible.push(text);
            controller.abort();
          },
        },
        executeTools: async () => {
          dispatched++;
          return [];
        },
      },
    ),
  );
  assertStrictEquals(seen, controller.signal);
  assertEquals(visible, ["first"]);
  assertEquals(dispatched, 0);
  assertEquals(out.spoke, "first");
  assertEquals("cancelled" in out && out.cancelled, true);
});

Deno.test("turn-core records canceled results for committed undispatched calls", async () => {
  const controller = new AbortController();
  let dispatched = 0;
  let results: unknown[] = [];
  const messages: ChatMessage[] = [];
  const out = await runAgentLoop(
    messages,
    config(
      {
        async *chatStream() {
          yield { type: "tool_call", toolCall: call };
          yield { type: "done", finishReason: "tool_calls" };
        },
      },
      controller,
      {
        afterGeneration: () => {
          controller.abort();
          return "continue";
        },
        executeTools: async () => {
          dispatched++;
          return [];
        },
        afterToolBatch: (batch) => {
          results = batch;
        },
      },
    ),
  );
  assertEquals(dispatched, 0);
  assertEquals(results, [{
    toolCallId: call.id,
    content: "Error: Tool call canceled before execution.",
    isError: true,
    cancelled: true,
  }]);
  assertEquals(out.toolCalls, []);
  assertEquals(messages.map((m) => m.role), ["assistant", "tool"]);
});

Deno.test("turn-core preserves completed running results and stops the next iteration", async () => {
  const controller = new AbortController();
  let generations = 0;
  let persisted = 0;
  const out = await runAgentLoop(
    [],
    config(
      {
        async *chatStream() {
          generations++;
          yield { type: "tool_call", toolCall: call };
          yield { type: "done", finishReason: "tool_calls" };
        },
      },
      controller,
      {
        executeTools: async () => {
          controller.abort();
          await Promise.resolve();
          return [{ toolCallId: call.id, content: "actual result" }];
        },
        afterToolBatch: (results) => {
          assertEquals(results[0].content, "actual result");
          persisted++;
        },
      },
    ),
  );
  assertEquals(generations, 1);
  assertEquals(persisted, 1);
  assertEquals(out.toolCalls, [call]);
  assertEquals("cancelled" in out && out.cancelled, true);
});

Deno.test("I close a pending core read before it can dispatch a later tool", async () => {
  const entered = deferred<void>();
  const release = deferred<void>();
  const controller = new AbortController();
  let observed: AbortSignal | undefined;
  let effects = 0;
  const stream = runAgentLoopEvents(
    [],
    config(
      {
        async *chatStream(
          _messages: unknown,
          _tools: unknown,
          options?: { signal?: AbortSignal },
        ) {
          observed = options?.signal;
          entered.resolve();
          await release.promise;
          yield { type: "tool_call", toolCall: call };
          yield { type: "done", finishReason: "tool_calls" };
        },
      },
      controller,
      {
        executeTools: () => {
          effects++;
          return Promise.resolve([]);
        },
      },
    ),
  );
  const pending = stream.next().catch((error) => error);
  let closing: ReturnType<typeof stream.return> | undefined;
  try {
    await bounded(entered.promise);
    closing = stream.return(undefined);
    assertEquals(observed?.aborted, true);
    release.resolve();
    await bounded(pending);
    await bounded(closing);
    assertEquals(effects, 0);
  } finally {
    controller.abort();
    release.resolve();
    await pending;
    await closing;
  }
});
