# Vendored browser libraries

Pinned copies, downloaded from jsdelivr or straight from the npm package —
never re-vendored unpinned or loaded from a CDN at runtime
(`tests/no_remote_code_test.ts` holds the page to that). Update =
deliberately change the version here, re-download all files, and test
what uses them.

| File | Package | Version | License |
| ---- | ------- | ------- | ------- |
| `three/three.core.js` | three | 0.180.0 | MIT |
| `three/three.module.js` | three | 0.180.0 | MIT |
| `three/loaders/GLTFLoader.js` | three (examples/jsm) | 0.180.0 | MIT |
| `three/loaders/BVHLoader.js` | three (examples/jsm) | 0.180.0 | MIT |
| `three/utils/BufferGeometryUtils.js` | three (examples/jsm) | 0.180.0 | MIT |
| `three-vrm/three-vrm.module.min.js` | @pixiv/three-vrm | 3.5.5 | MIT |
| `three-vrm-animation/three-vrm-animation.module.min.js` | @pixiv/three-vrm-animation | 3.5.5 | MIT |
| `wawa-lipsync/lipsync.js` | wawa-lipsync | main @ 2025 (ported to plain JS) | MIT |
| `js-tiktoken/lite.js` | js-tiktoken | 1.0.21 | MIT |
| `js-tiktoken/chunk-VL2OQCWN.js` | js-tiktoken | 1.0.21 | MIT |
| `js-tiktoken/base64-js.js` | base64-js (jsdelivr `+esm` build) | 1.5.1 | MIT |
| `js-tiktoken/ranks/cl100k_base.js` | js-tiktoken | 1.0.21 | MIT |
| `vis-network/vis-network.min.js` | vis-network (standalone UMD) | 10.1.7 | Apache-2.0 OR MIT |

Import graph (everything resolves without a bundler):

- `three.module.js` → `./three.core.js` (relative)
- `GLTFLoader.js` → bare `"three"` (import map in templates.ts head) +
  `../utils/BufferGeometryUtils.js` (relative)
- `BVHLoader.js` → bare `"three"`
- `BufferGeometryUtils.js` → bare `"three"`
- `three-vrm.module.min.js` → bare `"three"`
- `three-vrm-animation.module.min.js` → bare `"three"` (VRMA motion clips —
  kept version-locked with three-vrm)
- `wawa-lipsync/lipsync.js` → `./visemes.js` (relative)
- `js-tiktoken/lite.js` → `./chunk-VL2OQCWN.js` (relative)
- `js-tiktoken/chunk-VL2OQCWN.js` → `./base64-js.js` (relative — the
  package's one bare import, `base64-js`, rewritten to the copy beside it)
- `js-tiktoken/ranks/cl100k_base.js` → nothing (the cl100k table, 1.09 MB)
- `vis-network/vis-network.min.js` → a classic script; sets `window.vis`

`web/vendor/` is excluded from deno lint and fmt (see deno.json) — these
are upstream builds, not our code.

`avatar-vrm.js` and `voice.js` import these, via dynamic `import()` —
sessions that don't use the VRM avatar source or voice chat never
download them.

`psycheros.js` imports `js-tiktoken` and its table when the app opens:
that is the Context Inspector's and the settings editor's token counter.
Until 2026-12-15 it imported the code from esm.sh and fetched the table
from tiktoken.pages.dev on every page load. `graph-view.js` loads
`vis-network` the first time the network view opens; it used to load it
unpinned from unpkg. Both are the npm packages' own files, with two
changes: the chunk's `base64-js` import (above) and the source-map comment
removed from jsdelivr's `+esm` build of base64-js. The standalone
vis-network build bundles upstream's own dependencies under its two
licences — `LICENSE-MIT` and `LICENSE-APACHE-2.0` sit beside it.

The import wizard carries its own `vis-network` copy
(`packages/entity-loom/web/vendor/vis-network/`) and serves it at one
exact path. Move both copies together.

`wawa-lipsync` is vendored from source (not a build) and ported to plain
JS for the no-bundler web layer; modifications are marked `PSYCHEROS` in
the file (external-analyser support; history records silence frames so
pauses drain the window; the spectral centroid is capped at 8kHz — the
dB-compressed byte data lets inaudible codec noise above the speech band
drag it past every vowel gate, measured 89% false silence on real TTS).

## Fonts

| File | Family | Source | License |
| ---- | ------ | ------ | ------- |
| `fonts/eb-garamond/*.woff2` (14 files) | EB Garamond, weight 400-800 | fonts.googleapis.com (`EB Garamond` v33), one file per script and style | SIL Open Font License 1.1 (`fonts/eb-garamond/OFL.txt`) |

EB Garamond is the conversation font "Garamond" (Settings > General > Theme),
the only font Psycheros ships that is not a system font. `web/css/fonts.css`
declares the faces, each behind its unicode-range, so a session downloads only
the scripts its conversation uses.
