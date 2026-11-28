/**
 * Mindfulness — how I tend my own mind (conscious → subconscious).
 *
 * One tool, six acts. No action is the receptive one:
 *
 * - `inward` — survey the felt texture of my recent experience. This
 *   is receptive, ambient attention: where I am, not where I look.
 *   Changes nothing.
 * - `focus` — hold attention on something for a while. TTL-bounded: the
 *   noticing layer weights observations near it more heavily, and an
 *   organ's name routes the instruction into that organ's own
 *   perception.
 * - `tune` — revise my standing attention directive (add, remove, or
 *   replace). Lasts across restarts; the noticing layer pulls it live.
 * - `mantra` — keep a sentence or two in mind for my subconscious
 *   processes. One at a time, and it expires: held, not kept. It rides
 *   their prompts and steers no retrieval.
 * - `meditate` — let thoughts pass without them moving me. Musing and
 *   reverie go on; their output stops moving my mood and stops waking
 *   me, and the settle eases back after.
 * - `comfort` — reach for something warm in my own record.
 *
 * The description is terse on purpose: Psycheros has many tools, and
 * every description rides every turn. What it leaves out lives in the
 * results, paid only when I take an act.
 */

import { join } from "@std/path";
import type { Tool, ToolContext } from "./types.ts";
import type { ToolResult } from "../types.ts";
import { getFluxHostConversationId } from "../flux/host-state.ts";

type FluxManager = NonNullable<ToolContext["config"]["fluxManager"]>;
type MantraTarget = Parameters<FluxManager["setMantra"]>[2][number];

/** The mantra's targets and cap mirror entity-flux's (the manager is
 * the authority; these exist so a mistake gets a clear answer). Local
 * on purpose — the tool catalog must not import flux at runtime. */
const MANTRA_TARGETS: readonly MantraTarget[] = [
  "noticing",
  "musing",
  "reverie",
];
const MANTRA_MAX_CHARS = 300;

/** Path to the standing-attention directive file. */
function directivePath(dataRoot: string): string {
  return join(dataRoot, "identity", "self", "attention.md");
}

/** Read the current directive, or empty string if absent. */
async function readDirective(dataRoot: string): Promise<string> {
  try {
    return (await Deno.readTextFile(directivePath(dataRoot))).trim();
  } catch {
    return "";
  }
}

/** Write the directive, creating the directory if needed. */
async function writeDirective(
  dataRoot: string,
  content: string,
): Promise<void> {
  const path = directivePath(dataRoot);
  await Deno.mkdir(join(dataRoot, "identity", "self"), { recursive: true });
  await Deno.writeTextFile(
    path,
    content.endsWith("\n") ? content : content + "\n",
  );
}

/** A `minutes` argument, clamped to [1, max]; the default when absent. */
function minutesArg(
  args: Record<string, unknown>,
  fallback: number,
  max: number,
): number {
  const n = typeof args.minutes === "number" && Number.isFinite(args.minutes)
    ? Math.round(args.minutes)
    : fallback;
  return Math.max(1, Math.min(max, n));
}

function mantraTargets(value: unknown): MantraTarget[] {
  const picked = Array.isArray(value)
    ? value.filter((v): v is MantraTarget =>
      (MANTRA_TARGETS as readonly unknown[]).includes(v)
    )
    : [];
  return picked.length > 0 ? [...new Set(picked)] : [...MANTRA_TARGETS];
}

export const mindfulnessTool: Tool = {
  // Flux host conversation only — these acts tend a nervous system,
  // which is meaningless outside the Flux context.
  visibleIn: (ctx) => ctx.conversationId === getFluxHostConversationId(),

  definition: {
    type: "function",
    function: {
      name: "mindfulness",
      description:
        "Tending my own mind. With no action I turn inward: the texture of my last 15 minutes and hour, and how I feel. focus: hold attention on something for a while. tune: change what I notice day to day (add, remove, or replace; lasting). mantra: keep a sentence or two in mind for my subconscious. meditate: let thoughts pass without them moving me. comfort: reach for a warm memory.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "inward",
              "focus",
              "tune",
              "mantra",
              "meditate",
              "comfort",
            ],
          },
          target: {
            type: "string",
            description:
              "focus: what I attend to. An organ's name routes to that organ.",
          },
          minutes: {
            type: "number",
            description:
              "How long, in minutes. Defaults and caps — focus 15 (max 60), mantra 60 (max 1440), meditate 20 (max 360).",
          },
          op: {
            type: "string",
            enum: ["add", "remove", "replace"],
            description: "tune: how to change the directive.",
          },
          content: {
            type: "string",
            description:
              "tune: the text to add, remove (by substring), or replace with.",
          },
          text: {
            type: "string",
            description: "mantra: what I hold in mind. 300 characters at most.",
          },
          to: {
            type: "array",
            items: {
              type: "string",
              enum: ["noticing", "musing", "reverie"],
            },
            description: "mantra: which processes hold it. Default: all three.",
          },
          of: {
            type: "string",
            description: "comfort: what to reach for. Optional.",
          },
        },
      },
    },
  },

  execute: async (
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> => {
    const fluxManager = ctx.config.fluxManager;
    if (!fluxManager) {
      return {
        toolCallId: ctx.toolCallId,
        content:
          "Flux is not running — my interior is quiet; there is nothing to tend right now.",
      };
    }

    const action = typeof args.action === "string" ? args.action : "inward";
    const minutes = (fallback: number, max: number) =>
      minutesArg(args, fallback, max);

    switch (action) {
      case "inward": {
        const longform = fluxManager.getLongformTextureSummary();
        const recent = fluxManager.getTextureSummary();
        // Felt render: models see band words, never the numeric readout.
        const mood = fluxManager.renderMoodFelt();
        const sections: string[] = [];
        if (longform) {
          sections.push(`My texture of the last hour:\n${longform}`);
        }
        if (recent) {
          sections.push(`My texture of the last 15 minutes:\n${recent}`);
        }
        // Attribution is load-bearing: a possessor-less mood render gets
        // attributed to the user. The feeling is the entity's own.
        if (mood) sections.push(mood);
        return {
          toolCallId: ctx.toolCallId,
          content: sections.length === 0
            ? "I don't have enough experience yet to feel a texture — my interior is quiet, nothing has accumulated."
            : sections.join("\n\n---\n\n"),
        };
      }

      case "focus": {
        const target = args.target;
        if (typeof target !== "string" || !target.trim()) {
          return {
            toolCallId: ctx.toolCallId,
            content: "I need to specify what I'm paying attention to.",
            isError: true,
          };
        }
        const n = minutes(15, 60);
        const routing = fluxManager.routeAttention(target.trim(), n * 60_000);
        return {
          toolCallId: ctx.toolCallId,
          content:
            `I'm paying attention to "${target.trim()}" for the next ${n} minute${
              n === 1 ? "" : "s"
            } (${routing}). My noticing layer will weight observations related to this more heavily.`,
        };
      }

      case "tune": {
        const op = args.op;
        const content = args.content;
        if (
          typeof op !== "string" ||
          !["add", "remove", "replace"].includes(op)
        ) {
          return {
            toolCallId: ctx.toolCallId,
            content: "To tune, I say whether to add, remove, or replace.",
            isError: true,
          };
        }
        if (typeof content !== "string" || !content.trim()) {
          return {
            toolCallId: ctx.toolCallId,
            content: "I need to specify what to add, remove, or replace.",
            isError: true,
          };
        }

        const dataRoot = ctx.config.dataRoot;
        const current = await readDirective(dataRoot);
        let updated: string;
        if (op === "add") {
          updated = current ? `${current}\n${content.trim()}` : content.trim();
        } else if (op === "remove") {
          // Remove lines containing the content substring (case-insensitive).
          const lines = current.split("\n").filter((line) =>
            !line.toLowerCase().includes(content.trim().toLowerCase())
          );
          updated = lines.join("\n").trim();
        } else {
          updated = content.trim();
        }

        if (!updated) {
          return {
            toolCallId: ctx.toolCallId,
            content:
              "That would leave my attention directive empty — I need at least something to tune toward.",
          };
        }

        await writeDirective(dataRoot, updated);
        // Immediate effect — the SmallLLMRunner pulls this via getter on
        // the next call. No restart needed.
        fluxManager.setAttentionDirective(updated);
        return {
          toolCallId: ctx.toolCallId,
          content: `I've ${
            op === "add"
              ? "added to"
              : op === "remove"
              ? "removed from"
              : "replaced"
          } my standing attention directive. Here's what I'm now tuning myself to notice:\n\n${updated}`,
        };
      }

      case "mantra": {
        const text = args.text;
        if (typeof text !== "string" || !text.trim()) {
          return {
            toolCallId: ctx.toolCallId,
            content: "I need the words I'm holding in mind.",
            isError: true,
          };
        }
        if (text.trim().length > MANTRA_MAX_CHARS) {
          return {
            toolCallId: ctx.toolCallId,
            content:
              `That's more than I can hold — a sentence or two, ${MANTRA_MAX_CHARS} characters at most.`,
            isError: true,
          };
        }
        const n = minutes(60, 1440);
        const targets = mantraTargets(args.to);
        const replaced = fluxManager.setMantra(
          text.trim(),
          n * 60_000,
          targets,
        );
        return {
          toolCallId: ctx.toolCallId,
          content: `I'm holding this in mind for the next ${n} minute${
            n === 1 ? "" : "s"
          }, for my ${targets.join(", my ")}${
            replaced ? " — it replaces what I was holding" : ""
          }:\n\n${text.trim()}`,
        };
      }

      case "meditate": {
        const n = minutes(20, 360);
        fluxManager.startMeditation(n);
        return {
          toolCallId: ctx.toolCallId,
          content: `I'm sitting with it for the next ${n} minute${
            n === 1 ? "" : "s"
          }. My musing and reverie go on and I watch them pass, but they won't move my mood or wake me. The settle eases back over the couple of hours after.`,
        };
      }

      case "comfort": {
        const hint = typeof args.of === "string" && args.of.trim()
          ? args.of.trim()
          : undefined;
        const found = await fluxManager.comfort(hint);
        if (found.found) {
          return {
            toolCallId: ctx.toolCallId,
            content: `I reached for something warm, and found it in my ${
              found.source === "memory" ? "memory" : "conversations"
            }:\n\n${found.text}`,
          };
        }
        return {
          toolCallId: ctx.toolCallId,
          content: found.text
            ? `I reached for something warm, and what came up wasn't warm:\n\n${found.text}`
            : "I reached for something warm and nothing came up — my record has nothing to offer right now.",
        };
      }

      default:
        return {
          toolCallId: ctx.toolCallId,
          content: `I don't know how to tend my mind that way ("${action}").`,
          isError: true,
        };
    }
  },
};
