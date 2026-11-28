---
title: Tools
---

Tools are the entity's abilities — everything from memory recall and image
generation to Discord actions and web search. Each one can be turned on or off
in Settings > Tools, so the entity only has access to what you want them to.

#### Built-in Tools

The full catalog, grouped by category. Descriptions explain what each tool does;
toggle anything you don't want the entity to have.

#### Custom Tools

You can write your own tools in JavaScript. They get a name, description, and
arguments just like built-in tools, and the entity can start using them right
away — handy for wrapping an API or a device you want them to control.

#### Skills

Skills are how your entity remembers procedures: markdown files they load on
demand with the `skill` tool, instead of keeping instructions in context at all
times. A loaded skill stays active for the conversation until the entity
releases it.

The entity can write their own skills, and you can edit or create them in
Settings > Tools > Skills. A couple ship built-in, like the auto-generated
handbook rebuilt from the docs at startup.
