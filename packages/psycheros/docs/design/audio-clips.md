# Feature Design Doc: Audio clips and files

Status: built 2026-11-25, restructured 2026-11-26 (Audio settings split into
Profiles / Calls / Clips) and committed the same day, after the owner's look.
Video is shelved for a later update.

Related: [`image-library.md`](image-library.md) (the two-part export the audio
files stay out of), [`../VOICE_CHAT_UX.md`](../VOICE_CHAT_UX.md) (the live-call
pipeline whose STT and TTS this reuses).

## Problem / Motivation

People want to send the entity their voice, not only typed text: how something
was said (sarcasm, tears, out of breath) and what was around (a dog, the sea)
never survives a plain transcript. They also want to share music and have it
described, and they want the entity to answer in a clip that plays in the
thread. Today the conversation takes images only; the entity's own
text-to-speech exists but only inside live calls.

## Goals & Non-goals

- Goals:
  - Hold-to-record audio clips from the message box, Telegram-style.
  - Uploaded audio files (music, voice memos) through the `+` sheet.
  - One understanding call per clip or file, by a source the person picks;
    whatever that source returns is what the entity reads, word for word.
  - An entity tool that renders a reply as a clip; it plays on click only.
  - Files the container keeps and the entity export never carries.
- Non-goals (this round): video (shelved 2026-11-26 for a later update), music
  generation (a Suno plugin later), Discord voice messages, the avatar's mouth
  moving for clips played in the thread, native audio input riding a live turn.

## Current-state audit

- Message box markup exists in four copies: `renderInputArea()`
  (`templates.ts:3401`) and three inline templates in `psycheros.js` (new
  conversation `:1131`, after delete `:4182`, home view `:5940`). All hardcode
  `accept="image/*"`.
- Image attachments: `POST /api/chat-attachments` (`routes.ts:9127`, no type or
  size check), then `resolveChatAttachment` (`routes.ts:740`) at send time
  builds `[USER_IMAGE: …]`, rendered by the regex at `templates.ts:3145`. Images
  are the only attachment kind.
- Live-call STT: `transcribe(pcm16, profile)` (`voice/stt.ts:197`) takes 16 kHz
  PCM only; providers Deepgram, OpenAI-compatible, custom. `pcm16ToWav`
  hardcodes 16 kHz. TTS: `streamTTS` yields 24 kHz PCM.
- The "Multimodal" checkbox on a model profile is the images toggle
  (`multimodal`), read in five places (chat attachments, voice camera frames,
  Discord images, profile save, settings normalisation).
- Captioning profiles (`CaptionerConfig`) describe images over Google AI Studio
  (native `generateContent`), OpenRouter or a custom endpoint.
- `MessageMetadata.image` is the sidecar that attaches a generated image to a
  tool-result message; `renderGeneratedImageSibling` renders it.
- The shipped container keeps `.psycheros` and entity-core's `data` only
  (`Dockerfile`). Entity exports bundle named folders under `.psycheros`, never
  a whole tree.

## Design decisions

- **The understanding call runs on the server at send time, like image
  captioning.** One path for every surface that later sends audio, and no
  provider key ever reaches the browser. Rejected: a browser-side pre-pass
  (duplicates every provider in the client and leaks keys).
- **One call, by one listening service, and its answer is kept word for word.**
  The active model listens itself when its "Accepts audio" toggle is on;
  otherwise the Clips tab's pick does — one listening profile. The host never
  splits the answer into fields and never adds a note of its own. Rejected: STT
  plus a second describing call (owner: wasteful), and any labelled field layout
  (owner: "let the provider decide what that looks like").
- **Every service that turns sound into words is the same kind of thing — a
  listening profile.** The browser's own speech recognition, Deepgram, an
  OpenAI-compatible or self-hosted speech server, ElevenLabs, Google Gemini,
  Inworld, Speechmatics, AssemblyAI and Gladia all sit in one list. What a
  service can do is a fact about its provider (`LISTENING_PROVIDERS`): whether
  it can run inside a call, whether it can be handed a recording, whether it
  returns words only or words and how they sounded. The browser's recognition
  hears the live microphone only, so it can never listen to a clip. Rejected
  (2026-11-26, owner): a tick for audio on the Vision page's captioning profiles
  — "not what I asked for; incredibly confusing"; four kinds of listener in
  three places was the confusion.
- **The marker keeps the answer inside the brackets:**
  `[USER_AUDIO: /audio/<id>.wav | audio clip, 0:41 | <answer>]`, uploads reading
  `audio file, <name>, 3:12`. The kind and length describe the file, not the
  answer. An answer runs onto one line and is capped at the same 4000 characters
  as Discord attachment markers. When nothing was heard the marker stands
  without an answer and a note closes the whole message — a failure text may
  hold brackets of its own, so its end is the end of the content, never a
  bracket:
  `[USER_AUDIO: … | audio clip, 0:20] <typed text> (not understood
  yet: <why>)`.
  A words-only service that returns nothing is recorded as "No words were
  recognised."; the turn still runs — the clip was still sent.
- **Clips are 16 kHz mono WAV.** The browser already turns the mic into exactly
  those bytes for calls; WAV is the one format every source takes and every
  browser plays. No server decoder, so Linux, Mac and Windows behave alike.
- **Uploaded files keep their original bytes for playback.** The browser also
  sends a 16 kHz WAV rendition, which is what the sources read — a describing
  model takes WAV or MP3 only, and an iPhone voice memo is neither. The
  rendition lives beside the original until purged.
- **Recording leaves the signal alone.** Noise suppression, echo cancellation
  and auto gain are off: suppression erases the dog and flattens a whisper,
  which is the part the person wanted carried.
- **Send turns into the microphone only while it is held.** The slot always
  holds Send — there is no microphone in the chat bar's markup (owner,
  2026-11-26: "It should NEVER default to being a microphone button"; a first
  cut that swapped Send for a microphone in an empty box was rejected the same
  day). With _Enable audio clips_ on AND something that can hear a clip
  (`GET /api/audio/status` → `micAvailable`, both conditions; the page sets
  `body.mic-available`), a press on Send turns the button into the microphone
  (`is-hold-mic`) — at once over an empty box, where a tap does nothing; only
  once the hold counts when there is text, because a tap then sends. Held past
  220 ms it records and the recording bar takes over: slide left to throw the
  clip away, slide up to lock it and let go. With an attachment waiting, the
  Stop button or a live call, Send is only Send; the Stop button's logic is
  never touched, and one mic has one owner. Enter or Space on the focused Send
  button (box empty) starts a recording that runs on its own, for keyboards.
- **A kept clip waits for Send; recording never sends by itself** (owner: "what
  if you wanna add text to the text box too"). Letting go — or Done, once locked
  — stores the clip and attaches it under the box the way a picked file is
  attached (player, `audio clip, 0:05`, a remove button). The person presses
  Send, alone or with a message typed beside it (marker and text travel in one
  message), or removes the clip. So a clip can be ambient sound with a typed
  explanation, and a change of mind costs nothing: slide left, ×, Escape, or the
  remove button on the waiting clip.
- **The word is "audio clip", never "voice clip"** (owner, 2026-11-26) — for the
  person's clips and the entity's alike, in copy, markers, code and docs.
  "Voice" stays for voice calls and for the voice a clip is spoken in. The
  entity's tool is `audio_clip`: today it sends text-to-speech in the call's
  voice; the name leaves room for other kinds of audio without a new tool.
- **In the thread, the player is ours and the answer is in the open.** The
  browser's own audio control cannot be recoloured, so `audio.js` dresses every
  clip's `<audio>` as it lands: a round button, a seek bar and the time, in a
  capsule that takes its colours from the theme tokens. The clock counts down
  what is left to hear, and at rest reads the same rounded length as the label
  under it. _What was heard_ sits under the player as plain text — never a
  disclosure to open first (owner: "makes it hard to know what was said in a
  glance").
- **One copy of the message box.** `composerMarkup()` in `templates.ts` is
  rendered on first load and carried as `<template id="composer-template">`; the
  places the page script rebuilds the chat view read that template
  (`composerHtml()`).
- **Retention is the only thing that deletes a person's audio.** Clips and
  uploads go after 7 days by default, never when set to "never", plus a purge
  button. Deleting a conversation removes database rows only, as it always has.
  The entity's own clips never age out.
- **The entity's clip is a sidecar on the tool-result message**, the way a
  generated image is, so it survives re-renders and carries no path in the
  transcript. It is spoken in the voice calls use. It is the speech service's
  own rate (24 kHz — `TARGET_SAMPLE_RATE` in `voice/tts.ts`), not a clip's 16
  kHz; a header with the wrong rate plays slow and low. `audio_clip` is offered
  only where a clip can be heard and made: a voice is set up, no live call holds
  the conversation, and the turn is not a Discord turn.

## Settings > Audio: Profiles, Calls, Clips (2026-11-26)

The first cut put the listening source in a dropdown on the voice-profile hub
and the dedicated services in a form. The owner found it "extremely confusing"
and asked for tabs where services are hooked up once and the call settings say
what does what. The voice profile — one object bundling speech, hearing and call
behaviour — was split.

- **Profiles** — cards in two groups. _Voices_: one speech service each, how the
  entity sounds. _Listening_: one service each, what turns sound into words. A
  card's line says the service, what it returns ("words only" or "words and how
  it sounded") and where it works ("calls only", "clips only", "calls and
  clips"); a badge marks what a call or the clips use. A card opens the
  profile's own page (voice: speech service, how it speaks, pronunciation,
  keep-alive; listening: service and key, call languages, corrections).
- **Calls** — the on switch, _Speaks with_ (the voices), _Hears with_ (the
  listening that can run in a call), each saved the moment it changes; hold to
  talk, live camera frames, a collapsed _Advanced call settings_ with one Save,
  and Debug.
- **Clips** — _Enable audio clips_ (off until the person turns it on; the line
  under it says what holding Send does, and that it records nothing while it is
  on but nothing can hear a clip); _Listened to by_ (the listening that can be
  handed a recording), or a line saying the active model listens itself; then,
  in the same section, the `audio_clip` tool's on/off switch ("Enable
  audio_clips tool, allows entity to send audio clips" — the same switch
  Settings > Tools holds) and "Voice for entity's audio clips" (owner,
  2026-11-26: the switch "should be in the Clips tab" and "a dropdown to choose
  the voice there too", but not "its own dedicated section"); _Keeping
  recordings_, worded so only recordings people send expire.

### How it works inside

- **Saved shape** (`voice-settings.json`, `format: 2`): `voices: TtsProfile[]`,
  `listening: SttProfile[]`, `calls: CallSettings` (the two picks plus the
  behaviour that used to be per profile), `clipVoiceId` (the voice the entity's
  clips are spoken in; null = the one calls use), and the top-level switches.
  `audio-settings.json` holds only `{ enabled, listener, retentionDays }` —
  `enabled` is the audio-clips switch, off by default.
- **`VoiceProfile` stays the runtime type.** The call pipeline, the session
  manager, `streamTTS`, `transcribe` and the call view still take one object; it
  is composed at read time (`composeCallProfile`). `transcribe()` knows only the
  call-capable providers; the clip-only services are dispatched on the profile
  itself (`listenWith`).
- **Saving is an overlay, never a whole-object round trip.**
  `POST /api/voice/settings` carries only the switches, the call settings and
  the clip voice; voices and listening profiles go through their own upsert
  routes. A masked API key means "the saved one" and is restored by id with one
  recursive walk; a new profile that arrives with a masked key is refused.
- **Migration at load** (`src/llm/voice-migration.ts`, pure; run once by
  `loadVoiceSettings`, which writes the result): each old profile becomes a
  voice (same id and name; an untouched default speech engine becomes none) and
  a listening profile `<id>-listening`; identical hearing configurations merge;
  calls take what calls used before; the first audio shape's hookups become
  listening profiles; a Gemini captioner ticked for audio becomes a Gemini
  listening profile; the old clip pick lands on the new ids. Both old files are
  copied beside themselves once (`*.v1.bak`). Call settings become one set,
  taken from the profile calls used before.

## Token / API surface changes

- `LLMConnectionProfile.acceptsAudio: boolean`. `multimodal` stays the images
  toggle; a video toggle joins with the video update.
- `src/llm/voice-settings.ts`: `TtsProfile`, `SttProfile`, `CallSettings`,
  `LISTENING_PROVIDERS`, `composeCallProfile`, `ttsOnly`, `sttOnly`,
  `callVoice`, `callListening`, `applyVoiceSettingsPatch`, `upsertVoice`,
  `upsertListening`, `removeVoice`, `removeListening`.
- `src/audio/`: `{ enabled, listener, retentionDays }`, `resolveAudioSource`,
  `listenWith`, `testListeningProfile`, `understandAudio`, `buildAudioMarker`,
  `purgeAgedAudio`.
- Endpoints: `docs/api-reference.md`, "Audio Clips and Files" and "Voice
  Settings".
- `POST /api/chat` and `/api/chat/retry` take `attachmentKind: "audio"`. The
  user `message_id` stream event carries `html` for an audio message.
- `MessageMetadata.audio: { path, filePath, text, durationMs }`.
- Tool `audio_clip({ text })`, speaking in `clipVoice(settings)` — the Clips
  tab's pick, else the voice calls use. Off until the person turns it on (owner,
  2026-11-28: in `DEFAULT_DISABLED_TOOLS`, never auto-enabled — a set-up voice
  is not a choice). Its switch is stored as `toolOverrides.audio_clip`;
  `POST /api/tools-settings/toggle` changes one tool without re-posting the
  whole map. `ChatInputAudioPart` joins `ChatContentPart`.
- Scheduled job `audio.purge` (`23 4 * * *`).

## Test plan

- Unit (`tests/audio_test.ts`, 29 tests): marker building and parsing; retention
  and purge (the entity's folder is never touched); every listening service
  against a local stand-in, including the Test button; source resolution; a
  failed call leaving "not understood yet" and a retry repairing it; the clip
  tool; one chat send listens once; the three tabs' markup.
  `tests/voice_settings_test.ts` (13): the split (ids, merging, the pick,
  hookups, backups once, identical second load), composition and its fallbacks,
  the capability table, the overlay, upsert / delete / duplicate, both Test
  buttons. `tests/entity_data_export_test.ts` — the export never contains
  `.psycheros/audio`.
- In a real browser (headless Chrome over CDP against a throwaway daemon seeded
  with OLD-shape settings, 390×844 and 1280×800, over a busy background — 39
  checks, all passing): the migration's result in the files and the API; a real
  voice call over the WebSocket after the split; the three tabs; the call's
  voice changed on the spot; advanced settings saved; a listening service added,
  tested and deleted through its page; a voice tested; a clip recorded and
  heard; the entity's clip in the call's voice.
- Still to try by hand: a real microphone and a real speech service, a real
  finger, a permission refusal.

## Risks / gotchas

- **Chrome Android: an open microphone blocks browser speech recognition.** The
  recorder closes its stream the moment a clip ends.
- **A clip with no words is still a clip.** Unlike a live call, an empty
  transcript must not skip the turn — twenty seconds of sea is the message.
- **Byte ranges:** `<audio>` asks for them; a plain 200 breaks seeking and
  duration on Safari.
- **Two sample rates.** A person's clips are 16 kHz WAV (`pcm16ToWav16k`); the
  entity's clips come out of `streamTTS` at `TARGET_SAMPLE_RATE` (24 kHz) and
  are wrapped by `pcm16ToWavAt` with that rate. `wavDurationMs` reads the rate
  from the header.
- **The chat route resolved an attachment twice** — once before the Flux-host
  routing and once more inside the stream — so every image was captioned twice
  and every clip listened to twice. It resolves once now; the route test "a chat
  send with a clip listens to it once" guards it.
- **The home view has no thread on purpose.** Its message list carries no
  `id="messages"` (that id turns on the avatar pane and the stage), so a first
  message sent from there reached the entity and nothing appeared until the
  conversation was reopened. `sendMessage` now gives the new conversation its
  view first (`showNewConversationView`) — typed or recorded.
- **Handlers named by markup live on `Psycheros` or on `globalThis`.** The
  record bar's buttons and the tabs' selects call bare names
  (`cancelRecording()`, `setClipListener(this.value)`); a function that exists
  only on another module or only inside the `Psycheros` object is "not defined"
  when the fragment's handler runs.
- **Over a custom background, everything that is text needs a panel.** The Audio
  page's sections were transparent boxes; they are `theme-section`s now, and
  under `body.has-bg-image` the page heading and the tab row get a bar.

## Open questions

- Whether the launcher should keep its own Back up button (same export as the
  admin page) — unsettled, unrelated to this feature.
- What a Suno plugin will need from kept clips: a way to list them, and the
  entity knowing where their own clips are stored (left until a plugin exists).

## Future direction

Video rides the same upload, storage and marker discipline (a later update;
shelved 2026-11-26). Music generation arrives as a plugin and can read kept
clips as source material — the reason "never purge" exists.
