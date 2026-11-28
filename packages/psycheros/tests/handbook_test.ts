/**
 * The generated `psycheros-handbook` skill: its index and its references are
 * exactly the pages this version carries — the technical docs, the guides
 * from the documentation site (by section), Entity Core's — and nothing an
 * older version left behind.
 */

import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { skillsDir } from "../src/skills/loader.ts";
import {
  generateHandbookSkill,
  HANDBOOK_SKILL_NAME,
} from "../src/skills/handbook.ts";

/** A stand-in workspace: packages/psycheros, packages/entity-core, site/. */
async function scratch() {
  const root = await Deno.makeTempDir({ prefix: "psycheros-handbook-" });
  const projectRoot = join(root, "packages", "psycheros");
  const dataRoot = join(root, "data");
  const write = async (relative: string, text: string) => {
    const path = join(root, relative);
    await Deno.mkdir(join(path, ".."), { recursive: true });
    await Deno.writeTextFile(path, text);
  };
  return { root, projectRoot, dataRoot, write };
}

function handbookDir(dataRoot: string) {
  return join(skillsDir(dataRoot), HANDBOOK_SKILL_NAME);
}

async function referenceNames(dataRoot: string): Promise<string[]> {
  const names: string[] = [];
  for await (
    const entry of Deno.readDir(join(handbookDir(dataRoot), "references"))
  ) {
    names.push(entry.name);
  }
  return names.sort();
}

const read = (dataRoot: string, name: string) =>
  Deno.readTextFile(join(handbookDir(dataRoot), "references", `${name}.md`));

Deno.test("the handbook carries the pages that exist, guides by section, and its index lists only those", async () => {
  const { projectRoot, dataRoot, root, write } = await scratch();
  try {
    await write(
      "packages/psycheros/docs/scheduler.md",
      "# Scheduler\n\nwhen my scheduled work runs\n",
    );
    await write(
      "packages/psycheros/docs/flux.md",
      "# Flux\n\nmy persistent presence\n",
    );
    await write(
      "site/src/content/docs/psycheros/user-guide.md",
      [
        "---",
        "title: User Guide",
        "description: A warm walkthrough.",
        "---",
        "",
        "Psycheros is a companion framework.",
        "",
        "## Remote Access",
        "",
        "Phones need a secure address. Flip the toggle under",
        "[External Connections](/Psycheros/psycheros/user-guide/#remote-access).",
        "",
        ":::tip If Tailscale is missing, the toggle says so. :::",
        "",
        "The [Flux guide](/Psycheros/psycheros/flux-user-guide/) goes deeper.",
        "",
        "## Audio",
        "",
        "### Voices",
        "",
        "Voices are speech services.",
        "",
      ].join("\n"),
    );
    await write(
      "site/src/content/docs/psycheros/user-guide/tips.md",
      [
        "---",
        "title: Tips",
        "---",
        "",
        "Pick a model that thinks well. These are the things people ask about most.",
        "",
        "## Choosing a Main LLM",
        "",
        "Try one, then another.",
        "",
      ].join("\n"),
    );
    await write(
      "packages/entity-core/docs/connecting-harnesses.md",
      "# Connecting Harnesses\n\nanother door into me\n",
    );
    // Pages this stand-in does not ship, and one an older version left behind.
    await Deno.mkdir(join(handbookDir(dataRoot), "references"), {
      recursive: true,
    });
    await Deno.writeTextFile(
      join(handbookDir(dataRoot), "references", "tools-reference.md"),
      "# an old copy\n",
    );
    await Deno.writeTextFile(
      join(handbookDir(dataRoot), "references", "user-guide.md"),
      "# the User Guide before it was split by section\n",
    );

    await generateHandbookSkill(projectRoot, dataRoot);

    const index = await Deno.readTextFile(
      join(handbookDir(dataRoot), "SKILL.md"),
    );
    assertStringIncludes(
      index,
      "## How I work\n\n- scheduler: My durable scheduler — how scheduled and Pulse work runs",
      "the technical group comes first",
    );
    assertStringIncludes(index, "- flux: My persistent presence");
    assertStringIncludes(
      index,
      "## What the person reads\n\nThe guides from the documentation site.",
    );
    assertStringIncludes(
      index,
      "- user-guide: User Guide — Psycheros is a companion framework. — split by section, one reference each named `user-guide-<section>`: remote-access, audio (voices)",
    );
    // A page of the folder is a reference of its own, described by its title
    // and opening line; one with a single section stays whole.
    assertStringIncludes(
      index,
      "- user-guide-tips: Tips — Pick a model that thinks well.",
    );
    assertEquals(index.includes("user-guide-tips-"), false);
    assertStringIncludes(index, "## Entity Core\n\n- connecting-harnesses");
    assertEquals(
      await referenceNames(dataRoot),
      [
        "connecting-harnesses.md",
        "flux.md",
        "scheduler.md",
        "user-guide-audio.md",
        "user-guide-remote-access.md",
        "user-guide-tips.md",
      ],
    );
    // A section carries what came before the first heading, callouts are
    // plain, site links open on the site.
    assertEquals(
      await read(dataRoot, "user-guide-remote-access"),
      [
        '*From User Guide, "Remote Access".*',
        "",
        "Psycheros is a companion framework.",
        "",
        "## Remote Access",
        "",
        "Phones need a secure address. Flip the toggle under",
        "[External Connections](https://psycherosai.github.io/Psycheros/psycheros/user-guide/#remote-access).",
        "",
        "**Tip.** If Tailscale is missing, the toggle says so.",
        "",
        "The [Flux guide](https://psycherosai.github.io/Psycheros/psycheros/flux-user-guide/) goes deeper.",
        "",
      ].join("\n"),
    );
    assertStringIncludes(
      await read(dataRoot, "flux"),
      "my persistent presence",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("section names come from the headings and stay unique, within a guide's page", async () => {
  const { projectRoot, dataRoot, root, write } = await scratch();
  try {
    await write(
      "site/src/content/docs/psycheros/user-guide/flux.md",
      [
        "---",
        "title: Flux User Guide",
        "---",
        "## Tips",
        "First tips.",
        "## Tips",
        "Second tips.",
        "## What's New",
        "Nothing yet.",
      ].join("\n"),
    );
    await generateHandbookSkill(projectRoot, dataRoot);
    assertEquals(
      await referenceNames(dataRoot),
      [
        "user-guide-flux-tips-2.md",
        "user-guide-flux-tips.md",
        "user-guide-flux-whats-new.md",
      ],
    );
    assertStringIncludes(
      await read(dataRoot, "user-guide-flux-tips-2"),
      '*From Flux User Guide, "Tips".*',
    );
    assertStringIncludes(
      await read(dataRoot, "user-guide-flux-tips-2"),
      "Second tips.",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("headings shown inside code blocks are examples, not sections", async () => {
  const { projectRoot, dataRoot, root, write } = await scratch();
  try {
    await write(
      "site/src/content/docs/psycheros/user-guide.md",
      [
        "---",
        "title: User Guide",
        "---",
        "",
        "## Core Prompts",
        "",
        "The files load with each turn. The standard format:",
        "",
        "```",
        "## Tone",
        "I am sassy.",
        "",
        "### Not a section either",
        "```",
        "",
        "~~~",
        "## Nor with tildes",
        "~~~",
        "",
        "### Self",
        "",
        "About the entity.",
        "",
        "````",
        "```",
        "## Inside a longer fence",
        "```",
        "````",
        "",
        "## Memories",
        "",
        "Daily and weekly.",
        "",
      ].join("\n"),
    );
    await generateHandbookSkill(projectRoot, dataRoot);
    assertEquals(
      await referenceNames(dataRoot),
      ["user-guide-core-prompts.md", "user-guide-memories.md"],
    );
    const index = await Deno.readTextFile(
      join(handbookDir(dataRoot), "SKILL.md"),
    );
    assertStringIncludes(index, "core-prompts (self), memories");
    assertStringIncludes(
      await read(dataRoot, "user-guide-core-prompts"),
      "## Tone\nI am sassy.",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("a documentation-site page with one section stays whole, as plain markdown", async () => {
  const { projectRoot, dataRoot, root, write } = await scratch();
  try {
    await write(
      "site/src/content/docs/psycheros/install-from-source.md",
      [
        "---",
        'title: "Install from source"',
        "---",
        "",
        "## Install",
        "",
        "You need Deno and an API key.",
        "",
        ":::note Skip the key file; set the provider in the web UI later. :::",
        "",
        ":::tip Keep data out of the source directory:",
        "",
        "```bash",
        "PSYCHEROS_DATA_DIR=/path/to/your/data",
        "```",
        "",
        ":::",
        "",
        "On Linux the launcher is not built; see the",
        "[launcher guide](/Psycheros/launcher/user-guide/).",
        "",
      ].join("\n"),
    );

    await generateHandbookSkill(projectRoot, dataRoot);

    assertEquals(
      await read(dataRoot, "install"),
      [
        "# Install from source",
        "",
        "## Install",
        "",
        "You need Deno and an API key.",
        "",
        "**Note.** Skip the key file; set the provider in the web UI later.",
        "",
        "**Tip.** Keep data out of the source directory:",
        "",
        "```bash",
        "PSYCHEROS_DATA_DIR=/path/to/your/data",
        "```",
        "",
        "On Linux the launcher is not built; see the",
        "[launcher guide](https://psycherosai.github.io/Psycheros/launcher/user-guide/).",
        "",
      ].join("\n"),
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("with no pages to carry the handbook is not written at all", async () => {
  const { projectRoot, dataRoot, root } = await scratch();
  try {
    await generateHandbookSkill(projectRoot, dataRoot);
    assertEquals(
      await Deno.stat(join(skillsDir(dataRoot), HANDBOOK_SKILL_NAME)).then(
        () => true,
        () => false,
      ),
      false,
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
