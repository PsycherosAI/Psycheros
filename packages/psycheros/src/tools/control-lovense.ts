/**
 * Lovense Device Control Tool
 *
 * Allows the entity to control Lovense devices through the local Lovense Connect
 * app bridge. Supports state-based control — setting speeds and patterns that
 * persist between responses rather than requiring real-time individual commands.
 *
 * The Lovense API natively supports fire-and-forget patterns: send a sequence of
 * intensity steps once, and the toy executes the entire sequence locally with
 * no further network communication. This makes the toy itself the state machine.
 *
 * PARKED: Lovense also publishes a Toy Events API (WebSocket, real-time
 * toy-side state — additions/removals and sensor events). It's a different
 * creature from control; the natural Psycheros home is a Flux Sensory Organ
 * (the entity FEELING the toy), not this tool. Don't bolt it on here.
 */

import type { ToolResult } from "../types.ts";
import type { Tool, ToolContext } from "./types.ts";
import type { LovenseSettings } from "../llm/lovense-settings.ts";

// =============================================================================
// Lovense API Types
// =============================================================================

/** A toy discovered via the Lovense Connect API. */
interface LovenseToy {
  /** Unique toy identifier */
  id: string;
  /** Device name (e.g. "max", "nora", "solace") */
  name: string;
  /** Battery level 0-100 */
  battery: number;
  /** Whether the toy is currently active/connected */
  status: boolean;
  /** User-assigned nickname (may be empty) */
  nickname: string;
  /** Function keys the toy supports (e.g. ["vibrate", "thrusting"]), when reported */
  functions?: string[];
}

/**
 * Wire shape of one toy in the Lovense Connect GetToys payload — shared by
 * every parse site (the tool's discover, the device status cache, and the
 * status/test routes).
 */
export interface LovenseToyWire {
  id: string;
  // iOS Lovense Connect returns a number; Android/desktop return a string.
  status: string | number;
  name: string;
  battery: number;
  nickName: string;
  // Newer Lovense Connect builds report supported functions.
  fullFunctionNames?: string[];
  shortFunctionNames?: string[];
}

/**
 * A controllable toy function: how it is spelled in Function commands, its
 * letter in Pattern rules, and its intensity ceiling. Intensity is 0-20 for
 * most functions; pump and depth stop at 3; stroke is a 0-100 RANGE.
 */
interface LovenseFunction {
  /** Action name in Function commands (e.g. "Vibrate:12", "Thrusting:8") */
  action: string;
  /** Rule letter in Pattern commands — empty = not pattern-addressable
   * (per-motor channels, stroke ranges). */
  patternLetter: string;
  /** Maximum intensity (minimum is always 0) */
  max: number;
  /** True for stroke — the value is a "lo-hi" range, not one intensity. */
  isRange?: boolean;
}

const LOVENSE_FUNCTIONS: Record<string, LovenseFunction> = {
  vibrate: { action: "Vibrate", patternLetter: "v", max: 20 },
  // Per-motor channels for multi-motor toys (Dolce, Edge, Lapis, Gemini) —
  // Function commands only; patterns address the whole function.
  vibrate1: { action: "Vibrate1", patternLetter: "", max: 20 },
  vibrate2: { action: "Vibrate2", patternLetter: "", max: 20 },
  vibrate3: { action: "Vibrate3", patternLetter: "", max: 20 },
  thrusting: { action: "Thrusting", patternLetter: "t", max: 20 },
  rotate: { action: "Rotate", patternLetter: "r", max: 20 },
  pump: { action: "Pump", patternLetter: "p", max: 3 },
  fingering: { action: "Fingering", patternLetter: "f", max: 20 },
  suction: { action: "Suction", patternLetter: "s", max: 20 },
  depth: { action: "Depth", patternLetter: "d", max: 3 },
  oscillate: { action: "Oscillate", patternLetter: "o", max: 20 },
  // Stroke RANGE for stroking machines (Solace Pro family): a "lo-hi"
  // pair 0-100, must ride with thrusting (min spread 20 per Lovense docs).
  stroke: { action: "Stroke", patternLetter: "", max: 100, isRange: true },
};

/** Map a pattern-rule letter back to its function key. */
const PATTERN_LETTER_TO_FUNCTION: Record<string, string> = Object.fromEntries(
  Object.entries(LOVENSE_FUNCTIONS)
    .filter(([, fn]) => fn.patternLetter)
    .map(([key, fn]) => [fn.patternLetter, key]),
);

/** One function's intensity for a Function command — a number, or a
 * "lo-hi" range string for stroke. */
export type LovenseSpeedValue = number | string;

/** Validated, wire-ready function settings. */
export interface LovenseSpeedEntry {
  /** Registry key (e.g. "vibrate", "oscillate", "stroke") */
  fn: string;
  /** The function spec from LOVENSE_FUNCTIONS. */
  spec: LovenseFunction;
  /** Numeric intensity, or [lo, hi] for range functions. */
  value: number | [number, number];
}

/**
 * Validate + normalize requested function settings into wire-ready
 * entries. Throws Error with a model-friendly message on bad input:
 * unknown function, out-of-range intensity, malformed stroke range, or a
 * stroke range without a thrusting co-command (Lovense ignores stroke
 * unless thrusting rides along, with a minimum spread of 20).
 */
export function validateSpeeds(
  requested: Record<string, LovenseSpeedValue>,
): LovenseSpeedEntry[] {
  const entries: LovenseSpeedEntry[] = [];
  for (const [key, raw] of Object.entries(requested)) {
    const fn = LOVENSE_FUNCTIONS[key];
    if (!fn) {
      throw new Error(
        `Unknown function: "${key}". Must be one of: ${
          Object.keys(LOVENSE_FUNCTIONS).join(", ")
        }.`,
      );
    }
    if (fn.isRange) {
      // Range functions take "lo-hi" strings.
      const m = typeof raw === "string"
        ? raw.match(/^(\d+)\s*-\s*(\d+)$/)
        : null;
      if (!m) {
        throw new Error(
          `${key} takes a "lo-hi" range string (e.g. "0-40"), 0-${fn.max}.`,
        );
      }
      const lo = Number(m[1]), hi = Number(m[2]);
      if (lo > hi || lo < 0 || hi > fn.max) {
        throw new Error(
          `Invalid ${key} range "${raw}": lo ≤ hi, both 0-${fn.max}.`,
        );
      }
      entries.push({ fn: key, spec: fn, value: [lo, hi] });
    } else {
      const n = typeof raw === "string" ? Number(raw) : raw;
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > fn.max) {
        throw new Error(
          `${key} intensity must be 0-${fn.max} (got ${JSON.stringify(raw)}).`,
        );
      }
      entries.push({ fn: key, spec: fn, value: Math.round(n) });
    }
  }
  // Stroke is a range modifier for thrusting — Lovense ignores it alone.
  const hasStroke = entries.some((e) => e.fn === "stroke");
  const hasThrust = entries.some((e) => e.fn === "thrusting");
  if (hasStroke && !hasThrust) {
    throw new Error(
      'stroke is a thrusting range modifier — include thrusting too (e.g. {"thrusting": 10, "stroke": "0-40"}).',
    );
  }
  if (hasStroke && hasThrust) {
    const stroke = entries.find((e) => e.fn === "stroke")!.value as [
      number,
      number,
    ];
    if (stroke[1] - stroke[0] < 20) {
      throw new Error(
        `stroke range needs a spread of at least 20 (docs: smaller spreads are ignored) — got ${
          stroke[0]
        }-${stroke[1]}.`,
      );
    }
  }
  return entries;
}

/** Build the comma-combined Function action string (e.g.
 * "Vibrate:8,Oscillate:5"). */
export function buildFunctionAction(entries: LovenseSpeedEntry[]): string {
  return entries.map((e) =>
    e.spec.action + ":" +
    (Array.isArray(e.value) ? `${e.value[0]}-${e.value[1]}` : e.value)
  ).join(",");
}

/** Human summary of validated entries for result messages, in the
 * entity's own function vocabulary. */
export function describeSpeeds(entries: LovenseSpeedEntry[]): string {
  return entries.map((e) =>
    Array.isArray(e.value)
      ? `${e.fn} ${e.value[0]}-${e.value[1]}/${e.spec.max}`
      : `${e.fn} ${e.value}/${e.spec.max}`
  ).join(" + ");
}

/**
 * Normalize the function names a toy reports (full names preferred, pattern
 * letters as fallback) to the keys of LOVENSE_FUNCTIONS.
 */
export function normalizeToyFunctions(
  full?: string[],
  short?: string[],
): string[] | undefined {
  if (full && full.length > 0) return full.map((f) => f.toLowerCase());
  if (short && short.length > 0) {
    return short.map((l) => PATTERN_LETTER_TO_FUNCTION[l] ?? l);
  }
  return undefined;
}

/** Response from the Lovense GetToys command. */
interface GetToysResponse {
  code: number;
  data?: {
    toys: string; // JSON-encoded string of toys map
    platform: string;
    appType: string;
  };
  type?: string;
}

/** Response from Lovense command API calls. */
interface LovenseCommandResponse {
  code: number;
  type?: string;
  error?: string;
}

// =============================================================================
// Lovense API Client
// =============================================================================

/**
 * Create a Lovense API client from settings.
 *
 * The client communicates with the Lovense Connect app over HTTPS via the
 * `*.lovense.club` domain, which provides valid TLS certificates.
 */
function createLovenseClient(settings: LovenseSettings) {
  const { domain, port, secure } = settings.connection;

  if (!domain) {
    return null;
  }

  const baseUrl = `${secure ? "https" : "http"}://${domain}:${port}`;

  async function sendCommand(
    command: Record<string, unknown>,
  ): Promise<LovenseCommandResponse> {
    const resp = await fetch(`${baseUrl}/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(5000),
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${resp.statusText}`);
    }

    return await resp.json() as LovenseCommandResponse;
  }

  return {
    baseUrl,

    async discover(): Promise<{ toys: LovenseToy[]; error?: string }> {
      try {
        const resp = await fetch(`${baseUrl}/command`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command: "GetToys" }),
          signal: AbortSignal.timeout(5000),
        });

        if (!resp.ok) {
          return { toys: [], error: `HTTP ${resp.status}: ${resp.statusText}` };
        }

        const data = await resp.json() as GetToysResponse;

        if (data.code !== 200 || !data.data?.toys) {
          return { toys: [], error: `API error: code ${data.code}` };
        }

        const toysMap = JSON.parse(data.data.toys) as Record<
          string,
          LovenseToyWire
        >;

        const toys: LovenseToy[] = Object.values(toysMap).map((t) => ({
          id: t.id,
          name: t.name,
          battery: t.battery,
          status: String(t.status) === "1",
          nickname: t.nickName || "",
          functions: normalizeToyFunctions(
            t.fullFunctionNames,
            t.shortFunctionNames,
          ),
        }));

        return { toys };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { toys: [], error: msg };
      }
    },

    async setSpeed(
      toyId: string | string[] | undefined,
      entries: LovenseSpeedEntry[],
      timeSec: number = 0,
      loopRunningSec?: number,
      loopPauseSec?: number,
      stopPrevious: boolean = true,
    ): Promise<{ success: boolean; message: string }> {
      try {
        const command: Record<string, unknown> = {
          command: "Function",
          action: buildFunctionAction(entries),
          timeSec,
          apiVer: 1,
        };
        if (toyId) command.toy = toyId;
        if (!stopPrevious) command.stopPrevious = 0;
        if (loopRunningSec) command.loopRunningSec = loopRunningSec;
        if (loopPauseSec) command.loopPauseSec = loopPauseSec;

        const result = await sendCommand(command);

        if (result.code === 200) {
          const duration = timeSec === 0 ? "indefinitely" : `for ${timeSec}s`;
          return {
            success: true,
            message: `${describeSpeeds(entries)}, running ${duration}`,
          };
        }

        return { success: false, message: `API error: code ${result.code}` };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { success: false, message: `Connection failed: ${msg}` };
      }
    },

    async setPattern(
      toyId: string | string[] | undefined,
      fn: LovenseFunction,
      strengths: string,
      stepMs: number,
      timeSec: number,
      stopPrevious: boolean = true,
    ): Promise<{ success: boolean; message: string }> {
      try {
        const steps = strengths.split(";").map((s) => s.trim());
        if (steps.length > 50) {
          return {
            success: false,
            message: "Pattern can have at most 50 steps",
          };
        }

        // Validate all values are numbers within the function's range
        for (const step of steps) {
          const n = Number(step);
          if (isNaN(n) || n < 0 || n > fn.max) {
            return {
              success: false,
              message:
                `Invalid strength value: "${step}". Must be 0-${fn.max} for ${fn.action.toLowerCase()}.`,
            };
          }
        }

        const clampedMs = Math.max(100, stepMs);
        const command: Record<string, unknown> = {
          command: "Pattern",
          rule: `V:1;F:${fn.patternLetter};S:${clampedMs}#`,
          strength: strengths,
          timeSec,
          apiVer: 1,
        };
        if (toyId) command.toy = toyId;
        if (!stopPrevious) command.stopPrevious = 0;

        const result = await sendCommand(command);

        if (result.code === 200) {
          const duration = timeSec === 0
            ? "indefinitely (looping)"
            : `for ${timeSec}s`;
          return {
            success: true,
            message:
              `Pattern set: ${steps.length} steps at ${clampedMs}ms each, running ${duration}`,
          };
        }

        return { success: false, message: `API error: code ${result.code}` };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { success: false, message: `Connection failed: ${msg}` };
      }
    },

    async setPreset(
      toyId: string | string[] | undefined,
      name: string,
      timeSec: number,
      stopPrevious: boolean = true,
    ): Promise<{ success: boolean; message: string }> {
      try {
        const command: Record<string, unknown> = {
          command: "Preset",
          name,
          timeSec,
          apiVer: 1,
        };
        if (toyId) command.toy = toyId;
        if (!stopPrevious) command.stopPrevious = 0;

        const result = await sendCommand(command);

        if (result.code === 200) {
          const duration = timeSec === 0 ? "indefinitely" : `for ${timeSec}s`;
          return {
            success: true,
            message: `Preset "${name}" activated, running ${duration}`,
          };
        }

        return { success: false, message: `API error: code ${result.code}` };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { success: false, message: `Connection failed: ${msg}` };
      }
    },

    async stop(
      toyId?: string | string[],
    ): Promise<{ success: boolean; message: string }> {
      try {
        const command: Record<string, unknown> = {
          command: "Function",
          action: "Stop",
          timeSec: 0,
          apiVer: 1,
        };
        if (toyId) command.toy = toyId;

        const result = await sendCommand(command);

        if (result.code === 200) {
          return { success: true, message: "Stopped" };
        }

        return { success: false, message: `API error: code ${result.code}` };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { success: false, message: `Connection failed: ${msg}` };
      }
    },
  };
}

// =============================================================================
// Tool Definition
// =============================================================================

/**
 * The control_lovense tool lets the entity control Lovense devices via the
 * local Lovense Connect app. Supports state-based patterns that persist
 * between entity responses.
 */
export const controlLovenseTool: Tool = {
  definition: {
    type: "function",
    function: {
      name: "control_lovense",
      description: [
        "I use this to control Lovense devices through the local Lovense Connect app.",
        "I set speeds and patterns that persist between my responses — the toy continues",
        "executing whatever I last commanded while I compose my next message.",
        "",
        "KEY CONCEPT — State-based control: The Lovense API supports fire-and-forget",
        "patterns. When I send a Pattern with time_seconds: 0, the toy loops the",
        "intensity sequence indefinitely until I send a new command or stop. I am designing",
        "landscapes of sensation, not poking at individual moments.",
        "",
        "Actions:",
        "- discover: List connected toys (names, IDs, battery, functions). Useful when I need a toy's ID for the toy parameter or several toys are connected.",
        "- set_speed: Constant intensity for one function (function + speed) or SEVERAL at once (speeds). Use loop_seconds/loop_pause for rhythmic cycling (e.g., run 5s, pause 3s). time_seconds 0 = indefinite.",
        '  Example one function: function "oscillate", speed 8, time_seconds 0.',
        '  Example combined (a toy with two motors running together): speeds {"vibrate": 8, "oscillate": 5} — one command, both functions.',
        "- set_pattern: Multi-step intensity sequence (up to 50 steps) for one function. The star action for creating rich temporal experiences.",
        '  Example edge pattern: strengths "2;2;2;2;18;18;18;18;2;2;2;2", step_ms 1000, time_seconds 0',
        '  Example slow ramp: strengths "1;2;3;5;7;9;12;14;16;18;20", step_ms 2000, time_seconds 0',
        "- set_preset: Built-in Lovense patterns (pulse, wave, fireworks, earthquake). Good for variety.",
        "- stop: Immediately stop all toy motion.",
        "",
        'Functions: "vibrate" (default), "vibrate1"/"vibrate2"/"vibrate3" (individual motors on multi-motor toys), "thrusting", "oscillate", "rotate", "pump", "fingering", "suction", "depth", "stroke" (a "lo-hi" range like "0-40" that must ride with thrusting).',
        "Intensity is 0-20 for most functions, 0-3 for pump and depth, 0-100 ranges for stroke. 0 = stopped.",
        "The toy parameter takes ONE toy ID or an ARRAY of IDs — several toys answer the same command in a single call. Omitted = all connected toys.",
        "When a Lovense toy is connected, my situational awareness already shows its name, battery, and supported functions — I do not need discover before acting, and I should match the functions each toy actually reports.",
      ].join("\n"),
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "discover",
              "set_speed",
              "set_pattern",
              "set_preset",
              "stop",
            ],
            description: "The operation to perform.",
          },
          function: {
            type: "string",
            enum: [
              "vibrate",
              "vibrate1",
              "vibrate2",
              "vibrate3",
              "thrusting",
              "oscillate",
              "rotate",
              "pump",
              "fingering",
              "suction",
              "depth",
              "stroke",
            ],
            description:
              'Which function set_speed/set_pattern controls: "vibrate" (default), "vibrate1"/"vibrate2"/"vibrate3" (individual motors on multi-motor toys), "thrusting", "oscillate", "rotate", "pump", "fingering", "suction", "depth", "stroke". Match what the toy supports — its functions are listed in my situational awareness while connected.',
          },
          speed: {
            type: "number",
            minimum: 0,
            maximum: 100,
            description:
              "Intensity for set_speed with a single function: 0-20 for most functions, 0-3 for pump and depth. 0 = stopped. For several functions at once use `speeds` instead.",
          },
          speeds: {
            type: "object",
            description:
              'Combined intensities for set_speed — several functions in ONE command (both motors of a two-function toy run simultaneously). Keys are function names, values are intensities; stroke takes a "lo-hi" range string. Example: {"vibrate": 8, "oscillate": 5}. Wins over function/speed when present.',
            additionalProperties: { type: ["number", "string"] },
          },
          time_seconds: {
            type: "number",
            description:
              "Total duration in seconds. 0 = run indefinitely (loops until stopped). Used with set_speed, set_pattern, set_preset.",
          },
          loop_seconds: {
            type: "number",
            description:
              "Running time per loop cycle in seconds, for set_speed. E.g., 5 = run for 5s then pause.",
          },
          loop_pause: {
            type: "number",
            description:
              "Pause time between loop cycles in seconds, for set_speed. E.g., 3 = pause 3s before next cycle.",
          },
          strengths: {
            type: "string",
            description:
              'Semicolon-separated intensity values for set_pattern (0-20 each; pump and depth 0-3). Up to 50 steps. Example: "3;6;9;12;15;18;20"',
          },
          step_ms: {
            type: "number",
            description:
              "Milliseconds per intensity step for set_pattern. Minimum 100, default 1000.",
          },
          preset: {
            type: "string",
            enum: ["pulse", "wave", "fireworks", "earthquake"],
            description:
              "Built-in preset pattern name. Only used with set_preset.",
          },
          toy: {
            anyOf: [
              { type: "string", description: "One toy ID." },
              {
                type: "array",
                items: { type: "string" },
                description: "Several toy IDs — all answer this one call.",
              },
            ],
            description:
              "Optional toy ID (or array of IDs) to target. If omitted, the command applies to all connected toys.",
          },
          stop_previous: {
            type: "boolean",
            description:
              "Whether to stop the previous command before executing this one. Default true.",
          },
        },
        required: ["action"],
      },
    },
  },

  execute: async (
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> => {
    const settings = ctx.config.lovenseSettings as LovenseSettings | undefined;

    if (!settings?.enabled || !settings.connection.domain) {
      return {
        toolCallId: ctx.toolCallId,
        content:
          "Lovense integration is not configured. The user needs to set it up in External Connections > Lovense settings.",
        isError: false,
      };
    }

    const action = args.action as string;

    if (
      !action ||
      !["discover", "set_speed", "set_pattern", "set_preset", "stop"].includes(
        action,
      )
    ) {
      return {
        toolCallId: ctx.toolCallId,
        content:
          `Invalid action: "${action}". Must be one of: discover, set_speed, set_pattern, set_preset, stop.`,
        isError: true,
      };
    }

    const client = createLovenseClient(settings);

    if (!client) {
      return {
        toolCallId: ctx.toolCallId,
        content: "Lovense connection not configured. Missing domain address.",
        isError: true,
      };
    }

    // toy: one ID or an array — the Lovense API accepts both (7.71.0+).
    const toyId = typeof args.toy === "string"
      ? args.toy
      : Array.isArray(args.toy) && args.toy.every((t) => typeof t === "string")
      ? args.toy as string[]
      : undefined;
    const stopPrevious = args.stop_previous !== false;

    // Models may capitalize ("Thrusting"); normalize to the registry keys.
    const fnName = typeof args.function === "string"
      ? args.function.toLowerCase()
      : "vibrate";
    const fn = LOVENSE_FUNCTIONS[fnName];
    if (!fn) {
      return {
        toolCallId: ctx.toolCallId,
        content: `Unknown function: "${args.function}". Must be one of: ${
          Object.keys(LOVENSE_FUNCTIONS).join(", ")
        }.`,
        isError: true,
      };
    }

    switch (action) {
      case "discover": {
        const { toys, error } = await client.discover();
        if (error) {
          console.error(`[Lovense] discover failed: ${error}`);
          return {
            toolCallId: ctx.toolCallId,
            content:
              `Could not reach Lovense Connect at ${settings.connection.domain}:${settings.connection.port}. Is the Lovense Connect app running? Error: ${error}`,
            isError: true,
          };
        }
        if (toys.length === 0) {
          return {
            toolCallId: ctx.toolCallId,
            content:
              "No Lovense toys connected. Ensure the toy is powered on and within Bluetooth range of the Lovense Connect app.",
            isError: false,
          };
        }
        const lines = toys.map((t) => {
          const label = t.nickname || t.name;
          const status = t.status ? "connected" : "disconnected";
          const fns = t.functions?.length
            ? `, functions: ${t.functions.join(", ")}`
            : "";
          return `- ${label} (ID: ${t.id}, battery: ${t.battery}%, ${status}${fns})`;
        });
        console.log(`[Lovense] discovered ${toys.length} toy(s)`);
        return {
          toolCallId: ctx.toolCallId,
          content: `Connected toys (${toys.length}):\n${lines.join("\n")}`,
          isError: false,
        };
      }

      case "set_speed": {
        // Combined speeds object wins over function/speed; single-function
        // callers keep the old shape. Both funnel through validateSpeeds,
        // which normalizes, range-checks, and enforces stroke's
        // must-ride-with-thrusting rule.
        let requested: Record<string, LovenseSpeedValue>;
        if (
          args.speeds && typeof args.speeds === "object" &&
          !Array.isArray(args.speeds) &&
          Object.keys(args.speeds as Record<string, unknown>).length > 0
        ) {
          requested = Object.fromEntries(
            Object.entries(args.speeds as Record<string, unknown>)
              .map(([k, v]) => [
                k.toLowerCase(),
                v as LovenseSpeedValue,
              ]),
          );
        } else {
          // Coerce numeric strings: the model can send speed as a string
          // and retry the identical failing call — meet the model where it
          // is, keep the range gate.
          const speedArg = typeof args.speed === "string"
            ? Number(args.speed)
            : args.speed;
          const speed = typeof speedArg === "number" &&
              Number.isFinite(speedArg)
            ? speedArg
            : undefined;
          if (speed === undefined) {
            return {
              toolCallId: ctx.toolCallId,
              content:
                `Speed must be a number between 0 and ${fn.max} for ${fnName}.`,
              isError: true,
            };
          }
          requested = { [fnName]: speed };
        }
        let entries: LovenseSpeedEntry[];
        try {
          entries = validateSpeeds(requested);
        } catch (err) {
          return {
            toolCallId: ctx.toolCallId,
            content: err instanceof Error ? err.message : String(err),
            isError: true,
          };
        }
        const timeSec = typeof args.time_seconds === "number"
          ? args.time_seconds
          : 0;
        const loopSec = typeof args.loop_seconds === "number"
          ? args.loop_seconds
          : undefined;
        const loopPause = typeof args.loop_pause === "number"
          ? args.loop_pause
          : undefined;

        const result = await client.setSpeed(
          toyId,
          entries,
          timeSec,
          loopSec,
          loopPause,
          stopPrevious,
        );
        console.log(
          `[Lovense] set_speed ${
            buildFunctionAction(entries)
          } → ${result.message}`,
        );
        return {
          toolCallId: ctx.toolCallId,
          content: result.message,
          isError: !result.success,
        };
      }

      case "set_pattern": {
        const strengths = typeof args.strengths === "string"
          ? args.strengths
          : undefined;
        if (!strengths) {
          return {
            toolCallId: ctx.toolCallId,
            content:
              "The 'strengths' parameter is required for set_pattern. Provide semicolon-separated intensity values (0-20).",
            isError: true,
          };
        }
        // Channels (vibrate1-3) and stroke ranges aren't pattern-addressable —
        // patterns speak the whole function only.
        if (!fn.patternLetter) {
          return {
            toolCallId: ctx.toolCallId,
            content:
              `"${fnName}" can't be patterned — use set_speed for it (patterns address whole functions like "vibrate" or "oscillate").`,
            isError: true,
          };
        }
        const stepMs = typeof args.step_ms === "number" ? args.step_ms : 1000;
        const timeSec = typeof args.time_seconds === "number"
          ? args.time_seconds
          : 0;

        const result = await client.setPattern(
          toyId,
          fn,
          strengths,
          stepMs,
          timeSec,
          stopPrevious,
        );
        console.log(`[Lovense] set_pattern → ${result.message}`);
        return {
          toolCallId: ctx.toolCallId,
          content: result.message,
          isError: !result.success,
        };
      }

      case "set_preset": {
        const preset = typeof args.preset === "string"
          ? args.preset
          : undefined;
        if (
          !preset ||
          !["pulse", "wave", "fireworks", "earthquake"].includes(preset)
        ) {
          return {
            toolCallId: ctx.toolCallId,
            content:
              "The 'preset' parameter is required for set_preset. Must be one of: pulse, wave, fireworks, earthquake.",
            isError: true,
          };
        }
        const timeSec = typeof args.time_seconds === "number"
          ? args.time_seconds
          : 0;

        const result = await client.setPreset(
          toyId,
          preset,
          timeSec,
          stopPrevious,
        );
        console.log(`[Lovense] set_preset "${preset}" → ${result.message}`);
        return {
          toolCallId: ctx.toolCallId,
          content: result.message,
          isError: !result.success,
        };
      }

      case "stop": {
        const result = await client.stop(toyId);
        console.log(`[Lovense] stop → ${result.message}`);
        return {
          toolCallId: ctx.toolCallId,
          content: result.message,
          isError: !result.success,
        };
      }

      default: {
        return {
          toolCallId: ctx.toolCallId,
          content: `Unknown action: ${action}`,
          isError: true,
        };
      }
    }
  },
};
