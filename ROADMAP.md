# VerseMotion 2.0 roadmap

The first milestone is an engineering experiment. A faster export only counts if it preserves the effects the creator chose. The [PRD](docs/PRD.md) defines the release scope.

Follow the [implementation guide](docs/IMPLEMENTATION.md) for runnable fixture commands, suggested module boundaries and checks for each milestone.

## M0 · Compare renderers — next

- [ ] Generate one repeatable 30-second input and fixed lyric cues. Record the font, input hashes and exact settings.
- [ ] Measure Remotion with effects on and off. Measure FFmpeg with ASS subtitles separately for simple lyrics.
- [ ] Prototype a Rust worker that draws text, waveform and bass pulse using Skia and encodes with FFmpeg.
- [ ] Compare frame captures, timing, memory and wall time using the [benchmark protocol](docs/PERFORMANCE.md). Record missing effects and build or distribution issues.

**Exit** — update [decision 001](docs/decisions/001-render-engine.md) with a measured recommendation, including a fallback if no candidate qualifies.

## M1 · Render a saved project

- [ ] Load and validate the [sample project](docs/PROJECT_SCHEMA.md), resolve local assets and import timed lyrics.
- [ ] Evaluate any frame independently. Draw a still and render a selected interval from the same project snapshot.
- [ ] Export both source modes on a CPU-only machine. Support progress, cancellation and retry.

**Exit** — replay a frame after seeking, reopening and exporting. Verify cue boundaries and stream metadata in all three paths.

## M2 · Edit a complete song

- [ ] Build the [workspace](docs/UI_UX.md) with playback, timeline, on-canvas text controls, inspector and undo.
- [ ] Add local audio analysis, waveform and bass bindings, missing-file recovery and autosave.
- [ ] Complete the [manual release scenarios](docs/TESTING.md) offline and run a full-length export.

**Exit** — a creator can finish the first project without a terminal, API key or manual JSON edits.

## M3 · Ship the local editor

- [ ] Package on the first supported desktop OS. Test installation on a clean machine.
- [ ] Complete the [compatibility review](docs/MIGRATION.md), dependency license inventory and release checks.
- [ ] Publish supported formats, known limits and performance data for the tested hardware.

**Exit** — an installer can reproduce M2 with bundled dependencies. Decide separately whether to retire the reference renderer.

## M4 · Add optional AI tools

- [ ] Preview and apply a scoped scene edit from a prompt. Add image generation as a separate action.
- [ ] Test offline recovery, cancellation, billing disclosure and undo with [AI fixtures](docs/AI_INTEGRATION.md).

**Exit** — accepted results reopen and render offline without a second API request.

## Later experiments

Evaluate GPU particles and shaders, 3D scenes, node-based audio routing, a template library, batch export and 4K/60 fps as separate proposals. Each needs a representative project, resource budget and fallback behavior.
