# VerseMotion 2.0 roadmap

The first milestone is an engineering experiment. A faster export only counts if it preserves the effects the creator chose. The [PRD](docs/PRD.md) defines the release scope.

Follow the [implementation guide](docs/IMPLEMENTATION.md) for runnable fixture commands, suggested module boundaries and checks for each milestone.

## M0 · Compare renderers — evaluation remains open

- [x] Add repeatable generated input and cue fixtures, fixed settings and benchmark record tooling.
- [ ] Measure Remotion with effects on and off. Measure FFmpeg with ASS subtitles separately for simple lyrics.
- [x] Prototype a Rust worker that draws text, waveform and bass pulse using Skia and encodes with FFmpeg.
- [ ] Compare frame captures, timing, memory and wall time using the [benchmark protocol](docs/PERFORMANCE.md). Record missing effects and build or distribution issues.

**Observed, preliminary:** the [original M0 CI run](https://github.com/chndranndr/VerseMotion/actions/runs/52678088010) completed all 20/20 timed benchmark trials in five cohorts but failed two legacy-resolution marker gates. The full-renderer warm medians in that run were Remotion 89.479 s and native 34.417 s (2.60× ratio). A separate [corrected resolution-matched legacy proof](https://github.com/chndranndr/VerseMotion/actions/runs/52682158798) measured both positive marker cases at 0 ms drift (0.5/1.5/2.5 s), rejected a no-flash case (zero detected visual markers) and rejected a +2-frame case (0.5667/1.5667/2.5667 s). The original CI result stays red; the correction did not rerun its timed cohorts. The measured comparison remains preliminary: no completed human visual parity review, no acceptance of equivalent effects and no production renderer choice. Review [decision 001](docs/decisions/001-render-engine.md) before selecting a shipping backend. Headless M1 correctness is separate.

**Exit** — update [decision 001](docs/decisions/001-render-engine.md) with a measured recommendation, including a fallback if no candidate qualifies.

## M1 · Render a saved project — locally verified headless scope

- [x] Load and validate the [sample project](docs/PROJECT_SCHEMA.md), resolve local assets and import timed lyrics. Create valid saved projects from image+audio or video containing audio using the native constructor.
- [x] Evaluate any frame independently. Draw a still and render a selected interval from the same project snapshot.
- [x] Export both source modes on a CPU-only machine. Support progress, cancellation and retry.

**Observed:** [Independent acceptance checks](studio/tests/README.md) passed 9/9 on Linux CPU, including First cut [30,60), VFR portrait source, decoded flash/click sync, relink, LRC, cancellation/retry and rotated stereo video. The native constructor adds stream/duration validation, no-clobber project creation and optional LRC import. This establishes the tested headless slice, not parity with all 1.x effects, all formats or other platforms. The later integrated preview/recovery/provider worker also passed 9/9 independent M1 checks. Targeted Rust tests were 12/12 core, 8/8 audio (one separate long diagnostic not included in this run), 10/10 draw and 9/9 worker. Re-run on the integrated build when renderer or worker changes.

**Exit** — retain these checks as regressions when selecting the production renderer.

## M2 · Edit a complete song — integration preview

- [x] Implement and smoke-test the browser [workspace](docs/UI_UX.md) and actual worker bridge with seek/edit/undo and export.
- [x] Exercise cached native waveform peaks, mixed-valid LRC diagnostics and relink through the real worker bridge.
- [x] Create, validate and reopen both bounded media source modes through the actual browser picker and worker.
- [x] Add native glyph-based caption selection, provisional in-canvas positioning and inline multiline editing to the tested browser workspace.
- [x] Persist validated per-document local recovery drafts, offer explicit restore/discard, and select existing projects within the startup folder's bounded catalog.
- [x] Reuse a private native preview worker across seeks; measure the still-image path at both CLI and loopback HTTP boundaries.
- [ ] Establish sustained interactive preview/playback across representative long tracks, video sources and target devices; complete a production native file-dialog workflow.
- [x] Render and independently inspect a 180-second synthetic image-plus-audio diagnostic project.
- [ ] Complete the [manual release scenarios](docs/TESTING.md) with networking disabled at the OS level and a full-length interactive creator workflow.

**Observed:** Final expanded independent M2 black-box run passed 7/7 (six real bridge API groups and one Chromium UI group; complete browser journey 15.649 s). A synthetic click produced finite native waveform peaks at the expected position; browser waveform loaded. Mixed malformed LRC preserved two valid cues with diagnostics, all-invalid input failed. The browser-published edited proof had 30 frames and 1.000 s AAC with the expected caption transition. No browser-origin external requests in the tested workflow. This verifies a development slice, not full P1–P7 acceptance or sustained realtime playback. The final independent browser/bridge run after the opt-in-provider integration again passed 7/7 (actual Chrome journey 12.753 s), including the offline demo's changed native pixels and undo, both creation modes and verified six-frame H.264/AAC outputs. Three separate same-launcher reload/recovery checks passed, including rejection of a stale conflicting write.

**New-project UI, additional run:** selected real synthetic local files, verified copied source hashes and original preservation, reopened captions, checked input reset on switching modes and rejected a video lacking audio. Both 1920×1080 still-plus-audio and 1080×1920 embedded-audio video projects exported [0,6): six H.264 frames and 0.200 s AAC each. Tested editor JS hash prefix `ec9502`, worker prefix `12fe35`. Final combined negative RPC tests also passed after waiting for preview work to become idle, with no unintended staged/published leftovers from failed cases or changes to the original project.

**Native canvas and recovery, additional local slice:** the actual CPU draw returns scene/layer/cue IDs, clipped glyph-layout rectangles in project pixels and original layer anchors from the same Skia layout used for the pixels. Independent ink sampling covered small landscape, 720×1280 portrait and 1080p, multiline, local Japanese/CJK font, hidden/clipped text and cue identity. Four First cut 1080p PNGs (frames 0, 3, 44, 45) were unchanged byte-for-byte. The editor's real-worker browser test covered drag/undo/Escape, snap and bypass, inline multiline captions, restart recovery and project switching. During a drag the wireframe and guides move; the native renderer draws the edited text after release, not during every pointer event. An independent browser run passed six targeted gates covering topmost and blank hits, stale-image suppression, drag cancellation/one-undo edit, inline editing and canceled project switch, and SIGKILL recovery with the project chooser. Manual Impeccable-rubric review covered actual desktop and narrow-phone screenshots, not automated design/accessibility certification. The separate crash smoke test killed the real bridge with SIGKILL after a validated recovery write, restarted it with a new session and recovered the last valid draft without modifying original bytes until explicit Save. Corrupt or externally changed drafts fail closed; an explicit reopen also rotates the write epoch so old document handles cannot save or preview against a changed base. The real browser same-launcher reload/reopen path was verified as well. No hardware power-loss guarantee.

**Measured preview, not playback:** a [100-seek seeded 720p worker benchmark](studio/worker/benchmarks/README.md) measured fast lossless warm p50 27.5 ms and p95 33.7 ms versus one-shot p95 1051.9 ms; all 101 sampled decoded RGBA hashes matched the one-shot output. This includes PNG publication and receipt, not browser transfer, decoding or painting. The separate [loopback HTTP benchmark](studio/bridge/README.md#frame-delivery-microbenchmark) timed all PNG bytes on a shared Linux host: warm p50/p95 48/189 ms versus one-shot 742/1399 ms, 17/17 decoded frame matches. An independent 100-seek headless Chromium run measured pointerdown through the matching decoded image and the next animation-frame callback: warm p50 72.8 ms, p95 144.3 ms, max 261.8 ms (shared 9-vCPU VM, one-minute load 4.41). That is not physical monitor presentation; the sub-100-ms p95 goal is not met. These small, still/audio fixtures do not establish long-track or video performance, or realtime 30 fps playback. A separate native-session timeout test stopped the worker (SIGSTOP), observed HTTP 504 and obtained exact expected RGBA from a fresh worker on the next request. Preview and export continue to use the same renderer. Simple Latin/CJK placement is supported by the tested CPU profile; full Unicode shaping, bidirectional/complex scripts, and other physical devices remain outside this verification.

**Sustained diagnostic (not M0):** generated static artwork, synthetic audio markers, timed labels, bass pulse and waveform rendered on the CPU to 1280×720 H.264, 30 fps, all 5,400 decoded frames and AAC 48 kHz. Audio and video were both exactly 180.000 s; visual/acoustic markers at 30 s and 150 s differed by +0.146 ms (threshold onset). Worker wall time was 86.438 s on a concurrent shared VM. Worker before the constructor addition (same rendering path) SHA-256 `6ac6cce2f124851c8781e169f78311a4f4a6a7bd505f01d2ae301a8e0dbdf621`. This is a static synthetic correctness/stability observation, not a controlled renderer comparison, real-song benchmark, GPU result or p95 seek/playback claim.

**Exit** — a creator can finish the first project without a terminal, API key or manual JSON edits.

## M3 · Ship the local editor — staging and native shell source

- [x] Add a Linux local browser-preview staging/launcher and hash checks.
- [x] Build an actual Linux Tauri/Wry native shell and verify its owned loopback transport separately from rendering the window.
- [ ] Run the native graphical window on a compatible desktop and build/test a native installer on a clean host.
- [ ] Complete the [compatibility review](docs/MIGRATION.md), dependency license inventory and release checks.
- [ ] Publish supported formats, known limits and performance data for the tested hardware.

**Observed:** The relocated bundle launched from outside the checkout in a path containing spaces and non-ASCII characters, authenticated and opened the fixture, sought frames 44 → 45 → 44 with byte-identical repeated output and published a 1080p 30-frame MP4 carrying one second of AAC audio. No network calls observed; the OS was not explicitly disconnected. The [Tauri native source shell](studio/desktop/README.md) was also compiled as a Linux x86-64 debug ELF (pinned Tauri 2.12.7, Wry 0.57.4, shell version 0.1.0). Rust tests passed 2/2 and the final Node desktop/packaging suite passed 9/9; a real native-worker frame-45 1920×1080 PNG was delivered over the owned supervisor session and its loopback socket closed afterward. The display server could not be initialized on this VM, so no actual native WebKit window was exercised. These results establish source build and local transport, not graphical usability, a native installer, Windows/macOS support or redistribution approval. The final updated portable bundle also passed actual runtime checks: 140 hashed files (6,584,052 bytes), verified worker/editor hashes, launcher self-check and authenticated project open, default-disabled external provider (prepare rejected with HTTP 403), a 1920×1080 PNG with renderer text bounds, and a verified [30,60) export of 30 H.264 frames at 30 fps with 1.000 s AAC. Downloaded bytes matched the export and the original project was unchanged. The same final package passed the private-pipe desktop transport smoke. This still does not certify native GUI presentation, a production installer or redistribution.

**Exit** — an installer can reproduce M2 with bundled dependencies. Decide separately whether to retire the reference renderer.

## M4 · Add optional AI tools — offline default, mock-verified external path

- [x] Verify the offline fake-provider transaction model: scoped proposal, stale-revision rejection and undo (six test groups). Local Chromium smoke exercised preview/apply/undo in the editor. No real provider calls in the local prototype.
- [x] Prepare the opt-in, server-only OpenAI structured proposal adapter with exact one-shot reviewed context, fixed endpoint, bounded response, timeout/cancellation, sanitized errors and no automatic retry. Mock transport only; no key, paid request or live provider.
- [x] Connect the optional source developer launcher and editor to the adapter behind explicit enablement, a server-only credential, exact scoped review, possible-charge confirmation, one request and separate local Apply. Verify the route using only injected provider responses.
- [ ] Authorize and verify a live provider/model and billing/credential handling; add image generation as a separate action.
- [ ] Test offline recovery, cancellation, billing disclosure and undo with [AI fixtures](docs/AI_INTEGRATION.md).

**Exit** — accepted results reopen and render offline without a second API request.

**Observed:** the source developer launcher requires explicit enablement and model selection plus a creator-supplied server-side credential; portable/desktop launchers retain the offline default. The exact proposal context is shown before each possible paid request, with an expiring one-shot approval and separate Apply. Provider logic, HTTP bridge, undo/freshness and response caps were tested with fake fetch only. The integrated Node suite passed 56/56 across proposal, bridge, preview transport, desktop and packaging checks; no real API key, API request, generated artwork or charges were used. The editor build and eight model tests also passed. This is not proof of a live model's schema compatibility, billing behavior or real-provider output quality.

## Later experiments

Evaluate GPU particles and shaders, 3D scenes, node-based audio routing, a template library, batch export and 4K/60 fps as separate proposals. Each needs a representative project, resource budget and fallback behavior.
