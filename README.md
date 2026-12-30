# VerseMotion Studio

VerseMotion 2.0 is a proposed local desktop editor for lyric videos and audio-reactive motion graphics. A creator should be able to import a track, time a line of text against the waveform, animate it, and export a video without opening a cloud account.

**Status — design and benchmarking.** The code in this checkout still runs the 1.x Remotion renderer. The desktop editor, native renderer, project format and AI tools below are designs for the rebuild. No 2.0 binary is available yet.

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

## Run the reference app

In a prepared development environment, run `npm run engine` from this directory. The local UI listens on port 4000 by default. For a fresh checkout, installation, platform caveats and checks are in [Testing](docs/TESTING.md). This starts the existing upload form. It cannot open the proposed 2.0 example.

Use media you have permission to process. See [LICENSE](LICENSE) for repository terms.
