/**
 * Syncs authoring guides/templates from the packages into the site's content
 * tree so they're reachable from the website sidebar. The package files stay
 * canonical — this script only copies, and the generated files are gitignored.
 * Runs automatically before `dev` and `build` (see package.json pre* hooks).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const siteRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const GUIDES = [
  {
    src: "../packages/entity-core/docs/connecting-harnesses.md",
    dest: "src/content/docs/guides/connecting-harnesses.md",
    title: "Connecting Harnesses",
    description:
      "Connect another harness — Claude Code, Codex, Hermes, anything that speaks MCP — to the same entity.",
    rewrites: [
      [
        "](../src/",
        "](https://github.com/PsycherosAI/Psycheros/blob/main/packages/entity-core/src/",
      ],
    ],
  },
  {
    src: "../packages/entity-loom/docs/loom-standard-format.md",
    dest: "src/content/docs/guides/loom-standard-format.md",
    title: "Loom Standard Import Format",
    description:
      "The standard import format for Entity Loom — hand this to a coding agent along with your platform's raw export.",
    rewrites: [],
  },
  {
    src: "../packages/entity-flux/docs/sensory-organ-template.md",
    dest: "src/content/docs/guides/sensory-organ-template.md",
    title: "How to Build a Sensory Organ",
    description:
      "The canonical reference for building a Sensory Organ for Flux.",
    rewrites: [],
  },
  {
    src: "../packages/psycheros/docs/plugins.md",
    dest: "src/content/docs/guides/plugins.md",
    title: "Trusted Local Plugins",
    description:
      "The authoring guide for Psycheros plugins — manifest, entrypoints, capabilities.",
    rewrites: [],
  },
  {
    src: "../packages/psycheros/docs/avatar-pipelines.md",
    dest: "src/content/docs/guides/avatar-pipelines.md",
    title: "Connecting a Custom Avatar Pipeline",
    description:
      "Hook Live2D, a PNGTuber app or another renderer into the avatar — a complete plugin template, what a renderer is told, and how a look's files and named actions work.",
    rewrites: [
      [
        "](design/stage.md)",
        "](https://github.com/PsycherosAI/Psycheros/blob/main/packages/psycheros/docs/design/stage.md)",
      ],
    ],
  },
];

for (const guide of GUIDES) {
  const srcPath = resolve(siteRoot, guide.src);
  const destPath = resolve(siteRoot, guide.dest);
  let body = readFileSync(srcPath, "utf8");

  // Drop the leading `# Title` line — the frontmatter title renders as the
  // page heading, and the doc's own H1 would duplicate it.
  body = body.replace(/^# [^\n]*\n+/, "");

  for (const [from, to] of guide.rewrites) body = body.replaceAll(from, to);

  const out = `---
title: "${guide.title}"
description: "${guide.description}"
---

<!-- Generated copy of ${guide.src.replace("../", "packages/")} at site build
     time — edit the source file, not this one. -->

${body}`;
  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, out);
  console.log(`synced ${guide.dest}`);
}
