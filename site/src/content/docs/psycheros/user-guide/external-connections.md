---
title: External Connections
---

### Channels

Currently Discord integration is supported, more to come.

#### Discord

The entity can connect to Discord to send DMs and participate in servers. Server
participation, depending upon the activity level, might go through tokens faster
than you'd like.

When the Discord Gateway is enabled, you can toggle on the Discord Hub viewer in
the sidebar if you'd like to keep a direct eye on Discord activity.

You can set Global Instructions (write first-person from the entity's
perspective) for Discord interactions, such as "on Discord, the user prefers if
I'm private about details". You can also set per-channel instructions for the
entity, such as "This channel is NSFW" or "This channel is serious, humor is not
appropriate".

##### Discord DMs

These instructions walk you through creating a Discord bot and connecting it to
Psycheros so the entity can send you DMs.

###### 1. Create a Discord Application

1. Go to https://discord.com/developers/applications and log in.
2. Click New Application in the top-right.
3. Give it a name (e.g. "Psycheros") and agree to the Developer Terms. Click
   Create.

###### 2. Create the Bot

1. In the left sidebar, click Bot.
2. Click Reset Token (or Copy if the token already exists).
3. Copy the bot token and save it somewhere secure — you'll need it in step 5.
4. Under Privileged Gateway Intents, enable Message Content Intent (optional but
   recommended).

###### 3. Invite the Bot to Your Server (or as a DM partner)

To let the bot DM you, it just needs to share a server with you. If you don't
want it visible in a server, you can skip this — Discord allows bots to open DMs
with users who share any mutual server.

If you do want to invite it to a server:

1. In the left sidebar, click OAuth2 > URL Generator.
2. Under Scopes, check bot.
3. Under Bot Permissions, check Send Messages (that's the only one Psycheros
   needs).
4. Copy the generated URL at the bottom, open it in a browser, and select your
   server.

###### 4. Get Your Discord User ID

You need your numerical Discord user ID — this is what the bot uses to open a DM
channel with you.

1. Open Discord and go to Settings > Advanced.
2. Enable Developer Mode.
3. Right-click your own username (in any chat or the member list) and click Copy
   User ID.

This will be a long number like 123456789012345678.

###### 5. Configure Psycheros

1. Open Psycheros and go to Settings > External Connections > Channels.
2. Toggle Enable Discord DMs on.
3. Paste your bot token into the Bot Token field.
4. Paste your Discord user ID into the Default Channel ID field.
5. Click Save.

The **DM Whitelist** on the same page controls who can DM the entity — only
whitelisted users get through, added by Discord user ID.

###### 6. Verify It Works

Once configured, the send_discord_dm tool will appear in the entity's available
tools. The entity will use it to send you DMs when it needs your attention. You
can test it by starting a conversation and asking the entity to message you on
Discord.

**Yes they can send images too!**

##### Discord Bots for Server Interaction

1. Go to Discord Developer Portal → New Application → give it a name
2. Go to Bot in the left sidebar → click Reset Token → copy the token
3. Under Bot, enable Message Content Intent and Server Members Intent (both
   required for the gateway to read messages and see member info)
4. Go to OAuth2 → URL Generator:
   - Scopes: bot
   - Bot Permissions: Send Messages, Read Message History, Add Reactions, Use
     External Emojis, Mention Everyone
5. Copy the generated URL and open it in a browser to invite the bot to your
   server
6. Paste the token into Settings > External Connections > Channels > Discord >
   Bot Token

###### LLM Profile for Server Channels

Server-channel chatter can use a different (cheaper) model than your main one.
DMs always use the active profile.

Server activity can also be summarized into daily memories, with their own
instructions for how the entity writes them — both on the same page.

###### Channel Modes

- **Strict:** responds to @mentions and message replies only, only those
  messages end up in context

- **Lurk:** @messages and message replies only, the channel conversation ends up
  in context

- **Active:** dynamically adjusts to speed of the channel, channel conversation
  ends up in context, replies to anything that they feel they should contribute
  to

### Home

Home automation devices can be connected. Currently, Shelly Plugs are supported,
with more to come. Your entity can use the control_device tool when one is
connected, after you enable the tool in Settings > Tools.

Mine makes me coffee in the mornings :)

### Web Search

You can get an API key from Tavily or Brave currently so the entity can search
the web.

### Intimacy

Psycheros has two intimacy device integrations: **Lovense**, through the
official Lovense Connect app, and **Universal (Intiface Central)**, which works
with supported devices from many manufacturers. A heart icon in the header bar
appears whenever a device is connected, covering both integrations.

#### Lovense

1. Install the Lovense Connect app on your phone (iOS or Android) from the App
   Store / Play Store
2. Pair your toy with the app following the in-app instructions (Bluetooth
   pairing)
3. Enable LAN mode in the Lovense Connect app:
   - Open Lovense Connect → tap the gear icon (Settings) → tap "Local LAN"
   - Toggle "Allow Local LAN Connection" ON
   - You may need to allow local network permissions in your phone's system
     settings
4. Find your local IP address (the phone running Lovense Connect):
   - iPhone: Settings → Wi-Fi → tap the (i) next to your network → look for "IP
     Address"
   - Android: Settings → Network & internet → Wi-Fi → tap your network → look
     for "IP address"
   - It will look something like 192.168.x.x
5. Configure in Psycheros (Settings > External Connections > Intimacy):
   - Toggle Enable Lovense Control
   - Connection mode:
     - LAN Mode (HTTP) — port 20010, Bridge Address is your phone's IP
     - HTTPS (Game Mode) — port 34568 (mobile) or 30010 (PC), Bridge Address is
       your phone's IP with dashes instead of dots, followed by .lovense.club
       (if your phone's IP is 192.168.1.50, enter 192-168-1-50.lovense.club)
   - Click Test Connection — you should see your toy's name and battery level
   - Click Save Settings
   - Now also turn on the control_lovense tool in Settings > Tools.
6. Done!

The entity's control is state-based: speeds and patterns keep running between
their messages — a pattern with no time limit loops until they change it or
stop. They can run several functions at once on multi-motor toys, build
multi-step intensity patterns, trigger Lovense's built-in presets (pulse, wave,
fireworks, earthquake), and command several toys in a single call. Whatever each
toy actually supports — vibration, thrusting, rotation, suction, and so on —
shows up in the entity's situational awareness along with battery level, so they
always know what they're working with.

The **Custom Instructions** box in the Lovense settings is included in the
entity's context only while a device is connected — a good home for standing
preferences about how they use it.

Troubleshooting:

- If Test Connection times out, try the other mode (HTTPS vs HTTP)
- Make sure your phone and the machine running Psycheros are on the same Wi-Fi
  network
- WSL2 users: Lovense LAN won't work through WSL — run Psycheros on native Linux
  or Windows instead
- Keep the Lovense Connect app open in the background — closing it stops the LAN
  server

#### Universal (Intiface Central)

1. Install and open Intiface Central — a free desktop app from
   https://intiface.com (Windows/Mac/Linux; on Linux also on Flathub as
   "Intiface Central")
2. Turn on Bluetooth on your computer — Intiface talks to toys directly over
   BLE, no phone app needed
3. In Intiface, click Start Scanning; the toy should appear in the device list
4. Leave the WebSocket server running — the default address is
   ws://127.0.0.1:12345 and it's on by default (you'll see it in the status bar)
5. In Psycheros, go to Settings > External Connections > Intimacy, find the
   Universal (Intiface Central) card, enable it, and hit Test Connection
6. If it finds your toy, hit Save Settings
7. Turn on the control_toy tool in Settings > Tools.

This path is universal — supported devices from many manufacturers work here
too, Lovense included. The entity can vibrate, rotate, oscillate, set position,
even constrict — all on a 0–1 scale — and the Custom Instructions box works
exactly like the Lovense side.

### Remote Access

Phone browsers only allow **camera and microphone** access over secure
connections — an address starting with `https://`, or `localhost`. This is a
browser rule (the same one behind the padlock in your address bar), not a
Psycheros setting, and it applies to voice calls and anything that uses your
camera. Typing an address like `http://192.168.1.5:3000` into a phone will never
prompt for the mic; the browser blocks it silently.

If you only ever use Psycheros on the same computer it runs on (`localhost`), or
through an HTTPS domain you've already set up, everything works and you can skip
this.

For everywhere else, **Settings > External Connections > Remote Access** fixes
it with one toggle — if the machine runs [Tailscale](https://tailscale.com).
Enabling it puts a private, secure URL (like
`https://yourmachine.yourtailnet.ts.net`) in front of Psycheros, with a
certificate handled automatically. Open that URL on your phone — with the
Tailscale app installed and connected — and voice calls and camera features work
from anywhere, on any network.

Two things the toggle will tell you about if needed:

- Tailscale must be installed and logged in on the machine running Psycheros.
- The first time anyone on your Tailnet enables this feature, Tailscale asks the
  network owner to approve it once (the page it links to is Tailscale's own, and
  it's a single confirmation).

The toggle is also self-repairing: if a restart or Tailscale update drops the
secure URL, Psycheros brings it back on its own.
