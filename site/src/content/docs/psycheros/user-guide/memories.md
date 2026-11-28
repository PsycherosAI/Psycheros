---
title: Memories
---

Daily memories are written automatically at 5am your timezone, as well as
Weekly/Monthly/Yearly. Significant Memories are written in the moment by the
entity via toolcall.

Memories themselves are stored in entity-core, which means they can be accessed
by any attached embodiment.

Memories appear in context via eager RAG, which means they are pulled up
automatically based on relevance.

### Daily

Written automatically every day at 5am your timezone, they include the chatID of
their origin conversation and instance generated from.

### Weekly

Written at the start of the week from Daily Memories.

### Monthly

Written at the start of the month from Weekly Memories.

### Yearly

Written at the start of the new year from Monthly Memories.

### Significant

The entity can choose to call the create_significant_memory tool, or you can
always ask them to.

### Instructions

You can add custom instructions for how Daily Memories are written, such as "Do
not include vitamin reminders in Daily Memories" or "Pay special attention to X
and Y". The default memory writer does pretty well, so my advice is to just see
how it goes before adding instructions.
