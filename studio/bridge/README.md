# Studio local development bridge (M2)

The browser editor can drive the actual Rust worker with a project and export directory explicitly chosen when launching the server. This is a local development integration, **not** a production desktop sandbox or installer.

Build the editor and worker according to their READMEs; use Node.js 24 (no additional npm dependencies here). Example from repository root:

```sh
mkdir -p /path/to/exports
node studio/bridge/server.mjs \
  --project "/path/to/project/first.versemotion.json" \
  --worker "/path/to/versemotion-worker" \
  --editor-dir studio/editor/dist \
  --output-dir "/path/to/exports"
```

For a fixed port pass `--port NUMBER`; otherwise the OS chooses an available port. Optional `--font FILE` selects an explicitly trusted local font. Open the exact printed launch URL (the fragment contains a per-process secret: don't share it). The bridge retains the session in that browser tab's sessionStorage and replaces the URL fragment. Press Ctrl+C to cancel running work and shut down.

## Protocol and security boundaries

- Binds to 127.0.0.1 only. All API calls are same-origin POST (JSON controls; bounded octet-stream only for new-project uploads) with exact Host and Origin, a per-launch 192-bit Bearer capability, size limits and no CORS. Routes do not accept process names, arbitrary filenames or output directories. Only built editor assets, injected adapter, and unguessable scoped resource capabilities are served. File responses check real paths and support byte ranges.
- `window.verseMotionBridge.version === 1` is injected before the editor executes. `open()` opens the current authorized document (initially the exact startup document), without accepting an arbitrary machine path. Relink prompts for an existing project-relative path, validated by the Rust worker; replacement project remains unsaved until Save. LRC import delegates to the core via the worker. No model/API key or service required.
- **New Project** uses browser-selected local files: one image + an audio track, or one video containing audio, plus optional LRC. Confirm creation of a new sibling folder under the *original startup document's parent*. Files are copied as fixed-role names using authenticated raw-byte streaming, not server-supplied arbitrary paths or base64. Per-media limit 128 MiB; LRC 1 MiB. Only allowlisted extensions accepted; actual stream/timing validation belongs to the Rust `new` command. Source files and previous projects remain unchanged. The server stages the complete project and media in its own private directory, verifies them, then publishes the complete folder with an unguessable name and rotates the document ID. Stale handles cannot save or render the wrong project. New creation is exclusive with saves/exports/preview, and incomplete uploads or invalid sources never publish a final folder. Inactive uploads expire after 15 minutes. Larger sources and a native OS file dialog are not supported by this bridge.
- Every frame/edit/export uses a unique immutable snapshot sibling of the project, keeping its relative paths valid. Save validates through the worker, accepts explicitly missing references, rejects external changes since open/save, and atomically renames a synced temporary file over the project. The worker checks asset confinement and validates render ranges and media. No shell interpolation.
- Preview permits one worker call at a time; the editor coalesces stale requests. The response echoes the exact request ID, revision and frame. Two latest preview files retained, not an unbounded render history. A scoped persistent worker reuses frozen inputs and decoded data. Only an identified legacy CLI falls back to one invocation per frame. A mismatched reply, deadline, or incomplete frame is an error, not grounds for showing a substitute. Switching documents or closing Studio disposes the session. `previewMode` distinguishes session and one-shot results; `textBounds` describes lyric ink geometry when supplied by the renderer. No realtime performance guarantee.
- The selected local audio/video may stream through a capability URL if supported by the browser's decoder. The editor sends the asset ID and relative path so Undo and Redo select the same source for playback and waveform analysis. The bridge only accepts paths previously inspected for the selected track in this document. Older clients that omit the path use the bridge's current selection. Native analysis uses the worker's content-keyed cache. Small/cached tracks return peaks with the audio capability; slower tracks use a pollable analysis receipt while playback loads independently. Analysis failures never produce fabricated peaks. Media bytes are not transcoded here. Unsupported formats or unavailable assets report an error. Playback/export equivalence and timing must be verified on the real worker.
- Export confirms creating a new unique local MP4 in the startup-approved output directory. The server keeps an async job with NDJSON progress, uses the worker cancellation marker, exposes a scoped download URL after verified publication, and never sends `--overwrite`. Cancellation waits for the worker outcome; previous successful media files stay untouched.
- Process lifetime controls the capability, in-memory job list and temporary render cache. Normal shutdown requests cancellation and removes owned scratch/snapshot files. Abrupt OS termination can leave uniquely named `.versemotion-bridge-*` siblings or `.versemotion-new-*` staging directories; do not delete unrelated project files. Assumes a trusted host and non-adversarial filesystem (not a defense against same-OS-user attacks or malicious symlink races); intended for a single local editor tab rather than concurrent multiuser editing. Native file dialogs, native deployment and realtime performance need separate verification/implementation.

## Project selection and crash recovery (local Linux preview)

Launch with a dedicated project folder. **Open** can select the startup document,
other visible `*.versemotion.json` files beside it, or `project.versemotion.json`
in one direct child folder (including projects created by **New**). The shallow
catalog examines at most 4,096 entries and offers at most 256 documents. It does
not recursively explore the computer, follow symlinks, accept a typed path, or
expose absolute filesystem paths. Choosing an entry rechecks the opaque ID and
runs native validation *before* replacing the current handle. An active render
or upload blocks switching. Old preview/audio handles expire; completed export
files, their links and job receipts stay available within the launcher session.

Native autosave writes a per-document draft under the launch folder's private
`.versemotion-recovery/` (0700); add that folder to local ignores if needed.
Snapshots (max 4 MiB) must pass worker inspection. A synced temporary file and
atomic rename preserve the previous complete snapshot until the new one is
published. A fresh launch can show **Recover** / **Discard** for the document.
Recover changes only the editor state: the saved project bytes stay untouched
until **Save**. A changed saved-file hash, corrupt record or incompatible
schema is not an invitation to overwrite anything. The user can retain either
for manual inspection or explicitly discard the recovery, then reopen the
current file. Discard only removes *that project's* snapshot. Undo-to-clean
may clear just the current session's matching revision, not another draft.
No submit, remote sync or background upload is involved.

Keep the original launch layout when reopening: recovery is keyed to a relative
path in that launch folder. Renaming/moving a project or launching with a
different root does not migrate old drafts. This preview is intended for one
editor tab and one launcher, not simultaneous multi-writer editing. A hardware
power-loss guarantee across filesystems is not claimed.

## Optional paid edit requests

The editor's local edit demo works offline. See [optional provider](../ai/README.md)
for explicit opt-in configuration and consent. `aiCapabilities` reports disabled
by default. `aiPrepare` is a local, expiring review with no external request.
`aiConfirm` requires a matching current document/revision/snapshot/selection,
the opaque reviewed ID and explicit agreement to transfer and billing risk.
`aiCancel` invalidates a matching review or aborts a matching in-flight attempt.
Only the server can hold the configured credential; the browser sees no key.
No retry, implicit network call, arbitrary recipient, or automatic Apply. The
portable and desktop launchers also accept explicit opt-in options, but default to no provider enabled. Tests use
only injected mock responses; provider compatibility is not live-verified.

## Focused checks

```sh
node --test studio/bridge/{bridge,preview-session}.test.mjs
node studio/tests/recovery_smoke.mjs --worker /path/to/versemotion-worker
```

Synthetic worker tests isolate the transport/security contract: invalid Host/Origin/token, unauthorized resource, audio Range, exact frame response, missing asset relink, invalid LRC, rejected invalid saves, conflicts, cancellation, retry, frozen export and no destructive overwrite; both new-project upload modes, invalid/oversize/unauthorized inputs, staged cleanup and stale document isolation. These tests cannot verify codecs, pixels, A/V sync or native packaging. Run the real-worker integration suite against generated local media for those claims.

The second command uses a **real native worker**, kills the launcher after its autosave acknowledgment, reopens it with a fresh session, and checks that original bytes are preserved until explicit Save. It is a transport/persistence check, not a UI or device-power-loss test.


## Frame delivery microbenchmark

For a **disposable synthetic** project with at least 90 frames and a canvas up
to 1920×1080, run the same bridge with the current persistent worker and the
older one-shot worker:

```sh
node studio/tests/preview_http_bench.mjs /path/to/synthetic.versemotion.json \
  /path/to/current-worker /path/to/legacy-worker /path/to/built-editor
```

The timer spans the loopback frame request **through receipt of every PNG byte**,
not just worker compute. After timing, FFmpeg decodes all 17 sampled frames to
RGBA and exact SHA-256 matches are required. One cold seek is excluded from
the warm median and nearest-rank p95 (the maximum of 16 warm samples). Browser
image decoding, paint, input latency, and A/V sync are not measured here.

One shared-Linux-host run, 1280×720, 30 fps, 3s still/audio/lyric/bass fixture:
one-shot cold **1744 ms**, warm p50 **742 ms**, p95 **1399 ms**; persistent
fast-lossless cold **737 ms**, warm p50 **48 ms**, p95 **189 ms**. All **17/17**
decoded frames matched; the current worker returned active lyric bounds on all
17. This materially improves warm seeks but does **not** establish a general
sub-100 ms end-to-end target, 30 fps playback, or performance on video sources.

## Optional artwork generation

The source launcher stays offline unless explicitly configured. Use Node 24 and
local FFmpeg/FFprobe. To enable artwork, provide a server-side
`OPENAI_API_KEY` through your normal secret mechanism and launch the bridge
with `--enable-openai --image-model YOUR_GPT_IMAGE_MODEL`. Use `--model`
only if also enabling text proposals. The packaged browser/native supervisor
requires paired `--enable-openai true --image-model YOUR_GPT_IMAGE_MODEL`
instead (optionally append `--model YOUR_TEXT_MODEL`). No provider, model or key
is selected by default. The browser never receives the credential. A review makes no
external request. Generating once requires explicit consent to sending the
displayed prompt and settings to OpenAI and to possible charges; cancellation
does not guarantee a refund. Project files, paths, lyrics, reference images and
audio are never included by the host.

Only an existing image layer can be replaced. Reviews expire after two
minutes; locally decoded draft previews expire after five. Review the literal prompt (up to 2,048 UTF-16 code units), explicit model, recipient, one low-quality PNG and its exact size (1024×1024, 1536×1024 or 1024×1536). The approved image
is independently probed and decoded, then re-encoded to metadata-free PNG.
Discarding, editing, or reopening revokes its preview. Apply writes a new
unique PNG beside the project and returns an edited snapshot, without changing
the original image or saving the project. Undo can restore the old reference;
Save is separate. An accepted image stays on disk for undo or recovery even
if the edit is subsequently undone. Use a project folder on a filesystem that
supports hard links for atomic no-overwrite asset publication.

Run `node --test studio/bridge/artwork-provider.test.mjs` to exercise consent,
scope, draft lifecycle, failure handling, and the real local decoder using
synthetic pixels and mocked HTTP. This test does not use an OpenAI account.
