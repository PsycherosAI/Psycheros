---
title: Audio
---

Voice calls let you talk to the entity out loud, like a phone call. You speak,
the entity answers by voice, and the whole exchange flows into your open
conversation. Voice call messages show up with a `[Voice Chat]` prefix in
context.

Settings > Audio has three tabs:

- **Profiles** — the services Psycheros can use. _Voices_ are how the entity
  sounds (one speech service each). _Listening_ is what turns sound into words.
- **Calls** — which voice a call speaks with, which listening service hears you,
  and how a call behaves.
- **Clips** — which listening service hears audio clips and files, and how long
  those recordings are kept.

### Getting Started

1. Go to **Settings > Audio > Profiles**.
2. Under **Voices**, click **Add a voice**. Pick a speech service, enter its key
   and settings, and click **Save voice**. **Test voice** speaks a line with
   what is in the form.
3. Under **Listening**, click **Add a listening service**. The browser's own
   speech recognition is free and needs no key: it works during calls only.
4. Open the **Calls** tab, switch on **Enable voice calls**, and pick the voice
   and the listening service a call should use.
5. A phone-call button appears in any open conversation — tap it to start
   talking.

One important thing up front: **depending on your OS, your browser needs to
consider Psycheros a "secure" site before it'll let the mic work.** That means
one of: `http://localhost:3000`, any `https://` address (like a Tailscale or
Cloudflare tunnel), or the desktop app. If you open Psycheros over plain
`http://<your-LAN-ip>:3000` from another computer, the browser may silently
refuse mic access — no prompt, no error, just nothing. If the call button
doesn't seem to do anything, this is the first thing to check.

### Voices (text-to-speech)

A voice is one speech service:

- **Minimax**: needs an API Key, (optional) Group ID, and Voice ID. Note:
  Minimax deletes voices that haven't been used in 7 days; see the voice's
  **Keep-alive** setting if you go this route; also Minimax is confusing af with
  their documentation and UI, API voice cloning is what you want.
- **ElevenLabs**: needs an API Key, Voice ID, and a Model (defaults to
  `eleven_multilingual_v2`, which is solid).
- **OpenAI**: needs an API Key, a Voice name (like `alloy` or `nova`), and the
  Base URL — there's no built-in preset, so you type `https://api.openai.com/v1`
  yourself. The model defaults to `tts-1`.
- **Custom endpoint (OpenAI-compatible)**: any server that speaks the
  `/audio/speech` shape — Kokoro or Chatterbox running locally, or a remote
  endpoint anywhere. Put in the Base URL (a local server is usually something
  like `http://localhost:8000/v1`) and the voice/model your server expects.

A voice's page also holds its pronunciation list, a playback effect, and **Test
voice**.

### Listening (speech-to-text)

A listening service turns sound into words. Where each works is written on its
card:

- **Browser speech recognition** — free, no API key, and your audio never leaves
  the browser. Calls only: it listens to the live microphone, so it cannot be
  handed an audio clip. The catch: it relies on your browser vendor's cloud
  service under the hood, which **censors swear words** on Chrome, and it can be
  a bit flaky on Android. Fine for trying things out, less ideal for daily use.
- **Deepgram** — recommended for reliability. Real-time streaming, no
  censorship, generous free tier. Needs an API Key; model defaults to `nova-2`.
  Words only.
- **OpenAI** — uses Whisper. A touch slower than Deepgram but very accurate.
  Needs an API Key and the Base URL (no built-in preset — type
  `https://api.openai.com/v1` yourself); model defaults to `whisper-1`. Words
  only.
- **Custom endpoint (OpenAI-compatible)** — any server speaking the
  `/audio/transcriptions` shape, local or remote. Enter the full address of its
  transcription endpoint exactly as the server's documentation gives it;
  Psycheros calls it as written with an audio file and a model. Words only.
- **ElevenLabs** — ElevenLabs' Scribe speech-to-text. Needs an API Key; model
  defaults to `scribe_v2`. Words only.
- **Google Gemini**, **Inworld**, **Speechmatics**, **AssemblyAI**, **Gladia** —
  these take a whole recording and return the words _and_ how they sounded
  (tone, emotion, background sounds). Clips only: too slow for a live call.

**Test** on a service's page makes one real request with what is in the form.

### Audio clips and files

Besides calls, you can send an audio clip, the way Telegram does it, or attach
an audio file (a song, a voice memo) to a message. It starts switched off: turn
on **Enable audio clips** on the **Clips** tab (Settings > Audio) to be able to
record. The microphone needs the same secure site a call does (see above).

- **Record a clip.** The Send button stays the Send button. With audio clips
  enabled, **press and hold** it: it turns into the microphone and records —
  with the box empty, or with a message already typed (ambient sound plus an
  explanation, for example). When you let go, the clip waits under the box until
  you press **Send**. Slide left while holding to throw it away, or slide up to
  lock it and keep recording without holding — there ✓ keeps the clip and ×
  throws it away. A quick tap is only a tap.
- **Change your mind.** A clip that waits under the box has its own ×. Until you
  press Send, nothing has gone to the entity.
- **Attach a file.** Tap **+** and choose **Audio file**. It waits under the box
  until you press Send; you can play it first and type something beside it.

**Who listens.** A recording can't be read; something has to turn it into words
first. That happens once, right before your message goes out. On the **Clips**
tab, **Listened to by** picks the listening service (anything that can be handed
a recording — the browser's own recognition cannot). If your active model has
**Accepts audio** switched on, the model hears clips itself instead. Whatever
the listener returns is what the entity reads, word for word. Holding Send
records nothing until something can hear a clip — the **Clips** tab says so when
nothing can yet. Under your clip in the conversation, **What was heard** shows
you the same text, right under the player. If nothing could listen (a service
was down, for example), the clip says so and offers **Try again**.

**Keeping recordings.** Clips and files are kept for **7 days** by default and
then deleted — change that or delete them now on the **Clips** tab. Pick
**Never** to keep them (a kept hum or melody can be reused later). Only these
recordings are ever deleted: it never touches the conversation.

**Clips from the entity.** With **Enable audio_clips tool** switched on, the
entity can answer in an audio clip of their own, spoken in the voice chosen
under **Voice for entity's audio clips** (the voice calls use, until you pick
one). It appears under the tool call that made it and never plays by itself —
click it to play. The entity's clips are kept, like generated images.

### Behavior

These tune how a voice call actually feels. The defaults are sensible; you
probably won't need to touch most of them.

- **Context Window (tokens)**: how much conversation the entity "remembers"
  mid-call. Default 64k. Lower if you want faster calls; raise if the entity
  starts losing the thread in long chats.
- **VAD Threshold**: how sensitive the silence detector is. Higher means the
  entity needs a clearer pause before it assumes you're done talking (good for
  noisy rooms). Lower is more responsive but may cut you off mid-thought.
  Default is 0.5.
- **End-of-turn silence (seconds)**: how long a pause counts as "they're done."
  Default 1.5s. Server-side STT only.
- **Phrase debounce (milliseconds)**: only matters with Browser STT, which fires
  a "final" result at every natural breath. This batches those fragments into
  one utterance so you don't get sent off mid-sentence. Default 1200ms.
- **Idle Timeout (seconds)**: the call auto-ends after this much silence.
  Default 5 minutes.
- **Disable LLM reasoning/thinking** — on by default, reduces latency.
- **Voice effects**: a couple of easy voice-effects to add in case you're stuck
  with a low-quality TTS; sometimes it sounds better to lean into it than try to
  make it crisp.
- **Custom Instructions**: anything you want the entity to know only during
  voice calls (from the entity's perspective, e.g. "I should speak in shorter
  sentences on Voice Chat.").

### TTS Pronunciation

For difficulties with pronunciation, add entries to map the written word to a
phonetic spelling so the TTS engine gets it right — for example, "Psycheros" →
"sy-KEH-ros".

### STT Corrections

When speech-to-text consistently mishears a word, this maps the misheard version
to the correct one; helpful for spoken names.

### TTS Keep-Alive

Some providers (Minimax in particular) delete voices that go unused for about a
week. If you set a keep-alive interval (in days), Psycheros pings the voice on
schedule so it sticks around. Leave at 0 (disabled) if your provider doesn't do
this.

### Debug

If something's not working — no audio, garbled sound, the call won't start —
turn on the **voice chat debug panel** here. It captures the whole pipeline (mic
permission, connection events, state changes, TTS frame arrival) into a
copy-paste-friendly log. Great for support threads.

### Hold to Talk (Push-to-Talk)

By default, voice chat is hands-free. However, if you'd rather control when your
speech is heard, turn on Hold to Talk by pressing 🎙️ during a call, then press
the **HOLD TO TALK** button while speaking, and release to send your message.

You can configure additional keys in **Settings > Audio > Hold to Talk > Key
bindings**. The default is Space.

### Yin Yang Mode

_~~hey how you doin lil mama let me whisper in ya ear~~_

During a call, the ☯ button switches to **typing instead of speaking**, in case
you would like to type but still have the entity use their voice. Helpful in
quiet situations when you're wearing headphones.
