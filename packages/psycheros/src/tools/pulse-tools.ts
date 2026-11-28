/**
 * Pulse Tool (Omni)
 *
 * Unified tool for creating, triggering, and deleting Pulses during
 * conversations. Replaces the previous 3 separate pulse tools with a
 * single tool using an operation discriminator.
 *
 * @module
 */

import type { ToolResult } from "../types.ts";
import type { Tool, ToolContext } from "./types.ts";
import type { PulseRow } from "../types.ts";
import {
  getDisplayTimezone,
  localDatetimeLocalToUtcIso,
} from "../pulse/timezone.ts";

// The PulseEngine instance is set at server startup. Typed narrowly here
// so this module doesn't pull a circular dependency on the engine file.
let pulseEngine: {
  registerTriggers(pulse: PulseRow): void;
  triggerPulse(
    pulseId: string,
    triggerSource:
      | "cron"
      | "webhook"
      | "filesystem"
      | "chain"
      | "manual"
      | "inactivity",
    chainDepth?: number,
    parentRunId?: string | null,
  ): unknown;
} | null = null;

/**
 * Set the PulseEngine instance. Called during server initialization.
 */
export function setPulseEngine(engine: typeof pulseEngine): void {
  pulseEngine = engine;
}

// =============================================================================
// Tool Definition
// =============================================================================

export const pulseTool: Tool = {
  definition: {
    type: "function",
    function: {
      name: "pulse",
      description:
        "Create, trigger, or delete Pulses — scheduled or triggered prompts that I execute autonomously. " +
        "Use this to schedule reminders, follow-ups, or background tasks. " +
        "All times use the user's display timezone (the same timezone shown in <t> timestamps). " +
        "For a one-shot prompt (e.g., 'remind me in 30 minutes' or 'at 3pm'), use trigger_type 'cron' with run_at set to a YYYY-MM-DDTHH:MM datetime. " +
        "For a recurring prompt (e.g., 'check every 2 hours'), use trigger_type 'cron' with interval_seconds. " +
        "Entity-created Pulses auto-delete after firing by default.",
      parameters: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            enum: ["create", "trigger", "delete"],
            description:
              "The operation to perform. 'create' to schedule a new Pulse, 'trigger' to fire one immediately, 'delete' to remove it.",
          },
          pulse_id: {
            type: "string",
            description: "For trigger/delete: the Pulse ID",
          },
          // create fields
          name: {
            type: "string",
            description:
              "For create: a short descriptive name (e.g., 'Remind about dentist appointment')",
          },
          description: {
            type: "string",
            description:
              "For create: what this Pulse does and why it was created",
          },
          prompt_text: {
            type: "string",
            description:
              "For create (required in practice): the prompt I should process when this Pulse fires. Written in first-person as instructions to myself. If I omit it, my description is used; if I omit both, the create fails.",
          },
          trigger_type: {
            type: "string",
            enum: ["cron", "inactivity", "webhook"],
            description:
              "For create: 'cron' for scheduled/recurring, 'inactivity' for after user is idle, 'webhook' for external signals.",
          },
          cron_expression: {
            type: "string",
            description:
              "For recurring schedules in the user's display timezone (e.g., '0 14 * * *' for daily at 2 PM). Converted to UTC automatically. Do NOT use for one-shot prompts — use run_at instead.",
          },
          interval_seconds: {
            type: "number",
            description:
              "For recurring prompts: run every N seconds (e.g., 3600 for every hour). Do NOT use for one-shot 'in N minutes' prompts — use run_at instead.",
          },
          run_at: {
            type: "string",
            description:
              "For one-shot prompts: a YYYY-MM-DDTHH:MM datetime in the user's display timezone (e.g., '2026-04-17T14:30' for 2:30 PM local time). Fires once at that time then auto-disables. Use this for 'remind me in 30 minutes', 'at 3pm', etc. The time is converted to UTC automatically.",
          },
          inactivity_threshold_seconds: {
            type: "number",
            description:
              "For create with inactivity: trigger after this many seconds of user inactivity",
          },
          chat_mode: {
            type: "string",
            enum: ["visible", "silent"],
            description:
              "For create: whether my response appears in chat ('visible') or runs silently ('silent'). Default: 'visible'.",
          },
          auto_delete: {
            type: "boolean",
            description:
              "For create: delete after firing successfully. Default: true for entity-created Pulses.",
          },
        },
        required: ["operation"],
      },
    },
  },

  execute: (args, ctx): Promise<ToolResult> => {
    const operation = args.operation as string;

    if (!operation) {
      return Promise.resolve({
        toolCallId: ctx.toolCallId,
        content:
          "Error: 'operation' is required. Use one of: create, trigger, delete.",
        isError: true,
      });
    }

    switch (operation) {
      case "create":
        return executeCreate(args, ctx);
      case "trigger":
        return executeTrigger(args, ctx);
      case "delete":
        return executeDelete(args, ctx);
      default:
        return Promise.resolve({
          toolCallId: ctx.toolCallId,
          content:
            `Error: Unknown operation '${operation}'. Use one of: create, trigger, delete.`,
          isError: true,
        });
    }
  },
};

// =============================================================================
// Operation Implementations
// =============================================================================

function executeCreate(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const name = args.name;
  // Schema/executor honesty: the schema
  // only marks `operation` required, and the model reliably supplies a
  // rich description instead of prompt_text — it retries the identical
  // "missing prompt_text" call because nothing tells it the
  // field was required. Derive: prompt_text ?? description ?? name.
  const promptText = (typeof args.prompt_text === "string" &&
      args.prompt_text.trim())
    ? args.prompt_text
    : (typeof args.description === "string" && args.description.trim())
    ? args.description
    : (typeof args.name === "string" && args.name.trim())
    ? args.name
    : "";
  const triggerType = args.trigger_type as string;

  if (typeof name !== "string" || !name.trim()) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content: "Error: name must be a non-empty string",
      isError: true,
    });
  }

  if (typeof promptText !== "string" || !promptText.trim()) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content: "Error: prompt_text must be a non-empty string",
      isError: true,
    });
  }

  if (!["cron", "inactivity", "webhook"].includes(triggerType)) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content: "Error: trigger_type must be 'cron', 'inactivity', or 'webhook'",
      isError: true,
    });
  }

  // Validate trigger-specific fields
  if (triggerType === "cron") {
    const hasCron = typeof args.cron_expression === "string" &&
      args.cron_expression.trim();
    const hasInterval = typeof args.interval_seconds === "number";
    const hasRunAt = typeof args.run_at === "string" && args.run_at.trim();
    if (!hasCron && !hasInterval && !hasRunAt) {
      return Promise.resolve({
        toolCallId: ctx.toolCallId,
        content:
          "Error: cron trigger requires either cron_expression, interval_seconds, or run_at",
        isError: true,
      });
    }
  }

  if (
    triggerType === "inactivity" &&
    typeof args.inactivity_threshold_seconds !== "number"
  ) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content:
        "Error: inactivity trigger requires inactivity_threshold_seconds",
      isError: true,
    });
  }

  // Cron expressions are stored as LOCAL wall-clock in the display
  // timezone; the scheduler evaluates them DST-aware. No save-time UTC
  // conversion — that froze the save-day offset and drifted on every
  // clock change.
  const tz = getDisplayTimezone();
  const cronExpression: string | null =
    typeof args.cron_expression === "string" && args.cron_expression.trim()
      ? args.cron_expression.trim()
      : null;
  let runAt: string | null = null;

  if (typeof args.run_at === "string" && args.run_at.trim()) {
    const rawRunAt = args.run_at.trim();
    // The entity provides time in the display timezone.
    // Convert using localDatetimeLocalToUtcIso (same path as the UI oneshot flow).
    if (tz) {
      runAt = localDatetimeLocalToUtcIso(rawRunAt, tz);
    } else {
      // No TZ configured — treat as UTC if it has a Z/offset, or as-is
      runAt = new Date(rawRunAt).toISOString();
    }
  }

  const pulse = ctx.db.createPulse({
    name: name.trim(),
    description: typeof args.description === "string" ? args.description : null,
    promptText: promptText.trim(),
    chatMode: (args.chat_mode === "silent" ? "silent" : "visible") as
      | "visible"
      | "silent",
    conversationId: ctx.conversationId,
    enabled: true,
    triggerType: triggerType as "cron" | "inactivity" | "webhook",
    cronExpression,
    scheduleTimezone: cronExpression ? (tz ?? null) : null,
    intervalSeconds: typeof args.interval_seconds === "number"
      ? args.interval_seconds
      : null,
    runAt,
    inactivityThresholdSeconds:
      typeof args.inactivity_threshold_seconds === "number"
        ? args.inactivity_threshold_seconds
        : null,
    source: "entity",
    autoDelete: args.auto_delete !== false,
  });

  // Register triggers with the engine so the pulse actually fires
  if (pulseEngine) {
    pulseEngine.registerTriggers(pulse);
  }

  return Promise.resolve({
    toolCallId: ctx.toolCallId,
    content: `Created Pulse "${pulse.name}" (ID: ${pulse.id}). ` +
      `Trigger: ${pulse.triggerType}, Mode: ${pulse.chatMode}, Auto-delete: ${pulse.autoDelete}.`,
    affectedRegions: ["conv-list"],
  });
}

function executeTrigger(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const pulseId = args.pulse_id;

  if (typeof pulseId !== "string" || !pulseId.trim()) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content: "Error: pulse_id must be a non-empty string",
      isError: true,
    });
  }

  const pulse = ctx.db.getPulse(pulseId);
  if (!pulse) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content: `Error: Pulse not found: ${pulseId}`,
      isError: true,
    });
  }

  if (!pulse.enabled) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content: `Error: Pulse "${pulse.name}" is disabled`,
      isError: true,
    });
  }

  if (pulseEngine) {
    pulseEngine.triggerPulse(pulseId, "manual", 0, null);
  }

  return Promise.resolve({
    toolCallId: ctx.toolCallId,
    content: `Triggered Pulse "${pulse.name}". It will execute asynchronously.`,
  });
}

function executeDelete(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const pulseId = args.pulse_id;

  if (typeof pulseId !== "string" || !pulseId.trim()) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content: "Error: pulse_id must be a non-empty string",
      isError: true,
    });
  }

  const pulse = ctx.db.getPulse(pulseId);
  if (!pulse) {
    return Promise.resolve({
      toolCallId: ctx.toolCallId,
      content: `Error: Pulse not found: ${pulseId}`,
      isError: true,
    });
  }

  ctx.db.deletePulse(pulseId);

  return Promise.resolve({
    toolCallId: ctx.toolCallId,
    content: `Deleted Pulse "${pulse.name}" (${pulseId}).`,
    affectedRegions: ["conv-list"],
  });
}
