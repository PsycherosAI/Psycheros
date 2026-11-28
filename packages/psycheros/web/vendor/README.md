# Vendored browser libraries

Pinned copies, downloaded from jsdelivr — never re-vendored unpinned or
loaded from a CDN at runtime. Update = deliberately change the version
here, re-download all files, and test the VRM avatar display.

| File                                        | Package              | Version | License |
| ------------------------------------------- | -------------------- | ------- | ------- |
| `three/three.core.js`                       | three                | 0.180.0 | MIT     |
| `three/three.module.js`                     | three                | 0.180.0 | MIT     |
| `three/loaders/GLTFLoader.js`               | three (examples/jsm) | 0.180.0 | MIT     |
| `three/loaders/BVHLoader.js`                | three (examples/jsm) | 0.180.0 | MIT     |
| `three/utils/BufferGeometryUtils.js`        | three (examples/jsm) | 0.180.0 | MIT     |
| `three-vrm/three-vrm.module.min.js`         | @pixiv/three-vrm     | 3.5.5   | MIT     |
| `three-vrm-animation/three-vrm-animation.module.min.js` | @pixiv/three-vrm-animation | 3.5.5 | MIT |
| `wawa-lipsync/lipsync.js`                   | wawa-lipsync         | main @ 2025 (ported to plain JS) | MIT |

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

`web/vendor/` is excluded from deno lint and fmt (see deno.json) — these
are upstream builds, not our code.

`avatar-vrm.js` and `voice.js` import these, via dynamic `import()` —
sessions that don't use the VRM avatar source or voice chat never
download them.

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
