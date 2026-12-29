/**
 * Any stream a device sends is a stream: kept by its type, usable by a rule
 * when it carries one value, and named safely when it is new.
 */

import { assert, assertEquals } from "@std/assert";
import { getWearableDataCache } from "../src/wearable/cache.ts";
import { extractReadingValue } from "../src/wearable/event-rules.ts";
import { getDefaultStreamConfig } from "../src/llm/ble-settings.ts";
import {
  humanizeStreamId,
  isStreamId,
  tagForStreamId,
} from "../src/wearable/reading.ts";
import type { StreamReading } from "../src/wearable/types.ts";

Deno.test("a stream of any type is kept, the newest of each", () => {
  const cache = getWearableDataCache();
  try {
    cache.ingest("hub-1", [
      { type: "spo2", percent: 95, timestamp: 1000 },
      { type: "spo2", percent: 97, timestamp: 2000 },
      { type: "spo2", percent: 90, timestamp: 1500 },
      { type: "door", open: true, timestamp: 2000 },
    ]);
    const kept = cache.getDevice("hub-1")?.readings;
    assertEquals(kept?.spo2, { type: "spo2", percent: 97, timestamp: 2000 });
    assertEquals(Object.keys(kept ?? {}).sort(), ["door", "spo2"]);
  } finally {
    cache.removeDevice("hub-1");
  }
});

Deno.test("something that is not a reading is dropped, and does not make the device seen", () => {
  const cache = getWearableDataCache();
  const notReadings = [
    null,
    "text",
    { type: "spo2", percent: 95 },
    { percent: 95, timestamp: 1000 },
    { type: "has space", timestamp: 1000 },
    { type: "__proto__", timestamp: 1000 },
  ] as unknown as StreamReading[];
  try {
    cache.ingest("hub-2", notReadings);
    assertEquals(cache.getDevice("hub-2"), undefined);

    cache.ingest("hub-2", [{ type: "spo2", percent: 95, timestamp: 1000 }]);
    const seen = cache.getDevice("hub-2")?.lastSeen;
    assert(seen !== undefined && seen > 0, "a real reading makes it seen");
  } finally {
    cache.removeDevice("hub-2");
  }
});

Deno.test("a stream name is a short plain word, and never one every object already has", () => {
  assertEquals(isStreamId("hr"), true);
  assertEquals(isStreamId("co2_level"), true);
  assertEquals(isStreamId("air.temp"), true);
  assertEquals(isStreamId(""), false);
  assertEquals(isStreamId("has space"), false);
  assertEquals(isStreamId("x".repeat(65)), false);
  assertEquals(isStreamId("__proto__"), false);
  assertEquals(isStreamId("constructor"), false);
  assertEquals(isStreamId(42), false);
});

Deno.test("a rule can compare any stream that carries one value, and nothing else", () => {
  assertEquals(
    extractReadingValue({ type: "spo2", percent: 95, timestamp: 1 }),
    95,
  );
  assertEquals(
    extractReadingValue({ type: "mode", state: "offline", timestamp: 1 }),
    "offline",
  );
  assertEquals(
    extractReadingValue({
      type: "air",
      temp: 21,
      humidity: 60,
      timestamp: 1,
    }),
    undefined,
  );
  assertEquals(extractReadingValue({ type: "ping", timestamp: 1 }), undefined);
  assertEquals(
    extractReadingValue({ type: "sleep", state: "deep", timestamp: 1 }),
    "deep",
  );
  assertEquals(
    extractReadingValue({ type: "accel", x: 1, y: 1, z: 1, timestamp: 1 }),
    undefined,
  );
});

Deno.test("a new stream takes its bridge's label, else its id made readable, and a safe tag", () => {
  assertEquals(getDefaultStreamConfig("hr").label, "Heart Rate");
  assertEquals(getDefaultStreamConfig("hr").xmlTag, "heart_rate");
  assertEquals(getDefaultStreamConfig("spo2", "Oxygen").label, "Oxygen");
  assertEquals(getDefaultStreamConfig("spo2").label, "Spo2");
  assertEquals(
    getDefaultStreamConfig("co2", "  CO₂ \n level ").label,
    "CO₂ level",
  );
  assertEquals(getDefaultStreamConfig("co2").xmlTag, "co2");
  assertEquals(getDefaultStreamConfig("co2 level").xmlTag, "co2_level");
  assertEquals(getDefaultStreamConfig("2temp").xmlTag, "_2temp");
  assertEquals(getDefaultStreamConfig("a:b").xmlTag, "a_b");
  assertEquals(humanizeStreamId("heart_rate"), "Heart rate");
  assertEquals(tagForStreamId("Room Temp°C"), "room_temp_c");
});
