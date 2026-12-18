import {
  assert,
  assertEquals,
  assertStrictEquals,
  assertStringIncludes,
} from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { EntityTurn } from "../src/entity/loop.ts";
import type { LLMClient } from "../src/llm/client.ts";
import { ToolRegistry } from "../src/tools/registry.ts";
import type { ToolCall } from "../src/types.ts";
import {
  handleChat,
  handleChatRetry,
  handleChatStop,
  type RouteContext,
} from "../src/server/routes.ts";
import { acquireLock } from "../src/utils/conversation-lock.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => resolve = done);
  return { promise, resolve };
}
async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("stop did not settle")),
          3000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const tick = () => new Promise<void>((done) => setTimeout(done, 0));
const call: ToolCall = {
  id: "effect-1",
  type: "function",
  function: { name: "effect", arguments: "{}" },
};

async function fixture(
  llm: object,
  execute: () => Promise<string>,
  run: (
    turn: EntityTurn,
    db: DBClient,
    conversationId: string,
    registry: ToolRegistry,
    root: string,
  ) => Promise<void>,
) {
  const root = await Deno.makeTempDir({ prefix: "entity-stop-" });
  const db = new DBClient(join(root, "test.db"));
  const registry = new ToolRegistry();
  registry.register({
    definition: {
      type: "function",
      function: {
        name: "effect",
        description: "Synthetic effect",
        parameters: { type: "object", properties: {} },
      },
    },
    execute: async (_args, context) => ({
      toolCallId: context.toolCallId,
      content: await execute(),
    }),
  });
  const turn = new EntityTurn(llm as LLMClient, db, () => registry, {
    dataRoot: root,
    projectRoot: fromFileUrl(new URL("../", import.meta.url)),
    maxToolIterations: 3,
  });
  try {
    await run(turn, db, db.createConversation("Stop test").id, registry, root);
  } finally {
    await tick();
    db.close();
    await Deno.remove(root, { recursive: true });
  }
}

Deno.test("EntityTurn close prevents a paused producer from dispatching a later tool", async () => {
  const release = deferred<void>();
  let effects = 0;
  const llm = {
    async *chatStream() {
      yield { type: "content", content: "Working" };
      await release.promise;
      yield { type: "tool_call", toolCall: call };
      yield { type: "done", finishReason: "tool_calls" };
    },
  };
  await fixture(llm, async () => {
    effects++;
    return "actual result";
  }, async (turn, _db, id) => {
    const stream = turn.process(id, "Start");
    try {
      while (
        (await stream.next()).value?.type !== "content"
      ) { /* reach the paused generation */ }
      const closing = stream.return(undefined);
      release.resolve();
      await bounded(closing);
      await tick();
      assertEquals(effects, 0);
    } finally {
      release.resolve();
      await stream.return(undefined);
    }
  });
});

for (const retry of [false, true]) {
  for (const stopped of [false, true]) {
    Deno.test(`${retry ? "retry" : "chat"} HTTP ${stopped ? "Stop" : "disconnect"} ${stopped ? "cancels" : "drains"} the real turn`, async () => {
      const release = deferred<void>();
      let observed: AbortSignal | undefined;
      let effects = 0;
      let generations = 0;
      const llm = {
        async *chatStream(
          _messages: unknown,
          _tools: unknown,
          options?: { signal?: AbortSignal },
        ) {
          if (++generations === 1) {
            observed = options?.signal;
            yield { type: "content", content: "Working" };
            await release.promise;
            yield { type: "tool_call", toolCall: call };
            yield { type: "done", finishReason: "tool_calls" };
          } else {
            yield { type: "content", content: "Finished" };
            yield { type: "done", finishReason: "stop" };
          }
        },
      };
      await fixture(llm, async () => {
        effects++;
        return "actual result";
      }, async (_turn, db, id, registry, root) => {
        if (retry) db.addMessage(id, { role: "user", content: "Original" });
        const none = () => undefined;
        const ctx = {
          dataRoot: root,
          projectRoot: fromFileUrl(new URL("../", import.meta.url)),
          db,
          llm,
          tools: () => registry,
          getActiveLLMProfile: () => null,
          fluxSettings: { enabled: false },
          getWebSearchSettings: none,
          getDiscordSettings: none,
          getHomeSettings: none,
          getLovenseSettings: none,
          getButtplugSettings: none,
          getImageGenSettings: none,
          getVoiceSettings: none,
          getBLESettings: none,
          getDeviceStatusCache: () => null,
        } as unknown as RouteContext;
        const response = await (retry ? handleChatRetry : handleChat)(
          ctx,
          new Request("http://localhost/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ conversationId: id, message: "Start" }),
          }),
        );
        assertEquals(response.status, 200);
        const reader = response.body!.getReader();
        let canceling: Promise<void> | undefined;
        try {
          let text = "";
          while (!text.includes("Working")) {
            const event = await bounded(reader.read());
            assertEquals(event.done, false);
            text += new TextDecoder().decode(event.value);
          }
          if (stopped) {
            const result = await handleChatStop(
              ctx,
              new Request("http://localhost/api/chat/stop", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ conversationId: id }),
              }),
            );
            assertEquals(result.status, 200);
          }
          canceling = reader.cancel();
          await tick();
          assertEquals(observed?.aborted, stopped);
          release.resolve();
          await bounded(canceling);
          const unlock = await bounded(acquireLock(id));
          unlock();
          assertEquals(effects, stopped ? 0 : 1);
          assertEquals(generations, stopped ? 1 : 2);
          const rows = db.getMessages(id);
          const results = rows.filter((m) => m.role === "tool");
          assertEquals(
            results.map((m) => m.content),
            stopped ? [] : ["actual result"],
          );
          for (const row of rows) {
            for (const tool of row.toolCalls ?? []) {
              assertEquals(
                results.filter((r) => r.toolCallId === tool.id).length,
                1,
              );
            }
          }
        } finally {
          release.resolve();
          await canceling?.catch(() => {});
          await reader.cancel().catch(() => {});
          const unlock = await bounded(acquireLock(id));
          unlock();
          reader.releaseLock();
        }
      });
    });
  }
}

Deno.test("EntityTurn cancels committed tools waiting for the registry mutex", async () => {
  const held = deferred<void>();
  const release = deferred<void>();
  const committed = deferred<void>();
  const controller = new AbortController();
  const reason = new Error("user stop");
  let effects = 0;
  let generations = 0;
  const llm = {
    async *chatStream() {
      if (++generations === 1) {
        yield { type: "tool_call", toolCall: call };
        yield { type: "done", finishReason: "tool_calls" };
      } else yield { type: "done", finishReason: "stop" };
    },
  };
  await fixture(llm, async () => {
    effects++;
    return "should not run";
  }, async (turn, db, id, registry) => {
    registry.register({
      definition: {
        type: "function",
        function: {
          name: "hold",
          description: "Synthetic mutex holder",
          parameters: {},
        },
      },
      execute: async (_args, context) => {
        held.resolve();
        await release.promise;
        return { toolCallId: context.toolCallId, content: "released" };
      },
    });
    const holder = registry.executeAll([{
      ...call,
      id: "holder",
      function: { name: "hold", arguments: "{}" },
    }], { conversationId: id, db, config: { projectRoot: "", dataRoot: "" } });
    await bounded(held.promise);
    const process: (
      id: string,
      text: string,
      options?: { retry?: boolean; signal?: AbortSignal },
    ) => ReturnType<EntityTurn["process"]> = turn.process.bind(turn);
    const consuming = (async () => {
      for await (
        const event of process(id, "Queued", { signal: controller.signal })
      ) if (event.type === "done") committed.resolve();
    })().catch((error) => error);
    let later: Promise<unknown> | undefined;
    try {
      await bounded(committed.promise);
      controller.abort(reason);
      assertStrictEquals(await bounded(consuming), reason);
      later = registry.executeAll([{ ...call, id: "later" }], {
        conversationId: id,
        db,
        config: { projectRoot: "", dataRoot: "" },
      });
      await tick();
      assertEquals(effects, 0);
      const results = db.getMessages(id).filter((m) => m.role === "tool");
      assertEquals(results.length, 1);
      assertStringIncludes(results[0].content, "canceled before execution");
      assertEquals(generations, 1);
      release.resolve();
      await bounded(holder);
      await bounded(later);
      assertEquals(effects, 1);
    } finally {
      release.resolve();
      await holder;
      await later;
      await consuming;
    }
  });
});

Deno.test("EntityTurn close waits for a running tool and persists its real result before unlocking", async () => {
  const entered = deferred<void>();
  const finish = deferred<void>();
  const stopping = deferred<void>();
  let effects = 0;
  let generations = 0;
  const llm = {
    async *chatStream() {
      if (++generations === 1) {
        yield { type: "tool_call", toolCall: call };
        yield { type: "done", finishReason: "tool_calls" };
      } else {
        yield { type: "content", content: "Finished" };
        yield { type: "done", finishReason: "stop" };
      }
    },
  };
  await fixture(llm, async () => {
    effects++;
    entered.resolve();
    await finish.promise;
    return "actual completed effect";
  }, async (turn, db, id) => {
    const consuming = (async () => {
      for await (const event of turn.process(id, "Start")) {
        if (event.type === "done") {
          stopping.resolve();
          break;
        }
      }
    })();
    let next: AsyncGenerator | undefined;
    let nextRead: Promise<unknown> | undefined;
    try {
      await bounded(entered.promise);
      await bounded(stopping.promise);
      next = turn.process(id, "Next");
      let unlocked = false;
      nextRead = next.next().then((result) => {
        unlocked = true;
        return result;
      });
      await tick();
      assertEquals(unlocked, false);
      assertEquals(
        db.getMessages(id).filter((m) => m.role === "tool").length,
        0,
      );
      finish.resolve();
      await bounded(consuming);
      await bounded(nextRead);
      for await (const _event of next) { /* finish the next turn */ }
      assertEquals(
        db.getMessages(id).filter((m) => m.role === "tool").map((
          m,
        ) => [m.toolCallId, m.content]),
        [[call.id, "actual completed effect"]],
      );
      assertEquals(effects, 1);
      assertEquals(generations, 2);
    } finally {
      finish.resolve();
      await consuming.catch(() => {});
      await nextRead?.catch(() => {});
      await next?.return(undefined);
    }
  });
});

Deno.test("completed batch attempts later result writes after an earlier DB failure", async () => {
  let effects = 0;
  let generations = 0;
  const second = { ...call, id: "effect-2" };
  const llm = {
    async *chatStream() {
      if (++generations === 1) {
        yield { type: "tool_call", toolCall: call };
        yield { type: "tool_call", toolCall: second };
        yield { type: "done", finishReason: "tool_calls" };
      } else yield { type: "done", finishReason: "stop" };
    },
  };
  await fixture(llm, async () => {
    effects++;
    return "actual result";
  }, async (turn, db, id) => {
    db.getRawDb().exec(
      `CREATE TRIGGER deny_first_result BEFORE INSERT ON messages
      WHEN NEW.role = 'tool' AND NEW.tool_call_id = 'effect-1'
      BEGIN SELECT RAISE(ABORT, 'first result denied'); END`,
    );
    let failure: unknown;
    try {
      for await (const _event of turn.process(id, "Run both")) { /* drain */ }
    } catch (error) {
      failure = error;
    }
    assert(failure instanceof Error);
    assertEquals(
      db.getMessages(id).filter((m) => m.role === "tool").map((
        m,
      ) => [m.toolCallId, m.content]),
      [[second.id, "actual result"]],
    );
    assertEquals(effects, 2);
    assertEquals(generations, 1);
  });
});

Deno.test("failed assistant commit prevents any tool effect", async () => {
  let effects = 0;
  const llm = {
    async *chatStream() {
      yield { type: "tool_call", toolCall: call };
      yield { type: "done", finishReason: "tool_calls" };
    },
  };
  await fixture(llm, async () => {
    effects++;
    return "should not run";
  }, async (turn, db, id) => {
    db.getRawDb().exec(`CREATE TRIGGER deny_assistant BEFORE INSERT ON messages
      WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'assistant denied'); END`);
    let failure: unknown;
    try {
      for await (const _event of turn.process(id, "Start")) { /* drain */ }
    } catch (error) {
      failure = error;
    }
    assert(failure instanceof Error);
    assertStringIncludes(String(failure), "assistant denied");
    assertEquals(effects, 0);
  });
});

Deno.test("Stop waits for running sibling when another dispatch rejects unexpectedly", async () => {
  const entered = deferred<void>();
  const finish = deferred<void>();
  const stopping = deferred<void>();
  let effects = 0;
  let generations = 0;
  const bad: ToolCall = {
    ...call,
    id: "bad",
    function: { name: "bad", arguments: "{}" },
  };
  const llm = {
    async *chatStream() {
      if (++generations === 1) {
        yield { type: "tool_call", toolCall: bad };
        yield { type: "tool_call", toolCall: call };
        yield { type: "done", finishReason: "tool_calls" };
      } else yield { type: "done", finishReason: "stop" };
    },
  };
  await fixture(llm, async () => {
    effects++;
    entered.resolve();
    await finish.promise;
    return "actual sibling result";
  }, async (turn, db, id, registry) => {
    registry.register({
      definition: {
        type: "function",
        function: {
          name: "bad",
          description: "Fails while dispatching",
          parameters: {},
        },
      },
      visibleIn: (context) => {
        if ("toolCallId" in context) throw new Error("visibility failed");
        return true;
      },
      execute: () => Promise.reject(new Error("must not execute")),
    });
    const consuming = (async () => {
      for await (const event of turn.process(id, "Start")) {
        if (event.type === "done") {
          stopping.resolve();
          break;
        }
      }
    })().catch((error) => error);
    let waiting: Promise<() => void> | undefined;
    try {
      await bounded(entered.promise);
      await bounded(stopping.promise);
      let unlocked = false;
      waiting = acquireLock(id).then((unlock) => {
        unlocked = true;
        return unlock;
      });
      await tick();
      assertEquals(unlocked, false);
      finish.resolve();
      assertEquals(await bounded(consuming), undefined);
      (await bounded(waiting))();
      waiting = undefined;
      const results = db.getMessages(id).filter((m) => m.role === "tool");
      assertEquals(results.map((m) => m.toolCallId), [bad.id, call.id]);
      assertStringIncludes(results[0].content, "visibility failed");
      assertEquals(results[1].content, "actual sibling result");
      assertEquals(effects, 1);
      assertEquals(generations, 1);
    } finally {
      finish.resolve();
      await consuming;
      (await waiting)?.();
    }
  });
});

Deno.test("I close a pending entity read before it can dispatch a later tool", async () => {
  const entered = deferred<void>();
  const release = deferred<void>();
  const controller = new AbortController();
  let observed: AbortSignal | undefined;
  let effects = 0;
  const llm = {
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
  };
  await fixture(llm, async () => {
    effects++;
    return "actual result";
  }, async (turn, _db, id) => {
    const stream = turn.process(id, "Start", { signal: controller.signal });
    const consuming = (async () => {
      for await (const _event of stream) { /* I drain presentation events. */ }
    })().catch((error) => error);
    let closing: ReturnType<typeof stream.return> | undefined;
    try {
      await bounded(entered.promise);
      closing = stream.return(undefined);
      assertEquals(observed?.aborted, true);
      release.resolve();
      await bounded(consuming);
      await bounded(closing);
      assertEquals(effects, 0);
      const unlock = await bounded(acquireLock(id));
      unlock();
    } finally {
      controller.abort();
      release.resolve();
      await consuming;
      await closing;
    }
  });
});
