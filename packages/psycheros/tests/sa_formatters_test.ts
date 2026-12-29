/**
 * How a stream reads in the awareness block's `<wearable_data>` — the place
 * label a bridge sends with a location, and what a stream with no wording of
 * its own says.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  formatWearableData,
  renderStreamValue,
} from "../src/entity/sa-formatters.ts";
import type { DeviceCacheSnapshot } from "../src/server/device-cache.ts";
import { getWearableDataCache } from "../src/wearable/cache.ts";
import type { GPSReading } from "../src/wearable/types.ts";

const cache = getWearableDataCache();

function at(gps: Partial<GPSReading>) {
  const timestamp = Date.now();
  return {
    deviceId: "phone",
    lastSeen: timestamp,
    readings: {
      gps: {
        type: "gps",
        lat: 47.6062,
        lng: -122.3321,
        timestamp,
        ...gps,
      },
    },
  };
}

/** A device whose latest readings are whatever is handed in, all fresh. */
function deviceWith(readings: Record<string, Record<string, unknown>>) {
  const timestamp = Date.now();
  return {
    deviceId: "hub-1",
    lastSeen: timestamp,
    readings: Object.fromEntries(
      Object.entries(readings).map(([type, fields]) => [
        type,
        { type, timestamp, ...fields },
      ]),
    ),
  };
}

const labelOf = (rendered: string) => rendered.slice(0, rendered.indexOf(" ["));

Deno.test("a location with a label reads as the label and the coordinates", () => {
  assertEquals(
    renderStreamValue(
      "gps",
      at({ label: "Home — 1234 Main St, Seattle, WA 98101" }),
      cache,
    ),
    "Home — 1234 Main St, Seattle, WA 98101 [47.6062,-122.3321]",
  );
});

Deno.test("a location without a label, or with an empty one, reads as the coordinates alone", () => {
  assertEquals(renderStreamValue("gps", at({}), cache), "47.6062,-122.3321");
  assertEquals(
    renderStreamValue("gps", at({ label: "   " }), cache),
    "47.6062,-122.3321",
  );
});

Deno.test("a label is one line, and no longer than 120 characters", () => {
  assertEquals(
    renderStreamValue("gps", at({ label: "Home\n  —\t1234 Main St" }), cache),
    "Home — 1234 Main St [47.6062,-122.3321]",
  );
  const rendered = renderStreamValue(
    "gps",
    at({ label: "x".repeat(200) }),
    cache,
  );
  assert(rendered !== undefined);
  assertEquals(labelOf(rendered).length, 120);
  assert(labelOf(rendered).endsWith("…"));
});

Deno.test("in the block the label is escaped like everything else", () => {
  const snapshot = {
    wearableDevices: { phone: at({ label: "Tom's <Corner> Shop" }) },
  } as unknown as DeviceCacheSnapshot;
  const block = formatWearableData(snapshot, {
    devices: [{
      id: "phone",
      name: "Phone",
      type: "phone",
      enabled: true,
      streams: {
        gps: { label: "Location", xmlTag: "gps_location", enabled: true },
      },
    }],
  }, cache);
  assertStringIncludes(
    block ?? "",
    "<gps_location>Tom's &lt;Corner&gt; Shop [47.6062,-122.3321]</gps_location>",
  );
});

Deno.test("a stream with no wording of its own reads as its value", () => {
  assertEquals(
    renderStreamValue("spo2", deviceWith({ spo2: { percent: 97 } }), cache),
    "97",
  );
  assertEquals(
    renderStreamValue("door", deviceWith({ door: { open: true } }), cache),
    "true",
  );
  assertEquals(
    renderStreamValue(
      "mode",
      deviceWith({ mode: { state: "offline" } }),
      cache,
    ),
    "offline",
  );
});

Deno.test("a stream with several values reads as name=value, and a nested one as JSON", () => {
  const state = deviceWith({
    air: { temp: 21.4, humidity: 60 },
    pose: { orientation: { x: 1, y: 2 } },
  });
  assertEquals(
    renderStreamValue("air", state, cache),
    "temp=21.4, humidity=60",
  );
  assertEquals(
    renderStreamValue("pose", state, cache),
    'orientation={"x":1,"y":2}',
  );
});

Deno.test("a reading that says nothing is left out", () => {
  assertEquals(
    renderStreamValue("ping", deviceWith({ ping: {} }), cache),
    undefined,
  );
  assertEquals(
    renderStreamValue("x", deviceWith({ x: { value: undefined } }), cache),
    undefined,
  );
});

Deno.test("the six known streams read as they always did, from the same store", () => {
  const state = deviceWith({
    sleep: { state: "deep" },
    hr: { bpm: 72 },
    battery: { percent: 85 },
    screen: { on: false },
    accel: { x: 0, y: 0, z: 9.81 },
  });
  assertEquals(renderStreamValue("sleep", state, cache), "deep");
  assertEquals(renderStreamValue("hr", state, cache), "72");
  assertEquals(renderStreamValue("battery", state, cache), "85");
  assertEquals(renderStreamValue("screen", state, cache), "off");
  assertEquals(renderStreamValue("accel", state, cache), "resting");
});

Deno.test("in the block a stream of any kind sits under its configured tag", () => {
  const snapshot = {
    wearableDevices: {
      "hub-1": deviceWith({
        spo2: { percent: 97 },
        air: { temp: 21.4, humidity: 60 },
      }),
    },
  } as unknown as DeviceCacheSnapshot;
  const block = formatWearableData(snapshot, {
    devices: [{
      id: "hub-1",
      name: "Hub",
      type: "sensor",
      enabled: true,
      streams: {
        spo2: { label: "Oxygen", xmlTag: "oxygen", enabled: true },
        air: { label: "Air", xmlTag: "air", enabled: true },
        hidden: { label: "Hidden", xmlTag: "hidden", enabled: true },
      },
    }],
  }, cache);
  assertStringIncludes(block ?? "", "<oxygen>97</oxygen>");
  assertStringIncludes(block ?? "", "<air>temp=21.4, humidity=60</air>");
  assertEquals((block ?? "").includes("<hidden"), false);
});
