import { assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { DBClient } from "../src/db/client.ts";
import { EntityTurn } from "../src/entity/loop.ts";
import type { LLMClient } from "../src/llm/client.ts";
import { ToolRegistry } from "../src/tools/registry.ts";
import type { ToolCall } from "../src/types.ts";

async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("turn lock did not release")),
          3000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

Deno.test("EntityTurn persists the whole completed tool batch before its first result yield", async () => {
  const root = await Deno.makeTempDir({ prefix: "tool-batch-persistence-" });
  const db = new DBClient(join(root, "test.db"));
  const registry = new ToolRegistry();
  const effects: string[] = [];
  const calls: ToolCall[] = ["one", "two"].map((id) => ({
    id,
    type: "function",
    function: { name: `effect_${id}`, arguments: "{}" },
  }));
  for (const call of calls) {
    registry.register({
      definition: {
        type: "function",
        function: {
          name: call.function.name,
          description: "Synthetic side effect",
          parameters: { type: "object", properties: {} },
        },
      },
      execute: async (_args, context) => {
        effects.push(context.toolCallId);
        return {
          toolCallId: context.toolCallId,
          content: `result ${context.toolCallId}`,
          metadata: {
            image: {
              path: `images/${context.toolCallId}.png`,
              filePath: `images/${context.toolCallId}.png`,
              prompt: "synthetic",
              generatorName: "fixture",
            },
          },
        };
      },
    });
  }
  let generations = 0;
  const llm = {
    async *chatStream() {
      if (generations++ === 0) {
        for (const call of calls) yield { type: "tool_call", toolCall: call };
        yield { type: "done", finishReason: "tool_calls" };
      } else {
        yield { type: "content", content: "Finished" };
        yield { type: "done", finishReason: "stop" };
      }
    },
  } as unknown as LLMClient;
  const turn = new EntityTurn(llm, db, () => registry, {
    dataRoot: root,
    projectRoot: fromFileUrl(new URL("../", import.meta.url)),
    maxToolIterations: 2,
  });
  const conversation = db.createConversation("Tool batch test");
  try {
    let yielded = false;
    for await (
      const event of turn.process(conversation.id, "Run both effects")
    ) {
      if (event.type !== "tool_result") continue;
      yielded = true;
      const results = db.getMessages(conversation.id).filter((m) =>
        m.role === "tool"
      );
      assertEquals(results.map((m) => [m.toolCallId, m.content, m.metadata]), [
        ["one", "result one", {
          image: {
            path: "images/one.png",
            filePath: "images/one.png",
            prompt: "synthetic",
            generatorName: "fixture",
          },
        }],
        ["two", "result two", {
          image: {
            path: "images/two.png",
            filePath: "images/two.png",
            prompt: "synthetic",
            generatorName: "fixture",
          },
        }],
      ]);
      break; // A real consumer disconnect at the first result.
    }
    assertEquals(yielded, true);
    assertEquals(effects, ["one", "two"]);
    await bounded((async () => {
      for await (
        const _event of turn.process(conversation.id, "Continue")
      ) { /* drain */ }
    })());
    const results = db.getMessages(conversation.id).filter((m) =>
      m.role === "tool"
    );
    assertEquals(results.map((m) => m.toolCallId), ["one", "two"]);
    assertEquals(effects, ["one", "two"]);
  } finally {
    db.close();
    await Deno.remove(root, { recursive: true });
  }
});
