import { assertEquals, assertRejects, assertStrictEquals } from "@std/assert";
import { createClientFromProfile, LLMClient } from "../src/llm/client.ts";
import type { LLMConfig, StreamChunk } from "../src/llm/types.ts";
import type { LLMConnectionProfile } from "../src/llm/provider-presets.ts";
import { bounded, deferred, withEndpoint } from "./cancellation_test_utils.ts";

const messages = [{ role: "user" as const, content: "Hello" }];
const event = (delta: object) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`;
const first = event({ content: "first" });
const reply = () =>
  new Response(first + "data: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
function client(extra: Partial<LLMConfig> = {}) {
  return new LLMClient({
    baseUrl: "https://llm.invalid/chat/completions",
    apiKey: "test-key",
    model: "test",
    thinkingEnabled: false,
    persistentReasoningIntraTurn: false,
    maxRetries: 1,
    firstChunkTimeout: 2000,
    streamStallTimeout: 2000,
    ...extra,
  });
}
function start(who: LLMClient, signal?: AbortSignal) {
  const stream: (
    input: typeof messages,
    tools?: undefined,
    options?: { temperature?: number; signal?: AbortSignal },
  ) => AsyncGenerator<StreamChunk> = who.chatStream.bind(who);
  return stream(messages, undefined, { signal });
}

Deno.test("LLM pre-abort sends no request", async () => {
  let requests = 0;
  await withEndpoint(() => {
    requests++;
    return reply();
  }, async () => {
    const controller = new AbortController();
    controller.abort();
    await assertRejects(
      () => start(client(), controller.signal).next(),
      DOMException,
    );
    assertEquals(requests, 0);
  });
});

Deno.test("LLM abort cancels pending headers without retry", async () => {
  const entered = deferred<void>();
  const response = deferred<Response>();
  let requests = 0;
  await withEndpoint(async (request) => {
    requests++;
    await request.arrayBuffer();
    entered.resolve();
    return await response.promise;
  }, async () => {
    const controller = new AbortController();
    const pending = start(client(), controller.signal).next();
    try {
      await bounded(entered.promise);
      controller.abort();
      await assertRejects(() => bounded(pending), DOMException);
      assertEquals(requests, 1);
    } finally {
      response.resolve(reply());
      await pending.catch(() => {});
    }
  });
});

for (const status of [200, 400]) {
  Deno.test(`LLM abort cancels stalled response body (${status})`, async () => {
    const headers = deferred<void>();
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    await withEndpoint(async (request) => {
      await request.arrayBuffer();
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            body = c;
            c.enqueue(
              new TextEncoder().encode(status === 200 ? ": waiting\n\n" : "{"),
            );
          },
        }),
        { status, headers: { "Content-Type": "text/event-stream" } },
      );
    }, async () => {
      const controller = new AbortController();
      const pending = start(client(), controller.signal).next();
      try {
        await bounded(headers.promise);
        await pause(10);
        controller.abort();
        const error = await assertRejects(() => bounded(pending), DOMException);
        assertStrictEquals(error, controller.signal.reason);
      } finally {
        try {
          body?.close();
        } catch { /* disconnected */ }
        await pending.catch(() => {});
      }
    }, () => headers.resolve());
  });
}

for (
  const late of [
    event({ content: "late" }),
    event({
      tool_calls: [{
        index: 0,
        id: "t1",
        type: "function",
        function: { name: "effect", arguments: "{}" },
      }],
    }),
    "",
  ]
) {
  Deno.test(`LLM abort discards buffered ${late.includes("tool_calls") ? "tool call" : late ? "content" : "completion"}`, async () => {
    await withEndpoint(() =>
      new Response(first + late + "data: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      }), async () => {
      const controller = new AbortController();
      const chunks = start(client(), controller.signal);
      try {
        assertEquals((await chunks.next()).value, {
          type: "content",
          content: "first",
        });
        controller.abort();
        await assertRejects(() => chunks.next(), DOMException);
      } finally {
        await chunks.return(undefined);
      }
    });
  });
}

for (const status of [429, 503]) {
  Deno.test(`LLM abort interrupts HTTP ${status} retry backoff`, async () => {
    const headers = deferred<void>();
    let requests = 0;
    await withEndpoint(async (request) => {
      requests++;
      await request.arrayBuffer();
      return requests === 1
        ? new Response("retry", { status, headers: { "Retry-After": "1" } })
        : reply();
    }, async () => {
      const controller = new AbortController();
      const pending = start(client(), controller.signal).next();
      try {
        await bounded(headers.promise);
        await pause(50);
        controller.abort();
        await assertRejects(() => bounded(pending), DOMException);
        assertEquals(requests, 1);
      } finally {
        await pending.catch(() => {});
      }
    }, () => headers.resolve());
  });
}

Deno.test("LLM abort interrupts network-error retry backoff", async () => {
  await withEndpoint(() => reply(), async () => {
    const routed = globalThis.fetch;
    const entered = deferred<void>();
    let attempts = 0;
    globalThis.fetch = (input, init) => {
      if (++attempts === 1) {
        entered.resolve();
        return Promise.reject(new TypeError("connection reset"));
      }
      return routed(input, init);
    };
    const controller = new AbortController();
    const pending = start(client(), controller.signal).next();
    try {
      await bounded(entered.promise);
      await pause(50);
      controller.abort();
      await assertRejects(() => bounded(pending), DOMException);
      assertEquals(attempts, 1);
    } finally {
      await pending.catch(() => {});
      globalThis.fetch = routed;
    }
  });
});

Deno.test("LLM abort interrupts internal-timeout retry backoff", async () => {
  const entered = deferred<void>();
  const response = deferred<Response>();
  let requests = 0;
  await withEndpoint(async (request) => {
    requests++;
    await request.arrayBuffer();
    entered.resolve();
    return await response.promise;
  }, async () => {
    const controller = new AbortController();
    const pending = start(client({ connectTimeout: 25 }), controller.signal)
      .next();
    try {
      await bounded(entered.promise);
      await pause(100);
      controller.abort();
      await assertRejects(() => bounded(pending), DOMException);
      assertEquals(requests, 1);
    } finally {
      response.resolve(reply());
      await pending.catch(() => {});
    }
  });
});

for (const supplied of [false, true]) {
  Deno.test(`LLM internal timeout still retries (signal supplied: ${supplied})`, async () => {
    let requests = 0;
    await withEndpoint(async (request) => {
      await request.arrayBuffer();
      if (++requests === 1) await pause(60);
      return reply();
    }, async () => {
      const chunks = start(
        client({ connectTimeout: 25 }),
        supplied ? new AbortController().signal : undefined,
      );
      const output = [];
      for await (const chunk of chunks) output.push(chunk);
      assertEquals(requests, 2);
      assertEquals(output[0], { type: "content", content: "first" });
    });
  });
}

Deno.test("canceled worker never hands the request to the main model", async () => {
  const controller = new AbortController();
  const models: string[] = [];
  await withEndpoint(async (request) => {
    const body = await request.json();
    models.push(body.model);
    if (body.model === "worker") {
      controller.abort();
      return Response.json({ error: { message: "failed" } }, { status: 400 });
    }
    return reply();
  }, async () => {
    const who = createClientFromProfile({
      id: "p",
      provider: "custom",
      apiKey: "test-key",
      baseUrl: "https://llm.invalid/chat/completions",
      model: "main",
      workerModel: "worker",
      thinkingEnabled: false,
    } as LLMConnectionProfile, { useWorker: true });
    await assertRejects(
      () => start(who, controller.signal).next(),
      DOMException,
    );
    assertEquals(models, ["worker"]);
  });
});

Deno.test("signaled LLM consumer exit closes the upstream body", async () => {
  const canceled = deferred<void>();
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  await withEndpoint(async (request) => {
    await request.arrayBuffer();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller;
          controller.enqueue(new TextEncoder().encode(first));
        },
        cancel() {
          canceled.resolve();
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  }, async () => {
    const chunks = start(client(), new AbortController().signal);
    try {
      assertEquals((await chunks.next()).done, false);
      await chunks.return(undefined);
      await bounded(canceled.promise);
    } finally {
      try {
        body?.close();
      } catch { /* connection already closed */ }
      await chunks.return(undefined);
    }
  });
});
