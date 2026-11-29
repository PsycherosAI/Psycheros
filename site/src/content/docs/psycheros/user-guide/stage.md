---
title: Stage
---

Stage is the visual side of a conversation: the entity's avatar, and the scenes
conversations can play out against. Both live in Settings > Stage, and they're
independent — scenes work with the avatar off, and the avatar doesn't need a
scene behind it.

### Avatar

Avatars can be imported into Psycheros, both 3d .vrm and sprite sets (.png
recommended for transparency), and hookup pipelines for external custom avatar
systems are available. Once enabled, avatar display can be switched on and off
in the action drawer (three-dots menu top right).

Custom avatar pipelines — Live2D, a PNGTuber app, another renderer — come from
plugins. A plugin that provides one is installed under Settings > Plugins like
any other; it then adds an entry to the Medium list when you create a look
(under **Custom pipelines**), and the look's own page is where its files go.
Disabling the plugin takes it off the list. To connect one of your own, there is
a guide with a complete template:
[Connecting a Custom Avatar Pipeline](/Psycheros/guides/avatar-pipelines/).

On widescreen displays the conversation becomes a column beside the avatar; on
narrow screens it stacks below. **Visual novel lock** pins the stacked layout at
any size. You can adjust the way the stacked view is displayed to save screen
space in the settings.

For .vrm (3d) avatars, VRoid is a great way to make something quickly. You could
even hypothetically get clever with your favorite PC game and extract the
character creator assets. Meshy and Tripo (highly recommend using Charakuru with
Tripo) are both 3d model generators users have had success with. It's
recommended to keep .vrm avatars 60k polys and 20mb or less.

For 2d sprites, you can use a single image and cut out the background on
Photopea or similar software. A base image and six emotes (affection, anger,
sadness, surprise, joy, and fear) are the recommended starting point. For
generating images begin with a full-body visual-novel style picture of the
entity on a solid background, and iterate expressions.

#### Looks

The entity can have multiple avatars to switch in between with the `avatar`
tool. A look can only be 2d, 3d, or a custom pipeline; different looks can be
different types however (the entity can have 2d and 3d avatars to switch in
between).

You can set a snapshot reference image for each look, to be used as an anchor if
you have an image generator set up.

Each look can have custom emotes.

#### Emotes

The mood model (a small, on-device classifier) must be downloaded from Settings

> Flux > Hookups > Mood Organ in order to activate automatic per-message emotes.
> Flux does not need to be running or enabled to use this. Otherwise emotes and
> animations will only work when called by the `avatar` tool.

**When emotes show** sets the trigger:

- **While speaking (voice)** syncs the face to a voice call sentence by
  sentence,
- **Every message** performs each reply,
- **Never** leaves expression to the entity alone.

Window lengths (clip loops for models, seconds for sprites) and the VRM
**lingering expression** default here, and each look can override the trigger.
Deliberate expression is always available either way — the entity can emote or
strike a pose at any time, sustain it as long as they like, and looks can carry
**special emotes**, named actions (a wink, a bow) you upload to the look for the
entity to play by name.

#### Animations

3D-model looks move through animation clips. The **shared library** lives on the
same Stage > Avatar page — upload in batches (`.bvh` or `.vrma`, up to 24 MB
each) or remove clips with the ✕ beside each file. Every 3D look performs this
library, and a look's own settings page lets you layer clips on top of it: a
file named like a shared one replaces it for that look, a new name adds to what
that look performs.

This repo has an animation pack to get started:
https://github.com/test157t/VRM-Assets-Pack-For-Silly-Tavern

Filenames carry meaning — the name decides when a clip plays:

- **Resting cycle:** clips whose name starts with `neutral` or contains `idle`
  (except sit/kneel/lay) form the standing rest cycle. Aim for a handful of
  these.
- **Emotions:** a clip named after an emotion (`joy.bvh`, `anger.vrma`) plays
  when the entity expresses it. A trailing number is a variant take
  (`anger2.bvh` = take 2 of anger).
- **Everything else** (dances, actions, reactions) is reachable by name when the
  entity poses or performs it.

Clips load lazily: the rest cycle loads up front, one representative per emotion
family loads shortly after, and everything else loads the first time it's used —
so a large library costs phones nothing until it's actually performed.

`vrma` is the VRM-standard animation format (exportable from Blender's VRM
add-on) and works on any VRM model; `bvh` files from mixed sources may use bone
names a given model doesn't recognize — if a clip plays as a frozen pose, try
the `vrma` version instead.

### Scenes

A scene is a backdrop for a conversation. You see the image; the entity reads
the place as text and directs it themselves — staging a scene, switching
variations, adjusting the lighting — with their `scene` tool, per conversation.
A staged scene holds until they reset it, and wherever nothing is staged, your
theme background shows. Scenes start off: turn on **Enable scene tool and
entity's awareness of scenes** on the Scenes tab (Settings > Stage) to use them.

#### Scene Library

Scenes are managed in Settings > Stage > Scenes. Create one and name it, then
upload a base image. The short **description** is what the entity picks a scene
from; **detail** is the longer, lived-in text they see while it's staged.
**Variations** are named states of the same place — morning and night, empty and
crowded — each with its own image, descriptions, and lighting default. While a
scene is showing, the conversation panel frosts for readability, with blur and
tint dials on the Scenes tab.

#### Lighting

Six presets ship — daylight, golden hour, overcast, candlelight, moonlight, neon
— and Custom Lights on the Scenes tab adds your own: colored key lights with
compass directions, ambient fill, shadow depth, each with a live preview.
Lighting affects the avatar, not the backdrop: real colored light on 3D models,
tinted overlays on sprites. A scene carries a default, a variation can override
it, and the entity can relight a conversation live without changing scenes.

#### Scene Generation

With an image generator configured (Settings > Vision), the entity can conjure
new scenes themselves — describing a place, generating its backdrop, and
stepping into it in the same breath — and create new variations of an existing
scene from its base image. Which generator paints, plus standing style
instructions appended to every backdrop prompt, are set on the Scenes tab.

#### Scene Packs

Any scene exports it's settings and images as a zip. Import installs it as a new
scene; a name collision is suffixed rather than overwritten, so a pack never
clobbers a scene you've customized.
