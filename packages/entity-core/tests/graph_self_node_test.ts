/**
 * The entity's own node keeps its type. The graph finds it by that type —
 * consolidation leaves it alone, and extraction matches "me" to it — so an
 * update carrying another type changes everything else and leaves the type.
 * The editor's dropdown once offered no "self" option, and choosing one of its
 * options on that node sent the replacement here.
 */

import { assert, assertEquals } from "@std/assert";
import { initializeGraphSchema } from "../src/graph/schema.ts";
import { GraphStore } from "../src/graph/store.ts";

Deno.test("graph store: the self node keeps its type; its other fields still change", async () => {
  const dir = await Deno.makeTempDir({ prefix: "graph-self-node-" });
  const store = new GraphStore(dir);
  try {
    // The schema alone: `initialize()` also fetches the vector extension.
    initializeGraphSchema(store.getRawDb());
    const me = store.createNode({
      type: "self",
      label: "the entity",
      sourceInstance: "test",
    });

    const updated = store.updateNode(me.id, {
      type: "person",
      label: "the entity, renamed",
      description: "edited",
      sourceInstance: "test",
    });
    assert(updated !== null);
    assertEquals(updated.type, "self");
    assertEquals(updated.label, "the entity, renamed");
    assertEquals(updated.description, "edited");
    assertEquals(store.getNode(me.id)?.type, "self");
  } finally {
    store.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("graph store: any other node's type still changes", async () => {
  const dir = await Deno.makeTempDir({ prefix: "graph-node-type-" });
  const store = new GraphStore(dir);
  try {
    initializeGraphSchema(store.getRawDb());
    const hiking = store.createNode({
      type: "topic",
      label: "hiking",
      sourceInstance: "test",
    });
    const updated = store.updateNode(hiking.id, {
      type: "preference",
      sourceInstance: "test",
    });
    assertEquals(updated?.type, "preference");
    // An update that carries no type leaves it alone.
    assertEquals(
      store.updateNode(hiking.id, {
        label: "hiking",
        sourceInstance: "test",
      })?.type,
      "preference",
    );
  } finally {
    store.close();
    await Deno.remove(dir, { recursive: true });
  }
});
