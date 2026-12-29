import { showValue, valueFields } from "../wearable/reading.ts";
import type {
  AccelReading,
  BatteryReading,
  GPSReading,
  HeartRateReading,
  ScreenReading,
  SleepReading,
  StreamReading,
} from "../wearable/types.ts";

function escapeXml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** A place label is kept to one line, and this long. */
const MAX_LABEL_CHARS = 120;

/** The label as the bridge sent it, made safe for one line of the block. */
function placeLabel(label: string): string {
  const line = label
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > MAX_LABEL_CHARS
    ? `${line.slice(0, MAX_LABEL_CHARS - 1).trimEnd()}…`
    : line;
}

/**
 * Format the wearable data section for the SA block.
 * Uses device-specific stream config (xmlTag, enabled) from BLE settings.
 * Only includes data from connected devices with non-stale readings.
 * Returns undefined if there is no wearable data to report.
 */
export function formatWearableData(
  snapshot: import("../server/device-cache.ts").DeviceCacheSnapshot,
  bleSettings?: import("../llm/ble-settings.ts").BLESettings,
  cache?: import("../wearable/cache.ts").WearableDataCache,
): string | undefined {
  const entries: string[] = [];

  for (
    const [deviceId, sensorState] of Object.entries(snapshot.wearableDevices)
  ) {
    const device = bleSettings?.devices.find((d) => d.id === deviceId);
    const streams = device?.streams;
    if (!streams || !device?.enabled) continue;

    for (const [_streamId, config] of Object.entries(streams)) {
      if (!config.enabled) continue;

      const value = renderStreamValue(_streamId, sensorState, cache);
      if (value === undefined) continue;

      entries.push(
        `    <${escapeXml(config.xmlTag)}>${escapeXml(value)}</${
          escapeXml(config.xmlTag)
        }>`,
      );
    }
  }

  if (entries.length === 0) return undefined;
  return `  <wearable_data>\n${entries.join("\n")}\n  </wearable_data>`;
}

/**
 * Render a human-readable value for a stream.
 * The six streams known by name keep their wording; any other reads as what
 * it sent. Returns undefined if the reading is missing, stale or says nothing.
 */
export function renderStreamValue(
  streamId: string,
  state: import("../wearable/types.ts").DeviceSensorState,
  cache?: import("../wearable/cache.ts").WearableDataCache,
): string | undefined {
  const reading = state.readings[streamId];
  if (!reading || (cache && cache.isStale(reading.timestamp))) return undefined;

  switch (streamId) {
    case "sleep":
      return (reading as SleepReading).state;
    case "hr":
      return String((reading as HeartRateReading).bpm);
    case "accel": {
      const r = reading as AccelReading;
      const mag = Math.sqrt(r.x * r.x + r.y * r.y + r.z * r.z);
      const movement = Math.abs(mag - 9.81);
      if (movement < 0.1) return "resting";
      if (movement < 0.5) return "light";
      if (movement < 1.0) return "moderate";
      return "active";
    }
    case "battery":
      return String((reading as BatteryReading).percent);
    case "gps": {
      const r = reading as GPSReading;
      // The name is what the place means; the coordinates are how far.
      const label = r.label ? placeLabel(r.label) : "";
      return label ? `${label} [${r.lat},${r.lng}]` : `${r.lat},${r.lng}`;
    }
    case "screen":
      return (reading as ScreenReading).on ? "on" : "off";
    default:
      return renderOther(reading);
  }
}

/**
 * A stream with no wording of its own: what it sent, without the two fields
 * every reading carries. One plain value reads as the value alone; anything
 * with a shape of its own, or several values, read as name=value. A reading
 * that says nothing is left out.
 */
function renderOther(reading: StreamReading): string | undefined {
  const fields = valueFields(reading);
  if (fields.length === 0) return undefined;
  if (fields.length === 1 && typeof fields[0][1] !== "object") {
    return showValue(fields[0][1]);
  }
  return fields
    .map(([field, value]) => `${field}=${showValue(value)}`)
    .join(", ");
}
