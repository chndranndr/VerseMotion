# Decision 001 · Choosing the export renderer

**Status — evaluation open.** The immediate decision is to build a comparable prototype. Production backend selection and Remotion retirement remain open.

## Context

The current app can render kinetic text and audio effects. In the [short cloud test](../PERFORMANCE.md), a three-second 1080p example took about a minute. The simpler ASS export changed the look. A language change alone does not establish which part of the pipeline limits throughput.

## Options

| Option | Reason to test | Cost or risk |
| --- | --- | --- |
| Retain Remotion and tune | Existing typography, CSS and browser effects provide a working reference. | Browser startup, per-frame composition and decoding may remain costly. |
| FFmpeg with ASS | Small prototype for caption-only projects. | Limited fidelity for the existing effects and arbitrary scenes. |
| Rust with Skia and FFmpeg | Direct control of text drawing, cached resources and frame delivery on a CPU. | Font shaping, integration, binary size and maintaining a playback path. |
| MLT or GStreamer | Existing timeline and media pipeline features for more complex editing. | Custom effects and desktop integration need separate validation. |
| Add wgpu | Compute and draw complex effects on suitable hardware. | Driver coverage, texture transfer overhead and CPU fallback. |

## Next decision

Start with the Rust/Skia CPU prototype alongside the reference and simple ASS cases. Keep their inputs and evaluation times comparable. Use the [performance protocol](../PERFORMANCE.md) and [compatibility checks](../MIGRATION.md). If speed or visual quality falls short, retain the reference path and profile the slowest stage before expanding the stack.

When recording a decision, include the tested revision, machines, effect coverage, timings, visual differences, packaging constraints, chosen scope and a rollback path. Treat the simple export option independently from full-renderer replacement.
