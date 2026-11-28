/**
 * Entity Skills — Psycheros Handbook Generator
 *
 * Builds the `psycheros-handbook` knowledge-base skill: a lean SKILL.md
 * index plus the current docs as `references/`, regenerated from source at
 * every daemon startup so it always matches the running Psycheros. This
 * skill is generated — user edits to it are overwritten by design.
 */

import { join } from "@std/path";
import { skillsDir } from "./loader.ts";
import type { SkillReference } from "./types.ts";

export const HANDBOOK_SKILL_NAME = "psycheros-handbook";

/** Where the documentation site's pages are published. */
const DOCS_SITE = "https://psycherosai.github.io/Psycheros";

/** Where each kind of page is read from, relative to this package. */
const PAGE_SOURCES = {
  /** This package's technical docs. */
  docs: ["docs"],
  /** The documentation site's sources: the guides the person reads. */
  site: ["..", "..", "site", "src", "content", "docs"],
  /** Entity Core's own docs (a sibling package). */
  core: ["..", "entity-core", "docs"],
} as const;

type PageSource = keyof typeof PAGE_SOURCES;

function absoluteSitePath(root: string, file: string): string {
  return join(root, ...PAGE_SOURCES.site, file);
}

interface HandbookPage {
  source: PageSource;
  file: string;
  ref: string;
  description: string;
}

/**
 * A folder of pages on the documentation site — the User Guide is one page
 * per topic now. Each page becomes a reference of its own, named
 * `<ref>-<page>`; the intro page, if any, is carried under `ref` itself.
 */
interface HandbookFolder {
  source: "site";
  dir: string;
  ref: string;
  /** The folder's opening page, outside the folder. */
  intro?: string;
  /** The site sidebar's order (astro.config.mjs). A page not listed here
   * follows alphabetically, so a new page is never left out. */
  order: string[];
  description: string;
}

type HandbookEntry = HandbookPage | HandbookFolder;

interface HandbookGroup {
  heading: string;
  /** A line under the heading; left out when empty. */
  intro?: string;
  pages: HandbookEntry[];
}

/** The groups in index order. A page missing from an install is left out. */
const HANDBOOK_GROUPS: HandbookGroup[] = [
  {
    heading: "How I work",
    pages: [
      {
        source: "docs",
        file: "tools-reference.md",
        ref: "tools-reference",
        description: "Every tool I can call, what it does, and its parameters",
      },
      {
        source: "docs",
        file: "memory-and-rag.md",
        ref: "memory-and-rag",
        description:
          "How my memory works — daily summaries, significant memories, ChatRAG, the knowledge graph, and the Data Vault",
      },
      {
        source: "docs",
        file: "ui-features.md",
        ref: "ui-features",
        description:
          "What the user sees — chat UI, galleries, toasts, settings",
      },
      {
        source: "docs",
        file: "api-reference.md",
        ref: "api-reference",
        description: "HTTP API endpoints and the SSE event architecture",
      },
      {
        source: "docs",
        file: "scheduler.md",
        ref: "scheduler",
        description: "My durable scheduler — how scheduled and Pulse work runs",
      },
      {
        source: "docs",
        file: "flux.md",
        ref: "flux",
        description:
          "My persistent presence — my three layers, sleep and dreams, my mood, my modulation tools",
      },
      {
        source: "docs",
        file: "configuration.md",
        ref: "configuration",
        description: "Environment variables, config files, and migrations",
      },
      {
        source: "docs",
        file: "VOICE_CHAT_UX.md",
        ref: "voice-chat-ux",
        description:
          "How voice calls work — the walkie-talkie model and its UX",
      },
      {
        source: "docs",
        file: "plugins.md",
        ref: "plugins",
        description: "The trusted-plugin system that extends me",
      },
      {
        source: "docs",
        file: "workspace.md",
        ref: "workspace",
        description:
          "My workspace — the OpenCode sessions I run for careful work: modes, permissions, resuming and clarifying a session",
      },
      {
        source: "docs",
        file: "design/avatar-surface.md",
        ref: "avatar-surface",
        description:
          "How my avatar works — looks, emotes, poses, sprites and 3D models, the animation pools",
      },
      {
        source: "docs",
        file: "avatar-pipelines.md",
        ref: "avatar-pipelines",
        description:
          "Connecting a custom avatar pipeline — Live2D, a PNGTuber app, another renderer: the plugin template and what a renderer is told",
      },
      {
        source: "docs",
        file: "design/stage.md",
        ref: "stage",
        description:
          "How scenes and lighting work — scene packs, variations, the light rigs",
      },
      {
        source: "docs",
        file: "design/audio-clips.md",
        ref: "audio-clips",
        description:
          "How audio clips work — the person's and my own, who listens to them, what is kept",
      },
      {
        source: "docs",
        file: "wearables.md",
        ref: "wearables",
        description:
          "Wearable sensors — how readings from a watch or a bridge app reach my awareness",
      },
    ],
  },
  {
    heading: "What the person reads",
    intro:
      "The guides from the documentation site. When they ask how something is done, these say where it is and what it is called, in the words the guides use.",
    pages: [
      {
        source: "site",
        dir: "psycheros/user-guide",
        intro: "psycheros/user-guide.md",
        ref: "user-guide",
        // The site's sidebar order; see astro.config.mjs.
        order: [
          "general-settings",
          "core-prompts",
          "stage",
          "pulse",
          "data-vault",
          "memories",
          "context-books",
          "external-connections",
          "vision",
          "audio",
          "flux",
          "workspace",
          "plugins",
          "situational-awareness",
          "tools",
          "model-settings",
          "entity-core",
          "entity-loom",
          "system-admin",
          "tips",
        ],
        description: "The User Guide, one page per topic",
      },
      {
        source: "site",
        file: "psycheros/install-from-source.md",
        ref: "install",
        description:
          "Installing and updating from source with Deno, Linux included, and the first run",
      },
      {
        source: "site",
        file: "entity-loom/user-guide.md",
        ref: "loom-guide",
        description:
          "Bringing old chats in from other platforms with Entity Loom",
      },
      {
        source: "site",
        file: "launcher/user-guide.md",
        ref: "launcher-guide",
        description:
          "Installing the desktop launcher on macOS or Windows, and moving an entity over from the old launcher",
      },
    ],
  },
  {
    heading: "Entity Core",
    pages: [
      {
        source: "core",
        file: "connecting-harnesses.md",
        ref: "connecting-harnesses",
        description:
          "How another system that speaks MCP — Claude Code, Codex, anything else — is connected to this same entity",
      },
      {
        source: "core",
        file: "sync-and-memory.md",
        ref: "sync-and-memory",
        description:
          "How embodiments sync identity and memory with Entity Core, and how the memory hierarchy consolidates",
      },
    ],
  },
];

const ASIDE_LABELS: Record<string, string> = {
  note: "Note",
  tip: "Tip",
  info: "Note",
  caution: "Caution",
  danger: "Warning",
};

/**
 * A documentation-site page as plain markdown: frontmatter off, callout
 * markup as plain text, site links made absolute.
 */
function readSitePage(source: string): { title: string; body: string } {
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(source);
  const body = front ? source.slice(front[0].length) : source;
  const title = front
    ? (/^title:\s*(.+)$/m.exec(front[1])?.[1] ?? "").trim().replace(
      /^["']|["']$/g,
      "",
    )
    : "";
  return {
    title,
    body: body
      .replace(
        /^:::(\w+)[ \t]*/gm,
        (_match, kind: string) => `**${ASIDE_LABELS[kind] ?? "Note"}.** `,
      )
      .replace(/\s*:::/g, "")
      .replace(/\]\(\/Psycheros\//g, `](${DOCS_SITE}/`),
  };
}

/**
 * A folder's pages as handbook pages: the intro page under the folder's
 * name, then every page in the folder, in the site's order.
 */
async function expandFolder(
  folder: HandbookFolder,
  root: string,
): Promise<HandbookPage[]> {
  const pages: HandbookPage[] = [];
  if (folder.intro) {
    const intro = await describeSitePage(folder.intro, folder.ref, root);
    if (intro) pages.push(intro);
  }
  const stems = [];
  try {
    for await (
      const entry of Deno.readDir(absoluteSitePath(root, folder.dir))
    ) {
      if (entry.isFile && entry.name.endsWith(".md")) {
        stems.push(entry.name.slice(0, -".md".length));
      }
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
    // No such folder in this install: the intro page, if any, is all there is.
  }
  stems.sort((a, b) => {
    const ia = folder.order.indexOf(a);
    const ib = folder.order.indexOf(b);
    if (ia !== ib) return (ia < 0 ? 1e4 : ia) - (ib < 0 ? 1e4 : ib);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  for (const stem of stems) {
    const page = await describeSitePage(
      `${folder.dir}/${stem}.md`,
      `${folder.ref}-${stem}`,
      root,
    );
    if (page) pages.push(page);
  }
  return pages;
}

/** A site page as a handbook page: its title and its opening line say what it holds. */
async function describeSitePage(
  file: string,
  ref: string,
  root: string,
): Promise<HandbookPage | null> {
  try {
    const { title, body } = readSitePage(
      await Deno.readTextFile(absoluteSitePath(root, file)),
    );
    return {
      source: "site",
      file,
      ref,
      description: title
        ? `${title} — ${openingLine(body)}`
        : openingLine(body),
    };
  } catch {
    return null; // not in this install
  }
}

/** The first sentence of a page, as plain text. */
function openingLine(body: string): string {
  const paragraph =
    body.split(/\n\s*\n/).find((part) =>
      part.trim() && !/^\s*(#|[-*]|\d+\.|```|:::|\|)/.test(part)
    ) ?? "";
  const plain = paragraph.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const stop = plain.indexOf(". ");
  const line = stop > 0 ? plain.slice(0, stop + 1) : plain;
  return line.length > 140
    ? line.slice(0, 137).replace(/[,;:]?\s*\S*$/, "") + "…"
    : line;
}

function slug(text: string): string {
  return text
    .replace(/['’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Which lines sit inside fenced code blocks. A guide may show `## Tone` as
 * example text inside one — that is not a heading, and must not split the
 * page.
 */
function fencedLines(lines: string[]): boolean[] {
  const fenced = new Array<boolean>(lines.length).fill(false);
  let fence: { char: string; length: number } | null = null;
  lines.forEach((line, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence) {
      if (mark) fence = { char: mark[1][0], length: mark[1].length };
      fenced[i] = !!mark;
      return;
    }
    fenced[i] = true;
    if (
      mark && mark[1][0] === fence.char &&
      mark[1].length >= fence.length && mark[2].trim() === ""
    ) {
      fence = null;
    }
  });
  return fenced;
}

const SECTION_HEADING = /^ {0,3}## (?!#)/;
const SUBHEADING = /^ {0,3}### (?!#)/;

/**
 * A page with two or more `##` sections becomes one reference per section,
 * so a single topic can be pulled without the whole page. A page with one
 * section (or none) stays whole under its own name. Returns the references
 * and, for a split page, how each section is named in the index.
 */
function pageReferences(
  ref: string,
  title: string,
  body: string,
): { references: SkillReference[]; sections: string[] } {
  const lines = body.split("\n");
  const fenced = fencedLines(lines);
  // Where each section starts; text before the first one is its opening.
  const starts = lines.flatMap((line, i) =>
    !fenced[i] && SECTION_HEADING.test(line) ? [i] : []
  );
  if (starts.length < 2) {
    const text = body.trim();
    return {
      references: [{
        name: ref,
        content: `${
          title && !/^# /m.test(text) ? `# ${title}\n\n` : ""
        }${text}\n`,
      }],
      sections: [],
    };
  }
  const references: SkillReference[] = [];
  const sections: string[] = [];
  const used = new Set<string>();
  starts.forEach((start, k) => {
    const end = k + 1 < starts.length ? starts[k + 1] : lines.length;
    const part = lines.slice(k === 0 ? 0 : start, end).join("\n").trim();
    const heading = lines[start].replace(/^ {0,3}##\s+/, "").trim();
    let name = `${ref}-${slug(heading)}`;
    for (let n = 2; used.has(name); n++) name = `${ref}-${slug(heading)}-${n}`;
    used.add(name);
    const subheadings = lines.flatMap((line, i) =>
      i > start && i < end && !fenced[i] && SUBHEADING.test(line)
        ? [slug(line.replace(/^ {0,3}###\s+/, ""))]
        : []
    );
    sections.push(
      subheadings.length
        ? `${slug(heading)} (${subheadings.join(", ")})`
        : slug(heading),
    );
    references.push({
      name,
      content: `*From ${title}, "${heading}".*\n\n${part}\n`,
    });
  });
  return { references, sections };
}

/**
 * Regenerate the handbook skill from source. Skips silently (single log
 * line) when no page is found.
 */
export async function generateHandbookSkill(
  projectRoot: string,
  dataRoot: string,
): Promise<void> {
  const carried: {
    page: HandbookPage;
    group: HandbookGroup;
    references: SkillReference[];
    sections: string[];
  }[] = [];
  for (const group of HANDBOOK_GROUPS) {
    const pages: HandbookPage[] = [];
    for (const entry of group.pages) {
      if ("dir" in entry) pages.push(...await expandFolder(entry, projectRoot));
      else pages.push(entry);
    }
    for (const page of pages) {
      try {
        const raw = await Deno.readTextFile(
          join(projectRoot, ...PAGE_SOURCES[page.source], page.file),
        );
        const split = page.source === "site"
          ? (() => {
            const { title, body } = readSitePage(raw);
            return pageReferences(page.ref, title, body);
          })()
          : {
            references: [{ name: page.ref, content: raw }],
            sections: [],
          };
        carried.push({ page, group, ...split });
      } catch {
        // Not in this install — left out of the index too.
      }
    }
  }
  if (carried.length === 0) {
    console.log(
      "[skills] no docs found — skipping psycheros-handbook generation",
    );
    return;
  }

  const dir = join(skillsDir(dataRoot), HANDBOOK_SKILL_NAME);
  const refsDir = join(dir, "references");
  await Deno.mkdir(refsDir, { recursive: true });

  const sections = HANDBOOK_GROUPS
    .filter((group) => carried.some((item) => item.group === group))
    .map((group) => {
      const lines = carried
        .filter((item) => item.group === group)
        .map((item) =>
          item.sections.length
            ? `- ${item.page.ref}: ${item.page.description} — split by section, one reference each named \`${item.page.ref}-<section>\`: ${
              item.sections.join(", ")
            }`
            : `- ${item.page.ref}: ${item.page.description}`
        );
      const head = `## ${group.heading}\n${
        group.intro ? `\n${group.intro}\n` : ""
      }\n`;
      return `${head}${lines.join("\n")}\n`;
    });
  const content = `---
name: ${HANDBOOK_SKILL_NAME}
description: How I work and the guides the person reads — pulled fresh from source at every startup
generated: true
---

# Psycheros Handbook

Reference documentation, pulled fresh from my source each time the daemon
starts — so it always matches the Psycheros I'm currently running. Load the
index (this file) first, then pull individual topics with my skill tool's
reference parameter as needed. Don't load everything at once.

${sections.join("\n")}
`;

  // Overwrite unconditionally — this skill is generated, not user-authored.
  await Deno.writeTextFile(join(dir, "SKILL.md"), content);
  const references: SkillReference[] = carried.flatMap((item) =>
    item.references
  );
  for (const ref of references) {
    await Deno.writeTextFile(join(refsDir, `${ref.name}.md`), ref.content);
  }
  // A reference this version no longer carries must not stay behind from an
  // older one: the skill tool would keep serving it.
  const carriedNames = new Set(references.map((ref) => `${ref.name}.md`));
  for (const entry of Deno.readDirSync(refsDir)) {
    if (
      entry.isFile && entry.name.endsWith(".md") &&
      !carriedNames.has(entry.name)
    ) {
      Deno.removeSync(join(refsDir, entry.name));
    }
  }
}
