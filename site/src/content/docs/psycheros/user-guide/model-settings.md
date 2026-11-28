---
title: Model Settings
---

Here is where you'll set up the API connection that powers inference for the
entity, as well as the embedding model for RAG.

### Profile

You can make multiple connection profiles if you need to switch between
providers for any reason. OpenRouter, Z.ai, OpenAI, NanoGPT, and Alibaba / Qwen
are built in, and any other OpenAI-compatible endpoint works.

### Connection

The Base URL will be filled in automatically with the dropdown selector from
Profile, but if you have a custom endpoint you'll put this in yourself.

Paste in your API key from your inference provider. Make sure not to ever share
it with anyone.

For the Model, make sure to put in the name as it appears on your provider's
website. For example, OpenRouter has a convention where they put the maker name
with the model; if you want to use GLM 4.7, you would put in "z-ai/glm-4.7" as
it appears at the top of their model listing page.

### Worker Model

You can choose a lightweight worker model for things like Daily Memory writing,
or toolcalls that use the worker model. It can be helpful to pick something a
little less expensive per-token than your main model, but it all depends on
preference. Enter in the model name the same way you would with your main model,
using the naming convention your provider uses (i.e. for GLM 4.5 Air, you'd put
"z-ai/glm-4.5-air")

### Sampling Parameters

For sampling parameters (temperature, top_p, etc) Set them according to the
recommendations for the model. You can google "reddit SillyTavern
fullModelNameHere recommended parameters" or go to the model's Huggingface page.
The model's full name is important. Meaning, if using GLM 4.7, google "reddit
SillyTavern GLM 4.7 recommended parameters" not just "GLM parameters" because
they vary between the individual model. SillyTavern users will have parameter
settings more relevant to our use case, as sometimes the parameters used for
coding are different.

### Generation Limits

For Max Tokens, 4k-8k is usually plenty. For the Context Window, 64k-80k is
generally the tried-and-true number for keeping coherence for usecases with lots
of details going many different directions, like companionship tends to be. Feel
free to experiment with the number, but if details get mixed up often try 64k
for a while.

Connections to inference providers are configured as **profiles** in Settings >
LLM — add as many as you like (different providers, models, or parameter sets)
and switch which one is **Active**. The active profile is what the entity chats
with; a separate cheaper profile can be used for Discord server channels.

### Behavior

Each profile has a Behavior section. These settings control the entity's
reasoning — the internal chain of thought they work through before responding —
along with prompt caching and vision declarations.

#### Chain-of-Thought Reasoning

If you like seeing the entity's thinking, leave Chain-of-Thought Reasoning on.
Not all providers support reasoning, and will silently ignore this setting.

#### Persistent Reasoning (Intra-Turn)

The entity makes multiple inference calls within a turn when using tools. This
setting controls whether the entity's thinking carries over between those steps,
so each step builds on the reasoning from the last instead of starting fresh
each time. Not all providers support this.

#### Persistent Reasoning (Inter-Turn)

This carries the entity's reasoning forward across separate turns, meaning they
can see N number of thinking blocks along with their previous messages,
effectively making a continuous thought process. 3-5 is a good number to start
out with, as it does count towards the context window length tokens.

#### Cache-friendly mode

When on, the volatile context (memories, Context Books, situational awareness)
is placed as a final system message after your message — every earlier token
stays identical between turns, so providers that cache prompts can reuse them
instead of reprocessing the whole context every turn. Only enable this if your
provider accepts system messages after user messages; when in doubt, leave it
off.

#### Multimodal

Declares that this model is natively multimodal — images you upload ride the
turn as native content parts the model actually sees. Off by default; when off,
uploads fall back to your captioning setup (Settings > Vision > Generators).
Audio has its own toggle beside it (**Accepts audio**); video arrives in a later
phase.
