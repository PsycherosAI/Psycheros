/**
 * MCP Server → Tool bridge
 *
 * Builds Psycheros Tool objects for a connected server's opted-in tools
 * (namespaced mcp_<server>_<tool>) plus the global gateway tools
 * (mcp_resources, mcp_prompts). Registered into the live ToolRegistry
 * the way custom tools are — connect/toggle changes apply next turn
 * without a restart. Tool toggles live in mcp-servers.json (per-tool
 * opt-in, owner's ruling 2026-11-20), NOT in Tools-settings overrides.
 */

import type { ToolResult } from "../types.ts";
import type { Tool, ToolContext } from "../tools/types.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { getMcpServerManager } from "./manager.ts";
import { mcpToolWireName } from "./settings.ts";

function textResult(
  ctx: ToolContext,
  content: string,
  isError = false,
): ToolResult {
  return { toolCallId: ctx.toolCallId, content, isError };
}

/** Build every tool the manager's cached discovery warrants. The lists
 *  are the last successful ones, so a session that died keeps its tools
 *  offered — the call opens a fresh session — and tools never appear or
 *  vanish mid-conversation over a dropped connection. */
export function buildMcpTools(
  manager: ReturnType<typeof getMcpServerManager> = getMcpServerManager(),
): Tool[] {
  const tools: Tool[] = [];

  for (const cfg of manager.enabledConfigs()) {
    const conn = manager.states().find((s) => s.id === cfg.id);
    for (const info of conn?.tools ?? []) {
      if (cfg.tools[info.name] !== true) continue; // per-tool opt-in
      const wireName = mcpToolWireName(cfg.id, info.name);
      const serverLabel = cfg.name || cfg.id;
      const description =
        `[${serverLabel} — external MCP server] ${
          (info.description ?? "").trim()
        }` +
        ` I call this to use ${serverLabel}.`;
      const tool: Tool = {
        definition: {
          type: "function",
          function: {
            name: wireName,
            description,
            parameters: (info.inputSchema ?? { type: "object" }) as Record<
              string,
              unknown
            >,
          },
        },
        execute: async (
          args: Record<string, unknown>,
          ctx: ToolContext,
        ): Promise<ToolResult> => {
          const out = await manager.callTool(cfg.id, info.name, args);
          return textResult(ctx, out);
        },
      };
      tools.push(tool);
    }
  }

  if (manager.hasDiscoveredServer()) {
    tools.push(
      {
        definition: {
          type: "function",
          function: {
            name: "mcp_resources",
            description:
              "I use this to browse and read RESOURCES exposed by connected external MCP servers — documents, files, and other addressable content a server offers beyond its tools.",
            parameters: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: ["list", "read"],
                  description:
                    "list = what resources exist (optionally filtered by server); read = fetch one resource's content.",
                },
                server: {
                  type: "string",
                  description:
                    "Server id — required for read; optional for list (omitted = every connected server).",
                },
                uri: {
                  type: "string",
                  description:
                    "The resource URI to read (from a previous list).",
                },
              },
              required: ["action"],
            },
          },
        },
        execute: async (args, ctx) => {
          const action = args.action as string;
          const serverId = args.server as string | undefined;
          if (action === "list") {
            const targets = serverId
              ? [serverId]
              : manager.enabledConfigs().map((c) => c.id);
            const lines: string[] = [];
            for (const id of targets) {
              const r = await manager.listResources(id);
              if ("error" in r) {
                lines.push(`- ${id}: ${r.error}`);
                continue;
              }
              if (r.length === 0) {
                lines.push(`- ${id}: no resources`);
              } else {
                for (const res of r) {
                  lines.push(
                    `- ${id} — ${res.name} (${res.uri})${
                      res.description ? `: ${res.description}` : ""
                    }`,
                  );
                }
              }
            }
            return textResult(ctx, lines.join("\n") || "No servers.");
          }
          if (!serverId || typeof args.uri !== "string") {
            return textResult(
              ctx,
              "Reading a resource needs both `server` and `uri` (list first).",
              true,
            );
          }
          return textResult(
            ctx,
            await manager.readResource(serverId, args.uri),
          );
        },
      },
      {
        definition: {
          type: "function",
          function: {
            name: "mcp_prompts",
            description:
              "I use this to browse and run PROMPTS exposed by connected external MCP servers — server-authored templates I can render with arguments (guided workflows, structured formats, scene briefs).",
            parameters: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: ["list", "run"],
                  description:
                    "list = what prompts exist; run = render one with arguments.",
                },
                server: {
                  type: "string",
                  description: "Server id.",
                },
                name: {
                  type: "string",
                  description: "Prompt name (from a previous list).",
                },
                arguments: {
                  type: "object",
                  description: "Values for the prompt's declared arguments.",
                  additionalProperties: { type: "string" },
                },
              },
              required: ["action", "server"],
            },
          },
        },
        execute: async (args, ctx) => {
          const action = args.action as string;
          const serverId = args.server as string | undefined;
          if (!serverId) {
            return textResult(ctx, "`server` is required.", true);
          }
          if (action === "list") {
            const r = await manager.listPrompts(serverId);
            if ("error" in r) return textResult(ctx, r.error, true);
            if (r.length === 0) return textResult(ctx, "No prompts.");
            const lines = r.map((p) => {
              const argList = (p.arguments ?? [])
                .map((a) => `${a.name}${a.required ? "" : "?"}`)
                .join(", ");
              return `- ${p.name}${argList ? ` (${argList})` : ""}${
                p.description ? `: ${p.description}` : ""
              }`;
            });
            return textResult(ctx, lines.join("\n"));
          }
          if (typeof args.name !== "string") {
            return textResult(
              ctx,
              "Running a prompt needs `name` (list first).",
              true,
            );
          }
          const promptArgs = (args.arguments ?? {}) as Record<string, string>;
          return textResult(
            ctx,
            await manager.runPrompt(serverId, args.name, promptArgs),
          );
        },
      },
    );
  }

  return tools;
}

/** Re-sync the registry: register tools not present, unregister ones no
 * longer warranted (server disabled, tool toggled off, gateway gone). */
export function syncMcpTools(
  registry: ToolRegistry,
  manager: ReturnType<typeof getMcpServerManager> = getMcpServerManager(),
): void {
  const wanted = new Map(
    buildMcpTools(manager).map((t) => [
      t.definition.function.name,
      t as Tool,
    ]),
  );
  // Unregister stale MCP-owned tools first.
  for (const name of registry.listToolNames()) {
    if (name.startsWith("mcp_") && !wanted.has(name)) {
      registry.unregister(name);
    }
  }
  for (const tool of wanted.values()) {
    registry.register(tool, { allowReplace: true });
  }
  if (wanted.size > 0) {
    console.log(`[MCP:servers] ${wanted.size} tool(s) registered`);
  }
}
