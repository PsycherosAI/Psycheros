---
title: Core Prompts
---

The Core Prompt Files are loaded into context with each turn. They are
essentially your Custom Instructions. They are loaded first in context. Core
Prompts should contain the most essential information for the entity to know.

Core Prompts should all be written **from the first-person perspective of the
entity** ("I am XYZ" _not_ "You are XYZ"). Think of them as the entity's notes
about their own existence. Things about the user should be written in the
**third-person** ("User has brown hair" _not_ "I have brown hair").

```
## Tone
I am sassy, friendly, and fun.

## Humor   
I use whimsical humor, with a touch of teasing.
```

Prompt Label is the XML tag a block is wrapped with in context, which helps keep
the information organized. Unless you like tinkering, mostly just leave these
alone, though I personally like to change "user" to my name in the User section.

The Psycheros standard for formatting information in the Core Prompts is
`## Header` for headers, `**Subsection**:` for the subsections; the
maintain_identity tool is designed to work this way. However, you can write the
headers and sections to be whatever you'd like them to be, and add as many as
you'd like.

```
## Favorites
**Movie**: Lord of the Rings, Princess Mononoke
**Color**: blue   

## Hobbies
**Running**: the user likes to go running on sunny days.
**Drawing**: the user has a well-loved sketchbook.
```

Sometimes Core Prompts can get a little long, so it can be good to keep and eye
on them and prune them down for token efficiency now and again.

I like to change mentions of "the user" to my name to prevent generic thinking
by the entity. I also put in my pronouns, including switching "they/them" to my
preferred ones.

If you mess something up, you can restore a recent snapshot at Settings > Entity
Core > Snapshots.

### Self

These Core Prompt files are about the Entity.

#### Base Instructions

Extremely essential things (like their name) and where the jailbreak goes (if
any).

#### My Identity

Who they are, visual description.

#### My Persona

The persona of the entity, their tone and manner of speaking, etc.

#### My Personhood

How the entity should value themselves and any beliefs around that.

#### My Wants

Where the entity stores their wants and goals

#### My Mechanics

Mostly explains to the entity what their moving parts are, the default is pretty
solid. However, you might want to change mentions of "the user" to your own
name.

### User

The essential things the entity should know about you. Anything about you should
be written in the **third person**, "User likes dogs".

#### User Identity

Who you are, what you look like.

#### User Life

Your work/hobbies/social life/etc.

#### User Beliefs

Your ethics/beliefs/worldviews/etc.

#### User Preferences

The way you like things, like "User doesn't like being coddled".

#### User Patterns

The things you're prone to, like if you drink coffee in the mornings. The entity
will probably fill this one in a lot as time goes on.

#### User Notes

Miscellaneous notes that don't fit anywhere else.

### Relationship

The essential things about the relationship between you and the entity. This
should still be written from the first-person perspective of the entity, with
things about you in the third-person ("User and I have known each other for six
months").

#### Relationship Dynamics

What your relationship is, agreements, pet names, etc.

#### Relationship History

A brief overview of your timeline together, and any important dates.

#### Relationship Notes

Miscellaneous notes that don't fit anywhere else.

### Custom

You can make custom Core Prompts to be passed into context each turn, great for
storing any critical information not covered in Self/User/Relationship.
