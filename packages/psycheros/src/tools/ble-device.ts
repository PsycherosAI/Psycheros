/**
 * Bridge Device Tool
 *
 * Lets the entity send commands to devices connected through a bridge — the
 * browser's, which holds them over Bluetooth, or an app's, which reports for
 * them over its own connection. Supports sending commands, querying recent
 * data, and listing connected devices. Devices must be configured in External
 * Connections > Bridge devices with an active bridge connection.
 */

import type { ToolResult } from "../types.ts";
import type { Tool, ToolContext } from "./types.ts";
import type { BLESettings } from "../llm/ble-settings.ts";
import { getDeviceBridge } from "../server/device-bridge.ts";
import { getWearableConnectionManager } from "../wearable/mod.ts";

// =============================================================================
// Tool Definition
// =============================================================================

/**
 * The ble_device tool lets the entity communicate with devices through
 * a bridge. It keeps its name: histories and skills already call it that.
 */
export const bleDeviceTool: Tool = {
  definition: {
    type: "function",
    function: {
      name: "ble_device",
      description:
        "I send commands to connected devices through my device bridge, and " +
        "read their recent data. A device is anything a bridge reports for: " +
        "a smartwatch or sensor over Bluetooth, or one an app speaks for over " +
        "its own connection. Devices are listed under External Connections > " +
        "Bridge devices and need an active bridge connection.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["send", "query", "list"],
            description:
              '"send" to send a command to a device, "query" to read recent ' +
              'data from a device, "list" to list all connected devices.',
          },
          device: {
            type: "string",
            description: "The name or ID of the configured device. " +
              "Required for 'send' and 'query' actions.",
          },
          command: {
            type: "string",
            description:
              'The command to send to the device. Required for "send" action. ' +
              "Device-specific — for example, a Bangle.js might accept " +
              '"vibrate", "buzz", or custom JSON commands.',
          },
          params: {
            type: "object",
            description:
              "Optional parameters for the command. Passed through to the device.",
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
    const action = args.action as string;
    const bridge = getDeviceBridge();

    switch (action) {
      case "list":
        return handleList(bridge, ctx);
      case "send":
        return handleSend(args, bridge, ctx);
      case "query":
        return handleQuery(args, bridge, ctx);
      default:
        return {
          toolCallId: ctx.toolCallId,
          content:
            `Unknown action "${action}". Use "send", "query", or "list".`,
          isError: true,
        };
    }
  },
};

// =============================================================================
// Action Handlers
// =============================================================================

function handleList(
  bridge: ReturnType<typeof getDeviceBridge>,
  ctx: ToolContext,
): ToolResult {
  // Two kinds of bridge: the browser's, holding devices over Bluetooth, and
  // an app's, reporting for devices over its own connection.
  const lines = bridge.connectedDeviceList.map((d) =>
    `- ${d.name} (${d.type}, id: ${d.id})`
  );
  const heldByBrowser = new Set(bridge.connectedDeviceList.map((d) => d.id));
  const profiles =
    (ctx.config.bleSettings as BLESettings | undefined)?.devices ?? [];
  for (const id of getWearableConnectionManager().connectedDeviceIds) {
    if (heldByBrowser.has(id)) continue;
    const profile = profiles.find((p) => p.id === id);
    lines.push(
      `- ${profile?.name ?? id} (${profile?.type || "unknown"}, id: ${id})`,
    );
  }

  if (lines.length === 0) {
    return {
      toolCallId: ctx.toolCallId,
      content: "No devices are currently connected through a bridge. " +
        "A browser tab with a paired Bluetooth device, or an app reporting for one, must be connected.",
      isError: false,
    };
  }

  return {
    toolCallId: ctx.toolCallId,
    content: `Connected devices:\n${lines.join("\n")}`,
    isError: false,
  };
}

async function handleSend(
  args: Record<string, unknown>,
  bridge: ReturnType<typeof getDeviceBridge>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const deviceName = args.device;
  const command = args.command;

  if (typeof deviceName !== "string" || deviceName.trim().length === 0) {
    return {
      toolCallId: ctx.toolCallId,
      content: "Error: 'device' argument is required for 'send' action.",
      isError: true,
    };
  }

  if (typeof command !== "string" || command.trim().length === 0) {
    return {
      toolCallId: ctx.toolCallId,
      content: "Error: 'command' argument is required for 'send' action.",
      isError: true,
    };
  }

  // Look up device from settings
  const bleSettings = ctx.config.bleSettings as BLESettings | undefined;
  const device = findDevice(bleSettings, deviceName);

  if (!device) {
    const available = bleSettings?.devices.map((d) => d.name).join(", ") ??
      "(none configured)";
    return {
      toolCallId: ctx.toolCallId,
      content:
        `Device "${deviceName}" not found in settings. Configured devices: ${available}`,
      isError: true,
    };
  }

  if (!device.enabled) {
    return {
      toolCallId: ctx.toolCallId,
      content:
        `Device "${device.name}" is disabled. Enable it in External Connections > Bridge devices.`,
      isError: true,
    };
  }

  if (!bridge.isDeviceConnected(device.id)) {
    // Device not on bridge — try wearable connection manager (entity-plexus)
    const wearableMgr = getWearableConnectionManager();
    if (wearableMgr.isDeviceConnected(device.id)) {
      const sent = wearableMgr.sendCommand(device.id, command);
      if (sent) {
        console.log(
          `[BLE] ${device.name}: sent "${command}" via wearable (fire-and-forget)`,
        );
        return {
          toolCallId: ctx.toolCallId,
          content:
            `Command "${command}" sent to ${device.name} via wearable connection.`,
          isError: false,
        };
      }
    }

    return {
      toolCallId: ctx.toolCallId,
      content: `Device "${device.name}" (id: ${device.id}) is not connected. ` +
        "A browser tab with it paired over Bluetooth, or an app reporting for it, must be connected.",
      isError: true,
    };
  }

  // Send command and await response
  const params = args.params as Record<string, unknown> | undefined;
  try {
    const response = await bridge.sendCommand(device.id, command, params);

    if (response.success) {
      const dataStr = response.data
        ? ` Data: ${JSON.stringify(response.data)}`
        : "";
      console.log(
        `[BLE] ${device.name}: sent "${command}" → success${dataStr}`,
      );
      return {
        toolCallId: ctx.toolCallId,
        content:
          `Command "${command}" sent to ${device.name} successfully.${dataStr}`,
        isError: false,
      };
    } else {
      console.error(
        `[BLE] ${device.name}: sent "${command}" → failed: ${response.error}`,
      );
      return {
        toolCallId: ctx.toolCallId,
        content:
          `Command "${command}" to ${device.name} failed: ${response.error}`,
        isError: true,
      };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[BLE] ${device.name}: sent "${command}" → error: ${message}`,
    );
    return {
      toolCallId: ctx.toolCallId,
      content: `Command "${command}" to ${device.name} errored: ${message}`,
      isError: true,
    };
  }
}

function handleQuery(
  args: Record<string, unknown>,
  bridge: ReturnType<typeof getDeviceBridge>,
  ctx: ToolContext,
): ToolResult {
  const deviceName = args.device;

  if (typeof deviceName !== "string" || deviceName.trim().length === 0) {
    return {
      toolCallId: ctx.toolCallId,
      content: "Error: 'device' argument is required for 'query' action.",
      isError: true,
    };
  }

  // Look up device from settings
  const bleSettings = ctx.config.bleSettings as BLESettings | undefined;
  const device = findDevice(bleSettings, deviceName);

  if (!device) {
    return {
      toolCallId: ctx.toolCallId,
      content: `Device "${deviceName}" not found in settings.`,
      isError: true,
    };
  }

  const data = bridge.getRecentData(device.id, 20);

  if (data.length === 0) {
    return {
      toolCallId: ctx.toolCallId,
      content: `No recent data from ${device.name}.`,
      isError: false,
    };
  }

  const lines = data.map((entry) =>
    `[${new Date(entry.timestamp).toISOString()}] ${entry.type}: ${
      JSON.stringify(entry.data)
    }`
  );

  return {
    toolCallId: ctx.toolCallId,
    content: `Recent data from ${device.name} (last ${data.length} entries):\n${
      lines.join("\n")
    }`,
    isError: false,
  };
}

// =============================================================================
// Helpers
// =============================================================================

/**
 * Find a BLE device by name or ID (case-insensitive).
 */
function findDevice(
  bleSettings: BLESettings | undefined,
  nameOrId: string,
): (BLESettings["devices"])[number] | undefined {
  if (!bleSettings?.devices) return undefined;
  const lower = nameOrId.trim().toLowerCase();
  return bleSettings.devices.find(
    (d) => d.name.toLowerCase() === lower || d.id.toLowerCase() === lower,
  );
}
