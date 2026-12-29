/**
 * The bridge socket: what the daemon sends a bridge client on its own (the
 * keepalive), what it takes quietly, what it hands to a listener, and what it
 * writes down when a bridge announces a device. Plus the one rule an empty
 * readings batch follows.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { renderStreamValue } from "../src/entity/sa-formatters.ts";
import { bleDeviceTool } from "../src/tools/ble-device.ts";
import type { ToolContext } from "../src/tools/types.ts";
import { getWearableConnectionManager } from "../src/wearable/connection-manager.ts";
import { getWearableDataCache } from "../src/wearable/cache.ts";
import { loadBLESettings, saveBLESettings } from "../src/llm/ble-settings.ts";

/** A socket stand-in: open, and remembering everything it is handed. */
interface FakeSocket {
  readyState: number;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: unknown;
  onerror: unknown;
  send: (text: string) => void;
  close: () => void;
}

function fakeSocket(): { socket: WebSocket; sent: string[]; raw: FakeSocket } {
  const sent: string[] = [];
  const raw: FakeSocket = {
    readyState: 1,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: (text) => sent.push(text),
    close: () => {
      raw.readyState = 3;
    },
  };
  return { socket: raw as unknown as WebSocket, sent, raw };
}

function deliver(raw: FakeSocket, message: unknown): void {
  raw.onmessage?.({ data: JSON.stringify(message) });
}

/** The daemon's own lines are collected here, so tests can read them. */
function quietConsole(): { warns: string[]; restore: () => void } {
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  const warns: string[] = [];
  console.log = () => {};
  console.warn = (...parts: unknown[]) => warns.push(parts.join(" "));
  console.error = () => {};
  console.debug = () => {};
  return { warns, restore: () => Object.assign(console, original) };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await sleep(5);
  }
}

const PING = JSON.stringify({ type: "ping" });

Deno.test("each bridge client is pinged on a steady rhythm, until it leaves", async () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const { socket, sent } = fakeSocket();
  manager.setKeepaliveIntervalMs(10);
  try {
    const clientId = manager.addClient(socket, "watch-1");
    await until(() => sent.includes(PING));
    manager.removeClient(clientId);
    const atLeave = sent.length;
    await sleep(35);
    assertEquals(sent.length, atLeave, "nothing more once the client is gone");
  } finally {
    manager.setKeepaliveIntervalMs(30_000);
    quiet.restore();
  }
});

Deno.test("a keepalive that cannot be sent is logged, never thrown", async () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const { socket, raw } = fakeSocket();
  // A socket whose send throws: the timer has to survive it.
  raw.send = () => {
    throw new Error("gone");
  };
  manager.setKeepaliveIntervalMs(10);
  try {
    const clientId = manager.addClient(socket, "watch-1");
    await until(() => quiet.warns.some((line) => line.includes("Keepalive")));
    assert(manager.isDeviceConnected("watch-1"), "the client stays");
    manager.removeClient(clientId);
  } finally {
    manager.setKeepaliveIntervalMs(30_000);
    quiet.restore();
  }
});

Deno.test("a ping or a pong from the bridge is taken quietly", () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const { socket, raw } = fakeSocket();
  const clientId = manager.addClient(socket);
  try {
    deliver(raw, { type: "ping" });
    deliver(raw, { type: "pong" });
    assertEquals(quiet.warns, []);
  } finally {
    manager.removeClient(clientId);
    quiet.restore();
  }
});

Deno.test("a message that is not a reading reaches whoever listens for it, and is only warned about when nobody does", () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const { socket, raw } = fakeSocket();
  const clientId = manager.addClient(socket);
  const heard: Array<[string | undefined, Record<string, unknown>]> = [];
  const stop = manager.onMessage((deviceId, message) => {
    heard.push([deviceId, message]);
  });
  const ack = {
    type: "audio_ack",
    device_id: "phone",
    id: "a1",
    status: "done",
  };
  try {
    deliver(raw, ack);
    assertEquals(heard, [["phone", ack]]);
    assertEquals(quiet.warns, [], "a listener's message is not malformed");

    stop();
    deliver(raw, { ...ack, id: "a2" });
    assertEquals(heard.length, 1, "a listener that stopped is not called");
    assertEquals(
      quiet.warns.length,
      1,
      "with nobody listening it is only warned about",
    );
  } finally {
    manager.removeClient(clientId);
    quiet.restore();
  }
});

Deno.test("sendMessage reaches a device's client, and says when the device is not connected", () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const { socket, sent } = fakeSocket();
  const clientId = manager.addClient(socket, "phone");
  try {
    assertEquals(manager.sendMessage("phone", { type: "x", n: 1 }), true);
    assertEquals(sent, [JSON.stringify({ type: "x", n: 1 })]);
    assertEquals(manager.sendMessage("tablet", { type: "x" }), false);
  } finally {
    manager.removeClient(clientId);
    quiet.restore();
  }
});

Deno.test("the device tool's list includes a device an app reports for", async () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const { socket } = fakeSocket();
  const clientId = manager.addClient(socket, "phone");
  const ctx = {
    toolCallId: "t1",
    conversationId: "c1",
    config: {
      bleSettings: {
        devices: [
          { id: "phone", name: "Phone", type: "phone", enabled: true },
        ],
      },
    },
  } as unknown as ToolContext;
  try {
    const result = await bleDeviceTool.execute({ action: "list" }, ctx);
    assertEquals(result.isError, false);
    assertStringIncludes(result.content, "Connected devices:");
    assertStringIncludes(result.content, "- Phone (phone, id: phone)");
  } finally {
    manager.removeClient(clientId);
    quiet.restore();
  }
});

Deno.test("a device with no profile is added from its capabilities, as its bridge names and types it", async () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const dir = await Deno.makeTempDir();
  const { socket, raw } = fakeSocket();
  const clientId = manager.addClient(socket);
  try {
    manager.setDataRoot(dir);
    deliver(raw, {
      type: "capabilities",
      device_id: "phone",
      name: "Phone",
      kind: "phone",
      streams: [{ id: "gps", label: "Location" }],
    });
    await manager.flush();
    const device = (await loadBLESettings(dir)).devices.find((d) =>
      d.id === "phone"
    );
    assertEquals(device?.name, "Phone");
    assertEquals(device?.type, "phone");
    assertEquals(device?.enabled, true);
    assertEquals(Object.keys(device?.streams ?? {}), ["gps"]);
    assertEquals(manager.connectedDeviceIds, ["phone"]);
  } finally {
    manager.removeClient(clientId);
    await Deno.remove(dir, { recursive: true });
    quiet.restore();
  }
});

Deno.test("a profile that exists keeps its name and type, and only gains streams it lacks", async () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const dir = await Deno.makeTempDir();
  const { socket, raw } = fakeSocket();
  const clientId = manager.addClient(socket);
  try {
    await saveBLESettings(dir, {
      devices: [{ id: "watch-1", name: "Mine", type: "mine", enabled: true }],
    });
    manager.setDataRoot(dir);
    deliver(raw, {
      type: "capabilities",
      device_id: "watch-1",
      name: "Theirs",
      kind: "watch",
      streams: [{ id: "hr" }, { id: "gps" }],
    });
    await manager.flush();
    const device = (await loadBLESettings(dir)).devices[0];
    assertEquals(device.name, "Mine");
    assertEquals(device.type, "mine");
    assertEquals(Object.keys(device.streams ?? {}).sort(), ["gps", "hr"]);
  } finally {
    manager.removeClient(clientId);
    await Deno.remove(dir, { recursive: true });
    quiet.restore();
  }
});

Deno.test("two announcements that arrive together are both written down", async () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const dir = await Deno.makeTempDir();
  const { socket, raw } = fakeSocket();
  const clientId = manager.addClient(socket);
  try {
    manager.setDataRoot(dir);
    deliver(raw, {
      type: "capabilities",
      device_id: "phone",
      kind: "phone",
      streams: [{ id: "gps" }],
    });
    deliver(raw, {
      type: "capabilities",
      device_id: "watch-2",
      kind: "watch",
      streams: [{ id: "hr" }],
    });
    await manager.flush();
    const devices = (await loadBLESettings(dir)).devices;
    assertEquals(devices.map((d) => d.id).sort(), ["phone", "watch-2"]);
    assertEquals(
      Object.keys(devices.find((d) => d.id === "phone")?.streams ?? {}),
      ["gps"],
    );
    assertEquals(
      Object.keys(devices.find((d) => d.id === "watch-2")?.streams ?? {}),
      ["hr"],
    );
  } finally {
    manager.removeClient(clientId);
    await Deno.remove(dir, { recursive: true });
    quiet.restore();
  }
});

Deno.test("a name and a type are kept to one short line, and fall back to the id and 'unknown'", async () => {
  const manager = getWearableConnectionManager();
  const quiet = quietConsole();
  const dir = await Deno.makeTempDir();
  const { socket, raw } = fakeSocket();
  const clientId = manager.addClient(socket);
  try {
    manager.setDataRoot(dir);
    deliver(raw, {
      type: "capabilities",
      device_id: "phone",
      name: "  My\nPhone\t ",
      kind: "x".repeat(100),
      streams: [],
    });
    deliver(raw, { type: "capabilities", device_id: "tag-1", streams: [] });
    await manager.flush();
    const devices = (await loadBLESettings(dir)).devices;
    const phone = devices.find((d) => d.id === "phone");
    assertEquals(phone?.name, "My Phone");
    assertEquals(phone?.type.length, 64);
    const tag = devices.find((d) => d.id === "tag-1");
    assertEquals(tag?.name, "tag-1");
    assertEquals(tag?.type, "unknown");
  } finally {
    manager.removeClient(clientId);
    await Deno.remove(dir, { recursive: true });
    quiet.restore();
  }
});

Deno.test("an empty batch is a keepalive: it does not make the device seen", async () => {
  const cache = getWearableDataCache();
  try {
    cache.ingest("quiet-1", []);
    assertEquals(cache.getDevice("quiet-1"), undefined);

    cache.ingest("quiet-1", [
      { type: "battery", percent: 50, timestamp: Date.now() },
    ]);
    const seen = cache.getDevice("quiet-1")?.lastSeen;
    assert(seen !== undefined && seen > 0, "a reading makes the device seen");

    await sleep(5);
    cache.ingest("quiet-1", []);
    assertEquals(
      cache.getDevice("quiet-1")?.lastSeen,
      seen,
      "an empty batch leaves it where it was",
    );
  } finally {
    cache.removeDevice("quiet-1");
  }
});

Deno.test("a device may announce a stream nobody here knows: it is written down under its declared name, and its readings are shown", async () => {
  const manager = getWearableConnectionManager();
  const cache = getWearableDataCache();
  const quiet = quietConsole();
  const dir = await Deno.makeTempDir();
  const { socket, raw } = fakeSocket();
  const clientId = manager.addClient(socket);
  try {
    manager.setDataRoot(dir);
    deliver(raw, {
      type: "capabilities",
      device_id: "hub-1",
      kind: "sensor",
      streams: [
        { id: "co2_ppm", label: "CO₂" },
        { id: "has space", label: "A name that cannot work" },
        null,
      ],
    });
    await manager.flush();
    const device = (await loadBLESettings(dir)).devices.find((d) =>
      d.id === "hub-1"
    );
    assertEquals(Object.keys(device?.streams ?? {}), ["co2_ppm"]);
    assertEquals(device?.streams?.co2_ppm.label, "CO₂");
    assertEquals(device?.streams?.co2_ppm.xmlTag, "co2_ppm");

    deliver(raw, {
      device_id: "hub-1",
      readings: [
        { type: "co2_ppm", ppm: 620, timestamp: Date.now() },
        null,
      ],
    });
    const state = cache.getDevice("hub-1");
    assert(state !== undefined, "a reading of any stream is kept");
    assertEquals(renderStreamValue("co2_ppm", state, cache), "620");
  } finally {
    manager.removeClient(clientId);
    cache.removeDevice("hub-1");
    await Deno.remove(dir, { recursive: true });
    quiet.restore();
  }
});
