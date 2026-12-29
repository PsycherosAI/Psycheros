/**
 * Wearable Data Cache
 *
 * Stores the latest reading per stream per device from entity-plexus.
 * Synchronous reads for zero-latency SA access. Updated on each
 * incoming message (WebSocket or HTTP POST).
 *
 * Follows the same design as DeviceStatusCache: synchronous snapshot
 * getter, no async in the hot path.
 */

import { isReading } from "./reading.ts";
import type {
  DeviceSensorState,
  StreamReading,
  WearableCacheSnapshot,
} from "./types.ts";

/** Staleness threshold -- readings older than this are considered stale. */
const STALE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

export class WearableDataCache {
  private static instance: WearableDataCache | null = null;
  private devices: Map<string, DeviceSensorState> = new Map();

  private constructor() {}

  static getInstance(): WearableDataCache {
    if (!WearableDataCache.instance) {
      WearableDataCache.instance = new WearableDataCache();
    }
    return WearableDataCache.instance;
  }

  /**
   * Ingest a batch of readings from one device.
   * Any stream is kept, by its type: the newest reading overwrites the slot.
   * Something that is not a reading is skipped, and an empty batch is a
   * keepalive — neither makes the device seen.
   */
  ingest(deviceId: string, readings: StreamReading[]): void {
    if (readings.length === 0) return;

    let state: DeviceSensorState | undefined;
    for (const reading of readings) {
      if (!isReading(reading)) continue;
      state ??= this.stateFor(deviceId);
      const kept = state.readings[reading.type];
      if (!kept || reading.timestamp >= kept.timestamp) {
        state.readings[reading.type] = reading;
      }
    }

    if (state) state.lastSeen = Date.now();
  }

  private stateFor(deviceId: string): DeviceSensorState {
    let state = this.devices.get(deviceId);
    if (!state) {
      state = { deviceId, readings: {}, lastSeen: 0 };
      this.devices.set(deviceId, state);
    }
    return state;
  }

  /**
   * Get the full cache snapshot (synchronous, zero latency).
   * Callers should use this for SA block construction.
   */
  getSnapshot(): WearableCacheSnapshot {
    return {
      devices: new Map(this.devices),
      asOf: Date.now(),
    };
  }

  /**
   * Get sensor state for a single device.
   */
  getDevice(deviceId: string): DeviceSensorState | undefined {
    return this.devices.get(deviceId);
  }

  /**
   * Get all tracked device IDs.
   */
  getDeviceIds(): string[] {
    return [...this.devices.keys()];
  }

  /**
   * Check whether a reading is stale relative to the snapshot time.
   */
  isStale(readingTimestamp: number, now?: number): boolean {
    return (now ?? Date.now()) - readingTimestamp > STALE_THRESHOLD_MS;
  }

  /**
   * Remove a device from the cache.
   */
  removeDevice(deviceId: string): void {
    this.devices.delete(deviceId);
  }

  /**
   * Clear all cached data.
   */
  clear(): void {
    this.devices.clear();
  }
}

/**
 * Get the global WearableDataCache instance.
 */
export function getWearableDataCache(): WearableDataCache {
  return WearableDataCache.getInstance();
}
