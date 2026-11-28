# Image Library — decoupled full-size storage

Owner rulings, 2026-11-20. Gallery = the entity's generated art; storage must
not bloat entity exports or backups. Heavy/light split with filename pairing;
degrade-not-break throughout.

## Invariants

- **No absolute filesystem paths anywhere in entity records.** Transcripts carry
  URL-style references; thumbs derive by filename; the only machine-local datum
  is the single library-path setting. Recoupling a moved entity = set that path
  (+ Verify button); a missing library degrades to thumbnails, never errors.
- **Pairing is filename identity**: `<uuid>_full.<ext>` ↔ thumb
  `<uuid>_full.webp` (suffix `_full`, chosen over `_fullsize` to save tokens if
  the gallery is ever context-scanned). Serving resolves legacy plain
  `<uuid>.<ext>` URLs to `_full` files when present — no stored message ever
  rewrites.

## Layout

```
dataRoot/
  .psycheros/                 ← LIGHT (travels in entity exports)
    image-thumbs/generated/<uuid>_full.webp
    image-thumbs/uploads/<uuid>_full.webp
    (DB, settings, identity — unchanged)
  image-library/              ← HEAVY (excluded from exports by default)
    generated/<uuid>_full.png
    uploads/<uuid>.<ext>      ← uploads keep their original name+size
```

- URL stability: `/generated-images/…` and `/chat-attachments/…` routes remap
  internally to the new disk locations.
- One-time migration: move + rename existing files into the library, thumbs into
  image-thumbs.
- Anchors, scene images, avatar assets: untouched (assets, not artifacts).
- In a container the library sits at `.psycheros/image-library/` — see
  **Persistence rule**.

## Persistence rule (2026-11-25)

A container keeps only its volumes: everything else is its own layer and is
discarded when the container is replaced. **When `.psycheros` sits on a kept
mount and the wanted library location does not, the library lives at
`.psycheros/image-library/` instead.** Decided from the mount table alone
(`src/image-library/persistence.ts`) — a container's root filesystem counts as
not kept whatever its type, as do tmpfs and the kernel filesystems. Nothing
changes on a bare-metal install, in a container without volumes, or for a
library path on a mounted drive.

- A configured path the container would discard is refused at save time; the
  resolver ignores it as a second line.
- The rule only chooses where fulls are written and read. Nothing here deletes:
  generated images have no retention, and deleting a conversation never touches
  a file.
- To keep art on its own disk in Docker, mount a volume at
  `/app/packages/psycheros/image-library` or point the library path at a mounted
  drive.

## Serving chain

local full → external store full (when configured) → thumbnail. Applies to
conversations, lightbox, and gallery alike.

## Generated images

- **No retention job, no aging window** (owner revision 2026-11-20): the library
  path IS the lifecycle. Fulls live wherever it points — the default local
  directory, or a configured external store (NAS/USB/ network). Generation
  writes directly to the configured path. Generated art never ages out and has
  no purge affordance.
- Recoupling: filename pairing against the store; **Verify library** button
  reports "N of M fulls found; K display as thumbnails only".

## Uploads

- **No ingest cap** — originals stored as-is (owner ruling; the moment's
  fidelity is cheap to keep and the cleanup path below covers bloat).
- Own library subdir; **never** moved to the external store.
- Gallery has a **separate uploads section** with:
  - **Purge fullsize uploads** button (bulk; thumbs survive)
  - Per-thumbnail **purged badge** (full absent)
  - **Auto-purge** — `uploadPurgeDays` (0 = off, the default; N = purge upload
    fulls older than N days via the scheduler). Zero-maintenance for users who
    want it.

## Migration (existing galleries)

Boot-time, one-time, flag-guarded: rename `<uuid>.<ext>` → `<uuid>_full.<ext>`,
move generated fulls → `image-library/generated/`, upload fulls →
`image-library/uploads/`, thumbs → `.psycheros/image-thumbs/`. Default case (no
store configured) is same-filesystem renames — fast at any gallery size; a
pre-configured remote store opts into copies. Partial-failure safe: the migrated
flag only sets on completion; per-file skips retry next boot. Journaled with a
summary line.

## Exports (two-part, owner ruling 2026-11-20)

- **Entity export** = data files + thumbnails; `image-library/` excluded.
- **The fulls travel in the `media` part of the same export**
  (`docs/design/entity-export.md`, 2026-11-27): generated and uploaded images,
  archived under `media/image-library/` wherever the library resolves, in one
  streamed zip with whatever other parts were ticked. The separate "Export Image
  Library" button is gone.
- Recouple: restore the archive — the media part merges into wherever the
  restored settings say the library lives — or extract the `generated/` and
  `uploads/` folders into the library by hand, then Verify.
- Recouple: restore part 1, extract the library zip into the library folder (or
  point the library setting at it), Verify.

## Gallery

- Reads **thumbs as the source of truth** (entries survive fulls moving out or
  purging).
- Sections: Generated | Uploads.
- **Disk usage display** per section (size of the local library subdirectories;
  store usage not scanned — network du is slow).

## Future (parked)

Multimodal embeddings for image retrieval — wait until multimodal main models
are standard.
