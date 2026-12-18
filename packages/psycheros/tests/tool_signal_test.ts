import { assert, assertEquals } from "@std/assert";
import { ToolRegistry } from "../src/tools/registry.ts";
import type { ToolContext } from "../src/tools/types.ts";
import { bounded, deferred } from "./cancellation_test_utils.ts";

Deno.test("I signal a running cooperative tool and retain serialization until it settles", async () => {
  const registry = new ToolRegistry();
  const entered = deferred<void>();
  const aborted = deferred<void>();
  const release = deferred<void>();
  const controller = new AbortController();
  let observed: AbortSignal | undefined;
  let followingRan = false;
  registry.register({
    definition: {
      type: "function",
      function: {
        name: "wait_for_cancel",
        description: "I await cancellation.",
        parameters: { type: "object", properties: {} },
      },
    },
    async execute(_args, context) {
      observed = (context as ToolContext & { signal?: AbortSignal }).signal;
      observed?.addEventListener("abort", () => aborted.resolve(), {
        once: true,
      });
      entered.resolve();
      await release.promise;
      return { toolCallId: context.toolCallId, content: "settled" };
    },
  });
  registry.register({
    definition: {
      type: "function",
      function: {
        name: "following",
        description: "I follow the settled tool.",
        parameters: { type: "object", properties: {} },
      },
    },
    execute(_args, context) {
      followingRan = true;
      return Promise.resolve({
        toolCallId: context.toolCallId,
        content: "following",
      });
    },
  });
  const context = { conversationId: "test", db: {}, config: {} } as Omit<
    ToolContext,
    "toolCallId"
  >;
  const call = (name: string) => ({
    id: name,
    type: "function" as const,
    function: { name, arguments: "{}" },
  });
  const pending = registry.executeAll(
    [call("wait_for_cancel")],
    context,
    controller.signal,
  );
  let following: ReturnType<ToolRegistry["executeAll"]> | undefined;
  try {
    await bounded(entered.promise);
    controller.abort();
    assert(observed?.aborted, "I must deliver cancellation to my running tool");
    await bounded(aborted.promise);
    following = registry.executeAll([call("following")], context);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assertEquals(followingRan, false);
    release.resolve();
    assertEquals((await bounded(pending))[0].content, "settled");
    await bounded(following);
    assertEquals(followingRan, true);
  } finally {
    release.resolve();
    await pending;
    await following;
  }
});
