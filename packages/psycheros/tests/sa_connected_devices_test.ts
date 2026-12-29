/**
 * The bridge-devices group of the awareness block's `<connected_devices>`: which
 * devices are connected through a bridge app or the browser gateway, with
 * their name, type and when each was last heard from.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { buildSituationalAwareness } from "../src/entity/turn-context.ts";
import {
  type BLEDeviceInfo,
  type DeviceCacheSnapshot,
  DeviceStatusCache,
} from "../src/server/device-cache.ts";
import { getWearableConnectionManager } from "../src/wearable/connection-manager.ts";
import { getWearableDataCache } from "../src/wearable/cache.ts";

function snapshot(
  bleDevices: BLEDeviceInfo[],
  homeDevices: DeviceCacheSnapshot["homeDevices"] = [],
): DeviceCacheSnapshot {
  return {
    lovense: { connected: false, toys: [] },
    intiface: { connected: false, devices: [] },
    homeDevices,
    bleDevices,
    wearableDevices: {},
  };
}

const blockFor = (snap: DeviceCacheSnapshot) =>
  buildSituationalAwareness({
    deviceStatusCache: { getSnapshot: () => snap },
  }) ??
    "";

Deno.test("connected bridge devices are listed by name, type and last seen", () => {
  const block = blockFor(snapshot([
    {
      id: "watch-1",
      name: "Bangle",
      type: "banglejs",
      lastSeen: Date.now() - 5 * 60_000,
    },
    { id: "tag-1", name: "Tag & Key", type: "" },
  ]));
  assertStringIncludes(
    block,
    `  <connected_devices>
  <bridge_devices>
    <device name="Bangle" type="banglejs" last_seen="5m ago" />
    <device name="Tag &amp; Key" />
  </bridge_devices>
  </connected_devices>`,
  );
  // Nothing else about a device is said: no id, no battery, no count.
  assertEquals(block.includes("watch-1"), false);
  assertEquals(block.includes("battery"), false);
  assertEquals(block.includes("count="), false);
});

Deno.test("the bridge-devices group follows home devices, and stands alone when it is the only one", () => {
  const withHome = blockFor(snapshot(
    [{ id: "watch-1", name: "Bangle", type: "banglejs" }],
    [{ name: "Lamp", type: "shelly" }],
  ));
  const home = withHome.indexOf("  <home>");
  const ble = withHome.indexOf("  <bridge_devices>");
  assert(home >= 0 && ble > home, "the bridge-devices group comes after home");
  assertStringIncludes(withHome, `    <device name="Lamp" type="shelly" />`);
  assertStringIncludes(
    blockFor(snapshot([{ id: "watch-1", name: "Bangle", type: "banglejs" }])),
    "  <connected_devices>\n  <bridge_devices>",
  );
});

Deno.test("with no device of any kind there is no connected_devices block", () => {
  assertEquals(blockFor(snapshot([])).includes("<connected_devices>"), false);
});

Deno.test("last seen is said in a few words, and left out when never heard", () => {
  const now = Date.now();
  const block = blockFor(snapshot([
    { id: "a", name: "Just now", type: "x", lastSeen: now - 3_000 },
    { id: "b", name: "Seconds", type: "x", lastSeen: now - 45_000 },
    { id: "c", name: "Hours", type: "x", lastSeen: now - 3 * 3_600_000 },
    { id: "d", name: "Days", type: "x", lastSeen: now - 2 * 86_400_000 },
    { id: "e", name: "Never", type: "x" },
  ]));
  assertStringIncludes(
    block,
    `<device name="Just now" type="x" last_seen="just now" />`,
  );
  assertStringIncludes(
    block,
    `<device name="Seconds" type="x" last_seen="45s ago" />`,
  );
  assertStringIncludes(
    block,
    `<device name="Hours" type="x" last_seen="3h ago" />`,
  );
  assertStringIncludes(
    block,
    `<device name="Days" type="x" last_seen="2d ago" />`,
  );
  assertStringIncludes(block, `<device name="Never" type="x" />`);
});

Deno.test("the snapshot lists a device a bridge app is connected for, named by its profile, until the app disconnects", () => {
  const manager = getWearableConnectionManager();
  const cache = getWearableDataCache();
  const socket = {
    readyState: 1,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: () => {},
  } as unknown as WebSocket;
  const status = new DeviceStatusCache({
    homeSettings: () => undefined,
    lovenseSettings: () => undefined,
    buttplugSettings: () => undefined,
    bleSettings: () => ({
      devices: [
        { id: "watch-1", name: "Bangle", type: "banglejs", enabled: true },
      ],
    }),
  });

  // Not connected: not listed.
  assertEquals(status.getSnapshot().bleDevices, []);

  const clientId = manager.addClient(socket, "watch-1");
  let other = "";
  const before = Date.now();
  cache.ingest("watch-1", [
    { type: "battery", percent: 80, timestamp: before },
  ]);
  const after = Date.now();
  try {
    const mine = status.getSnapshot().bleDevices.find((d) =>
      d.id === "watch-1"
    );
    assertEquals(mine?.name, "Bangle");
    assertEquals(mine?.type, "banglejs");
    assert(
      mine?.lastSeen !== undefined && mine.lastSeen >= before &&
        mine.lastSeen <= after,
      `last seen ${mine?.lastSeen} should be when the reading arrived`,
    );
    // A device with no profile is still listed, by its id, with no type.
    other = manager.addClient(socket, "unknown-1");
    const unknown = status.getSnapshot().bleDevices.find((d) =>
      d.id === "unknown-1"
    );
    assertEquals(unknown?.name, "unknown-1");
    assertEquals(unknown?.type, "");
  } finally {
    manager.removeClient(clientId);
    if (other) manager.removeClient(other);
    cache.removeDevice("watch-1");
  }
  assertEquals(
    status.getSnapshot().bleDevices.some((d) => d.id === "watch-1"),
    false,
    "gone once the bridge app disconnects",
  );
});
