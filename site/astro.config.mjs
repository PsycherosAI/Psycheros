// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

// Public GitHub Pages deploy lives at https://psycherosai.github.io/Psycheros/.
// `base` must match the public repo name exactly; Starlight's auto-sidebar
// prepends it, but any hand-written links in frontmatter or hero CTAs must
// use `import.meta.env.BASE_URL` (or a `base`-prefixed path) themselves.

export default defineConfig({
  site: "https://psycherosai.github.io",
  base: "/Psycheros",
  integrations: [
    starlight({
      title: "Psycheros",
      logo: {
        src: "./src/assets/psycheros-logo.svg",
        alt: "Psycheros",
      },
      favicon: "/favicon.svg",
      customCss: ["./src/styles/brand.css"],
      components: {
        // Force dark mode — see each override file for context.
        ThemeProvider: "./src/components/ThemeProvider.astro",
        ThemeSelect: "./src/components/ThemeSelect.astro",
      },
      // Explicit ordering rather than autogenerate. The Psycheros group is
      // reader-first: the User Guide pages follow the Settings hub's own
      // card order (by how often each is reached), with orientation up front
      // and Tips last. Developer internals live in their own subgroup so they
      // never masquerade as user docs; the security audit is GitHub-only
      // (site/src/content/docs/psycheros/security-audit.md is draft).
      //
      // Philosophy is developer material at heart: on the SITE it lives in
      // the Developer Reference subgroup. Its top-level home is the repo-root
      // PHILOSOPHY.md — the one CLAUDE.md points agents at on every working
      // session. That file is the load-bearing copy; never move it.
      sidebar: [
        {
          label: "Installation",
          items: [
            "launcher/user-guide",
            "psycheros/install-from-source",
            "releases",
          ],
        },
        {
          label: "Psycheros",
          items: [
            {
              label: "User Guide",
              items: [
                "psycheros/user-guide",
                "psycheros/user-guide/general-settings",
                "psycheros/user-guide/core-prompts",
                "psycheros/user-guide/stage",
                "psycheros/user-guide/pulse",
                "psycheros/user-guide/data-vault",
                "psycheros/user-guide/memories",
                "psycheros/user-guide/context-books",
                "psycheros/user-guide/external-connections",
                "psycheros/user-guide/vision",
                "psycheros/user-guide/audio",
                "psycheros/user-guide/flux",
                "psycheros/user-guide/workspace",
                "psycheros/user-guide/plugins",
                "psycheros/user-guide/situational-awareness",
                "psycheros/user-guide/tools",
                "psycheros/user-guide/model-settings",
                "psycheros/user-guide/entity-core",
                "psycheros/user-guide/entity-loom",
                "psycheros/user-guide/system-admin",
                "psycheros/user-guide/tips",
              ],
            },
            {
              label: "Developer Reference",
              items: [
                "philosophy",
                "psycheros/configuration",
                "psycheros/api-reference",
                "psycheros/tools-reference",
                "psycheros/memory-and-rag",
                "psycheros/ui-features",
              ],
            },
          ],
        },
        {
          label: "entity-core",
          items: [
            "entity-core/sync-and-memory",
            "entity-core/knowledge-graph",
            "entity-core/mcp-tools",
            "entity-core/snapshots",
            "entity-core/code-review-findings",
            "entity-core/security-audit",
          ],
        },
        {
          label: "entity-loom",
          items: [
            "entity-loom/user-guide",
            "guides/loom-standard-format",
          ],
        },
        {
          // Generated at build time from the package docs (sync-guides.mjs)
          // — the package files are canonical, the site copies are gitignored.
          label: "Guides & Templates",
          items: [
            "guides/connecting-harnesses",
            "guides/sensory-organ-template",
            "guides/plugins",
            "guides/avatar-pipelines",
          ],
        },
      ],
    }),
  ],
});
