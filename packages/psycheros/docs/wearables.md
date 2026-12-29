# Wearable Data Pipeline

`src/wearable/` handles sensor data from entity-plexus (an Android bridge app)
on behalf of the devices it reports for — a watch it holds over Bluetooth, or
the phone itself. It is separate from the DeviceBridge (which serves web BLE
gateway clients with a different protocol). Two singleton services:

- **WearableConnectionManager** (`connection-manager.ts`) — WebSocket
  connections from entity-plexus, fire-and-forget command push, implicit device
  registration from first inbound message. Discovers data streams from incoming
  readings and an optional capabilities message, persists them to device
  profiles in `.psycheros/ble-settings.json`, and adds a profile for a device
  whose bridge announces it before it has one (see "Bridge socket").
- **WearableDataCache** (`cache.ts`) — latest sensor reading per type per
  device, synchronous `getSnapshot()` for zero-latency SA reads.

The `ble_device` tool and `/api/device/command` endpoint try DeviceBridge first,
then fall back to WearableConnectionManager. The wearable cache is included in
`DeviceCacheSnapshot.wearableDevices` for SA reads.

## Bridge socket

One client is one WebSocket, and it may report for several devices.

- **Keepalive.** Every 30 s the server sends `{"type":"ping"}` on each client
  socket. Deno's `WebSocket` has no protocol-level ping to send, so the ping is
  a small message; its job is that whatever sits between the bridge and the
  daemon never sees a quiet connection. An inbound `{"type":"ping"}` or
  `{"type":"pong"}` is taken quietly. No client is dropped for staying silent.
- **The push is cleared where the client leaves.** It lives on the client
  (`keepaliveTimer`), cleared in `removeClient` and `closeAll`, and its body
  never throws — an error loose in a timer takes the daemon down.
- **Devices add themselves.** A capabilities message for a `device_id` with no
  profile creates one: `id` from the message, `name` from its optional `name`
  (else the id), `type` from its optional `kind` (else `"unknown"`), enabled,
  with the announced streams. A profile that exists is never changed by this; a
  person who wants a device gone switches it off, and the Settings page says so.
- **Writes take turns.** Every change this module makes to `ble-settings.json`
  goes through one promise chain (`updateProfile`): two messages can arrive on
  one socket together, and each save writes the whole file. `flush()` resolves
  once the writes queued so far have finished.
- **An empty readings batch is a keepalive.** It is accepted, and it does not
  count as seeing the device — `lastSeen` moves only on a real reading.
- **Messages that are someone else's.** Anything inbound that is neither a
  reading, a capability, a ping nor a pong is handed to the listeners registered
  with `onMessage(handler)` — a plugin's own protocol with its bridge — and only
  logged when nobody listens. `sendMessage(deviceId, payload)` sends arbitrary
  JSON to a device's client. The manager never reads inside those messages.

## Stream discovery and SA injection

Data streams (sleep, hr, accel, etc.) are discovered dynamically when readings
arrive — either from an explicit capabilities message or auto-detected from
incoming data. Each stream gets a `BLEStreamConfig` entry (label, xmlTag,
enabled) on the device's profile. The user configures XML tag names and
per-stream on/off toggles in two UIs: the Bridge devices tab (per-device stream
config) and SA settings (global toggle view). The entity loop's
`formatWearableData()` renders a `<wearable_data>` block in the SA XML using
each stream's configured xmlTag, only including enabled streams with fresh
readings (< 5 min).

**Any stream is a stream.** A reading is whatever a device sends with a `type`
and a `timestamp`; the store (`cache.ts`) keeps the newest reading per type
under `DeviceSensorState.readings`, and nothing here knows a fixed list of
types. What a `type` must be is decided in `reading.ts` (`isStreamId`): a short
plain word, and never a name every object already has (`__proto__` above all),
because the type becomes a key and, until a person names it otherwise, an XML
tag. Anything that is not a reading is dropped when the batch arrives.

Six stream types (sleep, hr, accel, battery, gps, screen) have renderers of
their own in `sa-formatters.ts`. Any other reads as what it sent, without `type`
and `timestamp`: one plain value reads as the value alone
(`<oxygen>97</oxygen>`); several, or one with a shape of its own, read as
`name=value` (`<air>temp=21.4, humidity=60</air>`); and a reading that says
nothing is left out. A `gps` reading may carry a `label` — a place name or
address the bridge worked out — and an `accuracy` in metres. The label is shown
ahead of the coordinates
(`<gps_location>Home — 1234 Main St [47.6,-122.3]</gps_location>`), kept to one
line of at most 120 characters.

**A new stream's name and tag** come from `getDefaultStreamConfig`. The six
known types have fixed ones; any other takes the label its bridge declared in
the capabilities message (else its id made readable, `heart_rate` → "Heart
rate") and a tag made from its id (`co2 level` → `co2_level`). An entry that
already exists is never changed by this.

**Connection status** is tracked by
`WearableConnectionManager.connectedDeviceIds` and surfaced in the Bridge
devices and SA settings UIs with Connected/Disconnected badges.

## Event rules (webhooks)

The SA settings page has a Webhooks tab that lets the user define rules that
trigger Pulses when sensor readings match conditions. Each rule has a single
condition (stream ID + operator: `changes_to`, `goes_above`, `goes_below` +
value) and a single action (`Run Pulse`). The `EventRulesEngine`
(`event-rules-engine.ts`) evaluates incoming readings from
`WearableConnectionManager.handleMessage()` (after `cache.ingest()`), calling
`PulseEngine.triggerPulse(rule.action.pulseId, "data_event")` on match. A rule
compares the value `extractReadingValue` finds: one number or word for the four
streams that have it (sleep, hr, battery, screen) and, for any other stream, its
value when it carries exactly one. Sustained tracking
(`condition.sustainedMinutes`) requires the condition to hold continuously
before firing; cooldown prevents re-triggering within `cooldownMinutes`. Types
and persistence live in `event-rules.ts`. Config persists across device
disconnects — all registered devices are always visible and editable regardless
of connection state.

## Production vs localhost routes

The wearable endpoints are registered under two path sets: `/api/device/stream`
and `/api/device/data` are for localhost/dev (no auth proxy);
`/api/ingest/stream` and `/api/ingest` are for production behind the proxy's
`client_credentials` bearer auth — the access-control rule only allows
authenticated requests on `/api/ingest`. Both path sets delegate to the same
handlers. Route registration is in `server.ts` `handleAPIRoute()`. The endpoint
protocol is documented in [`api-reference.md`](api-reference.md) ("Wearable Data
Streaming").
