# VerseMotion Studio

VerseMotion 2.0 is a local-first rebuild for lyric videos and audio-reactive motion graphics. A creator should be able to import a track, time a line of text against the waveform, animate it, and export a video without opening a cloud account.

**Status — local development preview, not a 2.0 release.** The 1.x Remotion app remains runnable. Studio's CPU worker creates projects from local media and renders real PNG previews and H.264/AAC exports; independent M1 acceptance checks passed. The local M2 browser workspace now has native glyph-based caption editing, a persistent still-preview worker and validated crash recovery, exercised with synthetic media. A portable Linux browser bundle ran from a relocated folder, and a pinned Tauri/Wry Linux shell built and passed transport checks. Windows x64 source portability and a dedicated native-host acceptance workflow are included, but no Windows execution, native window or installer acceptance is established. The optional prompt-only artwork workflow has been exercised with an injected provider, real local image decoding, browser editing and offline native export. M0 equivalent-effects parity and production renderer selection, native desktop delivery, sustained interactive playback and live AI provider acceptance remain open. Existing design documents describe the intended release, not a promise that every feature has shipped.

## Start here

- [Product requirements](docs/PRD.md) define the first complete editing workflow and release criteria.
- [Implementation guide](docs/IMPLEMENTATION.md) walks through the first benchmark and the changes needed for each milestone.
- [Roadmap](ROADMAP.md) starts with a comparison of renderers on the same footage.
- [Renderer decision](docs/decisions/001-render-engine.md) explains why the fastest result so far needs a visual comparison.
- [Performance report](docs/PERFORMANCE.md) records the measurements and the next experiment.

## Design reference

| Area | Documents |
| --- | --- |
| Creator experience | [Workspace and interactions](docs/UI_UX.md) · [Canvas and timeline](docs/VISUAL_EDITOR.md) |
| Implementation | [System boundaries](docs/ARCHITECTURE.md) · [Technology choices](docs/TECH_STACK.md) |
| Project files | [Format and validation](docs/PROJECT_SCHEMA.md) · [Example project](docs/examples/first-cut.versemotion.json) |
| Media | [Rendering](docs/RENDER_ENGINE.md) · [Audio analysis](docs/AUDIO_ENGINE.md) |
| Optional generation | [AI and image generation](docs/AI_INTEGRATION.md) |
| Delivery | [Migration](docs/MIGRATION.md) · [Verification](docs/TESTING.md) · [Change log](CHANGELOG.md) |

## Run the Studio development preview

Start with the [task workflow and environment setup](docs/index.md). Use a generated
local example (see [fixture commands](docs/TESTING.md#prepare-the-studio-example)) or create a project from your own authorized local media. Browser imports are capped at 128 MiB per media file and 1 MiB LRC; larger supported files already inside a project directory can be referenced in place via the headless creator.

- [Core](studio/core/README.md), [audio](studio/audio/README.md), [CPU drawing](studio/draw/README.md) and [headless worker](studio/worker/README.md) implement independent, project-relative processing.
- [Worker acceptance tests](studio/tests/README.md) describe the actual synthetic-media correctness evidence. They are not M0 speed measurements or a full editor release.
- [Local editor bridge](studio/bridge/README.md) launches the built browser workspace on loopback with an explicitly chosen starting project and output directory. **New project** accepts browser-selected image + audio or video with embedded audio, plus optional LRC, and safely copies selected files into a new local project folder. **Open** selects validated documents from a bounded local catalog. Unsaved edits can be restored after a launcher restart without overwriting the source, and the preview returns renderer-derived caption geometry.
- [Browser preview package](studio/packaging/README.md) stages a compatible platform-specific build (Linux verified locally; Windows x64 source path not yet native-tested). It is **not** a native installer or bundled FFmpeg distribution.
- [Optional native shell](studio/desktop/README.md) hosts the same local editor using Tauri/Wry and owned loopback transport. The Linux build and transport passed previously; a dedicated [native acceptance recipe](studio/desktop/ci/README.md) separates native-host checks from ordinary branches. Native GUI usability, Windows runtime and installer testing remain outstanding.
- [Optional AI tools](docs/AI_INTEGRATION.md): the scalar-edit demo works offline. The opt-in local launchers support separate, explicitly reviewed edit proposals and prompt-only artwork generation for an existing image layer. Generated candidates are decoded locally; Apply/Undo and Save are separate actions. Synthetic provider fixtures verified acceptance, local pixels, persistence and offline export; no live request, real key or API billing was used. Manual editing and export work independently.
- [Preview measurements](studio/worker/benchmarks/README.md) report warm worker seek p50/p95 of 27.5/33.7 ms on the tested 720p still fixture, with exact decoded pixel parity. [HTTP delivery measurements](studio/bridge/README.md#frame-delivery-microbenchmark) report 48/189 ms. Independent headless browser input-to-decoded-image/next animation frame measured 72.8/144.3 ms (p50/p95); the p95 target of under 100 ms remains open. None establishes physical display latency or full-song playback. The CPU profile supports a conservative set of simple glyph placement; full Unicode shaping is not implemented.

## Run the reference app

In a prepared development environment, run `npm run engine` from this directory. The local UI listens on port 4000 by default. For a fresh checkout, installation, platform caveats and checks are in [Testing](docs/TESTING.md). This starts the existing upload form. It cannot open the Studio 2.0 project example. Keep the reference path available until renderer and migration checks justify a change.

Use media you have permission to process. See [LICENSE](LICENSE) for repository terms.
