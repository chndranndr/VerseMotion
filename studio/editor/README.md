# VerseMotion Studio editor (local preview)

This React/TypeScript workspace edits version-1 project JSON. Run it with the [local worker bridge](../bridge/README.md) for actual rendered frames, media relinking, LRC import, atomic project saves and verified MP4 export. Opening the standalone browser app does **not** render a video. No project content is sent to third-party services during ordinary editing and export. The separate [optional local OpenAI path](../ai/README.md#source-developer-launcher) is disabled by default and requires an exact review and confirmation for each possible paid request.

## Run

From this directory, use Node 24 and npm:

```sh
npm ci
npm test
npm run build
# Standalone layout guide only:
npm run dev
```

The production build lives in `dist/`. To render offline, start the loopback bridge as described in its README, visit its printed URL, and choose **Open project** or press Ctrl/Cmd+O. That opens the document you authorized when starting the host. The **Open project** chooser can subsequently list eligible saved projects in the startup folder and standard documents in direct child project folders. The editor never chooses an arbitrary server-side file or output path. The example fixture in `docs/examples` has placeholder asset references: generate actual synthetic media with the worker test fixture before verifying render output.

## Create a project

With the local bridge running, **New project** opens a media picker. Choose an image and track, or a video that already contains audio. Add optional LRC, pick 16:9 or 9:16 (1080p, 30 fps), then explicitly create the local project. Each media input is capped at 128 MiB; LRC at 1 MiB. The host validates and copies selected files into an isolated folder beneath the startup-authorized project root. Original sources are unchanged; success switches the active document to the new saved file and reports detected duration and canvas size. Cancel or validation failure keeps the previous editor document. Save unsaved edits first if you want to retain them.

A video without embedded audio cannot be created in this milestone. Create from a still and a separate track instead. Standalone browser-only mode cannot create native media-backed projects.

## Try the timing edit

1. In **First cut**, choose the second cue in the cue sheet or timeline. Its stored start is 1.5 s and its first visible frame is 45 at 30 fps.
2. Enter **1.7** in the inspector **Start** field and press Enter. Move to frame 50: the previous cue has already ended and the next has not begun. Frame 51 starts line two. **Undo** restores frame 45 without moving the audio or first line. Dragging the cue's left edge is the pointer equivalent; numeric fields preserve microsecond precision.
3. Set the timeline range to **In 30 / Out 60** (exclusive), enable **Loop**, and play. When linked, playback follows the media clock; when no audio is available the transport is explicitly silent. Actual rendered frame number is displayed, not inferred from the playhead.
4. **Save project**, reopen, then **Export → Export range**. Missing media blocks export. A running job retains its original revision; immediate cancellation is not assumed successful. The bridge's output directory contains only verified completed MP4s.
5. In **Effects**, select **Bass pulse**, open **Local edit demo**, and preview “softer pulse”. Check the 20% → 12% diff, explicitly Apply, and Undo. This deterministic local example uses [the optional proposal module](../ai/README.md); it does not call an AI service or spend credits.

## Edit directly on the native preview

Seek to a visible lyric. Hit targets come from Skia's actual glyph layout for
the displayed frame/revision/document, not browser-guessed text dimensions.
Clicking a caption selects it; overlapping text resolves topmost first.
Drag to reposition its layer. A wireframe, position readout and snap guides
follow the gesture; the native glyph pixels are redrawn after release, not
continuously dragged as an approximate browser text overlay. Release commits
one history edit; Escape or pointer cancellation leaves the project unchanged.
Hold Alt to bypass snapping. With the canvas focused, arrows nudge one pixel
(Shift: ten). Double-click a caption or press Enter to open the inline text
editor. Enter applies, Shift+Enter adds a newline and Escape cancels. The
inspector remains an alternative to canvas controls.

## Reopen and restore

With the bridge, validated edits can be journaled in its private per-document
recovery folder. After a restart or reload, **Restore draft** restores the
last compatible draft to the editor; **Discard draft** explicitly removes it.
Neither action overwrites the saved project. **Save project** publishes
the chosen state; external changes and incompatible recovery records are
reported rather than silently overwritten. Keep the same launch folder.

Standalone browser Open/Save uses a JSON picker/download; browser asset
selections only last for that session and do not overwrite saved references.
One origin-local recovery copy can be restored or discarded, but this is not
the native bridge journal. Standalone mode shows a labeled layout guide,
not a native preview or export. Missing media or stale preview results are
not treated as successfully rendered current frames. Unsupported complex
Unicode shaping is rejected by the native CPU renderer. No runtime music,
internet assets, external fonts, credentials or telemetry are included.

## Controls and verification

Space: play/pause; Left/Right: step a frame; Ctrl/Cmd+Z: undo; Ctrl/Cmd+Shift+Z: redo. Text inputs retain their normal keystrokes. Escape dismisses dialogs or cancels a provisional cue drag. On narrow screens Project and Inspector are optional drawers. Timecodes are minutes:seconds:frames.

- `npm test`: deterministic edit/history, half-open frame boundaries, neighbor clamping, scene offsets, shape checks and stale-frame rejection, using the shared First cut JSON.
- For an optional real-browser smoke of browser-only mode, build first and run `python tests/browser-smoke.py --chromium /absolute/path/to/chromium --screenshot /tmp/studio-editor.png`. Requires Python Playwright and an installed local browser. No screenshot is tracked.
- The same browser smoke exercises the New Project form with an explicitly mocked adapter: user-selected File objects, cancellation, error, source-mode exclusivity, and document reset. This is not native-media validation.
- Native reference: the independent browser + bridge tests in [Studio tests](../tests/README.md) exercise saved inputs, worker-rendered PNGs and a verified exported range. Run `python3 tests/canvas-native.py --worker /absolute/path/to/versemotion-worker --chromium /absolute/path/to/chromium` with the built editor, FFmpeg, Python Playwright and DejaVu Sans for the native canvas/recovery workflow. Optional `--screenshot-dir` captures real UI states. The local review inspected compact phone and desktop screenshot states using a manual Impeccable design rubric. It is not an automated design audit or accessibility certification.
- [Seek measurements](../worker/benchmarks/README.md) and the real browser acceptance show improved responsiveness on the tested short, synthetic fixture, not live native glyph dragging, proxy resolution control or realtime playback. The editor coalesces requests and keeps transport timing independent of raster completion.

The local bridge and CLI are development integrations, **not** a packaged desktop OS application. The optional [Tauri/Wry shell](../desktop/README.md) has a verified Linux source build and transport path, with Windows x64 source support. Native graphical acceptance, Windows execution and installers remain unverified. Native OS file dialogs beyond the browser picker and selectable proxy resolution are outside this bounded editor slice.

### Optional background artwork

**Media → Generate artwork** targets an existing image layer in the current scene. It is separate from Effects → Edit proposals. The default workspace cannot generate artwork. The local launcher must advertise an explicitly configured image provider; the browser never accepts or stores an API key.

Describe a still, choose Landscape 3:2, Square 1:1, or Portrait 2:3, and review the exact recipient, model, prompt and fixed one-image, low-quality PNG settings. Nothing is sent to the provider until **Agree & generate once**. There is no automatic retry; cancelling after submission may still incur charges. Project files and lyrics are not attached; do not type private information into the prompt. Preview shows the local candidate, not a placeholder. **Apply to layer** records one history step; Undo restores the previous asset reference. **Discard image** leaves the project unchanged. Save separately to update the canonical project.

After building the editor, run `python3 studio/editor/tests/artwork-browser.py --chromium /path/to/chromium` from the repository root for an isolated UI contract check (Python Playwright + Pillow; optionally add `--screenshots /tmp/verse-art`). It uses real Chromium, a synthetic PNG and an injected *mock* bridge; it does not test a real provider, payment, or native worker.

The prompt is explicit and verbatim (up to 2,048 UTF-16 code units). The three choices are 1536×1024, 1024×1024 and 1024×1536. Independent [native artwork acceptance](../../docs/AI_INTEGRATION.md#failure-and-test-cases) exercises the real bridge/renderer with synthetic mock artwork, actual Apply/Undo/Redo, local Save, provider-disabled cold reopen and short H.264/AAC export. It does not establish a live provider, physical phone test, native WebView or OS-level disconnected-network test.
