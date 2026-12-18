import { assert, assertEquals } from "@std/assert";
import type { EntityTurn, ProcessOptions } from "../src/entity/loop.ts";
import { normalizeVoiceProfile } from "../src/llm/voice-settings.ts";
import { ToolRegistry } from "../src/tools/registry.ts";
import type { ToolContext } from "../src/tools/types.ts";
import { WalkieTalkieSession } from "../src/voice/pipeline.ts";
import { bounded, deferred, withEndpoint } from "./cancellation_test_utils.ts";

for (const method of ["cancel", "stop"] as const) {
  Deno.test(`I propagate voice ${method} into a running tool and settle before releasing it`, async () => {
    const registry = new ToolRegistry();
    const entered = deferred<void>();
    const release = deferred<void>();
    let toolSignal: AbortSignal | undefined;
    registry.register({
      definition: {
        type: "function",
        function: {
          name: "pending_desktop",
          description: "I await a desktop task.",
          parameters: { type: "object", properties: {} },
        },
      },
      async execute(_args, ctx) {
        toolSignal = (ctx as ToolContext & { signal?: AbortSignal }).signal;
        toolSignal?.addEventListener("abort", () => release.resolve(), {
          once: true,
        });
        entered.resolve();
        await release.promise;
        return { toolCallId: ctx.toolCallId, content: "cancelled" };
      },
    });
    const turn = {
      async *process(_id: string, _text: string, opts: ProcessOptions) {
        await registry.executeAll(
          [{
            id: "call-1",
            type: "function",
            function: { name: "pending_desktop", arguments: "{}" },
          }],
          { conversationId: "conv", db: {}, config: {} } as Omit<
            ToolContext,
            "toolCallId"
          >,
          opts.signal,
        );
        yield { type: "done" };
      },
    } as unknown as EntityTurn;
    const session = new WalkieTalkieSession({
      profile: normalizeVoiceProfile({ name: "test" }),
      entityTurn: turn,
      conversationId: "conv",
      systemPromptSuffix: "",
    });
    const pending = session.processTextTurn("Run my desktop task");
    try {
      await bounded(entered.promise);
      await session[method]();
      assert(
        toolSignal?.aborted,
        "I must abort the running tool when voice stops",
      );
      await bounded(pending);
    } finally {
      release.resolve();
      await pending;
      session.stop();
    }
  });
}

Deno.test("I speak the response after a desktop tool result arrives", async () => {
  const completed = deferred<void>();
  const entered = deferred<void>();
  const spoken: string[] = [];
  const turn = {
    async *process() {
      yield {
        type: "tool_call",
        toolCall: {
          id: "call-1",
          type: "function",
          function: { name: "desktop_task", arguments: "{}" },
        },
      };
      entered.resolve();
      await completed.promise;
      yield {
        type: "tool_result",
        result: {
          toolCallId: "call-1",
          content: '{"state":"succeeded","result":"I entered synthetic text."}',
        },
      };
      yield { type: "content", content: "I entered synthetic text." };
    },
  } as unknown as EntityTurn;
  const profile = normalizeVoiceProfile({
    name: "test",
    providerSettings: {
      stt: { provider: "browser" },
      tts: {
        provider: "custom",
        custom: {
          baseUrl: "http://127.0.0.1:1/v1",
          apiKey: "synthetic",
          model: "synthetic",
          voice: "synthetic",
          pcmSampleRate: 24000,
        },
      },
    },
  });
  const session = new WalkieTalkieSession({
    profile,
    entityTurn: turn,
    conversationId: "conv",
    systemPromptSuffix: "",
  });
  let chunks = 0;
  session.onEvent((event) => {
    if (event.type === "audio") chunks++;
  });
  await withEndpoint(async (request) => {
    spoken.push((await request.json()).input);
    return new Response(new Uint8Array(4800), {
      headers: { "content-type": "audio/pcm" },
    });
  }, async () => {
    const pending = session.processTextTurn("Enter synthetic text");
    try {
      await bounded(entered.promise);
      assertEquals(spoken, []);
      completed.resolve();
      await bounded(pending);
      assertEquals(spoken, ["I entered synthetic text."]);
      assert(chunks > 0);
    } finally {
      completed.resolve();
      await pending;
      session.stop();
    }
  });
});

Deno.test("I retain cancellation for a new voice turn while the stopped turn drains", async () => {
  const entered = [deferred<void>(), deferred<void>()];
  const released = [deferred<void>(), deferred<void>()];
  const signals: Array<AbortSignal | undefined> = [];
  const turn = {
    async *process(_id: string, _text: string, opts: ProcessOptions) {
      const index = signals.length;
      signals.push(opts.signal);
      entered[index].resolve();
      await released[index].promise;
      yield { type: "done" };
    },
  } as unknown as EntityTurn;
  const session = new WalkieTalkieSession({
    profile: normalizeVoiceProfile({ name: "test" }),
    entityTurn: turn,
    conversationId: "conv",
    systemPromptSuffix: "",
  });
  const first = session.processTextTurn("First task");
  let second: Promise<void> | undefined;
  try {
    await bounded(entered[0].promise);
    await session.cancel();
    second = session.processTextTurn("Second task");
    await bounded(entered[1].promise);
    released[0].resolve();
    await bounded(first);
    await session.cancel();
    assert(
      signals[1]?.aborted,
      "I must retain the new turn's controller while the previous turn drains",
    );
  } finally {
    released.forEach((value) => value.resolve());
    await first;
    await second;
    session.stop();
  }
});

Deno.test("I keep a new voice turn active when its cancelled predecessor throws", async () => {
  const entered = [deferred<void>(), deferred<void>()];
  const release = [deferred<void>(), deferred<void>()];
  const signals: Array<AbortSignal | undefined> = [];
  const errors: string[] = [];
  const turn = {
    async *process(_id: string, _text: string, options: ProcessOptions) {
      const index = signals.length;
      signals.push(options.signal);
      entered[index].resolve();
      await release[index].promise;
      options.signal?.throwIfAborted();
      yield { type: "done" };
    },
  } as unknown as EntityTurn;
  const session = new WalkieTalkieSession({
    profile: normalizeVoiceProfile({ name: "test" }),
    entityTurn: turn,
    conversationId: "conv",
    systemPromptSuffix: "",
  });
  session.onEvent((event) => {
    if (event.type === "error") errors.push(event.message);
  });
  const first = session.processTextTurn("First task");
  let second: Promise<void> | undefined;
  try {
    await bounded(entered[0].promise);
    await session.cancel();
    second = session.processTextTurn("Second task");
    await bounded(entered[1].promise);
    release[0].resolve();
    await bounded(first);
    assertEquals(errors, []);
    assertEquals(session.state, "processing");
    await session.cancel();
    assert(signals[1]?.aborted);
  } finally {
    release.forEach((value) => value.resolve());
    await first;
    await second;
    session.stop();
  }
});

Deno.test("I do not resume a cancelled voice turn after pending camera preparation", async () => {
  const entered = deferred<void>();
  const release = deferred<void>();
  const calls: string[] = [];
  const turn = {
    async *process(_id: string, text: string) {
      calls.push(text);
      yield { type: "done" };
    },
  } as unknown as EntityTurn;
  const session = new WalkieTalkieSession({
    profile: normalizeVoiceProfile({ name: "test" }),
    entityTurn: turn,
    conversationId: "conv",
    systemPromptSuffix: "",
  });
  session.visionResolver = async () => {
    entered.resolve();
    await release.promise;
    return { marker: "synthetic camera frame" };
  };
  session.stashUserFrame("QUJD");
  const first = session.processTextTurn("First task");
  try {
    await bounded(entered.promise);
    await session.cancel();
    await session.processTextTurn("Second task");
    release.resolve();
    await bounded(first);
    assertEquals(calls, ["Second task"]);
  } finally {
    release.resolve();
    await first;
    session.stop();
  }
});

Deno.test("I cancel a pulse during its cue before starting any turn work", async () => {
  let calls = 0;
  const turn = {
    async *process() {
      calls++;
      yield { type: "done" };
    },
  } as unknown as EntityTurn;
  const session = new WalkieTalkieSession({
    profile: normalizeVoiceProfile({ name: "test" }),
    entityTurn: turn,
    conversationId: "conv",
    systemPromptSuffix: "",
  });
  session.onEvent((event) => {
    if (event.type === "pulse_start") void session.cancel();
  });
  try {
    await session.processPulseTurn("Synthetic pulse", {
      pulseId: "pulse-test",
      pulseName: "Synthetic",
    });
    assertEquals(calls, 0);
  } finally {
    session.stop();
  }
});
