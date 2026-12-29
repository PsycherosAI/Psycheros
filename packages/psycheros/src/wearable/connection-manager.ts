/**
 * Wearable Connection Manager
 *
 * Manages WebSocket connections from entity-plexus (Android app) clients.
 * Ingests sensor readings into the WearableDataCache and exposes a
 * sendCommand() method for routing commands from tools back to the app.
 *
 * Stream discovery: when a device sends data, any new stream types are
 * auto-registered in the BLE device profile. The app can also send a
 * "capabilities" message to pre-declare streams, and a device with no profile
 * yet is added from it. Both paths persist to BLE settings so config survives
 * device disconnects — one write at a time, because each saves the whole file.
 *
 * Keepalive: every client is pinged on an interval. Deno's WebSocket cannot
 * send a protocol-level ping, so the ping is a small message; its purpose is
 * that nothing between the bridge and the daemon sees a quiet socket.
 *
 * Messages this class does not read: anything that is neither a reading nor a
 * capability goes to the listeners registered with onMessage — a plugin's own
 * protocol with its bridge.
 */

import type {
  StreamReading,
  WearableCapabilities,
  WearableCommand,
} from "./types.ts";
import { isReading, isStreamId, oneLine } from "./reading.ts";
import { getWearableDataCache } from "./cache.ts";
import { extractReadingValue } from "./event-rules.ts";
import type { EventRulesEngine } from "./event-rules-engine.ts";
import {
  type BLEDevice,
  type BLESettings,
  ensureStream,
  loadBLESettings,
  saveBLESettings,
} from "../llm/ble-settings.ts";

/** How often each bridge client is pinged. */
const KEEPALIVE_INTERVAL_MS = 30_000;

/** A device's name and type as its bridge sends them are kept short. */
const MAX_DEVICE_TEXT_CHARS = 64;

/** A connected entity-plexus client. */
interface PlexusClient {
  /** Unique client ID */
  id: string;
  /** The WebSocket connection */
  socket: WebSocket;
  /** Device IDs this client reports for */
  deviceIds: Set<string>;
  /** The keepalive push; cleared when the client leaves */
  keepaliveTimer: ReturnType<typeof setInterval> | null;
}

/**
 * A listener for what a bridge sends that is neither a reading nor a
 * capability: the listener's own messages, in the listener's own terms.
 * `deviceId` is the `device_id` the message named, if it named one.
 */
export type BridgeMessageHandler = (
  deviceId: string | undefined,
  message: Record<string, unknown>,
) => void;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Add the streams a device's profile lacks. Returns the ids added. */
function addStreams(
  device: BLEDevice,
  streams: Array<{ id: string; label?: string }>,
): string[] {
  const added: string[] = [];
  for (const { id, label } of streams) {
    if (!isStreamId(id) || device.streams?.[id]) continue;
    ensureStream(device, id, label);
    added.push(id);
  }
  return added;
}

/**
 * The streams a capabilities message declares, as a profile takes them.
 * Anything in the list that is not a stream with a usable name is dropped.
 */
function declaredStreams(
  msg: WearableCapabilities,
): Array<{ id: string; label?: string }> {
  const streams: Array<{ id: string; label?: string }> = [];
  for (const stream of msg.streams) {
    if (!stream || !isStreamId(stream.id)) continue;
    streams.push(
      typeof stream.label === "string"
        ? { id: stream.id, label: stream.label }
        : { id: stream.id },
    );
  }
  return streams;
}

export class WearableConnectionManager {
  private static instance: WearableConnectionManager | null = null;
  private clients: Map<string, PlexusClient> = new Map();
  private deviceToClient: Map<string, string> = new Map();
  private nextClientId = 1;
  /** Data root for persisting BLE settings. */
  private dataRoot: string | null = null;
  private eventEngine: EventRulesEngine | null = null;
  /** Profile writes take turns; each one saves the whole settings file. */
  private writes: Promise<void> = Promise.resolve();
  private messageHandlers = new Set<BridgeMessageHandler>();
  private keepaliveIntervalMs = KEEPALIVE_INTERVAL_MS;

  private constructor() {}

  static getInstance(): WearableConnectionManager {
    if (!WearableConnectionManager.instance) {
      WearableConnectionManager.instance = new WearableConnectionManager();
    }
    return WearableConnectionManager.instance;
  }

  /**
   * Set the data root for BLE settings persistence.
   * Called once during server startup.
   */
  setDataRoot(dataRoot: string): void {
    this.dataRoot = dataRoot;
  }

  setEventEngine(engine: EventRulesEngine): void {
    this.eventEngine = engine;
  }

  /** Change the keepalive interval. Applies to clients added afterwards. */
  setKeepaliveIntervalMs(ms: number): void {
    this.keepaliveIntervalMs = ms;
  }

  /** Resolves once every profile write queued so far has finished. */
  flush(): Promise<void> {
    return this.writes;
  }

  // ===========================================================================
  // Client Lifecycle
  // ===========================================================================

  /**
   * Register a new entity-plexus WebSocket client.
   */
  addClient(socket: WebSocket, initialDeviceId?: string): string {
    const clientId = `plexus_${this.nextClientId++}`;
    const client: PlexusClient = {
      id: clientId,
      socket,
      deviceIds: new Set(),
      keepaliveTimer: null,
    };
    this.clients.set(clientId, client);

    if (initialDeviceId) {
      client.deviceIds.add(initialDeviceId);
      this.deviceToClient.set(initialDeviceId, clientId);
    }

    socket.onmessage = (event) => {
      this.handleMessage(clientId, event.data);
    };

    socket.onclose = (ev) => {
      console.log(
        `[Wearable] Client ${clientId} socket closing — code: ${ev.code}, reason: "${ev.reason}", wasClean: ${ev.wasClean}`,
      );
      this.removeClient(clientId);
    };

    socket.onerror = (ev) => {
      console.error(
        `[Wearable] Client ${clientId} socket error: ${
          ev instanceof ErrorEvent ? ev.message : String(ev)
        }`,
      );
      this.removeClient(clientId);
    };

    // This is the end that never sleeps: a frame from here on a steady
    // rhythm resets the idle timers of everything between the bridge and me.
    client.keepaliveTimer = setInterval(
      () => this.sendKeepalive(client),
      this.keepaliveIntervalMs,
    );

    console.log(
      `[Wearable] Client ${clientId} connected${
        initialDeviceId ? ` (device: ${initialDeviceId})` : ""
      }`,
    );
    return clientId;
  }

  /**
   * Remove a client and clean up device mappings.
   */
  removeClient(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    if (client.keepaliveTimer) {
      clearInterval(client.keepaliveTimer);
      client.keepaliveTimer = null;
    }

    for (const deviceId of client.deviceIds) {
      if (this.deviceToClient.get(deviceId) === clientId) {
        this.deviceToClient.delete(deviceId);
      }
    }

    this.clients.delete(clientId);
    console.log(`[Wearable] Client ${clientId} disconnected`);
  }

  // ===========================================================================
  // Command Routing
  // ===========================================================================

  /**
   * Send a command to a device through the entity-plexus WebSocket.
   * Fire-and-forget -- no response awaited (the app handles execution).
   *
   * @returns true if the command was sent, false if the device is not connected
   */
  sendCommand(deviceId: string, command: string): boolean {
    const msg: WearableCommand = {
      type: "command",
      device_id: deviceId,
      command,
    };
    const sent = this.send(deviceId, JSON.stringify(msg));
    if (sent) {
      console.log(`[Wearable] Command "${command}" sent to ${deviceId}`);
    }
    return sent;
  }

  /**
   * Send any message to a device's bridge client — a plugin's own protocol.
   * What the message means is the sender's and the bridge's business.
   *
   * @returns true if the message was sent, false if the device is not connected
   */
  sendMessage(deviceId: string, message: Record<string, unknown>): boolean {
    return this.send(deviceId, JSON.stringify(message));
  }

  /**
   * Listen for what a bridge sends that is neither a reading nor a
   * capability. Returns the function that stops the listening.
   */
  onMessage(handler: BridgeMessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  /**
   * Check if a device is connected through this manager.
   */
  isDeviceConnected(deviceId: string): boolean {
    const clientId = this.deviceToClient.get(deviceId);
    if (!clientId) return false;
    const client = this.clients.get(clientId);
    return client !== undefined && client.socket.readyState === WebSocket.OPEN;
  }

  /**
   * Get list of currently connected device IDs.
   */
  get connectedDeviceIds(): string[] {
    const result: string[] = [];
    for (const [deviceId, clientId] of this.deviceToClient) {
      const client = this.clients.get(clientId);
      if (client && client.socket.readyState === WebSocket.OPEN) {
        result.push(deviceId);
      }
    }
    return result;
  }

  // ===========================================================================
  // Shutdown
  // ===========================================================================

  /**
   * Close all connections. Called during server shutdown.
   */
  closeAll(): void {
    for (const client of this.clients.values()) {
      if (client.keepaliveTimer) {
        clearInterval(client.keepaliveTimer);
        client.keepaliveTimer = null;
      }
      try {
        client.socket.close();
      } catch {
        // Ignore close errors during shutdown
      }
    }
    this.clients.clear();
    this.deviceToClient.clear();
    console.log("[Wearable] All connections closed");
  }

  // ===========================================================================
  // Stream Discovery
  // ===========================================================================

  /**
   * Register stream types for a device in BLE settings.
   * Only adds new streams — does not overwrite existing config. A device with
   * no profile is left alone here; what adds one is its bridge's capabilities
   * message.
   */
  registerStreams(deviceId: string, streamIds: string[]): Promise<void> {
    if (!this.dataRoot || streamIds.length === 0) return Promise.resolve();
    return this.updateProfile(async (settings) => {
      const device = settings.devices.find((d) => d.id === deviceId);
      if (!device) return false; // Device not configured — skip silently

      const added = addStreams(
        device,
        streamIds.map((id) => ({ id })),
      );
      if (added.length > 0) {
        console.log(
          `[Wearable] ${deviceId}: registered new streams [${
            added.join(", ")
          }]`,
        );
      }
      return added.length > 0;
    });
  }

  // ===========================================================================
  // Internal
  // ===========================================================================

  /** Put one message on a device's client's socket, if it is open. */
  private send(deviceId: string, text: string): boolean {
    const clientId = this.deviceToClient.get(deviceId);
    const client = clientId ? this.clients.get(clientId) : undefined;

    if (!client || client.socket.readyState !== WebSocket.OPEN) {
      return false;
    }

    try {
      client.socket.send(text);
      return true;
    } catch (error) {
      console.error(
        `[Wearable] Failed to send to ${deviceId}: ${errorText(error)}`,
      );
      return false;
    }
  }

  /** One keepalive push. It never throws: an error loose in a timer takes the daemon down. */
  private sendKeepalive(client: PlexusClient): void {
    try {
      if (client.socket.readyState !== WebSocket.OPEN) return;
      client.socket.send(JSON.stringify({ type: "ping" }));
    } catch (error) {
      console.warn(
        `[Wearable] Keepalive to client ${client.id} failed: ${
          errorText(error)
        }`,
      );
    }
  }

  /**
   * Change the device profiles one write at a time. `change` returns whether
   * anything changed; the file is saved only when something did.
   */
  private updateProfile(
    change: (settings: BLESettings) => Promise<boolean>,
  ): Promise<void> {
    const run = this.writes.then(async () => {
      if (!this.dataRoot) return;
      try {
        const settings = await loadBLESettings(this.dataRoot);
        if (await change(settings)) {
          await saveBLESettings(this.dataRoot, settings);
        }
      } catch (error) {
        console.error(
          `[Wearable] Could not save the device profiles: ${errorText(error)}`,
        );
      }
    });
    // The chain never rejects, or one failed write would stall those behind it.
    this.writes = run;
    return run;
  }

  /**
   * Write down a device its bridge announced: add it if it has no profile,
   * then make sure every announced stream is there. A profile that exists
   * keeps its name, its type and everything else.
   */
  private declareDevice(
    deviceId: string,
    msg: WearableCapabilities,
  ): Promise<void> {
    if (!this.dataRoot) return Promise.resolve();
    const name = oneLine(msg.name, MAX_DEVICE_TEXT_CHARS);
    const kind = oneLine(msg.kind, MAX_DEVICE_TEXT_CHARS);
    const streams = declaredStreams(msg);

    return this.updateProfile(async (settings) => {
      let device = settings.devices.find((d) => d.id === deviceId);
      let changed = false;
      if (!device) {
        device = {
          id: deviceId,
          name: name || deviceId,
          type: kind || "unknown",
          enabled: true,
        };
        settings.devices.push(device);
        changed = true;
        console.log(
          `[Wearable] ${deviceId}: added as a device (name "${device.name}", type "${device.type}")`,
        );
      }
      const added = addStreams(device, streams);
      if (added.length > 0) {
        changed = true;
        console.log(
          `[Wearable] ${deviceId}: registered new streams [${
            added.join(", ")
          }]`,
        );
      }
      return changed;
    });
  }

  private handleMessage(clientId: string, rawData: unknown): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData as string) as Record<string, unknown>;
    } catch {
      console.error(
        `[Wearable] Invalid JSON from client ${clientId}`,
      );
      return;
    }

    const type = typeof msg.type === "string" ? msg.type : undefined;

    // Handle capabilities message
    if (type === "capabilities") {
      this.handleCapabilities(clientId, msg as unknown as WearableCapabilities);
      return;
    }

    // A heartbeat from the bridge. Taking it quietly is all it asks.
    if (type === "ping" || type === "pong") {
      console.debug(`[Wearable] ${type} from client ${clientId}`);
      return;
    }

    // Handle sensor readings
    if (msg.device_id && Array.isArray(msg.readings)) {
      this.handleReadings(
        clientId,
        msg.device_id as string,
        msg.readings as StreamReading[],
      );
      return;
    }

    // Nothing of mine: it belongs to a listener, in that listener's own terms.
    const deviceId = typeof msg.device_id === "string"
      ? msg.device_id
      : undefined;
    if (this.messageHandlers.size > 0) {
      for (const handler of this.messageHandlers) {
        try {
          handler(deviceId, msg);
        } catch (error) {
          console.error(
            `[Wearable] A listener for bridge messages failed: ${
              errorText(error)
            }`,
          );
        }
      }
      return;
    }

    console.warn(
      `[Wearable] Message from client ${clientId} has nothing that handles it${
        type ? ` (type "${type}")` : ""
      }`,
    );
  }

  private handleReadings(
    clientId: string,
    deviceId: string,
    readings: StreamReading[],
  ): void {
    // Only what is a reading at all is kept; the rest of the batch is dropped.
    const kept = readings.filter(isReading);

    // Register device-to-client mapping (first message establishes it)
    const client = this.clients.get(clientId);
    if (client && !client.deviceIds.has(deviceId)) {
      client.deviceIds.add(deviceId);
      this.deviceToClient.set(deviceId, clientId);
      console.debug(
        `[Wearable] Client ${clientId} registered device: ${deviceId}`,
      );
    }

    // Auto-discover stream types from readings
    const newStreams = [...new Set(kept.map((reading) => reading.type))];
    if (newStreams.length > 0) {
      this.registerStreams(deviceId, newStreams);
    }

    // Ingest into cache
    const cache = getWearableDataCache();
    cache.ingest(deviceId, kept);

    // Evaluate event rules against each reading
    if (this.eventEngine) {
      for (const reading of kept) {
        const value = extractReadingValue(reading);
        if (value !== undefined) {
          this.eventEngine.evaluate(reading.type, value, deviceId);
        }
      }
    }

    // Log summary
    const types = kept.map((r) => r.type).join(", ");
    console.debug(
      `[Wearable] ${deviceId}: received [${types}] from client ${clientId}`,
    );
  }

  private handleCapabilities(
    clientId: string,
    msg: WearableCapabilities,
  ): void {
    if (!msg.device_id || !Array.isArray(msg.streams)) {
      console.warn(
        `[Wearable] Malformed capabilities from client ${clientId}`,
      );
      return;
    }

    // Register device-to-client mapping
    const client = this.clients.get(clientId);
    if (client && !client.deviceIds.has(msg.device_id)) {
      client.deviceIds.add(msg.device_id);
      this.deviceToClient.set(msg.device_id, clientId);
    }

    const streamIds = declaredStreams(msg).map((stream) => stream.id);

    // Write down the device and its declared streams
    this.declareDevice(msg.device_id, msg);

    console.log(
      `[Wearable] ${msg.device_id}: capabilities declared [${
        streamIds.join(", ")
      }]`,
    );
  }
}

/**
 * Get the global WearableConnectionManager instance.
 */
export function getWearableConnectionManager(): WearableConnectionManager {
  return WearableConnectionManager.getInstance();
}
